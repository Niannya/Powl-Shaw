use anyhow::Result;
use ps_db::*;

fn assert_secure_delete(p: &Partition) -> Result<()> {
    assert_eq!(
        p.db.pragma_query_value(None, "secure_delete", |r| r.get::<_, i64>(0))?,
        1
    );
    assert_eq!(
        p.db.query_row(
            "SELECT v FROM chapter_fts_config WHERE k='secure-delete'",
            [],
            |r| r.get::<_, i64>(0),
        )?,
        1
    );
    Ok(())
}

#[test]
fn personal_delete_only_cleans_the_selected_book_with_a_live_reader() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(root.path(), "device")?;
    p.db.execute_batch(
        "PRAGMA busy_timeout=0;
         INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
         VALUES('a','local','a','A','TXT',1),('b','local','b','B','TXT',1);
         INSERT INTO spine_items(id,book_id,ordinal,kind,href,fts_rowid)
         VALUES('sa','a',0,'chapter','sa',1),('sb','b',0,'chapter','sb',1);
         INSERT INTO marks(id,book_id,kind,quote,note,updated_at)
         VALUES('m','a','note','excerpt','my note',0);
         INSERT INTO preferences(target_kind,target_id,key,value_json) VALUES('book','a','size','12');
         INSERT INTO quarantine(book_id,reason) VALUES('a','test');
         INSERT INTO assets(id,book_id,kind,relative_path,size,digest,mime,state)
         VALUES('src','a','source_book','originals/a',1,'x','text/plain','ready');
         INSERT INTO cover_variants(book_id,width,height,relative_path)
         VALUES('a',240,320,'covers/a'),('a',480,640,'covers/shared'),('b',480,640,'covers/shared');
         INSERT INTO pending_unlinks VALUES('old','originals/old'),('old','covers/shared');
         CREATE TEMP TRIGGER check_personal_delete BEFORE DELETE ON local_books
         WHEN (SELECT secure_delete FROM pragma_secure_delete)<>0
           OR (SELECT v FROM chapter_fts_config WHERE k='secure-delete')<>1
         BEGIN SELECT RAISE(ABORT,'unexpected personal delete settings'); END;",
    )?;
    for path in ["originals/a", "covers/a", "covers/shared", "originals/old"] {
        std::fs::write(p.dir.join(path), b"x")?;
    }
    index_chapter(&p.db, "a", 0, &["needle one".into(), "needle two".into()])?;
    index_chapter(&p.db, "b", 0, &["needle keep".into()])?;
    // Direct importer-style inserts need not be contiguous with other paragraphs.
    p.db.execute(
        "INSERT INTO chapter_fts(book_id,ordinal,paragraph,body) VALUES('a',0,2,'needle three')",
        [],
    )?;
    assert_eq!(p.search(None, "needle")?.len(), 4);

    let reader = rusqlite::Connection::open(p.dir.join("library.sqlite"))?;
    reader.execute_batch("BEGIN; SELECT id FROM local_books;")?;
    p.delete_book("a")?;
    assert_secure_delete(&p)?;
    reader.execute_batch("ROLLBACK")?;

    assert!(!p.dir.join("originals/a").exists());
    assert!(!p.dir.join("covers/a").exists());
    assert!(p.dir.join("covers/shared").exists());
    assert!(p.dir.join("originals/old").exists());
    assert!(p.db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM local_books WHERE id='a')
            AND NOT EXISTS(SELECT 1 FROM chapter_fts WHERE book_id='a')
            AND NOT EXISTS(SELECT 1 FROM preferences WHERE target_id='a')
            AND NOT EXISTS(SELECT 1 FROM quarantine WHERE book_id='a')
            AND NOT EXISTS(SELECT 1 FROM pending_unlinks WHERE book_id='a')
            AND (SELECT count(*) FROM pending_unlinks WHERE book_id='old')=2",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    assert!(p.db.query_row(
        "SELECT book_id IS NULL AND quote IS NULL AND anchor_state='detached'
            AND note='my note' AND origin_label='A' FROM marks WHERE id='m'",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    let hits = p.search(None, "needle")?;
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].book_id, "b");
    Ok(())
}

