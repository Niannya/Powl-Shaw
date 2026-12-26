mod chapter;
pub(super) mod text;
use super::*;
use roxmltree::Document;
use std::collections::{HashMap, HashSet};
use zip::ZipArchive;

fn safe(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with(['/', '\\'])
        && !s.contains([':', '\0'])
        && !s.split(['/', '\\']).any(|p| matches!(p, ".." | "."))
}

fn visible(name: &str) -> bool {
    !name
        .split(['/', '\\'])
        .any(|part| part.starts_with('.') || part.eq_ignore_ascii_case("__MACOSX"))
}

pub(super) fn raster(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, ext)| {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "png" | "jpeg" | "jpg" | "gif" | "webp"
        )
    })
}

// Look up normalized references but retain the ZIP's actual key for by_name,
// chapter bindings and later image requests. Never guess on a case collision.
pub(super) struct Entries<'a> {
    exact: HashMap<String, &'a str>,
    folded: HashMap<String, Option<&'a str>>,
}
impl<'a> Entries<'a> {
    fn new(names: impl Iterator<Item = &'a str>) -> Result<Self> {
        let mut exact = HashMap::new();
        let mut folded = HashMap::new();
        for name in names {
            let path = name.replace('\\', "/");
            folded
                .entry(path.to_lowercase())
                .and_modify(|v| *v = None)
                .or_insert(Some(name));
            ensure!(exact.insert(path, name).is_none(), "duplicate zip path");
        }
        Ok(Self { exact, folded })
    }

    pub(super) fn resolve(&self, base: &str, src: &str) -> Option<&'a str> {
        let raw = src.trim().split(['#', '?']).next()?;
        let decoded = percent_encoding::percent_decode_str(raw)
            .decode_utf8()
            .ok()?;
        let path = href(base, &decoded).ok()?;
        // Some packagers use the literal percent escapes in ZIP names.
        match self.lookup(&path) {
            None if decoded != raw => self.lookup(&href(base, raw).ok()?),
            key => key,
        }
    }

    fn lookup(&self, path: &str) -> Option<&'a str> {
        self.exact
            .get(path)
            .copied()
            .or_else(|| self.folded.get(&path.to_lowercase()).copied().flatten())
    }
}

pub(super) fn read(z: &mut ZipArchive<&mut File>, key: &str) -> Result<Vec<u8>> {
    ensure!(safe(key));
    let mut f = z.by_name(key)?;
    let len = f.size();
    ensure!(len <= PART);
    let mut out = Vec::new();
    f.by_ref().take(len + 1).read_to_end(&mut out)?;
    ensure!(out.len() as u64 == len);
    Ok(out)
}
fn href(opf: &str, path: &str) -> Result<String> {
    let mut pieces: Vec<_> = opf.split(['/', '\\']).collect();
    pieces.pop();
    ensure!(!path.is_empty() && !path.starts_with(['/', '\\']) && !path.contains([':', '\0']));
    for part in path.split(['/', '\\']) {
        match part {
            ".." => {
                ensure!(pieces.pop().is_some());
            }
            "." | "" => {}
            s => pieces.push(s),
        }
    }
    let name = pieces.join("/");
    ensure!(safe(&name));
    Ok(name)
}

