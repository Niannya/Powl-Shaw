-- Serve cursor pages in their display order, including ties on the last visible item.
-- Keep visibility as a leading key so SQLite can use both the filter and the published-date expression.
CREATE INDEX IF NOT EXISTS idx_salon_posts_v3_channel_act
  ON salon_posts(channel, is_pinned DESC, last_activity_at DESC, id DESC)
  WHERE deleted_at IS NULL AND is_collapsed = 0;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_mobile_circle_feed_kind_seq
  ON mobile_circle_feed(kind, seq DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_works_v3_catalog_sort
  ON works(visibility, COALESCE(initial_published_at, created_at) DESC, slug DESC)
  WHERE visibility = 'published';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_margin_bubbles_target_created
  ON margin_bubbles(target_type, target_id, created_at ASC, id ASC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_reading_enrollments_book_progress
  ON reading_enrollments(book_id, last_chapter_index DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_works_v3_folio_sort
  ON works(folio_listed, visibility, folio_pinned DESC, COALESCE(initial_published_at,created_at) DESC, slug DESC)
  WHERE folio_listed = 1;
