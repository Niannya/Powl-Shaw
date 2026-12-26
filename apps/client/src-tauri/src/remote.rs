use crate::{State, commands::*, reader};
use anyhow::{Context, Result, ensure};
use ps_api_client::{
    ApiClient, DEFAULT_BASE_URL, Grant, HttpFailure, Revision, checked_response,
    network_error_code, normalize_base_url, read_json, send_get_with_retry,
};
use ps_db::Partition;
use ps_keystore::KeyStore;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value as V, json};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::Arc;
use std::sync::atomic::Ordering::SeqCst;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

mod refresh;
pub(crate) use refresh::refresh_later;

type BookIds = HashMap<String, (String, Option<String>)>;

#[derive(Debug)]
pub struct ApiError(pub(crate) String);
impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for ApiError {}

fn session_denied(error: &anyhow::Error) -> bool {
    if let Some(failure) = error.downcast_ref::<HttpFailure>() {
        return !failure.rate_limited() && matches!(failure.status.as_u16(), 401 | 403);
    }
    error.downcast_ref::<ApiError>().is_some_and(|e| {
        matches!(
            e.0.as_str(),
            "unauthorized" | "forbidden" | "session_revoked" | "session_expired"
        )
    })
}

fn session_transient(error: &anyhow::Error) -> bool {
    if let Some(failure) = error.downcast_ref::<HttpFailure>() {
        return failure.rate_limited()
            || failure.status.is_server_error()
            || failure.status.as_u16() == 408
            || (failure.status.is_success()
                && matches!(
                    failure.code.as_str(),
                    "timeout" | "network_error" | "unavailable" | "internal_error"
                ));
    }
    error.downcast_ref::<reqwest::Error>().is_some_and(|e| {
        e.status()
            .is_none_or(|s| s.is_server_error() || matches!(s.as_u16(), 408 | 429))
    }) || error.downcast_ref::<std::io::Error>().is_some()
        || error.downcast_ref::<ApiError>().is_some_and(|e| {
            matches!(
                e.0.split(':').next(),
                Some(
                    "unavailable" | "internal_error" | "rate_limited" | "network_error" | "timeout"
                )
            )
        })
}

fn device_metadata() -> V {
    json!({"deviceLabel":format!("PowlShaw {}",std::env::consts::OS),"devicePlatform":std::env::consts::OS,"appVersion":env!("CARGO_PKG_VERSION")})
}

fn client(bearer: Option<String>, origin: &str) -> Result<ApiClient> {
    ApiClient::with_base_url(bearer, env!("CARGO_PKG_VERSION"), origin)
}

fn validated_origin(value: &str) -> Result<String> {
    normalize_base_url(value).map_err(|_| ApiError("invalid_base_url".into()).into())
}

/// Read the personal API origin, validating persisted input on every use.
pub fn get_api_origin(c: &Client) -> Result<String> {
    let stored = get(&c.personal, "api_origin", V::Null)?;
    match stored {
        V::Null => Ok(DEFAULT_BASE_URL.into()),
        V::String(origin) => validated_origin(&origin),
        _ => Err(ApiError("invalid_base_url".into()).into()),
    }
}

/// Persist a validated HTTPS origin. Passing None restores the default.
pub fn set_api_origin(c: &Client, base_url: Option<&str>) -> Result<String> {
    let origin = validated_origin(base_url.unwrap_or(DEFAULT_BASE_URL))?;
    set(&c.personal, "api_origin", &json!(origin))?;
    Ok(origin)
}

/// Probe a candidate without saving it or reading the account's device credential.
/// With no candidate, probe the currently configured origin.
pub fn probe_api_origin(c: &Client, base_url: Option<&str>) -> Result<V> {
    let origin = match base_url {
        Some(input) => validated_origin(input)?,
        None => get_api_origin(c)?,
    };
    Ok(client(None, &origin)?.probe_connection())
}

fn session_profile(api: &ApiClient) -> Result<V> {
    let request = api
        .request("GET", "/api/mobile/profile/get")?
        .header("X-PowlShaw-Client-Api", "v3");
    send_get_with_retry(request, session_response)
}

fn session_response(reply: reqwest::blocking::Response) -> Result<V> {
    response(reply)
}

// Keep the structured status for retry/session decisions and expose only a
// stable public code through the existing IPC error adapter.
fn public_error(error: anyhow::Error) -> anyhow::Error {
    if error.is::<ApiError>() {
        return error;
    }
    if let Some(failure) = error.downcast_ref::<HttpFailure>() {
        let code = failure.to_string();
        return error.context(ApiError(code));
    }
    if let Some(code) = network_error_code(&error) {
        return error.context(ApiError(code.into()));
    }
    if let Some(io) = error.downcast_ref::<std::io::Error>() {
        let timeout = io.kind() == std::io::ErrorKind::TimedOut
            || io
                .get_ref()
                .and_then(|source| source.downcast_ref::<reqwest::Error>())
                .is_some_and(reqwest::Error::is_timeout);
        return error.context(ApiError(
            if timeout { "timeout" } else { "network_error" }.into(),
        ));
    }
    error
}

pub(crate) fn response(r: reqwest::blocking::Response) -> Result<V> {
    let mut body = read_json(r, 32 << 20).map_err(public_error)?;
    if body["version"] != "v3" || body["ok"] != true {
        return Err(ApiError("request_failed".into()).into());
    }
    Ok(body["data"].take())
}

fn app_platform() -> &'static str {
    #[cfg(target_os = "android")]
    return "android";
    #[cfg(target_os = "ios")]
    return "ios";
    #[cfg(target_os = "macos")]
    return "macos";
    #[cfg(target_os = "linux")]
    return "linux";
    #[cfg(target_os = "windows")]
    return "windows";
    #[allow(unreachable_code)]
    "windows"
}

fn semver_tuple(value: &str) -> Option<[u64; 3]> {
    let mut parts = value.split('.');
    let mut result = [0; 3];
    for n in &mut result {
        let part = parts.next()?;
        if (part.len() > 1 && part.starts_with('0')) || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *n = part.parse().ok()?;
        if *n > 9_007_199_254_740_991 {
            return None;
        }
    }
    parts.next().is_none().then_some(result)
}

fn app_update(origin: &str, fresh: bool) -> V {
    let load = || -> Result<V> {
        let mut request = client(None, origin)?
            .request("GET", "/api/app/version")?
            .query(&[("platform", app_platform())]);
        if fresh {
            request = request.query(&[("fresh", "1")]);
        }
        send_get_with_retry(request, |reply| read_json(reply, 1 << 20))
    };
    update_info(&load().unwrap_or_default(), env!("CARGO_PKG_VERSION"))
}

fn update_info(payload: &V, current: &str) -> V {
    let latest = payload["latestVersion"].as_str().unwrap_or_default();
    let comparison = semver_tuple(latest).zip(semver_tuple(current));
    let trusted = payload["unavailable"] != true
        && payload["status"] != "unavailable"
        && matches!(payload["source"].as_str(), Some("github" | "atom"))
        && payload["tagName"] == format!("app-v{latest}")
        && payload["title"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty())
        && payload["releaseUrl"]
            .as_str()
            .and_then(|s| reqwest::Url::parse(s).ok())
            .is_some_and(|url| url.scheme() == "https" && url.host_str().is_some())
        && (payload["publishedAt"].is_null() || payload["publishedAt"].is_string())
        && payload["notesSummary"]
            .as_array()
            .is_some_and(|items| items.iter().all(V::is_string));
    let Some((latest_version, installed)) = comparison.filter(|_| trusted) else {
        return json!({"status":"unavailable","currentVersion":current,"latestVersion":"",
            "hasUpdate":false,"title":"","tagName":"","notesSummary":[],
            "releaseUrl":null,"publishedAt":null,"downloadUrl":null});
    };
    let has_update = latest_version > installed;
    let candidate = match app_platform() {
        "android" => payload["directAndroidApkUrl"]
            .as_str()
            .or(payload["androidApkUrl"].as_str()),
        "ios" => payload["directIosIpaUrl"]
            .as_str()
            .or(payload["iosIpaUrl"].as_str()),
        _ => None,
    };
    let download_url = candidate.map(|url| {
        if url.starts_with('/') {
            format!("https://powlshaw.com{url}")
        } else {
            url.to_owned()
        }
    });
    json!({
        "status": if has_update { "available" } else { "current" },
        "currentVersion": current,
        "latestVersion": latest,
        "hasUpdate": has_update,
        "tagName": payload["tagName"],
        "title": payload["title"],
        "notesSummary": payload["notesSummary"],
        "publishedAt": payload["publishedAt"],
        "downloadUrl": download_url,
        "releaseUrl": payload["releaseUrl"]
    })
}
fn submission_id(args: &V) -> Result<uuid::Uuid> {
    let operation_id: Option<String> = args
        .get("operationId")
        .map(|v| v.as_str().map(str::to_owned).context("operationId"))
        .transpose()?;
    match operation_id.as_deref() {
        // Older callers have no retry identity. Never derive one from the content:
        // two separate submissions of the same text must remain distinct.
        None => Ok(uuid::Uuid::new_v4()),
        Some(raw) => {
            let uuid = uuid::Uuid::try_parse(raw)?;
            ensure!(!uuid.is_nil() && raw.len() == 36, "operationId");
            Ok(uuid)
        }
    }
}

fn stage_id(submission: uuid::Uuid, path: &str, index: usize) -> uuid::Uuid {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(format!("{submission}/{path}/{index}"));
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    // UUIDv8, with the RFC variant and a deterministic per-stage payload.
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    uuid::Uuid::from_bytes(bytes)
}

fn write(
    api: &ApiClient,
    method: &str,
    path: &str,
    mut body: V,
    operation: uuid::Uuid,
) -> Result<V> {
    body["operationId"] = json!(operation.to_string());
    request(api, method, path, body)
}

fn request(api: &ApiClient, method: &str, path: &str, args: V) -> Result<V> {
    let req = api
        .request(method, &format!("/api/mobile/{path}"))?
        .header("X-PowlShaw-Client-Api", "v3");
    if method == "GET" {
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
        return send_get_with_retry(req, response);
    }
    ensure!(path == "reading/book" || args["operationId"].is_string());
    response(
        req.json(&args)
            .send()
            .map_err(reqwest::Error::without_url)?,
    )
}
fn list(api: &ApiClient, path: &str, query: V) -> Result<Vec<V>> {
    let (rows, more) = first_pages(100, query, |query| request(api, "GET", path, query))?;
    ensure!(more.is_null(), "page limit");
    Ok(rows)
}
/// Community timelines grow without bound. Read only the pages on screen, and
/// report whether older rows remain.
fn first_pages(
    pages: u64,
    mut query: V,
    mut fetch: impl FnMut(V) -> Result<V>,
) -> Result<(Vec<V>, V)> {
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    query["limit"] = json!(100);
    let mut next = V::Null;
    for _ in 0..pages.clamp(1, 100) {
        if !query["cursor"].is_null() {
            seen.insert(query["cursor"].to_string());
        }
        let mut page = fetch(query.clone())?;
        let items = page["items"].as_array_mut().context("page")?;
        ensure!(items.len() <= 100, "page limit");
        rows.append(items);
        next = page["nextCursor"].take();
        if next.is_null() {
            break;
        }
        ensure!(next.is_object(), "invalid cursor");
        ensure!(!seen.contains(&next.to_string()), "repeated cursor");
        query["cursor"] = next.clone();
    }
    Ok((rows, next))
}

fn valid_timeline_cursor(cursor: &V) -> bool {
    let field = |s: &str| (1..=256).contains(&s.chars().count());
    cursor.is_null()
        || (cursor.as_object().is_some_and(|obj| obj.len() == 2)
            && cursor["id"].as_str().is_some_and(field)
            && (cursor["sortKey"].as_str().is_some_and(field)
                || cursor["sortKey"]
                    .as_i64()
                    .is_some_and(|n| n.unsigned_abs() <= 9_007_199_254_740_991)))
}

fn timeline(args: &V, mut query: V, mut fetch: impl FnMut(V) -> Result<V>) -> Result<(Vec<V>, V)> {
    // Explicit null is the first page of the cursor protocol. Only legacy
    // callers omitting the field altogether may request a bounded prefix.
    let pages = if let Some(cursor) = args.get("cursor") {
        query["cursor"] = cursor.clone();
        1
    } else {
        args["pages"].as_u64().unwrap_or(1)
    };
    ensure!(valid_timeline_cursor(&query["cursor"]), "invalid cursor");
    first_pages(pages, query, |q| {
        let page = fetch(q)?;
        ensure!(valid_timeline_cursor(&page["nextCursor"]), "invalid cursor");
        Ok(page)
    })
}

fn circle_query(args: &V) -> V {
    let kind = match args["filter"].as_str() {
        Some("coreading") => Some("bubble"),
        Some(kind @ ("excerpt" | "list")) => Some(kind),
        _ => None,
    };
    json!({"kind": kind})
}

fn merge_lobby(public: Vec<V>, members: Vec<V>) -> Result<Vec<V>> {
    let mut rows: Vec<V> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut withdrawn = HashSet::new();
    for (is_member, books) in [(false, public), (true, members)] {
        for mut book in books {
            let key = text(&book, "bookRef")?.to_owned();
            if book["status"] == "taken_down" {
                withdrawn.insert(key);
                continue;
            }
            if is_member && book["enrolled"] != true {
                continue;
            }
            if let Some(&i) = index.get(&key) {
                let prior: &mut V = &mut rows[i];
                let enrolled = prior["enrolled"] == true || book["enrolled"] == true;
                prior
                    .as_object_mut()
                    .context("book")?
                    .extend(book.as_object().context("book")?.clone());
                prior["enrolled"] = json!(enrolled);
            } else {
                // Legacy shelf summaries omit softDeleted. An enrolled book
                // absent from the complete public lobby is member-only.
                if !book["softDeleted"].is_boolean() {
                    book["softDeleted"] = json!(is_member);
                }
                index.insert(key, rows.len());
                rows.push(book);
            }
        }
    }
    rows.retain(|b| {
        !withdrawn.contains(b["bookRef"].as_str().unwrap_or_default())
            && (b["softDeleted"] != true || b["enrolled"] == true)
    });
    Ok(rows)
}

pub(crate) type SharedAccess = Arc<std::sync::Mutex<ReadingAccess>>;

// Hold this guard through local commits, never through a network request.
pub(crate) fn lock_readable<'a>(
    access: &'a SharedAccess,
    id: &str,
    reference: &str,
) -> Result<std::sync::MutexGuard<'a, ReadingAccess>> {
    let gate = access
        .lock()
        .map_err(|_| anyhow::anyhow!("access unavailable"))?;
    ensure!(
        !gate.closed && !gate.denied(id) && !gate.denied(reference),
        "book unavailable"
    );
    Ok(gate)
}

#[derive(Clone)]
struct Block {
    alias: (String, Option<String>),
    taken_down: bool,
}

#[derive(Default)]
pub struct ReadingAccess {
    scope: Option<String>,
    downloads: HashMap<String, ActiveDownload>,
    status_retry_at: Option<Instant>,
    closed: bool,
    refresh: refresh::Queue,
    writes: Arc<std::sync::Mutex<()>>,
    sockets: HashMap<u64, std::net::TcpStream>,
    next_socket: u64,
    retry_waiter: Option<std::thread::Thread>,
    revisions: HashMap<String, u64>,
    blocked: HashMap<String, Block>,
    denial_retry: HashMap<String, u64>,
    restore_hints: HashMap<String, u64>,
    purging: HashSet<String>,
    cleanup: Option<std::sync::mpsc::Sender<Cleanup>>,
    retry_epoch: Option<u64>,
    renew_after: i64,
}

#[derive(Clone, PartialEq, Eq, Hash)]
enum Cleanup {
    Purge(String),
    Discard(uuid::Uuid),
    Sweep,
}

impl ReadingAccess {
    #[cfg(test)]
    pub(crate) fn queue_test_takedown(&mut self, key: &str) -> Result<()> {
        // Leave the purge queued so the test sees only the in-memory block.
        let (sender, _pending) = std::sync::mpsc::channel();
        self.cleanup = Some(sender);
        self.block(&BookIds::new(), key, 1, true)
    }

    fn begin_retry(&mut self, epoch: u64) -> bool {
        if self.closed || self.retry_epoch.is_some_and(|prior| prior >= epoch) {
            return false;
        }
        self.retry_epoch = Some(epoch);
        true
    }

    pub(crate) fn denied(&self, id: &str) -> bool {
        self.closed
            || self.blocked.contains_key(id)
            || self
                .blocked
                .values()
                .any(|b| b.alias.0 == id || b.alias.1.as_deref() == Some(id))
    }

    pub(crate) fn check_revision(&self, scope: &str, key: &str, revision: u64) -> Result<()> {
        ensure!(
            self.scope.as_deref().is_none_or(|bound| bound == scope)
                && self.accepts(key, revision, true)
                && !self.purging.contains(key),
            "book status changed"
        );
        Ok(())
    }

    fn accepts(&self, key: &str, revision: u64, live: bool) -> bool {
        !self.closed
            && self.revisions.get(key).is_none_or(|&prior| {
                revision > prior
                    || (revision == prior
                        && !(live && self.blocked.get(key).is_some_and(|b| b.taken_down)))
            })
    }

    fn block(&mut self, ids: &BookIds, key: &str, revision: u64, taken_down: bool) -> Result<()> {
        let alias = ids.get(key).cloned().unwrap_or_else(|| (key.into(), None));
        let prior = self.revisions.insert(key.into(), revision);
        self.blocked.insert(key.into(), Block { alias, taken_down });
        if prior != Some(revision) || taken_down {
            self.denial_retry.remove(key);
            self.restore_hints.remove(key);
        }
        if let Some(active) = self.downloads.remove(key) {
            self.cleanup
                .as_ref()
                .context("cleanup worker")?
                .send(Cleanup::Discard(active.batch))?;
        }
        if taken_down && self.purging.insert(key.into()) {
            self.cleanup
                .as_ref()
                .context("cleanup worker")?
                .send(Cleanup::Purge(key.into()))?;
        }
        Ok(())
    }

    fn denial_retry(&self, key: &str, revision: u64) -> bool {
        self.denial_retry.get(key) == Some(&revision)
            && self.blocked.get(key).is_some_and(|block| !block.taken_down)
    }

    fn restore_pending(&self, key: &str, revision: u64) -> bool {
        self.restore_hints.get(key) == Some(&revision)
            && self.blocked.get(key).is_some_and(|block| !block.taken_down)
    }
}