pub(super) fn parse_page<'a>(raw: &'a str, repaired: &'a mut String) -> Result<Document<'a>> {
    // Preserve valid XML byte-for-byte (including the chapter digest). Retry
    // only for an undeclared xlink prefix or HTML-style void image elements.
    match Document::parse(raw) {
        Ok(doc) => return Ok(doc),
        Err(roxmltree::Error::UnknownNamespace(prefix, _)) if prefix == "xlink" => {
            *repaired = raw.replace("xlink:href", "href");
        }
        Err(roxmltree::Error::UnexpectedCloseTag(tag, _, _)) if tag == "img" => {
            let img = regex::Regex::new(r#"<img\s(?:[^"'<>]|"[^"]*"|'[^']*')*>"#)?;
            let mut end = 0;
            for m in img.find_iter(raw).filter(|m| !m.as_str().ends_with("/>")) {
                repaired.push_str(&raw[end..m.end() - 1]);
                repaired.push_str("/>");
                end = m.end();
            }
            repaired.push_str(&raw[end..]);
        }
        Err(err) => return Err(err.into()),
    }
    Ok(Document::parse(repaired)?)
}

fn image_links<'a>(body: roxmltree::Node<'a, '_>) -> impl Iterator<Item = &'a str> {
    body.descendants()
        .filter_map(|node| match node.tag_name().name() {
            "img" => node.attribute("src"),
            "image" => node
                .attribute("href")
                .or_else(|| node.attribute(("http://www.w3.org/1999/xlink", "href"))),
            _ => None,
        })
}

fn find_cover<'a>(
    z: &mut ZipArchive<&mut File>,
    entries: &Entries<'a>,
    candidates: impl Iterator<Item = &'a str>,
) -> Option<image::DynamicImage> {
    let mut tried = HashSet::new();
    let mut pending = Vec::new();
    for candidate in candidates {
        pending.push((candidate, 0));
        while let Some((key, depth)) = pending.pop() {
            if !tried.insert(key) {
                continue;
            }
            let Ok(bytes) = read(z, key) else { continue };
            let mut repaired = String::new();
            if image::guess_format(&bytes).is_ok() {
                if let Ok(img) = decode_cover(bytes) {
                    return Some(img);
                }
            } else if depth < 2
                && !raster(key)
                && let Ok(raw) = std::str::from_utf8(&bytes)
                && let Ok(doc) = parse_page(raw, &mut repaired)
            {
                // A guide can point to an XHTML page, itself linking an SVG.
                let start = pending.len();
                pending.extend(
                    image_links(doc.root_element())
                        .filter_map(|src| entries.resolve(key, src).map(|name| (name, depth + 1))),
                );
                pending[start..].reverse();
            }
        }
    }
    None
}
fn value(n: roxmltree::Node) -> String {
    n.descendants()
        .filter(|c| c.is_text())
        .filter_map(|c| c.text())
        .collect::<String>()
        .trim()
        .to_owned()
}

pub(super) fn text_nodes<'a, 'input>(
    body: roxmltree::Node<'a, 'input>,
) -> impl Iterator<Item = roxmltree::Node<'a, 'input>> {
    body.descendants().filter(|n| {
        n.is_text()
            && !n
                .ancestors()
                .any(|a| a.has_tag_name("script") || a.has_tag_name("style"))
    })
}

#[derive(PartialEq)]
pub(super) enum Import {
    Pages,
    Epub,
    NotesOnly,
}

