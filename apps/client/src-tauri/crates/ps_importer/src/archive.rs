use super::*;
use roxmltree::Document;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use zip::ZipArchive;

pub(super) const MAX_ENTRIES: usize = 20_000;

pub(super) fn strip_prefix(mut name: &str) -> &str {
    while let Some(rest) = name.strip_prefix("./").or_else(|| name.strip_prefix(".\\")) {
        name = rest;
    }
    name
}

fn safe(s: &str) -> bool {
    let s = strip_prefix(s);
    relative(s) && !s.split(['/', '\\']).any(|p| matches!(p, ".." | "."))
}

fn relative(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with(['/', '\\'])
        && !s.contains('\0')
        && !matches!(s.as_bytes(), [drive, b':', ..] if drive.is_ascii_alphabetic())
}

fn visible(name: &str) -> bool {
    !strip_prefix(name)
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

pub(super) fn root_opf(name: &str) -> bool {
    let name = strip_prefix(name);
    visible(name)
        && !name.contains(['/', '\\'])
        && name
            .rsplit_once('.')
            .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("opf"))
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
            let path = strip_prefix(name).replace('\\', "/");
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
        // Literal ../ references between EPUB directories are valid. Decoding
        // may not introduce a new parent component.
        let parents = |s: &str| s.split(['/', '\\']).filter(|p| *p == "..").count();
        if decoded != raw && parents(&decoded) > parents(raw) {
            return None;
        }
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
    let mut pieces: Vec<_> = strip_prefix(opf).split(['/', '\\']).collect();
    pieces.pop();
    let path = strip_prefix(path);
    ensure!(relative(path) && !path.contains(":/") && !path.contains(":\\"));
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

pub(super) fn decode_markup(bytes: &[u8]) -> Cow<'_, str> {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    if let Ok(text) = std::str::from_utf8(bytes)
        && !text.contains('\0')
    {
        return Cow::Borrowed(text);
    }
    // Bound the encoding probe even for a large chapter with an ASCII preamble.
    let start = bytes
        .iter()
        .position(|b| !b.is_ascii() || *b == 0)
        .unwrap_or(0);
    let start = start.saturating_sub(64) & !1;
    let end = (start + 65536).min(bytes.len());
    detect_encoding(&bytes[start..end], end == bytes.len())
        .decode(bytes)
        .0
}

