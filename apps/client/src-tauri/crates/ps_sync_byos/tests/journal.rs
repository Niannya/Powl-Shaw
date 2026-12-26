use anyhow::Result;
use ps_sync_byos::*;
use rusqlite::Connection;
use serde_json::{Value, json};
fn op(key: &str, note: &str) -> Operation {
    Operation {
        operation_id: key.into(),
        vault_id: "v".into(),
        scope_key: "device".into(),
        table: "marks".into(),
        generation: 1,
        base_revision: 0,
        op: "put".into(),
        row: json!({"id":"m","note":note,"book_id":"book"}),
        writer: String::new(),
        parents: vec![],
    }
}
#[test]
fn replay_and_archive() -> Result<()> {
    let db = Connection::open_in_memory()?;
    let journal = Journal::open(&db)?;
    let a = Segment::new("one", 1, 1, None, &[op("a", "first")])?;
    let b = Segment::new("two", 1, 1, None, &[op("b", "second")])?;
    journal.replay(&a.path, &a.bytes)?;
    assert!(journal.replay(&a.path, &a.bytes)?.is_empty());
    let conflict = journal.replay(&b.path, &b.bytes)?;
    assert_eq!(serde_json::to_value(&conflict[0])?["remoteText"], "second");
    assert_eq!(journal.versions()?.len(), 2);
    assert!(journal.replay(&a.path, &b.bytes).is_err());
    let gap = Segment::new("two", 1, 3, None, &[op("x", "skipped")])?;
    assert!(journal.replay(&gap.path, &gap.bytes).is_err());
    let t = tempfile::tempdir()?;
    let original = t.path().join("file");
    std::fs::write(&original, b"book")?;
    let mut archive = Vec::new();
    journal.export(&mut archive, &[&original])?;
    let other = Connection::open_in_memory()?;
    let restored = Journal::open(&other)?;
    assert!(
        restored
            .restore(&archive[..archive.len() - 2], t.path())
            .is_err()
    );
    assert!(restored.versions()?.is_empty());
    restored.restore(archive.as_slice(), t.path())?;
    assert_eq!(restored.versions()?.len(), 2);
    let mut deletion = op("d", "");
    deletion.op = "delete".into();
    let del = Segment::new("three", 1, 1, None, &[deletion])?;
    journal.replay(&del.path, &del.bytes)?;
    journal.restore(archive.as_slice(), t.path())?;
    assert_eq!(journal.versions()?[0].op, "delete");
    Ok(())
}
#[test]
fn demo_never_resurrects() -> Result<()> {
    let db = Connection::open_in_memory()?;
    let journal = Journal::open(&db)?;
    let data: Value = serde_json::from_reader(flate2::read::GzDecoder::new(
        &include_bytes!("../../ps_migration/tests/v2.json.gz")[..],
    ))?;
    let mut book = op("1", "");
    book.table = "local_books".into();
    book.row = data["books"][2].clone();
    book.row["source_kind"] = json!("local");
    let seg = Segment::new("legacy", 1, 1, None, &[book.clone()])?;
    journal.replay(&seg.path, &seg.bytes)?;
    assert_eq!(
        db.query_row("SELECT count(*) FROM journal_blocked", [], |r| r
            .get::<_, usize>(0))?,
        1
    );
    book.operation_id = "2".into();
    book.row["chapters"] = json!([]);
    let bytes = serde_json::to_vec(&book)?;
    let mut archive = b"PSV3".to_vec();
    archive.extend((bytes.len() as u32).to_be_bytes());
    archive.extend(bytes);
    archive.extend([0; 12]);
    let t = tempfile::tempdir()?;
    journal.restore(archive.as_slice(), t.path())?;
    assert!(journal.versions()?.is_empty());
    assert_eq!(
        db.query_row("SELECT count(*) FROM journal_quarantine", [], |r| r
            .get::<_, usize>(0))?,
        1
    );
    Ok(())
}

#[test]
fn deleted_at_dominates_late_put_in_both_orders() -> Result<()> {
    let mut deletion = op("tombstone", "");
    deletion.row["deleted_at"] = json!(42);
    let mut stale = op("stale", "late");
    stale.generation = 100;
    for pair in [[stale.clone(), deletion.clone()], [deletion, stale]] {
        let db = Connection::open_in_memory()?;
        let j = Journal::open(&db)?;
        let seg = Segment::new("a", 1, 1, None, &pair)?;
        assert!(j.replay(&seg.path, &seg.bytes)?.is_empty());
        let ops = j.versions()?;
        assert_eq!(ops.len(), 1);
        assert_eq!(ops[0].row["deleted_at"], 42);
    }
    Ok(())
}