pub(super) fn parse(file: &mut File, sink: &mut Sink, mode: Import) -> Result<Meta> {
    let epub = mode != Import::Pages;
    let mut z = ZipArchive::new(file)?;
    ensure!(z.len() <= 20000);
    let mut total = 0u64;
    let mut names = Vec::new();
    let mut compressed = 0u64;
    for i in 0..z.len() {
        let entry = z.by_index(i)?;
        ensure!(
            safe(entry.name()) && !entry.is_symlink() && entry.enclosed_name().is_some(),
            "unsafe zip entry"
        );
        compressed = compressed
            .checked_add(entry.compressed_size())
            .context("archive length")?;
        total = total.checked_add(entry.size()).context("archive length")?;
        ensure!(
            total <= MAX
                && entry.size() <= PART
                && entry.size() <= entry.compressed_size().saturating_mul(250).max(1024 * 1024),
            "expansion limit"
        );
        if !entry.is_dir() && (epub || visible(entry.name())) {
            names.push(entry.name().to_owned());
        }
    }
    // A small entry may compress extremely well. Apply the allowance once
    // across the archive too, so many small entries cannot multiply it.
    ensure!(
        total <= compressed.saturating_mul(250).max(1024 * 1024),
        "expansion limit"
    );
    let mut meta = Meta::default();
    if !epub {
        names.retain(|n| raster(n));
        names.sort_by(|a, b| natord::compare_ignore_case(a, b));
        meta.cover = names
            .iter()
            .find_map(|key| read(&mut z, key).and_then(decode_cover).ok());
        ensure!(meta.cover.is_some(), "no readable pages");
        for n in names {
            sink.chapter(&n, &n, "", &[], true)?;
        }
        return Ok(meta);
    }
    let entries = Entries::new(names.iter().map(String::as_str))?;
    let container = entries
        .lookup("META-INF/container.xml")
        .context("container")?;
    let container = text::xml(read(&mut z, container)?)?;
    let doc = Document::parse(&container)?;
    let opf = doc
        .descendants()
        .find(|n| n.has_tag_name("rootfile"))
        .and_then(|n| n.attribute("full-path"))
        .and_then(|path| entries.resolve("", path))
        .context("package")?;
    let raw = text::xml(read(&mut z, opf)?)?;
    let doc = Document::parse(&raw)?;
    let mut items = HashMap::new();
    let mut documents = HashSet::new();
    let mut explicit = Vec::new();
    let mut legacy = Vec::new();
    let mut guide = Vec::new();
    let mut likely = Vec::new();
    for n in doc.descendants().filter(|n| n.is_element()) {
        match n.tag_name().name() {
            "title" if meta.title.is_empty() => meta.title = value(n),
            "creator" => {
                if !meta.author.is_empty() {
                    meta.author.push_str(", ");
                }
                meta.author.push_str(&value(n));
            }
            "publisher" => meta.publisher = value(n),
            "language" => meta.language = value(n),
            "description" => meta.description = value(n),
            "identifier" => {
                let s = value(n);
                if s.to_lowercase().contains("isbn")
                    || n.attributes()
                        .any(|a| a.value().eq_ignore_ascii_case("isbn"))
                    || matches!(s.len(), 10 | 13)
                {
                    meta.isbn = s.rsplit(':').next().unwrap_or_default().to_owned();
                }
            }
            "meta"
                if n.attribute("name")
                    .is_some_and(|s| s.eq_ignore_ascii_case("cover")) =>
            {
                if let Some(content) = n.attribute("content") {
                    legacy.push(content.trim());
                }
            }
            "reference"
                if n.attribute("type")
                    .is_some_and(|s| s.eq_ignore_ascii_case("cover")) =>
            {
                if let Some(key) = n.attribute("href").and_then(|s| entries.resolve(opf, s)) {
                    guide.push(key);
                }
            }
            "meta" if n.attribute("property") == Some("rendition:layout") => {
                meta.fixed = value(n) == "pre-paginated"
            }
            "item" => {
                let Some(path) = n.attribute("href").and_then(|s| entries.resolve(opf, s)) else {
                    // Missing optional resources must not suppress other candidates.
                    // A missing spine document still fails below.
                    continue;
                };
                let id = n.attribute("id").unwrap_or_default();
                if n.attribute("properties")
                    .unwrap_or_default()
                    .split_whitespace()
                    .any(|s| s.eq_ignore_ascii_case("cover-image"))
                {
                    explicit.push(path);
                }
                if (id.to_ascii_lowercase().contains("cover")
                    || path.to_ascii_lowercase().contains("cover"))
                    && matches!(
                        n.attribute("media-type")
                            .unwrap_or_default()
                            .to_ascii_lowercase()
                            .as_str(),
                        "image/jpeg" | "image/png" | "image/webp" | "image/gif"
                    )
                {
                    likely.push(path);
                }
                if !id.is_empty() {
                    ensure!(items.insert(id, path).is_none(), "duplicate manifest id");
                    let is_document = match n.attribute("media-type") {
                        Some(mime) => matches!(
                            mime.trim().to_ascii_lowercase().as_str(),
                            "application/xhtml+xml" | "text/html" | "application/xml" | "text/xml"
                        ),
                        None => path.rsplit_once('.').is_some_and(|(_, ext)| {
                            matches!(
                                ext.to_ascii_lowercase().as_str(),
                                "xhtml" | "html" | "htm" | "xml"
                            )
                        }),
                    };
                    if is_document {
                        documents.insert(path);
                    }
                }
            }
            _ => {}
        }
    }
    let legacy = legacy
        .into_iter()
        .filter_map(|s| items.get(s).copied().or_else(|| entries.resolve(opf, s)));
    let manifest: HashSet<_> = items.values().copied().collect();
    let mut first = Vec::new();
    let mut later = Vec::new();
    let spine = doc.descendants().find(|n| n.has_tag_name("spine"));
    let toc_item = doc
        .descendants()
        .find(|n| {
            n.has_tag_name("item")
                && n.attribute("properties")
                    .unwrap_or_default()
                    .split_whitespace()
                    .any(|s| s == "nav")
        })
        .and_then(|n| n.attribute("id"));
    let ncx_item = spine.and_then(|n| n.attribute("toc")).or_else(|| {
        doc.descendants()
            .find(|n| n.attribute("media-type") == Some("application/x-dtbncx+xml"))
            .and_then(|n| n.attribute("id"))
    });
    // 目录损坏不影响读正文，章名退回正文标题。
    let toc = [toc_item, ncx_item]
        .into_iter()
        .flatten()
        .filter_map(|id| items.get(id))
        .find_map(|path| {
            let raw = text::xml(read(&mut z, path).ok()?).ok()?;
            let toc = chapter::toc(&Document::parse(&raw).ok()?, &|link| {
                entries.resolve(path, link).map(str::to_owned)
            });
            (!toc.is_empty()).then_some(toc)
        })
        .unwrap_or_default();
    let mut seen = HashSet::new();
    let mut titles = HashSet::new();
    let mut notes = epub_notes::Notes::default();
    for (chapter, n) in doc
        .descendants()
        .filter(|n| n.has_tag_name("itemref"))
        .enumerate()
    {
        let &key = items
            .get(n.attribute("idref").context("spine")?)
            .context("manifest")?;
        ensure!(seen.insert(key));
        let candidates = if seen.len() == 1 {
            &mut first
        } else {
            &mut later
        };
        if raster(key) {
            candidates.push(key);
            if mode != Import::NotesOnly {
                sink.chapter(key, key, "", &[], true)?;
            }
            continue;
        }
        let raw = text::xml(read(&mut z, key)?)?;
        let mut repaired = String::new();
        let x = parse_page(&raw, &mut repaired)?;
        let raw = x.input_text();
        let body = x
            .descendants()
            .find(|n| n.has_tag_name("body"))
            .unwrap_or(x.root_element());
        let links = epub_notes::references(body, key, &entries, &documents);
        if mode == Import::NotesOnly {
            if !links.is_empty()
                && let Some(stored) = sink.db.query_row(
                    "SELECT paragraphs_json FROM spine_items WHERE book_id=? AND ordinal=? AND href=?",
                    params![sink.id, chapter, key],
                    |row| row.get::<_, Option<String>>(0),
                ).optional()?.flatten()
                && let Ok(lines) = serde_json::from_str::<Vec<String>>(&stored)
            {
                notes.collect(chapter, body, links, &lines);
            }
            continue;
        }
        candidates.extend(image_links(body).filter_map(|src| entries.resolve(key, src)));
        let (paths, refs) = image_sources(key, body, &entries, Some(&manifest));
        let fragment = &raw[body.range()];
        let normalized = normalize_image_wrappers(fragment, body, &refs);
        let html = ps_reader_host::sanitize_images(&normalized, move |src| {
            refs.get(src).map(|i| format!("psimg:{i}"))
        });
        let lines = ps_reader_host::illustrated_lines(&html)
            .into_iter()
            .map(|(text, _)| text)
            .collect::<Vec<_>>();
        let own_title = x
            .descendants()
            .find(|n| n.has_tag_name("title") && n.parent().is_some_and(|p| p.has_tag_name("head")))
            .map(value)
            .filter(|t| !t.is_empty() && titles.insert(t.clone()));
        let title = toc
            .get(key)
            .and_then(|entries| chapter::title_from_toc(&x, entries))
            .or_else(|| chapter::heading(body))
            .or(own_title)
            .or_else(|| text::opening(&lines))
            .unwrap_or_else(|| key.to_owned());
        let spine = format!("{}-{}", sink.id, sink.n);
        notes.collect(chapter, body, links, &lines);
        sink.insert_clean(key, &title, &html, &lines, false)?;
        for (index, name) in paths.iter().enumerate() {
            sink.db.execute(
                "INSERT INTO spine_images(spine_id,ordinal,href) VALUES(?,?,?)",
                params![spine, index, name],
            )?;
        }
    }
    notes.insert(&mut z, &entries, sink)?;
    if mode == Import::NotesOnly {
        return Ok(meta);
    }
    meta.cover = find_cover(
        &mut z,
        &entries,
        explicit
            .into_iter()
            .chain(legacy)
            .chain(guide)
            .chain(first)
            .chain(likely)
            .chain(later)
            .chain(
                names
                    .iter()
                    .map(String::as_str)
                    .filter(|s| raster(s) && visible(s)),
            ),
    );
    Ok(meta)
}

