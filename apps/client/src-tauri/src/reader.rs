use crate::commands::*;
use crate::reading_sync;
use crate::remote::lock_readable;
use anyhow::{Context, Result, ensure};
use ps_db::Partition;
use ps_reader_host::{Loader, Resource, image_index, sanitize_images};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value as V, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};
#[cfg(target_os = "android")]
use tauri::AppHandle;
mod window;

pub fn confined(dir: &Path, rel: &str) -> Result<PathBuf> {
    let file = dir.join(rel).canonicalize()?;
    ensure!(file.starts_with(dir) && file.is_file());
    Ok(file)
}
pub(crate) fn url(token: &str, key: &str) -> String {
    let prefix = if cfg!(any(windows, target_os = "android")) {
        "http://psreader.localhost"
    } else {
        "psreader://localhost"
    };
    format!("{prefix}/v3/{token}/{key}")
}
mod zip_cache;
const MAX_IMAGE_PIXELS: u64 = 25_000_000;

fn pixels(width: u32, height: u32) -> Result<u64> {
    let count = u64::from(width) * u64::from(height);
    ensure!(
        (1..=MAX_IMAGE_PIXELS).contains(&count) && width.max(height) <= 16_384,
        "image dimensions"
    );
    Ok(count)
}

fn jpeg_size(mut bytes: &[u8]) -> Result<()> {
    while let Some((&0xff, rest)) = bytes.split_first() {
        bytes = rest;
        if bytes.first() == Some(&0xff) {
            continue;
        }
        let &[marker, hi, lo, ..] = bytes else {
            anyhow::bail!("jpeg segment")
        };
        ensure!(!matches!(marker, 0 | 0xd8..=0xda));
        let len = usize::from(u16::from_be_bytes([hi, lo]));
        ensure!(len >= 2 && len < bytes.len());
        if matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf) {
            ensure!(len >= 8);
            pixels(
                u16::from_be_bytes(bytes[6..8].try_into()?).into(),
                u16::from_be_bytes(bytes[4..6].try_into()?).into(),
            )?;
            return Ok(());
        }
        bytes = &bytes[1 + len..];
    }
    anyhow::bail!("missing jpeg frame")
}

fn gif_size(bytes: &[u8]) -> Result<()> {
    let word = |s: &[u8]| u32::from(u16::from_le_bytes([s[0], s[1]]));
    let palette = |flags: u8| {
        if flags & 128 == 0 {
            0
        } else {
            6usize << (flags & 7)
        }
    };
    ensure!(bytes.len() >= 13);
    let (width, height) = (word(&bytes[6..]), word(&bytes[8..]));
    let area = pixels(width, height)?;
    let mut rest = bytes
        .get(13 + palette(bytes[10])..)
        .context("gif palette")?;
    let mut frames = 0;
    loop {
        match rest.first() {
            Some(0x3b) if frames > 0 => return Ok(()),
            Some(0x21) => rest = rest.get(2..).context("gif extension")?,
            Some(0x2c) if rest.len() >= 10 => {
                let (w, h) = (word(&rest[5..]), word(&rest[7..]));
                frames += 1;
                ensure!(
                    w > 0
                        && h > 0
                        && word(&rest[1..]) + w <= width
                        && word(&rest[3..]) + h <= height
                );
                ensure!(frames <= 256 && area * frames <= MAX_IMAGE_PIXELS);
                rest = rest.get(11 + palette(rest[9])..).context("gif data")?;
            }
            _ => anyhow::bail!("gif block"),
        }
        while let Some((&size, data)) = rest.split_first() {
            rest = data.get(usize::from(size)..).context("gif block size")?;
            if size == 0 {
                break;
            }
        }
    }
}

