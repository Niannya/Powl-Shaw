use crate::{commands::*, native, reader};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ps_api_client::ApiClient;
use ps_keystore::KeyStore;
use ps_sync_byos::{
    Cloud, CloudBackend, CloudObjectMissing, Credentials, DestinationKind, GoogleDriveRemote,
    Journal, MAX_BACKUP_EXPANDED, MAX_BACKUP_INPUT, MAX_BACKUP_RATIO, MAX_SEGMENT, Remote, Segment,
};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value as V, json};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

const PKCE_KEY: &str = "byos_gdrive_pkce";
const CONFIG_KEY: &str = "byos_config";
const AUTH_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ByosGdriveAuthStart {
    started: bool,
    nonce: String,
    expires_at_ms: i64,
}

fn invalid_state() -> crate::remote::ApiError {
    crate::remote::ApiError("gdrive_invalid_state".into())
}

struct Attempt {
    nonce: String,
    expires_at_ms: i64,
    callback: Option<String>,
}

// The verifier is single-use, but its nonce must remain cancellable while the
// exchange is in flight. Never hold this lock across a network operation.
#[derive(Default)]
pub(crate) struct DriveAuth {
    generation: AtomicU64,
    attempt: Mutex<Option<Attempt>>,
}

impl DriveAuth {
    fn attempt(&self) -> Result<std::sync::MutexGuard<'_, Option<Attempt>>> {
        self.attempt.lock().map_err(|_| invalid_state().into())
    }

    pub(crate) fn before_lock(&self, name: &str, args: &V) -> Result<Option<u64>> {
        let nonce = match name {
            "byos_gdrive_start_auth" | "byos_configure" | "byos_disconnect" => None,
            "byos_gdrive_cancel_auth" => Some(nonempty(args, "nonce").ok_or_else(invalid_state)?),
            _ => return Ok(None),
        };
        self.invalidate(nonce)
    }

    fn invalidate(&self, nonce: Option<&str>) -> Result<Option<u64>> {
        let mut attempt = self.attempt()?;
        if nonce.is_some_and(|n| !attempt.as_ref().is_some_and(|a| a.nonce == n)) {
            return Ok(None);
        }
        *attempt = None;
        Ok(Some(self.generation.fetch_add(1, Ordering::AcqRel) + 1))
    }

    pub(crate) fn check(&self, generation: u64) -> Result<()> {
        ensure!(
            self.generation.load(Ordering::Acquire) == generation,
            invalid_state()
        );
        Ok(())
    }

    fn begin(&self, generation: u64, nonce: &str, expires_at_ms: i64) -> Result<()> {
        let mut attempt = self.attempt()?;
        self.check(generation)?;
        *attempt = Some(Attempt {
            nonce: nonce.to_owned(),
            expires_at_ms,
            callback: None,
        });
        Ok(())
    }

    fn resume(&self, nonce: &str, expires_at_ms: i64) -> Result<bool> {
        let mut attempt = self.attempt()?;
        if self.generation.load(Ordering::Acquire) == 0 && attempt.is_none() {
            *attempt = Some(Attempt {
                nonce: nonce.to_owned(),
                expires_at_ms,
                callback: None,
            });
            return Ok(true);
        }
        ensure!(
            attempt
                .as_ref()
                .is_some_and(|a| a.nonce == nonce && a.expires_at_ms == expires_at_ms),
            invalid_state()
        );
        Ok(false)
    }

    fn exchange(
        &self,
        nonce: &str,
        expires_at_ms: i64,
        consume: impl FnOnce() -> Result<bool>,
    ) -> Result<u64> {
        let mut attempt = self.attempt()?;
        // Do not publish a cold attempt until the conditional delete wins.
        ensure!(
            match attempt.as_ref() {
                Some(active) => active.nonce == nonce && active.expires_at_ms == expires_at_ms,
                None => self.generation.load(Ordering::Acquire) == 0,
            },
            invalid_state()
        );
        ensure!(consume()?, invalid_state());
        *attempt = Some(Attempt {
            nonce: nonce.to_owned(),
            expires_at_ms,
            callback: None,
        });
        // Retire the listener as soon as the verifier is consumed, while the
        // same nonce can still cancel the exchange.
        Ok(self.generation.fetch_add(1, Ordering::AcqRel) + 1)
    }

    fn commit(&self, generation: u64, persist: impl FnOnce() -> Result<()>) -> Result<()> {
        let mut attempt = self.attempt()?;
        self.check(generation)?;
        let active = attempt.take().ok_or_else(invalid_state)?;
        ensure!(now_ms() < active.expires_at_ms, invalid_state());
        persist()
    }

    #[cfg(desktop)]
    fn cache_callback(&self, generation: u64, url: &str) -> Result<()> {
        let mut attempt = self.attempt()?;
        self.check(generation)?;
        attempt.as_mut().ok_or_else(invalid_state)?.callback = Some(url.to_owned());
        Ok(())
    }

    fn take_callback(&self, nonce: &str) -> Result<Option<String>> {
        Ok(self
            .attempt()?
            .as_mut()
            .filter(|a| a.nonce == nonce)
            .and_then(|a| a.callback.take()))
    }

    pub(crate) fn accepts_callback(&self, nonce: &str) -> bool {
        self.attempt().is_ok_and(|attempt| match attempt.as_ref() {
            Some(a) => a.nonce == nonce && now_ms() < a.expires_at_ms,
            None => self.generation.load(Ordering::Acquire) == 0,
        })
    }
}

fn now_ms() -> i64 {
    (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64
}

fn valid_result(value: &str) -> bool {
    (1..=2048).contains(&value.len())
        && !value
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\u{fffd}')
}

pub(crate) fn callback_result(url: &reqwest::Url) -> Result<(String, bool)> {
    ensure!(url.fragment().is_none());
    let query = url.query().context("callback query")?;
    ensure!(query.split('%').skip(1).all(|part| {
        part.as_bytes()
            .get(..2)
            .is_some_and(|hex| hex.iter().all(u8::is_ascii_hexdigit))
    }));
    let mut nonce = None;
    let mut success = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "nonce"
                if nonce.is_none()
                    && (16..=128).contains(&value.len())
                    && value
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c)) =>
            {
                nonce = Some(value.into_owned());
            }
            "code" | "error" if success.is_none() && valid_result(&value) => {
                success = Some(key == "code");
            }
            _ => anyhow::bail!("invalid OAuth callback"),
        }
    }
    Ok((
        nonce.context("missing nonce")?,
        success.context("missing OAuth result")?,
    ))
}

#[cfg(desktop)]
mod callback {
    use super::*;
    use std::{
        io::ErrorKind,
        net::{TcpListener, TcpStream},
        thread,
        time::Instant,
    };
    use tauri::Emitter;

    pub(super) fn parse(line: &str, port: u16, nonce: &str) -> Result<(String, bool)> {
        ensure!(!line.chars().any(char::is_control));
        let mut parts = line.split(' ');
        ensure!(parts.next() == Some("GET"));
        let path = parts.next().context("callback path")?;
        ensure!(matches!(parts.next(), Some("HTTP/1.0" | "HTTP/1.1")) && parts.next().is_none());
        ensure!(path.starts_with("/oauth/gdrive?") && !path.contains('#'));
        let url = format!("http://127.0.0.1:{port}{path}");
        let parsed = reqwest::Url::parse(&url)?;
        let (received, success) = callback_result(&parsed)?;
        ensure!(received == nonce);
        Ok((url, success))
    }

    pub(super) fn read_request(
        stream: &mut impl Read,
        port: u16,
        nonce: &str,
        active: impl Fn() -> bool,
    ) -> Result<(String, bool)> {
        let read_deadline = Instant::now() + Duration::from_secs(2);
        let mut request = [0_u8; 32 << 10];
        let mut used = 0;
        loop {
            ensure!(active() && Instant::now() < read_deadline && used < request.len());
            match stream.read(&mut request[used..]) {
                Ok(0) => anyhow::bail!("incomplete request"),
                Ok(n) => {
                    let start = used.saturating_sub(3);
                    used += n;
                    if request[start..used].windows(4).any(|s| s == b"\r\n\r\n") {
                        break;
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20))
                }
                Err(e) => return Err(e.into()),
            }
        }
        let (first, _) = std::str::from_utf8(&request[..used])?
            .split_once("\r\n")
            .context("request")?;
        parse(first, port, nonce)
    }

    fn respond(mut stream: TcpStream, success: bool) {
        let message = if success {
            "授权完成，请返回 PowlShaw。"
        } else {
            "授权未完成，请返回 PowlShaw。"
        };
        let body = format!(
            r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>PowlShaw · Google Drive 授权</title></head><body><main><h1>{message}</h1></main></body></html>"#
        );
        // A closed browser tab must not lose an already validated callback.
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }

    fn receive(
        app: AppHandle,
        listener: TcpListener,
        nonce: String,
        generation: u64,
        deadline: Instant,
    ) -> Result<()> {
        let state = app.state::<crate::State>();
        let auth = &state.drive_auth;
        let active = || Instant::now() < deadline && auth.check(generation).is_ok();
        let port = listener.local_addr()?.port();
        while active() {
            let mut stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(50));
                    continue;
                }
                Err(e)
                    if matches!(
                        e.kind(),
                        ErrorKind::Interrupted
                            | ErrorKind::ConnectionAborted
                            | ErrorKind::ConnectionReset
                    ) =>
                {
                    continue;
                }
                Err(e) => return Err(e.into()),
            };
            if stream.set_nonblocking(true).is_err() {
                continue;
            }
            // Browsers can preconnect, request a favicon, or close a socket early.
            let Ok((url, success)) = read_request(&mut stream, port, &nonce, active) else {
                continue;
            };
            ensure!(active());
            auth.cache_callback(generation, &url)?;
            respond(stream, success);
            auth.check(generation)?;
            app.emit_to("main", "ps-oauth-callback", json!({"url":url}))?;
            break;
        }
        Ok(())
    }

    pub(super) fn listen(
        app: AppHandle,
        listener: TcpListener,
        nonce: String,
        generation: u64,
        deadline: Instant,
    ) -> Result<()> {
        listener.set_nonblocking(true)?;
        thread::Builder::new()
            .name("gdrive-callback".into())
            .spawn(move || {
                let _ = receive(app, listener, nonce, generation, deadline);
            })?;
        Ok(())
    }
}

// client_settings stores the original PKCE record as JSON. Compare both fields
// in SQLite, including for old records created before option snapshots existed.
fn delete_pending(p: &ps_db::Partition, nonce: &str, created: i64) -> Result<bool> {
    Ok(p.db.execute(
        "DELETE FROM client_settings WHERE key=?1
         AND json_extract(value,'$.nonce')=?2 AND json_extract(value,'$.createdAtMs')=?3",
        params![PKCE_KEY, nonce, created],
    )? == 1)
}

fn clear_pending(p: &ps_db::Partition) -> Result<()> {
    let state = get(p, PKCE_KEY, V::Null)?;
    if let (Some(nonce), Some(created)) = (nonempty(&state, "nonce"), state["createdAtMs"].as_i64())
    {
        // A simultaneous cancel may already have removed this same row.
        if !delete_pending(p, nonce, created)? {
            ensure!(get(p, PKCE_KEY, V::Null)?.is_null(), invalid_state());
        }
    }
    Ok(())
}

fn sync_options(input: &V) -> V {
    json!({"syncBookFiles":input["syncBookFiles"] == true,
        "autoSyncOnLaunch":input["autoSyncOnLaunch"].as_bool().unwrap_or(true)})
}

pub(crate) fn start_auth(c: &Client, app: &AppHandle, generation: u64) -> Result<V> {
    let state = app.state::<crate::State>();
    let auth = &state.drive_auth;
    let options = sync_options(&load_status(&c.personal, &c.vault)?);
    auth.check(generation)?;
    clear_pending(&c.personal)?;
    let verifier = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let nonce = Uuid::new_v4().simple().to_string();
    #[cfg(desktop)]
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    #[cfg(desktop)]
    let return_to = format!(
        "http://127.0.0.1:{}/oauth/gdrive",
        listener.local_addr()?.port()
    );
    #[cfg(mobile)]
    let return_to = "com.powlshaw.app://oauth/gdrive".to_owned();
    let created = now_ms();
    let expires_at_ms = created + AUTH_TIMEOUT.as_millis() as i64;
    #[cfg(desktop)]
    let deadline = std::time::Instant::now() + AUTH_TIMEOUT;
    set(
        &c.personal,
        PKCE_KEY,
        &json!({
            "verifier":verifier, "nonce":nonce, "returnTo":return_to, "createdAtMs":created,
            "options":options
        }),
    )?;
    let started = (|| -> Result<V> {
        auth.begin(generation, &nonce, expires_at_ms)?;
        let reply = c
            .api()?
            .request("GET", "/api/mobile/byos/gdrive/start")?
            .query(&[
                ("mode", "json"),
                ("code_challenge", &challenge),
                ("nonce", &nonce),
                ("return_to", &return_to),
            ])
            .send()?;
        if reply.status().as_u16() == 503 {
            return Err(crate::remote::ApiError("gdrive_not_configured".into()).into());
        }
        let data = crate::remote::response(reply)?;
        let auth_url = text(&data, "authUrl")?;
        ensure!(auth_url.starts_with("https://accounts.google.com/o/oauth2/"));
        auth.check(generation)?;
        ensure!(now_ms() < expires_at_ms, invalid_state());
        #[cfg(desktop)]
        callback::listen(app.clone(), listener, nonce.clone(), generation, deadline)?;
        native::open_external_url(app, auth_url)?;
        auth.check(generation)?;
        Ok(serde_json::to_value(ByosGdriveAuthStart {
            started: true,
            nonce: nonce.clone(),
            expires_at_ms,
        })?)
    })();
    if started.is_err() {
        auth.invalidate(Some(&nonce))?;
        if !delete_pending(&c.personal, &nonce, created)? {
            return Err(invalid_state().into());
        }
    }
    started
}

