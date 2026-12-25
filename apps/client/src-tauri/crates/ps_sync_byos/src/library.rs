//! Only personal reading records cross devices. Files and grants are never represented as paths.
use super::*;
use rusqlite::{params_from_iter, types::Value as SqlValue};

/// Restore records first, then rebuild each available book from its verified original.
pub fn restore_library(
    p: &mut ps_db::Partition,
    input: impl Read,
) -> Result<Vec<SyncConflictItem>> {
    ensure!(p.scope == "device");
    let staging = p.dir.join("originals").join("incoming");
    std::fs::create_dir_all(&staging)?;
    let conflicts = Journal::open(&p.db)?.restore(input, &staging)?;
    let missing = p
        .db
        .prepare("SELECT stable_identity,format FROM local_books WHERE availability='missing'")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (identity, format) in missing {
        let Some(hash) = identity
            .strip_prefix("sha256:")
            .and_then(|s| s.split(':').next())
            .filter(|s| valid_digest(s))
        else {
            continue;
        };
        let path = staging.join(hash);
        if !path.is_file() {
            continue;
        }
        let ext = match format.as_str() {
            "FIXED_EPUB" => "EPUB",
            "EPUB" | "MD" | "TXT" | "CBZ" | "ZIP" | "MOBI" | "AZW3" => format.as_str(),
            _ => continue,
        };
        let mut named = tempfile::Builder::new()
            .suffix(&format!(".{ext}"))
            .tempfile_in(&staging)?;
        io::copy(&mut File::open(&path)?, &mut named)?;
        ps_importer::import(p, named.path(), ps_importer::Mode::Copy)?;
        std::fs::remove_file(path)?;
    }
    Ok(conflicts)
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
];

fn columns(db: &Connection, table: &str) -> Result<Vec<String>> {
    Ok(db
        .prepare("SELECT name FROM pragma_table_info(?)")?
        .query_map([table], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}
pub(super) fn snapshot(db: &Connection, out: &mut impl Write) -> Result<()> {
    for &table in TABLES {
        let cols = columns(db, table)?;
        let mut st = db.prepare(&format!("SELECT * FROM {table}"))?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let mut row = json!({});
            for (i, key) in cols.iter().enumerate() {
                row[key] = match r.get::<_, SqlValue>(i)? {
                    SqlValue::Null => Value::Null,
                    SqlValue::Integer(n) => json!(n),
                    SqlValue::Text(s) => Value::String(s),
                    _ => anyhow::bail!("unexpected personal field"),
                };
            }
            if table == "preferences" && row["key"] == "golden_metadata" {
                continue;
            }
            if table == "local_books" {
                if row["availability"] == "quarantine" || row["status"] == "taken_down" {
                    continue;
                }
                row["availability"] = json!("missing");
                row["storage_mode"] = json!("copy");
            }
            let op = Operation {
                operation_id: digest(format!("{table}:{row}")),
                vault_id: "personal-backup".into(),
                scope_key: "device".into(),
                table: table.into(),
                generation: 1,
                base_revision: 0,
                op: "put".into(),
                row,
                parents: Vec::new(),
            };
            op.key()?;
            let bytes = serde_json::to_vec(&op)?;
            ensure!(bytes.len() <= MAX_SEGMENT);
            out.write_all(&(bytes.len() as u32).to_be_bytes())?;
            out.write_all(&bytes)?;
        }
    }
    Ok(())
}

/// Never overwrite a row already present in the receiving library. Journal conflicts
/// remain queryable separately until the user chooses a resolution.
pub(super) fn restore_rows(db: &Connection) -> Result<()> {
    for &table in TABLES {
        let cols = columns(db, table)?;
        let mut st=db.prepare("SELECT data FROM journal_ops WHERE live=1 AND id IN (SELECT id FROM restore_batch) AND json_extract(data,'$.vault_id')='personal-backup' AND json_extract(data,'$.table')=? ORDER BY id")?;
        let mut rows = st.query([table])?;
        while let Some(r) = rows.next()? {
            let op: Operation = serde_json::from_str(&r.get::<_, String>(0)?)?;
            if op.op != "put" {
                continue;
            }
            let mut selected = Vec::new();
            let mut values = Vec::new();
            for col in &cols {
                if let Some(value) = op.row.get(col) {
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
            db.execute(&sql, params_from_iter(values))?;
        }
    }
    Ok(())
}
