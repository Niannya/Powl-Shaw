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
