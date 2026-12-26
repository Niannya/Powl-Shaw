//! Only personal reading records cross devices. Files and grants are never represented as paths.
use super::*;
use rusqlite::{params_from_iter, types::Value as SqlValue};

pub struct RestoreReport {
    pub conflicts: Vec<SyncConflictItem>,
    pub failed_book_ids: Vec<String>,
}

pub fn restore_library(
    p: &mut ps_db::Partition,
    input: impl Read,
) -> Result<Vec<SyncConflictItem>> {
    Ok(restore_library_report(p, input)?.conflicts)
}

/// Successful imports commit individually. A retry with the same backup only
/// visits missing originals belonging to that backup, never unrelated books.
pub fn restore_library_report(p: &mut ps_db::Partition, input: impl Read) -> Result<RestoreReport> {
    ensure!(p.scope == "device");
    // Never reuse leftovers from another restore or retain unreferenced/filtered files.
    let incoming = tempfile::tempdir_in(p.dir.join("originals"))?;
    let staging = incoming.path();
    let conflicts = Journal::open(&p.db)?.restore(input, staging)?;
    let has_originals = std::fs::read_dir(staging)?.next().transpose()?.is_some();
    p.db.execute_batch(
        "CREATE TABLE IF NOT EXISTS journal_restore_failures(
    book_id TEXT PRIMARY KEY,identity TEXT NOT NULL)",
    )?;
    let books =
        p.db.prepare(
            "SELECT DISTINCT b.id,b.stable_identity,b.format,b.availability
    FROM restore_batch r JOIN journal_ops o ON o.id=r.id
    JOIN local_books b ON b.id=json_extract(o.data,'$.row.id')
      AND b.stable_identity=json_extract(o.data,'$.row.stable_identity')
    WHERE json_extract(o.data,'$.table')='local_books'
      AND json_extract(o.data,'$.vault_id')='personal-backup' AND b.status<>'taken_down'",
        )?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    p.db.execute(
        "INSERT OR REPLACE INTO journal_restore_failures SELECT id,identity FROM restore_invalid",
        [],
    )?;
    let mut failed_book_ids =
        p.db.prepare("SELECT id FROM restore_invalid")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, identity, format, availability) in books {
        if availability == "ready" {
            p.db.execute(
                "DELETE FROM journal_restore_failures WHERE book_id=?",
                [&id],
            )?;
            continue;
        }
        if availability != "missing" || !has_originals {
            continue;
        }
        p.db.execute(
            "INSERT OR REPLACE INTO journal_restore_failures VALUES(?,?)",
            params![id, identity],
        )?;
        if rebuild_book(p, staging, &id, &identity, &format).is_err() {
            failed_book_ids.push(id);
            continue;
        }
        p.db.execute(
            "DELETE FROM journal_restore_failures WHERE book_id=?",
            [&id],
        )?;
    }
    Ok(RestoreReport {
        conflicts,
        failed_book_ids,
    })
}

pub(super) fn valid_book(db: &Connection, row: &Value) -> Result<bool> {
    if !valid_book_metadata(row) {
        return Ok(false);
    }
    // Check optional fields against the actual device schema before any
    // dependants are merged. Only a row constraint is a book-level failure.
    let cols = columns(db, "local_books")?;
    if cols
        .iter()
        .filter_map(|col| row.get(col))
        .any(|v| !v.is_null() && !v.is_string() && !v.is_i64())
    {
        return Ok(false);
    }
    db.execute_batch("SAVEPOINT validate_backup_book")?;
    let result = insert_row(db, "local_books", &cols, row);
    db.execute_batch("ROLLBACK TO validate_backup_book; RELEASE validate_backup_book")?;
    match result{
        Ok(1)=>Ok(true),
        Ok(_)=>Ok(db.query_row("SELECT EXISTS(SELECT 1 FROM local_books WHERE id=? AND stable_identity=? AND availability!='quarantine' AND status!='taken_down')",
            params![field(row,"id"),field(row,"stable_identity")],|r|r.get(0))?),
        Err(e) if e.downcast_ref::<rusqlite::Error>().and_then(rusqlite::Error::sqlite_error_code)==Some(rusqlite::ErrorCode::ConstraintViolation)=>Ok(false),
        Err(e)=>Err(e),
    }
}

