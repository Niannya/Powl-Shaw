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
}

export type TableRow<Name extends TableName> = TableRows[Name];
