use super::*;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(super) fn restore_book(db: &Connection, b: &Value, scope: &str) -> Result<()> {
    let id = b["id"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("missing id"))?;
    let kind = b["sourceKind"].as_str().unwrap_or("local");
    ensure!(
        (scope == "device") == matches!(kind, "local" | "personal_cloud")
            || LegacyDemoFilter::known(id),
        "cross-partition book"
    );
    if (scope == "device") == matches!(kind, "local" | "personal_cloud") {
        db.execute("INSERT INTO local_books(id,source_kind,title,author,stable_identity,format,created_at,last_opened_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",params![id,kind,b["title"].as_str().unwrap_or_default(),b["author"].as_str(),b["stableIdentity"].as_str().unwrap_or_default(),b["format"].as_str().unwrap_or("TXT"),b["lastOpenedAt"].as_i64().unwrap_or(0),b["lastOpenedAt"].as_i64()])?;
    }
    Ok(())
}
fn resolve(db: &Connection, dir: &Path, b: &mut Candidate) -> Result<()> {
    let id = &b.id;
    if let Some((identity, released)) = db
        .query_row(
            "SELECT stable_identity,local_file_released FROM local_books WHERE id=?",
            [id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
        )
        .optional()?
    {
        if !b.stable_identity.is_empty() && identity != b.stable_identity {
            b.has_import_evidence = true;
        }
        b.stable_identity = identity;
        b.local_file_released |= released;
    }
    b.has_import_evidence|=db.query_row("SELECT EXISTS(SELECT 1 FROM assets WHERE book_id=?1 AND kind='source_book' UNION SELECT 1 FROM file_bindings WHERE book_id=?1)",[id],|r|r.get::<_,bool>(0))?;
    if let Some(s)=db.query_row("SELECT value_json FROM preferences WHERE target_kind='book' AND target_id=? AND key='golden_metadata'",[id],|r|r.get::<_,String>(0)).optional()?{
 let mut meta:Candidate=serde_json::from_str(&s)?;meta.id=id.clone();
 b.has_import_evidence|=LegacyDemoFilter::classify(&meta)==Decision::Keep;
 }
    if ps_db::safe_key(id) {
        let folder = dir.join("books").join(id);
        let mut disk = Vec::new();
        if folder.try_exists()? {
            ensure!(folder.canonicalize()?.starts_with(dir.canonicalize()?));
            for n in 0..100000 {
                let f = folder.join(format!("golden-{n}.json"));
                if !f.try_exists()? {
                    break;
                }
                ensure!(!f.is_symlink());
                disk.push(serde_json::from_reader::<_, Chapter>(fs::File::open(f)?)?);
            }
        }
        if b.chapters.is_empty() {
            b.chapters = disk;
        } else if !disk.is_empty() && content_digest(&disk) != content_digest(&b.chapters) {
            b.has_import_evidence = true;
        }
    }
    Ok(())
}
pub fn clean(db: &Connection, dir: &Path, scope: &str) -> Result<()> {
    let raw = db
        .query_row(
            "SELECT value_json FROM golden_kv WHERE key='state_v1'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let mut state: Value = serde_json::from_str(raw.as_deref().unwrap_or("{}"))?;
    let mut books = BTreeMap::new();
    for b in state["books"].as_array().into_iter().flatten() {
        restore_book(db, b, scope)?;
        let candidate: Candidate = serde_json::from_value(b.clone())?;
        books.insert(candidate.id.clone(), candidate);
    }
    for id in db
        .prepare("SELECT id FROM local_books")?
        .query_map([], |r| r.get::<_, String>(0))?
    {
        let id = id?;
        books.entry(id.clone()).or_insert_with(|| Candidate {
            id,
            ..Default::default()
        });
    }
    for (id, mut b) in books {
        resolve(db, dir, &mut b)?;
        let exists = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM local_books WHERE id=?)",
            [&id],
            |r| r.get::<_, bool>(0),
        )?;
        let decision = LegacyDemoFilter::classify(&b);
        if decision == Decision::Quarantine {
            db.execute(
                "INSERT OR REPLACE INTO quarantine VALUES(?,'incomplete fingerprint',?)",
                params![id, serde_json::to_string(&b)?],
            )?;
            db.execute(
                "UPDATE local_books SET availability='quarantine' WHERE id=?",
                [&id],
            )?;
        }
        if !exists && decision == Decision::Demo {
            for mark in state["marks"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|m| m["bookId"] == id)
            {
                if let Some(note) = mark["note"].as_str().filter(|s| !s.trim().is_empty()) {
                    db.execute("INSERT INTO marks(id,kind,note,anchor_state,detached_at,updated_at) VALUES(?,'note',?,'detached',unixepoch()*1000,?) ON CONFLICT(id) DO NOTHING",params![mark["id"].as_str(),note,mark["createdAt"].as_i64().unwrap_or(0)])?;
                }
            }
            if let Some(memo) = state["memos"][&id].as_str()
                && !LegacyDemoFilter::matches_memo(&b, memo)
            {
                db.execute("INSERT INTO marks(id,kind,note,anchor_state,detached_at,updated_at) VALUES(?,'book_note',?,'detached',unixepoch()*1000,0) ON CONFLICT(id) DO NOTHING",params![format!("memo:{id}"),memo])?;
            }
        }
        if exists {
            for mark in state["marks"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|m| m["bookId"] == id)
            {
                db.execute("INSERT INTO marks(id,book_id,kind,quote,note,color,style,locator_json,updated_at) VALUES(?,?,'note',?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",params![mark["id"].as_str(),id,mark["quote"].as_str(),mark["note"].as_str(),mark["color"].as_str(),mark["style"].as_str(),mark.to_string(),mark["createdAt"].as_i64().unwrap_or(0)])?;
            }
            if let Some(memo) = state["memos"][&id].as_str() {
                db.execute("INSERT INTO marks(id,book_id,kind,note,updated_at) VALUES(?,?,'book_note',?,0) ON CONFLICT(id) DO NOTHING",params![format!("memo:{id}"),id,memo])?;
            }
            if let Some(progress) = state["progress"].get(&id) {
                db.execute("INSERT INTO reading_progress(book_id,current_locator,updated_at) VALUES(?,?,?) ON CONFLICT(book_id) DO NOTHING",params![id,progress.to_string(),progress["updatedAt"].as_i64().unwrap_or(0)])?;
            }
        }
        if decision == Decision::Demo {
            let memos=db.prepare("SELECT id,note FROM marks WHERE book_id=? AND kind='book_note' AND note IS NOT NULL")?.query_map([&id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            for (key, note) in memos {
                if LegacyDemoFilter::matches_memo(&b, &note) {
                    db.execute("DELETE FROM marks WHERE id=?", [key])?;
                }
            }
            for n in 0..b.chapters.len() {
                db.execute(
                    "INSERT OR IGNORE INTO pending_unlinks VALUES(?,?)",
                    params![id, format!("books/{id}/golden-{n}.json")],
                )?;
            }
            ps_db::detach_and_delete(db, &id)?;
            let digest = LegacyDemoFilter::id_digest(&id);
            db.execute("INSERT OR IGNORE INTO byos_tombstones VALUES('legacy-demo-v1',?1,1,?1,unixepoch()*1000,1)",[digest])?;
            for key in ["progress", "memos"] {
                if let Some(map) = state[key].as_object_mut() {
                    map.remove(&id);
                }
            }
            for (key, field) in [("marks", "bookId"), ("books", "id")] {
                if let Some(items) = state[key].as_array_mut() {
                    items.retain(|m| m[field] != id);
                }
            }
        } else if exists {
            for (i, c) in b.chapters.iter().enumerate() {
                db.execute("INSERT INTO spine_items(id,book_id,ordinal,kind,href,stable_chapter_key,fts_rowid,paragraphs_json) VALUES(?1,?2,?3,'chapter',?4,?4,?3+1,?5) ON CONFLICT(book_id,ordinal) DO UPDATE SET stable_chapter_key=?4,paragraphs_json=?5",params![format!("golden:{id}:{i}"),id,i,c.id,json!(c.paragraphs).to_string()])?;
                if decision == Decision::Keep {
                    ps_db::index_chapter(db, &id, i, &c.paragraphs)?;
                }
            }
        }
    }
    // Backfill only explicit completion keys. A furthest position does not imply completion.
    db.execute_batch("INSERT OR IGNORE INTO chapter_completions(book_id,reading_round,chapter_key,completed_at)
    SELECT p.book_id,p.reading_round,coalesce(s.stable_chapter_key,s.href),p.updated_at FROM reading_progress p
    JOIN json_each(p.completed_json) j JOIN spine_items s ON s.book_id=p.book_id
    AND ((j.type='integer' AND j.value=s.ordinal) OR (j.type='text' AND j.value=coalesce(s.stable_chapter_key,s.href)));
    INSERT OR IGNORE INTO bookmarks
    SELECT 'bookmark:'||p.book_id||':'||s.ordinal,p.book_id,s.ordinal,coalesce(s.stable_chapter_key,s.href),coalesce(s.title,''),'',p.updated_at
    FROM reading_progress p JOIN json_each(CASE WHEN json_valid(p.current_locator) THEN p.current_locator ELSE '{}' END,'$.bookmarkedChapters') j
    JOIN spine_items s ON s.book_id=p.book_id AND s.ordinal=j.value;")?;
    if raw.is_some() {
        db.execute(
            "UPDATE golden_kv SET value_json=? WHERE key='state_v1'",
            [state.to_string()],
        )?;
    }
    Ok(())
}
