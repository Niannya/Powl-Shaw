-- 0014: Co-reading foreground reading-time counters & Turso free-tier hot-path partial indexes.
-- Append-only, strictly non-destructive (preserves 53 tables and all 0000-0013 compatibility).

ALTER TABLE `reading_enrollments` ADD COLUMN `reading_seconds` integer DEFAULT 0 NOT NULL CHECK (`reading_seconds` >= 0);
--> statement-breakpoint
ALTER TABLE `reading_enrollments` ADD COLUMN `reading_time_through` integer DEFAULT 0 NOT NULL CHECK (`reading_time_through` >= 0);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_works_recent_public` ON `works` (`initial_published_at` DESC, `created_at` DESC, `id` ASC) WHERE `visibility` = 'published';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reviews_submission_live` ON `reviews` (`submission_id`, `event_id`, `track_id`) WHERE `deleted_at` IS NULL;
