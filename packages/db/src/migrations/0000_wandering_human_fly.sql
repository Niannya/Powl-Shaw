CREATE TABLE `authors` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`display_name` text NOT NULL,
	`bio_markdown` text DEFAULT '' NOT NULL,
	`claimed_by_user_id` text,
	`is_claimable` integer DEFAULT 1 NOT NULL,
	`link_visibility` text DEFAULT 'public_grouped' NOT NULL,
	`allow_robots_index` integer DEFAULT 0 NOT NULL,
	`askbox_enabled` integer DEFAULT 1 NOT NULL,
	`askbox_allow_anonymous` integer DEFAULT 1 NOT NULL,
	`inbox_rss_token_hash` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`claimed_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `authors_slug_unique` ON `authors` (`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `authors_inbox_rss_token_hash_unique` ON `authors` (`inbox_rss_token_hash`);--> statement-breakpoint
CREATE INDEX `idx_authors_claimed_by` ON `authors` (`claimed_by_user_id`);--> statement-breakpoint
CREATE INDEX `idx_authors_display_name` ON `authors` (`display_name`);--> statement-breakpoint
CREATE TABLE `invite_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`created_by_id` text NOT NULL,
	`batch_label` text NOT NULL,
	`max_uses` integer DEFAULT 1 NOT NULL,
	`used_count` integer DEFAULT 0 NOT NULL,
	`expires_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invite_codes_code_unique` ON `invite_codes` (`code`);--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`recipient_user_id` text NOT NULL,
	`recipient_author_id` text,
	`type` text NOT NULL,
	`actor_display` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`target_url` text NOT NULL,
	`excerpt` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`read_at` text,
	FOREIGN KEY (`recipient_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`recipient_author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_notifications_user_unread` ON `notifications` (`recipient_user_id`,`read_at`,"created_at" desc);--> statement-breakpoint
CREATE INDEX `idx_notifications_cleanup` ON `notifications` (`read_at`,`created_at`);--> statement-breakpoint
CREATE TABLE `pen_name_claims` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`author_id` text NOT NULL,
	`target_work_ids_json` text DEFAULT '[]' NOT NULL,
	`requested_link_visibility` text DEFAULT 'public_grouped' NOT NULL,
	`proof_note` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`reviewed_by_id` text,
	`reviewed_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reviewed_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_pen_name_claims_pending` ON `pen_name_claims` (`user_id`,`author_id`) WHERE "pen_name_claims"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `idx_pen_name_claims_author_status` ON `pen_name_claims` (`author_id`,`status`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_token_hash_unique` ON `sessions` (`token_hash`);--> statement-breakpoint
CREATE INDEX `idx_sessions_user_id` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_sessions_expires_at` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`require_pre_review` integer DEFAULT 0 NOT NULL,
	`reset_token_hash` text,
	`reset_expires_at` text,
	`inbox_rss_token_hash` text,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);--> statement-breakpoint
