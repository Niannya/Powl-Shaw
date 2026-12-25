use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};
mod progress;
pub use progress::*;
mod shelf;
pub use shelf::*;

pub fn safe_key(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}
pub struct Partition {
    pub db: Connection,
    pub dir: PathBuf,
    pub scope: String,
}
pub struct Library {
    pub personal: Partition,
    pub account: Partition,
}
impl Library {
    pub fn open(root: &Path, scope: &str) -> Result<Self> {
        ensure!(safe_key(scope));
        fs::create_dir_all(root.join("migration"))?;
        Ok(Self {
            personal: Partition::open(&root.join("personal"), "device")?,
            account: Partition::open(&root.join("accounts").join(scope), &format!("acct:{scope}"))?,
        })
    }
    pub fn project_bookshelf(&self) -> Result<Vec<ShelfBook>> {
        let mut books = self.personal.books()?;
        books.extend(self.account.books()?);
        Ok(books)
    }
}

pub fn initialize(db: &Connection, scope: &str) -> Result<()> {
    let personal = scope == "device";
    ensure!(personal || scope.strip_prefix("acct:").is_some_and(safe_key));
    ensure!(rusqlite::version_number() >= 3045000);
    ensure!(
        db.query_row("SELECT sqlite_compileoption_used('ENABLE_FTS5')", [], |r| r
            .get::<_, bool>(0))?
    );
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA journal_mode=WAL;")?;
    for key in ["foreign_keys", "secure_delete"] {
        ensure!(db.pragma_query_value(None, key, |r| r.get::<_, i64>(0))? == 1);
    }
    ensure!(db.pragma_query_value(None, "journal_mode", |r| r.get::<_, String>(0))? == "wal");
    let tx = db.unchecked_transaction()?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS partition_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1),scope TEXT NOT NULL) STRICT")?;
    tx.execute(
        "INSERT OR IGNORE INTO partition_identity VALUES(1,?)",
        [scope],
    )?;
    ensure!(
        tx.query_row("SELECT scope FROM partition_identity", [], |r| r
            .get::<_, String>(0))?
            == scope,
        "partition scope mismatch"
    );
    tx.execute_batch(
        &include_str!("base.sql")
            .replace("@scope", scope)
            .replace("@in", if personal { "" } else { "NOT" })
            .replace(
                "@channel",
                if personal {
                    ""
                } else {
                    "CHECK(channel <> 'byos')"
                },
            ),
    )?;
    tx.execute_batch(include_str!("v3.sql"))?;
    ensure!(
        tx.query_row(
            "SELECT v FROM chapter_fts_config WHERE k='secure-delete'",
            [],
            |r| r.get::<_, i64>(0)
        )? == 1
    );
    tx.commit()?;
    Ok(())
}

pub fn index_chapter(db: &Connection, id: &str, ordinal: usize, text: &[String]) -> Result<()> {
    db.execute(
        "DELETE FROM chapter_fts WHERE book_id=? AND ordinal=?",
        params![id, ordinal],
    )?;
    let mut st = db.prepare_cached("INSERT INTO chapter_fts VALUES(?,?,?,?)")?;
    for (i, s) in text.iter().enumerate() {
        st.execute(params![id, ordinal, i, s])?;
    }
    Ok(())
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub book_id: String,
    pub book_title: String,
    pub chapter_index: usize,
    pub chapter_title: String,
    pub paragraph_index: usize,
    pub snippet: String,
    pub match_term: String,
}

pub fn detach_and_delete(db: &Connection, id: &str) -> Result<()> {
    db.execute("INSERT OR IGNORE INTO pending_unlinks SELECT book_id,relative_path FROM assets WHERE book_id=?1 UNION SELECT book_id,relative_path FROM cover_variants WHERE book_id=?1",[id])?;
    db.execute(
        "DELETE FROM marks WHERE book_id=? AND (owned=0 OR trim(coalesce(note,''))='')",
        [id],
    )?;
    db.execute("UPDATE marks SET book_id=NULL,anchor_state='detached',detached_at=unixepoch()*1000,origin_label=(SELECT title FROM local_books WHERE id=?1),quote=NULL,locator_json=NULL,canonical_work_slug=NULL,canonical_chapter_slug=NULL,visibility='private_self' WHERE book_id=?1",[id])?;
    db.execute(
        "DELETE FROM preferences WHERE target_kind='book' AND target_id=?",
        [id],
    )?;
    // The legacy mirror may embed both the chapter bodies and quotation text.
    if let Some(raw) = db
        .query_row(
            "SELECT value_json FROM golden_kv WHERE key='state_v1'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        let mut state: serde_json::Value = serde_json::from_str(&raw)?;
        for (collection, key) in [("books", "id"), ("marks", "bookId")] {
            if let Some(rows) = state[collection].as_array_mut() {
                rows.retain(|row| row[key] != id);
            }
        }
        for key in ["progress", "memos"] {
            if let Some(map) = state[key].as_object_mut() {
                map.remove(id);
            }
        }
        db.execute(
            "UPDATE golden_kv SET value_json=? WHERE key='state_v1'",
            [state.to_string()],
        )?;
    }
    db.execute("DELETE FROM quarantine WHERE book_id=?", [id])?;
    db.execute("DELETE FROM local_books WHERE id=?", [id])?;
    Ok(())
}