fn webp_size(bytes: &[u8]) -> Result<()> {
    let int = |s: &[u8]| u32::from_le_bytes([s[0], s[1], s[2], s[3]]);
    let dim = |s: &[u8]| u32::from_le_bytes([s[0], s[1], s[2], 0]) + 1;
    ensure!(int(&bytes[4..]) as usize == bytes.len() - 8);
    let mut rest = &bytes[12..];
    let mut canvas = None;
    while rest.len() >= 8 {
        let len = int(&rest[4..]) as usize;
        ensure!(len <= rest.len() - 8);
        let data = &rest[8..8 + len];
        let size = match &rest[..4] {
            b"VP8X" => {
                ensure!(len == 10 && canvas.is_none() && data[0] & 2 == 0);
                let (w, h) = (dim(&data[4..]), dim(&data[7..]));
                pixels(w, h)?;
                canvas = Some((w, h));
                None
            }
            b"ANIM" | b"ANMF" => anyhow::bail!("animated webp"),
            b"VP8L" => {
                ensure!(len >= 5 && data[0] == 0x2f);
                let bits = int(&data[1..]);
                Some(((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1))
            }
            b"VP8 " => {
                ensure!(len >= 10 && data[3..6] == [0x9d, 1, 0x2a]);
                let bits = int(&data[6..]);
                Some((bits & 0x3fff, (bits >> 16) & 0x3fff))
            }
            _ => None,
        };
        if let Some((w, h)) = size {
            ensure!(canvas.is_none_or(|c| c == (w, h)));
            pixels(w, h)?;
            return Ok(());
        }
        rest = rest.get(8 + len + (len % 2)..).context("webp chunk")?;
    }
    anyhow::bail!("missing webp frame")
}

fn checked_image(bytes: Vec<u8>) -> Result<Resource> {
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") && bytes.len() >= 33 {
        pixels(
            u32::from_be_bytes(bytes[16..20].try_into()?),
            u32::from_be_bytes(bytes[20..24].try_into()?),
        )?;
        let mut chunks = &bytes[33..];
        loop {
            ensure!(chunks.len() >= 12);
            let len = u32::from_be_bytes(chunks[..4].try_into()?) as usize;
            ensure!(len <= chunks.len() - 12);
            ensure!(&chunks[4..8] != b"acTL", "animated png");
            if &chunks[4..8] == b"IDAT" {
                break;
            }
            chunks = &chunks[len + 12..];
        }
        "image/png"
    } else if bytes.starts_with(&[0xff, 0xd8]) {
        jpeg_size(&bytes[2..])?;
        "image/jpeg"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        gif_size(&bytes)?;
        "image/gif"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        webp_size(&bytes)?;
        "image/webp"
    } else {
        anyhow::bail!("unsupported image")
    };
    Ok(Resource {
        bytes,
        mime: mime.into(),
    })
}

fn open_archive(
    #[cfg(target_os = "android")] _app: &AppHandle,
    dir: &Path,
    uri: &str,
    copy: bool,
) -> Result<File> {
    #[cfg(target_os = "android")]
    if uri.starts_with("content://") {
        return crate::native::descriptor(_app, uri, "r");
    }
    let path = if copy {
        confined(dir, uri)?
    } else {
        PathBuf::from(uri)
    };
    Ok(File::open(path)?)
}
// The IPC consumer owns the HTML. Do not mirror the whole book into a second
// ReaderHost session: only the lazily loaded image URLs reference that host.
pub fn chapter_dto(row: &rusqlite::Row<'_>, html: String, lines: Vec<String>) -> Result<V> {
    let mut dto = json!({"index": row.get::<_,usize>(0)?, "key":row.get::<_,String>(1)?,
        "title": row.get::<_,String>(2)?, "wordCount":lines.iter().map(|s|s.chars().count()).sum::<usize>()});
    dto["html"] = V::String(html);
    dto["paragraphs"] = V::Array(paragraphs(lines));
    Ok(dto)
}
pub fn paragraphs(lines: Vec<String>) -> Vec<V> {
    lines
        .into_iter()
        .enumerate()
        .map(|(i, line)| {
            let mut para =
                json!({"index":i,"id":format!("p{i}"),"hasHeimu":line.contains("[黑幕]")});
            para["text"] = V::String(line);
            para
        })
        .collect()
}

fn utf16_slice(value: &str, start: usize, end: usize) -> Option<String> {
    if start >= end {
        return None;
    }
    let units = value.encode_utf16().collect::<Vec<_>>();
    String::from_utf16(units.get(start..end)?).ok()
}

fn attach_epub_notes(
    p: &Partition,
    book: &str,
    chapter: Option<u64>,
    chapters: &mut [V],
) -> Result<()> {
    // Use the same ordered chapter window as the spine query, including single
    // chapter loads. Books without mappings keep the original paragraph DTO.
    let mut statement = p.db.prepare(
        "SELECT chapter_index,paragraph_index,ordinal,label,body_text,start_utf16,end_utf16
         FROM epub_notes WHERE book_id=?1 AND chapter_index BETWEEN
         coalesce(?2,0) AND coalesce(?2,9223372036854775807)
         ORDER BY chapter_index,paragraph_index,ordinal",
    )?;
    let mut rows = statement.query(params![book, chapter])?;
    let mut chapters = chapters.iter_mut().peekable();
    while let Some(row) = rows.next()? {
        let index = row.get::<_, u64>(0)?;
        while chapters
            .peek()
            .is_some_and(|ch| ch["index"].as_u64() < Some(index))
        {
            chapters.next();
        }
        let paragraph = row.get::<_, usize>(1)?;
        let Some(para) = chapters
            .peek_mut()
            .filter(|ch| ch["index"] == index)
            .and_then(|ch| ch["paragraphs"].get_mut(paragraph))
        else {
            continue;
        };
        let ordinal = row.get::<_, usize>(2)?;
        let label = row.get::<_, String>(3)?;
        let body = row.get::<_, String>(4)?;
        let start = row.get::<_, usize>(5)?;
        let end = row.get::<_, usize>(6)?;
        let Some(line) = para["text"].as_str() else {
            continue;
        };
        // A stale row must never attach to a new image-repaired paragraph. The
        // label and both UTF-16 boundaries have to describe the current text.
        if utf16_slice(line, start, end).as_deref() != Some(label.as_str()) {
            continue;
        }
        if para["footnotes"].is_null() {
            para["footnotes"] = V::Array(Vec::new());
        }
        para["footnotes"]
            .as_array_mut()
            .context("footnotes")?
            .push(json!({
                "id": format!("epub-{index}-{paragraph}-{ordinal}"),
                "label": label,
                "body": body,
                "startUtf16": start,
                "endUtf16": end,
            }));
    }
    Ok(())
}

