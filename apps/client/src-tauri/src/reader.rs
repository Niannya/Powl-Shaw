use crate::commands::*;
use anyhow::{Context, Result, ensure};
use ps_db::Partition;
use ps_reader_host::{Loader, Resource, sanitize};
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
fn url(token: &str, key: &str) -> String {
    let prefix = if cfg!(any(windows, target_os = "android")) {
        "http://psreader.localhost"
    } else {
        "psreader://localhost"
    };
    format!("{prefix}/v3/{token}/{key}")
}
fn page(file: &File, name: &str) -> Result<Resource> {
    let mut archive = zip::ZipArchive::new(file)?;
    let mut bytes = Vec::new();
    archive
        .by_name(name)?
        .take((32 << 20) + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= 32 << 20);
    let mime = match name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => "image/jpeg",
    };
    Ok(Resource {
        bytes,
        mime: mime.into(),
    })
}
pub fn paragraphs(lines: &[String]) -> Vec<V> {
    lines.iter().enumerate().map(|(i,line)|json!({"index":i,"id":format!("p{i}"),"text":line,"hasHeimu":line.contains("[黑幕]")})).collect()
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
                    } else if let Some((path,mime))=p.db.query_row(
                        "SELECT relative_path,mime FROM (SELECT relative_path,'image/png' mime,width FROM cover_variants WHERE book_id=?1 UNION ALL SELECT relative_path,mime,0 FROM assets WHERE book_id=?1 AND id=?2 AND kind='cover' AND state='ready') ORDER BY width DESC LIMIT 1",
                        params![key,asset],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?
                        && let Ok(file)=confined(&p.dir,&path)
                        && (file.starts_with(p.dir.join("covers")) || file.starts_with(p.dir.join("reading")))
                    {
                        let load:Loader=Box::new(move||{
                            let mut bytes=Vec::new();
                            File::open(&file)?.take((8<<20)+1).read_to_end(&mut bytes)?;
                            ensure!(bytes.len()<=8<<20);
                            Ok(Resource{mime:mime.clone(),bytes})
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
    pub fn chapters(&mut self, book: &str, app: &AppHandle) -> Result<V> {
        let p = self.part(book)?;
        let reference = p.db.query_row(
            "SELECT coalesce(remote_ref,id) FROM local_books WHERE id=? AND availability='ready'",
            [book],
            |r| r.get::<_, String>(0),
        )?;
        let mut out = Vec::new();
        let mut html_map = HashMap::new();
        let mut pages: HashMap<String, Loader> = HashMap::new();
        let mut st=p.db.prepare("SELECT ordinal,coalesce(stable_chapter_key,href),coalesce(title,''),coalesce(html,''),coalesce(paragraphs_json,'[]'),kind,href,id FROM spine_items WHERE book_id=? ORDER BY ordinal")?;
        let mut rows = st.query([book])?;
        while let Some(row) = rows.next()? {
            let index = row.get::<_, usize>(0)?;
            let key = row.get::<_, String>(1)?;
            let html = sanitize(&row.get::<_, String>(3)?);
            let lines = serde_json::from_str::<Vec<String>>(&row.get::<_, String>(4)?)
                .unwrap_or_else(|_| plain(&html));
            let mut chapter = json!({"index":index,"key":key,"title":row.get::<_,String>(2)?,"html":html,"paragraphs":paragraphs(&lines),"wordCount":lines.iter().map(|s|s.chars().count()).sum::<usize>()});
            let opaque = format!("item{index}");
            if row.get::<_, String>(5)? == "comic_page" {
                let (uri,copy)=p.db.query_row("SELECT uri,storage_mode='copy' FROM file_bindings JOIN local_books ON book_id=id WHERE book_id=? AND file_bindings.status='ready'",[book],|r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?)))?;
                let name = row.get::<_, String>(6)?;
                let dir = p.dir.clone();
                let _app = app.clone();
                pages.insert(
                    opaque,
                    Box::new(move || {
                        #[cfg(target_os = "android")]
                        if uri.starts_with("content://") {
                            return page(&crate::native::descriptor(&_app, &uri, "r")?, &name);
                        }
                        let path = if copy {
                            confined(&dir, &uri)?
                        } else {
                            PathBuf::from(&uri)
                        };
                        page(&File::open(path)?, &name)
                    }),
                );
                chapter["imageUrl"] = json!(true);
            } else {
                let spine = row.get::<_, String>(7)?;
                let mut images=p.db.prepare("SELECT relative_path,mime FROM assets WHERE book_id=? AND canonical_chapter_slug=? AND kind='illustration' AND state='ready' ORDER BY origin")?;
                for (n, asset) in images
                    .query_map(params![book, spine], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })?
                    .enumerate()
                {
                    let (path, mime) = asset?;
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
                            Ok(Resource {
                                mime: mime.clone(),
                                bytes,
                            })
                        }),
                    );
                    chapter["paragraphs"]
                        .as_array_mut()
                        .unwrap()
                        .push(json!({"id":key,"text":"","index":lines.len()+n,"imageUrl":key}));
                }
                html_map.insert(
                    opaque,
                    Resource {
                        mime: "text/html".into(),
                        bytes: html.into_bytes(),
                    },
                );
            }
            out.push(chapter)
        }
        drop(rows);
        drop(st);
        if !pages.is_empty() {
            let token = self.host.open_pages(&reference, pages)?;
            for ch in &mut out {
                for para in ch["paragraphs"].as_array_mut().unwrap() {
                    if let Some(key) = para["imageUrl"].as_str() {
                        para["imageUrl"] = json!(url(&token, key))
                    }
                }
                if ch["imageUrl"] == true {
                    ch["imageUrl"] = json!(url(&token, &format!("item{}", ch["index"])))
                }
            }
            if let Some(old) = self.sessions.insert(format!("pages:{book}"), token) {
                self.host.close(&old)
            }
        }
        if !html_map.is_empty() {
            let token = self.host.open(&reference, html_map)?;
            if let Some(old) = self.sessions.insert(format!("chapters:{book}"), token) {
                self.host.close(&old)
            }
        }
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
fn marks(p: &Partition, book: Option<&str>) -> Result<Vec<V>> {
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
        items.push(v)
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
            for p in c.parts() {
                out.extend(
                    p.search(book, text(a, "query")?)?
                        .into_iter()
                        .map(|r| json!(r)),
                )
            }
        }
        "reader_list_marks" => {
            for p in c.parts() {
                out.extend(marks(p, book)?)
            }
        }
        "reader_upsert_mark" => {
            let mut m = a["mark"].clone();
            let key = text(&m, "id")?.to_owned();
            let p = if let Some(b) = m["bookId"].as_str() {
                c.part(b)?
            } else {
                c.parts()
                    .find(|p| {
                        p.db.query_row(
                            "SELECT 1 FROM marks WHERE id=? AND owned=1 AND book_id IS NULL",
                            [&key],
                            |_| Ok(()),
                        )
                        .is_ok()
                    })
                    .context("detached")?
            };
            if !m["createdAt"].is_string() {
                m["createdAt"] = json!(now())
            }
            let state = match m["anchorState"].as_str() {
                Some("needs_relocation") => "needs_relocation",
                Some("detached") => "detached",
                _ => "anchored",
            };
            p.db.execute("INSERT INTO marks(id,book_id,kind,anchor_state,locator_json,quote,note,color,style,visibility,updated_at) VALUES(?,?,'highlight',?,?,?,?,?,?,?,unixepoch()*1000) ON CONFLICT(id) DO UPDATE SET locator_json=excluded.locator_json,note=excluded.note,color=excluded.color,style=excluded.style,visibility=excluded.visibility,updated_at=excluded.updated_at,revision=revision+1 WHERE marks.owned=1 AND marks.book_id IS excluded.book_id",params![key,m["bookId"].as_str(),state,m.to_string(),m["exact"].as_str(),m["note"].as_str(),m["color"].as_str(),m["style"].as_str(),m["visibility"].as_str()])?;
            return marks(p, m["bookId"].as_str())?
                .into_iter()
                .find(|v| v["id"] == key)
                .context("mark");
        }
        "reader_delete_mark" => {
            for p in c.parts() {
                p.db.execute(
                    "DELETE FROM marks WHERE owned=1 AND id=?",
                    [text(a, "markId")?],
                )?;
            }
            return Ok(V::Null);
        }
        "reader_list_bookmarks" => {
            let p = c.part(book.context("book")?)?;
            for row in p.db.prepare("SELECT id,chapter_index,chapter_key,chapter_title,excerpt,strftime('%Y-%m-%dT%H:%M:%fZ',created_at/1000.0,'unixepoch') FROM bookmarks WHERE book_id=? ORDER BY chapter_index")?.query_map([book],|r|Ok(json!({"id":r.get::<_,String>(0)?,"bookId":book,"chapterIndex":r.get::<_,usize>(1)?,"chapterKey":r.get::<_,String>(2)?,"chapterTitle":r.get::<_,String>(3)?,"excerpt":r.get::<_,String>(4)?,"createdAt":r.get::<_,String>(5)?})))?{out.push(row?)}
        }
        "reader_toggle_bookmark" => {
            let i = &a["input"];
            let b = text(i, "bookId")?;
            let p = c.part(b)?;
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
            let mut finished = 0;
            let mut notes = 0;
            for p in c.parts() {
                finished += p.books()?.iter().filter(|b| b.is_finished).count();
                notes += marks(p, None)?.len();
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
                json!({"finishedCount":finished,"notesCount":notes,"totalMinutes":days.values().map(|d|d.0).sum::<u64>()/60,"monthActiveDays":days.keys().filter(|k|k.starts_with(month)).count(),"days":days.iter().map(|(date,(secs,books))|json!({"date":date,"minutes":secs/60,"booksRead":books})).collect::<Vec<_>>()}),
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
