use anyhow::{Context, Result, ensure};
use ps_keystore::KeyStore;
use serde_json::Value as V;
use serde_json::json;
use std::{
    fs::File,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
#[cfg(not(target_os = "android"))]
use tauri_plugin_dialog::DialogExt;
#[cfg(not(target_os = "android"))]
pub type Vault = ps_keystore::native::SystemStore;
#[cfg(target_os = "android")]
#[derive(Clone)]
pub struct Vault(AppHandle);

#[cfg(mobile)]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    #[cfg(target_os = "ios")]
    tauri::ios_plugin_binding!(init_plugin_system_chrome);
    let builder = tauri::plugin::Builder::new("system-chrome")
        .js_init_script(if cfg!(target_os = "android") {
            "Object.defineProperty(window,'__PS_MOBILE_OS__',{value:'android'})"
        } else {
            "Object.defineProperty(window,'__PS_MOBILE_OS__',{value:'ios'})"
        })
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            let handle = api.register_android_plugin("com.powlshaw.app", "SystemChromePlugin")?;
            #[cfg(target_os = "ios")]
            let handle = api.register_ios_plugin(init_plugin_system_chrome)?;
            #[cfg(target_os = "ios")]
            app.manage(PendingOAuth::default());
            app.manage(handle);
            Ok(())
        });
    #[cfg(target_os = "ios")]
    let builder = builder.on_event(|app, event| {
        use tauri::Emitter;
        if let tauri::RunEvent::Opened { urls } = event {
            for url in urls {
                let Some(nonce) = mobile_oauth_nonce(url) else {
                    continue;
                };
                if !app
                    .state::<crate::State>()
                    .drive_auth
                    .accepts_callback(&nonce)
                {
                    continue;
                }
                if let Ok(mut pending) = app.state::<PendingOAuth>().lock() {
                    *pending = Some(url.to_string());
                }
                let _ = app.emit_to("main", "ps-oauth-callback", json!({"url":url.as_str()}));
            }
        }
    });
    builder.build()
}
#[cfg(mobile)]
pub fn call(app: &AppHandle, method: &str, args: V) -> Result<V> {
    Ok(app
        .state::<tauri::plugin::PluginHandle<tauri::Wry>>()
        .run_mobile_plugin(method, args)?)
}
#[cfg(target_os = "android")]
impl KeyStore for Vault {
    fn get(&self, k: &str) -> Result<Option<String>> {
        Ok(
            call(&self.0, "vault", json!({"op":"get","key":k}))?["value"]
                .as_str()
                .map(str::to_owned),
        )
    }
    fn set(&mut self, k: &str, v: &str) -> Result<()> {
        call(&self.0, "vault", json!({"op":"set","key":k,"value":v}))?;
        Ok(())
    }
    fn remove(&mut self, k: &str) -> Result<()> {
        call(&self.0, "vault", json!({"op":"remove","key":k}))?;
        Ok(())
    }
}
fn legacy(_app: &AppHandle, _key: &str) -> Result<Option<String>> {
    #[cfg(mobile)]
    return Ok(
        call(_app, "vault", json!({"op":"legacy","key":_key}))?["value"]
            .as_str()
            .map(str::to_owned),
    );
    #[cfg(desktop)]
    Ok(None)
}
// Refresh callbacks need an owned handle to the same platform store. They
// already run under State.client and must never acquire that mutex again.
pub fn vault(_app: &AppHandle) -> Vault {
    #[cfg(target_os = "android")]
    return Vault(_app.clone());
    #[cfg(not(target_os = "android"))]
    ps_keystore::native::SystemStore
}

pub fn init(app: &AppHandle) -> Result<(PathBuf, Vault)> {
    #[cfg(mobile)]
    let root = PathBuf::from(
        call(app, "root", json!({}))?["path"]
            .as_str()
            .context("storage")?,
    );
    #[cfg(desktop)]
    let root = app.path().app_local_data_dir()?;
    let mut vault = vault(app);
    let mut migrate = |path: PathBuf, scope: &str, keys: Vec<String>| -> Result<()> {
        if path.try_exists()? {
            ensure!(path.is_file() && !path.is_symlink());
            ps_migration::migrate(&path, scope, || {
                let mut ok = true;
                for key in keys {
                    if vault.get(&key)?.is_some() {
                        continue;
                    }
                    if let Some(token) = legacy(app, &key)? {
                        if ps_keystore::parse_legacy(&format!("capacitor-storage_{key}"), &token)
                            .is_err()
                        {
                            ok = false;
                            continue;
                        }
                        ok &= ps_keystore::transfer(
                            &mut vault,
                            &format!("capacitor-storage_{key}"),
                            &token,
                        )?;
                        continue;
                    }
                    if key.starts_with("device_token_") {
                        ok = false
                    }
                }
                Ok(ok)
            })?;
        }
        Ok(())
    };
    migrate(
        root.join("personal/library.sqlite"),
        "device",
        ["gdrive", "onedrive", "webdav", "s3"]
            .map(|p| format!("byos_refresh_{p}"))
            .into(),
    )?;
    let accounts = root.join("accounts");
    if accounts.try_exists()? {
        ensure!(!accounts.is_symlink());
        for entry in std::fs::read_dir(accounts)? {
            let entry = entry?;
            let scope = entry.file_name().into_string().ok().context("scope")?;
            if entry.file_type()?.is_dir() && ps_db::safe_key(&scope) {
                migrate(
                    entry.path().join("account.sqlite"),
                    &format!("acct:{scope}"),
                    vec![format!("device_token_{scope}")],
                )?;
            }
        }
    }
    crate::media::prune_abandoned_drops(&root.join("personal"));
    Ok((root, vault))
}
pub fn back_intercept(app: &AppHandle, enabled: bool) -> Result<V> {
    #[cfg(target_os = "android")]
    call(app, "backIntercept", json!({"enabled": enabled}))?;
    #[cfg(not(target_os = "android"))]
    let _ = (app, enabled);
    Ok(V::Null)
}

