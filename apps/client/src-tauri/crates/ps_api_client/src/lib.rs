mod routes;
use anyhow::{Context, Result, ensure};
use ps_db::Partition;
use ps_reader_host::ReaderHost;
use reqwest::{
    Method,
    blocking::{Client, RequestBuilder},
    redirect::Policy,
};
pub use routes::ROUTES;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};
const MAX_DENIAL_WRITE_ATTEMPTS: usize = 3;
pub struct ApiClient {
    client: Client,
    bearer: Option<String>,
}
impl ApiClient {
    pub fn new(token: Option<String>) -> Result<Self> {
        Self::with_client_version(token, env!("CARGO_PKG_VERSION"))
    }

    pub fn with_client_version(token: Option<String>, version: &str) -> Result<Self> {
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
                .connect_timeout(Duration::from_secs(12))
                .timeout(Duration::from_secs(30))
                .tcp_keepalive(Duration::from_secs(30))
                .pool_idle_timeout(Duration::from_secs(45))
                .build()?,
            bearer: token,
        })
    }

    pub fn base_url(&self) -> &str {
        "https://powlshaw.com"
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
    pub fn status(&self, refs: &[Revision]) -> Result<StatusBatch> {
        ensure!((1..=100).contains(&refs.len()));
        let mut keys = HashSet::new();
        for r in refs {
            r.check()?;
            ensure!(keys.insert(r.book_ref.as_str()));
        }
        let body: serde_json::Value = self
            .request("POST", "/api/mobile/reading/status")?
            .json(&serde_json::json!({"books":refs}))
            .send()?
            .error_for_status()?
            .json()?;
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
                        mime: "image/jpeg".into(),
                        bytes: vec![],
                    },
                )]),
            )
        };
        let token = session()?;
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
            assert!(session().is_err());
        }
        assert!(
            h.handle(&format!("psreader://localhost/v3/{token}/i"))
                .is_err()
        );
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
        Ok(())
    }
}
