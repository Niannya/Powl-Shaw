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
        let position = if p.scope == "device" {
            r.get::<_, Option<String>>(6)?
                .as_deref()
                .and_then(|s| serde_json::from_str::<TextLocator>(s).ok())
                .filter(|point| {
                    point.chapter_index == chapter && point.chapter_key == item["chapterKey"]
                })
                .map(|point| (point.paragraph_index, point.offset_utf16))
        } else {
            // Local and downloaded co-reading bookmarks encode paragraph and UTF-16
            // offset in the rb: prefix. Older chapter-only entries have no prefix.
            key.strip_prefix("rb:").and_then(|suffix| {
                let mut parts = suffix.split(':');
                Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
            })
        };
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
    let chosen = input["bookmarkId"].as_str();
    let removed = tx.execute(
        "DELETE FROM bookmarks WHERE book_id=?1 AND chapter_key=?2 AND id=(
         SELECT id FROM bookmarks WHERE book_id=?1 AND chapter_key=?2 AND (?3 IS NULL OR id=?3)
         ORDER BY created_at DESC,id LIMIT 1)",
        params![book, key, chosen],
    )?;
    if removed > 0 || chosen.is_some() {
        tx.commit()?;
        return Ok(false);
    }
    let mark = id();
    let point = locator(input)?;
    tx.execute(
        "INSERT INTO bookmarks VALUES(?,?,?,?,?,?,unixepoch()*1000)",
        params![
            mark,
            book,
            point.chapter_index,
            key,
            text(input, "chapterTitle")?,
            text(input, "excerpt")?
        ],
    )?;
    if input["paragraphIndex"].is_u64() {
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
