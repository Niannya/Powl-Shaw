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
    assert_eq!(p.progress("a")?.credited_seconds, 25);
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

#[test]
fn reset_clears_locators_and_completion_but_preserves_daily_minutes() -> Result<()> {
    let root = tempfile::tempdir()?;
    let p = Partition::open(root.path(), "device")?;
    p.db.execute_batch("INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at) VALUES('b','local','b','B','TXT',1);
    INSERT INTO spine_items(id,book_id,ordinal,kind,href,fts_rowid) VALUES('a','b',0,'chapter','a',1),('z','b',1,'chapter','z',2);
    CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO client_settings VALUES('finished:b','true');")?;
    p.navigate("b", 1, 9)?;
    p.complete("b", "a", true)?;
    p.complete("b", "z", true)?;
    p.record_session("s1", "b", 0, 120)?;
    p.record_session("s2", "b", 86400000, 180)?;
    assert!(p.books()?[0].is_finished);
    p.clear_progress("b")?;
    let progress = p.progress("b")?;
    assert!(progress.current_locator.is_none() && progress.furthest_locator.is_none());
    assert!(progress.completed_chapter_keys.is_empty());
    assert_eq!(progress.credited_seconds, 300);
    let b = &p.books()?[0];
    assert!(!b.is_finished);
    assert_eq!(b.current_chapter_index, 0);
    assert_eq!(
        p.db.query_row("SELECT count(*) FROM client_settings", [], |r| r
            .get::<_, i32>(0))?,
        0
    );
    let days=p.db.prepare("SELECT sum(credited_seconds)/60 FROM reading_sessions GROUP BY started_at/86400000 ORDER BY started_at/86400000")?.query_map([],|r|r.get::<_,i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    assert_eq!(days, [2, 3]);
    Ok(())
}

#[test]
fn denial_survives_a_failed_status_write_and_reopen_until_explicitly_cleared() -> Result<()> {
    let root = tempfile::tempdir()?;
    let open = || Partition::open(root.path(), "acct:reader");
    let account = open()?;
    account.db.execute_batch(
        "INSERT INTO local_books(id,remote_ref,slug,source_kind,stable_identity,title,format,created_at,enrolled)
         VALUES('cached','remote','first','reading_book','one','First','TXT',1,1),
               ('other','other-ref','second','reading_book','two','Second','TXT',1,1);
         INSERT INTO spine_items(id,book_id,ordinal,kind,href,fts_rowid)
         VALUES('ch1','cached',0,'chapter','ch1',1),('ch2','other',0,'chapter','ch2',2);
         CREATE TEMP TRIGGER fail_status BEFORE UPDATE OF status ON local_books
         BEGIN SELECT RAISE(ABORT,'status write failed'); END;",
    )?;
    for id in ["cached", "other"] {
        index_chapter(&account.db, id, 0, &["needle".into()])?;
    }
    account
        .db
        .execute("UPDATE spine_items SET paragraphs_json='[\"needle\"]'", [])?;
    assert_eq!(account.search(Some("cached"), "ne")?.len(), 1);
    assert_eq!(account.search(None, "needle")?.len(), 2);
    account.record_denied_book("remote", Some("first"), "access_denied")?;
    assert!(
        account
            .db
            .execute(
                "UPDATE local_books SET status='taken_down' WHERE id='cached'",
                [],
            )
            .is_err()
    );
    assert!(account.search(Some("cached"), "needle")?.is_empty());
    drop(account);

    let account = open()?;
    let denials = account.list_denied_books()?;
    assert_eq!(denials.len(), 1);
    assert_eq!(denials[0].book_ref, "remote");
    assert_eq!(denials[0].slug.as_deref(), Some("first"));
    assert_eq!(denials[0].reason, "access_denied");
    assert!(account.is_book_denied("remote")?);
    assert!(account.is_book_denied("cached")?);
    assert!(
        account
            .books_filtered(Some(&["cached".to_owned()]))?
            .is_empty()
    );
    for query in ["needle", "ne"] {
        let hits = account.search(None, query)?;
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].book_id, "other");
        assert!(account.search(Some("cached"), query)?.is_empty());
    }

    account.clear_denied_book("remote")?;
    assert!(!account.is_book_denied("cached")?);
    assert_eq!(account.search(Some("cached"), "needle")?.len(), 1);
    drop(account);
    let reopened = open()?;
    assert!(reopened.list_denied_books()?.is_empty());
    assert!(!reopened.is_book_denied("remote")?);
    assert_eq!(reopened.search(None, "needle")?.len(), 2);
    Ok(())
}

#[test]
fn enrollment_advances_remote_revision_only_until_new_content_is_installed() -> Result<()> {
    let root = tempfile::tempdir()?;
    let account = Partition::open(root.path(), "acct:reader")?;
    account.db.execute_batch(
        "INSERT INTO local_books(id,remote_ref,source_kind,stable_identity,title,format,created_at,enrolled,content_revision)
         VALUES('cached','remote','reading_book','one','First','TXT',1,1,2)",
    )?;
    let revisions = |remote_revision, installed_revision| {
        Some(BookRevisions {
            remote_revision,
            installed_revision,
        })
    };
    assert_eq!(account.book_revisions("remote")?, revisions(2, 2));
    account.set_enrollment("remote", true, "concluded", 5)?;
    assert_eq!(account.book_revisions("remote")?, revisions(5, 2));
    account.set_enrollment("remote", true, "active", 3)?;
    drop(account);

    let account = Partition::open(root.path(), "acct:reader")?;
    assert_eq!(account.book_revisions("remote")?, revisions(5, 2));
    // An in-flight older download can finish before the latest edition arrives.
    for installed in [3, 5] {
        account.db.execute(
            "UPDATE local_books SET content_revision=? WHERE id='cached'",
            [installed],
        )?;
        assert_eq!(account.book_revisions("remote")?, revisions(5, installed));
    }
    Ok(())
}
