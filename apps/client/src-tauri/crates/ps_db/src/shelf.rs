use super::*;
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
        let personal = self.scope == "device";
        let mut q=self.db.prepare("SELECT b.id,b.stable_identity,coalesce(o.title,b.title),coalesce(o.author,b.author,''),coalesce(o.description,b.description),b.publisher,b.isbn,b.language,b.format,coalesce(o.cover_asset_id,b.cover_asset_id),b.storage_mode,coalesce(f.status,'ready'),CASE WHEN json_valid(p.current_locator) THEN coalesce(json_extract(p.current_locator,'$.chapterIndex'),0) ELSE 0 END,
 (SELECT count(*) FROM spine_items WHERE book_id=b.id),
 strftime('%Y-%m-%dT%H:%M:%fZ',b.last_opened_at/1000.0,'unixepoch'),strftime('%Y-%m-%dT%H:%M:%fZ',coalesce(nullif(b.imported_at,0),b.created_at)/1000.0,'unixepoch'),b.file_size_bytes,(b.availability='ready' AND coalesce(f.status,'ready')='ready'),coalesce(b.remote_ref,b.id),b.slug,coalesce(p.reading_round,1),
 coalesce((SELECT 1.0*a.width/a.height FROM assets a WHERE a.book_id=b.id AND a.id=coalesce(o.cover_asset_id,b.cover_asset_id) AND a.kind='cover' AND a.state='ready' AND a.width>0 AND a.height>0),
          (SELECT 1.0*v.width/v.height FROM cover_variants v WHERE v.book_id=b.id AND v.width>0 AND v.height>0 ORDER BY v.width DESC LIMIT 1))
 FROM local_books b LEFT JOIN book_metadata_overrides o ON o.book_id=b.id LEFT JOIN file_bindings f ON f.book_id=b.id LEFT JOIN reading_progress p ON p.book_id=b.id
 WHERE b.availability!='quarantine' AND b.status!='taken_down' AND ((?1 AND b.source_kind IN ('local','personal_cloud')) OR (NOT ?1 AND b.source_kind='reading_book' AND b.enrolled=1
 AND NOT EXISTS(SELECT 1 FROM denied_local_books d WHERE d.id=b.id))) ORDER BY b.last_opened_at DESC")?;
        let mut result = Vec::new();
        let mut rows = q.query([personal])?;
        while let Some(r) = rows.next()? {
            let id: String = r.get(0)?;
            let total: usize = r.get(13)?;
            let chapter = r.get(12)?;
            let completed:Vec<String>=self.db.prepare_cached("SELECT chapter_key FROM chapter_completions WHERE book_id=? AND reading_round=? ORDER BY chapter_key")?.query_map(params![id,r.get::<_,i64>(20)?],|r|r.get(0))?.collect::<rusqlite::Result<_>>()?;
            let groups=self.db.prepare_cached("SELECT s.id FROM shelves s JOIN shelf_books m ON s.id=m.shelf_id WHERE m.book_id=? AND s.deleted_at IS NULL AND m.deleted_at IS NULL ORDER BY s.sort_order")?.query_map([&id],|r|r.get(0))?.collect::<rusqlite::Result<_>>()?;
            let title = self
                .db
                .query_row(
                    "SELECT coalesce(title,'') FROM spine_items WHERE book_id=? AND ordinal=?",
                    params![id, chapter],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or_default();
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
                progress_percent: 100. * completed.len() as f64 / total.max(1) as f64,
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
    pub fn groups(&self) -> Result<Vec<ShelfGroup>> {
        Ok(self.db.prepare("SELECT s.id,s.name,s.sort_order,count(m.book_id) FROM shelves s LEFT JOIN shelf_books m ON m.shelf_id=s.id AND m.deleted_at IS NULL WHERE s.deleted_at IS NULL GROUP BY s.id ORDER BY s.sort_order")?.query_map([],|r|Ok(ShelfGroup{id:r.get(0)?,name:r.get(1)?,sort_order:r.get(2)?,book_count:r.get(3)?}))?.collect::<rusqlite::Result<_>>()?)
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
