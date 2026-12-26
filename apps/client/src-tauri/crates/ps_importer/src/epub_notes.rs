//! EPUB references belong to the source spine. Resolve their destination documents
//! only after the final paragraph text (including any image slots) is known.
use super::{Sink, archive};
use anyhow::Result;
use percent_encoding::percent_decode_str;
use roxmltree::Node;
use rusqlite::params;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::ops::Range;
use zip::ZipArchive;

const OPS: &str = "http://www.idpf.org/2007/ops";
const MAX_REFERENCES: usize = 128;
const MAX_BODY: usize = 4096;

fn tokens<'a>(node: Node<'a, '_>) -> impl Iterator<Item = &'a str> {
    [node.attribute((OPS, "type")), node.attribute("role")]
        .into_iter()
        .flatten()
        .flat_map(str::split_ascii_whitespace)
}

fn noteref(node: Node) -> bool {
    tokens(node).any(|s| matches!(s, "noteref" | "doc-noteref"))
}

fn note_element(node: Node) -> bool {
    matches!(node.tag_name().name(), "aside" | "footnote" | "endnote")
        || tokens(node)
            .chain(
                node.attribute("class")
                    .unwrap_or_default()
                    .split_ascii_whitespace(),
            )
            .any(|s| matches!(s, "footnote" | "endnote" | "doc-footnote" | "doc-endnote"))
}

fn excluded(n: Node) -> bool {
    matches!(
        n.tag_name().name(),
        "head" | "script" | "style" | "iframe" | "object" | "template" | "svg" | "form"
    )
}

fn destination<'z>(
    doc: &'z str,
    href: &str,
    entries: &archive::Entries<'z>,
) -> Option<(&'z str, String)> {
    let (path, fragment) = href.trim().split_once('#')?;
    let fragment = percent_decode_str(fragment).decode_utf8().ok()?;
    if fragment.is_empty() || fragment.contains('#') || fragment.chars().any(char::is_control) {
        return None;
    }
    let target = if path.is_empty() {
        doc
    } else {
        let decoded = percent_decode_str(path).decode_utf8().ok()?;
        if decoded.contains(['?', '#', '\\', ':'])
            || decoded.chars().any(char::is_control)
            || (decoded != path
                && decoded.split('/').filter(|part| *part == "..").count()
                    > path.split('/').filter(|part| *part == "..").count())
        {
            return None;
        }
        // The archive resolver normalizes relative paths, including legitimate
        // sibling directories, and rejects absolute paths and escapes above root.
        entries.resolve(doc, path)?
    };
    Some((target, fragment.into_owned()))
}

pub(super) struct Reference<'z> {
    anchor: Range<usize>,
    doc: &'z str,
    fragment: String,
    explicit: bool,
    source: &'z str,
    source_id: Option<String>,
    span: Option<Span>,
}

struct Span {
    paragraph: usize,
    bytes: Range<usize>,
    start_utf16: usize,
}

pub(super) fn references<'z>(
    body: Node,
    source: &'z str,
    entries: &archive::Entries<'z>,
    documents: &HashSet<&str>,
) -> Vec<Reference<'z>> {
    body.descendants()
        .filter(|n| n.has_tag_name("a"))
        .filter_map(|a| {
            if a.ancestors().any(|n| excluded(n) || note_element(n))
                || tokens(a).any(|s| matches!(s, "backlink" | "doc-backlink"))
            {
                return None;
            }
            let (doc, fragment) = destination(source, a.attribute("href")?, entries)?;
            let explicit = noteref(a) || a.parent_element().is_some_and(noteref);
            if (doc != source && !documents.contains(doc))
                || (doc == source
                    && a.ancestors()
                        .any(|n| n.attribute("id") == Some(fragment.as_str())))
                || (!explicit
                    && !fragment.to_ascii_lowercase().starts_with("fn")
                    && !a.ancestors().any(|n| n.has_tag_name("sup"))
                    && !a.children().any(|n| n.has_tag_name("sup")))
            {
                return None;
            }
            let source_id = a
                .ancestors()
                .find_map(|n| n.attribute("id"))
                .map(str::to_owned);
            Some(Reference {
                anchor: a.range(),
                doc,
                fragment,
                explicit,
                source,
                source_id,
                span: None,
            })
        })
        .take(MAX_REFERENCES)
        .collect()
}