CREATE UNIQUE INDEX `users_inbox_rss_token_hash_unique` ON `users` (`inbox_rss_token_hash`);--> statement-breakpoint
CREATE TABLE `comments` (
	`id` text PRIMARY KEY NOT NULL,
	`work_id` text NOT NULL,
	`user_id` text,
	`author_id` text,
	`display_name` text NOT NULL,
	`is_work_author_anon` integer DEFAULT 0 NOT NULL,
	`parent_comment_id` text,
	`content_html` text NOT NULL,
	`has_heimu_spoiler` integer DEFAULT 0 NOT NULL,
	`deleted_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`parent_comment_id`) REFERENCES `comments`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_comments_work` ON `comments` (`work_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `work_authors` (
	`id` text PRIMARY KEY NOT NULL,
	`work_id` text NOT NULL,
	`author_id` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`role` text DEFAULT 'owner' NOT NULL,
	`coauthor_postscript_md` text DEFAULT '' NOT NULL,
	`stage_alias_code` text,
	`is_revealed` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_work_author` ON `work_authors` (`work_id`,`author_id`);--> statement-breakpoint
CREATE TABLE `work_chapters` (
	`id` text PRIMARY KEY NOT NULL,
	`work_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`content_html` text DEFAULT '' NOT NULL,
	`content_doc_json` text,
	`sidenotes_json` text DEFAULT '[]' NOT NULL,
	`word_count` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`visibility` text DEFAULT 'draft' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_work_chapter_slug` ON `work_chapters` (`work_id`,`slug`);--> statement-breakpoint
CREATE INDEX `idx_work_chapters_order` ON `work_chapters` (`work_id`,`sort_order`);--> statement-breakpoint
CREATE TABLE `work_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`work_id` text NOT NULL,
	`chapter_id` text,
	`editor_user_id` text NOT NULL,
	`draft_title` text DEFAULT '' NOT NULL,
	`draft_doc_json` text,
	`draft_raw_css` text DEFAULT '' NOT NULL,
	`draft_sidenotes_json` text DEFAULT '[]' NOT NULL,
	`base_version` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chapter_id`) REFERENCES `work_chapters`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`editor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_work_drafts_single` ON `work_drafts` (`work_id`,`editor_user_id`) WHERE "work_drafts"."chapter_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_work_drafts_chapter` ON `work_drafts` (`work_id`,`chapter_id`,`editor_user_id`) WHERE "work_drafts"."chapter_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `work_marks` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`author_id` text,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`liked` integer DEFAULT 0 NOT NULL,
	`read_status` text,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`short_memo` text DEFAULT '' NOT NULL,
	`is_public` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_work_mark` ON `work_marks` (`user_id`,`target_type`,`target_id`);--> statement-breakpoint
CREATE TABLE `work_relations` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text,
	`relation_type` text DEFAULT 'exchange_pair' NOT NULL,
	`source_work_id` text NOT NULL,
	`derived_work_id` text NOT NULL,
	`paragraph_alignment_json` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`source_work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`derived_work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `work_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`work_id` text NOT NULL,
	`chapter_id` text,
	`editor_user_id` text NOT NULL,
	`snapshot_title` text NOT NULL,
	`snapshot_html` text NOT NULL,
	`snapshot_raw_custom_css` text DEFAULT '' NOT NULL,
	`snapshot_scoped_css` text DEFAULT '' NOT NULL,
	`snapshot_sidenotes_json` text DEFAULT '[]' NOT NULL,
	`snapshot_typography_config_json` text DEFAULT '{}' NOT NULL,
	`snapshot_doc_json` text,
	`is_milestone` integer DEFAULT 0 NOT NULL,
	`change_note` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chapter_id`) REFERENCES `work_chapters`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`editor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `idx_work_revisions_work_chapter` ON `work_revisions` (`work_id`,`chapter_id`,"created_at" desc);--> statement-breakpoint
CREATE INDEX `idx_work_revisions_retention` ON `work_revisions` (`work_id`,`chapter_id`,`is_milestone`,"created_at" desc);--> statement-breakpoint
CREATE TABLE `works` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`subtitle_hook` text DEFAULT '' NOT NULL,
	`structure_mode` text DEFAULT 'single' NOT NULL,
	`toc_json` text DEFAULT '[]' NOT NULL,
	`content_html` text DEFAULT '' NOT NULL,
	`content_doc_json` text,
	`sidenotes_json` text DEFAULT '[]' NOT NULL,
	`word_count` integer DEFAULT 0 NOT NULL,
	`layout_preset` text DEFAULT 'classic_book' NOT NULL,
	`typography_config_json` text DEFAULT '{}' NOT NULL,
	`raw_custom_css` text DEFAULT '' NOT NULL,
	`compiled_scoped_css` text DEFAULT '' NOT NULL,
	`color_scheme_policy` text DEFAULT 'follow_site' NOT NULL,
	`bgm_meta_json` text,
	`attachment_keys_json` text DEFAULT '[]' NOT NULL,
	`lore_universe_id` text,
	`visibility` text DEFAULT 'draft' NOT NULL,
	`allow_robots_index` integer DEFAULT 0 NOT NULL,
	`needs_search_reindex` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`initial_published_at` text,
	`content_updated_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`lore_universe_id`) REFERENCES `lore_universes`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `works_slug_unique` ON `works` (`slug`);--> statement-breakpoint
CREATE INDEX `idx_works_visibility_pub` ON `works` (`visibility`,"initial_published_at" desc);--> statement-breakpoint
CREATE INDEX `idx_works_universe` ON `works` (`lore_universe_id`);--> statement-breakpoint
CREATE TABLE `event_judges` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`user_id` text,
	`author_id` text,
	`judge_persona_alias` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_event_judge` ON `event_judges` (`event_id`,`user_id`) WHERE "event_judges"."user_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `event_match_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`group_code` text NOT NULL,
	`title` text NOT NULL,
	`roster_slots_json` text DEFAULT '[]' NOT NULL,
	`bp_log_json` text DEFAULT '{}' NOT NULL,
	`is_settled` integer DEFAULT 0 NOT NULL,
	`overridden_by_curator` integer DEFAULT 0 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_event_match_group_code` ON `event_match_groups` (`event_id`,`group_code`);--> statement-breakpoint
CREATE TABLE `event_match_votes` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`match_group_id` text NOT NULL,
	`submission_id` text NOT NULL,
	`voter_user_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`match_group_id`) REFERENCES `event_match_groups`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`submission_id`) REFERENCES `event_submissions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`voter_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_match_submission_voter` ON `event_match_votes` (`submission_id`,`voter_user_id`);--> statement-breakpoint
CREATE INDEX `idx_match_votes_group_sub` ON `event_match_votes` (`match_group_id`,`submission_id`);--> statement-breakpoint
CREATE INDEX `idx_match_votes_event_voter` ON `event_match_votes` (`event_id`,`voter_user_id`);--> statement-breakpoint
CREATE TABLE `event_participations` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`user_id` text,
	`author_id` text,
	`display_alias` text NOT NULL,
	`participation_type` text NOT NULL,
	`payload_json` text NOT NULL,
	`overridden_by_curator` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `event_submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`track_id` text NOT NULL,
	`match_group_id` text,
	`work_id` text NOT NULL,
	`initial_submitted_at` text NOT NULL,
	`advancement_status` text DEFAULT 'none' NOT NULL,
	`faction_key` text,
	`is_coach_ambush` integer DEFAULT 0 NOT NULL,
	`awarded_points` real,
	`decided_by_id` text,
	`decided_at` text,
	`manual_result_label` text,
	`selected_keywords_json` text DEFAULT '[]' NOT NULL,
	`pinned_rule_snapshot_id` text,
	`chosen_traits_result_json` text,
	`map_or_sandbox_meta_json` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`track_id`) REFERENCES `event_tracks`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`match_group_id`) REFERENCES `event_match_groups`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`decided_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`pinned_rule_snapshot_id`) REFERENCES `rule_snapshots`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_event_submission` ON `event_submissions` (`event_id`,`work_id`);--> statement-breakpoint
