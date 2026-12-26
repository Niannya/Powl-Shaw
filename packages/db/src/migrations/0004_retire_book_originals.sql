-- 07 §4 R2 — the whole-book source package is never a routable asset. The
-- pre-P5 pipeline stored it as an active `reading_book` media row with
-- chapter_index NULL; a reader who had passed the spoiler lock could download
-- the entire book. The route independently rejects index-less assets. Keep a
-- tombstone with the storage key for an audited, backup-gated object purge.
UPDATE media_assets SET status = 'deleted', updated_at = CURRENT_TIMESTAMP
WHERE owner_type = 'reading_book' AND chapter_index IS NULL AND status <> 'deleted';
