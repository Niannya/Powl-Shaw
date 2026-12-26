// Stored rows (04 §5). JSON TEXT remains serialized at the database boundary.
export interface WorkRow {
  draft_owner_user_id?: string | null;
  id: string;
  slug: string;
  title: string;
  subtitle_hook: string;
  /** V6 optional author-authored motif tag (`<= 16` chars, `04 §5`, `D69`, `D72`). */
  motif_tag: string;
  /** Exhibition consent is independent of the work's visibility and event affiliation. */
  folio_listed: 0 | 1;
  folio_pinned?: 0 | 1;
  folio_status: "completed" | "serializing" | "wip";
  structure_mode: "single" | "multi_chapter";
  toc_json: string;
  content_html: string;
  content_doc_json: string | null;
  sidenotes_json: string;
  word_count: number;
  layout_preset:
    | "classic_book"
    | "ancient_sidenotes"
    | "quiet_poetry"
    | "dossier_archive"
    | "typewriter_mono"
    | "red_hash_manuscript"
    | "stage_script"
    | "parallel_columns"
    | "pdf_spread"
    | "long_gallery";
  typography_config_json: string;
  raw_custom_css: string;
  compiled_scoped_css: string;
  color_scheme_policy: "follow_site" | "light_only" | "custom_only";
  bgm_meta_json: string | null;
  attachment_keys_json: string;
  /** Dormant column under D73; always `null` in V6.0. */
  lore_universe_id: string | null;
  visibility: "draft" | "pending_review" | "submitted_sealed" | "published" | "members_only";
  allow_robots_index: 0 | 1;
  needs_search_reindex: 0 | 1;
  version: number;
  initial_published_at: string | null;
  content_updated_at: string | null;
  created_at: string;
}

export interface WorkAuthorRow {
  id: string;
  work_id: string;
  author_id: string;
  sort_order: number;
  role: "owner" | "coauthor";
  coauthor_postscript_md: string;
  stage_alias_code: string | null;
  is_revealed: 0 | 1;
}

export interface WorkRevisionRow {
  id: string;
  work_id: string;
  chapter_id: string | null;
  editor_user_id: string;
  snapshot_title: string;
  snapshot_html: string;
  snapshot_raw_custom_css: string;
  snapshot_scoped_css: string;
  snapshot_sidenotes_json: string;
  snapshot_typography_config_json: string;
  snapshot_doc_json: string | null;
  is_milestone: 0 | 1;
  change_note: string;
  created_at: string;
}

export interface WorkRelationRow {
  id: string;
  event_id: string | null;
  relation_type: "exchange_pair" | "variant";
  source_work_id: string;
  derived_work_id: string;
  paragraph_alignment_json: string;
}

export interface WorkMarkRow {
  id: string;
  user_id: string;
  author_id: string | null;
  target_type: "work" | "reading_book";
  target_id: string;
  liked: 0 | 1;
  read_status: "wish" | "reading" | "done" | null;
  tags_json: string;
  short_memo: string;
  is_public: 0 | 1;
  updated_at: string;
}

export interface CommentRow {
  id: string;
  work_id: string;
  user_id: string | null;
  author_id: string | null;
  display_name: string;
  is_work_author_anon: 0 | 1;
  parent_comment_id: string | null;
  content_html: string;
  has_heimu_spoiler: 0 | 1;
  deleted_at: string | null;
  created_at: string;
}

export interface WorkChapterRow {
  id: string;
  work_id: string;
  slug: string;
  title: string;
  sort_order: number;
  content_html: string;
  content_doc_json: string | null;
  sidenotes_json: string;
  word_count: number;
  version: number;
  visibility: "draft" | "published" | "members_only";
  created_at: string;
  updated_at: string;
}

export interface WorkDraftRow {
  id: string;
  work_id: string;
  chapter_id: string | null;
  editor_user_id: string;
  draft_title: string;
  draft_doc_json: string | null;
  draft_raw_css: string;
  draft_sidenotes_json: string;
  base_version: number;
  updated_at: string;
}
