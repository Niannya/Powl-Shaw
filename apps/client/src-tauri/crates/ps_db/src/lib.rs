use anyhow::{Result, ensure};
use rusqlite::{Connection, Error as SqliteError, ErrorCode, OptionalExtension, params};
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeniedBook {
    pub book_ref: String,
    pub slug: Option<String>,
    pub reason: String,
    pub denied_at: String,
}

/// A socket can persist a denial without acquiring the foreground library
/// lock, running migrations, or attempting pending file deletions.
#[derive(PartialEq, Eq)]
pub struct DenialWriter {
    path: PathBuf,
    scope: String,
}
impl DenialWriter {
    pub fn record_taken_down(&self, reference: &str) -> Result<()> {
        let db =
            Connection::open_with_flags(&self.path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.execute_batch(BUSY_TIMEOUT)?;
        write_denial(&db, &self.scope, reference, None, "taken_down")
    }
}

fn write_denial(
    db: &Connection,
    scope: &str,
    reference: &str,
    slug: Option<&str>,
    reason: &str,
) -> Result<()> {
    ensure!(scope != "device" && !reference.is_empty() && !reason.is_empty());
    // This autocommit must survive a subsequent failure of UPDATE local_books.
    ensure!(db.is_autocommit());
    let written = db.execute(
        "INSERT INTO denied_books(account_scope,book_ref,slug,reason)
         SELECT scope,?2,coalesce(nullif(?3,''),(SELECT nullif(slug,'') FROM local_books
           WHERE source_kind='reading_book' AND coalesce(remote_ref,id)=?2)),?4
         FROM partition_identity WHERE scope=?1
         ON CONFLICT(account_scope,book_ref) DO UPDATE SET
           slug=coalesce(excluded.slug,denied_books.slug),
           reason=CASE WHEN denied_books.reason='taken_down' THEN 'taken_down' ELSE excluded.reason END,
           denied_at=excluded.denied_at",
        params![scope, reference, slug, reason],
    )?;
    ensure!(written == 1, "partition scope mismatch");
    Ok(())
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

const BUSY_TIMEOUT: &str = "PRAGMA busy_timeout = 3000";
const SQLITE_BUSY_SNAPSHOT: i32 = 517;

/// Cleanup committed, but the WAL still needs a truncating checkpoint.
#[derive(Debug)]
pub struct WalCheckpointBusy;

impl std::fmt::Display for WalCheckpointBusy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WAL checkpoint busy; cleanup must be retried")
    }
}

impl std::error::Error for WalCheckpointBusy {}

fn is_busy_snapshot(error: &anyhow::Error) -> bool {
    error.downcast_ref::<SqliteError>().is_some_and(|error| {
        matches!(
            error,
            SqliteError::SqliteFailure(error, _)
                if error.code == ErrorCode::DatabaseBusy
                    && error.extended_code == SQLITE_BUSY_SNAPSHOT
        )
    })
}

/// Also repair V3 databases imported by earlier builds. Capacitor's id is
/// the server bookId, while stable_identity remains the legacy sync key.
pub fn normalize_legacy_reading_refs(db: &Connection) -> Result<()> {
    db.execute(
        "UPDATE local_books SET slug=coalesce(nullif(trim(substr(remote_ref,9)),''),slug),
         remote_ref=id WHERE source_kind='reading_book' AND remote_ref GLOB 'reading:*'",
        [],
    )?;
    Ok(())
}

