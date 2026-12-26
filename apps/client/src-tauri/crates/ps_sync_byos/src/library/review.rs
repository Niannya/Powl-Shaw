//! Run the same merge in a transaction that rolls back before showing a preview.
//! The UI holds a handle to immutable input, never a path or an editable plan.
use super::*;
use ps_db::Partition;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};

pub(crate) enum Restoring<'a> {
    Direct,
    Preview(&'a mut BackupReview),
    Confirm(&'a BackupReview),
    Notes(&'a BackupReview, &'a mut NoteUndo),
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupReview {
    pub books: usize,
    pub marks: usize,
    pub groups: usize,
    pub originals: usize,
    pub removed: usize,
    pub conflicts: usize,
    pub invalid_books: usize,
    pub notes: NotePreview,
    #[serde(skip)]
    changes: Sha256,
    #[serde(skip)]
    matched: Sha256,
    #[serde(skip)]
    rows: Vec<Value>,
}

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NotePreview {
    pub matched: usize,
    pub duplicates: usize,
    pub unmatched: usize,
}

pub fn preview_library(p: &Partition, input: impl Read) -> Result<BackupReview> {
    ensure!(p.scope == "device");
    let mut review = BackupReview::default();
    Journal::open(&p.db)?.read_backup(input, &p.dir, Restoring::Preview(&mut review))?;
    Ok(review)
}
pub fn restore_reviewed(
    p: &mut Partition,
    input: impl Read,
    review: &BackupReview,
) -> Result<RestoreReport> {
    restore_with(p, input, Restoring::Confirm(review))
}
pub fn import_notes(p: &Partition, input: impl Read, review: &BackupReview) -> Result<NoteUndo> {
    ensure!(p.scope == "device");
    let mut undo = NoteUndo {
        destination: p.dir.clone(),
        inserted: vec![],
    };
    Journal::open(&p.db)?.read_backup(input, &p.dir, Restoring::Notes(review, &mut undo))?;
    Ok(undo)
}

pub struct NoteUndo {
    destination: PathBuf,
    inserted: Vec<(String, String)>,
}
fn note(db: &Connection, cols: &[String], id: &str) -> Result<Option<Value>> {
    let mut st = db.prepare_cached("SELECT * FROM marks WHERE id=? AND owned=1")?;
    let mut rows = st.query([id])?;
    rows.next()?.map(|r| json_row(r, cols)).transpose()
}

impl NoteUndo {
    pub fn count(&self) -> usize {
        self.inserted.len()
    }
    pub fn undo(&self, p: &Partition) -> Result<usize> {
        ensure!(p.scope == "device" && p.dir == self.destination);
        let tx =
            rusqlite::Transaction::new_unchecked(&p.db, rusqlite::TransactionBehavior::Immediate)?;
        let cols = columns(&tx, "marks")?;
        let mut removed = 0;
        for (id, expected) in &self.inserted {
            if let Some(now) = note(&tx, &cols, id)?
                && digest(serde_json::to_vec(&now)?) == *expected
            {
                removed += tx.execute("DELETE FROM marks WHERE id=? AND owned=1", [id])?;
            }
        }
        tx.commit()?;
        Ok(removed)
    }
}

fn signature(row: &Value, loc: &Value) -> String {
    digest(
        json!([
            row["book_id"],
            loc["chapterKey"],
            loc["paragraphIndex"],
            loc["startUtf16"],
            loc["endUtf16"],
            loc["spans"],
            row["quote"],
            row["note"]
        ])
        .to_string(),
    )
}

fn location(row: &Value) -> Option<Value> {
    let loc: Value = serde_json::from_str(row["locator_json"].as_str()?).ok()?;
    loc.is_object().then_some(loc)
}

fn matches_text(db: &Connection, row: &Value, loc: &Value) -> Result<bool> {
    let (Some(book), Some(quote), Some(ch), Some(key), Some(para), Some(start), Some(end)) = (
        row["book_id"].as_str(),
        row["quote"].as_str(),
        loc["chapterIndex"].as_i64(),
        loc["chapterKey"].as_str(),
        loc["paragraphIndex"].as_u64(),
        loc["startUtf16"].as_u64(),
        loc["endUtf16"].as_u64(),
    ) else {
        return Ok(false);
    };
    if ch < 0
        || key.is_empty()
        || quote.is_empty()
        || end <= start
        || end > u32::MAX as u64
        || para > u32::MAX as u64
    {
        return Ok(false);
    }
    if loc.get("spans").is_some() {
        let lines = db
            .prepare_cached(
                "SELECT paragraphs_json FROM spine_items
            WHERE book_id=?1 AND ordinal=?2 AND stable_chapter_key=?3 AND kind='chapter'",
            )?
            .query_row(params![book, ch, key], |r| r.get::<_, Option<String>>(0))
            .optional()?
            .flatten()
            .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok());
        return Ok(
            lines.is_some_and(|lines| ps_importer::verify_mark_spans(loc, quote, &lines).is_some())
        );
    }
    let text=db.prepare_cached("SELECT CASE WHEN json_valid(paragraphs_json) THEN json_extract(paragraphs_json,?4) END
       FROM spine_items WHERE book_id=?1 AND ordinal=?2 AND stable_chapter_key=?3 AND kind='chapter'")?
       .query_row(params![book,ch,key,format!("$[{para}]")],|r|r.get::<_,Option<String>>(0)).optional()?.flatten();
    Ok(text.is_some_and(|line| {
        quote.encode_utf16().count() as u64 == end - start
            && line
                .encode_utf16()
                .skip(start as usize)
                .take((end - start) as usize)
                .eq(quote.encode_utf16())
    }))
}

// Merge a complete entity at a time, independent of archive order. Trial,
// confirmation and direct restore use exactly the same admission decisions.
pub(super) fn merge_table(
    db: &Connection,
    table: &str,
    mut review: Option<&mut BackupReview>,
) -> Result<()> {
    let mut keys = db
        .prepare_cached("SELECT DISTINCT entity FROM restore_input WHERE kind=? ORDER BY entity")?;
    let mut input = db.prepare_cached(
        "SELECT data FROM restore_input WHERE kind=? AND entity=? ORDER BY rowid",
    )?;
    // An archive may contain dependent rows without the parent book. Check
    // the destination too, even when no metadata was available to validate.
    let mut invalid = db.prepare_cached(
        "SELECT 1 FROM restore_invalid WHERE id=?1
         UNION ALL SELECT 1 FROM local_books WHERE id=?1
           AND (status='taken_down' OR availability='quarantine')",
    )?;
    let mut incoming_head = db.prepare_cached(
        "SELECT 1 FROM journal_ops o JOIN restore_batch b ON b.id=o.id
         WHERE o.entity=? AND o.live=1",
    )?;
    let mut batch = db.prepare_cached("INSERT OR IGNORE INTO restore_batch VALUES(?)")?;
    for key in keys.query_map([table], |r| r.get::<_, String>(0))? {
        let entity = key?;
        let before = applied(db, &entity)?;
        if before.is_some() {
            db.execute_batch("SAVEPOINT backup_entity")?;
        }
        let mut admitted = false;
        let mut rows = input.query(params![table, entity])?;
        while let Some(r) = rows.next()? {
            let op: Operation = serde_json::from_str(&r.get::<_, String>(0)?)?;
            if invalid.exists([op.book_id()])?
                || !locator_available(db, &op)?
                || (table == "preferences" && op.row["key"] == "golden_metadata")
                || (table == "marks" && !op.deleted() && op.row["owned"] != 1)
            {
                continue;
            }
            admitted = true;
            batch.execute([&op.operation_id])?;
            if table == "marks"
                && op.deleted()
                && let Some(stats) = review.as_deref_mut()
            {
                stats.visit_mark_deletion(db, op)?;
            } else {
                merge(db, op)?;
            }
        }
        let Some(base) = before else { continue };
        if admitted {
            let live = live_versions(db, &entity)?;
            if !incoming_head.exists([&entity])? {
                // An old archive can contain just the retired base of an
                // unapplied cloud edit. It must not fork or project that edit.
                db.execute_batch("ROLLBACK TO backup_entity")?;
            } else if live.iter().all(|(op, _)| same_value(op, &base.0)) {
                // No change. Discard the entire incoming chain, including
                // trigger writes, but retain the existing book for file repair
                // and the existing mark for notes-only duplicate detection.
                db.execute_batch("ROLLBACK TO backup_entity")?;
                if matches!(table, "local_books" | "marks") {
                    batch.execute([&base.0.operation_id])?;
                }
            } else if let Some((equivalent, _)) =
                live.iter().find(|(op, _)| same_value(op, &base.0))
            {
                // The backup may join a branch that superseded the applied
                // hash without changing its value, alongside another edit.
                if !live.iter().any(|(_, hash)| hash == &base.1) {
                    remember(db, equivalent)?;
                }
            } else if !live
                .iter()
                .any(|(op, _)| op.table == "marks" && op.deleted())
            {
                // Even a causal successor from a backup requires consent to
                // replace local content. Preserve the applied value as a fork
                // of that base, without claiming the backup as its parent.
                let local = descendant(base.0.clone(), &writer(db)?, &[base])?;
                enqueue(db, local)?;
            }
        }
        db.execute_batch("RELEASE backup_entity")?;
    }
    Ok(())
}

impl BackupReview {
    pub(crate) fn record_conflicts(&mut self, db: &Connection) -> Result<()> {
        // Equal counts do not imply the same versions were reviewed.
        let mut st = db.prepare("SELECT data FROM journal_conflicts ORDER BY id")?;
        for data in st.query_map([], |r| r.get::<_, String>(0))? {
            self.changes.update(Sha256::digest(data?.as_bytes()));
            self.conflicts += 1;
        }
        Ok(())
    }

    // Mark tombstones take effect in merge itself, before materialization.
    pub(crate) fn visit_mark_deletion(&mut self, db: &Connection, op: Operation) -> Result<()> {
        let id = field(&op.row, "id");
        let cols = columns(db, "marks")?;
        let original = note(db, &cols, &id)?;
        merge(db, op.clone())?;
        if original.is_some() && note(db, &cols, &id)?.is_none() {
            self.visit(&op, original.as_ref())?;
        }
        Ok(())
    }
    pub(super) fn visit(&mut self, op: &Operation, local: Option<&Value>) -> Result<()> {
        self.changes
            .update(Sha256::digest(serde_json::to_vec(&(op, local))?));
        if op.deleted() {
            self.removed += 1;
        } else {
            match op.table.as_str() {
                "marks" => self.marks += 1,
                "local_books" => self.books += 1,
                "shelves" => self.groups += 1,
                _ => (),
            }
        }
        Ok(())
    }
    pub(crate) fn ensure_same(&self, expected: &Self) -> Result<()> {
        ensure!(
            self.conflicts == expected.conflicts
                && self.invalid_books == expected.invalid_books
                && self.originals == expected.originals
                && self.changes.clone().finalize() == expected.changes.clone().finalize(),
            "library changed since preview"
        );
        Ok(())
    }
    pub(crate) fn ensure_same_notes(&self, expected: &Self) -> Result<()> {
        ensure!(
            self.notes == expected.notes
                && self.matched.clone().finalize() == expected.matched.clone().finalize(),
            "notes changed since preview"
        );
        Ok(())
    }
    pub(crate) fn review_notes(&mut self, db: &Connection, collect: bool) -> Result<()> {
        let mut books = HashMap::new();
        // Resolve by original file identity. Matching a title is insufficient.
        let mut local=db.prepare("SELECT stable_identity,MIN(id) FROM local_books
           WHERE source_kind IN ('local','personal_cloud') AND status!='taken_down' AND availability='ready'
             AND NOT EXISTS(SELECT 1 FROM removed_from_shelf WHERE book_id=local_books.id)
             AND stable_identity LIKE 'sha256:%' GROUP BY stable_identity HAVING count(*)=1")?;
        let identities = local
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        let mut rows=db.prepare("SELECT o.data FROM restore_batch r JOIN journal_ops o ON o.id=r.id
           WHERE o.live=1 AND json_extract(o.data,'$.vault_id')='personal-backup'
             AND json_extract(o.data,'$.table')=? AND json_extract(o.data,'$.op')='put'
             AND NOT EXISTS(SELECT 1 FROM journal_ops x WHERE x.entity=o.entity AND x.live=1 AND x.id!=o.id)
           ORDER BY o.id")?;
        let mut source=db.prepare("SELECT json_extract(o.data,'$.row.id'),min(json_extract(o.data,'$.row.stable_identity'))
            FROM restore_batch r JOIN journal_ops o ON o.id=r.id
            WHERE json_extract(o.data,'$.vault_id')='personal-backup' AND json_extract(o.data,'$.table')='local_books'
              AND json_extract(o.data,'$.op')='put'
            GROUP BY 1 HAVING count(DISTINCT json_extract(o.data,'$.row.stable_identity'))=1")?;
        for pair in
            source.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        {
            let (book, identity) = pair?;
            if let Some(dest) = identities.get(&identity) {
                books.insert(book, dest.clone());
            }
        }
        let mut seen = HashSet::new();
        let mut existing = db.prepare(
            "SELECT book_id,locator_json,quote,note FROM marks WHERE owned=1 AND state='active'",
        )?;
        let mut imported = HashSet::new();
        let mut cursor = existing.query([])?;
        while let Some(r) = cursor.next()? {
            let row = json!({"book_id":r.get::<_,Option<String>>(0)?,"locator_json":r.get::<_,Option<String>>(1)?,"quote":r.get::<_,Option<String>>(2)?,"note":r.get::<_,Option<String>>(3)?});
            if let Some(loc) = location(&row) {
                if let Some(source) = loc["sourceMarkId"].as_str() {
                    imported.insert((field(&row, "book_id"), source.to_owned()));
                }
                seen.insert(signature(&row, &loc));
            }
        }
        let mut collision = db.prepare("SELECT 1 FROM marks WHERE id=?")?;
        for data in rows.query_map(["marks"], |r| r.get::<_, String>(0))? {
            let op: Operation = serde_json::from_str(&data?)?;
            let mut row = op.row;
            let id = field(&row, "id");
            if collision.exists([&id])? {
                self.notes.duplicates += 1;
                continue;
            }
            self.notes.unmatched += 1;
            if id.is_empty()
                || row["owned"] != 1
                || row["state"] != "active"
                || row["anchor_state"] != "anchored"
                || !matches!(row["kind"].as_str(), Some("highlight" | "note"))
            {
                continue;
            }
            let (Some(book), Some(mut loc)) = (books.get(&field(&row, "book_id")), location(&row))
            else {
                continue;
            };
            row["book_id"] = json!(book);
            if !matches_text(db, &row, &loc)? {
                continue;
            }
            self.notes.unmatched -= 1;
            if imported.contains(&(book.clone(), id.clone())) || !seen.insert(signature(&row, &loc))
            {
                self.notes.duplicates += 1;
                continue;
            }
            loc["bookId"] = json!(book);
            loc["sourceMarkId"] = json!(id);
            loc["exact"] = row["quote"].clone();
            loc["visibility"] = json!("private_self");
            row["visibility"] = json!("private_self");
            row["locator_json"] = json!(loc.to_string());
            self.notes.matched += 1;
            self.matched
                .update(Sha256::digest(serde_json::to_vec(&row)?));
            if collect {
                self.rows.push(row);
            }
        }
        Ok(())
    }
    pub(crate) fn add_notes(self, db: &Connection, undo: &mut NoteUndo) -> Result<()> {
        let cols = columns(db, "marks")?;
        for mut row in self.rows {
            // Allocate only after checking the preview. An undone copy has its
            // own permanent tombstone, so a later import also needs a fresh id.
            let id: String =
                db.query_row("SELECT 'import_' || lower(hex(randomblob(16)))", [], |r| {
                    r.get(0)
                })?;
            let mut loc = location(&row).context("missing import locator")?;
            ensure!(row["id"] != id);
            row["id"] = json!(id);
            loc["id"] = json!(id);
            if loc.get("markId").is_some() {
                loc["markId"] = json!(id);
            }
            row["locator_json"] = json!(loc.to_string());
            ensure!(insert_row(db, "marks", &cols, &row)? == 1);
            let saved = note(db, &cols, &id)?.context("missing note")?;
            undo.inserted
                .push((id, digest(serde_json::to_vec(&saved)?)));
        }
        Ok(())
    }
}
