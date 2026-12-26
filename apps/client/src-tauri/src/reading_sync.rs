//! Local commits never depend on connectivity. Only this account partition's
//! foreground worker seals time batches and consumes the PowlShaw outbox.
use crate::commands::{Client, id, text};
use crate::remote::{ReadingAccess, SharedAccess, lock_readable};
use anyhow::{Context, Result, ensure};
use ps_api_client::{ApiClient, HttpFailure, read_json};
use ps_db::Partition;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value as V, json};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering::SeqCst},
    },
    time::Duration,
};

const POSITION: &str = "reading/sync";
const TIME: &str = "reading/time";
const MARK: &str = "reading/bookmarks";
const OVERVIEW: &str = "reading/overview";
const PAGE_SIZE: usize = 100;

#[derive(Debug, PartialEq)]
struct Book {
    scope: String,
    key: String,
    reference: String,
    slug: String,
    revision: i64,
    chapters: u64,
    created: i64,
}

impl Book {
    fn load(p: &Partition, key: &str) -> Result<Self> {
        ensure!(p.scope.starts_with("acct:"));
        let b = p.db.query_row(
            "SELECT coalesce(remote_ref,id),slug,installed_revision,created_at,
                    (SELECT count(*) FROM spine_items WHERE book_id=b.id)
             FROM local_books b WHERE id=? AND scope_key=? AND source_kind='reading_book'
               AND NOT EXISTS(SELECT 1 FROM denied_local_books d WHERE d.id=b.id)
             AND enrolled=1 AND availability='ready' AND status IN ('active','recruiting','concluded')",
            params![key,p.scope], |r| Ok(Self {
                scope:p.scope.clone(),key:key.into(),reference:r.get(0)?,slug:r.get(1)?,revision:r.get(2)?,
                created:r.get(3)?,chapters:r.get(4)?,
            }),
        )?;
        ensure!(b.chapters > 0 && !b.slug.is_empty() && b.revision >= 0);
        Ok(b)
    }

    // Finish every SQLite check before taking the live gate. With a WAL
    // IMMEDIATE transaction the writer reservation is already ours at commit.
    fn guard<'a>(
        &self,
        p: &Partition,
        live: &'a SharedAccess,
    ) -> Result<std::sync::MutexGuard<'a, ReadingAccess>> {
        ensure!(
            Book::load(p, &self.key)? == *self
                && p.book_revisions(&self.reference)?
                    .is_some_and(|r| r.remote_revision <= r.installed_revision),
            "reading scope changed"
        );
        let gate = lock_readable(live, &self.key, &self.reference)?;
        gate.check_revision(&self.scope, &self.reference, self.revision as u64)?;
        Ok(gate)
    }

    fn verify(&self, info: &V) -> Result<()> {
        ensure!(
            info["bookRef"] == self.reference
                && info["bookSlug"] == self.slug
                && info["contentRevision"] == self.revision
                && info["chapterCount"] == self.chapters
                && info["enrolled"] == true
                && matches!(
                    info["status"].as_str(),
                    Some("active" | "recruiting" | "concluded")
                ),
            "reading edition changed"
        );
        Ok(())
    }

    fn chapter(&self, p: &Partition, input: &V) -> Result<u64> {
        let idx = number(input, "chapterIndex")?;
        let key = text(input, "chapterKey")?;
        ensure!(idx < self.chapters && p.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM spine_items WHERE book_id=? AND ordinal=? AND coalesce(stable_chapter_key,href)=?)",
            params![self.key,idx,key],|r|r.get::<_,bool>(0))?);
        Ok(idx)
    }

    fn queue(&self, p: &Partition, route: &str, entity: &str, mut body: V) -> Result<String> {
        let op = id();
        body["bookSlug"] = json!(self.slug);
        body["operationId"] = json!(op);
        // Replacing an intent allocates a NEW receipt id. An in-flight ACK
        // can only delete its own row, never a subsequent toggle or save.
        if route != TIME {
            p.db.execute("DELETE FROM sync_outbox WHERE channel='powlshaw' AND root_ref=? AND op=? AND entity_ref=?",
                params![self.key,route,entity])?;
        }
        p.db.execute("INSERT INTO sync_outbox(operation_id,channel,root_ref,entity_ref,op,payload_json,expected_revision,state)
            VALUES(?,'powlshaw',?,?,?,?,?,'pending')",
            params![op,self.key,entity,route,body.to_string(),self.revision])?;
        Ok(op)
    }
}

fn number(v: &V, k: &str) -> Result<u64> {
    v[k].as_u64()
        .filter(|n| *n <= 9_007_199_254_740_991)
        .context("invalid reading number")
}

fn locator(index: u64, paragraph: u64, offset: u64) -> V {
    json!({"chapterIndex":index+1,"paragraphIndex":paragraph,"offsetUtf16":offset})
}

fn local_locator(b: &Book, wire: &V) -> Result<V> {
    let chapter = number(wire, "chapterIndex")?;
    ensure!((1..=b.chapters).contains(&chapter));
    let mut out = wire.clone();
    out["chapterIndex"] = json!(chapter - 1);
    out["offset"] = json!(number(wire, "offsetUtf16")?);
    number(wire, "paragraphIndex")?;
    if let Some(ratio) = wire.get("scrollRatio") {
        ensure!((0.0..=1.0).contains(&ratio.as_f64().context("ratio")?));
    }
    Ok(out)
}

fn rank(v: &V) -> (u64, u64, u64) {
    (
        v["chapterIndex"].as_u64().unwrap_or(0),
        v["paragraphIndex"].as_u64().unwrap_or(0),
        v["offsetUtf16"].as_u64().unwrap_or(0),
    )
}

fn preserve_time_offset(target: &mut V, prior: &V) {
    let target_chapter = target["chapterIndex"]
        .as_u64()
        .and_then(|n| n.checked_sub(1));
    let same_anchor = target_chapter == prior["chapterIndex"].as_u64()
        && target["paragraphIndex"] == prior["paragraphIndex"];
    let target_offset = target["offsetUtf16"].as_u64().unwrap_or(0);
    let prior_offset = prior["offsetUtf16"]
        .as_u64()
        .or_else(|| prior["offset"].as_u64())
        .unwrap_or(0);
    if same_anchor && target_offset == 0 && prior_offset > 0 {
        target["offsetUtf16"] = json!(prior_offset);
    }
}

fn put_position(p: &Partition, b: &Book, current: &V, furthest: &V, stamp: i64) -> Result<()> {
    let (index, paragraph, _) = rank(furthest);
    p.db.execute("INSERT INTO reading_progress(book_id,current_locator,furthest_locator,furthest_index,furthest_offset,updated_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(book_id) DO UPDATE SET current_locator=excluded.current_locator,
        furthest_locator=excluded.furthest_locator,furthest_index=excluded.furthest_index,
        furthest_offset=excluded.furthest_offset,updated_at=excluded.updated_at",
        params![b.key,current.to_string(),furthest.to_string(),index,paragraph,stamp])?;
    Ok(())
}