#[test]
fn repeated_edits_from_one_device_advance_without_conflict() -> Result<()> {
    let db = Connection::open_in_memory()?;
    let journal = Journal::open(&db)?;
    let first = journal
        .stamp(op("snapshot-one", "first"), "device-a")?
        .expect("first edit");
    let first_segment = Segment::new("device-a", 1, 1, None, std::slice::from_ref(&first))?;
    assert!(
        journal
            .replay(&first_segment.path, &first_segment.bytes)?
            .is_empty()
    );

    let second = journal
        .stamp(op("snapshot-two", "second"), "device-a")?
        .expect("second edit");
    assert_eq!(second.generation, 2);
    assert_eq!(second.parents, vec![sha256_operation(&first)]);
    let second_segment = Segment::new(
        "device-a",
        1,
        2,
        Some(&first_segment.digest()),
        std::slice::from_ref(&second),
    )?;
    assert!(
        journal
            .replay(&second_segment.path, &second_segment.bytes)?
            .is_empty()
    );
    assert!(
        journal
            .stamp(op("same-snapshot", "second"), "device-a")?
            .is_none()
    );
    assert_eq!(journal.versions()?.len(), 1);
    assert_eq!(journal.versions()?[0].row["note"], "second");
    Ok(())
}

#[test]
fn concurrent_writers_remain_a_real_conflict_after_local_chain() -> Result<()> {
    let db = Connection::open_in_memory()?;
    let journal = Journal::open(&db)?;
    let first = journal
        .stamp(op("base", "base"), "device-a")?
        .expect("base edit");
    let first_segment = Segment::new("device-a", 1, 1, None, std::slice::from_ref(&first))?;
    journal.replay(&first_segment.path, &first_segment.bytes)?;

    let mut a_edit = op("a-edit", "a");
    a_edit.writer = "device-a".into();
    a_edit.generation = 2;
    a_edit.parents = vec![sha256_operation(&first)];
    let a_segment = Segment::new(
        "device-a",
        1,
        2,
        Some(&first_segment.digest()),
        std::slice::from_ref(&a_edit),
    )?;
    journal.replay(&a_segment.path, &a_segment.bytes)?;

    let mut b_edit = op("b-edit", "b");
    b_edit.writer = "device-b".into();
    b_edit.generation = 2;
    b_edit.parents = vec![sha256_operation(&first)];
    let b_segment = Segment::new("device-b", 1, 1, None, std::slice::from_ref(&b_edit))?;
    let conflicts = journal.replay(&b_segment.path, &b_segment.bytes)?;
    assert_eq!(conflicts.len(), 1);
    assert_eq!(journal.versions()?.len(), 2);
    Ok(())
}

#[test]
fn same_writer_cannot_resurrect_a_mark_tombstone() -> Result<()> {
    let db = Connection::open_in_memory()?;
    let journal = Journal::open(&db)?;
    let mut first = op("first", "before");
    first.writer = "device-a".into();
    let mut deletion = op("deletion", "");
    deletion.writer = "device-a".into();
    deletion.generation = 2;
    deletion.row["deleted_at"] = json!(42);
    let mut late = op("late", "after");
    late.writer = "device-a".into();
    late.generation = 3;
    let mut previous: Option<String> = None;
    for (seq, operation) in [(1, first), (2, deletion), (3, late)] {
        let segment = Segment::new("device-a", 1, seq, previous.as_deref(), &[operation])?;
        journal.replay(&segment.path, &segment.bytes)?;
        previous = Some(segment.digest());
    }
    let versions = journal.versions()?;
    assert_eq!(versions.len(), 1);
    assert_eq!(versions[0].row["deleted_at"], 42);
    Ok(())
}

fn sha256_operation(op: &Operation) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(serde_json::to_vec(op).unwrap()))
}

