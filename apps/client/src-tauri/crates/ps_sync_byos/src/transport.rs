use super::*;
use hmac::{Hmac, Mac};
use reqwest::{
    Method, Url,
    blocking::{Client, RequestBuilder, Response},
    redirect::Policy,
};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};
use time::{OffsetDateTime, macros::format_description};

pub trait Cloud {
    fn list(&self, prefix: &str) -> Result<Vec<String>>;
    fn put_new(&self, key: &str, body: &[u8]) -> Result<()>;
    fn get(&self, key: &str) -> Result<Vec<u8>>;
}
pub trait GoogleDrive: Cloud {
    fn drive_file_root(&self) -> &str;
}
pub trait OneDrive: Cloud {
    fn app_folder(&self) -> &str;
}

/// The native sync engine uses the same journal and book paths for all providers.
pub enum CloudBackend {
    WebDavOrS3(Remote),
    GoogleDrive(GoogleDriveRemote),
}

impl CloudBackend {
    fn cloud(&self) -> &dyn Cloud {
        match self {
            Self::WebDavOrS3(remote) => remote,
            Self::GoogleDrive(remote) => remote,
        }
    }

    pub fn collection(&self, path: &str) -> Result<()> {
        match self {
            Self::WebDavOrS3(remote) => remote.collection(path),
            Self::GoogleDrive(remote) => remote.collection(path),
        }
    }

    /// Keep the legacy sync command's unit result. Its error remains downcastable
    /// to ConnectionTestError for WebDAV and S3.
    pub fn test_connection(&self) -> Result<()> {
        match self {
            Self::WebDavOrS3(remote) => remote.test_connection().map(|_| ()).map_err(Into::into),
            Self::GoogleDrive(remote) => remote.test_connection().map(|_| ()),
        }
    }
}

impl Cloud for CloudBackend {
    fn list(&self, prefix: &str) -> Result<Vec<String>> {
        self.cloud().list(prefix)
    }

    fn put_new(&self, key: &str, body: &[u8]) -> Result<()> {
        self.cloud().put_new(key, body)
    }

    fn get(&self, key: &str) -> Result<Vec<u8>> {
        self.cloud().get(key)
    }
}

pub enum Credentials {
    Basic(String, String),
    Bearer(String),
    S3 {
        access: String,
        secret: String,
        region: String,
    },
}
pub struct Remote {
    base: Url,
    client: Client,
    credentials: Credentials,
}
fn hmac(key: &[u8], s: &str) -> Vec<u8> {
    let mut h = Hmac::<Sha256>::new_from_slice(key).expect("valid key length");
    h.update(s.as_bytes());
    h.finalize().into_bytes().to_vec()
}
/// Relative ASCII cloud path, including the empty root and collection prefixes.
pub fn safe_cloud_path(path: &str) -> bool {
    !path.starts_with('/')
        && path.split('/').all(|s| {
            s != "."
                && s != ".."
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
        })
}
/// Only a direct object GET or a completed exact-name search may signal absence.
/// A 404 on the parent, listing or a stale Drive id is not that signal.
#[derive(Debug)]
pub struct CloudObjectMissing;

impl std::fmt::Display for CloudObjectMissing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("cloud object not found")
    }
}
impl std::error::Error for CloudObjectMissing {}

fn retry_delay(
    attempt: u32,
    retry_after: Option<&reqwest::header::HeaderValue>,
) -> Option<Duration> {
    if attempt >= 2 {
        return None;
    }
    let delay = Duration::from_millis(250 << attempt);
    let Some(header) = retry_after else {
        return Some(delay);
    };
    let seconds = header.to_str().ok()?.parse::<u64>().ok()?;
    (seconds <= 3).then_some(delay.max(Duration::from_secs(seconds)))
}

#[test]
fn throttling_has_a_finite_budget_and_respects_retry_after() {
    assert_eq!(retry_delay(0, None), Some(Duration::from_millis(250)));
    assert_eq!(retry_delay(1, None), Some(Duration::from_millis(500)));
    assert_eq!(retry_delay(2, None), None);
    assert_eq!(
        retry_delay(0, Some(&"2".parse().unwrap())),
        Some(Duration::from_secs(2))
    );
    assert_eq!(retry_delay(0, Some(&"120".parse().unwrap())), None);
}

/// Limit retries to explicit throttling and timeouts on idempotent reads.
/// Never repeat an ambiguous create. Leave long Retry-After waits to a later sync.
pub fn send_cloud_request(request: RequestBuilder, read: bool) -> Result<Response> {
    let mut attempt = 0;
    loop {
        let result = request
            .try_clone()
            .context("unrepeatable cloud request")?
            .send();
        let delay = match &result {
            Ok(response) if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS => {
                retry_delay(
                    attempt,
                    response.headers().get(reqwest::header::RETRY_AFTER),
                )
            }
            Err(e) if read && e.is_timeout() => retry_delay(attempt, None),
            _ => None,
        };
        let Some(delay) = delay else {
            return Ok(result.map_err(reqwest::Error::without_url)?);
        };
        drop(result);
        attempt += 1;
        std::thread::sleep(delay);
    }
}

