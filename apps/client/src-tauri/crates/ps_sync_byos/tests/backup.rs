use anyhow::Result;
use ps_db::Partition;
use ps_sync_byos::{Journal, restore_library};

#[test]
fn personal_archive_rebuilds_fts_without_moving_progress() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("chapter.txt");
    std::fs::write(&path, b"Chapter 1\nprinted text\nChapter 2\nending")?;
    let mut src = Partition::open(&root.path().join("first"), "device")?;
    let id = ps_importer::import(&mut src, &path, ps_importer::Mode::Link)?;
    src.navigate(&id, 1, 3)?;
    src.complete(&id, "ch-1", true)?;
    src.override_metadata(&id, Some("Title"), None, None, None)?;
    src.db.execute(
        "INSERT INTO marks(id,book_id,kind,note,updated_at) VALUES('note',?,'note','text',0)",
        [&id],
    )?;
    let mut bytes = Vec::new();
    Journal::open(&src.db)?.export(&mut bytes, &[&path])?;
    assert!(!String::from_utf8_lossy(&bytes).contains("chapter.txt"));
    let mut dst = Partition::open(&root.path().join("second"), "device")?;
    restore_library(&mut dst, bytes.as_slice())?;
    let book = &dst.books()?[0];
    assert_eq!(book.title, "Title");
    assert!(book.offline_ready);
    assert_eq!(book.current_chapter_index, 1);
    assert_eq!(book.completed_chapter_keys, ["ch-1"]);
    assert_eq!(dst.search(None, "printed")?.len(), 1);
    assert_eq!(
        dst.db
            .query_row("SELECT count(*) FROM marks", [], |r| r.get::<_, usize>(0))?,
        1
    );
    let account = Partition::open(&root.path().join("account"), "acct:foo")?;
    assert!(Journal::open(&account.db).is_err());
    Ok(())
}

fn device(root: &std::path::Path, note: &str) -> Result<Partition> {
    let p = Partition::open(root, "device")?;
    p.db.execute("INSERT INTO marks(id,kind,note,updated_at,locator_json) VALUES('m','note',?,1,'{\"id\":\"m\"}')",[note])?;
    Ok(p)
}
fn snapshot(p: &Partition) -> Result<Vec<u8>> {
    let mut bytes = vec![];
    Journal::open(&p.db)?.export(&mut bytes, &[])?;
    Ok(bytes)
}
#[test]
fn keep_both_materializes_a_readable_private_copy() -> Result<()> {
    let t = tempfile::tempdir()?;
    let a = device(&t.path().join("a"), "local")?;
    let b = device(&t.path().join("b"), "remote")?;
    let j = Journal::open(&a.db)?;
    j.restore(snapshot(&a)?.as_slice(), t.path())?;
    let remote = snapshot(&b)?;
    let conflict = j.restore(remote.as_slice(), t.path())?;
    j.keep_both(&conflict[0].id)?;
    j.restore(remote.as_slice(), t.path())?;
    let notes=a.db.prepare("SELECT id,note,coalesce(origin_label,''),json_extract(locator_json,'$.id') FROM marks WHERE state='active' AND owned=1 AND visibility='private_self' ORDER BY note")?.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    assert_eq!(notes.len(), 2);
    assert_eq!(notes[0].0, "m");
    assert_eq!(notes[0].1, "local");
    assert_ne!(notes[1].0, "m");
    assert_eq!(notes[1].1, "remote");
    assert_eq!(notes[1].2, "同步冲突副本：阅读记录已更新，更新时间 1");
    assert_eq!(notes[1].0, notes[1].3);
    Ok(())
}

#[test]
fn keep_both_summarizes_conflicting_book_settings_without_json() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut local = Partition::open(&root.path().join("local"), "device")?;
    let mut remote = Partition::open(&root.path().join("remote"), "device")?;
    local.db.execute_batch(
        "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
         VALUES('b','local','personal-book','山海经','TXT',1);
         CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
         INSERT INTO client_settings VALUES('memo:b',json_quote('原备注'));",
    )?;
    restore_library(&mut remote, snapshot(&local)?.as_slice())?;
    for (device, memo) in [(&local, "本机备注"), (&remote, "另一台设备的备注")] {
        device.db.execute(
            "UPDATE client_settings SET value=json_quote(?) WHERE key='memo:b'",
            [memo],
        )?;
    }

    let conflicts = restore_library(&mut local, snapshot(&remote)?.as_slice())?;
    assert_eq!(conflicts.len(), 1);
    Journal::open(&local.db)?.keep_both(&conflicts[0].id)?;
    let (note, label) = local.db.query_row(
        "SELECT note,origin_label FROM marks WHERE kind='note' AND anchor_state='detached'",
        [],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )?;
    for summary in [note, label] {
        assert!(summary.starts_with("同步冲突副本：《山海经》的阅读设置已更新"));
        assert!(!summary.contains(['{', '}']));
    }
    Ok(())
}

