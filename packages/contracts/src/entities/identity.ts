// Stored rows (03 §5). Keep SQL names and nullable columns separate from DTOs.
export interface UserRow {
  profile_merged_slugs_json?: string;
  public_profile_slug?: string | null;
  profile_nickname?: string;
  profile_avatar_key?: string | null;
  profile_signature?: string;
  profile_bio_markdown?: string;
  profile_version?: number;
  profile_work_ids_json?: string | null;
  profile_hidden_author_ids_json?: string;
  profile_hidden_work_ids_json?: string;
  askbox_enabled?: 0 | 1;
  askbox_anonymous?: 0 | 1;
  askbox_intro?: string;
  askbox_author_id?: string | null;
  default_mark_public?: 0 | 1;
  id: string;
  username: string;
  password_hash: string;
  role: "member" | "curator" | "admin";
  status: "active" | "suspended" | "deactivated";
  require_pre_review: 0 | 1;
  reset_token_hash: string | null;
  reset_expires_at: string | null;
  inbox_rss_token_hash: string | null;
  is_active: 0 | 1;
  created_at: string;
}

export interface SessionRow {
  device_label: string | null;
  device_platform: string | null;
  app_version: string | null;
  last_seen_at: string | null;
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  created_at: string;
}

export interface InviteCodeRow {
  id: string;
  code: string;
  created_by_id: string;
  batch_label: string;
  max_uses: number;
  used_count: number;
  expires_at: string | null;
  created_at: string;
}

export interface AuthorRow {
  id: string;
  slug: string;
  display_name: string;
  bio_markdown: string;
  claimed_by_user_id: string | null;
  is_claimable: 0 | 1;
  link_visibility: "public_grouped" | "strictly_isolated";
  allow_robots_index: 0 | 1;
  askbox_enabled: 0 | 1;
  askbox_allow_anonymous: 0 | 1;
  inbox_rss_token_hash: string | null;
  created_at: string;
}

export interface PenNameClaimRow {
  id: string;
  user_id: string;
  author_id: string;
  target_work_ids_json: string;
  requested_link_visibility: AuthorRow["link_visibility"];
  proof_note: string;
  status: "pending" | "approved" | "rejected";
  reviewed_by_id: string | null;
  reviewed_at: string | null;
  created_at: string;
}

export interface NotificationRow {
  id: string;
  recipient_user_id: string;
  recipient_author_id: string | null;
  type:
    | "work_reviewed"
    | "review_cited"
    | "postscript_added"
    | "askbox_question"
    | "askbox_answer"
    | "askbox_request"
    | "askbox_decision"
    | "askbox_unpublish"
    | "bubble_replied"
    | "comment_replied"
    | "salon_replied"
    | "claim_decided"
    | "event_deadline_reminder";
  actor_display: string;
  target_type:
    "work" | "review" | "askbox" | "bubble" | "comment" | "claim" | "salon_post" | "event";
  target_id: string;
  target_url: string;
  excerpt: string;
  created_at: string;
  read_at: string | null;
}

export const GRANT_KEYS = ["events", "reading", "content", "members", "moderation"] as const;
export type GrantKey = (typeof GRANT_KEYS)[number];
export interface UserGrantRow {
  user_id: string;
  grant_key: GrantKey;
  granted_by_id: string | null;
  created_at: string;
}
