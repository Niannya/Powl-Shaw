mod archive;
mod mobi;
use anyhow::{Context, Result, bail, ensure};
use ps_db::Partition;
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Cursor, Read, Seek, SeekFrom, Write},
    path::Path,
};
use tempfile::NamedTempFile;

pub const MAX: u64 = 512 * 1024 * 1024;
const PART: u64 = 32 * 1024 * 1024;
#[derive(Copy, Clone, PartialEq)]
pub enum Mode {
    Copy,
    Link,
}
#[derive(Default)]
struct Meta {
    title: String,
    author: String,
    description: String,
    publisher: String,
    language: String,
    isbn: String,
    cover: Option<Vec<u8>>,
    fixed: bool,
}
struct Sink<'a> {
    db: &'a Connection,
    id: &'a str,
    n: usize,
}
impl Sink<'_> {
    fn chapter(
        &mut self,
        key: &str,
        title: &str,
        html: &str,
        lines: &[String],
        comic: bool,
    ) -> Result<()> {
        ensure!(self.n < 100000);
        let digest = format!("{:x}", Sha256::digest(html));
        self.db.execute("INSERT INTO spine_items(id,book_id,ordinal,kind,title,href,stable_chapter_key,fts_rowid,html,paragraphs_json,content_digest) VALUES(?1,?2,?3,?4,?5,?6,?6,?3+1,?7,?8,?9)",params![format!("{}-{}",self.id,self.n),self.id,self.n,if comic{"comic_page"}else{"chapter"},title,key,ps_reader_host::sanitize(html),serde_json::to_string(lines)?,digest])?;
        ps_db::index_chapter(self.db, self.id, self.n, lines)?;
        self.n += 1;
        Ok(())
    }
    fn plain(&mut self, title: &str, lines: &[String]) -> Result<()> {
        let mut html = String::new();
        for line in lines {
            html.push_str("<p>");
            html.push_str(
                &line
                    .replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;"),
            );
            html.push_str("</p>");
        }
        self.chapter(&format!("ch-{}", self.n), title, &html, lines, false)
    }
}
fn encoding(file: &mut File) -> Result<&'static encoding_rs::Encoding> {
    use encoding_rs::*;
    let mut buf = [0; 65536];
    let n = file.read(&mut buf)?;
    file.rewind()?;
    let b = &buf[..n];
    if let Some((enc, _)) = Encoding::for_bom(b) {
        return Ok(enc);
    }
    for (offset, enc) in [(0, UTF_16BE), (1, UTF_16LE)] {
        if b.iter()
            .skip(offset)
            .step_by(2)
            .filter(|&&v| v == 0)
            .count()
            > n / 6
        {
            return Ok(enc);
        }
    }
    Ok(match std::str::from_utf8(b) {
        Err(e) if e.error_len().is_some() => GB18030,
        _ => UTF_8,
    })
}
fn text(file: &mut File, sink: &mut Sink, md: bool) -> Result<Meta> {
    let enc = encoding(file)?;
    let decoder = encoding_rs_io::DecodeReaderBytesBuilder::new()
        .encoding(Some(enc))
        .build(file);
    let mut reader = BufReader::new(decoder);
    let heading = regex::Regex::new(
        r"(?i)^(第[零〇两一二三四五六七八九十百千万0-9]+[部卷章节回篇]|chapter\s+\d+|序章|尾声)",
    )?;
    let mut title = String::new();
    let mut lines = Vec::new();
    let mut size = 0;
    loop {
        let mut buf = String::new();
        let len = reader.by_ref().take(1024 * 1024 + 1).read_line(&mut buf)?;
        if len == 0 {
            break;
        }
        ensure!(len <= 1024 * 1024, "line too long");
        let s = buf.trim();
        if s.is_empty() {
            continue;
        }
        let is_heading = s.len() < 300
            && (heading.is_match(s)
                || (md && s.starts_with('#') && s.trim_start_matches('#').starts_with(' ')));
        if (is_heading || size >= 1024 * 1024) && !lines.is_empty() {
            sink.plain(&title, &lines)?;
            lines.clear();
            size = 0;
        }
        if is_heading || title.is_empty() {
            title = s.trim_start_matches('#').trim().chars().take(100).collect();
        }
        lines.push(s.to_owned());
        size += len;
    }
    if !lines.is_empty() {
        sink.plain(&title, &lines)?;
    }
    Ok(Meta::default())
}