fn valid_book_metadata(row: &Value) -> bool {
    let identity = field(row, "stable_identity");
    let valid_identity = if let Some(raw) = identity.strip_prefix("sha256:") {
        raw.split_once(':').is_some_and(|(hash, len)| {
            valid_digest(hash)
                && len
                    .parse::<u64>()
                    .is_ok_and(|n| (1..=ps_importer::MAX).contains(&n))
        })
    } else {
        !identity.is_empty()
    };
    valid_identity
        && row["stable_identity"].is_string()
        && row["id"].as_str().is_some_and(ps_db::safe_key)
        && row["title"].is_string()
        && row["created_at"].is_i64()
        && matches!(
            row["source_kind"].as_str(),
            Some("local" | "personal_cloud")
        )
        && matches!(
            row["format"].as_str(),
            Some("EPUB" | "FIXED_EPUB" | "TXT" | "MD" | "CBZ" | "ZIP" | "MOBI" | "AZW3")
        )
        && row["status"] != "taken_down"
        && row["availability"] != "quarantine"
}

fn rebuild_book(
    p: &mut ps_db::Partition,
    staging: &Path,
    id: &str,
    identity: &str,
    format: &str,
) -> Result<()> {
    let (hash, _) = identity
        .strip_prefix("sha256:")
        .and_then(|s| s.split_once(':'))
        .context("book identity")?;
    ensure!(valid_digest(hash) && ps_db::safe_key(id));
    let path = staging.join(hash);
    // The streaming archive reader named this file by its actual digest.
    let size = path.metadata()?.len();
    ensure!(identity == format!("sha256:{hash}:{size}"));
    let ext = match format {
        "FIXED_EPUB" => "EPUB",
        "EPUB" | "MD" | "TXT" | "CBZ" | "ZIP" | "MOBI" | "AZW3" => format,
        _ => anyhow::bail!("unsupported book"),
    };
    let named = path.with_extension(ext);
    std::fs::rename(&path, &named)?;
    ensure!(
        ps_importer::import(p, &named, ps_importer::Mode::Copy)? == id,
        "identity mismatch"
    );
    Ok(())
}
const TABLES: &[&str] = &[
    "local_books",
    "shelves",
    "shelf_books",
    "book_metadata_overrides",
    "preferences",
    "reading_progress",
    "chapter_completions",
    "reading_sessions",
    "marks",
    "bookmarks",
    "book_settings",
];

