mod archive;
pub use archive::repair_epub_images;
mod epub_notes;
mod mobi;
pub use mobi::read_mobi_image;
mod txt;
use anyhow::{Context, Result, bail, ensure};
use ps_db::Partition;
use ps_reader_host::{MAX_IMAGE_DIMENSION, image_pixels};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Cursor, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
pub use txt::reload_txt_encoding;

pub const MAX: u64 = 512 * 1024 * 1024;
const PART: u64 = 32 * 1024 * 1024;
#[derive(Copy, Clone, PartialEq)]
pub enum Mode {
    Copy,
    Link,
}

enum TextBlock<'a> {
    Paragraph(&'a str),
    Heading(&'a str),
    PageBreak,
    ImageRecord(u16),
}

// Walk both edges of a block so that inline runs stay together and text
// immediately following a closing tag starts a new paragraph. No recursion
// on publisher-controlled nesting depth.
fn visit_blocks(html: &str, mut visit: impl FnMut(TextBlock<'_>) -> Result<()>) -> Result<()> {
    use scraper::{Html, Node};
    let doc = Html::parse_document(html);
    let mut pending = vec![(*doc.root_element(), false)];
    let mut buf = String::new();
    let mut heading = false;
    fn flush(
        buf: &mut String,
        heading: bool,
        visit: &mut impl FnMut(TextBlock<'_>) -> Result<()>,
    ) -> Result<()> {
        let text = buf.trim();
        if has_visible_text(text) {
            visit(if heading {
                TextBlock::Heading(text)
            } else {
                TextBlock::Paragraph(text)
            })?;
        }
        buf.clear();
        Ok(())
    }
    while let Some((node, closing)) = pending.pop() {
        match node.value() {
            Node::Text(t) => buf.push_str(t),
            Node::Element(el) => {
                let tag = el.name();
                if matches!(
                    tag,
                    "head"
                        | "script"
                        | "style"
                        | "iframe"
                        | "object"
                        | "template"
                        | "noscript"
                        | "svg"
                ) {
                    continue;
                }
                if tag == "img"
                    && let Some(index) = el
                        .attr("recindex")
                        // In unquoted recindex=1/> the HTML parser includes
                        // the closing slash in the attribute value.
                        .and_then(|v| v.trim().trim_end_matches('/').parse::<u16>().ok())
                    && index > 0
                {
                    visit(TextBlock::ImageRecord(index))?;
                }
                let is_heading = matches!(tag, "h1" | "h2" | "h3" | "h4" | "h5" | "h6");
                let page = tag == "mbp:pagebreak";
                let block = is_heading
                    || page
                    || matches!(
                        tag,
                        "p" | "div"
                            | "li"
                            | "blockquote"
                            | "pre"
                            | "br"
                            | "hr"
                            | "aside"
                            | "figure"
                            | "figcaption"
                            | "dd"
                            | "dt"
                            | "tr"
                            | "section"
                            | "article"
                    );
                if block {
                    flush(&mut buf, heading, &mut visit)?;
                    if page {
                        visit(TextBlock::PageBreak)?;
                    }
                    heading = is_heading && !closing;
                }
                if !closing {
                    if block {
                        pending.push((node, true));
                    }
                    pending.extend(node.children().rev().map(|child| (child, false)));
                }
            }
            _ => {}
        }
    }
    flush(&mut buf, heading, &mut visit)
}

fn has_visible_text(text: &str) -> bool {
    text.chars()
        .any(|c| !c.is_whitespace() && !matches!(c, '\u{200b}' | '\u{feff}' | '\u{2060}'))
}

#[derive(Default)]
struct Meta {
    title: String,
    author: String,
    description: String,
    publisher: String,
    language: String,
    isbn: String,
    cover: Option<image::DynamicImage>,
    fixed: bool,
}
struct Sink<'a> {
    db: &'a Connection,
    index_line: rusqlite::Statement<'a>,
    id: &'a str,
    n: usize,
}

struct StagedFile {
    temp: NamedTempFile,
    relative_path: String,
}
impl<'a> Sink<'a> {
    fn new(db: &'a Connection, id: &'a str) -> Result<Self> {
        Ok(Self {
            db,
            index_line: db.prepare(
                "INSERT INTO chapter_fts(book_id,ordinal,paragraph,body) VALUES(?,?,?,?)",
            )?,
            id,
            n: 0,
        })
    }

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
        let clean = ps_reader_host::sanitize_images(html, |src| {
            ps_reader_host::image_index(src).map(|i| format!("psimg:{i}"))
        });
        self.db.execute("INSERT INTO spine_items(id,book_id,ordinal,kind,title,href,stable_chapter_key,fts_rowid,html,paragraphs_json,content_digest) VALUES(?1,?2,?3,?4,?5,?6,?6,?3+1,?7,?8,?9)",params![format!("{}-{}",self.id,self.n),self.id,self.n,if comic{"comic_page"}else{"chapter"},title,key,clean,serde_json::to_string(lines)?,digest])?;
        // Empty comic pages have a spine entry but no searchable paragraphs.
        for (paragraph, line) in lines.iter().enumerate() {
            if comic && line.trim().is_empty() {
                continue;
            }
            self.index_line
                .execute(params![self.id, self.n, paragraph, line])?;
        }
        self.n += 1;
        Ok(())
    }
    fn plain_html(lines: &[String]) -> String {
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
        html
    }
    fn plain(&mut self, title: &str, lines: &[String]) -> Result<()> {
        let html = Self::plain_html(lines);
        self.chapter(&format!("ch-{}", self.n), title, &html, lines, false)
    }
}
// Big5 and Shift-JIS byte pairs can also be legal GB18030. Prefer a clean
// decode, then use common prose, punctuation and kana to break ties. GB18030
// remains the default for ambiguous samples (and covers GBK).
fn prose_score(text: &str, reward_kana: bool) -> i32 {
    let mut score = 0;
    for c in text.chars().filter(|c| !c.is_ascii()) {
        score += match c {
            '\u{fffd}' => -100,
            '\u{e000}'..='\u{f8ff}' => -10,
            '\u{ff61}'..='\u{ff9f}' => -1,
            '。' | '，' | '、' | '！' | '？' | '「' | '」' | '《' | '》' | '：' | '　' => {
                5
            }
            'ぁ'..='ん' | 'ァ'..='ヶ' if reward_kana => 4,
            'ぁ'..='ん' | 'ァ'..='ヶ' => 1,
            '第' | '章' | '卷' | '回' | '節' | '节' | '幕' | '序' | '楔' | '尾' | '番' => {
                8
            }
            '一' | '二' | '三' | '十' | '的' | '是' | '了' | '在' | '我' | '你' | '他' | '她'
            | '有' | '不' | '人' | '这' | '這' | '個' | '个' | '就' | '也' | '好' | '和' | '来'
            | '來' | '到' | '說' | '说' | '中' | '文' | '日' | '本' | '語' | '天' | '大' | '小'
            | '时' | '時' | '子' | '上' | '下' | '然' | '看' | '着' | '裡' | '里' | '們' | '们'
            | '會' | '会' | '得' | '為' | '为' | '能' | '都' => 4,
            '\u{3400}'..='\u{9fff}' | '\u{20000}'..='\u{323af}' => 1,
            _ => 0,
        }
    }
    score
}

fn detect_encoding(b: &[u8], complete: bool) -> &'static encoding_rs::Encoding {
    // Archive markup can contain long runs of tags. Keep its original probe.
    if let Some((enc, _)) = encoding_rs::Encoding::for_bom(b) {
        return enc;
    }
    if let Some(enc) = nul_encoding(b) {
        return enc;
    }
    if valid_utf8(b, complete) {
        return encoding_rs::UTF_8;
    }
    legacy_encoding(b, complete).0
}