pub fn plain(html: &str) -> Vec<String> {
    let fragment = scraper::Html::parse_fragment(html);
    let mut lines = fragment
        .select(&scraper::Selector::parse("p,li,h1,h2,h3,h4,h5,h6,pre").unwrap())
        .map(|e| e.text().collect())
        .collect::<Vec<String>>();
    if lines.is_empty() {
        lines.push(fragment.root_element().text().collect())
    }
    lines
}
/// Look up settings and the winning local cover in a single statement. Bind
/// only the ids that survived the shelf query, including single-book edits.
fn shelf_details(p: &Partition, books: &[ps_db::ShelfBook]) -> Result<HashMap<String, V>> {
    let requested: Vec<_> = books
        .iter()
        .map(|b| {
            (
                &b.id,
                b.cover_url
                    .as_deref()
                    .and_then(|v| v.strip_prefix("cover:")),
            )
        })
        .collect();
    let mut query = p.db.prepare_cached(
        "WITH requested(id, asset) AS (
             SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?1)
         )
         SELECT r.id,h.value,m.value,f.value,c.value,
         CASE WHEN r.asset IS NOT NULL THEN coalesce(
           (SELECT relative_path FROM cover_variants WHERE book_id=r.id ORDER BY width DESC LIMIT 1),
           (SELECT relative_path FROM assets WHERE book_id=r.id AND id=r.asset AND kind='cover' AND state='ready'))
         END
         FROM requested r
         LEFT JOIN client_settings h ON h.key='hide:'||r.id
         LEFT JOIN client_settings m ON m.key='memo:'||r.id
         LEFT JOIN client_settings f ON f.key='finished:'||r.id
         LEFT JOIN client_settings c ON c.key='cover:'||r.id")?;
    let mut rows = query.query([serde_json::to_string(&requested)?])?;
    let mut details = HashMap::with_capacity(books.len());
    while let Some(row) = rows.next()? {
        let setting = |i: usize, default: V| -> Result<V> {
            Ok(match row.get::<_, Option<String>>(i)? {
                Some(raw) => serde_json::from_str(&raw)?,
                None => default,
            })
        };
        details.insert(
            row.get(0)?,
            json!({
                "hide":setting(1,json!(false))?, "memo":setting(2,json!(""))?,
                "finished":setting(3,V::Null)?, "cover":setting(4,V::Null)?,
                "file":row.get::<_,Option<String>>(5)?,
            }),
        );
    }
    Ok(details)
}