fn image_sources(
    key: &str,
    body: roxmltree::Node<'_, '_>,
    entries: &Entries,
    manifest: Option<&HashSet<&str>>,
) -> (Vec<String>, HashMap<String, usize>) {
    let mut paths = Vec::new();
    let mut refs = HashMap::new();
    for src in image_links(body) {
        let Some(name) = entries.resolve(key, src) else {
            continue;
        };
        if manifest.is_none_or(|paths| paths.contains(name))
            && raster(name)
            && !refs.contains_key(src)
        {
            refs.insert(src.to_owned(), paths.len());
            paths.push(name.to_owned());
        }
    }

    (paths, refs)
}

fn normalize_image_wrappers(
    fragment: &str,
    body: roxmltree::Node<'_, '_>,
    refs: &HashMap<String, usize>,
) -> String {
    let base = body.range().start;
    let mut replacements = Vec::new();
    for image in body.descendants().filter(|node| node.has_tag_name("image")) {
        let Some(src) = image
            .attribute("href")
            .or_else(|| image.attribute(("http://www.w3.org/1999/xlink", "href")))
        else {
            continue;
        };
        if !refs.contains_key(src) {
            continue;
        }
        let target = image
            .ancestors()
            .find(|node| {
                node.has_tag_name("svg")
                    && node
                        .descendants()
                        .filter(|child| child.has_tag_name("image"))
                        .count()
                        == 1
            })
            .unwrap_or(image);
        let range = target.range();
        let start = range.start.saturating_sub(base);
        let end = range.end.saturating_sub(base);
        if end <= fragment.len()
            && start < end
            && !replacements
                .iter()
                .any(|(from, to, _)| *from < end && start < *to)
        {
            let escaped = src
                .replace('&', "&amp;")
                .replace('"', "&quot;")
                .replace('<', "&lt;");
            replacements.push((start, end, format!("<img src=\"{escaped}\"/>")));
        }
    }
    if replacements.is_empty() {
        return fragment.to_owned();
    }
    replacements.sort_by_key(|(start, _, _)| *start);
    let mut normalized = fragment.to_owned();
    for (start, end, replacement) in replacements.into_iter().rev() {
        normalized.replace_range(start..end, &replacement);
    }
    normalized
}

