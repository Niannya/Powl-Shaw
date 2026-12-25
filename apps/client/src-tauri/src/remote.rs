use crate::{State, commands::*, reader};
use anyhow::{Context, Result, ensure};
use ps_api_client::{ApiClient, Revision};
use ps_db::Partition;
use ps_keystore::KeyStore;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value as V, json};
use std::io::Read;
use std::sync::atomic::Ordering::SeqCst;
use tauri::{AppHandle, Manager};

#[derive(Debug)]
pub struct ApiError(String);
impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for ApiError {}
fn response(r: reqwest::blocking::Response) -> Result<V> {
    let mut buf = vec![];
    r.take((32 << 20) + 1).read_to_end(&mut buf)?;
    ensure!(buf.len() <= 32 << 20);
    let mut v: V = serde_json::from_slice(&buf)?;
    ensure!(v["version"] == "v3");
    if v["ok"] != true {
        let code = v["error"]["code"]
            .as_str()
            .filter(|s| s.len() < 64 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'))
            .unwrap_or("request_failed");
        return Err(ApiError(code.into()).into());
    }
    Ok(v["data"].take())
}
fn request(api: &ApiClient, method: &str, path: &str, mut args: V) -> Result<V> {
    let req = api
        .request(method, &format!("/api/mobile/{path}"))?
        .header("X-PowlShaw-Client-Api", "v3");
    let req = if method == "GET" {
        let mut req = req;
        for (k, v) in args.as_object().context("query")? {
            if !v.is_null() && v != "" {
                req = req.query(&[(
                    k,
                    v.as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| v.to_string()),
                )]);
            }
        }
        req
    } else {
        if path != "reading/book" {
            args["operationId"] = json!(id());
        }
        req.json(&args)
    };
    response(req.send()?)
}
fn list(api: &ApiClient, path: &str, mut query: V) -> Result<Vec<V>> {
    let mut result = Vec::new();
    query["limit"] = json!(100);
    for _ in 0..100 {
        let mut v = request(api, "GET", path, query.clone())?;
        result.append(v["items"].as_array_mut().context("page")?);
        if v["nextCursor"].is_null() {
            return Ok(result);
        }
        query["cursor"] = v["nextCursor"].take();
    }
    anyhow::bail!("page limit")
}