fn cover(bytes: Vec<u8>, dir: &Path, sink: &Sink) -> Result<()> {
    let mut r = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(12000);
    limits.max_image_height = Some(12000);
    limits.max_alloc = Some(128 << 20);
    r.limits(limits);
    let img = r.decode()?;
    let id = sink.id;
    for w in [240u32, 480] {
        let h = (u64::from(img.height()) * u64::from(w) / u64::from(img.width())).max(1);
        ensure!(h <= 8192);
        let name = format!("covers/{id}-{w}.png");
        let mut tmp = NamedTempFile::new_in(dir.join("covers"))?;
        img.resize_exact(w, h as u32, image::imageops::FilterType::Triangle)
            .write_to(&mut tmp, image::ImageFormat::Png)?;
        tmp.persist(dir.join(&name))?;
        sink.db.execute(
            "INSERT INTO cover_variants VALUES(?,?,?,?)",
            params![id, w, h, name],
        )?;
    }
    Ok(())
}

pub fn import(p: &mut Partition, path: &Path, mode: Mode) -> Result<String> {
    ensure!(p.scope == "device" && !path.is_symlink() && path.is_file());
    let path = path.canonicalize()?;
    let format = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_uppercase();
    ensure!(matches!(
        format.as_str(),
        "EPUB" | "TXT" | "MD" | "CBZ" | "ZIP" | "MOBI" | "AZW3"
    ));
    let mut input = File::open(&path)?;
    ensure!(input.metadata()?.len() <= MAX);
    let before = modified(&path)?;
    let mut copy = if mode == Mode::Copy {
        Some(NamedTempFile::new_in(p.dir.join("originals"))?)
    } else {
        None
    };
    let mut hash = Sha256::new();
    let mut size = 0u64;
    let mut buf = [0u8; 65536];
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        ensure!(size <= MAX);
        hash.update(&buf[..n]);
        if let Some(f) = &mut copy {
            f.write_all(&buf[..n])?;
        }
    }
    ensure!(
        modified(&path)? == before && size == input.metadata()?.len(),
        "file changed during import"
    );
    let mut id = format!("{:x}", hash.finalize());
    let identity = format!("sha256:{id}:{size}");
    let tx = p.db.transaction()?;
    let existing = tx
        .query_row(
            "SELECT id,availability FROM local_books WHERE stable_identity=?",
            [&identity],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    let restoring = existing.is_some();
    if let Some((found, status)) = existing {
        if status != "missing" {
            return Ok(found);
        }
        ensure!(ps_db::safe_key(&found));
        id = found;
        tx.execute("UPDATE local_books SET availability='ready',storage_mode=?,file_size_bytes=? WHERE id=?",params![if mode==Mode::Copy{"copy"}else{"link"},size,id])?;
    }
    let file = if let Some(ref mut tmp) = copy {
        tmp.as_file_mut()
    } else {
        &mut input
    };
    file.rewind()?;
    let stem = path.file_stem().context("filename")?.to_string_lossy();
    if !restoring {
        tx.execute("INSERT INTO local_books(id,source_kind,stable_identity,title,format,storage_mode,file_size_bytes,created_at,imported_at) VALUES(?,'local',?,?,?,?,?,unixepoch()*1000,unixepoch()*1000)",params![id,identity,stem,format,if mode==Mode::Copy{"copy"}else{"link"},size])?;
    }
    let mut sink = Sink {
        db: &tx,
        id: &id,
        n: 0,
    };
    let mut meta = match format.as_str() {
        "TXT" | "MD" => text(file, &mut sink, format == "MD")?,
        "MOBI" | "AZW3" => mobi::parse(file, &mut sink)?,
        _ => archive::parse(file, &mut sink, format == "EPUB")?,
    };
    ensure!(sink.n > 0, "no chapters");
    if meta.cover.is_none() {
        for ext in ["jpg", "png", "webp"] {
            let candidate = path.with_extension(ext);
            if candidate.is_file() && !candidate.is_symlink() && candidate.metadata()?.len() <= PART
            {
                meta.cover = Some(fs::read(candidate)?);
                break;
            }
        }
    }
    let has_cover = meta.cover.is_some();
    if let Some(bytes) = meta.cover {
        cover(bytes, &p.dir, &sink)?;
    }
    if !restoring {
        tx.execute("UPDATE local_books SET title=coalesce(nullif(?,''),title),author=?,description=?,publisher=?,language=?,isbn=?,cover_asset_id=CASE WHEN ? THEN id END,format=CASE WHEN ? THEN 'FIXED_EPUB' ELSE format END WHERE id=?",params![meta.title,meta.author,meta.description,meta.publisher,meta.language,meta.isbn,has_cover,meta.fixed,id])?;
    }
    ensure!(modified(&path)? == before, "file changed during import");
    let uri = if let Some(tmp) = copy {
        let rel = format!("originals/{id}.{format}");
        tmp.persist(p.dir.join(&rel))?;
        tx.execute("INSERT INTO assets(id,book_id,kind,relative_path,size,digest,mime,state) VALUES(?1,?1,'source_book',?2,?3,?4,'application/octet-stream','ready')",params![id,rel,size,identity])?;
        rel
    } else {
        path.to_str().context("path encoding")?.to_owned()
    };
    tx.execute(
        "INSERT INTO file_bindings(book_id,uri,fingerprint,modified_ns) VALUES(?,?,?,?)",
        params![id, uri, identity, modified(&path)?],
    )?;
    tx.commit()?;
    Ok(id)
}
fn modified(p: &Path) -> Result<i64> {
    Ok(p.metadata()?
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos()
        .try_into()?)
}
pub fn scan(p: &mut Partition, root: &Path) -> Result<Vec<String>> {
    ensure!(p.scope == "device");
    let root = root.canonicalize()?;
    let mut imported = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for e in fs::read_dir(&root)? {
        let e = e?;
        let path = e.path();
        if !e.file_type()?.is_file()
            || !matches!(
                path.extension()
                    .and_then(|v| v.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
                "epub" | "txt" | "md" | "cbz" | "zip" | "mobi" | "azw3"
            )
        {
            continue;
        }
        let uri = path.to_str().context("path")?;
        seen.insert(path.clone());
        let stamp = modified(&path)?;
        if p.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM file_bindings WHERE uri=? AND modified_ns=? AND status='ready')",
            params![uri, stamp],
            |r| r.get::<_, bool>(0),
        )? {
            continue;
        }
        let id = import(p, &path, Mode::Link)?;
        p.db.execute("UPDATE file_bindings SET status=CASE WHEN book_id=?1 THEN 'ready' ELSE 'changed' END,modified_ns=?2 WHERE uri=?3",params![id,stamp,uri])?;
        imported.push(id);
    }
    // Only mark missing after a complete enumeration. Offline volumes keep all rows.
    let links=p.db.prepare("SELECT uri FROM file_bindings f JOIN local_books b ON b.id=f.book_id WHERE b.storage_mode='link' AND f.status='ready'")?.query_map([],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    for uri in links {
        let path = Path::new(&uri);
        if path.parent() == Some(root.as_path()) && !seen.contains(path) && !path.try_exists()? {
            p.db.execute(
                "UPDATE file_bindings SET status='missing' WHERE uri=?",
                [uri],
            )?;
        }
    }
    p.db.execute(
        "INSERT OR REPLACE INTO watch_roots VALUES(?,?,unixepoch()*1000)",
        params![root.to_str(), modified(&root)?.to_string()],
    )?;
    Ok(imported)
}
