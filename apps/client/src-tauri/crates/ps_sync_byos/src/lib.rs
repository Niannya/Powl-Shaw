mod changes;
#[path = "gdrive.rs"]
pub mod drive;
mod library;
mod transport;
use anyhow::{Context, Result, ensure};
pub use drive::{DriveAccountInfo, GoogleDriveRemote};
use library::review::Restoring;
pub use library::review::{
    BackupReview, NoteUndo, import_notes, preview_library, restore_reviewed,
};
pub use library::{RestoreReport, restore_library, restore_library_report};
use ps_migration::{Candidate, Decision, LegacyDemoFilter};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::Path,
};
pub use transport::*;

/// Successful WebDAV/S3 probe. IPC serializes the elapsed time as latencyMs.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub detail: &'static str,
}

/// Safe, serializable probe failure. Never includes the endpoint, a credential,
/// a server response body or raw transport diagnostics.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTestError {
    pub ok: bool,
    pub latency_ms: u64,
    pub error_code: &'static str,
    pub detail: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
}

impl std::fmt::Display for ConnectionTestError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.error_code, self.detail)?;
        if let Some(status) = self.status {
            write!(f, " (HTTP {status})")?;
        }
        Ok(())
    }
}

impl std::error::Error for ConnectionTestError {}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DestinationKind {
    WebDav,
    S3,
    #[serde(rename = "gdrive")]
    GoogleDrive,
}

pub const MAX_SEGMENT: usize = 256 * 1024;
// Bound both raw PSV3 and ZIP-wrapped backups, including non-seekable providers.
pub const MAX_BACKUP_INPUT: u64 = 2 << 30;
pub const MAX_BACKUP_EXPANDED: u64 = 4 << 30;
pub const MAX_BACKUP_RATIO: u64 = 100;
const MAX_BACKUP_RECORDS: usize = 100_000;
const MAX_BACKUP_BOOKS: usize = 4096;
const MAX_BACKUP_METADATA: u64 = 128 << 20;
fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 160
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}
fn valid_digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Operation {
    pub operation_id: String,
    pub vault_id: String,
    pub scope_key: String,
    pub table: String,
    pub generation: u64,
    pub base_revision: u64,
    pub op: String,
    pub row: Value,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub writer: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parents: Vec<String>,
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SyncConflictItem {
    pub id: String,
    pub entity_label: String,
    pub book_title: String,
    pub local_text: String,
    pub remote_text: String,
    pub local_updated_at: String,
    pub remote_updated_at: String,
}
fn check_private(v: &Value) -> Result<()> {
    match v {
        Value::Array(a) => {
            for item in a {
                check_private(item)?;
            }
        }
        Value::Object(m) => {
            for (k, v) in m {
                ensure!(
                    !matches!(
                        k.as_str(),
                        "uri"
                            | "sourcePath"
                            | "source_path"
                            | "relative_path"
                            | "permission_ref"
                            | "credential_ref"
                            | "bookmarkData"
                            | "token"
                            | "password"
                    ),
                    "device-specific data"
                );
                if k == "scope_key" {
                    ensure!(v == "device");
                }
                if k.ends_with("_json")
                    && let Some(s) = v.as_str()
                {
                    let inner: Value = serde_json::from_str(s)?;
                    check_private(&inner)?;
                }
                check_private(v)?;
            }
        }
        _ => {}
    }
    Ok(())
}
impl Operation {
    fn deleted(&self) -> bool {
        self.op == "delete" || (self.table == "marks" && !self.row["deleted_at"].is_null())
    }
    fn book_id(&self) -> String {
        if self.table == "local_books" {
            field(&self.row, "id")
        } else if self.table == "preferences" && self.row["target_kind"] == "book" {
            field(&self.row, "target_id")
        } else {
            field(&self.row, "book_id")
        }
    }
    fn key_fields(&self) -> Result<&'static [&'static str]> {
        Ok(match self.table.as_str() {
            "local_books" => {
                if self.op == "put" {
                    ensure!(matches!(
                        self.row["source_kind"].as_str(),
                        Some("local" | "personal_cloud")
                    ));
                }
                &["id"]
            }
            "marks" | "bookmarks" | "shelves" | "reading_sessions" => &["id"],
            "shelf_books" => &["shelf_id", "book_id"],
            "preferences" => &["target_kind", "target_id", "key"],
            "reading_progress" | "book_metadata_overrides" => &["book_id"],
            "book_settings" => {
                let key = self.row["key"].as_str().context("book setting")?;
                ensure!(
                    match key {
                        "memo" => self.deleted() || self.row["value"].is_string(),
                        "hide_annotations" => self.deleted() || self.row["value"].is_boolean(),
                        _ => false,
                    },
                    "invalid book setting"
                );
                &["book_id", "key"]
            }
            "chapter_completions" => &["book_id", "reading_round", "chapter_key"],
            _ => anyhow::bail!("non-personal table"),
        })
    }
    fn key(&self) -> Result<String> {
        ensure!(
            !self.operation_id.is_empty()
                && !self.vault_id.is_empty()
                && self.scope_key == "device"
                && matches!(self.op.as_str(), "put" | "delete")
                && (self.writer.is_empty() || valid_id(&self.writer))
        );
        check_private(&self.row)?;
        ensure!(
            self.parents.iter().all(|p| valid_digest(p)),
            "invalid parent"
        );
        let fields = self.key_fields()?;
        let mut key = vec![json!(self.vault_id), json!(self.table)];
        for field in fields {
            let v = &self.row[*field];
            ensure!(v.is_string() || v.is_u64());
            key.push(v.clone());
        }
        Ok(serde_json::to_string(&key)?)
    }
}
pub struct Segment {
    pub path: String,
    pub bytes: Vec<u8>,
}
impl Segment {
    pub fn new(
        device: &str,
        epoch: u64,
        seq: u64,
        previous: Option<&str>,
        ops: &[Operation],
    ) -> Result<Self> {
        ensure!(
            valid_id(device)
                && epoch > 0
                && seq > 0
                && (1..=100).contains(&ops.len())
                && previous.is_none_or(valid_digest)
        );
        let mut bytes = Vec::new();
        for (i, op) in ops.iter().enumerate() {
            op.key()?;
            let mut line = serde_json::to_value(op)?;
            if i == 0 {
                line["previous"] = json!(previous);
            }
            serde_json::to_writer(&mut bytes, &line)?;
            bytes.push(b'\n');
            ensure!(bytes.len() <= MAX_SEGMENT);
        }
        let path = format!(
            "vault/journals/{device}/{epoch}-{seq}-{}.ndjson",
            digest(&bytes)
        );
        Ok(Self { path, bytes })
    }
    pub fn digest(&self) -> String {
        digest(&self.bytes)
    }
    pub fn upload(&self, cloud: &impl Cloud) -> Result<()> {
        ensure!(self.path.ends_with(&format!("-{}.ndjson", self.digest())));
        cloud.put_new(&self.path, &self.bytes)
    }
}
fn field(row: &Value, key: &str) -> String {
    match &row[key] {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        v => v.to_string(),
    }
}