fn prior(p: &Partition, key: &str) -> Result<(V, V)> {
    let row =
        p.db.query_row(
            "SELECT current_locator,furthest_locator FROM reading_progress WHERE book_id=?",
            [key],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                ))
            },
        )
        .optional()?
        .unwrap_or_default();
    let parse = |s: Option<String>| -> Result<V> {
        Ok(s.as_deref()
            .map(serde_json::from_str)
            .transpose()?
            .unwrap_or(V::Null))
    };
    Ok((parse(row.0)?, parse(row.1)?))
}

fn wire(local: &V) -> V {
    let (idx, para, offset) = rank(local);
    let mut value = locator(idx, para, offset);
    if let Some(ratio) = local.get("scrollRatio") {
        value["scrollRatio"] = ratio.clone();
    }
    value
}

fn write_transaction(p: &Partition) -> rusqlite::Result<rusqlite::Transaction<'_>> {
    rusqlite::Transaction::new_unchecked(&p.db, rusqlite::TransactionBehavior::Immediate)
}

#[cfg(test)]
fn save(p: &Partition, key: &str, input: &V) -> Result<()> {
    save_account(p, key, input, &SharedAccess::default())
}

pub(crate) fn save_account(
    p: &Partition,
    key: &str,
    input: &V,
    access: &SharedAccess,
) -> Result<()> {
    let b = Book::load(p, key)?;
    let tx = write_transaction(p)?;
    drop(b.guard(p, access)?);
    let idx = b.chapter(p, input)?;
    let now = (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
    let (old, mut far) = prior(p, key)?;
    // A timer or an older reader can report chapter-only progress. Preserve
    // any finer position received from another device in that chapter.
    let mut current = if old["chapterIndex"] == idx && input.get("paragraphIndex").is_none() {
        wire(&old)
    } else {
        locator(
            idx,
            input["paragraphIndex"].as_u64().unwrap_or(0),
            input["offsetUtf16"].as_u64().unwrap_or(0),
        )
    };
    if let Some(ratio) = input.get("scrollRatio") {
        current["scrollRatio"] = ratio.clone();
    }
    let local = local_locator(&b, &current)?;
    if far.is_null() || rank(&local) > rank(&far) || rank(&far).0 >= b.chapters {
        far = local.clone();
    }
    // With no prior position, a first-page timer is not a request to
    // rewind a different device. The time-only reply can restore its resume.
    let initial_timer = old.is_null()
        && idx == 0
        && input.get("paragraphIndex").is_none()
        && input.get("scrollRatio").is_none();
    let moved = !initial_timer && local != old;
    if moved || input["completedChapterKey"].is_string() {
        put_position(p, &b, &local, &far, now)?;
        if let Some(k) = input["completedChapterKey"].as_str() {
            p.complete(key, k, true)?;
        }
        let completed=p.db.prepare(
            "SELECT s.ordinal+1 FROM chapter_completions c JOIN spine_items s ON s.book_id=c.book_id
             AND coalesce(s.stable_chapter_key,s.href)=c.chapter_key
             JOIN reading_progress r ON r.book_id=c.book_id AND r.reading_round=c.reading_round
             WHERE c.book_id=? ORDER BY s.ordinal LIMIT 2000")?
            .query_map([key],|r|r.get::<_,u64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        b.queue(
            p,
            POSITION,
            "position",
            json!({"currentLocator":current,"furthestLocator":wire(&far),
            "chapterCompletions":completed,"readingTimeIntervals":[]}),
        )?;
    }
    tx.execute(
        "UPDATE local_books SET last_opened_at=? WHERE id=?",
        params![now, key],
    )?;
    let seconds = input["elapsedSeconds"].as_u64().unwrap_or(0).min(86400);
    if seconds > 0 {
        record_time(p, &b, now / 1000, seconds as i64)?;
    }
    let _gate = b.guard(p, access)?;
    tx.commit()?;
    Ok(())
}

fn record_time(p: &Partition, b: &Book, end: i64, seconds: i64) -> Result<()> {
    let last: i64 = p.db.query_row(
        "SELECT coalesce(max(ended_at)/1000,0) FROM reading_sessions WHERE book_id=?",
        [&b.key],
        |r| r.get(0),
    )?;
    let mut start = (end - seconds).max(last);
    while start < end {
        let length = (end - start).min(300);
        let session = id();
        p.record_session(&session, &b.key, start * 1000, length as u32)?;
        p.db.execute(
            "UPDATE reading_sessions SET sync_state=? WHERE id=?",
            params![format!("reading:{}", b.revision), session],
        )?;
        start += length;
    }
    Ok(())
}

#[cfg(test)]
fn toggle(p: &Partition, key: &str, input: &V) -> Result<bool> {
    toggle_account(p, key, input, &SharedAccess::default())
}

pub(crate) fn toggle_account(
    p: &Partition,
    key: &str,
    input: &V,
    access: &SharedAccess,
) -> Result<bool> {
    let b = Book::load(p, key)?;
    let tx = write_transaction(p)?;
    drop(b.guard(p, access)?);
    let idx = b.chapter(p, input)?;
    let chapter = text(input, "chapterKey")?;
    let (add, paragraph, offset) = if let Some(requested) = input.get("bookmarkId") {
        // A stale drawer selection must not become an add or target a sibling.
        let Some(old) = requested.as_str().filter(|id| !id.is_empty()) else {
            return Ok(false);
        };
        if tx.execute(
            "DELETE FROM bookmarks WHERE id=? AND book_id=? AND chapter_index=? AND chapter_key=?",
            params![old, key, idx, chapter],
        )? == 0
        {
            return Ok(false);
        }
        // Both local and imported IDs carry the original sync locator. Only
        // pre-sync chapter bookmarks lack the prefix and represent paragraph 0.
        let (par, off) = if let Some(encoded) = old.strip_prefix("rb:") {
            let (par, rest) = encoded.split_once(':').context("bookmark paragraph")?;
            let (off, suffix) = rest.split_once(':').context("bookmark offset")?;
            ensure!(!suffix.is_empty(), "bookmark id");
            (par.parse::<u64>()?, off.parse::<u64>()?)
        } else {
            (0, 0)
        };
        (false, par, off)
    } else {
        let coordinate = |key| input.get(key).map_or(Ok(0), |_| number(input, key));
        let par = coordinate("paragraphIndex")?;
        let off = if !input["startUtf16"].is_null() {
            number(input, "startUtf16")?
        } else if !input["offsetUtf16"].is_null() {
            number(input, "offsetUtf16")?
        } else {
            0
        };
        // The server stores one bookmark per paragraph. A repeated add is idempotent.
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM bookmarks WHERE book_id=? AND chapter_index=?
             AND (instr(id,?)=1 OR (?=0 AND instr(id,'rb:')<>1)))",
            params![key, idx, format!("rb:{par}:"), par],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(true);
        }
        tx.execute(
            "INSERT INTO bookmarks(id,book_id,chapter_index,chapter_key,chapter_title,excerpt,created_at)
             VALUES(?,?,?,?,?,?,unixepoch()*1000)",
            params![
                format!("rb:{par}:{off}:{}", id()),
                key,
                idx,
                chapter,
                text(input, "chapterTitle")?,
                text(input, "excerpt")?
            ],
        )?;
        (true, par, off)
    };
    b.queue(
        p,
        MARK,
        &format!("{idx}:{paragraph}"),
        json!({"desiredState":add,"locator":locator(idx,paragraph,offset)}),
    )?;
    reset_scan(p, key)?;
    let _gate = b.guard(p, access)?;
    tx.commit()?;
    Ok(add)
}

// A bounded time batch is frozen before any HTTP I/O.
fn seal_time(p: &Partition, b: &Book, access: &SyncAccess) -> Result<()> {
    let tx = write_transaction(p)?;
    ensure!(Book::load(p, &b.key)? == *b);
    if !pending(p, b, TIME, 1)?.is_empty() {
        return Ok(());
    }
    // Each ps_db session is at most 300s. Twelve fit both the 3600s
    // aggregate and 24-interval limits, even without unioning overlaps.
    let rows = tx
        .prepare(
            "SELECT id,started_at/1000,ended_at/1000 FROM reading_sessions
        WHERE book_id=? AND scope_key=? AND sync_state IN ('pending',?)
        AND started_at>=0 AND ended_at-started_at BETWEEN 1000 AND 300000
        ORDER BY started_at,id LIMIT 12",
        )?
        .query_map(
            params![b.key, p.scope, format!("reading:{}", b.revision)],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.is_empty() {
        return Ok(());
    }
    let mut spans: Vec<(i64, i64)> = Vec::new();
    for &(_, start, end) in &rows {
        if let Some(prev) = spans.last_mut()
            && start <= prev.1
        {
            prev.1 = prev.1.max(end);
        } else {
            spans.push((start, end));
        }
    }
    let spans: Vec<_> = spans
        .into_iter()
        .map(|(start, end)| json!({"startSec":start,"endSec":end}))
        .collect();
    // The compatible time-only endpoint returns the actor's absolute
    // seconds AND resume state. V3's creditedSeconds is a delta, not a total.
    let batch = b.queue(p, TIME, "time", json!({"spans":spans}))?;
    for (session, _, _) in rows {
        tx.execute(
            "UPDATE reading_sessions SET sync_state=? WHERE id=?",
            params![batch, session],
        )?;
    }
    access.commit(p, b, tx)
}

fn pending(p: &Partition, b: &Book, route: &str, limit: u32) -> Result<Vec<V>> {
    let rows =
        p.db.prepare(
            "SELECT operation_id,payload_json FROM sync_outbox
        WHERE channel='powlshaw' AND scope_key=? AND root_ref=? AND op=?
        AND expected_revision=? AND state='pending' ORDER BY rowid LIMIT ?",
        )?
        .query_map(params![p.scope, b.key, route, b.revision, limit], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(|(id, data)| {
            let body: V = serde_json::from_str(&data)?;
            ensure!(body["operationId"] == id && body["bookSlug"] == b.slug);
            Ok(body)
        })
        .collect()
}

fn epoch_ms(p: &Partition, iso: &str) -> Result<i64> {
    Ok(p.db.query_row(
        "SELECT CAST(round(unixepoch(?,'subsec')*1000) AS INTEGER)",
        [iso],
        |r| r.get(0),
    )?)
}

fn time_snapshot(p: &Partition, reply: &V) -> Result<V> {
    ensure!(reply["ok"] == true);
    let cur = number(reply, "currentChapterIndex")?;
    let far = number(reply, "lastChapterIndex")?;
    ensure!(cur > 0 && far > 0);
    let mut current = locator(cur - 1, number(reply, "currentScrollParagraph")?, 0);
    current["scrollRatio"] = reply["currentScrollRatio"].clone();
    Ok(json!({"currentLocator":current,
        "furthestLocator":locator(far-1,number(reply,"lastScrollParagraph")?,0),
        "chapterCompletions":reply["completedChapterIndices"],
        "revision":epoch_ms(p,text(reply,"updatedAt")?)?,
        "readingSeconds":number(reply,"readingSeconds")?,"timeOnly":true}))
}

// A server timestamp orders position snapshots. content_revision identifies
// the edition, and is never compared to a timestamp.
fn merge(p: &Partition, b: &Book, snapshot: &V) -> Result<()> {
    let revision = number(snapshot, "revision")?;
    let stream = format!("reading:{}", b.key);
    let (seq, seconds) =
        p.db.query_row(
            "SELECT seq,coalesce(json_extract(checkpoint_json,'$.seconds'),0) FROM sync_cursors
         WHERE channel='powlshaw' AND stream_ref=? AND epoch=?",
            params![stream, b.revision],
            |r| Ok((r.get::<_, u64>(0)?, r.get::<_, u64>(1)?)),
        )
        .optional()?
        .unwrap_or_default();
    let total = match snapshot.get("readingSeconds") {
        Some(_) => seconds.max(number(snapshot, "readingSeconds")?),
        None => seconds,
    };
    let dirty = !pending(p, b, POSITION, 1)?.is_empty();
    let mut applied = seq;
    if (revision > seq || seq == 0) && !dirty {
        let (old_current, old) = prior(p, &b.key)?;
        let mut current_wire = snapshot["currentLocator"].clone();
        let mut far_wire = snapshot["furthestLocator"].clone();
        if snapshot["timeOnly"] == true {
            preserve_time_offset(&mut current_wire, &old_current);
            preserve_time_offset(&mut far_wire, &old);
        }
        let current = local_locator(b, &current_wire)?;
        let mut far = local_locator(b, &far_wire)?;
        if !old.is_null() && rank(&old).0 < b.chapters && rank(&old) > rank(&far) {
            far = old;
        }
        if rank(&current) > rank(&far) {
            far = current.clone()
        }
        let completed = snapshot["chapterCompletions"]
            .as_array()
            .context("completions")?;
        ensure!(
            completed.len() <= 2000
                && completed
                    .iter()
                    .all(|v| v.as_u64().is_some_and(|ch| (1..=b.chapters).contains(&ch)))
        );
        put_position(p, b, &current, &far, i64::try_from(revision)?)?;
        p.db.execute("INSERT OR IGNORE INTO chapter_completions(book_id,reading_round,chapter_key,completed_at)
            SELECT s.book_id,r.reading_round,coalesce(s.stable_chapter_key,s.href),?
            FROM json_each(?) j JOIN spine_items s ON s.book_id=? AND s.ordinal=j.value-1
            JOIN reading_progress r ON r.book_id=s.book_id",
            params![revision,snapshot["chapterCompletions"].to_string(),b.key])?;
        applied = revision;
    }
    p.db.execute("INSERT INTO sync_cursors(channel,stream_ref,epoch,seq,checkpoint_json)
        VALUES('powlshaw',?,?,?,?) ON CONFLICT(channel,scope_key,stream_ref)
        DO UPDATE SET epoch=excluded.epoch,seq=excluded.seq,checkpoint_json=excluded.checkpoint_json",
        params![stream,b.revision,applied,json!({"seconds":total}).to_string()])?;
    Ok(())
}

// Do not invent session dates on device B or upload synthetic sessions.
// Use the larger per-book total until pending intervals have been reconciled.
pub(crate) fn additional_seconds(p: &Partition) -> Result<u64> {
    Ok(p.db.query_row("WITH local AS (
        SELECT book_id,sum(credited_seconds) AS seconds FROM reading_sessions GROUP BY book_id)
        SELECT coalesce(sum(max(0,json_extract(c.checkpoint_json,'$.seconds')-coalesce(l.seconds,0))),0)
        FROM local_books b JOIN sync_cursors c ON c.channel='powlshaw' AND c.stream_ref='reading:'||b.id
        AND c.epoch=b.installed_revision LEFT JOIN local l ON l.book_id=b.id
        WHERE b.source_kind='reading_book' AND b.status<>'taken_down' AND b.enrolled=1 AND b.availability='ready'",
        [],|r|r.get(0))?)
}

fn ack(p: &Partition, b: &Book, route: &str, body: &V, reply: &V) -> Result<()> {
    let operation = text(body, "operationId")?;
    if p.db.execute(
        "DELETE FROM sync_outbox WHERE channel='powlshaw' AND operation_id=? AND root_ref=?
        AND expected_revision=? AND op=?",
        params![operation, b.key, b.revision, route],
    )? == 0
    {
        return Ok(());
    }
    match route {
        TIME => {
            let snapshot = time_snapshot(p, reply)?;
            merge(p, b, &snapshot)?;
            p.db.execute(
                "UPDATE reading_sessions SET sync_state='synced' WHERE book_id=? AND sync_state=?",
                params![b.key, operation],
            )?;
        }
        POSITION => {
            ensure!(reply["bookSlug"] == b.slug);
            number(reply, "creditedSeconds")?;
            merge(p, b, reply)?;
        }
        MARK => {
            ensure!(reply["bookmarked"].is_boolean() && reply["bookmarked"] == body["desiredState"])
        }
        _ => anyhow::bail!("unsupported operation"),
    }
    Ok(())
}

// Bookmark pagination and worker scheduling.
fn bookmark_checkpoint(p: &Partition, b: &Book) -> Result<V> {
    let state: Option<String> =
        p.db.query_row(
            "SELECT checkpoint_json FROM sync_cursors
        WHERE channel='powlshaw' AND stream_ref=? AND epoch=?",
            params![format!("bookmarks:{}", b.key), b.revision],
            |r| r.get(0),
        )
        .optional()?;
    Ok(match state {
        Some(raw) => serde_json::from_str(&raw)?,
        None => json!({"generation":id(),"cursor":null}),
    })
}

fn reset_scan(p: &Partition, key: &str) -> Result<()> {
    p.db.execute(
        "DELETE FROM sync_cursors WHERE channel='powlshaw' AND stream_ref=?",
        [format!("bookmarks:{key}")],
    )?;
    Ok(())
}

// Mark and sweep one bounded page per pass. A partial traversal may add
// rows, but can never infer a deletion. Any local toggle restarts the scan.
fn import_marks(p: &Partition, b: &Book, state: &V, page: &V) -> Result<()> {
    if !pending(p, b, MARK, 1)?.is_empty() {
        return Ok(());
    }
    let generation = text(state, "generation")?;
    let items = page["items"].as_array().context("bookmark page")?;
    ensure!(items.len() <= PAGE_SIZE);
    for item in items {
        let loc = local_locator(b, &item["locator"])?;
        let (idx, para, offset) = rank(&loc);
        let created = epoch_ms(p, text(item, "createdAt")?)?;
        let reference = text(item, "bookmarkRef")?;
        ensure!(!reference.is_empty());
        let prefix = format!("rb:{para}:");
        let key = format!("{prefix}{offset}:{generation}:{reference}");
        // Treat a pre-sync chapter-only bookmark as paragraph zero.
        p.db.execute(
            "DELETE FROM bookmarks WHERE book_id=? AND chapter_index=? AND
            (instr(id,?)=1 OR (?=0 AND instr(id,'rb:')<>1))",
            params![b.key, idx, prefix, para],
        )?;
        ensure!(p.db.execute("INSERT INTO bookmarks(id,book_id,chapter_index,chapter_key,chapter_title,excerpt,created_at)
            SELECT ?,book_id,ordinal,coalesce(stable_chapter_key,href),coalesce(title,''),
              coalesce(substr(json_extract(paragraphs_json,'$['||?||']'),1,120),''),?
            FROM spine_items WHERE book_id=? AND ordinal=?",
            params![key,para,created,b.key,idx])?==1);
    }
    reset_scan(p, &b.key)?;
    let next = page.get("nextCursor").context("bookmark cursor")?;
    if next.is_null() {
        p.db.execute(
            "DELETE FROM bookmarks WHERE book_id=? AND instr(id,'rb:')=1 AND instr(id,?)=0",
            params![b.key, format!(":{generation}:")],
        )?;
    } else {
        ensure!(
            !items.is_empty()
                && next != &state["cursor"]
                && next["sortKey"].is_string()
                && next["id"].is_string()
        );
        p.db.execute(
            "INSERT INTO sync_cursors(channel,stream_ref,epoch,seq,checkpoint_json)
            VALUES('powlshaw',?,?,0,?)",
            params![
                format!("bookmarks:{}", b.key),
                b.revision,
                json!({"generation":generation,"cursor":next}).to_string()
            ],
        )?;
    }
    Ok(())
}

#[derive(Default)]
struct SyncAccess {
    epoch: Arc<AtomicU64>,
    generation: u64,
    live: SharedAccess,
}

impl SyncAccess {
    fn current(&self) -> bool {
        self.epoch.load(SeqCst) == self.generation
    }

    fn guard(&self, b: &Book) -> Result<std::sync::MutexGuard<'_, ReadingAccess>> {
        let gate = lock_readable(&self.live, &b.key, &b.reference)?;
        gate.check_revision(&b.scope, &b.reference, b.revision as u64)?;
        ensure!(self.current(), "reading scope changed");
        Ok(gate)
    }

    fn commit(&self, p: &Partition, b: &Book, tx: rusqlite::Transaction<'_>) -> Result<()> {
        // On any rejection the transaction drops (and rolls back) after the guard.
        let _gate = b.guard(p, &self.live)?;
        ensure!(self.current(), "reading scope changed");
        tx.commit()?;
        Ok(())
    }
}

fn http(
    api: &ApiClient,
    method: &str,
    path: &str,
    body: &V,
    access: &SyncAccess,
    b: &Book,
) -> Result<V> {
    let mut request = api
        .request(method, &format!("/api/mobile/{path}"))?
        .timeout(Duration::from_secs(8));
    if path != TIME {
        request = request.header("X-PowlShaw-Client-Api", "v3");
    }
    if method == "GET" {
        for (key, value) in body.as_object().context("query")? {
            if !value.is_null() {
                let value = value
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| value.to_string());
                request = request.query(&[(key, value)]);
            }
        }
    } else {
        request = request.json(body);
    }
    // Recheck after serialization. Never hold the frame handler's mutex over I/O.
    drop(access.guard(b)?);
    let mut result = read_json(request.send()?, 1 << 20)?;
    ensure!(result["ok"] == true);
    if path == TIME {
        return Ok(result);
    }
    ensure!(result["version"] == "v3" && result["data"].is_object());
    Ok(result["data"].take())
}

