use crate::{State, commands::*, reader};
use anyhow::{Context, Result, ensure};
use ps_api_client::{ApiClient, Grant, Revision};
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
    error.downcast_ref::<ApiError>().is_some_and(|e| {
        matches!(
            e.0.as_str(),
            "unauthorized" | "forbidden" | "session_revoked" | "session_expired"
        )
    })
}

fn session_transient(error: &anyhow::Error) -> bool {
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
    json!({"deviceLabel":format!("破晓 {}",std::env::consts::OS),"devicePlatform":std::env::consts::OS,"appVersion":env!("CARGO_PKG_VERSION")})
}

fn client(bearer: Option<String>) -> Result<ApiClient> {
    ApiClient::with_client_version(bearer, env!("CARGO_PKG_VERSION"))
}

fn session_profile(api: &ApiClient) -> Result<V> {
    let reply = api
        .request("GET", "/api/mobile/profile/get")?
        .header("X-PowlShaw-Client-Api", "v3")
        .send()?;
    session_response(reply)
}

fn session_response(reply: reqwest::blocking::Response) -> Result<V> {
    // A gateway may return an empty or non-JSON error page.
    match reply.status().as_u16() {
        401 | 403 => Err(ApiError("unauthorized".into()).into()),
        // A conflicting body on a throttled profile/renewal must never revoke the session.
        429 => match response(reply) {
            Err(error) if session_transient(&error) => Err(error),
            _ => Err(ApiError("rate_limited".into()).into()),
        },
        408 | 500..=599 => Err(ApiError("unavailable".into()).into()),
        _ => response(reply.error_for_status()?),
    }
}

pub(crate) fn response(mut r: reqwest::blocking::Response) -> Result<V> {
    let mut buf = vec![];
    r.by_ref()
        .take((32 << 20) + 1)
        .read_to_end(&mut buf)
        .map_err(|err| {
            let timed_out = err.kind() == std::io::ErrorKind::TimedOut
                || err
                    .get_ref()
                    .and_then(|source| source.downcast_ref::<reqwest::Error>())
                    .is_some_and(reqwest::Error::is_timeout);
            let code = if timed_out {
                "timeout"
            } else {
                "network_error"
            };
            ApiError(code.into())
        })?;
    ensure!(buf.len() <= 32 << 20);
    let retry_after = r
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok());
    response_data(r.status(), &buf, retry_after)
}

fn response_data(status: reqwest::StatusCode, buf: &[u8], retry_after: Option<&str>) -> Result<V> {
    let mut v = serde_json::from_slice::<V>(buf)
        .ok()
        .filter(|value| value["version"] == "v3")
        .unwrap_or(V::Null);
    if status.is_success() && v["ok"] == true {
        return Ok(v["data"].take());
    }
    if let Some(code) = v["error"]["code"].as_str().filter(|s| {
        !s.is_empty() && s.len() < 64 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
    }) {
        if code == "rate_limited"
            && let Some(sec) = v["error"]["retryAfterSec"].as_u64()
        {
            return Err(ApiError(format!("rate_limited:{sec}")).into());
        }
        return Err(ApiError(code.into()).into());
    }
    // Gateways can send an empty body or an HTML page. Only accept delay-seconds.
    let code = match status.as_u16() {
        408 => "timeout",
        429 => {
            if let Some(sec) = retry_after
                .map(str::trim)
                .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
                .and_then(|s| s.parse::<u64>().ok())
            {
                return Err(ApiError(format!("rate_limited:{sec}")).into());
            }
            "rate_limited"
        }
        500..=599 => "internal_error",
        _ => "request_failed",
    };
    Err(ApiError(code.into()).into())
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
    let mut parts = value.split('.').map(|part| part.parse::<u64>().ok());
    Some([parts.next()??, parts.next()??, parts.next()??])
}