// HTML5 recovers named entities, HTML void tags and undeclared EPUB prefixes.
// Rebuild only the body markup needed by the XML image and footnote extractors.
// Neither DTDs nor publisher scripts are copied into the recovered document.
fn recover_html(raw: &str) -> String {
    use scraper::{ElementRef, Html, Node, Selector};

    fn escape(out: &mut String, value: &str) {
        for c in value.chars() {
            match c {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '"' => out.push_str("&quot;"),
                '\t' | '\n' | '\r' => out.push(c),
                '\0'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => out.push(' '),
                _ => out.push(c),
            }
        }
    }

    let page = Html::parse_document(raw);
    let body = page
        .select(&Selector::parse("body").unwrap())
        .next()
        .unwrap_or_else(|| page.root_element());
    let mut out = String::from(r#"<html xmlns:epub="http://www.idpf.org/2007/ops">"#);
    if let Some(title) = page
        .select(&Selector::parse("h1, title, h2").unwrap())
        .next()
    {
        out.push_str("<head><title>");
        for text in title.text() {
            escape(&mut out, text);
        }
        out.push_str("</title></head>");
    }
    let images = Selector::parse("img, image").unwrap();
    let mut pending = vec![(*body, false)];
    while let Some((node, closing)) = pending.pop() {
        if let Node::Text(text) = node.value() {
            escape(&mut out, text);
            continue;
        }
        let Some(el) = ElementRef::wrap(node) else {
            continue;
        };
        let tag = el.value().name();
        if closing {
            out.push_str("</");
            out.push_str(tag);
            out.push('>');
            continue;
        }
        if matches!(
            tag,
            "head" | "script" | "style" | "template" | "iframe" | "object" | "noscript"
        ) {
            continue;
        }
        if images.matches(&el) {
            // SVG xlink attributes have a namespace and the local name "href".
            if let Some(src) = el.attr("src").or_else(|| {
                el.value()
                    .attrs()
                    .find_map(|(name, v)| matches!(name, "href" | "xlink:href").then_some(v))
            }) {
                out.push_str("<img src=\"");
                escape(&mut out, src);
                out.push_str("\"/>");
            }
            continue;
        }
        // Unwrap SVG and vendor-specific prefixed elements. Keep the ordinary
        // HTML structure, including inline links for note alignment.
        if tag != "svg"
            && tag.starts_with(|c: char| c.is_ascii_alphabetic())
            && tag.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        {
            out.push('<');
            out.push_str(tag);
            for attr in ["id", "class", "role", "href", "epub:type"] {
                let value = el
                    .attr(attr)
                    .or_else(|| (attr == "epub:type").then(|| el.attr("ops:type")).flatten());
                if let Some(value) = value {
                    out.push(' ');
                    out.push_str(attr);
                    out.push_str("=\"");
                    escape(&mut out, value);
                    out.push('"');
                }
            }
            out.push('>');
            pending.push((node, true));
        }
        pending.extend(node.children().rev().map(|child| (child, false)));
    }
    out.push_str("</html>");
    out
}

pub(super) fn parse_page<'a>(raw: &'a str, repaired: &'a mut String) -> Result<Document<'a>> {
    if let Ok(doc) = Document::parse(raw) {
        return Ok(doc);
    }
    *repaired = recover_html(raw);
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

#[derive(Default)]
struct Rasters<'a> {
    declared: HashMap<&'a str, image::ImageFormat>,
    readable: HashMap<&'a str, bool>,
}

impl<'a> Rasters<'a> {
    fn from_manifest(doc: &Document, entries: &Entries<'a>, opf: &str) -> Self {
        let mut rasters = Self::default();
        for item in doc.descendants().filter(|n| {
            n.has_tag_name("item") && n.parent().is_some_and(|p| p.has_tag_name("manifest"))
        }) {
            let format = match item
                .attribute("media-type")
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase()
                .as_str()
            {
                "image/jpeg" => image::ImageFormat::Jpeg,
                "image/png" => image::ImageFormat::Png,
                "image/gif" => image::ImageFormat::Gif,
                "image/webp" => image::ImageFormat::WebP,
                _ => continue,
            };
            if let Some(path) = item
                .attribute("href")
                .and_then(|src| entries.resolve(opf, src))
            {
                rasters.declared.entry(path).or_insert(format);
            }
        }
        rasters
    }

    fn candidate(&self, key: &str) -> bool {
        raster(key) || self.declared.contains_key(key)
    }

    fn matches(&self, key: &str, bytes: &[u8]) -> bool {
        self.declared
            .get(key)
            .is_none_or(|&format| image::guess_format(bytes).ok() == Some(format))
    }

    // Validate before creating an image slot. Cache failures as well as
    // successes so repeated references do not repeatedly decode the picture.
    fn readable(&mut self, z: &mut ZipArchive<&mut File>, key: &'a str) -> bool {
        if let Some(&valid) = self.readable.get(key) {
            return valid;
        }
        let valid = self.candidate(key)
            && read(z, key)
                .is_ok_and(|bytes| self.matches(key, &bytes) && decode_raster(bytes).is_ok());
        self.readable.insert(key, valid);
        valid
    }
}

fn find_cover<'a>(
    z: &mut ZipArchive<&mut File>,
    entries: &Entries<'a>,
    rasters: &Rasters<'a>,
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
            if rasters.candidate(key) {
                if rasters.matches(key, &bytes)
                    && let Ok(img) = decode_cover(bytes)
                {
                    return Some(img);
                }
            } else if depth < 2 && image::guess_format(&bytes).is_err() {
                let raw = decode_markup(&bytes);
                let Ok(doc) = parse_page(&raw, &mut repaired) else {
                    continue;
                };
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

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Import {
    Pages,
    Epub,
    NotesOnly,
}

fn checked_names(z: &mut ZipArchive<&mut File>) -> Result<Vec<String>> {
    ensure!(z.len() <= MAX_ENTRIES);
    let mut total = 0u64;
    let mut names = Vec::new();
    for i in 0..z.len() {
        let mut entry = z.by_index(i)?;
        ensure!(
            !entry.is_symlink()
                && entry.enclosed_name().is_some()
                && (safe(entry.name()) || entry.is_dir() && strip_prefix(entry.name()).is_empty()),
            "unsafe zip entry"
        );
        total = total.checked_add(entry.size()).context("archive length")?;
        let ratio_limit = entry.compressed_size().saturating_mul(250);
        ensure!(
            total <= MAX
                && entry.size() <= PART
                && entry.size() <= ratio_limit.max(4 * 1024 * 1024),
            "expansion limit"
        );
        if entry.is_dir() {
            continue;
        }
        // Sparse XML is common. An already-compressed picture expanding at
        // this ratio must at least have a recognizable image signature.
        if raster(entry.name()) && entry.size() > ratio_limit.max(1024 * 1024) {
            let mut header = [0; 32];
            entry.read_exact(&mut header)?;
            ensure!(image::guess_format(&header).is_ok(), "expansion limit");
        }
        names.push(entry.name().to_owned());
    }
    Ok(names)
}

fn package_paths<'a>(
    z: &mut ZipArchive<&mut File>,
    entries: &Entries<'a>,
    names: &'a [String],
) -> Vec<&'a str> {
    let mut paths = Vec::new();
    if let Some(container) = entries.lookup("META-INF/container.xml")
        && let Ok(bytes) = read(z, container)
        && let Ok(doc) = Document::parse(&decode_markup(&bytes))
    {
        paths.extend(
            doc.descendants()
                .filter(|n| n.has_tag_name("rootfile"))
                .filter_map(|n| entries.resolve("", n.attribute("full-path")?)),
        );
    }
    paths.extend(names.iter().map(String::as_str).filter(|key| root_opf(key)));
    let mut seen = HashSet::new();
    paths.retain(|&path| seen.insert(path));
    paths
}