fn capture_note(device: &ps_db::Partition, note: &str) -> Result<Operation> {
    device.db.execute(
        "INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note',?1,1)
         ON CONFLICT(id) DO UPDATE SET note=excluded.note,revision=revision+1,updated_at=updated_at+1",
        [note],
    )?;
    let journal = Journal::open(&device.db)?;
    journal.capture_local()?;
    let mut versions = journal.versions()?;
    assert_eq!(versions.len(), 1);
    Ok(versions.remove(0))
}

fn apply_segment(journal: &Journal<'_>, segment: &Segment) -> Result<()> {
    journal.replay(&segment.path, &segment.bytes)?;
    journal.apply_cloud()
}

#[derive(Clone, Copy)]
enum ResolutionChoice {
    Local,
    Cloud,
    Both,
}

fn branch(base: &Operation, id: &str, note: &str, writer: &str) -> Operation {
    let mut operation = base.clone();
    operation.operation_id = id.into();
    operation.generation = base.generation + 1;
    operation.row["note"] = json!(note);
    operation.row["revision"] = json!(2);
    operation.row["updated_at"] = json!(2);
    operation.writer = writer.into();
    operation.parents = vec![sha256_operation(base)];
    operation
}

fn resolve_three_branches(choice: ResolutionChoice) -> Result<()> {
    let root = tempfile::tempdir()?;
    let source = ps_db::Partition::open(&root.path().join("source"), "device")?;
    let base = capture_note(&source, "A")?;
    let receiver = ps_db::Partition::open(&root.path().join("receiver"), "device")?;
    let journal = Journal::open(&receiver.db)?;
    apply_segment(
        &journal,
        &Segment::new("base", 1, 1, None, std::slice::from_ref(&base))?,
    )?;
    let local_writer: String = receiver.db.query_row(
        "SELECT writer FROM journal_writer WHERE singleton=1",
        [],
        |row| row.get(0),
    )?;
    let local_branch = branch(&base, "branch-b", "B", &local_writer);
    let third_branch = branch(&base, "branch-d", "D", &local_writer);
    let cloud_branch = branch(&base, "branch-c", "C", "cloud-c");
    apply_segment(
        &journal,
        &Segment::new(
            "local-branches",
            1,
            1,
            None,
            &[local_branch.clone(), third_branch.clone()],
        )?,
    )?;
    apply_segment(
        &journal,
        &Segment::new(
            "cloud-branch",
            1,
            1,
            None,
            std::slice::from_ref(&cloud_branch),
        )?,
    )?;
    let conflict = journal
        .pending_conflicts()?
        .into_iter()
        .find(|item| item.id == cloud_branch.operation_id)
        .expect("cloud branch conflict");
    match choice {
        ResolutionChoice::Local => journal.resolve_mark(&conflict.id, false)?,
        ResolutionChoice::Cloud => journal.resolve_mark(&conflict.id, true)?,
        ResolutionChoice::Both => journal.keep_both(&conflict.id)?,
    }

    let expected_note = match choice {
        ResolutionChoice::Cloud => "C",
        ResolutionChoice::Local | ResolutionChoice::Both => "B",
    };
    assert!(receiver.db.query_row(
        "SELECT note=?1 FROM marks WHERE id='m'",
        [expected_note],
        |row| row.get::<_, bool>(0),
    )?);
    let mut expected_parents = [
        sha256_operation(&local_branch),
        sha256_operation(&cloud_branch),
    ];
    expected_parents.sort_unstable();
    let live = journal.versions()?;
    let resolution = live
        .iter()
        .find(|operation| operation.parents == expected_parents)
        .expect("resolution with only selected parents");
    assert_eq!(resolution.row["note"], expected_note);
    assert!(
        live.iter()
            .any(|operation| operation.operation_id == third_branch.operation_id)
    );
    assert!(
        journal
            .pending_conflicts()?
            .iter()
            .any(|item| item.remote_text == "D")
    );
    let resolution_tombstones: i64 = receiver.db.query_row(
        "SELECT count(*) FROM journal_ops
         WHERE live=1
           AND (json_extract(data,'$.op')='delete'
                OR json_extract(data,'$.row.deleted_at') IS NOT NULL)
           AND json_extract(data,'$.writer') LIKE 'resolution-%'",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(resolution_tombstones, 0);
    let orphaned_mark_tombstones: i64 = receiver.db.query_row(
        "SELECT count(*) FROM mark_tombstones
         WHERE id LIKE 'conflict_%' OR id LIKE 'resolution-%'",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(orphaned_mark_tombstones, 0);

    // A normal edit has the same writer as D and a higher generation.
    // Only the chosen resolution is its parent, even after reverse replay.
    receiver.db.execute(
        "UPDATE marks SET note='E',revision=revision+1 WHERE id='m'",
        [],
    )?;
    journal.capture_local()?;
    let live = journal.versions()?;
    let edit = live.iter().find(|v| v.row["note"] == "E").unwrap();
    assert_eq!(edit.writer, third_branch.writer);
    assert!(edit.generation > third_branch.generation);
    assert_eq!(edit.parents, [sha256_operation(resolution)]);
    assert!(
        live.iter()
            .any(|v| v.operation_id == third_branch.operation_id)
    );
    assert_eq!(journal.pending_conflicts()?.len(), 1);
    let mut lineage = journal.outgoing("new-device")?;
    for order in ["forward", "reverse"] {
        let db = Connection::open_in_memory()?;
        let peer = Journal::open(&db)?;
        let segment = Segment::new(order, 1, 1, None, &lineage)?;
        peer.replay(&segment.path, &segment.bytes)?;
        let mut tips = peer
            .versions()?
            .into_iter()
            .filter(|v| v.row["id"] == "m")
            .map(|v| v.row["note"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        tips.sort();
        assert_eq!(tips, ["D", "E"]);
        assert_eq!(peer.pending_conflicts()?.len(), 1);
        lineage.reverse();
    }
    Ok(())
}

fn capture_progress(device: &ps_db::Partition, locator: &str) -> Result<Vec<Operation>> {
    device.db.execute(
        "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
         VALUES('book','local','book','清晨阅读','TXT',1)",
        [],
    )?;
    device.db.execute(
        "INSERT INTO reading_progress(book_id,current_locator,updated_at)
         VALUES('book',?,1)",
        [locator],
    )?;
    let journal = Journal::open(&device.db)?;
    journal.capture_local()?;
    journal.versions()
}

#[test]
fn keep_both_non_mark_summary_has_no_raw_json_or_sql_names() -> Result<()> {
    let root = tempfile::tempdir()?;
    let local = ps_db::Partition::open(&root.path().join("local"), "device")?;
    let remote = ps_db::Partition::open(&root.path().join("remote"), "device")?;
    capture_progress(&local, r#"{"chapterIndex":1,"paragraphIndex":2}"#)?;
    let remote_versions = capture_progress(
        &remote,
        r#"{"chapterIndex":2,"paragraphIndex":4,"chapterKey":"internal-key"}"#,
    )?;
    let journal = Journal::open(&local.db)?;
    let remote_segment = Segment::new("remote", 1, 1, None, &remote_versions)?;
    let conflicts = journal.replay(&remote_segment.path, &remote_segment.bytes)?;
    journal.apply_cloud()?;
    let progress_id = remote_versions
        .iter()
        .find(|operation| operation.table == "reading_progress")
        .map(|operation| operation.operation_id.clone())
        .expect("remote progress operation");
    let item = conflicts
        .iter()
        .find(|conflict| conflict.id == progress_id)
        .unwrap();
    assert_eq!(item.book_title, "清晨阅读");
    assert!(item.local_text.contains("第2章，第3段"));
    assert!(item.remote_text.contains("第3章，第5段"));
    assert!(!item.remote_text.contains("internal-key"));
    journal.keep_both(&progress_id)?;

    let summary: String = local.db.query_row(
        "SELECT note FROM marks WHERE id LIKE 'conflict_%' AND anchor_state='detached'",
        [],
        |row| row.get(0),
    )?;
    assert!(summary.contains("同步冲突副本"));
    assert!(summary.contains("清晨阅读"));
    assert!(summary.contains("第3章，第5段"));
    for forbidden in [
        "internal-key",
        "{",
        "}",
        "local_books",
        "reading_progress",
        "chapter_completions",
        "SELECT",
        "INSERT",
        "UPDATE",
        "DELETE",
    ] {
        assert!(!summary.contains(forbidden), "summary contains {forbidden}");
    }
    Ok(())
}

#[test]
fn keep_local_materializes_displayed_branch_of_retired_base() -> Result<()> {
    resolve_three_branches(ResolutionChoice::Local)
}

#[test]
fn three_branch_keep_local_keeps_unselected_branch_live_and_reviewable() -> Result<()> {
    resolve_three_branches(ResolutionChoice::Local)
}

#[test]
fn three_branch_keep_cloud_keeps_unselected_branch_live_and_reviewable() -> Result<()> {
    resolve_three_branches(ResolutionChoice::Cloud)
}

#[test]
fn three_branch_keep_both_keeps_unselected_branch_live_and_reviewable() -> Result<()> {
    resolve_three_branches(ResolutionChoice::Both)
}

#[test]
fn unequal_offline_branches_keep_both_tips_in_either_replay_order() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = ps_db::Partition::open(&root.path().join("a"), "device")?;
    let b = ps_db::Partition::open(&root.path().join("b"), "device")?;
    let base = capture_note(&a, "shared")?;
    let seed = Segment::new("a", 1, 1, None, std::slice::from_ref(&base))?;
    apply_segment(&Journal::open(&b.db)?, &seed)?;

    // Capture each offline edit separately before either device sees the other branch.
    let middle = capture_note(&a, "a2")?;
    let tip = capture_note(&a, "a3")?;
    let fork = capture_note(&b, "b2")?;
    assert_eq!(
        (
            base.generation,
            middle.generation,
            tip.generation,
            fork.generation
        ),
        (1, 2, 3, 2)
    );
    assert_eq!(middle.parents, [sha256_operation(&base)]);
    assert_eq!(fork.parents, middle.parents);
    assert_eq!(tip.parents, [sha256_operation(&middle)]);
    assert_ne!(tip.writer, fork.writer);
    let a_edits = Segment::new("a", 1, 2, Some(&seed.digest()), &[middle, tip.clone()])?;
    let b_edit = Segment::new("b", 1, 1, None, std::slice::from_ref(&fork))?;

    for (name, first, second) in [("ab", &a_edits, &b_edit), ("ba", &b_edit, &a_edits)] {
        let receiver = ps_db::Partition::open(&root.path().join(name), "device")?;
        let journal = Journal::open(&receiver.db)?;
        apply_segment(&journal, &seed)?;
        apply_segment(&journal, first)?;
        assert!(journal.pending_conflicts()?.is_empty());
        apply_segment(&journal, second)?;
        let live = journal.versions()?;
        assert_eq!(live.len(), 2);
        for expected in [&tip, &fork] {
            assert!(
                live.iter()
                    .any(|v| v.operation_id == expected.operation_id && v.row == expected.row)
            );
        }
        let conflicts = journal.pending_conflicts()?;
        assert_eq!(conflicts.len(), 1);
        let mut notes = [
            conflicts[0].local_text.as_str(),
            conflicts[0].remote_text.as_str(),
        ];
        notes.sort_unstable();
        assert_eq!(notes, ["a3", "b2"]);
    }
    Ok(())
}

#[test]
fn keep_local_publishes_the_edit_made_after_the_conflict_with_both_parents() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = ps_db::Partition::open(&root.path().join("a"), "device")?;
    let b = ps_db::Partition::open(&root.path().join("b"), "device")?;
    let left = capture_note(&a, "old local")?;
    let right = capture_note(&b, "remote")?;
    let local = Journal::open(&a.db)?;
    let peer = Journal::open(&b.db)?;
    let first = Segment::new("a", 1, 1, None, std::slice::from_ref(&left))?;
    apply_segment(&peer, &first)?;
    apply_segment(
        &local,
        &Segment::new("b", 1, 1, None, std::slice::from_ref(&right))?,
    )?;
    let conflicts = local.pending_conflicts()?;
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].id, right.operation_id);
    assert_eq!(peer.pending_conflicts()?.len(), 1);

    // No capture between the user's edit and the decision on the already-open conflict.
    a.db.execute(
        "UPDATE marks SET note='fresh',color='blue',revision=2,updated_at=2 WHERE id='m'",
        [],
    )?;
    assert!(local.resolve_mark(&conflicts[0].id, false).is_err());
    let refreshed = local.pending_conflicts()?.remove(0);
    assert_eq!(refreshed.local_text, "fresh");
    let fresh = local
        .versions()?
        .into_iter()
        .find(|v| v.row["note"] == "fresh")
        .unwrap();
    assert_eq!(fresh.parents, [sha256_operation(&left)]);
    local.resolve_mark(&refreshed.id, false)?;
    let mut parents = [sha256_operation(&fresh), sha256_operation(&right)];
    parents.sort_unstable();
    let outgoing = local.outgoing("peer")?;
    let resolution = outgoing
        .iter()
        .find(|v| v.parents == parents)
        .expect("queued resolution");
    assert_eq!(resolution.generation, 3);
    assert_eq!(resolution.row["note"], "fresh");
    assert_eq!(resolution.row["color"], "blue");
    let decision = Segment::new(
        "a",
        1,
        2,
        Some(&first.digest()),
        &[fresh, resolution.clone()],
    )?;
    apply_segment(&peer, &decision)?;
    for (device, journal) in [(&a, &local), (&b, &peer)] {
        assert!(device.db.query_row(
            "SELECT note='fresh' AND color='blue' AND revision=2 FROM marks WHERE id='m'",
            [],
            |r| r.get::<_, bool>(0),
        )?);
        journal.capture_local()?;
        assert!(journal.pending_conflicts()?.is_empty());
        let live = journal.versions()?;
        assert_eq!(live.len(), 1);
        assert_eq!(live[0].operation_id, resolution.operation_id);
    }
    Ok(())
}

#[test]
fn sole_remote_successor_replaces_the_local_mark_without_echoing_the_old_row() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = ps_db::Partition::open(&root.path().join("a"), "device")?;
    let b = ps_db::Partition::open(&root.path().join("b"), "device")?;
    let original = capture_note(&a, "original")?;
    let seed = Segment::new("a", 1, 1, None, std::slice::from_ref(&original))?;
    apply_segment(&Journal::open(&b.db)?, &seed)?;
    let successor = capture_note(&b, "updated")?;
    assert_eq!(successor.parents, [sha256_operation(&original)]);
    let update = Segment::new("b", 1, 1, None, std::slice::from_ref(&successor))?;
    let local = Journal::open(&a.db)?;
    apply_segment(&local, &update)?;
    assert!(a.db.query_row(
        "SELECT note='updated' AND revision=2 FROM marks WHERE id='m'",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    local.capture_local()?;
    assert!(local.pending_conflicts()?.is_empty());
    let live = local.versions()?;
    assert_eq!(live.len(), 1);
    assert_eq!(live[0].operation_id, successor.operation_id);
    Ok(())
}

#[test]
fn bookmark_and_progress_tombstones_survive_late_puts_and_recapture() -> Result<()> {
    let root = tempfile::tempdir()?;
    let source = ps_db::Partition::open(&root.path().join("source"), "device")?;
    source.db.execute_batch(
        "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
         VALUES('b','local','book','Book','TXT',1);
         INSERT INTO bookmarks VALUES('m','b',0,'ch','Chapter','excerpt',1);
         INSERT INTO reading_progress(book_id,current_locator,updated_at) VALUES('b','{}',1);
         INSERT INTO chapter_completions VALUES('b',1,'ch',1);",
    )?;
    let journal = Journal::open(&source.db)?;
    journal.capture_local()?;
    let initial = journal.versions()?;
    let puts = Segment::new("original", 1, 1, None, &initial)?;
    source
        .db
        .execute("DELETE FROM bookmarks WHERE id='m'", [])?;
    source.clear_progress("b")?;
    journal.capture_local()?;
    let current = journal.versions()?;
    for table in ["bookmarks", "reading_progress", "chapter_completions"] {
        let old = initial.iter().find(|v| v.table == table).unwrap();
        let deleted = current.iter().find(|v| v.table == table).unwrap();
        assert_eq!(deleted.op, "delete");
        assert_eq!(deleted.parents, [sha256_operation(old)]);
    }
    // A separate stream can deliver the original puts for the first time after deletion.
    let deletes = Segment::new("deletions", 1, 1, None, &current)?;
    for (name, first, second) in [("existing", &puts, &deletes), ("late", &deletes, &puts)] {
        let device = ps_db::Partition::open(&root.path().join(name), "device")?;
        let receiver = Journal::open(&device.db)?;
        apply_segment(&receiver, first)?;
        if name == "existing" {
            assert_eq!(device.progress("b")?.completed_chapter_keys, ["ch"]);
            assert_eq!(
                device
                    .db
                    .query_row("SELECT count(*) FROM bookmarks", [], |r| r.get::<_, i64>(0))?,
                1
            );
        }
        apply_segment(&receiver, second)?;
        apply_segment(&receiver, &puts)?;
        assert!(receiver.pending_conflicts()?.is_empty());
        assert!(device.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM local_books WHERE id='b')
                AND NOT EXISTS(SELECT 1 FROM bookmarks)
                AND NOT EXISTS(SELECT 1 FROM reading_progress)
                AND NOT EXISTS(SELECT 1 FROM chapter_completions)",
            [],
            |r| r.get::<_, bool>(0),
        )?);
        receiver.capture_local()?;
        let live = receiver.versions()?;
        assert_eq!(live.len(), current.len());
        for tombstone in current.iter().filter(|v| v.op == "delete") {
            assert!(
                live.iter()
                    .any(|v| v.operation_id == tombstone.operation_id)
            );
        }
    }
    Ok(())
}