impl Client {
    pub fn close_book(&mut self, book: &str) {
        self.release_book_windows(book);
        for k in [
            format!("cover:{book}"),
            format!("chapters:{book}"),
            format!("pages:{book}"),
        ] {
            if let Some(t) = self.sessions.remove(&k) {
                self.host.close(&t)
            }
        }
    }
    pub fn shelf(&mut self, only: Option<&[String]>) -> Result<V> {
        let mut out = Vec::new();
        let mut cache = Vec::new();
        for p in self.parts() {
            let books = p.books_filtered(only)?;
            if books.is_empty() {
                continue;
            }
            let mut details = shelf_details(p, &books)?;
            for b in books {
                if self.denied(p, &b.id)? {
                    continue;
                }
                let mut value = json!(b);
                let key = &b.id;
                let mut detail = details.remove(key).context("book details")?;
                value["hideAnnotations"] = detail["hide"].take();
                value["bookMemo"] = detail["memo"].take();
                if detail["finished"] == true {
                    value["isFinished"] = json!(true);
                    value["progressPercent"] = json!(100);
                }
                value["coverUrl"] = detail["cover"].take();
                if value["coverUrl"].is_null()
                    && let Some(path) = detail["file"].as_str()
                {
                    let slot = format!("cover:{key}");
                    if let Some(t) = self
                        .sessions
                        .get(&slot)
                        .filter(|t| self.host.has_session(t))
                    {
                        value["coverUrl"] = json!(url(t, "cover"))
                    } else if let Ok(file) = confined(&p.dir, path)
                        && (file.starts_with(p.dir.join("covers"))
                            || file.starts_with(p.dir.join("reading")))
                    {
                        let load: Loader = Box::new(move || {
                            let mut bytes = Vec::new();
                            File::open(&file)?
                                .take((8 << 20) + 1)
                                .read_to_end(&mut bytes)?;
                            ensure!(bytes.len() <= 8 << 20);
                            checked_image(bytes)
                        });
                        let token = self.host.open_pages(
                            b.co_reading_book_id.as_deref().unwrap_or(key),
                            HashMap::from([("cover".into(), load)]),
                        )?;
                        value["coverUrl"] = json!(url(&token, "cover"));
                        cache.push((slot, token));
                    }
                }
                out.push(value)
            }
        }
        self.sessions.extend(cache);
        Ok(V::Array(out))
    }
    fn load_spine(
        &self,
        book: &str,
        #[cfg(target_os = "android")] app: &AppHandle,
        chapter_index: Option<u64>,
    ) -> Result<(V, Option<String>)> {
        let p = self.part(book)?;
        let reference = p.db.query_row(
            "SELECT coalesce(remote_ref,id) FROM local_books WHERE id=? AND availability='ready'",
            [book],
            |r| r.get::<_, String>(0),
        )?;
        let mut out = Vec::new();
        if p.scope=="device" && let Some((uri,copy))=p.db.query_row(
            "SELECT f.uri,b.storage_mode='copy' FROM local_books b JOIN file_bindings f ON f.book_id=b.id
             WHERE b.id=? AND b.format IN ('EPUB','FIXED_EPUB') AND f.status='ready' AND EXISTS(
               SELECT 1 FROM spine_items WHERE book_id=b.id AND ordinal BETWEEN coalesce(?2,0) AND coalesce(?2,9223372036854775807)
               AND instr(html,'<img')>0 AND instr(html,'psimg:')=0)",
            params![book,chapter_index],|r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?))).optional()?
            && let Ok(mut archive)=open_archive(#[cfg(target_os="android")] app,&p.dir,&uri,copy){
            // A missing or replaced linked file must not block cached text.
            let _=ps_importer::repair_epub_images(p,book,&mut archive);
        }

        let mut pages: HashMap<String, Loader> = HashMap::new();
        let mut source = None;
        let mut archive_image = |name| -> Result<Loader> {
            if source.is_none() {
                source = Some(zip_cache::Archive::for_book(
                    p,
                    book,
                    #[cfg(target_os = "android")]
                    app,
                )?);
            }
            Ok(source.as_ref().expect("bound archive").loader(name))
        };
        let mut st=p.db.prepare("SELECT ordinal,coalesce(stable_chapter_key,href),coalesce(title,''),coalesce(html,''),coalesce(paragraphs_json,'[]'),kind,href,id FROM spine_items WHERE book_id=?1 AND ordinal BETWEEN coalesce(?2,0) AND coalesce(?2,9223372036854775807) ORDER BY ordinal")?;
        let mut rows = st.query(params![book, chapter_index])?;
        while let Some(row) = rows.next()? {
            let index = row.get::<_, usize>(0)?;
            let mut html = sanitize_images(row.get_ref(3)?.as_str()?, |s| {
                image_index(s).map(|i| format!("psimg:{i}"))
            });
            let mut assets = BTreeSet::new();
            let opaque = format!("item{index}");
            if row.get_ref(5)?.as_str()? == "comic_page" {
                pages.insert(opaque, archive_image(row.get(6)?)?);
            } else {
                let spine = row.get::<_, String>(7)?;

                let mut archive =
                    p.db.prepare("SELECT ordinal,href FROM spine_images WHERE spine_id=?")?;
                for item in archive.query_map([&spine], |r| {
                    Ok((r.get::<_, usize>(0)?, r.get::<_, String>(1)?))
                })? {
                    let (n, name) = item?;
                    assets.insert(n);
                    pages.insert(format!("image{index}_{n}"), archive_image(name)?);
                }
                let mut images=p.db.prepare("SELECT relative_path,CAST(origin AS INTEGER) FROM assets WHERE book_id=? AND canonical_chapter_slug=? AND kind='illustration' AND state='ready' ORDER BY origin")?;
                for asset in images.query_map(params![book, spine], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, usize>(1)?))
                })? {
                    let (path, n) = asset?;
                    assets.insert(n);
                    let file = confined(&p.dir, &path)?;
                    ensure!(file.starts_with(p.dir.join("reading")));
                    let key = format!("image{index}_{n}");
                    pages.insert(
                        key.clone(),
                        Box::new(move || {
                            let mut bytes = Vec::new();
                            File::open(&file)?
                                .take((32 << 20) + 1)
                                .read_to_end(&mut bytes)?;
                            ensure!(bytes.len() <= 32 << 20);
                            checked_image(bytes)
                        }),
                    );
                }
                // Older co-reading caches retained img tags without src.
                if !assets.is_empty() && !html.contains("psimg:") {
                    let mut iter = assets.iter();
                    let mut pieces = html.split("<img");
                    let mut anchored = pieces.next().unwrap_or_default().to_owned();
                    for piece in pieces {
                        anchored.push_str("<img");
                        if let Some(n) = iter.next() {
                            anchored.push_str(&format!(r#" src="psimg:{n}""#));
                        }
                        anchored.push_str(piece);
                    }
                    html = anchored;
                }
            }
            let mut images = Vec::new();
            let lines = if assets.is_empty() {
                serde_json::from_str(row.get_ref(4)?.as_str()?).unwrap_or_else(|_| plain(&html))
            } else {
                ps_reader_host::illustrated_lines(&html)
                    .into_iter()
                    .map(|(text, image)| {
                        images.push(image);
                        text
                    })
                    .collect()
            };
            let mut chapter = chapter_dto(row, html, lines)?;
            if row.get_ref(5)?.as_str()? == "comic_page" {
                chapter["imageUrl"] = json!(true);
            }
            for (para, image) in chapter["paragraphs"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .zip(images)
            {
                if let Some(n) = image
                    && assets.contains(&n)
                {
                    para["imageUrl"] = json!(format!("image{index}_{n}"));
                }
            }
            out.push(chapter);
        }
        drop(rows);
        drop(st);

        attach_epub_notes(p, book, chapter_index, &mut out)?;
        let mut window_id = None;
        if !pages.is_empty() {
            let token = self.host.open_pages(&reference, pages)?;
            for ch in &mut out {
                for para in ch["paragraphs"].as_array_mut().unwrap() {
                    if let Some(key) = para["imageUrl"].as_str() {
                        para["imageUrl"] = json!(url(&token, key))
                    }
                }
                let idx = ch["index"].as_u64().expect("chapter ordinal");
                if ch["html"].as_str().is_some_and(|h| h.contains("psimg:")) {
                    let session = token.clone();
                    ch["html"] = V::String(sanitize_images(
                        ch["html"].as_str().unwrap_or_default(),
                        move |src| {
                            Some(url(&session, &format!("image{idx}_{}", image_index(src)?)))
                        },
                    ));
                }
                if ch["imageUrl"] == true {
                    ch["imageUrl"] = json!(url(&token, &format!("item{}", ch["index"])))
                }
            }

            window_id = Some(token);
        }
        if let Err(error) = self.part(book) {
            if let Some(token) = &window_id {
                self.host.close(token);
            }
            return Err(error);
        }
        Ok((V::Array(out), window_id))
    }
}
pub fn root_item(p: &Partition, uri: &str) -> Result<V> {
    let hash = format!("{:x}", Sha256::digest(uri));
    let (time,count)=p.db.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ',updated_at/1000,'unixepoch'),(SELECT count(*) FROM file_bindings WHERE substr(uri,1,length(?1))=?1 AND (substr(uri,length(?1)+1,1) IN ('/',char(92)) OR substr(?1,-1) IN ('/',char(92)))) FROM watch_roots WHERE uri=?1",[uri],|r|Ok((r.get::<_,String>(0)?,r.get::<_,usize>(1)?)))?;
    Ok(
        json!({"id":hash,"path":Path::new(uri).file_name().unwrap_or_default().to_string_lossy(),"bookCount":count,"lastScannedAt":time}),
    )
}
pub fn roots(p: &Partition, a: &V) -> Result<V> {
    let mut items = vec![];
    for row in
        p.db.prepare("SELECT uri FROM watch_roots")?
            .query_map([], |r| r.get::<_, String>(0))?
    {
        let uri = row?;
        let v = root_item(p, &uri)?;
        if a["id"] == v["id"] {
            p.db.execute("DELETE FROM watch_roots WHERE uri=?", [uri])?;
            return Ok(V::Null);
        }
        items.push(v)
    }
    Ok(V::Array(items))
}
fn partition_name(p: &Partition) -> &'static str {
    if p.scope == "device" {
        "personal"
    } else {
        "account"
    }
}