fn columns(db: &Connection, table: &str) -> Result<Vec<String>> {
    Ok(db
        .prepare("SELECT name FROM pragma_table_info(?)")?
        .query_map([table], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}
fn json_row(r: &rusqlite::Row<'_>, cols: &[String]) -> Result<Value> {
    let mut row = json!({});
    for (i, key) in cols.iter().enumerate() {
        row[key] = match r.get::<_, SqlValue>(i)? {
            SqlValue::Null => Value::Null,
            SqlValue::Integer(n) => json!(n),
            SqlValue::Text(s) => Value::String(s),
            _ => anyhow::bail!("unexpected personal field"),
        };
    }
    Ok(row)
}
fn writer(db: &Connection) -> Result<String> {
    Ok(db.query_row(
        "SELECT writer FROM journal_writer WHERE singleton=1",
        [],
        |r| r.get(0),
    )?)
}

fn detached_summary(db: &Connection, op: &Operation) -> Result<String> {
    const TECHNICAL_NAMES: &[&str] = &[
        "local_books",
        "reading_progress",
        "chapter_completions",
        "reading_sessions",
        "book_metadata_overrides",
        "book_settings",
        "preferences",
        "bookmarks",
        "shelves",
        "shelf_books",
        "marks",
        "select",
        "insert",
        "update",
        "delete",
    ];
    if op.deleted() {
        return Ok("已移除记录".into());
    }
    let title = if op.table == "local_books" {
        op.row["title"].clone()
    } else {
        db.query_row(
            "SELECT title FROM local_books WHERE id=?",
            [op.book_id()],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .map(Value::String)
        .unwrap_or(Value::Null)
    };
    let title = title
        .as_str()
        .map(|value| {
            value
                .chars()
                .filter(|character| !character.is_control())
                .collect::<String>()
        })
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "未命名书籍".into());
    let lower_title = title.to_ascii_lowercase();
    let title = if title.contains('{')
        || title.contains('}')
        || TECHNICAL_NAMES
            .iter()
            .any(|name| lower_title.contains(name))
    {
        "未命名书籍".to_owned()
    } else {
        title
    };
    let timestamp = op.row["updated_at"]
        .as_i64()
        .map(|value| format!("，更新时间 {value}"))
        .unwrap_or_default();
    let prefix = "同步冲突副本：";
    Ok(match op.table.as_str() {
        "local_books" => format!("{prefix}书籍《{title}》{timestamp}"),
        "reading_progress" => format!("{prefix}《{title}》的阅读进度已更新{timestamp}"),
        "bookmarks" => format!("{prefix}《{title}》的书签位置已更新{timestamp}"),
        "chapter_completions" => format!("{prefix}《{title}》的章节进度已更新{timestamp}"),
        "reading_sessions" => format!("{prefix}《{title}》的阅读时长记录已更新{timestamp}"),
        "book_metadata_overrides" => format!("{prefix}《{title}》的书籍信息已更新{timestamp}"),
        "book_settings" | "preferences" => {
            format!("{prefix}《{title}》的阅读设置已更新{timestamp}")
        }
        "shelves" | "shelf_books" => format!("{prefix}书架记录已更新{timestamp}"),
        _ => format!("{prefix}阅读记录已更新{timestamp}"),
    })
}

fn resolution_writer(
    current: &str,
    versions: &[Version],
    displayed: &Operation,
    remote: &Operation,
) -> String {
    if versions.iter().any(|(version, _)| {
        version.operation_id != displayed.operation_id
            && version.operation_id != remote.operation_id
            && version.writer == current
    }) {
        format!(
            "resolution-{}",
            digest(format!(
                "{current}:{}:{}",
                displayed.operation_id, remote.operation_id
            ))
        )
    } else {
        current.to_owned()
    }
}

fn remember(db: &Connection, op: &Operation) -> Result<()> {
    let entity = op.key()?;
    db.execute("INSERT OR REPLACE INTO journal_applied SELECT entity,hash FROM journal_ops WHERE id=? AND live=1",[&op.operation_id])?;
    if db.query_row(
        "SELECT count(*)>1 FROM journal_ops WHERE entity=? AND live=1",
        [&entity],
        |r| r.get::<_, bool>(0),
    )? {
        refresh_conflicts(db, &entity)?;
    }
    Ok(())
}

fn enqueue(db: &Connection, op: Operation) -> Result<()> {
    merge(db, op.clone())?;
    db.execute(
        "INSERT OR IGNORE INTO journal_outbox SELECT id FROM journal_ops WHERE id=? AND live=1",
        [&op.operation_id],
    )?;
    remember(db, &op)
}

fn snapshot_row(
    db: &Connection,
    writer: &str,
    table: &str,
    row: Value,
    deleted: bool,
) -> Result<()> {
    let op = Operation {
        operation_id: digest(format!("{table}:{row}")),
        vault_id: "personal-backup".into(),
        scope_key: "device".into(),
        table: table.into(),
        generation: 1,
        base_revision: 0,
        op: if deleted { "delete" } else { "put" }.into(),
        row,
        writer: String::new(),
        parents: vec![],
    };
    if let Some(stamped) = Journal(db).stamp(op.clone(), writer)? {
        enqueue(db, stamped)?;
    } else if applied(db, &op.key()?)?.is_none()
        && let Some((existing, _)) = live_versions(db, &op.key()?)?
            .into_iter()
            .find(|(v, _)| same_value(v, &op))
    {
        remember(db, &existing)?;
    }
    Ok(())
}

fn normalize(table: &str, row: &mut Value) -> bool {
    match table {
        "marks" => row["owned"] == 1,
        "preferences" => row["key"] != "golden_metadata",
        "local_books" => {
            if row["availability"] == "quarantine" || row["status"] == "taken_down" {
                return false;
            }
            row["availability"] = json!("missing");
            row["storage_mode"] = json!("copy");
            true
        }
        _ => true,
    }
}

fn setting_key(row: &Value) -> Result<String> {
    let prefix = match row["key"].as_str() {
        Some("memo") => "memo",
        Some("hide_annotations") => "hide",
        _ => anyhow::bail!("book setting"),
    };
    Ok(format!(
        "{prefix}:{}",
        row["book_id"].as_str().context("book id")?
    ))
}

// Never enumerate account settings, credentials, grants, or cloud checkpoints.
fn capture_settings(db: &Connection, writer: &str) -> Result<()> {
    if !db.table_exists(None, "client_settings")? {
        return Ok(());
    }
    let mut st = db.prepare(
        "SELECT key,value FROM client_settings WHERE key GLOB 'memo:?*' OR key GLOB 'hide:?*'",
    )?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let name: String = r.get(0)?;
        let (prefix, book) = name.split_once(':').context("book setting")?;
        let key = if prefix == "hide" {
            "hide_annotations"
        } else {
            "memo"
        };
        let value: Value = serde_json::from_str(&r.get::<_, String>(1)?)?;
        snapshot_row(
            db,
            writer,
            "book_settings",
            json!({"book_id":book,"key":key,"value":value}),
            false,
        )?;
    }
    Ok(())
}

pub(super) fn capture(db: &Connection) -> Result<()> {
    let writer = writer(db)?;
    for record in db
        .prepare("SELECT id,deleted_at FROM mark_tombstones")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
    {
        let (id, deleted_at) = record?;
        snapshot_row(
            db,
            &writer,
            "marks",
            json!({"id":id,"deleted_at":deleted_at}),
            true,
        )?;
    }
    for &table in TABLES {
        if table == "book_settings" {
            capture_settings(db, &writer)?;
            continue;
        }
        let cols = columns(db, table)?;
        let mut st = db.prepare(&format!("SELECT * FROM {table}"))?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let mut row = json_row(r, &cols)?;
            if normalize(table, &mut row) {
                snapshot_row(db, &writer, table, row, false)?;
            }
        }
    }
    // A missing row is a deletion only if this device previously materialized
    // that key. In particular, a newly downloaded put is never a local delete.
    for (table, condition) in [
        ("bookmarks", "id=json_extract(o.data,'$.row.id')"),
        (
            "reading_progress",
            "book_id=json_extract(o.data,'$.row.book_id')",
        ),
        (
            "chapter_completions",
            "book_id=json_extract(o.data,'$.row.book_id') AND reading_round=json_extract(o.data,'$.row.reading_round') AND chapter_key=json_extract(o.data,'$.row.chapter_key')",
        ),
    ] {
        let removed = db
            .prepare(&format!(
                "SELECT o.data FROM journal_applied a JOIN journal_ops o ON o.hash=a.hash
       WHERE json_extract(o.data,'$.table')=? AND json_extract(o.data,'$.op')='put'
       AND NOT EXISTS(SELECT 1 FROM {table} WHERE {condition})"
            ))?
            .query_map([table], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for data in removed {
            let old: Operation = serde_json::from_str(&data)?;
            let mut key = json!({});
            for field in old.key_fields()? {
                key[*field] = old.row[*field].clone();
            }
            snapshot_row(db, &writer, table, key, true)?;
        }
    }
    Ok(())
}

fn predicate(op: &Operation) -> Result<String> {
    // Only static field names from Operation::key_fields enter this SQL.
    let mut conditions = op
        .key_fields()?
        .iter()
        .map(|field| format!("{field}=json_extract(?1,'$.{field}')"))
        .collect::<Vec<_>>();
    if op.table == "marks" {
        conditions.push("owned=1".into())
    }
    Ok(conditions.join(" AND "))
}

fn current(db: &Connection, op: &Operation, cols: &[String]) -> Result<Option<Value>> {
    if op.table == "book_settings" {
        let data = db
            .query_row(
                "SELECT value FROM client_settings WHERE key=?",
                [setting_key(&op.row)?],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        return data
            .map(|s| {
                let mut row = op.row.clone();
                row["value"] = serde_json::from_str(&s)?;
                Ok(row)
            })
            .transpose();
    }
    let mut st = db.prepare(&format!(
        "SELECT * FROM {} WHERE {}",
        op.table,
        predicate(op)?
    ))?;
    let mut rows = st.query([op.row.to_string()])?;
    let Some(r) = rows.next()? else {
        return Ok(None);
    };
    let mut row = json_row(r, cols)?;
    ensure!(normalize(&op.table, &mut row), "protected row");
    Ok(Some(row))
}

fn apply(db: &Connection, op: &Operation, cols: &[String], exists: bool) -> Result<()> {
    let table = &op.table;
    if op.deleted() {
        ensure!(matches!(
            table.as_str(),
            "bookmarks" | "reading_progress" | "chapter_completions" | "marks"
        ));
        db.execute(
            &format!("DELETE FROM {table} WHERE {}", predicate(op)?),
            [op.row.to_string()],
        )?;
    } else if table == "book_settings" {
        db.execute("INSERT INTO client_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![setting_key(&op.row)?,op.row["value"].to_string()])?;
    } else if exists {
        let keys = op.key_fields()?;
        let assignments = cols
            .iter()
            .map(String::as_str)
            .filter(|c| !keys.contains(c) && op.row.get(*c).is_some())
            .filter(|c| {
                table != "local_books"
                    || !matches!(
                        *c,
                        "availability"
                            | "storage_mode"
                            | "stable_identity"
                            | "source_kind"
                            | "local_file_released"
                    )
            })
            .map(|c| format!("{c}=json_extract(?1,'$.{c}')"))
            .collect::<Vec<_>>();
        ensure!(!assignments.is_empty());
        let sql = format!(
            "UPDATE {table} SET {} WHERE {}",
            assignments.join(","),
            predicate(op)?
        );
        ensure!(db.execute(&sql, [op.row.to_string()])? == 1, "missing row");
    } else {
        let mut row = op.row.clone();
        ensure!(normalize(table, &mut row), "protected row");
        ensure!(insert_row(db, table, cols, &row)? == 1, "row unavailable");
    }
    Ok(())
}

pub(super) fn restore_rows(db: &Connection) -> Result<()> {
    materialize(db, false)
}

fn materialize(db: &Connection, cloud: bool) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT")?;
    for &table in TABLES {
        let cols = columns(db, table)?;
        let batch = if cloud {
            ""
        } else {
            "AND o.id IN (SELECT id FROM restore_batch)"
        };
        // On a third device a conflict can arrive before either version
        // has been applied. Seed one visible side without resolving it.
        let mut st=db.prepare(&format!(
            "SELECT o.data FROM journal_ops o WHERE o.live=1 {batch}
             AND json_extract(o.data,'$.vault_id')='personal-backup' AND json_extract(o.data,'$.table')=?
             AND (NOT EXISTS(SELECT 1 FROM journal_ops other JOIN journal_conflicts c ON c.id=other.id WHERE other.entity=o.entity)
                OR (NOT EXISTS(SELECT 1 FROM journal_applied a WHERE a.entity=o.entity)
                    AND o.rowid=(SELECT x.rowid FROM journal_ops x WHERE x.entity=o.entity AND x.live=1
                        ORDER BY json_extract(x.data,'$.op')='delete' DESC,x.rowid LIMIT 1)))
             ORDER BY o.rowid"))?;
        let mut rows = st.query([table])?;
        while let Some(r) = rows.next()? {
            let op: Operation = serde_json::from_str(&r.get::<_, String>(0)?)?;
            let local = current(db, &op, &cols)?;
            let previous = applied(db, &op.key()?)?;
            if local.as_ref() == Some(&op.row) || (op.deleted() && local.is_none()) {
                if previous.is_none_or(|(v, _)| v.operation_id != op.operation_id) {
                    remember(db, &op)?;
                }
                continue;
            }
            // Backup imports are additive. Cloud replacements/deletions
            // require the exact value captured in this write transaction.
            if !cloud && local.is_some() && !op.deleted() {
                continue;
            }
            if let Some(row) = &local {
                ensure!(
                    previous.is_some_and(|(old, _)| old.row == *row),
                    "uncaptured edit"
                );
            }
            apply(db, &op, &cols, local.is_some())?;
            remember(db, &op)?;
        }
    }
    Ok(())
}
fn insert_row(db: &Connection, table: &str, cols: &[String], row: &Value) -> Result<usize> {
    let mut selected = Vec::new();
    let mut values = Vec::new();
    for col in cols {
        if let Some(value) = row.get(col) {
            selected.push(col.as_str());
            values.push(match value {
                Value::String(s) => SqlValue::Text(s.clone()),
                Value::Number(n) => SqlValue::Integer(n.as_i64().context("integer")?),
                Value::Null => SqlValue::Null,
                _ => anyhow::bail!("bad row"),
            });
        }
    }
    let sql = format!(
        "INSERT INTO {table}({}) VALUES({}) ON CONFLICT DO NOTHING",
        selected.join(","),
        vec!["?"; values.len()].join(",")
    );
    Ok(db.execute(&sql, params_from_iter(values))?)
}
impl Journal<'_> {
    pub fn capture_local(&self) -> Result<()> {
        let tx = self.0.unchecked_transaction()?;
        capture(&tx)?;
        tx.commit()?;
        Ok(())
    }

    pub fn apply_cloud(&self) -> Result<()> {
        let tx = self.0.unchecked_transaction()?;
        // Include edits made after staging the upload or during download.
        capture(&tx)?;
        materialize(&tx, true)?;
        tx.commit()?;
        Ok(())
    }

    pub fn keep_both(&self, conflict_id: &str) -> Result<()> {
        self.resolve(conflict_id, false, true)
    }

    pub fn resolve_mark(&self, conflict_id: &str, keep_remote: bool) -> Result<()> {
        self.resolve(conflict_id, keep_remote, false)
    }

    fn resolve(&self, conflict_id: &str, keep_remote: bool, both: bool) -> Result<()> {
        let tx = self.0.unchecked_transaction()?;
        let entity=tx.query_row("SELECT o.entity FROM journal_ops o JOIN journal_conflicts c ON o.id=c.id WHERE o.live=1 AND o.id=?",[conflict_id],|r|r.get::<_,String>(0))?;
        let versions = live_versions(&tx, &entity)?;
        let (remote, _) = versions
            .iter()
            .find(|(v, _)| v.operation_id == conflict_id)
            .context("expired conflict")?;
        ensure!(remote.vault_id == "personal-backup");
        let cols = columns(&tx, &remote.table)?;
        let local = current(&tx, remote, &cols)?;
        let baseline = applied(&tx, &entity)?;
        let (displayed, displayed_hash) = displayed_local(&versions, baseline.as_ref())?;
        ensure!(
            displayed.operation_id != remote.operation_id,
            "expired conflict"
        );
        let mut chosen = remote.clone();
        let writer = writer(&tx)?;
        if keep_remote {
            apply(&tx, remote, &cols, local.is_some())?;
        } else if let Some((previous, hash)) = &baseline
            && hash != displayed_hash
        {
            // The row may still be the common ancestor of both displayed edits.
            let expected = (!previous.deleted()).then_some(&previous.row);
            if local.as_ref() != expected {
                // Make the independent edit visible for a fresh decision. Do
                // not join the displayed branches using a stale selection.
                capture(&tx)?;
                refresh_conflicts(&tx, &entity)?;
                tx.commit()?;
                anyhow::bail!("local edit changed the conflict");
            }
            apply(&tx, displayed, &cols, local.is_some())?;
            chosen = displayed.clone();
        } else if let Some(row) = local {
            chosen.row = row;
            chosen.op = "put".into();
        } else {
            ensure!(
                matches!(
                    remote.table.as_str(),
                    "bookmarks" | "reading_progress" | "chapter_completions"
                ),
                "missing local row"
            );
            chosen.op = "delete".into();
            chosen.row = json!({});
            for key in remote.key_fields()? {
                chosen.row[*key] = remote.row[*key].clone();
            }
        }
        if both && !remote.deleted() {
            let other = remote.clone();
            let id = format!("conflict_{}", digest(&other.operation_id));
            let summary = detached_summary(&tx, &other)?;
            if other.table == "marks" {
                let mut copy = other.row;
                copy["id"] = json!(id);
                copy["origin_label"] = json!(&summary);
                copy["visibility"] = json!("private_self");
                copy["owned"] = json!(1);
                copy["state"] = json!("active");
                if let Some(mut locator) = copy["locator_json"]
                    .as_str()
                    .and_then(|v| serde_json::from_str::<Value>(v).ok())
                    .filter(Value::is_object)
                {
                    locator["id"] = json!(id);
                    copy["locator_json"] = json!(locator.to_string());
                }
                ensure!(
                    insert_row(&tx, "marks", &columns(&tx, "marks")?, &copy)? == 1,
                    "copy unavailable"
                );
            } else {
                // Singleton keys (preferences, progress, etc.) cannot have a
                // second active value. Preserve the full version as a private note.
                tx.execute("INSERT INTO marks(id,kind,anchor_state,note,origin_label,updated_at) VALUES(?,'note','detached',?,?,unixepoch()*1000)",params![id,&summary,&summary])?;
            }
            let copy = read_copy(&tx, &id)?;
            enqueue(&tx, descendant(copy, &writer, &[])?)?;
        }
        let parents = versions
            .iter()
            .filter(|(version, _)| {
                version.operation_id == displayed.operation_id
                    || version.operation_id == remote.operation_id
            })
            .cloned()
            .collect::<Vec<_>>();
        ensure!(parents.len() == 2, "missing resolution parent");
        let resolution_writer = resolution_writer(&writer, &versions, displayed, remote);
        let resolution = descendant(chosen, &resolution_writer, &parents)?;
        enqueue(&tx, resolution)?;
        tx.commit()?;
        Ok(())
    }
}

fn read_copy(db: &Connection, id: &str) -> Result<Operation> {
    let cols = columns(db, "marks")?;
    let mut st = db.prepare("SELECT * FROM marks WHERE owned=1 AND id=?")?;
    let mut rows = st.query([id])?;
    let row = json_row(rows.next()?.context("missing copy")?, &cols)?;
    Ok(Operation {
        operation_id: digest(id),
        vault_id: "personal-backup".into(),
        scope_key: "device".into(),
        table: "marks".into(),
        generation: 1,
        base_revision: 0,
        op: "put".into(),
        row,
        writer: String::new(),
        parents: vec![],
    })
}