pub fn initialize(db: &Connection, scope: &str) -> Result<()> {
    let personal = scope == "device";
    ensure!(personal || scope.strip_prefix("acct:").is_some_and(safe_key));
    db.execute_batch(BUSY_TIMEOUT)?;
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
    // Upgrade existing V3 files under the same write transaction as the schema.
    // table_xinfo includes generated columns, unlike table_info.
    let has_column = |name: &str| {
        tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_xinfo('local_books') WHERE name=?)",
            [name],
            |r| r.get::<_, bool>(0),
        )
    };
    if !has_column("installed_revision")? {
        tx.execute_batch(
            "ALTER TABLE local_books ADD COLUMN installed_revision INTEGER
             GENERATED ALWAYS AS (content_revision) VIRTUAL",
        )?;
    }
    if !has_column("remote_revision")? {
        tx.execute_batch(
            "ALTER TABLE local_books ADD COLUMN remote_revision INTEGER NOT NULL DEFAULT 0;
             UPDATE local_books SET remote_revision=installed_revision WHERE source_kind='reading_book';",
        )?;
    }
    normalize_legacy_reading_refs(&tx)?;
    tx.execute_batch(include_str!("v3.sql"))?;
    // Keep the schema file stable while upgrading older FTS5 content tables
    // transactionally. The composite lookup is needed by chapter replacement
    // and the delete trigger must use the same content-table row ids.
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_chapter_fts_book_ordinal')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        tx.execute_batch(
            "DROP INDEX IF EXISTS idx_chapter_fts_book;
             CREATE INDEX idx_chapter_fts_book_ordinal ON chapter_fts_content(c0,c1);
             DROP TRIGGER drop_book_index;
             CREATE TRIGGER drop_book_index AFTER DELETE ON local_books
             BEGIN
               DELETE FROM chapter_fts WHERE rowid IN
                 (SELECT id FROM chapter_fts_content WHERE c0=OLD.id);
             END;",
        )?;
    }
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

pub fn index_chapter_fresh(
    db: &Connection,
    id: &str,
    ordinal: usize,
    text: &[String],
) -> Result<()> {
    let mut st = db.prepare_cached("INSERT INTO chapter_fts VALUES(?,?,?,?)")?;
    for (i, s) in text.iter().enumerate() {
        st.execute(params![id, ordinal, i, s])?;
    }
    Ok(())
}

pub fn index_chapter(db: &Connection, id: &str, ordinal: usize, text: &[String]) -> Result<()> {
    db.prepare_cached("DELETE FROM chapter_fts WHERE book_id=? AND ordinal=?")?
        .execute(params![id, ordinal])?;
    index_chapter_fresh(db, id, ordinal, text)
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

const SEARCH_LIMIT: usize = 200;

#[derive(Clone, Copy, Debug, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SearchDirection {
    Earlier,
    Later,
}

#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchCursor {
    pub chapter_index: usize,
    pub paragraph_index: usize,
    pub direction: SearchDirection,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    pub hits: Vec<SearchHit>,
    pub has_more: bool,
}

impl SearchPage {
    fn from_hits(mut hits: Vec<SearchHit>) -> Self {
        let has_more = hits.len() > SEARCH_LIMIT;
        hits.truncate(SEARCH_LIMIT);
        Self { hits, has_more }
    }
}

pub fn detach_and_delete(db: &Connection, id: &str) -> Result<()> {
    db.execute("INSERT OR IGNORE INTO pending_unlinks SELECT book_id,relative_path FROM assets WHERE book_id=?1 UNION SELECT book_id,relative_path FROM cover_variants WHERE book_id=?1",[id])?;
    if db.table_exists(None, "client_settings")? {
        let key = format!("memo:{id}");
        // A corrupt setting must not block a takedown, even for invalid UTF-8.
        let raw: Option<Vec<u8>> = db
            .query_row(
                "SELECT CAST(value AS BLOB) FROM client_settings WHERE key=? AND value IS NOT NULL",
                [&key],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(raw) = raw
            && let Ok(memo) = serde_json::from_slice::<String>(&raw)
            && !memo.trim().is_empty()
        {
            // The indexed ':'..';' range covers collision ids (':' + 32 hex
            // digits). Only a later import can save a new memo after deletion.
            db.execute(
                "WITH retired AS (
                   SELECT max(deleted_at) AS last_delete FROM mark_tombstones
                   WHERE id=?2 OR (id>=?2||':' AND id<?2||';' AND length(id)=length(?2)+33)
                 )
                 INSERT INTO marks(id,kind,note,anchor_state,visibility,origin_label,detached_at,updated_at)
                 SELECT CASE WHEN last_delete IS NOT NULL OR EXISTS(SELECT 1 FROM marks WHERE id=?2)
                             THEN ?2||':'||hex(randomblob(16)) ELSE ?2 END,
                        'book_note',?3,'detached','private_self',b.title,unixepoch()*1000,unixepoch()*1000
                 FROM retired LEFT JOIN local_books b ON b.id=?1
                 WHERE (last_delete IS NULL OR b.created_at>last_delete)
                   AND NOT EXISTS(
                     SELECT 1 FROM marks
                     WHERE (book_id=?1 OR id=?2 OR
                            (id>=?2||':' AND id<?2||';' AND length(id)=length(?2)+33))
                       AND coalesce(book_id,?1)=?1 AND owned=1 AND kind='book_note' AND note=?3
                   )",
                params![id, key, memo],
            )?;
        }
        db.execute(
            "DELETE FROM client_settings WHERE key IN
             ('cover:'||?1,'hide:'||?1,'finished:'||?1,'memo:'||?1)",
            [id],
        )?;
    }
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
            "SELECT value_json FROM golden_kv WHERE key='state_v1'
                 AND (instr(value_json,?1)>0 OR instr(value_json,'\\u')>0)",
            [id],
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

// Restore explicitly on both commit and rollback. Drop is a fallback for
// unwinding or a failed first attempt. FTS5 secure-delete stays on throughout.
struct RestoreSecureDelete<'a>(Option<&'a Connection>);