fn pending_expiry(state: &V, at: i64) -> Option<i64> {
    let created = state["createdAtMs"].as_i64()?;
    let expiry = created.checked_add(AUTH_TIMEOUT.as_millis() as i64)?;
    (created..expiry).contains(&at).then_some(expiry)
}

fn retire_pending(p: &ps_db::Partition, auth: &DriveAuth, nonce: &str, created: i64) -> Result<()> {
    let mut attempt = auth.attempt()?;
    if delete_pending(p, nonce, created)?
        && ((attempt.is_none() && auth.generation.load(Ordering::Acquire) == 0)
            || attempt.as_ref().is_some_and(|a| {
                a.nonce == nonce
                    && created.checked_add(AUTH_TIMEOUT.as_millis() as i64) == Some(a.expires_at_ms)
            }))
    {
        *attempt = None;
        auth.generation.fetch_add(1, Ordering::AcqRel);
    }
    Ok(())
}

fn cancel_auth(p: &ps_db::Partition, auth: &DriveAuth, nonce: &str) -> Result<V> {
    // The pre-lock gate may have observed a cold process with no attempt.
    // Serialize the row check with exchange, including its in-flight window.
    ensure!(!nonce.is_empty(), invalid_state());
    let mut attempt = auth.attempt()?;
    let state = get(p, PKCE_KEY, V::Null)?;
    if !state.is_null() {
        if state["nonce"] != nonce {
            return Ok(V::Null);
        }
        let created = state["createdAtMs"].as_i64().ok_or_else(invalid_state)?;
        if !delete_pending(p, nonce, created)? {
            return Ok(V::Null);
        }
    }
    if attempt.as_ref().is_some_and(|a| a.nonce == nonce)
        || (!state.is_null() && attempt.is_none() && auth.generation.load(Ordering::Acquire) == 0)
    {
        *attempt = None;
        auth.generation.fetch_add(1, Ordering::AcqRel);
    }
    Ok(V::Null)
}

fn take_verifier(
    p: &ps_db::Partition,
    auth: &DriveAuth,
    nonce: &str,
    code: &str,
    at: i64,
) -> Result<(String, u64, V)> {
    let state = get(p, PKCE_KEY, V::Null)?;
    ensure!(
        !nonce.is_empty() && state["nonce"] == nonce && valid_result(code),
        invalid_state()
    );
    let created = state["createdAtMs"].as_i64().ok_or_else(invalid_state)?;
    let Some(expires_at_ms) = pending_expiry(&state, at) else {
        retire_pending(p, auth, nonce, created)?;
        return Err(invalid_state().into());
    };
    let verifier = nonempty(&state, "verifier").ok_or_else(invalid_state)?;
    let options = saved_options(p, &state)?;
    let generation = auth.exchange(nonce, expires_at_ms, || delete_pending(p, nonce, created))?;
    Ok((verifier.to_owned(), generation, options))
}

fn saved_options(p: &ps_db::Partition, state: &V) -> Result<V> {
    Ok(if state["options"].is_object() {
        sync_options(&state["options"])
    } else {
        sync_options(&get(p, "byos", V::Null)?)
    })
}

fn pending_metadata(
    p: &ps_db::Partition,
    auth: &DriveAuth,
    at: i64,
    on_resume: impl FnOnce(&V, &str, i64),
) -> Result<V> {
    let state = get(p, PKCE_KEY, V::Null)?;
    let (Some(nonce), Some(created)) = (nonempty(&state, "nonce"), state["createdAtMs"].as_i64())
    else {
        return Ok(V::Null);
    };
    let Some(expiry) =
        pending_expiry(&state, at).filter(|_| nonempty(&state, "verifier").is_some())
    else {
        retire_pending(p, auth, nonce, created)?;
        return Ok(V::Null);
    };
    match auth.resume(nonce, expiry) {
        Ok(true) => on_resume(&state, nonce, expiry),
        Ok(false) => {}
        Err(_) => return Ok(V::Null),
    }
    let mut metadata = saved_options(p, &state)?;
    metadata["nonce"] = json!(nonce);
    metadata["expiresAtMs"] = json!(expiry);
    Ok(metadata)
}

fn recover_auth(p: &ps_db::Partition, _app: &AppHandle, auth: &DriveAuth) -> Result<V> {
    pending_metadata(p, auth, now_ms(), |_state, _nonce, _expiry| {
        // Restore only the original IPv4 loopback listener, for the remaining
        // lifetime. A queued deep link needs no listener.
        #[cfg(desktop)]
        if let Some(url) = nonempty(_state, "returnTo").and_then(|s| reqwest::Url::parse(s).ok())
            && let Some(port) = url.port()
            && url.as_str() == format!("http://127.0.0.1:{port}/oauth/gdrive")
            && let Ok(listener) = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
            && let Ok(ms) = u64::try_from(_expiry - now_ms())
        {
            let deadline = std::time::Instant::now() + Duration::from_millis(ms.min(300_000));
            let _ = callback::listen(_app.clone(), listener, _nonce.to_owned(), 0, deadline);
        }
    })
}

fn take_pending_callback(p: &ps_db::Partition, app: &AppHandle) -> Result<V> {
    let runtime = app.state::<crate::State>();
    let auth = &runtime.drive_auth;
    let mut metadata = recover_auth(p, app, auth)?;
    let Some(nonce) = nonempty(&metadata, "nonce").filter(|n| auth.accepts_callback(n)) else {
        return Ok(json!({"url": null}));
    };
    let url = match auth.take_callback(nonce)? {
        Some(url) => Some(url),
        None => native::take_pending_oauth(app, Some(nonce))?,
    };
    metadata["url"] = json!(url);
    Ok(metadata)
}

fn drive_token(api: &ApiClient, grant: V) -> Result<V> {
    let reply = api
        .request("POST", "/api/mobile/byos/gdrive/token")?
        .json(&grant)
        .send()?;
    crate::remote::response(reply)
}

fn nonempty<'a>(data: &'a V, key: &str) -> Option<&'a str> {
    data[key].as_str().filter(|s| !s.trim().is_empty())
}

fn update_token(config: &mut V, token: &V, at: i64) -> Result<()> {
    let lifetime = token["expiresIn"]
        .as_i64()
        .filter(|n| *n > 0)
        .and_then(|n| n.checked_mul(1000))
        .context("invalid token lifetime")?;
    config["expiresAtMs"] = json!(at.checked_add(lifetime).context("invalid token expiry")?);
    config["accessToken"] = json!(nonempty(token, "accessToken").context("missing access token")?);
    if let Some(refresh) = nonempty(token, "refreshToken") {
        config["refreshToken"] = json!(refresh);
    }
    ensure!(
        nonempty(config, "refreshToken").is_some(),
        "missing refresh token"
    );
    Ok(())
}

fn finish_auth(c: &mut Client, args: &V, auth: &DriveAuth) -> Result<V> {
    let code = text(args, "code")?;
    let at = now_ms();
    let (verifier, generation, mut options) =
        take_verifier(&c.personal, auth, text(args, "nonce")?, code, at)?;
    for key in ["syncBookFiles", "autoSyncOnLaunch"] {
        if args[key].is_boolean() {
            options[key] = args[key].clone();
        }
    }
    let token = drive_token(
        &c.api()?,
        json!({
            "grantType":"authorization_code", "code":code, "codeVerifier":verifier
        }),
    )?;
    auth.check(generation)?;
    let mut config =
        json!({"provider":"gdrive","endpointUrl":"https://www.googleapis.com/drive/v3"});
    update_token(&mut config, &token, at)?;
    let drive = GoogleDriveRemote::new(text(&config, "accessToken")?.to_owned(), None)?;
    let account = drive.test_connection()?;
    let email = nonempty(&token, "accountEmail")
        .or(account.email.as_deref())
        .filter(|s| !s.trim().is_empty());
    config["accountEmail"] = json!(email);
    config["accountName"] =
        json!(nonempty(&token, "accountName").or(account.display_name.as_deref()));
    if email.is_none() {
        // Never reuse another anonymous Drive's journal checkpoints.
        config["accountId"] = json!(id());
    }
    let status = connected("gdrive", email.unwrap_or("Google Drive"), &options);
    auth.commit(generation, || {
        commit_config(&c.personal, &mut c.vault, Some(config), &status)
    })?;
    Ok(status)
}

fn connected(provider: &str, label: &str, input: &V) -> V {
    let mut status = empty();
    status["connected"] = json!(true);
    status["provider"] = json!(provider);
    status["endpointLabel"] = json!(label);
    status["syncBookFiles"] = json!(input["syncBookFiles"] == true);
    status["autoSyncOnLaunch"] = json!(input["autoSyncOnLaunch"].as_bool().unwrap_or(true));
    status
}

fn empty() -> V {
    json!({"connected":false,"provider":null,"endpointLabel":"","syncBookFiles":false,"autoSyncOnLaunch":true,"lastSyncAt":null,"pendingOps":0,"conflicts":[]})
}

// Status reads run on a different lane. Never recover an intent between its
// SQLite write and the corresponding vault operation in this process.
static CONFIG_LOCK: Mutex<()> = Mutex::new(());
const COMMIT_KEY: &str = "byos_config_commit";

fn config_intent(revision: &str, status: &V) -> V {
    // Only project public fields. In particular, don't journal the input,
    // the vault value, a credential hash or the conflict descriptions.
    json!({"version":1, "revision":revision, "connected":status["connected"],
        "provider":status["provider"], "endpointLabel":status["endpointLabel"],
        "lastSyncAt":status["lastSyncAt"], "options":sync_options(status)})
}

fn settle_config(p: &ps_db::Partition, intent: &V, applied: bool) -> Result<()> {
    let tx = p.db.unchecked_transaction()?;
    ensure!(
        tx.execute(
            "DELETE FROM client_settings WHERE key=? AND value=?",
            params![COMMIT_KEY, intent.to_string()]
        )? == 1,
        "configuration changed"
    );
    if applied {
        let status = if intent["connected"] == true {
            let mut status = connected(
                text(intent, "provider")?,
                text(intent, "endpointLabel")?,
                &intent["options"],
            );
            status["lastSyncAt"] = intent["lastSyncAt"].clone();
            status
        } else {
            empty()
        };
        set(p, "byos", &status)?;
    }
    tx.commit()?;
    Ok(())
}

fn load_status(p: &ps_db::Partition, vault: &impl KeyStore) -> Result<V> {
    let _guard = CONFIG_LOCK
        .lock()
        .map_err(|_| anyhow::anyhow!("configuration locked"))?;
    let intent = get(p, COMMIT_KEY, V::Null)?;
    if !intent.is_null() {
        ensure!(
            intent["version"] == 1
                && intent["connected"].is_boolean()
                && nonempty(&intent, "revision").is_some(),
            "invalid configuration commit"
        );
        let applied = match vault.get(CONFIG_KEY).context("vault_error")? {
            Some(raw) => {
                let config: V = serde_json::from_str(&raw)?;
                intent["connected"] == true
                    && config["byosRevision"] == intent["revision"]
                    && config["provider"] == intent["provider"]
            }
            None => intent["connected"] == false,
        };
        settle_config(p, &intent, applied)?;
    }
    get(p, "byos", empty())
}

fn commit_config(
    p: &ps_db::Partition,
    vault: &mut impl KeyStore,
    config: Option<V>,
    status: &V,
) -> Result<()> {
    let _guard = CONFIG_LOCK
        .lock()
        .map_err(|_| anyhow::anyhow!("configuration locked"))?;
    ensure!(status["connected"] == config.is_some());
    let revision = id();
    let intent = config_intent(&revision, status);
    set(p, COMMIT_KEY, &intent)?;
    if let Some(mut config) = config {
        config["byosRevision"] = json!(revision);
        vault
            .set(CONFIG_KEY, &config.to_string())
            .context("vault_error")?;
    } else {
        vault.remove(CONFIG_KEY).context("vault_error")?;
    }
    settle_config(p, &intent, true)
}

