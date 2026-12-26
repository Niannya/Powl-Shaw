ALTER TABLE users ADD COLUMN askbox_enabled INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN askbox_anonymous INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN askbox_intro TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE users SET (askbox_enabled,askbox_anonymous) = (
 SELECT a.askbox_enabled,a.askbox_allow_anonymous FROM authors a
 WHERE a.claimed_by_user_id=users.id
 ORDER BY a.created_at,a.id LIMIT 1
) WHERE EXISTS (SELECT 1 FROM authors a WHERE a.claimed_by_user_id=users.id);
--> statement-breakpoint
UPDATE users SET (askbox_enabled,askbox_anonymous) = (
 SELECT a.askbox_enabled,a.askbox_allow_anonymous FROM authors a
 WHERE a.claimed_by_user_id=users.id AND a.id=users.askbox_author_id
) WHERE EXISTS (SELECT 1 FROM authors a WHERE a.claimed_by_user_id=users.id AND a.id=users.askbox_author_id);
--> statement-breakpoint
ALTER TABLE askbox_items ADD COLUMN recipient_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE askbox_items ADD COLUMN group_ref TEXT;
--> statement-breakpoint
ALTER TABLE askbox_items ADD COLUMN send_key TEXT;
--> statement-breakpoint
ALTER TABLE askbox_items ADD COLUMN answer_byline TEXT;
--> statement-breakpoint
ALTER TABLE askbox_items ADD COLUMN allow_public INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE askbox_items ADD COLUMN is_listed INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE askbox_items ADD COLUMN archived_at TEXT;
--> statement-breakpoint
ALTER TABLE askbox_items ADD COLUMN request_version INTEGER;
--> statement-breakpoint
ALTER TABLE askbox_items ADD COLUMN edited_at TEXT;
--> statement-breakpoint
UPDATE askbox_items SET recipient_user_id=COALESCE(answered_by_id,(SELECT claimed_by_user_id FROM authors WHERE id=target_author_id)) WHERE scope_type='author_room';
--> statement-breakpoint
-- Old event-work answers belong to the actual respondent. They are never team mail.
UPDATE askbox_items SET recipient_user_id=answered_by_id
 WHERE scope_type='event_talk' AND target_work_id IS NOT NULL AND answered_by_id IS NOT NULL;
--> statement-breakpoint
-- Freeze each distinct original work recipient before any later pen transfer.
CREATE TEMP TABLE legacy_receivers AS
 SELECT i.id, a.claimed_by_user_id AS owner, MIN(a.id) AS author,
        ROW_NUMBER() OVER(PARTITION BY i.id ORDER BY a.claimed_by_user_id) AS position
 FROM askbox_items i JOIN work_authors wa ON wa.work_id=i.target_work_id
 JOIN authors a ON a.id=wa.author_id
 WHERE i.scope_type='event_talk' AND i.status='pending_private'
 AND i.recipient_user_id IS NULL AND a.claimed_by_user_id<>i.sender_user_id
 GROUP BY i.id,a.claimed_by_user_id;
--> statement-breakpoint
INSERT INTO askbox_items(id,scope_type,target_event_id,target_work_id,target_author_id,recipient_user_id,
 sender_user_id,sender_author_id,sender_display_name,is_anonymous,question_text,created_at)
 SELECT lower(hex(randomblob(16))),i.scope_type,i.target_event_id,i.target_work_id,r.author,r.owner,
 i.sender_user_id,i.sender_author_id,i.sender_display_name,i.is_anonymous,i.question_text,i.created_at
 FROM askbox_items i JOIN legacy_receivers r ON i.id=r.id WHERE r.position>1;
--> statement-breakpoint
UPDATE askbox_items SET (recipient_user_id,target_author_id)=(
 SELECT owner,author FROM legacy_receivers r WHERE r.id=askbox_items.id AND position=1
) WHERE id IN (SELECT id FROM legacy_receivers);
--> statement-breakpoint
DROP TABLE legacy_receivers;
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_askbox_send ON askbox_items(sender_user_id,send_key);
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_askbox_delivery ON askbox_items(group_ref,recipient_user_id);
--> statement-breakpoint
CREATE INDEX idx_askbox_inbox ON askbox_items(recipient_user_id,status,created_at);
--> statement-breakpoint
CREATE INDEX idx_askbox_sent ON askbox_items(sender_user_id,created_at);
--> statement-breakpoint
CREATE INDEX idx_askbox_public ON askbox_items(is_listed,status,answered_at);
--> statement-breakpoint
CREATE TABLE account_mutes (
 author_id TEXT REFERENCES authors(id) ON DELETE CASCADE,
 muted_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL,
 PRIMARY KEY(author_id,muted_user_id),
 CHECK(author_id IS NOT NULL OR owner_user_id IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO account_mutes
 SELECT CASE WHEN a.claimed_by_user_id IS NULL THEN m.author_id END,m.muted_user_id,a.claimed_by_user_id,MIN(m.created_at)
 FROM askbox_mutes m JOIN authors a ON m.author_id=a.id
 GROUP BY 1,2,3;
--> statement-breakpoint
DROP TABLE askbox_mutes;
--> statement-breakpoint
ALTER TABLE account_mutes RENAME TO askbox_mutes;
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_askbox_account_mute ON askbox_mutes(owner_user_id,muted_user_id) WHERE author_id IS NULL;
--> statement-breakpoint
CREATE INDEX idx_askbox_mute_owner ON askbox_mutes(owner_user_id,muted_user_id);
