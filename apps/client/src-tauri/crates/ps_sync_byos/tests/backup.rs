use anyhow::Result;
use ps_db::Partition;
use ps_sync_byos::{
    Journal, Segment, import_notes, preview_library, restore_library, restore_reviewed,
};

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
    assert!(notes[1].2.contains("同步冲突副本"));
    assert!(notes[1].2.contains("划线与笔记"));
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
    assert_eq!(conflicts[0].book_title, "山海经");
    assert_eq!(conflicts[0].local_text, "备注：本机备注");
    assert_eq!(conflicts[0].remote_text, "备注：另一台设备的备注");
    Journal::open(&local.db)?.keep_both(&conflicts[0].id)?;
    let (note, label) = local.db.query_row(
        "SELECT note,origin_label FROM marks WHERE kind='note' AND anchor_state='detached'",
        [],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )?;
    for summary in [note, label] {
        assert!(summary.starts_with("同步冲突副本：《山海经》的阅读设置已更新"));
        assert!(summary.contains("另一台设备的备注"));
        assert!(!summary.contains(['{', '}']));
    }
    Ok(())
}

#[test]
fn notes_only_undo_syncs_only_the_copy_tombstone_and_can_reimport() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut a = Partition::open(&root.path().join("a"), "device")?;
    let mut b = Partition::open(&root.path().join("b"), "device")?;
    let file = root.path().join("book.txt");
    std::fs::write(&file, "Chapter 1\n灯火依旧\nChapter 2\n第二章")?;
    let book = ps_importer::import(&mut a, &file, ps_importer::Mode::Copy)?;
    let dest = ps_importer::import(&mut b, &file, ps_importer::Mode::Copy)?;
    let loc = serde_json::json!({"id":"source","bookId":book,"chapterIndex":0,"chapterKey":"ch-0",
        "paragraphIndex":1,"startUtf16":0,"endUtf16":2,"exact":"灯火"});
    a.db.execute(
        "INSERT INTO marks(id,book_id,kind,locator_json,quote,note,updated_at)
        VALUES('source',?,'highlight',?,'灯火','原笔记',1)",
        rusqlite::params![book, loc.to_string()],
    )?;
    let backup = snapshot(&a)?;
    let plan = preview_library(&b, backup.as_slice())?;
    assert_eq!(plan.notes.matched, 1);
    let undo = import_notes(&b, backup.as_slice(), &plan)?;
    let copy: String = b.db.query_row(
        "SELECT id FROM marks WHERE id=json_extract(locator_json,'$.id')
           AND json_extract(locator_json,'$.sourceMarkId')='source'
           AND json_extract(locator_json,'$.bookId')=? AND visibility='private_self'",
        [&dest],
        |r| r.get(0),
    )?;
    assert_ne!(copy, "source");
    let repeated = preview_library(&b, backup.as_slice())?;
    assert_eq!((repeated.notes.matched, repeated.notes.duplicates), (0, 1));
    let sender = Journal::open(&b.db)?;
    let original = Journal::open(&a.db)?;
    sender.capture_local()?;
    let first = Segment::new("copy", 1, 1, None, &sender.outgoing("a")?)?;
    original.replay(&first.path, &first.bytes)?;
    original.apply_cloud()?;
    assert_eq!(undo.undo(&b)?, 1);
    sender.capture_local()?;
    let next = Segment::new("copy", 1, 2, Some(&first.digest()), &sender.outgoing("a")?)?;
    original.replay(&next.path, &next.bytes)?;
    original.apply_cloud()?;
    for p in [&a, &b] {
        assert!(p.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM mark_tombstones WHERE id=?)
          AND NOT EXISTS(SELECT 1 FROM mark_tombstones WHERE id='source')
          AND NOT EXISTS(SELECT 1 FROM marks WHERE id=?)",
            rusqlite::params![copy, copy],
            |r| r.get::<_, bool>(0)
        )?);
    }
    assert!(a.db.query_row(
        "SELECT note='原笔记' FROM marks WHERE id='source'",
        [],
        |r| r.get::<_, bool>(0)
    )?);
    let again = preview_library(&b, backup.as_slice())?;
    let undo = import_notes(&b, backup.as_slice(), &again)?;
    assert_eq!(undo.count(), 1);
    b.db.execute(
        "UPDATE marks SET note='修改后' WHERE json_extract(locator_json,'$.sourceMarkId')='source'",
        [],
    )?;
    assert_eq!(undo.undo(&b)?, 0);
    assert_eq!(preview_library(&b, backup.as_slice())?.notes.matched, 0);
    Ok(())
}