#[test]
fn two_devices_never_restore_a_deleted_mark() -> Result<()> {
    let t = tempfile::tempdir()?;
    let a = device(&t.path().join("a"), "initial")?;
    let b = Partition::open(&t.path().join("b"), "device")?;
    let old = snapshot(&a)?;
    let j = Journal::open(&b.db)?;
    j.restore(old.as_slice(), t.path())?;
    b.db.execute("UPDATE marks SET note='stale edit',revision=99", [])?;
    let stale = snapshot(&b)?;
    a.db.execute("DELETE FROM marks WHERE id='m'", [])?;
    let deleted = snapshot(&a)?;
    j.restore(deleted.as_slice(), t.path())?;
    for p in [&a, &b] {
        let journal = Journal::open(&p.db)?;
        for archive in [&stale, &old, &deleted] {
            journal.restore(archive.as_slice(), t.path())?;
            assert_eq!(
                p.db.query_row("SELECT count(*) FROM marks", [], |r| r.get::<_, usize>(0))?,
                0
            );
        }
        assert!(
            journal
                .versions()?
                .iter()
                .filter(|op| op.table == "marks")
                .all(|op| op.op == "delete")
        );
    }
    Ok(())
}

#[test]
fn keep_both_keeps_independent_formatting_when_note_text_matches() -> Result<()> {
    let t = tempfile::tempdir()?;
    let a = device(&t.path().join("a"), "same")?;
    let b = device(&t.path().join("b"), "same")?;
    a.db.execute("UPDATE marks SET color='yellow'", [])?;
    b.db.execute("UPDATE marks SET color='red'", [])?;
    let j = Journal::open(&a.db)?;
    j.restore(snapshot(&a)?.as_slice(), t.path())?;
    let conflict = j.restore(snapshot(&b)?.as_slice(), t.path())?;
    j.keep_both(&conflict[0].id)?;
    assert_eq!(
        a.db.query_row(
            "SELECT count(DISTINCT color) FROM marks WHERE note='same'",
            [],
            |r| r.get::<_, i32>(0)
        )?,
        2
    );
    Ok(())
}

#[test]
fn restore_reports_and_persists_a_conflicting_local_edit() -> Result<()> {
    let t = tempfile::tempdir()?;
    let a = device(&t.path().join("a"), "local")?;
    let b = device(&t.path().join("b"), "remote")?;
    let mut dst = Partition::open(&t.path().join("dst"), "device")?;

    let local = snapshot(&a)?;
    restore_library(&mut dst, local.as_slice())?;
    dst.db.execute("UPDATE marks SET note='edited'", [])?;
    b.db.execute("UPDATE marks SET note='remote'", [])?;
    let remote = snapshot(&b)?;
    let conflicts = restore_library(&mut dst, remote.as_slice())?;
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].remote_text, "remote");
    assert_eq!(Journal::open(&dst.db)?.pending_conflicts()?.len(), 1);
    assert_eq!(
        dst.db
            .query_row("SELECT count(*) FROM journal_conflicts", [], |r| r
                .get::<_, usize>(0))?,
        1
    );
    assert_eq!(
        dst.db
            .query_row("SELECT note FROM marks WHERE id='m'", [], |r| r
                .get::<_, String>(0))?,
        "edited"
    );
    Ok(())
}

