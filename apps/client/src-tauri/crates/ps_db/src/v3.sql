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
CREATE TABLE IF NOT EXISTS golden_kv(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,revision INTEGER DEFAULT 1,updated_at INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS book_identity ON local_books(stable_identity);
CREATE VIRTUAL TABLE IF NOT EXISTS chapter_fts USING fts5(book_id UNINDEXED,ordinal UNINDEXED,paragraph UNINDEXED,body,tokenize='trigram');
INSERT INTO chapter_fts(chapter_fts,rank) VALUES('secure-delete',1);
CREATE TRIGGER IF NOT EXISTS drop_book_index AFTER DELETE ON local_books
BEGIN DELETE FROM chapter_fts WHERE book_id=OLD.id; END;
PRAGMA user_version=3;
