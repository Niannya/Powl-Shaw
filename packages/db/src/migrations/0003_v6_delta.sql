-- V6.0 P1 delta (D68/D71/D72): works.motif_tag, reviews free-alias columns,
-- salon_posts channel/notes split, bulletins accordion detail. Table rebuilds
-- are required for reviews.judge_id NULLABLE and salon_posts.prefix_tag NULLABLE;
-- SQLite cannot drop NOT NULL in place, and PRAGMAs are ineffective inside a
-- transaction, so this migration deliberately runs statement-by-statement.
ALTER TABLE `works` ADD COLUMN `motif_tag` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `bulletins` ADD COLUMN `detail_markdown` text;--> statement-breakpoint
ALTER TABLE `bulletins` ADD COLUMN `detail_html` text;--> statement-breakpoint
PRAGMA foreign_keys = OFF;--> statement-breakpoint
CREATE TABLE `reviews_v6` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`track_id` text NOT NULL,
	`submission_id` text,
	`judge_id` text,
	`judge_display_name` text DEFAULT '' NOT NULL,
	`reviewer_user_id` text,
	`body_markdown` text NOT NULL,
	`body_html` text NOT NULL,
	`pass_vote` text,
	`is_long_review` integer DEFAULT 0 NOT NULL,
	`import_dedup_hash` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` text,
	`updated_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`track_id`) REFERENCES `event_tracks`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`submission_id`) REFERENCES `event_submissions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`judge_id`) REFERENCES `event_judges`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`reviewer_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
INSERT INTO `reviews_v6` (`id`,`event_id`,`track_id`,`submission_id`,`judge_id`,`judge_display_name`,`reviewer_user_id`,`body_markdown`,`body_html`,`pass_vote`,`is_long_review`,`import_dedup_hash`,`version`,`deleted_at`,`updated_at`,`created_at`)
SELECT `id`,`event_id`,`track_id`,`submission_id`,`judge_id`,'',NULL,`body_markdown`,`body_html`,`pass_vote`,`is_long_review`,`import_dedup_hash`,`version`,`deleted_at`,`updated_at`,`created_at` FROM `reviews`;--> statement-breakpoint
DROP TABLE `reviews`;--> statement-breakpoint
ALTER TABLE `reviews_v6` RENAME TO `reviews`;--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_reviews_submission_judge` ON `reviews` (`submission_id`,`judge_id`) WHERE "reviews"."submission_id" IS NOT NULL AND "reviews"."judge_id" IS NOT NULL AND "reviews"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_reviews_tearoom_import` ON `reviews` (`event_id`,`track_id`,`import_dedup_hash`) WHERE "reviews"."submission_id" IS NULL AND "reviews"."import_dedup_hash" IS NOT NULL AND "reviews"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_reviews_submission_vote` ON `reviews` (`submission_id`,`reviewer_user_id`) WHERE "reviews"."submission_id" IS NOT NULL AND "reviews"."reviewer_user_id" IS NOT NULL AND "reviews"."pass_vote" IS NOT NULL AND "reviews"."deleted_at" IS NULL;--> statement-breakpoint
CREATE TABLE `salon_posts_v6` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`author_id` text,
	`display_name` text NOT NULL,
	`prefix_tag` text,
	`channel` text DEFAULT 'threads' NOT NULL,
	`referenced_work_ids_json` text DEFAULT '[]' NOT NULL,
	`proposal_status` text,
	`title` text,
	`body_markdown` text NOT NULL,
	`body_html` text NOT NULL,
	`source_work_id` text,
	`source_ref_json` text,
	`visibility` text DEFAULT 'public' NOT NULL,
	`is_pinned` integer DEFAULT 0 NOT NULL,
	`is_collapsed` integer DEFAULT 0 NOT NULL,
	`collapsed_reason` text,
	`replies_count` integer DEFAULT 0 NOT NULL,
	`deleted_at` text,
	`updated_at` text,
	`last_activity_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`source_work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
INSERT INTO `salon_posts_v6` (`id`,`user_id`,`author_id`,`display_name`,`prefix_tag`,`channel`,`referenced_work_ids_json`,`proposal_status`,`title`,`body_markdown`,`body_html`,`source_work_id`,`source_ref_json`,`visibility`,`is_pinned`,`is_collapsed`,`collapsed_reason`,`replies_count`,`deleted_at`,`updated_at`,`last_activity_at`,`created_at`)
SELECT `id`,`user_id`,`author_id`,`display_name`,`prefix_tag`,'threads','[]',`proposal_status`,`title`,`body_markdown`,`body_html`,`source_work_id`,`source_ref_json`,`visibility`,`is_pinned`,`is_collapsed`,`collapsed_reason`,`replies_count`,`deleted_at`,`updated_at`,`last_activity_at`,`created_at` FROM `salon_posts`;--> statement-breakpoint
DROP TABLE `salon_posts`;--> statement-breakpoint
ALTER TABLE `salon_posts_v6` RENAME TO `salon_posts`;--> statement-breakpoint
CREATE INDEX `idx_salon_posts_channel_act` ON `salon_posts` (`channel`,`visibility`,"is_pinned" desc,"last_activity_at" desc);--> statement-breakpoint
CREATE INDEX `idx_salon_posts_source_work` ON `salon_posts` (`source_work_id`);--> statement-breakpoint
PRAGMA foreign_keys = ON;