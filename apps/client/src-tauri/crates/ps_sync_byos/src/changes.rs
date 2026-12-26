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

// Resolution needs the projection queue even on a device that has never
// synced. Only a successful capture may record the initial scan as complete.
pub(super) fn ensure_schema(db: &Connection) -> Result<()> {
    ensure!(!db.is_autocommit());
    let has_projection = db.table_exists(None, "journal_project")?;
    if has_projection
        && db.table_exists(None, "journal_capture")?
        && db.table_exists(None, "journal_changes")?
    {
        return Ok(());
    }
    db.execute_batch("
        CREATE TABLE IF NOT EXISTS client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS journal_changes(source TEXT,entity TEXT,PRIMARY KEY(source,entity)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS journal_project(entity TEXT PRIMARY KEY) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS journal_capture(singleton INTEGER PRIMARY KEY CHECK(singleton=1));
        DELETE FROM journal_capture;
        CREATE TRIGGER IF NOT EXISTS project_received_op AFTER INSERT ON journal_ops BEGIN
            INSERT INTO journal_project VALUES(NEW.entity) ON CONFLICT DO NOTHING;
        END;
        CREATE TRIGGER IF NOT EXISTS project_removed_book AFTER DELETE ON local_books BEGIN
            INSERT INTO journal_project VALUES(json_array('personal-backup','local_books',OLD.id)) ON CONFLICT DO NOTHING;
        END;"
    )?;
    // Older incremental journals already know which operations still need
    // projection. Never turn a settings upgrade into a replay of every head.
    if !has_projection {
        db.execute(
            "INSERT OR IGNORE INTO journal_project SELECT entity FROM journal_ops WHERE live=1",
            [],
        )?;
    }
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
                "CREATE TRIGGER IF NOT EXISTS journal_{table}_{event} AFTER {event} ON {table} BEGIN
                  INSERT INTO journal_changes VALUES('{table}',json_array('personal-backup','{table}',{key})) ON CONFLICT DO NOTHING;
                  {old}
                 END;"
            ))?;
        }
    }
    // An UPDATE may move a key into or out of the two allowed namespaces.
    // Never store values or unrelated keys in the journal change queue.
    for (event, row) in [
        ("INSERT", "NEW"),
        ("UPDATE", "NEW"),
        ("UPDATE", "OLD"),
        ("DELETE", "OLD"),
    ] {
        db.execute_batch(&format!(
            "CREATE TRIGGER IF NOT EXISTS journal_settings_{event}_{row} AFTER {event} ON client_settings
             WHEN {row}.key GLOB 'memo:?*' OR {row}.key GLOB 'hide:?*'
             BEGIN
               INSERT INTO journal_changes VALUES('book_settings',
                 json_array('personal-backup','book_settings',substr({row}.key,6),
                   CASE substr({row}.key,1,5) WHEN 'hide:' THEN 'hide_annotations' ELSE 'memo' END))
                 ON CONFLICT DO NOTHING;
             END;"
        ))?;
    }
    Ok(())
}

pub(super) fn needs_full_capture(db: &Connection) -> Result<bool> {
    ensure_schema(db)?;
    Ok(db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM journal_capture)",
        [],
        |r| r.get(0),
    )?)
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