#[test]
fn purge_clears_only_selected_book_settings_and_keeps_the_memo_private() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(root.path(), "acct:reader")?;
    p.db.execute_batch(
        r#"INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
           VALUES('a_b','reading_book','a_b','Title','TXT',1);
           CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
           INSERT INTO client_settings VALUES
             ('cover:a_b','"image"'),('hide:a_b','true'),('finished:a_b','true'),
             ('memo:a_b','"first\nsecond"'),('memo:axb','"other"'),('other:a_b','true');"#,
    )?;
    p.purge_taken_down_book("a_b")?;
    assert!(p.db.query_row(
        "SELECT count(*)=2 AND min(key)='memo:axb' AND max(key)='other:a_b' FROM client_settings",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    assert!(p.db.query_row(
        "SELECT book_id IS NULL AND kind='book_note' AND note=? AND owned=1
            AND visibility='private_self' AND anchor_state='detached' AND detached_at IS NOT NULL
            AND origin_label='Title' AND quote IS NULL FROM marks WHERE id='memo:a_b'",
        ["first\nsecond"],
        |r| r.get::<_, bool>(0),
    )?);
    Ok(())
}

#[test]
fn personal_memos_respect_existing_notes_and_tombstones() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(root.path(), "device")?;
    p.db.execute_batch(
        r#"INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
           VALUES('a','local','a','A','TXT',1),('b','local','b','B','TXT',1),
                 ('c','local','c','C','TXT',1),('d','local','d','D','TXT',1);
           INSERT INTO marks(id,book_id,kind,note,updated_at)
           VALUES('existing','a','book_note','same',0),('memo:b','b','book_note','old',0),
                 ('memo:c','c','book_note','removed',0);
           DELETE FROM marks WHERE id='memo:c';
           CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
           INSERT INTO client_settings VALUES('memo:a','"same"'),('memo:b','"new"'),
                  ('memo:c','"removed"'),('memo:d','" \t\n"'),('memo:gone','"orphan"');"#,
    )?;
    for id in ["a", "b", "c", "d", "gone"] {
        p.delete_book(id)?;
    }
    let notes =
        p.db.prepare("SELECT note FROM marks ORDER BY note")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<String>>>()?;
    assert_eq!(notes, ["new", "old", "orphan", "same"]);
    assert!(p.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM mark_tombstones WHERE id='memo:c')
            AND NOT EXISTS(SELECT 1 FROM client_settings)",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    Ok(())
}

#[test]
fn invalid_or_blank_memos_do_not_block_cleanup_or_create_notes() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(root.path(), "acct:reader")?;
    p.db.execute_batch("CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT)")?;
    for raw in ["\"\"", r#"" \n\t\u3000""#, "", "{", "null", "123", "{}"] {
        p.db.execute_batch(
            "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
             VALUES('a','reading_book','a','A','TXT',1);",
        )?;
        p.db.execute("INSERT INTO client_settings VALUES('memo:a',?)", [raw])?;
        p.purge_taken_down_book("a")?;
    }
    p.db.execute_batch(
        "INSERT INTO client_settings VALUES('memo:bad',CAST(x'FF' AS TEXT)),('memo:empty',NULL);",
    )?;
    p.delete_book("bad")?;
    p.delete_book("empty")?;
    assert!(p.db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM marks) AND NOT EXISTS(SELECT 1 FROM client_settings)
            AND NOT EXISTS(SELECT 1 FROM local_books)",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    Ok(())
}