impl RestoreSecureDelete<'_> {
    fn restore(&mut self) -> Result<()> {
        if let Some(db) = self.0 {
            let mode: i64 = db.query_row("PRAGMA main.secure_delete=ON", [], |r| r.get(0))?;
            ensure!(mode == 1, "failed to restore secure_delete");
            self.0 = None;
        }
        Ok(())
    }
}

impl Drop for RestoreSecureDelete<'_> {
    fn drop(&mut self) {
        if let Err(error) = self.restore() {
            eprintln!("Failed to restore SQLite secure_delete: {error}");
        }
    }
}

impl Partition {
    /// A worker may attach to an initialized partition without running
    /// migration or pending file cleanup on every network request.
    pub fn attach(dir: &Path, scope: &str) -> Result<Self> {
        use rusqlite::OpenFlags;
        let file = if scope == "device" {
            "library.sqlite"
        } else {
            "account.sqlite"
        };
        let db = Connection::open_with_flags(
            dir.join(file),
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        db.execute_batch(BUSY_TIMEOUT)?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;")?;
        ensure!(
            db.query_row(
                "SELECT scope FROM partition_identity WHERE singleton=1",
                [],
                |r| r.get::<_, String>(0)
            )? == scope
        );
        Ok(Self {
            db,
            dir: dir.to_path_buf(),
            scope: scope.to_owned(),
        })
    }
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
        db.execute_batch(BUSY_TIMEOUT)?;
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
        // A normal reader opening the library need not truncate another
        // connection's WAL. A durable denial also covers a prior busy checkpoint
        // after all rows and pending_unlinks had already been removed.
        let needs_cleanup: bool = p.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pending_unlinks)
             OR EXISTS(SELECT 1 FROM local_books WHERE status='taken_down')
             OR EXISTS(SELECT 1 FROM denied_books WHERE account_scope=? AND reason='taken_down')",
            [&p.scope],
            |row| row.get(0),
        )?;
        if needs_cleanup {
            p.finish_cleanup()?;
        }
        Ok(p)
    }
    pub fn search(&self, book: Option<&str>, term: &str) -> Result<Vec<SearchHit>> {
        Ok(self.search_page(book, term, None)?.hits)
    }

    /// A cursor is exclusive and relative to one book. Both directions return
    /// the closest hits first. The last hit can be used as the next cursor.
    pub fn search_page(
        &self,
        book: Option<&str>,
        term: &str,
        cursor: Option<SearchCursor>,
    ) -> Result<SearchPage> {
        ensure!(
            cursor.is_none() || book.is_some(),
            "search cursor requires book"
        );
        ensure!(!term.is_empty() && term.len() <= 512);
        let short = term.chars().count() < 3;
        // Trigrams cannot narrow a one- or two-character query. Limit those
        // searches to this book's spine, with the same access rules as FTS.
        if let Some(id) = book.filter(|_| short) {
            let tx = self
                .db
                .is_autocommit()
                .then(|| self.db.unchecked_transaction())
                .transpose()?;
            let visible = self
                .db
                .prepare_cached(
                    "SELECT coalesce(o.title,b.title), NOT EXISTS(
                     SELECT 1 FROM spine_items WHERE book_id=?1 AND paragraphs_json IS NULL)
                 FROM local_books b LEFT JOIN book_metadata_overrides o ON o.book_id=b.id
                 WHERE b.id=?1 AND b.status!='taken_down' AND b.availability!='quarantine'
                 AND NOT EXISTS(SELECT 1 FROM removed_from_shelf WHERE book_id=b.id)
                 AND (b.source_kind IN ('local','personal_cloud') OR
                 (b.source_kind='reading_book' AND b.enrolled=1
                  AND NOT EXISTS(SELECT 1 FROM denied_local_books d WHERE d.id=b.id)))",
                )?
                .query_row([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))
                .optional()?;
            match visible {
                None => return Ok(SearchPage::from_hits(Vec::new())),
                Some((title, true)) => {
                    return self.search_book_spine_short(id, &title, term, cursor);
                }
                Some((_, false)) => drop(tx), // Legacy spines can lack the paragraph cache.
            }
        }
        let (predicate, query) = if short {
            ("instr(lower(body),lower(?1))>0", term.into())
        } else {
            (
                "chapter_fts MATCH ?1",
                format!("\"{}\"", term.replace('"', "\"\"")),
            )
        };
        let (comparison, order) = match cursor.map(|c| c.direction) {
            Some(SearchDirection::Earlier) => ("<", "DESC"),
            _ => (">", "ASC"),
        };
        // Only fixed SQL fragments are interpolated. Apply the cursor before
        // the limit so a late selection can still see its nearest neighbors.
        let sql = format!(
            "SELECT b.id,coalesce(o.title,b.title),f.ordinal,coalesce(s.title,''),f.paragraph,
                    substr(body,max(1,instr(lower(body),lower(?3))-35),120)
             FROM chapter_fts f JOIN local_books b ON b.id=f.book_id
             JOIN spine_items s ON s.book_id=b.id AND s.ordinal=f.ordinal
             LEFT JOIN book_metadata_overrides o ON o.book_id=b.id
             WHERE {predicate} AND (?2 IS NULL OR b.id=?2)
             AND (?4 IS NULL OR (f.ordinal,f.paragraph) {comparison} (?4,?5))
             AND b.status!='taken_down' AND b.availability!='quarantine'
             AND NOT EXISTS(SELECT 1 FROM removed_from_shelf WHERE book_id=b.id)
             AND (b.source_kind IN ('local','personal_cloud') OR (b.source_kind='reading_book'
                  AND b.enrolled=1 AND NOT EXISTS(SELECT 1 FROM denied_local_books d WHERE d.id=b.id)))
             ORDER BY b.id,f.ordinal {order},f.paragraph {order},f.rowid {order} LIMIT ?6"
        );
        let hits = self
            .db
            .prepare_cached(&sql)?
            .query_map(
                params![
                    query,
                    book,
                    term,
                    cursor.map(|c| c.chapter_index),
                    cursor.map(|c| c.paragraph_index),
                    SEARCH_LIMIT + 1
                ],
                |r| {
                    Ok(SearchHit {
                        book_id: r.get(0)?,
                        book_title: r.get(1)?,
                        chapter_index: r.get(2)?,
                        chapter_title: r.get(3)?,
                        paragraph_index: r.get(4)?,
                        snippet: r.get(5)?,
                        match_term: term.into(),
                    })
                },
            )?
            .collect::<rusqlite::Result<_>>()?;
        Ok(SearchPage::from_hits(hits))
    }

    fn search_book_spine_short(
        &self,
        book_id: &str,
        book_title: &str,
        term: &str,
        cursor: Option<SearchCursor>,
    ) -> Result<SearchPage> {
        let matcher = ShortMatcher::new(term);
        let earlier = cursor.is_some_and(|c| c.direction == SearchDirection::Earlier);
        let sql = if earlier {
            "SELECT ordinal,coalesce(title,''),paragraphs_json FROM spine_items
             WHERE book_id=?1 AND ordinal<=?2 ORDER BY ordinal DESC"
        } else {
            "SELECT ordinal,coalesce(title,''),paragraphs_json FROM spine_items
             WHERE book_id=?1 AND ordinal>=?2 ORDER BY ordinal"
        };
        let mut st = self.db.prepare_cached(sql)?;
        let mut rows = st.query(params![book_id, cursor.map_or(0, |c| c.chapter_index)])?;
        let mut hits = Vec::new();
        while let Some(r) = rows.next()? {
            let ordinal: usize = r.get(0)?;
            let chapter_title: String = r.get(1)?;
            let raw_json: String = r.get(2)?;
            if !matcher.may_match_json(&raw_json) {
                continue;
            }
            let paragraphs: Vec<String> = serde_json::from_str(&raw_json)?;
            let here = cursor.filter(|c| c.chapter_index == ordinal);
            let len = paragraphs.len();
            let range = match here {
                Some(c) if earlier => 0..c.paragraph_index.min(len),
                Some(c) => c.paragraph_index.saturating_add(1).min(len)..len,
                None => 0..len,
            };
            for i in 0..range.len() {
                let para_idx = if earlier {
                    range.end - 1 - i
                } else {
                    range.start + i
                };
                let body = &paragraphs[para_idx];
                if let Some(byte_idx) = matcher.find(body) {
                    hits.push(SearchHit {
                        book_id: book_id.to_owned(),
                        book_title: book_title.to_owned(),
                        chapter_index: ordinal,
                        chapter_title: chapter_title.clone(),
                        paragraph_index: para_idx,
                        snippet: extract_snippet(body, byte_idx),
                        match_term: term.to_owned(),
                    });
                    if hits.len() > SEARCH_LIMIT {
                        return Ok(SearchPage::from_hits(hits));
                    }
                }
            }
        }
        Ok(SearchPage::from_hits(hits))
    }

    pub fn delete_book(&mut self, id: &str) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        // Quarantined imports can have incomplete fingerprints. Keep the fast
        // personal cleanup path, but never sync a removal for that identity.
        let sync_removal = if self.scope == "device" {
            tx.query_row(
                "SELECT availability!='quarantine'
                    AND NOT EXISTS(SELECT 1 FROM quarantine WHERE book_id=?1)
                 FROM local_books WHERE id=?1 AND source_kind IN ('local','personal_cloud')",
                [id],
                |r| r.get::<_, bool>(0),
            )
            .optional()?
        } else {
            None
        };
        let personal = sync_removal.is_some();
        let mut restore = RestoreSecureDelete(personal.then_some(&self.db));
        let deletion = (|| -> Result<()> {
            if personal {
                tx.execute_batch("PRAGMA main.secure_delete=OFF")?;
            }
            detach_and_delete(&tx, id)?;
            if sync_removal == Some(true) {
                tx.execute(
                    "INSERT INTO preferences(target_kind,target_id,key,value_json)
                     VALUES('book',?,'shelf.removed','true')",
                    [id],
                )?;
            }
            tx.commit()?;
            Ok(())
        })();
        if let Err(error) = restore.restore() {
            if let Err(deletion_error) = deletion {
                return Err(
                    deletion_error.context(format!("secure_delete restoration failed: {error}"))
                );
            }
            return Err(error);
        }
        deletion?;
        if !personal {
            return self.finish_cleanup();
        }
        self.unlink_pending(Some(id))?;
        // A reader may still hold a snapshot. Leave any remaining WAL frames
        // for a later checkpoint instead of waiting for that reader.
        self.db
            .query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(()))?;
        Ok(())
    }
    pub fn denial_writer(&self) -> Result<DenialWriter> {
        ensure!(self.scope != "device");
        Ok(DenialWriter {
            path: self.dir.join("account.sqlite"),
            scope: self.scope.clone(),
        })
    }

    pub fn record_denied_book(
        &self,
        reference: &str,
        slug: Option<&str>,
        reason: &str,
    ) -> Result<()> {
        write_denial(&self.db, &self.scope, reference, slug, reason)
    }

    pub fn clear_denied_book(&self, reference: &str) -> Result<()> {
        ensure!(self.scope != "device");
        self.db.execute(
            "DELETE FROM denied_books WHERE account_scope=? AND book_ref=?",
            params![self.scope, reference],
        )?;
        Ok(())
    }

    /// A read grant may lift an enrollment denial, but must never cancel an
    /// unfinished copyright purge, including one left by an earlier process.
    pub fn clear_access_denial(&self, reference: &str) -> Result<()> {
        ensure!(self.scope != "device");
        self.db.execute(
            "DELETE FROM denied_books WHERE account_scope=? AND book_ref=? AND reason='access_denied'",
            params![self.scope, reference],
        )?;
        ensure!(!self.is_book_denied(reference)?, "book purge pending");
        Ok(())
    }

    pub fn is_book_denied(&self, reference: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM denied_books WHERE account_scope=?1 AND book_ref=?2
             UNION ALL SELECT 1 FROM local_books b WHERE b.scope_key=?1 AND b.source_kind='reading_book'
             AND (b.id=?2 OR b.remote_ref=?2) AND (b.status='taken_down'
             OR EXISTS(SELECT 1 FROM denied_local_books d WHERE d.id=b.id)))",
            params![self.scope, reference],
            |row| row.get(0),
        )?)
    }

    pub fn list_denied_books(&self) -> Result<Vec<DeniedBook>> {
        Ok(self
            .db
            .prepare(
                "SELECT book_ref,slug,reason,denied_at FROM denied_books
                 WHERE account_scope=? ORDER BY book_ref",
            )?
            .query_map([&self.scope], |row| {
                Ok(DeniedBook {
                    book_ref: row.get(0)?,
                    slug: row.get(1)?,
                    reason: row.get(2)?,
                    denied_at: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }

    // The denial survives a crash even when a locked file prevents unlinking.
    pub fn purge_taken_down_book(&mut self, reference: &str) -> Result<()> {
        self.record_denied_book(reference, None, "taken_down")?;
        self.db.execute("UPDATE local_books SET status='taken_down' WHERE source_kind='reading_book' AND coalesce(remote_ref,id)=?",[reference])?;
        self.finish_cleanup()?;
        self.clear_denied_book(reference)
    }
    pub fn finish_cleanup(&self) -> Result<()> {
        let mut committed = false;
        for attempt in 0..3 {
            let phase = (|| -> Result<()> {
                let tx = self.db.unchecked_transaction()?;
                let denied = tx
                    .prepare(
                        "SELECT id,coalesce(remote_ref,id) FROM local_books WHERE status='taken_down'
                         OR id IN (SELECT id FROM denied_local_books WHERE reason='taken_down')",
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
                Ok(())
            })();
            match phase {
                Ok(()) => {
                    committed = true;
                    break;
                }
                Err(error) if is_busy_snapshot(&error) && attempt < 2 => continue,
                Err(error) => return Err(error),
            }
        }
        ensure!(committed, "cleanup transaction did not commit");
        self.unlink_pending(None)?;
        let busy: i64 = self
            .db
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
        if busy != 0 {
            return Err(WalCheckpointBusy.into());
        }
        Ok(())
    }

    fn unlink_pending(&self, book_id: Option<&str>) -> Result<()> {
        let sql = if book_id.is_some() {
            "SELECT relative_path FROM pending_unlinks WHERE book_id=?"
        } else {
            "SELECT DISTINCT relative_path FROM pending_unlinks"
        };
        let paths = self
            .db
            .prepare(sql)?
            .query_map(rusqlite::params_from_iter(book_id), |r| {
                r.get::<_, String>(0)
            })?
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
                let in_use: bool = self.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM assets WHERE relative_path=?1)
                     OR EXISTS(SELECT 1 FROM cover_variants WHERE relative_path=?1)",
                    [&rel],
                    |r| r.get(0),
                )?;
                if !in_use {
                    fs::remove_file(path)?;
                }
            }
            if let Some(id) = book_id {
                self.db.execute(
                    "DELETE FROM pending_unlinks WHERE book_id=? AND relative_path=?",
                    [id, &rel],
                )?;
            } else {
                self.db
                    .execute("DELETE FROM pending_unlinks WHERE relative_path=?", [rel])?;
            }
        }
        Ok(())
    }
}

struct ShortMatcher<'a> {
    term: &'a str,
    lower: Option<String>,
    can_precheck_json: bool,
}