/// Older imports kept sanitized img tags but discarded their sources. Recover
/// only from the original matching XHTML body; never replace edited text.
pub fn repair_epub_images(p: &Partition, book: &str, file: &mut File) -> Result<()> {
    ensure!(p.scope == "device" && file.metadata()?.len() <= MAX);
    let mut z = ZipArchive::new(file)?;
    ensure!(z.len() <= 20000);
    let names: Vec<_> = z
        .file_names()
        .filter(|path| safe(path))
        .map(str::to_owned)
        .collect();
    let entries = Entries::new(names.iter().map(String::as_str))?;
    let documents: HashSet<_> = names
        .iter()
        .map(String::as_str)
        .filter(|path| {
            path.rsplit_once('.').is_some_and(|(_, ext)| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "xhtml" | "html" | "htm" | "xml"
                )
            })
        })
        .collect();
    let tx = p.db.unchecked_transaction()?;
    let rows=tx.prepare("SELECT id,href,ordinal,content_digest FROM spine_items WHERE book_id=? AND (instr(lower(html),'<img')>0 OR instr(lower(html),'<image')>0) AND instr(html,'psimg:')=0")?
        .query_map([book],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,usize>(2)?,r.get::<_,Option<String>>(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut total = 0;
    for (spine, key, ordinal, digest) in rows {
        let raw = String::from_utf8(read(&mut z, &key)?)?;
        total += raw.len() as u64;
        ensure!(total <= MAX);
        let mut repaired = String::new();
        let x = parse_page(&raw, &mut repaired)?;
        let raw = x.input_text();
        let body = x
            .descendants()
            .find(|n| n.has_tag_name("body"))
            .unwrap_or(x.root_element());
        let fragment = &raw[body.range()];
        if digest != Some(format!("{:x}", Sha256::digest(fragment))) {
            continue;
        }
        let (paths, refs) = image_sources(&key, body, &entries, None);
        if paths.is_empty() {
            continue;
        }
        let normalized = normalize_image_wrappers(fragment, body, &refs);
        let html = ps_reader_host::sanitize_images(&normalized, move |src| {
            refs.get(src).map(|i| format!("psimg:{i}"))
        });
        let lines = ps_reader_host::illustrated_lines(&html)
            .into_iter()
            .map(|(text, _)| text)
            .collect::<Vec<_>>();
        tx.execute(
            "UPDATE spine_items SET html=?,paragraphs_json=? WHERE id=?",
            params![html, serde_json::to_string(&lines)?, spine],
        )?;
        tx.execute("DELETE FROM spine_images WHERE spine_id=?", [&spine])?;
        for (index, name) in paths.iter().enumerate() {
            tx.execute(
                "INSERT INTO spine_images(spine_id,ordinal,href) VALUES(?,?,?)",
                params![spine, index, name],
            )?;
        }
        ps_db::index_chapter(&tx, book, ordinal, &lines)?;
        // Image repair can insert an empty line into the final spine text. Rebuild
        // its footnotes from the same final lines before committing the repair.
        tx.execute("DELETE FROM epub_notes WHERE spine_id=?", [&spine])?;
        let links = epub_notes::references(body, &key, &entries, &documents);
        let mut notes = epub_notes::Notes::default();
        notes.collect(ordinal, body, links, &lines);
        let sink = Sink::new(&tx, book)?;
        notes.insert(&mut z, &entries, &sink)?;
    }
    tx.commit()?;
    Ok(())
}