impl Partition {
    pub fn open(dir: &Path, scope: &str) -> Result<Self> {
        let personal = scope == "device";
        for sub in if personal {
            &["covers", "originals", "fonts"][..]
        } else {
            &["covers", "reading"][..]
        } {
            fs::create_dir_all(dir.join(sub))?;
        }
        let db = Connection::open(dir.join(if personal {
            "library.sqlite"
        } else {
            "account.sqlite"
        }))?;
        let version = db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))?;
        ensure!(
            version == 3
                || db.query_row(
                    "SELECT count(*)=0 FROM sqlite_master WHERE type='table'",
                    [],
                    |r| r.get::<_, bool>(0)
                )?,
            "migration required"
        );
        initialize(&db, scope)?;
        let p = Self {
            db,
            dir: dir.canonicalize()?,
            scope: scope.into(),
        };
        p.finish_cleanup()?;
        Ok(p)
    }
    pub fn search(&self, book: Option<&str>, term: &str) -> Result<Vec<SearchHit>> {
        ensure!(!term.is_empty() && term.len() <= 512);
        let (predicate, query) = if term.chars().count() < 3 {
            ("instr(lower(body),lower(?1))>0", term.into())
        } else {
            (
                "chapter_fts MATCH ?1",
                format!("\"{}\"", term.replace('"', "\"\"")),
            )
        };
        let sql=format!("SELECT b.id,coalesce(o.title,b.title),f.ordinal,coalesce(s.title,''),f.paragraph,substr(body,max(1,instr(lower(body),lower(?3))-35),120)
 FROM chapter_fts f JOIN local_books b ON b.id=f.book_id JOIN spine_items s ON s.book_id=b.id AND s.ordinal=f.ordinal
 LEFT JOIN book_metadata_overrides o ON o.book_id=b.id WHERE {predicate} AND (?2 IS NULL OR b.id=?2) AND b.status!='taken_down' AND b.availability!='quarantine' AND (b.source_kind IN ('local','personal_cloud') OR (b.source_kind='reading_book' AND b.enrolled=1)) LIMIT 200");
        Ok(self
            .db
            .prepare(&sql)?
            .query_map(params![query, book, term], |r| {
                Ok(SearchHit {
                    book_id: r.get(0)?,
                    book_title: r.get(1)?,
                    chapter_index: r.get(2)?,
                    chapter_title: r.get(3)?,
                    paragraph_index: r.get(4)?,
                    snippet: r.get(5)?,
                    match_term: term.into(),
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }
    pub fn delete_book(&mut self, id: &str) -> Result<()> {
        let tx = self.db.transaction()?;
        detach_and_delete(&tx, id)?;
        tx.commit()?;
        self.finish_cleanup()
    }
    // The denial survives a crash even when a locked file prevents unlinking.
    pub fn purge_taken_down_book(&mut self, reference: &str) -> Result<()> {
        ensure!(self.scope != "device");
        self.db.execute("UPDATE local_books SET status='taken_down' WHERE source_kind='reading_book' AND coalesce(remote_ref,id)=?",[reference])?;
        self.finish_cleanup()
    }
    pub fn finish_cleanup(&self) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        let denied = tx
            .prepare(
                "SELECT id,coalesce(remote_ref,id) FROM local_books WHERE status='taken_down'",
            )?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (id, reference) in denied {
            for sql in [
                "DELETE FROM remote_cache WHERE root_ref=?1 OR remote_ref=?1",
                "DELETE FROM sync_outbox WHERE root_ref=?1",
                "DELETE FROM publications WHERE book_ref=?1",
            ] {
                for key in [&id, &reference] {
                    tx.execute(sql, [key])?;
                }
            }
            detach_and_delete(&tx, &id)?;
        }
        tx.commit()?;
        let paths = self
            .db
            .prepare("SELECT DISTINCT relative_path FROM pending_unlinks")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for rel in paths {
            let relative = Path::new(&rel);
            ensure!(
                relative
                    .components()
                    .all(|v| matches!(v, std::path::Component::Normal(_)))
                    && relative.components().count() > 1
            );
            ensure!(!relative.starts_with("migration"));
            let path = self.dir.join(relative);
            if path.try_exists()? {
                let dest = path.canonicalize()?;
                ensure!(
                    dest.starts_with(&self.dir)
                        && dest.parent() != Some(self.dir.as_path())
                        && !dest.starts_with(self.dir.join("migration"))
                        && !path.is_dir()
                );
                if !self.db.query_row("SELECT EXISTS(SELECT 1 FROM assets WHERE relative_path=?1 UNION SELECT 1 FROM cover_variants WHERE relative_path=?1)",[&rel],|r|r.get::<_,bool>(0))?{fs::remove_file(path)?;}
            }
            self.db
                .execute("DELETE FROM pending_unlinks WHERE relative_path=?", [rel])?;
        }
        self.db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")?;
        Ok(())
    }
}
