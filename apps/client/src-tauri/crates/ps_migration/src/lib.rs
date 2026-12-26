mod digests;
mod filter;
mod golden;
mod text;
use anyhow::{Result, anyhow, ensure};
pub use filter::*;
use rusqlite::{Connection, OpenFlags};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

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
    // Capacitor keyed the snapshot by bookId and stored "reading:<slug>" as
    // remote_ref. Preserve the identity used by its assets and progress.
    ps_db::normalize_legacy_reading_refs(&tx)?;
    // Sparse snapshots may lack the parent of a note. Preserve that row without fabricating a book.
    tx.execute_batch("INSERT OR IGNORE INTO quarantine(book_id,reason)
 SELECT book_id,'missing parent' FROM marks WHERE book_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM local_books WHERE id=marks.book_id);
 UPDATE marks SET book_id=NULL,detached_at=unixepoch()*1000,anchor_state='detached' WHERE book_id IN (SELECT book_id FROM quarantine WHERE reason='missing parent');")?;
    receipt(&tx, "TRANSFORM", "")?;
    tx.commit()?;
    stage.execute_batch("DETACH old")?;
    Ok(())
}

fn remove_sqlite_artifacts(base: &Path) -> Result<()> {
    for candidate in [
        base.to_owned(),
        PathBuf::from(format!("{}-wal", base.display())),
        PathBuf::from(format!("{}-shm", base.display())),
    ] {
        if candidate.try_exists()? {
            fs::remove_file(&candidate)?;
            ensure!(!candidate.try_exists()?);
        }
    }
    Ok(())
}

fn backup_candidates(path: &Path) -> Result<Vec<PathBuf>> {
    let parent = path.parent().ok_or_else(|| anyhow!("database directory"))?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| anyhow!("database filename"))?;
    let mut candidates = Vec::new();
    for entry in fs::read_dir(parent)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let candidate = entry.path();
        let Some(candidate_name) = candidate.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if valid_backup_name(name, candidate_name) {
            candidates.push(candidate);
        }
    }
    Ok(candidates)
}

fn valid_backup_name(database_name: &str, candidate_name: &str) -> bool {
    let prefix = format!("{database_name}.migration-backup");
    candidate_name == prefix
        || candidate_name
            .strip_prefix(&format!("{prefix}-"))
            .is_some_and(|suffix| !suffix.is_empty())
}

fn backup_marker(work: &Path) -> PathBuf {
    work.join("cutover-backup.path")
}