pub(super) fn parse(file: &mut File, sink: &mut Sink, mode: Import) -> Result<Meta> {
    let mut z = ZipArchive::new(file)?;
    let mut names = checked_names(&mut z)?;
    let mut meta = Meta::default();
    if mode == Import::Pages {
        names.retain(|n| visible(n) && raster(n));
        names.sort_by(|a, b| natord::compare_ignore_case(strip_prefix(a), strip_prefix(b)));
        // Decode the first page for the cover. For later pages only check
        // the reader's header limits, without allocating a pixel buffer.
        for n in names {
            let Ok(bytes) = read(&mut z, &n) else {
                continue;
            };
            if sink.n == 0 {
                let Ok(page) = decode_raster(bytes) else {
                    continue;
                };
                if thumbnail_height(&page, 480) <= 8192 {
                    meta.cover = Some(page);
                }
            } else if ps_reader_host::image_mime(&bytes).is_err() {
                continue;
            }
            sink.chapter(&n, &n, "", &[], true)?;
        }
        ensure!(sink.n > 0, "no readable pages");
        return Ok(meta);
    }
    let entries = Entries::new(names.iter().map(String::as_str))?;
    for opf in package_paths(&mut z, &entries, &names) {
        let Ok(bytes) = read(&mut z, opf) else {
            continue;
        };
        let raw = decode_markup(&bytes);
        let Ok(doc) = Document::parse(&raw) else {
            continue;
        };
        if doc.root_element().has_tag_name("package")
            && let Some(meta) = parse_package(&mut z, sink, mode, &names, &entries, opf, &doc)?
        {
            return Ok(meta);
        }
    }
    bail!("no readable EPUB package")
}