#[test]
fn repeated_import_deduplicates_detached_memos_even_after_an_id_collision() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(root.path(), "device")?;
    p.db.execute_batch(
        "CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
         INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
         VALUES('other','local','other','Other','TXT',1);
         INSERT INTO marks(id,book_id,kind,note,updated_at)
         VALUES('memo:a','other','book_note','same',0);",
    )?;
    for memo in ["same", "changed", "changed", "same"] {
        p.db.execute_batch(
            "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
             VALUES('a','local','a','A','TXT',1);",
        )?;
        p.db.execute(
            "INSERT INTO client_settings VALUES('memo:a',?)",
            [serde_json::to_string(memo)?],
        )?;
        p.delete_book("a")?;
    }
    assert!(p.db.query_row(
        "SELECT count(*)=2 AND sum(note='same')=1 AND sum(note='changed')=1
         FROM marks WHERE book_id IS NULL AND origin_label='A' AND visibility='private_self'",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    assert!(p.db.query_row(
        "SELECT book_id='other' AND note='same' FROM marks WHERE id='memo:a'",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    Ok(())
}

#[test]
fn reimport_after_a_deleted_memo_keeps_the_new_note_under_a_fresh_id() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(root.path(), "device")?;
    p.db.execute_batch(
        r#"CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
           INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
           VALUES('a','local','a','A','TXT',1);
           INSERT INTO client_settings VALUES('memo:a','"original"');"#,
    )?;
    p.delete_book("a")?;
    p.db.execute_batch(
        r#"DELETE FROM marks WHERE id='memo:a';
           INSERT INTO marks(id,kind,note,updated_at) VALUES('memo:a','book_note','stale',1);
           INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
           SELECT 'a','local','a','A','TXT',deleted_at+1 FROM mark_tombstones WHERE id='memo:a';
           INSERT INTO client_settings VALUES('memo:a','"later"');"#,
    )?;
    p.delete_book("a")?;
    assert!(p.db.query_row(
        "SELECT count(*)=1 AND id<>'memo:a' AND note='later' AND book_id IS NULL
            AND EXISTS(SELECT 1 FROM mark_tombstones WHERE id='memo:a') FROM marks",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    // A replay with the same timestamp as the second deletion is still stale.
    p.db.execute_batch(
        r#"DELETE FROM marks WHERE note='later';
           UPDATE mark_tombstones SET deleted_at=1 WHERE id='memo:a';
           INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
           SELECT 'a','local','a','A','TXT',deleted_at FROM mark_tombstones WHERE id<>'memo:a';
           INSERT INTO client_settings VALUES('memo:a','"later"');"#,
    )?;
    p.delete_book("a")?;
    assert!(p.db.query_row(
        "SELECT (SELECT count(*) FROM mark_tombstones)=2 AND NOT EXISTS(SELECT 1 FROM marks)
            AND NOT EXISTS(SELECT 1 FROM client_settings)",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    Ok(())
}

#[test]
fn personal_delete_can_retry_an_unlink_after_the_book_is_gone() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(root.path(), "device")?;
    p.db.execute_batch(
        "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
         VALUES('a','local','a','A','TXT',1);
         INSERT INTO assets(id,book_id,kind,relative_path,size,digest,mime,state)
         VALUES('src','a','source_book','originals/a',1,'x','text/plain','ready');",
    )?;
    // A directory at the file path forces a deterministic failure on every OS.
    let path = p.dir.join("originals/a");
    std::fs::create_dir(&path)?;
    assert!(p.delete_book("a").is_err());
    assert_secure_delete(&p)?;
    assert!(path.is_dir());
    assert!(p.db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM local_books WHERE id='a')
            AND EXISTS(SELECT 1 FROM pending_unlinks WHERE book_id='a' AND relative_path='originals/a')",
        [],
        |r| r.get::<_, bool>(0),
    )?);

    std::fs::remove_dir(&path)?;
    std::fs::write(&path, b"x")?;
    p.delete_book("a")?;
    assert!(!path.try_exists()?);
    assert!(p.db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM pending_unlinks WHERE book_id='a')",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    Ok(())
}

#[test]
fn personal_delete_restores_secure_delete_on_rollback() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(root.path(), "device")?;
    p.db.execute_batch(
        "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
         VALUES('a','local','a','A','TXT',1);
         INSERT INTO marks(id,book_id,kind,quote,note,updated_at)
         VALUES('m','a','note','excerpt','my note',0);
         CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
         INSERT INTO client_settings VALUES('memo:a','\"keep me\"');
         CREATE TEMP TRIGGER fail_delete BEFORE DELETE ON local_books
         BEGIN SELECT RAISE(ABORT,'delete failed'); END;",
    )?;
    let error = p.delete_book("a").unwrap_err();
    assert!(error.to_string().contains("delete failed"));
    assert_secure_delete(&p)?;
    assert!(p.db.query_row(
        "SELECT book_id='a' AND quote='excerpt'
            AND EXISTS(SELECT 1 FROM client_settings WHERE key='memo:a')
            AND NOT EXISTS(SELECT 1 FROM marks WHERE id='memo:a') FROM marks WHERE id='m'",
        [],
        |r| r.get::<_, bool>(0),
    )?);
    Ok(())
}

