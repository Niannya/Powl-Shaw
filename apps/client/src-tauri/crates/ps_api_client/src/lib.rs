mod routes;
use anyhow::{Context, Result, ensure};
use ps_db::Partition;
use ps_reader_host::ReaderHost;
use reqwest::{
    Method,
    blocking::{Client, RequestBuilder, Response},
    redirect::Policy,
};
pub use routes::ROUTES;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    io::Read,
    net::IpAddr,
    time::{Duration, Instant},
};

/// Canonical API origin used when the user has not selected a mirror.
pub const DEFAULT_BASE_URL: &str = "https://powlshaw.com";

fn public_literal(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            !v4.is_private()
                && !v4.is_loopback()
                && !v4.is_link_local()
                && !v4.is_documentation()
                && !matches!(
                    v4.octets(),
                    [0 | 224.., ..] | [100, 64..=127, ..] | [198, 18..=19, ..]
                )
        }
        IpAddr::V6(v6) => {
            // Include mapped and IPv4-compatible addresses in the local-address ban.
            v6.to_ipv4().is_none()
                && !v6.is_unique_local()
                && !v6.is_unicast_link_local()
                && !v6.is_multicast()
                && !matches!(v6.segments(), [0x64, 0xff9b, ..] | [0x2002, ..])
        }
    }
}

/// Validate the original authority before URL parsing can erase path segments,
/// empty userinfo or control characters. Return a canonical HTTPS origin.
pub fn normalize_base_url(input: &str) -> Result<String> {
    let authority = input.strip_prefix("https://").context("invalid_base_url")?;
    let authority = authority.strip_suffix('/').unwrap_or(authority);
    ensure!(
        !authority.is_empty()
            && authority.len() <= 1024
            && !authority.contains(['/', '\\', '@', '?', '#', '%'])
            && !authority.ends_with(':')
            && !authority
                .chars()
                .any(|c| c.is_control() || c.is_whitespace()),
        "invalid_base_url"
    );
    let url = reqwest::Url::parse(input).map_err(|_| anyhow::anyhow!("invalid_base_url"))?;
    let host = url.host_str().context("invalid_base_url")?;
    let host = host.strip_suffix('.').unwrap_or(host);
    let valid = match host.trim_matches(['[', ']']).parse::<IpAddr>() {
        Ok(ip) => public_literal(ip),
        Err(_) => {
            !host.eq_ignore_ascii_case("localhost")
                && !host.ends_with(".localhost")
                && host.len() <= 253
                && host.split('.').all(|label| {
                    (1..=63).contains(&label.len())
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
        }
    };
    ensure!(valid && url.port() != Some(0), "invalid_base_url");
    Ok(url.origin().ascii_serialization())
}

const MAX_ERROR_BYTES: usize = 64 << 10;
const MAX_RETRY_SECONDS: u64 = 3600;

/// Only public diagnostics cross the transport boundary. Never retain error bodies.
#[derive(Debug)]
pub struct HttpFailure {
    pub status: reqwest::StatusCode,
    pub code: String,
    pub retry_after_sec: Option<u64>,
}

impl HttpFailure {
    pub fn rate_limited(&self) -> bool {
        self.status == reqwest::StatusCode::TOO_MANY_REQUESTS || self.code == "rate_limited"
    }

    fn parse(status: reqwest::StatusCode, body: &serde_json::Value, header: Option<&str>) -> Self {
        let error = &body["error"];
        let code = error["code"]
            .as_str()
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 64
                    && s.as_bytes()[0].is_ascii_lowercase()
                    && s.bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
            })
            .unwrap_or(match status.as_u16() {
                401 => "unauthorized",
                403 => "forbidden",
                408 => "timeout",
                429 => "rate_limited",
                500..=599 => "internal_error",
                _ => "request_failed",
            });
        let retry_after_sec = error["retryAfterSec"]
            .as_u64()
            .or_else(|| {
                let value = header?.trim();
                if !(1..=20).contains(&value.len()) || !value.bytes().all(|b| b.is_ascii_digit()) {
                    return None;
                }
                value.parse::<u64>().ok()
            })
            .map(|s| s.min(MAX_RETRY_SECONDS));
        Self {
            status,
            code: code.to_owned(),
            retry_after_sec,
        }
    }
}

impl std::fmt::Display for HttpFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.rate_limited() {
            f.write_str("rate_limited")?;
            if let Some(seconds) = self.retry_after_sec {
                write!(f, ":{seconds}")?;
            }
            Ok(())
        } else {
            f.write_str(&self.code)
        }
    }
}

impl std::error::Error for HttpFailure {}

