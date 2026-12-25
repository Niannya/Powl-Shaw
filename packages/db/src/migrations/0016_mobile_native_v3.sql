-- Existing web and device sessions keep their token and expiry.
ALTER TABLE sessions ADD COLUMN device_label TEXT;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN device_platform TEXT;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN app_version TEXT;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;
--> statement-breakpoint
CREATE TABLE circle_book_lists (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'public',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
--> statement-breakpoint
CREATE INDEX idx_circle_book_lists_user ON circle_book_lists(user_id, updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_circle_book_list_owner ON circle_book_lists(id, user_id);
--> statement-breakpoint
CREATE TABLE circle_book_list_items (
  list_id TEXT NOT NULL,
  share_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  recommendation TEXT NOT NULL DEFAULT '',
  added_at TEXT NOT NULL,
  PRIMARY KEY (list_id, share_id),
  FOREIGN KEY (list_id, user_id) REFERENCES circle_book_lists(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (share_id, user_id) REFERENCES local_reading_shares(id, user_id) ON DELETE CASCADE
) WITHOUT ROWID;
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_circle_book_list_sort ON circle_book_list_items(list_id, sort_order);
--> statement-breakpoint
CREATE INDEX idx_circle_book_list_items_share ON circle_book_list_items(share_id);