fn journal_status(p: &ps_db::Partition, mut status: V) -> Result<V> {
    let journal = Journal::open(&p.db)?;
    status["conflicts"] = serde_json::to_value(journal.pending_conflicts()?)?;
    status["pendingOps"] = json!(journal.queued()?);
    Ok(status)
}

fn stored_config(vault: &impl KeyStore) -> Result<V> {
    let raw = vault
        .get(CONFIG_KEY)
        .context("vault_error")?
        .context("cloud disconnected")?;
    Ok(serde_json::from_str(&raw)?)
}

fn refresh_drive(app: &AppHandle, destination: &str) -> Result<String> {
    let mut vault = native::vault(app);
    let mut config = stored_config(&vault)?;
    ensure!(config["provider"] == "gdrive" && destination_id(&config)? == destination);
    let refresh_token = nonempty(&config, "refreshToken").context("missing refresh token")?;
    let at = now_ms();
    // The registered exchange route is public. Never attach a site login to a refresh.
    let token = drive_token(
        &ApiClient::with_client_version(None, env!("CARGO_PKG_VERSION"))?,
        json!({
            "grantType":"refresh_token", "refreshToken":refresh_token
        }),
    )?;
    update_token(&mut config, &token, at)?;
    vault
        .set(CONFIG_KEY, &config.to_string())
        .context("vault_error")?;
    Ok(text(&config, "accessToken")?.to_owned())
}

fn cloud(app: &AppHandle, config: &V) -> Result<CloudBackend> {
    let provider = DestinationKind::deserialize(&config["provider"])?;
    if provider == DestinationKind::GoogleDrive {
        let destination = destination_id(config)?;
        let app = app.clone();
        let refresh = move || refresh_drive(&app, &destination);
        let access = match nonempty(config, "accessToken") {
            Some(access) if config["expiresAtMs"].as_i64().unwrap_or(0) > now_ms() + 60_000 => {
                access.to_owned()
            }
            _ => refresh()?,
        };
        // GoogleDriveRemote invokes the callback once on a 401 and retries the same request.
        return Ok(CloudBackend::GoogleDrive(GoogleDriveRemote::new(
            access,
            Some(Box::new(refresh)),
        )?));
    }
    let mut endpoint = text(config, "endpointUrl")?.to_owned();
    let user = config["username"].as_str().unwrap_or("").to_owned();
    let secret = text(config, "secret")?.to_owned();
    let creds = if provider == DestinationKind::S3 {
        if let Some(bucket) = config["bucket"].as_str().filter(|b| !b.is_empty()) {
            ensure!(
                bucket
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
                    && !bucket.contains("..")
            );
            endpoint = format!("{}/{bucket}/", endpoint.trim_end_matches('/'));
        }
        Credentials::S3 {
            access: user,
            secret,
            region: config["region"].as_str().unwrap_or("us-east-1").into(),
        }
    } else {
        Credentials::Basic(user, secret)
    };
    Ok(CloudBackend::WebDavOrS3(Remote::new(&endpoint, creds)?))
}

fn byos_connection_error_message(error_code: &str) -> &'static str {
    match error_code {
        "auth_failed" => "验证失败，请检查账号、应用密码和访问权限",
        "not_found" => "找不到目录或存储桶，请检查地址",
        "timeout" => "连接超时，请稍后重试",
        "tls_error" => "无法验证服务器证书，请检查地址和系统时间",
        _ => "无法连接存储服务，请检查地址和网络",
    }
}

fn destination_id(config: &V) -> Result<String> {
    if DestinationKind::deserialize(&config["provider"])? == DestinationKind::GoogleDrive {
        let account = nonempty(config, "accountEmail")
            .or_else(|| nonempty(config, "accountId"))
            .context("Drive account identity")?;
        let material = format!("gdrive|{}", account.trim().to_ascii_lowercase());
        return Ok(format!("{:x}", Sha256::digest(material.as_bytes())));
    }
    let mut endpoint = reqwest::Url::parse(text(config, "endpointUrl")?)?;
    let _ = endpoint.set_username("");
    let _ = endpoint.set_password(None);
    let material = format!(
        "{}|{}|{}|{}|{}",
        text(config, "provider")?,
        endpoint,
        config["bucket"].as_str().unwrap_or(""),
        config["region"].as_str().unwrap_or(""),
        config["username"].as_str().unwrap_or("")
    );
    Ok(format!("{:x}", Sha256::digest(material.as_bytes())))
}
fn drive_checkpoint_key(account_key: &str, folder_id: &str) -> String {
    let material = format!("gdrive-v2|{account_key}|{folder_id}");
    format!("{:x}", Sha256::digest(material.as_bytes()))
}

fn state_key(destination: &str, name: &str) -> String {
    format!("byos_{name}_{destination}")
}
fn stream_id(device: &str, destination: &str) -> String {
    format!(
        "s{:x}",
        Sha256::digest(format!("{device}:{destination}").as_bytes())
    )
}

// Absence must be established by the transport, never by matching error text.
fn object_if_present(result: Result<Vec<u8>>) -> Result<Option<Vec<u8>>> {
    match result {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.is::<CloudObjectMissing>() => Ok(None),
        Err(error) => Err(error),
    }
}

fn original_available(marker: Result<Vec<u8>>, identity: &str) -> Result<bool> {
    if let Some(bytes) = object_if_present(marker)? {
        ensure!(bytes == identity.as_bytes(), "original identity mismatch");
        return Ok(true);
    }
    Ok(false)
}

