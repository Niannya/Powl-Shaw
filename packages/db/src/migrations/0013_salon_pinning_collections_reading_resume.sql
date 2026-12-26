ALTER TABLE `works` ADD COLUMN `folio_pinned` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_works_folio_pinned_pub` ON `works` (`folio_listed`,`visibility`,`folio_pinned` DESC,`initial_published_at` DESC);
--> statement-breakpoint
ALTER TABLE `salon_posts` ADD COLUMN `collection_notes_json` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_salon_posts_collections` ON `salon_posts` (`channel`,`prefix_tag`,`visibility`,`is_pinned` DESC,`created_at` DESC) WHERE "salon_posts"."deleted_at" IS NULL;
--> statement-breakpoint
ALTER TABLE `reading_enrollments` ADD COLUMN `current_chapter_index` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `reading_enrollments` ADD COLUMN `current_scroll_paragraph` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `reading_enrollments` ADD COLUMN `current_scroll_ratio` real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `reading_enrollments` ADD COLUMN `last_read_at` text DEFAULT '' NOT NULL;
--> statement-breakpoint
UPDATE `reading_enrollments`
   SET `current_chapter_index` = `last_chapter_index`,
       `current_scroll_paragraph` = `last_scroll_paragraph`,
       `current_scroll_ratio` = 0,
       `last_read_at` = `updated_at`;