fn nul_encoding(b: &[u8]) -> Option<&'static encoding_rs::Encoding> {
    use encoding_rs::{UTF_16BE, UTF_16LE};
    for (offset, enc) in [(0, UTF_16BE), (1, UTF_16LE)] {
        if b.iter()
            .skip(offset)
            .step_by(2)
            .filter(|&&v| v == 0)
            .count()
            > b.len() / 6
        {
            return Some(enc);
        }
    }
    None
}

fn valid_utf8(b: &[u8], complete: bool) -> bool {
    !std::str::from_utf8(b).is_err_and(|e| complete || e.error_len().is_some())
}

fn legacy_encoding(b: &[u8], complete: bool) -> (&'static encoding_rs::Encoding, i32, bool) {
    use encoding_rs::{BIG5, GB18030, SHIFT_JIS};
    let mut best = GB18030;
    let mut best_score = (false, i32::MIN);
    let mut confidence = 0;
    let mut clean = false;
    let mut sample = String::with_capacity(b.len() * 4 + 16);
    for enc in [GB18030, BIG5, SHIFT_JIS] {
        sample.clear();
        let mut decoder = enc.new_decoder_without_bom_handling();
        // Do not count a multibyte character cut by the sample boundary as a
        // decoding error. The full file is decoded separately from byte zero.
        let (_, _, errors) = decoder.decode_to_string(b, &mut sample, complete);
        let score = (!errors, prose_score(&sample, true));
        if score > best_score {
            best = enc;
            best_score = score;
            confidence = score.1;
            clean = !errors && !sample.chars().any(txt::invalid_text_char);
            if clean {
                // A pair of arbitrary bytes can score as one Han character.
                // Protect that baseline and give predominantly ASCII text
                // extra weight only when comparing against UTF-16.
                let pairs = b.len() / 2;
                let ascii = sample.bytes().filter(u8::is_ascii).count();
                let credit = if ascii * 3 >= b.len() * 2 {
                    ascii
                } else {
                    ascii / 2
                };
                confidence = confidence.max(pairs as i32) + credit as i32;
            }
        }
    }
    (best, confidence, clean)
}

