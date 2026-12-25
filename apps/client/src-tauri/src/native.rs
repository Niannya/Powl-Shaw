use anyhow::{Context, Result, ensure};
use ps_keystore::KeyStore;
use serde_json::Value as V;
#[cfg(mobile)]
use serde_json::json;
use std::{
    fs::File,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
#[cfg(not(target_os = "android"))]
use tauri_plugin_dialog::DialogExt;
#[cfg(not(target_os = "android"))]
pub type Vault = ps_keystore::native::SystemStore;
#[cfg(target_os = "android")]
pub struct Vault(AppHandle);

#[cfg(mobile)]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    #[cfg(target_os = "ios")]
    tauri::ios_plugin_binding!(init_plugin_system_chrome);
    tauri::plugin::Builder::new("system-chrome")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            let handle = api.register_android_plugin("com.powlshaw.app", "SystemChromePlugin")?;
            #[cfg(target_os = "ios")]
            let handle = api.register_ios_plugin(init_plugin_system_chrome)?;
            app.manage(handle);
            Ok(())
        })
        .build()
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
pub fn init(app: &AppHandle) -> Result<(PathBuf, Vault)> {
    #[cfg(mobile)]
    let root = PathBuf::from(
        call(app, "root", json!({}))?["path"]
            .as_str()
            .context("storage")?,
    );
    #[cfg(desktop)]
    let root = app.path().app_local_data_dir()?;
    #[cfg(target_os = "android")]
    let mut vault = Vault(app.clone());
    #[cfg(not(target_os = "android"))]
    let mut vault = ps_keystore::native::SystemStore;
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
    Ok((root, vault))
}
pub fn back_intercept(app: &AppHandle, enabled: bool) -> Result<V> {
    #[cfg(target_os = "android")]
    call(app, "backIntercept", json!({"enabled": enabled}))?;
    #[cfg(not(target_os = "android"))]
    let _ = (app, enabled);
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
pub fn backup_file(app: &AppHandle, name: &str) -> Result<File> {
    #[cfg(target_os = "android")]
    {
        let pick = call(app, "pick", json!({"save":name}))?;
        descriptor(
            app,
            pick["files"][0]["uri"].as_str().context("cancelled")?,
            "wt",
        )
    }
    #[cfg(not(target_os = "android"))]
    {
        let file = app
            .dialog()
            .file()
            .set_file_name(name)
            .blocking_save_file()
            .context("cancelled")?;
        #[cfg(desktop)]
        return Ok(File::create(file.into_path()?)?);
        #[cfg(target_os = "ios")]
        {
            use tauri_plugin_fs::FsExt;
            let mut opts = tauri_plugin_fs::OpenOptions::new();
            opts.write(true).create(true).truncate(true);
            Ok(app.fs().open(file, opts)?)
        }
    }
}

fn import_one(
    p: &mut ps_db::Partition,
    path: &Path,
    link: bool,
    relink: Option<&str>,
) -> Result<String> {
    use sha2::{Digest, Sha256};
    if let Some(id) = relink {
        let mut digest = Sha256::new();
        let size = std::io::copy(&mut File::open(path)?, &mut digest)?;
        let fingerprint = format!("sha256:{:x}:{size}", digest.finalize());
        ensure!(
            p.db.query_row(
                "SELECT stable_identity FROM local_books WHERE id=?",
                [id],
                |r| r.get::<_, String>(0)
            )? == fingerprint
        );
        if p.db.execute("UPDATE file_bindings SET uri=?,status='ready',fingerprint=? WHERE book_id=? AND EXISTS(SELECT 1 FROM local_books WHERE id=? AND storage_mode='link' AND availability='ready')",rusqlite::params![path.to_str(),fingerprint,id,id])?==1{return Ok(id.into())}
    }
    ps_importer::import(
        p,
        path,
        if link {
            ps_importer::Mode::Link
        } else {
            ps_importer::Mode::Copy
        },
    )
}
pub fn pick(
    app: &AppHandle,
    p: &mut ps_db::Partition,
    folder: bool,
    link: bool,
    relink: Option<&str>,
) -> Result<(Vec<String>, Option<String>)> {
    let mut ids = Vec::new();
    #[cfg(desktop)]
    {
        let dialog = app.dialog().file();
        if folder {
            let Some(path) = dialog.blocking_pick_folder() else {
                return Ok((ids, None));
            };
            let root = path.into_path()?;
            return Ok((
                ps_importer::scan(p, &root)?,
                Some(root.to_string_lossy().into_owned()),
            ));
        }
        let dialog = dialog.add_filter(
            "Books",
            &["epub", "md", "txt", "cbz", "zip", "mobi", "azw3"],
        );
        let files = if relink.is_some() {
            dialog.blocking_pick_file().into_iter().collect()
        } else {
            dialog.blocking_pick_files().unwrap_or_default()
        };
        for file in files {
            ids.push(import_one(p, &file.into_path()?, link, relink)?);
        }
        Ok((ids, None))
    }
    #[cfg(mobile)]
    {
        use std::io::Read;
        #[cfg(target_os = "android")]
        let selected = call(
            app,
            "pick",
            json!({"multiple":relink.is_none(),"folder":folder,"persist":link||folder}),
        )?;
        #[cfg(target_os = "ios")]
        let selected = {
            let files = app
                .dialog()
                .file()
                .blocking_pick_files()
                .unwrap_or_default();
            json!({"files":files.into_iter().map(|f|json!({"uri":f.to_string(),"name":f.to_string()})).collect::<Vec<_>>()})
        };
        for item in selected["files"].as_array().context("files")? {
            let uri = item["uri"].as_str().context("uri")?;
            let name = item["name"]
                .as_str()
                .context("name")?
                .rsplit('/')
                .next()
                .context("name")?;
            if name.contains(['\\', ':'])
                || !matches!(
                    name.rsplit('.')
                        .next()
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .as_str(),
                    "epub" | "md" | "txt" | "cbz" | "zip" | "mobi" | "azw3"
                )
            {
                continue;
            }
            #[cfg(target_os = "android")]
            let file = descriptor(app, uri, "r")?;
            #[cfg(target_os = "ios")]
            let file = {
                use tauri_plugin_fs::FsExt;
                let mut opts = tauri_plugin_fs::OpenOptions::new();
                opts.read(true);
                app.fs()
                    .open(tauri_plugin_fs::FilePath::Url(uri.parse()?), opts)?
            };
            let tmp = tempfile::tempdir_in(&p.dir)?;
            let path = tmp.path().join(name);
            ensure!(
                std::io::copy(
                    &mut file.take(ps_importer::MAX + 1),
                    &mut File::create(&path)?
                )? <= ps_importer::MAX
            );
            let id = import_one(p, &path, link, relink)?;
            if link {
                p.db.execute(
                    "UPDATE file_bindings SET uri=? WHERE book_id=? AND uri=?",
                    rusqlite::params![uri, id, path.to_str()],
                )?;
            }
            ids.push(id);
        }
        Ok((ids, selected["root"].as_str().map(str::to_owned)))
    }
}
