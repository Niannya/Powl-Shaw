use crate::{native, reader, remote, sync};
use anyhow::{Context, Result, ensure};
use ps_api_client::Reconciler;
use ps_db::Partition;
use ps_keystore::KeyStore;
use ps_reader_host::ReaderHost;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value as V, json};
use std::{collections::HashMap, path::PathBuf, sync::Arc};
use tauri::AppHandle;

pub struct Client {
    pub personal: Partition,
    pub account: Option<Partition>,
    pub vault: native::Vault,
    pub root: PathBuf,
    pub host: Arc<ReaderHost>,
    pub sessions: HashMap<String, String>,
    pub reconciler: Arc<std::sync::Mutex<Reconciler>>,
    pub epoch: Arc<std::sync::atomic::AtomicU64>,
    pub verified: bool,
}
pub fn text<'a>(v: &'a V, k: &str) -> Result<&'a str> {
    v[k].as_str().context("field")
}
pub fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn now() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap()
}
pub fn get(p: &Partition, k: &str, default: V) -> Result<V> {
    let data =
        p.db.query_row("SELECT value FROM client_settings WHERE key=?", [k], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    Ok(match data {
        Some(s) => serde_json::from_str(&s)?,
        None => default,
    })
}
pub fn set(p: &Partition, k: &str, v: &V) -> Result<()> {
    p.db.execute(
        "INSERT OR REPLACE INTO client_settings VALUES(?,?)",
        params![k, v.to_string()],
    )?;
    Ok(())
}
pub fn prepare(p: &Partition) -> Result<()> {
    p.db.execute_batch("CREATE TABLE IF NOT EXISTS client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT")?;
    Ok(())
}
fn defaults(k: &str) -> V {
    match k {
        "appearance" => {
            json!({"themePreference":"system","interfacePaper":"washi","paperMist":true,"largeText":false})
        }
        "typography" => {
            json!({"fontSizePx":18,"lineHeight":1.85,"marginPreset":"standard","fontKey":"default","usePublisherStyles":false,"dayPaper":"warm","nightPaper":"obsidian","extraDim":0,"pageTurnMode":"cover","writingDirection":"horizontal","twoColumnDesktop":true,"oneHandNextOnly":false,"showHeaderFooterMeta":true,"immersiveHideStatusBar":false,"volumeKeyTurn":false,"defaultHighlightStyle":"fill"})
        }
        _ => {
            json!({"enabled":false,"hasPin":false,"biometricEnabled":false,"idleLockSeconds":300,"privacyMaskOnBackground":false,"hideTitleInShortcuts":false})
        }
    }
}
fn settings(k: &str, input: &V) -> V {
    let mut result = defaults(k);
    for (name, v) in result.as_object_mut().unwrap() {
        if std::mem::discriminant(v) == std::mem::discriminant(&input[name]) {
            *v = input[name].clone()
        }
    }
    result
}
impl Client {
    pub fn open(app: &AppHandle, host: Arc<ReaderHost>) -> Result<Self> {
        let (root, vault) = native::init(app)?;
        let personal = Partition::open(&root.join("personal"), "device")?;
        prepare(&personal)?;
        let mut c = Self {
            personal,
            account: None,
            vault,
            root,
            host,
            sessions: HashMap::new(),
            reconciler: Default::default(),
            epoch: Arc::default(),
            verified: false,
        };
        // Only the last active legacy account may resume. An explicit V3 logout
        // persists null, overriding the old value even if the old key still exists.
        let legacy=c.personal.db.query_row("SELECT json_extract(value_json,'$.accountScope') FROM golden_kv WHERE key='state_v1' AND json_valid(value_json)",[],|r|r.get::<_,Option<String>>(0)).optional()?.flatten();
        if let Some(scope) = get(&c.personal, "scope", json!(legacy))?.as_str()
            && ps_db::safe_key(scope)
            && c.vault.get(&format!("device_token_{scope}"))?.is_some()
        {
            c.activate(scope)?;
            c.refresh_subscription(app);
        }
        Ok(c)
    }
    pub fn parts(&self) -> impl Iterator<Item = &Partition> {
        std::iter::once(&self.personal).chain(self.account.as_ref())
    }
    pub fn part(&self, id: &str) -> Result<&Partition> {
        for p in self.parts() {
            if p.db.query_row("SELECT EXISTS(SELECT 1 FROM local_books WHERE id=? AND status!='taken_down' AND availability!='quarantine' AND (source_kind IN ('local','personal_cloud') OR (source_kind='reading_book' AND enrolled=1)))",[id],|r|r.get::<_,bool>(0))?{return Ok(p)}
        }
        anyhow::bail!("book unavailable")
    }
    pub fn execute(&mut self, name: &str, a: &V, app: &AppHandle) -> Result<V> {
        let p = &self.personal;
        let book = a["bookId"].as_str().unwrap_or("");
        let ids = || -> Result<Vec<&str>> {
            a["bookIds"]
                .as_array()
                .context("ids")?
                .iter()
                .map(|v| v.as_str().context("id"))
                .collect()
        };
        let null = V::Null;
        match name {
            "prefs_get_appearance" | "prefs_get_typography" => {
                let key = &name[10..];
                get(p, key, defaults(key))
            }
            "prefs_save_appearance" | "prefs_save_typography" => {
                let key = &name[11..];
                set(p, key, &settings(key, &a["prefs"]))?;
                Ok(null)
            }
            "library_list_shelf" => {
                #[cfg(desktop)]
                {
                    let roots = self
                        .personal
                        .db
                        .prepare("SELECT uri FROM watch_roots")?
                        .query_map([], |r| r.get::<_, String>(0))?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    for root in roots {
                        let path = std::path::Path::new(&root);
                        if path.is_dir() && !path.is_symlink() {
                            let _ = ps_importer::scan(&mut self.personal, path);
                        }
                    }
                }
                self.shelf(None)
            }
            "library_list_groups" => Ok(json!(p.groups()?)),
            "library_create_group" => {
                let key = id();
                let order = p.groups()?.len() as i64;
                let label = text(a, "name")?.trim();
                p.save_group(&key, label, order)?;
                Ok(json!({"id":key,"name":label,"sortOrder":order,"bookCount":0}))
            }
            "library_delete_group" => {
                p.delete_group(text(a, "groupId")?)?;
                Ok(null)
            }
            "library_assign_group" => {
                let tx = p.db.unchecked_transaction()?;
                for b in ids()? {
                    if let Some(group) = a["groupId"].as_str() {
                        p.membership(group, b, true)?
                    } else {
                        p.db.execute(
                            "UPDATE shelf_books SET deleted_at=unixepoch()*1000 WHERE book_id=?",
                            [b],
                        )?;
                    }
                }
                tx.commit()?;
                Ok(null)
            }
            "library_update_metadata" | "library_set_hide_annotations" => {
                let p = self.part(book)?;
                let patch = &a["patch"];
                if let Some(h) = a["hide"].as_bool() {
                    set(p, &format!("hide:{book}"), &json!(h))?;
                    return Ok(null);
                }
                if let Some(memo) = patch["bookMemo"].as_str() {
                    set(p, &format!("memo:{book}"), &json!(memo))?;
                }
                if let Some(cover) = patch["coverUrl"].as_str() {
                    ensure!(cover.starts_with("data:image/") || cover.starts_with("https://"));
                    set(p, &format!("cover:{book}"), &json!(cover))?;
                } else if patch.get("coverUrl").is_some() {
                    set(p, &format!("cover:{book}"), &null)?;
                }
                p.db.execute("INSERT INTO book_metadata_overrides(book_id,title,author) VALUES(?,?,?) ON CONFLICT(book_id) DO UPDATE SET title=coalesce(excluded.title,title),author=coalesce(excluded.author,author),revision=revision+1",params![book,patch["title"].as_str(),patch["author"].as_str()])?;
                Ok(self.shelf(Some(&[book.into()]))?[0].clone())
            }
            "library_mark_finished" => {
                for b in ids()? {
                    let p = self.part(b)?;
                    let done = a["finished"].as_bool().context("finished")?;
                    let keys=p.db.prepare("SELECT coalesce(stable_chapter_key,href) FROM spine_items WHERE book_id=?")?.query_map([b],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                    for k in keys {
                        p.complete(b, &k, done)?;
                    }
                    set(p, &format!("finished:{b}"), &json!(done))?;
                }
                Ok(null)
            }
            "library_reset_progress" => {
                let p = self.part(book)?;
                p.clear_progress(book)?;
                set(p, &format!("finished:{book}"), &null)?;
                Ok(null)
            }
            "library_remove_books" => {
                for b in ids()? {
                    let personal = self.part(b)?.scope == "device";
                    self.close_book(b);
                    let p = if personal {
                        &mut self.personal
                    } else {
                        self.account.as_mut().context("session")?
                    };
                    p.delete_book(b)?;
                }
                Ok(null)
            }
            "library_import_picker"
            | "library_import_folder"
            | "library_add_watch_root"
            | "library_relink_file" => {
                let folder = matches!(name, "library_import_folder" | "library_add_watch_root");
                let relink = name == "library_relink_file";
                let (ids, root) = native::pick(
                    app,
                    &mut self.personal,
                    folder,
                    folder || relink || a["mode"] == "link",
                    relink.then_some(book),
                )?;
                if name == "library_add_watch_root"
                    && let Some(root) = root
                {
                    self.personal.db.execute(
                        "INSERT OR REPLACE INTO watch_roots VALUES(?,?,unixepoch()*1000)",
                        params![root, ids.len().to_string()],
                    )?;
                    return reader::root_item(&self.personal, &root);
                }
                if name == "library_add_watch_root" {
                    return Ok(null);
                }
                let books = self.shelf(Some(&ids))?;
                Ok(if relink { books[0].clone() } else { books })
            }
            "library_list_watch_roots" | "library_remove_watch_root" => reader::roots(p, a),
            "reader_load_chapters" => {
                if self.part(book)?.scope != "device" {
                    self.refresh_subscription(app);
                }
                self.chapters(book, app)
            }
            "reader_system_lookup" => {
                let term = text(a, "term")?;
                ensure!(!term.is_empty() && term.len() < 512);
                #[cfg(target_os = "android")]
                return Ok(
                    native::call(app, "lookup", json!({"op":"lookup","key":term}))?["opened"]
                        .clone(),
                );
                #[cfg(not(target_os = "android"))]
                Ok(json!(false))
            }
            n if n.starts_with("reader_")
                || n.starts_with("stats_")
                || n.starts_with("storage_") =>
            {
                reader::execute(self, n, a)
            }
            "applock_get_config" => get(p, "lock", defaults("lock")),
            "applock_save_config" => {
                let mut config = settings("lock", &a["config"]);
                let old = self.vault.get("lock_pin")?;
                if old.is_some() && get(p, "lock", defaults("lock"))?["enabled"] == true {
                    ensure!(self.verified);
                }
                if let Some(pin) = a["newPin"].as_str() {
                    self.vault.set("lock_pin", &ps_keystore::hash_pin(pin)?)?;
                }
                config["hasPin"] = json!(old.is_some() || a["newPin"].is_string());
                ensure!(config["enabled"] != true || config["hasPin"] == true);
                set(p, "lock", &config)?;
                Ok(config)
            }
            "applock_verify_pin" => {
                self.verified = self
                    .vault
                    .get("lock_pin")?
                    .is_some_and(|h| ps_keystore::verify_pin(a["pin"].as_str().unwrap_or(""), &h));
                Ok(json!(self.verified))
            }
            n if n.starts_with("byos_") || n == "backup_export_local" => {
                sync::execute(self, n, a, app)
            }
            _ => remote::execute(self, name, a, app),
        }
    }
}
