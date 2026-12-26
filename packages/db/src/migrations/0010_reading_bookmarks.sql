CREATE TABLE IF NOT EXISTS `reading_bookmarks` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`chapter_id` text NOT NULL,
	`chapter_index` integer NOT NULL,
	`user_id` text NOT NULL,
	`paragraph_index` integer DEFAULT 0 NOT NULL,
	`char_offset` integer DEFAULT 0 NOT NULL,
	`quote_snippet` text DEFAULT '' NOT NULL,
	`note_label` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `reading_books`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chapter_id`) REFERENCES `reading_chapters`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reading_bookmarks_book_user` ON `reading_bookmarks` (`book_id`,`user_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reading_bookmarks_chapter_user` ON `reading_bookmarks` (`chapter_id`,`user_id`,`paragraph_index`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uniq_reading_bookmark_anchor` ON `reading_bookmarks` (`chapter_id`,`user_id`,`paragraph_index`);