/// Stable transport codes for IPC and offline decisions. A rejected application
/// request (including an HTTP 4xx) must never look like a cacheable outage.
pub fn network_error_code(error: &anyhow::Error) -> Option<&'static str> {
    if let Some(failure) = error.downcast_ref::<HttpFailure>() {
        return (failure.status.is_server_error() && !failure.rate_limited())
            .then_some("unavailable");
    }
    let mut network = false;
    for cause in error.chain() {
        if let Some(e) = cause.downcast_ref::<reqwest::Error>() {
            if let Some(status) = e.status() {
                return status.is_server_error().then_some("unavailable");
            }
            if e.is_builder() {
                return None;
            }
            network = true;
            if e.is_timeout() {
                return Some("timeout");
            }
        }
        if let Some(e) = cause.downcast_ref::<std::io::Error>() {
            if e.kind() == std::io::ErrorKind::TimedOut {
                return Some("timeout");
            }
            // Only transport I/O qualifies. Disk and database errors must propagate.
            network |= matches!(
                e.kind(),
                std::io::ErrorKind::ConnectionReset
                    | std::io::ErrorKind::ConnectionAborted
                    | std::io::ErrorKind::BrokenPipe
                    | std::io::ErrorKind::NotConnected
                    | std::io::ErrorKind::UnexpectedEof
            ) || e
                .get_ref()
                .is_some_and(|inner| inner.is::<reqwest::Error>());
            if e.get_ref()
                .and_then(|source| source.downcast_ref::<reqwest::Error>())
                .is_some_and(reqwest::Error::is_timeout)
            {
                return Some("timeout");
            }
        }
        if network {
            // reqwest exposes no separate resolver or TLS error kind.
            let message = cause.to_string().to_ascii_lowercase();
            if ["certificate", "tls", "ssl", "unknownissuer"]
                .iter()
                .any(|s| message.contains(s))
            {
                return Some("tls");
            }
            if [
                "dns",
                "lookup address",
                "name or service not known",
                "no such host",
            ]
            .iter()
            .any(|s| message.contains(s))
            {
                return Some("dns");
            }
        }
    }
    network.then_some("network_error")
}

const GET_BACKOFF_MS: [u64; 2] = [350, 900];

fn retry_status(status: reqwest::StatusCode) -> bool {
    matches!(status.as_u16(), 502..=504)
}

/// Retry a bodyless GET, including failures while reading the response. Each
/// attempt must decode into fresh, disposable state. Never replay a write.
pub fn send_get_with_retry<T>(
    builder: RequestBuilder,
    mut read: impl FnMut(Response) -> Result<T>,
) -> Result<T> {
    let (client, request) = builder.build_split();
    let request = request.map_err(reqwest::Error::without_url)?;
    ensure!(
        request.method() == Method::GET && request.body().is_none(),
        "expected GET"
    );
    for delay in GET_BACKOFF_MS {
        let result = client.execute(request.try_clone().context("unrepeatable GET")?);
        let error = match result {
            Ok(response) if retry_status(response.status()) => None,
            Ok(response) if !response.status().is_success() => return read(response),
            Ok(response) => match read(response) {
                Ok(value) => return Ok(value),
                Err(error) => Some(error),
            },
            Err(error) => Some(error.without_url().into()),
        };
        if let Some(error) = error
            && !matches!(
                network_error_code(&error),
                Some("timeout" | "network_error")
            )
        {
            return Err(error);
        }
        std::thread::sleep(Duration::from_millis(delay));
    }
    read(
        client
            .execute(request)
            .map_err(reqwest::Error::without_url)?,
    )
}

/// Bound non-success replies independently of the endpoint's success payload size.
/// A truncated gateway body must never erase an HTTP 429 or its retry header.
pub fn checked_response(mut response: Response) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let mut bytes = Vec::new();
    let body = if response
        .by_ref()
        .take((MAX_ERROR_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .is_ok()
        && bytes.len() <= MAX_ERROR_BYTES
    {
        serde_json::from_slice(&bytes).unwrap_or_default()
    } else {
        serde_json::Value::Null
    };
    let failure = HttpFailure::parse(status, &body, retry_header(&response));
    // IPC diagnostics downcast the transport error for its status. Keep
    // the public failure as context and discard the URL, including its query.
    match response.error_for_status_ref() {
        Err(error) => Err(anyhow::Error::new(error.without_url()).context(failure)),
        Ok(_) => Err(failure.into()),
    }
}

fn retry_header(response: &Response) -> Option<&str> {
    response
        .headers()
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()
}

pub fn read_json(response: Response, limit: usize) -> Result<serde_json::Value> {
    let mut response = checked_response(response)?;
    let mut bytes = Vec::new();
    response
        .by_ref()
        .take((limit as u64).saturating_add(1))
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= limit, "response too large");
    let body: serde_json::Value = serde_json::from_slice(&bytes)?;
    if body["ok"] == false {
        return Err(HttpFailure::parse(response.status(), &body, retry_header(&response)).into());
    }
    Ok(body)
}
const MAX_DENIAL_WRITE_ATTEMPTS: usize = 3;
pub struct ApiClient {
    client: Client,
    bearer: Option<String>,
    base_url: String,
}
impl ApiClient {
    pub fn new(token: Option<String>) -> Result<Self> {
        Self::with_client_version(token, env!("CARGO_PKG_VERSION"))
    }