pub fn selection_menu(app: &AppHandle, enabled: bool) -> Result<V> {
    #[cfg(target_os = "android")]
    call(app, "selectionMenu", json!({"enabled": enabled}))?;
    #[cfg(not(target_os = "android"))]
    let _ = (app, enabled);
    Ok(V::Null)
}

#[cfg(target_os = "ios")]
type PendingOAuth = std::sync::Mutex<Option<String>>;

#[cfg(any(mobile, test))]
pub(crate) fn mobile_oauth_nonce(url: &reqwest::Url) -> Option<String> {
    if !url.as_str().starts_with("com.powlshaw.app://oauth/gdrive?") {
        return None;
    }
    crate::sync::callback_result(url)
        .ok()
        .map(|(nonce, _)| nonce)
}

pub fn take_pending_oauth(app: &AppHandle, nonce: Option<&str>) -> Result<Option<String>> {
    #[cfg(mobile)]
    let matches = |raw: &str| {
        reqwest::Url::parse(raw)
            .ok()
            .and_then(|url| mobile_oauth_nonce(&url))
            .is_some_and(|received| nonce.is_none_or(|expected| received == expected))
    };
    #[cfg(target_os = "android")]
    {
        let result = call(app, "takePendingOAuth", json!({"nonce": nonce}))?;
        Ok(result["url"]
            .as_str()
            .filter(|raw| matches(raw))
            .map(str::to_owned))
    }
    #[cfg(target_os = "ios")]
    {
        let pending = app.state::<PendingOAuth>();
        let mut pending = pending.lock().map_err(|_| anyhow::anyhow!("locked"))?;
        Ok(pending.take_if(|raw| matches(raw)))
    }
    #[cfg(desktop)]
    {
        let _ = (app, nonce);
        Ok(None)
    }
}

const PENDING_OAUTH_KEY: &str = "byos_gdrive_pkce";
const OAUTH_TIMEOUT_MS: i64 = 300_000;

/// Return only the restart-safe public part of a pending OAuth attempt.
/// The PKCE verifier and all tokens remain in the personal partition.
pub(crate) fn pending_oauth_metadata(p: &ps_db::Partition) -> Result<Option<V>> {
    let state = crate::commands::get(p, PENDING_OAUTH_KEY, V::Null)?;
    let Some(nonce) = state["nonce"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
    else {
        return Ok(None);
    };
    let Some(created_at_ms) = state["createdAtMs"].as_i64() else {
        return Ok(None);
    };
    let Some(expires_at_ms) = created_at_ms.checked_add(OAUTH_TIMEOUT_MS) else {
        return Ok(None);
    };
    Ok(Some(json!({"nonce": nonce, "expiresAtMs": expires_at_ms})))
}

pub fn open_external_url(app: &AppHandle, url: &str) -> Result<V> {
    ensure!(
        url.starts_with("https://")
            && !url.chars().any(|c| c.is_whitespace()
                || c.is_control()
                || matches!(c, '\'' | '"' | '<' | '>'))
            && (url.starts_with("https://powlshaw.com/")
                || url.starts_with("https://github.com/Tzimtzum414/PowlShaw/")
                || url.starts_with("https://accounts.google.com/o/oauth2/"))
    );
    #[cfg(not(mobile))]
    let _ = app;
    #[cfg(mobile)]
    {
        call(app, "openUrl", json!({"key": url}))
    }
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer.exe")
        .arg(url)
        .spawn()?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open").arg(url).spawn()?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open").arg(url).spawn()?;
    #[cfg(not(mobile))]
    Ok(V::Null)
}

