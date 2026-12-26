use anyhow::Result;
use ps_migration::*;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
fn sample() -> Value {
    serde_json::from_reader(flate2::read::GzDecoder::new(
        &include_bytes!("v2.json.gz")[..],
    ))
    .unwrap()
}
#[test]
fn frozen_fingerprints() -> Result<()> {
    let data = sample();
    for b in data["books"].as_array().unwrap() {
        let mut c: Candidate = serde_json::from_value(b.clone())?;
        assert_eq!(LegacyDemoFilter::classify(&c), Decision::Demo);
        if let Some(m) = data["memos"][&c.id].as_str() {
            assert!(LegacyDemoFilter::matches_memo(&c, m));
        }
        c.source_size = Some(0);
        assert_eq!(LegacyDemoFilter::classify(&c), Decision::Keep);
        c.source_size = None;
        c.chapters.clear();
        assert_eq!(LegacyDemoFilter::classify(&c), Decision::Quarantine);
        for entry in std::fs::read_dir("src")? {
            let code = std::fs::read_to_string(entry?.path())?;
            for s in [
                Some(c.id.as_str()),
                b["title"].as_str(),
                data["memos"][&c.id].as_str(),
            ]
            .into_iter()
            .flatten()
            {
                assert!(!code.contains(s));
            }
        }
    }
    Ok(())
}
#[test]
fn wal_upgrade_resume() -> Result<()> {
    let data = sample();
    for (n, b) in data["books"].as_array().unwrap().iter().enumerate() {
        let scope = if b["sourceKind"] == "local" {
            "device"
        } else {
            "acct:abc"
        };
        let t = tempfile::tempdir()?;
        let path = t.path().join("old.sqlite");
        let db = Connection::open(&path)?;
        db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE golden_kv(key TEXT PRIMARY KEY,value_json TEXT); CREATE TABLE marks(id TEXT PRIMARY KEY,book_id TEXT,kind TEXT,note TEXT,anchor_state TEXT,updated_at INTEGER);")?;
        let id = b["id"].as_str().unwrap();
        db.execute(
            "INSERT INTO marks VALUES('mine',?,'note','personal','anchored',2)",
            [id],
        )?;
        let mut real = b.clone();
        real["id"] = json!("actual");
        real["stableIdentity"] = json!("actual");
        real["sourceSize"] = json!(1);
        let state = json!({"books":[b,real],"memos":data["memos"],"marks":[]});
        db.execute(
            "INSERT INTO golden_kv VALUES('state_v1',?)",
            params![state.to_string()],
        )?;
        drop(db);
        assert!(migrate(&path, scope, || anyhow::bail!("interrupted")).is_err());
        migrate(&path, scope, || Ok(false))?;
        migrate(&path, scope, || panic!())?;
        let d = Connection::open(path)?;
        for (sql, want) in [
            ("SELECT count(*) FROM migration_receipts", 9),
            ("SELECT count(*) FROM local_books", 1),
            ("SELECT count(*) FROM local_books WHERE id='actual'", 1),
            ("SELECT count(*) FROM marks", 1),
            (
                "SELECT count(*) FROM marks WHERE book_id IS NULL AND anchor_state='detached' AND note='personal'",
                1,
            ),
            ("SELECT count(*) FROM byos_tombstones", 1),
        ] {
            assert_eq!(
                d.query_row(sql, [], |r| r.get::<_, usize>(0))?,
                want,
                "{n}: {sql}"
            );
        }
    }
    Ok(())
}
