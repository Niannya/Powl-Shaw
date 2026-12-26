use crate::{commands::*, native, reader};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ps_api_client::ApiClient;
use ps_keystore::KeyStore;
use ps_sync_byos::{
    Cloud, CloudBackend, Credentials, GoogleDriveRemote, Journal, MAX_BACKUP_EXPANDED,
    MAX_BACKUP_INPUT, MAX_BACKUP_RATIO, MAX_SEGMENT, Remote, Segment,
};
use rusqlite::{OptionalExtension, params};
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

    fn exchange(&self, nonce: &str, expires_at_ms: i64) -> Result<u64> {
        let mut attempt = self.attempt()?;
        // A mobile deep link may relaunch the process. Only the verified,
        // unexpired database row can resume a login in a fresh process.
        if self.generation.load(Ordering::Acquire) == 0 && attempt.is_none() {
            *attempt = Some(Attempt {
                nonce: nonce.to_owned(),
                expires_at_ms,
                callback: None,
            });
        }
        let active = attempt
            .as_mut()
            .filter(|a| a.nonce == nonce && a.expires_at_ms == expires_at_ms)
            .ok_or_else(invalid_state)?;
        active.callback = None;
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
            "授权完成，请返回破晓应用。"
        } else {
            "授权未完成，请返回破晓应用。"
        };
        let body = format!(
            r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>破晓 · Google Drive 授权</title></head><body><main><h1>{message}</h1></main></body></html>"#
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

fn clear_pending(p: &ps_db::Partition) -> Result<()> {
    p.db.execute("DELETE FROM client_settings WHERE key=?", [PKCE_KEY])?;
    Ok(())
}

pub(crate) fn start_auth(c: &Client, app: &AppHandle, generation: u64) -> Result<V> {
    let state = app.state::<crate::State>();
    let auth = &state.drive_auth;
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
            "verifier":verifier, "nonce":nonce, "returnTo":return_to, "createdAtMs":created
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
        clear_pending(&c.personal)?;
    }
    started
}

fn pending_expiry(state: &V, at: i64) -> Option<i64> {
    let created = state["createdAtMs"].as_i64()?;
    let expiry = created.checked_add(AUTH_TIMEOUT.as_millis() as i64)?;
    (created..expiry).contains(&at).then_some(expiry)
}

fn cancel_auth(p: &ps_db::Partition, nonce: &str) -> Result<V> {
    // The pre-lock gate already stopped any matching in-flight exchange. A
    // delayed cancel must also match the persisted attempt before deleting it.
    if !nonce.is_empty() && get(p, PKCE_KEY, V::Null)?["nonce"] == nonce {
        clear_pending(p)?;
    }
    Ok(V::Null)
}

fn take_verifier(
    p: &ps_db::Partition,
    auth: &DriveAuth,
    nonce: &str,
    code: &str,
    at: i64,
) -> Result<(String, u64)> {
    let state = get(p, PKCE_KEY, V::Null)?;
    ensure!(
        !nonce.is_empty() && state["nonce"] == nonce && valid_result(code),
        invalid_state()
    );
    let Some(expires_at_ms) = pending_expiry(&state, at) else {
        auth.invalidate(Some(nonce))?;
        clear_pending(p)?;
        return Err(invalid_state().into());
    };
    let verifier = nonempty(&state, "verifier").ok_or_else(invalid_state)?;
    let generation = auth.exchange(nonce, expires_at_ms)?;
    clear_pending(p)?;
    Ok((verifier.to_owned(), generation))
}

