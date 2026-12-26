CREATE TABLE IF NOT EXISTS bookmarks(
 id TEXT PRIMARY KEY,book_id TEXT NOT NULL REFERENCES local_books ON DELETE CASCADE,
 chapter_index INTEGER NOT NULL,chapter_key TEXT NOT NULL,chapter_title TEXT NOT NULL,
 excerpt TEXT NOT NULL,created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS book_metadata_overrides(
 book_id TEXT PRIMARY KEY REFERENCES local_books ON DELETE CASCADE,
 title TEXT,author TEXT,description TEXT,cover_asset_id TEXT,revision INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE TABLE IF NOT EXISTS file_bindings(
 book_id TEXT PRIMARY KEY REFERENCES local_books ON DELETE CASCADE,uri TEXT NOT NULL,
 permission_ref TEXT,fingerprint TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'ready'
 CHECK(status IN ('ready','missing','permission_lost','changed','offline')),modified_ns INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS binding_uri ON file_bindings(uri);
CREATE TABLE IF NOT EXISTS watch_roots(
 uri TEXT PRIMARY KEY,scan_cursor TEXT,updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS cover_variants(
 book_id TEXT REFERENCES local_books ON DELETE CASCADE,width INTEGER CHECK(width IN (240,480)),
 height INTEGER NOT NULL,relative_path TEXT NOT NULL,PRIMARY KEY(book_id,width)
) STRICT;
CREATE TABLE IF NOT EXISTS chapter_completions(
 book_id TEXT REFERENCES local_books ON DELETE CASCADE,reading_round INTEGER,
 chapter_key TEXT,completed_at INTEGER NOT NULL,PRIMARY KEY(book_id,reading_round,chapter_key)
) STRICT;
CREATE TABLE IF NOT EXISTS sync_segments(
 device_id TEXT,seq INTEGER,digest TEXT NOT NULL,state TEXT NOT NULL,offset_bytes INTEGER DEFAULT 0,
 PRIMARY KEY(device_id,seq)
) STRICT;
CREATE TABLE IF NOT EXISTS app_lock_settings(
 id INTEGER PRIMARY KEY CHECK(id=1),method TEXT NOT NULL,credential_ref TEXT,
 idle_seconds INTEGER NOT NULL,privacy_screen INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS migration_receipts(
 stage TEXT PRIMARY KEY,completed_at INTEGER NOT NULL,detail TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS quarantine(book_id TEXT PRIMARY KEY,reason TEXT NOT NULL,payload TEXT) STRICT;
CREATE TABLE IF NOT EXISTS pending_unlinks(book_id TEXT,relative_path TEXT,PRIMARY KEY(book_id,relative_path)) STRICT;

-- Cover the child lookups used by CASCADE and SET NULL. The existing shelf
-- key starts with shelf_id and the pinned marks index omits unpinned rows.
CREATE INDEX IF NOT EXISTS idx_assets_book ON assets(book_id);
CREATE INDEX IF NOT EXISTS idx_shelf_books_book ON shelf_books(book_id);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_book ON reading_sessions(book_id);
CREATE INDEX IF NOT EXISTS idx_marks_book ON marks(book_id);
CREATE INDEX IF NOT EXISTS idx_drafts_book ON drafts(book_id);
CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id);
CREATE INDEX IF NOT EXISTS idx_spine_asset ON spine_items(asset_id) WHERE asset_id IS NOT NULL;

-- Detaching preferences and checking for a surviving file owner also run
-- during removal. The preferences primary key starts with scope_key.
CREATE INDEX IF NOT EXISTS idx_book_preferences ON preferences(target_id) WHERE target_kind='book';
CREATE INDEX IF NOT EXISTS idx_assets_path ON assets(relative_path);
CREATE INDEX IF NOT EXISTS idx_cover_variants_path ON cover_variants(relative_path);

-- Independent of local_books so a failed unlink or checkpoint can be retried
-- even after the book and all of its children have been deleted.
CREATE TABLE IF NOT EXISTS denied_books(
 account_scope TEXT NOT NULL, book_ref TEXT NOT NULL, slug TEXT, reason TEXT NOT NULL,
 denied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(account_scope,book_ref)
) STRICT;
CREATE INDEX IF NOT EXISTS denied_book_slug ON denied_books(account_scope,slug) WHERE slug IS NOT NULL;
CREATE VIEW IF NOT EXISTS denied_local_books AS
 SELECT b.id, d.reason FROM local_books b JOIN denied_books d ON d.account_scope=b.scope_key
 AND (d.book_ref=coalesce(b.remote_ref,b.id) OR d.book_ref=b.id OR d.slug=b.slug)
 WHERE b.source_kind='reading_book';

-- installed_revision aliases content_revision (see initialize). The shell's
-- existing install transaction writes that column together with the chapters.
CREATE TRIGGER IF NOT EXISTS reading_revision_insert AFTER INSERT ON local_books
WHEN NEW.source_kind='reading_book'
BEGIN
 UPDATE local_books SET remote_revision=NEW.installed_revision
 WHERE id=NEW.id AND remote_revision < NEW.installed_revision;
 DELETE FROM denied_books WHERE NEW.enrolled=1 AND NEW.status!='taken_down'
 AND account_scope=NEW.scope_key AND book_ref=coalesce(NEW.remote_ref,NEW.id) AND reason='access_denied';
END;
CREATE TRIGGER IF NOT EXISTS reading_revision_install AFTER UPDATE OF content_revision ON local_books
WHEN NEW.source_kind='reading_book'
BEGIN
 UPDATE local_books SET remote_revision=NEW.installed_revision
 WHERE id=NEW.id AND remote_revision < NEW.installed_revision;
 DELETE FROM denied_books WHERE NEW.enrolled=1 AND NEW.status!='taken_down'
 AND account_scope=NEW.scope_key AND book_ref=coalesce(NEW.remote_ref,NEW.id) AND reason='access_denied';
END;
CREATE TABLE IF NOT EXISTS golden_kv(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,revision INTEGER DEFAULT 1,updated_at INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS book_identity ON local_books(stable_identity);
CREATE VIRTUAL TABLE IF NOT EXISTS chapter_fts USING fts5(book_id UNINDEXED,ordinal UNINDEXED,paragraph UNINDEXED,body,tokenize='trigram');
-- Reissuing an unchanged FTS5 option still rewrites the index configuration.
INSERT INTO chapter_fts(chapter_fts,rank)
SELECT 'secure-delete',1
WHERE NOT EXISTS(SELECT 1 FROM chapter_fts_config WHERE k='secure-delete' AND v=1);
CREATE TRIGGER IF NOT EXISTS drop_book_index AFTER DELETE ON local_books
BEGIN
 DELETE FROM chapter_fts WHERE rowid IN
   (SELECT id FROM chapter_fts_content WHERE c0=OLD.id);
END;
PRAGMA user_version=3;

CREATE TABLE IF NOT EXISTS mark_tombstones(id TEXT PRIMARY KEY,deleted_at INTEGER NOT NULL) STRICT;
CREATE TRIGGER IF NOT EXISTS remember_mark_delete AFTER DELETE ON marks
WHEN OLD.scope_key='device' AND OLD.owned=1
BEGIN
 INSERT OR IGNORE INTO mark_tombstones VALUES(OLD.id,unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS prevent_mark_resurrection BEFORE INSERT ON marks
WHEN NEW.scope_key='device' AND EXISTS(SELECT 1 FROM mark_tombstones WHERE id=NEW.id)
BEGIN SELECT RAISE(IGNORE); END;

CREATE TABLE IF NOT EXISTS spine_images(
 spine_id TEXT NOT NULL REFERENCES spine_items(id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, href TEXT NOT NULL, PRIMARY KEY(spine_id,ordinal)
) STRICT;

-- Derived from the local EPUB. The owning spine is the source of the reference.
CREATE TABLE IF NOT EXISTS epub_notes(
 spine_id TEXT NOT NULL REFERENCES spine_items(id) ON DELETE CASCADE,
 book_id TEXT NOT NULL, chapter_index INTEGER NOT NULL,
 paragraph_index INTEGER NOT NULL CHECK(paragraph_index>=0),
 ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 127),
 label TEXT NOT NULL CHECK(length(label)>0),
 body_text TEXT NOT NULL CHECK(length(body_text) BETWEEN 1 AND 4096),
 start_utf16 INTEGER NOT NULL CHECK(start_utf16>=0),
 end_utf16 INTEGER NOT NULL CHECK(end_utf16>start_utf16),
 PRIMARY KEY(spine_id,paragraph_index,ordinal),
 FOREIGN KEY(book_id,chapter_index) REFERENCES spine_items(book_id,ordinal) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS epub_notes_chapter ON epub_notes(book_id,chapter_index);

CREATE INDEX IF NOT EXISTS shelf_books_by_book ON shelf_books(book_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS recent_owned_marks ON marks(book_id,updated_at DESC) WHERE owned=1 AND state='active';
CREATE INDEX IF NOT EXISTS visible_shelf ON local_books(source_kind,last_opened_at DESC)
 WHERE availability!='quarantine' AND status!='taken_down';
CREATE INDEX IF NOT EXISTS sessions_by_start ON reading_sessions(started_at,book_id,credited_seconds);
CREATE INDEX IF NOT EXISTS bookmarks_by_chapter ON bookmarks(book_id,chapter_index);
CREATE TRIGGER IF NOT EXISTS forget_bookmark_locator AFTER DELETE ON bookmarks
BEGIN
 DELETE FROM preferences WHERE target_kind='book' AND target_id=OLD.book_id
    AND key='bookmark.locator:'||OLD.id;
END;

-- Use a portable book preference. Removing a shelf entry on another device
-- must never grant permission to unlink the original on this device.
CREATE VIEW IF NOT EXISTS removed_from_shelf AS
 SELECT target_id AS book_id FROM preferences
 WHERE scope_key='device' AND target_kind='book' AND key='shelf.removed' AND value_json='true';