#[test]
fn keep_remote_rechecks_both_uncaptured_and_already_captured_edits() -> Result<()> {
    for captured in [false, true] {
        let root = tempfile::tempdir()?;
        let path = root.path().join("a");
        let a = ps_db::Partition::open(&path, "device")?;
        let b = ps_db::Partition::open(&root.path().join("b"), "device")?;
        capture_note(&a, "原笔记")?;
        let remote = capture_note(&b, "另一台设备")?;
        let journal = Journal::open(&a.db)?;
        apply_segment(&journal, &Segment::new("b", 1, 1, None, &[remote])?)?;
        let seen = journal.pending_conflicts()?.remove(0);
        {
            let second = ps_db::Partition::open(&path, "device")?;
            second.db.execute(
                "UPDATE marks SET note='新笔记',color='red' WHERE id='m'",
                [],
            )?;
            if captured {
                Journal::open(&second.db)?.capture_local()?;
            }
        }
        assert!(journal.resolve_mark(&seen.id, true).is_err());
        let refreshed = journal.pending_conflicts()?.remove(0);
        assert_ne!(refreshed.id, seen.id);
        assert_eq!(refreshed.local_text, "新笔记");
        assert_eq!(refreshed.remote_text, "另一台设备");
        assert!(journal.resolve_mark(&seen.id, true).is_err());
        assert!(a.db.query_row(
            "SELECT note='新笔记' AND color='red' FROM marks WHERE id='m'",
            [],
            |r| r.get::<_, bool>(0)
        )?);
        let edited = journal
            .versions()?
            .into_iter()
            .find(|v| v.row["note"] == "新笔记")
            .unwrap();
        journal.resolve_mark(&refreshed.id, true)?;
        let resolved = journal.versions()?.remove(0);
        assert!(resolved.parents.contains(&sha256_operation(&edited)));
        assert_eq!(resolved.row["note"], "另一台设备");
        assert!(journal.pending_conflicts()?.is_empty());
    }
    Ok(())
}

