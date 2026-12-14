ALTER TABLE margin_bubble_replies ADD COLUMN parent_reply_id TEXT REFERENCES margin_bubble_replies(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX idx_bubble_replies_parent ON margin_bubble_replies(parent_reply_id);
--> statement-breakpoint
ALTER TABLE salon_replies ADD COLUMN parent_reply_id TEXT REFERENCES salon_replies(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX idx_salon_replies_parent ON salon_replies(parent_reply_id);
--> statement-breakpoint
ALTER TABLE review_postscripts ADD COLUMN parent_postscript_id TEXT REFERENCES review_postscripts(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX idx_postscripts_parent ON review_postscripts(parent_postscript_id);
--> statement-breakpoint
CREATE INDEX idx_comments_parent ON comments(parent_comment_id);