fn ensure_active(p: &Partition, b: &Book, access: &SyncAccess) -> Result<()> {
    ensure!(
        access.current() && Book::load(p, &b.key)? == *b,
        "reading scope changed"
    );
    drop(access.guard(b)?);
    Ok(())
}

fn preflight(p: &Partition, b: &Book, info: &V) -> Result<()> {
    // Pending work belongs to the installed text. Never replay old anchors on a new edition.
    ensure!(
        p.book_revisions(&b.reference)?
            .is_some_and(|r| r.remote_revision <= r.installed_revision),
        "reading edition changed"
    );
    b.verify(info)?;
    // A library reset may have removed the local position while offline.
    p.db.execute(
        "DELETE FROM sync_outbox WHERE channel='powlshaw' AND root_ref=?1 AND op=?2
        AND NOT EXISTS(SELECT 1 FROM reading_progress WHERE book_id=?1)",
        params![b.key, POSITION],
    )?;
    let Some(snapshot) = info.get("viewerProgress").filter(|v| !v.is_null()) else {
        return Ok(());
    };
    // A newer Web resume wins over an offline save. Keep the local
    // completion set for a merge-only upload, with a new operation id.
    if let Some(body) = pending(p, b, POSITION, 1)?.pop() {
        let stamp: u64 = p.db.query_row(
            "SELECT updated_at FROM reading_progress WHERE book_id=?",
            [&b.key],
            |r| r.get(0),
        )?;
        if number(snapshot, "revision")? > stamp {
            local_locator(b, &snapshot["currentLocator"])?;
            local_locator(b, &snapshot["furthestLocator"])?;
            let mut updated = body.clone();
            if rank(&snapshot["currentLocator"]) != rank(&body["currentLocator"])
                || snapshot["currentLocator"]["scrollRatio"]
                    .as_f64()
                    .unwrap_or(0.0)
                    != body["currentLocator"]["scrollRatio"]
                        .as_f64()
                        .unwrap_or(0.0)
            {
                updated["currentLocator"] = snapshot["currentLocator"].clone();
            }
            if rank(&snapshot["furthestLocator"]) > rank(&body["furthestLocator"]) {
                updated["furthestLocator"] = snapshot["furthestLocator"].clone();
            }
            if updated != body {
                b.queue(p, POSITION, "position", updated)?;
            }
        }
    }
    merge(p, b, snapshot)
}