fn conflict_label(table: &str) -> &'static str {
    match table {
        "marks" => "划线与笔记",
        "bookmarks" => "书签",
        "shelves" => "书架分组",
        "shelf_books" => "书籍分组",
        "reading_progress" => "阅读进度",
        "chapter_completions" => "章节进度",
        "reading_sessions" => "阅读统计",
        "preferences" => "阅读设置",
        "book_settings" => "单书阅读设置",
        "book_metadata_overrides" => "书籍信息",
        "local_books" | "books" => "书架记录",
        _ => "阅读记录",
    }
}

// Only human-facing text and numeric positions may enter summaries. Never
// fall back to dumping an unknown locator, setting key or serialized row.
fn snippet(value: &Value) -> Option<String> {
    let raw = value.as_str()?.trim();
    if raw.is_empty() || raw.contains(['{', '}', '[', ']']) || valid_digest(raw) {
        return None;
    }
    let lower = raw.to_ascii_lowercase();
    if lower
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .any(|word| {
            library::TABLES.contains(&word)
                || matches!(
                    word,
                    "client_settings" | "journal_ops" | "select" | "insert" | "update" | "delete"
                )
        })
    {
        return None;
    }
    let mut chars = raw.chars().filter(|c| !c.is_control());
    let mut text = chars.by_ref().take(80).collect::<String>();
    if chars.next().is_some() {
        text.push('…');
    }
    (!text.is_empty()).then_some(text)
}

fn book_title(db: &Connection, op: &Operation) -> Result<Option<String>> {
    if op.table == "local_books" {
        return Ok(snippet(&op.row["title"]));
    }
    let book = op.book_id();
    if book.is_empty() || !db.table_exists(None, "local_books")? {
        return Ok(None);
    }
    let title = db
        .prepare_cached("SELECT title FROM local_books WHERE id=? AND status!='taken_down' AND availability!='quarantine'")?
        .query_row([book], |r| r.get::<_, String>(0))
        .optional()?;
    Ok(title.and_then(|title| snippet(&Value::String(title))))
}

fn position(row: &Value) -> String {
    let loc = ["current_locator", "locator_json", "value_json"]
        .iter()
        .find_map(|k| {
            row[*k]
                .as_str()
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
        })
        .unwrap_or(Value::Null);
    let mut parts = Vec::new();
    if let Some(ch) = row["chapter_index"]
        .as_u64()
        .or_else(|| loc["chapterIndex"].as_u64())
        .or_else(|| loc["chapter"].as_u64())
    {
        parts.push(format!("第{}章", ch.saturating_add(1)));
    }
    if let Some(para) = loc["paragraphIndex"].as_u64() {
        parts.push(format!("第{}段", para.saturating_add(1)));
    }
    parts.join("，")
}

fn conflict_summary(op: &Operation) -> String {
    let row = &op.row;
    if op.deleted() || !row["deleted_at"].is_null() {
        return format!("{}已删除", conflict_label(&op.table));
    }
    let at = position(row);
    match op.table.as_str() {
        "marks" => {
            let text = ["note", "exact", "quote"]
                .iter()
                .find_map(|key| snippet(&row[*key]))
                .unwrap_or_else(|| "划线或笔记已更新".into());
            if at.is_empty() {
                text
            } else {
                format!("{at}，{text}")
            }
        }
        "book_settings" if row["key"] == "memo" => {
            if row["value"] == "" {
                "备注已清空".into()
            } else {
                snippet(&row["value"])
                    .map(|s| format!("备注：{s}"))
                    .unwrap_or_else(|| "备注已更新".into())
            }
        }
        "book_settings" if row["value"] == true => "隐藏批注".into(),
        "book_settings" => "显示批注".into(),
        "reading_sessions" => row["credited_seconds"]
            .as_u64()
            .map(|n| format!("阅读时长 {n} 秒"))
            .unwrap_or_else(|| "阅读时长已更新".into()),
        "shelves" => snippet(&row["name"])
            .map(|name| format!("书架分组：{name}"))
            .unwrap_or_else(|| "书架分组已更新".into()),
        "local_books" | "book_metadata_overrides" => snippet(&row["title"])
            .map(|s| format!("书名：《{s}》"))
            .unwrap_or_else(|| "书籍信息已更新".into()),
        "preferences" if row["key"] == "fontSize" => row["value_json"]
            .as_str()
            .and_then(|s| s.parse::<u32>().ok())
            .map(|n| format!("字号 {n}"))
            .unwrap_or_else(|| "字号已更新".into()),
        table if !at.is_empty() => format!("{}：{at}", conflict_label(table)),
        table => format!("{}已更新", conflict_label(table)),
    }
}
pub struct Journal<'a>(&'a Connection);
impl<'a> Journal<'a> {
    pub fn open(db: &'a Connection) -> Result<Self> {
        if db.table_exists(None, "partition_identity")? {
            ensure!(
                db.query_row("SELECT scope FROM partition_identity", [], |r| r
                    .get::<_, String>(0))?
                    == "device",
                "personal partition required"
            );
        }
        // Open can run inside the caller's transaction. The table itself is
        // the upgrade flag, so it must never commit without its backfill.
        db.execute_batch("SAVEPOINT ps_journal_open")?;
        let result = Self::initialize(db).and_then(|()| {
            db.execute_batch("RELEASE ps_journal_open")
                .map_err(Into::into)
        });
        if let Err(error) = result {
            if !db.is_autocommit() {
                db.execute_batch("ROLLBACK TO ps_journal_open; RELEASE ps_journal_open")?;
            }
            return Err(error);
        }
        Ok(Self(db))
    }