pub fn chrome(app: &AppHandle, state: &V) -> Result<V> {
    let hex = state["surfaceHex"].as_str().context("surface")?;
    ensure!(
        hex.len() == 7 && hex.starts_with('#') && hex[1..].bytes().all(|b| b.is_ascii_hexdigit())
    );
    #[cfg(mobile)]
    call(app, "chrome", state.clone())?;
    #[cfg(desktop)]
    if let Some(w) = app.get_webview_window("main") {
        let n = u32::from_str_radix(&hex[1..], 16)?;
        w.set_background_color(Some(tauri::window::Color(
            (n >> 16) as u8,
            (n >> 8) as u8,
            n as u8,
            255,
        )))?;
    }
    Ok(V::Null)
}

#[cfg(target_os = "android")]
pub fn descriptor(app: &AppHandle, uri: &str, op: &str) -> Result<File> {
    use std::os::fd::FromRawFd;
    let fd = i32::try_from(
        call(app, "descriptor", json!({"op":op,"key":uri}))?["fd"]
            .as_u64()
            .context("fd")?,
    )?;
    // The private Kotlin bridge transfers ownership using ParcelFileDescriptor.detachFd().
    Ok(unsafe { File::from_raw_fd(fd) })
}
/// Keep iOS access to a provider URL only for the lifetime of the file.
#[cfg(target_os = "ios")]
pub(crate) struct ScopedAccess<'a> {
    app: &'a AppHandle,
    file: Option<tauri_plugin_fs::FilePath>,
}
#[cfg(target_os = "ios")]
impl<'a> ScopedAccess<'a> {
    pub fn new(app: &'a AppHandle) -> Self {
        Self { app, file: None }
    }
    pub fn open(
        &mut self,
        file: tauri_plugin_fs::FilePath,
        opts: tauri_plugin_fs::OpenOptions,
    ) -> Result<File> {
        use tauri_plugin_fs::FsExt;
        if matches!(&file,tauri_plugin_fs::FilePath::Url(url) if url.scheme()=="file") {
            self.file = Some(file.clone());
        }
        Ok(self.app.fs().open(file, opts)?)
    }
}
#[cfg(target_os = "ios")]
impl Drop for ScopedAccess<'_> {
    fn drop(&mut self) {
        use tauri_plugin_fs::FsExt;
        if let Some(file) = self.file.take() {
            let _ = self.app.fs().stop_accessing_security_scoped_resource(file);
        }
    }
}
pub fn pick_backup(app: &AppHandle) -> Result<Option<File>> {
    #[cfg(target_os = "android")]
    {
        let pick = call(
            app,
            "pick",
            json!({"multiple":false,"folder":false,"persist":false}),
        )?;
        let Some(uri) = pick["files"][0]["uri"].as_str() else {
            return Ok(None);
        };
        descriptor(app, uri, "r").map(Some)
    }
    #[cfg(not(target_os = "android"))]
    {
        let dialog = app.dialog().file();
        #[cfg(desktop)]
        let dialog = dialog.add_filter("PowlShaw", &["psv3", "psbak", "zip"]);
        #[cfg(target_os = "ios")]
        let dialog = dialog.set_file_access_mode(tauri_plugin_dialog::FileAccessMode::Copy);
        let Some(file) = dialog.blocking_pick_file() else {
            return Ok(None);
        };
        Ok(Some(File::open(file.into_path()?)?))
    }
}

// Journal::export borrows the writer. Only the owner's explicit flush after a
// successful export publishes it. Dropping an unfinished export removes staging.
pub struct BackupFile {
    file: File,
    publish: Option<Box<dyn FnOnce() -> Result<()>>>,
    verified: Option<std::fs::Metadata>,
}

impl Write for &mut BackupFile {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if self.publish.is_none() {
            return Err(std::io::Error::other("backup already closed"));
        }
        self.file.write(bytes)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.file.flush()
    }
}

impl BackupFile {
    #[cfg(desktop)]
    fn beside(destination: PathBuf) -> Result<Self> {
        let parent = destination.parent().context("backup directory")?;
        let (file, stage) = tempfile::NamedTempFile::new_in(parent)?.into_parts();
        Ok(Self {
            file,
            verified: None,
            publish: Some(Box::new(move || {
                stage.persist(destination)?;
                Ok(())
            })),
        })
    }

    /// Text exports share the staging and the system picker, not the PSV3 checks.
    fn publish_text(mut self, text: &str) -> Result<()> {
        let publish = self.publish.take().context("already closed")?;
        self.file.write_all(text.as_bytes())?;
        self.file.sync_all()?;
        publish()
    }

    pub fn metadata(&self) -> std::io::Result<std::fs::Metadata> {
        match &self.verified {
            Some(metadata) => Ok(metadata.clone()),
            None => self.file.metadata(),
        }
    }

