use super::*;

#[derive(Serialize, serde::Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TextLocator {
    pub chapter_index: usize,
    #[serde(default)]
    pub chapter_key: String,
    pub paragraph_index: usize,
    #[serde(default)]
    pub offset_utf16: usize,
}

const OFFSET_PARA_SHIFT: u32 = 20;
const OFFSET_UTF16_MASK: u64 = (1 << OFFSET_PARA_SHIFT) - 1;
const MAX_PACKED_PARA: u64 = (i64::MAX as u64) >> OFFSET_PARA_SHIFT;

pub fn pack_locator_offset(paragraph_index: usize, offset_utf16: usize) -> i64 {
    let clamped_para = (paragraph_index as u64).min(MAX_PACKED_PARA);
    let packed = (clamped_para << OFFSET_PARA_SHIFT) | (offset_utf16 as u64).min(OFFSET_UTF16_MASK);
    packed.min(i64::MAX as u64) as i64
}

fn parse_text_locator(raw: Option<&str>) -> Option<TextLocator> {
    serde_json::from_str(raw?).ok()
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ShelfBook {
    pub id: String,
    pub origin: String,
    pub stable_identity: String,
    pub title: String,
    pub author: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub isbn: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub format: String,
    pub cover_url: Option<String>,
    /// Ratio of the selected asset, falling back to the highest-resolution shelf variant.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_aspect_ratio: Option<f64>,
    pub group_ids: Vec<String>,
    pub storage_mode: String,
    pub binding_status: String,
    pub current_chapter_index: usize,
    pub current_chapter_title: String,
    pub total_chapters: usize,
    pub completed_chapter_keys: Vec<String>,
    pub progress_percent: f64,
    pub is_finished: bool,
    pub last_opened_at: Option<String>,
    pub imported_at: String,
    pub file_size_bytes: u64,
    pub offline_ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub co_reading_book_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub co_reading_slug: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_locator: Option<TextLocator>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub furthest_locator: Option<TextLocator>,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ShelfGroup {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
    pub book_count: usize,
}

impl Partition {
    pub fn books(&self) -> Result<Vec<ShelfBook>> {
        self.books_filtered(None)
    }
    /// Project the requested books in one consistent SQLite snapshot. The optional
    /// id list gets its own plan so a single metadata edit can use the primary key.
    pub fn books_filtered(&self, only: Option<&[String]>) -> Result<Vec<ShelfBook>> {
        if let Some([]) = only {
            return Ok(Vec::new());
        }
        let personal = self.scope == "device";
        let filter = if only.is_some() {
            "b.id IN (SELECT value FROM json_each(?2)) AND"
        } else {
            ""
        };
        let sql = format!("SELECT b.id,b.stable_identity,coalesce(o.title,b.title),coalesce(o.author,b.author,''),coalesce(o.description,b.description),b.publisher,b.isbn,b.language,b.format,coalesce(o.cover_asset_id,b.cover_asset_id),b.storage_mode,coalesce(f.status,'ready'),CASE WHEN json_valid(p.current_locator) THEN coalesce(json_extract(p.current_locator,'$.chapterIndex'),0) ELSE 0 END,
 (SELECT count(*) FROM spine_items WHERE book_id=b.id),
 strftime('%Y-%m-%dT%H:%M:%fZ',b.last_opened_at/1000.0,'unixepoch'),strftime('%Y-%m-%dT%H:%M:%fZ',coalesce(nullif(b.imported_at,0),b.created_at)/1000.0,'unixepoch'),b.file_size_bytes,(b.availability='ready' AND coalesce(f.status,'ready')='ready'),coalesce(b.remote_ref,b.id),b.slug,coalesce(p.reading_round,1),
 coalesce((SELECT 1.0*a.width/a.height FROM assets a WHERE a.book_id=b.id AND a.id=coalesce(o.cover_asset_id,b.cover_asset_id) AND a.kind='cover' AND a.state='ready' AND a.width>0 AND a.height>0),
          (SELECT 1.0*v.width/v.height FROM cover_variants v WHERE v.book_id=b.id AND v.width>0 AND v.height>0 ORDER BY v.width DESC LIMIT 1)),
 p.current_locator,p.furthest_locator,coalesce(cur.title,''),
 (SELECT json_group_array(chapter_key) FROM (SELECT chapter_key FROM chapter_completions WHERE book_id=b.id AND reading_round=coalesce(p.reading_round,1) ORDER BY chapter_key)),
 (SELECT json_group_array(gid) FROM (SELECT s.id AS gid FROM shelves s JOIN shelf_books m ON s.id=m.shelf_id WHERE m.book_id=b.id AND s.deleted_at IS NULL AND m.deleted_at IS NULL ORDER BY s.sort_order,s.id))
 FROM local_books b LEFT JOIN book_metadata_overrides o ON o.book_id=b.id LEFT JOIN file_bindings f ON f.book_id=b.id LEFT JOIN reading_progress p ON p.book_id=b.id
 LEFT JOIN spine_items cur ON cur.book_id=b.id AND cur.ordinal=(CASE WHEN json_valid(p.current_locator) THEN coalesce(json_extract(p.current_locator,'$.chapterIndex'),0) ELSE 0 END)
 WHERE {filter} b.availability!='quarantine' AND b.status!='taken_down' AND NOT EXISTS(SELECT 1 FROM removed_from_shelf WHERE book_id=b.id) AND ((?1 AND b.source_kind IN ('local','personal_cloud')) OR (NOT ?1 AND b.source_kind='reading_book' AND b.enrolled=1
 AND NOT EXISTS(SELECT 1 FROM denied_local_books d WHERE d.id=b.id))) ORDER BY b.last_opened_at DESC");
        let mut q = self.db.prepare_cached(&sql)?;
        let mut result = Vec::new();
        let mut rows = match only {
            Some(ids) => q.query(params![personal, serde_json::to_string(ids)?])?,
            None => q.query([personal])?,
        };
        while let Some(r) = rows.next()? {
            let id: String = r.get(0)?;
            let total: usize = r.get(13)?;
            let chapter = r.get(12)?;
            let completed: Vec<String> = serde_json::from_str(&r.get::<_, String>(25)?)?;
            let groups = serde_json::from_str(&r.get::<_, String>(26)?)?;
            let title = r.get(24)?;
            let raw = r.get::<_, Option<String>>(22)?;
            let progress = raw
                .as_deref()
                .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
                .and_then(|v| v["progressPercent"].as_f64())
                .filter(|n| (0.0..=100.0).contains(n));
            let cover = r.get::<_, Option<String>>(9)?.filter(|v| safe_key(v));
            result.push(ShelfBook {
                id,
                origin: if personal { "local" } else { "coreading" }.into(),
                stable_identity: r.get(1)?,
                title: r.get(2)?,
                author: r.get(3)?,
                description: r.get(4)?,
                publisher: r.get(5)?,
                isbn: r.get(6)?,
                language: r.get(7)?,
                format: if personal {
                    r.get::<_, String>(8)?.to_uppercase()
                } else {
                    "COREADING".into()
                },
                cover_aspect_ratio: if cover.is_some() { r.get(21)? } else { None },
                cover_url: cover.map(|v| format!("cover:{v}")),
                group_ids: groups,
                storage_mode: r.get(10)?,
                binding_status: r.get(11)?,
                current_chapter_index: chapter,
                current_chapter_title: title,
                total_chapters: total,
                progress_percent: progress
                    .unwrap_or(100. * completed.len() as f64 / total.max(1) as f64),
                current_locator: parse_text_locator(raw.as_deref()),
                furthest_locator: parse_text_locator(r.get::<_, Option<String>>(23)?.as_deref()),
                is_finished: total > 0 && completed.len() == total,
                completed_chapter_keys: completed,
                last_opened_at: r.get(14)?,
                imported_at: r.get(15)?,
                file_size_bytes: r.get(16)?,
                offline_ready: r.get(17)?,
                co_reading_book_id: if personal { None } else { r.get(18)? },
                co_reading_slug: r.get(19)?,
            });
        }
        Ok(result)
    }
    pub fn stats_counts(&self) -> Result<(usize, usize)> {
        let personal = self.scope == "device";
        let finished: usize = self
            .db
            .prepare_cached(
                "SELECT count(*)
                 FROM local_books b
                 LEFT JOIN reading_progress p ON p.book_id=b.id
                 JOIN (SELECT book_id,count(*) AS total FROM spine_items GROUP BY book_id) s
                   ON s.book_id=b.id
                 JOIN (SELECT book_id,reading_round,count(*) AS done FROM chapter_completions GROUP BY book_id,reading_round) c
                   ON c.book_id=b.id AND c.reading_round=coalesce(p.reading_round,1)
                 WHERE b.availability!='quarantine'
                   AND b.status!='taken_down' AND NOT EXISTS(SELECT 1 FROM removed_from_shelf WHERE book_id=b.id)
                   AND ((?1 AND b.source_kind IN ('local','personal_cloud'))
                        OR (NOT ?1 AND b.source_kind='reading_book' AND b.enrolled=1 AND NOT EXISTS(SELECT 1 FROM denied_local_books d WHERE d.id=b.id)))
                   AND s.total>0
                   AND c.done=s.total",
            )?
            .query_row([personal], |r| r.get(0))?;
        let active_owned_marks: usize = self
            .db
            .prepare_cached("SELECT count(*) FROM marks WHERE owned=1 AND state='active'")?
            .query_row([], |r| r.get(0))?;
        Ok((finished, active_owned_marks))
    }

    pub fn daily_reading_stats(&self) -> Result<Vec<(String, u64, String)>> {
        let mut st = self.db.prepare_cached(
            "SELECT date(started_at/1000,'unixepoch','localtime') AS d,
                    coalesce(sum(credited_seconds),0),
                    coalesce(book_id,'') AS bid
             FROM reading_sessions
             GROUP BY d,bid
             ORDER BY d,bid",
        )?;
        Ok(st
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }
    pub fn groups(&self) -> Result<Vec<ShelfGroup>> {
        Ok(self.db.prepare("SELECT s.id,s.name,s.sort_order,count(m.book_id) FROM shelves s LEFT JOIN shelf_books m ON m.shelf_id=s.id AND m.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM removed_from_shelf WHERE book_id=m.book_id) WHERE s.deleted_at IS NULL GROUP BY s.id ORDER BY s.sort_order")?.query_map([],|r|Ok(ShelfGroup{id:r.get(0)?,name:r.get(1)?,sort_order:r.get(2)?,book_count:r.get(3)?}))?.collect::<rusqlite::Result<_>>()?)
    }
    pub fn save_group(&self, id: &str, name: &str, order: i64) -> Result<()> {
        ensure!(!name.trim().is_empty());
        self.db.execute("INSERT INTO shelves(id,name,sort_order,created_at,updated_at) VALUES(?,?,?,unixepoch()*1000,unixepoch()*1000) ON CONFLICT(id) DO UPDATE SET name=excluded.name,sort_order=excluded.sort_order,updated_at=excluded.updated_at,deleted_at=NULL,revision=revision+1",params![id,name,order])?;
        Ok(())
    }
    pub fn delete_group(&self, id: &str) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        tx.execute("UPDATE shelves SET deleted_at=unixepoch()*1000,updated_at=unixepoch()*1000,revision=revision+1 WHERE id=?",[id])?;
        tx.execute("UPDATE shelf_books SET deleted_at=unixepoch()*1000,updated_at=unixepoch()*1000,revision=revision+1 WHERE shelf_id=?",[id])?;
        tx.commit()?;
        Ok(())
    }
    pub fn membership(&self, group: &str, book: &str, enabled: bool) -> Result<()> {
        self.db.execute("INSERT INTO shelf_books(shelf_id,book_id,sort_order,updated_at,deleted_at) VALUES(?,?,0,unixepoch()*1000,CASE WHEN NOT ? THEN unixepoch()*1000 END) ON CONFLICT(shelf_id,book_id) DO UPDATE SET deleted_at=excluded.deleted_at,updated_at=excluded.updated_at,revision=revision+1",params![group,book,enabled])?;
        Ok(())
    }
    pub fn override_metadata(
        &self,
        id: &str,
        title: Option<&str>,
        author: Option<&str>,
        description: Option<&str>,
        cover: Option<&str>,
    ) -> Result<()> {
        if let Some(asset) = cover {
            ensure!(safe_key(asset));
        }
        self.db.execute("INSERT INTO book_metadata_overrides(book_id,title,author,description,cover_asset_id) VALUES(?,?,?,?,?) ON CONFLICT(book_id) DO UPDATE SET title=coalesce(excluded.title,title),author=coalesce(excluded.author,author),description=coalesce(excluded.description,description),cover_asset_id=coalesce(excluded.cover_asset_id,cover_asset_id),revision=revision+1",params![id,title,author,description,cover])?;
        Ok(())
    }
    pub fn reset_metadata(&self, id: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM book_metadata_overrides WHERE book_id=?", [id])?;
        Ok(())
    }
    pub fn navigate(&self, id: &str, chapter: usize, offset: usize) -> Result<()> {
        let locator = serde_json::json!({"chapterIndex":chapter,"offset":offset}).to_string();
        let tx = self.db.unchecked_transaction()?;
        ensure!(tx.execute("INSERT INTO reading_progress(book_id,current_locator,furthest_locator,furthest_index,furthest_offset,updated_at)
 SELECT ?1,?2,?2,?3,?4,unixepoch()*1000 WHERE EXISTS(SELECT 1 FROM spine_items WHERE book_id=?1 AND ordinal=?3)
 ON CONFLICT(book_id) DO UPDATE SET current_locator=?2,updated_at=excluded.updated_at,
 (furthest_locator,furthest_index,furthest_offset)=(SELECT CASE WHEN ahead THEN ?2 ELSE furthest_locator END,CASE WHEN ahead THEN ?3 ELSE furthest_index END,CASE WHEN ahead THEN ?4 ELSE furthest_offset END FROM (SELECT (?3,?4)>(furthest_index,furthest_offset) AS ahead))",params![id,locator,chapter,offset])?==1);
        ensure!(
            tx.execute(
                "UPDATE local_books SET last_opened_at=unixepoch()*1000 WHERE id=?",
                [id],
            )? == 1
        );
        tx.commit()?;
        Ok(())
    }
    pub fn navigate_locator(&self, id: &str, locator: &TextLocator) -> Result<()> {
        self.save_locator(id, locator, None)
    }
    pub fn save_locator(
        &self,
        id: &str,
        locator: &TextLocator,
        percent: Option<f64>,
    ) -> Result<()> {
        // This can be one part of an atomic reader save including time and completions.
        let owned = self
            .db
            .is_autocommit()
            .then(|| self.db.unchecked_transaction())
            .transpose()?;
        let tx = &self.db;
        let exists: bool = tx
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM spine_items WHERE book_id=?1 AND ordinal=?2)",
            )?
            .query_row(params![id, locator.chapter_index], |r| r.get(0))?;
        ensure!(exists, "chapter not found");

        let packed_offset = pack_locator_offset(locator.paragraph_index, locator.offset_utf16);
        let mut locator_value = serde_json::json!({
            "chapterIndex": locator.chapter_index,
            "chapterKey": locator.chapter_key,
            "paragraphIndex": locator.paragraph_index,
            "offsetUtf16": locator.offset_utf16,
            "offset": locator.offset_utf16,
        });
        if let Some(percent) = percent {
            ensure!((0.0..=100.0).contains(&percent));
            locator_value["progressPercent"] = serde_json::json!(percent);
        }
        let locator_json = locator_value.to_string();

        let prior = tx
            .prepare_cached(
                "SELECT furthest_locator,coalesce(furthest_index,-1),coalesce(furthest_offset,-1)
                 FROM reading_progress WHERE book_id=?1",
            )?
            .query_row([id], |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })
            .optional()?;

        let ahead = match prior {
            None => true,
            Some((_, fi, _)) if fi < 0 => true,
            Some((raw_furthest, fi, fo)) => {
                if let Some(prev) = parse_text_locator(raw_furthest.as_deref()) {
                    (
                        locator.chapter_index,
                        locator.paragraph_index,
                        locator.offset_utf16,
                    ) > (prev.chapter_index, prev.paragraph_index, prev.offset_utf16)
                } else {
                    let prev_ch = fi as usize;
                    match locator.chapter_index.cmp(&prev_ch) {
                        std::cmp::Ordering::Greater => true,
                        std::cmp::Ordering::Less => false,
                        std::cmp::Ordering::Equal => {
                            packed_offset > fo || (fo <= 0 && packed_offset == 0)
                        }
                    }
                }
            }
        };

        if ahead {
            tx.prepare_cached(
                "INSERT INTO reading_progress(book_id,current_locator,furthest_locator,furthest_index,furthest_offset,updated_at)
                 VALUES(?1,?2,?2,?3,?4,CAST(unixepoch('subsec')*1000 AS INTEGER))
                 ON CONFLICT(book_id) DO UPDATE SET
                   current_locator=excluded.current_locator,
                   furthest_locator=excluded.furthest_locator,
                   furthest_index=excluded.furthest_index,
                   furthest_offset=excluded.furthest_offset,
                   updated_at=excluded.updated_at",
            )?
            .execute(params![id, locator_json, locator.chapter_index, packed_offset])?;
        } else {
            tx.prepare_cached(
                "UPDATE reading_progress SET current_locator=?2,updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE book_id=?1",
            )?
            .execute(params![id, locator_json])?;
        }

        tx.prepare_cached("UPDATE local_books SET last_opened_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=?1")?
            .execute([id])?;
        if let Some(tx) = owned {
            tx.commit()?;
        }
        Ok(())
    }
    /// Call only after effective end-of-chapter reading or explicit manual confirmation.
    pub fn complete(&self, id: &str, key: &str, done: bool) -> Result<()> {
        let round = "coalesce((SELECT reading_round FROM reading_progress WHERE book_id=?1),1)";
        let sql = if done {
            format!(
                "INSERT OR IGNORE INTO chapter_completions SELECT ?1,{round},?2,unixepoch()*1000 FROM spine_items WHERE book_id=?1 AND coalesce(stable_chapter_key,href)=?2"
            )
        } else {
            format!(
                "DELETE FROM chapter_completions WHERE book_id=?1 AND reading_round={round} AND chapter_key=?2"
            )
        };
        self.db.execute(&sql, [id, key])?;
        Ok(())
    }
    pub fn record_session(&self, id: &str, book: &str, start_ms: i64, seconds: u32) -> Result<()> {
        ensure!((1..=300).contains(&seconds));
        let end = start_ms
            .checked_add(i64::from(seconds) * 1000)
            .ok_or_else(|| anyhow::anyhow!("invalid time"))?;
        self.db.execute("INSERT OR IGNORE INTO reading_sessions(id,book_id,started_at,ended_at,active_spans_json,credited_seconds,sync_state) VALUES(?,?,?,?,?,?,'pending')",params![id,book,start_ms,end,format!("[[{start_ms},{end}]]"),seconds])?;
        Ok(())
    }
}