struct Occurrence<'z> {
    source: &'z str,
    source_id: Option<String>,
    explicit: bool,
    chapter: usize,
    ordinal: usize,
    paragraph: usize,
    start: usize,
    label: String,
}

#[derive(Default)]
pub(super) struct Notes<'z> {
    documents: HashMap<&'z str, HashMap<String, Vec<Occurrence<'z>>>>,
}

impl<'z> Notes<'z> {
    pub(super) fn collect(
        &mut self,
        chapter: usize,
        body: Node,
        mut links: Vec<Reference<'z>>,
        lines: &[String],
    ) {
        if links.is_empty() {
            return;
        }
        if !align(body, &mut links, lines, true) {
            // Imported V3 books may have counted ruby readings as selectable
            // text. Rebuild only their note coordinates, keeping existing rows.
            for link in &mut links {
                link.span = None;
            }
            if !align(body, &mut links, lines, false) {
                return;
            }
        }
        if links.iter().all(|l| l.span.is_none()) {
            return;
        }
        for (ordinal, link) in links.into_iter().enumerate() {
            let Some(span) = link.span else { continue };
            let label = lines[span.paragraph][span.bytes].to_owned();
            self.documents
                .entry(link.doc)
                .or_default()
                .entry(link.fragment)
                .or_default()
                .push(Occurrence {
                    source: link.source,
                    source_id: link.source_id,
                    explicit: link.explicit,
                    chapter,
                    ordinal,
                    paragraph: span.paragraph,
                    start: span.start_utf16,
                    label,
                });
        }
    }

    pub(super) fn insert(
        self,
        zip: &mut ZipArchive<&mut File>,
        entries: &archive::Entries<'z>,
        sink: &Sink,
    ) -> Result<()> {
        if self.documents.is_empty() {
            return Ok(());
        }
        let mut insert = sink.db.prepare(
            "INSERT INTO epub_notes(spine_id,book_id,chapter_index,paragraph_index,ordinal,
                                    label,body_text,start_utf16,end_utf16)
             SELECT id,book_id,ordinal,?3,?4,?5,?6,?7,?8 FROM spine_items
             WHERE book_id=?1 AND ordinal=?2 AND href=?9",
        )?;
        // Parse each referenced ZIP entry once, even for shared non-spine endnotes.
        // A broken optional target must not prevent reading the source book.
        for (path, mut wanted) in self.documents {
            let Ok(bytes) = archive::read(zip, path) else {
                continue;
            };
            let mut repaired = String::new();
            let Ok(raw) = archive::page_xml(bytes) else {
                continue;
            };
            let Ok(doc) = archive::parse_page(&raw, &mut repaired) else {
                continue;
            };
            for node in doc.descendants().filter(|n| n.is_element()) {
                let Some(id) = node.attribute("id") else {
                    continue;
                };
                let Some(refs) = wanted.remove(id) else {
                    continue;
                };
                // Some publishers place an empty fragment marker inside the
                // actual aside. A link with its own href is never such a marker.
                let node = if matches!(node.tag_name().name(), "a" | "span")
                    && !node.has_attribute("href")
                    && !node.has_children()
                {
                    node.ancestors().find(|n| note_element(*n)).unwrap_or(node)
                } else {
                    node
                };
                if node
                    .ancestors()
                    .any(|n| excluded(n) || noteref(n) || n.has_tag_name("a"))
                {
                    continue;
                }
                let semantic = node.ancestors().any(|n| {
                    note_element(n)
                        || tokens(n).any(|s| matches!(s, "footnotes" | "endnotes" | "doc-endnotes"))
                });
                let Some(body) = note_text(node) else {
                    continue;
                };
                for r in refs {
                    if !r.explicit && !semantic && !r.has_backlink(node, path, entries) {
                        continue;
                    }
                    insert.execute(params![
                        sink.id,
                        r.chapter,
                        r.paragraph,
                        r.ordinal,
                        r.label,
                        body,
                        r.start,
                        r.start + r.label.encode_utf16().count(),
                        r.source
                    ])?;
                }
            }
        }
        Ok(())
    }
}