    fn initialize(db: &Connection) -> Result<()> {
        let upgrade = db.table_exists(None, "journal_ops")?
            && !db.table_exists(None, "journal_applied")?
            && db.table_exists(None, "partition_identity")?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS journal_ops(id TEXT PRIMARY KEY,hash TEXT NOT NULL,entity TEXT NOT NULL,data TEXT NOT NULL,live INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS journal_heads(device TEXT,epoch INTEGER,seq INTEGER,digest TEXT,PRIMARY KEY(device,epoch,seq));
 CREATE TABLE IF NOT EXISTS journal_blocked(hash TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS journal_quarantine(id TEXT PRIMARY KEY,data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS journal_conflicts(id TEXT PRIMARY KEY,data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS journal_entity ON journal_ops(entity,live);
CREATE UNIQUE INDEX IF NOT EXISTS journal_hash ON journal_ops(hash);
CREATE TABLE IF NOT EXISTS journal_applied(entity TEXT PRIMARY KEY,hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS journal_outbox(id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS journal_delivered(destination TEXT,id TEXT,PRIMARY KEY(destination,id));
CREATE TABLE IF NOT EXISTS journal_writer(singleton INTEGER PRIMARY KEY,writer TEXT NOT NULL);
INSERT OR IGNORE INTO journal_writer VALUES(1,lower(hex(randomblob(16))));")?;
        db.execute(
            "DELETE FROM journal_conflicts WHERE id NOT IN (SELECT id FROM journal_ops WHERE live=1)",
            [],
        )?;
        if upgrade {
            // A pre-upgrade hard delete must not turn into a fresh download.
            db.execute_batch("INSERT OR IGNORE INTO journal_applied
                SELECT entity,hash FROM journal_ops WHERE live=1
                AND json_extract(data,'$.vault_id')='personal-backup'
                AND json_extract(data,'$.table') IN ('bookmarks','reading_progress','chapter_completions')
                GROUP BY entity HAVING count(*)=1")?;
        }
        if db.table_exists(None, "byos_tombstones")? {
            db.execute_batch("INSERT OR IGNORE INTO journal_blocked SELECT entity_ref FROM byos_tombstones WHERE vault_id='legacy-demo-v1'")?;
        }
        Ok(())
    }
    pub fn versions(&self) -> Result<Vec<Operation>> {
        self.0
            .prepare("SELECT data FROM journal_ops WHERE live=1 ORDER BY id")?
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|s| Ok(serde_json::from_str(&s?)?))
            .collect()
    }
    pub fn pending_conflicts(&self) -> Result<Vec<SyncConflictItem>> {
        self.0
            .prepare("SELECT c.data FROM journal_conflicts c JOIN journal_ops o ON o.id=c.id AND o.live=1 ORDER BY c.id")?
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|data| Ok(serde_json::from_str(&data?)?))
            .collect()
    }
    pub fn forget_conflict(&self, id: &str) -> Result<()> {
        self.0.execute(
            "DELETE FROM journal_conflicts WHERE json_extract(data,'$.id')=?",
            [id],
        )?;
        Ok(())
    }
    /// Stamp a local value against what was actually materialized. A downloaded
    /// but unapplied branch is not a parent of a concurrent local edit.
    pub fn stamp(&self, op: Operation, writer: &str) -> Result<Option<Operation>> {
        let entity = op.key()?;
        let mut parents = applied(self.0, &entity)?.into_iter().collect::<Vec<_>>();
        if parents.is_empty() {
            let versions = live_versions(self.0, &entity)?;
            if versions.iter().any(|(v, _)| same_value(v, &op)) {
                return Ok(None);
            }
            if !self.0.table_exists(None, "partition_identity")? {
                parents = versions
                    .into_iter()
                    .filter(|(v, _)| v.writer == writer)
                    .collect();
                // Standalone journals can infer a unique prior tip only.
                ensure!(parents.len() <= 1, "ambiguous writer branch");
            }
        }
        if parents.iter().any(|(v, _)| same_value(v, &op)) {
            return Ok(None);
        }
        if let Some((base, hash)) = parents.first() {
            let same = live_versions(self.0, &entity)?
                .into_iter()
                .filter(|(v, h)| h != hash && same_value(v, base))
                .collect::<Vec<_>>();
            parents.extend(same);
        }
        Ok(Some(descendant(op, writer, &parents)?))
    }

    /// Return a bounded batch. A resolution must travel even if it was edited
    /// again before the next sync, since its parents join the two histories.
    pub fn outgoing(&self, destination: &str) -> Result<Vec<Operation>> {
        self.outgoing_after(destination, 0)
    }
    /// The row cursor is valid only for one pass, never a durable checkpoint.
    /// Every retry starts at zero and checks the delivered operation ids.
    pub fn outgoing_after(&self, destination: &str, after: i64) -> Result<Vec<Operation>> {
        self.0
            .prepare_cached(
                "WITH RECURSIVE lineage(hash) AS (
          SELECT hash FROM journal_ops WHERE live=1 OR id IN (SELECT id FROM journal_outbox)
          UNION
          SELECT parent.value
          FROM lineage
          JOIN journal_ops ancestor ON ancestor.hash=lineage.hash
          JOIN json_each(ancestor.data,'$.parents') parent
        )
      SELECT o.data FROM journal_ops o
      WHERE o.rowid>?2 AND (o.live=1 OR o.id IN (SELECT id FROM journal_outbox)
             OR o.hash IN (SELECT hash FROM lineage))
        AND NOT EXISTS(SELECT 1 FROM journal_delivered d WHERE d.destination=?1 AND d.id=o.id)
      ORDER BY o.rowid LIMIT 100",
            )?
            .query_map(params![destination, after], |r| r.get::<_, String>(0))?
            .map(|data| Ok(serde_json::from_str(&data?)?))
            .collect()
    }

    pub fn queued(&self) -> Result<usize> {
        Ok(self
            .0
            .query_row("SELECT count(*) FROM journal_outbox", [], |r| r.get(0))?)
    }
    pub fn download(&self, cloud: &impl Cloud, path: &str) -> Result<Vec<SyncConflictItem>> {
        let bytes = cloud.get(path)?;
        self.replay(path, &bytes)
    }
    pub fn replay(&self, path: &str, bytes: &[u8]) -> Result<Vec<SyncConflictItem>> {
        let tx = self.0.unchecked_transaction()?;
        self.replay_in(&tx, path, bytes, None)?;
        let conflicts = Journal(&tx).pending_conflicts()?;
        tx.commit()?;
        Ok(conflicts)
    }

    /// The caller may commit a transport checkpoint together with this head.
    pub fn replay_in(
        &self,
        tx: &rusqlite::Transaction<'_>,
        path: &str,
        bytes: &[u8],
        destination: Option<&str>,
    ) -> Result<()> {
        ensure!(std::ptr::eq(self.0, &**tx));
        ensure!(bytes.len() <= MAX_SEGMENT);
        let (device, name) = path
            .strip_prefix("vault/journals/")
            .and_then(|s| s.strip_suffix(".ndjson"))
            .and_then(|s| s.split_once('/'))
            .context("path")?;
        let mut parts = name.split('-');
        let epoch = parts.next().context("epoch")?.parse::<u64>()?;
        let seq = parts.next().context("seq")?.parse::<u64>()?;
        let hash = digest(bytes);
        ensure!(
            valid_id(device)
                && epoch > 0
                && seq > 0
                && parts.next() == Some(&hash)
                && parts.next().is_none()
        );
        let head = |n: u64| {
            tx.query_row(
                "SELECT digest FROM journal_heads WHERE device=? AND epoch=? AND seq=?",
                params![device, epoch, n],
                |r| r.get::<_, String>(0),
            )
            .optional()
        };
        if let Some(old) = head(seq)? {
            ensure!(old == hash, "immutable segment");
            return Ok(());
        }
        ensure!(!bytes.is_empty());
        for (i, line) in std::str::from_utf8(bytes)?.lines().enumerate() {
            ensure!(i < 100);
            let v: Value = serde_json::from_str(line)?;
            if i == 0 {
                let previous = head(seq - 1)?;
                ensure!(
                    (seq == 1 || previous.is_some()) && v["previous"] == json!(previous),
                    "journal gap"
                );
            }
            let op: Operation = serde_json::from_value(v)?;
            if let Some(dest) = destination {
                tx.execute(
                    "INSERT OR IGNORE INTO journal_delivered VALUES(?,?)",
                    params![dest, op.operation_id],
                )?;
                tx.execute("DELETE FROM journal_outbox WHERE id=?", [&op.operation_id])?;
            }
            merge(tx, op)?;
        }
        tx.execute(
            "INSERT INTO journal_heads VALUES(?,?,?,?)",
            params![device, epoch, seq, hash],
        )?;
        Ok(())
    }
}

type Version = (Operation, String);

fn live_versions(db: &Connection, entity: &str) -> Result<Vec<Version>> {
    db.prepare_cached("SELECT data,hash FROM journal_ops WHERE entity=? AND live=1 ORDER BY rowid")?
        .query_map([entity], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .map(|item| {
            let (data, hash) = item?;
            Ok((serde_json::from_str(&data)?, hash))
        })
        .collect()
}

fn applied(db: &Connection, entity: &str) -> Result<Option<Version>> {
    let row=db.prepare_cached("SELECT data,o.hash FROM journal_applied a JOIN journal_ops o ON a.hash=o.hash WHERE a.entity=?")?.query_row([entity],
        |r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?;
    row.map(|(data, hash)| Ok((serde_json::from_str(&data)?, hash)))
        .transpose()
}

fn same_value(a: &Operation, b: &Operation) -> bool {
    (a.deleted() && b.deleted()) || (a.op == b.op && a.row == b.row)
}

fn descendant(mut op: Operation, writer: &str, parents: &[Version]) -> Result<Operation> {
    ensure!(valid_id(writer));
    op.writer = writer.to_owned();
    op.generation = parents
        .iter()
        .map(|(v, _)| v.generation)
        .max()
        .unwrap_or(0)
        .checked_add(1)
        .context("generation overflow")?;
    op.parents = parents.iter().map(|(_, hash)| hash.clone()).collect();
    op.parents.sort();
    op.parents.dedup();
    op.operation_id = digest(serde_json::to_vec(&(
        writer,
        op.key()?,
        op.generation,
        &op.parents,
        &op.op,
        &op.row,
    ))?);
    ensure!(
        serde_json::to_vec(&op)?.len() + 100 <= MAX_SEGMENT,
        "operation too large"
    );
    Ok(op)
}

// Use the same live side for presentation and resolution, including when
// concurrent descendants have already retired the materialized version.
fn displayed_local<'a>(versions: &'a [Version], baseline: Option<&Version>) -> Result<&'a Version> {
    versions
        .iter()
        .find(|(_, hash)| baseline.is_some_and(|(_, h)| h == hash))
        .or_else(|| versions.first())
        .context("missing local version")
}

// The conflict list refers to a pair of heads and the materialized base.
// Keep the first id compatible with older clients. Rotate it if the same
// remote head is presented against a different local choice.
fn conflict_view(local: &Version, remote: &Version, baseline: Option<&Version>) -> String {
    digest(format!(
        "{}:{}:{}",
        local.1,
        remote.1,
        baseline.unwrap_or(local).1
    ))
}

fn refresh_conflicts(db: &Connection, entity: &str) -> Result<()> {
    let previous = db.prepare_cached(
        "SELECT c.id,c.data FROM journal_conflicts c JOIN journal_ops o ON o.id=c.id WHERE o.entity=?"
    )?.query_map([entity], |r| Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?)))?
        .collect::<rusqlite::Result<std::collections::HashMap<_,_>>>()?;
    db.execute(
        "DELETE FROM journal_conflicts WHERE id IN (SELECT id FROM journal_ops WHERE entity=?)",
        [entity],
    )?;
    let versions = live_versions(db, entity)?;
    if versions.len() < 2 {
        return Ok(());
    }
    let baseline = applied(db, entity)?;
    let displayed = displayed_local(&versions, baseline.as_ref())?;
    let local = &displayed.0;
    for other in &versions {
        let remote = &other.0;
        if same_value(local, remote) {
            continue;
        }
        let view = conflict_view(displayed, other, baseline.as_ref());
        let id = if let Some(old) = previous.get(&remote.operation_id) {
            let saved: Value = serde_json::from_str(old)?;
            if saved["view"] == view {
                field(&saved, "id")
            } else {
                view.clone()
            }
        } else {
            remote.operation_id.clone()
        };
        let item = SyncConflictItem {
            id,
            entity_label: conflict_label(&remote.table).into(),
            book_title: book_title(db, remote)?
                .or(book_title(db, local)?)
                .unwrap_or_default(),
            local_text: conflict_summary(local),
            remote_text: conflict_summary(remote),
            local_updated_at: field(&local.row, "updated_at"),
            remote_updated_at: field(&remote.row, "updated_at"),
        };
        let mut data = serde_json::to_value(item)?;
        data["view"] = json!(view);
        db.execute(
            "INSERT INTO journal_conflicts VALUES(?,?)",
            params![remote.operation_id, data.to_string()],
        )?;
    }
    Ok(())
}
fn merge(db: &Connection, op: Operation) -> Result<()> {
    merge_version(db, op, false)
}

fn merge_version(db: &Connection, op: Operation, local: bool) -> Result<()> {
    let entity = op.key()?;
    let data = serde_json::to_string(&op)?;
    let hash = digest(data.as_bytes());
    if let Some(old) = db
        .prepare_cached("SELECT hash FROM journal_ops WHERE id=?")?
        .query_row([&op.operation_id], |r| r.get::<_, String>(0))
        .optional()?
    {
        ensure!(old == hash, "operation collision");
        return Ok(());
    }
    let book = op.book_id();
    if LegacyDemoFilter::known(&book) {
        let h = LegacyDemoFilter::id_digest(&book);
        let mut b: Candidate = if op.table == "local_books" {
            serde_json::from_value(op.row.clone())?
        } else {
            Candidate::default()
        };
        b.id = book.clone();
        if b.stable_identity.is_empty() {
            b.stable_identity = field(&op.row, "stable_identity");
        }
        b.local_file_released |= op.row["local_file_released"] == 1;
        let blocked = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM journal_blocked WHERE hash=?)",
            [&h],
            |r| r.get::<_, bool>(0),
        )?;
        if op.table == "local_books" && LegacyDemoFilter::classify(&b) == Decision::Demo {
            db.execute("INSERT OR IGNORE INTO journal_blocked VALUES(?)", [h])?;
            return Ok(());
        }
        if blocked || op.table != "local_books" || LegacyDemoFilter::classify(&b) != Decision::Keep
        {
            db.execute(
                "INSERT OR IGNORE INTO journal_quarantine VALUES(?,?)",
                params![op.operation_id, serde_json::to_string(&op)?],
            )?;
            return Ok(());
        }
    }
    let personal_mark = op.table == "marks"
        && op.vault_id == "personal-backup"
        && db.table_exists(None, "mark_tombstones")?;
    let mut live = true;
    if personal_mark {
        let id = op.row["id"].as_str().context("mark id")?;
        if op.deleted() {
            db.execute(
                "INSERT OR IGNORE INTO mark_tombstones VALUES(?,coalesce(?,unixepoch()*1000))",
                params![id, op.row["deleted_at"].as_i64()],
            )?;
            db.execute("DELETE FROM marks WHERE id=? AND owned=1", [id])?;
        } else {
            live = !db
                .prepare_cached("SELECT EXISTS(SELECT 1 FROM mark_tombstones WHERE id=?)")?
                .query_row([id], |r| r.get::<_, bool>(0))?;
        }
    }
    // Every edge retires its parent even if its child has already been
    // superseded. Thus a late intermediate ancestor closes a chain in either
    // order. Even a single writer can have multiple concurrent branches.
    let first = !db
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM journal_ops WHERE entity=?)")?
        .query_row([&entity], |r| r.get::<_, bool>(0))?;
    let permanent_delete = op.table == "marks" && op.deleted();
    let retired_mark=!first && op.table=="marks" && db.query_row(
        "SELECT EXISTS(SELECT 1 FROM journal_ops WHERE entity=? AND live=1
         AND (json_extract(data,'$.op')='delete' OR json_extract(data,'$.row.deleted_at') IS NOT NULL))",
        [&entity], |r| r.get::<_,bool>(0))?;
    if !first && permanent_delete {
        db.execute(
            "UPDATE journal_ops SET live=0 WHERE entity=? AND live=1",
            [&entity],
        )?;
    } else if retired_mark {
        live = false;
    } else if !first {
        live &= !db
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM journal_ops o, json_each(o.data,'$.parents') p
             WHERE o.entity=?1 AND p.value=?2)",
            )?
            .query_row(params![entity, hash], |r| r.get::<_, bool>(0))?;
        db.prepare_cached(
            "UPDATE journal_ops SET live=0 WHERE entity=?1 AND live=1
             AND hash IN (SELECT value FROM json_each(?2,'$.parents'))",
        )?
        .execute(params![entity, data])?;
    }
    db.prepare_cached("INSERT INTO journal_ops VALUES(?,?,?,?,?)")?
        .execute(params![op.operation_id, hash, entity, data, live])?;
    // Publish the materialized head before recomputing conflict choices.
    // A temporary switch to the remote side could invalidate the wrong id.
    if (personal_mark && permanent_delete) || (local && live) {
        db.execute(
            "INSERT OR REPLACE INTO journal_applied VALUES(?,?)",
            params![entity, hash],
        )?;
    }
    if first {
        Ok(())
    } else {
        refresh_conflicts(db, &entity)
    }
}