#[test]
fn backup_successor_requires_a_choice_even_after_reopen_and_empty_sync() -> Result<()> {
    let root = tempfile::tempdir()?;
    let source = device(&root.path().join("a"), "原内容")?;
    let path = root.path().join("b");
    let mut local = Partition::open(&path, "device")?;
    restore_library(&mut local, snapshot(&source)?.as_slice())?;
    source.db.execute(
        "UPDATE marks SET note='备份中的新内容',revision=revision+1",
        [],
    )?;
    let bytes = snapshot(&source)?;
    let plan = preview_library(&local, bytes.as_slice())?;
    assert_eq!((plan.marks, plan.conflicts), (0, 1));
    assert!(Journal::open(&local.db)?.pending_conflicts()?.is_empty());
    let report = restore_reviewed(&mut local, bytes.as_slice(), &plan)?;
    assert_eq!(report.conflicts.len(), 1);
    assert_eq!(report.conflicts[0].local_text, "原内容");
    assert_eq!(report.conflicts[0].remote_text, "备份中的新内容");
    drop(local);
    let local = Partition::open(&path, "device")?;
    let journal = Journal::open(&local.db)?;
    journal.apply_cloud()?;
    assert!(
        local
            .db
            .query_row("SELECT note='原内容' FROM marks WHERE id='m'", [], |r| r
                .get::<_, bool>(0))?
    );
    assert_eq!(journal.pending_conflicts()?.len(), 1);
    journal.resolve_mark(&report.conflicts[0].id, true)?;
    assert!(local.db.query_row(
        "SELECT note='备份中的新内容' FROM marks WHERE id='m'",
        [],
        |r| r.get::<_, bool>(0)
    )?);
    Ok(())
}

#[test]
fn retired_backup_base_does_not_fork_an_unapplied_cloud_edit() -> Result<()> {
    let root = tempfile::tempdir()?;
    let source = device(&root.path().join("a"), "原笔记")?;
    let mut local = Partition::open(&root.path().join("b"), "device")?;
    let old = snapshot(&source)?;
    restore_library(&mut local, old.as_slice())?;
    source
        .db
        .execute("UPDATE marks SET note='新笔记',revision=revision+1", [])?;
    let sender = Journal::open(&source.db)?;
    sender.capture_local()?;
    let segment = Segment::new("sender", 1, 1, None, &sender.versions()?)?;
    Journal::open(&local.db)?.replay(&segment.path, &segment.bytes)?;
    let plan = preview_library(&local, old.as_slice())?;
    assert_eq!((plan.marks, plan.conflicts), (0, 0));
    restore_reviewed(&mut local, old.as_slice(), &plan)?;
    let journal = Journal::open(&local.db)?;
    assert_eq!(journal.queued()?, 0);
    assert_eq!(journal.versions()?.len(), 1);
    assert!(
        local
            .db
            .query_row("SELECT note='原笔记' FROM marks WHERE id='m'", [], |r| r
                .get::<_, bool>(0))?
    );
    journal.apply_cloud()?;
    assert!(
        local
            .db
            .query_row("SELECT note='新笔记' FROM marks WHERE id='m'", [], |r| r
                .get::<_, bool>(0))?
    );
    Ok(())
}

#[test]
fn backup_without_book_metadata_cannot_restore_settings_for_a_withdrawn_book() -> Result<()> {
    let root = tempfile::tempdir()?;
    let source = Partition::open(&root.path().join("a"), "device")?;
    source.db.execute_batch(
        "CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
         INSERT INTO client_settings VALUES('hide:blocked','true');",
    )?;
    let mut local = Partition::open(&root.path().join("b"), "device")?;
    local.db.execute_batch(
        "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at,status)
         VALUES('blocked','local','withdrawn','已下架','TXT',1,'taken_down');",
    )?;
    let bytes = snapshot(&source)?;
    let plan = preview_library(&local, bytes.as_slice())?;
    restore_reviewed(&mut local, bytes.as_slice(), &plan)?;
    let journal = Journal::open(&local.db)?;
    journal.apply_cloud()?;
    assert!(
        journal
            .outgoing("peer")?
            .iter()
            .all(|op| op.table != "book_settings")
    );
    assert!(!local.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM client_settings WHERE key='hide:blocked')",
        [],
        |r| r.get::<_, bool>(0)
    )?);
    Ok(())
}

#[test]
fn skipped_locator_and_identical_branch_never_enter_projection_or_lineage() -> Result<()> {
    let root = tempfile::tempdir()?;
    let source = device(&root.path().join("a"), "同一条笔记")?;
    source.db.execute(
        "INSERT INTO preferences(target_kind,target_id,key,value_json)
        VALUES('book','book','bookmark.locator:missing','{}')",
        [],
    )?;
    let bytes = snapshot(&source)?;
    let path = root.path().join("b");
    let mut local = device(&path, "同一条笔记")?;
    let plan = preview_library(&local, bytes.as_slice())?;
    assert_eq!((plan.marks, plan.conflicts), (0, 0));
    restore_reviewed(&mut local, bytes.as_slice(), &plan)?;
    assert_eq!(
        local
            .db
            .query_row("SELECT count(*) FROM journal_project", [], |r| r
                .get::<_, usize>(0))?,
        0
    );
    drop(local);
    let local = Partition::open(&path, "device")?;
    let journal = Journal::open(&local.db)?;
    journal.apply_cloud()?;
    assert_eq!(journal.versions()?.len(), 1);
    let outgoing = journal.outgoing("fresh")?;
    assert_eq!(outgoing.len(), 1);
    assert_eq!(outgoing[0].table, "marks");
    assert_eq!(
        local
            .db
            .query_row("SELECT count(*) FROM preferences", [], |r| r
                .get::<_, usize>(0))?,
        0
    );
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
    let (checks, _) = zip.split_once("ps_sync_byos::preview_library(").unwrap();
    for guard in [
        "stream.take(MAX_BACKUP_INPUT+1)",
        "size<=MAX_BACKUP_INPUT",
        "expanded<=MAX_BACKUP_EXPANDED",
        "expanded<=compressed.saturating_mul(MAX_BACKUP_RATIO)",
    ] {
        assert!(checks.contains(guard), "missing ZIP budget guard: {guard}");
    }
}