fn mark_owner<'a>(
    c: &'a Client,
    key: &str,
    partition: Option<String>,
) -> Result<Option<&'a Partition>> {
    ensure!(
        matches!(partition.as_deref(), None | Some("personal" | "account")),
        "partition"
    );
    let mut owner = None;
    for p in c.parts() {
        if partition
            .as_deref()
            .is_some_and(|name| name != partition_name(p))
        {
            continue;
        }
        if p.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM marks WHERE id=? AND owned=1)",
            [key],
            |r| r.get::<_, bool>(0),
        )? {
            ensure!(owner.is_none(), "ambiguous mark partition");
            owner = Some(p);
        }
    }
    Ok(owner)
}

fn marks(c: &Client, p: &Partition, book: Option<&str>) -> Result<Vec<V>> {
    let mut items = Vec::new();
    let mut st=p.db.prepare("SELECT m.id,m.book_id,coalesce(b.title,''),coalesce(b.author,''),m.locator_json,m.quote,m.note,m.color,m.style,m.visibility,m.anchor_state,m.origin_label,strftime('%Y-%m-%dT%H:%M:%fZ',m.updated_at/1000.0,'unixepoch') FROM marks m LEFT JOIN local_books b ON b.id=m.book_id WHERE m.owned=1 AND m.state='active' AND (?1 IS NULL OR m.book_id=?1) ORDER BY m.updated_at DESC")?;
    let mut rows = st.query([book])?;
    while let Some(r) = rows.next()? {
        let s = |i| r.get::<_, String>(i).unwrap_or_default();
        let loc = serde_json::from_str::<V>(&s(4)).unwrap_or_default();
        let mut v = json!({"id":s(0),"bookId":r.get::<_,Option<String>>(1)?,"bookTitle":s(2),"bookAuthor":s(3),"chapterIndex":0,"chapterKey":"","chapterTitle":"","paragraphIndex":0,"startUtf16":0,"endUtf16":0,"exact":s(5),"prefix":"","suffix":"","note":s(6),"color":s(7),"style":s(8),"visibility":s(9),"anchorState":if s(10)=="anchored"{"attached".into()}else{s(10)},"originLabel":s(11),"createdAt":s(12),"updatedAt":s(12)});
        for k in [
            "chapterIndex",
            "chapterKey",
            "chapterTitle",
            "paragraphIndex",
            "startUtf16",
            "endUtf16",
            "prefix",
            "suffix",
            "createdAt",
            "bookTitle",
            "bookAuthor",
        ] {
            if !loc[k].is_null() {
                v[k] = loc[k].clone()
            }
        }
        v["partition"] = json!(partition_name(p));
        items.push(v)
    }
    drop(rows);
    drop(st);
    // Recheck after the SQLite read snapshot closes, including failed denial writes.
    if p.scope != "device" {
        let mut blocked = HashMap::new();
        for item in &items {
            if let Some(id) = item["bookId"].as_str()
                && !blocked.contains_key(id)
            {
                blocked.insert(id.to_owned(), c.denied(p, id)?);
            }
        }
        items.retain_mut(|item| {
            if item["bookId"]
                .as_str()
                .is_some_and(|id| blocked.get(id) == Some(&true))
                || item["bookId"].is_null()
            {
                if item["note"]
                    .as_str()
                    .is_none_or(|note| note.trim().is_empty())
                {
                    return false;
                }
                item["bookId"] = V::Null;
                for field in [
                    "bookTitle",
                    "bookAuthor",
                    "chapterKey",
                    "chapterTitle",
                    "exact",
                    "prefix",
                    "suffix",
                    "originLabel",
                ] {
                    item[field] = json!("");
                }
                for field in ["chapterIndex", "paragraphIndex", "startUtf16", "endUtf16"] {
                    item[field] = json!(0);
                }
                item["visibility"] = json!("private_self");
                item["anchorState"] = json!("detached");
            }
            true
        });
    }
    Ok(items)
}
pub fn execute(c: &Client, name: &str, a: &V) -> Result<V> {
    let book = a["bookId"].as_str();
    let mut out = vec![];
    match name {
        "reader_save_progress" => {
            let input = &a["params"];
            let b = text(input, "bookId")?;
            let p = c.part(b)?;
            if p.scope != "device" {
                reading_sync::save_account(p, b, input, &c.reconciler)?;
                reading_sync::schedule(c, Some(b));
                return Ok(V::Null);
            }
            p.navigate(
                b,
                input["chapterIndex"].as_u64().context("index")? as usize,
                0,
            )?;
            if let Some(k) = input["completedChapterKey"].as_str() {
                p.complete(b, k, true)?;
            }
            let mut left = input["elapsedSeconds"].as_u64().unwrap_or(0).min(86400);
            let end = (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
            while left > 0 {
                let seconds = left.min(300);
                p.record_session(&id(), b, end - left as i64 * 1000, seconds as u32)?;
                left -= seconds;
            }
            return Ok(V::Null);
        }
        "reader_search_fts" => {
            let mut personal_hits = Vec::new();
            let mut account_hits = Vec::new();
            for p in c.parts() {
                for hit in p.search(book, text(a, "query")?)? {
                    if p.scope == "device" {
                        personal_hits.push(json!(hit));
                    } else {
                        let local_id = hit.book_id.clone();
                        let reference = Client::book_reference(p, &local_id)?
                            .unwrap_or_else(|| local_id.clone());
                        if !p.is_book_denied(&local_id)? && !p.is_book_denied(&reference)? {
                            account_hits.push((json!(hit), local_id, reference));
                        }
                    }
                }
            }
            if !account_hits.is_empty() {
                let gate = c.reconciler.lock().unwrap();
                account_hits.retain(|(_, local_id, reference)| {
                    !gate.denied(local_id) && !gate.denied(reference)
                });
            }
            out.extend(personal_hits);
            out.extend(account_hits.into_iter().map(|(hit, _, _)| hit));
        }
        "reader_list_marks" => {
            for p in c.parts() {
                out.extend(marks(c, p, book)?)
            }
        }
        "reader_upsert_mark" => {
            let mut m = a["mark"].clone();
            let key = text(&m, "id")?.to_owned();
            let p = if let Some(b) = m["bookId"].as_str() {
                c.part(b)?
            } else {
                let partition: Option<String> = serde_json::from_value(m["partition"].clone())?;
                let p = mark_owner(c, &key, partition)?.context("detached")?;
                ensure!(
                    p.db.query_row(
                        "SELECT book_id IS NULL FROM marks WHERE id=?",
                        [&key],
                        |r| r.get::<_, bool>(0)
                    )?,
                    "detached"
                );
                p
            };
            if !m["createdAt"].is_string() {
                m["createdAt"] = json!(now())
            }
            let state = match m["anchorState"].as_str() {
                Some("needs_relocation") => "needs_relocation",
                Some("detached") => "detached",
                _ => "anchored",
            };
            let account_book = if p.scope != "device" {
                if let Some(book_id) = m["bookId"].as_str() {
                    Some((
                        book_id.to_owned(),
                        Client::book_reference(p, book_id)?.context("book")?,
                    ))
                } else {
                    None
                }
            } else {
                None
            };
            let tx = p.db.unchecked_transaction()?;
            tx.execute("INSERT INTO marks(id,book_id,kind,anchor_state,locator_json,quote,note,color,style,visibility,updated_at) VALUES(?,?,'highlight',?,?,?,?,?,?,?,unixepoch()*1000) ON CONFLICT(id) DO UPDATE SET locator_json=excluded.locator_json,note=excluded.note,color=excluded.color,style=excluded.style,visibility=excluded.visibility,updated_at=excluded.updated_at,revision=revision+1 WHERE marks.owned=1 AND marks.book_id IS excluded.book_id",params![key,m["bookId"].as_str(),state,m.to_string(),m["exact"].as_str(),m["note"].as_str(),m["color"].as_str(),m["style"].as_str(),m["visibility"].as_str()])?;
            if let Some((book_id, reference)) = account_book {
                let _gate = lock_readable(&c.reconciler, &book_id, &reference)?;
                tx.commit()?;
            } else {
                tx.commit()?;
            }
            return marks(c, p, m["bookId"].as_str())?
                .into_iter()
                .find(|v| v["id"] == key)
                .context("mark");
        }
        "reader_delete_mark" => {
            let partition: Option<String> = serde_json::from_value(a["partition"].clone())?;
            let key = text(a, "markId")?;
            if let Some(p) = mark_owner(c, key, partition)? {
                p.db.execute("DELETE FROM marks WHERE owned=1 AND id=?", [key])?;
            }
            return Ok(V::Null);
        }
        "reader_list_bookmarks" => {
            let p = c.part(book.context("book")?)?;
            for row in p.db.prepare("SELECT id,chapter_index,chapter_key,chapter_title,excerpt,strftime('%Y-%m-%dT%H:%M:%fZ',created_at/1000.0,'unixepoch') FROM bookmarks WHERE book_id=? ORDER BY chapter_index")?.query_map([book],|r|Ok(json!({"id":r.get::<_,String>(0)?,"bookId":book,"chapterIndex":r.get::<_,usize>(1)?,"chapterKey":r.get::<_,String>(2)?,"chapterTitle":r.get::<_,String>(3)?,"excerpt":r.get::<_,String>(4)?,"createdAt":r.get::<_,String>(5)?})))?{out.push(row?)}
            c.ensure_readable(p, book.context("book")?)?;
        }
        "reader_toggle_bookmark" => {
            let i = &a["input"];
            let b = text(i, "bookId")?;
            let p = c.part(b)?;
            if p.scope != "device" {
                let added = reading_sync::toggle_account(p, b, i, &c.reconciler)?;
                reading_sync::schedule(c, Some(b));
                return Ok(json!(added));
            }
            let key = text(i, "chapterKey")?;
            if p.db.execute(
                "DELETE FROM bookmarks WHERE book_id=? AND chapter_key=?",
                [b, key],
            )? > 0
            {
                return Ok(json!(false));
            }
            p.db.execute(
                "INSERT INTO bookmarks VALUES(?,?,?,?,?,?,unixepoch()*1000)",
                params![
                    id(),
                    b,
                    i["chapterIndex"].as_u64(),
                    key,
                    text(i, "chapterTitle")?,
                    text(i, "excerpt")?
                ],
            )?;
            return Ok(json!(true));
        }
        "stats_get_summary" => {
            let mut days = BTreeMap::<String, (u64, BTreeSet<String>)>::new();
            let mut other_devices = 0;
            let mut finished = 0;
            let mut notes = 0;
            for p in c.parts() {
                if p.scope != "device" {
                    other_devices += reading_sync::additional_seconds(p)?;
                }
                if p.scope == "device" {
                    let (complete_count, owned) = p.stats_counts()?;
                    finished += complete_count;
                    notes += owned;
                } else {
                    // Account notes may have to be filtered even after the SQL read.
                    finished += p.books()?.iter().filter(|b| b.is_finished).count();
                    notes += marks(c, p, None)?.len();
                }
                for (date, seconds, book) in p.daily_reading_stats()? {
                    let day = days.entry(date).or_default();
                    day.0 += seconds;
                    day.1.insert(book);
                }
            }
            let month = &now()[..7];
            return Ok(
                json!({"finishedCount":finished,"notesCount":notes,"totalMinutes":(other_devices + days.values().map(|d|d.0).sum::<u64>())/60,"monthActiveDays":days.keys().filter(|k|k.starts_with(month)).count(),"days":days.iter().map(|(date,(secs,books))|json!({"date":date,"minutes":secs/60,"booksRead":books})).collect::<Vec<_>>()}),
            );
        }
        "storage_get_usage" | "storage_clear_cache" => {
            let (mut local, mut cache, mut covers, mut fts) = (0u64, 0u64, 0u64, 0u64);
            for p in c.parts() {
                if name == "storage_clear_cache" {
                    p.db.execute("DELETE FROM remote_cache", [])?;
                    p.finish_cleanup()?;
                    p.db.execute_batch("PRAGMA shrink_memory;")?;
                }
                let bytes=p.db.query_row("SELECT coalesce(sum(file_size_bytes),0) FROM local_books WHERE storage_mode='copy'",[],|r|r.get::<_,u64>(0))?;
                if p.scope == "device" {
                    local += bytes
                } else {
                    cache += bytes
                }
                for f in std::fs::read_dir(p.dir.join("covers"))? {
                    covers += f?.metadata()?.len()
                }
                fts += p.db.query_row(
                    "SELECT coalesce(sum(length(block)),0) FROM chapter_fts_data",
                    [],
                    |r| r.get::<_, u64>(0),
                )?;
            }
            return Ok(
                json!({"localBooksBytes":local,"coReadingCacheBytes":cache,"coverThumbnailsBytes":covers,"ftsIndexBytes":fts}),
            );
        }
        _ => anyhow::bail!("command"),
    }
    Ok(V::Array(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn untrusted_image_headers_are_bounded() {
        assert!(pixels(5000, 5000).is_ok());
        assert!(pixels(5000, 5001).is_err());
        assert!(pixels(0, 16).is_err());
        assert!(checked_image(b"<svg/>".to_vec()).is_err());
        assert!(checked_image(b"GIF89a\xff\xff\xff\xff\0\0\0".to_vec()).is_err());
        assert!(checked_image(b"\xff\xd8\xff\xc0\0\x08\x08\xff\xff\xff\xff\x01".to_vec()).is_err());
        assert!(checked_image(b"RIFF\xff\xff\xff\xffWEBP".to_vec()).is_err());
        assert!(checked_image(b"\x89PNG\r\n\x1a\n".to_vec()).is_err());
    }

    #[cfg(desktop)]
    #[test]
    fn denied_notes_drop_context_and_colliding_deletes_require_partition() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().to_owned();
        let library = ps_db::Library::open(&root, "reader")?;
        let c = Client {
            personal: library.personal,
            account: Some(library.account),
            vault: ps_keystore::native::SystemStore,
            root,
            host: Default::default(),
            sessions: Default::default(),
            reconciler: Default::default(),
            epoch: Default::default(),
            verified: false,
        };
        let account = c.account.as_ref().unwrap();
        account.db.execute_batch("INSERT INTO local_books(id,remote_ref,source_kind,stable_identity,title,format,created_at,enrolled)
            VALUES('book','ref','reading_book','reading:slug','Title','COREADING',0,1);
            INSERT INTO marks(id,book_id,kind,note,quote,locator_json,updated_at) VALUES
            ('same','book','note','mine','restricted','{\"prefix\":\"restricted\",\"suffix\":\"restricted\"}',1),
            ('empty','book','highlight',null,'restricted',null,2);")?;
        c.personal.db.execute_batch(
            "INSERT INTO marks(id,kind,note,updated_at) VALUES('same','note','personal',1)",
        )?;
        account.record_denied_book("ref", Some("slug"), "taken_down")?;
        assert!(c.part("book").is_err());
        let rows = marks(&c, account, None)?;
        assert_eq!(rows.len(), 1);
        assert!(!rows[0].to_string().contains("restricted"));
        assert_eq!(rows[0]["note"], "mine");
        assert_eq!(rows[0]["partition"], "account");
        assert!(execute(&c, "reader_delete_mark", &json!({"markId":"same"})).is_err());
        assert!(
            execute(
                &c,
                "reader_delete_mark",
                &json!({"markId":"same","partition":"all"})
            )
            .is_err()
        );
        execute(
            &c,
            "reader_delete_mark",
            &json!({"markId":"same","partition":"account"}),
        )?;
        assert!(marks(&c, account, None)?.is_empty());
        assert_eq!(marks(&c, &c.personal, None)?.len(), 1);
        Ok(())
    }
}
