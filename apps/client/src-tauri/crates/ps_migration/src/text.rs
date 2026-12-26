//! V2 stores text in the spine, a chapter asset, or a per-book SQLite index.
//! Recover only the matching partition's readable chapters. Never copy old
//! virtual-table shadow pages into the new per-paragraph index.
use super::*;
use rusqlite::{OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::{io::Read, path::Component};

pub(super) const VERSION: &str = "paragraph-index-v1";
type ChapterText = (Option<String>, Vec<String>);
fn parse(raw: &str) -> Option<(String, Vec<String>)> {
    let clean = ps_reader_host::sanitize(raw);
    let lines = ps_reader_host::illustrated_lines(&clean)
        .into_iter()
        .map(|(line, _)| line)
        .collect::<Vec<_>>();
    (!lines.is_empty()).then_some((clean, lines))
}
const MAX_CHAPTER: u64 = 32 << 20;

fn legacy_index(dir: &Path, id: &str) -> Option<Connection> {
    if !ps_db::safe_key(id) {
        return None;
    }
    let folder = dir.join("indexes");
    let path = folder.join(format!("{id}.fts.sqlite"));
    if folder.is_symlink() || !path.is_file() || path.is_symlink() {
        return None;
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF")
        .ok()?;
    if db.table_exists(None, "install_pending").ok()? {
        return None;
    }
    Some(db)
}

struct Asset {
    relative: String,
    size: u64,
    mime: String,
    digest: String,
}
impl Asset {
    fn read(&self, dir: &Path, book: &str, href: &str) -> Option<ChapterText> {
        let relative = Path::new(&self.relative);
        if !ps_db::safe_key(book)
            || self.size > MAX_CHAPTER
            || !relative
                .components()
                .all(|c| matches!(c, Component::Normal(_)))
        {
            return None;
        }
        let folder = dir.join("books").join(book);
        let path = dir.join(relative);
        if dir.join("books").is_symlink()
            || folder.is_symlink()
            || path.is_symlink()
            || path.parent() != Some(folder.as_path())
            || !path.is_file()
        {
            return None;
        }
        let mut bytes = Vec::new();
        fs::File::open(path)
            .ok()?
            .take(self.size + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() as u64 != self.size {
            return None;
        }
        let hash = format!("{:x}", Sha256::digest(&bytes));
        if self.digest != hash && self.digest != format!("sha256:{hash}:{}", self.size) {
            return None;
        }
        match self.mime.as_str() {
            "application/json" => {
                let chapter: Chapter = serde_json::from_slice(&bytes).ok()?;
                (chapter.id == href).then_some((None, chapter.paragraphs))
            }
            "text/html" | "application/xhtml+xml" => {
                parse(std::str::from_utf8(&bytes).ok()?).map(|(html, lines)| (Some(html), lines))
            }
            _ => None,
        }
    }
}

fn recover(db: &Connection, dir: &Path, scope: &str) -> Result<()> {
    let missing=db.prepare("SELECT s.book_id,s.ordinal FROM spine_items s JOIN local_books b ON b.id=s.book_id
        WHERE s.kind='chapter' AND b.availability='ready' AND b.status!='taken_down'
        AND (b.source_kind IN ('local','personal_cloud') OR (b.source_kind='reading_book' AND b.enrolled=1 AND NOT EXISTS(SELECT 1 FROM denied_local_books d WHERE d.id=b.id)))
        AND NOT EXISTS(SELECT 1 FROM quarantine q WHERE q.book_id=b.id)
        AND CASE WHEN json_valid(s.paragraphs_json) THEN json_array_length(s.paragraphs_json)=0 ELSE 1 END
        ORDER BY s.book_id,s.ordinal")?
        .query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut current = String::new();
    let mut index = None;
    let mut source = db.prepare(
        "SELECT s.href,s.fts_rowid,s.html,s.asset_id,a.relative_path,a.size,a.mime,a.digest
        FROM spine_items s LEFT JOIN assets a ON a.id=s.asset_id AND a.book_id=s.book_id
        AND a.kind='chapter_html' AND a.state='ready'
        WHERE s.book_id=? AND s.ordinal=?",
    )?;
    for (book, ordinal) in missing {
        let (href, rowid, html, attached, asset) =
            source.query_row(params![book, ordinal], |r| {
                let asset = if let Some(relative) = r.get::<_, Option<String>>(4)? {
                    Some(Asset {
                        relative,
                        size: r.get::<_, i64>(5)? as u64,
                        mime: r.get(6)?,
                        digest: r.get(7)?,
                    })
                } else {
                    None
                };
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?.is_some(),
                    asset,
                ))
            })?;
        let text = if let Some(html) = html.filter(|s| !s.is_empty()) {
            parse(&html).map(|(html, lines)| (Some(html), lines))
        } else if let Some(asset) = asset {
            asset.read(dir, &book, &href)
        } else if scope == "device" && !attached {
            // An index is only a last resort for personal text. Never resurrect
            // revoked account data or override a missing or mismatched asset.
            if current != book {
                index = legacy_index(dir, &book);
                current.clone_from(&book);
            }
            index
                .as_ref()
                .and_then(|d| {
                    d.query_row(
                        "SELECT body FROM fts WHERE rowid=? AND length(CAST(body AS BLOB))<=?",
                        params![rowid, MAX_CHAPTER],
                        |r| r.get::<_, String>(0),
                    )
                    .ok()
                })
                .map(|body| {
                    (
                        None,
                        body.split('\n')
                            .map(|s| s.trim_end_matches('\r').to_owned())
                            .collect(),
                    )
                })
        } else {
            None
        };
        if let Some((html, lines)) = text.filter(|(_, lines)| !lines.is_empty()) {
            db.execute("UPDATE spine_items SET paragraphs_json=?1,html=?2,stable_chapter_key=coalesce(stable_chapter_key,href)
                WHERE book_id=?3 AND ordinal=?4",params![serde_json::to_string(&lines)?,html,book,ordinal])?;
        }
    }
    Ok(())
}

pub(super) fn indexed(db: &Connection) -> Result<bool> {
    Ok(db
        .query_row(
            "SELECT detail FROM migration_receipts WHERE stage='VERIFY'",
            [],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten()
        .as_deref()
        == Some(VERSION))
}

pub(super) fn repair(db: &Connection, dir: &Path, scope: &str) -> Result<()> {
    if indexed(db)? {
        return Ok(());
    }
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON")?;
    let tx = db.unchecked_transaction()?;
    recover(&tx, dir, scope)?;
    tx.execute_batch("WITH indexed AS MATERIALIZED (
        SELECT DISTINCT book_id,ordinal FROM chapter_fts
      )
      INSERT INTO chapter_fts(book_id,ordinal,paragraph,body)
      SELECT s.book_id,s.ordinal,j.key,j.value FROM spine_items s JOIN local_books b ON b.id=s.book_id
        LEFT JOIN indexed i ON i.book_id=s.book_id AND i.ordinal=s.ordinal
        JOIN json_each(CASE WHEN json_valid(s.paragraphs_json) THEN s.paragraphs_json ELSE '[]' END) j
      WHERE s.kind='chapter' AND j.type='text' AND typeof(j.key)='integer' AND i.book_id IS NULL
        AND b.availability='ready' AND b.status!='taken_down'
        AND (b.source_kind IN ('local','personal_cloud') OR (b.source_kind='reading_book' AND b.enrolled=1 AND NOT EXISTS(SELECT 1 FROM denied_local_books d WHERE d.id=b.id)))
        AND NOT EXISTS(SELECT 1 FROM quarantine q WHERE q.book_id=b.id);")?;
    if scope == "device" {
        tx.execute_batch("CREATE TABLE IF NOT EXISTS client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
           INSERT OR IGNORE INTO client_settings(key,value)
           SELECT 'memo:'||m.book_id,json_quote(m.note) FROM marks m
           JOIN local_books b ON b.id=m.book_id WHERE m.kind='book_note' AND m.owned=1 AND m.state='active'
           AND m.id='memo:'||m.book_id AND m.note IS NOT NULL AND b.availability!='quarantine';")?;
    }
    verify(&tx)?;
    receipt(&tx, "VERIFY", VERSION)?;
    tx.commit()?;
    Ok(())
}
