use super::*;
use hmac::{Hmac, Mac};
use reqwest::{
    Method, Url,
    blocking::{Client, RequestBuilder, Response},
    redirect::Policy,
};
use std::{collections::HashSet, time::Duration};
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

    pub fn test_connection(&self) -> Result<()> {
        match self {
            Self::WebDavOrS3(remote) => remote.test_connection(),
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
/// Require a successful status and enforce the limit even for chunked responses.
pub fn read_cloud_response(resp: Response, limit: usize) -> Result<Vec<u8>> {
    ensure!(resp.status().is_success(), "cloud HTTP {}", resp.status());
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

    pub fn test_connection(&self) -> Result<()> {
        let response = if matches!(self.credentials, Credentials::Basic(..)) {
            self.request(
                Method::from_bytes(b"PROPFIND")?,
                "",
                "",
                b"",
                OffsetDateTime::now_utc(),
            )?
            .header("Depth", "0")
            .header("Content-Length", "0")
            .send()?
        } else {
            self.request(Method::HEAD, "", "", &[], OffsetDateTime::now_utc())?
                .send()?
        };
        ensure!(
            response.status().is_success() || response.status().as_u16() == 207,
            "cloud_probe_http_{}",
            response.status().as_u16()
        );
        Ok(())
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
        read_cloud_response(
            self.request(Method::GET, key, "", &[], OffsetDateTime::now_utc())?
                .send()?,
            MAX_SEGMENT,
        )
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
            let raw = String::from_utf8(read_cloud_response(req.send()?, 4 << 20)?)?;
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
    let req = d.request(Method::GET, "a", "", &[], t)?.build()?;
    assert_eq!(req.url().path(), "/dav/a");
    assert_eq!(req.headers()["authorization"], "Bearer example");
    Ok(())
}
