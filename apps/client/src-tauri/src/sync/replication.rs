use super::*;
use ps_db::Partition;
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
};

#[derive(Default)]
struct Drive {
    entries: RefCell<BTreeMap<String, Vec<u8>>>,
    lose_ack: Cell<bool>,
    gets: Cell<usize>,
}
impl Cloud for Drive {
    fn list(&self, prefix: &str) -> Result<Vec<String>> {
        // Return a deliberately unstable order, including repeated keys.
        let mut paths = self
            .entries
            .borrow()
            .keys()
            .filter(|s| s.starts_with(prefix))
            .cloned()
            .rev()
            .collect::<Vec<_>>();
        if let Some(k) = paths.first() {
            paths.push(k.clone());
        }
        Ok(paths)
    }
    fn get(&self, key: &str) -> Result<Vec<u8>> {
        self.gets.set(self.gets.get() + 1);
        Ok(self.entries.borrow()[key].clone())
    }
    fn put_new(&self, key: &str, bytes: &[u8]) -> Result<()> {
        let mut map = self.entries.borrow_mut();
        let slot = map.entry(key.into()).or_insert_with(|| bytes.to_vec());
        assert_eq!(slot, bytes, "retry must use identical immutable bytes");
        if self.lose_ack.replace(false) {
            anyhow::bail!("connection dropped after PUT")
        }
        Ok(())
    }
}

