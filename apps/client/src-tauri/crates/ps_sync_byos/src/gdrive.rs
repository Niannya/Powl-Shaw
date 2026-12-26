//! Drive's drive.file namespace is flat. The complete BYOS path is the file name.
use super::{
    Cloud, CloudObjectMissing, GoogleDrive, MAX_SEGMENT, read_cloud_response,
    safe_cloud_path as safe, send_cloud_request,
};
use anyhow::{Context, Result, ensure};
use reqwest::{
    StatusCode,
    blocking::{Client, ClientBuilder, RequestBuilder, Response},
    header::CONTENT_TYPE,
    redirect::Policy,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    sync::{Mutex, PoisonError, RwLock},
    time::Duration,
};

const API: &str = "https://www.googleapis.com/drive/v3";
const UPLOAD: &str = "https://www.googleapis.com/upload/drive/v3";
const ROOT: &str = "PowlShaw";
const FOLDER: &str = "application/vnd.google-apps.folder";
const MAX_JSON: usize = 4 << 20;
const MAX_DRIVE_PAGES: usize = 100;
const MAX_KEYS: usize = 100_000;
type Refresher = Box<dyn Fn() -> Result<String> + Send + Sync>;

fn poisoned<T>(_: PoisonError<T>) -> anyhow::Error {
    anyhow::anyhow!("Drive state lock poisoned")
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveAccountInfo {
    #[serde(rename = "emailAddress")]
    pub email: Option<String>,
    pub display_name: Option<String>,
}

#[derive(Deserialize)]
struct About {
    user: DriveAccountInfo,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page {
    files: Vec<DriveFile>,
    next_page_token: Option<String>,
    #[serde(default)]
    incomplete_search: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DriveFile {
    id: String,
    name: String,
    #[serde(default)]
    app_properties: HashMap<String, String>,
}

pub(super) fn visit_pages(
    mut load: impl FnMut(Option<&str>) -> Result<Page>,
    mut visit: impl FnMut(DriveFile) -> Result<()>,
) -> Result<()> {
    let mut seen = HashSet::new();
    let mut token: Option<String> = None;
    let mut count = 0;
    loop {
        let page = load(token.as_deref())?;
        ensure!(!page.incomplete_search, "incomplete Drive search");
        count += page.files.len();
        ensure!(
            count <= MAX_KEYS,
            "incomplete listing: Drive key limit exceeded"
        );
        for file in page.files {
            visit(file)?;
        }
        let Some(next) = page.next_page_token else {
            return Ok(());
        };
        ensure!(
            seen.len() + 1 < MAX_DRIVE_PAGES,
            "incomplete listing: Drive page limit exceeded"
        );
        ensure!(!next.trim().is_empty(), "empty Drive page token");
        ensure!(
            seen.insert(Sha256::digest(&next)),
            "repeated Drive page token"
        );
        token = Some(next);
    }
}

fn valid_path(path: &str) -> bool {
    path.len() <= 512 && safe(path) && !path.contains("//")
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && !key.ends_with('/') && valid_path(key)
}

fn check_id(id: &str) -> Result<()> {
    ensure!(
        !id.is_empty()
            && id.len() <= 256
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)),
        "invalid Drive id"
    );
    Ok(())
}

pub(super) fn literal(s: &str) -> String {
    format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
}

// Drive limits a custom property's UTF-8 key + value to 124 bytes. The native
// 65-byte stream id plus the segment digest already exceeds that in one key.
// Keep the name intact and split only the redundant ASCII property when needed.
fn properties(mut key: &str) -> HashMap<String, String> {
    let mut parts = HashMap::new();
    let mut name = "psKey".to_owned();
    while !key.is_empty() {
        let (part, tail) = key.split_at(key.len().min(124 - name.len()));
        parts.insert(name, part.to_owned());
        name = format!("psKey{}", parts.len() + 1);
        key = tail;
    }
    parts
}

impl DriveFile {
    fn matches_key(&self) -> bool {
        let parts = self
            .app_properties
            .keys()
            .filter(|k| k.starts_with("psKey"))
            .count();
        if parts == 0 {
            return true; // Name-only objects remain readable.
        }
        if parts == 1 {
            return self.app_properties.get("psKey") == Some(&self.name);
        }
        let expected = properties(&self.name);
        parts == expected.len()
            && expected
                .iter()
                .all(|(k, v)| self.app_properties.get(k) == Some(v))
    }
}

fn multipart(root: &str, key: &str, body: &[u8]) -> (String, Vec<u8>) {
    let mime = if key.ends_with(".ndjson") {
        "application/x-ndjson"
    } else {
        "application/octet-stream"
    };
    let metadata = json!({
        "name": key, "parents": [root], "mimeType": mime, "appProperties": properties(key)
    });
    let boundary = format!("ps-{:x}", Sha256::digest(body));
    let mut data = format!(
        "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{metadata}\r\n\
         --{boundary}\r\nContent-Type: {mime}\r\n\r\n"
    )
    .into_bytes();
    data.extend_from_slice(body);
    data.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (format!("multipart/related; boundary={boundary}"), data)
}

pub struct GoogleDriveRemote {
    client: Client,
    api: String,
    upload: String,
    access_token: RwLock<String>,
    refresher: Option<Refresher>,
    root: RwLock<Option<String>>,
    ids: RwLock<HashMap<String, String>>,
    creating: Mutex<()>,
}

impl GoogleDriveRemote {
    /// The optional callback supplies a new access token for the same account.
    pub fn new(access_token: String, refresher: Option<Refresher>) -> Result<Self> {
        Self::build(
            Client::builder().https_only(true),
            API.into(),
            UPLOAD.into(),
            access_token,
            refresher,
        )
    }

    #[cfg(test)]
    pub fn loopback(port: u16, access_token: String, refresher: Option<Refresher>) -> Result<Self> {
        Self::build(
            Client::builder().no_proxy(),
            format!("http://127.0.0.1:{port}/drive/v3"),
            format!("http://127.0.0.1:{port}/upload/drive/v3"),
            access_token,
            refresher,
        )
    }

    fn build(
        client: ClientBuilder,
        api: String,
        upload: String,
        access_token: String,
        refresher: Option<Refresher>,
    ) -> Result<Self> {
        ensure!(
            !access_token.trim().is_empty(),
            "missing Drive access token"
        );
        Ok(Self {
            client: client
                .redirect(Policy::none())
                .timeout(Duration::from_secs(45))
                .build()?,
            api,
            upload,
            access_token: RwLock::new(access_token),
            refresher,
            root: RwLock::default(),
            ids: RwLock::default(),
            creating: Mutex::new(()),
        })
    }

    fn send(&self, request: RequestBuilder, read: bool) -> Result<Response> {
        let token = self.access_token.read().map_err(poisoned)?.clone();
        // All bodies are bounded byte buffers. Keep the unauthenticated builder
        // for one replay so the old Authorization header cannot be appended.
        let send =
            |req: RequestBuilder, token: &str| send_cloud_request(req.bearer_auth(token), read);
        let Some(refresh) = &self.refresher else {
            return send(request, &token);
        };
        let first = send(
            request.try_clone().context("invalid Drive request")?,
            &token,
        )?;
        if first.status() != StatusCode::UNAUTHORIZED {
            return Ok(first);
        }
        drop(first);
        let fresh = {
            let mut current = self.access_token.write().map_err(poisoned)?;
            if *current == token {
                let next = refresh()?;
                ensure!(
                    !next.trim().is_empty(),
                    "missing refreshed Drive access token"
                );
                *current = next;
            }
            current.clone()
        };
        send(request, &fresh)
    }

    fn json<T: DeserializeOwned>(&self, request: RequestBuilder, read: bool) -> Result<T> {
        let bytes = read_cloud_response(self.send(request, read)?, MAX_JSON)?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    fn files(&self, query: &str, visit: impl FnMut(DriveFile) -> Result<()>) -> Result<()> {
        visit_pages(
            |token| {
                let mut request = self.client.get(format!("{}/files", self.api)).query(&[
                    ("q", query),
                    ("spaces", "drive"),
                    ("pageSize", "1000"),
                    (
                        "fields",
                        "nextPageToken,incompleteSearch,files(id,name,appProperties)",
                    ),
                ]);
                if let Some(t) = token {
                    request = request.query(&[("pageToken", t)]);
                }
                self.json(request, true)
            },
            visit,
        )
    }

    pub fn ensure_root_folder(&self) -> Result<String> {
        if let Some(id) = self.root.read().map_err(poisoned)?.as_ref() {
            return Ok(id.clone());
        }
        // Only the first caller may perform a search followed by folder creation.
        let mut cached = self.root.write().map_err(poisoned)?;
        if let Some(id) = cached.as_ref() {
            return Ok(id.clone());
        }
        let query = format!("name='{ROOT}' and mimeType='{FOLDER}' and trashed=false");
        let mut marked = None;
        let mut unmarked = None;
        let mut ambiguous = false;
        self.files(&query, |file| {
            ensure!(file.name == ROOT, "unexpected Drive folder");
            match file.app_properties.get("powlshawRoot").map(String::as_str) {
                Some("v3") => {
                    ensure!(marked.is_none(), "multiple PowlShaw v3 folders");
                    marked = Some(file.id);
                }
                None => ambiguous |= unmarked.replace(file.id).is_some(),
                Some(_) => {} // A different vault version owns this folder.
            }
            Ok(())
        })?;
        ensure!(
            marked.is_some() || !ambiguous,
            "multiple unmarked PowlShaw folders"
        );
        let id = match marked.or(unmarked) {
            Some(id) => id,
            None => {
                let folder: DriveFile = self.json(
                    self.client.post(format!("{}/files", self.api))
                        .query(&[("fields", "id,name")])
                        .json(&json!({
                            "name": ROOT, "mimeType": FOLDER, "appProperties": {"powlshawRoot": "v3"}
                        })),
                    false,
                )?;
                ensure!(folder.name == ROOT, "unexpected Drive folder");
                folder.id
            }
        };
        check_id(&id)?;
        *cached = Some(id.clone());
        Ok(id)
    }

    pub fn collection(&self, path: &str) -> Result<()> {
        ensure!(
            path.ends_with('/') && valid_path(path),
            "invalid Drive collection"
        );
        self.ensure_root_folder()?;
        Ok(())
    }

    pub fn test_connection(&self) -> Result<DriveAccountInfo> {
        let about: About = self.json(
            self.client
                .get(format!("{}/about", self.api))
                .query(&[("fields", "user(emailAddress,displayName)")]),
            true,
        )?;
        self.ensure_root_folder()?;
        Ok(about.user)
    }

    fn download(&self, id: &str) -> Result<Response> {
        let request = self
            .client
            .get(format!("{}/files/{id}", self.api))
            .query(&[("alt", "media")]);
        let response = self.send(request, true)?;
        // A range was never requested. A partial or bodyless success cannot
        // establish equality for immutable objects, including empty ones.
        ensure!(
            !response.status().is_success() || response.status() == StatusCode::OK,
            "unexpected Drive media HTTP {}",
            response.status()
        );
        Ok(response)
    }

    fn media(&self, id: &str) -> Result<Vec<u8>> {
        read_cloud_response(self.download(id)?, MAX_SEGMENT)
    }

    // Drive permits duplicate names, e.g. simultaneous creates on two devices.
    // Only collapse equivalent copies, never let listing order hide a conflict.
    fn record(&self, ids: &mut HashMap<String, String>, file: DriveFile) -> Result<()> {
        check_id(&file.id)?;
        if let Some(old) = ids.get(&file.name) {
            if *old != file.id {
                ensure!(self.media(old)? == self.media(&file.id)?, "cloud conflict");
            }
        } else {
            ids.insert(file.name, file.id);
        }
        Ok(())
    }

    fn remember(&self, key: &str, id: String) -> Result<()> {
        let mut ids = self.ids.write().map_err(poisoned)?;
        if ids.len() >= MAX_KEYS {
            ids.clear();
        }
        ids.insert(key.to_owned(), id);
        Ok(())
    }

    fn find_by_name(&self, key: &str) -> Result<Option<Vec<u8>>> {
        let parent = literal(&self.ensure_root_folder()?);
        let query = format!(
            "{parent} in parents and name={} and trashed=false",
            literal(key)
        );
        let mut ids = HashMap::new();
        self.files(&query, |file| {
            ensure!(file.name == key && file.matches_key(), "cloud conflict");
            self.record(&mut ids, file)
        })?;
        let Some(id) = ids.remove(key) else {
            self.ids.write().map_err(poisoned)?.remove(key);
            return Ok(None);
        };
        let bytes = self.media(&id)?;
        self.remember(key, id)?;
        Ok(Some(bytes))
    }
}

impl GoogleDrive for GoogleDriveRemote {
    fn drive_file_root(&self) -> &str {
        ROOT
    }
}

impl Cloud for GoogleDriveRemote {
    fn list(&self, prefix: &str) -> Result<Vec<String>> {
        ensure!(valid_path(prefix), "invalid Drive prefix");
        let parent = literal(&self.ensure_root_folder()?);
        let mut ids = HashMap::new();
        // Drive's name contains operator matches prefixes. Older objects have
        // only the path as their name, without a MIME type or psKey property.
        let mut query = format!("{parent} in parents and trashed=false");
        if prefix.starts_with("vault/journals/") {
            query.push_str(&format!(" and name contains {}", literal(prefix)));
        }
        self.files(&query, |file| {
            if file.name.starts_with(prefix) && valid_key(&file.name) {
                ensure!(file.matches_key(), "cloud conflict");
                self.record(&mut ids, file)?;
            }
            Ok(())
        })?;
        let mut keys: Vec<_> = ids.keys().cloned().collect();
        keys.sort_unstable();
        // Publish only a complete listing. A cycle or failed page cannot poison the cache.
        *self.ids.write().map_err(poisoned)? = ids;
        Ok(keys)
    }

    fn get(&self, key: &str) -> Result<Vec<u8>> {
        ensure!(valid_key(key), "invalid Drive key");
        let cached = self.ids.read().map_err(poisoned)?.get(key).cloned();
        if let Some(id) = cached {
            let response = self.download(&id)?;
            if response.status() != StatusCode::NOT_FOUND {
                return read_cloud_response(response, MAX_SEGMENT);
            }
            // Another client may have restored the same name under a new id.
            self.ids.write().map_err(poisoned)?.remove(key);
        }
        self.find_by_name(key)?
            .ok_or_else(|| CloudObjectMissing.into())
    }

    fn put_new(&self, key: &str, body: &[u8]) -> Result<()> {
        ensure!(valid_key(key), "invalid Drive key");
        ensure!(body.len() <= MAX_SEGMENT, "Drive segment too large");
        let _guard = self.creating.lock().map_err(poisoned)?;
        // A cached id can still serve bytes after a move, rename or trash.
        // Verify the live parent and name before acknowledging a write.
        if let Some(existing) = self.find_by_name(key)? {
            ensure!(existing == body, "cloud conflict");
            return Ok(());
        }
        let (content_type, bytes) = multipart(&self.ensure_root_folder()?, key, body);
        let file: DriveFile = self.json(
            self.client
                .post(format!("{}/files", self.upload))
                .query(&[("uploadType", "multipart"), ("fields", "id,name")])
                .header(CONTENT_TYPE, content_type)
                .body(bytes),
            false,
        )?;
        ensure!(file.name == key, "unexpected Drive upload name");
        check_id(&file.id)?;
        self.remember(key, file.id)
    }
}