#[derive(Default)]
struct Omissions(std::collections::BTreeMap<&'static str, usize>);

impl Omissions {
    fn add(&mut self, reason: &'static str) {
        *self.0.entry(reason).or_default() += 1;
    }

    fn report(&self, result: &mut V) {
        result["omittedBookFiles"] = json!(self.0.values().sum::<usize>());
        result["omissionReasons"] = json!(self.0);
    }
}

struct Original {
    identity: String,
    format: String,
    source: Source,
}

enum Source {
    Copy(String),
    Link(String),
    Omit(&'static str),
    Missing,
}

fn originals(p: &ps_db::Partition) -> Result<Vec<Original>> {
    ensure!(p.scope == "device");
    let mut stmt = p.db.prepare(
        "SELECT b.stable_identity,b.format,b.storage_mode,b.availability,
            (SELECT a.relative_path FROM assets a WHERE a.book_id=b.id
             AND a.kind='source_book' AND a.state='ready' AND a.digest=b.stable_identity LIMIT 1),
            f.uri,f.status,f.fingerprint=b.stable_identity,b.file_size_bytes
         FROM local_books b LEFT JOIN file_bindings f ON f.book_id=b.id
         WHERE b.source_kind IN ('local','personal_cloud') AND b.status!='taken_down'
           AND b.availability!='quarantine' AND b.local_file_released=0
           AND b.format IN ('EPUB','FIXED_EPUB','TXT','CBZ','ZIP','AZW3','MOBI','MD')
           AND NOT EXISTS(SELECT 1 FROM removed_from_shelf WHERE book_id=b.id)",
    )?;
    let rows = stmt.query_map([], |r| {
        let identity: String = r.get(0)?;
        let availability: String = r.get(3)?;
        let source = if r.get::<_, String>(2)? == "link" {
            let size: i64 = r.get(8)?;
            match r.get::<_, Option<String>>(6)?.as_deref() {
                Some("permission_lost") => Source::Omit("permission_lost"),
                Some("offline") => Source::Omit("offline"),
                Some("changed") => Source::Omit("changed"),
                Some("ready")
                    if r.get::<_, Option<bool>>(7)? != Some(true)
                        || (size != 0 && !identity.ends_with(&format!(":{size}"))) =>
                {
                    Source::Omit("changed")
                }
                Some("ready") if availability == "ready" => Source::Link(r.get(5)?),
                _ => Source::Omit("missing"),
            }
        } else if availability == "missing" {
            Source::Missing
        } else if let Some(path) = r.get::<_, Option<String>>(4)? {
            Source::Copy(path)
        } else {
            Source::Omit("missing")
        };
        Ok(Original {
            identity,
            format: r.get(1)?,
            source,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn open_link(_app: &AppHandle, uri: &str) -> Result<std::fs::File> {
    #[cfg(target_os = "android")]
    if uri.starts_with("content://") {
        return native::descriptor(_app, uri, "r");
    }
    let path = std::path::Path::new(uri);
    ensure!(
        path.is_absolute() && path.metadata()?.is_file(),
        "unavailable link"
    );
    Ok(std::fs::File::open(path)?)
}

enum Verified {
    Private(std::path::PathBuf),
    Staged(tempfile::TempPath),
}
impl Verified {
    fn path(&self) -> &std::path::Path {
        match self {
            Self::Private(path) => path,
            Self::Staged(path) => path,
        }
    }
}

fn book_identity(identity: &str) -> Option<(&str, usize)> {
    let (hash, len) = identity.strip_prefix("sha256:")?.split_once(':')?;
    let size = len.parse().ok()?;
    (hash.len() == 64
        && hash.bytes().all(|b| b.is_ascii_hexdigit())
        && (1..=ps_importer::MAX as usize).contains(&size))
    .then_some((hash, size))
}

// Provider descriptors can be non-seekable and can change between opens.
// Freeze just the verified bytes, never the grant or a user filesystem path.
fn verified_original(
    p: &ps_db::Partition,
    book: &Original,
    omissions: &mut Omissions,
    open: impl FnOnce(&str) -> Result<std::fs::File>,
) -> Result<Option<Verified>> {
    let uri = match &book.source {
        Source::Omit(reason) => {
            omissions.add(reason);
            return Ok(None);
        }
        Source::Missing => return Ok(None),
        Source::Copy(rel) => {
            let path = reader::confined(&p.dir, rel)?;
            ensure!(path.starts_with(p.dir.join("originals")));
            let (hash, size) =
                book_identity(&book.identity).context("invalid original identity")?;
            let mut digest = Sha256::new();
            let file = std::fs::File::open(&path)?;
            ensure!(
                std::io::copy(&mut file.take(size as u64 + 1), &mut digest)? == size as u64
                    && format!("{:x}", digest.finalize()) == hash,
                "original identity mismatch"
            );
            return Ok(Some(Verified::Private(path)));
        }
        Source::Link(uri) => uri,
    };
    let Some((hash, size)) = book_identity(&book.identity) else {
        omissions.add("changed");
        return Ok(None);
    };
    let mut input = match open(uri) {
        Ok(file) => file.take(size as u64 + 1),
        Err(e) => {
            omissions.add(
                match e.downcast_ref::<std::io::Error>().map(std::io::Error::kind) {
                    Some(std::io::ErrorKind::NotFound) => "missing",
                    Some(std::io::ErrorKind::PermissionDenied) => "permission_lost",
                    _ => "unreadable",
                },
            );
            return Ok(None);
        }
    };
    let mut stage = tempfile::NamedTempFile::new_in(&p.dir)?;
    let mut digest = Sha256::new();
    let mut buf = vec![0; MAX_SEGMENT];
    let mut read = 0;
    loop {
        let n = match input.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => {
                omissions.add("unreadable");
                return Ok(None);
            }
        };
        digest.update(&buf[..n]);
        stage.write_all(&buf[..n])?;
        read += n;
    }
    if read != size || format!("{:x}", digest.finalize()) != hash {
        omissions.add("changed");
        return Ok(None);
    }
    stage.flush()?;
    Ok(Some(Verified::Staged(stage.into_temp_path())))
}

fn sync_originals(
    p: &mut ps_db::Partition,
    app: &AppHandle,
    remote: &CloudBackend,
    device: &str,
    destination: &str,
) -> Result<Omissions> {
    remote.collection("vault/books/")?;
    let mut omissions = Omissions::default();
    for book in originals(p)? {
        if let Source::Omit(reason) = &book.source {
            omissions.add(reason);
            continue;
        }
        let identity = &book.identity;
        let Some((hash, size)) = book_identity(identity) else {
            if !matches!(book.source, Source::Missing) {
                omissions.add("invalid_identity");
            }
            continue;
        };
        let prefix = format!("vault/books/{hash}/");
        let completed = format!("uploaded:{destination}:{device}:{hash}");
        if !matches!(book.source, Source::Missing) {
            if get(p, &completed, V::Null)? == true {
                continue;
            }
            let Some(source) =
                verified_original(p, &book, &mut omissions, |uri| open_link(app, uri))?
            else {
                continue;
            };
            let mut file = std::fs::File::open(source.path())?;
            remote.collection(&prefix)?;
            let mut buf = vec![0; MAX_SEGMENT];
            for (index, start) in (0..size).step_by(MAX_SEGMENT).enumerate() {
                let bytes = &mut buf[..(size - start).min(MAX_SEGMENT)];
                file.read_exact(bytes)?;
                remote.put_new(&format!("{prefix}{index}"), bytes)?;
            }
            remote.put_new(&format!("{prefix}complete"), identity.as_bytes())?;
            set(p, &completed, &json!(true))?;
        } else {
            let format = book.format.as_str();
            if !original_available(remote.get(&format!("{prefix}complete")), identity)? {
                omissions.add("missing");
                continue;
            }
            let ext = if format == "FIXED_EPUB" {
                "EPUB"
            } else {
                format
            };
            let mut tmp = tempfile::Builder::new()
                .suffix(&format!(".{ext}"))
                .tempfile_in(&p.dir)?;
            let mut digest = Sha256::new();
            for (index, start) in (0..size).step_by(MAX_SEGMENT).enumerate() {
                let bytes = remote.get(&format!("{prefix}{index}"))?;
                ensure!(bytes.len() == (size - start).min(MAX_SEGMENT));
                digest.update(&bytes);
                tmp.write_all(&bytes)?;
            }
            ensure!(format!("{:x}", digest.finalize()) == hash);
            ps_importer::import_background(p, tmp.path(), ps_importer::Mode::Copy)?;
            set(p, &completed, &json!(true))?;
        }
    }
    Ok(omissions)
}
// One durable reservation per destination. Never derive bytes for a
// reserved sequence from the (possibly edited) library a second time.
fn pending_schema(p: &ps_db::Partition) -> Result<()> {
    p.db.execute_batch(
        "CREATE TABLE IF NOT EXISTS byos_pending(
      destination TEXT PRIMARY KEY,stream TEXT NOT NULL,seq INTEGER NOT NULL,
      path TEXT NOT NULL,bytes BLOB NOT NULL) STRICT",
    )?;
    Ok(())
}

fn stage_next(
    p: &ps_db::Partition,
    stream: &str,
    destination: &str,
    cursor: &mut i64,
) -> Result<bool> {
    let tx = p.db.unchecked_transaction()?;
    let journal = Journal::open(&tx)?;
    // A legacy client could commit a head before its settings checkpoint.
    // Reconcile that gap before reserving a sequence on the upgraded client.
    if let Some((head,digest))=tx.query_row(
        "SELECT seq,digest FROM journal_heads WHERE device=? AND epoch=1 ORDER BY seq DESC LIMIT 1",
        [stream],|r|Ok((r.get::<_,u64>(0)?,r.get::<_,String>(1)?))).optional()? {
        let checkpoint=get(p,&state_key(destination,"seq"),json!(0))?.as_u64().context("seq")?;
        ensure!(checkpoint<=head,"checkpoint ahead of journal");
        if head!=checkpoint {
            set(p,&state_key(destination,"seq"),&json!(head))?;
            set(p,&state_key(destination,"lastDigest"),&json!(digest))?;
        }
    }
    let pending = journal.outgoing_after(destination, *cursor)?;
    if pending.is_empty() {
        tx.commit()?;
        return Ok(false);
    }
    let seq = get(p, &state_key(destination, "seq"), json!(0))?
        .as_u64()
        .context("seq")?
        .checked_add(1)
        .context("sequence overflow")?;
    let last = get(p, &state_key(destination, "lastDigest"), V::Null)?;
    ensure!(
        (seq == 1 && last.is_null()) || (seq > 1 && last.is_string()),
        "missing previous digest"
    );
    let mut n = pending.len();
    while n > 1 && serde_json::to_vec(&pending[..n])?.len() + 100 > MAX_SEGMENT {
        n /= 2;
    }
    let segment = Segment::new(stream, 1, seq, last.as_str(), &pending[..n])?;
    tx.execute(
        "INSERT INTO byos_pending VALUES(?,?,?,?,?)",
        params![destination, stream, seq, segment.path, segment.bytes],
    )?;
    let next = tx.query_row(
        "SELECT rowid FROM journal_ops WHERE id=?",
        [&pending[n - 1].operation_id],
        |r| r.get::<_, i64>(0),
    )?;
    tx.commit()?;
    *cursor = next;
    Ok(true)
}

fn flush_pending(
    p: &ps_db::Partition,
    remote: &impl Cloud,
    stream: &str,
    destination: &str,
    retry: bool,
) -> Result<()> {
    let journal = Journal::open(&p.db)?;
    let Some((reserved, seq, segment)) =
        p.db.query_row(
            "SELECT stream,seq,path,bytes FROM byos_pending WHERE destination=?",
            [destination],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, u64>(1)?,
                    Segment {
                        path: r.get(2)?,
                        bytes: r.get(3)?,
                    },
                ))
            },
        )
        .optional()?
    else {
        return Ok(());
    };
    ensure!(
        stream == reserved
            && segment.path
                == format!(
                    "vault/journals/{stream}/1-{seq}-{}.ndjson",
                    segment.digest()
                )
    );
    // A failed probe leaves the exact reservation intact for the next sync.
    if retry && let Some(bytes) = object_if_present(remote.get(&segment.path))? {
        ensure!(bytes == segment.bytes, "immutable segment mismatch");
    } else {
        segment.upload(remote)?;
    }
    let tx = p.db.unchecked_transaction()?;
    let previous = get(p, &state_key(destination, "seq"), json!(0))?;
    ensure!(
        previous.as_u64().and_then(|v| v.checked_add(1)) == Some(seq),
        "checkpoint changed"
    );
    journal.replay_in(&tx, &segment.path, &segment.bytes, Some(destination))?;
    set(p, &state_key(destination, "seq"), &json!(seq))?;
    set(
        p,
        &state_key(destination, "lastDigest"),
        &json!(segment.digest()),
    )?;
    ensure!(
        tx.execute(
            "DELETE FROM byos_pending WHERE destination=? AND seq=? AND path=?",
            params![destination, seq, segment.path]
        )? == 1
    );
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod replication;

fn journal_keys(remote: &impl Cloud) -> Result<Vec<String>> {
    let mut keys = remote.list("vault/journals/")?;
    for dir in keys.clone().iter().filter(|k| k.ends_with('/')) {
        keys.extend(remote.list(dir)?)
    }
    keys.retain(|s| s.ends_with(".ndjson"));
    keys.sort_unstable();
    keys.dedup();
    Ok(keys)
}

// Retain the original device prefix across repairs. This lets a fresh peer
// distinguish the broken suffix of a retired stream from a real journal gap.
fn repair_parent(stream: &str) -> Option<&str> {
    let (parent, generation) = stream.rsplit_once("_r")?;
    (parent.len() == 65
        && parent.starts_with('s')
        && generation.len() == 32
        && generation.bytes().all(|b| b.is_ascii_hexdigit()))
    .then_some(parent)
}

// A Drive folder can be emptied without changing its id. Verify every locally
// acknowledged name before sending anything, including a pending reservation.
// A second exact-name probe protects against an out-of-date listing.
fn drive_generation(
    p: &ps_db::Partition,
    remote: &impl Cloud,
    destination: &str,
    stream: &str,
) -> Result<(String, Vec<String>)> {
    let keys = journal_keys(remote)?;
    let mut heads = p
        .db
        .prepare("SELECT seq,digest FROM journal_heads WHERE device=? AND epoch=1 ORDER BY seq")?;
    let mut last = 0;
    let mut missing = false;
    for row in heads.query_map([stream], |r| {
        Ok((r.get::<_, u64>(0)?, r.get::<_, String>(1)?))
    })? {
        let (seq, digest) = row?;
        ensure!(seq == last + 1, "incomplete local journal");
        last = seq;
        let path = format!("vault/journals/{stream}/1-{seq}-{digest}.ndjson");
        if keys.binary_search(&path).is_err() {
            let Some(bytes) = object_if_present(remote.get(&path))? else {
                missing = true;
                break;
            };
            ensure!(
                format!("{:x}", Sha256::digest(bytes)) == digest,
                "immutable segment mismatch"
            );
        }
    }
    drop(heads);
    if !missing {
        let checkpoint = get(p, &state_key(destination, "seq"), json!(0))?;
        ensure!(
            checkpoint.as_u64().is_some_and(|seq| seq <= last),
            "checkpoint ahead of journal"
        );
        return Ok((stream.to_owned(), keys));
    }

    // Keep the account/folder namespace and old replay history. A new device
    // id starts a chain at 1 and resends the live lineage, including conflicts.
    let parent = repair_parent(stream).unwrap_or(stream);
    let next = format!("{parent}_r{}", Uuid::new_v4().simple());
    let tx = p.db.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM byos_pending WHERE destination=?",
        [destination],
    )?;
    tx.execute(
        "DELETE FROM journal_delivered WHERE destination=?",
        [destination],
    )?;
    set(p, &state_key(destination, "streamDevice"), &json!(next))?;
    set(p, &state_key(destination, "seq"), &json!(0))?;
    set(p, &state_key(destination, "lastDigest"), &V::Null)?;
    tx.commit()?;
    Ok((next, keys))
}

#[cfg(test)]
fn transfer_metadata(
    p: &ps_db::Partition,
    remote: &impl Cloud,
    stream_device: &str,
    destination: &str,
) -> Result<()> {
    transfer_listed(p, remote, stream_device, destination, None)
}

fn transfer_listed(
    p: &ps_db::Partition,
    remote: &impl Cloud,
    stream_device: &str,
    destination: &str,
    listing: Option<Vec<String>>,
) -> Result<()> {
    let journal = Journal::open(&p.db)?;
    pending_schema(p)?;
    flush_pending(p, remote, stream_device, destination, true)?;
    journal.capture_local()?;
    let mut cursor = 0;
    while stage_next(p, stream_device, destination, &mut cursor)? {
        flush_pending(p, remote, stream_device, destination, false)?;
    }
    let drive = listing.is_some();
    let mut keys = match listing {
        Some(keys) => keys,
        None => journal_keys(remote)?,
    };
    keys.sort_by_key(|k| {
        k.rsplit('/')
            .next()
            .and_then(|f| f.split('-').nth(1))
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
    });
    let mut repairs = std::collections::HashMap::<String, Vec<String>>::new();
    let own_prefix = format!("vault/journals/{stream_device}/");
    for key in keys {
        if key.starts_with(&own_prefix) {
            continue;
        }
        let mut repair = None;
        if let Some((device, name)) = key
            .strip_prefix("vault/journals/")
            .and_then(|s| s.split_once('/'))
        {
            let mut fields = name.split('-');
            if let (Some(epoch), Some(seq), Some(hash), None) = (
                fields.next(),
                fields.next().and_then(|v| v.parse::<u64>().ok()),
                fields.next().and_then(|v| v.strip_suffix(".ndjson")),
                fields.next(),
            ) {
                let known = p.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM journal_heads WHERE device=? AND epoch=? AND seq=? AND digest=?)",
                    params![device,epoch,seq,hash], |r|r.get::<_,bool>(0))?;
                if drive && epoch == "1" {
                    if seq == 1
                        && let Some(parent) = repair_parent(device)
                    {
                        if known {
                            repairs
                                .entry(parent.to_owned())
                                .or_default()
                                .push(device.to_owned());
                        } else {
                            repair = Some((parent, device));
                        }
                    }
                    // Sequence ordering guarantees that a replacement's first
                    // segment has passed replay before its predecessor is skipped.
                    if !known && seq > 1 && repairs.get(repair_parent(device).unwrap_or(device))
                        .is_some_and(|streams| streams.iter().any(|s| s != device))
                        && !p.db.query_row(
                            "SELECT EXISTS(SELECT 1 FROM journal_heads WHERE device=? AND epoch=1 AND seq=?)",
                            params![device,seq-1], |r|r.get::<_,bool>(0))? {
                        continue;
                    }
                }
                if known {
                    continue;
                }
            }
        }
        let bytes = remote.get(&key)?;
        let tx = p.db.unchecked_transaction()?;
        journal.replay_in(&tx, &key, &bytes, Some(destination))?;
        tx.commit()?;
        if let Some((parent, device)) = repair {
            repairs
                .entry(parent.to_owned())
                .or_default()
                .push(device.to_owned());
        }
    }
    journal.apply_cloud()?;
    Ok(())
}