fn edit(p: &Partition, note: &str) -> Result<()> {
    p.db.execute("INSERT INTO marks(id,kind,note,updated_at,locator_json) VALUES('m','note',?,1,'{\"id\":\"m\"}') ON CONFLICT(id) DO UPDATE SET note=excluded.note,updated_at=updated_at+1,revision=revision+1",[note])?;
    Ok(())
}
fn notes(p: &Partition) -> Result<Vec<String>> {
    Ok(p.db
        .prepare("SELECT note FROM marks ORDER BY note")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

fn sync(p: &Partition, stream: &str, drive: &Drive) -> Result<()> {
    prepare(p)?;
    transfer_metadata(p, drive, stream, "local-test")?;
    let conflicts = Journal::open(&p.db)?.pending_conflicts()?;
    assert!(conflicts.is_empty(), "{conflicts:?}");
    Ok(())
}

#[test]
fn repeated_edits_loss_of_acknowledgement_and_deletion() -> Result<()> {
    let root = tempfile::tempdir()?;
    let drive = Drive::default();
    let a = Partition::open(&root.path().join("a"), "device")?;
    let b = Partition::open(&root.path().join("b"), "device")?;
    edit(&a, "first")?;
    drive.lose_ack.set(true);
    assert!(sync(&a, "a", &drive).is_err());
    drop(a);
    let a = Partition::open(&root.path().join("a"), "device")?;
    edit(&a, "second")?;
    sync(&a, "a", &drive)?;
    sync(&b, "b", &drive)?;
    assert_eq!(notes(&b)?, ["second"]);
    edit(&b, "third")?;
    sync(&b, "b", &drive)?;
    sync(&a, "a", &drive)?;
    assert_eq!(notes(&a)?, ["third"]);
    let before = drive.gets.get();
    for _ in 0..2 {
        sync(&a, "a", &drive)?;
        sync(&b, "b", &drive)?;
    }
    assert_eq!(drive.gets.get(), before);
    a.db.execute("DELETE FROM marks WHERE id='m'", [])?;
    sync(&a, "a", &drive)?;
    sync(&b, "b", &drive)?;
    assert!(notes(&b)?.is_empty());
    Ok(())
}

#[test]
fn linked_original_survives_progress_changes_and_remote_removal() -> Result<()> {
    let root = tempfile::tempdir()?;
    let dir = root.path().join("my-private-folder");
    std::fs::create_dir(&dir)?;
    let path = dir.join("Story.txt");
    std::fs::write(&path, b"Chapter 1\nMorning sun\nChapter 2\nLow tide\n")?;
    let drive = Drive::default();
    let mut a = Partition::open(&root.path().join("a"), "device")?;
    let mut b = Partition::open(&root.path().join("b"), "device")?;
    let id = ps_importer::import(&mut a, &path, ps_importer::Mode::Link)?;
    a.navigate(&id, 0, 1)?;
    a.save_group("grp", "new", 1)?;
    a.membership("grp", &id, true)?;
    sync(&a, "a", &drive)?;
    sync(&b, "b", &drive)?;
    assert_eq!(b.books()?[0].current_chapter_index, 0);
    assert!(!b.books()?[0].offline_ready);
    assert_eq!(b.groups()?[0].book_count, 1);
    a.navigate(&id, 1, 3)?;
    sync(&a, "a", &drive)?;
    sync(&b, "b", &drive)?;
    assert_eq!(b.books()?[0].current_chapter_index, 1);
    ps_importer::import(&mut b, &path, ps_importer::Mode::Link)?;
    b.navigate(&id, 0, 4)?;
    sync(&b, "b", &drive)?;
    sync(&a, "a", &drive)?;
    assert_eq!(a.progress(&id)?.current_locator.unwrap()["offset"], 4);
    assert_eq!(
        a.progress(&id)?.furthest_locator.unwrap()["chapterIndex"],
        1
    );
    assert!(a.books()?[0].offline_ready);
    assert_eq!(a.search(None, "morning")?.len(), 1);
    assert!(
        drive
            .entries
            .borrow()
            .values()
            .all(|v| !String::from_utf8_lossy(v).contains("my-private-folder"))
    );
    a.delete_book(&id)?;
    sync(&a, "a", &drive)?;
    sync(&b, "b", &drive)?;
    assert!(b.books()?.is_empty());
    assert!(b.search(None, "morning")?.is_empty());
    assert!(path.is_file());
    let c = Partition::open(&root.path().join("c"), "device")?;
    sync(&c, "c", &drive)?;
    sync(&a, "a", &drive)?;
    sync(&b, "b", &drive)?;
    for p in [&a, &b, &c] {
        assert!(p.books()?.is_empty());
        assert_eq!(p.groups()?[0].book_count, 0);
        assert!(p.search(Some(&id), "mo")?.is_empty());
    }
    assert!(ps_importer::import_background(&mut a, &path, ps_importer::Mode::Link)?.is_none());
    assert!(a.books()?.is_empty());
    assert_eq!(
        ps_importer::import(&mut b, &path, ps_importer::Mode::Link)?,
        id
    );
    sync(&b, "b", &drive)?;
    sync(&a, "a", &drive)?;
    sync(&c, "c", &drive)?;
    assert_eq!(a.books()?.len(), 1);
    assert_eq!(c.books()?.len(), 1);
    assert!(b.books()?[0].offline_ready);
    assert!(path.is_file());
    Ok(())
}

#[test]
#[ignore = "large library benchmark, run with --release --ignored --nocapture"]
fn fifteen_thousand_notes_round_trip() -> Result<()> {
    use std::time::Instant;
    let dir = tempfile::tempdir()?;
    let cloud = Drive::default();
    let a = Partition::open(&dir.path().join("a"), "device")?;
    let b = Partition::open(&dir.path().join("b"), "device")?;
    let tx = a.db.unchecked_transaction()?;
    for i in 0..15_000 {
        tx.prepare_cached("INSERT INTO marks(id,kind,note,updated_at) VALUES(?,'note',?,1)")?
            .execute(rusqlite::params![
                i.to_string(),
                format!("读书会笔记 第{i}条")
            ])?;
    }
    tx.commit()?;
    let started = Instant::now();
    sync(&a, "a", &cloud)?;
    let first = started.elapsed();
    let t = Instant::now();
    sync(&b, "b", &cloud)?;
    let second = t.elapsed();
    let n = cloud.entries.borrow().len();
    assert_eq!(notes(&a)?, notes(&b)?);
    assert_eq!(notes(&a)?.len(), 15_000);
    let before = cloud.gets.get();
    let idle = Instant::now();
    sync(&b, "b", &cloud)?;
    let noop = idle.elapsed();
    assert_eq!(cloud.gets.get(), before);
    b.db.execute("UPDATE marks SET note='改写' WHERE id='14700'", [])?;
    b.db.execute("DELETE FROM marks WHERE id='14999'", [])?;
    let t = Instant::now();
    sync(&b, "b", &cloud)?;
    sync(&a, "a", &cloud)?;
    let resend = t.elapsed();
    assert_eq!(cloud.gets.get(), before + 1);
    assert_eq!(cloud.entries.borrow().len(), n + 1);
    assert_eq!(notes(&a)?.len(), 14_999);
    assert_eq!(notes(&a)?, notes(&b)?);
    eprintln!(
        "15,000 notes, memory cloud + on-disk SQLite: {n} chunks, first send {first:?}, first receive {second:?}, unchanged {noop:?} (0 GETs), one edit + one deletion {resend:?} on both devices (1 GET)"
    );
    Ok(())
}

#[test]
fn bookmarks_and_progress_keep_utf16_positions_across_sync_and_reread() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("Story.txt");
    std::fs::write(
        &path,
        "Chapter 1\nMorning sun\nAnother line\nChapter 2\nLow tide\n",
    )?;
    let drive = Drive::default();
    let mut a = Partition::open(&root.path().join("a"), "device")?;
    let mut b = Partition::open(&root.path().join("b"), "device")?;
    let book = ps_importer::import(&mut a, &path, ps_importer::Mode::Copy)?;
    let key: String = a.db.query_row(
        "SELECT coalesce(stable_chapter_key,href) FROM spine_items WHERE book_id=? AND ordinal=0",
        [&book],
        |r| r.get(0),
    )?;
    let loc = ps_db::TextLocator {
        chapter_index: 0,
        chapter_key: key.clone(),
        paragraph_index: 1,
        offset_utf16: 4,
    };
    a.save_locator(&book, &loc, Some(28.))?;
    for (id, n) in [("first", 4), ("second", 7)] {
        a.db.execute(
            "INSERT INTO bookmarks VALUES(?,?,0,?,'Chapter 1','Another',1)",
            rusqlite::params![id, book, key],
        )?;
        let mut v = serde_json::to_value(&loc)?;
        v["offsetUtf16"] = serde_json::json!(n);
        a.db.execute(
            "INSERT INTO preferences(target_kind,target_id,key,value_json) VALUES('book',?,?,?)",
            rusqlite::params![book, format!("bookmark.locator:{id}"), v.to_string()],
        )?;
    }
    sync(&a, "a", &drive)?;
    sync(&b, "b", &drive)?;
    let shelf = b.books()?;
    assert_eq!(shelf[0].progress_percent, 28.);
    assert_eq!(shelf[0].current_locator.as_ref(), Some(&loc));
    ps_importer::import(&mut b, &path, ps_importer::Mode::Copy)?;
    b.db.execute("DELETE FROM bookmarks WHERE id='first'", [])?;
    b.next_round(&book)?;
    b.save_locator(
        &book,
        &ps_db::TextLocator {
            paragraph_index: 0,
            offset_utf16: 0,
            ..loc
        },
        Some(0.),
    )?;
    sync(&b, "b", &drive)?;
    sync(&a, "a", &drive)?;
    assert_eq!(a.progress(&book)?.reading_round, 2);
    assert_eq!(
        a.progress(&book)?.furthest_locator.unwrap()["paragraphIndex"],
        0
    );
    for p in [&a, &b] {
        let rows=p.db.prepare("SELECT json_extract(value_json,'$.offsetUtf16') FROM preferences WHERE key LIKE 'bookmark.locator:%'")?
            .query_map([],|r|r.get::<_,i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(rows, vec![7]);
        assert_eq!(
            p.db.query_row("SELECT count(*) FROM bookmarks", [], |r| r.get::<_, i64>(0))?,
            1
        );
    }
    Ok(())
}
