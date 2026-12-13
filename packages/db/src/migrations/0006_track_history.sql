ALTER TABLE event_submissions ADD COLUMN status_history_json TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_submission_track ON event_submissions(event_id, work_id, track_id);
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_active_submission ON event_submissions(event_id, work_id) WHERE advancement_status <> 'withdrawn';
--> statement-breakpoint
DROP INDEX uniq_event_submission;
