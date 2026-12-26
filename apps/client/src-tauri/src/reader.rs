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
use tauri::AppHandle;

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
fn page(file: &mut File, format: &str, name: &str) -> Result<Resource> {
    if matches!(format, "MOBI" | "AZW3") {
        return checked_image(ps_importer::read_mobi_image(file, name)?);
    }
    let mut archive = zip::ZipArchive::new(file)?;
    let mut bytes = Vec::new();
    archive
        .by_name(name)?
        .take((32 << 20) + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= 32 << 20);
    checked_image(bytes)
}

fn checked_image(bytes: Vec<u8>) -> Result<Resource> {
    let mime = ps_reader_host::image_mime(&bytes)?;
    Ok(Resource {
        bytes,
        mime: mime.into(),
    })
}

fn open_archive(_app: &AppHandle, dir: &Path, uri: &str, copy: bool) -> Result<File> {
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
fn archive_image(p: &Partition, book: &str, name: String, app: &AppHandle) -> Result<Loader> {
    let (uri, copy, format): (String, bool, String) = p.db.query_row(
        "SELECT f.uri,b.storage_mode='copy',b.format FROM file_bindings f
         JOIN local_books b ON f.book_id=b.id WHERE f.book_id=? AND f.status='ready'",
        [book],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let dir = p.dir.clone();
    let app = app.clone();
    Ok(Box::new(move || {
        page(&mut open_archive(&app, &dir, &uri, copy)?, &format, &name)
    }))
}
// ReaderCanvas uses paragraphs. Keep the string field without sending a second copy of the book.
pub fn chapter_dto(row: &rusqlite::Row<'_>, lines: Vec<String>) -> Result<V> {
    let mut dto = json!({"index": row.get::<_,usize>(0)?, "key":row.get::<_,String>(1)?,
        "title": row.get::<_,String>(2)?, "html":"", "wordCount":lines.iter().map(|s|s.chars().count()).sum::<usize>()});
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
    if lines.iter().all(|line| line.trim().is_empty()) {
        lines.clear();
        lines.push(fragment.root_element().text().collect())
    }
    lines
}

fn text_lines(stored: &str, html: &str) -> Vec<String> {
    let lines = serde_json::from_str::<Vec<String>>(stored).unwrap_or_default();
    if lines.iter().all(|line| line.trim().is_empty()) && !html.is_empty() {
        return plain(&ps_reader_host::sanitize(html));
    }
    lines
}

impl Client {
    pub fn close_book(&mut self, book: &str) {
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
            for b in p.books()? {
                if self.denied(p, &b.id)? {
                    continue;
                }
                if only.is_some_and(|ids| !ids.contains(&b.id)) {
                    continue;
                }
                let mut value = json!(b);
                let key = &b.id;
                value["hideAnnotations"] = get(p, &format!("hide:{key}"), json!(false))?;
                value["bookMemo"] = get(p, &format!("memo:{key}"), json!(""))?;
                if get(p, &format!("finished:{key}"), V::Null)? == true {
                    value["isFinished"] = json!(true);
                    value["progressPercent"] = json!(100);
                }
                value["coverUrl"] = get(p, &format!("cover:{key}"), V::Null)?;
                if value["coverUrl"].is_null()
                    && let Some(asset) = b
                        .cover_url
                        .as_deref()
                        .and_then(|s| s.strip_prefix("cover:"))
                {
                    let slot = format!("cover:{key}");
                    if let Some(t)=self.sessions.get(&slot){
                        value["coverUrl"]=json!(url(t,"cover"))
                    } else if let Some((path,_mime))=p.db.query_row(
                        "SELECT relative_path,mime FROM (SELECT relative_path,'image/png' mime,width FROM cover_variants WHERE book_id=?1 UNION ALL SELECT relative_path,mime,0 FROM assets WHERE book_id=?1 AND id=?2 AND kind='cover' AND state='ready') ORDER BY width DESC LIMIT 1",
                        params![key,asset],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?
                        && let Ok(file)=confined(&p.dir,&path)
                        && (file.starts_with(p.dir.join("covers")) || file.starts_with(p.dir.join("reading")))
                    {
                        let load:Loader=Box::new(move||{
                            let mut bytes=Vec::new();
                            File::open(&file)?.take((8<<20)+1).read_to_end(&mut bytes)?;
                            ensure!(bytes.len()<=8<<20);
                            checked_image(bytes)
                        });
                        let token=self.host.open_pages(b.co_reading_book_id.as_deref().unwrap_or(key),HashMap::from([("cover".into(),load)]))?;
                        value["coverUrl"]=json!(url(&token,"cover"));
                        cache.push((slot,token));
                    }
                }
                out.push(value)
            }
        }
        self.sessions.extend(cache);
        Ok(V::Array(out))
    }
    pub fn chapters(
        &mut self,
        book: &str,
        app: &AppHandle,
        chapter_index: Option<u64>,
    ) -> Result<V> {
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
               SELECT 1 FROM spine_items WHERE book_id=b.id AND instr(html,'<img')>0 AND instr(html,'psimg:')=0)",
            [book],|r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?))).optional()?
            && let Ok(mut archive)=open_archive(app,&p.dir,&uri,copy){
            // A missing or replaced linked file must not block cached text.
            let _=ps_importer::repair_epub_images(p,book,&mut archive);
        }

        let mut pages: HashMap<String, Loader> = HashMap::new();
        let mut st=p.db.prepare("SELECT ordinal,coalesce(stable_chapter_key,href),coalesce(title,''),coalesce(html,''),coalesce(paragraphs_json,'[]'),kind,href,id FROM spine_items WHERE book_id=?1 AND (?2 IS NULL OR ordinal=?2) ORDER BY ordinal")?;
        let mut rows = st.query(params![book, chapter_index])?;
        while let Some(row) = rows.next()? {
            let index = row.get::<_, usize>(0)?;
            let mut assets = BTreeSet::new();
            let comic = row.get_ref(5)?.as_str()? == "comic_page";
            if comic {
                pages.insert(
                    format!("item{index}"),
                    archive_image(p, book, row.get(6)?, app)?,
                );
            } else {
                let spine = row.get::<_, String>(7)?;

                let mut archive =
                    p.db.prepare("SELECT ordinal,href FROM spine_images WHERE spine_id=?")?;
                for item in archive.query_map([&spine], |r| {
                    Ok((r.get::<_, usize>(0)?, r.get::<_, String>(1)?))
                })? {
                    let (n, name) = item?;
                    assets.insert(n);
                    pages.insert(
                        format!("image{index}_{n}"),
                        archive_image(p, book, name, app)?,
                    );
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
            }
            let raw = row.get_ref(3)?.as_str()?;
            let stored = row.get_ref(4)?.as_str()?;
            let mut images = Vec::new();
            let mut lines = if assets.is_empty() {
                text_lines(stored, raw)
            } else {
                let mut html =
                    sanitize_images(raw, |s| image_index(s).map(|i| format!("psimg:{i}")));
                // Older co-reading caches retained img tags without src.
                if !html.contains("psimg:") {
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
                let mut lines = Vec::new();
                for (line, image) in ps_reader_host::illustrated_lines(&html) {
                    if let Some(n) = image.filter(|n| assets.contains(n)) {
                        images.push((lines.len(), n));
                    }
                    lines.push(line);
                }
                if lines.is_empty() {
                    lines = text_lines(stored, raw);
                }
                // Legacy rows may have ready illustrations but no surviving img tags.
                if images.is_empty() {
                    for n in assets {
                        images.push((lines.len(), n));
                        lines.push(String::new());
                    }
                }
                lines
            };
            if comic && lines.is_empty() {
                lines.push(String::new());
            }
            let mut chapter = chapter_dto(row, lines)?;
            if comic {
                chapter["imageUrl"] = json!(true);
                chapter["paragraphs"][0]["imageUrl"] = json!(format!("item{index}"));
            }
            for (position, n) in images {
                chapter["paragraphs"][position]["imageUrl"] = json!(format!("image{index}_{n}"));
            }
            out.push(chapter);
        }
        drop(rows);
        drop(st);

        attach_epub_notes(p, book, chapter_index, &mut out)?;
        if !pages.is_empty() {
            let token = self.host.open_pages(&reference, pages)?;
            for ch in &mut out {
                for para in ch["paragraphs"].as_array_mut().unwrap() {
                    if let Some(key) = para["imageUrl"].as_str() {
                        para["imageUrl"] = json!(url(&token, key))
                    }
                }
                if ch["imageUrl"] == true {
                    ch["imageUrl"] = ch["paragraphs"][0]["imageUrl"].clone();
                }
            }

            if let Some(old) = self.sessions.insert(format!("pages:{book}"), token) {
                self.host.close(&old)
            }
        }
        self.part(book)?;
        Ok(V::Array(out))
    }
}
pub fn root_item(p: &Partition, uri: &str) -> Result<V> {
    let hash = format!("{:x}", Sha256::digest(uri));
    let (time,count)=p.db.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ',updated_at/1000,'unixepoch'),(SELECT count(*) FROM file_bindings WHERE substr(uri,1,length(?1))=?1) FROM watch_roots WHERE uri=?1",[uri],|r|Ok((r.get::<_,String>(0)?,r.get::<_,usize>(1)?)))?;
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
fn bookmark_position(id: &str) -> Option<(u64, u64)> {
    let (paragraph, rest) = id.strip_prefix("rb:")?.split_once(':')?;
    let (offset, suffix) = rest.split_once(':')?;
    if suffix.is_empty() {
        return None;
    }
    Some((paragraph.parse().ok()?, offset.parse().ok()?))
}

fn toggle_device_bookmark(p: &Partition, book: &str, input: &V) -> Result<bool> {
    let chapter = text(input, "chapterKey")?;
    let index = input["chapterIndex"].as_u64().context("chapter index")?;
    if let Some(requested) = input.get("bookmarkId") {
        // The drawer may be stale. Never turn a missed delete into an add.
        if let Some(selected) = requested.as_str().filter(|id| !id.is_empty()) {
            p.db.execute(
                "DELETE FROM bookmarks WHERE id=? AND book_id=? AND chapter_index=? AND chapter_key=?",
                params![selected, book, index, chapter],
            )?;
        }
        return Ok(false);
    }
    let coordinate = |field: &str| {
        input.get(field).map_or(Ok(0), |value| {
            value
                .as_u64()
                .filter(|&n| n <= 9_007_199_254_740_991)
                .context("bookmark position")
        })
    };
    let paragraph = coordinate("paragraphIndex")?;
    let offset = coordinate("offsetUtf16")?;
    let tx = p.db.unchecked_transaction()?;
    let existing: Option<String> = tx
        .query_row(
            "SELECT id FROM bookmarks WHERE book_id=? AND chapter_index=? AND chapter_key=?
         AND (instr(id,?)=1 OR (?=0 AND instr(id,'rb:')<>1)) LIMIT 1",
            params![book, index, chapter, format!("rb:{paragraph}:"), paragraph],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(old) = existing {
        // Positioned adds are idempotent. Older chapter-only callers still
        // toggle paragraph zero without affecting any other paragraph.
        if input.get("paragraphIndex").is_some() || input.get("offsetUtf16").is_some() {
            return Ok(true);
        }
        tx.execute(
            "DELETE FROM bookmarks WHERE id=? AND book_id=?",
            params![old, book],
        )?;
        tx.commit()?;
        return Ok(false);
    }
    tx.execute(
        "INSERT INTO bookmarks(id,book_id,chapter_index,chapter_key,chapter_title,excerpt,created_at)
         VALUES(?,?,?,?,?,?,unixepoch()*1000)",
        params![
            format!("rb:{paragraph}:{offset}:{}", id()),
            book,
            index,
            chapter,
            text(input, "chapterTitle")?,
            text(input, "excerpt")?
        ],
    )?;
    tx.commit()?;
    Ok(true)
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
            let mut statement = p.db.prepare(
                "SELECT id,chapter_index,chapter_key,chapter_title,excerpt,
                 strftime('%Y-%m-%dT%H:%M:%fZ',created_at/1000.0,'unixepoch')
                 FROM bookmarks WHERE book_id=? ORDER BY chapter_index",
            )?;
            for row in statement.query_map([book], |r| {
                let id: String = r.get(0)?;
                let (paragraph, offset) = bookmark_position(&id).unwrap_or_default();
                Ok(json!({
                    "id": id, "bookmarkId": id, "bookId": book, "chapterIndex": r.get::<_, usize>(1)?,
                    "chapterKey": r.get::<_, String>(2)?, "chapterTitle": r.get::<_, String>(3)?,
                    "paragraphIndex": paragraph, "offsetUtf16": offset,
                    "excerpt": r.get::<_, String>(4)?, "createdAt": r.get::<_, String>(5)?
                }))
            })? {
                out.push(row?);
            }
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
            return Ok(json!(toggle_device_bookmark(p, b, i)?));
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
                finished += p.books()?.iter().filter(|b| b.is_finished).count();
                notes += marks(c, p, None)?.len();
                let mut st=p.db.prepare("SELECT date(started_at/1000,'unixepoch','localtime'),credited_seconds,coalesce(book_id,'') FROM reading_sessions")?;
                let mut rows = st.query([])?;
                while let Some(row) = rows.next()? {
                    let day = days.entry(row.get(0)?).or_default();
                    day.0 += row.get::<_, u64>(1)?;
                    day.1.insert(row.get(2)?);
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
    fn bookmark_positions_accept_local_and_synced_ids() {
        assert_eq!(bookmark_position("rb:3:8:local"), Some((3, 8)));
        assert_eq!(bookmark_position("rb:12:4:g:ref"), Some((12, 4)));
        for legacy in ["old-id", "rb:2:5", "rb:2:bad:id", "rb:-1:0:id"] {
            assert_eq!(bookmark_position(legacy), None);
        }
    }

    #[test]
    fn device_bookmarks_keep_siblings_on_retries_and_stale_deletes() -> Result<()> {
        let root = tempfile::tempdir()?;
        let p = Partition::open(root.path(), "device")?;
        p.db.execute(
            "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
             VALUES('book','local','book','Book','TXT',0)",
            [],
        )?;
        let legacy =
            json!({"chapterIndex":0,"chapterKey":"ch-0","chapterTitle":"A","excerpt":"same"});
        let mut positioned = legacy.clone();
        positioned["paragraphIndex"] = json!(2);
        positioned["offsetUtf16"] = json!(9);
        assert!(toggle_device_bookmark(&p, "book", &legacy)?);
        assert!(toggle_device_bookmark(&p, "book", &positioned)?);
        assert!(toggle_device_bookmark(&p, "book", &positioned)?);
        let selected: String = p.db.query_row(
            "SELECT id FROM bookmarks WHERE instr(id,'rb:2:9:')=1",
            [],
            |r| r.get(0),
        )?;
        let count = || {
            p.db.query_row("SELECT count(*) FROM bookmarks", [], |r| {
                r.get::<_, usize>(0)
            })
        };
        let mut remove = json!({"chapterIndex":1,"chapterKey":"ch-0","bookmarkId":selected});
        assert!(!toggle_device_bookmark(&p, "book", &remove)?);
        assert_eq!(count()?, 2);
        remove["chapterIndex"] = json!(0);
        assert!(!toggle_device_bookmark(&p, "book", &remove)?);
        assert!(!toggle_device_bookmark(&p, "book", &remove)?);
        assert_eq!(count()?, 1);
        assert!(!toggle_device_bookmark(&p, "book", &legacy)?);
        assert_eq!(count()?, 0);
        Ok(())
    }

    #[test]
    fn text_chapters_fall_back_only_when_the_cache_has_no_readable_text() {
        for stored in ["[]", "null", r#"[" "]"#] {
            assert_eq!(text_lines(stored, "<p>正文</p>"), ["正文"]);
        }
        assert_eq!(text_lines(r#"["", "正文"]"#, "<p>旧文</p>"), ["", "正文"]);
    }

    #[test]
    fn untrusted_image_headers_are_bounded() {
        use ps_reader_host::image_pixels;
        assert!(image_pixels(5000, 5000).is_ok());
        assert!(image_pixels(5000, 5001).is_err());
        assert!(image_pixels(0, 16).is_err());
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