fn upload(
    p: &mut ps_db::Partition,
    app: &AppHandle,
    remote: &CloudBackend,
    status: &mut V,
    destination: &str,
) -> Result<()> {
    Journal::open(&p.db)?;
    pending_schema(p)?;
    let device = get(p, "device", json!(id()))?;
    set(p, "device", &device)?;
    let device = device.as_str().context("device")?;
    let stream_device_key = state_key(destination, "streamDevice");
    let stream_device = get(p, &stream_device_key, json!(stream_id(device, destination)))?;
    set(p, &stream_device_key, &stream_device)?;
    let stream_device = stream_device.as_str().context("stream device")?;
    let (stream_device, listing) = match remote {
        CloudBackend::GoogleDrive(_) => {
            let (stream, keys) = drive_generation(p, remote, destination, stream_device)?;
            (stream, Some(keys))
        }
        CloudBackend::WebDavOrS3(_) => (stream_device.to_owned(), None),
    };
    for dir in [
        "vault/",
        "vault/journals/",
        &format!("vault/journals/{stream_device}/"),
    ] {
        remote.collection(dir)?;
    }
    transfer_listed(p, remote, &stream_device, destination, listing)?;
    let omissions = if status["syncBookFiles"] == true {
        let generation = if repair_parent(&stream_device).is_some() {
            stream_device.as_str()
        } else {
            device
        };
        sync_originals(p, app, remote, generation, destination)?
    } else {
        Omissions::default()
    };
    omissions.report(status);
    status["lastSyncAt"] = json!(now());
    Ok(())
}
// Connection-local triggers participate in the restore's own transactions and
// validation savepoints. Rolled-back probes, other writers, and untouched rows
// never enter this set. A metadata insert followed by a repair counts once.
fn track_restore(db: &rusqlite::Connection) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    tx.execute_batch(
        "CREATE TEMP TABLE byos_written(kind INTEGER,id TEXT,PRIMARY KEY(kind,id)) WITHOUT ROWID",
    )?;
    for (kind, table) in ["local_books", "marks", "shelves"].iter().enumerate() {
        for event in ["INSERT", "UPDATE"] {
            tx.execute_batch(&format!(
                "CREATE TEMP TRIGGER byos_{event}_{table} AFTER {event} ON main.{table}
                 BEGIN INSERT INTO byos_written VALUES({kind},NEW.id) ON CONFLICT DO NOTHING; END;"
            ))?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn stop_tracking(db: &rusqlite::Connection) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    for table in ["local_books", "marks", "shelves"] {
        for event in ["INSERT", "UPDATE"] {
            tx.execute_batch(&format!("DROP TRIGGER temp.byos_{event}_{table}"))?;
        }
    }
    tx.execute_batch("DROP TABLE temp.byos_written")?;
    tx.commit()?;
    Ok(())
}

fn restored_counts(
    db: &rusqlite::Connection,
    failed: &std::collections::BTreeSet<String>,
) -> Result<[usize; 3]> {
    let mut counts = [0; 3];
    let mut stmt = db.prepare(
        "SELECT kind,id FROM temp.byos_written w WHERE
         (kind=0 AND EXISTS(SELECT 1 FROM local_books b WHERE b.id=w.id
            AND b.source_kind IN ('local','personal_cloud') AND b.availability!='quarantine'
            AND b.status!='taken_down' AND NOT EXISTS(SELECT 1 FROM removed_from_shelf WHERE book_id=b.id)))
         OR (kind=1 AND EXISTS(SELECT 1 FROM marks m WHERE m.id=w.id AND m.state='active' AND m.owned=1))
         OR (kind=2 AND EXISTS(SELECT 1 FROM shelves s WHERE s.id=w.id AND s.deleted_at IS NULL))")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let kind: usize = row.get(0)?;
        if kind != 0 || !failed.contains(&row.get::<_, String>(1)?) {
            counts[kind] += 1;
        }
    }
    Ok(counts)
}

// A forged size must fail inside the restore transaction, including at
// the final EOF probe. A plain Read::take would silently truncate.
struct ZipMember<R> {
    inner: R,
    remaining: u64,
}
impl<R: Read> Read for ZipMember<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let max = self.remaining.min(buf.len() as u64) as usize;
        let n = self.inner.read(&mut buf[..max.max(1)])?;
        if n > max || (n == 0 && self.remaining != 0) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "backup expansion mismatch",
            ));
        }
        self.remaining -= n as u64;
        Ok(n)
    }
}

#[derive(Default)]
pub(crate) struct BackupSession {
    pending: Option<(String, Prepared)>,
    undo: Option<(String, ps_sync_byos::NoteUndo)>,
}
struct Prepared {
    file: std::fs::File,
    review: ps_sync_byos::BackupReview,
}

impl Prepared {
    fn read(p: &ps_db::Partition, file: impl Read) -> Result<Self> {
        use std::io::{BufReader, Seek};
        ensure!(p.scope == "device");
        // Freeze the selected bytes once. A changed file or a second system
        // picker can never substitute content after the user's review.
        let mut frozen = tempfile::tempfile_in(&p.dir)?;
        let mut input = BufReader::new(file);
        // The native export is a streaming PSV3 archive. A ZIP may wrap exactly one
        // such archive. No entry names are ever extracted onto the filesystem.
        let mut magic = [0; 4];
        input.read_exact(&mut magic)?;
        let stream = magic.as_slice().chain(input);
        if &magic == b"PSV3" {
            let n = std::io::copy(&mut stream.take(MAX_BACKUP_EXPANDED + 1), &mut frozen)?;
            ensure!(n <= MAX_BACKUP_EXPANDED, "backup too large");
        } else {
            ensure!(&magic == b"PK\x03\x04", "invalid backup");
            // Android content providers are not necessarily seekable.
            let mut tmp = tempfile::tempfile_in(&p.dir)?;
            let size = std::io::copy(&mut stream.take(MAX_BACKUP_INPUT + 1), &mut tmp)?;
            ensure!(size <= MAX_BACKUP_INPUT, "backup ZIP too large");
            tmp.rewind()?;
            let mut zip = zip::ZipArchive::new(tmp)?;
            ensure!(zip.len() == 1, "expected one archive");
            let member = zip.by_index(0)?;
            let expanded = member.size();
            let compressed = member.compressed_size();
            ensure!(
                member.is_file()
                    && member.enclosed_name().is_some()
                    && compressed > 0
                    && compressed <= size
                    && expanded <= MAX_BACKUP_EXPANDED
                    && expanded <= compressed.saturating_mul(MAX_BACKUP_RATIO),
                "invalid archive or expansion budget exceeded"
            );
            let mut reader = ZipMember {
                inner: member,
                remaining: expanded,
            };
            ensure!(std::io::copy(&mut reader, &mut frozen)? == expanded);
        }
        frozen.rewind()?;
        let review = ps_sync_byos::preview_library(p, BufReader::new(&mut frozen))?;
        frozen.rewind()?;
        Ok(Self {
            file: frozen,
            review,
        })
    }
    fn apply(self, p: &mut ps_db::Partition) -> Result<V> {
        track_restore(&p.db)?;
        let result = self.apply_tracked(p);
        stop_tracking(&p.db)?;
        result
    }

    fn apply_tracked(self, p: &mut ps_db::Partition) -> Result<V> {
        let report =
            ps_sync_byos::restore_reviewed(p, std::io::BufReader::new(self.file), &self.review)?;
        let conflicts = report.conflicts;
        let failed = report
            .failed_book_ids
            .into_iter()
            .collect::<std::collections::BTreeSet<_>>();
        let added = restored_counts(&p.db, &failed)?;
        let mut result = json!({
            "restored": true,
            "booksRestored": added[0],
            "marksRestored": added[1],
            "groupsRestored": added[2]
        });
        if !failed.is_empty() {
            result["booksFailed"] = json!(failed.len());
            result["failedBookIds"] = json!(failed);
            result["partial"] = json!(true);
        }
        if !conflicts.is_empty() {
            result["conflicts"] = serde_json::to_value(conflicts)?;
        }
        Ok(result)
    }
}

#[cfg(test)]
pub(crate) fn restore_backup(p: &mut ps_db::Partition, file: impl Read) -> Result<V> {
    Prepared::read(p, file)?.apply(p)
}

impl BackupSession {
    pub fn handle(
        &mut self,
        p: &mut ps_db::Partition,
        request: &V,
        pick: impl FnOnce() -> Result<Option<std::fs::File>>,
    ) -> Result<V> {
        ensure!(p.scope == "device");
        let action = text(request, "action")?;
        let cancelled = json!({"restored":false,"cancelled":true});
        if action == "preview" {
            self.pending = None;
            let Some(file) = pick()? else {
                return Ok(cancelled);
            };
            let prepared = Prepared::read(p, file)?;
            let ticket = id();
            let result = json!({"restored":false,"ticket":ticket,"preview":prepared.review});
            self.pending = Some((ticket, prepared));
            return Ok(result);
        }
        let ticket = text(request, "ticket")?;
        if action == "undo" {
            let (expected, undo) = self.undo.as_ref().context("no import")?;
            ensure!(ticket == expected);
            let removed = undo.undo(p)?;
            let kept = undo.count() - removed;
            self.undo = None;
            return Ok(json!({"restored":false,"undone":removed,"kept":kept}));
        }
        if action == "cancel" && !self.pending.as_ref().is_some_and(|(t, _)| t == ticket) {
            return Ok(cancelled);
        }
        ensure!(
            self.pending.as_ref().is_some_and(|(t, _)| ticket == t),
            "preview expired"
        );
        let (_, prepared) = self.pending.take().context("no preview")?;
        match action {
            "cancel" => Ok(cancelled),
            "restore" => {
                self.undo = None;
                prepared.apply(p)
            }
            "notes" => {
                ensure!(prepared.review.notes.matched > 0, "no exact matches");
                let undo = ps_sync_byos::import_notes(
                    p,
                    std::io::BufReader::new(prepared.file),
                    &prepared.review,
                )?;
                let result = json!({"restored":true,"booksRestored":0,"groupsRestored":0,"marksRestored":undo.count(),"undoTicket":ticket});
                self.undo = Some((ticket.to_owned(), undo));
                Ok(result)
            }
            _ => anyhow::bail!("invalid restore mode"),
        }
    }
}

fn write_backup(p: &ps_db::Partition, app: &AppHandle, include_originals: bool) -> Result<V> {
    ensure!(p.scope == "device");
    let filename = format!("powlshaw-{}.psv3", &now()[..10]);
    let mut out = native::backup_file(app, &filename)?;
    let mut files = Vec::new();
    let mut omissions = Omissions::default();
    if include_originals {
        let mut budget = MAX_BACKUP_EXPANDED;
        for book in originals(p)? {
            if let Some(file) =
                verified_original(p, &book, &mut omissions, |uri| open_link(app, uri))?
            {
                budget = budget
                    .checked_sub(file.path().metadata()?.len() + 8)
                    .context("backup too large")?;
                files.push(file);
            } else if matches!(book.source, Source::Missing) {
                omissions.add("missing");
            }
        }
    }
    Journal::open(&p.db)?.export(
        &mut out,
        &files.iter().map(Verified::path).collect::<Vec<_>>(),
    )?;
    out.flush()?;
    let mut result = json!({"filename":filename,"bytes":out.metadata()?.len()});
    omissions.report(&mut result);
    Ok(result)
}

// Desktop can cancel at file selection. Mobile publishes from BackupFile::flush.
fn backup_export_error(error: anyhow::Error) -> Result<V> {
    // The desktop picker now returns native::SaveCancelled. Its type is
    // private, so accept its exact public message only outside I/O errors.
    if !error.chain().any(|cause| cause.is::<std::io::Error>())
        && matches!(
            error.root_cause().to_string().as_str(),
            "save_cancelled"
                | "cancelled"
                | "canceled"
                | "user_cancelled"
                | "user_canceled"
                | "Backup export cancelled"
                | "Backup export canceled"
                | "plugin rejected invoke: Backup export cancelled"
                | "plugin rejected invoke: Backup export canceled"
        )
    {
        return Ok(json!({"cancelled":true}));
    }
    Err(error)
}

