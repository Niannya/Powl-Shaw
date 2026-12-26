use super::*;
use ps_db::TextLocator;

fn locator(input: &V) -> Result<TextLocator> {
    Ok(TextLocator {
        chapter_index: usize::try_from(input["chapterIndex"].as_u64().context("index")?)?,
        chapter_key: input["chapterKey"].as_str().unwrap_or_default().to_owned(),
        paragraph_index: usize::try_from(input["paragraphIndex"].as_u64().unwrap_or_default())?,
        offset_utf16: usize::try_from(input["offsetUtf16"].as_u64().unwrap_or_default())?,
    })
}

pub(super) fn save(p: &Partition, book: &str, input: &V) -> Result<()> {
    // A rejected completion or time interval must not leave half a save behind.
    let tx = p.db.unchecked_transaction()?;
    let point = locator(input)?;
    p.save_locator(book, &point, input["progressPercent"].as_f64())?;
    if let Some(k) = input["completedChapterKey"].as_str() {
        p.complete(book, k, true)?;
    }
    let mut left = input["elapsedSeconds"].as_u64().unwrap_or(0).min(86400);
    let end = (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
    while left > 0 {
        let seconds = left.min(300);
        p.record_session(&id(), book, end - left as i64 * 1000, seconds as u32)?;
        left -= seconds;
    }
    tx.commit()?;
    Ok(())
}

fn bookmark_position(id: &str) -> Option<(usize, usize)> {
    let (paragraph, rest) = id.strip_prefix("rb:")?.split_once(':')?;
    let (offset, suffix) = rest.split_once(':')?;
    if suffix.is_empty() {
        return None;
    }
    Some((paragraph.parse().ok()?, offset.parse().ok()?))
}

fn bookmark_locator(input: &V) -> Result<TextLocator> {
    let coordinate = |value: &V| -> Result<usize> {
        let n = value
            .as_u64()
            .filter(|&n| n <= 9_007_199_254_740_991)
            .context("bookmark position")?;
        Ok(usize::try_from(n)?)
    };
    let offset = if input["startUtf16"].is_null() {
        &input["offsetUtf16"]
    } else {
        &input["startUtf16"]
    };
    Ok(TextLocator {
        chapter_index: coordinate(&input["chapterIndex"])?,
        chapter_key: text(input, "chapterKey")?.to_owned(),
        paragraph_index: input.get("paragraphIndex").map_or(Ok(0), coordinate)?,
        offset_utf16: if offset.is_null() {
            0
        } else {
            coordinate(offset)?
        },
    })
}

// A restored device bookmark may have a plain id and a separate locator.
// Prefer the locator when it still belongs to this chapter (e.g. after reflow).
fn stored_position(
    id: &str,
    raw: Option<&str>,
    chapter: usize,
    key: &str,
) -> Option<(usize, usize)> {
    raw.and_then(|s| serde_json::from_str::<V>(s).ok())
        .filter(|v| v["paragraphIndex"].is_u64())
        .and_then(|v| bookmark_locator(&v).ok())
        .filter(|point| point.chapter_index == chapter && point.chapter_key == key)
        .map(|point| (point.paragraph_index, point.offset_utf16))
        .or_else(|| bookmark_position(id))
}

pub(super) fn bookmarks(p: &Partition, book: &str) -> Result<Vec<V>> {
    let mut statement = p.db.prepare_cached(
        "SELECT b.id,b.chapter_index,b.chapter_key,b.chapter_title,b.excerpt,
       strftime('%Y-%m-%dT%H:%M:%fZ',b.created_at/1000.0,'unixepoch'),l.value_json
      FROM bookmarks b LEFT JOIN preferences l ON l.scope_key=?2 AND l.target_kind='book'
        AND l.target_id=b.book_id AND l.key='bookmark.locator:'||b.id
      WHERE b.book_id=?1 ORDER BY b.chapter_index,b.created_at,b.id",
    )?;
    let mut rows = statement.query(params![book, p.scope])?;
    let mut result = Vec::new();
    while let Some(r) = rows.next()? {
        let key = r.get_ref(0)?.as_str()?;
        let chapter = r.get::<_, usize>(1)?;
        let mut item = json!({"id":key,"bookId":book,"chapterIndex":chapter,"chapterKey":r.get_ref(2)?.as_str()?,"chapterTitle":r.get_ref(3)?.as_str()?,"excerpt":r.get_ref(4)?.as_str()?,"createdAt":r.get_ref(5)?.as_str()?});
        let position = stored_position(
            key,
            r.get::<_, Option<String>>(6)?.as_deref(),
            chapter,
            r.get_ref(2)?.as_str()?,
        );
        if let Some((paragraph, start)) = position {
            item["paragraphIndex"] = json!(paragraph);
            item["startUtf16"] = json!(start);
        }
        result.push(item);
    }
    Ok(result)
}

pub(super) fn toggle(p: &Partition, book: &str, input: &V) -> Result<bool> {
    let tx = p.db.unchecked_transaction()?;
    let key = text(input, "chapterKey")?;
    let index = input["chapterIndex"].as_u64().context("chapter index")?;
    if let Some(requested) = input.get("bookmarkId") {
        // A stale or malformed drawer selection must never become an add.
        if let Some(selected) = requested.as_str().filter(|id| !id.is_empty()) {
            tx.execute(
                "DELETE FROM bookmarks WHERE id=? AND book_id=? AND chapter_index=? AND chapter_key=?",
                params![selected, book, index, key],
            )?;
        }
        tx.commit()?;
        return Ok(false);
    }

    let positioned = input.get("paragraphIndex").is_some()
        || !input["startUtf16"].is_null()
        || !input["offsetUtf16"].is_null();
    let point = bookmark_locator(input)?;
    {
        let mut stmt = tx.prepare_cached(
            "SELECT b.id,l.value_json FROM bookmarks b LEFT JOIN preferences l
             ON l.scope_key=?4 AND l.target_kind='book' AND l.target_id=b.book_id
             AND l.key='bookmark.locator:'||b.id
             WHERE b.book_id=?1 AND b.chapter_index=?2 AND b.chapter_key=?3
             ORDER BY b.created_at DESC,b.id",
        )?;
        let mut rows = stmt.query(params![book, index, key, p.scope])?;
        while let Some(row) = rows.next()? {
            let old = row.get_ref(0)?.as_str()?;
            let position = stored_position(
                old,
                row.get::<_, Option<String>>(1)?.as_deref(),
                point.chapter_index,
                key,
            );
            if positioned {
                // One bookmark per paragraph, even when a retry uses another offset.
                if position.map_or(0, |(paragraph, _)| paragraph) == point.paragraph_index {
                    return Ok(true);
                }
            } else if position.is_none() {
                // Only chapter-only legacy callers toggle chapter-only rows.
                tx.execute(
                    "DELETE FROM bookmarks WHERE id=? AND book_id=?",
                    params![old, book],
                )?;
                drop(rows);
                drop(stmt);
                tx.commit()?;
                return Ok(false);
            }
        }
    }

    let mark = if positioned {
        format!(
            "rb:{}:{}:{}",
            point.paragraph_index,
            point.offset_utf16,
            id()
        )
    } else {
        id()
    };
    tx.execute(
        "INSERT INTO bookmarks(id,book_id,chapter_index,chapter_key,chapter_title,excerpt,created_at)
         VALUES(?,?,?,?,?,?,unixepoch()*1000)",
        params![mark, book, index, key, text(input, "chapterTitle")?, text(input, "excerpt")?],
    )?;
    if positioned {
        tx.execute(
            "INSERT INTO preferences(target_kind,target_id,key,value_json) VALUES('book',?,?,?)",
            params![
                book,
                format!("bookmark.locator:{mark}"),
                serde_json::to_string(&point)?
            ],
        )?;
    }
    tx.commit()?;
    Ok(true)
}

#[test]
fn bookmark_positions_accept_local_and_synced_ids() {
    assert_eq!(bookmark_position("rb:3:8:local"), Some((3, 8)));
    assert_eq!(bookmark_position("rb:12:4:g:ref"), Some((12, 4)));
    for legacy in ["old-id", "rb:2:5", "rb:2:bad:id", "rb:-1:0:id"] {
        assert_eq!(bookmark_position(legacy), None);
    }
}