CREATE INDEX `idx_submissions_match_group` ON `event_submissions` (`match_group_id`,`initial_submitted_at`);--> statement-breakpoint
CREATE TABLE `event_tracks` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`track_variant` text DEFAULT 'special' NOT NULL,
	`is_out_of_comp_bucket` integer DEFAULT 0 NOT NULL,
	`is_tea_room` integer DEFAULT 0 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_event_track_slug` ON `event_tracks` (`event_id`,`slug`);--> statement-breakpoint
CREATE TABLE `events` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_event_id` text,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`category` text NOT NULL,
	`edition_number` integer,
	`round_code` text,
	`status` text DEFAULT 'prep' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`cron_notified_flags` integer DEFAULT 0 NOT NULL,
	`blind_release_mode` text DEFAULT 'immediate' NOT NULL,
	`require_submission_audit` integer DEFAULT 0 NOT NULL,
	`enable_pass_ticket` integer DEFAULT 0 NOT NULL,
	`capabilities_config_json` text DEFAULT '{}' NOT NULL,
	`active_rule_snapshot_id` text,
	`manifesto_markdown` text DEFAULT '' NOT NULL,
	`errata_log_json` text DEFAULT '[]' NOT NULL,
	`writing_deadline_at` text,
	`review_deadline_at` text,
	`emblem_asset_key` text,
	`accent_key` text,
	`cover_numeral` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`parent_event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `events_slug_unique` ON `events` (`slug`);--> statement-breakpoint
CREATE INDEX `idx_events_parent` ON `events` (`parent_event_id`,`sort_order`,`created_at`);--> statement-breakpoint
CREATE TABLE `rule_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`version_tag` text NOT NULL,
	`base_cloned_from_id` text,
	`schema_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`base_cloned_from_id`) REFERENCES `rule_snapshots`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `askbox_items` (
	`id` text PRIMARY KEY NOT NULL,
	`scope_type` text NOT NULL,
	`target_event_id` text,
	`target_author_id` text,
	`target_work_id` text,
	`sender_user_id` text NOT NULL,
	`sender_display_name` text,
	`is_anonymous` integer DEFAULT 0 NOT NULL,
	`question_text` text NOT NULL,
	`answer_markdown` text,
	`answer_html` text,
	`answered_by_id` text,
	`version` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'pending_private' NOT NULL,
	`answered_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`target_event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`target_author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`target_work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`sender_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`answered_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_askbox_author_status` ON `askbox_items` (`target_author_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_askbox_event_status` ON `askbox_items` (`target_event_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_askbox_work_status` ON `askbox_items` (`target_work_id`,`status`);--> statement-breakpoint
CREATE TABLE `askbox_mutes` (
	`author_id` text NOT NULL,
	`muted_user_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`author_id`, `muted_user_id`),
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`muted_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `review_citations` (
	`id` text PRIMARY KEY NOT NULL,
	`from_review_id` text NOT NULL,
	`to_review_id` text,
	`quoted_excerpt` text NOT NULL,
	`quote_prefix` text DEFAULT '' NOT NULL,
	`quote_suffix` text DEFAULT '' NOT NULL,
	`target_paragraph_index` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`from_review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_citations_to` ON `review_citations` (`to_review_id`);--> statement-breakpoint
CREATE INDEX `idx_citations_from` ON `review_citations` (`from_review_id`);--> statement-breakpoint
CREATE TABLE `review_postscripts` (
	`id` text PRIMARY KEY NOT NULL,
	`review_id` text NOT NULL,
	`user_id` text,
	`author_id` text,
	`display_alias` text NOT NULL,
	`is_work_author` integer DEFAULT 0 NOT NULL,
	`content_text` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_postscripts_review` ON `review_postscripts` (`review_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `review_seconds` (
	`review_id` text NOT NULL,
	`judge_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`review_id`, `judge_id`),
	FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`judge_id`) REFERENCES `event_judges`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_review_seconds_judge` ON `review_seconds` (`judge_id`);--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`track_id` text NOT NULL,
	`submission_id` text,
	`judge_id` text NOT NULL,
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
	FOREIGN KEY (`judge_id`) REFERENCES `event_judges`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_reviews_submission_judge` ON `reviews` (`submission_id`,`judge_id`) WHERE "reviews"."submission_id" IS NOT NULL AND "reviews"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_reviews_tearoom_import` ON `reviews` (`event_id`,`track_id`,`import_dedup_hash`) WHERE "reviews"."submission_id" IS NULL AND "reviews"."import_dedup_hash" IS NOT NULL AND "reviews"."deleted_at" IS NULL;--> statement-breakpoint
CREATE TABLE `margin_bubble_reactions` (
	`id` text PRIMARY KEY NOT NULL,
	`bubble_id` text NOT NULL,
	`user_id` text NOT NULL,
	`display_name` text NOT NULL,
	`kind` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`bubble_id`) REFERENCES `margin_bubbles`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_bubble_reaction` ON `margin_bubble_reactions` (`bubble_id`,`user_id`,`kind`);--> statement-breakpoint
CREATE INDEX `idx_bubble_reactions_bubble` ON `margin_bubble_reactions` (`bubble_id`,`kind`);--> statement-breakpoint
CREATE TABLE `margin_bubble_replies` (
	`id` text PRIMARY KEY NOT NULL,
	`bubble_id` text NOT NULL,
	`user_id` text NOT NULL,
	`author_id` text,
	`display_name` text NOT NULL,
	`content_text` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`bubble_id`) REFERENCES `margin_bubbles`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_bubble_replies_bubble` ON `margin_bubble_replies` (`bubble_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `margin_bubbles` (
	`id` text PRIMARY KEY NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`user_id` text NOT NULL,
	`author_id` text,
	`display_name` text NOT NULL,
	`quote_exact` text NOT NULL,
	`quote_prefix` text DEFAULT '' NOT NULL,
	`quote_suffix` text DEFAULT '' NOT NULL,
	`paragraph_index` integer DEFAULT 0 NOT NULL,
	`char_offset_start` integer DEFAULT 0 NOT NULL,
	`char_offset_end` integer DEFAULT 0 NOT NULL,
	`note_text` text DEFAULT '' NOT NULL,
	`visibility` text DEFAULT 'co_reading_shared' NOT NULL,
	`replies_count` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_bubbles_target` ON `margin_bubbles` (`target_type`,`target_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_bubbles_user` ON `margin_bubbles` (`user_id`,`visibility`);--> statement-breakpoint
CREATE TABLE `reading_books` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`book_author` text NOT NULL,
	`intro_markdown` text DEFAULT '' NOT NULL,
	`schedule_weeks_json` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'recruiting' NOT NULL,
	`access_mode` text DEFAULT 'enrolled_only' NOT NULL,
	`copyright_basis` text NOT NULL,
	`copyright_note` text DEFAULT '' NOT NULL,
	`taken_down_at` text,
	`total_chapters` integer DEFAULT 0 NOT NULL,
	`uploaded_by_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`uploaded_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reading_books_slug_unique` ON `reading_books` (`slug`);--> statement-breakpoint
CREATE TABLE `reading_chapters` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`chapter_index` integer NOT NULL,
	`title` text NOT NULL,
	`sanitized_html` text NOT NULL,
	`word_count` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `reading_books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_book_chapter` ON `reading_chapters` (`book_id`,`chapter_index`);--> statement-breakpoint
CREATE TABLE `reading_enrollments` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`user_id` text NOT NULL,
	`author_id` text,
	`last_chapter_index` integer DEFAULT 1 NOT NULL,
	`last_scroll_paragraph` integer DEFAULT 0 NOT NULL,
	`completed_chapters_json` text DEFAULT '[]' NOT NULL,
	`spoiler_lock_enabled` integer DEFAULT 1 NOT NULL,
	`enrolled_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `reading_books`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_reading_enrollment` ON `reading_enrollments` (`book_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `reading_essays` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`author_id` text NOT NULL,
	`title` text NOT NULL,
	`content_html` text NOT NULL,
	`content_doc_json` text DEFAULT '{}' NOT NULL,
	`has_spoiler_warning` integer DEFAULT 0 NOT NULL,
	`max_spoiler_chapter_index` integer,
	`likes_count` integer DEFAULT 0 NOT NULL,
	`visibility` text DEFAULT 'public' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `reading_books`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE `lore_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`universe_id` text NOT NULL,
	`parent_id` text,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`aliases_json` text DEFAULT '[]' NOT NULL,
	`canon_tier` text DEFAULT 'apocrypha' NOT NULL,
	`edit_policy` text DEFAULT 'all_members' NOT NULL,
	`infobox_json` text DEFAULT '[]' NOT NULL,
	`content_markdown` text DEFAULT '' NOT NULL,
	`content_html` text DEFAULT '' NOT NULL,
	`era_order` integer,
	`map_coord_json` text,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`universe_id`) REFERENCES `lore_universes`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`parent_id`) REFERENCES `lore_entries`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_lore_entry_slug` ON `lore_entries` (`universe_id`,`slug`);--> statement-breakpoint
CREATE TABLE `lore_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`entry_id` text NOT NULL,
	`editor_user_id` text NOT NULL,
	`editor_display_name` text NOT NULL,
	`snapshot_title` text NOT NULL,
	`snapshot_aliases_json` text DEFAULT '[]' NOT NULL,
	`snapshot_parent_id` text,
	`snapshot_canon_tier` text DEFAULT 'apocrypha' NOT NULL,
	`snapshot_era_order` integer,
	`snapshot_map_coord_json` text,
	`snapshot_html` text NOT NULL,
	`snapshot_markdown` text NOT NULL,
	`snapshot_infobox_json` text NOT NULL,
	`revision_note` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`entry_id`) REFERENCES `lore_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`editor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `idx_lore_revisions_entry` ON `lore_revisions` (`entry_id`,"created_at" desc);--> statement-breakpoint
CREATE TABLE `lore_universes` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description_md` text DEFAULT '' NOT NULL,
	`visibility_state` text DEFAULT 'teaser_gray_test' NOT NULL,
	`lead_user_ids_json` text DEFAULT '[]' NOT NULL,
	`gray_test_user_ids_json` text DEFAULT '[]' NOT NULL,
	`era_axis_config_json` text DEFAULT '[]' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lore_universes_slug_unique` ON `lore_universes` (`slug`);--> statement-breakpoint
CREATE TABLE `salon_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`author_id` text,
	`display_name` text NOT NULL,
	`prefix_tag` text NOT NULL,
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
);
--> statement-breakpoint
CREATE INDEX `idx_salon_posts_activity` ON `salon_posts` (`visibility`,"is_pinned" desc,`prefix_tag`,"last_activity_at" desc);--> statement-breakpoint
CREATE INDEX `idx_salon_posts_source_work` ON `salon_posts` (`source_work_id`);--> statement-breakpoint
CREATE TABLE `salon_replies` (
	`id` text PRIMARY KEY NOT NULL,
	`post_id` text NOT NULL,
	`user_id` text NOT NULL,
	`author_id` text,
	`display_name` text NOT NULL,
	`content_html` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`post_id`) REFERENCES `salon_posts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_salon_replies_post` ON `salon_replies` (`post_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `work_lore_links` (
	`id` text PRIMARY KEY NOT NULL,
	`entry_id` text NOT NULL,
	`work_id` text NOT NULL,
	`link_source` text NOT NULL,
	`is_hidden_by_author` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`entry_id`) REFERENCES `lore_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_work_lore` ON `work_lore_links` (`entry_id`,`work_id`);--> statement-breakpoint
CREATE TABLE `action_rate_limits` (
	`scope_key` text PRIMARY KEY NOT NULL,
	`action_type` text NOT NULL,
	`hit_count` integer DEFAULT 0 NOT NULL,
	`window_started_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_action_rate_limits_expires` ON `action_rate_limits` (`expires_at`);--> statement-breakpoint
CREATE TABLE `auth_rate_limits` (
	`scope_key` text PRIMARY KEY NOT NULL,
	`failure_count` integer DEFAULT 0 NOT NULL,
	`window_started_at` text NOT NULL,
	`locked_until` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_auth_rate_limits_updated` ON `auth_rate_limits` (`updated_at`);--> statement-breakpoint
CREATE TABLE `legacy_redirects` (
	`old_path` text PRIMARY KEY NOT NULL,
	`new_path` text NOT NULL,
	`status_code` integer DEFAULT 301 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `media_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_type` text NOT NULL,
	`owner_id` text NOT NULL,
	`file_name` text NOT NULL,
	`storage_key` text NOT NULL,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`sha256` text NOT NULL,
	`scope` text DEFAULT 'published' NOT NULL,
	`chapter_index` integer,
	`is_bright` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'staged' NOT NULL,
	`uploaded_by_user_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`uploaded_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_assets_storage_key_unique` ON `media_assets` (`storage_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_media_assets_route` ON `media_assets` (`owner_type`,`owner_id`,`file_name`);--> statement-breakpoint
CREATE INDEX `idx_media_assets_orphan` ON `media_assets` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `search_documents` (
	`rowid` integer PRIMARY KEY NOT NULL,
	`doc_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`related_work_id` text,
	`visibility_scope` text NOT NULL,
	`is_spoiler_zone` integer DEFAULT 0 NOT NULL,
	`plain_excerpt_text` text DEFAULT '' NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_search_doc` ON `search_documents` (`doc_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `idx_search_vis` ON `search_documents` (`visibility_scope`,`doc_type`);--> statement-breakpoint
CREATE INDEX `idx_search_related_work` ON `search_documents` (`related_work_id`);--> statement-breakpoint
CREATE TABLE `site_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text NOT NULL,
	`updated_by_id` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `upload_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`uploader_user_id` text,
	`purpose` text NOT NULL,
	`target_entity_id` text,
	`staging_key` text NOT NULL,
	`expected_mime` text NOT NULL,
	`declared_bytes` integer NOT NULL,
	`max_bytes` integer NOT NULL,
	`status` text DEFAULT 'pending_upload' NOT NULL,
	`processing_started_at` text,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`progress_json` text,
	`staged_media_keys_json` text,
	`result_json` text,
	`error_message` text,
	`expires_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`uploader_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `upload_jobs_staging_key_unique` ON `upload_jobs` (`staging_key`);--> statement-breakpoint
CREATE INDEX `idx_upload_jobs_user_status` ON `upload_jobs` (`uploader_user_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_upload_jobs_expires` ON `upload_jobs` (`expires_at`);--> statement-breakpoint
CREATE TABLE `bulletins` (
	`id` text PRIMARY KEY NOT NULL,
	`body_md` text NOT NULL,
	`body_html` text NOT NULL,
	`author_user_id` text NOT NULL,
	`is_pinned` integer DEFAULT 0 NOT NULL,
	`published_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`author_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `idx_bulletins_pinned_pub` ON `bulletins` ("is_pinned" desc,"published_at" desc);