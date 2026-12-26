use super::{Client, text};
use anyhow::{Context, Result, ensure};
use ps_db::Partition;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value as V, json};
use std::collections::HashSet;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

fn custom_font(key: &str) -> bool {
    key.len() == 32 && key.bytes().all(|b| b.is_ascii_hexdigit())
}

fn validate_typography(patch: &V) -> Result<()> {
    for (field, value) in patch.as_object().context("book typography")? {
        let valid = match field.as_str() {
            "fontFamily" => value.as_str().is_some_and(|key| {
                matches!(
                    key,
                    "default"
                        | "genryumin"
                        | "fangsong"
                        | "wenkai"
                        | "system_sans"
                        | "system_serif"
                ) || custom_font(key)
            }),
            "fontSizePx" => matches!(value.as_u64(), Some(13..=28)),
            "lineHeight" => value.as_f64().is_some_and(|v| (1.0..=3.0).contains(&v)),
            "marginLevel" => matches!(value.as_str(), Some("compact" | "standard" | "wide")),
            "layoutMode" => matches!(value.as_str(), Some("horizontal" | "vertical-rl")),
            "pageTurnAnimation" => {
                matches!(value.as_str(), Some("cover" | "slide" | "none" | "scroll"))
            }
            "spreadColumns" => matches!(value.as_u64(), Some(1 | 2)),
            "usePublisherStyles" => value.is_boolean(),
            _ => false,
        };
        ensure!(valid, "invalid book typography");
    }
    Ok(())
}

fn typography(p: &Partition, book: &str, patch: Option<&V>) -> Result<V> {
    let Some(patch) = patch else {
        let stored: Option<String> =
            p.db.query_row(
                "SELECT value_json FROM preferences
             WHERE target_kind='book' AND target_id=? AND key='typography.v1'",
                [book],
                |row| row.get(0),
            )
            .optional()?;
        return Ok(match stored {
            Some(data) => serde_json::from_str(&data)?,
            None => V::Null,
        });
    };
    if patch.is_null() {
        p.db.execute(
            "DELETE FROM preferences WHERE target_kind='book' AND target_id=? AND key='typography.v1'",
            [book],
        )?;
        return Ok(V::Null);
    }
    validate_typography(patch)?;
    // Keep the merge and its revision in the same statement. An empty patch
    // opts in to per-book settings while still inheriting every global field.
    let data: String = p.db.query_row(
        "INSERT INTO preferences(target_kind,target_id,key,value_json)
         VALUES('book',?,'typography.v1',?)
         ON CONFLICT(scope_key,target_kind,target_id,key) DO UPDATE SET
         value_json=json_patch(preferences.value_json,excluded.value_json),
         revision=preferences.revision+1 RETURNING value_json",
        params![book, patch.to_string()],
        |row| row.get(0),
    )?;
    Ok(serde_json::from_str(&data)?)
}

impl Client {
    pub(super) fn book_typography(&self, book: &str, patch: Option<&V>) -> Result<V> {
        let p = self.part(book)?;
        let tx = patch.map(|_| p.db.unchecked_transaction()).transpose()?;
        let mut prefs = typography(p, book, patch)?;
        // A removed local font must not keep overriding the global font choice.
        if let Some(key) = prefs["fontFamily"].as_str().filter(|key| custom_font(key)) {
            let prefix = format!("{key}_");
            let present = std::fs::read_dir(self.personal.dir.join("fonts")).is_ok_and(|files| {
                files.flatten().any(|file| {
                    file.file_name().to_string_lossy().starts_with(&prefix)
                        && file.file_type().is_ok_and(|kind| kind.is_file())
                })
            });
            if !present && let Some(fields) = prefs.as_object_mut() {
                fields.remove("fontFamily");
                fields.remove("usePublisherStyles");
            }
        }
        if let Some(tx) = tx {
            let reference = Self::readable_book_ref(p, book)?.context("book unavailable")?;
            // A frame can precede its durable tombstone. Serialize the final
            // check and commit with the same gate used by the frame handler.
            let _gate = if p.scope == "device" {
                None
            } else {
                ensure!(!p.is_book_denied(book)?, "book unavailable");
                Some(crate::remote::lock_readable(
                    &self.reconciler,
                    book,
                    &reference,
                )?)
            };
            tx.commit()?;
        } else {
            self.ensure_readable(p, book)?;
        }
        Ok(prefs)
    }

    pub(super) fn book_journey(&self, book: &str, cursor: &V) -> Result<V> {
        let p = self.part(book)?;
        let summary = journey(p, book, cursor)?;
        self.ensure_readable(p, book)?;
        Ok(summary)
    }
}

fn timestamp(ms: i64) -> Result<String> {
    Ok(OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000)?.format(&Rfc3339)?)
}