// One pass handles one book, at most one time batch, one position, four
// desired-state changes and one 100-row page. Never hold SQLite over HTTP.
fn sync_book(
    p: &Partition,
    b: &Book,
    access: &SyncAccess,
    mut request: impl FnMut(&str, &str, &V) -> Result<V>,
) -> Result<()> {
    ensure_active(p, b, access)?;
    let me = request("GET", "session/me", &json!({}))?;
    ensure!(Some(text(&me, "opaqueAccountScope")?) == p.scope.strip_prefix("acct:"));
    let query = json!({"bookSlug":b.slug,"limit":1,"includeProgress":1});
    ensure_active(p, b, access)?;
    let before = request("GET", OVERVIEW, &query)?;
    {
        let tx = write_transaction(p)?;
        preflight(p, b, &before)?;
        access.commit(p, b, tx)?;
    }
    seal_time(p, b, access)?;
    let mut receipts = Vec::new();
    for route in [TIME, POSITION] {
        for body in pending(p, b, route, 1)? {
            ensure_active(p, b, access)?;
            let reply = request("POST", route, &body)?;
            receipts.push((route, body, reply));
        }
    }
    let mut bookmark_post_err: Option<anyhow::Error> = None;
    for body in pending(p, b, MARK, 4)? {
        ensure_active(p, b, access)?;
        match request("POST", MARK, &body) {
            Ok(reply) => receipts.push((MARK, body, reply)),
            Err(err) if is_rate_limited(&err) => return Err(err),
            Err(err) => {
                bookmark_post_err = Some(err);
                break;
            }
        }
    }
    ensure_active(p, b, access)?;
    let state = bookmark_checkpoint(p, b)?;
    let page = if bookmark_post_err.is_none() {
        match request(
            "GET",
            MARK,
            &json!({"bookSlug":b.slug,"limit":PAGE_SIZE,"cursor":state["cursor"]}),
        ) {
            Err(err) if is_rate_limited(&err) => return Err(err),
            page => Some(page),
        }
    } else {
        None
    };
    ensure_active(p, b, access)?;
    let after = request("GET", OVERVIEW, &query)?;
    b.verify(&after)?;
    {
        let tx = write_transaction(p)?;
        for (route, body, reply) in receipts {
            ack(p, b, route, &body, &reply)?;
        }
        if let Some(snapshot) = after.get("viewerProgress").filter(|v| !v.is_null()) {
            merge(p, b, snapshot)?;
        }
        access.commit(p, b, tx)?;
    }
    // A rejected bookmark POST or broken bookmark page must not starve acknowledged time batches.
    if let Some(err) = bookmark_post_err {
        return Err(err);
    }
    if let Some(page) = page {
        let page = page?;
        let tx = write_transaction(p)?;
        import_marks(p, b, &state, &page)?;
        access.commit(p, b, tx)?;
    }
    Ok(())
}

