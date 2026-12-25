use anyhow::Result;
use ps_migration::migrate;
use rusqlite::{Connection, params};
use serde_json::Value;
use std::fs;

#[test]
fn full_legacy_schema_and_sparse_mirror() -> Result<()> {
    let sample: Value = serde_json::from_reader(flate2::read::GzDecoder::new(
        &include_bytes!("v2.json.gz")[..],
    ))?;
    let b = &sample["books"][2];
    let id = b["id"].as_str().unwrap();
    for evidence in ["sparse", "files", "import"] {
        let t = tempfile::tempdir()?;
        let file = t.path().join("library.sqlite");
        let db = Connection::open(&file)?;
        db.execute_batch(include_str!("legacy.sql"))?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO byos_accounts VALUES('cloud','onedrive','ref','vault','secret-ref',1,'ready')")?;
        db.execute("INSERT INTO local_books(id,scope_key,source_kind,stable_identity,title,format,created_at) VALUES(?,'device','local',?,?,'TXT',1)",params![id,b["stableIdentity"].as_str(),b["title"].as_str()])?;
        db.execute("INSERT INTO marks(id,book_id,scope_key,kind,note,updated_at) VALUES('m',?,'device','note','own',1)",[id])?;
        if evidence != "sparse" {
            let dir = t.path().join("books").join(id);
            fs::create_dir_all(&dir)?;
            for (i, c) in b["chapters"].as_array().unwrap().iter().enumerate() {
                fs::write(dir.join(format!("golden-{i}.json")), c.to_string())?;
            }
        }
        if evidence == "import" {
            db.execute("INSERT INTO preferences(scope_key,target_kind,target_id,key,value_json) VALUES('device','book',?,'golden_metadata','{\"sourceSize\":0}')",[id])?;
        }
        // A pinned reader blocks the switch after the hot backup, but cannot lose WAL-only rows.
        let reader = Connection::open(&file)?;
        reader.execute_batch("BEGIN;SELECT * FROM marks;")?;
        drop(db);
        assert!(migrate(&file, "device", || Ok(true)).is_err());
        drop(reader);
        migrate(&file, "device", || Ok(true))?;
        let p = ps_db::Partition::open(t.path(), "device")?;
        assert_eq!(p.books()?.len(), usize::from(evidence == "import"));
        let count = |table: &str| {
            p.db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
                r.get::<_, usize>(0)
            })
        };
        assert_eq!(count("marks")?, 1);
        assert_eq!(count("byos_accounts")?, 1);
        assert_eq!(count("quarantine")?, usize::from(evidence == "sparse"));
        assert_eq!(count("local_books")?, usize::from(evidence != "files"));
        assert!(!t.path().join("migration/snapshot.sqlite").exists());
        p.db.execute_batch("INSERT INTO byos_accounts(id,provider,account_ref,vault_id,credential_ref,state) VALUES('dav','webdav','a','v','key','ready')")?;
    }
    Ok(())
}
