-- 0015: mobile reading and sync. Existing clients continue to create web sessions.
ALTER TABLE reading_books ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE reading_chapters ADD COLUMN shared_bubble_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
-- D93 (2026-12-24): retire automatic chapter spoiler locks and align SQLite default to 0.
CREATE TABLE reading_enrollments_d93 (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL REFERENCES reading_books(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES authors(id) ON DELETE SET NULL,
  last_chapter_index INTEGER NOT NULL DEFAULT 1,
  last_scroll_paragraph INTEGER NOT NULL DEFAULT 0,
  completed_chapters_json TEXT NOT NULL DEFAULT '[]',
  spoiler_lock_enabled INTEGER NOT NULL DEFAULT 0,
  enrolled_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  current_chapter_index INTEGER NOT NULL DEFAULT 1,
  current_scroll_paragraph INTEGER NOT NULL DEFAULT 0,
  current_scroll_ratio REAL NOT NULL DEFAULT 0,
  last_read_at TEXT NOT NULL DEFAULT '',
  reading_seconds INTEGER NOT NULL DEFAULT 0 CHECK (reading_seconds >= 0),
  reading_time_through INTEGER NOT NULL DEFAULT 0 CHECK (reading_time_through >= 0)
);
--> statement-breakpoint
INSERT INTO reading_enrollments_d93 (
  id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph,
  completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at,
  current_chapter_index, current_scroll_paragraph, current_scroll_ratio,
  last_read_at, reading_seconds, reading_time_through
)
SELECT
  id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph,
  completed_chapters_json, 0, enrolled_at, updated_at,
  current_chapter_index, current_scroll_paragraph, current_scroll_ratio,
  last_read_at, reading_seconds, reading_time_through
FROM reading_enrollments;
--> statement-breakpoint
DROP TABLE reading_enrollments;
--> statement-breakpoint
ALTER TABLE reading_enrollments_d93 RENAME TO reading_enrollments;
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_reading_enrollment ON reading_enrollments(book_id,user_id);
--> statement-breakpoint
CREATE INDEX idx_reading_enrollments_user ON reading_enrollments(user_id,book_id);
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN session_kind TEXT NOT NULL DEFAULT 'web' CHECK(session_kind IN ('web','device'));
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN parent_session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE;
--> statement-breakpoint
CREATE INDEX idx_sessions_parent ON sessions(parent_session_id);
--> statement-breakpoint

CREATE TABLE mobile_streams (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('book','user')),
  scope_ref TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 1,
  head_seq INTEGER NOT NULL DEFAULT 0,
  floor_seq INTEGER NOT NULL DEFAULT 0,
  bulk INTEGER NOT NULL DEFAULT 0 CHECK(bulk IN (0,1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_mobile_stream_scope ON mobile_streams(kind,scope_ref);
--> statement-breakpoint
CREATE TABLE mobile_changes (
  stream_id TEXT NOT NULL REFERENCES mobile_streams(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_ref TEXT NOT NULL,
  root_ref TEXT,
  op TEXT NOT NULL CHECK(op IN ('upsert','delete','reset')),
  created_at TEXT NOT NULL,
  PRIMARY KEY(stream_id,seq)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE mobile_circle_feed (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  entity_ref TEXT NOT NULL,
  root_ref TEXT,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE mobile_mutation_receipts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id,operation_id)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX idx_mobile_receipts_created ON mobile_mutation_receipts(created_at);
--> statement-breakpoint
CREATE TABLE mobile_session_codes (
  code_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_label TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_mobile_codes_expires ON mobile_session_codes(expires_at);
--> statement-breakpoint
CREATE INDEX idx_mobile_codes_user ON mobile_session_codes(user_id);
--> statement-breakpoint

-- Compare revision to expectedRevision in the write predicate. Revoking a bit
-- requires clearing the corresponding field in the same UPDATE.
CREATE TABLE local_reading_shares (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_identity TEXT NOT NULL,
  policy_mask INTEGER NOT NULL DEFAULT 0 CHECK(typeof(policy_mask)='integer' AND policy_mask BETWEEN 0 AND 127),
  revision INTEGER NOT NULL DEFAULT 1,
  title TEXT CHECK((policy_mask & 1) != 0 OR title IS NULL),
  author TEXT CHECK((policy_mask & 2) != 0 OR author IS NULL),
  publisher TEXT CHECK((policy_mask & 4) != 0 OR publisher IS NULL),
  isbn TEXT CHECK((policy_mask & 8) != 0 OR isbn IS NULL),
  progress REAL CHECK((policy_mask & 16) != 0 OR progress IS NULL),
  reading_seconds INTEGER CHECK((policy_mask & 32) != 0 OR reading_seconds IS NULL),
  finished_at TEXT CHECK((policy_mask & 64) != 0 OR finished_at IS NULL),
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_local_share_book ON local_reading_shares(user_id,book_identity);
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_local_share_owner ON local_reading_shares(id,user_id);
--> statement-breakpoint
CREATE TABLE local_reading_excerpts (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  share_id TEXT NOT NULL,
  quote_text TEXT NOT NULL CHECK(typeof(quote_text)='text' AND instr(quote_text,char(0))=0 AND length(quote_text)<=300),
  note_text TEXT NOT NULL DEFAULT '' CHECK(typeof(note_text)='text' AND instr(note_text,char(0))=0 AND length(note_text)<=1000),
  visibility TEXT NOT NULL CHECK(visibility IN ('public','members_only','private_self')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(share_id,user_id) REFERENCES local_reading_shares(id,user_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX idx_local_excerpts_share ON local_reading_excerpts(share_id,user_id);
--> statement-breakpoint
CREATE INDEX idx_local_excerpts_user ON local_reading_excerpts(user_id,updated_at);
--> statement-breakpoint
CREATE TABLE local_excerpt_replies (
  id TEXT PRIMARY KEY NOT NULL,
  excerpt_id TEXT NOT NULL REFERENCES local_reading_excerpts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
--> statement-breakpoint
CREATE INDEX idx_local_replies_excerpt ON local_excerpt_replies(excerpt_id,created_at);
--> statement-breakpoint
CREATE INDEX idx_local_replies_user ON local_excerpt_replies(user_id);
--> statement-breakpoint
CREATE TABLE local_excerpt_reactions (
  excerpt_id TEXT NOT NULL REFERENCES local_reading_excerpts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(excerpt_id,user_id)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX idx_local_reactions_user ON local_excerpt_reactions(user_id);
--> statement-breakpoint
CREATE TABLE reading_time_days (
  enrollment_id TEXT NOT NULL REFERENCES reading_enrollments(id) ON DELETE CASCADE,
  day_utc INTEGER NOT NULL,
  spans_json TEXT NOT NULL,
  covered_seconds INTEGER NOT NULL CHECK(covered_seconds BETWEEN 0 AND 86400),
  PRIMARY KEY(enrollment_id,day_utc)
) WITHOUT ROWID;
--> statement-breakpoint

-- Backfill once for existing chapters. Counter-only updates are not chapter edits.
UPDATE reading_chapters SET shared_bubble_count = (
  SELECT count(*) FROM margin_bubbles
  WHERE target_type='book_chapter' AND target_id=reading_chapters.id AND visibility='co_reading_shared' AND note_text <> '[批注已撤回]'
);
--> statement-breakpoint

-- Streams are registered by the initial snapshot. Only subscribed scopes need deltas.
-- SQLite serializes writers. Advance the head in the same statement as its log entry.
CREATE TRIGGER mobile_changes_advance AFTER INSERT ON mobile_changes
BEGIN
  UPDATE mobile_streams SET head_seq=NEW.seq WHERE id=NEW.stream_id AND head_seq<NEW.seq;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_feed_trim AFTER INSERT ON mobile_circle_feed WHEN NEW.seq>8192
BEGIN
  DELETE FROM mobile_circle_feed WHERE seq<=NEW.seq-8192;
END;
--> statement-breakpoint

CREATE TRIGGER mobile_reading_books_insert AFTER INSERT ON reading_books
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'book',NEW.id,NEW.id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_reading_books_update AFTER UPDATE ON reading_books
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'book',NEW.id,NEW.id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_reading_books_delete AFTER DELETE ON reading_books
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'book',OLD.id,OLD.id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=OLD.id;
END;
--> statement-breakpoint

CREATE TRIGGER mobile_reading_chapters_insert AFTER INSERT ON reading_chapters
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'chapter',NEW.id,NEW.book_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=NEW.book_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_reading_chapters_update AFTER UPDATE OF book_id,chapter_index,title,sanitized_html,word_count ON reading_chapters
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'chapter',OLD.id,OLD.book_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=OLD.book_id
    AND (OLD.book_id<>NEW.book_id);
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'chapter',NEW.id,NEW.book_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=NEW.book_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_reading_chapters_delete AFTER DELETE ON reading_chapters
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'chapter',OLD.id,OLD.book_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=OLD.book_id;
END;
--> statement-breakpoint

CREATE TRIGGER mobile_reading_essays_insert AFTER INSERT ON reading_essays
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'essay',NEW.id,NEW.book_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=NEW.book_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_reading_essays_update AFTER UPDATE ON reading_essays
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'essay',OLD.id,OLD.book_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=OLD.book_id
    AND (OLD.book_id<>NEW.book_id);
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'essay',NEW.id,NEW.book_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=NEW.book_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_reading_essays_delete AFTER DELETE ON reading_essays
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'essay',OLD.id,OLD.book_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='book' AND scope_ref=OLD.book_id;
END;
--> statement-breakpoint

CREATE TRIGGER mobile_reading_enrollments_insert AFTER INSERT ON reading_enrollments
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'enrollment',NEW.id,NEW.book_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_reading_enrollments_update AFTER UPDATE ON reading_enrollments
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'enrollment',NEW.id,NEW.book_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_reading_enrollments_delete AFTER DELETE ON reading_enrollments
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'enrollment',OLD.id,OLD.book_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=OLD.user_id;
END;
--> statement-breakpoint

CREATE TRIGGER mobile_reading_bookmarks_insert AFTER INSERT ON reading_bookmarks
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bookmark',NEW.id,NEW.book_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_reading_bookmarks_update AFTER UPDATE ON reading_bookmarks
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bookmark',NEW.id,NEW.book_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_reading_bookmarks_delete AFTER DELETE ON reading_bookmarks
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bookmark',OLD.id,OLD.book_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=OLD.user_id;
END;
--> statement-breakpoint

CREATE TRIGGER mobile_local_reading_shares_insert AFTER INSERT ON local_reading_shares
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'share',NEW.id,NEW.id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_local_reading_shares_update AFTER UPDATE ON local_reading_shares
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'share',NEW.id,NEW.id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_local_reading_shares_delete AFTER DELETE ON local_reading_shares
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'share',OLD.id,OLD.id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=OLD.user_id;
END;
--> statement-breakpoint

CREATE TRIGGER mobile_local_reading_excerpts_insert AFTER INSERT ON local_reading_excerpts
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'excerpt',NEW.id,NEW.share_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=NEW.user_id;
  INSERT INTO mobile_circle_feed(kind,entity_ref,root_ref,created_at)
  SELECT 'excerpt',NEW.id,NEW.share_id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE NEW.visibility<>'private_self'
    AND NOT EXISTS (SELECT 1 FROM mobile_streams WHERE bulk=1 AND kind='user' AND scope_ref=NEW.user_id);
END;
--> statement-breakpoint
CREATE TRIGGER mobile_local_reading_excerpts_update AFTER UPDATE ON local_reading_excerpts
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'excerpt',NEW.id,NEW.share_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER mobile_local_reading_excerpts_delete AFTER DELETE ON local_reading_excerpts
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'excerpt',OLD.id,OLD.share_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=OLD.user_id;
END;
--> statement-breakpoint

CREATE TRIGGER mobile_margin_bubbles_insert AFTER INSERT ON margin_bubbles
BEGIN
  UPDATE reading_chapters SET shared_bubble_count=shared_bubble_count+1
  WHERE id=NEW.target_id AND NEW.target_type='book_chapter' AND NEW.visibility='co_reading_shared' AND NEW.note_text <> '[批注已撤回]';
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bubble',NEW.id,NEW.target_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND (kind,scope_ref)=(
    SELECT CASE WHEN NEW.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN NEW.visibility='private_self' THEN NEW.user_id ELSE c.book_id END
    FROM reading_chapters c WHERE c.id=NEW.target_id AND NEW.target_type='book_chapter'
  );
  INSERT INTO mobile_circle_feed(kind,entity_ref,root_ref,created_at)
  SELECT 'bubble',NEW.id,NEW.target_id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE NEW.target_type='book_chapter' AND NEW.visibility='co_reading_shared'
    AND NOT EXISTS (SELECT 1 FROM mobile_streams WHERE bulk=1 AND (kind,scope_ref)=(
    SELECT CASE WHEN NEW.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN NEW.visibility='private_self' THEN NEW.user_id ELSE c.book_id END
    FROM reading_chapters c WHERE c.id=NEW.target_id AND NEW.target_type='book_chapter'
  ));
END;
--> statement-breakpoint
CREATE TRIGGER mobile_margin_bubbles_update AFTER UPDATE OF target_type,target_id,user_id,author_id,display_name,quote_exact,quote_prefix,quote_suffix,paragraph_index,char_offset_start,char_offset_end,note_text,visibility ON margin_bubbles
BEGIN
  UPDATE reading_chapters SET shared_bubble_count=shared_bubble_count-1
  WHERE id=OLD.target_id AND OLD.target_type='book_chapter' AND OLD.visibility='co_reading_shared' AND OLD.note_text <> '[批注已撤回]'
    AND (OLD.target_type<>NEW.target_type OR OLD.target_id<>NEW.target_id OR OLD.visibility<>NEW.visibility OR NEW.note_text = '[批注已撤回]');
  UPDATE reading_chapters SET shared_bubble_count=shared_bubble_count+1
  WHERE id=NEW.target_id AND NEW.target_type='book_chapter' AND NEW.visibility='co_reading_shared' AND NEW.note_text <> '[批注已撤回]'
    AND (OLD.target_type<>NEW.target_type OR OLD.target_id<>NEW.target_id OR OLD.visibility<>NEW.visibility OR OLD.note_text = '[批注已撤回]');
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bubble',OLD.id,OLD.target_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND (kind,scope_ref)=(
    SELECT CASE WHEN OLD.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN OLD.visibility='private_self' THEN OLD.user_id ELSE c.book_id END
    FROM reading_chapters c WHERE c.id=OLD.target_id AND OLD.target_type='book_chapter'
  )
    AND (OLD.target_type<>NEW.target_type OR OLD.target_id<>NEW.target_id OR OLD.visibility<>NEW.visibility OR OLD.user_id<>NEW.user_id);
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bubble',NEW.id,NEW.target_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND (kind,scope_ref)=(
    SELECT CASE WHEN NEW.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN NEW.visibility='private_self' THEN NEW.user_id ELSE c.book_id END
    FROM reading_chapters c WHERE c.id=NEW.target_id AND NEW.target_type='book_chapter'
  );
END;
--> statement-breakpoint
CREATE TRIGGER mobile_margin_bubbles_delete AFTER DELETE ON margin_bubbles
BEGIN
  UPDATE reading_chapters SET shared_bubble_count=shared_bubble_count-1
  WHERE id=OLD.target_id AND OLD.target_type='book_chapter' AND OLD.visibility='co_reading_shared' AND OLD.note_text <> '[批注已撤回]';
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bubble',OLD.id,OLD.target_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND (kind,scope_ref)=(
    SELECT CASE WHEN OLD.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN OLD.visibility='private_self' THEN OLD.user_id ELSE c.book_id END
    FROM reading_chapters c WHERE c.id=OLD.target_id AND OLD.target_type='book_chapter'
  );
END;
--> statement-breakpoint

CREATE TRIGGER mobile_margin_bubble_replies_insert AFTER INSERT ON margin_bubble_replies
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bubble_reply',NEW.id,NEW.bubble_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND (kind,scope_ref)=(
    SELECT CASE WHEN b.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN b.visibility='private_self' THEN b.user_id ELSE c.book_id END
    FROM margin_bubbles b JOIN reading_chapters c ON c.id=b.target_id
    WHERE b.id=NEW.bubble_id AND b.target_type='book_chapter'
  );
END;
--> statement-breakpoint
CREATE TRIGGER mobile_margin_bubble_replies_update AFTER UPDATE ON margin_bubble_replies
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bubble_reply',NEW.id,NEW.bubble_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND (kind,scope_ref)=(
    SELECT CASE WHEN b.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN b.visibility='private_self' THEN b.user_id ELSE c.book_id END
    FROM margin_bubbles b JOIN reading_chapters c ON c.id=b.target_id
    WHERE b.id=NEW.bubble_id AND b.target_type='book_chapter'
  );
END;
--> statement-breakpoint
CREATE TRIGGER mobile_margin_bubble_replies_delete AFTER DELETE ON margin_bubble_replies
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bubble_reply',OLD.id,OLD.bubble_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND (kind,scope_ref)=(
    SELECT CASE WHEN b.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN b.visibility='private_self' THEN b.user_id ELSE c.book_id END
    FROM margin_bubbles b JOIN reading_chapters c ON c.id=b.target_id
    WHERE b.id=OLD.bubble_id AND b.target_type='book_chapter'
  );
END;
--> statement-breakpoint

CREATE TRIGGER mobile_local_excerpt_replies_insert AFTER INSERT ON local_excerpt_replies
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'excerpt_reply',NEW.id,NEW.excerpt_id,CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END,
         strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=(SELECT user_id FROM local_reading_excerpts WHERE id=NEW.excerpt_id);
END;
--> statement-breakpoint
CREATE TRIGGER mobile_local_excerpt_replies_update AFTER UPDATE ON local_excerpt_replies
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'excerpt_reply',NEW.id,NEW.excerpt_id,CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END,
         strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=(SELECT user_id FROM local_reading_excerpts WHERE id=NEW.excerpt_id);
END;
--> statement-breakpoint
CREATE TRIGGER mobile_local_excerpt_replies_delete AFTER DELETE ON local_excerpt_replies
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'excerpt_reply',OLD.id,OLD.excerpt_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=(SELECT user_id FROM local_reading_excerpts WHERE id=OLD.excerpt_id);
END;
--> statement-breakpoint

CREATE TRIGGER mobile_margin_bubble_reactions_insert AFTER INSERT ON margin_bubble_reactions
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bubble_reaction',NEW.id,NEW.bubble_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND (kind,scope_ref)=(
    SELECT CASE WHEN b.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN b.visibility='private_self' THEN b.user_id ELSE c.book_id END
    FROM margin_bubbles b JOIN reading_chapters c ON c.id=b.target_id
    WHERE b.id=NEW.bubble_id AND b.target_type='book_chapter'
  );
END;
--> statement-breakpoint
CREATE TRIGGER mobile_margin_bubble_reactions_update AFTER UPDATE ON margin_bubble_reactions
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bubble_reaction',NEW.id,NEW.bubble_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND (kind,scope_ref)=(
    SELECT CASE WHEN b.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN b.visibility='private_self' THEN b.user_id ELSE c.book_id END
    FROM margin_bubbles b JOIN reading_chapters c ON c.id=b.target_id
    WHERE b.id=NEW.bubble_id AND b.target_type='book_chapter'
  );
END;
--> statement-breakpoint
CREATE TRIGGER mobile_margin_bubble_reactions_delete AFTER DELETE ON margin_bubble_reactions
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'bubble_reaction',OLD.id,OLD.bubble_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND (kind,scope_ref)=(
    SELECT CASE WHEN b.visibility='private_self' THEN 'user' ELSE 'book' END,
           CASE WHEN b.visibility='private_self' THEN b.user_id ELSE c.book_id END
    FROM margin_bubbles b JOIN reading_chapters c ON c.id=b.target_id
    WHERE b.id=OLD.bubble_id AND b.target_type='book_chapter'
  );
END;
--> statement-breakpoint

CREATE TRIGGER mobile_local_excerpt_reactions_insert AFTER INSERT ON local_excerpt_reactions
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'excerpt_reaction',NEW.excerpt_id,NEW.excerpt_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=(SELECT user_id FROM local_reading_excerpts WHERE id=NEW.excerpt_id);
END;
--> statement-breakpoint
CREATE TRIGGER mobile_local_excerpt_reactions_update AFTER UPDATE ON local_excerpt_reactions
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'excerpt_reaction',NEW.excerpt_id,NEW.excerpt_id,'upsert',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=(SELECT user_id FROM local_reading_excerpts WHERE id=NEW.excerpt_id);
END;
--> statement-breakpoint
CREATE TRIGGER mobile_local_excerpt_reactions_delete AFTER DELETE ON local_excerpt_reactions
BEGIN
  INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
  SELECT id,head_seq+1,'excerpt_reaction',OLD.excerpt_id,OLD.excerpt_id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM mobile_streams WHERE bulk=0 AND kind='user' AND scope_ref=(SELECT user_id FROM local_reading_excerpts WHERE id=OLD.excerpt_id);
END;