#[test]
fn resolving_mark_applies_the_complete_selected_version() -> Result<()> {
    let t = tempfile::tempdir()?;
    let a = device(&t.path().join("a"), "same")?;
    let b = device(&t.path().join("b"), "same")?;
    a.db.execute("UPDATE marks SET color='yellow',style='underline'", [])?;
    b.db.execute("UPDATE marks SET color='red',style='outline'", [])?;
    let mut dst = Partition::open(&t.path().join("dst"), "device")?;
    restore_library(&mut dst, snapshot(&a)?.as_slice())?;
    let conflicts = restore_library(&mut dst, snapshot(&b)?.as_slice())?;
    Journal::open(&dst.db)?.resolve_mark(&conflicts[0].id, true)?;
    let selected =
        dst.db
            .query_row("SELECT note,color,style FROM marks WHERE id='m'", [], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
    assert_eq!(selected, ("same".into(), "red".into(), "outline".into()));
    assert_eq!(Journal::open(&dst.db)?.versions()?.len(), 1);
    assert!(Journal::open(&dst.db)?.pending_conflicts()?.is_empty());
    Ok(())
}

#[test]
fn personal_backup_round_trips_book_settings_without_account_or_device_tokens() -> Result<()> {
    let root = tempfile::tempdir()?;
    let src = Partition::open(&root.path().join("source"), "device")?;
    src.db.execute_batch(
        r#"INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
           VALUES('b','local','personal-book','Book','TXT',1);
           CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
           INSERT INTO client_settings VALUES
             ('memo:b','"first line\nsecond line"'),('hide:b','true'),
             ('account_token','"account-sentinel"'),('device_token_reader','"device-sentinel"');
           INSERT INTO preferences(target_kind,target_id,key,value_json,revision)
           VALUES('book','b','fontSize','19',3);"#,
    )?;
    let bytes = snapshot(&src)?;
    let archive = String::from_utf8_lossy(&bytes);
    for excluded in [
        "account_token",
        "device_token_reader",
        "account-sentinel",
        "device-sentinel",
    ] {
        assert!(
            !archive.contains(excluded),
            "unexpected setting in backup: {excluded}"
        );
    }

    let mut dst = Partition::open(&root.path().join("destination"), "device")?;
    let report = ps_sync_byos::restore_library_report(&mut dst, bytes.as_slice())?;
    assert!(report.conflicts.is_empty());
    assert!(report.failed_book_ids.is_empty());
    let settings = dst
        .db
        .prepare("SELECT key,value FROM client_settings ORDER BY key")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    assert_eq!(
        settings,
        [
            ("hide:b".to_owned(), "true".to_owned()),
            (
                "memo:b".to_owned(),
                r#""first line\nsecond line""#.to_owned()
            ),
        ]
    );
    assert!(dst.db.query_row(
        "SELECT value_json='19' AND revision=3 FROM preferences
         WHERE scope_key='device' AND target_kind='book' AND target_id='b' AND key='fontSize'",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    Ok(())
}

#[test]
fn oversized_deflated_member_rolls_back_staged_originals_and_library_changes() -> Result<()> {
    use flate2::{Compression, read::DeflateDecoder, write::DeflateEncoder};
    use std::io::Write;

    let root = tempfile::tempdir()?;
    let src = device(&root.path().join("source"), "incoming")?;
    let mut dst = device(&root.path().join("destination"), "keep me")?;
    dst.db.execute_batch(
        "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
         VALUES('existing','local','existing','Existing','TXT',1)",
    )?;
    let before = snapshot(&dst)?;

    // Exercise the expanded ZIP member at the crate boundary. Stage one valid
    // original, then declare an oversized second one without allocating it.
    let mut member = snapshot(&src)?;
    member.truncate(member.len() - 8); // Replace the PSV3 end-of-originals marker.
    let first_size = 256 * 1024_u64;
    member.extend_from_slice(&first_size.to_be_bytes());
    member.resize(member.len() + first_size as usize, b'x');
    member.extend_from_slice(&((512_u64 << 20) + 1).to_be_bytes());
    let header_end = member.len() as u64;
    member.extend_from_slice(b"must not be read");
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(&member)?;
    let compressed = encoder.finish()?;
    assert!(header_end > compressed.len() as u64 * ps_sync_byos::MAX_BACKUP_RATIO);

    let mut stream = DeflateDecoder::new(compressed.as_slice());
    assert!(restore_library(&mut dst, &mut stream).is_err());
    assert_eq!(
        stream.total_out(),
        header_end,
        "reject before reading the oversized payload"
    );
    assert!(
        std::fs::read_dir(dst.dir.join("originals"))?
            .next()
            .is_none()
    );
    assert_eq!(snapshot(&dst)?, before);
    assert_eq!(dst.books()?[0].title, "Existing");
    assert!(Journal::open(&dst.db)?.pending_conflicts()?.is_empty());
    Ok(())
}

#[test]
fn native_zip_wrapper_checks_size_and_ratio_before_passing_the_member_to_restore() {
    // The Tauri entry point is crate-private. Guard its wiring separately from
    // the runtime rollback test above: feeding a PK header to PSV3 always fails.
    let source: String = include_str!("../../../src/sync.rs")
        .split_whitespace()
        .collect();
    let (_, zip) = source
        .split_once("letmuttmp=tempfile::tempfile_in(&p.dir)?;")
        .unwrap();
    let (checks, _) = zip
        .split_once("ps_sync_byos::restore_library_report(")
        .unwrap();
    for guard in [
        "stream.take(MAX_BACKUP_INPUT+1)",
        "size<=MAX_BACKUP_INPUT",
        "expanded<=MAX_BACKUP_EXPANDED",
        "expanded<=compressed.saturating_mul(MAX_BACKUP_RATIO)",
    ] {
        assert!(checks.contains(guard), "missing ZIP budget guard: {guard}");
    }
}