pub fn execute(c: &mut Client, name: &str, a: &V, app: &AppHandle) -> Result<V> {
    match name {
        "byos_gdrive_take_pending_callback" => return take_pending_callback(&c.personal, app),
        "byos_gdrive_cancel_auth" => {
            return cancel_auth(
                &c.personal,
                &app.state::<crate::State>().drive_auth,
                text(a, "nonce")?,
            );
        }
        // A provider switch retires PKCE even when the new configuration is invalid.
        "byos_configure" | "byos_disconnect" => clear_pending(&c.personal)?,
        _ => {}
    }
    if name == "backup_import_local" {
        return app
            .state::<crate::State>()
            .backups
            .lock()
            .map_err(|_| anyhow::anyhow!("locked"))?
            .handle(&mut c.personal, &a["request"], || native::pick_backup(app));
    }
    let p = &c.personal;
    if name == "backup_export_local" {
        return write_backup(p, app, a["includeOriginals"] == true).or_else(backup_export_error);
    }
    let mut status = load_status(p, &c.vault)?;
    match name {
        "byos_get_status" => {
            let pending = recover_auth(p, app, &app.state::<crate::State>().drive_auth)?;
            if !pending.is_null() {
                status["pendingAuth"] = pending;
            }
            return journal_status(p, status);
        }
        "byos_gdrive_finish_auth" => {
            let connected = finish_auth(c, a, &app.state::<crate::State>().drive_auth)?;
            return journal_status(&c.personal, connected);
        }
        "byos_configure" => {
            let input = &a["input"];
            let provider = text(input, "provider")?;
            if provider == "gdrive" {
                // Changing sync options must never replace Drive credentials with IPC input.
                let config = stored_config(&c.vault)?;
                ensure!(config["provider"] == "gdrive" && status["provider"] == "gdrive");
                status["syncBookFiles"] = json!(input["syncBookFiles"] == true);
                status["autoSyncOnLaunch"] =
                    json!(input["autoSyncOnLaunch"].as_bool().unwrap_or(true));
            } else {
                let _ = cloud(app, input)?;
                let endpoint = reqwest::Url::parse(text(input, "endpointUrl")?)?;
                status = connected(provider, endpoint.host_str().context("host")?, input);
                commit_config(p, &mut c.vault, Some(input.clone()), &status)?;
                return journal_status(p, status);
            }
        }
        "byos_test_connection" => {
            let input = &a["input"];
            let backend = if input["provider"] == "gdrive" {
                let config = stored_config(&c.vault)?;
                ensure!(config["provider"] == "gdrive");
                cloud(app, &config)?
            } else {
                cloud(app, input)?
            };
            return match backend {
                CloudBackend::WebDavOrS3(remote) => Ok(match remote.test_connection() {
                    Ok(result) => json!({
                        "ok": true,
                        "latencyMs": result.latency_ms,
                        "detail": result.detail,
                    }),
                    Err(error) => json!({
                        "ok": false,
                        "latencyMs": error.latency_ms,
                        "errorCode": error.error_code,
                        "message": byos_connection_error_message(error.error_code),
                    }),
                }),
                CloudBackend::GoogleDrive(drive) => {
                    let started = std::time::Instant::now();
                    let result = drive.test_connection().map(|_| ());
                    let latency = started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64;
                    let message = match &result {
                        Ok(()) => format!("连接成功（{latency} ms）"),
                        Err(error)
                            if error.to_string().contains("401")
                                || error.to_string().contains("403") =>
                        {
                            "账号或应用密码不正确".to_owned()
                        }
                        Err(_) => "无法连接到服务器地址，请检查网络或链接".to_owned(),
                    };
                    Ok(json!({"ok":result.is_ok(),"message":message,"latencyMs":latency}))
                }
            };
        }
        "byos_disconnect" => {
            status = empty();
            commit_config(p, &mut c.vault, None, &status)?;
            return journal_status(p, status);
        }
        "byos_trigger_sync" => {
            let config = stored_config(&c.vault)?;
            let account_key = destination_id(&config)?;
            let remote = cloud(app, &config)?;
            let checkpoint_key = match &remote {
                CloudBackend::GoogleDrive(drive) => {
                    let folder_id = drive.ensure_root_folder()?;
                    drive_checkpoint_key(&account_key, &folder_id)
                }
                CloudBackend::WebDavOrS3(_) => account_key,
            };
            upload(&mut c.personal, app, &remote, &mut status, &checkpoint_key)?;
        }
        "byos_resolve_conflict" => {
            let key = text(a, "conflictId")?;
            let journal = Journal::open(&p.db)?;
            match text(a, "resolution")? {
                "keep_both" => journal.keep_both(key)?,
                "keep_local" => journal.resolve_mark(key, false)?,
                "keep_remote" => journal.resolve_mark(key, true)?,
                _ => anyhow::bail!("resolution"),
            }
            return journal_status(p, status);
        }
        _ => anyhow::bail!("operation"),
    }
    set(&c.personal, "byos", &status)?;
    journal_status(&c.personal, status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(desktop)]
    #[test]
    fn callback_requires_one_matching_nonce_and_one_result() -> Result<()> {
        let parse = |path: &str| {
            callback::parse(&format!("GET {path} HTTP/1.1"), 49152, "expected01234567")
        };
        let path = "/oauth/gdrive?code=a%2Fb%2Bc&nonce=expected01234567";
        assert_eq!(
            parse(path)?,
            (format!("http://127.0.0.1:49152{path}"), true)
        );
        assert!(!parse("/oauth/gdrive?nonce=expected01234567&error=access_denied")?.1);
        for invalid in [
            "/other?code=a&nonce=expected01234567",
            "/oauth/gdrive?code=a&nonce=previous01234567",
            "/oauth/gdrive?code=a&nonce=expected01234567&error=x",
            "/oauth/gdrive?code=a&nonce=expected01234567&nonce=expected01234567",
            "/oauth/gdrive?nonce=expected01234567",
            "/oauth/gdrive?nonce=expected01234567&code=%00",
            "/oauth/gdrive?nonce=expected01234567&code=%xz",
            "/oauth/gdrive?nonce=expected01234567&code=a#fragment",
        ] {
            assert!(parse(invalid).is_err());
        }
        Ok(())
    }

    #[cfg(desktop)]
    #[test]
    fn probes_do_not_consume_the_desktop_callback() -> Result<()> {
        let nonce = "expected01234567";
        let auth = DriveAuth::default();
        let generation = auth
            .before_lock("byos_gdrive_start_auth", &V::Null)?
            .unwrap();
        auth.begin(generation, nonce, i64::MAX)?;
        let read = |mut bytes: &[u8]| {
            callback::read_request(&mut bytes, 49152, nonce, || auth.check(generation).is_ok())
        };
        for probe in [
            "",
            "GET /favicon.ico HTTP/1.1\r\n\r\n",
            "invalid\r\n\r\n",
            "GET /oauth/gdrive?nonce=previous01234567&code=x HTTP/1.1\r\n\r\n",
            "GET /oauth/gdrive?nonce=expected01234567&code=x HTTP/1.1\r\n",
        ] {
            assert!(read(probe.as_bytes()).is_err());
        }
        let (url, _) = read(b"GET /oauth/gdrive?nonce=expected01234567&code=x HTTP/1.1\r\n\r\n")?;
        auth.cache_callback(generation, &url)?;
        assert!(auth.take_callback("previous01234567")?.is_none());
        assert_eq!(auth.take_callback(nonce)?, Some(url));
        assert!(auth.take_callback(nonce)?.is_none());
        let next = auth
            .before_lock("byos_gdrive_start_auth", &V::Null)?
            .unwrap();
        auth.begin(next, "next", i64::MAX)?;
        auth.cache_callback(next, "new")?;
        assert!(auth.cache_callback(generation, "stale").is_err());
        assert_eq!(auth.take_callback("next")?.as_deref(), Some("new"));
        Ok(())
    }

    #[test]
    fn mobile_callback_has_exact_target_and_one_result() -> Result<()> {
        for target in [
            "https://oauth/gdrive",
            "com.powlshaw.app://oauth.example/gdrive",
            "com.powlshaw.app://user@oauth/gdrive",
            "com.powlshaw.app://oauth:123/gdrive",
            "com.powlshaw.app://oauth/gdrive/other",
        ] {
            let url = reqwest::Url::parse(&format!("{target}?nonce=expected01234567&code=x"))?;
            assert!(native::mobile_oauth_nonce(&url).is_none());
        }
        let url = reqwest::Url::parse(
            "com.powlshaw.app://oauth/gdrive?nonce=expected01234567&error=denied",
        )?;
        assert_eq!(
            native::mobile_oauth_nonce(&url).as_deref(),
            Some("expected01234567")
        );
        Ok(())
    }

    #[test]
    fn auth_start_exposes_only_the_nonce_and_deadline() -> Result<()> {
        assert_eq!(crate::fields("byos_gdrive_start_auth"), Some([].as_slice()));
        let created = 100;
        let expires_at_ms = pending_expiry(&json!({"createdAtMs":created}), created).unwrap();
        let start = ByosGdriveAuthStart {
            started: true,
            nonce: "current".to_owned(),
            expires_at_ms,
        };
        assert_eq!(
            serde_json::to_value(start)?,
            json!({"started":true,"nonce":"current","expiresAtMs":300_100})
        );
        Ok(())
    }

    #[test]
    fn cancel_ipc_requires_a_nonempty_string_nonce() -> Result<()> {
        let command = "byos_gdrive_cancel_auth";
        assert_eq!(crate::fields(command), Some(["nonce"].as_slice()));
        let auth = DriveAuth::default();
        let generation = auth
            .before_lock("byos_gdrive_start_auth", &json!({}))?
            .unwrap();
        auth.begin(generation, "current", i64::MAX)?;
        for args in [
            json!({}),
            json!({"nonce": null}),
            json!({"nonce": 42}),
            json!({"nonce": " "}),
            json!({"input": {"nonce": "current"}}),
        ] {
            assert!(auth.before_lock(command, &args).is_err());
            auth.check(generation)?;
        }
        auth.before_lock(command, &json!({"nonce": "current"}))?;
        assert!(auth.check(generation).is_err());
        Ok(())
    }

    #[test]
    fn stale_deletes_cannot_retire_a_replacement_even_if_one_field_matches() -> Result<()> {
        let root = tempfile::tempdir()?;
        let p = ps_db::Partition::open(root.path(), "device")?;
        prepare(&p)?;
        let auth = DriveAuth::default();
        let created = now_ms();
        let original = json!({"nonce":"before","createdAtMs":created,"verifier":"fixture"});
        set(&p, PKCE_KEY, &original)?;
        let snapshot = get(&p, PKCE_KEY, V::Null)?;
        for (nonce, stamp) in [("after", created), ("before", created + 1)] {
            let replacement = json!({"nonce":nonce,"createdAtMs":stamp,"verifier":"fixture"});
            let generation = auth.invalidate(None)?.unwrap();
            auth.begin(generation, nonce, stamp + 300_000)?;
            set(&p, PKCE_KEY, &replacement)?;
            retire_pending(&p, &auth, text(&snapshot, "nonce")?, created)?;
            assert!(!delete_pending(&p, "before", created)?);
            assert_eq!(get(&p, PKCE_KEY, V::Null)?, replacement);
            auth.check(generation)?;
            assert!(auth.accepts_callback(nonce));
            assert!(
                auth.exchange(nonce, stamp + 300_000, || delete_pending(
                    &p, "before", created
                ))
                .is_err()
            );
            auth.check(generation)?;
        }
        Ok(())
    }

    #[test]
    fn cold_cancel_and_failed_consumption_cannot_publish_a_stale_attempt() -> Result<()> {
        let root = tempfile::tempdir()?;
        let p = ps_db::Partition::open(root.path(), "device")?;
        prepare(&p)?;
        let auth = DriveAuth::default();
        let created = now_ms();
        assert!(
            auth.exchange("stale", created + 300_000, || Ok(false))
                .is_err()
        );
        assert!(auth.attempt()?.is_none());
        let nonce = "cold-start-01234567";
        set(
            &p,
            PKCE_KEY,
            &json!({"nonce":nonce,"createdAtMs":created,"verifier":"fixture"}),
        )?;
        assert!(
            auth.before_lock("byos_gdrive_cancel_auth", &json!({"nonce":nonce}))?
                .is_none()
        );
        let (_, generation, _) = take_verifier(&p, &auth, nonce, "result", created)?;
        cancel_auth(&p, &auth, nonce)?;
        assert!(auth.check(generation).is_err());
        assert!(auth.attempt()?.is_none());
        Ok(())
    }

    #[test]
    fn cold_start_restores_only_public_attempt_data_and_consumes_once() -> Result<()> {
        let root = tempfile::tempdir()?;
        let created = now_ms();
        let nonce = "resume0123456789";
        let options = json!({"syncBookFiles":true,"autoSyncOnLaunch":false});
        {
            let p = ps_db::Partition::open(root.path(), "device")?;
            prepare(&p)?;
            set(
                &p,
                PKCE_KEY,
                &json!({"nonce":nonce,"createdAtMs":created,"verifier":"fixture",
                "returnTo":"private","options":options}),
            )?;
        }
        let p = ps_db::Partition::open(root.path(), "device")?;
        let auth = DriveAuth::default();
        let metadata = pending_metadata(&p, &auth, created + 1, |_, n, deadline| {
            assert_eq!(n, nonce);
            assert_eq!(deadline, created + 300_000);
        })?;
        assert_eq!(
            metadata,
            json!({"nonce":nonce,"expiresAtMs":created+300_000,
            "syncBookFiles":true,"autoSyncOnLaunch":false})
        );
        assert_eq!(
            metadata,
            pending_metadata(&p, &auth, created + 2, |_, _, _| panic!("second listener"))?
        );
        assert!(!auth.accepts_callback("stale"));
        let (_, generation, saved) = take_verifier(&p, &auth, nonce, "result", created + 3)?;
        assert_eq!(saved, options);
        assert!(take_verifier(&p, &auth, nonce, "result", created + 4).is_err());
        cancel_auth(&p, &auth, nonce)?;
        assert!(auth.commit(generation, || panic!("cancelled")).is_err());

        let fresh = DriveAuth::default();
        set(
            &p,
            PKCE_KEY,
            &json!({"nonce":nonce,"createdAtMs":created,"verifier":"fixture"}),
        )?;
        assert!(
            pending_metadata(&p, &fresh, created + 300_000, |_, _, _| panic!("expired"))
                .unwrap()
                .is_null()
        );
        assert!(get(&p, PKCE_KEY, V::Null)?.is_null());
        Ok(())
    }

    #[test]
    fn reconnect_recovers_both_crash_windows_and_real_conflicts() -> Result<()> {
        let root = tempfile::tempdir()?;
        let p = ps_db::Partition::open(root.path(), "device")?;
        prepare(&p)?;
        let mut vault = ps_keystore::MemoryStore::default();
        let config = json!({"provider":"gdrive","privateField":"must_stay_in_vault"});
        let mut status = connected("gdrive", "Drive", &config);
        status["syncBookFiles"] = json!(true);
        let intent = config_intent("new", &status);
        assert!(!intent.to_string().contains("must_stay_in_vault"));
        set(&p, COMMIT_KEY, &intent)?;
        assert_eq!(load_status(&p, &vault)?, empty());
        set(&p, COMMIT_KEY, &intent)?;
        vault.set(
            CONFIG_KEY,
            &json!({"provider":"gdrive","byosRevision":"new"}).to_string(),
        )?;
        assert_eq!(load_status(&p, &vault)?, status);
        assert!(get(&p, COMMIT_KEY, V::Null)?.is_null());
        set(&p, COMMIT_KEY, &config_intent("not-written", &empty()))?;
        assert_eq!(load_status(&p, &vault)?, status);
        set(&p, COMMIT_KEY, &config_intent("removed", &empty()))?;
        vault.remove(CONFIG_KEY)?;
        assert_eq!(load_status(&p, &vault)?, empty());
        p.db.execute(
            "INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note','first',1)",
            [],
        )?;
        Journal::open(&p.db)?.capture_local()?;
        let conflict = json!({"id":"unresolved","entityLabel":"note","bookTitle":"",
            "localText":"first","remoteText":"second","localUpdatedAt":"1","remoteUpdatedAt":"2"});
        p.db.execute(
            "INSERT INTO journal_conflicts SELECT id,? FROM journal_ops WHERE live=1 LIMIT 1",
            [conflict.to_string()],
        )?;
        commit_config(&p, &mut vault, Some(config), &status)?;
        let restored = journal_status(&p, load_status(&p, &vault)?)?;
        assert_eq!(restored["conflicts"], json!([conflict]));
        assert!(!restored.to_string().contains("must_stay_in_vault"));
        Ok(())
    }

    #[test]
    fn pkce_state_is_single_use_and_time_bounded() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let p = ps_db::Partition::open(dir.path(), "device")?;
        prepare(&p)?;
        let pending = json!({"nonce":"match", "verifier":"test", "createdAtMs":1});
        for (time, valid) in [(1, true), (300_000, true), (300_001, false), (0, false)] {
            let auth = DriveAuth::default();
            set(&p, PKCE_KEY, &pending)?;
            assert!(take_verifier(&p, &auth, "mismatch", "x", 2).is_err());
            for code in ["", " ", "a\nb", &"x".repeat(2049)] {
                assert!(take_verifier(&p, &auth, "match", code, 2).is_err());
            }
            assert_eq!(get(&p, PKCE_KEY, V::Null)?, pending);
            assert_eq!(take_verifier(&p, &auth, "match", "x", time).is_ok(), valid);
            assert!(take_verifier(&p, &auth, "match", "x", 2).is_err());
        }
        Ok(())
    }

    #[test]
    fn cancellation_matches_both_pending_and_in_flight_nonces() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let p = ps_db::Partition::open(dir.path(), "device")?;
        prepare(&p)?;
        let auth = DriveAuth::default();
        let created = now_ms();
        let pending = json!({"nonce":"current", "verifier":"test", "createdAtMs":created});
        let cancel = |nonce| -> Result<()> {
            auth.before_lock("byos_gdrive_cancel_auth", &json!({"nonce":nonce}))?;
            cancel_auth(&p, &auth, nonce)?;
            Ok(())
        };
        set(&p, PKCE_KEY, &pending)?;
        cancel("current")?;
        assert!(get(&p, PKCE_KEY, V::Null)?.is_null());
        let generation = auth
            .before_lock("byos_gdrive_start_auth", &V::Null)?
            .unwrap();
        auth.begin(generation, "current", created + 300_000)?;
        set(&p, PKCE_KEY, &pending)?;
        cancel("stale")?;
        assert!(auth.accepts_callback("current"));
        assert!(!auth.accepts_callback("stale"));
        let (_, exchange, _) = take_verifier(&p, &auth, "current", "code", created)?;
        assert!(auth.check(generation).is_err());
        cancel("stale")?;
        auth.check(exchange)?;
        cancel("current")?;
        assert!(
            auth.commit(exchange, || panic!("cancelled exchange persisted"))
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn replacement_blocks_old_commits_before_provider_validation() -> Result<()> {
        for command in [
            "byos_gdrive_start_auth",
            "byos_configure",
            "byos_disconnect",
        ] {
            let auth = DriveAuth::default();
            let old = auth
                .before_lock("byos_gdrive_start_auth", &V::Null)?
                .unwrap();
            auth.begin(old, "first", i64::MAX)?;
            let exchange = auth.exchange("first", i64::MAX, || Ok(true))?;
            let new = auth.before_lock(command, &V::Null)?.unwrap();
            assert_ne!(old, new);
            assert!(auth.begin(old, "first", i64::MAX).is_err());
            auth.begin(new, "second", i64::MAX)?;
            assert!(
                auth.commit(exchange, || panic!("stale exchange persisted"))
                    .is_err()
            );
            let current = auth.exchange("second", i64::MAX, || Ok(true))?;
            auth.commit(current, || Ok(()))?;
            assert!(auth.commit(current, || panic!("double commit")).is_err());
        }
        Ok(())
    }

    #[test]
    fn exchange_cannot_commit_after_the_deadline() -> Result<()> {
        let auth = DriveAuth::default();
        let exchange = auth.exchange("resumed", 1, || Ok(true))?;
        assert!(!auth.accepts_callback("resumed"));
        assert!(
            auth.commit(exchange, || panic!("expired exchange persisted"))
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn missing_original_is_distinct_from_failed_or_corrupt_download() -> Result<()> {
        assert!(original_available(Ok(b"book".to_vec()), "book")?);
        assert!(original_available(Ok(b"other".to_vec()), "book").is_err());
        assert!(!original_available(Err(CloudObjectMissing.into()), "book")?);
        for failure in ["vault_error", "cloud HTTP 401 Unauthorized", "timeout"] {
            assert!(original_available(Err(anyhow::anyhow!(failure)), "book").is_err());
        }
        Ok(())
    }

    #[test]
    fn drive_refresh_keeps_account_checkpoints_and_private_tokens_out_of_status() -> Result<()> {
        let mut config = json!({"provider":"gdrive","accountEmail":"a@example.test"});
        let destination = destination_id(&config)?;
        let mut token = json!({"accessToken":"first","refreshToken":"one","expiresIn":3600});
        update_token(&mut config, &token, 1)?;
        token["accessToken"] = json!("second");
        token["refreshToken"] = V::Null;
        update_token(&mut config, &token, 2)?;
        assert_eq!(config["refreshToken"], "one");
        assert_eq!(config["accessToken"], "second");
        assert_eq!(config["expiresAtMs"], 3_600_002);
        token["refreshToken"] = json!("two");
        update_token(&mut config, &token, 3)?;
        assert_eq!(config["refreshToken"], "two");
        assert_eq!(destination_id(&config)?, destination);
        config["accountEmail"] = json!("b@example.test");
        assert_ne!(destination_id(&config)?, destination);
        let status = connected("gdrive", "Google Drive", &config);
        assert!(status.get("accessToken").is_none() && status.get("refreshToken").is_none());
        Ok(())
    }

    #[test]
    fn drive_checkpoints_follow_both_account_and_root_folder() {
        let first = drive_checkpoint_key("account", "folder");
        assert_eq!(
            first,
            format!("{:x}", Sha256::digest(b"gdrive-v2|account|folder"))
        );
        assert_ne!(first, drive_checkpoint_key("other", "folder"));
        let replacement = drive_checkpoint_key("account", "replacement");
        assert_ne!(state_key(&first, "seq"), state_key(&replacement, "seq"));
        assert_ne!(
            stream_id("device", &first),
            stream_id("device", &replacement)
        );
    }

    #[test]
    fn checkpoint_namespace_follows_destination_without_persisting_credentials() -> Result<()> {
        let first = json!({
            "provider": "webdav",
            "endpointUrl": "https://user:password@example.test/vault",
            "username": "alice"
        });
        let same = json!({
            "provider": "webdav",
            "endpointUrl": "https://example.test/vault",
            "username": "alice"
        });
        let other = json!({
            "provider": "webdav",
            "endpointUrl": "https://example.test/other-vault",
            "username": "alice"
        });
        assert_eq!(destination_id(&first)?, destination_id(&same)?);
        assert_ne!(destination_id(&same)?, destination_id(&other)?);
        let namespace = destination_id(&same)?;
        assert!(!namespace.contains("password"));
        assert_ne!(
            state_key(&namespace, "seq"),
            state_key(&destination_id(&other)?, "seq")
        );
        assert_ne!(
            stream_id("device", &namespace),
            stream_id("device", &destination_id(&other)?)
        );
        assert_ne!(
            stream_id("device-a", &namespace),
            stream_id("device-b", &namespace)
        );
        Ok(())
    }

    #[test]
    fn switching_destination_starts_with_fresh_checkpoints() -> Result<()> {
        let root = tempfile::tempdir()?;
        let p = ps_db::Partition::open(root.path(), "device")?;
        p.db.execute_batch(
            "CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT",
        )?;
        let old = "old-destination";
        let new = "new-destination";
        set(&p, &state_key(old, "seq"), &json!(9))?;
        set(&p, &state_key(old, "lastDigest"), &json!("old-head"))?;
        set(&p, &state_key(old, "initialized"), &json!(true))?;
        assert_eq!(get(&p, &state_key(new, "seq"), json!(0))?, json!(0));
        assert_eq!(get(&p, &state_key(new, "lastDigest"), V::Null)?, V::Null);
        assert_eq!(
            get(&p, &state_key(new, "initialized"), json!(false))?,
            json!(false)
        );
        Ok(())
    }
    #[derive(Default)]
    struct TestCloud(std::cell::RefCell<std::collections::BTreeMap<String, Vec<u8>>>);
    impl Cloud for TestCloud {
        fn list(&self, _: &str) -> Result<Vec<String>> {
            Ok(self.0.borrow().keys().cloned().collect())
        }
        fn get(&self, key: &str) -> Result<Vec<u8>> {
            self.0
                .borrow()
                .get(key)
                .cloned()
                .context(CloudObjectMissing)
        }
        fn put_new(&self, key: &str, body: &[u8]) -> Result<()> {
            ensure!(
                self.0
                    .borrow_mut()
                    .insert(key.into(), body.to_vec())
                    .is_none()
            );
            Ok(())
        }
    }

    #[test]
    fn same_folder_wipe_head_or_middle_loss_rotates_once_and_replays_from_one() -> Result<()> {
        for lost in [None, Some(1), Some(2), Some(3)] {
            let root = tempfile::tempdir()?;
            let p = ps_db::Partition::open(root.path(), "device")?;
            prepare(&p)?;
            let cloud = TestCloud::default();
            let destination = drive_checkpoint_key("same", "folder");
            let stream = stream_id("local", &destination);
            for seq in 1..=3 {
                p.db.execute(
                    "INSERT INTO marks(id,kind,note,updated_at) VALUES(?,'note','first',1)",
                    [format!("m{seq}")],
                )?;
                transfer_metadata(&p, &cloud, &stream, &destination)?;
            }
            assert_eq!(cloud.0.borrow().len(), 3);
            assert_eq!(
                drive_generation(&p, &cloud, &destination, &stream)?.0,
                stream
            );
            cloud
                .0
                .borrow_mut()
                .retain(|key, _| lost.is_some_and(|seq| !key.contains(&format!("/1-{seq}-"))));
            let (repair, listing) = drive_generation(&p, &cloud, &destination, &stream)?;
            assert_ne!(repair, stream);
            assert_eq!(get(&p, &state_key(&destination, "seq"), V::Null)?, 0);
            assert_eq!(Journal::open(&p.db)?.outgoing(&destination)?.len(), 3);
            transfer_listed(&p, &cloud, &repair, &destination, Some(listing))?;
            assert!(
                cloud
                    .0
                    .borrow()
                    .keys()
                    .any(|key| key.starts_with(&format!("vault/journals/{repair}/1-1-")))
            );
            assert_eq!(
                drive_generation(&p, &cloud, &destination, &repair)?.0,
                repair
            );
            assert!(Journal::open(&p.db)?.outgoing(&destination)?.is_empty());
            let peer_dir = tempfile::tempdir()?;
            let peer = ps_db::Partition::open(peer_dir.path(), "device")?;
            prepare(&peer)?;
            transfer_listed(
                &peer,
                &cloud,
                "peer",
                &destination,
                Some(journal_keys(&cloud)?),
            )?;
            assert_eq!(
                peer.db
                    .query_row("SELECT count(*) FROM marks", [], |r| r.get::<_, usize>(0))?,
                3
            );
        }
        Ok(())
    }

    #[test]
    fn listing_or_probe_failure_preserves_generation_and_reservation() -> Result<()> {
        struct Failed(&'static str, bool);
        impl Cloud for Failed {
            fn list(&self, _: &str) -> Result<Vec<String>> {
                if self.1 {
                    Ok(Vec::new())
                } else {
                    anyhow::bail!("{}", self.0)
                }
            }
            fn get(&self, _: &str) -> Result<Vec<u8>> {
                anyhow::bail!("{}", self.0)
            }
            fn put_new(&self, _: &str, _: &[u8]) -> Result<()> {
                panic!("blind upload")
            }
        }
        let root = tempfile::tempdir()?;
        let p = ps_db::Partition::open(root.path(), "device")?;
        prepare(&p)?;
        let cloud = TestCloud::default();
        p.db.execute(
            "INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note','first',1)",
            [],
        )?;
        transfer_metadata(&p, &cloud, "stream", "dest")?;
        p.db.execute("UPDATE marks SET note='second',updated_at=2", [])?;
        Journal::open(&p.db)?.capture_local()?;
        assert!(stage_next(&p, "stream", "dest", &mut 0)?);
        for reason in [
            "429",
            "403",
            "timeout",
            "incomplete Drive search",
            "cloud HTTP 404 Not Found",
        ] {
            for probe in [false, true] {
                let failed = Failed(reason, probe);
                assert!(drive_generation(&p, &failed, "dest", "stream").is_err());
                assert!(flush_pending(&p, &failed, "stream", "dest", true).is_err());
                assert_eq!(get(&p, &state_key("dest", "seq"), V::Null)?, 1);
                assert_eq!(
                    p.db.query_row("SELECT count(*) FROM byos_pending", [], |r| r
                        .get::<_, usize>(0))?,
                    1
                );
            }
        }
        flush_pending(&p, &cloud, "stream", "dest", true)?;
        assert_eq!(cloud.0.borrow().len(), 2);
        Ok(())
    }

    #[test]
    fn replaced_drive_root_gets_its_own_first_segment() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let p = ps_db::Partition::open(dir.path(), "device")?;
        prepare(&p)?;
        p.db.execute(
            "INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note','first',1)",
            [],
        )?;
        let journal = Journal::open(&p.db)?;
        let account = destination_id(&json!({"provider":"gdrive","accountId":"same-account"}))?;
        let original = drive_checkpoint_key(&account, "original");
        let replacement = drive_checkpoint_key(&account, "replacement");
        // Lose the original folder after reserving bytes but before receiving an ACK.
        pending_schema(&p)?;
        journal.capture_local()?;
        let old_stream = stream_id("device", &original);
        assert!(stage_next(&p, &old_stream, &original, &mut 0)?);

        let transfer = |key: &str| -> Result<()> {
            let cloud = TestCloud::default();
            let stream = stream_id("device", key);
            transfer_metadata(&p, &cloud, &stream, key)?;
            assert_eq!(cloud.0.borrow().len(), 1);
            assert_eq!(get(&p, &state_key(key, "seq"), V::Null)?, 1);
            assert!(journal.outgoing(key)?.is_empty());
            Ok(())
        };
        transfer(&replacement)?;
        let reserved: String = p.db.query_row(
            "SELECT stream FROM byos_pending WHERE destination=?",
            [&original],
            |r| r.get(0),
        )?;
        assert_eq!(reserved, old_stream);
        assert!(!journal.outgoing(&original)?.is_empty());
        transfer(&original)?;
        assert!(get(&p, &state_key(&account, "seq"), V::Null)?.is_null());
        Ok(())
    }

    #[test]
    fn retry_finishes_reserved_bytes_before_new_edits() -> Result<()> {
        let root = tempfile::tempdir()?;
        let cloud = TestCloud::default();
        {
            let p = ps_db::Partition::open(root.path(), "device")?;
            p.db.execute_batch(
                "CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
            INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note','first',1)",
            )?;
            pending_schema(&p)?;
            Journal::open(&p.db)?.capture_local()?;
            assert!(stage_next(&p, "stream", "dest", &mut 0)?);
            let segment =
                p.db.query_row("SELECT path,bytes FROM byos_pending", [], |r| {
                    Ok(Segment {
                        path: r.get(0)?,
                        bytes: r.get(1)?,
                    })
                })?;
            segment.upload(&cloud)?;
            // Lose the process after PUT and before replay/checkpoint.
        }
        let p = ps_db::Partition::open(root.path(), "device")?;
        p.db.execute("UPDATE marks SET note='second'", [])?;
        flush_pending(&p, &cloud, "stream", "dest", true)?;
        assert_eq!(get(&p, &state_key("dest", "seq"), V::Null)?, 1);
        Journal::open(&p.db)?.capture_local()?;
        assert!(stage_next(&p, "stream", "dest", &mut 0)?);
        flush_pending(&p, &cloud, "stream", "dest", false)?;
        assert!(!stage_next(&p, "stream", "dest", &mut 0)?);
        let files = cloud.0.borrow();
        assert_eq!(files.len(), 2);
        for (i, (path, body)) in files.iter().enumerate() {
            assert!(path.starts_with(&format!("vault/journals/stream/1-{}-", i + 1)));
            assert_eq!(
                serde_json::from_slice::<V>(body)?["row"]["note"],
                ["first", "second"][i]
            );
        }
        assert_eq!(
            p.db.query_row("SELECT count(*) FROM journal_heads", [], |r| r
                .get::<_, usize>(0))?,
            2
        );
        Ok(())
    }

    #[test]
    fn linked_original_is_frozen_verified_and_never_exports_its_path() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut p = ps_db::Partition::open(&root.path().join("library"), "device")?;
        let source = root.path().join("linked.txt");
        std::fs::write(&source, "original text")?;
        let id = ps_importer::import(&mut p, &source, ps_importer::Mode::Link)?;
        let mut omitted = Omissions::default();
        let open = |uri: &str| -> Result<std::fs::File> { Ok(std::fs::File::open(uri)?) };
        let book = originals(&p)?.pop().context("linked book")?;
        let frozen = verified_original(&p, &book, &mut omitted, open)?.context("readable")?;
        std::fs::write(&source, "modified text")?;
        assert_eq!(std::fs::read(frozen.path())?, b"original text");
        let mut archive = Vec::new();
        Journal::open(&p.db)?.export(&mut archive, &[frozen.path()])?;
        assert!(!String::from_utf8_lossy(&archive).contains(root.path().to_str().unwrap()));
        assert!(verified_original(&p, &book, &mut omitted, open)?.is_none());
        p.db.execute(
            "UPDATE file_bindings SET status='permission_lost' WHERE book_id=?",
            [&id],
        )?;
        let inaccessible = originals(&p)?.pop().unwrap();
        assert!(
            verified_original(&p, &inaccessible, &mut omitted, |_| panic!("lost grant"))?.is_none()
        );
        let mut report = json!({});
        omitted.report(&mut report);
        assert_eq!(
            report,
            json!({"omittedBookFiles":2,"omissionReasons":{"changed":1,"permission_lost":1}})
        );
        p.db.execute(
            "UPDATE local_books SET status='taken_down' WHERE id=?",
            [&id],
        )?;
        assert!(originals(&p)?.is_empty());
        Ok(())
    }

    #[test]
    fn restore_counts_committed_edits_only_and_ignores_validation_probes() -> Result<()> {
        let root = tempfile::tempdir()?;
        let p = ps_db::Partition::open(root.path(), "device")?;
        p.db.execute(
            "INSERT INTO marks(id,kind,note,updated_at) VALUES('old','note','before',1)",
            [],
        )?;
        track_restore(&p.db)?;
        p.db.execute_batch(
            "SAVEPOINT probe;
            INSERT INTO marks(id,kind,note,updated_at) VALUES('discard','note','probe',1);
            ROLLBACK TO probe; RELEASE probe;
            UPDATE marks SET note='after'; UPDATE marks SET updated_at=2;
            INSERT INTO shelves(id,name,sort_order,created_at) VALUES('s','group',1,1);
            UPDATE shelves SET deleted_at=1;",
        )?;
        assert_eq!(restored_counts(&p.db, &Default::default())?, [0, 1, 0]);
        stop_tracking(&p.db)?;
        Ok(())
    }

    #[test]
    fn damaged_book_does_not_prevent_other_imports_or_retry() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut src = ps_db::Partition::open(&root.path().join("src"), "device")?;
        let mut dst = ps_db::Partition::open(&root.path().join("dst"), "device")?;
        let first = root.path().join("first.txt");
        let second = root.path().join("second.txt");
        let third = root.path().join("third.txt");
        for (path, bytes) in [
            (&first, "first book"),
            (&second, "second book"),
            (&third, "third book"),
        ] {
            std::fs::write(path, bytes)?;
            ps_importer::import(&mut src, path, ps_importer::Mode::Copy)?;
        }
        let journal = Journal::open(&src.db)?;
        let mut archive = Vec::new();
        journal.export(&mut archive, &[&first, &second, &third])?;
        let mut damaged = archive.clone();
        let offset = damaged
            .windows(11)
            .rposition(|s| s == b"second book")
            .context("book")?;
        damaged[offset] ^= 1;
        let partial = restore_backup(&mut dst, damaged.as_slice())?;
        assert_eq!(partial["booksRestored"], 2);
        assert_eq!(partial["booksFailed"], 1);
        assert_eq!(partial["failedBookIds"].as_array().unwrap().len(), 1);
        assert_eq!(
            restore_backup(&mut dst, archive.as_slice())?["booksRestored"],
            1
        );
        assert_eq!(
            restore_backup(&mut dst, archive.as_slice())?["booksRestored"],
            0
        );
        assert_eq!(
            dst.db
                .query_row("SELECT count(*) FROM journal_restore_failures", [], |r| {
                    r.get::<_, usize>(0)
                })?,
            0
        );
        Ok(())
    }

    #[test]
    fn backup_export_recognizes_picker_and_publish_cancellation_only() -> Result<()> {
        for message in [
            "save_cancelled",
            "cancelled",
            "Backup export cancelled",
            "plugin rejected invoke: Backup export cancelled",
        ] {
            let error = anyhow::anyhow!(message).context("backup export");
            assert_eq!(backup_export_error(error)?, json!({"cancelled":true}));
        }
        let failure = anyhow::anyhow!("no space left on device");
        assert!(
            backup_export_error(
                anyhow::Error::new(std::io::Error::other("save_cancelled")).context("publish")
            )
            .is_err()
        );
        assert!(backup_export_error(std::io::Error::other("cancelled").into()).is_err());
        assert!(backup_export_error(anyhow::anyhow!("write failed: cancelled")).is_err());
        assert!(backup_export_error(anyhow::anyhow!("disk error").context("cancelled")).is_err());
        assert_eq!(
            backup_export_error(failure).unwrap_err().to_string(),
            "no space left on device"
        );
        Ok(())
    }

    #[test]
    fn backup_ticket_binds_a_frozen_file_and_cancel_releases_it() -> Result<()> {
        let t = tempfile::tempdir()?;
        let src = ps_db::Partition::open(&t.path().join("a"), "device")?;
        let mut dst = ps_db::Partition::open(&t.path().join("b"), "device")?;
        src.db.execute(
            "INSERT INTO marks(id,kind,note,updated_at) VALUES('a','note','first',0)",
            [],
        )?;
        let path = t.path().join("test.psv3");
        Journal::open(&src.db)?.export(std::fs::File::create(&path)?, &[])?;
        let mut ui = BackupSession::default();
        let preview = json!({"action":"preview"});
        let pick = || Ok(Some(std::fs::File::open(&path)?));
        let first = ui.handle(&mut dst, &preview, pick)?;
        assert_eq!(first["preview"]["marks"], 1);
        let cancel = json!({"action":"cancel","ticket":first["ticket"]});
        let cancelled = json!({"restored":false,"cancelled":true});
        assert_eq!(ui.handle(&mut dst, &cancel, || unreachable!())?, cancelled);
        assert!(ui.pending.is_none());
        let second = ui.handle(&mut dst, &preview, pick)?;
        ui.handle(&mut dst, &cancel, || unreachable!())?;
        assert!(ui.pending.is_some());
        std::fs::write(path, "substitute")?;
        let apply = json!({"action":"restore","ticket":second["ticket"]});
        assert_eq!(
            ui.handle(&mut dst, &apply, || unreachable!())?["marksRestored"],
            1
        );
        assert!(ui.handle(&mut dst, &apply, || unreachable!()).is_err());
        assert_eq!(ui.handle(&mut dst, &preview, || Ok(None))?, cancelled);
        Ok(())
    }

    #[test]
    fn zip_limit_cannot_turn_trailing_data_into_clean_eof() {
        let mut reader = ZipMember {
            inner: &b"PSV3extra"[..],
            remaining: 4,
        };
        assert!(reader.read_to_end(&mut Vec::new()).is_err());
    }
}
