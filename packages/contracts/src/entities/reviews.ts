/** Storage rows for 06 §5, before any visibility filtering. */
export type ReviewPassVote = "pass" | "fail" | "abstain";
export type AskboxScopeType = "event_talk" | "author_room";
export type AskboxStatus =
  | "pending_private"
  | "answered_private"
  | "withdrawn"
  | "answered_held"
  | "answered_public"
  | "archived_hidden"
  | "reported";

/**
 * `reviews` (`06 §5.1`, `D71`, `D72`):
 * - `judge_id` is nullable for free-alias reviews unbound to any public judge/author profile;
 * - `judge_display_name` is the always-present public display name;
 * - `reviewer_user_id` is strictly internal (edit/delete auth, rate limit, silent anti-self-vote,
 *   and single-vote-per-account enforcement via `uniq_reviews_submission_vote`) and MUST NEVER be
 *   serialized into any public/member DTO, HTML, `.xlsx`, or sovereign backup.
 */
export interface ReviewRow {
  edit_history_json?: string;
  as_self?: 0 | 1;
  last_editor_id?: string | null;
  id: string;
  event_id: string;
  track_id: string;
  submission_id: string | null;
  judge_id: string | null;
  judge_display_name: string;
  reviewer_user_id: string | null;
  body_markdown: string;
  body_html: string;
  pass_vote: ReviewPassVote | null;
  import_dedup_hash: string | null;
  version: number;
  deleted_at: string | null;
  updated_at: string;
  created_at: string;
}

/** review_citations */
export interface ReviewCitationRow {
  id: string;
  from_review_id: string;
  to_review_id: string | null;
  quoted_excerpt: string;
  quote_prefix: string;
  quote_suffix: string;
  target_paragraph_index: number;
  created_at: string;
}

/** review_postscripts */
export interface ReviewPostscriptRow {
  id: string;
  review_id: string;
  parent_postscript_id?: string | null;
  user_id: string | null;
  author_id: string | null;
  display_alias: string;
  is_work_author: 0 | 1;
  content_text: string;
  created_at: string;
}

/** askbox_items */
export interface AskboxItemRow {
  group_ref?: string | null;
  recipient_user_id?: string | null;
  allow_public?: 0 | 1;
  is_listed?: 0 | 1;
  archived_at?: string | null;
  request_version?: number | null;
  answer_byline?: string | null;
  edited_at?: string | null;
  send_key?: string | null;
  sender_author_id?: string | null;
  id: string;
  scope_type: AskboxScopeType;
  target_event_id: string | null;
  target_author_id: string | null;
  target_work_id: string | null;
  sender_user_id: string;
  sender_display_name: string | null;
  is_anonymous: 0 | 1;
  question_text: string;
  answer_markdown: string | null;
  answer_html: string | null;
  answered_by_id: string | null;
  version: number;
  status: AskboxStatus;
  answered_at: string | null;
  created_at: string;
}

/** review_seconds — composite key (review_id, judge_id). */
export interface ReviewSecondRow {
  review_id: string;
  judge_id: string;
  created_at: string;
}

/** askbox_mutes — strictly internal, legacy pen or account and muted user. */
export interface AskboxMuteRow {
  owner_user_id?: string | null;
  author_id: string | null;
  muted_user_id: string;
  created_at: string;
}