fn text_reader<'a>(
    file: &'a mut File,
    encoding: Option<&'static encoding_rs::Encoding>,
) -> Result<impl BufRead + 'a> {
    let mut buf = [0; 65536];
    let mut remaining = file.metadata()?.len();
    let enc = loop {
        if let Some(forced) = encoding {
            break forced;
        }
        let n = remaining.min(buf.len() as u64) as usize;
        let sample = &mut buf[..n];
        file.read_exact(sample)?;
        if n as u64 == remaining || !sample.is_ascii() || sample.contains(&0) {
            break txt::detect_encoding(sample, remaining);
        }
        remaining -= n as u64;
    };
    file.rewind()?;
    let decoder = encoding_rs_io::DecodeReaderBytesBuilder::new()
        .encoding(Some(enc))
        .strip_bom(true)
        .build(file);
    Ok(BufReader::new(decoder))
}

fn text(
    file: &mut File,
    sink: &mut Sink,
    encoding: Option<&'static encoding_rs::Encoding>,
    layout: Option<&[(usize, usize, String)]>,
) -> Result<Meta> {
    let mut reader = txt::TextLines::new(text_reader(file, encoding)?);
    let mut title = String::new();
    if let Some(layout) = layout {
        for (index, (ordinal, count, key)) in layout.iter().enumerate() {
            ensure!(*ordinal == index && *count > 0, "invalid TXT layout");
            let lines = reader.chapter(*count, &mut title)?;
            let html = Sink::plain_html(&lines);
            sink.chapter(key, &title, &html, &lines, false)?;
        }
        ensure!(reader.next()?.is_none(), "TXT layout changed");
        return Ok(Meta::default());
    }
    let heading = regex::Regex::new(
        r"(?i)^(第\s*[零〇两兩一二三四五六七八九十百千万萬0-9０-９]+\s*[部卷章节節回篇幕]|chapter\s+(?:\d+|[ivxlcdm]+\b)|序章|楔子|尾[声聲]|番外|#{1,6}\s+\S)",
    )?;
    let mut lines = Vec::new();
    let mut size = 0;
    while let Some(line) = reader.next()? {
        let s = &line.text;
        let is_heading = !line.continuation && s.len() < 300 && heading.is_match(s);
        if (is_heading || size >= 1024 * 1024) && !lines.is_empty() {
            sink.plain(&title, &lines)?;
            lines.clear();
            size = 0;
        }
        if is_heading || title.is_empty() {
            title = s.trim_start_matches('#').trim().chars().take(100).collect();
        }
        lines.push(line.text);
        size += line.len;
    }
    if !lines.is_empty() {
        sink.plain(&title, &lines)?;
    }
    Ok(Meta::default())
}