    pub fn with_client_version(token: Option<String>, version: &str) -> Result<Self> {
        Self::with_base_url(token, version, DEFAULT_BASE_URL)
    }

    /// Use a validated mirror for registered routes only. Redirects remain disabled.
    pub fn with_base_url(token: Option<String>, version: &str, base_url: &str) -> Result<Self> {
        let base_url = normalize_base_url(base_url)?;
        ensure!(
            !version.is_empty()
                && version.len() <= 128
                && version
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b)),
            "invalid client version"
        );
        Ok(Self {
            client: Client::builder()
                .user_agent(format!("PowlShawClient/{version}"))
                .redirect(Policy::none())
                .https_only(true)
                .retry(reqwest::retry::never())
                .connect_timeout(Duration::from_secs(10))
                // The blocking client applies this timeout to reads as well.
                .timeout(Duration::from_secs(25))
                .tcp_keepalive(Duration::from_secs(30))
                .pool_idle_timeout(Duration::from_secs(45))
                .build()?,
            bearer: token,
            base_url,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn request(&self, method: &str, path: &str) -> Result<RequestBuilder> {
        let (_, _, auth) = ROUTES
            .iter()
            .find(|(m, p, _)| *m == method && *p == path)
            .context("unregistered operation")?;
        let mut req = self
            .client
            .request(
                Method::from_bytes(method.as_bytes())?,
                format!("{}{path}", self.base_url()),
            )
            .header("Cache-Control", "no-store");
        if *auth != "none" {
            if let Some(token) = self.bearer.as_ref().filter(|t| !t.is_empty()) {
                req = req.bearer_auth(token);
            } else {
                ensure!(*auth == "optional", "authentication required");
            }
        }
        Ok(req)
    }

    /// Measure one anonymous version request, without retry delays or credentials.
    /// Only a version string or a fixed diagnostic is exposed to the caller.
    pub fn probe_connection(&self) -> serde_json::Value {
        use serde_json::json;
        let start = Instant::now();
        let result = (|| -> Result<String> {
            let response = self
                .request("GET", "/api/app/version")?
                .timeout(Duration::from_secs(8))
                .send()
                .map_err(reqwest::Error::without_url)?;
            let body = read_json(response, 1 << 20)?;
            let version = body["latestVersion"]
                .as_str()
                .filter(|v| {
                    !v.is_empty()
                        && v.len() <= 128
                        && v.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
                })
                .context("invalid version response")?;
            Ok(version.to_owned())
        })();
        let mut report = match result {
            Ok(version) => json!({"ok":true,"serverVersion":version,"message":"连接成功"}),
            Err(error) => {
                let code = network_error_code(&error).unwrap_or("unavailable");
                let message = match code {
                    "timeout" => "连接超时，请稍后重试",
                    "dns" => "无法解析域名，请检查服务器地址",
                    "tls" => "无法验证服务器证书，请检查地址和系统时间",
                    "network_error" => "无法连接服务器，请检查网络",
                    _ => "服务器暂时不可用，请稍后重试",
                };
                json!({"ok":false,"errorCode":code,"message":message})
            }
        };
        report["baseUrl"] = json!(self.base_url());
        report["latencyMs"] = json!(start.elapsed().as_millis() as u64);
        report
    }

    pub fn status(&self, refs: &[Revision]) -> Result<StatusBatch> {
        ensure!((1..=100).contains(&refs.len()));
        let mut keys = HashSet::new();
        for r in refs {
            r.check()?;
            ensure!(keys.insert(r.book_ref.as_str()));
        }
        let response = self
            .request("POST", "/api/mobile/reading/status")?
            .json(&serde_json::json!({"books":refs}))
            .send()?;
        let body = read_json(response, 1 << 20)?;
        ensure!(
            body["version"] == "v3" && body["ok"] == true,
            "status rejected"
        );
        let batch: StatusBatch = serde_json::from_value(body["data"].clone())?;
        for item in &batch.books {
            item.check()?;
            ensure!(keys.remove(item.book_ref.as_str()));
        }
        ensure!(
            keys.is_empty()
                && batch.subscription.url.starts_with("wss://")
                && !batch.subscription.ticket.is_empty()
        );
        Ok(batch)
    }
}
fn validate(key: &str, n: u64) -> Result<()> {
    ensure!(key.trim() == key && (1..=256).contains(&key.chars().count()) && n <= 9007199254740991);
    Ok(())
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Revision {
    pub book_ref: String,
    pub revision: u64,
}
impl Revision {
    fn check(&self) -> Result<()> {
        validate(&self.book_ref, self.revision)
    }
}
#[derive(Deserialize, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum EventStatus {
    TakenDown,
    Restored,
}
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Event {
    pub book_ref: String,
    pub revision: u64,
    pub status: EventStatus,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Grant {
    pub url: String,
    pub ticket: String,
    pub expires_at: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatusBatch {
    pub books: Vec<BookState>,
    pub subscription: Grant,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BookState {
    pub book_ref: String,
    pub revision: u64,
    pub status: String,
    pub can_read: bool,
    pub enrolled: Option<bool>,
    pub soft_deleted: Option<bool>,
}
impl BookState {
    fn check(&self) -> Result<()> {
        validate(&self.book_ref, self.revision)?;
        if self.status == "taken_down" {
            ensure!(!self.can_read && self.enrolled.is_none() && self.soft_deleted.is_none());
        } else {
            ensure!(
                matches!(self.status.as_str(), "active" | "recruiting" | "concluded")
                    && self.enrolled.is_some()
                    && self.soft_deleted.is_some()
            );
            ensure!(
                !self.can_read
                    || self.enrolled == Some(true)
                    || (self.soft_deleted == Some(false) && self.status == "concluded")
            );
        }
        Ok(())
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Access {
    Readable(bool),
    Denied,
    TakenDown,
    AwaitingStatus,
}

#[derive(Default)]
pub struct Reconciler {
    heads: HashMap<String, (u64, Access)>,
    pending_purges: HashSet<String>,
    unpersisted_markers: HashSet<String>,
    denial_writer: Option<ps_db::DenialWriter>,
    retry_epoch: Option<u64>,
    cleanup_scheduled: bool,
}
impl Reconciler {
    /// Multiple sockets and foreground reads share one retry loop per generation.
    pub fn begin_retry(&mut self, epoch: u64) -> bool {
        if self.retry_epoch.is_some_and(|current| current >= epoch) {
            return false;
        }
        self.retry_epoch = Some(epoch);
        true
    }

    pub fn begin_cleanup(&mut self) -> bool {
        !std::mem::replace(&mut self.cleanup_scheduled, true)
    }

    pub fn end_cleanup(&mut self) {
        self.cleanup_scheduled = false;
    }

    pub fn purge_pending(&self, key: &str) -> bool {
        self.pending_purges.contains(key)
    }

    /// Bind before subscribing so accept_frame can journal without opening a
    /// full Partition. The shell already calls retry_purges before subscribing.
    pub fn bind_account(&mut self, account: &Partition) -> Result<()> {
        let writer = account.denial_writer()?;
        if let Some(bound) = &self.denial_writer {
            ensure!(bound == &writer, "reconciler account mismatch");
        } else {
            self.denial_writer = Some(writer);
        }
        Ok(())
    }

    fn take_down(
        &mut self,
        key: &str,
        revision: u64,
        host: &ReaderHost,
        denied: impl FnOnce(),
    ) -> Result<()> {
        host.revoke_book_immediately(key);
        self.heads.insert(key.into(), (revision, Access::TakenDown));
        self.pending_purges.insert(key.into());
        self.unpersisted_markers.insert(key.into());
        denied();
        self.retry_marker(key)
    }

    fn retry_marker(&mut self, key: &str) -> Result<()> {
        if !self.unpersisted_markers.contains(key) {
            return Ok(());
        }
        let writer = self
            .denial_writer
            .as_ref()
            .context("reconciler account is not bound")?;
        let mut last_error = None;
        for attempt in 0..MAX_DENIAL_WRITE_ATTEMPTS {
            match writer.record_taken_down(key) {
                Ok(()) => {
                    self.unpersisted_markers.remove(key);
                    return Ok(());
                }
                Err(error) => {
                    last_error = Some(error);
                    if attempt + 1 < MAX_DENIAL_WRITE_ATTEMPTS {
                        std::thread::sleep(Duration::from_millis(10 * (attempt as u64 + 1)));
                    }
                }
            }
        }
        Err(last_error.expect("bounded denial write attempts must run"))
    }

    /// A failed unlink may have already removed the local_books row. Keep the
    /// reference until the database and filesystem phases both complete.
    pub fn retry_purges(&mut self, account: &mut Partition) -> Result<()> {
        self.bind_account(account)?;
        let mut failure = None;
        for key in self.unpersisted_markers.clone() {
            if let Err(error) = self.retry_marker(&key) {
                failure = Some(error);
            }
        }
        for denial in account.list_denied_books()? {
            if denial.reason == "taken_down" {
                self.pending_purges.insert(denial.book_ref);
            }
        }
        self.pending_purges.retain(|key| {
            if self.unpersisted_markers.contains(key) {
                return true;
            }
            if let Err(error) = account.purge_taken_down_book(key) {
                failure = Some(error);
                true
            } else {
                false
            }
        });
        failure.map_or(Ok(()), Err)
    }

    pub fn may_install(&self, key: &str, revision: u64) -> bool {
        !self.pending_purges.contains(key)
            && self.heads.get(key).is_none_or(|&(n, access)| {
                n < revision || (n == revision && matches!(access, Access::Readable(_)))
            })
    }

    /// Called under the same lock as may_install and the download commit.
    pub fn installed(&mut self, key: &str, revision: u64, host: &ReaderHost) {
        // Equal revisions already have authenticated access and enrollment.
        // A download cannot grant either or undo a concurrent revocation.
        if !self.may_install(key, revision)
            || self.heads.get(key).is_some_and(|&(n, _)| n == revision)
        {
            return;
        }
        self.heads
            .insert(key.into(), (revision, Access::Readable(true)));
        host.authorize_after_reconciliation(key);
    }

    /// A restoration frame can only request a fresh, authenticated status.
    pub fn frame(
        &mut self,
        raw: &[u8],
        host: &ReaderHost,
        account: &mut Partition,
    ) -> Result<Option<Event>> {
        self.bind_account(account)?;
        let event = self.accept_frame(raw, host, |_| {})?;
        self.retry_purges(account)?;
        Ok(event)
    }

    /// Revoke immediately even when journaling fails. Keep the in-memory
    /// retry entry until all cleanup phases have succeeded.
    pub fn accept_frame(
        &mut self,
        raw: &[u8],
        host: &ReaderHost,
        denied: impl FnOnce(&str),
    ) -> Result<Option<Event>> {
        ensure!(raw.len() <= 4096);
        let event: Event = serde_json::from_slice(raw)?;
        let key = &event.book_ref;
        validate(key, event.revision)?;
        if self.heads.get(key).is_some_and(|&(n, access)| {
            n > event.revision
                || (n == event.revision
                    && (access == Access::TakenDown || event.status != EventStatus::TakenDown))
        }) {
            self.retry_marker(key)?;
            return Ok(None);
        }
        if event.status == EventStatus::TakenDown {
            self.take_down(key, event.revision, host, || denied(key))?;
        } else {
            host.revoke_book_immediately(key);
            self.heads
                .insert(key.clone(), (event.revision, Access::AwaitingStatus));
        }
        Ok(Some(event))
    }
    pub fn reconcile(
        &mut self,
        book: &BookState,
        host: &ReaderHost,
        account: &mut Partition,
    ) -> Result<bool> {
        self.reconcile_with(book, host, account, || {})
    }

    pub fn reconcile_with(
        &mut self,
        book: &BookState,
        host: &ReaderHost,
        account: &mut Partition,
        denied: impl FnOnce(),
    ) -> Result<bool> {
        book.check()?;
        self.bind_account(account)?;
        let key = &book.book_ref;
        let access = if book.status == "taken_down" {
            Access::TakenDown
        } else if book.can_read {
            Access::Readable(book.enrolled == Some(true))
        } else {
            Access::Denied
        };
        // Enrollment can change without incrementing the content revision.
        if self.heads.get(key).is_some_and(|&(n, prior)| {
            n > book.revision
                || (n == book.revision && (prior == access || prior == Access::TakenDown))
        }) {
            if self.pending_purges.contains(key) {
                self.retry_purges(account)?;
            }
            return Ok(false);
        }
        if access == Access::TakenDown {
            self.take_down(key, book.revision, host, denied)?;
            self.retry_purges(account)?;
        } else {
            if self.pending_purges.contains(key) {
                self.retry_purges(account)?;
            }
            if account
                .book_revisions(key)?
                .is_some_and(|v| v.remote_revision > book.revision)
            {
                return Ok(false);
            }
            if !book.can_read {
                host.revoke_book_immediately(key);
                // Fail closed until both writes succeed, but allow a status retry.
                self.heads
                    .insert(key.clone(), (book.revision, Access::AwaitingStatus));
                denied();
                account.record_denied_book(key, None, "access_denied")?;
            }
            account.set_enrollment(
                key,
                book.enrolled == Some(true) && book.can_read,
                &book.status,
                book.revision,
            )?;
            if book.can_read {
                account.clear_access_denial(key)?;
                host.authorize_after_reconciliation(key);
            }
            self.heads.insert(key.clone(), (book.revision, access));
        }
        Ok(true)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mirror_requires_a_public_https_authority() -> Result<()> {
        assert_eq!(
            normalize_base_url("https://Example.org:443/")?,
            "https://example.org"
        );
        assert_eq!(
            normalize_base_url("https://example.org:8443")?,
            "https://example.org:8443"
        );
        for input in [
            "http://example.org",
            "https://",
            "https:///example.org",
            "https://@example.org",
            "https://user@example.org",
            "https://example.org/?",
            "https://example.org#",
            "https://example.org/..",
            "https://example.org/extra",
            "https://example.org//",
            "https://example.org\\",
            "https://example..org",
            "https://host:0",
            "https://host:\n443",
            "https://LOCALHOST.",
            "https://test.localhost",
            "https://127.1",
            "https://2130706433",
            "https://0x7f000001",
            "https://0.0.0.0",
            "https://10.1.2.3",
            "https://169.254.169.254",
            "https://172.31.0.1",
            "https://192.168.1.1",
            "https://[::1]",
            "https://[::ffff:127.0.0.1]",
            "https://[fd00::1]",
            "https://[fe80::1]",
        ] {
            assert!(normalize_base_url(input).is_err());
        }
        let api = ApiClient::with_base_url(None, "3.0.3", "https://example.org/")?;
        let request = api.request("GET", "/api/app/version")?.build()?;
        assert_eq!(
            request.url().as_str(),
            "https://example.org/api/app/version"
        );
        assert!(!request.headers().contains_key("authorization"));
        Ok(())
    }

    #[test]
    fn only_transient_gateway_statuses_are_retried() -> Result<()> {
        for status in 400..=599 {
            let status = reqwest::StatusCode::from_u16(status)?;
            assert_eq!(
                retry_status(status),
                [502, 503, 504].contains(&status.as_u16())
            );
            let error = HttpFailure::parse(status, &serde_json::Value::Null, None).into();
            assert_eq!(
                network_error_code(&error),
                status.is_server_error().then_some("unavailable")
            );
        }
        let timeout = std::io::Error::from(std::io::ErrorKind::TimedOut).into();
        assert_eq!(network_error_code(&timeout), Some("timeout"));
        let reset = std::io::Error::from(std::io::ErrorKind::ConnectionReset).into();
        assert_eq!(network_error_code(&reset), Some("network_error"));
        Ok(())
    }

    #[test]
    fn failed_marker_retries_without_repeating_notification_or_losing_head() -> Result<()> {
        let raw = br#"{"bookRef":"b","status":"taken_down","revision":8}"#;
        for duplicate in [false, true] {
            let root = tempfile::tempdir()?;
            let mut account = Partition::open(root.path(), "acct:a")?;
            let host = ReaderHost::default();
            account.db.execute(
                "INSERT INTO local_books(id,stable_identity,source_kind,title,format,created_at,enrolled)
                 VALUES('b','reading:b','reading_book','B','COREADING',1,1)", [],
            )?;
            let mut r = Reconciler::default();
            r.installed("b", 7, &host);
            let mut notified = false;
            // No bound writer yet. The denial must survive this failed write.
            assert!(r.accept_frame(raw, &host, |_| notified = true).is_err());
            assert!(notified && r.purge_pending("b"));
            assert!(r.unpersisted_markers.contains("b"));
            assert!(matches!(r.heads.get("b"), Some((8, Access::TakenDown))));
            r.bind_account(&account)?;
            if duplicate {
                assert!(
                    r.accept_frame(raw, &host, |_| panic!("duplicate"))?
                        .is_none()
                );
                assert!(account.is_book_denied("b")?);
            }
            r.retry_purges(&mut account)?;
            assert!(!r.purge_pending("b") && r.unpersisted_markers.is_empty());
            r.installed("b", 7, &host);
            assert!(!r.may_install("b", 7) && !r.may_install("b", 8));
            assert!(r.may_install("b", 9));
        }
        Ok(())
    }

    #[test]
    fn withdrawal_notifies_before_db_failure_and_retries_locally() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut account = Partition::open(root.path(), "acct:a")?;
        let host = ReaderHost::default();
        let mut reconciler = Reconciler::default();
        account.db.execute_batch(
            "INSERT INTO local_books(id,stable_identity,source_kind,title,format,created_at,enrolled)
             VALUES('b','reading:b','reading_book','B','COREADING',1,1);
             CREATE TEMP TRIGGER block_purge BEFORE UPDATE OF status ON local_books
             BEGIN SELECT RAISE(ABORT, 'busy'); END;",
        )?;
        account.db.execute(
            "INSERT INTO spine_items(id,book_id,ordinal,kind,href,fts_rowid)
             VALUES('ch','b',0,'chapter','ch',1)",
            [],
        )?;
        ps_db::index_chapter(&account.db, "b", 0, &["example passage".into()])?;
        assert_eq!(account.search(None, "example")?.len(), 1);
        reconciler.installed("b", 1, &host);
        let state = serde_json::from_str(
            r#"{"bookRef":"b","status":"taken_down","revision":2,"canRead":false}"#,
        )?;
        let mut notified = false;
        let result = reconciler.reconcile_with(&state, &host, &mut account, || {
            notified = true;
        });
        assert!(result.is_err() && notified);
        assert!(account.is_book_denied("b")?);
        assert!(account.search(None, "example")?.is_empty());
        assert!(account.search(Some("b"), "ex")?.is_empty());
        assert!(!reconciler.may_install("b", 3));
        assert!(reconciler.begin_retry(1));
        assert!(!reconciler.begin_retry(1));
        assert!(reconciler.begin_retry(2));
        assert!(!reconciler.begin_retry(1));
        assert!(reconciler.begin_cleanup());
        assert!(!reconciler.begin_cleanup());
        assert!(reconciler.purge_pending("b"));
        account.db.execute_batch("DROP TRIGGER block_purge")?;
        reconciler.retry_purges(&mut account)?;
        reconciler.end_cleanup();
        assert!(!reconciler.purge_pending("b"));
        assert!(!account.is_book_denied("b")?);
        assert!(account.books()?.is_empty());
        assert!(!reconciler.may_install("b", 2));
        assert!(reconciler.may_install("b", 3));
        Ok(())
    }

    #[test]
    fn socket_denial_survives_restart_before_cleanup() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut account = Partition::open(root.path(), "acct:a")?;
        account.db.execute(
            "INSERT INTO local_books(id,stable_identity,source_kind,title,format,created_at,slug,enrolled)
             VALUES('b','reading:story','reading_book','B','COREADING',1,'story',1)",
            [],
        )?;
        let mut r = Reconciler::default();
        r.retry_purges(&mut account)?;
        let raw = br#"{"bookRef":"b","status":"taken_down","revision":8}"#;
        r.accept_frame(raw, &ReaderHost::default(), |_| {})?;
        assert!(account.is_book_denied("b")?);
        drop(r);
        drop(account);
        let mut reopened = Partition::open(root.path(), "acct:a")?;
        assert!(reopened.books()?.is_empty());
        let pending = reopened.list_denied_books()?;
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].slug.as_deref(), Some("story"));
        Reconciler::default().retry_purges(&mut reopened)?;
        assert!(reopened.list_denied_books()?.is_empty());
        Ok(())
    }

    #[test]
    fn frame_blocks_stale_install_and_unlinks_after_last_row_disappears() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut account = Partition::open(root.path(), "acct:a")?;
        let host = ReaderHost::default();
        let mut r = Reconciler::default();
        let raw = br#"{"bookRef":"b","status":"taken_down","revision":8}"#;
        let mut notified = false;
        r.bind_account(&account)?;
        r.accept_frame(raw, &host, |key| notified = key == "b")?;
        assert!(notified && !r.may_install("b", 7));
        let path = account.dir.join("reading/locked");
        std::fs::create_dir_all(&path)?;
        account.db.execute(
            "INSERT INTO pending_unlinks(book_id,relative_path) VALUES('b','reading/locked')",
            [],
        )?;
        assert!(r.retry_purges(&mut account).is_err());
        assert!(!r.may_install("b", 9));
        std::fs::remove_dir(&path)?;
        r.retry_purges(&mut account)?;
        assert!(r.may_install("b", 9));
        assert!(
            r.accept_frame(raw, &host, |_| panic!("duplicate"))?
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn same_revision_enrollment_loss_is_not_a_duplicate_or_a_takedown() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut account = Partition::open(root.path(), "acct:a")?;
        account.db.execute(
            "INSERT INTO local_books(id,stable_identity,source_kind,title,format,created_at,enrolled)
             VALUES('b','reading:b','reading_book','B','COREADING',1,1)", [],
        )?;
        let host = ReaderHost::default();
        let mut r = Reconciler::default();
        let mut state: BookState = serde_json::from_str(
            r#"{"bookRef":"b","status":"active","revision":3,"canRead":true,"enrolled":true,"softDeleted":true}"#,
        )?;
        assert!(r.reconcile(&state, &host, &mut account)?);
        let revisions = account.book_revisions("b")?.unwrap();
        assert_eq!(revisions.remote_revision, 3);
        assert_eq!(revisions.installed_revision, 1);
        state.can_read = false;
        state.enrolled = Some(false);
        let mut notified = false;
        assert!(r.reconcile_with(&state, &host, &mut account, || notified = true)?);
        assert!(notified);
        assert!(account.is_book_denied("b")?);
        assert!(!r.may_install("b", 3));
        r.installed("b", 3, &host);
        assert!(!r.may_install("b", 3));
        assert!(!r.reconcile(&state, &host, &mut account)?);
        assert!(!account.db.query_row(
            "SELECT enrolled FROM local_books WHERE id='b'",
            [],
            |row| row.get::<_, bool>(0)
        )?);
        state.can_read = true;
        state.enrolled = Some(true);
        assert!(r.reconcile(&state, &host, &mut account)?);
        assert!(!account.is_book_denied("b")?);
        assert!(account.db.query_row(
            "SELECT enrolled FROM local_books WHERE id='b'",
            [],
            |row| row.get::<_, bool>(0)
        )?);
        Ok(())
    }

    #[test]
    fn allowlist() -> Result<()> {
        assert_eq!(ROUTES.len(), 52);
        let guest = ApiClient::with_client_version(None, "3.0.1")?;
        assert_eq!(guest.base_url(), "https://powlshaw.com");
        assert!(ApiClient::with_client_version(None, "3.0.1\r\n").is_err());
        let c = ApiClient::new(Some("test".into()))?;
        let start = "/api/mobile/byos/gdrive/start";
        let token = "/api/mobile/byos/gdrive/token";
        for (method, path) in [("GET", start), ("POST", token)] {
            for client in [&guest, &c] {
                let req = client.request(method, path)?.build()?;
                assert!(!req.headers().contains_key("authorization"));
            }
        }
        assert!(c.request("POST", start).is_err());
        assert!(c.request("GET", token).is_err());
        assert!(
            c.request("GET", "/api/mobile/byos/gdrive/callback")
                .is_err()
        );
        assert!(guest.request("POST", "/api/mobile/reading/status").is_err());
        assert!(
            c.request("POST", "/api/mobile/reading/status")?
                .build()?
                .headers()
                .contains_key("authorization")
        );
        assert!(c.request("GET", "/api/mobile/reading/status").is_err());
        assert!(c.request("POST", "/api/mobile/../admin").is_err());
        Ok(())
    }
    #[test]
    fn revisions() -> Result<()> {
        const PNG_1X1: &[u8] = b"\x89PNG\r\n\x1a\n\
            \x00\x00\x00\x0dIHDR\x00\x00\x00\x01\x00\x00\x00\x01\
            \x08\x00\x00\x00\x00\x3a\x7e\x9b\x55\
            \x00\x00\x00\x0aIDAT\x78\x9c\x63\x60\x00\x00\x00\x02\x00\x01\x48\xaf\xa4\x71\
            \x00\x00\x00\x00IEND\xae\x42\x60\x82";

        let t = tempfile::tempdir()?;
        let mut account = Partition::open(t.path(), "acct:a")?;
        let mut r = Reconciler::default();
        let h = ReaderHost::default();
        let session = || {
            h.open(
                "b",
                HashMap::from([(
                    "i".into(),
                    ps_reader_host::Resource {
                        mime: "image/png".into(),
                        bytes: PNG_1X1.to_vec(),
                    },
                )]),
            )
        };
        let token = session()?;
        let url = format!("psreader://localhost/v3/{token}/i");
        assert_eq!(h.handle(&url)?.body.bytes, PNG_1X1);
        for (revision, status, fresh) in [
            (2, "taken_down", true),
            (1, "restored", false),
            (2, "restored", false),
            (3, "restored", true),
        ] {
            let raw = serde_json::to_vec(
                &serde_json::json!({"bookRef":"b","status":status,"revision":revision}),
            )?;
            assert_eq!(r.frame(&raw, &h, &mut account)?.is_some(), fresh);
            assert!(h.handle(&url).is_err());
            assert!(session().is_err());
        }
        assert!(!r.may_install("b", 3));
        r.installed("b", 3, &h);
        assert!(session().is_err());
        let state = serde_json::from_str(
            r#"{"bookRef":"b","status":"concluded","revision":3,"canRead":true,"enrolled":false,"softDeleted":false}"#,
        )?;
        assert!(r.reconcile(&state, &h, &mut account)?);
        assert!(r.may_install("b", 3));
        r.installed("b", 3, &h);
        assert!(matches!(
            r.heads.get("b"),
            Some((3, Access::Readable(false)))
        ));
        session()?;
        assert!(h.handle(&url).is_err());
        Ok(())
    }
}