    pub fn flush(&mut self) -> Result<()> {
        use std::io::{BufReader, Read, Seek};
        let publish = self.publish.take().context("backup already closed")?;
        self.file.flush()?;
        self.file.sync_all()?;
        let metadata = self.file.metadata()?;
        ensure!(metadata.len() <= ps_sync_byos::MAX_BACKUP_EXPANDED);
        self.file.rewind()?;
        // Walk the PSV3 record boundaries, including both terminators. Skip
        // large originals without reading a second copy into memory.
        let mut reader = BufReader::new(&mut self.file);
        let mut word = [0; 4];
        reader.read_exact(&mut word)?;
        ensure!(&word == b"PSV3", "invalid backup");
        // Mirror Journal::restore's private record, metadata and book limits.
        let mut records = 0;
        let mut record_bytes = 0u64;
        loop {
            reader.read_exact(&mut word)?;
            let len = u32::from_be_bytes(word);
            if len == 0 {
                break;
            }
            ensure!(len as usize <= ps_sync_byos::MAX_SEGMENT);
            records += 1;
            record_bytes += u64::from(len) + 4;
            ensure!(records <= 100_000 && record_bytes <= 128 << 20);
            reader.seek_relative(i64::from(len))?;
        }
        let mut books = 0;
        loop {
            let mut size = [0; 8];
            reader.read_exact(&mut size)?;
            let len = u64::from_be_bytes(size);
            if len == 0 {
                break;
            }
            books += 1;
            ensure!(books <= 4096 && len <= ps_importer::MAX);
            reader.seek_relative(len as i64)?;
        }
        ensure!(reader.read(&mut word)? == 0, "trailing backup data");
        publish()?;
        self.verified = Some(metadata);
        Ok(())
    }
}

#[derive(Debug)]
struct SaveCancelled;

impl std::fmt::Display for SaveCancelled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("save_cancelled")
    }
}

impl std::error::Error for SaveCancelled {}

fn is_save_cancelled(error: &anyhow::Error) -> bool {
    error.downcast_ref::<SaveCancelled>().is_some()
        || error.chain().any(|cause| {
            matches!(
                cause.to_string().trim().to_ascii_lowercase().as_str(),
                "backup export cancelled"
                    | "backup export canceled"
                    | "cancelled"
                    | "canceled"
                    | "user_cancelled"
                    | "user_canceled"
            )
        })
}

fn verify_notes_export_access(
    client: Option<&crate::commands::Client>,
    book_id: Option<&str>,
    scope_key: Option<&str>,
) -> Result<()> {
    if book_id.is_none() && scope_key.is_none() {
        return Ok(());
    }
    let client = client.context("notes export context")?;
    let active_scope = client
        .account
        .as_ref()
        .map(|partition| partition.scope.as_str())
        .unwrap_or("device");
    if active_scope != "device" {
        ensure!(!client.cached_session()?.is_null(), "account unavailable");
    }
    if let Some(scope_key) = scope_key {
        ensure!(
            !scope_key.trim().is_empty()
                && (scope_key == active_scope
                    || scope_key == active_scope.strip_prefix("acct:").unwrap_or(active_scope))
        );
    }
    if let Some(book_id) = book_id {
        let partition = client.part(book_id)?;
        if let Some(scope_key) = scope_key {
            ensure!(
                scope_key == partition.scope
                    || scope_key
                        == partition
                            .scope
                            .strip_prefix("acct:")
                            .unwrap_or(&partition.scope)
            );
        }
    }
    Ok(())
}

/// Returns null when the reader closes the picker, so the page never claims a save.
pub fn save_notes(app: &AppHandle, name: &str, markdown: &str) -> Result<V> {
    save_notes_with_context(app, name, markdown, None, None, None)
}

pub fn save_notes_with_context(
    app: &AppHandle,
    name: &str,
    markdown: &str,
    client: Option<&crate::commands::Client>,
    book_id: Option<&str>,
    scope_key: Option<&str>,
) -> Result<V> {
    verify_notes_export_access(client, book_id, scope_key)?;
    match backup_file(app, name).and_then(|file| file.publish_text(markdown)) {
        Ok(()) => Ok(json!({"filename":name})),
        Err(error) if is_save_cancelled(&error) => Ok(V::Null),
        Err(error) => Err(error),
    }
}

pub fn backup_file(app: &AppHandle, name: &str) -> Result<BackupFile> {
    #[cfg(desktop)]
    {
        let destination = app
            .dialog()
            .file()
            .set_file_name(name)
            .blocking_save_file()
            .ok_or_else(|| anyhow::Error::new(SaveCancelled))?
            .into_path()?;
        BackupFile::beside(destination)
    }
    #[cfg(mobile)]
    {
        ensure!(Path::new(name).file_name().and_then(|s| s.to_str()) == Some(name));
        let root = call(app, "root", json!({}))?;
        let stage = tempfile::Builder::new()
            .prefix(".backup-")
            .tempdir_in(root["path"].as_str().context("storage")?)?;
        let file = File::create_new(stage.path().join(name))?;
        let app = app.clone();
        let name = name.to_owned();
        Ok(BackupFile {
            file,
            verified: None,
            publish: Some(Box::new(move || {
                call(
                    &app,
                    "exportBackup",
                    json!({"path":stage.path().join(name)}),
                )?;
                Ok(())
            })),
        })
    }
}