impl Occurrence<'_> {
    fn has_backlink(&self, node: Node, path: &str, entries: &archive::Entries) -> bool {
        let Some(id) = &self.source_id else {
            return false;
        };
        node.descendants()
            .filter(|n| n.has_tag_name("a"))
            .filter_map(|n| destination(path, n.attribute("href")?, entries))
            .any(|(doc, fragment)| doc == self.source && fragment == *id)
    }
}

// Both extractors preserve the order of non-whitespace characters. Walk those
// characters in lockstep, taking all paragraph indices, spaces and UTF-16 offsets
// from the real output. Never guess by searching for a (possibly repeated) label.
fn align(body: Node, links: &mut [Reference], lines: &[String], skip_ruby: bool) -> bool {
    let mut output = lines.iter().enumerate().flat_map(|(paragraph, line)| {
        let mut utf16 = 0;
        line.char_indices().filter_map(move |(byte, c)| {
            let start = utf16;
            utf16 += c.len_utf16();
            (!c.is_whitespace()).then_some((paragraph, byte, start, c))
        })
    });
    let mut links = links.iter_mut().peekable();
    for node in archive::text_nodes(body) {
        if skip_ruby
            && node
                .ancestors()
                .any(|n| matches!(n.tag_name().name(), "rt" | "rp" | "rtc" | "template"))
        {
            continue;
        }
        let pos = node.range().start;
        while links.peek().is_some_and(|link| link.anchor.end <= pos) {
            links.next();
        }
        let mut active = links.peek_mut().filter(|link| link.anchor.contains(&pos));
        for c in node
            .text()
            .unwrap_or_default()
            .chars()
            .filter(|c| !c.is_whitespace())
        {
            let Some((paragraph, byte, start_utf16, actual)) = output.next() else {
                return false;
            };
            if actual != c {
                return false;
            }
            if let Some(link) = &mut active {
                let span = link.span.get_or_insert(Span {
                    paragraph,
                    bytes: byte..byte,
                    start_utf16,
                });
                // Older books can have separate paragraphs for nested markup.
                // A trigger must never extend outside its original paragraph.
                if span.paragraph == paragraph {
                    span.bytes.end = byte + c.len_utf8();
                }
            }
        }
    }
    output.next().is_none()
}