fn is_rate_limited(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<HttpFailure>()
        .is_some_and(HttpFailure::rate_limited)
}

struct Job {
    api: ApiClient,
    scope: String,
    dir: PathBuf,
    preferred: Option<String>,
    access: SyncAccess,
}

impl Job {
    fn run(self) -> Result<()> {
        ensure!(self.access.current());
        let p = Partition::attach(&self.dir, &self.scope)?;
        let key = if let Some(key) = self.preferred {
            key
        } else {
            // Rotate even on error. A missing edition cannot block the
            // remaining books on every subsequent foreground event.
            let key:String=p.db.query_row("SELECT id FROM local_books
                WHERE source_kind='reading_book' AND enrolled=1 AND availability='ready' AND status<>'taken_down'
             AND remote_revision<=installed_revision AND id NOT IN (SELECT id FROM denied_local_books)
                ORDER BY id<=coalesce((SELECT json_extract(checkpoint_json,'$') FROM sync_cursors
                    WHERE channel='powlshaw' AND stream_ref='reading-poll'),''),id LIMIT 1",
                    [],|r|r.get(0))?;
            p.db.execute("INSERT INTO sync_cursors(channel,stream_ref,epoch,seq,checkpoint_json)
                VALUES('powlshaw','reading-poll',0,0,json_quote(?))
                ON CONFLICT(channel,scope_key,stream_ref) DO UPDATE SET checkpoint_json=excluded.checkpoint_json",[&key])?;
            key
        };
        let b = Book::load(&p, &key)?;
        sync_book(&p, &b, &self.access, |method, path, body| {
            http(&self.api, method, path, body, &self.access, &b)
        })
    }
}

// One running job and one replaceable wakeup. During an outage there is
// no periodic poll: the next foreground event retries the durable outbox.
static JOBS: Mutex<(bool, Option<Job>)> = Mutex::new((false, None));

pub(crate) fn schedule(c: &Client, book: Option<&str>) {
    let Some(p) = c.account.as_ref() else { return };
    let Ok(api) = c.api() else { return };
    let Ok(mut jobs) = JOBS.lock() else { return };
    jobs.1 = Some(Job {
        api,
        scope: p.scope.clone(),
        dir: p.dir.clone(),
        preferred: book.map(str::to_owned),
        access: SyncAccess {
            epoch: c.epoch.clone(),
            generation: c.epoch.load(SeqCst),
            live: c.reconciler.clone(),
        },
    });
    if jobs.0 {
        return;
    }
    jobs.0 = true;
    if std::thread::Builder::new()
        .name("reading-sync".into())
        .spawn(|| {
            loop {
                let job = {
                    let Ok(mut jobs) = JOBS.lock() else { return };
                    let Some(job) = jobs.1.take() else {
                        jobs.0 = false;
                        return;
                    };
                    job
                };
                let delay = match job.run() {
                    Ok(()) => 15,
                    Err(err) => err
                        .downcast_ref::<HttpFailure>()
                        .and_then(|e| e.retry_after_sec)
                        .unwrap_or(60)
                        .max(60),
                };
                std::thread::sleep(Duration::from_secs(delay));
            }
        })
        .is_err()
    {
        jobs.0 = false;
    }
}

// Regression tests use real account SQLite partitions and an offline transport.
#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::{TempDir, tempdir};