// The mobile picker stages a private copy on the partition's filesystem. Give
// it a permanent name without replacing an existing original or copying it twice.
fn keep_staged_copy(
    p: &mut ps_db::Partition,
    path: &Path,
    id: &str,
    fingerprint: &str,
    size: u64,
) -> Result<()> {
    ensure!(p.scope == "device" && ps_db::safe_key(id));
    ensure!(path.starts_with(&p.dir) && !path.is_symlink() && path.is_file());
    ensure!(!p.dir.join("originals").is_symlink());
    std::fs::OpenOptions::new()
        .write(true)
        .open(path)?
        .sync_all()?;
    let tx = p.db.transaction()?;
    let format: String = tx.query_row(
        "SELECT format FROM local_books WHERE id=? AND stable_identity=?
         AND storage_mode='link' AND availability='ready'",
        [id, fingerprint],
        |row| row.get(0),
    )?;
    ensure!(ps_db::safe_key(&format));
    let ext = if format == "FIXED_EPUB" {
        "EPUB"
    } else {
        format.as_str()
    };
    let relative = format!("originals/{id}.{ext}");
    let destination = p.dir.join(&relative);
    tx.execute(
        "INSERT INTO assets(id,book_id,kind,relative_path,size,digest,mime,state)
         VALUES(?1,?1,'source_book',?2,?3,?4,'application/octet-stream','ready')",
        rusqlite::params![id, relative, size, fingerprint],
    )?;
    ensure!(
        tx.execute(
            "UPDATE file_bindings SET uri=?,fingerprint=?,status='ready',permission_ref=NULL,
             modified_ns=NULL WHERE book_id=?",
            rusqlite::params![relative, fingerprint, id],
        )? == 1
    );
    tx.execute(
        "UPDATE local_books SET storage_mode='copy',file_size_bytes=?,local_file_released=0 WHERE id=?",
        rusqlite::params![size, id],
    )?;
    std::fs::hard_link(path, &destination)?;
    if let Err(error) = tx.commit() {
        let _ = std::fs::remove_file(destination);
        return Err(error.into());
    }
    Ok(())
}

fn import_one(
    p: &mut ps_db::Partition,
    path: &Path,
    link: bool,
    relink: Option<&str>,
    mobile_uri: Option<&str>,
) -> Result<String> {
    use sha2::{Digest, Sha256};
    if let Some(id) = relink {
        use std::io::Read;
        ensure!(!path.is_symlink() && path.is_file());
        let mut digest = Sha256::new();
        let size = std::io::copy(
            &mut File::open(path)?.take(ps_importer::MAX + 1),
            &mut digest,
        )?;
        ensure!(size <= ps_importer::MAX, "import_file_too_large");
        let fingerprint = format!("sha256:{:x}:{size}", digest.finalize());
        let ready_link: bool = p.db.query_row(
            "SELECT storage_mode='link' AND availability='ready' FROM local_books
             WHERE id=? AND stable_identity=?",
            [id, &fingerprint],
            |row| row.get(0),
        )?;
        if ready_link {
            if link {
                let uri = mobile_uri
                    .or_else(|| path.to_str())
                    .context("path encoding")?;
                ensure!(p.db.execute(
                    "UPDATE file_bindings SET uri=?,status='ready',fingerprint=?,modified_ns=NULL
                     WHERE book_id=?",
                    rusqlite::params![uri, fingerprint, id],
                )? == 1);
            } else {
                keep_staged_copy(p, path, id, &fingerprint, size)?;
            }
            return Ok(id.into());
        }
    }
    let id = ps_importer::import(
        p,
        path,
        if link {
            ps_importer::Mode::Link
        } else {
            ps_importer::Mode::Copy
        },
    )?;
    if link && let Some(uri) = mobile_uri {
        let staged = path.canonicalize()?;
        p.db.execute(
            "UPDATE file_bindings SET uri=? WHERE book_id=? AND uri=?",
            rusqlite::params![uri, id, staged.to_str()],
        )?;
    }
    Ok(id)
}