fn note_text(node: Node) -> Option<String> {
    let mut body = String::new();
    let mut space = false;
    let mut remaining = MAX_BODY;
    for n in node.descendants() {
        if n.has_tag_name("a") && noteref(n) {
            return None;
        }
        if matches!(n.tag_name().name(), "p" | "li" | "div" | "br") {
            space = true;
        }
        // Do not follow or display links embedded in a note, including backlinks.
        if !n.is_text() || n.ancestors().any(|p| excluded(p) || p.has_tag_name("a")) {
            continue;
        }
        for c in n.text().unwrap_or_default().chars() {
            if c.is_whitespace() {
                space = true;
                continue;
            }
            if space && !body.is_empty() {
                if remaining < 2 {
                    return Some(body);
                }
                body.push(' ');
                remaining -= 1;
            }
            space = false;
            body.push(c);
            remaining -= 1;
            if remaining == 0 {
                return Some(body);
            }
        }
    }
    (!body.is_empty()).then_some(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Mode, Partition, import};
    use std::{
        io::Write,
        path::{Path, PathBuf},
    };
    use zip::{ZipWriter, write::SimpleFileOptions};

    fn fixture(root: &Path, body: &str, notes: &str) -> Result<PathBuf> {
        let path = root.join("notes.epub");
        let mut zip = ZipWriter::new(File::create(&path)?);
        let page = format!(r#"<html xmlns:epub="{OPS}"><body>{body}</body></html>"#);
        for (name, text) in [
            (
                "META-INF/container.xml",
                r#"<container><rootfile full-path="book.opf"/></container>"#,
            ),
            (
                "book.opf",
                r#"<package><manifest>
                <item id="text" href="text/page.xhtml" media-type="application/xhtml+xml"/>
                <item id="end" href="end%20notes.xhtml" media-type="application/xhtml+xml"/>
                <item id="slot" href="slot.png" media-type="image/png"/>
                </manifest><spine><itemref idref="text"/></spine></package>"#,
            ),
            ("text/page.xhtml", page.as_str()),
            ("end notes.xhtml", notes),
            ("slot.png", ""),
        ] {
            zip.start_file(name, SimpleFileOptions::default())?;
            zip.write_all(text.as_bytes())?;
        }
        zip.finish()?;
        Ok(path)
    }

    #[test]
    fn illustrated_repeated_labels_use_final_utf16_offsets_and_distinct_documents() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut p = Partition::open(dir.path(), "device")?;
        let file = fixture(
            dir.path(),
            r##"<p>序</p><img src="../slot.png"/><p>𠮷1 &amp; <a epub:type="noteref" href="#fn1"><sup>1</sup></a>、<a role="doc-noteref" href="../end%20notes.xhtml#fn1">②</a>再<a href="#fn1">1</a>[黑幕]</p>
            <aside id="fn1"><p>同<em>页</em></p><a href="#back">返</a><script>bad()</script><p>注</p></aside>"##,
            r#"<body><li id="fn1" role="doc-endnote">跨文件</li></body>"#,
        )?;
        let book = import(&mut p, &file, Mode::Link)?;
        let json: String = p.db.query_row(
            "SELECT paragraphs_json FROM spine_items WHERE book_id=?",
            [&book],
            |r| r.get(0),
        )?;
        let lines: Vec<String> = serde_json::from_str(&json)?;
        assert_eq!(&lines[..3], ["序", "", "𠮷1 & 1、②再1[黑幕]"]);
        let mut st = p.db.prepare(
            "SELECT paragraph_index,label,body_text,start_utf16,end_utf16 FROM epub_notes
             WHERE book_id=? ORDER BY ordinal",
        )?;
        let rows = st
            .query_map([&book], |r| {
                Ok((
                    r.get::<_, usize>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, usize>(3)?,
                    r.get::<_, usize>(4)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(
            rows,
            [
                (2, "1".into(), "同页 注".into(), 6, 7),
                (2, "②".into(), "跨文件".into(), 8, 9),
                (2, "1".into(), "同页 注".into(), 10, 11),
            ]
        );
        Ok(())
    }

    #[test]
    fn plain_text_uses_existing_paragraphs_and_reimport_only_rebuilds_notes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut p = Partition::open(dir.path(), "device")?;
        let file = fixture(
            dir.path(),
            r##"<p>甲<sup><a href="../end%20notes.xhtml#n"> 𠮷 </a></sup>乙</p>"##,
            r#"<body><aside id="n">尾注</aside></body>"#,
        )?;
        let book = import(&mut p, &file, Mode::Link)?;
        let note = |db: &rusqlite::Connection| -> rusqlite::Result<(String, usize, usize, usize)> {
            db.query_row(
                "SELECT paragraphs_json,paragraph_index,start_utf16,end_utf16
                 FROM spine_items JOIN epub_notes ON spine_items.id=spine_id
                 WHERE spine_items.book_id=? AND title='kept' AND label='𠮷' AND body_text='尾注'",
                [&book],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
        };
        p.db.execute(
            "UPDATE spine_items SET title='kept' WHERE book_id=?",
            [&book],
        )?;
        let current = (r#"["甲 𠮷 乙"]"#.to_owned(), 0, 2, 4);
        assert_eq!(note(&p.db)?, current);
        assert_eq!(p.db.execute("DELETE FROM epub_notes", [])?, 1);
        assert_eq!(import(&mut p, &file, Mode::Link)?, book);
        assert_eq!(note(&p.db)?, current);
        // A pre-upgrade book keeps the original split layout and offsets.
        assert_eq!(p.db.execute("DELETE FROM epub_notes", [])?, 1);
        p.db.execute(
            "UPDATE spine_items SET paragraphs_json=? WHERE book_id=?",
            params![serde_json::to_string(&["甲", "𠮷", "乙"])?, book],
        )?;
        assert_eq!(import(&mut p, &file, Mode::Link)?, book);
        assert_eq!(note(&p.db)?, (r#"["甲","𠮷","乙"]"#.to_owned(), 1, 0, 2));
        p.db.execute("DELETE FROM spine_items WHERE book_id=?", [&book])?;
        assert_eq!(
            p.db.query_row("SELECT count(*) FROM epub_notes", [], |r| r
                .get::<_, usize>(0))?,
            0
        );
        Ok(())
    }

    #[test]
    fn rejects_external_traversal_scripts_cycles_and_unverified_targets() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut p = Partition::open(dir.path(), "device")?;
        let file = fixture(
            dir.path(),
            r##"<a href="https://example.invalid/#fn">a</a><a href="//host/#fn">b</a>
            <a href="javascript:bad()#fn">c</a><a href="../../text/page.xhtml#fn">d</a>
            <a href="%2e%2e/text/page.xhtml#fn">e</a><a href="#fnMissing">f</a>
            <sup><a href="#ordinary">g</a></sup><a href="#fnFalse">h</a>
            <a role="doc-noteref" href="#loop">i</a><a id="loop" role="doc-noteref" href="#loop">j</a>
            <a role="doc-noteref" href="#onlyScript">k</a><script id="onlyScript">bad()</script>
            <aside id="fn">hidden</aside><p id="ordinary">chapter</p><p id="fnFalse">text</p>
            <p id="fnSelf">self<a href="#fnSelf">self</a></p>
            <sup><a id="r" href="#ok">yes</a></sup><p id="ok">verified<a href="#r">return</a></p>"##,
            "<body/>",
        )?;
        import(&mut p, &file, Mode::Link)?;
        let labels: String = p.db.query_row(
            "SELECT group_concat(label || body_text) FROM epub_notes",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(labels, "yesverified");
        Ok(())
    }

    #[test]
    fn limits_references_and_unicode_body_without_truncating_source() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut p = Partition::open(dir.path(), "device")?;
        let body = format!(
            r#"<p>{}</p><aside id="fn">{}</aside>"#,
            r##"<a href="#fn">1</a>"##.repeat(130),
            "𠮷".repeat(4100)
        );
        let file = fixture(dir.path(), &body, "<body/>")?;
        import(&mut p, &file, Mode::Link)?;
        let counts: (usize, usize, usize) = p.db.query_row(
            "SELECT count(*),min(length(body_text)),json_array_length(paragraphs_json)
             FROM epub_notes JOIN spine_items ON spine_id=spine_items.id",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        assert_eq!(counts, (128, 4096, 2));
        let text: String =
            p.db.query_row("SELECT paragraphs_json FROM spine_items", [], |r| r.get(0))?;
        assert_eq!(
            serde_json::from_str::<Vec<String>>(&text)?,
            ["1".repeat(130), "𠮷".repeat(4100)]
        );
        Ok(())
    }
}