    fn fixture() -> Result<(TempDir, Partition, Book)> {
        let dir = tempdir()?;
        let p = Partition::open(dir.path(), "acct:alice")?;
        p.db.execute_batch("INSERT INTO local_books(id,remote_ref,source_kind,stable_identity,title,format,content_revision,created_at,slug,enrolled)
            VALUES('local','ref','reading_book','reading:book','Test','COREADING',7,1000,'book',1);
            INSERT INTO spine_items(id,book_id,ordinal,kind,href,stable_chapter_key,fts_rowid,title,paragraphs_json)
            VALUES('a','local',0,'chapter','a','key0',1,'A','[\"one\",\"two\"]'),
                  ('b','local',1,'chapter','b','key1',2,'B','[\"three\"]');")?;
        let b = Book::load(&p, "local")?;
        Ok((dir, p, b))
    }
    #[test]
    fn status_does_not_relabel_installed_text_or_pending_items() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        save(&p, &b.key, &input())?;
        p.set_enrollment("ref", true, "active", 8)?;
        let versions = p.book_revisions("ref")?.unwrap();
        assert_eq!(
            (versions.remote_revision, versions.installed_revision),
            (8, 7)
        );
        assert_eq!(Book::load(&p, &b.key)?, b);
        assert!(preflight(&p, &b, &overview()).is_err());
        assert_eq!(pending(&p, &b, POSITION, 1)?.len(), 1);
        p.record_denied_book("ref", Some("book"), "taken_down")?;
        assert!(Book::load(&p, &b.key).is_err());
        Ok(())
    }

    fn input() -> V {
        json!({"chapterIndex":1,"chapterKey":"key1","chapterTitle":"B","completedChapterKey":"key0",
            "elapsedSeconds":300,"paragraphIndex":2,"offsetUtf16":9,"excerpt":"three"})
    }
    fn overview() -> V {
        json!({"bookSlug":"book","bookRef":"ref","enrolled":true,"chapterCount":2,
            "contentRevision":7,"status":"concluded","softDeleted":true})
    }
    fn snapshot() -> V {
        json!({"currentLocator":locator(0,1,3),"furthestLocator":locator(1,2,4),
            "revision":5000,"readingSeconds":720,"chapterCompletions":[1,2]})
    }
    fn time_reply() -> V {
        json!({"ok":true,"updatedAt":"2026-01-01T00:00:00.000Z","currentChapterIndex":1,
            "currentScrollParagraph":1,"currentScrollRatio":0.5,"lastChapterIndex":2,
            "lastScrollParagraph":2,"readingSeconds":720,"completedChapterIndices":[1,2]})
    }
    fn respond(method: &str, path: &str, body: &V) -> Result<V> {
        match (method, path) {
            ("GET", "session/me") => Ok(json!({"opaqueAccountScope":"alice"})),
            ("GET", OVERVIEW) => Ok(overview()),
            ("GET", MARK) => Ok(json!({"items":[],"nextCursor":null})),
            ("POST", MARK) => Ok(json!({"bookmarked":body["desiredState"]})),
            ("POST", TIME) => Ok(time_reply()),
            ("POST", POSITION) => Ok(
                json!({"bookSlug":"book","currentLocator":body["currentLocator"],
                "furthestLocator":body["furthestLocator"],"chapterCompletions":[1,2],
                "creditedSeconds":0,"revision":9000}),
            ),
            _ => anyhow::bail!("unexpected operation"),
        }
    }