// Decode before committing to a candidate. A bad optional picture must not
// discard the book, and a plausible file signature alone isn't enough.
fn decode_raster(bytes: Vec<u8>) -> Result<image::DynamicImage> {
    use image::ImageDecoder;
    ps_reader_host::image_mime(&bytes)?;
    let mut r = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_DIMENSION);
    limits.max_image_height = Some(MAX_IMAGE_DIMENSION);
    limits.max_alloc = Some(128 << 20);
    r.limits(limits.clone());
    let mut decoder = r.into_decoder()?;
    let (width, height) = decoder.dimensions();
    image_pixels(width, height)?;
    limits.reserve(decoder.total_bytes())?;
    decoder.set_limits(limits)?;
    let orientation = decoder
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = image::DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);
    Ok(img)
}

fn decode_cover(bytes: Vec<u8>) -> Result<image::DynamicImage> {
    let img = decode_raster(bytes)?;
    ensure!(thumbnail_height(&img, 480) <= 8192);
    Ok(img)
}

fn thumbnail_height(img: &image::DynamicImage, width: u32) -> u32 {
    // Round the source aspect ratio independently for each variant.
    ((width * img.height() + img.width() / 2) / img.width()).max(1)
}

fn cover(
    img: image::DynamicImage,
    dir: &Path,
    id: &str,
    restore_suffix: Option<&str>,
) -> Result<Vec<(StagedFile, u32, u32)>> {
    let mut staged = Vec::with_capacity(2);
    for w in [240u32, 480] {
        let h = thumbnail_height(&img, w);
        let name = restore_suffix.map_or_else(
            || format!("covers/{id}-{w}.png"),
            |suffix| format!("covers/{id}-{w}-{suffix}.png"),
        );
        let mut tmp = NamedTempFile::new_in(dir.join("covers"))?;
        img.resize_exact(w, h, image::imageops::FilterType::Triangle)
            .write_to(&mut tmp, image::ImageFormat::Png)?;
        tmp.as_file().sync_all()?;
        staged.push((
            StagedFile {
                temp: tmp,
                relative_path: name,
            },
            w,
            h,
        ));
    }
    Ok(staged)
}