#[test]
fn upgrade_resolution_installs_projection_but_leaves_initial_capture_pending() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = ps_db::Partition::open(&root.path().join("a"), "device")?;
    let b = ps_db::Partition::open(&root.path().join("b"), "device")?;
    let receiver = ps_db::Partition::open(&root.path().join("receiver"), "device")?;
    let local = capture_note(&a, "本机")?;
    let remote = capture_note(&b, "云端")?;
    // Simulate an old journal without change tracking, with sync switched off.
    receiver.db.execute_batch(
        "INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note','本机',1),('uncaptured','note','待同步',2);"
    )?;
    let j = Journal::open(&receiver.db)?;
    let segment = Segment::new("legacy", 1, 1, None, &[local, remote])?;
    let item = j.replay(&segment.path, &segment.bytes)?.remove(0);
    assert!(!receiver.db.table_exists(None, "journal_project")?);
    j.resolve_mark(&item.id, true)?;
    assert!(j.pending_conflicts()?.is_empty());
    assert!(
        receiver
            .db
            .query_row("SELECT note='云端' FROM marks WHERE id='m'", [], |r| r
                .get::<_, bool>(
                0
            ))?
    );
    assert!(receiver.db.table_exists(None, "journal_project")?);
    assert!(!j.versions()?.iter().any(|op| op.row["id"] == "uncaptured"));
    let reopened = Journal::open(&receiver.db)?;
    reopened.capture_local()?;
    assert!(
        reopened
            .outgoing("cloud")?
            .iter()
            .any(|op| op.row["id"] == "uncaptured")
    );
    assert!(reopened.pending_conflicts()?.is_empty());
    Ok(())
}