fn parse_package<'a>(
    z: &mut ZipArchive<&mut File>,
    sink: &mut Sink,
    mode: Import,
    names: &'a [String],
    entries: &Entries<'a>,
    opf: &'a str,
    doc: &Document,
) -> Result<Option<Meta>> {
    let mut meta = Meta::default();
    let mut rasters = Rasters::from_manifest(doc, entries, opf);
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
                    continue;
                };
                let id = n.attribute("id").unwrap_or_default();
                if !id.is_empty() && items.contains_key(id) {
                    continue;
                }
                if n.attribute("properties")
                    .unwrap_or_default()
                    .split_whitespace()
                    .any(|s| s.eq_ignore_ascii_case("cover-image"))
                {
                    explicit.push(path);
                }
                if (id.to_ascii_lowercase().contains("cover")
                    || path.to_ascii_lowercase().contains("cover"))
                    && rasters.declared.contains_key(path)
                {
                    likely.push(path);
                }
                if !id.is_empty() {
                    items.insert(id, path);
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
    let mut seen = HashSet::new();
    let mut notes = epub_notes::Notes::default();
    // Only open the auxiliary spine if the main spine yielded no usable
    // chapters. Notes-only repair follows the stored layout from either pass.
    for auxiliary in [false, true] {
        if auxiliary && mode != Import::NotesOnly && sink.n > 0 {
            break;
        }
        for n in doc.descendants().filter(|n| n.has_tag_name("itemref")) {
            let non_linear = n
                .attribute("linear")
                .is_some_and(|value| value.trim().eq_ignore_ascii_case("no"));
            if non_linear != auxiliary {
                continue;
            }
            let Some(&key) = n.attribute("idref").and_then(|id| items.get(id)) else {
                continue;
            };
            if !seen.insert(key) {
                continue;
            }
            let candidates = if sink.n == 0 { &mut first } else { &mut later };
            if rasters.candidate(key) {
                candidates.push(key);
                if mode != Import::NotesOnly && rasters.readable(z, key) {
                    sink.chapter(key, key, "", &[], true)?;
                }
                continue;
            }
            let Ok(bytes) = read(z, key) else { continue };
            if image::guess_format(&bytes).is_ok() {
                continue;
            }
            let raw = decode_markup(&bytes);
            let mut repaired = String::new();
            let Ok(x) = parse_page(&raw, &mut repaired) else {
                continue;
            };
            let body = x
                .descendants()
                .find(|n| n.has_tag_name("body"))
                .unwrap_or(x.root_element());
            let links = epub_notes::references(body, key, entries, &documents);
            if mode == Import::NotesOnly {
                // Older imports may have retained spacers or split inline runs.
                // Use their actual ordinal and paragraph layout without rewriting them.
                if links.is_empty() {
                    continue;
                }
                let stored = sink.db.query_row(
                    "SELECT ordinal,paragraphs_json FROM spine_items WHERE book_id=? AND href=?",
                    params![sink.id, key],
                    |row| Ok((row.get::<_, usize>(0)?, row.get::<_, Option<String>>(1)?)),
                ).optional()?;
                if let Some((chapter, Some(stored))) = stored {
                    let lines = serde_json::from_str::<Vec<String>>(&stored)
                        .context("stored EPUB paragraphs")?;
                    notes.collect(chapter, body, links, &lines);
                }
                continue;
            }
            let title = x
                .descendants()
                .filter(|n| n.has_tag_name("h1") || n.has_tag_name("title") || n.has_tag_name("h2"))
                .map(value)
                .find(|s| !s.is_empty())
                .unwrap_or_else(|| key.to_owned());
            candidates.extend(image_links(body).filter_map(|src| entries.resolve(key, src)));
            let (paths, refs) = image_sources(key, body, entries, |name| {
                // Preserve existing paragraph offsets for optional illustrations
                // in text chapters. Only verified images get a reader binding.
                manifest.contains(name) && (raster(name) || rasters.readable(z, name))
            });
            let fragment = &x.input_text()[body.range()];
            let normalized = normalize_image_wrappers(fragment, body, &refs);
            let html = ps_reader_host::sanitize_images(&normalized, move |src| {
                refs.get(src).map(|i| format!("psimg:{i}"))
            });
            let mut lines = Vec::new();
            let mut has_image = false;
            if paths.is_empty() {
                visit_blocks(&html, |block| {
                    if let TextBlock::Heading(text) | TextBlock::Paragraph(text) = block {
                        lines.push(text.to_owned());
                    }
                    Ok(())
                })?;
            } else {
                // The reader reconstructs image slots from this same sanitized HTML.
                for (text, image) in ps_reader_host::illustrated_lines(&html) {
                    if !has_image && let Some(index) = image {
                        has_image = paths
                            .get(index)
                            .is_some_and(|name| rasters.readable(z, name));
                    }
                    lines.push(text);
                }
            }
            if !has_image && !lines.iter().any(|s| has_visible_text(s)) {
                // Some EPUB 2 cover pages point at a single unlisted raster.
                // Only a known extension may qualify for this standalone fallback.
                let mut images = image_links(body);
                if let Some(name) = images.next().and_then(|src| entries.resolve(key, src))
                    && images.next().is_none()
                    && raster(name)
                    && !manifest.contains(name)
                    && seen.insert(name)
                    && rasters.readable(z, name)
                {
                    sink.chapter(name, &title, "", &[], true)?;
                }
                continue;
            }
            let spine = format!("{}-{}", sink.id, sink.n);
            notes.collect(sink.n, body, links, &lines);
            sink.chapter(key, &title, &html, &lines, false)?;
            for (index, name) in paths.iter().enumerate() {
                if !rasters.readable(z, name) {
                    continue;
                }
                sink.db.execute(
                    "INSERT INTO spine_images(spine_id,ordinal,href) VALUES(?,?,?)",
                    params![spine, index, name],
                )?;
            }
        }
    }
    if seen.is_empty() || mode != Import::NotesOnly && sink.n == 0 {
        return Ok(None);
    }
    notes.insert(z, entries, sink)?;
    if mode == Import::NotesOnly {
        return Ok(Some(meta));
    }
    meta.cover = find_cover(
        z,
        entries,
        &rasters,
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
                    .filter(|s| rasters.candidate(s) && visible(s)),
            ),
    );
    Ok(Some(meta))
}