// Reserve the magic and both zero-length terminators up front. Each record
// and original also consumes its own length prefix in the expanded stream.
struct BackupBudget {
    records: usize,
    metadata: u64,
    originals: usize,
    expanded: u64,
}

impl BackupBudget {
    fn new() -> Self {
        Self {
            records: MAX_BACKUP_RECORDS,
            metadata: MAX_BACKUP_METADATA,
            originals: MAX_BACKUP_BOOKS,
            expanded: MAX_BACKUP_EXPANDED - (4 + 4 + 8),
        }
    }

    fn record(&mut self, len: usize) -> Result<()> {
        ensure!(
            (1..=MAX_SEGMENT).contains(&len),
            "invalid backup record size"
        );
        let framed = 4 + len as u64;
        self.records = self
            .records
            .checked_sub(1)
            .context("too many backup records")?;
        self.metadata = self
            .metadata
            .checked_sub(framed)
            .context("backup metadata budget exceeded")?;
        self.reserve(framed)
    }

    fn original(&mut self, len: u64) -> Result<()> {
        ensure!(
            (1..=512 << 20).contains(&len),
            "invalid backup original size"
        );
        self.originals = self
            .originals
            .checked_sub(1)
            .context("too many backup originals")?;
        self.reserve(8 + len)
    }

