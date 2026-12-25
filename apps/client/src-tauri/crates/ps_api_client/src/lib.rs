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
pub struct ApiClient {
    client: Client,
    bearer: Option<String>,
}
impl ApiClient {
    pub fn new(token: Option<String>) -> Result<Self> {
        Ok(Self {
            client: Client::builder()
                .redirect(Policy::none())
                .https_only(true)
                .timeout(Duration::from_secs(30))
                .build()?,
            bearer: token,
        })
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
                format!("https://powlshaw.com{path}"),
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
#[derive(Default)]
pub struct Reconciler {
    heads: HashMap<String, (u64, bool)>,
}
impl Reconciler {
    /// A restoration frame can only request a fresh, authenticated status.
    pub fn frame(
        &mut self,
        raw: &[u8],
        host: &ReaderHost,
        account: &mut Partition,
    ) -> Result<Option<Event>> {
        ensure!(raw.len() <= 4096);
        let event: Event = serde_json::from_slice(raw)?;
        let key = &event.book_ref;
        validate(key, event.revision)?;
        if self
            .heads
            .get(key)
            .is_some_and(|(n, _)| *n >= event.revision)
        {
            return Ok(None);
        }
        host.revoke_book_immediately(key);
        if event.status == EventStatus::TakenDown {
            account.purge_taken_down_book(key)?;
        }
        self.heads.insert(
            key.clone(),
            (event.revision, event.status == EventStatus::Restored),
        );
        Ok(Some(event))
    }
    pub fn reconcile(
        &mut self,
        book: &BookState,
        host: &ReaderHost,
        account: &mut Partition,
    ) -> Result<bool> {
        book.check()?;
        let key = &book.book_ref;
        if self
            .heads
            .get(key)
            .is_some_and(|&(n, pending)| n > book.revision || (n == book.revision && !pending))
        {
            return Ok(false);
        }
        if book.status == "taken_down" {
            host.revoke_book_immediately(key);
            account.purge_taken_down_book(key)?;
        } else {
            if !book.can_read {
                host.revoke_book_immediately(key);
            }
            account.set_enrollment(
                key,
                book.enrolled == Some(true) && book.can_read,
                &book.status,
                book.revision,
            )?;
            if book.can_read {
                host.authorize_after_reconciliation(key);
            }
        }
        self.heads.insert(key.clone(), (book.revision, false));
        Ok(true)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn allowlist() -> Result<()> {
        assert_eq!(ROUTES.len(), 49);
        let c = ApiClient::new(Some("test".into()))?;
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
        let state = serde_json::from_str(
            r#"{"bookRef":"b","status":"concluded","revision":3,"canRead":true,"enrolled":true,"softDeleted":true}"#,
        )?;
        assert!(r.reconcile(&state, &h, &mut account)?);
        session()?;
        Ok(())
    }
}