#[test]
fn account_delete_and_purge_require_a_truncating_checkpoint() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(root.path(), "acct:reader")?;
    p.db.execute_batch(
        "PRAGMA busy_timeout=0;
         INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
         VALUES('a','reading_book','a','A','TXT',1),('b','reading_book','b','B','TXT',1);
         CREATE TEMP TRIGGER check_account_delete BEFORE DELETE ON local_books
         WHEN (SELECT secure_delete FROM pragma_secure_delete)<>1
         BEGIN SELECT RAISE(ABORT,'account secure_delete disabled'); END;",
    )?;
    let reader = rusqlite::Connection::open(p.dir.join("account.sqlite"))?;
    reader.execute_batch("BEGIN; SELECT id FROM local_books;")?;
    let error = p.delete_book("b").unwrap_err();
    assert!(error.is::<WalCheckpointBusy>());
    assert!(error.to_string().contains("WAL checkpoint busy"));
    let error = p.purge_taken_down_book("a").unwrap_err();
    assert!(error.is::<WalCheckpointBusy>());
    assert!(error.to_string().contains("WAL checkpoint busy"));
    assert!(p.is_book_denied("a")?);
    assert_secure_delete(&p)?;
    reader.execute_batch("ROLLBACK")?;
    p.purge_taken_down_book("a")?;
    assert!(!p.is_book_denied("a")?);
    assert_secure_delete(&p)?;
    Ok(())
}

#[test]
fn both_partitions_upgrade_and_use_the_fts_book_ordinal_index() -> Result<()> {
    let root = tempfile::tempdir()?;
    for (scope, kind) in [("device", "local"), ("acct:reader", "reading_book")] {
        let mut p = Partition::open(root.path(), scope)?;
        p.db.execute(
            "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
             VALUES('a',?1,'a','A','TXT',1),('b',?1,'b','B','TXT',1)",
            [kind],
        )?;
        index_chapter(&p.db, "a", 0, &["old".into(), "also old".into()])?;
        index_chapter(&p.db, "a", 1, &["next".into()])?;
        index_chapter(&p.db, "b", 0, &["other".into()])?;

        // Simulate V3 before the composite index, including the personal-only index.
        p.db.execute_batch(
            "DROP INDEX idx_chapter_fts_book_ordinal;
             DROP TRIGGER drop_book_index;
             CREATE TRIGGER drop_book_index AFTER DELETE ON local_books
             BEGIN DELETE FROM chapter_fts WHERE book_id=OLD.id; END;",
        )?;
        if scope == "device" {
            p.db.execute_batch("CREATE INDEX idx_chapter_fts_book ON chapter_fts_content(c0)")?;
        }
        initialize(&p.db, scope)?;
        assert!(p.db.query_row(
            "SELECT user_version=3 AND EXISTS(SELECT 1 FROM sqlite_schema
                WHERE name='drop_book_index' AND instr(sql,'chapter_fts_content')>0)
             FROM pragma_user_version",
            [],
            |r| r.get::<_, bool>(0),
        )?);
        let plan =
            p.db.prepare(
                "EXPLAIN QUERY PLAN DELETE FROM chapter_fts WHERE rowid IN
                   (SELECT id FROM chapter_fts_content WHERE c0=?1 AND c1=?2)",
            )?
            .query_map(("a", 0), |r| r.get(3))?
            .collect::<rusqlite::Result<Vec<String>>>()?;
        let lookup = "idx_chapter_fts_book_ordinal (c0=? AND c1=?)";
        assert!(
            plan.iter().any(|line| line.contains(lookup)),
            "{scope}: {plan:?}"
        );
        index_chapter(&p.db, "a", 0, &["new".into()])?;
        assert!(p.db.query_row(
            "SELECT count(*)=3 AND sum(book_id='a' AND ordinal=0 AND body='new')=1
                AND sum(book_id='a' AND ordinal=1 AND body='next')=1 FROM chapter_fts",
            [],
            |r| r.get::<_, bool>(0),
        )?);
        p.delete_book("a")?;
        assert!(p.db.query_row(
            "SELECT count(*)=1 AND book_id='b' AND body='other' FROM chapter_fts",
            [],
            |r| r.get::<_, bool>(0),
        )?);
    }
    Ok(())
}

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