impl Client {
    fn scope(&self) -> Option<&str> {
        self.account.as_ref()?.scope.strip_prefix("acct:")
    }
    fn api(&self) -> Result<ApiClient> {
        let bearer = match self.scope() {
            Some(s) => self.vault.get(&format!("device_token_{s}"))?,
            None => None,
        };
        ApiClient::new(bearer)
    }
    fn deactivate(&mut self) -> Result<()> {
        self.epoch.fetch_add(1, SeqCst);
        for (_, t) in self.sessions.drain() {
            self.host.close(&t)
        }
        self.reconciler = Default::default();
        self.account = None;
        set(&self.personal, "scope", &V::Null)
    }
    pub fn activate(&mut self, scope: &str) -> Result<()> {
        ensure!(ps_db::safe_key(scope));
        let p = Partition::open(
            &self.root.join("accounts").join(scope),
            &format!("acct:{scope}"),
        )?;
        prepare(&p)?;
        self.deactivate()?;
        self.account = Some(p);
        set(&self.personal, "scope", &json!(scope))
    }
    fn profile(&self, profile: &V) -> Result<V> {
        let p = self.account.as_ref().context("login")?;
        let mut v = get(p, "session", json!({}))?;
        let scope = self.scope().context("scope")?;
        v["authenticated"] = json!(true);
        v["userId"] = json!(scope);
        v["accountScope"] = json!(scope);
        v["displayName"] = profile["nickname"].clone();
        v["bio"] = json!(profile["bio"].as_str().unwrap_or(""));
        v["avatarUrl"] = profile["avatarUrl"].clone();
        v["role"] = json!("member");
        v["primaryPenName"] = json!(profile["primaryPenName"].as_str().unwrap_or(""));
        v["username"] = json!(v["username"].as_str().unwrap_or(""));
        set(p, "session", &v)?;
        Ok(v)
    }
    pub fn refresh_subscription(&mut self, app: &AppHandle) {
        if self.reconcile(app).is_err() {
            let epoch = self.epoch.fetch_add(1, SeqCst) + 1;
            let active = self.epoch.clone();
            let app = app.clone();
            std::thread::spawn(move || retry(&app, &active, epoch));
        }
    }
    fn reconcile(&mut self, app: &AppHandle) -> Result<()> {
        if self.account.is_none() {
            return Ok(());
        }
        let api = self.api()?;
        let p = self.account.as_mut().unwrap();
        let refs=p.db.prepare("SELECT coalesce(remote_ref,id),content_revision FROM local_books WHERE source_kind='reading_book'")?.query_map([],|r|Ok(Revision{book_ref:r.get(0)?,revision:r.get(1)?}))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut grants = vec![];
        for batch in refs.chunks(100) {
            let status = api.status(batch)?;
            for state in status.books {
                if self
                    .reconciler
                    .lock()
                    .unwrap()
                    .reconcile(&state, &self.host, p)?
                    && !state.can_read
                {
                    invalidate(app)
                }
            }
            grants.push(status.subscription);
        }
        let epoch = self.epoch.fetch_add(1, SeqCst) + 1;
        for grant in grants {
            let app = app.clone();
            let active = self.epoch.clone();
            let reconciler = self.reconciler.clone();
            let host = self.host.clone();
            let dir = p.dir.clone();
            let scope = p.scope.clone();
            std::thread::spawn(move || {
                use tungstenite::{Message, client::IntoClientRequest};
                let _ = (|| -> Result<()> {
                    // A picker or an import may hold the foreground client lock.
                    let mut account = Partition::open(&dir, &scope)?;
                    let mut req = grant.url.into_client_request()?;
                    req.headers_mut()
                        .insert("Authorization", format!("Bearer {}", grant.ticket).parse()?);
                    let (mut socket, _) = tungstenite::connect(req)?;
                    while active.load(SeqCst) == epoch {
                        let msg = socket.read()?;
                        if active.load(SeqCst) != epoch {
                            break;
                        }
                        if let Message::Text(raw) = msg {
                            let mut guard = reconciler.lock().unwrap();
                            if active.load(SeqCst) != epoch {
                                break;
                            }
                            if let Some(e) = guard.frame(raw.as_bytes(), &host, &mut account)? {
                                if e.status == ps_api_client::EventStatus::Restored {
                                    break;
                                }
                                invalidate(&app)
                            }
                        }
                    }
                    Ok(())
                })();
                retry(&app, &active, epoch);
            });
        }
        Ok(())
    }
}
fn retry(app: &AppHandle, active: &std::sync::atomic::AtomicU64, epoch: u64) {
    let mut delay = 3;
    while active.load(SeqCst) == epoch {
        std::thread::sleep(std::time::Duration::from_secs(delay));
        if let Ok(mut g) = app.state::<State>().client.lock()
            && active.load(SeqCst) == epoch
            && let Some(c) = g.as_mut()
        {
            let _ = c.reconcile(app);
        }
        delay = (delay * 2).min(120);
    }
}
fn invalidate(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.reload();
    }
}
fn profile_update(c: &Client, api: &ApiClient, patch: &V) -> Result<V> {
    let mut p = request(api, "GET", "profile/get", json!({}))?;
    let mut body = json!({"expectedRevision":p["revision"]});
    if let Some(name) = patch.get("displayName") {
        body["nickname"] = name.clone()
    }
    if let Some(bio) = patch.get("bio") {
        body["bio"] = bio.clone()
    }
    if body.as_object().unwrap().len() > 1 {
        p = request(api, "PATCH", "profile/update", body)?;
    }
    if let Some(image) = patch["avatarDataUrl"].as_str() {
        use base64::Engine;
        use reqwest::blocking::multipart::{Form, Part};
        let (mime, data) = image
            .strip_prefix("data:")
            .and_then(|s| s.split_once(";base64,"))
            .context("avatar")?;
        ensure!(matches!(mime, "image/png" | "image/jpeg" | "image/webp"));
        let file = Part::bytes(base64::engine::general_purpose::STANDARD.decode(data)?)
            .file_name("avatar")
            .mime_str(mime)?;
        let form = Form::new()
            .part("file", file)
            .text("operationId", id())
            .text("expectedRevision", p["revision"].to_string());
        p = response(
            api.request("PUT", "/api/mobile/profile/avatar")?
                .multipart(form)
                .send()?,
        )?;
    }
    c.profile(&p)
}
fn download(c: &mut Client, api: &ApiClient, slug: &str, app: &AppHandle) -> Result<V> {
    let info = request(api, "GET", "reading/overview", json!({"bookSlug":slug}))?;
    let reference = text(&info, "bookRef")?;
    let revision = info["contentRevision"].as_u64().context("revision")?;
    let mut cursor = V::Null;
    let mut chapters = vec![];
    let mut images = vec![];
    let reading = c.account.as_ref().context("account")?.dir.join("reading");
    let mut size = 0;
    loop {
        let manifest = request(
            api,
            "POST",
            "reading/book",
            json!({"kind":"manifest","bookSlug":slug,"cursor":cursor,"limit":100}),
        )?;
        ensure!(manifest["bookRef"] == reference && manifest["contentRevision"] == revision);
        for item in manifest["items"].as_array().context("manifest")? {
            let ch = request(
                api,
                "POST",
                "reading/book",
                json!({"kind":"chapter","bookSlug":slug,"chapterIndex":item["chapterIndex"],"contentRevision":revision}),
            )?;
            ensure!(ch["bookRef"] == reference && ch["contentRevision"] == revision);
            let html = ps_reader_host::sanitize(text(&ch, "sanitizedHtml")?);
            for (index, media) in ch["mediaRefs"]
                .as_array()
                .context("media")?
                .iter()
                .enumerate()
            {
                let response = api
                    .request("GET", "/api/mobile/reading/media")?
                    .query(&[
                        ("bookSlug", slug),
                        ("mediaRef", media.as_str().context("ref")?),
                    ])
                    .send()?
                    .error_for_status()?;
                let mime = response
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.split(';').next())
                    .context("mime")?
                    .to_owned();
                ensure!(matches!(
                    mime.as_str(),
                    "image/png" | "image/gif" | "image/jpeg" | "image/webp"
                ));
                let mut file = tempfile::NamedTempFile::new_in(&reading)?;
                let len = std::io::copy(&mut response.take((32 << 20) + 1), &mut file)? as usize;
                ensure!(len <= 32 << 20);
                size += len;
                images.push((
                    format!("{reference}-{}", chapters.len()),
                    index,
                    mime,
                    len,
                    file.into_temp_path(),
                ));
            }
            size += html.len();
            ensure!(size <= ps_importer::MAX as usize);
            chapters.push((text(&ch, "title")?.to_owned(), html));
        }
        cursor = manifest["nextCursor"].clone();
        if cursor.is_null() {
            break;
        }
        ensure!(chapters.len() < 10000);
    }
    ensure!(
        !chapters.is_empty()
            && chapters.len() as u64 == info["chapterCount"].as_u64().context("count")?
    );
    let status = api.status(&[Revision {
        book_ref: reference.into(),
        revision,
    }])?;
    ensure!(status.books[0].can_read && status.books[0].enrolled == Some(true));
    c.close_book(reference);
    let p = c.account.as_mut().context("account")?;
    let tx = p.db.transaction()?;
    tx.execute("INSERT INTO local_books(id,source_kind,remote_ref,stable_identity,title,author,format,content_revision,created_at,slug,enrolled,status,file_size_bytes) VALUES(?1,'reading_book',?1,?2,?3,?4,'COREADING',?5,unixepoch()*1000,?6,1,?7,?8) ON CONFLICT(id) DO UPDATE SET title=excluded.title,author=excluded.author,slug=excluded.slug,enrolled=1,status=excluded.status,availability='ready',content_revision=excluded.content_revision,file_size_bytes=excluded.file_size_bytes",params![reference,format!("reading:{slug}"),text(&info,"title")?,text(&info,"author")?,revision,slug,text(&info,"status")?,size])?;
    tx.execute("DELETE FROM spine_items WHERE book_id=?", [reference])?;
    tx.execute("DELETE FROM chapter_fts WHERE book_id=?", [reference])?;
    tx.execute("INSERT OR IGNORE INTO pending_unlinks SELECT book_id,relative_path FROM assets WHERE book_id=? AND kind='illustration'",[reference])?;
    tx.execute(
        "DELETE FROM assets WHERE book_id=? AND kind='illustration'",
        [reference],
    )?;
    for (spine, index, mime, len, path) in &images {
        let name = path.file_name().and_then(|s| s.to_str()).context("media")?;
        tx.execute("INSERT INTO assets(id,book_id,kind,relative_path,size,digest,mime,state,canonical_chapter_slug,origin) VALUES(?,?,'illustration',?,?,?,?,'ready',?,?)",
            params![id(),reference,format!("reading/{name}"),len,format!("{:x}",<sha2::Sha256 as sha2::Digest>::digest(std::fs::read(path)?)),mime,spine,format!("{index:08}")])?;
    }
    for (index, (title, html)) in chapters.into_iter().enumerate() {
        let lines = reader::plain(&html);
        tx.execute("INSERT INTO spine_items(id,book_id,ordinal,kind,title,href,stable_chapter_key,fts_rowid,html,paragraphs_json) VALUES(?1,?2,?3,'chapter',?4,?1,?1,?3+1,?5,?6)",params![format!("{reference}-{index}"),reference,index,title,html,serde_json::to_string(&lines)?])?;
        ps_db::index_chapter(&tx, reference, index, &lines)?;
    }
    tx.commit()?;
    for (_, _, _, _, file) in images {
        file.keep()?;
    }
    p.finish_cleanup()?;
    c.reconcile(app)?;
    Ok(V::Null)
}
fn bubble(b: &V, book: &str, index: u64) -> V {
    json!({"id":b["bubbleRef"],"bookId":book,"chapterIndex":index,"paragraphIndex":b["paragraphIndex"],"quoteText":b["quoteExact"],"body":b["noteText"],"authorName":b["displayName"],"authorAvatarUrl":null,"authorFilterKey":b["readerRef"],"visibility":if b["visibility"]=="private_self"{"private_self"}else{"public"},"likeCount":b["agreeCount"],"viewerLiked":false,"createdAt":b["createdAt"],"replies":[]})
}
fn essay(e: &V, book: &str) -> V {
    let body = e["blocks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    json!({"id":e["essayRef"],"bookId":book,"title":e["title"],"authorName":e["authorSlug"],"authorAvatarUrl":null,"excerpt":body.chars().take(100).collect::<String>(),"body":body,"hasSpoilerWarning":e["hasSpoilerWarning"],"quoteCountChars":e["quotedOriginalWordsCount"],"updatedAt":e["updatedAt"]})
}
fn salon(v: &V) -> V {
    let replies=v["replies"]["items"].as_array().into_iter().flatten().map(|r|json!({"id":r["replyRef"],"authorName":r["author"],"body":r["bodyMarkdown"],"createdAt":r["createdAt"]})).collect::<Vec<_>>();
    let body = v["bodyMarkdown"].as_str().unwrap_or("");
    let category = match v["kind"].as_str() {
        Some("folio") => "合集",
        Some("note") => "随笔",
        Some("thread") => "讨论",
        _ => "",
    };
    json!({"id":v["postRef"],"kind":v["kind"],"title":v["title"].as_str().unwrap_or(""),"summary":body.chars().take(100).collect::<String>(),"body":body,"authorName":v["author"],"authorAvatarUrl":null,"categoryLabel":category,"replyCount":replies.len(),"createdAt":v["createdAt"],"replies":replies})
}
fn nonblank(v: &V) -> Option<&str> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty())
}
fn work(v: &V, edition: &V, idx: Option<usize>) -> V {
    let ordinal = nonblank(&v["ordinal"])
        .map(str::to_owned)
        .or_else(|| v["ordinal"].as_u64().map(|n| n.to_string()))
        .or_else(|| idx.map(|i| format!("{:02}", i + 1)))
        .unwrap_or_default();
    let slug = nonblank(edition)
        .or_else(|| nonblank(&v["eventSlug"]))
        .unwrap_or_default();
    json!({"id":v["slug"],"slug":v["slug"],"editionSlug":slug,"ordinal":ordinal,"title":v["title"],"penName":v["penNames"].as_array().into_iter().flatten().filter_map(V::as_str).collect::<Vec<_>>().join("、"),"trackLabel":"","wordCount":0})
}
fn library_editions(catalog: &[V]) -> Vec<V> {
    let mut editions = std::collections::BTreeMap::new();
    for w in catalog {
        if let Some(slug) = nonblank(&w["eventSlug"]) {
            let (title, count) = editions.entry(slug).or_insert((None, 0usize));
            *title = title.or_else(|| nonblank(&w["eventTitle"]));
            *count += 1;
        }
    }
    editions.into_iter().map(|(slug, (title, count))| {
        json!({"id":slug,"slug":slug,"title":title.unwrap_or(slug),"editionNumber":"","kind":"event","theme":"","workCount":count})
    }).collect()
}
fn feed(v: &V) -> V {
    let e = &v["excerpt"];
    let l = &v["list"];
    let mut item = json!({"id":v["entityRef"],"authorName":v["author"],"authorAvatarUrl":null,"createdAt":v["createdAt"],"likeCount":0,"viewerLiked":false,"replyCount":0,"replies":[]});
    let fields = match v["kind"].as_str() {
        Some("bubble") => {
            json!({"kind":"coreading_bubble","quoteText":v["quote"],"commentary":v["note"],"coReadingSlug":v["bookSlug"],"chapterLabel":v["chapterIndex"].to_string()})
        }
        Some("list") => {
            json!({"kind":"book_list","commentary":l["description"],"listTitle":l["title"],"listItems":l["items"].as_array().into_iter().flatten().map(|b|json!({"title":b["book"]["title"].as_str().unwrap_or(""),"author":b["book"]["author"].as_str().unwrap_or(""),"recommendation":b["recommendation"]})).collect::<Vec<_>>()})
        }
        _ => {
            json!({"kind":"local_excerpt","commentary":e["noteText"],"quoteText":e["quoteText"],"bookTitle":e["book"]["title"].as_str().unwrap_or(""),"bookAuthor":e["book"]["author"].as_str().unwrap_or("")})
        }
    };
    item.as_object_mut()
        .unwrap()
        .extend(fields.as_object().unwrap().clone());
    item
}

