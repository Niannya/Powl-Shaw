/** Storage rows from 07 §5. IDs and audit fields are not response fields. */
export interface MarginBubbleRow {
  id: string;
  target_type: "work" | "work_chapter" | "book_chapter";
  target_id: string;
  user_id: string;
  author_id: string | null;
  display_name: string;
  quote_exact: string;
  quote_prefix: string;
  quote_suffix: string;
  paragraph_index: number;
  char_offset_start: number;
  char_offset_end: number;
  note_text: string;
  visibility: "co_reading_shared" | "private_self";
  replies_count: number;
  created_at: string;
  updated_at: string;
}

export interface MarginBubbleReplyRow {
  id: string;
  bubble_id: string;
  parent_reply_id?: string | null;
  user_id: string;
  author_id: string | null;
  display_name: string;
  content_text: string;
  created_at: string;
}

export interface MarginBubbleReactionRow {
  id: string;
  bubble_id: string;
  user_id: string;
  display_name: string;
  kind: "clever" | "agree";
  created_at: string;
}

export interface ReadingBookRow {
  deleted_from_status?: ReadingBookRow["status"] | null;
  deleted_at?: string | null;
  id: string;
  slug: string;
  title: string;
  book_author: string;
  intro_markdown: string;
  schedule_weeks_json: string;
  status: "recruiting" | "active" | "concluded" | "taken_down";
  access_mode: "enrolled_only" | "concluded_members_readonly";
  copyright_basis: "public_domain" | "licensed" | "club_internal_study";
  copyright_note: string;
  taken_down_at: string | null;
  total_chapters: number;
  uploaded_by_id: string;
  created_at: string;
}

export interface ReadingChapterRow {
  id: string;
  book_id: string;
  chapter_index: number;
  title: string;
  sanitized_html: string;
  word_count: number;
}

export interface ReadingEnrollmentRow {
  id: string;
  book_id: string;
  user_id: string;
  author_id: string | null;
  last_chapter_index: number;
  last_scroll_paragraph: number;
  current_chapter_index?: number;
  current_scroll_paragraph?: number;
  current_scroll_ratio?: number;
  last_read_at?: string;
  reading_seconds?: number;
  reading_time_through?: number;
  completed_chapters_json: string;
  spoiler_lock_enabled: 0 | 1;
  enrolled_at: string;
  updated_at: string;
}

export interface ReadingEssayRow {
  id: string;
  book_id: string;
  author_id: string;
  title: string;
  content_html: string;
  content_doc_json: string;
  has_spoiler_warning: 0 | 1;
  max_spoiler_chapter_index: number | null;
  likes_count: number;
  visibility: "public" | "members_only";
  created_at: string;
  updated_at: string;
}

export interface CircleBookListRow {
  id: string;
  user_id: string;
  title: string;
  description: string;
  visibility: "public" | "members_only" | "private_self";
  revision: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CircleBookListItemRow {
  list_id: string;
  share_id: string;
  user_id: string;
  sort_order: number;
  recommendation: string;
  added_at: string;
}

export interface ReadingBookmarkRow {
  id: string;
  book_id: string;
  chapter_id: string;
  chapter_index: number;
  user_id: string;
  paragraph_index: number;
  char_offset: number;
  quote_snippet: string;
  note_label: string;
  created_at: string;
  updated_at: string;
}