// A picker copy is temporary. Keep only an originals/ binding, even when
// reselecting a book linked by a previous build without a security bookmark.
#[cfg(any(target_os = "ios", all(test, desktop)))]
fn import_ios_copy(p: &mut ps_db::Partition, path: &Path, relink: Option<&str>) -> Result<String> {
    use std::io::Read;
    ensure!(path.is_absolute() && path.is_file() && !path.is_symlink());
    let id = if let Some(id) = relink {
        id.to_owned()
    } else {
        let id = ps_importer::import(p, path, ps_importer::Mode::Copy)?;
        let copied: bool = p.db.query_row(
            "SELECT storage_mode='copy' FROM local_books WHERE id=?",
            [&id],
            |row| row.get(0),
        )?;
        if copied {
            return Ok(id);
        }
        id
    };
    let tmp = tempfile::tempdir_in(&p.dir)?;
    let staged = tmp.path().join(path.file_name().context("filename")?);
    ensure!(
        std::io::copy(
            &mut File::open(path)?.take(ps_importer::MAX + 1),
            &mut File::create_new(&staged)?
        )? <= ps_importer::MAX,
        "import_file_too_large"
    );
    import_one(p, &staged, false, Some(&id), None)
}

pub(crate) fn import_error_code(error: &anyhow::Error) -> &'static str {
    let message = format!("{error:#}");
    if message.contains("import_directory_unsupported") {
        "import_directory_unsupported"
    } else if message.contains("import_file_too_large") {
        "import_file_too_large"
    } else if message.contains("import_drm_protected") {
        "import_drm_protected"
    } else if message.contains("import_empty_file")
        || message.contains("no chapters")
        || message.contains("no readable pages")
    {
        "import_empty_file"
    } else if message.contains("permission")
        || message.contains("Permission denied")
        || error
            .downcast_ref::<std::io::Error>()
            .is_some_and(|e| e.kind() == std::io::ErrorKind::PermissionDenied)
    {
        "import_permission_denied"
    } else {
        "import_unsupported_format"
    }
}
#[derive(Default)]
pub(crate) struct Picked {
    pub ids: Vec<String>,
    pub root: Option<String>,
    pub failures: Vec<V>,
}
fn failure(name: &str, error: &anyhow::Error) -> V {
    let leaf = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let name = leaf
        .chars()
        .filter(|c| !c.is_control())
        .take(180)
        .collect::<String>();
    json!({"name":if name.is_empty(){"文件"}else{&name},"reason":import_error_code(error)})
}
pub fn pick(
    app: &AppHandle,
    p: &mut ps_db::Partition,
    folder: bool,
    link: bool,
    relink: Option<&str>,
) -> Result<Picked> {
    let mut batch = Picked::default();
    #[cfg(not(target_os = "ios"))]
    let link = link || relink.is_some();
    #[cfg(target_os = "ios")]
    {
        let _ = link;
        ensure!(!folder, "import_directory_unsupported");
    }
    #[cfg(not(target_os = "android"))]
    {
        let dialog = app.dialog().file();
        #[cfg(desktop)]
        if folder {
            let Some(path) = dialog.blocking_pick_folder() else {
                return Ok(batch);
            };
            let root = path.into_path()?;
            let report = ps_importer::scan_report(p, &root, false)?;
            batch.root = Some(root.canonicalize()?.to_string_lossy().into_owned());
            batch.ids = report.imported;
            batch.failures = report
                .failures
                .into_iter()
                .map(|(name, error)| failure(&name, &error))
                .collect();
            return Ok(batch);
        }
        #[cfg(target_os = "ios")]
        let dialog = dialog.set_file_access_mode(tauri_plugin_dialog::FileAccessMode::Copy);
        #[cfg(desktop)]
        let dialog = dialog.add_filter(
            "Books",
            &["epub", "md", "txt", "cbz", "zip", "mobi", "azw3"],
        );
        let files = if relink.is_some() {
            dialog.blocking_pick_file().into_iter().collect()
        } else {
            dialog.blocking_pick_files().unwrap_or_default()
        };
        if relink.is_some() && files.is_empty() {
            anyhow::bail!("import_cancelled");
        }
        for file in files {
            let mut name = String::new();
            // into_path decodes file:// URLs exactly once and preserves plain paths.
            let result = file
                .into_path()
                .map_err(anyhow::Error::from)
                .and_then(|path| {
                    name = path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned();
                    #[cfg(desktop)]
                    {
                        import_one(p, &path, link, relink, None)
                    }
                    #[cfg(target_os = "ios")]
                    {
                        import_ios_copy(p, &path, relink)
                    }
                });
            match result {
                Ok(id) => batch.ids.push(id),
                Err(error) if relink.is_some() => return Err(error),
                Err(error) => batch.failures.push(failure(&name, &error)),
            }
        }
        Ok(batch)
    }
    #[cfg(target_os = "android")]
    {
        use std::io::Read;
        let selected = call(
            app,
            "pick",
            json!({"multiple":relink.is_none(),"folder":folder,"persist":link||folder}),
        )?;
        let Some(items) = selected["files"].as_array() else {
            if relink.is_some() {
                anyhow::bail!("import_cancelled");
            }
            return Ok(batch);
        };
        if relink.is_some() && items.is_empty() {
            anyhow::bail!("import_cancelled");
        }
        for item in items {
            let result = (|| -> Result<String> {
                let uri = item["uri"].as_str().context("uri")?;
                ensure!(
                    !uri.contains(['\n', '\r', '\0']),
                    "import_permission_denied"
                );
                let name = item["name"]
                    .as_str()
                    .unwrap_or("book.bin")
                    .rsplit(['/', '\\'])
                    .next()
                    .filter(|name| !name.is_empty())
                    .unwrap_or("book.bin");
                let name = name.replace(':', "_");
                let file = descriptor(app, uri, "r")?;
                let tmp = tempfile::tempdir_in(&p.dir)?;
                let path = tmp.path().join(name);
                ensure!(
                    std::io::copy(
                        &mut file.take(ps_importer::MAX + 1),
                        &mut File::create(&path)?
                    )? <= ps_importer::MAX,
                    "import_file_too_large"
                );
                let persisted = item["persisted"].as_bool().unwrap_or(false);
                import_one(p, &path, link && persisted, relink, Some(uri))
            })();
            match result {
                Ok(id) => batch.ids.push(id),
                Err(error) if relink.is_some() => return Err(error),
                Err(error) => batch
                    .failures
                    .push(failure(item["name"].as_str().unwrap_or(""), &error)),
            }
        }
        batch.root = selected["root"].as_str().map(str::to_owned);
        Ok(batch)
    }
}