pub fn execute(c: &mut Client, name: &str, a: &V, app: &AppHandle) -> Result<V> {
    let api = c.api()?;
    let i = &a["input"];
    let uid = c.account.as_ref();
    let user = uid
        .map(|p| get(p, "session", json!({})))
        .transpose()?
        .unwrap_or_default();
    let book = a["bookId"].as_str().or(i["bookId"].as_str()).unwrap_or("");
    let slug = if !book.is_empty() {
        let found = uid
            .map(|p| {
                p.db.query_row(
                    "SELECT slug FROM local_books WHERE id=? OR remote_ref=?",
                    params![book, book],
                    |r| r.get::<_, String>(0),
                )
                .optional()
            })
            .transpose()?
            .flatten();
        found.unwrap_or_else(|| {
            get(&c.personal, &format!("slug:{book}"), json!(book))
                .unwrap_or_default()
                .as_str()
                .unwrap_or(book)
                .to_owned()
        })
    } else {
        String::new()
    };
    let index = a["chapterIndex"]
        .as_u64()
        .or(i["chapterIndex"].as_u64())
        .unwrap_or(0);
    let post = |path: &str, body: V| request(&api, "POST", path, body);
    let fetch = |path: &str, body: V| request(&api, "GET", path, body);
    let items = |path: &str, q: V| list(&api, path, q);
    let mut result = vec![];
    match name {
        "auth_get_session" => {
            if uid.is_none() {
                return Ok(V::Null);
            }
            return match fetch("profile/get", json!({})) {
                Ok(profile) => c.profile(&profile),
                Err(e) if e.downcast_ref::<reqwest::Error>().is_some() => {
                    Ok(if user["authenticated"] == true {
                        user
                    } else {
                        V::Null
                    })
                }
                Err(e)
                    if e.downcast_ref::<ApiError>().is_some_and(|e| {
                        matches!(
                            e.0.as_str(),
                            "unauthorized" | "session_revoked" | "session_expired"
                        )
                    }) =>
                {
                    c.deactivate()?;
                    Ok(V::Null)
                }
                Err(e) => Err(e),
            };
        }
        "auth_login" | "auth_register" | "auth_change_password" => {
            let username = i["username"]
                .as_str()
                .or(i["identifier"].as_str())
                .or(user["username"].as_str())
                .unwrap_or("");
            let mut body = json!({"deviceLabel":format!("破晓 {}",std::env::consts::OS),"devicePlatform":std::env::consts::OS,"appVersion":env!("CARGO_PKG_VERSION")});
            let route = if name == "auth_change_password" {
                body["currentPassword"] = i["currentPassword"].clone();
                body["newPassword"] = i["newPassword"].clone();
                "auth/change-password"
            } else {
                body["username"] = json!(username);
                body["password"] = i["password"].clone();
                if name == "auth_register" {
                    body["inviteCode"] = i["inviteCode"].clone();
                    body["initialDisplayName"] = i["displayName"].clone();
                    body["initialAuthorSlug"] = json!(username.replace('_', "-"));
                    "auth/register"
                } else {
                    "auth/login"
                }
            };
            let grant = post(route, body)?;
            let scope = text(&grant, "opaqueAccountScope")?;
            ensure!(ps_db::safe_key(scope));
            c.vault
                .set(&format!("device_token_{scope}"), text(&grant, "token")?)?;
            c.activate(scope)?;
            set(
                c.account.as_ref().unwrap(),
                "session",
                &json!({"username":username}),
            )?;
            let profile = request(&c.api()?, "GET", "profile/get", json!({}))?;
            let session = c.profile(&profile)?;
            c.refresh_subscription(app);
            return Ok(if name == "auth_change_password" {
                V::Null
            } else {
                session
            });
        }
        "auth_logout" => {
            let _ = post("session/logout", json!({}));
            let key = c.scope().map(|s| format!("device_token_{s}"));
            c.deactivate()?;
            if let Some(key) = key {
                c.vault.remove(&key)?;
            }
            return Ok(V::Null);
        }
        "auth_list_devices" => {
            for d in items("session/devices", json!({}))? {
                result.push(json!({"id":d["sessionRef"],"deviceLabel":d["deviceLabel"],"devicePlatform":d["devicePlatform"],"appVersion":d["appVersion"],"lastSeenAt":d["lastSeenAt"].as_str().unwrap_or(""),"isCurrent":d["isCurrent"]}))
            }
        }
        "auth_revoke_device" => {
            post("session/revoke", json!({"sessionRef":a["sessionId"]}))?;
            return Ok(V::Null);
        }
        "profile_update" => return profile_update(c, &api, &a["patch"]),
        "reading_list_lobby" => {
            let cached = uid.map(|p| p.books()).transpose()?.unwrap_or_default();
            for b in items("reading/lobby", json!({}))? {
                let key = text(&b, "bookRef")?;
                set(&c.personal, &format!("slug:{key}"), &b["bookSlug"])?;
                result.push(json!({"id":key,"slug":b["bookSlug"],"editionNo":"","title":b["title"],"author":b["author"],"description":"","coverUrl":null,"status":if b["status"]=="concluded"{"concluded"}else{"active"},"enrolled":b["enrolled"],"enrolledCount":0,"bubbleCount":0,"essayCount":0,"totalChapters":b["chapterCount"],"viewerCompletedChapters":cached.iter().find(|v|v.id==key).map_or(0,|v|v.completed_chapter_keys.len()),"viewerCurrentChapter":cached.iter().find(|v|v.id==key).map_or(0,|v|v.current_chapter_index),"offlineCached":cached.iter().any(|v|v.id==key&&v.offline_ready)}))
            }
        }
        "reading_enroll" => {
            post("reading/enroll", json!({"bookSlug":slug}))?;
            return Ok(V::Null);
        }
        "reading_download_offline" => return download(c, &api, &slug, app),
        "reading_list_matrix" => {
            for r in items("reading/matrix", json!({"bookSlug":slug}))? {
                let ch = r["chapterIndex"].as_u64().unwrap_or(1).saturating_sub(1);
                result.push(json!({"readerFilterKey":r["readerRef"],"readerName":r["displayName"],"avatarUrl":null,"currentChapterIndex":ch,"completedChapterIndices":if r["completed"]==true{vec![ch]}else{vec![]},"totalMinutes":r["readingSeconds"].as_u64().unwrap_or(0)/60}))
            }
        }
        "reading_list_bubbles" => {
            let rows = items(
                "reading/bubbles",
                json!({"bookSlug":slug,"chapterIndex":index+1}),
            )?;
            for r in rows.iter().filter(|r| r["parentRef"].is_null()) {
                let mut v = bubble(r, book, index);
                v["replies"]=json!(rows.iter().filter(|x|x["parentRef"]==r["bubbleRef"]).map(|x|json!({"id":x["bubbleRef"],"authorName":x["displayName"],"authorAvatarUrl":null,"body":x["noteText"],"createdAt":x["createdAt"]})).collect::<Vec<_>>());
                if let Some(p) = uid {
                    v["viewerLiked"] = get(p, &format!("liked:{}", r["bubbleRef"]), json!(false))?
                }
                result.push(v)
            }
        }
        "reading_create_bubble" => {
            let quote = text(i, "quoteText")?;
            let data = post(
                "reading/bubbles/create",
                json!({"targetType":"book_chapter","targetRef":format!("{}:{}",slug,index+1),"authorSlug":null,"quoteExact":quote,"quotePrefix":"","quoteSuffix":"","paragraphIndex":i["paragraphIndex"],"charOffsetStart":0,"charOffsetEnd":quote.encode_utf16().count(),"noteText":i["body"],"visibility":if i["visibility"]=="private_self"{"private_self"}else{"co_reading_shared"}}),
            )?;
            return Ok(bubble(
                &json!({"bubbleRef":data["id"],"paragraphIndex":i["paragraphIndex"],"quoteExact":quote,"noteText":i["body"],"displayName":user["displayName"],"readerRef":"","visibility":i["visibility"],"agreeCount":0,"createdAt":now()}),
                book,
                index,
            ));
        }
        "reading_reply_bubble" => {
            post(
                "reading/bubbles/reply",
                json!({"bubbleRef":a["bubbleId"],"noteText":a["body"]}),
            )?;
            return Ok(V::Null);
        }
        "reading_toggle_bubble_like" | "circle_toggle_like" => {
            let p = uid.context("login")?;
            let is_bubble = name.starts_with("reading");
            let target = if is_bubble {
                &a["bubbleId"]
            } else {
                &a["entryId"]
            };
            let key = format!("liked:{target}");
            let on = get(p, &key, json!(false))? != true;
            let state = if is_bubble {
                post(
                    "reading/bubbles/react",
                    json!({"bubbleRef":target,"kind":"agree","desiredState":on}),
                )?
            } else {
                post(
                    "circle/excerpts/react",
                    json!({"excerptRef":target,"desiredState":on}),
                )?
            };
            set(p, &key, &state["active"])?;
            return Ok(V::Null);
        }
        "reading_list_essays" => {
            for e in items("reading/essays", json!({"bookSlug":slug}))? {
                result.push(essay(
                    &fetch("reading/essays/detail", json!({"essayRef":e["essayRef"]}))?,
                    book,
                ))
            }
        }
        "reading_save_essay" => {
            let data = post(
                "reading/essays/save",
                json!({"bookSlug":slug,"title":i["title"],"authorSlug":user["username"].as_str().unwrap_or("").replace('_',"-"),"visibility":"public","hasSpoilerWarning":i["hasSpoilerWarning"],"blocks":[{"kind":"paragraph","text":i["body"]}],"quotedOriginalWordsCount":0,"expectedRevision":0}),
            )?;
            return Ok(essay(
                &fetch("reading/essays/detail", json!({"essayRef":data["id"]}))?,
                book,
            ));
        }
        "circle_list_feed" => {
            let kind = match a["filter"].as_str() {
                Some("coreading") => json!("bubble"),
                Some("excerpt" | "list") => a["filter"].clone(),
                _ => V::Null,
            };
            for row in items("circle/feed", json!({"kind":kind}))? {
                let mut item = feed(&row);
                if let Some(p) = uid {
                    item["viewerLiked"] = get(p, &format!("liked:{}", item["id"]), json!(false))?
                }
                result.push(item)
            }
        }
        "circle_publish_excerpt" | "circle_publish_book_list" => {
            let share = |title: &V, author: &V, mask: u64| -> Result<V> {
                use sha2::{Digest, Sha256};
                let identity = format!(
                    "{:x}",
                    Sha256::digest(format!("{}:{title}:{author}", user["accountScope"]))
                );
                post(
                    "circle/shares",
                    json!({"expectedRevision":0,"bookIdentity":identity,"kind":"book","policyMask":mask,"title":if mask&1!=0{title}else{&V::Null},"author":if mask&2!=0{author}else{&V::Null}}),
                )
            };
            let mut row = json!({"author":user["displayName"],"createdAt":now()});
            if name == "circle_publish_excerpt" {
                let card = share(
                    &i["bookTitle"],
                    &i["bookAuthor"],
                    i["policyMask"].as_u64().context("policy")?,
                )?;
                let mut excerpt = json!({"expectedRevision":0,"shareId":card["shareId"],"quoteText":i["quoteText"],"noteText":i["commentary"],"visibility":"public"});
                row["entityRef"] = post("circle/excerpts", excerpt.clone())?["id"].clone();
                excerpt["book"] = card;
                row["kind"] = json!("excerpt");
                row["excerpt"] = excerpt;
            } else {
                let mut books = vec![];
                for b in i["items"].as_array().context("items")? {
                    let card = share(&b["title"], &b["author"], 3)?;
                    books.push(
                        json!({"shareId":card["shareId"],"recommendation":b["recommendation"]}),
                    )
                }
                let l = post(
                    "circle/shares",
                    json!({"kind":"list","expectedRevision":0,"visibility":"public","title":i["title"],"description":i["description"],"items":books}),
                )?;
                row["kind"] = json!("list");
                row["entityRef"] = l["listId"].clone();
                row["list"] = l;
            }
            return Ok(feed(&row));
        }
        "circle_reply_entry" => {
            post(
                "circle/excerpts/reply",
                json!({"excerptRef":a["entryId"],"body":a["body"]}),
            )?;
            return Ok(V::Null);
        }
        "powlshaw_list_bulletins" => {
            for b in items("powlshaw/bulletins", json!({}))? {
                result.push(json!({"id":b["bulletinRef"],"title":b["title"],"summary":text(&b,"bodyMarkdown")?.chars().take(90).collect::<String>(),"body":b["bodyMarkdown"],"pinned":b["pinned"],"publishedAt":b["publishedAt"]}))
            }
        }
        "powlshaw_list_salon" => {
            for b in items("powlshaw/salon/list", json!({"kind":a["kind"]}))? {
                result.push(salon(&fetch(
                    "powlshaw/salon/detail",
                    json!({"postRef":b["postRef"]}),
                )?))
            }
        }
        "powlshaw_publish_salon_note" => {
            let data = post(
                "powlshaw/salon/notes",
                json!({"title":i["title"],"bodyMarkdown":i["body"],"visibility":"public"}),
            )?;
            let mut row = salon(&fetch(
                "powlshaw/salon/detail",
                json!({"postRef":data["id"]}),
            )?);
            row["categoryLabel"] = i["categoryLabel"].clone();
            return Ok(row);
        }
        "powlshaw_reply_salon_post" => {
            post(
                "powlshaw/salon/reply",
                json!({"postRef":a["postId"],"bodyMarkdown":a["body"]}),
            )?;
            return Ok(V::Null);
        }
        "powlshaw_list_library_editions" | "powlshaw_list_library_works" => {
            let catalog = items(
                "powlshaw/library/catalog",
                json!({"eventSlug":a["editionSlug"],"query":a["query"]}),
            )?;
            if name.ends_with("editions") {
                result = library_editions(&catalog);
            } else {
                result = catalog
                    .iter()
                    .enumerate()
                    .map(|(idx, w)| work(w, &a["editionSlug"], Some(idx)))
                    .collect()
            }
        }
        "powlshaw_load_library_work" => {
            let w = fetch("powlshaw/library/work", json!({"slug":a["workSlug"]}))?;
            ensure!(w["allowBookshelf"] == false);
            let mut v = work(&w, &V::Null, None);
            v["allowBookshelf"] = json!(false);
            let lines = reader::plain(&ps_reader_host::sanitize(text(&w, "sanitizedHtml")?));
            v["paragraphs"] = json!(reader::paragraphs(&lines));
            v["wordCount"] = json!(lines.iter().map(|s| s.chars().count()).sum::<usize>());
            return Ok(v);
        }
        "inbox_list" => {
            for item in items("inbox/list", json!({}))? {
                result.push(json!({"id":item["notificationRef"],"kind":match item["type"].as_str(){Some("bubble_replied")=>"bubble_reply",Some("salon_replied")=>"salon_reply",_=>"system"},"title":item["actorDisplay"],"preview":item["excerpt50"],"read":item["isRead"],"createdAt":item["createdAt"]}))
            }
        }
        "inbox_mark_all_read" => {
            post("inbox/read", json!({"all":true}))?;
            return Ok(V::Null);
        }
        _ => anyhow::bail!("unknown command"),
    }
    Ok(V::Array(result))
}

