//! Serialize local client state, not the time spent waiting on remote services,
//! system dialogs or file scans. Each worker uses its own WAL connection.
use crate::{State, commands::Client, remote};
use anyhow::{Context, Result, ensure};
use ps_db::Partition;
use serde_json::Value;
use std::{io, sync::Arc};
use tauri::{AppHandle, Manager};

pub fn fits_request(value: &Value, limit: usize) -> bool {
    struct Budget(usize);
    impl io::Write for Budget {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0 = self
                .0
                .checked_sub(buf.len())
                .ok_or_else(|| io::Error::other("request too large"))?;
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    serde_json::to_writer(Budget(limit), value).is_ok()
}

fn connect(p: &Partition) -> Result<Partition> {
    Partition::attach(&p.dir, &p.scope)
}
impl Client {
    pub(crate) fn worker(&self, account: bool) -> Result<Self> {
        Ok(Self {
            root: self.root.clone(),
            personal: connect(&self.personal)?,
            account: if account {
                self.account.as_ref().map(connect).transpose()?
            } else {
                None
            },
            vault: self.vault.clone(),
            host: self.host.clone(),
            sessions: Default::default(),
            reconciler: self.reconciler.clone(),
            epoch: self.epoch.clone(),
            verified: false,
        })
    }
}

#[derive(Debug, PartialEq)]
enum Lane {
    Library,
    Sync,
    Remote,
    Local,
}

fn lane(name: &str) -> Lane {
    match name {
        "library_import_picker"
        | "library_import_folder"
        | "library_import_dropped"
        | "library_add_watch_root"
        | "library_relink_file"
        | "library_remove_watch_root"
        | "reader_system_lookup"
        | "media_save_png"
        | "notes_export_markdown"
        | "library_import_bytes"
        | "app_open_external_url" => Lane::Library,
        "auth_logout" | "auth_get_cached_session" => Lane::Local,
        "app_check_update" => Lane::Remote,
        "backup_export_local" | "backup_import_local" => Lane::Sync,
        "byos_get_status" => Lane::Local,
        n if n.starts_with("byos_") => Lane::Sync,
        n if matches!(
            n.split('_').next(),
            Some("auth" | "profile" | "reading" | "circle" | "powlshaw" | "inbox")
        ) =>
        {
            Lane::Remote
        }
        _ => Lane::Local,
    }
}

impl State {
    pub fn local<T>(&self, f: impl FnOnce(&mut Client) -> Result<T>) -> Result<T> {
        let mut guard = self.client.lock().map_err(|_| anyhow::anyhow!("locked"))?;
        f(guard.as_mut().context("client unavailable")?)
    }

    pub fn active<T>(
        &self,
        session: &remote::SharedAccess,
        f: impl FnOnce(&mut Client) -> Result<T>,
    ) -> Result<T> {
        self.local(|c| {
            ensure!(Arc::ptr_eq(session, &c.reconciler), "session changed");
            f(c)
        })
    }

    fn init(&self, app: &AppHandle) -> Result<()> {
        let mut guard = self.client.lock().map_err(|_| anyhow::anyhow!("locked"))?;
        if guard.is_none() {
            let c = Client::open(app, self.host.clone())?;
            let config = crate::commands::get(&c.personal, "lock", Value::Null)?;
            self.privacy.lock().unwrap().configure(&config, true);
            *guard = Some(c);
        }
        Ok(())
    }

    pub fn run_remote<T>(&self, f: impl FnOnce(&mut Client) -> Result<T>) -> Result<T> {
        let mut worker = self.local(|c| c.worker(true))?;
        f(&mut worker)
    }

    pub fn execute(&self, name: &str, args: &Value, app: &AppHandle) -> Result<Value> {
        self.init(app)?;
        if name == "applock_set_state" {
            let mut access = self.privacy.lock().unwrap();
            let now = std::time::Instant::now();
            return Ok(Value::Bool(match args["state"].as_str() {
                Some("hidden") => access.background(true, now),
                Some("visible") => access.background(false, now),
                Some("idle") => access.lock_now(),
                _ => anyhow::bail!("invalid app state"),
            }));
        }
        let epoch = self.privacy.lock().unwrap().begin(name)?;
        let mut result = self.run_command(name, args, app)?;
        let check = self
            .privacy
            .lock()
            .unwrap()
            .finish(name, epoch, &mut result);
        if check.is_err()
            && name == "reader_load_window"
            && let Some(token) = result["windowId"].as_str()
        {
            self.local(|c| {
                c.release_window(args["bookId"].as_str().unwrap_or_default(), token);
                Ok(())
            })?;
        }
        check?;
        Ok(result)
    }

    fn run_command(&self, name: &str, args: &Value, app: &AppHandle) -> Result<Value> {
        match lane(name) {
            Lane::Local => self.local(|c| c.execute(name, args, app)),
            Lane::Remote => self.run_remote(|worker| remote::execute(worker, name, args, app)),
            lane => {
                let gate = if lane == Lane::Library {
                    &self.imports
                } else {
                    &self.sync
                };
                let _guard = gate.lock().map_err(|_| anyhow::anyhow!("worker busy"))?;
                let mut worker = self.local(|client| client.worker(false))?;
                let result = worker.execute(name, args, app);
                // Only the foreground client owns cover tokens after import.
                self.local(|client| {
                    for (key, token) in worker.sessions {
                        if result.is_err() {
                            client.host.close(&token);
                        } else if let Some(old) = client.sessions.insert(key, token) {
                            client.host.close(&old);
                        }
                    }
                    Ok(())
                })?;
                result
            }
        }
    }

    #[cfg(desktop)]
    fn rescan(&self, app: &AppHandle) -> Result<()> {
        use tauri::Emitter;
        let Ok(_guard) = self.imports.try_lock() else {
            return Ok(());
        };
        let roots = self.local(|c| {
            Ok(c.personal
                .db
                .prepare("SELECT uri FROM watch_roots")?
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?)
        })?;
        if !roots.is_empty() {
            let mut personal = self.local(|c| connect(&c.personal))?;
            let mut changed = false;
            for root in roots {
                let path = std::path::Path::new(&root);
                if !path.is_symlink()
                    && path.is_dir()
                    && let Ok(scan) = ps_importer::scan_report(&mut personal, path, true)
                {
                    changed |= scan.changed;
                }
            }
            if changed {
                let _ = app.emit_to("main", "ps-shelf-changed", ());
            }
        }
        Ok(())
    }
}

pub fn foreground(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        if state.init(&app).is_err() {
            return;
        }
        if let Ok(Some(session)) =
            state.local(|c| Ok(c.account.as_ref().map(|_| c.reconciler.clone())))
        {
            remote::refresh_later(&app, &session, true);
        }
        #[cfg(desktop)]
        let _ = state.rescan(&app);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_json_budget_handles_escaping_and_utf8() {
        let input = serde_json::json!({"value":["中文\n", 403, "\"\\", null]});
        let length = input.to_string().len();
        assert!(fits_request(&input, length));
        assert!(!fits_request(&input, length - 1));
    }
    #[test]
    fn blocking_commands_use_separate_lanes() {
        for name in [
            "auth_get_session",
            "reading_enroll",
            "circle_list_feed",
            "inbox_list",
            "profile_update",
            "powlshaw_list_salon",
        ] {
            assert_eq!(lane(name), Lane::Remote);
        }
        for name in [
            "library_import_picker",
            "library_add_watch_root",
            "library_import_bytes",
        ] {
            assert_eq!(lane(name), Lane::Library);
        }
        assert_eq!(lane("byos_trigger_sync"), Lane::Sync);
        for name in [
            "auth_get_cached_session",
            "library_list_shelf",
            "reader_save_progress",
            "reader_list_marks",
            "byos_get_status",
        ] {
            assert_eq!(lane(name), Lane::Local);
        }
    }
}

#[cfg(all(test, desktop))]
mod concurrency_tests {
    use super::*;
    use crate::{commands, reader};
    use serde_json::json;
    use std::{sync::mpsc, time::Duration};

    #[test]
    fn waiting_response_does_not_lock_shelf_notes_or_account_switch() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let state = State::default();
        let personal = Partition::open(&temp.path().join("personal"), "device")?;
        commands::prepare(&personal)?;
        let mut client = Client {
            personal,
            root: temp.path().into(),
            account: None,
            vault: ps_keystore::native::SystemStore,
            host: state.host.clone(),
            sessions: Default::default(),
            reconciler: Default::default(),
            epoch: Default::default(),
            verified: false,
        };
        client.activate("old")?;
        let old = client.account.as_ref().unwrap();
        commands::set(
            old,
            "session",
            &json!({"accountScope":"other","authenticated":true}),
        )?;
        assert!(client.cached_session()?.is_null());
        commands::set(
            old,
            "session",
            &json!({"accountScope":"old","authenticated":true}),
        )?;
        assert_eq!(client.cached_session()?["accountScope"], "old");
        assert!(Partition::attach(&old.dir, "acct:new").is_err());
        for n in 1..=2 {
            let file = temp.path().join(format!("{n}.txt"));
            std::fs::write(&file, format!("A sentence from book {n}."))?;
            ps_importer::import(&mut client.personal, &file, ps_importer::Mode::Link)?;
        }
        *state.client.lock().unwrap() = Some(client);
        let (ready, waiting) = mpsc::sync_channel(0);
        let (send, recv) = mpsc::channel();
        std::thread::scope(|threads| -> Result<()> {
            let state = &state;
            let blocked = threads.spawn(move || {
                state.run_remote(|worker| {
                    ready.send(())?;
                    recv.recv_timeout(Duration::from_secs(15))?;
                    assert!(state.active(&worker.reconciler, |_| Ok(())).is_err());
                    assert_eq!(worker.account.as_ref().unwrap().scope, "acct:old");
                    assert!(remote::lock_readable(&worker.reconciler, "old", "old").is_err());
                    assert_eq!(
                        worker
                            .personal
                            .db
                            .query_row("SELECT count(*) FROM marks", [], |r| r
                                .get::<_, usize>(0))?,
                        2
                    );
                    Ok(())
                })
            });
            waiting.recv_timeout(Duration::from_secs(5))?;
            let begin = std::time::Instant::now();
            assert!(state.client.try_lock().is_ok());
            state.local(|c|{
                let shelf = c.shelf(None)?;
                assert_eq!(shelf.as_array().unwrap().len(),2);
                for row in shelf.as_array().unwrap() {
                    let book=&row["id"];
                    let hits=reader::execute(c,"reader_search_fts",&json!({"query":"sentence","bookId":book}))?;
                    assert_eq!(hits.as_array().unwrap().len(),1);
                    let mark=json!({"id":commands::id(),"bookId":book,"note":"local","exact":"sentence","anchorState":"attached","visibility":"private_self","startUtf16":2,"endUtf16":10});
                    reader::execute(c,"reader_upsert_mark",&json!({"mark":mark}))?;
                    reader::execute(c,"reader_save_progress",&json!({"params":{"bookId":book,"chapterIndex":0,"chapterKey":"ch-0","elapsedSeconds":10}}))?;
                }
                c.activate("new")?;
                assert!(c.cached_session()?.is_null());
                Ok(())
            })?;
            if std::env::var_os("PS_TEST_SLOW_RESPONSE").is_some() {
                eprintln!(
                    "local bookshelf, search, two marks, progress and account switch: {:?}",
                    begin.elapsed()
                );
                std::thread::sleep(Duration::from_secs(5));
            }
            send.send(())?;
            blocked.join().unwrap()
        })
    }
}
