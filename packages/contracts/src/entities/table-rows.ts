import type {
  UserRow,
  SessionRow,
  InviteCodeRow,
  AuthorRow,
  PenNameClaimRow,
  NotificationRow,
} from "./identity.ts";
import type {
  WorkRow,
  WorkAuthorRow,
  WorkChapterRow,
  WorkDraftRow,
  WorkRevisionRow,
  WorkRelationRow,
  WorkMarkRow,
  CommentRow,
} from "./works.ts";
import type {
  EventRow,
  EventTrackRow,
  EventJudgeRow,
  EventSubmissionRow,
  EventParticipationRow,
  RuleSnapshotRow,
  EventMatchGroupRow,
  EventMatchVoteRow,
} from "./events.ts";
import type {
  ReviewRow,
  ReviewSecondRow,
  ReviewCitationRow,
  ReviewPostscriptRow,
  AskboxItemRow,
  AskboxMuteRow,
} from "./reviews.ts";
import type {
  CircleBookListRow,
  CircleBookListItemRow,
  MarginBubbleRow,
  MarginBubbleReplyRow,
  MarginBubbleReactionRow,
  ReadingBookRow,
  ReadingChapterRow,
  ReadingEnrollmentRow,
  ReadingEssayRow,
  ReadingBookmarkRow,
} from "./reading.ts";
import type {
  SalonPostRow,
  SalonReplyRow,
  LoreUniverseRow,
  LoreEntryRow,
  LoreRevisionRow,
  WorkLoreLinkRow,
} from "./salon-lore.ts";
import type { BulletinRow } from "./discovery.ts";
import type {
  SiteSettingRow,
  LegacyRedirectRow,
  AuthRateLimitRow,
  UploadJobRow,
  SearchDocumentRow,
  SearchDocumentFtsRow,
  MediaAssetRow,
  ActionRateLimitRow,
  AdminAuditLogRow,
} from "./platform.ts";
import type { TableName } from "./table-names.ts";

/** SQLite row shapes, not public response DTOs. */
export interface TableRows {
  users: UserRow;
  user_grants: import("./identity.ts").UserGrantRow;
  sessions: SessionRow;
  invite_codes: InviteCodeRow;
  authors: AuthorRow;
  pen_name_claims: PenNameClaimRow;
  notifications: NotificationRow;
  works: WorkRow;
  work_authors: WorkAuthorRow;
  work_chapters: WorkChapterRow;
  work_drafts: WorkDraftRow;
  work_revisions: WorkRevisionRow;
  work_relations: WorkRelationRow;
  work_marks: WorkMarkRow;
  comments: CommentRow;
  events: EventRow;
  event_tracks: EventTrackRow;
  event_judges: EventJudgeRow;
  event_submissions: EventSubmissionRow;
  event_participations: EventParticipationRow;
  rule_snapshots: RuleSnapshotRow;
  event_match_groups: EventMatchGroupRow;
  event_match_votes: EventMatchVoteRow;
  reviews: ReviewRow;
  review_seconds: ReviewSecondRow;
  review_citations: ReviewCitationRow;
  review_postscripts: ReviewPostscriptRow;
  askbox_items: AskboxItemRow;
  askbox_mutes: AskboxMuteRow;
  margin_bubbles: MarginBubbleRow;
  margin_bubble_replies: MarginBubbleReplyRow;
  margin_bubble_reactions: MarginBubbleReactionRow;
  reading_books: ReadingBookRow;
  reading_chapters: ReadingChapterRow;
  reading_enrollments: ReadingEnrollmentRow;
  reading_essays: ReadingEssayRow;
  reading_bookmarks: ReadingBookmarkRow;
  salon_posts: SalonPostRow;
  salon_replies: SalonReplyRow;
  lore_universes: LoreUniverseRow;
  lore_entries: LoreEntryRow;
  lore_revisions: LoreRevisionRow;
  work_lore_links: WorkLoreLinkRow;
  bulletins: BulletinRow;
  site_settings: SiteSettingRow;
  legacy_redirects: LegacyRedirectRow;
  auth_rate_limits: AuthRateLimitRow;
  upload_jobs: UploadJobRow;
  search_documents: SearchDocumentRow;
  search_documents_fts: SearchDocumentFtsRow;
  media_assets: MediaAssetRow;
  action_rate_limits: ActionRateLimitRow;
  admin_audit_logs: AdminAuditLogRow;
  mobile_streams: {
    id: string;
    kind: "book" | "user";
    scope_ref: string;
    epoch: number;
    head_seq: number;
    floor_seq: number;
    bulk: number;
  };
  mobile_changes: {
    stream_id: string;
    seq: number;
    entity_kind: string;
    entity_ref: string;
    root_ref: string | null;
    op: "upsert" | "delete" | "reset";
    created_at: string;
  };
  mobile_circle_feed: {
    seq: number;
    kind: string;
    entity_ref: string;
    root_ref: string | null;
    created_at: string;
  };
  mobile_mutation_receipts: {
    user_id: string;
    operation_id: string;
    digest: string;
    response_json: string;
    created_at: string;
  };
  mobile_session_codes: {
    code_hash: string;
    user_id: string;
    device_label: string;
    expires_at: string;
    consumed_at: string | null;
    created_at: string;
  };
  circle_book_lists: CircleBookListRow;
  circle_book_list_items: CircleBookListItemRow;
  local_reading_shares: {
    id: string;
    user_id: string;
    book_identity: string;
    policy_mask: number;
    revision: number;
    title: string | null;
    author: string | null;
    publisher: string | null;
    isbn: string | null;
    progress: number | null;
    reading_seconds: number | null;
    finished_at: string | null;
    updated_at: string;
  };
  local_reading_excerpts: {
    id: string;
    user_id: string;
    share_id: string;
    quote_text: string;
    note_text: string;
    visibility: "public" | "members_only" | "private_self";
    created_at: string;
    updated_at: string;
  };
  local_excerpt_replies: {
    id: string;
    excerpt_id: string;
    user_id: string;
    body: string;
    created_at: string;
    deleted_at: string | null;
  };
  local_excerpt_reactions: {
    excerpt_id: string;
    user_id: string;
    reaction: string;
    created_at: string;
  };
  reading_time_days: {
    enrollment_id: string;
    day_utc: number;
    spans_json: string;
    covered_seconds: number;
  };
}

export type TableRow<Name extends TableName> = TableRows[Name];
