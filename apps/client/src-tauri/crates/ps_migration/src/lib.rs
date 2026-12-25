mod digests;
mod filter;
mod golden;
use anyhow::{Result, ensure};
pub use filter::*;
use rusqlite::{Connection, OpenFlags};
use std::{fs, path::Path};

pub const STAGES: [&str; 9] = [
    "DISCOVER",
    "PREFLIGHT",
    "SNAPSHOT",
    "TRANSFORM",
    "CLEAN_DEMO",
    "VERIFY",
    "COMMIT",
    "CREDENTIAL_VERIFY",
    "COMPLETE",
];

fn receipt(db: &Connection, stage: &str, detail: &str) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO migration_receipts VALUES(?,unixepoch()*1000,?)",
        [stage, detail],
    )?;
    Ok(())
}
fn done(db: &Connection, stage: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM migration_receipts WHERE stage=?)",
        [stage],
        |r| r.get(0),
    )?)
}
fn verify(db: &Connection) -> Result<()> {
    ensure!(db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? == "ok");
    ensure!(!db.prepare("PRAGMA foreign_key_check")?.exists([])?);
    Ok(())
}
fn transform(stage: &Connection, snapshot: &Path, scope: &str) -> Result<()> {
    ps_db::initialize(stage, scope)?;
    stage.execute(
        "ATTACH ? AS old",
        [snapshot.to_str().ok_or_else(|| anyhow::anyhow!("path"))?],
    )?;
    let tx = stage.unchecked_transaction()?;
    tx.execute_batch("PRAGMA defer_foreign_keys=ON")?;
    let tables=tx.prepare("SELECT name FROM main.sqlite_master WHERE type='table' AND name NOT LIKE 'chapter_fts%' AND name NOT IN ('migration_receipts','sqlite_sequence') INTERSECT SELECT name FROM old.sqlite_master WHERE type='table'")?.query_map([],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    ensure!(
        tables
            .iter()
            .any(|s| s == "local_books" || s == "golden_kv"),
        "unrecognized database"
    );
    for t in tables {
        let cols:String=tx.query_row("SELECT group_concat(name) FROM pragma_table_info(?1,'main') WHERE name IN (SELECT name FROM pragma_table_info(?1,'old'))",[&t],|r|r.get(0))?;
        tx.execute_batch(&format!(
            "INSERT INTO main.{t}({cols}) SELECT {cols} FROM old.{t}"
        ))?;
    }
    tx.execute_batch("UPDATE reading_progress SET furthest_index=coalesce(json_extract(furthest_locator,'$.chapterIndex'),-1),furthest_offset=coalesce(json_extract(furthest_locator,'$.offset'),-1) WHERE json_valid(furthest_locator);
 INSERT OR IGNORE INTO bookmarks SELECT m.id,m.book_id,s.ordinal,s.href,coalesce(s.title,''),coalesce(m.quote,''),m.updated_at FROM marks m JOIN spine_items s ON s.book_id=m.book_id AND s.ordinal=json_extract(m.locator_json,'$.chapterIndex') WHERE m.kind='bookmark' AND json_valid(m.locator_json);")?;
    let mut states = tx.prepare("SELECT value_json FROM golden_kv WHERE key='state_v1'")?;
    for state in states.query_map([], |r| r.get::<_, String>(0))? {
        let data: serde_json::Value = serde_json::from_str(&state?)?;
        for book in data["books"].as_array().into_iter().flatten() {
            golden::restore_book(&tx, book, scope)?;
        }
    }
    drop(states);
    // Sparse snapshots may lack the parent of a note. Preserve that row without fabricating a book.
    tx.execute_batch("INSERT OR IGNORE INTO quarantine(book_id,reason)
 SELECT book_id,'missing parent' FROM marks WHERE book_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM local_books WHERE id=marks.book_id);
 UPDATE marks SET book_id=NULL,detached_at=unixepoch()*1000,anchor_state='detached' WHERE book_id IN (SELECT book_id FROM quarantine WHERE reason='missing parent');")?;
    receipt(&tx, "TRANSFORM", "")?;
    tx.commit()?;
    stage.execute_batch("DETACH old")?;
    Ok(())
}

/// Run with exclusive application access before opening any library connection.
/// Each physical database owns an independent WAL-aware snapshot and staging file.
pub fn migrate(
    path: &Path,
    scope: &str,
    verify_credentials: impl FnOnce() -> Result<bool>,
) -> Result<()> {
    ensure!(
        path.is_file() && path.metadata()?.len() > 0,
        "missing or empty legacy database"
    );
    let dir = path
        .parent()
        .ok_or_else(|| anyhow::anyhow!("database directory"))?;
    let work = dir.join("migration");
    fs::create_dir_all(&work)?;
    let snapshot = work.join("snapshot.sqlite");
    let stage_path = work.join("stage.sqlite");
    let original = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    if original.table_exists(None, "partition_identity")? {
        ensure!(
            original.query_row("SELECT scope FROM partition_identity", [], |r| r
                .get::<_, String>(0))?
                == scope,
            "partition mismatch"
        );
        if !done(&original, "COMMIT")? {
            return Ok(());
        }
    }
    let committed =
        original.table_exists(None, "migration_receipts")? && done(&original, "COMMIT")?;
    if !committed {
        verify(&original)?;
        let journal = Connection::open(work.join("receipts.sqlite"))?;
        journal.execute_batch("CREATE TABLE IF NOT EXISTS migration_receipts(stage TEXT PRIMARY KEY,completed_at INTEGER,detail TEXT)")?;
        if done(&journal, "DISCOVER")? {
            ensure!(
                journal.query_row(
                    "SELECT detail FROM migration_receipts WHERE stage='DISCOVER'",
                    [],
                    |r| r.get::<_, String>(0)
                )? == scope
            );
        }
        receipt(&journal, "DISCOVER", scope)?;
        receipt(&journal, "PREFLIGHT", "")?;
        if !done(&journal, "SNAPSHOT")? {
            original.backup("main", &snapshot, None)?;
            receipt(&journal, "SNAPSHOT", "")?;
        }
        ensure!(snapshot.is_file());
        let stage = Connection::open(&stage_path)?;
        if !stage.table_exists(None, "migration_receipts")? || !done(&stage, "TRANSFORM")? {
            transform(&stage, &snapshot, scope)?;
        }
        stage.execute_batch("PRAGMA foreign_keys=ON;PRAGMA secure_delete=ON")?;
        for step in &STAGES[..3] {
            receipt(&stage, step, scope)?;
        }
        if !done(&stage, "CLEAN_DEMO")? {
            let tx = stage.unchecked_transaction()?;
            golden::clean(&tx, dir, scope)?;
            receipt(&tx, "CLEAN_DEMO", "")?;
            tx.commit()?;
        }
        verify(&stage)?;
        receipt(&stage, "VERIFY", "")?;
        receipt(&stage, "COMMIT", "")?;
        for db in [&original, &stage] {
            ensure!(
                db.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get::<_, String>(0))?
                    == "delete"
            );
        }
        drop(stage);
        drop(original);
        fs::rename(&stage_path, path)?;
    } else {
        drop(original);
    }
    let db = Connection::open(path)?;
    if done(&db, "COMPLETE")? {
        return Ok(());
    }
    ps_db::initialize(&db, scope)?;
    let partition = ps_db::Partition {
        db,
        dir: dir.canonicalize()?,
        scope: scope.to_owned(),
    };
    partition.finish_cleanup()?;
    // Backups are temporary. Do not leave a second readable account library after cutover.
    if snapshot.try_exists()? {
        fs::remove_file(&snapshot)?;
    }
    if !done(&partition.db, "CREDENTIAL_VERIFY")? {
        let ok = verify_credentials()?;
        receipt(
            &partition.db,
            "CREDENTIAL_VERIFY",
            if ok { "verified" } else { "login_required" },
        )?;
    }
    receipt(&partition.db, "COMPLETE", "")
}
