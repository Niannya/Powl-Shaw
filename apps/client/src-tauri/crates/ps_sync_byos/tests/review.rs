use anyhow::Result;
use ps_db::Partition;
use ps_sync_byos::{Journal, import_notes, preview_library, restore_reviewed};
use rusqlite::params;
use serde_json::json;

fn archive(p: &Partition) -> Result<Vec<u8>> {
    let mut bytes = vec![];
    Journal::open(&p.db)?.export(&mut bytes, &[])?;
    Ok(bytes)
}
fn count(p: &Partition) -> Result<usize> {
    Ok(p.db.query_row("SELECT count(*) FROM marks", [], |r| r.get(0))?)
}

#[test]
fn trial_rolls_back_and_rechecks_before_applying_deletions() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = Partition::open(&root.path().join("a"), "device")?;
    let mut b = Partition::open(&root.path().join("b"), "device")?;
    a.db.execute(
        "INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note','first',1)",
        [],
    )?;
    let old = archive(&a)?;
    let trial = preview_library(&b, old.as_slice())?;
    assert_eq!(trial.marks, 1);
    assert_eq!(count(&b)?, 0);
    assert!(Journal::open(&b.db)?.versions()?.is_empty());
    restore_reviewed(&mut b, old.as_slice(), &trial)?;
    a.db.execute("DELETE FROM marks WHERE id='m'", [])?;
    let deletion = archive(&a)?;
    let trial = preview_library(&b, deletion.as_slice())?;
    assert_eq!(trial.removed, 1);
    assert_eq!(count(&b)?, 1);
    b.db.execute(
        "UPDATE marks SET note='edited during preview' WHERE id='m'",
        [],
    )?;
    assert!(restore_reviewed(&mut b, deletion.as_slice(), &trial).is_err());
    assert_eq!(count(&b)?, 1);
    assert!(preview_library(&b, &deletion[..deletion.len() - 1]).is_err());
    assert_eq!(count(&b)?, 1);
    let account = Partition::open(&root.path().join("account"), "acct:test")?;
    assert!(preview_library(&account, old.as_slice()).is_err());
    Ok(())
}

#[test]
fn notes_are_private_exact_idempotent_and_undo_keeps_subsequent_edits() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut a = Partition::open(&root.path().join("a"), "device")?;
    let mut b = Partition::open(&root.path().join("b"), "device")?;
    let file = root.path().join("book.txt");
    std::fs::write(&file, "Chapter 1\n🌙灯火灯火\nChapter 2\n第二章")?;
    let id = ps_importer::import(&mut a, &file, ps_importer::Mode::Copy)?;
    let local = ps_importer::import(&mut b, &file, ps_importer::Mode::Copy)?;
    b.navigate(&local, 1, 7)?;
    for (m, start, quote, note) in [
        ("a", 2, "灯火", "灯"),
        ("b", 4, "灯火", "火"),
        ("c", 4, "灯火", "火"),
        ("bad", 1, "灯火", "坏"),
    ] {
        let loc = json!({"id":m,"chapterIndex":0,"chapterKey":"ch-0","paragraphIndex":1,"startUtf16":start,"endUtf16":start+2,"exact":quote});
        a.db.execute("INSERT INTO marks(id,book_id,kind,locator_json,quote,note,visibility,updated_at) VALUES(?,?,'highlight',?,?,?,'public',1)",
            params![m,id,loc.to_string(),quote,note])?;
    }
    let mut bytes = Vec::new();
    Journal::open(&a.db)?.export(&mut bytes, &[&file])?;
    let plan = preview_library(&b, bytes.as_slice())?;
    assert_eq!(plan.originals, 1);
    assert_eq!(plan.notes.matched, 2, "{:?}", plan.notes);
    assert_eq!(plan.notes.duplicates, 1);
    assert_eq!(plan.notes.unmatched, 1);
    assert_eq!(count(&b)?, 0);
    let undo = import_notes(&b, bytes.as_slice(), &plan)?;
    assert_eq!(undo.count(), 2);
    assert_eq!(b.books()?[0].current_chapter_index, 1);
    assert_eq!(b.db.query_row("SELECT count(*) FROM marks WHERE visibility='private_self' AND json_extract(locator_json,'$.visibility')='private_self'",[],|r|r.get::<_,usize>(0))?,2);
    assert!(import_notes(&b, bytes.as_slice(), &plan).is_err());
    let repeated = preview_library(&b, bytes.as_slice())?;
    assert_eq!(repeated.notes.matched, 0);
    assert_eq!(count(&b)?, 2);
    let imported_a: String =
        b.db.query_row("SELECT id FROM marks WHERE note='灯'", [], |r| r.get(0))?;
    assert_ne!(imported_a, "a");
    b.db.execute("UPDATE marks SET note='edit' WHERE id=?", [&imported_a])?;
    assert_eq!(undo.undo(&b)?, 1);
    assert_eq!(undo.undo(&b)?, 0);
    assert_eq!(count(&b)?, 1);
    Ok(())
}

#[test]
fn notes_only_restore_validates_every_paragraph_and_keeps_one_note_per_selection() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut a = Partition::open(&root.path().join("a"), "device")?;
    let mut b = Partition::open(&root.path().join("b"), "device")?;
    let file = root.path().join("book.txt");
    std::fs::write(&file, "Chapter 1\n夜色𠮷山\n灯火灯火\nChapter 2\n海上")?;
    let id = ps_importer::import(&mut a, &file, ps_importer::Mode::Copy)?;
    ps_importer::import(&mut b, &file, ps_importer::Mode::Copy)?;
    for (name, end, quote) in [
        ("one", 2, "𠮷山\n灯火"),
        ("dup", 2, "𠮷山\n灯火"),
        ("bad-quote", 2, "𠮷山\n古道"),
        ("bad-offset", 3, "𠮷山\n灯火"),
    ] {
        let loc = json!({"chapterIndex":0,"chapterKey":"ch-0","paragraphIndex":1,"startUtf16":2,"endUtf16":5,
            "spans":[{"paragraphIndex":1,"startUtf16":2,"endUtf16":5},
                     {"paragraphIndex":2,"startUtf16":0,"endUtf16":end}]});
        a.db.execute("INSERT INTO marks(id,book_id,kind,locator_json,quote,note,updated_at) VALUES(?,?,'highlight',?,?,'夜路',1)",params![name,id,loc.to_string(),quote])?;
    }
    let bytes = archive(&a)?;
    let plan = preview_library(&b, bytes.as_slice())?;
    assert_eq!(plan.notes.matched, 1, "{:?}", plan.notes);
    assert_eq!(plan.notes.duplicates, 1);
    assert_eq!(plan.notes.unmatched, 2);
    let undo = import_notes(&b, bytes.as_slice(), &plan)?;
    assert_eq!(count(&b)?, 1);
    let restored = b.db.query_row(
        "SELECT quote,json_array_length(locator_json,'$.spans') FROM marks",
        [],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, usize>(1)?)),
    )?;
    assert_eq!(restored, ("𠮷山\n灯火".into(), 2));
    assert_eq!(undo.undo(&b)?, 1);
    assert_eq!(count(&b)?, 0);
    Ok(())
}