impl<'a> ShortMatcher<'a> {
    fn new(term: &'a str) -> Self {
        let lower = if term.bytes().any(|b| b.is_ascii_alphabetic()) {
            Some(term.to_ascii_lowercase())
        } else {
            None
        };
        let can_precheck_json = term.bytes().all(|b| b >= 0x20 && b != b'"' && b != b'\\');
        Self {
            term,
            lower,
            can_precheck_json,
        }
    }

    fn may_match_json(&self, raw_json: &str) -> bool {
        if !self.can_precheck_json {
            return true;
        }
        if raw_json.contains("\\u") {
            return true;
        }
        self.find(raw_json).is_some()
    }

    fn find(&self, haystack: &str) -> Option<usize> {
        match &self.lower {
            Some(needle_lower) => find_ascii_ci(haystack, needle_lower),
            None => haystack.find(self.term),
        }
    }
}

fn find_ascii_ci(haystack: &str, needle_lower: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle_lower.as_bytes();
    if n.is_empty() {
        return Some(0);
    }
    if n.len() > h.len() {
        return None;
    }
    let first = n[0];
    let last = h.len() - n.len();
    for i in 0..=last {
        if h[i].to_ascii_lowercase() == first
            && h[i + 1..i + n.len()]
                .iter()
                .zip(&n[1..])
                .all(|(a, b)| a.to_ascii_lowercase() == *b)
        {
            return Some(i);
        }
    }
    None
}