fn take_pending_callback(p: &ps_db::Partition, app: &AppHandle) -> Result<V> {
    let state = get(p, PKCE_KEY, V::Null)?;
    let Some(nonce) = nonempty(&state, "nonce") else {
        return Ok(json!({"url": null}));
    };
    let runtime = app.state::<crate::State>();
    let auth = &runtime.drive_auth;
    if pending_expiry(&state, now_ms()).is_none() {
        auth.invalidate(Some(nonce))?;
        clear_pending(p)?;
        return Ok(json!({"url": null}));
    }
    if !auth.accepts_callback(nonce) {
        return Ok(json!({"url": null}));
    }
    let url = match auth.take_callback(nonce)? {
        Some(url) => Some(url),
        None => native::take_pending_oauth(app, Some(nonce))?,
    };
    Ok(json!({"url": url}))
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
    let (verifier, generation) = take_verifier(&c.personal, auth, text(args, "nonce")?, code, at)?;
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
    auth.commit(generation, || {
        c.vault
            .set(CONFIG_KEY, &config.to_string())
            .context("vault_error")
    })?;
    Ok(connected("gdrive", email.unwrap_or("Google Drive"), args))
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
    if config["provider"] == "gdrive" {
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
    let creds = match text(config, "provider")? {
        "webdav" => Credentials::Basic(user, secret),
        "s3" => {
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
        }
        _ => anyhow::bail!("OAuth authorization required"),
    };
    Ok(CloudBackend::WebDavOrS3(Remote::new(&endpoint, creds)?))
}
fn destination_id(config: &V) -> Result<String> {
    if config["provider"] == "gdrive" {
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

// A remote book may legitimately have no original. The transports currently
// report missing keys as untyped errors. Propagate every other failure so a
// failed refresh, vault write or download cannot advance lastSyncAt.
fn original_available(marker: Result<Vec<u8>>, identity: &str) -> Result<bool> {
    match marker {
        Ok(bytes) => {
            ensure!(bytes == identity.as_bytes(), "original identity mismatch");
            Ok(true)
        }
        Err(error) => match error.to_string().as_str() {
            "Drive object not found" | "cloud HTTP 404 Not Found" => Ok(false),
            _ => Err(error),
        },
    }
}

fn sync_originals(
    p: &mut ps_db::Partition,
    remote: &CloudBackend,
    device: &str,
    destination: &str,
) -> Result<()> {
    remote.collection("vault/books/")?;
    let bindings=p.db.prepare("SELECT stable_identity,relative_path,format FROM local_books b LEFT JOIN assets a ON a.book_id=b.id AND a.kind='source_book' WHERE b.source_kind='local' AND (b.availability='missing' OR a.state='ready')")?
        .query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,String>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    for (identity, path, format) in bindings {
        let Some((hash, len)) = identity
            .strip_prefix("sha256:")
            .and_then(|s| s.split_once(':'))
        else {
            continue;
        };
        ensure!(hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()));
        let size = len.parse::<usize>()?;
        ensure!(size > 0 && size <= ps_importer::MAX as usize);
        let prefix = format!("vault/books/{hash}/");
        let completed = format!("uploaded:{destination}:{device}:{hash}");
        if let Some(rel) = path {
            if get(p, &completed, V::Null)? == true {
                continue;
            }
            let path = reader::confined(&p.dir, &rel)?;
            ensure!(path.starts_with(p.dir.join("originals")));
            let mut file = std::fs::File::open(path)?;
            let mut digest = Sha256::new();
            ensure!(
                std::io::copy(&mut file, &mut digest)? == size as u64
                    && format!("{:x}", digest.finalize()) == hash
            );
            std::io::Seek::rewind(&mut file)?;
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
            if !matches!(
                format.as_str(),
                "EPUB" | "FIXED_EPUB" | "TXT" | "CBZ" | "ZIP" | "AZW3" | "MOBI" | "MD"
            ) {
                continue;
            }
            if !original_available(remote.get(&format!("{prefix}complete")), &identity)? {
                continue;
            }
            let ext = if format == "FIXED_EPUB" {
                "EPUB"
            } else {
                &format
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
            ps_importer::import(p, tmp.path(), ps_importer::Mode::Copy)?;
            set(p, &completed, &json!(true))?;
        }
    }
    Ok(())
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

fn stage_next(p: &ps_db::Partition, stream: &str, destination: &str) -> Result<bool> {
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
    let pending = journal.outgoing(destination)?;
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
    tx.commit()?;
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
    // A successful PUT may have lost its response. put_new also verifies
    // existing bytes on precondition failure if GET is unavailable.
    if retry && let Ok(bytes) = remote.get(&segment.path) {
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

fn upload(
    p: &mut ps_db::Partition,
    remote: &CloudBackend,
    status: &mut V,
    destination: &str,
) -> Result<()> {
    let journal = Journal::open(&p.db)?;
    let device = get(p, "device", json!(id()))?;
    set(p, "device", &device)?;
    let device = device.as_str().context("device")?;
    let stream_device_key = state_key(destination, "streamDevice");
    let stream_device = get(p, &stream_device_key, json!(stream_id(device, destination)))?;
    set(p, &stream_device_key, &stream_device)?;
    let stream_device = stream_device.as_str().context("stream device")?;
    for dir in [
        "vault/",
        "vault/journals/",
        &format!("vault/journals/{stream_device}/"),
    ] {
        remote.collection(dir)?;
    }
    pending_schema(p)?;
    flush_pending(p, remote, stream_device, destination, true)?;
    journal.capture_local()?;
    while stage_next(p, stream_device, destination)? {
        flush_pending(p, remote, stream_device, destination, false)?;
    }
    let mut keys = remote.list("vault/journals/")?;
    for dir in keys.clone().iter().filter(|k| k.ends_with('/')) {
        keys.extend(remote.list(dir)?)
    }
    keys.retain(|s| s.ends_with(".ndjson"));
    keys.sort_by_key(|k| {
        k.rsplit('/')
            .next()
            .and_then(|f| f.split('-').nth(1))
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
    });
    keys.dedup();
    for key in keys {
        if key.starts_with(&format!("vault/journals/{stream_device}/")) {
            continue;
        }
        if let Some((device, name)) = key
            .strip_prefix("vault/journals/")
            .and_then(|s| s.split_once('/'))
        {
            let mut fields = name.split('-');
            if let (Some(epoch),Some(seq),Some(hash))=(fields.next(),fields.next(),fields.next().and_then(|v|v.strip_suffix(".ndjson"))) &&
                p.db.query_row("SELECT EXISTS(SELECT 1 FROM journal_heads WHERE device=? AND epoch=? AND seq=? AND digest=?)",rusqlite::params![device,epoch,seq,hash],|r|r.get::<_,bool>(0))?{continue}
        }
        let bytes = remote.get(&key)?;
        let tx = p.db.unchecked_transaction()?;
        journal.replay_in(&tx, &key, &bytes, Some(destination))?;
        tx.commit()?;
    }
    journal.apply_cloud()?;
    status["conflicts"] = serde_json::to_value(journal.pending_conflicts()?)?;
    status["pendingOps"] = json!(journal.queued()?);
    if status["syncBookFiles"] == true {
        sync_originals(p, remote, device, destination)?;
    }
    status["lastSyncAt"] = json!(now());
    Ok(())
}
// Count rows by identity, including a missing book repaired by this archive.
// Net table sizes undercount when the same backup also carries tombstones.
fn library_state(p: &ps_db::Partition) -> Result<std::collections::HashSet<(usize, String, bool)>> {
    let mut stmt=p.db.prepare("SELECT 0,id,availability='ready' FROM local_books
      WHERE source_kind IN ('local','personal_cloud') AND availability!='quarantine' AND status!='taken_down'
      UNION ALL SELECT 1,id,1 FROM marks WHERE state='active'
      UNION ALL SELECT 2,id,1 FROM shelves WHERE deleted_at IS NULL")?;
    Ok(stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?)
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

pub(crate) fn restore_backup(p: &mut ps_db::Partition, file: impl Read) -> Result<V> {
    use std::io::{BufReader, Seek};
    ensure!(p.scope == "device");
    let before = library_state(p)?;
    let mut input = BufReader::new(file);
    // The native export is a streaming PSV3 archive. A ZIP may wrap exactly one
    // such archive. No entry names are ever extracted onto the filesystem.
    let mut magic = [0; 4];
    input.read_exact(&mut magic)?;
    let stream = magic.as_slice().chain(input);
    let report = if &magic == b"PSV3" {
        ps_sync_byos::restore_library_report(p, stream)?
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
        ps_sync_byos::restore_library_report(
            p,
            BufReader::new(ZipMember {
                inner: member,
                remaining: expanded,
            }),
        )?
    };
    let conflicts = report.conflicts;
    let failed = report
        .failed_book_ids
        .into_iter()
        .collect::<std::collections::BTreeSet<_>>();
    let mut added = [0usize; 3];
    for (kind, id, _) in library_state(p)?.difference(&before) {
        if *kind == 0 && failed.contains(id) {
            continue;
        }
        added[*kind] += 1;
    }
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

pub fn execute(c: &mut Client, name: &str, a: &V, app: &AppHandle) -> Result<V> {
    match name {
        "byos_gdrive_take_pending_callback" => return take_pending_callback(&c.personal, app),
        "byos_gdrive_cancel_auth" => return cancel_auth(&c.personal, text(a, "nonce")?),
        // A provider switch retires PKCE even when the new configuration is invalid.
        "byos_configure" | "byos_disconnect" => clear_pending(&c.personal)?,
        _ => {}
    }
    if name == "backup_import_local" {
        let Some(file) = native::pick_backup(app)? else {
            return Ok(json!({"restored":false,"cancelled":true}));
        };
        return restore_backup(&mut c.personal, file);
    }
    let p = &c.personal;
    let mut status = get(p, "byos", empty())?;
    {
        let journal = Journal::open(&p.db)?;
        status["conflicts"] = serde_json::to_value(journal.pending_conflicts()?)?;
        status["pendingOps"] = json!(journal.queued()?);
    }
    match name {
        "backup_export_local" => {
            let filename = format!("powlshaw-{}.psv3", &now()[..10]);
            let mut out = native::backup_file(app, &filename)?;
            let mut original = vec![];
            if a["includeOriginals"] == true {
                for path in p.db.prepare("SELECT relative_path FROM assets WHERE kind='source_book' AND state='ready'")?.query_map([],|r|r.get::<_,String>(0))?{
 let path=reader::confined(&p.dir,&path?)?;ensure!(path.starts_with(p.dir.join("originals")));original.push(path)
 }
            }
            Journal::open(&p.db)?.export(
                &mut out,
                &original.iter().map(|p| p.as_path()).collect::<Vec<_>>(),
            )?;
            out.flush()?;
            return Ok(json!({"filename":filename,"bytes":out.metadata()?.len()}));
        }
        "byos_get_status" => return Ok(status),
        "byos_gdrive_finish_auth" => {
            status = finish_auth(c, a, &app.state::<crate::State>().drive_auth)?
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
                c.vault
                    .set(CONFIG_KEY, &input.to_string())
                    .context("vault_error")?;
            }
        }
        "byos_test_connection" => {
            let input = &a["input"];
            let started = std::time::Instant::now();
            let result = (|| -> Result<()> {
                if input["provider"] == "gdrive" {
                    let config = stored_config(&c.vault)?;
                    ensure!(config["provider"] == "gdrive");
                    cloud(app, &config)?.test_connection()
                } else {
                    cloud(app, input)?.test_connection()
                }
            })();
            let latency = started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64;
            let message = match &result {
                Ok(()) => format!("连接成功（{latency} ms）"),
                Err(error)
                    if error.to_string().contains("401") || error.to_string().contains("403") =>
                {
                    "账号或应用密码不正确".to_owned()
                }
                Err(_) => "无法连接到服务器地址，请检查网络或链接".to_owned(),
            };
            return Ok(json!({"ok":result.is_ok(),"message":message,"latencyMs":latency}));
        }
        "byos_disconnect" => {
            c.vault.remove(CONFIG_KEY).context("vault_error")?;
            status = empty();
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
            upload(&mut c.personal, &remote, &mut status, &checkpoint_key)?;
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
            status["conflicts"] = serde_json::to_value(journal.pending_conflicts()?)?;
            status["pendingOps"] = json!(journal.queued()?);
        }
        _ => anyhow::bail!("operation"),
    }
    set(&c.personal, "byos", &status)?;
    Ok(status)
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
            cancel_auth(&p, nonce)?;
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
        let (_, exchange) = take_verifier(&p, &auth, "current", "code", created)?;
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
            let exchange = auth.exchange("first", i64::MAX)?;
            let new = auth.before_lock(command, &V::Null)?.unwrap();
            assert_ne!(old, new);
            assert!(auth.begin(old, "first", i64::MAX).is_err());
            auth.begin(new, "second", i64::MAX)?;
            assert!(
                auth.commit(exchange, || panic!("stale exchange persisted"))
                    .is_err()
            );
            let current = auth.exchange("second", i64::MAX)?;
            auth.commit(current, || Ok(()))?;
            assert!(auth.commit(current, || panic!("double commit")).is_err());
        }
        Ok(())
    }

    #[test]
    fn exchange_cannot_commit_after_the_deadline() -> Result<()> {
        let auth = DriveAuth::default();
        let exchange = auth.exchange("resumed", 1)?;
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
        for missing in ["Drive object not found", "cloud HTTP 404 Not Found"] {
            assert!(!original_available(Err(anyhow::anyhow!(missing)), "book")?);
        }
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
            self.0.borrow().get(key).cloned().context("missing")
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
    fn replaced_drive_root_gets_its_own_first_segment() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let p = ps_db::Partition::open(dir.path(), "device")?;
        prepare(&p)?;
        pending_schema(&p)?;
        p.db.execute(
            "INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note','first',1)",
            [],
        )?;
        let journal = Journal::open(&p.db)?;
        journal.capture_local()?;
        let account = destination_id(&json!({"provider":"gdrive","accountId":"same-account"}))?;
        let cloud = TestCloud::default();
        for folder in ["original", "replacement"] {
            let key = drive_checkpoint_key(&account, folder);
            let stream = stream_id("device", &key);
            assert!(stage_next(&p, &stream, &key)?);
            flush_pending(&p, &cloud, &stream, &key, false)?;
            assert_eq!(get(&p, &state_key(&key, "seq"), V::Null)?, 1);
            assert!(journal.outgoing(&key)?.is_empty());
        }
        assert_eq!(cloud.0.borrow().len(), 2);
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
            assert!(stage_next(&p, "stream", "dest")?);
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
        assert!(stage_next(&p, "stream", "dest")?);
        flush_pending(&p, &cloud, "stream", "dest", false)?;
        assert!(!stage_next(&p, "stream", "dest")?);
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
    fn zip_limit_cannot_turn_trailing_data_into_clean_eof() {
        let mut reader = ZipMember {
            inner: &b"PSV3extra"[..],
            remaining: 4,
        };
        assert!(reader.read_to_end(&mut Vec::new()).is_err());
    }
}