// The socket thread only updates the in-memory gate and sends work. In
// particular neither SQLite's busy timeout nor a WAL checkpoint holds it up.
// Keep a tombstone for subsequent authenticated status batches after the last
// local row disappears. Partition::open finishes interrupted purges at startup.
fn start_cleanup(owner: &SharedAccess, p: &Partition) -> Result<()> {
    let writer = p.denial_writer()?;
    let (tx, rx) = std::sync::mpsc::channel();
    let (persisted, work) = std::sync::mpsc::channel();
    let weak = Arc::downgrade(owner);
    let (dir, scope) = (p.dir.clone(), p.scope.clone());

    // The small denial write must not queue behind an unrelated WAL checkpoint.
    std::thread::Builder::new()
        .name("reading-denial".into())
        .spawn(move || {
            process_cleanup(rx, |job| {
                if let Cleanup::Purge(key) = job {
                    writer.record_taken_down(key)?;
                }
                persisted.send(job.clone())?;
                Ok(())
            });
        })?;
    std::thread::Builder::new()
        .name("reading-cleanup".into())
        .spawn(move || {
            process_cleanup(work, |job| {
                match job {
                    Cleanup::Discard(batch) => {
                        let part = Partition::attach(&dir, &scope)?;
                        discard_download(&part, *batch)?;
                        part.finish_cleanup()?;
                    }
                    Cleanup::Sweep => Partition::open(&dir, &scope)?.finish_cleanup()?,
                    Cleanup::Purge(key) => {
                        let part = Partition::open(&dir, &scope)?;
                        // open() already removed the book and verified the checkpoint.
                        part.db.execute(
                            "UPDATE denied_books SET reason='purged'
                         WHERE account_scope=? AND book_ref=? AND reason='taken_down'",
                            params![scope, key],
                        )?;
                        if let Some(owner) = weak.upgrade() {
                            owner.lock().unwrap().purging.remove(key);
                        }
                    }
                }
                Ok(())
            });
        })?;
    // A crash may leave a batch registered before the install transaction.
    // Queue recovery before exposing this account to new download workers.
    for entry in std::fs::read_dir(&p.dir)? {
        let name = entry?.file_name();
        if let Some(batch) = name
            .to_str()
            .and_then(|n| n.strip_prefix(STAGE_MARKER))
            .and_then(|s| uuid::Uuid::parse_str(s).ok())
        {
            tx.send(Cleanup::Discard(batch))?;
        }
    }
    let mut gate = owner.lock().unwrap();
    gate.scope = Some(p.scope.clone());
    gate.cleanup = Some(tx);
    Ok(())
}

pub(crate) fn queue_cleanup_sweep(owner: &SharedAccess) {
    if let Some(queue) = &owner.lock().unwrap().cleanup {
        let _ = queue.send(Cleanup::Sweep);
    }
}

fn process_cleanup(
    rx: std::sync::mpsc::Receiver<Cleanup>,
    mut run: impl FnMut(&Cleanup) -> Result<()>,
) {
    use std::sync::mpsc::RecvTimeoutError;
    let mut pending = HashSet::new();
    let mut delay = 1;
    loop {
        let next = if pending.is_empty() {
            match rx.recv() {
                Ok(job) => Some(job),
                Err(_) => break,
            }
        } else {
            match rx.recv_timeout(Duration::from_secs(delay)) {
                Ok(job) => Some(job),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => {
                    // Complete a final attempt after logout; durable purges also
                    // resume automatically at the next Partition::open.
                    for job in &pending {
                        let _ = run(job);
                    }
                    break;
                }
            }
        };
        pending.extend(next);
        pending.extend(rx.try_iter());
        pending.retain(|job| run(job).is_err());
        delay = if pending.is_empty() {
            1
        } else {
            (delay * 2).min(60)
        };
    }
}

fn status_refs(p: &Partition, access: &SharedAccess) -> Result<(BookIds, Vec<Revision>)> {
    ps_db::normalize_legacy_reading_refs(&p.db)?;
    let mut ids = BookIds::new();
    let mut versions = HashMap::new();
    let mut rows = p.db.prepare(
        "SELECT coalesce(remote_ref,id),max(remote_revision,installed_revision),id,slug
        FROM local_books WHERE source_kind='reading_book'",
    )?;
    for row in rows.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get(2)?,
            r.get(3)?,
        ))
    })? {
        let (key, revision, id, slug) = row?;
        versions.insert(key.clone(), revision.max(0) as u64);
        ids.insert(key, (id, slug));
    }
    for item in p.list_denied_books()? {
        ids.entry(item.book_ref.clone())
            .or_insert((item.book_ref, item.slug));
    }
    let gate = access.lock().unwrap();
    for (key, active) in &gate.downloads {
        let alias = ids
            .entry(key.clone())
            .or_insert_with(|| (key.clone(), None));
        alias.1 = Some(active.slug.clone());
        versions.entry(key.clone()).or_insert(active.revision);
    }
    for (key, block) in &gate.blocked {
        ids.insert(key.clone(), block.alias.clone());
    }
    versions.extend(gate.revisions.clone());
    drop(gate);
    let refs = ids
        .keys()
        .filter(|key| {
            !key.starts_with("reading:")
                && key.trim() == *key
                && (1..=256).contains(&key.chars().count())
        })
        .map(|key| Revision {
            book_ref: key.clone(),
            revision: versions
                .get(key)
                .copied()
                .unwrap_or(0)
                .min(9_007_199_254_740_991),
        })
        .collect();
    Ok((ids, refs))
}

impl Client {
    fn scope(&self) -> Option<&str> {
        self.account.as_ref()?.scope.strip_prefix("acct:")
    }
    pub(crate) fn cached_session(&self) -> Result<V> {
        let Some(account) = self.account.as_ref() else {
            return Ok(V::Null);
        };
        let value = get(account, "session", V::Null)?;
        Ok(
            if value["authenticated"] == true
                && value["accountScope"].as_str() == self.scope()
                && self.scope().is_some()
            {
                value
            } else {
                V::Null
            },
        )
    }
    pub(crate) fn api(&self) -> Result<ApiClient> {
        let bearer = match self.scope() {
            Some(s) => self
                .vault
                .get(&format!("device_token_{s}"))
                .context("vault_error")?,
            None => None,
        };
        self.check_scope()?;
        client(bearer, &get_api_origin(self)?)
    }
    fn check_scope(&self) -> Result<()> {
        ensure!(!self.reconciler.lock().unwrap().closed, "session changed");
        Ok(())
    }
    fn current<T>(&self, app: &AppHandle, f: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        app.state::<State>().active(&self.reconciler, f)
    }
    fn expire_current(&self, app: &AppHandle) -> Result<()> {
        self.current(app, |live| {
            let scope = live.scope().map(str::to_owned);
            live.end_session(app)?;
            let _ = app.emit_to("main", "ps-session-ended", scope);
            Ok(())
        })
    }
    fn clear_logout_marker(&self, scope: &str) -> Result<()> {
        self.personal.db.execute(
            "DELETE FROM client_settings WHERE key=?",
            [format!("logout:{scope}")],
        )?;
        Ok(())
    }

    fn remove_logged_out_device(&mut self, scope: &str) -> Result<()> {
        ensure!(ps_db::safe_key(scope) && self.scope() != Some(scope));
        self.vault
            .remove(&format!("device_token_{scope}"))
            .context("vault_error")?;
        self.clear_logout_marker(scope)
    }

    fn retry_logouts(&mut self) -> Result<()> {
        let mut stmt = self.personal.db.prepare(
            "SELECT substr(key,8) FROM client_settings WHERE key GLOB 'logout:*' LIMIT 32",
        )?;
        let scopes = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        for scope in scopes {
            let _ = self.remove_logged_out_device(&scope);
        }
        Ok(())
    }

    fn end_session(&mut self, app: &AppHandle) -> Result<()> {
        let Some(scope) = self.scope().map(str::to_owned) else {
            return self.deactivate();
        };
        // Persist the intent before clearing the active partition. A vault
        // failure cannot revive the account or turn local logout into an error.
        let marker = set(&self.personal, &format!("logout:{scope}"), &json!(true));
        let cleared = self.deactivate();
        let removed = self.remove_logged_out_device(&scope);
        if removed.is_err() {
            let app = app.clone();
            std::thread::spawn(move || {
                for seconds in [1, 5, 30] {
                    std::thread::sleep(std::time::Duration::from_secs(seconds));
                    let state = app.state::<State>();
                    let Ok(mut g) = state.client.lock() else {
                        break;
                    };
                    let Some(c) = g.as_mut() else { break };
                    // A new login clears its marker under the same lock.
                    let Ok(marker) = get(&c.personal, &format!("logout:{scope}"), V::Null) else {
                        continue;
                    };
                    if marker != true || c.remove_logged_out_device(&scope).is_ok() {
                        break;
                    }
                }
            });
        }
        cleared.or(marker).or(removed)
    }
    fn deactivate(&mut self) -> Result<()> {
        self.verified = false;
        {
            let mut old = self.reconciler.lock().unwrap();
            old.closed = true;
            if let Some(queue) = old.cleanup.clone() {
                for (_, active) in old.downloads.drain() {
                    let _ = queue.send(Cleanup::Discard(active.batch));
                }
            }
            let sockets = std::mem::take(&mut old.sockets);
            old.retire(&self.epoch);
            drop(old);
            shutdown_sockets(sockets);
        }
        self.epoch = Arc::default();
        for (_, t) in self.sessions.drain() {
            self.host.close(&t)
        }
        self.reconciler = Default::default();
        self.account = None;
        set(&self.personal, "scope", &V::Null)
    }
    pub fn activate(&mut self, scope: &str) -> Result<()> {
        ensure!(ps_db::safe_key(scope));
        if get(&self.personal, &format!("logout:{scope}"), V::Null)? == true {
            self.deactivate()?;
            let _ = self.remove_logged_out_device(scope);
            return Ok(());
        }
        let p = Partition::open(
            &self.root.join("accounts").join(scope),
            &format!("acct:{scope}"),
        )?;
        prepare(&p)?;
        self.deactivate()?;
        start_cleanup(&self.reconciler, &p)?;
        for item in p.list_denied_books()? {
            if item.reason == "taken_down" {
                let key = item.book_ref;
                let aliases = BookIds::from([(key.clone(), (key.clone(), item.slug))]);
                self.reconciler
                    .lock()
                    .unwrap()
                    .block(&aliases, &key, 0, true)?;
            }
        }
        self.account = Some(p);
        set(&self.personal, "scope", &json!(scope))
    }
    fn profile(&self, profile: &V) -> Result<V> {
        self.check_scope()?;
        let p = self.account.as_ref().context("login")?;
        let mut v = get(p, "session", json!({}))?;
        let scope = self.scope().context("scope")?;
        v["authenticated"] = json!(true);
        v["userId"] = json!(scope);
        v["accountScope"] = json!(scope);
        v["displayName"] = json!(
            profile["nickname"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .or(v["displayName"].as_str())
                .or(profile["username"].as_str())
                .or(v["username"].as_str())
                .unwrap_or("")
        );
        v["bio"] = json!(profile["bio"].as_str().unwrap_or(""));
        v["avatarUrl"] = public_image(&profile["avatarUrl"]);
        v["role"] = json!(
            profile["role"]
                .as_str()
                .or(v["role"].as_str())
                .unwrap_or("member")
        );
        v["authorSlug"] = profile["authorSlug"].clone();
        v["primaryPenName"] = json!(profile["primaryPenName"].as_str().unwrap_or(""));
        v["username"] = json!(
            profile["username"]
                .as_str()
                .or(v["username"].as_str())
                .unwrap_or("")
        );
        set(p, "session", &v)?;
        Ok(v)
    }
    fn refresh_subscription(&mut self, app: &AppHandle) {
        if let Err(error) = self.reconcile(app) {
            if error
                .downcast_ref::<HttpFailure>()
                .is_some_and(|e| !e.rate_limited() && e.status.as_u16() == 401)
            {
                let _ = self.expire_current(app);
                return;
            }
            // A failed status request must not cancel a working subscription.
            self.schedule_retry(app);
        }
    }
    fn schedule_retry(&self, app: &AppHandle) {
        let epoch = self.epoch.load(SeqCst);
        if self.reconciler.lock().unwrap().begin_retry(epoch) {
            let active = self.epoch.clone();
            let app = app.clone();
            std::thread::spawn(move || retry(&app, &active, epoch));
        }
    }
    // A foreground check can overlap session verification. Debounce renewals
    // at the account boundary and commit their results only to the issuing session.
    pub fn foreground(&mut self, app: &AppHandle) {
        if self.renew_foreground(app).is_ok() {
            self.refresh_subscription(app);
        }
    }

    fn renew_foreground(&mut self, app: &AppHandle) -> Result<()> {
        let Some(p) = &self.account else {
            return Ok(());
        };
        let expires = get(p, "device_expires_at", V::Null)?;
        let due: bool = p.db.query_row(
            "SELECT coalesce(unixepoch(?),0)<=unixepoch()+604800",
            [expires.as_str()],
            |r| r.get(0),
        )?;
        if !due {
            return Ok(());
        }
        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        {
            let mut gate = self.reconciler.lock().unwrap();
            if now < gate.renew_after {
                return Ok(());
            }
            gate.renew_after = now + 300;
        }
        let result = (|| -> Result<V> {
            let mut body = device_metadata();
            body["operationId"] = json!(id());
            let reply = self
                .api()?
                .request("POST", "/api/mobile/session/renew")?
                .header("X-PowlShaw-Client-Api", "v3")
                .timeout(Duration::from_secs(8))
                .json(&body)
                .send()?;
            session_response(reply)
        })();
        match result {
            Ok(grant) => {
                ensure!(self.scope() == Some(text(&grant, "opaqueAccountScope")?));
                self.current(app, |live| {
                    set(
                        live.account.as_ref().context("login")?,
                        "device_expires_at",
                        &json!(text(&grant, "expiresAt")?),
                    )
                })?;
            }
            Err(e) if session_denied(&e) => {
                self.expire_current(app)?;
                return Err(e);
            }
            // No token or offline state is removed on timeout, 5xx or a malformed response.
            Err(e)
                if e.downcast_ref::<HttpFailure>()
                    .is_some_and(HttpFailure::rate_limited) =>
            {
                self.defer_status(&e);
                self.schedule_retry(app);
                return Err(e);
            }
            Err(_) => {}
        }
        Ok(())
    }

    pub(crate) fn denied(&self, p: &Partition, key: &str) -> Result<bool> {
        if p.scope == "device" {
            return Ok(false);
        }
        let reference = Client::book_reference(p, key)?.unwrap_or_else(|| key.to_owned());
        let local_denied = p.is_book_denied(key)? || p.is_book_denied(&reference)?;
        let gate = self.reconciler.lock().unwrap();
        Ok(local_denied || gate.denied(key) || gate.denied(&reference))
    }

    pub(crate) fn ensure_readable(&self, p: &Partition, key: &str) -> Result<()> {
        ensure!(!self.denied(p, key)?, "book unavailable");
        Ok(())
    }

    fn defer_status(&self, error: &anyhow::Error) {
        if let Some(failure) = error
            .downcast_ref::<HttpFailure>()
            .filter(|e| e.rate_limited())
        {
            let until =
                Instant::now() + Duration::from_secs(failure.retry_after_sec.unwrap_or(60).max(1));
            let mut gate = self.reconciler.lock().unwrap();
            gate.status_retry_at = gate.status_retry_at.max(Some(until));
        }
    }

    fn reading_status(
        &self,
        api: &ApiClient,
        refs: &[Revision],
    ) -> Result<ps_api_client::StatusBatch> {
        {
            let gate = self.reconciler.lock().unwrap();
            ensure!(!gate.closed, "session changed");
            if let Some(until) = gate.status_retry_at.filter(|t| *t > Instant::now()) {
                return Err(HttpFailure {
                    status: reqwest::StatusCode::TOO_MANY_REQUESTS,
                    code: "rate_limited".into(),
                    retry_after_sec: Some(
                        until
                            .saturating_duration_since(Instant::now())
                            .as_secs()
                            .max(1),
                    ),
                }
                .into());
            }
        }
        api.status(refs).inspect_err(|e| self.defer_status(e))
    }

    fn persist_denial(
        &self,
        p: &Partition,
        key: &str,
        slug: Option<&str>,
        revision: u64,
    ) -> Result<()> {
        let eligible = {
            let mut gate = self.reconciler.lock().unwrap();
            ensure!(!gate.closed, "session changed");
            if gate.revisions.get(key) != Some(&revision)
                || gate.blocked.get(key).is_some_and(|block| block.taken_down)
            {
                gate.denial_retry.remove(key);
                false
            } else {
                true
            }
        };
        if !eligible {
            return Ok(());
        }
        let result = p.record_denied_book(key, slug, "access_denied");
        let mut gate = self.reconciler.lock().unwrap();
        let still_current = gate.revisions.get(key) == Some(&revision)
            && gate.blocked.get(key).is_some_and(|block| !block.taken_down);
        if !still_current {
            let taken_down = gate.blocked.get(key).is_some_and(|block| block.taken_down);
            drop(gate);
            if taken_down {
                let tombstone = p.record_denied_book(key, slug, "taken_down");
                return result.and(tombstone);
            }
            return result;
        }
        match result {
            Ok(()) => {
                gate.denial_retry.remove(key);
                Ok(())
            }
            Err(error) => {
                gate.denial_retry.insert(key.to_owned(), revision);
                Err(error)
            }
        }
    }

    fn apply_status(
        &self,
        app: &AppHandle,
        ids: &BookIds,
        generation: u64,
        state: &ps_api_client::BookState,
    ) -> Result<()> {
        let p = self.account.as_ref().context("account")?;
        let key = state.book_ref.as_str();
        let revision = state.revision;
        let taken_down = state.status == "taken_down";
        let notify = {
            let mut gate = self.reconciler.lock().unwrap();
            ensure!(
                gate.scope.as_deref() == Some(p.scope.as_str())
                    && self.epoch.load(SeqCst) == generation
                    && gate.accepts(key, revision, !taken_down),
                "stale book status"
            );
            let duplicate = gate.revisions.get(key) == Some(&revision)
                && gate
                    .blocked
                    .get(key)
                    .is_some_and(|block| block.taken_down == taken_down);
            let notify = !state.can_read && !duplicate;
            if notify {
                self.host.revoke_book_immediately(key);
                gate.block(ids, key, revision, taken_down)?;
            }
            notify
        };
        if notify {
            invalidate(app, ids, key, &state.status);
        }
        if taken_down {
            return Ok(());
        }
        if !state.can_read {
            self.persist_denial(
                p,
                key,
                ids.get(key).and_then(|(_, slug)| slug.as_deref()),
                revision,
            )?;
        }
        // Local progress writes also take the SQLite writer before the
        // access guard. Never wait for another writer while holding the gate.
        let tx =
            rusqlite::Transaction::new_unchecked(&p.db, rusqlite::TransactionBehavior::Immediate)?;
        if p.book_revisions(key)?
            .is_some_and(|v| v.remote_revision > revision)
        {
            return Ok(());
        }
        let was_denied = p.is_book_denied(key)?;
        p.set_enrollment(
            key,
            state.enrolled == Some(true) && state.can_read,
            &state.status,
            revision,
        )?;
        if state.can_read && was_denied {
            // A durable copyright tombstone is only cleared after physical cleanup.
            ensure!(!tx.query_row("SELECT EXISTS(SELECT 1 FROM denied_books WHERE account_scope=? AND book_ref=? AND reason='taken_down')",
                params![p.scope,key],|r|r.get::<_,bool>(0))?, "book purge pending");
            p.clear_denied_book(key)?;
            ensure!(!p.is_book_denied(key)?, "book unavailable");
        }
        let mut gate = self.reconciler.lock().unwrap();
        gate.check_revision(&p.scope, key, revision)?;
        ensure!(self.epoch.load(SeqCst) == generation, "session changed");
        tx.commit()?;
        gate.revisions.insert(key.to_owned(), revision);
        if state.can_read {
            gate.denial_retry.remove(key);
            gate.restore_hints.remove(key);
            let restored = gate.blocked.remove(key).is_some() || was_denied;
            self.host.authorize_after_reconciliation(key);
            drop(gate);
            if restored {
                invalidate(app, ids, key, "restored");
            }
        }
        Ok(())
    }

    fn reconcile(&mut self, app: &AppHandle) -> Result<()> {
        let Some(p) = &self.account else {
            return Ok(());
        };
        let generation = self.epoch.load(SeqCst);
        let api = self.api()?;
        let (ids, refs) = status_refs(p, &self.reconciler)?;
        let ids = Arc::new(ids);
        let mut grants = Vec::new();
        let mut pending = Ok(());
        // A missing legacy id makes the endpoint reject the entire request.
        // Bisect just input/not-found failures, never fan out a network outage.
        let mut batches: Vec<_> = refs.chunks(100).collect();
        while let Some(batch) = batches.pop() {
            let status = match self.reading_status(&api, batch) {
                Ok(status) => status,
                Err(error)
                    if error.downcast_ref::<HttpFailure>().is_some_and(|e| {
                        !e.rate_limited() && matches!(e.status.as_u16(), 400 | 404 | 422)
                    }) =>
                {
                    if batch.len() > 1 {
                        let (a, b) = batch.split_at(batch.len() / 2);
                        batches.extend([a, b]);
                    } else {
                        let key = &batch[0].book_ref;
                        let revision = batch[0].revision;
                        let mut gate = self.reconciler.lock().unwrap();
                        ensure!(
                            self.epoch.load(SeqCst) == generation
                                && gate.accepts(key, revision, true),
                            "stale book status"
                        );
                        let first = !gate.blocked.contains_key(key);
                        let retry = gate.denial_retry(key, revision);
                        if first {
                            self.host.revoke_book_immediately(key);
                            gate.block(&ids, key, revision, false)?;
                        }
                        drop(gate);
                        if first {
                            invalidate(app, &ids, key, "access_denied");
                        }
                        if first || retry {
                            pending = pending.and(self.persist_denial(p, key, None, revision));
                        }
                    }
                    continue;
                }
                Err(e) => return Err(e),
            };
            // A different book's SQLite busy timeout cannot delay an already
            // received takedown from this batch.
            for state in status
                .books
                .iter()
                .filter(|s| s.status == "taken_down")
                .chain(status.books.iter().filter(|s| s.status != "taken_down"))
            {
                pending = pending.and(self.apply_status(app, &ids, generation, state));
            }
            grants.push(status.subscription);
        }
        {
            let mut gate = self.reconciler.lock().unwrap();
            ensure!(
                !gate.closed && self.epoch.load(SeqCst) == generation,
                "session changed"
            );
            ensure!(
                gate.downloads.keys().all(|key| ids.contains_key(key)),
                "download started during refresh"
            );
            let sockets = std::mem::take(&mut gate.sockets);
            gate.retire(&self.epoch);
            drop(gate);
            shutdown_sockets(sockets);
        }
        for grant in grants {
            self.subscribe(app, grant, ids.clone());
        }
        if pending.is_err() {
            self.schedule_retry(app);
        } else {
            crate::reading_sync::schedule(self, None);
        }
        pending
    }

    fn subscribe(&self, app: &AppHandle, grant: Grant, ids: Arc<BookIds>) {
        let app = app.clone();
        let active = self.epoch.clone();
        let epoch = active.load(SeqCst);
        let reconciler = self.reconciler.clone();
        let host = self.host.clone();
        std::thread::spawn(move || {
            use tungstenite::{Error, Message};
            let _ = (|| -> Result<()> {
                let _handle = refresh::Handle::start(&reconciler, &active, epoch)?;
                let mut socket = connect_subscription(grant, _handle.clone())?;
                let mut received = Instant::now();
                let mut pinged = false;
                while active.load(SeqCst) == epoch {
                    let message = match socket.read() {
                        Ok(frame) => frame,
                        Err(Error::Io(e))
                            if matches!(
                                e.kind(),
                                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                            ) =>
                        {
                            if received.elapsed() >= Duration::from_secs(60) {
                                break;
                            }
                            if !pinged && received.elapsed() >= Duration::from_secs(30) {
                                socket.send(Message::Ping(Default::default()))?;
                                pinged = true;
                            }
                            continue;
                        }
                        Err(e) => return Err(e.into()),
                    };
                    received = Instant::now();
                    pinged = false;
                    let raw = match message {
                        Message::Text(raw) => raw,
                        Message::Close(_) => break,
                        _ => continue,
                    };
                    let event: ps_api_client::Event = serde_json::from_slice(raw.as_bytes())?;
                    let key = &event.book_ref;
                    ensure!(ids.contains_key(key) && event.revision <= 9_007_199_254_740_991);
                    let mut gate = reconciler.lock().unwrap();
                    if active.load(SeqCst) != epoch {
                        break;
                    }
                    let withdrawn = event.status == ps_api_client::EventStatus::TakenDown;
                    if !gate.accepts(key, event.revision, !withdrawn)
                        || (gate.revisions.get(key) == Some(&event.revision)
                            && (!withdrawn || gate.blocked.get(key).is_some_and(|b| b.taken_down)))
                    {
                        continue;
                    }
                    host.revoke_book_immediately(key);
                    gate.block(&ids, key, event.revision, withdrawn)?;
                    if withdrawn {
                        drop(gate);
                        invalidate(&app, &ids, key, "taken_down");
                    } else {
                        // A restore frame is only a hint. Keep the book blocked until
                        // authenticated status confirms the scope, access and revision.
                        gate.restore_hints.insert(key.to_owned(), event.revision);
                        drop(gate);
                        let (app, account_gate, restore_key, restore_revision) = (
                            app.clone(),
                            reconciler.clone(),
                            key.to_owned(),
                            event.revision,
                        );
                        let pending = account_gate
                            .lock()
                            .unwrap()
                            .restore_pending(&restore_key, restore_revision);
                        if pending {
                            refresh_later(&app, &account_gate, true);
                        }
                    }
                }
                Ok(())
            })();
            if active.load(SeqCst) == epoch && reconciler.lock().unwrap().begin_retry(epoch) {
                retry(&app, &active, epoch);
            }
        });
    }
}

type Subscription =
    tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>;

fn connect_subscription(grant: Grant, handle: Arc<refresh::Handle>) -> Result<Subscription> {
    use std::net::{TcpStream, ToSocketAddrs};
    use tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig};
    const CONNECT: Duration = Duration::from_secs(10);
    let (send, recv) = std::sync::mpsc::sync_channel(1);
    let deadline = Instant::now() + CONNECT;
    // Bound the entire DNS / TCP / TLS / upgrade, including a slow peer which
    // intermittently writes a byte and would reset per-read timeouts.
    std::thread::Builder::new()
        .name("reading-handshake".into())
        .spawn(move || {
            let result = (|| -> Result<Subscription> {
                let mut req = grant.url.into_client_request()?;
                ensure!(req.uri().scheme_str() == Some("wss"));
                req.headers_mut()
                    .insert("Authorization", format!("Bearer {}", grant.ticket).parse()?);
                let addr = (
                    req.uri().host().context("websocket host")?,
                    req.uri().port_u16().unwrap_or(443),
                );
                let mut tcp = None;
                for resolved in addr.to_socket_addrs()? {
                    let left = deadline.saturating_duration_since(Instant::now());
                    ensure!(!left.is_zero());
                    if let Ok(stream) = TcpStream::connect_timeout(&resolved, left) {
                        tcp = Some(stream);
                        break;
                    }
                }
                let tcp = tcp.context("websocket connect")?;
                handle.track(&tcp)?;
                tcp.set_read_timeout(Some(CONNECT))?;
                tcp.set_write_timeout(Some(CONNECT))?;
                let config = WebSocketConfig::default()
                    .max_frame_size(Some(4096))
                    .max_message_size(Some(4096));
                let (socket, _) = tungstenite::client_tls_with_config(req, tcp, Some(config), None)
                    .map_err(|_| anyhow::anyhow!("websocket handshake"))?;
                Ok(socket)
            })();
            let _ = send.send(result);
        })?;
    recv.recv_timeout(CONNECT)?
}