fn recent_sessions(p: &Partition, book: &str) -> Result<Vec<V>> {
    // Sort by end so even overlapping intervals are merged. A raw LIMIT would
    // truncate a continuous read split into many five-minute credits.
    let mut stmt = p.db.prepare(
        "SELECT started_at,ended_at,credited_seconds FROM reading_sessions
         WHERE book_id=? AND credited_seconds>0 ORDER BY ended_at DESC",
    )?;
    let mut rows = stmt.query([book])?;
    let mut intervals: Vec<(i64, i64, i64)> = Vec::with_capacity(3);
    while let Some(row) = rows.next()? {
        let start: i64 = row.get(0)?;
        let end: i64 = row.get(1)?;
        let seconds: i64 = row.get(2)?;
        if let Some(last) = intervals.last_mut()
            && last.0.saturating_sub(end) <= 300_000
        {
            last.0 = last.0.min(start);
            last.2 += seconds;
        } else if intervals.len() == 3 {
            break;
        } else {
            intervals.push((start, end, seconds));
        }
    }
    intervals
        .into_iter()
        .map(|(start, end, seconds)| {
            Ok(json!({"startedAt":timestamp(start)?, "endedAt":timestamp(end)?, "seconds":seconds}))
        })
        .collect()
}

fn journey(p: &Partition, book: &str, cursor: &V) -> Result<V> {
    let (round, seconds): (i64, i64) = p.db.query_row(
        "SELECT coalesce(r.reading_round,1),
                (SELECT coalesce(sum(credited_seconds),0) FROM reading_sessions WHERE book_id=b.id)
         FROM local_books b LEFT JOIN reading_progress r ON r.book_id=b.id WHERE b.id=?",
        [book],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let (marks, notes): (i64, i64) = p.db.query_row(
        "SELECT count(*) FILTER (WHERE kind='highlight'),
                count(*) FILTER (WHERE length(trim(note))>0)
         FROM marks WHERE book_id=? AND owned=1 AND state='active'
         AND kind IN ('highlight','note','book_note')",
        [book],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let (total, completed): (i64, i64) = p.db.query_row(
        "SELECT count(*),count(c.chapter_key) FROM spine_items s
         LEFT JOIN chapter_completions c ON c.book_id=s.book_id AND c.reading_round=?2
           AND c.chapter_key=coalesce(s.stable_chapter_key,s.href)
         WHERE s.book_id=?1",
        params![book, round],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let mut result = json!({
        "bookId":book, "totalCreditedSeconds":seconds, "recentSessions":recent_sessions(p, book)?,
        "markCount":marks, "noteCount":notes, "chaptersTotal":total, "chaptersCompleted":completed
    });
    if !cursor.is_null() {
        let offset = cursor.as_i64().filter(|n| *n >= 0).context("cursor")?;
        let mut stmt = p.db.prepare(
            "SELECT s.ordinal,coalesce(s.stable_chapter_key,s.href),coalesce(s.title,''),
                    c.chapter_key IS NOT NULL
             FROM spine_items s
             LEFT JOIN chapter_completions c ON c.book_id=s.book_id AND c.reading_round=?2
               AND c.chapter_key=coalesce(s.stable_chapter_key,s.href)
             WHERE s.book_id=?1 ORDER BY s.ordinal LIMIT 40 OFFSET ?3",
        )?;
        let items = stmt
            .query_map(params![book, round, offset], |row| {
                Ok(
                    json!({"index":row.get::<_,i64>(0)?, "key":row.get::<_,String>(1)?,
                      "title":row.get::<_,String>(2)?, "completed":row.get::<_,bool>(3)?}),
                )
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let next = offset + items.len() as i64;
        result["chapterItems"] = V::Array(items);
        result["nextCursor"] = json!((next < total).then_some(next));
    }
    Ok(result)
}

fn wish_item(item: &V) -> Result<V> {
    ensure!(matches!(
        text(item, "sourceKind")?,
        "coreading" | "booklist" | "salon_collection" | "salon_work"
    ));
    let mut result = json!({});
    for field in ["key", "sourceKind", "sourceId", "title", "createdAt"] {
        let value = text(item, field)?;
        ensure!(!value.trim().is_empty() && value.len() <= 4096);
        result[field] = json!(value);
    }
    for field in ["author", "workSlug", "postId", "bookId"] {
        if !item[field].is_null() {
            let value = text(item, field)?;
            ensure!(value.len() <= 2048);
            result[field] = json!(value);
        }
    }
    Ok(result)
}

fn wishlist_storage_key(item: &V) -> Result<String> {
    let tuple = [
        text(item, "sourceKind")?,
        text(item, "sourceId")?,
        text(item, "title")?,
        item["author"].as_str().unwrap_or_default(),
        item["workSlug"].as_str().unwrap_or_default(),
        item["postId"].as_str().unwrap_or_default(),
        item["bookId"].as_str().unwrap_or_default(),
    ];
    Ok(format!("wishlist.v2:{}", serde_json::to_string(&tuple)?))
}

// Resolve remote references, local ids and slugs in one pass, including
// tombstones whose book has already been purged from the account partition.
fn denied_references(p: &Partition) -> Result<HashSet<String>> {
    let mut denied = HashSet::new();
    let mut stmt = p.db.prepare(
        "SELECT book_ref,slug,NULL FROM denied_books WHERE account_scope=?1
         UNION ALL SELECT id,remote_ref,slug FROM local_books
         WHERE source_kind='reading_book' AND scope_key=?1 AND
         (status='taken_down' OR id IN (SELECT id FROM denied_local_books))",
    )?;
    let mut rows = stmt.query([&p.scope])?;
    while let Some(row) = rows.next()? {
        for i in 0..3 {
            if let Some(key) = row.get::<_, Option<String>>(i)? {
                denied.insert(key);
            }
        }
    }
    Ok(denied)
}

impl Client {
    pub(super) fn wishlist(&self, input: Option<&V>) -> Result<V> {
        let Some(p) = &self.account else {
            return Ok(json!([]));
        };
        let tx = p.db.unchecked_transaction()?;
        let legacy = tx
            .prepare("SELECT key,value FROM client_settings WHERE key GLOB 'wishlist.v1:*'")?
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (old_key, raw) in legacy {
            let Ok(item) = serde_json::from_str::<V>(&raw) else {
                continue;
            };
            let Ok(item) = wish_item(&item) else {
                continue;
            };
            let key = wishlist_storage_key(&item)?;
            tx.execute(
                "INSERT OR IGNORE INTO client_settings(key,value) VALUES(?,?)",
                params![key, item.to_string()],
            )?;
            tx.execute("DELETE FROM client_settings WHERE key=?", [old_key])?;
        }
        if let Some(input) = input {
            let item = &input["item"];
            let item = wish_item(item)?;
            let key = wishlist_storage_key(&item)?;
            match text(input, "action")? {
                "add" => {
                    ensure!(tx.query_row(
                        "SELECT julianday(?) IS NOT NULL",
                        [text(&item, "createdAt")?],
                        |row| row.get::<_, bool>(0),
                    )?);
                    tx.execute(
                        "INSERT OR IGNORE INTO client_settings(key,value) VALUES(?,?)",
                        params![key, item.to_string()],
                    )?;
                }
                "remove" => {
                    tx.execute("DELETE FROM client_settings WHERE key=?", [key])?;
                    tx.execute(
                        "DELETE FROM client_settings WHERE key=?",
                        [format!("wishlist.v1:{}", text(&item, "key")?)],
                    )?;
                }
                _ => anyhow::bail!("wish action"),
            }
        }

        let denied = denied_references(p)?;
        let mut visible = Vec::new();
        let mut revoked = Vec::new();
        {
            let mut stmt = tx.prepare(
                "SELECT key,value FROM client_settings WHERE key GLOB 'wishlist.v2:*'
                 ORDER BY julianday(json_extract(value,'$.createdAt')) DESC,key",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let item: V = serde_json::from_str(&row.get::<_, String>(1)?)?;
                let blocked =
                    |id: &str| denied.contains(id) || self.reconciler.lock().unwrap().denied(id);
                if item["bookId"].as_str().is_some_and(blocked)
                    || (item["sourceKind"] == "coreading" && blocked(text(&item, "sourceId")?))
                {
                    revoked.push(row.get::<_, String>(0)?);
                } else {
                    visible.push(item);
                }
            }
        }
        for key in revoked {
            tx.execute("DELETE FROM client_settings WHERE key=?", [key])?;
        }
        tx.commit()?;
        Ok(V::Array(visible))
    }
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;

    #[test]
    fn journey_merges_credits_before_limiting_and_pages_the_current_round() -> Result<()> {
        let root = tempfile::tempdir()?;
        let p = Partition::open(&root.path().join("personal"), "device")?;
        p.db.execute_batch(
            "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
             VALUES('b','local','local:b','Book','EPUB',0);
             WITH RECURSIVE chapters(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM chapters WHERE i<40)
             INSERT INTO spine_items(id,book_id,ordinal,kind,href,stable_chapter_key,fts_rowid)
             SELECT 's'||i,'b',i,'chapter','c'||i,'k'||i,i+1 FROM chapters;
             INSERT INTO marks(id,book_id,kind,note,updated_at,owned) VALUES
             ('mine','b','highlight','note',0,1),('other','b','highlight','other',0,0),
             ('plain','b','highlight',NULL,0,1);",
        )?;
        p.complete("b", "k0", true)?;
        p.next_round("b")?;
        p.complete("b", "k40", true)?;
        for start in [0, 1_000_000, 2_639_999, 3_000_000, 3_360_000, 3_720_000] {
            p.record_session(&start.to_string(), "b", start, 60)?;
        }
        let summary = journey(&p, "b", &V::Null)?;
        assert!(summary.get("chapterItems").is_none());
        assert_eq!(summary["totalCreditedSeconds"], 360);
        assert_eq!(summary["recentSessions"].as_array().unwrap().len(), 3);
        assert_eq!(summary["recentSessions"][0]["seconds"], 180);
        assert_eq!(summary["markCount"], 2);
        assert_eq!(summary["noteCount"], 1);
        assert_eq!(summary["chaptersTotal"], 41);
        assert_eq!(summary["chaptersCompleted"], 1);
        let first = journey(&p, "b", &json!(0))?;
        assert_eq!(first["chapterItems"][0]["completed"], false);
        assert_eq!(first["nextCursor"], 40);
        let last = journey(&p, "b", &first["nextCursor"])?;
        assert_eq!(last["chapterItems"][0]["key"], "k40");
        assert_eq!(last["chapterItems"][0]["completed"], true);
        assert!(last["nextCursor"].is_null());
        assert!(journey(&p, "b", &json!(-1)).is_err());
        Ok(())
    }

    #[test]
    fn account_settings_and_wishes_obey_reading_access() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().to_owned();
        let library = ps_db::Library::open(&root, "reader")?;
        let mut c = Client {
            personal: library.personal,
            account: Some(library.account),
            vault: ps_keystore::native::SystemStore,
            root,
            host: Default::default(),
            sessions: Default::default(),
            reconciler: Default::default(),
            epoch: Default::default(),
            verified: false,
        };
        let p = c.account.as_ref().unwrap();
        super::super::prepare(p)?;
        p.db.execute_batch(
            "INSERT INTO local_books(id,remote_ref,source_kind,stable_identity,title,format,
                                     created_at,enrolled,status,slug)
             VALUES('b','ref','reading_book','reading:slug','Book','COREADING',0,1,'concluded','slug');",
        )?;
        assert!(c.book_typography("b", None)?.is_null());
        c.book_typography("b", Some(&json!({"fontSizePx":20})))?;
        c.book_typography("b", Some(&json!({"layoutMode":"vertical-rl"})))?;
        assert!(typography(&c.personal, "b", None)?.is_null());
        assert!(
            c.book_typography("b", Some(&json!({"fontSizePx":99})))
                .is_err()
        );
        assert!(
            c.book_typography("b", Some(&json!({"dayPaper":"warm"})))
                .is_err()
        );
        assert_eq!(
            c.book_typography("b", None)?,
            json!({"fontSizePx":20,"layoutMode":"vertical-rl"})
        );
        // Simulate a denial after each SQL mutation but before the final check.
        let original = c.book_typography("b", None)?;
        for (event, patch) in [("UPDATE", json!({"fontSizePx":21})), ("DELETE", V::Null)] {
            p.db.execute_batch(&format!(
                "CREATE TEMP TRIGGER deny_patch AFTER {event} ON preferences BEGIN
                    INSERT INTO denied_books(account_scope,book_ref,reason)
                    SELECT scope_key,remote_ref,'taken_down' FROM local_books WHERE id='b';
                 END;"
            ))?;
            let error = c.book_typography("b", Some(&patch)).unwrap_err();
            assert_eq!(error.to_string(), "book unavailable");
            p.db.execute_batch("DROP TRIGGER deny_patch")?;
            assert_eq!(c.book_typography("b", None)?, original);
        }
        assert!(c.book_typography("b", Some(&V::Null))?.is_null());
        assert!(c.book_typography("b", None)?.is_null());

        let add = json!({"action":"add","item":{"sourceKind":"coreading","sourceId":"ref",
            "key":"coreading:ref","title":"Book","createdAt":"2026-01-02T03:04:05Z"}});
        c.wishlist(Some(&add))?;
        assert_eq!(c.wishlist(Some(&add))?, json!([add["item"]]));
        p.record_denied_book("ref", Some("slug"), "taken_down")?;
        assert!(c.book_typography("b", Some(&json!({}))).is_err());
        assert!(c.book_journey("b", &V::Null).is_err());
        assert_eq!(c.wishlist(None)?, json!([]));
        assert_eq!(c.wishlist(Some(&add))?, json!([]));
        c.account = None;
        assert_eq!(c.wishlist(Some(&add))?, json!([]));
        Ok(())
    }
}