fn image_sources<'a>(
    key: &str,
    body: roxmltree::Node<'_, '_>,
    entries: &Entries<'a>,
    mut allowed: impl FnMut(&'a str) -> bool,
) -> (Vec<&'a str>, HashMap<String, usize>) {
    let mut paths = Vec::new();
    let mut refs = HashMap::new();
    for src in image_links(body) {
        let Some(name) = entries.resolve(key, src) else {
            continue;
        };
        if !refs.contains_key(src) && allowed(name) {
            refs.insert(src.to_owned(), paths.len());
            paths.push(name);
        }
    }

    (paths, refs)
}

fn normalize_image_wrappers<'a>(
    fragment: &'a str,
    body: roxmltree::Node<'_, '_>,
    refs: &HashMap<String, usize>,
) -> Cow<'a, str> {
    if refs.is_empty() {
        return Cow::Borrowed(fragment);
    }
    let base = body.range().start;
    let mut normalized = String::new();
    let mut cursor = 0;
    // Replace the entire SVG once, in document order. An HTML img left
    // inside the SVG namespace may be discarded by the sanitizer.
    for node in body
        .descendants()
        .filter(|n| n.has_tag_name("svg") || n.has_tag_name("image"))
    {
        let range = node.range();
        let start = range.start - base;
        if start < cursor {
            continue;
        }
        normalized.push_str(&fragment[cursor..start]);
        for src in image_links(node).filter(|src| refs.contains_key(*src)) {
            let escaped = src
                .replace('&', "&amp;")
                .replace('"', "&quot;")
                .replace('<', "&lt;");
            normalized.push_str("<img src=\"");
            normalized.push_str(&escaped);
            normalized.push_str("\"/>");
        }
        cursor = range.end - base;
    }
    if cursor == 0 {
        return Cow::Borrowed(fragment);
    }
    normalized.push_str(&fragment[cursor..]);
    Cow::Owned(normalized)
}

/// Older imports kept sanitized img tags but discarded their sources. Recover
/// only from the original matching XHTML body; never replace edited text.
pub fn repair_epub_images(p: &Partition, book: &str, file: &mut File) -> Result<()> {
    ensure!(p.scope == "device" && file.metadata()?.len() <= MAX);
    let mut z = ZipArchive::new(file)?;
    let names = checked_names(&mut z)?;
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
    // Use the package that actually describes the stored chapters. An
    // earlier, well-formed but empty rootfile may have been skipped at import.
    let chapters: HashSet<_> = rows.iter().map(|row| row.1.as_str()).collect();
    let mut rasters = package_paths(&mut z, &entries, &names)
        .into_iter()
        .find_map(|opf| {
            let bytes = read(&mut z, opf).ok()?;
            let raw = decode_markup(&bytes);
            let doc = Document::parse(&raw).ok()?;
            let matches = doc.root_element().has_tag_name("package")
                && doc
                    .descendants()
                    .filter(|n| n.has_tag_name("item"))
                    .filter_map(|n| entries.resolve(opf, n.attribute("href")?))
                    .any(|path| chapters.contains(path));
            matches.then(|| Rasters::from_manifest(&doc, &entries, opf))
        })
        .unwrap_or_default();
    let mut total = 0;
    for (spine, key, ordinal, digest) in rows {
        let bytes = read(&mut z, &key)?;
        total += bytes.len() as u64;
        ensure!(total <= MAX);
        let raw = decode_markup(&bytes);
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
        let (paths, refs) =
            image_sources(&key, body, &entries, |name| rasters.readable(&mut z, name));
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