fn shutdown_sockets(sockets: HashMap<u64, std::net::TcpStream>) {
    for stream in sockets.into_values() {
        let _ = stream.shutdown(std::net::Shutdown::Both);
    }
}

fn retry(app: &AppHandle, active: &std::sync::atomic::AtomicU64, epoch: u64) {
    let mut delay = 1;
    while active.load(SeqCst) == epoch {
        let Ok(session) = app.state::<State>().local(|c| Ok(c.reconciler.clone())) else {
            return;
        };
        let wait = {
            let mut gate = session.lock().unwrap();
            if gate.closed || active.load(SeqCst) != epoch {
                return;
            }
            gate.retry_waiter = Some(std::thread::current());
            let cooldown = gate
                .status_retry_at
                .map(|t| t.saturating_duration_since(Instant::now()))
                .unwrap_or_default();
            Duration::from_secs(delay).max(cooldown)
        };
        std::thread::park_timeout(wait);
        if active.load(SeqCst) != epoch {
            return;
        }
        refresh_later(app, &session, true);
        delay = (delay * 2).min(60);
    }
}
fn invalidate(app: &AppHandle, ids: &BookIds, reference: &str, status: &str) {
    let (id, slug) = ids
        .get(reference)
        .map(|(id, slug)| (id.as_str(), slug.as_deref()))
        .unwrap_or((reference, None));
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit_to(
            "main",
            "ps-revocation",
            json!({"bookId":id,"bookRef":reference,"bookSlug":slug,"status":status}),
        );
    }
}
fn public_image(value: &V) -> V {
    match value.as_str() {
        Some(path) if path.starts_with('/') && !path.starts_with("//") && !path.contains('\\') => {
            json!(format!("https://powlshaw.com{path}"))
        }
        Some(path) if path.starts_with("https://powlshaw.com/") => value.clone(),
        _ => V::Null,
    }
}

fn co_reading_html(ch: &V) -> Result<String> {
    let refs = ch["mediaRefs"]
        .as_array()
        .context("media")?
        .iter()
        .enumerate()
        .filter_map(|(i, v)| Some((v.as_str()?.to_owned(), i)))
        .collect::<std::collections::HashMap<_, _>>();
    Ok(ps_reader_host::sanitize_images(
        text(ch, "sanitizedHtml")?,
        move |src| {
            let query = src.strip_prefix("/api/mobile/reading/media?")?;
            let media = reqwest::Url::parse(&format!("https://powlshaw.com/?{query}"))
                .ok()?
                .query_pairs()
                .find(|(k, _)| k == "mediaRef")
                .map(|(_, v)| v.into_owned())?;
            refs.get(&media).map(|n| format!("psimg:{n}"))
        },
    ))
}
fn profile_update(
    c: &Client,
    api: &ApiClient,
    patch: &V,
    submission: uuid::Uuid,
    app: &AppHandle,
) -> Result<V> {
    let mut p = request(api, "GET", "profile/get", json!({}))?;
    let mut body = json!({"expectedRevision":p["revision"]});
    if let Some(name) = patch.get("displayName") {
        body["nickname"] = name.clone()
    }
    if let Some(bio) = patch.get("bio") {
        body["bio"] = bio.clone()
    }
    if body.as_object().unwrap().len() > 1 {
        p = write(api, "PATCH", "profile/update", body, submission)?;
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
            .text(
                "operationId",
                stage_id(submission, "profile/avatar", 0).to_string(),
            )
            .text("expectedRevision", p["revision"].to_string());
        p = response(
            api.request("PUT", "/api/mobile/profile/avatar")?
                .header("X-PowlShaw-Client-Api", "v3")
                .multipart(form)
                .send()?,
        )?;
    }
    c.current(app, |live| live.profile(&p))
}

// One durable marker per account/book/batch. Every file is discoverable by
// prefix even if the process dies between file creation and the next write.
// Never register a live batch in pending_unlinks: unrelated sweeps drain it.
const STAGE_MARKER: &str = ".ps-download-";

struct ActiveDownload {
    batch: uuid::Uuid,
    revision: u64,
    slug: String,
}

struct DownloadStage {
    owner: SharedAccess,
    scope: String,
    book: String,
    revision: u64,
    batch: uuid::Uuid,
    marker: std::path::PathBuf,
    prefix: String,
}

impl DownloadStage {
    fn begin(
        p: &Partition,
        owner: &SharedAccess,
        book: &str,
        slug: &str,
        revision: u64,
    ) -> Result<Self> {
        let batch = uuid::Uuid::new_v4();
        let stage = Self {
            owner: owner.clone(),
            scope: p.scope.clone(),
            book: book.into(),
            revision,
            batch,
            marker: p.dir.join(format!("{STAGE_MARKER}{batch}")),
            prefix: format!("ps-{batch}-"),
        };
        ensure!(!p.is_book_denied(book)?, "book unavailable");
        use std::io::Write;
        let mut marker = std::fs::File::create_new(&stage.marker)?;
        marker.write_all(book.as_bytes())?;
        marker.sync_all()?;
        drop(marker);
        let register = || -> Result<()> {
            let mut gate = lock_readable(owner, book, book)?;
            gate.check_revision(&p.scope, book, revision)?;
            ensure!(!gate.downloads.contains_key(book), "download pending");
            gate.downloads.insert(
                book.into(),
                ActiveDownload {
                    batch,
                    revision,
                    slug: slug.into(),
                },
            );
            Ok(())
        };
        if let Err(error) = register() {
            let _ = std::fs::remove_file(&stage.marker);
            return Err(error);
        }
        Ok(stage)
    }

    fn validate(&self, gate: &ReadingAccess) -> Result<()> {
        gate.check_revision(&self.scope, &self.book, self.revision)?;
        ensure!(
            !gate.denied(&self.book)
                && gate.downloads.get(&self.book).is_some_and(
                    |active| active.batch == self.batch && active.revision == self.revision
                ),
            "download cancelled"
        );
        Ok(())
    }

    fn check(&self) -> Result<()> {
        self.validate(&self.owner.lock().unwrap())
    }

    // Do not hold a gate over a blocking read. A cancellation also queues
    // independent cleanup of every earlier file while this read is in flight.
    fn copy(
        &self,
        mut input: impl Read,
        mut output: impl std::io::Write,
        limit: usize,
    ) -> Result<usize> {
        let mut buf = [0; 32 << 10];
        let mut total = 0;
        loop {
            self.check()?;
            let n = input.read(&mut buf)?;
            self.check()?;
            if n == 0 {
                return Ok(total);
            }
            total += n;
            ensure!(total <= limit, "media too large");
            output.write_all(&buf[..n])?;
        }
    }
}

impl Drop for DownloadStage {
    fn drop(&mut self) {
        let Ok(mut gate) = self.owner.lock() else {
            return;
        };
        if gate
            .downloads
            .get(&self.book)
            .is_some_and(|active| active.batch == self.batch)
        {
            gate.downloads.remove(&self.book);
            if let Some(queue) = &gate.cleanup {
                let _ = queue.send(Cleanup::Discard(self.batch));
            }
        }
    }
}

fn discard_download(p: &Partition, batch: uuid::Uuid) -> Result<()> {
    let marker = p.dir.join(format!("{STAGE_MARKER}{batch}"));
    let book = match std::fs::read_to_string(&marker) {
        Ok(book) => book,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    let prefix = format!("ps-{batch}-");
    let tx = rusqlite::Transaction::new_unchecked(&p.db, rusqlite::TransactionBehavior::Immediate)?;
    for sub in ["reading", "covers"] {
        for entry in std::fs::read_dir(p.dir.join(sub))? {
            let entry = entry?;
            let name = entry.file_name();
            if let Some(name) = name.to_str().filter(|s| s.starts_with(&prefix))
                && entry.file_type()?.is_file()
            {
                let relative = format!("{sub}/{name}");
                tx.execute(
                    "INSERT OR IGNORE INTO pending_unlinks(book_id,relative_path)
                    SELECT ?1,?2 WHERE NOT EXISTS (SELECT 1 FROM assets WHERE relative_path=?2)
                    AND NOT EXISTS (SELECT 1 FROM cover_variants WHERE relative_path=?2)",
                    params![book, relative],
                )?;
            }
        }
    }
    // Crashes after COMMIT are recovered by Partition::open. It checks both
    // reference tables again before actually removing any file.
    tx.commit()?;
    std::fs::remove_file(marker)?;
    Ok(())
}

struct CoverVariant {
    width: u32,
    height: u32,
    path: tempfile::TempPath,
    digest: String,
    len: usize,
}

impl CoverVariant {
    fn from_png(dir: &std::path::Path, prefix: &str, width: u32, bytes: &[u8]) -> Result<Self> {
        use std::io::Write;
        ensure!(
            bytes.len() >= 33
                && bytes.len() <= 8 << 20
                && bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        );
        ensure!(u32::from_be_bytes(bytes[16..20].try_into()?) == width);
        let height = u32::from_be_bytes(bytes[20..24].try_into()?);
        ensure!((1..=8192).contains(&height));
        let mut file = tempfile::Builder::new()
            .prefix(prefix)
            .suffix(".png")
            .tempfile_in(dir)?;
        file.write_all(bytes)?;
        Ok(Self {
            width,
            height,
            path: file.into_temp_path(),
            digest: format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(bytes)),
            len: bytes.len(),
        })
    }

    fn save(&self, tx: &rusqlite::Transaction<'_>, book: &str) -> Result<()> {
        let path = format!(
            "covers/{}",
            self.path
                .file_name()
                .and_then(|v| v.to_str())
                .context("cover")?
        );
        tx.execute(
            "INSERT INTO cover_variants(book_id,width,height,relative_path) VALUES(?,?,?,?)",
            params![book, self.width, self.height, path],
        )?;
        if self.width == 480 {
            let asset = id();
            tx.execute("INSERT INTO assets(id,book_id,kind,relative_path,size,digest,mime,state,width,height) VALUES(?,?,'cover',?,?,?,'image/png','ready',?,?)",
                params![asset,book,path,self.len,self.digest,self.width,self.height])?;
            tx.execute(
                "UPDATE local_books SET cover_asset_id=? WHERE id=?",
                params![asset, book],
            )?;
        }
        Ok(())
    }
}

fn download_covers(
    api: &ApiClient,
    stage: &DownloadStage,
    dir: &std::path::Path,
    slug: &str,
    media: &str,
) -> Result<Vec<CoverVariant>> {
    let mut variants = Vec::new();
    for width in [240u32, 480] {
        stage.check()?;
        let request = api.request("GET", "/api/mobile/reading/media")?.query(&[
            ("bookSlug", slug),
            ("mediaRef", media),
            ("kind", "thumbnail"),
            ("width", &width.to_string()),
        ]);
        let Some(bytes) = send_get_with_retry(request, |response| {
            // Older servers reject thumbnail parameters.
            if response.status() == reqwest::StatusCode::BAD_REQUEST {
                return Ok(None);
            }
            let mut bytes = Vec::new();
            stage.copy(checked_response(response)?, &mut bytes, 8 << 20)?;
            Ok(Some(bytes))
        })?
        else {
            return Ok(Vec::new());
        };
        variants.push(CoverVariant::from_png(dir, &stage.prefix, width, &bytes)?);
        stage.check()?;
    }
    Ok(variants)
}

