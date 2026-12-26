import type { SiteSettingKey } from "../site-settings.ts";

type SqlFlag = 0 | 1;

/** Active V6.0 upload purposes (dormant `"lore_media"` is forbidden in V6.0 runtime actions per `D73`). */
export const ACTIVE_UPLOAD_PURPOSES = [
  "avatar",
  "work_docx",
  "work_media",
  "work_pdf",
  "reading_book",
  "reviews_xlsx",
] as const;
export type ActiveUploadPurpose = (typeof ACTIVE_UPLOAD_PURPOSES)[number];

/** Active V6.0 search document types (dormant `"lore"` is never emitted in V6.0 per `D73`). */
export const ACTIVE_SEARCH_DOC_TYPES = [
  "work",
  "work_chapter",
  "review",
  "essay",
  "salon",
  "book_chapter",
] as const;
export type ActiveSearchDocType = (typeof ACTIVE_SEARCH_DOC_TYPES)[number];

/** Active V6.0 media owner types (dormant `"lore"` is never emitted in V6.0 per `D73`). */
export const ACTIVE_MEDIA_OWNER_TYPES = ["work", "reading_book", "private_drawer", "user"] as const;
export type ActiveMediaOwnerType = (typeof ACTIVE_MEDIA_OWNER_TYPES)[number];

export interface SiteSettingRow {
  key: SiteSettingKey;
  value_json: string;
  updated_by_id: string | null;
  updated_at: string;
}

export interface LegacyRedirectRow {
  old_path: string;
  new_path: string;
  status_code: 301 | 308;
  created_at: string;
}

export interface AuthRateLimitRow {
  scope_key: string;
  failure_count: number;
  window_started_at: string;
  locked_until: string | null;
  updated_at: string;
}

export interface UploadJobRow {
  id: string;
  uploader_user_id: string | null;
  /** `"lore_media"` is retained at storage schema level for D73 zero-migration dormancy; runtime uses `ACTIVE_UPLOAD_PURPOSES`. */
  purpose: ActiveUploadPurpose | "lore_media";
  target_entity_id: string | null;
  staging_key: string;
  expected_mime: string;
  declared_bytes: number;
  max_bytes: number;
  status: "pending_upload" | "processing" | "committed" | "failed";
  processing_started_at: string | null;
  attempt_count: number;
  progress_json: string | null;
  staged_media_keys_json: string | null;
  result_json: string | null;
  error_message: string | null;
  expires_at: string;
  updated_at: string;
  created_at: string;
}

export interface SearchDocumentRow {
  rowid: number;
  /** `"lore"` is dormant under D73 and never emitted in V6.0. */
  doc_type: ActiveSearchDocType | "lore";
  entity_id: string;
  related_work_id: string | null;
  /** `` `lore_gray:${string}` `` is dormant under D73 and never emitted in V6.0. */
  visibility_scope: "public" | "members_only" | `reading_chapter:${string}` | `lore_gray:${string}`;
  is_spoiler_zone: SqlFlag;
  plain_excerpt_text: string;
  updated_at: string;
}

export interface SearchDocumentFtsRow {
  rowid: number;
  title_seg_tokens: string | null;
  title_bigram_tokens: string | null;
  body_seg_tokens: string | null;
  body_bigram_tokens: string | null;
}

export interface MediaAssetRow {
  id: string;
  /** `"lore"` is retained at storage schema level for D73 zero-migration dormancy; runtime uses `ACTIVE_MEDIA_OWNER_TYPES`. */
  owner_type: ActiveMediaOwnerType | "lore";
  owner_id: string;
  file_name: string;
  storage_key: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  scope: "published" | "draft_only";
  chapter_index: number | null;
  is_bright: SqlFlag;
  status: "staged" | "active" | "deleted";
  uploaded_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ActionRateLimitRow {
  scope_key: string;
  /** `"vote_cast"` is retained at storage schema level (`01 §5.2–5.7`) for D73 zero-migration dormancy. */
  action_type:
    | "auth_register"
    | "auth_register_untrusted"
    | "auth_login"
    | "auth_reset"
    | "auth_reset_untrusted"
    | "auth_change_password"
    | "admin_reset_code"
    | "askbox_submit"
    | "askbox_submit_target"
    | "askbox_reply"
    | "comment_create"
    | "work_comment"
    | "review_write"
    | "review_second"
    | "postscript_create"
    | "bubble_write"
    | "bubble_reply"
    | "bubble_withdraw"
    | "bubble_reaction"
    | "reading_bubble_reveal"
    | "salon_write"
    | "salon_post"
    | "salon_post_update"
    | "salon_reply"
    | "salon_delete"
    | "work_save"
    | "work_draft_save"
    | "work_publish"
    | "work_withdraw"
    | "work_preview"
    | "upload_presign"
    | "work_mark"
    | "claim_submit"
    | "vote_cast"
    | "report_submit"
    | "author_profile_update"
    | "avatar_upload"
    | "pen_name_write"
    | "rss_token_rotate"
    | "bookmark_write";
  hit_count: number;
  window_started_at: string;
  expires_at: string;
  updated_at: string;
}

export interface AdminAuditLogRow {
  id: string;
  actor_user_id: string | null;
  action: string;
  target_type: string;
  target_id: string;
  metadata_json: string;
  created_at: string;
}
