DROP INDEX IF EXISTS `idx_reading_bookmarks_chapter_user`;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_event_submissions_work` ON `event_submissions` (`work_id`,`event_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_work_authors_author` ON `work_authors` (`author_id`,`work_id`,`is_revealed`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reviews_event_live` ON `reviews` (`event_id`,`track_id`,`created_at`) WHERE "reviews"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reviews_event_reviewer` ON `reviews` (`event_id`,`reviewer_user_id`) WHERE "reviews"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reviews_reviewer_live` ON `reviews` (`reviewer_user_id`,`event_id`) WHERE "reviews"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reviews_judge_live` ON `reviews` (`judge_id`) WHERE "reviews"."deleted_at" IS NULL AND "reviews"."judge_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_work_marks_target_public` ON `work_marks` (`target_type`,`target_id`,`is_public`,`read_status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reading_essays_book_vis` ON `reading_essays` (`book_id`,`visibility`,`created_at` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reading_essays_author` ON `reading_essays` (`author_id`,`visibility`,`created_at` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_reading_enrollments_user` ON `reading_enrollments` (`user_id`,`book_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_works_needs_reindex` ON `works` (`content_updated_at`) WHERE "works"."needs_search_reindex" = 1;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_notifications_user_created` ON `notifications` (`recipient_user_id`,`created_at` DESC,`id` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_notifications_target` ON `notifications` (`target_type`,`target_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_event_judges_user` ON `event_judges` (`user_id`,`event_id`) WHERE "event_judges"."user_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_event_judges_author` ON `event_judges` (`author_id`) WHERE "event_judges"."author_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_salon_posts_channel_created` ON `salon_posts` (`channel`,`visibility`,`created_at` DESC,`id` ASC) WHERE "salon_posts"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_salon_posts_vis_created` ON `salon_posts` (`visibility`,`created_at` DESC,`id` ASC) WHERE "salon_posts"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_comments_created_live` ON `comments` (`created_at` DESC,`id` DESC) WHERE "comments"."deleted_at" IS NULL AND "comments"."has_heimu_spoiler" = 0;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_work_relations_source` ON `work_relations` (`source_work_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_work_relations_derived` ON `work_relations` (`derived_work_id`);
