//! The first pass captures every personal row. Later passes read only keys
//! touched since the last transaction, including edits made by other SQLite
//! connections while a transfer was waiting for the network.
use super::*;

const SOURCES: &[(&str, &[&str])] = &[
    ("marks", &["id"]),
    ("mark_tombstones", &["id"]),
    ("local_books", &["id"]),
    ("shelves", &["id"]),
    ("shelf_books", &["shelf_id", "book_id"]),
    ("book_metadata_overrides", &["book_id"]),
    ("preferences", &["target_kind", "target_id", "key"]),
    ("reading_progress", &["book_id"]),
    (
        "chapter_completions",
        &["book_id", "reading_round", "chapter_key"],
    ),
    ("reading_sessions", &["id"]),
    ("bookmarks", &["id"]),
];

pub(super) fn install(db: &Connection) -> Result<bool> {
    ensure!(!db.is_autocommit());
    if db.table_exists(None, "journal_changes")? {
        return Ok(false);
    }
    db.execute_batch("
        CREATE TABLE journal_changes(source TEXT,entity TEXT,PRIMARY KEY(source,entity)) WITHOUT ROWID;
        CREATE TABLE journal_project(entity TEXT PRIMARY KEY) WITHOUT ROWID;
        INSERT OR IGNORE INTO journal_project SELECT entity FROM journal_ops WHERE live=1;
        CREATE TRIGGER project_received_op AFTER INSERT ON journal_ops BEGIN
            INSERT INTO journal_project VALUES(NEW.entity) ON CONFLICT DO NOTHING;
        END;
        CREATE TRIGGER project_removed_book AFTER DELETE ON local_books BEGIN
            INSERT INTO journal_project VALUES(json_array('personal-backup','local_books',OLD.id)) ON CONFLICT DO NOTHING;
        END;"
    )?;
    // Table and field names are exclusively from SOURCES. Store the stable
    // primary key, never a rowid (which can change after VACUUM).
    for &(table, fields) in SOURCES {
        for (event, row) in [("INSERT", "NEW"), ("UPDATE", "NEW"), ("DELETE", "OLD")] {
            let key = fields
                .iter()
                .map(|k| format!("{row}.{k}"))
                .collect::<Vec<_>>()
                .join(",");
            let old = if event == "UPDATE" {
                let prior = key.replace("NEW.", "OLD.");
                format!("INSERT INTO journal_changes SELECT '{table}',json_array('personal-backup','{table}',{prior})
                  WHERE json_array({prior})<>json_array({key}) ON CONFLICT DO NOTHING;")
            } else {
                String::new()
            };
            db.execute_batch(&format!(
                "CREATE TRIGGER journal_{table}_{event} AFTER {event} ON {table} BEGIN
                  INSERT INTO journal_changes VALUES('{table}',json_array('personal-backup','{table}',{key})) ON CONFLICT DO NOTHING;
                  {old}
                 END;"
            ))?;
        }
    }
    Ok(true)
}

pub(super) fn filter(table: &str, full: bool) -> Result<String> {
    if full {
        return Ok(String::new());
    }
    let (_, fields) = SOURCES
        .iter()
        .find(|(name, _)| *name == table)
        .context("missing journal key")?;
    let fetch = (2..2 + fields.len())
        .map(|i| format!("json_extract(entity,'$[{i}]')"))
        .collect::<Vec<_>>()
        .join(",");
    let scope = if table == "preferences" {
        "scope_key='device' AND "
    } else {
        ""
    };
    Ok(format!(
        " WHERE {scope}({}) IN (SELECT {fetch} FROM journal_changes WHERE source='{table}')",
        fields.join(",")
    ))
}