fn extract_snippet(body: &str, match_byte_idx: usize) -> String {
    let start_byte = body[..match_byte_idx]
        .char_indices()
        .rev()
        .nth(34)
        .map_or(0, |(idx, _)| idx);
    body[start_byte..].chars().take(120).collect()
}

#[cfg(test)]
mod cursor_tests {
    use super::*;

    #[test]
    fn nearest_hits_precede_the_cap_in_both_directions() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let p = Partition::open(temp.path(), "device")?;
        let tx = p.db.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
             VALUES('b','local','b','Book','TXT',0)",
            [],
        )?;
        let lines = vec!["match".to_owned(); SEARCH_LIMIT + 1];
        // Deliberately insert chapters in reverse order.
        for chapter in (0..3usize).rev() {
            tx.execute(
                "INSERT INTO spine_items(id,book_id,ordinal,kind,title,href,fts_rowid,paragraphs_json)
                 VALUES(?1,'b',?2,'chapter',?1,?1,?2+1,?3)",
                params![
                    format!("c{chapter}"),
                    chapter,
                    serde_json::to_string(&lines)?
                ],
            )?;
            index_chapter_fresh(&tx, "b", chapter, &lines)?;
        }
        tx.commit()?;
        let cursor = |chapter_index, paragraph_index, direction| {
            Some(SearchCursor {
                chapter_index,
                paragraph_index,
                direction,
            })
        };
        use SearchDirection::{Earlier, Later};
        let before = cursor(1, 0, Earlier);
        assert!(p.search_page(None, "match", before).is_err());
        for term in ["m", "ma", "match"] {
            let page = p.search_page(Some("b"), term, before)?;
            assert!(page.has_more);
            assert_eq!(page.hits.len(), SEARCH_LIMIT);
            assert_eq!(page.hits[0].chapter_index, 0);
            assert_eq!(page.hits[0].paragraph_index, SEARCH_LIMIT);
            let last = page.hits.last().unwrap();
            let rest = p.search_page(
                Some("b"),
                term,
                cursor(last.chapter_index, last.paragraph_index, Earlier),
            )?;
            assert!(!rest.has_more);
            assert_eq!(rest.hits.len(), 1);
            assert_eq!(rest.hits[0].paragraph_index, 0);
            let after = p.search_page(Some("b"), term, cursor(1, SEARCH_LIMIT - 1, Later))?;
            assert!(after.has_more);
            assert_eq!(after.hits[0].paragraph_index, SEARCH_LIMIT);
            assert_eq!(after.hits[1].chapter_index, 2);
            assert_eq!(after.hits[1].paragraph_index, 0);
            let exact = p.search_page(Some("b"), term, cursor(2, 0, Later))?;
            assert_eq!(exact.hits.len(), SEARCH_LIMIT);
            assert!(!exact.has_more);
            assert!(
                p.search_page(Some("b"), term, cursor(0, 0, Earlier))?
                    .hits
                    .is_empty()
            );
        }
        p.db.execute(
            "UPDATE spine_items SET paragraphs_json=NULL WHERE ordinal=2",
            [],
        )?;
        let legacy = p.search_page(Some("b"), "ma", before)?;
        assert!(legacy.has_more);
        assert_eq!(legacy.hits[0].paragraph_index, SEARCH_LIMIT);
        p.db.execute("UPDATE local_books SET availability='quarantine'", [])?;
        for term in ["m", "match"] {
            let hidden = p.search_page(Some("b"), term, before)?;
            assert!(hidden.hits.is_empty() && !hidden.has_more);
        }
        Ok(())
    }
}