fn app_update(api: &ApiClient, fresh: bool) -> Result<V> {
    let mut request = api
        .request("GET", "/api/app/version")?
        .query(&[("platform", app_platform())]);
    if fresh {
        request = request.query(&[("fresh", "1")]);
    }
    let payload: V = request.send()?.error_for_status()?.json()?;
    let current = env!("CARGO_PKG_VERSION").to_owned();
    let latest = payload["latestVersion"].as_str().unwrap_or(&current);
    let has_update = semver_tuple(latest)
        .zip(semver_tuple(&current))
        .is_some_and(|(a, b)| a > b);
    let candidate = match app_platform() {
        "android" => payload["androidApkUrl"]
            .as_str()
            .or(payload["directAndroidApkUrl"].as_str()),
        "ios" => payload["iosIpaUrl"]
            .as_str()
            .or(payload["directIosIpaUrl"].as_str()),
        _ => None,
    };
    let download_url = candidate.map(|url| {
        if url.starts_with('/') {
            format!("https://powlshaw.com{url}")
        } else {
            url.to_owned()
        }
    });
    Ok(json!({
        "currentVersion": current,
        "latestVersion": latest,
        "hasUpdate": has_update,
        "tagName": payload["tagName"],
        "title": payload["title"],
        "notesSummary": payload["notesSummary"],
        "publishedAt": payload["publishedAt"],
        "downloadUrl": download_url,
        "releaseUrl": payload["releaseUrl"]
    }))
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
        ensure!(path == "reading/book" || args["operationId"].is_string());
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
        !gate.denied(id) && !gate.denied(reference),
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
        if self.retry_epoch.is_some_and(|prior| prior >= epoch) {
            return false;
        }
        self.retry_epoch = Some(epoch);
        true
    }

    pub(crate) fn denied(&self, id: &str) -> bool {
        self.blocked.contains_key(id)
            || self
                .blocked
                .values()
                .any(|b| b.alias.0 == id || b.alias.1.as_deref() == Some(id))
    }

    fn accepts(&self, key: &str, revision: u64, live: bool) -> bool {
        self.revisions.get(key).is_none_or(|&prior| {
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
                let part = Partition::open(&dir, &scope)?;
                match job {
                    Cleanup::Sweep => part.finish_cleanup()?,
                    Cleanup::Purge(key) => {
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
    owner.lock().unwrap().cleanup = Some(tx);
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
    for (key, block) in &gate.blocked {
        ids.insert(key.clone(), block.alias.clone());
    }
    let refs = ids
        .keys()
        .filter(|key| {
            !key.starts_with("reading:")
                && key.trim() == *key
                && (1..=256).contains(&key.chars().count())
        })
        .map(|key| Revision {
            book_ref: key.clone(),
            revision: gate
                .revisions
                .get(key)
                .copied()
                .or_else(|| versions.get(key).copied())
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
    pub(crate) fn api(&self) -> Result<ApiClient> {
        let bearer = match self.scope() {
            Some(s) => self
                .vault
                .get(&format!("device_token_{s}"))
                .context("vault_error")?,
            None => None,
        };
        client(bearer)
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
            self.verified = false;
            return Ok(());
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
    pub fn refresh_subscription(&mut self, app: &AppHandle) {
        if self.reconcile(app).is_err() {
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
    // State.client serializes foreground callbacks and auth_get_session. Re-read
    // expiry inside that critical section and debounce a failed renewal as well.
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
                set(p, "device_expires_at", &json!(text(&grant, "expiresAt")?))?;
            }
            Err(e) if session_denied(&e) => {
                self.end_session(app)?;
            }
            // No token or offline state is removed on timeout, 5xx or a malformed response.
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

    fn persist_denial(
        &self,
        p: &Partition,
        key: &str,
        slug: Option<&str>,
        revision: u64,
    ) -> Result<()> {
        let eligible = {
            let mut gate = self.reconciler.lock().unwrap();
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
        state: &ps_api_client::BookState,
    ) -> Result<()> {
        let p = self.account.as_ref().context("account")?;
        let key = state.book_ref.as_str();
        let revision = state.revision;
        let taken_down = state.status == "taken_down";
        {
            let mut gate = self.reconciler.lock().unwrap();
            if !gate.accepts(key, revision, !taken_down) {
                anyhow::bail!("stale book status");
            }
            if !state.can_read {
                let duplicate = gate.revisions.get(key) == Some(&revision)
                    && gate
                        .blocked
                        .get(key)
                        .is_some_and(|block| block.taken_down == taken_down);
                if !duplicate {
                    self.host.revoke_book_immediately(key);
                    gate.block(ids, key, revision, taken_down)?;
                    invalidate(app, ids, key, &state.status);
                }
                if taken_down {
                    return Ok(());
                }
            }
            ensure!(!gate.purging.contains(key), "book purge pending");
        }
        if !state.can_read {
            self.persist_denial(
                p,
                key,
                ids.get(key).and_then(|(_, slug)| slug.as_deref()),
                revision,
            )?;
        }
        let mut gate = self.reconciler.lock().unwrap();
        if !gate.accepts(key, revision, true) || gate.purging.contains(key) {
            anyhow::bail!("book status changed");
        }
        let tx = p.db.unchecked_transaction()?;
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
        tx.commit()?;
        gate.revisions.insert(key.to_owned(), revision);
        if state.can_read {
            gate.denial_retry.remove(key);
            gate.restore_hints.remove(key);
            let restored = gate.blocked.remove(key).is_some() || was_denied;
            self.host.authorize_after_reconciliation(key);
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
        let api = self.api()?;
        let (ids, refs) = status_refs(p, &self.reconciler)?;
        let ids = Arc::new(ids);
        let mut grants = Vec::new();
        let mut pending = Ok(());
        // A missing legacy id makes the endpoint reject the entire request.
        // Bisect just input/not-found failures, never fan out a network outage.
        let mut batches: Vec<_> = refs.chunks(100).collect();
        while let Some(batch) = batches.pop() {
            let status = match api.status(batch) {
                Ok(status) => status,
                Err(error)
                    if error
                        .downcast_ref::<reqwest::Error>()
                        .and_then(reqwest::Error::status)
                        .is_some_and(|s| matches!(s.as_u16(), 400 | 404 | 422)) =>
                {
                    if batch.len() > 1 {
                        let (a, b) = batch.split_at(batch.len() / 2);
                        batches.extend([a, b]);
                    } else {
                        let key = &batch[0].book_ref;
                        let revision = batch[0].revision;
                        let mut gate = self.reconciler.lock().unwrap();
                        let first = !gate.blocked.contains_key(key);
                        let retry = gate.denial_retry(key, revision);
                        if first {
                            self.host.revoke_book_immediately(key);
                            gate.block(&ids, key, revision, false)?;
                            invalidate(app, &ids, key, "access_denied");
                        }
                        drop(gate);
                        if first || retry {
                            pending = pending.and(self.persist_denial(p, key, None, revision));
                        }
                    }
                    continue;
                }
                Err(e) => return Err(e),
            };
            for state in status.books {
                pending = pending.and(self.apply_status(app, &ids, &state));
            }
            grants.push(status.subscription);
        }
        self.epoch.fetch_add(1, SeqCst);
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
                let mut socket = connect_subscription(grant)?;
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
                    if gate
                        .revisions
                        .get(key)
                        .is_some_and(|&prior| prior >= event.revision)
                    {
                        continue;
                    }
                    host.revoke_book_immediately(key);
                    let withdrawn = event.status == ps_api_client::EventStatus::TakenDown;
                    gate.block(&ids, key, event.revision, withdrawn)?;
                    if withdrawn {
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
                        std::thread::spawn(move || {
                            if let Ok(mut client) = app.state::<State>().client.lock()
                                && let Some(c) = client.as_mut()
                                && Arc::ptr_eq(&c.reconciler, &account_gate)
                            {
                                let pending = c
                                    .reconciler
                                    .lock()
                                    .unwrap()
                                    .restore_pending(&restore_key, restore_revision);
                                if pending {
                                    c.refresh_subscription(&app);
                                }
                            }
                        });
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

fn connect_subscription(grant: Grant) -> Result<Subscription> {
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

fn retry(app: &AppHandle, active: &std::sync::atomic::AtomicU64, epoch: u64) {
    let mut delay = 1;
    while active.load(SeqCst) == epoch {
        std::thread::sleep(std::time::Duration::from_secs(delay));
        if let Ok(mut g) = app.state::<State>().client.lock()
            && active.load(SeqCst) == epoch
            && let Some(c) = g.as_mut()
        {
            let _ = c.reconcile(app);
        }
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
fn profile_update(c: &Client, api: &ApiClient, patch: &V, submission: uuid::Uuid) -> Result<V> {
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
    c.profile(&p)
}
struct CoverVariant {
    width: u32,
    height: u32,
    path: tempfile::TempPath,
    digest: String,
    len: usize,
}

impl CoverVariant {
    fn from_png(dir: &std::path::Path, width: u32, bytes: &[u8]) -> Result<Self> {
        use std::io::Write;
        ensure!(
            bytes.len() >= 33
                && bytes.len() <= 8 << 20
                && bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        );
        ensure!(u32::from_be_bytes(bytes[16..20].try_into()?) == width);
        let height = u32::from_be_bytes(bytes[20..24].try_into()?);
        ensure!((1..=8192).contains(&height));
        let mut file = tempfile::Builder::new().suffix(".png").tempfile_in(dir)?;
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
    dir: &std::path::Path,
    slug: &str,
    media: &str,
) -> Result<Vec<CoverVariant>> {
    let mut variants = Vec::new();
    for width in [240u32, 480] {
        let response = api
            .request("GET", "/api/mobile/reading/media")?
            .query(&[
                ("bookSlug", slug),
                ("mediaRef", media),
                ("kind", "thumbnail"),
                ("width", &width.to_string()),
            ])
            .send()?;
        // Older servers reject thumbnail parameters. Keep the downloaded illustration as a fallback.
        if response.status() == reqwest::StatusCode::BAD_REQUEST {
            return Ok(Vec::new());
        }
        let mut bytes = Vec::new();
        response
            .error_for_status()?
            .take((8 << 20) + 1)
            .read_to_end(&mut bytes)?;
        variants.push(CoverVariant::from_png(dir, width, &bytes)?);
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
        cover = cover.or_else(|| manifest["coverMediaRef"].as_str().map(str::to_owned));
        for item in manifest["items"].as_array().context("manifest")? {
            let ch = request(
                api,
                "POST",
                "reading/book",
                json!({"kind":"chapter","bookSlug":slug,"chapterIndex":item["chapterIndex"],"contentRevision":revision}),
            )?;
            ensure!(ch["bookRef"] == reference && ch["contentRevision"] == revision);
            cover = cover.or_else(|| ch["coverMediaRef"].as_str().map(str::to_owned));
            let html = co_reading_html(&ch)?;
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
        download_covers(api, &dir, slug, &media)?
    } else {
        Vec::new()
    };
    // Authorize after every body and derivative has arrived, before switching the local revision.
    let status = api.status(&[Revision {
        book_ref: reference.into(),
        revision,
    }])?;
    let live = status.books.first().context("book status")?;
    let ids = Arc::new(BookIds::from([(
        reference.to_owned(),
        (reference.to_owned(), Some(slug.to_owned())),
    )]));
    if let Err(error) = c.apply_status(app, &ids, live) {
        c.schedule_retry(app);
        return Err(error);
    }
    ensure!(live.can_read, "book unavailable");
    ensure!(live.book_ref == reference && live.revision == revision && live.enrolled == Some(true));
    c.close_book(reference);
    let p = c.account.as_mut().context("account")?;
    ps_db::normalize_legacy_reading_refs(&p.db)?;
    let tx = p.db.transaction()?;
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
    {
        // The generated installed_revision changes atomically with the spine.
        let mut gate = c.reconciler.lock().unwrap();
        ensure!(
            gate.accepts(reference, revision, true)
                && !gate.denied(reference)
                && !gate.purging.contains(reference),
            "book status changed"
        );
        tx.commit()?;
        gate.revisions.insert(reference.into(), revision);
        c.host.authorize_after_reconciliation(reference);
    }
    // local_books is the durable startup queue. Use the grant immediately,
    // before any fallible file cleanup or the second authenticated status read.
    c.subscribe(app, status.subscription, ids);
    let mut retained = Ok(());
    for path in variants
        .into_iter()
        .map(|v| v.path)
        .chain(images.into_iter().map(|image| image.4))
    {
        retained = retained.and(path.keep().map(|_| ()));
    }
    queue_cleanup_sweep(&c.reconciler);
    c.refresh_subscription(app);
    retained?;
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
    json!({"id": v["postRef"], "kind": v["kind"], "title": v["title"].as_str().unwrap_or(""), "summary": summary, "body": body, "sanitizedHtml": v["sanitizedHtml"], "authorName": v["author"], "authorAvatarUrl": public_image(&v["authorAvatarUrl"]), "categoryLabel": category, "prefixTag": v["prefixTag"], "folioType": v["folioType"], "workSlug": v["workSlug"], "quoteText": v["quoteText"], "sourceWork": v["sourceWork"], "linkedWorks": v["linkedWorks"], "visibility": v["visibility"], "isPublic": v["isPublic"], "sourceWorkPublic": v["sourceWorkPublic"].as_bool().or_else(|| v["sourceWork"]["isPublic"].as_bool()), "publishedMonth": v["publishedMonth"], "likeCount": v["likeCount"].as_u64().unwrap_or(0), "viewerLiked": v["viewerLiked"].as_bool().unwrap_or(false), "replyCount": v["replyCount"].as_u64().unwrap_or(replies.len() as u64), "pinned": v["pinned"].as_bool().unwrap_or(false), "createdAt": v["createdAt"], "replies": replies, "repliesNextCursor": v["replies"]["nextCursor"]})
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

fn feed(v: &V) -> V {
    let e = &v["excerpt"];
    let l = &v["list"];
    let entry_id = format!(
        "{}:{}",
        v["kind"].as_str().unwrap_or("excerpt"),
        v["entityRef"].as_str().unwrap_or_default()
    );
    let mut item = json!({"id":entry_id,"authorName":v["author"],"authorAvatarUrl":public_image(&v["authorAvatarUrl"]),"bookCoverUrl":public_image(&v["bookCoverUrl"]),"createdAt":v["createdAt"],"likeCount":v["likeCount"].as_u64().unwrap_or(0),"viewerLiked":v["viewerLiked"].as_bool().unwrap_or(false),"replyCount":v["replyCount"].as_u64().unwrap_or(0),"replies":v["replies"].as_array().cloned().unwrap_or_default()});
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
    if name == "auth_get_session" {
        let _ = c.retry_logouts();
        c.renew_foreground(app)?;
        let Some(scope) = c.scope() else {
            return Ok(V::Null);
        };
        let Some(bearer) = c
            .vault
            .get(&format!("device_token_{scope}"))
            .context("vault_error")?
            .filter(|s| !s.is_empty())
        else {
            c.end_session(app)?;
            return Ok(V::Null);
        };
        return match session_profile(&client(Some(bearer))?) {
            Ok(profile) => c.profile(&profile),
            Err(e) if session_denied(&e) => {
                c.end_session(app)?;
                Ok(V::Null)
            }
            Err(e) if session_transient(&e) => {
                let saved = get(c.account.as_ref().context("account")?, "session", V::Null)?;
                Ok(
                    if saved["authenticated"] == true && saved["accountScope"] == scope {
                        saved
                    } else {
                        V::Null
                    },
                )
            }
            Err(e) => Err(e),
        };
    }
    if name == "reading_list_lobby" {
        // Also runs on a foreground network reconnect with no focus transition.
        c.refresh_subscription(app);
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
    let mut result = vec![];
    let mut feed_book_refs: Vec<Option<String>> = Vec::new();
    match name {
        "app_check_update" => return app_update(&api, a["fresh"].as_bool().unwrap_or(false)),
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
            let profile = match session_profile(&client(Some(token.to_owned()))?) {
                Ok(profile) => profile,
                Err(e) if session_transient(&e) => {
                    json!({"nickname":username, "username":username})
                }
                Err(e) => {
                    if session_denied(&e) && c.scope() == Some(scope) {
                        c.end_session(app)?;
                    }
                    return Err(e);
                }
            };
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
            c.refresh_subscription(app);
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
        "profile_update" => return profile_update(c, &api, &a["patch"], submission),
        "reading_list_lobby" => {
            let cached = uid.map(|p| p.books()).transpose()?.unwrap_or_default();
            for b in items("reading/lobby", json!({}))? {
                let key = text(&b, "bookRef")?;
                set(&c.personal, &format!("slug:{key}"), &b["bookSlug"])?;
                let local = cached
                    .iter()
                    .find(|v| v.co_reading_book_id.as_deref() == Some(key) || v.id == key);
                result.push(json!({"id":key,"slug":b["bookSlug"],"editionNo":b["editionNo"],"title":b["title"],"author":b["author"],"description":b["description"],"coverUrl":public_image(&b["coverUrl"]),"coverAspectRatio":lobby_cover_ratio(&b, local),"status":if b["status"]=="concluded"{"concluded"}else{"active"},"enrolled":b["enrolled"],"enrolledCount":b["enrolledCount"],"bubbleCount":b["bubbleCount"],"essayCount":b["essayCount"],"totalChapters":b["chapterCount"],"viewerCompletedChapters":local.map_or(0,|v|v.completed_chapter_keys.len()),"viewerCurrentChapter":local.map_or(0,|v|v.current_chapter_index),"offlineCached":local.is_some_and(|v|v.offline_ready)}))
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
            let kind = match a["filter"].as_str() {
                Some("coreading") => json!("bubble"),
                Some("excerpt" | "list") => a["filter"].clone(),
                _ => V::Null,
            };
            for row in items("circle/feed", json!({"kind":kind}))? {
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
            for b in items("powlshaw/bulletins", json!({}))? {
                result.push(json!({"id":b["bulletinRef"],"title":b["title"],"summary":text(&b,"bodyMarkdown")?.chars().take(90).collect::<String>(),"body":b["bodyMarkdown"],"pinned":b["pinned"],"publishedAt":b["publishedAt"]}))
            }
        }
        "powlshaw_list_salon" => {
            for b in items(
                "powlshaw/salon/list",
                json!({"kind":a["kind"],"month":a["month"]}),
            )? {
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
            if name.ends_with("editions") {
                let first = fetch("powlshaw/library/catalog", json!({"limit":1}))?;
                if first["editions"].is_array() {
                    return Ok(first["editions"].clone());
                }
            }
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
        return Ok(V::Array(result));
    }
    if book_content && let Some(p) = uid {
        c.ensure_readable(p, book)?;
    }
    Ok(V::Array(result))
}

#[cfg(test)]
mod mapping_tests {
    use super::*;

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
        ] {
            for (header, expected) in [
                (None, "rate_limited"),
                (Some(" 42 "), "rate_limited:42"),
                (Some("0"), "rate_limited:0"),
                (Some("0007"), "rate_limited:7"),
                (
                    Some("18446744073709551615"),
                    "rate_limited:18446744073709551615",
                ),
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
        for (code, expected) in [
            ("rate_limited", "rate_limited:7"),
            ("invalid_input", "invalid_input"),
        ] {
            let body = json!({"version":"v3","ok":false,"error":{"code":code,"retryAfterSec":7}});
            let error = response_data(status, body.to_string().as_bytes(), Some("42")).unwrap_err();
            assert_eq!(error.to_string(), expected);
        }
        Ok(())
    }

    #[test]
    fn session_denial_requires_an_auth_status_even_with_a_conflicting_429_body() -> Result<()> {
        for status in [401, 403, 429] {
            let reply = tauri::http::Response::builder()
                .status(status)
                .body(r#"{"version":"v3","ok":false,"error":{"code":"unauthorized"}}"#)?;
            let error = session_response(reply.into()).unwrap_err();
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
            let variant = CoverVariant::from_png(&p.dir.join("covers"), width, &bytes)?;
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