#[test]
fn incremental_settings_track_only_book_keys_including_moves_and_deletes() -> Result<()> {
    let root = tempfile::tempdir()?;
    let p = ps_db::Partition::open(root.path(), "device")?;
    let journal = Journal::open(&p.db)?;
    p.db.execute_batch(
        "CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
         INSERT INTO client_settings VALUES('memo:a',json_quote('笔记')),('hide:b','false'),('other','invalid');"
    )?;
    journal.capture_local()?;
    p.db.execute_batch(
        "UPDATE client_settings SET key='memo:c' WHERE key='memo:a';
         UPDATE client_settings SET value='true' WHERE key='hide:b';
         INSERT INTO client_settings VALUES('hide:','invalid'),('other:d','invalid');
         UPDATE client_settings SET value='unrelated' WHERE key='other';",
    )?;
    assert_eq!(
        p.db.query_row("SELECT count(*) FROM journal_changes", [], |r| r
            .get::<_, usize>(0))?,
        3
    );
    journal.capture_local()?;
    let live = journal.versions()?;
    assert_eq!(live.len(), 3);
    assert!(live.iter().all(|v| v.table == "book_settings"));
    assert!(
        live.iter()
            .any(|v| v.row["book_id"] == "a" && v.op == "delete")
    );
    assert!(
        live.iter()
            .any(|v| v.row["book_id"] == "b" && v.row["value"] == true)
    );
    assert!(
        live.iter()
            .any(|v| v.row["book_id"] == "c" && v.row["value"] == "笔记")
    );
    p.db.execute("DELETE FROM client_settings WHERE key='hide:b'", [])?;
    journal.capture_local()?;
    assert!(
        journal
            .versions()?
            .iter()
            .any(|v| v.row["book_id"] == "b" && v.op == "delete")
    );
    Ok(())
}