fn managed_paths(tx: &Connection, dir: &Path, id: &str) -> Result<Vec<String>> {
    let mut paths = tx
        .prepare(
            "SELECT relative_path FROM pending_unlinks
             WHERE book_id=? AND (relative_path LIKE 'originals/%' OR relative_path LIKE 'covers/%')
             UNION SELECT relative_path FROM assets
             WHERE book_id=? AND relative_path LIKE 'originals/%'
             UNION SELECT relative_path FROM cover_variants WHERE book_id=?",
        )?
        .query_map(params![id, id, id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (directory, prefix, suffix) in [
        ("covers", format!("{id}-"), ".png"),
        ("originals", format!("{id}."), ""),
    ] {
        let folder = dir.join(directory);
        if !folder.is_dir() {
            continue;
        }
        for entry in fs::read_dir(&folder)? {
            let path = entry?.path();
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if path.is_file() && name.starts_with(&prefix) && name.ends_with(suffix) {
                let relative = format!("{directory}/{name}");
                if !paths.contains(&relative) {
                    paths.push(relative);
                }
            }
        }
    }
    Ok(paths)
}

fn persist_staged_files(dir: &Path, staged: Vec<StagedFile>) -> Result<Vec<PathBuf>> {
    let mut persisted = Vec::with_capacity(staged.len());
    for StagedFile {
        temp,
        relative_path,
    } in staged
    {
        let path = dir.join(relative_path);
        match temp.persist(&path) {
            Ok(_) => persisted.push(path),
            Err(error) => {
                for path in &persisted {
                    let _ = fs::remove_file(path);
                }
                return Err(error.error.into());
            }
        }
    }
    Ok(persisted)
}

fn remove_persisted_files(paths: &[PathBuf]) {
    for path in paths {
        let _ = fs::remove_file(path);
    }
}

fn unlink_superseded_files(
    dir: &Path,
    superseded: &[String],
    retained: Option<&Path>,
) -> Result<()> {
    for relative in superseded {
        let path = dir.join(relative);
        let keep = retained.is_some_and(|input| {
            path == input || path.canonicalize().is_ok_and(|resolved| resolved == input)
        });
        if keep {
            continue;
        }
        if path.try_exists()? {
            ensure!(path.is_file(), "generated asset is not a file");
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

pub fn import(p: &mut Partition, path: &Path, mode: Mode) -> Result<String> {
    ensure!(p.scope == "device" && !path.is_symlink() && path.is_file());
    let path = path.canonicalize()?;
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_uppercase();
    let mut input = File::open(&path)?;
    let file_size = input.metadata()?.len();
    ensure!(file_size > 0, "import_empty_file");
    ensure!(file_size <= MAX, "import_file_too_large");
    let format = sniff_format(&mut input, &extension)?;
    input.rewind()?;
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
    let restore_suffix = restoring.then(|| {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        format!("restore-{}-{nanos}", std::process::id())
    });
    let mut superseded = Vec::new();
    let retained = (mode == Mode::Link).then_some(path.clone());
    let mut restore_layout = None;
    if let Some((found, status)) = existing {
        if status != "missing" {
            // An explicit re-import can fill in an older book's missing mappings.
            // Never replace its spine, text, FTS rows, bindings or reader state.
            if status == "ready"
                && format == "EPUB"
                && !tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM epub_notes WHERE book_id=?)",
                    [&found],
                    |r| r.get::<_, bool>(0),
                )?
            {
                let file = copy.as_mut().map_or(&mut input, |tmp| tmp.as_file_mut());
                file.rewind()?;
                archive::parse(
                    file,
                    &mut Sink::new(&tx, &found)?,
                    archive::Import::NotesOnly,
                )?;
                tx.commit()?;
            }
            return Ok(found);
        }
        ensure!(ps_db::safe_key(&found));
        id = found;
        superseded = managed_paths(&tx, &p.dir, &id)?;
        if format == "TXT" {
            let layout = txt::chapter_layout(&tx, &id)?;
            if !layout.is_empty() {
                restore_layout = Some(layout);
            }
        }
        tx.execute("DELETE FROM cover_variants WHERE book_id=?", [&id])?;
        // Both FTS keys are UNINDEXED. Only a full rebuild needs this scan.
        // Single-chapter repairs still use ps_db::index_chapter in archive.rs.
        tx.execute("DELETE FROM chapter_fts WHERE book_id=?", [&id])?;
        tx.execute("DELETE FROM spine_items WHERE book_id=?", [&id])?;
        // A missing book may still have its previous binding and source row.
        // Rebuild those in the same transaction without touching reader data.
        tx.execute("DELETE FROM file_bindings WHERE book_id=?", [&id])?;
        tx.execute(
            "DELETE FROM assets WHERE id=?1 AND book_id=?1 AND kind='source_book'",
            [&id],
        )?;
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
    let mut sink = Sink::new(&tx, &id)?;
    let mut meta = match format.as_str() {
        "TXT" if restoring => {
            let saved: Option<String> = tx.query_row(
                "SELECT txt_encoding FROM local_books WHERE id=?",
                [&id],
                |row| row.get(0),
            )?;
            text(
                file,
                &mut sink,
                txt::encoding(saved.as_deref().unwrap_or("auto"))?,
                restore_layout.as_deref(),
            )?
        }
        "TXT" | "MD" => text(file, &mut sink, None, None)?,
        "MOBI" | "AZW3" => mobi::parse(file, &mut sink)?,
        "EPUB" => archive::parse(file, &mut sink, archive::Import::Epub)?,
        _ => archive::parse(file, &mut sink, archive::Import::Pages)?,
    };
    ensure!(sink.n > 0, "no chapters");
    if meta.cover.is_none() {
        for ext in ["jpg", "jpeg", "png", "webp", "gif"] {
            let candidate = path.with_extension(ext);
            if candidate.is_file() && !candidate.is_symlink() && candidate.metadata()?.len() <= PART
            {
                meta.cover = fs::read(candidate).ok().and_then(|b| decode_cover(b).ok());
                if meta.cover.is_some() {
                    break;
                }
            }
        }
    }
    let has_cover = meta.cover.is_some();
    let mut staged = Vec::new();
    if let Some(img) = meta.cover {
        for (file, width, height) in cover(img, &p.dir, &id, restore_suffix.as_deref())? {
            tx.execute(
                "INSERT INTO cover_variants VALUES(?,?,?,?)",
                params![id, width, height, file.relative_path],
            )?;
            staged.push(file);
        }
    }
    drop(sink);
    if !restoring {
        tx.execute("UPDATE local_books SET title=coalesce(nullif(?,''),title),author=?,description=?,publisher=?,language=?,isbn=?,cover_asset_id=CASE WHEN ? THEN id END,format=CASE WHEN ? THEN 'FIXED_EPUB' ELSE format END WHERE id=?",params![meta.title,meta.author,meta.description,meta.publisher,meta.language,meta.isbn,has_cover,meta.fixed,id])?;
    }
    ensure!(modified(&path)? == before, "file changed during import");
    let uri = if let Some(tmp) = copy {
        let rel = restore_suffix.as_ref().map_or_else(
            || format!("originals/{id}.{format}"),
            |suffix| format!("originals/{id}.{suffix}.{format}"),
        );
        tmp.as_file().sync_all()?;
        staged.push(StagedFile {
            temp: tmp,
            relative_path: rel.clone(),
        });
        tx.execute("INSERT INTO assets(id,book_id,kind,relative_path,size,digest,mime,state) VALUES(?1,?1,'source_book',?2,?3,?4,'application/octet-stream','ready')",params![id,rel,size,identity])?;
        rel
    } else {
        path.to_str().context("path encoding")?.to_owned()
    };
    tx.execute(
        "INSERT INTO file_bindings(book_id,uri,fingerprint,modified_ns) VALUES(?,?,?,?)",
        params![id, uri, identity, before],
    )?;
    drop(input);
    let persisted = persist_staged_files(&p.dir, staged)?;
    if let Err(error) = tx.commit() {
        remove_persisted_files(&persisted);
        return Err(error.into());
    }
    unlink_superseded_files(&p.dir, &superseded, retained.as_deref())?;
    Ok(id)
}
fn modified(p: &Path) -> Result<i64> {
    Ok(p.metadata()?
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos()
        .try_into()?)
}

fn text_sniff(bytes: &[u8], size: u64) -> bool {
    let complete = bytes.len() as u64 == size;
    let enc = txt::detect_encoding(bytes, size);
    if bytes.is_empty()
        || bytes.contains(&0) && enc != encoding_rs::UTF_16LE && enc != encoding_rs::UTF_16BE
    {
        return false;
    }
    let mut decoded = String::with_capacity(bytes.len() * 4 + 16);
    let (_, _, errors) = enc
        .new_decoder()
        .decode_to_string(bytes, &mut decoded, complete);
    if errors {
        return false;
    }
    let total = decoded.chars().count().max(1);
    let controls = decoded
        .chars()
        .filter(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t' | '\u{feff}'))
        .count();
    controls * 20 < total
}

fn sniff_format(file: &mut File, extension: &str) -> Result<String> {
    file.rewind()?;
    let size = file.metadata()?.len();
    let mut bytes = vec![0; size.min(1024 * 1024) as usize];
    file.read_exact(&mut bytes)?;
    ensure!(!bytes.is_empty(), "import_empty_file");
    if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") {
        file.rewind()?;
        let mut archive = zip::ZipArchive::new(file)?;
        ensure!(archive.len() <= archive::MAX_ENTRIES);
        let mut has_images = false;
        let mut has_package = false;
        let mut mimetype = None;
        for key in archive.file_names() {
            let name = archive::strip_prefix(key)
                .replace('\\', "/")
                .to_ascii_lowercase();
            if name == "meta-inf/container.xml" || archive::root_opf(&name) {
                has_package = true;
                break;
            }
            if name == "mimetype" {
                mimetype = Some(key.to_owned());
            }
            if archive::raster(&name) {
                has_images = true;
            }
        }
        let mut mime = Vec::new();
        if !has_package && let Some(key) = mimetype {
            archive.by_name(&key)?.take(128).read_to_end(&mut mime)?;
        }
        return Ok(
            if has_package || mime.trim_ascii() == b"application/epub+zip" {
                "EPUB"
            } else if has_images && extension != "ZIP" {
                "CBZ"
            } else {
                "ZIP"
            }
            .into(),
        );
    }
    if bytes.len() >= 68 && &bytes[60..68] == b"BOOKMOBI" {
        return Ok(if extension == "AZW3" { "AZW3" } else { "MOBI" }.into());
    }
    // Check both binary formats before trusting a text extension. A damaged
    // byte in a labelled text file can still be corrected on manual reload.
    ensure!(
        matches!(extension, "TXT" | "MD") || text_sniff(&bytes, size),
        "import_unsupported_format"
    );
    Ok(if extension == "MD" { "MD" } else { "TXT" }.into())
}

pub fn scan(p: &mut Partition, root: &Path) -> Result<Vec<String>> {
    ensure!(p.scope == "device");
    let root = root.canonicalize()?;
    let mut imported = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut first_error = None;
    for e in fs::read_dir(&root)? {
        let e = e?;
        let path = e.path();
        if !e.file_type()?.is_file() {
            continue;
        }
        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(
            extension.as_str(),
            "" | "bin" | "dat" | "epub" | "txt" | "md" | "cbz" | "zip" | "mobi" | "azw3"
        ) {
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
        let id = match import(p, &path, Mode::Link) {
            Ok(id) => id,
            Err(error) => {
                first_error.get_or_insert(error);
                continue;
            }
        };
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
    if imported.is_empty()
        && let Some(error) = first_error
    {
        return Err(error);
    }
    Ok(imported)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comic_pages_keep_spine_positions_without_indexing_blank_text() -> Result<()> {
        let root = tempfile::tempdir()?;
        let p = Partition::open(root.path(), "device")?;
        p.db.execute(
            "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
             VALUES('comic','local','comic','comic','CBZ',0)",
            [],
        )?;
        let mut sink = Sink::new(&p.db, "comic")?;
        sink.chapter("a", "a", "", &[], true)?;
        sink.chapter("b", "b", "", &["  ".into(), "caption".into()], true)?;
        assert_eq!(sink.n, 2);
        let indexed: (usize, usize, usize) = p.db.query_row(
            "SELECT count(*),min(ordinal),min(paragraph) FROM chapter_fts WHERE book_id='comic'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        assert_eq!(indexed, (1, 1, 1));
        Ok(())
    }

    #[test]
    fn full_import_replaces_only_the_missing_books_index() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut p = Partition::open(root.path(), "device")?;
        let source = root.path().join("book.txt");
        fs::write(
            &source,
            "Chapter 1\nfirst paragraph\nChapter 2\nlast paragraph",
        )?;
        let id = import(&mut p, &source, Mode::Copy)?;
        let index = |p: &Partition| -> Result<Vec<(usize, usize, String)>> {
            let mut rows = p.db.prepare(
                "SELECT ordinal,paragraph,body FROM chapter_fts WHERE book_id=? ORDER BY ordinal,paragraph",
            )?;
            Ok(rows
                .query_map([&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<rusqlite::Result<_>>()?)
        };
        let first = index(&p)?;
        assert_eq!(first.len(), 4);
        assert_eq!(first[3], (1, 1, "last paragraph".into()));
        p.db.execute(
            "INSERT INTO chapter_fts VALUES(?,99,0,'stale'),('other',0,0,'keep')",
            [&id],
        )?;
        p.db.execute(
            "UPDATE local_books SET availability='missing' WHERE id=?",
            [&id],
        )?;
        assert_eq!(import(&mut p, &source, Mode::Copy)?, id);
        assert_eq!(index(&p)?, first);
        let other: String = p.db.query_row(
            "SELECT body FROM chapter_fts WHERE book_id='other'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(other, "keep");
        Ok(())
    }
}
