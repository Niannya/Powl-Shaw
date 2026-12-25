use anyhow::Result;
use ps_db::*;
#[test]
fn partitions_and_purge() -> Result<()> {
    let t = tempfile::tempdir()?;
    assert!(Library::open(t.path(), "../").is_err());
    let mut l = Library::open(t.path(), "abc")?;
    assert!(t.path().join("accounts/abc/account.sqlite").exists());
    assert!(t.path().join("personal/library.sqlite").exists());
    l.personal.db.execute_batch("INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at) VALUES('p','local','p','P','TXT',1)")?;
    let p = &mut l.account;
    p.db.execute_batch("INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at,enrolled) VALUES('a','reading_book','a','A','TXT',1,1),('b','reading_book','b','B','TXT',1,0),('c','site_work','c','C','TXT',1,1);
 INSERT INTO marks(id,book_id,kind,quote,note,updated_at) VALUES('m','a','note','secret','mine',0);
 INSERT INTO assets(id,book_id,kind,relative_path,size,digest,mime,state) VALUES('im','a','illustration','reading/im',1,'x','image/png','ready');")?;
    std::fs::write(p.dir.join("reading/im"), b"x")?;
    for i in 0..8 {
        p.db.execute("INSERT INTO spine_items(id,book_id,ordinal,kind,href,fts_rowid) VALUES('k'||?1,'a',?1,'chapter','k'||?1,?1)",[i])?;
    }
    index_chapter(&p.db, "a", 0, &["hello中文测试".into()])?;
    assert_eq!(p.search(None, "中文测试")?.len(), 1);
    assert_eq!(p.search(Some("a"), "hello")?.len(), 1);
    assert!(p.search(Some("b"), "测")?.is_empty());
    p.navigate("a", 7, 9)?;
    p.navigate("a", 1, 0)?;
    p.complete("a", "k1", true)?;
    p.record_session("session", "a", 0, 20)?;
    assert_eq!(
        p.db.query_row("SELECT furthest_index FROM reading_progress", [], |r| r
            .get::<_, usize>(
            0
        ))?,
        7
    );
    p.save_group("g", "group", 1)?;
    p.membership("g", "a", true)?;
    assert_eq!(p.groups()?[0].book_count, 1);
    p.override_metadata("a", Some("override"), None, None, Some("cover"))?;
    let books = l.project_bookshelf()?;
    assert_eq!(books.len(), 2);
    assert_eq!(books[1].progress_percent, 12.5);
    assert_eq!(books[1].current_chapter_index, 1);
    assert_eq!(books[1].title, "override");
    assert_eq!(serde_json::to_value(&books[1])?["coReadingBookId"], "a");
    let p = &mut l.account;
    p.correct_session("session", 25)?;
    assert_eq!(p.progress("a")?.credited_seconds, 25);
    p.next_round("a")?;
    assert!(p.progress("a")?.completed_chapter_keys.is_empty());
    p.complete("a", "k1", true)?;
    p.complete("a", "k1", false)?;
    assert!(p.progress("a")?.completed_chapter_keys.is_empty());
    p.clear_progress("a")?;
    assert_eq!(p.progress("a")?.credited_seconds, 0);
    p.reset_metadata("a")?;
    p.delete_group("g")?;
    assert!(p.groups()?.is_empty());
    p.purge_taken_down_book("a")?;
    assert!(!p.dir.join("reading/im").exists());
    assert!(p.search(None, "hello")?.is_empty());
    assert_eq!(
        p.db.query_row("SELECT count(*) FROM chapter_fts", [], |r| r
            .get::<_, usize>(0))?,
        0
    );
    assert!(p.db.query_row("SELECT quote IS NULL AND book_id IS NULL AND note='mine' AND anchor_state='detached' FROM marks",[],|r|r.get::<_,bool>(0))?);
    Ok(())
}