fn recover_interrupted_swap(path: &Path, work: &Path) -> Result<()> {
    let marker = backup_marker(work);
    let marked = if marker.try_exists()? {
        let marker_value = fs::read_to_string(&marker)?;
        let marker_value = marker_value.trim();
        if marker_value.is_empty() {
            // A crash can leave the marker created but unwritten. If the live
            // database is still valid, discard only that stale marker and let
            // the normal migration retry continue.
            if path.is_file() && path.metadata()?.len() > 0 {
                let live = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                verify(&live)?;
                drop(live);
                fs::remove_file(&marker)?;
            }
            None
        } else {
            let backup = PathBuf::from(marker_value);
            let backup_parent = backup
                .parent()
                .ok_or_else(|| anyhow!("invalid migration backup path"))?
                .canonicalize()?;
            let path_parent = path
                .parent()
                .ok_or_else(|| anyhow!("database directory"))?
                .canonicalize()?;
            ensure!(
                backup_parent == path_parent,
                "invalid migration backup path"
            );
            let database_name = path
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or_else(|| anyhow!("database filename"))?;
            let backup_name = backup
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or_else(|| anyhow!("invalid migration backup path"))?;
            ensure!(
                valid_backup_name(database_name, backup_name),
                "invalid migration backup path"
            );
            Some(backup)
        }
    } else {
        None
    };
    let mut candidates = backup_candidates(path)?;
    if let Some(backup) = marked.as_ref() {
        if backup.try_exists()? {
            if !candidates
                .iter()
                .any(|candidate| candidate.file_name() == backup.file_name())
            {
                candidates.push(backup.clone());
            }
        } else {
            ensure!(
                candidates.is_empty(),
                "persisted migration backup is unavailable"
            );
        }
    }
    if !path.try_exists()? {
        ensure!(
            candidates.len() <= 1,
            "ambiguous interrupted migration swap"
        );
        let snapshot = work.join("snapshot.sqlite");
        let source = candidates
            .first()
            .cloned()
            .or_else(|| snapshot.is_file().then_some(snapshot.clone()))
            .ok_or_else(|| anyhow!("missing interrupted migration source"))?;
        let original = Connection::open_with_flags(&source, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        verify(&original)?;
        drop(original);
        if candidates.is_empty() {
            fs::copy(&source, path)?;
        } else {
            fs::rename(&source, path)?;
        }
        ensure!(path.is_file(), "legacy database recovery failed");
    } else if !candidates.is_empty() {
        ensure!(candidates.len() == 1, "ambiguous migration backup");
        let live = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let committed = live.table_exists(None, "migration_receipts")? && done(&live, "COMMIT")?;
        drop(live);
        ensure!(committed, "legacy backup beside an uncommitted database");
        let backup = &candidates[0];
        fs::remove_file(backup)?;
        ensure!(!backup.try_exists()?);
    }
    Ok(())
}

fn ensure_same_volume(stage_path: &Path, path: &Path) -> Result<()> {
    let stage_volume = stage_path
        .canonicalize()?
        .components()
        .next()
        .map(|component| component.as_os_str().to_owned());
    let live_volume = path
        .canonicalize()?
        .components()
        .next()
        .map(|component| component.as_os_str().to_owned());
    ensure!(
        stage_volume.is_some() && stage_volume == live_volume,
        "migration files must share a volume"
    );
    Ok(())
}

fn cutover(stage_path: &Path, path: &Path, marker: &Path) -> Result<()> {
    ensure!(stage_path.is_file() && path.is_file());
    ensure_same_volume(stage_path, path)?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| anyhow!("database filename"))?;
    let backup_path = path.with_file_name(format!("{name}.migration-backup"));
    ensure!(!backup_path.exists(), "migration backup path unavailable");
    let staged = Connection::open_with_flags(stage_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    verify(&staged)?;
    drop(staged);
    let mut marker_file = fs::File::create(marker)?;
    write!(marker_file, "{}", backup_path.display())?;
    marker_file.sync_all()?;
    fs::rename(path, &backup_path)?;
    match fs::rename(stage_path, path) {
        Ok(()) => Ok(()),
        Err(error) => {
            if let Err(restore_error) = fs::rename(&backup_path, path) {
                return Err(anyhow!(
                    "migration cutover failed: {error}; backup restore failed: {restore_error}"
                ));
            }
            Err(error.into())
        }
    }
}

/// Run with exclusive application access before opening any library connection.
/// Each physical database owns an independent WAL-aware snapshot and staging file.
pub fn migrate(
    path: &Path,
    scope: &str,
    verify_credentials: impl FnOnce() -> Result<bool>,
) -> Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| anyhow::anyhow!("database directory"))?;
    let work = dir.join("migration");
    fs::create_dir_all(&work)?;
    recover_interrupted_swap(path, &work)?;
    ensure!(
        path.is_file() && path.metadata()?.len() > 0,
        "missing or empty legacy database"
    );
    let snapshot = work.join("snapshot.sqlite");
    let stage_path = work.join("stage.sqlite");
    let journal_path = work.join("receipts.sqlite");
    let marker = backup_marker(&work);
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
        // A pre-cutover retry must never reuse a snapshot or transformed stage
        // created before the legacy database's latest exclusive-access window.
        remove_sqlite_artifacts(&snapshot)?;
        remove_sqlite_artifacts(&stage_path)?;
        remove_sqlite_artifacts(&journal_path)?;
        let journal = Connection::open(&journal_path)?;
        journal.execute_batch("CREATE TABLE migration_receipts(stage TEXT PRIMARY KEY,completed_at INTEGER,detail TEXT)")?;
        receipt(&journal, "DISCOVER", scope)?;
        receipt(&journal, "PREFLIGHT", "")?;
        original.backup("main", &snapshot, None)?;
        receipt(&journal, "SNAPSHOT", "")?;
        ensure!(snapshot.is_file());
        let snapshot_db = Connection::open_with_flags(&snapshot, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        verify(&snapshot_db)?;
        drop(snapshot_db);
        let stage = Connection::open(&stage_path)?;
        transform(&stage, &snapshot, scope)?;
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
        text::repair(&stage, dir, scope)?;
        receipt(&stage, "COMMIT", "")?;
        for db in [&original, &stage] {
            ensure!(
                db.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get::<_, String>(0))?
                    == "delete"
            );
        }
        drop(stage);
        drop(original);
        cutover(&stage_path, path, &marker)?;
        // The committed live file is authoritative. Remove the retained
        // legacy name before opening it and before any COMPLETE receipt.
        recover_interrupted_swap(path, &work)?;
    } else {
        drop(original);
    }
    let db = Connection::open(path)?;
    let complete = done(&db, "COMPLETE")?;
    if complete && text::indexed(&db)? {
        return Ok(());
    }
    ps_db::initialize(&db, scope)?;
    text::repair(&db, dir, scope)?;
    if complete {
        return Ok(());
    }
    let partition = ps_db::Partition {
        db,
        dir: dir.canonicalize()?,
        scope: scope.to_owned(),
    };
    partition.finish_cleanup()?;
    remove_sqlite_artifacts(&snapshot)?;
    ensure!(
        backup_candidates(path)?.is_empty(),
        "migration backup remains"
    );
    if !done(&partition.db, "CREDENTIAL_VERIFY")? {
        let ok = verify_credentials()?;
        receipt(
            &partition.db,
            "CREDENTIAL_VERIFY",
            if ok { "verified" } else { "login_required" },
        )?;
    }
    ensure!(
        backup_candidates(path)?.is_empty(),
        "migration backup remains"
    );
    receipt(&partition.db, "COMPLETE", "")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_slug_and_server_id_remain_distinct_on_reopen() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "CREATE TABLE local_books(id TEXT,source_kind TEXT,remote_ref TEXT,slug TEXT);
             INSERT INTO local_books VALUES
             ('a','reading_book','reading:story',NULL),
             ('b','reading_book','server-b','second'),
             ('c','site_work','reading:other',NULL);",
        )?;
        for _ in 0..2 {
            ps_db::normalize_legacy_reading_refs(&db)?;
            let rows = db
                .prepare("SELECT coalesce(remote_ref,id),slug FROM local_books ORDER BY id")?
                .query_map([], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            assert_eq!(
                rows,
                [
                    ("a".to_owned(), Some("story".to_owned())),
                    ("server-b".to_owned(), Some("second".to_owned())),
                    ("reading:other".to_owned(), None),
                ]
            );
        }
        Ok(())
    }
}