    #[test]
    fn live_takedown_stops_the_next_post_before_cleanup() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        save(&p, &b.key, &input())?;
        let access = SyncAccess::default();
        let live = access.live.clone();
        let mut posts = Vec::new();
        let result = sync_book(&p, &b, &access, |method, path, body| {
            if method == "POST" {
                posts.push(path.to_owned());
                live.lock().unwrap().queue_test_takedown(&b.reference)?;
            }
            respond(method, path, body)
        });
        assert!(result.is_err());
        assert_eq!(posts, [TIME]);
        assert!(!p.is_book_denied(&b.key)?);
        assert_eq!(pending(&p, &b, TIME, 1)?.len(), 1);
        assert_eq!(pending(&p, &b, POSITION, 1)?.len(), 1);
        Ok(())
    }

    #[test]
    fn guarded_commit_persists_only_the_current_generation() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        let access = SyncAccess::default();
        save_account(&p, &b.key, &input(), &access.live)?;
        seal_time(&p, &b, &access)?;
        let batch = pending(&p, &b, TIME, 1)?;
        for stale in [true, false] {
            let tx = write_transaction(&p)?;
            ack(&p, &b, TIME, &batch[0], &time_reply())?;
            access.epoch.store(u64::from(stale), SeqCst);
            assert_eq!(access.commit(&p, &b, tx).is_err(), stale);
            assert_eq!(pending(&p, &b, TIME, 1)?.is_empty(), !stale);
        }
        Ok(())
    }

    #[test]
    fn throttled_bookmark_stops_the_sync_and_keeps_the_outbox() -> Result<()> {
        for operation in ["GET", "POST"] {
            let (_dir, p, b) = fixture()?;
            assert!(toggle(&p, &b.key, &input())?);
            let mut limited = false;
            let error = sync_book(&p, &b, &SyncAccess::default(), |method, path, body| {
                assert!(!limited, "another call after a 429");
                if method == operation && path == MARK {
                    limited = true;
                    return Err(HttpFailure {
                        status: reqwest::StatusCode::TOO_MANY_REQUESTS,
                        code: "unauthorized".into(),
                        retry_after_sec: Some(120),
                    }
                    .into());
                }
                respond(method, path, body)
            })
            .unwrap_err();
            assert!(limited && is_rate_limited(&error));
            assert_eq!(pending(&p, &b, MARK, 1)?.len(), 1);
        }
        Ok(())
    }

    #[test]
    fn canonical_bookmark_offset_precedes_legacy_offset() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        let mut args = input();
        args["startUtf16"] = json!(21);
        assert!(toggle(&p, &b.key, &args)?);
        assert_eq!(pending(&p, &b, MARK, 1)?[0]["locator"]["offsetUtf16"], 21);
        Ok(())
    }

    #[test]
    fn local_id_denial_rolls_back_an_applied_receipt() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        save(&p, &b.key, &input())?;
        seal_time(&p, &b, &SyncAccess::default())?;
        let batch = pending(&p, &b, TIME, 1)?;
        let access = SyncAccess::default();
        let tx = write_transaction(&p)?;
        ack(&p, &b, TIME, &batch[0], &time_reply())?;
        assert!(pending(&p, &b, TIME, 1)?.is_empty());
        access.live.lock().unwrap().queue_test_takedown(&b.key)?;
        assert!(access.commit(&p, &b, tx).is_err());
        assert_eq!(pending(&p, &b, TIME, 1)?, batch);
        Ok(())
    }

    #[test]
    fn lost_response_reopens_and_reuses_exact_time_batch() -> Result<()> {
        let (dir, p, b) = fixture()?;
        save(&p, &b.key, &input())?;
        let mut lost = V::Null;
        let result = sync_book(&p, &b, &SyncAccess::default(), |method, path, body| {
            if path == TIME {
                lost = body.clone();
                anyhow::bail!("connection lost after server commit")
            }
            respond(method, path, body)
        });
        assert!(result.is_err());
        assert_eq!(lost["spans"].as_array().unwrap().len(), 1);
        drop(p);
        let p = Partition::open(dir.path(), "acct:alice")?;
        let mut uploads = 0;
        sync_book(&p, &b, &SyncAccess::default(), |method, path, body| {
            if path == TIME {
                assert_eq!(body, &lost);
                uploads += 1;
            }
            if path == POSITION {
                assert_eq!(body["currentLocator"], locator(1, 2, 9));
                assert_eq!(body["chapterCompletions"], json!([1]));
                assert_eq!(body["readingTimeIntervals"], json!([]));
            }
            respond(method, path, body)
        })?;
        assert_eq!(uploads, 1);
        sync_book(&p, &b, &SyncAccess::default(), |method, path, body| {
            assert_eq!(method, "GET");
            respond(method, path, body)
        })?;
        let state = p.progress("local")?;
        assert_eq!(state.completed_chapter_keys, ["key0", "key1"]);
        assert_eq!(state.current_locator.unwrap()["chapterIndex"], 1);
        assert_eq!(state.credited_seconds, 300);
        assert_eq!(additional_seconds(&p)?, 420);
        Ok(())
    }

    #[test]
    fn first_page_timer_only_pulls_the_actors_resume() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        save(
            &p,
            &b.key,
            &json!({"chapterIndex":0,"chapterKey":"key0","elapsedSeconds":30}),
        )?;
        sync_book(&p, &b, &SyncAccess::default(), |method, path, body| {
            assert_ne!(path, POSITION);
            let mut v = respond(method, path, body)?;
            if path == TIME {
                v["currentChapterIndex"] = json!(2)
            }
            Ok(v)
        })?;
        let progress = p.progress(&b.key)?;
        assert_eq!(progress.current_locator.unwrap()["chapterIndex"], 1);
        assert_eq!(progress.credited_seconds + additional_seconds(&p)?, 720);
        Ok(())
    }

    #[test]
    fn overlapping_sessions_and_hour_cap() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        let end = 1_800_000_000;
        record_time(&p, &b, end, 3900)?;
        record_time(&p, &b, end, 3900)?;
        assert_eq!(p.progress(&b.key)?.credited_seconds, 3900);
        seal_time(&p, &b, &SyncAccess::default())?;
        let body = pending(&p, &b, TIME, 1)?.pop().unwrap();
        assert_eq!(
            body["spans"],
            json!([{"startSec":end-3900,"endSec":end-300}])
        );
        ack(&p, &b, TIME, &body, &time_reply())?;
        ack(&p, &b, TIME, &body, &time_reply())?;
        assert_eq!(additional_seconds(&p)?, 0);
        assert_eq!(
            p.progress(&b.key)?.current_locator.unwrap()["paragraphIndex"],
            1
        );
        seal_time(&p, &b, &SyncAccess::default())?;
        assert_eq!(
            pending(&p, &b, TIME, 1)?[0]["spans"],
            json!([{"startSec":end-300,"endSec":end}])
        );
        Ok(())
    }

    #[test]
    fn clean_device_imports_without_position_write_and_ignores_stale_snapshot() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        sync_book(&p, &b, &SyncAccess::default(), |method, path, body| {
            assert_eq!(method, "GET");
            let mut v = respond(method, path, body)?;
            if path == OVERVIEW {
                v["viewerProgress"] = snapshot()
            }
            Ok(v)
        })?;
        let mut stale = snapshot();
        stale["revision"] = json!(1);
        stale["currentLocator"] = locator(1, 0, 0);
        merge(&p, &b, &stale)?;
        let state = p.progress(&b.key)?;
        assert_eq!(state.current_locator.unwrap()["chapterIndex"], 0);
        assert_eq!(state.furthest_locator.unwrap()["chapterIndex"], 1);
        assert_eq!(state.completed_chapter_keys, ["key0", "key1"]);
        assert_eq!(additional_seconds(&p)?, 720);
        assert_eq!(state.credited_seconds, 0);
        Ok(())
    }

    #[test]
    fn wrong_account_changed_edition_and_late_ack_fail_closed() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        save(&p, &b.key, &input())?;
        assert!(
            sync_book(&p, &b, &SyncAccess::default(), |_, path, _| {
                assert_eq!(path, "session/me");
                Ok(json!({"opaqueAccountScope":"bob"}))
            })
            .is_err()
        );
        let mut seen = 0;
        assert!(
            sync_book(&p, &b, &SyncAccess::default(), |method, path, body| {
                let mut v = respond(method, path, body)?;
                if path == OVERVIEW {
                    seen += 1;
                    if seen == 2 {
                        v["contentRevision"] = json!(8)
                    }
                }
                Ok(v)
            })
            .is_err()
        );
        assert_eq!(seen, 2);
        assert_eq!(pending(&p, &b, POSITION, 1)?.len(), 1);
        assert_eq!(pending(&p, &b, TIME, 1)?.len(), 1);
        let expired = SyncAccess {
            generation: 1,
            ..Default::default()
        };
        assert!(sync_book(&p, &b, &expired, |_, _, _| panic!("inactive epoch")).is_err());
        p.db.execute("UPDATE local_books SET content_revision=8", [])?;
        assert!(
            sync_book(&p, &b, &SyncAccess::default(), |_, _, _| panic!(
                "stale edition"
            ))
            .is_err()
        );
        let next = Book::load(&p, &b.key)?;
        assert!(pending(&p, &next, POSITION, 1)?.is_empty());
        assert!(pending(&p, &next, TIME, 1)?.is_empty());
        Ok(())
    }

    #[test]
    fn account_bookmarks_require_exact_scoped_ids_and_keep_locators() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        let mut first = input();
        first["paragraphIndex"] = json!(0);
        assert!(toggle(&p, &b.key, &first)?);
        assert!(toggle(&p, &b.key, &input())?);
        let selected: String = p.db.query_row(
            "SELECT id FROM bookmarks WHERE instr(id,'rb:2:9:')=1",
            [],
            |r| r.get(0),
        )?;
        let queued = pending(&p, &b, MARK, 10)?;
        assert_eq!(queued.len(), 2);
        assert!(toggle(&p, &b.key, &input())?);
        let wrong_chapter = json!({"chapterIndex":0,"chapterKey":"key0","bookmarkId":selected});
        assert!(!toggle(&p, &b.key, &wrong_chapter)?);
        assert_eq!(pending(&p, &b, MARK, 10)?, queued);
        // Both excerpts are identical. The stale input locator must not win.
        first["bookmarkId"] = json!(selected);
        assert!(!toggle(&p, &b.key, &first)?);
        let after = pending(&p, &b, MARK, 10)?;
        assert_eq!(after.len(), 2);
        assert!(
            after
                .iter()
                .any(|op| op["desiredState"] == false && op["locator"] == locator(1, 2, 9))
        );
        assert!(!toggle(&p, &b.key, &first)?);
        assert_eq!(pending(&p, &b, MARK, 10)?, after);
        let remaining: String =
            p.db.query_row("SELECT id FROM bookmarks", [], |r| r.get(0))?;
        assert!(remaining.starts_with("rb:0:9:"));
        assert_eq!(
            p.db.query_row("SELECT count(*) FROM bookmarks", [], |r| r.get::<_, i64>(0))?,
            1
        );
        Ok(())
    }

    #[test]
    fn legacy_bookmark_delete_targets_only_the_selected_chapter_mark() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        p.db.execute_batch(
            "INSERT INTO bookmarks(id,book_id,chapter_index,chapter_key,chapter_title,excerpt,created_at)
             VALUES('legacy-id','local',0,'key0','A','same',1),
                   ('rb:1:3:sibling','local',0,'key0','A','same',2);",
        )?;
        let remove = json!({"bookmarkId":"legacy-id","chapterIndex":0,"chapterKey":"key0",
            "paragraphIndex":1,"offsetUtf16":3,"excerpt":"same"});
        assert!(!toggle(&p, &b.key, &remove)?);
        let queued = pending(&p, &b, MARK, 2)?;
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0]["locator"], locator(0, 0, 0));
        assert_eq!(queued[0]["desiredState"], false);
        assert!(!toggle(&p, &b.key, &remove)?);
        assert_eq!(pending(&p, &b, MARK, 2)?, queued);
        let remaining =
            p.db.query_row("SELECT group_concat(id) FROM bookmarks", [], |r| {
                r.get::<_, String>(0)
            })?;
        assert_eq!(remaining, "rb:1:3:sibling");
        Ok(())
    }

    #[test]
    fn bookmark_pages_preserve_siblings_and_pending_deletes() -> Result<()> {
        let (_dir, p, b) = fixture()?;
        let mark = |par| {
            json!({"locator":locator(0,par,3),"bookmarkRef":format!("m{par}"),
            "createdAt":"2026-01-01T00:00:00.000Z"})
        };
        let first = json!({"items":[mark(0)],"nextCursor":{"sortKey":"2026-01-01","id":"m0"}});
        import_marks(&p, &b, &bookmark_checkpoint(&p, &b)?, &first)?;
        let state = bookmark_checkpoint(&p, &b)?;
        assert_eq!(state["cursor"], first["nextCursor"]);
        let last = json!({"items":[mark(1)],"nextCursor":null});
        import_marks(&p, &b, &state, &last)?;
        let count = || {
            p.db.query_row("SELECT count(*) FROM bookmarks", [], |r| r.get::<_, i64>(0))
        };
        assert_eq!(count()?, 2);
        let selected = format!("rb:1:3:{}:m1", text(&state, "generation")?);
        let removal =
            json!({"chapterIndex":0,"chapterKey":"key0","bookmarkId":selected,"excerpt":"one"});
        assert!(!toggle(&p, &b.key, &removal)?);
        let deletion = pending(&p, &b, MARK, 1)?.pop().unwrap();
        assert_eq!(deletion["locator"], locator(0, 1, 3));
        assert_eq!(deletion["desiredState"], false);
        import_marks(&p, &b, &state, &last)?;
        assert_eq!(count()?, 1);
        ack(&p, &b, MARK, &deletion, &json!({"bookmarked":false}))?;
        assert!(!toggle(&p, &b.key, &removal)?);
        assert_eq!(count()?, 1);
        assert!(pending(&p, &b, MARK, 1)?.is_empty());
        assert!(toggle(&p, &b.key, &input())?);
        let add = pending(&p, &b, MARK, 1)?.pop().unwrap();
        let mut remove = input();
        remove["bookmarkId"] = json!(p.db.query_row(
            "SELECT id FROM bookmarks WHERE chapter_index=1",
            [],
            |r| r.get::<_, String>(0),
        )?);
        assert!(!toggle(&p, &b.key, &remove)?);
        ack(&p, &b, MARK, &add, &json!({"bookmarked":true}))?;
        assert_eq!(pending(&p, &b, MARK, 1)?[0]["desiredState"], false);
        sync_book(&p, &b, &SyncAccess::default(), respond)?;
        assert_eq!(count()?, 0);
        Ok(())
    }
}