fn download(c: &mut Client, api: &ApiClient, slug: &str, app: &AppHandle) -> Result<V> {
    let info = request(api, "GET", "reading/overview", json!({"bookSlug":slug}))?;
    let reference = text(&info, "bookRef")?;
    let revision = info["contentRevision"].as_u64().context("revision")?;
    let mut cursor = V::Null;
    let mut chapters = vec![];
    let mut images = vec![];
    let mut cover = info["coverMediaRef"].as_str().map(str::to_owned);
    let mut first_image = None;
    let account = c.account.as_ref().context("account")?;
    let ids = Arc::new(BookIds::from([(
        reference.to_owned(),
        (reference.to_owned(), Some(slug.to_owned())),
    )]));
    let revisions = [Revision {
        book_ref: reference.into(),
        revision,
    }];
    // A first download has no local_books row and no subscription yet. Get
    // its grant before streaming content, then recheck before installing.
    let generation = c.epoch.load(SeqCst);
    let initial = c.reading_status(api, &revisions)?;
    let state = initial.books.first().context("book status")?;
    c.apply_status(app, &ids, generation, state)?;
    ensure!(
        state.can_read && state.enrolled == Some(true) && state.revision == revision,
        "book unavailable"
    );
    let stage = DownloadStage::begin(account, &c.reconciler, reference, slug, revision)?;
    c.subscribe(app, initial.subscription, ids.clone());
    let reading = account.dir.join("reading");
    let mut size = 0;
    loop {
        stage.check()?;
        let manifest = request(
            api,
            "POST",
            "reading/book",
            json!({"kind":"manifest","bookSlug":slug,"cursor":cursor,"limit":100}),
        )?;
        stage.check()?;
        ensure!(manifest["bookRef"] == reference && manifest["contentRevision"] == revision);
        cover = cover.or_else(|| manifest["coverMediaRef"].as_str().map(str::to_owned));
        for item in manifest["items"].as_array().context("manifest")? {
            stage.check()?;
            let ch = request(
                api,
                "POST",
                "reading/book",
                json!({"kind":"chapter","bookSlug":slug,"chapterIndex":item["chapterIndex"],"contentRevision":revision}),
            )?;
            stage.check()?;
            ensure!(ch["bookRef"] == reference && ch["contentRevision"] == revision);
            cover = cover.or_else(|| ch["coverMediaRef"].as_str().map(str::to_owned));
            let html = co_reading_html(&ch)?;
            for (index, media) in ch["mediaRefs"]
                .as_array()
                .context("media")?
                .iter()
                .enumerate()
            {
                stage.check()?;
                let request = api.request("GET", "/api/mobile/reading/media")?.query(&[
                    ("bookSlug", slug),
                    ("mediaRef", media.as_str().context("ref")?),
                ]);
                let (mime, file, len) = send_get_with_retry(request, |response| {
                    let response = checked_response(response)?;
                    stage.check()?;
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
                    // A partial download is dropped before retrying from byte zero.
                    let mut file = tempfile::Builder::new()
                        .prefix(&stage.prefix)
                        .tempfile_in(&reading)?;
                    let len = stage.copy(response, &mut file, 32 << 20)?;
                    Ok((mime, file, len))
                })?;
                size += len;
                ensure!(size <= ps_importer::MAX as usize);
                if first_image.is_none() {
                    first_image = Some(media.as_str().context("ref")?.to_owned());
                }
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
    let variants = if let Some(media) = cover.or(first_image) {
        let dir = c.account.as_ref().context("account")?.dir.join("covers");
        download_covers(api, &stage, &dir, slug, &media)?
    } else {
        Vec::new()
    };
    // Authorize after every body and derivative has arrived, before switching the local revision.
    stage.check()?;
    let generation = c.epoch.load(SeqCst);
    let status = c.reading_status(api, &revisions)?;
    let live = status.books.first().context("book status")?;
    if let Err(error) = c.apply_status(app, &ids, generation, live) {
        c.schedule_retry(app);
        return Err(error);
    }
    ensure!(live.can_read, "book unavailable");
    ensure!(live.book_ref == reference && live.revision == revision && live.enrolled == Some(true));
    stage.check()?;
    c.current(app, |live| {
        live.close_book(reference);
        Ok(())
    })?;
    let p = c.account.as_mut().context("account")?;
    ps_db::normalize_legacy_reading_refs(&p.db)?;
    let tx = rusqlite::Transaction::new_unchecked(&p.db, rusqlite::TransactionBehavior::Immediate)?;
    ensure!(!p.is_book_denied(reference)?, "book unavailable");
    ensure!(!tx.query_row("SELECT EXISTS(SELECT 1 FROM local_books WHERE id=? AND (source_kind<>'reading_book' OR remote_revision>?))",params![reference,revision],|r|r.get::<_,bool>(0))?,"book status changed");
    tx.execute("INSERT INTO local_books(id,source_kind,remote_ref,stable_identity,title,author,format,content_revision,remote_revision,created_at,slug,enrolled,status,file_size_bytes) VALUES(?1,'reading_book',?1,?2,?3,?4,'COREADING',?5,?5,unixepoch()*1000,?6,1,?7,?8) ON CONFLICT(id) DO UPDATE SET remote_ref=excluded.remote_ref,remote_revision=excluded.remote_revision,title=excluded.title,author=excluded.author,slug=excluded.slug,enrolled=1,status=excluded.status,availability='ready',content_revision=excluded.content_revision,file_size_bytes=excluded.file_size_bytes",params![reference,format!("reading:{slug}"),text(&info,"title")?,text(&info,"author")?,revision,slug,live.status,size])?;
    tx.execute("DELETE FROM spine_items WHERE book_id=?", [reference])?;
    tx.execute(
        "DELETE FROM chapter_fts WHERE rowid IN
           (SELECT id FROM chapter_fts_content WHERE c0=?)",
        [reference],
    )?;
    tx.execute(
        "UPDATE local_books SET description=?,cover_asset_id=NULL WHERE id=?",
        params![info["description"].as_str(), reference],
    )?;
    tx.execute("INSERT OR IGNORE INTO pending_unlinks SELECT book_id,relative_path FROM assets WHERE book_id=?1 AND kind IN ('illustration','cover') UNION SELECT book_id,relative_path FROM cover_variants WHERE book_id=?1",[reference])?;
    tx.execute("DELETE FROM cover_variants WHERE book_id=?", [reference])?;
    tx.execute(
        "DELETE FROM assets WHERE book_id=? AND kind IN ('illustration','cover')",
        [reference],
    )?;
    for variant in &variants {
        variant.save(&tx, reference)?;
    }
    for (spine, index, mime, len, path) in &images {
        stage.check()?;
        let name = path.file_name().and_then(|s| s.to_str()).context("media")?;
        tx.execute("INSERT INTO assets(id,book_id,kind,relative_path,size,digest,mime,state,canonical_chapter_slug,origin) VALUES(?,?,'illustration',?,?,?,?,'ready',?,?)",
            params![id(),reference,format!("reading/{name}"),len,format!("{:x}",<sha2::Sha256 as sha2::Digest>::digest(std::fs::read(path)?)),mime,spine,format!("{index:08}")])?;
    }
    if variants.is_empty() && !images.is_empty() {
        let asset = id();
        tx.execute("INSERT INTO assets(id,book_id,kind,relative_path,size,digest,mime,state) SELECT ?,book_id,'cover',relative_path,size,digest,mime,state FROM assets WHERE book_id=? AND kind='illustration' ORDER BY rowid LIMIT 1",params![asset,reference])?;
        tx.execute(
            "UPDATE local_books SET cover_asset_id=? WHERE id=?",
            params![asset, reference],
        )?;
    }
    for (index, (title, html)) in chapters.into_iter().enumerate() {
        stage.check()?;
        let lines = if html.contains("psimg:") {
            ps_reader_host::illustrated_lines(&html)
                .into_iter()
                .map(|(text, _)| text)
                .collect()
        } else {
            reader::plain(&html)
        };
        tx.execute("INSERT INTO spine_items(id,book_id,ordinal,kind,title,href,stable_chapter_key,fts_rowid,html,paragraphs_json) VALUES(?1,?2,?3,'chapter',?4,?1,?1,?3+1,?5,?6)",params![format!("{reference}-{index}"),reference,index,title,html,serde_json::to_string(&lines)?])?;
        ps_db::index_chapter(&tx, reference, index, &lines)?;
    }
    // Disarm TempPath before commit. The marker owns these files until the
    // install commits, so an error here cannot unlink a committed asset.
    for path in variants
        .into_iter()
        .map(|v| v.path)
        .chain(images.into_iter().map(|image| image.4))
    {
        stage.check()?;
        path.keep()?;
    }
    {
        let mut gate = c.reconciler.lock().unwrap();
        stage.validate(&gate)?;
        ensure!(c.epoch.load(SeqCst) == generation, "session changed");
        tx.commit()?;
        gate.downloads.remove(reference);
        gate.revisions.insert(reference.into(), revision);
        c.host.authorize_after_reconciliation(reference);
    }
    // local_books is the durable startup queue. Use the grant immediately,
    // before any fallible file cleanup or the second authenticated status read.
    c.subscribe(app, status.subscription, ids);
    if std::fs::remove_file(&stage.marker).is_err()
        && let Some(queue) = &c.reconciler.lock().unwrap().cleanup
    {
        let _ = queue.send(Cleanup::Discard(stage.batch));
    }
    queue_cleanup_sweep(&c.reconciler);
    refresh_later(app, &c.reconciler, true);
    crate::reading_sync::schedule(c, Some(reference));
    Ok(V::Null)
}
fn bubble(b: &V, book: &str, index: u64) -> V {
    let revision = b["revision"].as_u64();
    let is_withdrawn_placeholder = revision == Some(2) || b["noteText"] == "[批注已撤回]";
    let mut row = json!({
        "id": b["bubbleRef"],
        "bookId": book,
        "chapterIndex": index,
        "paragraphIndex": b["paragraphIndex"],
        "quoteText": b["quoteExact"],
        "quotePrefix": b["quotePrefix"],
        "quoteSuffix": b["quoteSuffix"],
        "charOffsetStart": b["charOffsetStart"],
        "charOffsetEnd": b["charOffsetEnd"],
        "body": b["noteText"],
        "isWithdrawnPlaceholder": is_withdrawn_placeholder,
        "authorName": b["displayName"],
        "authorAvatarUrl": public_image(&b["authorAvatarUrl"]),
        "isMine": b["isMine"].as_bool().unwrap_or(false),
        "authorFilterKey": b["readerRef"],
        "visibility": if b["visibility"] == "private_self" { "private_self" } else { "public" },
        "likeCount": b.get("likeCount").unwrap_or(&b["agreeCount"]),
        "viewerLiked": b["viewerLiked"].as_bool().unwrap_or(false),
        "createdAt": b["createdAt"],
        "replies": []
    });
    if let Some(revision) = revision {
        row["revision"] = json!(revision);
    }
    row
}

fn bubble_input(input: &V, slug: &str, index: u64) -> Result<V> {
    let whole = input["paragraphIndex"] == -1;
    let quote = if whole { "" } else { text(input, "quoteText")? };
    let (start, end, prefix, suffix) = if whole {
        (0, 0, "", "")
    } else {
        let start = input["charOffsetStart"].as_u64().context("quote start")?;
        let end = input["charOffsetEnd"].as_u64().context("quote end")?;
        let expected = start
            .checked_add(quote.encode_utf16().count() as u64)
            .context("quote length")?;
        ensure!(end == expected, "quote length");
        (
            start,
            end,
            text(input, "quotePrefix")?,
            text(input, "quoteSuffix")?,
        )
    };
    Ok(json!({
        "targetType":"book_chapter", "targetRef":format!("{}:{}",slug,index+1),
        "authorSlug":input["authorSlug"], "quoteExact":quote,
        "quotePrefix":prefix, "quoteSuffix":suffix,
        "paragraphIndex":input["paragraphIndex"], "charOffsetStart":start, "charOffsetEnd":end,
        "noteText":input["body"],
        "visibility":if input["visibility"]=="private_self"{"private_self"}else{"co_reading_shared"}
    }))
}
fn essay_revision(args: &V) -> Result<Option<i64>> {
    let input = &args["input"];
    let mut revision: Option<i64> = None;
    for value in [
        &args["revision"],
        &input["revision"],
        &input["expectedRevision"],
    ] {
        if value.is_null() {
            continue;
        }
        let n = value.as_i64().context("essay revision")?;
        ensure!(n >= 0 && revision.is_none_or(|v| v == n), "essay revision");
        revision = Some(n);
    }
    Ok(revision)
}

// The editing port can supply only the revision. Keep its matching server id
// in the account partition so a replay uses the same ref after a lost reply.
fn remember_essay(p: Option<&Partition>, book: &str, data: &V) -> Result<()> {
    if let (Some(p), Some(author), Some(revision), Some(reference)) = (
        p,
        data["authorSlug"].as_str(),
        data["revision"].as_i64(),
        data["essayRef"].as_str(),
    ) {
        set(
            p,
            &format!("essay-ref:{book}:{author}:{revision}"),
            &json!(reference),
        )?;
    }
    Ok(())
}

fn essay(e: &V, book: &str) -> V {
    let blocks = e["blocks"]
        .as_array()
        .filter(|blocks| !blocks.is_empty())
        .cloned();
    let body = blocks.as_deref().map_or_else(
        || e["body"].as_str().unwrap_or("").to_owned(),
        |blocks| {
            blocks
                .iter()
                .filter_map(|v| v["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        },
    );
    json!({"id":e["essayRef"],"bookId":book,"title":e["title"],"authorSlug":e["authorSlug"],"revision":e["revision"],"visibility":e["visibility"],"authorName":e.get("authorName").unwrap_or(&e["authorSlug"]),"authorAvatarUrl":public_image(&e["authorAvatarUrl"]),"excerpt":e["excerpt"].as_str().map(str::to_owned).unwrap_or_else(||body.chars().take(100).collect::<String>()),"body":body,"blocks":blocks,"hasSpoilerWarning":e["hasSpoilerWarning"],"quoteCountChars":e.get("quoteCountChars").unwrap_or(&e["quotedOriginalWordsCount"]),"updatedAt":e["updatedAt"]})
}

fn salon_list_query(a: &V) -> V {
    // Older servers reject the sort parameter. Recent is already the default.
    let mut query = json!({"kind":a["kind"],"month":a["month"],"cursor":a["cursor"]});
    if a["sort"].as_str() == Some("reply") {
        query["sort"] = json!("reply");
    }
    query
}

// Cache whole, successfully paginated views only. No generic URL-to-file cache:
// the list endpoint itself can return member data, rich text and viewer state.
#[derive(Clone, Copy, PartialEq, Eq)]
enum PublicList {
    Lobby,
    Salon,
    Bulletins,
    Editions,
    Works,
}

const SNAPSHOT_MAX_BYTES: usize = 1 << 20;
const SNAPSHOT_MAX_AGE_MS: i64 = 14 * 24 * 60 * 60 * 1000;

impl PublicList {
    fn key(self, origin: &str, args: &V) -> (String, String) {
        use sha2::{Digest, Sha256};
        let (name, query, slots) = match self {
            Self::Lobby => ("lobby", V::Null, 1),
            Self::Bulletins => ("bulletins", V::Null, 1),
            Self::Editions => ("editions", V::Null, 1),
            Self::Works => ("works", json!([args["editionSlug"], args["query"]]), 8),
            Self::Salon => {
                let pages = if args.get("cursor").is_some() {
                    1
                } else {
                    args["pages"].as_u64().unwrap_or(1).clamp(1, 100)
                };
                ("salon", json!([salon_list_query(args), pages]), 16)
            }
        };
        // Fixed slots cap the directory at 27 MiB. The full digest prevents a
        // collision, changed filter or mirror switch from replaying the wrong list.
        let hash = Sha256::digest(json!([1, origin, name, query]).to_string());
        (
            format!("{name}-{}.json", hash[0] % slots),
            format!("{hash:x}"),
        )
    }

    fn public_row(row: &V) -> bool {
        row["status"] != "taken_down"
            && row["softDeleted"] != true
            && row["isPublic"] != false
            && row["visibility"]
                .as_str()
                .is_none_or(|v| matches!(v, "public" | "published"))
    }

    fn project(self, row: &V) -> Option<V> {
        if !Self::public_row(row) {
            return None;
        }
        let (id, fields): (&str, &[&str]) = match self {
            Self::Lobby => {
                if !matches!(
                    row["status"].as_str(),
                    Some("recruiting" | "active" | "concluded")
                ) {
                    return None;
                }
                (
                    "bookRef",
                    &[
                        "bookSlug",
                        "editionNo",
                        "title",
                        "author",
                        "description",
                        "coverUrl",
                        "coverAspectRatio",
                        "status",
                        "enrolledCount",
                        "bubbleCount",
                        "essayCount",
                        "chapterCount",
                    ],
                )
            }
            Self::Salon => {
                if row["isPublic"] != true
                    || row["visibility"] != "public"
                    || row["sourceWorkPublic"] == false
                    || row["sourceWork"]["isPublic"] == false
                {
                    return None;
                }
                (
                    "postRef",
                    &[
                        "kind",
                        "title",
                        "summary",
                        "author",
                        "authorAvatarUrl",
                        "categoryLabel",
                        "prefixTag",
                        "folioType",
                        "workSlug",
                        "visibility",
                        "isPublic",
                        "publishedMonth",
                        "likeCount",
                        "replyCount",
                        "pinned",
                        "createdAt",
                        "lastReplyAt",
                    ],
                )
            }
            Self::Bulletins => ("bulletinRef", &["title", "pinned", "publishedAt"]),
            Self::Editions => (
                "id",
                &[
                    "slug",
                    "title",
                    "editionNumber",
                    "kind",
                    "theme",
                    "workCount",
                ],
            ),
            Self::Works => (
                "id",
                &[
                    "slug",
                    "editionSlug",
                    "ordinal",
                    "title",
                    "penName",
                    "trackLabel",
                    "wordCount",
                ],
            ),
        };
        let mut result = json!({});
        result[id] = json!(nonblank(&row[id])?);
        for &field in fields {
            if let Some(value) = row.get(field)
                && !(value.is_array() || value.is_object())
            {
                result[field] = value.clone();
            }
        }
        if self == Self::Bulletins {
            result["bodyMarkdown"] = json!(
                row["bodyMarkdown"]
                    .as_str()?
                    .chars()
                    .take(90)
                    .collect::<String>()
            );
        }
        Some(result)
    }
}

struct ListSnapshot {
    view: PublicList,
    path: std::path::PathBuf,
    key: String,
}

impl ListSnapshot {
    fn new(personal: &std::path::Path, view: PublicList, origin: &str, args: &V) -> Self {
        let (filename, key) = view.key(origin, args);
        Self {
            view,
            path: personal.join("net-cache").join(filename),
            key,
        }
    }

    fn save(&self, rows: &[V], cursor: &V, at: i64) -> Result<()> {
        let dir = self.path.parent().context("cache directory")?;
        std::fs::create_dir_all(dir)?;
        ensure!(dir.symlink_metadata()?.is_dir());
        let items: Vec<_> = rows
            .iter()
            .filter_map(|row| self.view.project(row))
            .collect();
        // A cursor can identify a private post. Retain it only for all-public pages.
        let next = if self.view == PublicList::Salon
            && items.len() == rows.len()
            && valid_timeline_cursor(cursor)
        {
            cursor
        } else {
            &V::Null
        };
        let bytes = serde_json::to_vec(&json!({
            "key":self.key, "cachedAt":at, "items":items, "nextCursor":next
        }))?;
        if bytes.len() > SNAPSHOT_MAX_BYTES {
            // Superseded snapshots must not outlive a successful oversized refresh.
            let _ = std::fs::remove_file(&self.path);
            return Ok(());
        }
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        std::io::Write::write_all(&mut temp, &bytes)?;
        temp.persist(&self.path)?;
        Ok(())
    }

    fn load(&self, now: i64) -> Option<(Vec<V>, V, i64)> {
        if !self.path.parent()?.symlink_metadata().ok()?.is_dir()
            || !self.path.symlink_metadata().ok()?.is_file()
        {
            return None;
        }
        let mut bytes = Vec::new();
        std::fs::File::open(&self.path)
            .ok()?
            .take((SNAPSHOT_MAX_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() > SNAPSHOT_MAX_BYTES {
            return None;
        }
        let mut data: V = serde_json::from_slice(&bytes).ok()?;
        let at = data["cachedAt"].as_i64()?;
        let cursor = data.get_mut("nextCursor")?.take();
        if data["key"].as_str()? != self.key
            || !(0..=SNAPSHOT_MAX_AGE_MS).contains(&now.checked_sub(at)?)
            || !valid_timeline_cursor(&cursor)
            || (self.view != PublicList::Salon && !cursor.is_null())
        {
            return None;
        }
        let rows = data["items"].as_array_mut()?;
        if !rows
            .iter()
            .all(|row| self.view.project(row).as_ref() == Some(row))
        {
            return None;
        }
        Some((std::mem::take(rows), cursor, at))
    }

    fn refresh(&self, fetch: impl FnOnce() -> Result<(Vec<V>, V)>) -> Result<(Vec<V>, V, V)> {
        let result = fetch();
        let now = (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
        match result {
            Ok((rows, cursor)) => {
                // A read-only or full disk must not discard a successful response.
                let _ = self.save(&rows, &cursor, now);
                Ok((rows, cursor, json!({"stale":false,"cachedAt":now})))
            }
            Err(error) => {
                let Some(reason @ ("timeout" | "dns" | "network_error" | "unavailable")) =
                    network_error_code(&error)
                else {
                    return Err(error);
                };
                let Some((rows, cursor, at)) = self.load(now) else {
                    return Err(error.context(ApiError(reason.into())));
                };
                Ok((
                    rows,
                    cursor,
                    json!({"stale":true,"cachedAt":at,"reason":reason}),
                ))
            }
        }
    }
}

// Fetch additional reply pages only for an opened post. The list endpoint
// never fans out. Preserve the continuation for unusually long discussions.
const SALON_REPLY_PAGES: usize = 10;

fn salon_detail(post: &str, mut cursor: V, mut fetch: impl FnMut(V) -> Result<V>) -> Result<V> {
    let mut seen = HashSet::new();
    let mut cursors = HashSet::new();
    let mut detail = V::Null;
    let mut replies = Vec::new();
    for _ in 0..SALON_REPLY_PAGES {
        ensure!(cursors.insert(cursor.to_string()), "repeated reply cursor");
        let mut page = fetch(json!({"postRef":post,"cursor":cursor,"limit":100}))?;
        ensure!(page["postRef"] == post, "wrong post");
        let rows = page["replies"]["items"].take();
        let V::Array(rows) = rows else {
            anyhow::bail!("reply page");
        };
        ensure!(rows.len() <= 100, "reply page size");
        for row in rows {
            if seen.insert(text(&row, "replyRef")?.to_owned()) {
                replies.push(row);
            }
        }
        cursor = page["replies"]["nextCursor"].take();
        if detail.is_null() {
            detail = page;
        }
        if cursor.is_null() {
            break;
        }
    }
    detail["replies"]["items"] = V::Array(replies);
    detail["replies"]["nextCursor"] = cursor;
    Ok(detail)
}

fn published_salon(post: &V, input: &V, user: &V, refreshed: Result<V>) -> V {
    if let Ok(row) = refreshed
        && row["postRef"] == post["id"]
    {
        return salon(&row);
    }
    // The write receipt is authoritative. A failed GET must never send the
    // composer down its publish-again path. Only include submitted plain text.
    let mut row = salon(&json!({
        "postRef": post["id"],
        "kind": input["kind"].as_str().unwrap_or("note"),
        "title": input["title"],
        "bodyMarkdown": input["body"],
        "author": user["displayName"],
        "authorAvatarUrl": user["avatarUrl"],
        "visibility": input["visibility"],
        "isPublic": input["isPublic"],
        "sourceWorkPublic": input["sourceWorkPublic"],
        "createdAt": now()
    }));
    row["refreshPending"] = json!(true);
    row
}

fn salon(v: &V) -> V {
    let replies = v["replies"]["items"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| json!({"id": r["replyRef"], "parentRef": r["parentRef"], "authorName": r["author"], "authorAvatarUrl": public_image(&r["authorAvatarUrl"]), "body": r["bodyMarkdown"], "createdAt": r["createdAt"]}))
        .collect::<Vec<_>>();
    let body = v["bodyMarkdown"]
        .as_str()
        .or(v["summary"].as_str())
        .unwrap_or("");
    let category = v["categoryLabel"]
        .as_str()
        .unwrap_or(match v["kind"].as_str() {
            Some("folio") => "\u{5408}\u{96C6}",
            Some("note") => "\u{968F}\u{7B14}",
            Some("thread") => "\u{8BA8}\u{8BBA}",
            _ => "",
        });
    let summary = v["summary"]
        .as_str()
        .unwrap_or(body)
        .chars()
        .take(120)
        .collect::<String>();
    json!({"id": v["postRef"], "kind": v["kind"], "title": v["title"].as_str().unwrap_or(""), "summary": summary, "body": body, "sanitizedHtml": v["sanitizedHtml"], "authorName": v["author"], "authorAvatarUrl": public_image(&v["authorAvatarUrl"]), "categoryLabel": category, "prefixTag": v["prefixTag"], "folioType": v["folioType"], "workSlug": v["workSlug"], "quoteText": v["quoteText"], "sourceWork": v["sourceWork"], "linkedWorks": v["linkedWorks"], "visibility": v["visibility"], "isPublic": v["isPublic"], "sourceWorkPublic": v["sourceWorkPublic"].as_bool().or_else(|| v["sourceWork"]["isPublic"].as_bool()), "publishedMonth": v["publishedMonth"], "likeCount": v["likeCount"].as_u64().unwrap_or(0), "viewerLiked": v["viewerLiked"].as_bool().unwrap_or(false), "replyCount": v["replyCount"].as_u64().unwrap_or(replies.len() as u64), "pinned": v["pinned"].as_bool().unwrap_or(false), "createdAt": v["createdAt"], "lastReplyAt": v["lastReplyAt"], "replies": replies, "repliesNextCursor": v["replies"]["nextCursor"]})
}
fn sanitize_editorial_html(raw: &str) -> String {
    let mut marked = raw.to_owned();
    let span_specs = [
        (
            "data-heimu=\"true\"",
            "__PS_HEIMU_START__",
            "ps-block-heimu",
            "heimu",
        ),
        (
            "data-footnote=\"true\"",
            "__PS_FOOTNOTE_START__",
            "ps-data-footnote",
            "footnote",
        ),
        (
            "data-sidenote=\"true\"",
            "__PS_SIDENOTE_START__",
            "ps-data-sidenote",
            "sidenote",
        ),
    ];
    for (attribute, marker, class_name, _) in span_specs {
        let mut cursor = 0;
        while let Some(relative) = marked[cursor..].find("<span") {
            let open = cursor + relative;
            let Some(end_relative) = marked[open..].find('>') else {
                break;
            };
            let end = open + end_relative + 1;
            if !marked[open..end].contains(attribute) {
                cursor = end;
                continue;
            }
            marked.replace_range(open..end, &format!("<span>{marker}"));
            let search_from = open + marker.len() + 6;
            let Some(close_relative) = marked[search_from..].find("</span>") else {
                break;
            };
            let close = search_from + close_relative;
            marked.insert_str(close, &format!("__PS_EDITORIAL_END_{class_name}__"));
            cursor = close + marker.len();
        }
    }

    let mut links: Vec<(String, String)> = Vec::new();
    let mut link_index = 0;
    let mut cursor = 0;
    while let Some(relative) = marked[cursor..].find("<a") {
        let open = cursor + relative;
        let Some(end_relative) = marked[open..].find('>') else {
            break;
        };
        let end = open + end_relative + 1;
        let tag = marked[open..end].to_owned();
        let Some(href_start) = tag.find("href=\"https://powlshaw.com/") else {
            cursor = end;
            continue;
        };
        let value_start = href_start + 6;
        let Some(value_end_relative) = tag[value_start..].find('\"') else {
            break;
        };
        let value_end = value_start + value_end_relative;
        let url = tag[value_start..value_end].to_owned();
        let begin_marker = format!("__PS_LINK_START_{link_index}__");
        let end_marker = format!("__PS_LINK_END_{link_index}__");
        marked.replace_range(open..end, &format!("<a>{begin_marker}"));
        let search_from = open + 3 + begin_marker.len();
        let Some(close_relative) = marked[search_from..].find("</a>") else {
            break;
        };
        let close = search_from + close_relative;
        marked.insert_str(close, &end_marker);
        links.push((begin_marker, format!("<a href=\"{url}\">")));
        links.push((end_marker.clone(), "</a>".to_owned()));
        link_index += 1;
        cursor = close + end_marker.len();
    }

    let mut images: Vec<(String, String)> = Vec::new();
    let mut image_index = 0;
    let mut cursor = 0;
    while let Some(relative) = marked[cursor..].find("<img") {
        let open = cursor + relative;
        let Some(end_relative) = marked[open..].find('>') else {
            break;
        };
        let end = open + end_relative + 1;
        let tag = marked[open..end].to_owned();
        let Some(src_start) = tag.find("src=\"https://powlshaw.com/") else {
            cursor = end;
            continue;
        };
        let value_start = src_start + 5;
        let Some(value_end_relative) = tag[value_start..].find('\"') else {
            break;
        };
        let value_end = value_start + value_end_relative;
        let url = tag[value_start..value_end].to_owned();
        let marker = format!("__PS_IMAGE_{image_index}__");
        marked.replace_range(open..end, &marker);
        images.push((marker, format!("<img src=\"{url}\">")));
        image_index += 1;
        cursor = open + 1;
    }

    let mut clean = ps_reader_host::sanitize(&marked);
    for (_, start_marker, class_name, data_name) in span_specs {
        let end_marker = format!("__PS_EDITORIAL_END_{class_name}__");
        clean = clean.replace(
            start_marker,
            &format!("<span class=\"{class_name}\" data-{data_name}=\"true\">"),
        );
        clean = clean.replace(&end_marker, "</span>");
    }
    for (marker, value) in links.into_iter().chain(images) {
        clean = clean.replace(&marker, &value);
    }
    clean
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
    let slug = nonblank(&v["editionSlug"])
        .or_else(|| nonblank(edition))
        .or_else(|| nonblank(&v["eventSlug"]))
        .unwrap_or_default();
    json!({"id":v["slug"],"slug":v["slug"],"editionSlug":slug,"ordinal":ordinal,"title":v["title"],"penName":nonblank(&v["penName"]).map(str::to_owned).unwrap_or_else(||v["penNames"].as_array().into_iter().flatten().filter_map(V::as_str).collect::<Vec<_>>().join("、")),"trackLabel":v["trackLabel"].as_str().unwrap_or(""),"wordCount":v["wordCount"].as_u64().unwrap_or(0)})
}
fn library_editions(catalog: &[V]) -> Vec<V> {
    let mut editions = std::collections::BTreeMap::new();
    for w in catalog {
        if let Some(slug) = nonblank(&w["editionSlug"]).or_else(|| nonblank(&w["eventSlug"])) {
            let (title, count) = editions.entry(slug).or_insert((None, 0usize));
            *title = title
                .or_else(|| nonblank(&w["editionTitle"]))
                .or_else(|| nonblank(&w["eventTitle"]));
            *count += 1;
        }
    }
    editions.into_iter().map(|(slug, (title, count))| {
        json!({"id":slug,"slug":slug,"title":title.unwrap_or(slug),"editionNumber":"","kind":"event","theme":"","workCount":count})
    }).collect()
}
fn entry_target(id: &str) -> (&str, &str) {
    match id.split_once(':') {
        Some((kind @ ("list" | "bubble" | "excerpt"), key)) => (kind, key),
        _ => ("excerpt", id),
    }
}
fn lobby_cover_ratio(book: &V, local: Option<&ps_db::ShelfBook>) -> Option<f64> {
    // Match the optional shelf projection, including older records without a ratio.
    book["coverAspectRatio"]
        .as_f64()
        .or_else(|| serde_json::to_value(local?).ok()?["coverAspectRatio"].as_f64())
}

fn sync_like(p: &Partition, key: &str, server: &V, item: &mut V) -> Result<()> {
    let cached = get(p, key, json!(false))?;
    if server["viewerLiked"].is_boolean() {
        if cached != server["viewerLiked"] {
            set(p, key, &server["viewerLiked"])?;
        }
    } else {
        item["viewerLiked"] = cached;
    }
    Ok(())
}

// A lost response followed by a feed refresh can change the cached like.
// Replaying the same UUID must still send the original desiredState.
fn desired_like(p: &Partition, key: &str, operation: &V) -> Result<bool> {
    if operation.is_null() {
        return Ok(get(p, key, json!(false))? != true);
    }
    let last = format!("last-toggle:{key}");
    let saved = get(p, &last, V::Null)?;
    if saved.get("operationId") == Some(operation)
        && let Some(desired) = saved["desiredState"].as_bool()
    {
        return Ok(desired);
    }
    let desired = get(p, key, json!(false))? != true;
    set(
        p,
        &last,
        &json!({"operationId":operation,"desiredState":desired}),
    )?;
    Ok(desired)
}

fn share_progress(input: &V, mask: u64) -> Result<Option<f64>> {
    if mask & 16 == 0 {
        return Ok(None);
    }
    let percent = input["progressPercent"].as_f64().context("progress")?;
    ensure!((0.0..=100.0).contains(&percent));
    Ok(Some(percent / 100.0))
}

fn circle_last_reply(v: &V) -> Option<&str> {
    // feedInteractions returns the newest replies in ascending timestamp order.
    v["lastReplyAt"]
        .as_str()
        .or_else(|| v["replies"].as_array()?.last()?["createdAt"].as_str())
}

fn circle_activity(v: &V) -> &str {
    circle_last_reply(v)
        .or_else(|| v["createdAt"].as_str())
        .unwrap_or_default()
}

fn feed(v: &V) -> V {
    let e = &v["excerpt"];
    let l = &v["list"];
    let entry_id = format!(
        "{}:{}",
        v["kind"].as_str().unwrap_or("excerpt"),
        v["entityRef"].as_str().unwrap_or_default()
    );
    let mut item = json!({"id":entry_id,"authorName":v["author"],"authorAvatarUrl":public_image(&v["authorAvatarUrl"]),"bookCoverUrl":public_image(&v["bookCoverUrl"]),"createdAt":v["createdAt"],"likeCount":v["likeCount"].as_u64().unwrap_or(0),"viewerLiked":v["viewerLiked"].as_bool().unwrap_or(false),"replyCount":v["replyCount"].as_u64().unwrap_or(0),"replies":v["replies"].as_array().cloned().unwrap_or_default()});
    item["lastReplyAt"] = json!(circle_last_reply(v));
    if let Some(replies) = item["replies"].as_array_mut() {
        for reply in replies {
            reply["authorAvatarUrl"] = public_image(&reply["authorAvatarUrl"]);
        }
    }
    let fields = match v["kind"].as_str() {
        Some("bubble") => {
            json!({"kind":"coreading_bubble","quoteText":v["quote"],"commentary":v["note"],"coReadingSlug":v["bookSlug"],"chapterLabel":v["chapterIndex"].to_string()})
        }
        Some("list") => {
            json!({"kind":"book_list","commentary":l["description"],"listTitle":l["title"],"listItems":l["items"].as_array().into_iter().flatten().map(|b|json!({"title":b["book"]["title"].as_str().unwrap_or(""),"author":b["book"]["author"].as_str().unwrap_or(""),"recommendation":b["recommendation"]})).collect::<Vec<_>>()})
        }
        _ => {
            json!({"kind":"local_excerpt","visibility":e["visibility"],"progressPercent":e["book"]["progress"].as_f64().map(|fraction|fraction*100.0),"commentary":e["noteText"],"quoteText":e["quoteText"],"bookTitle":e["book"]["title"].as_str().unwrap_or(""),"bookAuthor":e["book"]["author"].as_str().unwrap_or("")})
        }
    };
    item.as_object_mut()
        .unwrap()
        .extend(fields.as_object().unwrap().clone());
    item
}

pub fn execute(c: &mut Client, name: &str, a: &V, app: &AppHandle) -> Result<V> {
    if name == "auth_logout" {
        let api = c.api().ok();
        c.end_session(app)?;
        if let Some(api) = api {
            std::thread::spawn(move || {
                let _ = write(
                    &api,
                    "POST",
                    "session/logout",
                    json!({}),
                    uuid::Uuid::new_v4(),
                );
            });
        }
        return Ok(V::Null);
    }

    // Serialize account writes that carry a revision or retry id. Reads,
    // logout and local commands stay independent of this queue.
    let writes = c.reconciler.lock().unwrap().writes.clone();
    let _writer = if a.get("operationId").is_some()
        || matches!(
            name,
            "reading_download_offline" | "auth_login" | "auth_register" | "auth_change_password"
        ) {
        Some(
            writes
                .lock()
                .map_err(|_| anyhow::anyhow!("writer unavailable"))?,
        )
    } else {
        None
    };
    c.check_scope()?;
    let mut value = execute_remote(c, name, a, app).map_err(public_error)?;
    if !matches!(
        name,
        "auth_login" | "auth_register" | "auth_change_password" | "auth_reset_password"
    ) && !(name == "auth_get_session" && value.is_null())
    {
        c.check_scope()?;
    }
    // Existing list ports consume bare arrays. New callers can opt into the
    // envelope; legacy screens can subscribe without changing their data type.
    if matches!(
        name,
        "reading_list_lobby"
            | "powlshaw_list_bulletins"
            | "powlshaw_list_library_editions"
            | "powlshaw_list_library_works"
    ) && a["withCache"] != true
    {
        let _ = app.emit_to(
            "main",
            "ps-list-cache",
            json!({"command":name,"_cache":value["_cache"]}),
        );
        return Ok(value["items"].take());
    }
    Ok(value)
}

fn execute_remote(c: &mut Client, name: &str, a: &V, app: &AppHandle) -> Result<V> {
    match name {
        "get_api_origin" => return Ok(json!({"baseUrl":get_api_origin(c)?})),
        "set_api_origin" | "probe_api_origin" => {
            let input = match &a["baseUrl"] {
                V::Null => None,
                V::String(value) => Some(value.as_str()),
                _ => return Err(ApiError("invalid_base_url".into()).into()),
            };
            if name == "probe_api_origin" {
                return probe_api_origin(c, input);
            }
            return Ok(json!({"baseUrl":set_api_origin(c, input)?}));
        }
        _ => {}
    }
    if name == "app_check_update" {
        return Ok(app_update(
            &get_api_origin(c)?,
            a["fresh"].as_bool().unwrap_or(false),
        ));
    }
    if name == "auth_get_session" {
        c.current(app, |live| {
            let _ = live.retry_logouts();
            Ok(())
        })?;
        if let Err(error) = c.renew_foreground(app) {
            if session_transient(&error) {
                return c.cached_session();
            }
            return Err(error);
        }
        let Some(scope) = c.scope() else {
            return Ok(V::Null);
        };
        let Some(bearer) = c
            .vault
            .get(&format!("device_token_{scope}"))
            .context("vault_error")?
            .filter(|s| !s.is_empty())
        else {
            c.expire_current(app)?;
            return Ok(V::Null);
        };
        return match session_profile(&client(Some(bearer), &get_api_origin(c)?)?) {
            Ok(profile) => c.current(app, |live| live.profile(&profile)),
            Err(e) if session_denied(&e) => {
                c.expire_current(app)?;
                Ok(V::Null)
            }
            Err(e) if session_transient(&e) => c.cached_session(),
            Err(e) => Err(e),
        };
    }
    if name == "reading_list_lobby" {
        // Also runs on a foreground network reconnect with no focus transition.
        refresh_later(app, &c.reconciler, false);
    }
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
    let book_content = matches!(
        name,
        "reading_list_bubbles"
            | "reading_create_bubble"
            | "reading_list_essays"
            | "reading_save_essay"
    );
    if book_content && let Some(p) = uid {
        c.ensure_readable(p, book)?;
    }
    let submission = submission_id(a)?;
    let post = |path: &str, body: V| write(&api, "POST", path, body, submission);
    let fetch = |path: &str, body: V| request(&api, "GET", path, body);
    let items = |path: &str, q: V| list(&api, path, q);
    let snapshot = |view| ListSnapshot::new(&c.personal.dir, view, api.base_url(), a);
    let mut cache = V::Null;
    let mut next_cursor = V::Null;
    let mut result = vec![];
    let mut feed_book_refs: Vec<Option<String>> = Vec::new();
    match name {
        "app_open_external_url" => return crate::native::open_external_url(app, text(a, "url")?),
        "auth_login" | "auth_register" | "auth_change_password" | "auth_reset_password" => {
            let username = i["username"]
                .as_str()
                .or(i["identifier"].as_str())
                .or(user["username"].as_str())
                .unwrap_or("")
                .trim();
            let mut body = device_metadata();
            let route = if name == "auth_reset_password" {
                body["username"] = json!(username);
                body["resetToken"] = i["resetToken"].clone();
                body["newPassword"] = i["newPassword"].clone();
                "auth/reset-password"
            } else if name == "auth_change_password" {
                body["currentPassword"] = i["currentPassword"].clone();
                body["newPassword"] = i["newPassword"].clone();
                "auth/change-password"
            } else {
                body["username"] = json!(username);
                body["password"] = i["password"].clone();
                if name == "auth_register" {
                    body["inviteCode"] = i["inviteCode"].clone();
                    body["initialDisplayName"] = i["displayName"].clone();
                    body["initialAuthorSlug"] =
                        json!(username.to_ascii_lowercase().replace('_', "-"));
                    "auth/register"
                } else {
                    "auth/login"
                }
            };
            let grant = post(route, body)?;
            let scope = text(&grant, "opaqueAccountScope")?;
            ensure!(ps_db::safe_key(scope));
            let token = text(&grant, "token")?;
            ensure!(!token.is_empty());
            let profile = match session_profile(&client(Some(token.to_owned()), api.base_url())?) {
                Ok(profile) => profile,
                Err(e) if session_transient(&e) => {
                    json!({"nickname":username, "username":username})
                }
                Err(e) => {
                    if session_denied(&e) && c.scope() == Some(scope) {
                        c.expire_current(app)?;
                    }
                    return Err(e);
                }
            };
            // The credential and active partition must switch together. A late
            // response from an older sign-in cannot reactivate that account.
            let session = c.current(app, |c| {
                c.vault
                    .set(&format!("device_token_{scope}"), token)
                    .context("vault_error")?;
                c.clear_logout_marker(scope)?;
                c.activate(scope)?;
                set(
                    c.account.as_ref().context("account")?,
                    "device_expires_at",
                    &grant["expiresAt"],
                )?;
                set(
                    c.account.as_ref().unwrap(),
                    "session",
                    &json!({"username":username}),
                )?;
                let session = c.profile(&profile)?;
                refresh_later(app, &c.reconciler, true);
                Ok(session)
            })?;
            return Ok(if name == "auth_change_password" {
                V::Null
            } else {
                session
            });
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
        "profile_update" => return profile_update(c, &api, &a["patch"], submission, app),
        "reading_list_lobby" => {
            let cached = uid.map(|p| p.books()).transpose()?.unwrap_or_default();
            // Store the public lobby before joining the account-only shelf. A
            // stale lobby still passes through the live denial checks below.
            let (public, _, metadata) = snapshot(PublicList::Lobby)
                .refresh(|| Ok((items("reading/lobby", json!({}))?, V::Null)))?;
            cache = metadata;
            let mut members = Vec::new();
            if uid.is_some() && cache["stale"] == false {
                match first_pages(100, json!({"kind":"shelf"}), |q| {
                    c.check_scope()?;
                    request(&api, "POST", "reading/book", q)
                }) {
                    Ok((rows, cursor)) => {
                        ensure!(cursor.is_null(), "shelf page limit");
                        members = rows;
                    }
                    Err(error) => {
                        let Some(reason @ ("timeout" | "network_error" | "dns" | "unavailable")) =
                            network_error_code(&error)
                        else {
                            return Err(error);
                        };
                        cache["stale"] = json!(true);
                        cache["reason"] = json!(reason);
                    }
                }
            }
            for mut b in merge_lobby(public, members)? {
                c.check_scope()?;
                let key = text(&b, "bookRef")?.to_owned();
                if cache["stale"] == false {
                    set(&c.personal, &format!("slug:{key}"), &b["bookSlug"])?;
                }
                let local = cached
                    .iter()
                    .find(|v| v.co_reading_book_id.as_deref() == Some(key.as_str()) || v.id == key);
                if !b["enrolled"].is_boolean() {
                    b["enrolled"] = json!(local.is_some());
                }
                result.push(json!({"id":key,"slug":b["bookSlug"],"editionNo":b["editionNo"],"title":b["title"],"author":b["author"],"description":b["description"],"coverUrl":public_image(&b["coverUrl"]),"coverAspectRatio":lobby_cover_ratio(&b, local),"status":if b["status"]=="concluded"{"concluded"}else{"active"},"softDeleted":b["softDeleted"],"enrolled":b["enrolled"],"enrolledCount":b["enrolledCount"],"bubbleCount":b["bubbleCount"],"essayCount":b["essayCount"],"totalChapters":b["chapterCount"],"viewerCompletedChapters":local.map_or(0,|v|v.completed_chapter_keys.len()),"viewerCurrentChapter":local.map_or(0,|v|v.current_chapter_index),"offlineCached":local.is_some_and(|v|v.offline_ready)}))
            }
            if let Some(p) = uid {
                let mut denied = HashSet::new();
                for entry in p.list_denied_books()? {
                    if matches!(entry.reason.as_str(), "taken_down" | "purged") {
                        denied.insert(entry.book_ref);
                        denied.extend(entry.slug);
                    }
                }
                let mut stmt = p.db.prepare("SELECT coalesce(remote_ref,id),slug FROM local_books WHERE status='taken_down'")?;
                for row in stmt.query_map([], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                })? {
                    let (key, slug) = row?;
                    denied.insert(key);
                    denied.extend(slug);
                }
                let gate = c.reconciler.lock().unwrap();
                ensure!(!gate.closed, "session changed");
                for (key, block) in &gate.blocked {
                    if block.taken_down
                        || gate.purging.contains(key)
                        || gate.restore_hints.contains_key(key)
                    {
                        denied.insert(key.clone());
                        denied.insert(block.alias.0.clone());
                        denied.extend(block.alias.1.clone());
                    }
                }
                drop(gate);
                result.retain(|b| {
                    !["id", "slug"]
                        .iter()
                        .any(|field| b[*field].as_str().is_some_and(|v| denied.contains(v)))
                });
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
                let completed = r["completedChapterIndices"]
                    .as_array()
                    .map(|indices| {
                        indices
                            .iter()
                            .filter_map(|v| v.as_u64()?.checked_sub(1))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_else(|| {
                        if r["completed"] == true {
                            vec![ch]
                        } else {
                            vec![]
                        }
                    });
                result.push(json!({"readerFilterKey":r["readerRef"],"readerName":r["displayName"],"avatarUrl":public_image(&r["avatarUrl"]),"currentChapterIndex":ch,"completedChapterIndices":completed,"totalMinutes":r["totalMinutes"].as_u64().unwrap_or_else(||r["readingSeconds"].as_u64().unwrap_or(0)/60)}))
            }
        }
        "reading_list_bubbles" => {
            let rows = items(
                "reading/bubbles",
                json!({"bookSlug":slug,"chapterIndex":index+1}),
            )?;
            for r in rows.iter().filter(|r| r["parentRef"].is_null()) {
                let mut v = bubble(r, book, index);
                v["replies"]=json!(rows.iter().filter(|x| !x["parentRef"].is_null() && x.get("rootRef").unwrap_or(&x["parentRef"])==&r["bubbleRef"]).map(|x|json!({"id":x["bubbleRef"],"authorName":x["displayName"],"authorAvatarUrl":public_image(&x["authorAvatarUrl"]),"body":x["noteText"],"createdAt":x["createdAt"]})).collect::<Vec<_>>());
                if let Some(p) = uid {
                    sync_like(
                        p,
                        &format!("liked:bubble:{}", text(r, "bubbleRef")?),
                        r,
                        &mut v,
                    )?;
                }
                result.push(v);
                feed_book_refs.push((!book.is_empty()).then(|| book.to_owned()));
            }
        }
        "reading_create_bubble" => {
            let mut row = bubble_input(i, &slug, index)?;
            let data = post("reading/bubbles/create", row.clone())?;
            row["bubbleRef"] = data["id"].clone();
            row["revision"] = data["revision"].clone();
            row["displayName"] = user["displayName"].clone();
            row["authorAvatarUrl"] = user["avatarUrl"].clone();
            row["isMine"] = json!(true);
            row["readerRef"] = data["readerRef"].clone();
            row["createdAt"] = json!(now());
            row["agreeCount"] = json!(0);
            if let Some(p) = uid {
                c.ensure_readable(p, book)?;
            }
            return Ok(bubble(&row, book, index));
        }
        "reading_withdraw_bubble" => {
            post(
                "reading/bubbles/withdraw",
                json!({"bubbleRef":a["bubbleId"],"expectedRevision":1}),
            )?;
            return Ok(V::Null);
        }
        "reading_get_essay_detail" => {
            let data = fetch("reading/essays/detail", json!({"essayRef":a["essayId"]}))?;
            let reference = text(&data, "bookRef")?;
            if let Some(p) = uid {
                c.ensure_readable(p, reference)?;
            }
            remember_essay(uid, reference, &data)?;
            return Ok(essay(&data, reference));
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
            let (kind, target) = if name.starts_with("reading") {
                ("bubble", text(a, "bubbleId")?)
            } else {
                entry_target(text(a, "entryId")?)
            };
            let key = format!("liked:{kind}:{target}");
            let on = desired_like(p, &key, &a["operationId"])?;
            let state = if kind == "bubble" {
                post(
                    "reading/bubbles/react",
                    json!({"bubbleRef":target,"kind":"agree","desiredState":on}),
                )?
            } else {
                post(
                    "circle/excerpts/react",
                    json!({"excerptRef":target,"entityKind":kind,"desiredState":on}),
                )?
            };
            set(p, &key, &state["active"])?;
            return Ok(V::Null);
        }
        "reading_list_essays" => {
            for e in items("reading/essays", json!({"bookSlug":slug}))? {
                let data = if e["body"].is_string() {
                    e
                } else {
                    fetch("reading/essays/detail", json!({"essayRef":e["essayRef"]}))?
                };
                remember_essay(uid, book, &data)?;
                result.push(essay(&data, book));
            }
        }
        "reading_save_essay" => {
            let author_slug = nonblank(&i["authorSlug"])
                .or_else(|| nonblank(&user["authorSlug"]))
                .map(str::to_owned)
                .unwrap_or_else(|| user["username"].as_str().unwrap_or("").replace('_', "-"));
            let revision = essay_revision(a)?;
            let blocks = i["blocks"]
                .as_array()
                .filter(|blocks| !blocks.is_empty())
                .cloned()
                .unwrap_or_else(|| {
                    i["body"]
                        .as_str()
                        .unwrap_or_default()
                        .split('\n')
                        .map(|text| json!({"kind":"paragraph","text":text}))
                        .collect()
                });
            let quoted_count = i["quotedOriginalWordsCount"].as_u64().unwrap_or_else(|| {
                blocks
                    .iter()
                    .filter(|block| block["kind"] == "quote")
                    .filter_map(|block| block["text"].as_str())
                    .map(|text| text.chars().count() as u64)
                    .sum()
            });
            let mut body = json!({"bookSlug":slug,"title":i["title"],"authorSlug":author_slug,"visibility":i["visibility"].as_str().unwrap_or("public"),"hasSpoilerWarning":i["hasSpoilerWarning"],"blocks":blocks,"quotedOriginalWordsCount":quoted_count,"expectedRevision":revision.unwrap_or(0)});
            if let Some(reference) = nonblank(&i["essayRef"]).or_else(|| nonblank(&i["essayId"])) {
                ensure!(revision.is_some(), "essay revision");
                body["essayRef"] = json!(reference);
            } else if let Some(rev) = revision.filter(|n| *n > 0) {
                let p = uid.context("login")?;
                let cached = get(p, &format!("essay-ref:{book}:{author_slug}:{rev}"), V::Null)?;
                body["essayRef"] = if cached.is_string() {
                    cached
                } else {
                    let rows = items("reading/essays", json!({"bookSlug":slug}))?;
                    let row = rows
                        .iter()
                        .find(|v| v["revision"] == rev && v["authorSlug"] == author_slug)
                        .context("essay revision")?;
                    remember_essay(uid, book, row)?;
                    json!(text(row, "essayRef")?)
                };
            }
            let data = post("reading/essays/save", body.clone())?;
            let saved = fetch("reading/essays/detail", json!({"essayRef":data["id"]}))
                .unwrap_or_else(|_| {
                    body["essayRef"] = data["id"].clone();
                    body["revision"] = data["revision"].clone();
                    body["updatedAt"] = json!(now());
                    body["authorName"] = user["displayName"].clone();
                    body["authorAvatarUrl"] = user["avatarUrl"].clone();
                    body
                });
            remember_essay(uid, book, &saved)?;
            if let Some(p) = uid {
                c.ensure_readable(p, book)?;
            }
            return Ok(essay(&saved, book));
        }
        "circle_list_feed" => {
            let (mut rows, cursor) = timeline(a, circle_query(a), |q| fetch("circle/feed", q))?;
            // circle/feed accepts only kind and pagination. Keep its opaque
            // continuation; apply the requested reply ordering within these rows.
            if a["sort"] == "reply" {
                rows.sort_by(|a, b| circle_activity(b).cmp(circle_activity(a)));
            }
            next_cursor = cursor;
            for row in rows {
                let mut item = feed(&row);
                if let Some(p) = uid {
                    let key = format!("liked:{}", text(&item, "id")?);
                    sync_like(p, &key, &row, &mut item)?;
                }
                result.push(item);
                feed_book_refs.push(row["bookSlug"].as_str().map(str::to_owned));
            }
        }
        "circle_publish_excerpt" | "circle_publish_book_list" => {
            let share = |title: &V, author: &V, mask: u64, ordinal: usize| -> Result<V> {
                use sha2::{Digest, Sha256};
                ensure!(mask != 0, "policy");
                let progress = share_progress(i, mask)?;
                let identity = format!(
                    "{:x}",
                    Sha256::digest(format!(
                        "{}:{title}:{author}:{mask}:{progress:?}",
                        user["accountScope"]
                    ))
                );
                write(
                    &api,
                    "POST",
                    "circle/shares",
                    json!({"expectedRevision":0,"bookIdentity":identity,"kind":"book","reuseMatching":true,"policyMask":mask,"progress":progress,"title":if mask&1!=0{title}else{&V::Null},"author":if mask&2!=0{author}else{&V::Null}}),
                    stage_id(submission, "circle/shares/book", ordinal),
                )
            };
            let mut row = json!({"author":user["displayName"],"authorAvatarUrl":user["avatarUrl"],"createdAt":now()});
            if name == "circle_publish_excerpt" {
                let card = share(
                    &i["bookTitle"],
                    &i["bookAuthor"],
                    i["policyMask"].as_u64().context("policy")?,
                    0,
                )?;
                let mut excerpt = json!({"expectedRevision":0,"shareId":card["shareId"],"quoteText":i["quoteText"],"noteText":i["commentary"],"visibility":"public"});
                row["entityRef"] = post("circle/excerpts", excerpt.clone())?["id"].clone();
                excerpt["book"] = card;
                row["kind"] = json!("excerpt");
                row["excerpt"] = excerpt;
            } else {
                let mut books = vec![];
                for (ordinal, b) in i["items"].as_array().context("items")?.iter().enumerate() {
                    let card = share(&b["title"], &b["author"], 3, ordinal)?;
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
            let (kind, target) = entry_target(text(a, "entryId")?);
            if kind == "bubble" {
                post(
                    "reading/bubbles/reply",
                    json!({"bubbleRef":target,"noteText":a["body"]}),
                )?;
            } else {
                post(
                    "circle/excerpts/reply",
                    json!({"excerptRef":target,"entityKind":kind,"body":a["body"]}),
                )?;
            }
            return Ok(V::Null);
        }
        "powlshaw_list_bulletins" => {
            let (rows, _, metadata) = snapshot(PublicList::Bulletins)
                .refresh(|| Ok((items("powlshaw/bulletins", json!({}))?, V::Null)))?;
            cache = metadata;
            for b in rows {
                result.push(json!({"id":b["bulletinRef"],"title":b["title"],"summary":text(&b,"bodyMarkdown")?.chars().take(90).collect::<String>(),"body":b["bodyMarkdown"],"pinned":b["pinned"],"publishedAt":b["publishedAt"]}))
            }
        }
        "powlshaw_list_salon" => {
            let (rows, cursor, metadata) = snapshot(PublicList::Salon).refresh(|| {
                timeline(a, salon_list_query(a), |q| fetch("powlshaw/salon/list", q))
            })?;
            cache = metadata;
            next_cursor = cursor;
            for b in rows {
                let mut item = salon(&b);
                if let Some(p) = uid {
                    let key = format!("liked:salon:{}", text(&item, "id")?);
                    sync_like(p, &key, &b, &mut item)?;
                }
                result.push(item)
            }
        }
        "powlshaw_get_salon_detail" => {
            let b = salon_detail(text(a, "postId")?, a["cursor"].clone(), |query| {
                fetch("powlshaw/salon/detail", query)
            })?;
            let mut item = salon(&b);
            if let Some(p) = uid {
                let key = format!("liked:salon:{}", text(&item, "id")?);
                sync_like(p, &key, &b, &mut item)?;
            }
            return Ok(item);
        }
        "powlshaw_publish_salon_note" => {
            let data = post(
                "powlshaw/salon/notes",
                json!({"title":i["title"],"bodyMarkdown":i["body"],"visibility":"public","kind":i["kind"].as_str().unwrap_or("note")}),
            )?;
            let refreshed = fetch("powlshaw/salon/detail", json!({"postRef":data["id"]}));
            return Ok(published_salon(&data, i, &user, refreshed));
        }
        "powlshaw_reply_salon_post" => {
            let mut body = json!({"postRef":a["postId"],"bodyMarkdown":a["body"]});
            if !a["parentReplyId"].is_null() {
                body["parentReplyId"] = a["parentReplyId"].clone();
            }
            post("powlshaw/salon/reply", body)?;
            return Ok(V::Null);
        }
        "powlshaw_toggle_salon_like" => {
            let p = uid.context("login")?;
            let post_id = text(a, "postId")?;
            let key = format!("liked:salon:{post_id}");
            let active = desired_like(p, &key, &a["operationId"])?;
            let state = post(
                "circle/excerpts/react",
                json!({"excerptRef":post_id,"entityKind":"salon","desiredState":active}),
            )?;
            set(p, &key, &state["active"])?;
            return Ok(V::Null);
        }
        "powlshaw_list_library_editions" | "powlshaw_list_library_works" => {
            let view = if name.ends_with("editions") {
                PublicList::Editions
            } else {
                PublicList::Works
            };
            let (rows, _, metadata) = snapshot(view).refresh(|| {
                if view == PublicList::Editions {
                    let mut first = fetch("powlshaw/library/catalog", json!({"limit":1}))?;
                    if let Some(editions) = first["editions"].as_array_mut() {
                        return Ok((std::mem::take(editions), V::Null));
                    }
                }
                let mut catalog = items(
                    "powlshaw/library/catalog",
                    json!({"eventSlug":a["editionSlug"],"query":a["query"]}),
                )?;
                // Check visibility before the UI projection drops those fields.
                catalog.retain(PublicList::public_row);
                let rows = if view == PublicList::Editions {
                    library_editions(&catalog)
                } else {
                    catalog
                        .iter()
                        .enumerate()
                        .map(|(idx, w)| work(w, &a["editionSlug"], Some(idx)))
                        .collect()
                };
                Ok((rows, V::Null))
            })?;
            result = rows;
            cache = metadata;
        }
        "powlshaw_load_library_work" => {
            let mut query = json!({"slug":a["workSlug"]});
            if !a["chapterSlug"].is_null() {
                query["chapterSlug"] = a["chapterSlug"].clone();
            }
            let w = fetch("powlshaw/library/work", query)?;
            ensure!(w["allowBookshelf"] == false);
            let mut v = work(&w, &V::Null, None);
            v["allowBookshelf"] = json!(false);
            for key in [
                "sanitizedHtml",
                "subtitle",
                "chapterSlug",
                "hasHeimuSpoiler",
                "editionTitle",
                "updatedStampLabel",
                "toc",
                "currentChapter",
                "sidenotes",
                "backlinks",
                "adjacent",
                "comments",
            ] {
                if !w[key].is_null() {
                    v[key] = w[key].clone();
                }
            }
            let sanitized_html = sanitize_editorial_html(text(&w, "sanitizedHtml")?);
            v["sanitizedHtml"] = json!(sanitized_html);
            let lines = reader::plain(&sanitized_html);
            if !w["wordCount"].is_number() {
                v["wordCount"] = json!(lines.iter().map(|s| s.chars().count()).sum::<usize>());
            }
            v["paragraphs"] = V::Array(reader::paragraphs(lines));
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
    if let Some(p) = uid
        && matches!(name, "circle_list_feed" | "reading_list_bubbles")
    {
        ensure!(feed_book_refs.len() == result.len());
        let keys = feed_book_refs
            .iter()
            .flatten()
            .cloned()
            .collect::<HashSet<_>>();
        let mut references = HashMap::new();
        let mut denied = HashSet::new();
        let bubble_reference = if name == "reading_list_bubbles" {
            Some(Client::book_reference(p, book)?.unwrap_or_else(|| book.to_owned()))
        } else {
            None
        };
        for key in keys {
            let reference = Client::book_reference(p, &key)?.unwrap_or_else(|| key.clone());
            let slug_denied = p.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM denied_books WHERE account_scope=? AND slug=?
                 UNION ALL SELECT 1 FROM local_books WHERE slug=? AND status='taken_down')",
                params![p.scope, key, key],
                |row| row.get::<_, bool>(0),
            )?;
            if slug_denied || p.is_book_denied(&key)? || p.is_book_denied(&reference)? {
                denied.insert(key.clone());
            }
            references.insert(key, reference);
        }
        let gate = c.reconciler.lock().unwrap();
        for (key, reference) in references {
            if gate.denied(&key) || gate.denied(&reference) {
                denied.insert(key);
            }
        }
        result = result
            .into_iter()
            .zip(feed_book_refs)
            .filter_map(|(item, key)| match key {
                Some(key) if denied.contains(&key) => None,
                _ => Some(item),
            })
            .collect();
        if name == "reading_list_bubbles" {
            let reference = bubble_reference.as_deref().unwrap_or(book);
            ensure!(!denied.contains(book) && !gate.denied(book) && !gate.denied(reference));
        }
        drop(gate);
    }
    if book_content && let Some(p) = uid {
        c.ensure_readable(p, book)?;
    }
    if !cache.is_null() {
        let mut page = json!({"items":result,"_cache":cache});
        if name == "powlshaw_list_salon" {
            page["hasMore"] = json!(!next_cursor.is_null());
            page["nextCursor"] = next_cursor;
        }
        return Ok(page);
    }
    if name == "circle_list_feed" {
        return Ok(
            json!({"items":result,"hasMore":!next_cursor.is_null(),"nextCursor":next_cursor}),
        );
    }
    Ok(V::Array(result))
}

#[cfg(test)]
mod mapping_tests {
    use super::*;

    #[test]
    fn public_snapshots_strip_content_and_viewer_state() {
        let row = json!({"bookRef":"book", "bookSlug":"slug", "status":"recruiting",
            "enrolled":true, "title":"Title", "chapters":[{}], "bodyMarkdown":"private"});
        assert_eq!(
            PublicList::Lobby.project(&row),
            Some(json!({
                "bookRef":"book","bookSlug":"slug","status":"recruiting","title":"Title"
            }))
        );
        for row in [
            json!({"bookRef":"book","status":"taken_down"}),
            json!({"bookRef":"book","status":"active","softDeleted":true}),
        ] {
            assert!(PublicList::Lobby.project(&row).is_none());
        }
        let mut post = json!({"postRef":"post","isPublic":true,"visibility":"public",
            "summary":"preview","bodyMarkdown":"body","viewerLiked":true,"replies":{}});
        assert_eq!(
            PublicList::Salon.project(&post),
            Some(json!({
                "postRef":"post","isPublic":true,"visibility":"public","summary":"preview"
            }))
        );
        post["visibility"] = json!("members_only");
        assert!(PublicList::Salon.project(&post).is_none());
    }

    #[test]
    fn snapshots_match_origin_query_and_expiry_and_never_mask_denials() -> Result<()> {
        let root = tempfile::tempdir()?;
        let make = |origin: &str, args: V| {
            ListSnapshot::new(root.path(), PublicList::Salon, origin, &args)
        };
        let snapshot = make(DEFAULT_BASE_URL, json!({}));
        assert_eq!(
            snapshot.key,
            make(DEFAULT_BASE_URL, json!({"sort":"recent"})).key
        );
        assert_ne!(
            snapshot.key,
            make(DEFAULT_BASE_URL, json!({"sort":"reply"})).key
        );
        assert_ne!(snapshot.key, make("https://example.org", json!({})).key);
        let offline = || Err(std::io::Error::from(std::io::ErrorKind::TimedOut).into());
        assert_eq!(
            snapshot.refresh(offline).unwrap_err().to_string(),
            "timeout"
        );
        let (_, _, fresh) = snapshot.refresh(|| {
            Ok((
                vec![json!({
                    "postRef":"post","visibility":"public","isPublic":true,"summary":"preview"
                })],
                V::Null,
            ))
        })?;
        assert_eq!(fresh["stale"], false);
        let at = fresh["cachedAt"].as_i64().unwrap();
        assert!(snapshot.load(at - 1).is_none());
        assert!(snapshot.load(at + SNAPSHOT_MAX_AGE_MS).is_some());
        assert!(snapshot.load(at + SNAPSHOT_MAX_AGE_MS + 1).is_none());
        let (rows, _, stale) = snapshot.refresh(offline)?;
        assert_eq!(rows.len(), 1);
        assert_eq!(
            stale,
            json!({"stale":true, "cachedAt":at, "reason":"timeout"})
        );
        for status in [401, 403, 404, 408, 429] {
            let error = snapshot
                .refresh(|| {
                    Err(HttpFailure {
                        status: reqwest::StatusCode::from_u16(status)?,
                        code: "unavailable".into(),
                        retry_after_sec: None,
                    }
                    .into())
                })
                .unwrap_err();
            assert!(error.is::<HttpFailure>());
        }
        std::fs::write(&snapshot.path, b"{")?;
        assert!(snapshot.load(at).is_none());
        Ok(())
    }

    fn response_data(status: reqwest::StatusCode, bytes: &[u8], header: Option<&str>) -> Result<V> {
        let mut builder = tauri::http::Response::builder().status(status);
        if let Some(value) = header {
            builder = builder.header(reqwest::header::RETRY_AFTER, value);
        }
        response(builder.body(bytes.to_vec())?.into())
    }

    #[test]
    fn version_projection_requires_a_live_well_formed_release() {
        let release = |version: &str| {
            json!({
                "source":"github","tagName":format!("app-v{version}"),"latestVersion":version,
                "title":"Release","notesSummary":[],"releaseUrl":"https://powlshaw.com/"
            })
        };
        let current = "3.1.9";
        for (latest, status) in [
            ("3.1.10", "available"),
            ("3.2.0", "available"),
            ("3.1.9", "current"),
            ("3.0.99", "current"),
            ("2.99.99", "current"),
            ("3.1.10.0", "unavailable"),
            ("3.1", "unavailable"),
            ("3.1.09", "unavailable"),
            ("3.1.9-rc", "unavailable"),
            ("3.+2.0", "unavailable"),
            ("3.1.9007199254740992", "unavailable"),
        ] {
            let dto = update_info(&release(latest), current);
            assert_eq!(dto["status"], status);
            assert_eq!(dto["hasUpdate"], status == "available");
        }
        let mut fallback = release(current);
        fallback["source"] = json!("fallback");
        let mut unavailable = release(current);
        unavailable["unavailable"] = json!(true);
        assert_eq!(update_info(&unavailable, current)["status"], "unavailable");
        unavailable["unavailable"] = json!(false);
        unavailable["status"] = json!("unavailable");
        assert_eq!(update_info(&unavailable, current)["status"], "unavailable");
        for bad in [V::Null, fallback, json!({"latestVersion":current})] {
            assert_eq!(update_info(&bad, current)["status"], "unavailable");
        }
    }

    #[test]
    fn member_shelf_keeps_undownloaded_books_and_excludes_withdrawals() -> Result<()> {
        let public = vec![
            json!({"bookRef":"one","enrolled":false,"title":"One"}),
            json!({"bookRef":"gone","enrolled":true}),
            json!({"bookRef":"late","status":"concluded","enrolled":false}),
        ];
        let members = vec![
            json!({"bookRef":"one","enrolled":true,"softDeleted":false}),
            json!({"bookRef":"two","enrolled":true,"softDeleted":true}),
            json!({"bookRef":"two","enrolled":true}),
            json!({"bookRef":"legacy","enrolled":true}),
            json!({"bookRef":"gone","status":"taken_down"}),
            json!({"bookRef":"private","softDeleted":true,"enrolled":false}),
        ];
        let books = merge_lobby(public, members)?;
        assert_eq!(books.len(), 4);
        assert_eq!(books[0]["title"], "One");
        assert_eq!(books[0]["enrolled"], true);
        assert_eq!(books[0]["softDeleted"], false);
        assert_eq!(books[1]["status"], "concluded");
        assert_eq!(books[2]["bookRef"], "two");
        assert_eq!(books[3]["bookRef"], "legacy");
        assert!(
            books[2..]
                .iter()
                .all(|b| b["softDeleted"] == true && b["enrolled"] == true)
        );
        Ok(())
    }

    #[test]
    fn timelines_request_only_the_explicit_cursor_and_preserve_categories() -> Result<()> {
        for (filter, wire, dto) in [
            ("coreading", "bubble", "coreading_bubble"),
            ("excerpt", "excerpt", "local_excerpt"),
            ("list", "list", "book_list"),
        ] {
            assert_eq!(circle_query(&json!({"filter":filter}))["kind"], wire);
            assert_eq!(feed(&json!({"kind":wire,"entityRef":"x"}))["kind"], dto);
        }
        assert!(circle_query(&json!({"filter":"all"}))["kind"].is_null());
        let replied = json!({"kind":"excerpt","createdAt":"2026-01-01T00:00:00Z",
            "replies":[{"createdAt":"2026-01-02T00:00:00Z"},{"createdAt":"2026-01-03T00:00:00Z"}]});
        assert_eq!(feed(&replied)["lastReplyAt"], "2026-01-03T00:00:00Z");
        assert_eq!(circle_activity(&replied), "2026-01-03T00:00:00Z");
        for invalid in [
            json!({"id":"a"}),
            json!({"sortKey":true,"id":"a"}),
            json!({"sortKey":1,"id":""}),
        ] {
            assert!(timeline(&json!({"cursor":invalid}), json!({}), |_| unreachable!()).is_err());
            assert!(
                timeline(&json!({}), json!({}), |_| Ok(
                    json!({"items":[],"nextCursor":invalid})
                ))
                .is_err()
            );
        }
        let later = json!({"sortKey":"later","id":"b"});
        for cursor in [V::Null, json!({"sortKey":7,"id":"a"})] {
            let args = json!({"cursor":cursor,"pages":99,"sort":"reply","filter":"coreading"});
            for query in [circle_query(&args), salon_list_query(&args)] {
                let mut calls = 0;
                let (_, next) = timeline(&args, query, |q| {
                    assert_eq!(q["cursor"], cursor);
                    calls += 1;
                    Ok(json!({"items":[],"nextCursor":later}))
                })?;
                assert_eq!(calls, 1);
                assert_eq!(next, later);
            }
        }
        assert!(
            first_pages(100, json!({}), |_| Ok(
                json!({"items":[],"nextCursor":later})
            ))
            .is_err()
        );
        let row = json!({"lastReplyAt":"2026-12-21T15:00:00Z"});
        assert_eq!(salon(&row)["lastReplyAt"], row["lastReplyAt"]);
        Ok(())
    }

    #[test]
    fn cancelled_batch_and_restart_sweep_only_unreferenced_files() -> Result<()> {
        let root = tempfile::tempdir()?;
        let p = Partition::open(root.path(), "acct:user")?;
        let owner = SharedAccess::default();
        let (tx, rx) = std::sync::mpsc::channel();
        owner.lock().unwrap().cleanup = Some(tx);
        let stage = DownloadStage::begin(&p, &owner, "book", "book-slug", 7)?;
        let sibling = DownloadStage::begin(&p, &owner, "other", "other-slug", 7)?;
        let abandoned = format!("reading/{}x", stage.prefix);
        let cover = format!("covers/{}y.png", stage.prefix);
        let other = format!("reading/{}z", sibling.prefix);
        for path in [&abandoned, &cover, &other] {
            std::fs::write(p.dir.join(path), b"asset")?;
        }
        p.db.execute("INSERT INTO local_books(id,stable_identity,source_kind,title,format,created_at,enrolled) VALUES('b','reading:b','reading_book','B','COREADING',1,1)",[])?;
        p.db.execute(
            "INSERT INTO cover_variants(book_id,width,height,relative_path) VALUES('b',240,120,?)",
            [&cover],
        )?;
        let (ids, refs) = status_refs(&p, &owner)?;
        assert_eq!(ids["book"].1.as_deref(), Some("book-slug"));
        assert!(refs.iter().any(|r| r.book_ref == "book" && r.revision == 7));
        owner.lock().unwrap().block(&ids, "book", 7, true)?;
        assert!(owner.lock().unwrap().denied("book-slug"));
        assert!(stage.check().is_err());
        assert!(sibling.check().is_ok());
        assert!(matches!(rx.try_recv(),Ok(Cleanup::Discard(id)) if id == stage.batch));
        assert!(matches!(rx.try_recv(),Ok(Cleanup::Purge(key)) if key=="book"));
        discard_download(&p, stage.batch)?;
        assert!(!stage.marker.exists());
        drop(p);
        let reopened = Partition::open(root.path(), "acct:user")?;
        assert!(!reopened.dir.join(abandoned).exists());
        assert!(reopened.dir.join(cover).exists());
        assert!(reopened.dir.join(other).exists());
        Ok(())
    }

    #[test]
    fn oversized_gateway_body_keeps_status_and_bounded_delay() {
        let status = reqwest::StatusCode::TOO_MANY_REQUESTS;
        let err = response_data(status, &vec![b'x'; 70 << 10], Some("7200")).unwrap_err();
        let failure = err.downcast_ref::<HttpFailure>().unwrap();
        assert_eq!(failure.status, status);
        assert_eq!(
            err.downcast_ref::<reqwest::Error>()
                .and_then(reqwest::Error::status),
            Some(status)
        );
        assert_eq!(failure.retry_after_sec, Some(3600));
        assert!(!session_denied(&err));
        assert!(session_transient(&err));
    }

    #[test]
    fn timelines_stop_at_the_requested_page_and_report_older_rows() -> Result<()> {
        let mut seen = vec![];
        let mut serve = |query: V| {
            let page = query["cursor"]["sortKey"].as_u64().unwrap_or(0);
            seen.push(page);
            let next = (page < 2).then(|| json!({"sortKey":page + 1, "id":"a"}));
            Ok(json!({"items":[page],"nextCursor":next}))
        };
        assert_eq!(
            first_pages(1, json!({}), &mut serve)?,
            (vec![json!(0)], json!({"sortKey":1,"id":"a"}))
        );
        let (rows, more) = first_pages(3, json!({}), &mut serve)?;
        assert_eq!((rows.len(), more), (3, V::Null));
        assert_eq!(seen, [0, 0, 1, 2]);
        Ok(())
    }

    #[test]
    fn salon_pagination_keeps_filters_and_advances_the_cursor() -> Result<()> {
        for (sort, expected) in [("recent", None), ("reply", Some(json!("reply")))] {
            let args = json!({"kind":"note","month":"2026-12","sort":sort,"cursor":{"id":"a"}});
            let mut cursors = vec![];
            let (_, more) = first_pages(2, salon_list_query(&args), |query| {
                assert_eq!(query["kind"], "note");
                assert_eq!(query["month"], "2026-12");
                assert_eq!(query.get("sort"), expected.as_ref());
                cursors.push(query["cursor"]["id"].clone());
                let next = (cursors.len() == 1).then(|| json!({"id":"b"}));
                Ok(json!({"items":[],"nextCursor":next}))
            })?;
            assert_eq!(cursors, [json!("a"), json!("b")]);
            assert!(more.is_null());
        }
        for args in [
            json!({}),
            json!({"sort":null}),
            json!({"sort":"other"}),
            json!({"sort":"Reply"}),
            json!({"sort":"reply "}),
            json!({"sort":["reply"]}),
        ] {
            assert!(salon_list_query(&args).get("sort").is_none());
        }
        Ok(())
    }

    #[test]
    fn edit_requires_a_consistent_revision() -> Result<()> {
        assert_eq!(essay_revision(&json!({"input":{}}))?, None);
        assert_eq!(
            essay_revision(&json!({"input":{"revision":17},"revision":17}))?,
            Some(17)
        );
        assert_eq!(
            essay_revision(&json!({"input":{"expectedRevision":12}}))?,
            Some(12)
        );
        assert!(essay_revision(&json!({"revision":14,"input":{"revision":17}})).is_err());
        assert!(essay_revision(&json!({"revision":-1})).is_err());
        Ok(())
    }

    #[test]
    #[cfg(desktop)]
    fn committed_account_delete_queues_a_sweep_only_for_a_busy_checkpoint() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let library = ps_db::Library::open(dir.path(), "reader")?;
        let mut c = Client {
            personal: library.personal,
            account: Some(library.account),
            vault: ps_keystore::native::SystemStore,
            root: dir.path().to_owned(),
            host: Default::default(),
            sessions: Default::default(),
            reconciler: Default::default(),
            epoch: Default::default(),
            verified: false,
        };
        let (tx, rx) = std::sync::mpsc::channel();
        c.reconciler.lock().unwrap().cleanup = Some(tx);
        let p = c.account.as_ref().unwrap();
        p.db.execute_batch(
            "PRAGMA busy_timeout=0;
             INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at,enrolled)
             VALUES('a','reading_book','a','A','COREADING',1,1),
                   ('b','reading_book','b','B','COREADING',1,1);
             CREATE TEMP TRIGGER stop_delete BEFORE DELETE ON local_books WHEN OLD.id='b'
             BEGIN SELECT RAISE(ABORT,'blocked deletion'); END;",
        )?;
        let reader = rusqlite::Connection::open(p.dir.join("account.sqlite"))?;
        reader.execute_batch("BEGIN; SELECT id FROM local_books;")?;
        c.remove_library_book("a")?;
        assert!(matches!(rx.try_recv(), Ok(Cleanup::Sweep)));
        assert!(Client::book_reference(c.account.as_ref().unwrap(), "a")?.is_none());
        reader.execute_batch("ROLLBACK")?;
        assert!(c.remove_library_book("b").is_err());
        assert!(c.part("b").is_ok());
        assert!(rx.try_recv().is_err());
        Ok(())
    }

    #[test]
    fn legacy_and_purged_books_remain_in_authenticated_status_batches() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let p = Partition::open(dir.path(), "acct:reader")?;
        p.db.execute_batch("INSERT INTO local_books(id,source_kind,remote_ref,stable_identity,title,format,created_at,content_revision,remote_revision) VALUES
            ('old','reading_book','reading:slug','reading:slug','Title','COREADING',1,3,4),
            ('new','reading_book','new','reading:new','New','COREADING',1,5,5);")?;
        p.record_denied_book("gone", Some("gone-slug"), "taken_down")?;
        let owner = SharedAccess::default();
        let (ids, refs) = status_refs(&p, &owner)?;
        assert_eq!(refs.len(), 3);
        assert_eq!(ids["old"].1.as_deref(), Some("slug"));
        assert!(refs.iter().any(|r| r.book_ref == "old" && r.revision == 4));
        assert!(refs.iter().any(|r| r.book_ref == "gone"));
        let mut gate = owner.lock().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        gate.cleanup = Some(tx);
        gate.block(&ids, "old", 5, true)?;
        assert!(matches!(rx.try_recv(),Ok(Cleanup::Purge(key)) if key=="old"));
        assert!(gate.denied("old") && gate.denied("slug"));
        assert!(!gate.accepts("old", 5, true));
        gate.block(&ids, "old", 6, false)?;
        assert!(gate.denied("old") && gate.purging.contains("old"));
        assert!(!gate.accepts("old", 5, true));
        assert!(gate.accepts("old", 6, true));
        Ok(())
    }

    #[test]
    fn submission_and_each_share_stage_are_replayable() -> Result<()> {
        let args = json!({"operationId":id(), "input":{"operationId":id()}});
        let first = submission_id(&args)?;
        let retry = submission_id(&args)?;
        assert_eq!(first.to_string(), text(&args, "operationId")?);
        assert_eq!(first, retry);
        let mut stages = HashSet::from([first]);
        for index in 0..100 {
            let stage = stage_id(first, "circle/shares/book", index);
            assert_eq!(stage, stage_id(retry, "circle/shares/book", index));
            assert!(stages.insert(stage));
        }
        assert_ne!(
            stage_id(first, "profile/avatar", 0),
            stage_id(first, "circle/shares/book", 0)
        );
        assert_ne!(submission_id(&json!({}))?, submission_id(&json!({}))?);
        for invalid in [
            json!(42),
            V::Null,
            json!("bad"),
            json!(uuid::Uuid::nil().to_string()),
        ] {
            assert!(submission_id(&json!({"operationId":invalid})).is_err());
        }
        Ok(())
    }

    #[test]
    fn like_replay_survives_intervening_server_refresh() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let p = Partition::open(dir.path(), "acct:reader")?;
        prepare(&p)?;
        for key in ["liked:salon:a", "liked:excerpt:b", "liked:bubble:c"] {
            let operation = json!(id());
            assert!(desired_like(&p, key, &operation)?);
            sync_like(&p, key, &json!({"viewerLiked":true}), &mut json!({}))?;
            assert!(desired_like(&p, key, &operation)?);
            assert!(!desired_like(&p, key, &json!(id()))?);
        }
        Ok(())
    }

    #[test]
    fn login_preserves_api_codes_and_handles_gateway_errors() {
        use reqwest::StatusCode;
        for (status, code) in [
            (StatusCode::UNAUTHORIZED, "invalid_credentials"),
            (StatusCode::INTERNAL_SERVER_ERROR, "internal_error"),
        ] {
            let body = json!({"version":"v3", "ok":false, "error":{"code":code}});
            let err = response_data(status, body.to_string().as_bytes(), None).unwrap_err();
            assert_eq!(err.downcast_ref::<ApiError>().unwrap().to_string(), code);
        }
        let err = response_data(StatusCode::BAD_GATEWAY, b"", None).unwrap_err();
        assert_eq!(err.to_string(), "internal_error");
        let body = br#"{"version":"v3","ok":true,"data":{}}"#;
        let err = response_data(StatusCode::REQUEST_TIMEOUT, body, None).unwrap_err();
        assert_eq!(err.to_string(), "timeout");
    }

    #[test]
    fn gateway_429_preserves_rate_limit_and_retry_after_seconds() -> Result<()> {
        let status = reqwest::StatusCode::TOO_MANY_REQUESTS;
        let huge = "9".repeat(8192);
        for body in [
            b"".as_slice(),
            b"<html>Too many requests</html>",
            br#"{"version":"v3","ok":false,"error":{}}"#,
            br#"{"version":"v3","ok":false,"error":{"code":"rate_limited"}}"#,
        ] {
            for (header, expected) in [
                (None, "rate_limited"),
                (Some(" 42 "), "rate_limited:42"),
                (Some("0"), "rate_limited:0"),
                (Some("0007"), "rate_limited:7"),
                (Some("18446744073709551615"), "rate_limited:3600"),
                (Some("18446744073709551616"), "rate_limited"),
                (Some(huge.as_str()), "rate_limited"),
                (Some("+1"), "rate_limited"),
                (Some("-1"), "rate_limited"),
                (Some("1.5"), "rate_limited"),
                (Some("Wed, 21 Oct 2015 07:28:00 GMT"), "rate_limited"),
            ] {
                let mut reply = tauri::http::Response::builder().status(status);
                if let Some(value) = header {
                    reply = reply.header(reqwest::header::RETRY_AFTER, value);
                }
                let error = session_response(reply.body(body)?.into()).unwrap_err();
                assert_eq!(error.to_string(), expected);
                assert!(session_transient(&error));
                assert!(!session_denied(&error));
            }
        }
        for code in ["rate_limited", "invalid_input", "unauthorized"] {
            let body = json!({"version":"v3","ok":false,"error":{"code":code,"retryAfterSec":7}});
            let error = response_data(status, body.to_string().as_bytes(), Some("42")).unwrap_err();
            assert_eq!(error.to_string(), "rate_limited:7");
            let details = error.downcast_ref::<HttpFailure>().unwrap();
            assert_eq!(details.status, status);
            assert_eq!(details.code, code);
            assert_eq!(details.retry_after_sec, Some(7));
            assert!(!session_denied(&error));
        }
        Ok(())
    }

    #[test]
    fn session_denial_requires_an_auth_status_even_with_a_conflicting_429_body() -> Result<()> {
        for status in [401, 403, 429] {
            let reply = tauri::http::Response::builder()
                .status(status)
                .header(reqwest::header::RETRY_AFTER, "12")
                .body(r#"{"version":"v3","ok":false,"error":{"code":"unauthorized"}}"#)?;
            let error = session_response(reply.into()).unwrap_err();
            if status == 429 {
                assert_eq!(error.to_string(), "rate_limited:12");
            }
            assert_eq!(session_denied(&error), status != 429);
            assert_eq!(session_transient(&error), status == 429);
        }
        Ok(())
    }

    #[test]
    fn profile_denial_and_transient_errors_are_disjoint() {
        for code in [
            "unauthorized",
            "forbidden",
            "session_revoked",
            "session_expired",
        ] {
            let error = ApiError(code.into()).into();
            assert!(session_denied(&error));
            assert!(!session_transient(&error));
        }
        for code in [
            "unavailable",
            "internal_error",
            "rate_limited:30",
            "network_error",
            "timeout",
        ] {
            let error = ApiError(code.into()).into();
            assert!(session_transient(&error));
            assert!(!session_denied(&error));
        }
        let invalid = ApiError("invalid_input".into()).into();
        assert!(!session_transient(&invalid) && !session_denied(&invalid));
    }

    #[test]
    fn reply_pages_keep_late_parents_and_discard_overlapping_ids() -> Result<()> {
        let cursor = json!({"sortKey":"2026-12-25","id":"child"});
        let mut calls = 0;
        let row = salon_detail("post", V::Null, |query| {
            calls += 1;
            assert_eq!(query["limit"], 100);
            assert_eq!(query["postRef"], "post");
            if calls == 1 {
                assert!(query["cursor"].is_null());
                Ok(json!({"postRef":"post","replyCount":2,"replies":{"items":[
                    {"replyRef":"child","parentRef":"parent","bodyMarkdown":"first"}
                ],"nextCursor":cursor}}))
            } else {
                assert_eq!(query["cursor"], cursor);
                Ok(json!({"postRef":"post","replies":{"items":[
                    {"replyRef":"child","parentRef":"parent"},
                    {"replyRef":"parent","parentRef":null}
                ],"nextCursor":null}}))
            }
        })?;
        let item = salon(&row);
        assert_eq!(calls, 2);
        assert_eq!(item["replies"].as_array().unwrap().len(), 2);
        assert_eq!(item["replies"][0]["body"], "first");
        assert_eq!(item["replies"][0]["parentRef"], item["replies"][1]["id"]);
        assert!(item["repliesNextCursor"].is_null());
        Ok(())
    }

    #[test]
    fn detail_is_bounded_and_exposes_continuation() -> Result<()> {
        let mut pages = 0;
        let detail = salon_detail("p", V::Null, |_| {
            pages += 1;
            Ok(json!({"postRef":"p","replies":{"items":[],"nextCursor":{"id":pages}}}))
        })?;
        assert_eq!(pages, SALON_REPLY_PAGES);
        assert_eq!(salon(&detail)["repliesNextCursor"]["id"], SALON_REPLY_PAGES);
        assert!(
            salon_detail("p", json!({"id":1}), |_| {
                Ok(json!({"postRef":"p","replies":{"items":[],"nextCursor":{"id":1}}}))
            })
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn committed_post_survives_refresh_failure() {
        let receipt = json!({"id":"saved"});
        let input = json!({"title":"Title","body":"text","kind":"thread","categoryLabel":"custom"});
        let user = json!({"displayName":"Writer"});
        let row = published_salon(&receipt, &input, &user, Err(anyhow::anyhow!("offline")));
        assert_eq!(row["id"], "saved");
        assert_eq!(row["body"], "text");
        assert_eq!(row["authorName"], "Writer");
        assert_eq!(row["refreshPending"], true);
        let refreshed = published_salon(
            &receipt,
            &input,
            &user,
            Ok(json!({
                "postRef":"saved","categoryLabel":"server","bodyMarkdown":"saved text"
            })),
        );
        assert_eq!(refreshed["categoryLabel"], "server");
        assert_eq!(refreshed["body"], "saved text");
    }

    #[test]
    fn bubble_preserves_revision_and_recognizes_withdrawn_placeholders() {
        for (revision, note, withdrawn) in [
            (1, "正常批注", false),
            (2, "正常批注", true),
            (1, "[批注已撤回]", true),
        ] {
            let row = bubble(&json!({"revision":revision,"noteText":note}), "b", 0);
            assert_eq!(row["revision"], revision);
            assert_eq!(row["isWithdrawnPlaceholder"], withdrawn);
            assert!(row.get("is_withdrawn_placeholder").is_none());
        }
        let legacy = bubble(&json!({"noteText":"[批注已撤回]"}), "b", 0);
        assert_eq!(legacy["isWithdrawnPlaceholder"], true);
        assert!(legacy.get("revision").is_none());
    }

    #[test]
    fn bubble_anchor_uses_utf16_and_preserves_chapter_notes() -> Result<()> {
        let mut input = json!({"paragraphIndex":1,"quoteText":"𠮷字","quotePrefix":"甲",
            "quoteSuffix":"乙","charOffsetStart":5,"charOffsetEnd":8,"visibility":"private_self"});
        let row = bubble_input(&input, "book", 2)?;
        assert_eq!(row["targetRef"], "book:3");
        assert_eq!(row["charOffsetEnd"], 8);
        assert_eq!(row["quotePrefix"], "甲");
        assert_eq!(bubble(&row, "b", 2)["quoteSuffix"], "乙");
        input["paragraphIndex"] = json!(-1);
        let chapter = bubble_input(&input, "book", 2)?;
        assert_eq!(chapter["quoteExact"], "");
        assert_eq!(chapter["quotePrefix"], "");
        assert_eq!(chapter["charOffsetStart"], 0);
        assert_eq!(chapter["charOffsetEnd"], 0);
        assert_eq!(chapter["visibility"], "private_self");
        Ok(())
    }

    #[test]
    fn public_images_and_share_units_are_projected_once() -> Result<()> {
        assert_eq!(
            share_progress(&json!({"progressPercent":37.5}), 19)?,
            Some(0.375)
        );
        assert_eq!(share_progress(&json!({"progressPercent":20}), 3)?, None);
        assert!(share_progress(&json!({"progressPercent":101}), 19).is_err());
        let entry = feed(
            &json!({"kind":"excerpt","authorAvatarUrl":"/api/a","bookCoverUrl":"/api/b","excerpt":{"book":{"progress":0.375}}}),
        );
        assert_eq!(entry["progressPercent"], 37.5);
        assert_eq!(entry["authorAvatarUrl"], "https://powlshaw.com/api/a");
        assert_eq!(entry["bookCoverUrl"], "https://powlshaw.com/api/b");
        assert!(public_image(&json!("//outside.invalid")).is_null());
        let row = bubble(
            &json!({"isMine":true,"viewerLiked":true,"likeCount":5,"authorAvatarUrl":"/api/a"}),
            "b",
            0,
        );
        assert_eq!(row["isMine"], true);
        assert_eq!(row["likeCount"], 5);
        assert_eq!(row["viewerLiked"], true);
        assert_eq!(row["authorAvatarUrl"], entry["authorAvatarUrl"]);
        Ok(())
    }

    #[test]
    fn offline_cover_ratio_and_both_files_follow_revocation() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut p = Partition::open(root.path(), "acct:user")?;
        let tx = p.db.transaction()?;
        tx.execute("INSERT INTO local_books(id,stable_identity,source_kind,title,format,created_at,enrolled) VALUES('b','reading:b','reading_book','B','COREADING',1,1)",[])?;
        let mut variants = Vec::new();
        for width in [240u32, 480] {
            let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
            bytes.extend(width.to_be_bytes());
            bytes.extend((width / 2).to_be_bytes());
            bytes.resize(33, 0);
            let variant = CoverVariant::from_png(&p.dir.join("covers"), "test-", width, &bytes)?;
            variant.save(&tx, "b")?;
            variants.push(variant.path.keep()?);
        }
        tx.commit()?;
        let shelf = p.books()?;
        assert_eq!(json!(&shelf[0])["coverAspectRatio"], 2.0);
        assert_eq!(lobby_cover_ratio(&json!({}), shelf.first()), Some(2.0));
        assert_eq!(
            lobby_cover_ratio(&json!({"coverAspectRatio":1.2}), shelf.first()),
            Some(1.2)
        );
        assert_eq!(lobby_cover_ratio(&json!({}), None), None);
        assert!(shelf[0].cover_url.is_some());
        assert!(variants.iter().all(|file| file.exists()));
        p.purge_taken_down_book("b")?;
        assert!(p.books()?.is_empty());
        assert!(variants.iter().all(|file| !file.exists()));
        Ok(())
    }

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
    fn feed_targets_preserve_kind_and_server_state() {
        for kind in ["bubble", "list", "excerpt"] {
            let v = feed(
                &json!({"entityRef":"id:1","kind":kind,"likeCount":3,"viewerLiked":true,"replyCount":1,"replies":[{"body":"reply"}]}),
            );
            assert_eq!(entry_target(v["id"].as_str().unwrap()), (kind, "id:1"));
            assert_eq!(v["likeCount"], 3);
            assert_eq!(v["viewerLiked"], true);
            assert_eq!(v["replies"][0]["body"], "reply");
        }
    }
    #[test]
    fn salon_labels_follow_kind() {
        for (kind, label) in [
            ("folio", "\u{5408}\u{96C6}"),
            ("note", "\u{968F}\u{7B14}"),
            ("thread", "\u{8BA8}\u{8BBA}"),
            ("other", ""),
        ] {
            assert_eq!(salon(&json!({"kind":kind}))["categoryLabel"], label);
        }
    }
    #[test]
    fn editorial_html_keeps_safe_rich_reader_markup() {
        let html = sanitize_editorial_html(
            r#"<h2>Heading</h2><ruby>字<rt>zi</rt><rp>(zi)</rp></ruby><span class="ps-block-heimu" data-heimu="true">hidden</span><a href="https://powlshaw.com/works/a">link</a><img src="https://powlshaw.com/media/a.png">"#,
        );
        assert!(html.contains("<h2>Heading</h2>"));
        assert!(html.contains("<ruby>"));
        assert!(html.contains("<rt>zi</rt>"));
        assert!(html.contains("ps-block-heimu"));
        assert!(html.contains("data-heimu=\"true\""));
        assert!(html.contains("https://powlshaw.com/works/a"));
        assert!(html.contains("https://powlshaw.com/media/a.png"));
    }
}

#[test]
fn co_reading_media_uses_ref_not_occurrence_order() -> Result<()> {
    let html = co_reading_html(
        &json!({"mediaRefs":["a","b c"],"sanitizedHtml":r#"<p>A<img src="/api/mobile/reading/media?bookSlug=x&amp;mediaRef=b%20c">B<img src="/api/mobile/reading/media?bookSlug=x&amp;mediaRef=b%20c"></p>"#}),
    )?;
    assert_eq!(
        ps_reader_host::illustrated_lines(&html),
        [
            ("A".into(), None),
            ("".into(), Some(1)),
            ("B".into(), None),
            ("".into(), Some(1))
        ]
    );
    Ok(())
}