/// Require a successful status and enforce the limit even for chunked responses.
pub fn read_cloud_response(resp: Response, limit: usize) -> Result<Vec<u8>> {
    ensure!(
        resp.status().is_success() && resp.status() != reqwest::StatusCode::PARTIAL_CONTENT,
        "cloud HTTP {}",
        resp.status()
    );
    let mut b = Vec::new();
    resp.take(limit.saturating_add(1) as u64)
        .read_to_end(&mut b)?;
    ensure!(b.len() <= limit, "cloud response too large");
    Ok(b)
}
fn encode(s: &str) -> String {
    const SET: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'~');
    percent_encoding::utf8_percent_encode(s, SET).to_string()
}
impl Remote {
    /// WebDAV servers generally require explicit parents. S3 prefixes are implicit.
    pub fn collection(&self, path: &str) -> Result<()> {
        if matches!(self.credentials, Credentials::Basic(..)) {
            ensure!(path.ends_with('/') && safe_cloud_path(path));
            let status = self
                .request(
                    Method::from_bytes(b"MKCOL")?,
                    path,
                    "",
                    &[],
                    OffsetDateTime::now_utc(),
                )?
                .send()?
                .status();
            ensure!(
                status.is_success() || status.as_u16() == 405,
                "collection unavailable"
            );
        }
        Ok(())
    }
    /// For S3, base includes the bucket in the host or path.
    pub fn new(base: &str, credentials: Credentials) -> Result<Self> {
        let mut base = Url::parse(base)?;
        ensure!(
            base.scheme() == "https"
                && base.username().is_empty()
                && base.password().is_none()
                && base.query().is_none()
                && base.fragment().is_none()
        );
        if !base.path().ends_with('/') {
            base.path_segments_mut()
                .map_err(|_| anyhow::anyhow!("base"))?
                .push("");
        }
        Ok(Self {
            base,
            credentials,
            client: Client::builder()
                .https_only(true)
                .redirect(Policy::none())
                .timeout(Duration::from_secs(45))
                .build()?,
        })
    }
    fn request(
        &self,
        method: Method,
        key: &str,
        query: &str,
        body: &[u8],
        now: OffsetDateTime,
    ) -> Result<RequestBuilder> {
        ensure!(safe_cloud_path(key));
        let mut url = self.base.clone();
        if !key.is_empty() {
            url = self.base.join(key)?;
        }
        if !query.is_empty() {
            url.set_query(Some(query));
        }
        let mut req = self.client.request(method.clone(), url.clone());
        if method == Method::PUT {
            req = req.header("If-None-Match", "*").body(body.to_vec());
        }
        Ok(match &self.credentials {
            Credentials::Basic(u, p) => req.basic_auth(u, Some(p)),
            Credentials::Bearer(s) => req.bearer_auth(s),
            Credentials::S3 {
                access,
                secret,
                region,
            } => {
                let timestamp = now.format(format_description!(
                    "[year][month][day]T[hour][minute][second]Z"
                ))?;
                let day = &timestamp[..8];
                let scope = format!("{day}/{region}/s3/aws4_request");
                let payload = digest(body);
                let host = url.authority();
                let signed = "host;x-amz-content-sha256;x-amz-date";
                let canonical = format!(
                    "{method}\n{}\n{query}\nhost:{host}\nx-amz-content-sha256:{payload}\nx-amz-date:{timestamp}\n\n{signed}\n{payload}",
                    url.path()
                );
                let sign = format!(
                    "AWS4-HMAC-SHA256\n{timestamp}\n{scope}\n{}",
                    digest(canonical)
                );
                let mut k = format!("AWS4{secret}").into_bytes();
                for part in [day, region.as_str(), "s3", "aws4_request"] {
                    k = hmac(&k, part);
                }
                let signature = hmac(&k, &sign)
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>();
                req.header("x-amz-content-sha256",payload).header("x-amz-date",timestamp).header("Authorization",format!("AWS4-HMAC-SHA256 Credential={access}/{scope}, SignedHeaders={signed}, Signature={signature}"))
            }
        })
    }

    fn probe_request(&self) -> Result<RequestBuilder> {
        let request = if matches!(self.credentials, Credentials::S3 { .. }) {
            // Reuse the normal SigV4 path, including custom ports and bucket paths.
            self.request(Method::HEAD, "", "", &[], OffsetDateTime::now_utc())?
        } else {
            self.request(
                Method::from_bytes(b"PROPFIND")?,
                "",
                "",
                b"",
                OffsetDateTime::now_utc(),
            )?
            .header("Depth", "0")
            .header("Content-Length", "0")
        };
        Ok(request.timeout(Duration::from_secs(12)))
    }

