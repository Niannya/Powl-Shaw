-- D76–D85. No visibility or author disclosure changes.
ALTER TABLE works ADD COLUMN folio_listed INTEGER NOT NULL DEFAULT 0 CHECK (folio_listed IN (0, 1));
--> statement-breakpoint
ALTER TABLE works ADD COLUMN folio_status TEXT NOT NULL DEFAULT 'completed' CHECK (folio_status IN ('completed', 'serializing', 'wip'));
--> statement-breakpoint
CREATE INDEX idx_works_folio_pub ON works (folio_listed, visibility, initial_published_at DESC);
--> statement-breakpoint
ALTER TABLE events ADD COLUMN intake_open INTEGER;
--> statement-breakpoint
ALTER TABLE events ADD COLUMN review_open INTEGER;
--> statement-breakpoint
ALTER TABLE events ADD COLUMN taken_down_at TEXT;
--> statement-breakpoint
ALTER TABLE events ADD COLUMN taken_down_reason TEXT;
--> statement-breakpoint
--
ALTER TABLE event_submissions ADD COLUMN intake_operator_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE event_submissions ADD COLUMN intake_idempotency_key TEXT;
--> statement-breakpoint
ALTER TABLE event_submissions ADD COLUMN intake_content_hash TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_event_submissions_intake_key
  ON event_submissions(event_id, intake_idempotency_key)
  WHERE intake_idempotency_key IS NOT NULL;
--> statement-breakpoint
CREATE INDEX idx_event_submissions_intake_operator
  ON event_submissions(intake_operator_user_id)
  WHERE intake_operator_user_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN public_profile_slug TEXT;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN profile_nickname TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE users ADD COLUMN profile_signature TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE users ADD COLUMN profile_avatar_key TEXT;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN profile_version INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE UNIQUE INDEX idx_users_public_profile_slug ON users(public_profile_slug);
--> statement-breakpoint
ALTER TABLE users ADD COLUMN profile_work_ids_json TEXT;
--> statement-breakpoint
UPDATE events SET intake_open=CASE WHEN status IN ('writing','review') THEN 1 ELSE 0 END;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN profile_bio_markdown TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE users ADD COLUMN profile_hidden_author_ids_json TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE users ADD COLUMN profile_hidden_work_ids_json TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE users ADD COLUMN askbox_author_id TEXT REFERENCES authors(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN default_mark_public INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE event_submissions ADD COLUMN intake_batch_id TEXT;
--> statement-breakpoint
ALTER TABLE works ADD COLUMN draft_owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE reviews ADD COLUMN as_self INTEGER NOT NULL DEFAULT 0 CHECK(as_self IN (0,1));
--> statement-breakpoint
ALTER TABLE reviews ADD COLUMN last_editor_id TEXT REFERENCES users(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE reviews ADD COLUMN edit_history_json TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE reading_books ADD COLUMN deleted_at TEXT;
--> statement-breakpoint
CREATE TABLE user_grants (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  grant_key TEXT NOT NULL CHECK (grant_key IN ('events','reading','content','members','moderation')),
  granted_by_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id,grant_key)
);
--> statement-breakpoint
INSERT INTO user_grants SELECT id,'events',NULL,created_at FROM users WHERE role='curator'
UNION ALL SELECT id,'content',NULL,created_at FROM users WHERE role='curator';
--> statement-breakpoint
CREATE TRIGGER initial_curator_grants AFTER INSERT ON users WHEN NEW.role='curator'
BEGIN
  INSERT INTO user_grants VALUES(NEW.id,'events',NULL,NEW.created_at),(NEW.id,'content',NULL,NEW.created_at);
END;
--> statement-breakpoint
UPDATE users SET public_profile_slug = lower(hex(randomblob(4))),
profile_nickname=coalesce((SELECT substr(display_name,1,24) FROM authors WHERE claimed_by_user_id=users.id ORDER BY created_at,id LIMIT 1),'破晓读者·'||lower(hex(randomblob(2))));
--> statement-breakpoint
CREATE TRIGGER initial_user_profile AFTER INSERT ON users WHEN NEW.public_profile_slug IS NULL
BEGIN
  UPDATE users SET public_profile_slug=lower(hex(randomblob(4))),
  profile_nickname=coalesce(nullif(NEW.profile_nickname,''),'破晓读者·'||lower(hex(randomblob(2)))) WHERE id=NEW.id;
END;
--> statement-breakpoint
ALTER TABLE askbox_items ADD COLUMN sender_author_id TEXT REFERENCES authors(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE reading_books ADD COLUMN deleted_from_status TEXT;
--> statement-breakpoint
DROP INDEX uniq_pen_name_claims_pending;
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_pen_name_claims_pending ON pen_name_claims(user_id,author_id,target_work_ids_json) WHERE status='pending';
--> statement-breakpoint
ALTER TABLE users ADD COLUMN profile_merged_slugs_json TEXT NOT NULL DEFAULT '[]';
