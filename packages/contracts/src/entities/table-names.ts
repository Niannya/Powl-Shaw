// All 65 table objects (including the FTS5 virtual table), not SQLite-generated shadow tables.
// Eight tables remain dormant in schema for zero-migration future activation (`D73`, `deferred/lab-deferred.md`).
export const TABLE_NAMES = Object.freeze([
  "users",
  "user_grants",
  "sessions",
  "invite_codes",
  "authors",
  "pen_name_claims",
  "notifications",
  "works",
  "work_authors",
  "work_chapters",
  "work_drafts",
  "work_revisions",
  "work_relations",
  "work_marks",
  "comments",
  "events",
  "event_tracks",
  "event_judges",
  "event_submissions",
  "event_participations",
  "rule_snapshots",
  "event_match_groups",
  "event_match_votes",
  "reviews",
  "review_seconds",
  "review_citations",
  "review_postscripts",
  "askbox_items",
  "askbox_mutes",
  "margin_bubbles",
  "margin_bubble_replies",
  "margin_bubble_reactions",
  "reading_books",
  "reading_chapters",
  "reading_enrollments",
  "reading_essays",
  "reading_bookmarks",
  "salon_posts",
  "salon_replies",
  "lore_universes",
  "lore_entries",
  "lore_revisions",
  "work_lore_links",
  "bulletins",
  "site_settings",
  "legacy_redirects",
  "auth_rate_limits",
  "upload_jobs",
  "search_documents",
  "search_documents_fts",
  "media_assets",
  "action_rate_limits",
  "admin_audit_logs",
  "mobile_streams",
  "mobile_changes",
  "mobile_circle_feed",
  "mobile_mutation_receipts",
  "mobile_session_codes",
  "local_reading_shares",
  "local_reading_excerpts",
  "local_excerpt_replies",
  "local_excerpt_reactions",
  "reading_time_days",
  "circle_book_lists",
  "circle_book_list_items",
] as const);

export type TableName = (typeof TABLE_NAMES)[number];

/**
 * Eight schema-preserved dormant tables under V6.0 (`01 §4 R3`, `D73`, `deferred/lab-deferred.md`).
 * V6.0 application code has zero read/write entrypoints against these tables.
 */
export const DORMANT_TABLE_NAMES = Object.freeze([
  "event_participations",
  "rule_snapshots",
  "event_match_groups",
  "event_match_votes",
  "lore_universes",
  "lore_entries",
  "lore_revisions",
  "work_lore_links",
] as const satisfies readonly TableName[]);

export type DormantTableName = (typeof DORMANT_TABLE_NAMES)[number];

const dormantTableSet: ReadonlySet<string> = new Set<string>(DORMANT_TABLE_NAMES);

export const ACTIVE_TABLE_NAMES = Object.freeze(
  TABLE_NAMES.filter(
    (name): name is Exclude<TableName, DormantTableName> => !dormantTableSet.has(name),
  ),
);

export type ActiveTableName = (typeof ACTIVE_TABLE_NAMES)[number];

export function isDormantTableName(name: string): name is DormantTableName {
  return dormantTableSet.has(name);
}