    fn reserve(&mut self, framed: u64) -> Result<()> {
        self.expanded = self
            .expanded
            .checked_sub(framed)
            .context("backup expansion budget exceeded")?;
        Ok(())
    }
}

// Length-prefixed records keep originals out of JSON and bound peak memory to one operation.
impl Journal<'_> {
    pub fn export(&self, mut out: impl Write, originals: &[&Path]) -> Result<()> {
        let mut budget = BackupBudget::new();
        let mut sizes = Vec::new();
        for src in originals {
            let len = std::fs::metadata(src)?.len();
            budget.original(len)?;
            sizes.push(len);
        }
        if self.0.table_exists(None, "partition_identity")? {
            self.capture_local()?;
        }
        out.write_all(b"PSV3")?;
        for s in self
            .0
            .prepare(
                "WITH RECURSIVE lineage(hash) AS (
          SELECT hash FROM journal_ops WHERE live=1
          UNION
          SELECT parent.value
          FROM lineage
          JOIN journal_ops ancestor ON ancestor.hash=lineage.hash
          JOIN json_each(ancestor.data,'$.parents') parent
        )
        SELECT o.data FROM journal_ops o
        WHERE o.live=1 OR o.hash IN (SELECT hash FROM lineage)
        ORDER BY o.rowid",
            )?
            .query_map([], |r| r.get::<_, String>(0))?
        {
            let data = s?;
            budget.record(data.len())?;
            let op: Operation = serde_json::from_str(&data)?;
            op.key()?;
            out.write_all(&(data.len() as u32).to_be_bytes())?;
            out.write_all(data.as_bytes())?;
        }
        out.write_all(&0u32.to_be_bytes())?;
        for (src, len) in originals.iter().zip(sizes) {
            let f = File::open(src)?;
            ensure!(f.metadata()?.len() == len, "backup original size changed");
            out.write_all(&len.to_be_bytes())?;
            ensure!(io::copy(&mut f.take(len), &mut out)? == len);
        }
        out.write_all(&0u64.to_be_bytes())?;
        Ok(())
    }
    pub fn restore(&self, input: impl Read, dir: &Path) -> Result<Vec<SyncConflictItem>> {
        self.read_backup(input, dir, Restoring::Direct)
    }
    fn read_backup(
        &self,
        mut input: impl Read,
        dir: &Path,
        mode: Restoring<'_>,
    ) -> Result<Vec<SyncConflictItem>> {
        let mut input = input.by_ref().take(MAX_BACKUP_EXPANDED + 1);
        let mut buf = [0; 4];
        input.read_exact(&mut buf)?;
        ensure!(&buf == b"PSV3");
        let tx = self.0.unchecked_transaction()?;
        let mut review = BackupReview::default();
        let inspect = !matches!(mode, Restoring::Direct);
        let trial = matches!(mode, Restoring::Preview(_) | Restoring::Notes(_, _));
        if trial {
            tx.execute_batch("SAVEPOINT backup_trial")?;
        }
        if tx.table_exists(None, "partition_identity")? {
            library::capture(&tx)?;
        }
        let mut budget = BackupBudget::new();
        let personal = tx.table_exists(None, "partition_identity")?;
        tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS restore_batch(id TEXT PRIMARY KEY);
            CREATE TEMP TABLE IF NOT EXISTS restore_input(kind TEXT,entity TEXT,data TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS restore_entity ON restore_input(kind,entity);
            CREATE TEMP TABLE IF NOT EXISTS restore_invalid(id TEXT PRIMARY KEY,identity TEXT NOT NULL);
            DELETE FROM restore_batch; DELETE FROM restore_input; DELETE FROM restore_invalid;")?;
        loop {
            input.read_exact(&mut buf)?;
            let n = u32::from_be_bytes(buf) as usize;
            if n == 0 {
                break;
            }
            budget.record(n)?;
            let mut v = vec![0; n];
            input.read_exact(&mut v)?;
            let op: Operation = serde_json::from_slice(&v)?;
            if personal
                && op.vault_id == "personal-backup"
                && op.table == "local_books"
                && !op.deleted()
                && !library::valid_book(&tx, &op.row)?
            {
                tx.execute(
                    "INSERT OR IGNORE INTO restore_invalid VALUES(?,?)",
                    params![
                        op.row["id"].as_str().unwrap_or(&op.operation_id),
                        field(&op.row, "stable_identity")
                    ],
                )?;
                continue;
            }
            if personal && op.vault_id != "personal-backup" {
                continue;
            }
            tx.prepare_cached("INSERT INTO restore_input VALUES(?,?,?)")?
                .execute(params![op.table, op.key()?, serde_json::to_string(&op)?])?;
        }
        let mut files = Vec::new();
        loop {
            let mut b = [0; 8];
            input.read_exact(&mut b)?;
            let len = u64::from_be_bytes(b);
            if len == 0 {
                break;
            }
            budget.original(len)?;
            review.originals += 1;
            if trial {
                ensure!(
                    io::copy(&mut input.by_ref().take(len), &mut io::sink())? == len,
                    "short original"
                );
                continue;
            }
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            let mut hash = Sha256::new();
            let mut limited = input.by_ref().take(len);
            let mut chunk = [0; 65536];
            while limited.limit() > 0 {
                let n = limited.read(&mut chunk)?;
                ensure!(n != 0);
                hash.update(&chunk[..n]);
                tmp.write_all(&chunk[..n])?;
            }
            let path = dir.join(format!("{:x}", hash.finalize()));
            tmp.as_file().sync_all()?;
            files.push((tmp.into_temp_path(), path));
        }
        ensure!(
            input.limit() > 0 && input.read(&mut buf)? == 0,
            "backup overflow or trailing bytes"
        );
        // Validate the entire envelope before any book import. A corrupt
        // metadata row excludes its dependent records regardless of file order.
        if personal {
            library::restore_rows(
                &tx,
                inspect.then_some(&mut review),
                matches!(mode, Restoring::Notes(_, _)),
            )?;
        } else {
            let mut st = tx.prepare("SELECT data FROM restore_input ORDER BY rowid")?;
            let mut rows = st.query([])?;
            while let Some(row) = rows.next()? {
                merge(&tx, serde_json::from_str(&row.get::<_, String>(0)?)?)?;
            }
        }
        tx.execute("DELETE FROM restore_input", [])?;
        if inspect {
            review.record_conflicts(&tx)?;
            review.invalid_books =
                tx.query_row("SELECT count(*) FROM restore_invalid", [], |r| r.get(0))?;
            match mode {
                Restoring::Preview(out) => {
                    tx.rollback()?;
                    *out = review;
                    return Ok(vec![]);
                }
                Restoring::Confirm(expected) => review.ensure_same(expected)?,
                Restoring::Notes(expected, undo) => {
                    review.ensure_same_notes(expected)?;
                    tx.execute_batch("ROLLBACK TO backup_trial; RELEASE backup_trial")?;
                    review.add_notes(&tx, undo)?;
                    tx.commit()?;
                    return Ok(vec![]);
                }
                Restoring::Direct => unreachable!(),
            }
        }
        for (tmp, path) in files {
            if !path.exists() {
                tmp.persist_noclobber(path)?;
            }
        }
        let conflicts = Journal(&tx).pending_conflicts()?;
        tx.commit()?;
        Ok(conflicts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_limits_include_record_and_original_framing() -> Result<()> {
        let mut budget = BackupBudget::new();
        let full = 512_u64 << 20;
        for _ in 0..7 {
            budget.original(full)?;
        }
        assert!(budget.original(full).is_err());

        let mut exact = BackupBudget::new();
        exact.record(32)?;
        for _ in 0..7 {
            exact.original(full)?;
        }
        exact.original(full - 16 - (4 + 32) - 8 * 8)?;
        assert_eq!(exact.expanded, 0);
        assert!(exact.original(1).is_err());
        assert!(BackupBudget::new().record(MAX_SEGMENT + 1).is_err());
        let mut small = BackupBudget {
            records: 1,
            originals: 1,
            ..BackupBudget::new()
        };
        small.record(1)?;
        small.original(1)?;
        assert!(small.record(1).is_err());
        assert!(small.original(1).is_err());
        let mut metadata = BackupBudget {
            metadata: 8,
            ..BackupBudget::new()
        };
        assert!(metadata.record(5).is_err());
        Ok(())
    }

    #[test]
    fn oversized_record_is_rejected_by_both_backup_paths() -> Result<()> {
        let db = Connection::open_in_memory()?;
        let journal = Journal::open(&db)?;
        let mut op = note("large", "writer", 1, &[]);
        op.row["note"] = json!("x".repeat(MAX_SEGMENT));
        let data = serde_json::to_vec(&op)?;
        merge(&db, op)?;
        assert!(journal.export(io::sink(), &[]).is_err());

        let mut archive = b"PSV3".to_vec();
        archive.extend_from_slice(&(data.len() as u32).to_be_bytes());
        archive.extend_from_slice(&data);
        archive.extend_from_slice(&[0; 12]);
        let dir = tempfile::tempdir()?;
        assert!(journal.restore(archive.as_slice(), dir.path()).is_err());
        Ok(())
    }

    #[test]
    fn failed_applied_backfill_remains_eligible_on_reopen() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("journal.sqlite");
        {
            let db = Connection::open(&path)?;
            Journal::open(&db)?;
            db.execute_batch(
                "CREATE TABLE partition_identity(scope TEXT);
                INSERT INTO partition_identity VALUES('device');
                DROP TABLE journal_applied;
                INSERT INTO journal_ops VALUES('m','h','bookmark','invalid json',1)",
            )?;
            assert!(Journal::open(&db).is_err());
            assert!(db.is_autocommit());
            assert!(!db.table_exists(None, "journal_applied")?);
        }
        let db = Connection::open(&path)?;
        let tx = db.unchecked_transaction()?;
        tx.execute(
            "UPDATE journal_ops SET data=?",
            [r#"{"vault_id":"personal-backup","table":"bookmarks"}"#],
        )?;
        Journal::open(&tx)?;
        assert_eq!(
            tx.query_row(
                "SELECT hash FROM journal_applied WHERE entity='bookmark'",
                [],
                |r| r.get::<_, String>(0)
            )?,
            "h"
        );
        tx.commit()?;
        Ok(())
    }

    fn note(id: &str, writer: &str, generation: u64, parents: &[&Operation]) -> Operation {
        Operation {
            operation_id: id.into(),
            vault_id: "test".into(),
            scope_key: "device".into(),
            table: "marks".into(),
            generation,
            base_revision: 0,
            op: "put".into(),
            row: json!({"id":"m","note":id}),
            writer: writer.into(),
            parents: parents
                .iter()
                .map(|op| digest(serde_json::to_vec(op).unwrap()))
                .collect(),
        }
    }

    #[test]
    fn late_ancestor_retires_only_its_own_branch() -> Result<()> {
        let base = note("base", "base", 1, &[]);
        let middle = note("middle", "one", 2, &[&base]);
        let tip = note("tip", "two", 3, &[&middle]);
        let fork = note("fork", "three", 2, &[&base]);
        for order in [
            [&tip, &fork, &middle, &base],
            [&base, &middle, &fork, &tip],
            [&fork, &tip, &base, &middle],
        ] {
            let db = Connection::open_in_memory()?;
            let j = Journal::open(&db)?;
            for op in order {
                let segment = Segment::new(&op.writer, 1, 1, None, std::slice::from_ref(op))?;
                j.replay(&segment.path, &segment.bytes)?;
            }
            assert_eq!(
                j.versions()?
                    .into_iter()
                    .map(|v| v.operation_id)
                    .collect::<Vec<_>>(),
                ["fork", "tip"]
            );
            assert_eq!(j.pending_conflicts()?.len(), 1);
        }
        Ok(())
    }

    #[test]
    fn keep_both_materializes_the_displayed_branch_of_a_retired_base() -> Result<()> {
        for edited in [false, true] {
            let root = tempfile::tempdir()?;
            let a = ps_db::Partition::open(&root.path().join("a"), "device")?;
            let local = Journal::open(&a.db)?;
            a.db.execute(
                "INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note','A',1)",
                [],
            )?;
            local.capture_local()?;
            let base = local
                .versions()?
                .into_iter()
                .find(|op| op.table == "marks")
                .context("base")?;
            let parents = live_versions(&a.db, &base.key()?)?;
            let edit = |text: &str| {
                let mut op = base.clone();
                op.row["note"] = json!(text);
                descendant(op, text, &parents)
            };
            let forks = Segment::new("forks", 1, 1, None, &[edit("B")?, edit("C")?])?;
            let conflict = local.replay(&forks.path, &forks.bytes)?.remove(0);
            assert_eq!(conflict.local_text, "B");
            assert_eq!(conflict.remote_text, "C");
            local.apply_cloud()?;
            if edited {
                a.db.execute("UPDATE marks SET note='D' WHERE id='m'", [])?;
                assert!(local.keep_both(&conflict.id).is_err());
                let refreshed = local.pending_conflicts()?;
                assert_eq!(refreshed.len(), 2);
                assert!(refreshed.iter().all(|item| item.local_text == "D"));
                assert_eq!(live_versions(&a.db, &base.key()?)?.len(), 3);
                continue;
            }
            local.keep_both(&conflict.id)?;
            let b = ps_db::Partition::open(&root.path().join("b"), "device")?;
            let peer = Journal::open(&b.db)?;
            peer.replay(&forks.path, &forks.bytes)?;
            let resolved = Segment::new("resolved", 1, 1, None, &local.outgoing("peer")?)?;
            peer.replay(&resolved.path, &resolved.bytes)?;
            for journal in [&local, &peer] {
                journal.apply_cloud()?;
                assert!(journal.pending_conflicts()?.is_empty());
                let notes = journal
                    .0
                    .prepare("SELECT note FROM marks ORDER BY note")?
                    .query_map([], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                assert_eq!(notes, ["B", "C"]);
            }
        }
        Ok(())
    }

    #[test]
    fn converged_resolution_uses_the_current_note_and_both_parents() -> Result<()> {
        for choice in ["keep_local", "keep_remote", "keep_both"] {
            let root = tempfile::tempdir()?;
            let a = ps_db::Partition::open(&root.path().join("a"), "device")?;
            let b = ps_db::Partition::open(&root.path().join("b"), "device")?;
            let local = Journal::open(&a.db)?;
            let peer = Journal::open(&b.db)?;
            for (db, note) in [(&a.db, "old"), (&b.db, "remote")] {
                db.execute(
                    "INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note',?,1)",
                    [note],
                )?;
            }
            local.capture_local()?;
            peer.capture_local()?;
            let remote = Segment::new("b", 1, 1, None, &peer.versions()?)?;
            let conflict = local.replay(&remote.path, &remote.bytes)?.remove(0);
            a.db.execute("UPDATE marks SET note='edited'", [])?;
            let resolve = |id: &str| {
                if choice == "keep_both" {
                    local.keep_both(id)
                } else {
                    local.resolve_mark(id, choice == "keep_remote")
                }
            };
            assert!(resolve(&conflict.id).is_err());
            let refreshed = local.pending_conflicts()?.remove(0);
            assert_eq!(refreshed.local_text, "edited");
            assert_ne!(refreshed.id, conflict.id);
            resolve(&refreshed.id)?;
            let pending = local.outgoing("dest")?;
            assert!(pending.iter().any(|v| v.parents.len() == 2));
            let segment = Segment::new("a", 1, 1, None, &pending)?;
            peer.replay(&segment.path, &segment.bytes)?;
            peer.apply_cloud()?;
            for journal in [&local, &peer] {
                assert!(journal.pending_conflicts()?.is_empty());
                assert_eq!(
                    journal
                        .0
                        .query_row("SELECT note FROM marks WHERE id='m'", [], |r| r
                            .get::<_, String>(0))?,
                    if choice == "keep_remote" {
                        "remote"
                    } else {
                        "edited"
                    }
                );
                assert_eq!(
                    journal.versions()?.len(),
                    if choice == "keep_both" { 2 } else { 1 }
                );
            }
        }
        Ok(())
    }

    #[test]
    fn cloud_replaces_clean_rows_and_tracks_composite_key_deletions() -> Result<()> {
        let root = tempfile::tempdir()?;
        let a = ps_db::Partition::open(&root.path().join("a"), "device")?;
        let b = ps_db::Partition::open(&root.path().join("b"), "device")?;
        let local = Journal::open(&a.db)?;
        let peer = Journal::open(&b.db)?;
        a.db.execute_batch("CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
            INSERT INTO client_settings VALUES('hide:b','true'),('memo:b','\"words\"'),('unrelated','\"excluded\"');
            INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at) VALUES('b','local','book','test','TXT',1);
            INSERT INTO shelves(id,name,sort_order,created_at) VALUES('s','before',1,1);")?;
        let create = "INSERT INTO bookmarks VALUES('m','b',0,'ch','chapter','excerpt',1);
           INSERT INTO reading_progress(book_id,updated_at) VALUES('b',1);
           INSERT INTO chapter_completions VALUES('b',1,'ch',1);";
        a.db.execute_batch(create)?;
        let mut previous = None;
        for seq in 1..=3 {
            if seq == 2 {
                a.db.execute_batch("DELETE FROM bookmarks;DELETE FROM reading_progress;DELETE FROM chapter_completions;UPDATE shelves SET name='after'")?;
            }
            if seq == 3 {
                a.db.execute_batch(create)?;
            }
            local.capture_local()?;
            let segment = Segment::new("a", 1, seq, previous.as_deref(), &local.versions()?)?;
            assert!(!String::from_utf8_lossy(&segment.bytes).contains("excluded"));
            previous = Some(segment.digest());
            peer.replay(&segment.path, &segment.bytes)?;
            peer.apply_cloud()?;
            assert!(peer.pending_conflicts()?.is_empty());
            for table in ["bookmarks", "reading_progress", "chapter_completions"] {
                assert_eq!(
                    b.db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                        .get::<_, usize>(0))?,
                    usize::from(seq != 2)
                );
            }
            assert_eq!(
                b.db.query_row("SELECT name FROM shelves", [], |r| r.get::<_, String>(0))?,
                if seq == 1 { "before" } else { "after" }
            );
            assert_eq!(
                b.db.query_row(
                    "SELECT count(*) FROM client_settings WHERE key IN ('memo:b','hide:b')",
                    [],
                    |r| r.get::<_, usize>(0)
                )?,
                2
            );
        }
        Ok(())
    }
}
