use super::*;
use roxmltree::Document;
use std::collections::{HashMap, HashSet};
use zip::ZipArchive;

fn safe(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('/')
        && !s.contains(['\\', ':', '\0'])
        && !s.split('/').any(|p| matches!(p, ".." | "."))
}
fn read(z: &mut ZipArchive<&mut File>, key: &str) -> Result<Vec<u8>> {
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
    let mut pieces: Vec<_> = opf.split('/').collect();
    pieces.pop();
    let href =
        percent_encoding::percent_decode_str(path.split('#').next().unwrap_or("")).decode_utf8()?;
    ensure!(!href.starts_with('/'));
    for part in href.split('/') {
        match part {
            ".." => {
                ensure!(pieces.pop().is_some());
            }
            "." => {}
            s => pieces.push(s),
        }
    }
    let name = pieces.join("/");
    ensure!(safe(&name));
    Ok(name)
}
fn value(n: roxmltree::Node) -> String {
    n.descendants()
        .filter(|c| c.is_text())
        .filter_map(|c| c.text())
        .collect::<String>()
        .trim()
        .to_owned()
}
pub(super) fn parse(file: &mut File, sink: &mut Sink, epub: bool) -> Result<Meta> {
    let mut z = ZipArchive::new(file)?;
    ensure!(z.len() <= 20000);
    let mut total = 0u64;
    let mut names = Vec::new();
    for i in 0..z.len() {
        let entry = z.by_index(i)?;
        ensure!(
            safe(entry.name()) && !entry.is_symlink() && entry.enclosed_name().is_some(),
            "unsafe zip entry"
        );
        total = total.checked_add(entry.size()).context("archive length")?;
        ensure!(
            total <= MAX
                && entry.size() <= PART
                && entry.size() <= entry.compressed_size().saturating_mul(250).max(1024 * 1024),
            "expansion limit"
        );
        if !entry.is_dir() {
            names.push(entry.name().to_owned());
        }
    }
    let mut meta = Meta::default();
    if !epub {
        names.retain(|n| {
            n.rsplit_once('.').is_some_and(|(_, ext)| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "png" | "jpeg" | "jpg" | "gif" | "webp"
                )
            })
        });
        names.sort_by(|a, b| natord::compare(a, b));
        meta.cover = Some(read(&mut z, names.first().context("no pages")?)?);
        for n in names {
            sink.chapter(&n, &n, "", &[], true)?;
        }
        return Ok(meta);
    }
    let container = String::from_utf8(read(&mut z, "META-INF/container.xml")?)?;
    let doc = Document::parse(&container)?;
    let opf = doc
        .descendants()
        .find(|n| n.has_tag_name("rootfile"))
        .and_then(|n| n.attribute("full-path"))
        .context("package")?;
    let raw = String::from_utf8(read(&mut z, opf)?)?;
    let doc = Document::parse(&raw)?;
    let mut items = HashMap::new();
    let mut legacy = None;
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
            "meta" if n.attribute("name") == Some("cover") => legacy = n.attribute("content"),
            "meta" if n.attribute("property") == Some("rendition:layout") => {
                meta.fixed = value(n) == "pre-paginated"
            }
            "item" => {
                let path = href(opf, n.attribute("href").context("href")?)?;
                if n.attribute("properties")
                    .unwrap_or_default()
                    .split_whitespace()
                    .any(|s| s == "cover-image")
                {
                    meta.cover = Some(read(&mut z, &path)?);
                }
                ensure!(
                    items
                        .insert(n.attribute("id").context("id")?, path)
                        .is_none()
                );
            }
            _ => {}
        }
    }
    if meta.cover.is_none()
        && let Some(key) = legacy.and_then(|id| items.get(id))
    {
        meta.cover = Some(read(&mut z, key)?);
    }
    let mut seen = HashSet::new();
    for n in doc.descendants().filter(|n| n.has_tag_name("itemref")) {
        let key = items
            .get(n.attribute("idref").context("spine")?)
            .context("manifest")?;
        ensure!(seen.insert(key));
        let raw = String::from_utf8(read(&mut z, key)?)?;
        let x = Document::parse(&raw)?;
        let title = x
            .descendants()
            .find(|n| n.has_tag_name("h1") || n.has_tag_name("title") || n.has_tag_name("h2"))
            .map(value)
            .unwrap_or_else(|| key.clone());
        let body = x
            .descendants()
            .find(|n| n.has_tag_name("body"))
            .unwrap_or(x.root_element());
        let lines: Vec<_> = body
            .descendants()
            .filter(|n| {
                n.is_text()
                    && !n
                        .ancestors()
                        .any(|a| a.has_tag_name("script") || a.has_tag_name("style"))
            })
            .map(value)
            .filter(|s| !s.is_empty())
            .collect();
        sink.chapter(key, &title, &raw[body.range()], &lines, false)?;
    }
    Ok(meta)
}