    /// Test the configured root once without writing, listing children or invoking
    /// the sync engine's throttling/retry loop.
    pub fn test_connection(&self) -> Result<ConnectionTestResult, ConnectionTestError> {
        let started = Instant::now();
        let response = self
            .probe_request()
            .and_then(|request| request.send().map_err(|error| error.without_url().into()))
            .map_err(|error| probe_failure(started, None, Some(&error)))?;
        let status = response.status().as_u16();
        let s3 = matches!(self.credentials, Credentials::S3 { .. });
        // A login page returning 200 is not a successful WebDAV multistatus.
        if !matches!((s3, status), (true, 200..=299) | (false, 207)) {
            return Err(probe_failure(started, Some(status), None));
        }
        Ok(ConnectionTestResult {
            ok: true,
            latency_ms: started.elapsed().as_millis() as u64,
            detail: if s3 {
                "已连接 S3 存储桶"
            } else {
                "已连接 WebDAV 目录"
            },
        })
    }
}

fn probe_failure(
    started: Instant,
    status: Option<u16>,
    error: Option<&anyhow::Error>,
) -> ConnectionTestError {
    let timeout = error
        .and_then(|e| e.downcast_ref::<reqwest::Error>())
        .is_some_and(reqwest::Error::is_timeout);
    let tls = error.is_some_and(|e| {
        e.chain().any(|cause| {
            let message = cause.to_string().to_ascii_lowercase();
            ["certificate", "tls", "ssl", "unknownissuer"]
                .iter()
                .any(|s| message.contains(s))
        })
    });
    let (error_code, detail) = match status {
        Some(401 | 403) => ("auth_failed", "验证失败，请检查账号、凭据和访问权限"),
        Some(404 | 410) => ("not_found", "找不到目录或存储桶，请检查地址"),
        _ if timeout || matches!(status, Some(408 | 504)) => ("timeout", "连接超时，请稍后重试"),
        _ if tls => ("tls_error", "无法验证服务器证书，请检查地址和系统时间"),
        _ => ("network_error", "无法连接存储服务，请检查地址和网络"),
    };
    ConnectionTestError {
        ok: false,
        latency_ms: started.elapsed().as_millis() as u64,
        error_code,
        detail,
        status,
    }
}

const MAX_S3_PAGES: usize = 1024;

fn next_s3_token(
    doc: &roxmltree::Document<'_>,
    seen: &mut HashSet<String>,
) -> Result<Option<String>> {
    let field = |name: &str| {
        doc.descendants()
            .find(|n| n.has_tag_name(name))
            .and_then(|n| n.text())
    };
    match field("IsTruncated").map(str::trim) {
        Some("false") => return Ok(None),
        Some("true") => {}
        _ => anyhow::bail!("incomplete listing: invalid S3 truncation flag"),
    }
    // Every prior page supplied a distinct token. Count this page too,
    // even if none of its keys passed the prefix and path checks.
    ensure!(
        seen.len() + 1 < MAX_S3_PAGES,
        "incomplete listing: S3 page limit exceeded"
    );
    let next = field("NextContinuationToken")
        .filter(|token| !token.trim().is_empty())
        .context("incomplete listing: missing S3 continuation token")?;
    // Keep a fixed-size fingerprint per opaque token, not whole XML-sized strings.
    ensure!(
        seen.insert(digest(next)),
        "incomplete listing: repeated S3 continuation token"
    );
    Ok(Some(format!("continuation-token={}&", encode(next))))
}