#[cfg(test)]
mod mapping_tests {
    use super::*;

    #[test]
    fn catalog_preserves_ordinals_and_uses_nonempty_edition_titles() {
        let rows = [
            json!({"eventSlug":"first","eventTitle":"  ","ordinal":" "}),
            json!({"eventSlug":"first","eventTitle":" 春季 ","ordinal":"A1"}),
            json!({"eventSlug":"second","ordinal":12}),
            json!({"eventSlug":" "}),
        ];
        assert_eq!(work(&rows[0], &V::Null, Some(0))["ordinal"], "01");
        assert_eq!(work(&rows[1], &V::Null, Some(1))["ordinal"], "A1");
        assert_eq!(work(&rows[2], &V::Null, Some(2))["ordinal"], "12");
        let editions = library_editions(&rows);
        assert_eq!(editions.len(), 2);
        assert_eq!(editions[0]["title"], "春季");
        assert_eq!(editions[0]["workCount"], 2);
        assert_eq!(editions[1]["title"], "second");
    }

    #[test]
    fn salon_labels_follow_kind() {
        for (kind, label) in [
            ("folio", "合集"),
            ("note", "随笔"),
            ("thread", "讨论"),
            ("other", ""),
        ] {
            assert_eq!(salon(&json!({"kind":kind}))["categoryLabel"], label);
        }
    }
}