pub fn volume_turn(app: &AppHandle, enabled: bool) -> Result<V> {
    #[cfg(target_os = "android")]
    call(app, "volumeTurn", json!({"enabled":enabled}))?;
    #[cfg(not(target_os = "android"))]
    let _ = (app, enabled);
    Ok(V::Null)
}

pub fn share_png(app: &AppHandle, filename: &str, base64_png: &str) -> Result<V> {
    let (name, _) = crate::media::png(filename, base64_png)?;
    #[cfg(mobile)]
    return call(
        app,
        "sharePng",
        json!({"filename": name, "base64Png": base64_png}),
    );
    #[cfg(desktop)]
    {
        let _ = (app, name);
        Ok(json!({"shared": false}))
    }
}

pub fn copy_png(app: &AppHandle, filename: &str, base64_png: &str) -> Result<V> {
    let (name, _) = crate::media::png(filename, base64_png)?;
    #[cfg(mobile)]
    return call(
        app,
        "copyPng",
        json!({"filename": name, "base64Png": base64_png}),
    );
    #[cfg(desktop)]
    {
        let _ = (app, name);
        Ok(json!({"copied": false}))
    }
}

pub fn save_png(app: &AppHandle, filename: &str, base64_png: &str) -> Result<V> {
    let (name, bytes) = crate::media::png(filename, base64_png)?;
    #[cfg(target_os = "android")]
    {
        drop(bytes);
        call(
            app,
            "savePng",
            json!({"filename":name,"base64Png":base64_png}),
        )
    }
    #[cfg(not(target_os = "android"))]
    {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("PNG", &["png"])
            .set_file_name(name)
            .blocking_save_file()
        else {
            return Ok(json!({"saved":false}));
        };
        #[cfg(desktop)]
        let (mut out, path) = {
            let mut path = file.into_path()?;
            let out = if path.extension().is_none() {
                path.set_extension("png");
                File::create_new(&path)?
            } else {
                ensure!(
                    path.extension()
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
                );
                File::create(&path)?
            };
            (out, path.to_string_lossy().into_owned())
        };
        #[cfg(target_os = "ios")]
        let mut access = ScopedAccess::new(app);
        #[cfg(target_os = "ios")]
        let (mut out, path) = {
            let path = file.to_string();
            let mut opts = tauri_plugin_fs::OpenOptions::new();
            opts.write(true).create(true).truncate(true);
            (access.open(file, opts)?, path)
        };
        out.write_all(&bytes)?;
        out.sync_all()?;
        Ok(json!({"saved":true,"path":path}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn import_errors_survive_picker_wrapping() {
        for (message, expected) in [
            ("import_drm_protected", "import_drm_protected"),
            ("no chapters", "import_empty_file"),
            ("no readable pages", "import_empty_file"),
            ("unknown type", "import_unsupported_format"),
        ] {
            let error = anyhow::anyhow!(message).context("picker");
            assert_eq!(import_error_code(&error), expected);
            assert_eq!(import_error_code(&anyhow::anyhow!(expected)), expected);
        }
    }

    #[cfg(desktop)]
    #[test]
    fn notes_text_replaces_the_target_only_when_complete() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let destination = dir.path().join("notes.md");
        std::fs::write(&destination, "旧笔记")?;
        drop(BackupFile::beside(destination.clone())?);
        assert_eq!(std::fs::read_to_string(&destination)?, "旧笔记");
        BackupFile::beside(destination.clone())?.publish_text("# 破晓读书笔记\n")?;
        assert_eq!(std::fs::read_to_string(&destination)?, "# 破晓读书笔记\n");
        assert_eq!(std::fs::read_dir(dir.path())?.count(), 1);
        Ok(())
    }

    #[test]
    fn backup_only_replaces_the_destination_after_successful_export() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let destination = dir.path().join("old.psv3");
        fs::write(&destination, b"previous backup")?;
        let db = rusqlite::Connection::open_in_memory()?;
        let journal = ps_sync_byos::Journal::open(&db)?;
        let source = dir.path().join("missing.txt");
        {
            let mut out = BackupFile::beside(destination.clone())?;
            assert!(journal.export(&mut out, &[&source]).is_err());
        }
        assert_eq!(fs::read(&destination)?, b"previous backup");
        {
            let mut out = BackupFile::beside(destination.clone())?;
            journal.export(&mut out, &[])?;
            out.file.set_len(15)?;
            assert!(out.flush().is_err());
        }
        assert_eq!(fs::read(&destination)?, b"previous backup");
        assert_eq!(fs::read_dir(dir.path())?.count(), 1);
        fs::write(&source, b"book")?;
        let mut out = BackupFile::beside(destination.clone())?;
        journal.export(&mut out, &[&source])?;
        Write::flush(&mut &mut out)?;
        assert_eq!(fs::read(&destination)?, b"previous backup");
        out.flush()?;
        let mut expected = Vec::new();
        journal.export(&mut expected, &[&source])?;
        assert_eq!(fs::read(&destination)?, expected);
        assert_eq!(out.metadata()?.len(), expected.len() as u64);
        Ok(())
    }

    #[cfg(desktop)]
    #[test]
    fn ios_picker_copies_new_and_previously_linked_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut p = ps_db::Partition::open(dir.path(), "device")?;
        for (name, legacy) in [("new #1.txt", false), ("old %20.txt", true)] {
            let path = dir.path().join(name);
            fs::write(&path, name)?;
            if legacy {
                ps_importer::import(&mut p, &path, ps_importer::Mode::Link)?;
            }
            let url = tauri::Url::from_file_path(&path).unwrap();
            let picked = tauri_plugin_dialog::FilePath::Url(url).into_path()?;
            assert_eq!(picked, path);
            let id = import_ios_copy(&mut p, &picked, None)?;
            fs::remove_file(path)?;
            let uri: String = p.db.query_row(
                "SELECT uri FROM file_bindings JOIN local_books ON book_id=id
                 WHERE id=? AND storage_mode='copy' AND permission_ref IS NULL",
                [id],
                |row| row.get(0),
            )?;
            assert!(uri.starts_with("originals/"));
            assert_eq!(fs::read_to_string(p.dir.join(uri))?, name);
        }
        Ok(())
    }

    #[test]
    fn relink_keeps_a_durable_copy_only_after_identity_and_storage_checks() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut p = ps_db::Partition::open(root.path(), "device")?;
        let source = root.path().join("original.txt");
        fs::write(&source, b"original text")?;
        let id = ps_importer::import(&mut p, &source, ps_importer::Mode::Link)?;
        let stage = tempfile::tempdir_in(&p.dir)?;
        let path = stage.path().join("book.bin");
        let uri = "content://books/42";
        let binding = |p: &ps_db::Partition| -> Result<(String, String)> {
            Ok(p.db.query_row(
                "SELECT b.storage_mode,f.uri FROM local_books b JOIN file_bindings f
                 ON b.id=f.book_id WHERE b.id=?",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?)
        };
        fs::copy(&source, &path)?;
        import_one(&mut p, &path, true, Some(&id), Some(uri))?;
        assert_eq!(binding(&p)?, ("link".into(), uri.into()));
        fs::write(&path, b"different text")?;
        assert!(import_one(&mut p, &path, false, Some(&id), Some(uri)).is_err());
        assert_eq!(binding(&p)?, ("link".into(), uri.into()));
        fs::copy(&source, &path)?;
        let original = p.dir.join(format!("originals/{id}.TXT"));
        fs::write(&original, b"existing file")?;
        assert!(import_one(&mut p, &path, false, Some(&id), Some(uri)).is_err());
        assert_eq!(fs::read(&original)?, b"existing file");
        assert_eq!(binding(&p)?, ("link".into(), uri.into()));
        fs::remove_file(&original)?;
        assert_eq!(import_one(&mut p, &path, false, Some(&id), Some(uri))?, id);
        stage.close()?;
        let (mode, relative) = binding(&p)?;
        assert_eq!(mode, "copy");
        assert_eq!(p.dir.join(&relative), original);
        assert_eq!(fs::read(&original)?, b"original text");
        let asset: String = p.db.query_row(
            "SELECT relative_path FROM assets WHERE book_id=? AND kind='source_book'",
            [&id],
            |row| row.get(0),
        )?;
        assert_eq!(asset, relative);
        Ok(())
    }
}