impl Cloud for Remote {
    fn put_new(&self, key: &str, body: &[u8]) -> Result<()> {
        ensure!(body.len() <= MAX_SEGMENT);
        let response = self
            .request(Method::PUT, key, "", body, OffsetDateTime::now_utc())?
            .send()?;
        if response.status().as_u16() == 412 {
            ensure!(self.get(key)? == body, "cloud conflict");
        } else {
            ensure!(
                response.status().is_success(),
                "upload failed: {}",
                response.status()
            );
        }
        Ok(())
    }
    fn get(&self, key: &str) -> Result<Vec<u8>> {
        let response = send_cloud_request(
            self.request(Method::GET, key, "", &[], OffsetDateTime::now_utc())?,
            true,
        )?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(CloudObjectMissing.into());
        }
        read_cloud_response(response, MAX_SEGMENT)
    }
    fn list(&self, prefix: &str) -> Result<Vec<String>> {
        ensure!(safe_cloud_path(prefix));
        let s3 = matches!(self.credentials, Credentials::S3 { .. });
        let mut token = String::new();
        let mut seen = HashSet::new();
        let mut keys = Vec::new();
        loop {
            let req = if s3 {
                let q = format!("{token}list-type=2&prefix={}", encode(prefix));
                self.request(Method::GET, "", &q, &[], OffsetDateTime::now_utc())?
            } else {
                self.request(
                    Method::from_bytes(b"PROPFIND")?,
                    prefix,
                    "",
                    &[],
                    OffsetDateTime::now_utc(),
                )?
                .header("Depth", "1")
                .header("Content-Type", "application/xml")
                .body("<d:propfind xmlns:d='DAV:'><d:prop><d:getetag/></d:prop></d:propfind>")
            };
            let raw = String::from_utf8(read_cloud_response(
                send_cloud_request(req, true)?,
                4 << 20,
            )?)?;
            let doc =
                roxmltree::Document::parse(&raw).context("incomplete listing: invalid XML")?;
            for node in doc
                .descendants()
                .filter(|n| n.has_tag_name(if s3 { "Key" } else { "href" }))
            {
                let raw = node.text().context("key")?;
                let key = if s3 {
                    raw.to_owned()
                } else {
                    let url = self.base.join(raw)?;
                    ensure!(url.origin() == self.base.origin());
                    percent_encoding::percent_decode_str(
                        url.path().strip_prefix(self.base.path()).context("root")?,
                    )
                    .decode_utf8()?
                    .into_owned()
                };
                if key != prefix && key.starts_with(prefix) && safe_cloud_path(&key) {
                    keys.push(key);
                }
            }
            ensure!(
                keys.len() <= 100_000,
                "incomplete listing: key limit exceeded"
            );
            if !s3 {
                break;
            }
            let Some(next) = next_s3_token(&doc, &mut seen)? else {
                break;
            };
            token = next;
        }
        Ok(keys)
    }
}

#[test]
fn s3_listing_rejects_cycles_missing_tokens_and_excess_pages() -> Result<()> {
    let mut seen = HashSet::new();
    let mut page = |token: &str| {
        let xml = format!(
            "<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>{token}</NextContinuationToken></ListBucketResult>"
        );
        next_s3_token(&roxmltree::Document::parse(&xml)?, &mut seen)
    };
    assert_eq!(page("a+")?.as_deref(), Some("continuation-token=a%2B&"));
    assert!(page("b")?.is_some());
    assert!(page("a+").is_err());
    assert!(page(" ").is_err());
    for n in 2..MAX_S3_PAGES - 1 {
        assert!(page(&n.to_string())?.is_some());
    }
    assert!(page("overflow").is_err());
    let last = roxmltree::Document::parse(
        "<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>",
    )?;
    assert!(next_s3_token(&last, &mut seen)?.is_none());
    Ok(())
}

#[test]
fn requests() -> Result<()> {
    let t = OffsetDateTime::from_unix_timestamp(1369353600)?;
    let s = Remote::new(
        "https://examplebucket.s3.amazonaws.com/",
        Credentials::S3 {
            region: "us-east-1".into(),
            access: "example".into(),
            secret: "key".into(),
        },
    )?;
    let probe = s.probe_request()?.build()?;
    assert_eq!(probe.method(), Method::HEAD);
    assert!(probe.headers().contains_key("authorization"));
    assert_eq!(probe.timeout(), Some(&Duration::from_secs(12)));
    let req = s.request(Method::PUT, "a.ndjson", "", b"abc", t)?.build()?;
    assert_eq!(req.headers()["if-none-match"], "*");
    assert_eq!(req.headers()["x-amz-date"], "20130524T000000Z");
    assert!(
        req.headers()["authorization"].to_str()?.ends_with(
            "Signature=bf91cc7ab917ec47faddbbe53c13365037c902ed6bc5e6c76891371e1758227a"
        )
    );
    assert!(s.request(Method::GET, "../other", "", &[], t).is_err());
    let d = Remote::new(
        "https://example.org/dav",
        Credentials::Bearer("example".into()),
    )?;
    let probe = d.probe_request()?.build()?;
    assert_eq!(probe.method().as_str(), "PROPFIND");
    assert_eq!(probe.headers()["Depth"], "0");
    assert!(probe.headers().contains_key("authorization"));
    assert_eq!(probe.timeout(), Some(&Duration::from_secs(12)));
    for (status, expected) in [
        (401, "auth_failed"),
        (403, "auth_failed"),
        (404, "not_found"),
        (504, "timeout"),
        (500, "network_error"),
    ] {
        let error = probe_failure(Instant::now(), Some(status), None);
        assert_eq!(error.error_code, expected);
        assert_eq!(serde_json::to_value(error)?["errorCode"], expected);
    }
    let req = d.request(Method::GET, "a", "", &[], t)?.build()?;
    assert_eq!(req.url().path(), "/dav/a");
    assert_eq!(req.headers()["authorization"], "Bearer example");
    Ok(())
}
