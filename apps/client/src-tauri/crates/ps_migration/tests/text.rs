use anyhow::Result;
use ps_migration::migrate;
use rusqlite::{Connection, params};
use serde_json::json;
use std::fs;

#[test]
fn ordinary_chapters_and_per_book_indexes_survive_upgrade_and_resume() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("library.sqlite");
    let db = Connection::open(&path)?;
    db.execute_batch(include_str!("legacy.sql"))?;
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
      ALTER TABLE spine_items ADD COLUMN paragraphs_json TEXT;
      INSERT INTO local_books(id,scope_key,source_kind,stable_identity,title,format,created_at)
      VALUES('real','device','local','unique','A real book','TXT',1);
      INSERT INTO spine_items(id,book_id,ordinal,kind,href,fts_rowid,paragraphs_json)
      VALUES('first','real',0,'chapter','chapter-0',8,'[\"前言\", \"晨雾散去\"]'),
            ('second','real',1,'chapter','chapter-1',42,NULL);
      INSERT INTO marks(id,book_id,scope_key,kind,note,updated_at)
      VALUES('memo:real','real','device','book_note','my old memo',1);",
    )?;
    fs::create_dir(temp.path().join("indexes"))?;
    let index = Connection::open(temp.path().join("indexes/real.fts.sqlite"))?;
    index.execute_batch("CREATE VIRTUAL TABLE fts USING fts5(body);")?;
    index.execute(
        "INSERT INTO fts(rowid,body) VALUES(42,?)",
        ["Another page\n晚风吹来"],
    )?;
    drop(index);
    drop(db);
    assert!(migrate(&path, "device", || anyhow::bail!("interrupted")).is_err());
    migrate(&path, "device", || Ok(true))?;
    migrate(&path, "device", || panic!())?;
    let p = ps_db::Partition::open(temp.path(), "device")?;
    for (ordinal, term) in [(0, "晨雾散"), (1, "晚风吹")] {
        let hits = p.search(Some("real"), term)?;
        assert_eq!(hits.len(), 1, "{term}");
        assert_eq!(
            (hits[0].chapter_index, hits[0].paragraph_index),
            (ordinal, 1)
        );
    }
    assert_eq!(
        p.db.query_row(
            "SELECT value FROM client_settings WHERE key='memo:real'",
            [],
            |r| r.get::<_, String>(0)
        )?,
        json!("my old memo").to_string()
    );
    // Simulate a client that already committed a V2 migration without rebuilding FTS.
    p.db.execute(
        "UPDATE migration_receipts SET detail='' WHERE stage='VERIFY'",
        [],
    )?;
    p.db.execute(
        "DELETE FROM chapter_fts WHERE book_id='real' AND ordinal=1",
        [],
    )?;
    drop(p);
    migrate(&path, "device", || panic!())?;
    let p = ps_db::Partition::open(temp.path(), "device")?;
    assert_eq!(p.search(None, "晚风吹")?.len(), 1);
    assert_eq!(p.search(None, "晨雾散")?.len(), 1);
    assert_eq!(
        p.db.query_row(
            "SELECT count(*) FROM marks WHERE book_id=?",
            params!["real"],
            |r| r.get::<_, usize>(0)
        )?,
        1
    );
    Ok(())
}

#[test]
fn asset_backfill_requires_verified_bytes_and_keeps_markup_out_of_search() -> Result<()> {
    use sha2::{Digest, Sha256};
    let root = tempfile::tempdir()?;
    let path = root.path().join("library.sqlite");
    let db = Connection::open(&path)?;
    db.execute_batch(include_str!("legacy.sql"))?;
    db.execute_batch(
        "INSERT INTO local_books(id,scope_key,source_kind,stable_identity,title,format,created_at)
        VALUES('real','device','local','id','Real','EPUB',1);",
    )?;
    fs::create_dir_all(root.path().join("books/real"))?;
    for (i, body) in [
        "<p>河面<em>渐明</em></p><script>skip_me()</script>",
        "<p>unverified body</p>",
    ]
    .into_iter()
    .enumerate()
    {
        let file = format!("books/real/{i}.html");
        fs::write(root.path().join(&file), body)?;
        let digest = if i == 0 {
            format!("{:x}", Sha256::digest(body))
        } else {
            "wrong".into()
        };
        let key = format!("key-{i}");
        db.execute(
            "INSERT INTO assets(id,book_id,scope_key,kind,relative_path,size,digest,mime,state)
            VALUES(?,'real','device','chapter_html',?,?,?,'text/html','ready')",
            params![key, file, body.len(), digest],
        )?;
        db.execute(
            "INSERT INTO spine_items(id,book_id,ordinal,kind,href,asset_id,fts_rowid)
            VALUES(?1,'real',?2,'chapter',?1,?1,?2+1)",
            params![key, i],
        )?;
    }
    drop(db);
    migrate(&path, "device", || Ok(true))?;
    let p = ps_db::Partition::open(root.path(), "device")?;
    assert_eq!(p.search(None, "河面渐明")?.len(), 1);
    assert!(p.search(None, "skip_me")?.is_empty());
    assert!(p.search(None, "unverified")?.is_empty());
    Ok(())
}
