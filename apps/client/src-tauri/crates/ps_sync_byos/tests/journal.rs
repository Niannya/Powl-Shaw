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