#[test]
fn bookmark_conflict_reports_position_and_deletion_without_keys() -> Result<()> {
    let db = Connection::open_in_memory()?;
    let journal = Journal::open(&db)?;
    let mut mark = op("local", "");
    mark.table = "bookmarks".into();
    mark.row = json!({"id":"private-id","book_id":"internal-book","chapter_index":3,"chapter_key":"hidden"});
    let mut deletion = mark.clone();
    deletion.operation_id = "removed".into();
    deletion.op = "delete".into();
    deletion.row = json!({"id":"private-id"});
    let segment = Segment::new("bookmarks", 1, 1, None, &[mark, deletion])?;
    let item = journal.replay(&segment.path, &segment.bytes)?.remove(0);
    assert_eq!(item.local_text, "书签：第4章");
    assert_eq!(item.remote_text, "书签已删除");
    assert!(item.book_title.is_empty());
    Ok(())
}

#[test]
fn a_second_connection_can_edit_while_a_segment_is_in_flight() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = ps_db::Partition::open(&root.path().join("a"), "device")?;
    let b = ps_db::Partition::open(&root.path().join("b"), "device")?;
    let local = Journal::open(&a.db)?;
    let seed = Segment::new("a", 1, 1, None, &[capture_note(&a, "seed")?])?;
    apply_segment(&Journal::open(&b.db)?, &seed)?;
    let remote = Segment::new("b", 1, 1, None, &[capture_note(&b, "elsewhere")?])?;
    local.capture_local()?;
    local.replay(&remote.path, &remote.bytes)?;
    {
        let other = ps_db::Partition::open(&root.path().join("a"), "device")?;
        other.db.execute(
            "UPDATE marks SET note='here',revision=revision+1 WHERE id='m'",
            [],
        )?;
        let tx = other.db.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO marks(id,kind,note,updated_at) VALUES('discard','note','rolled back',1)",
            [],
        )?;
        tx.rollback()?;
    }
    local.apply_cloud()?;
    let pending = local.pending_conflicts()?;
    assert_eq!(pending.len(), 1);
    local.keep_both(&pending[0].id)?;
    let notes = || {
        a.db.prepare("SELECT note FROM marks ORDER BY note")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()
    };
    assert_eq!(notes()?, ["elsewhere", "here"]);
    for _ in 0..2 {
        local.capture_local()?;
        local.apply_cloud()?;
    }
    assert_eq!(notes()?, ["elsewhere", "here"]);
    assert!(local.pending_conflicts()?.is_empty());
    Ok(())
}
