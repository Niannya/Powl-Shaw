use super::*;
use serde_json::Value;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookRevisions {
    pub remote_revision: u64,
    pub installed_revision: u64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub current_locator: Option<Value>,
    pub furthest_locator: Option<Value>,
    pub reading_round: u64,
    pub completed_chapter_keys: Vec<String>,
    pub credited_seconds: u64,
}

impl Partition {
    pub fn progress(&self, id: &str) -> Result<Progress> {
        let (current,furthest,round)=self.db.query_row(
 "SELECT current_locator,furthest_locator,coalesce(reading_round,1) FROM local_books b
 LEFT JOIN reading_progress p ON p.book_id=b.id WHERE b.id=? AND status!='taken_down' AND availability!='quarantine'
 AND (b.source_kind IN ('local','personal_cloud') OR (b.source_kind='reading_book' AND b.enrolled=1
 AND NOT EXISTS(SELECT 1 FROM denied_local_books d WHERE d.id=b.id)))",[id],
 |r|Ok((r.get::<_,Option<String>>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,u64>(2)?)))?;
        let completed_chapter_keys=self.db.prepare_cached(
 "SELECT chapter_key FROM chapter_completions WHERE book_id=? AND reading_round=? ORDER BY chapter_key"
 )?.query_map(params![id,round],|r|r.get(0))?.collect::<rusqlite::Result<_>>()?;
        let credited_seconds = self.db.query_row(
            "SELECT coalesce(sum(credited_seconds),0) FROM reading_sessions WHERE book_id=?",
            [id],
            |r| r.get(0),
        )?;
        Ok(Progress {
            current_locator: current.as_deref().map(serde_json::from_str).transpose()?,
            furthest_locator: furthest.as_deref().map(serde_json::from_str).transpose()?,
            reading_round: round,
            completed_chapter_keys,
            credited_seconds,
        })
    }
    pub fn next_round(&self, id: &str) -> Result<()> {
        self.db.execute("INSERT INTO reading_progress(book_id,reading_round,updated_at) VALUES(?,2,unixepoch()*1000)
 ON CONFLICT(book_id) DO UPDATE SET current_locator=NULL,furthest_locator=NULL,completed_json='[]',
 furthest_index=-1,furthest_offset=-1,reading_round=reading_round+1,updated_at=excluded.updated_at",[id])?;
        Ok(())
    }
    pub fn clear_progress(&self, id: &str) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        for sql in [
            "DELETE FROM reading_progress WHERE book_id=?",
            "DELETE FROM chapter_completions WHERE book_id=?",
        ] {
            tx.execute(sql, [id])?;
        }
        ensure!(
            tx.execute(
                "UPDATE local_books SET last_opened_at=NULL WHERE id=?",
                [id]
            )? == 1
        );
        if tx.table_exists(None, "client_settings")? {
            tx.execute("DELETE FROM client_settings WHERE key='finished:'||?", [id])?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn correct_session(&self, session: &str, seconds: u32) -> Result<()> {
        ensure!((1..=300).contains(&seconds));
        ensure!(self.db.execute("UPDATE reading_sessions SET credited_seconds=?1,ended_at=started_at+?1*1000,
 active_spans_json=json_array(json_array(started_at,started_at+?1*1000)),sync_state='pending' WHERE id=?2",params![seconds,session])?==1);
        Ok(())
    }
    pub fn delete_session(&self, session: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM reading_sessions WHERE id=?", [session])?;
        Ok(())
    }
    pub fn book_revisions(&self, reference: &str) -> Result<Option<BookRevisions>> {
        Ok(self
            .db
            .query_row(
                "SELECT remote_revision,installed_revision FROM local_books
                 WHERE source_kind='reading_book' AND coalesce(remote_ref,id)=?",
                [reference],
                |row| {
                    Ok(BookRevisions {
                        remote_revision: row.get(0)?,
                        installed_revision: row.get(1)?,
                    })
                },
            )
            .optional()?)
    }

    pub fn set_enrollment(
        &self,
        reference: &str,
        enrolled: bool,
        status: &str,
        revision: u64,
    ) -> Result<()> {
        ensure!(self.scope != "device" && matches!(status, "active" | "recruiting" | "concluded"));
        self.db.execute(
            "UPDATE local_books SET enrolled=?1,status=?2,remote_revision=?3
             WHERE source_kind='reading_book' AND coalesce(remote_ref,id)=?4
             AND status!='taken_down' AND remote_revision<=?3",
            params![enrolled, status, revision, reference],
        )?;
        Ok(())
    }
}
