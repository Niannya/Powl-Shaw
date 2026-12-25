mod library;
mod transport;
use anyhow::{Context, Result, ensure};
pub use library::restore_library;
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
pub const MAX_SEGMENT: usize = 256 * 1024;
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
    fn key(&self) -> Result<String> {
        ensure!(
            !self.operation_id.is_empty()
                && !self.vault_id.is_empty()
                && self.scope_key == "device"
                && matches!(self.op.as_str(), "put" | "delete")
        );
        check_private(&self.row)?;
        let fields: &[&str] = match self.table.as_str() {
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
            "chapter_completions" => &["book_id", "reading_round", "chapter_key"],
            _ => anyhow::bail!("non-personal table"),
        };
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
        db.execute_batch("CREATE TABLE IF NOT EXISTS journal_ops(id TEXT PRIMARY KEY,hash TEXT NOT NULL,entity TEXT NOT NULL,data TEXT NOT NULL,live INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS journal_heads(device TEXT,epoch INTEGER,seq INTEGER,digest TEXT,PRIMARY KEY(device,epoch,seq));
 CREATE TABLE IF NOT EXISTS journal_blocked(hash TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS journal_quarantine(id TEXT PRIMARY KEY,data TEXT NOT NULL);")?;
        if db.table_exists(None, "byos_tombstones")? {
            db.execute_batch("INSERT OR IGNORE INTO journal_blocked SELECT entity_ref FROM byos_tombstones WHERE vault_id='legacy-demo-v1'")?;
        }
        Ok(Self(db))
    }
    pub fn versions(&self) -> Result<Vec<Operation>> {
        self.0
            .prepare("SELECT data FROM journal_ops WHERE live=1 ORDER BY id")?
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|s| Ok(serde_json::from_str(&s?)?))
            .collect()
    }
    pub fn download(&self, cloud: &impl Cloud, path: &str) -> Result<Vec<SyncConflictItem>> {
        let bytes = cloud.get(path)?;
        self.replay(path, &bytes)
    }
    pub fn replay(&self, path: &str, bytes: &[u8]) -> Result<Vec<SyncConflictItem>> {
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
        let tx = self.0.unchecked_transaction()?;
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
            return Ok(vec![]);
        }
        let mut conflicts = Vec::new();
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
            merge(&tx, serde_json::from_value(v)?, &mut conflicts)?;
        }
        tx.execute(
            "INSERT INTO journal_heads VALUES(?,?,?,?)",
            params![device, epoch, seq, hash],
        )?;
        tx.commit()?;
        Ok(conflicts)
    }
}
fn merge(db: &Connection, op: Operation, conflicts: &mut Vec<SyncConflictItem>) -> Result<()> {
    let entity = op.key()?;
    let hash = digest(serde_json::to_vec(&op)?);
    if let Some(old) = db
        .query_row(
            "SELECT hash FROM journal_ops WHERE id=?",
            [&op.operation_id],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        ensure!(old == hash, "operation collision");
        return Ok(());
    }
    let book = if op.table == "local_books" {
        field(&op.row, "id")
    } else if op.table == "preferences" && op.row["target_kind"] == "book" {
        field(&op.row, "target_id")
    } else {
        field(&op.row, "book_id")
    };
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
    let mut live = true;
    for item in db
        .prepare("SELECT data,hash FROM journal_ops WHERE entity=? AND live=1")?
        .query_map([&entity], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
    {
        let old: Operation = serde_json::from_str(&item.0)?;
        if old.generation > op.generation || (old.generation == op.generation && old.op == "delete")
        {
            live = false;
            continue;
        }
        if old.generation < op.generation
            || op.op == "delete"
            || op.parents.contains(&item.1)
            || old.row == op.row
        {
            db.execute(
                "UPDATE journal_ops SET live=0 WHERE id=?",
                [&old.operation_id],
            )?;
        } else {
            let text = |row: &Value| {
                row["note"]
                    .as_str()
                    .map(String::from)
                    .unwrap_or_else(|| row.to_string())
            };
            conflicts.push(SyncConflictItem {
                id: op.operation_id.clone(),
                entity_label: op.table.clone(),
                book_title: field(&op.row, "title"),
                local_text: text(&old.row),
                remote_text: text(&op.row),
                local_updated_at: field(&old.row, "updated_at"),
                remote_updated_at: field(&op.row, "updated_at"),
            });
        }
    }
    db.execute(
        "INSERT INTO journal_ops VALUES(?,?,?,?,?)",
        params![
            op.operation_id,
            hash,
            entity,
            serde_json::to_string(&op)?,
            live
        ],
    )?;
    Ok(())
}

// Length-prefixed records keep originals out of JSON and bound peak memory to one operation.
impl Journal<'_> {
    pub fn export(&self, mut out: impl Write, originals: &[&Path]) -> Result<()> {
        out.write_all(b"PSV3")?;
        if self.0.table_exists(None, "partition_identity")? {
            library::snapshot(self.0, &mut out)?;
        }
        for s in self
            .0
            .prepare("SELECT data FROM journal_ops WHERE live=1 ORDER BY id")?
            .query_map([], |r| r.get::<_, String>(0))?
        {
            let data = s?;
            out.write_all(&(data.len() as u32).to_be_bytes())?;
            out.write_all(data.as_bytes())?;
        }
        out.write_all(&0u32.to_be_bytes())?;
        for src in originals {
            let f = File::open(src)?;
            let len = f.metadata()?.len();
            ensure!((1..=512 << 20).contains(&len));
            out.write_all(&len.to_be_bytes())?;
            ensure!(io::copy(&mut f.take(len), &mut out)? == len);
        }
        out.write_all(&0u64.to_be_bytes())?;
        Ok(())
    }
    pub fn restore(&self, mut input: impl Read, dir: &Path) -> Result<Vec<SyncConflictItem>> {
        let mut buf = [0; 4];
        input.read_exact(&mut buf)?;
        ensure!(&buf == b"PSV3");
        let tx = self.0.unchecked_transaction()?;
        let mut conflicts = Vec::new();
        tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS restore_batch(id TEXT PRIMARY KEY); DELETE FROM restore_batch;")?;
        loop {
            input.read_exact(&mut buf)?;
            let n = u32::from_be_bytes(buf) as usize;
            if n == 0 {
                break;
            }
            ensure!(n <= MAX_SEGMENT);
            let mut v = vec![0; n];
            input.read_exact(&mut v)?;
            let op: Operation = serde_json::from_slice(&v)?;
            tx.execute(
                "INSERT OR IGNORE INTO restore_batch VALUES(?)",
                [&op.operation_id],
            )?;
            merge(&tx, op, &mut conflicts)?;
        }
        if tx.table_exists(None, "partition_identity")? {
            library::restore_rows(&tx)?;
        }
        let mut files = Vec::new();
        loop {
            let mut b = [0; 8];
            input.read_exact(&mut b)?;
            let len = u64::from_be_bytes(b);
            if len == 0 {
                break;
            }
            ensure!(len <= 512 << 20);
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
        ensure!(input.read(&mut buf)? == 0);
        for (tmp, path) in files {
            if !path.exists() {
                tmp.persist_noclobber(path)?;
            }
        }
        tx.commit()?;
        Ok(conflicts)
    }
}
