/** Storage rows from 08 §5 (2 active salon tables + 4 D73 dormant lore tables). */
export type SalonChannel = "notes" | "threads";
export type LegacySalonPrefixTag = "漫谈" | "手账" | "摘句" | "提案";

export interface SalonPostRow {
  id: string;
  user_id: string;
  author_id: string | null;
  display_name: string;
  /** V6 channel discriminator (`'notes'` micro-stream vs `'threads'` cataloged discussion, `08 §5`). */
  channel: SalonChannel;
  /** Retained nullable for historical migration & proposal compatibility; no longer forced on V6 forms. */
  prefix_tag: LegacySalonPrefixTag | "个人合集" | "清单" | "书单" | "文章单" | null;
  proposal_status: "open" | "adopted" | "archived" | null;
  title: string | null;
  body_markdown: string;
  body_html: string;
  source_work_id: string | null;
  source_ref_json: string | null;
  /** V6 serialized `string[]` of server-verified referenced `work_id`s (`08 §5`, `D72`). */
  referenced_work_ids_json: string;
  /** Optional serialized `Record<workId, string>` per-work editorial notes for collections. */
  collection_notes_json?: string;
  visibility: "public" | "members_only";
  is_pinned: 0 | 1;
  is_collapsed: 0 | 1;
  collapsed_reason: string | null;
  replies_count: number;
  deleted_at: string | null;
  updated_at: string | null;
  last_activity_at: string;
  created_at: string;
}

export interface SalonReplyRow {
  id: string;
  post_id: string;
  parent_reply_id?: string | null;
  user_id: string;
  author_id: string | null;
  display_name: string;
  content_html: string;
  created_at: string;
}

/** @deprecated D73 dormant table — schema preserved, zero read/write in V6.0. */
export interface LoreUniverseRow {
  id: string;
  slug: string;
  name: string;
  description_md: string;
  visibility_state: "hidden" | "teaser_gray_test" | "public_open" | "archived_readonly";
  lead_user_ids_json: string;
  gray_test_user_ids_json: string;
  era_axis_config_json: string;
  sort_order: number;
  created_at: string;
}

/** @deprecated D73 dormant table — schema preserved, zero read/write in V6.0. */
export interface LoreEntryRow {
  id: string;
  universe_id: string;
  parent_id: string | null;
  slug: string;
  title: string;
  aliases_json: string;
  canon_tier: "canon" | "apocrypha";
  edit_policy: "curators_only" | "all_members";
  infobox_json: string;
  content_markdown: string;
  content_html: string;
  era_order: number | null;
  map_coord_json: string | null;
  version: number;
  updated_at: string;
  created_at: string;
}

/** @deprecated D73 dormant table — schema preserved, zero read/write in V6.0. */
export interface LoreRevisionRow {
  id: string;
  entry_id: string;
  editor_user_id: string;
  editor_display_name: string;
  snapshot_title: string;
  snapshot_aliases_json: string;
  snapshot_parent_id: string | null;
  snapshot_canon_tier: "canon" | "apocrypha";
  snapshot_era_order: number | null;
  snapshot_map_coord_json: string | null;
  snapshot_html: string;
  snapshot_markdown: string;
  snapshot_infobox_json: string;
  revision_note: string;
  created_at: string;
}

/** @deprecated D73 dormant table — schema preserved, zero read/write in V6.0. */
export interface WorkLoreLinkRow {
  id: string;
  entry_id: string;
  work_id: string;
  link_source: "author_tagged" | "auto_detected";
  is_hidden_by_author: 0 | 1;
}
