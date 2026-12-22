/**
 * P4 — 06 §2/§3 review read models.
 *
 * Every projection is assembled server-side from joined rows and contract DTOs.
 * `reviewer_user_id` never leaves this module: reviewer trails use an opaque
 * per-event key, and a free alias is never joined to its account.
 */
import { createHash } from "node:crypto";

import {
  type TrackVariant,
  countNetWords,
  extractReviewExcerpt,
  extractVisibleText,
  toEventDto,
  toPublicAuthorLinkDto,
  toPublicWorkBylinesDto,
  type EventBlindReleaseMode,
  type EventDto,
  type EventStatus,
  type EventCategory,
  type PublicAuthorLinkDto,
  type ReviewCitationDto,
  type ReviewEntryViewDto,
  type ReviewEventViewDto,
  type ReviewHotCitedParagraphDto,
  type ReviewMatrixCellDto,
  type ReviewMatrixRowDto,
  type ReviewPassVote,
  type ReviewPostscriptDto,
  type ReviewSecondDto,
  type ReviewWorkGroupDto,
  type WorkRow,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { canPlanEvents } from "../auth/management.ts";
import { loadPublicBadgesForRows, type PublicAccountBadge } from "../auth/public-badges.ts";
import { readEventLifecycle } from "../events/lifecycle.ts";
import {
  isEditionCompanionEvent,
  isFriendshipEvent,
  loadEditionEventIds,
  activeEditions,
  currentNamedRound,
  selectEditionEntry,
} from "../events/queries.ts";
import { loadWorkCreditsByWorkIds } from "../works/credits.ts";

export { extractVisibleText };

interface EventRowLite {
  readonly id: string;
  readonly taken_down_at?: string | null;
  readonly parent_event_id: string | null;
  readonly slug: string;
  readonly title: string;
  readonly status: EventStatus;
  readonly review_deadline_at: string | null;
  readonly blind_release_mode: EventBlindReleaseMode;
  readonly enable_pass_ticket: number;
  readonly category: EventCategory;
  readonly edition_number: number | null;
  readonly round_code: string | null;
  readonly manifesto_markdown: string;
  readonly writing_deadline_at: string | null;
  readonly emblem_asset_key: string | null;
  readonly cover_numeral: string | null;
  readonly capabilities_config_json: string;
  readonly errata_log_json: string;
  readonly sort_order: number;
  readonly created_at: string;
}

function s(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function opaqueTrail(seed: string): string {
  return `trail_${createHash("sha256").update(seed).digest("hex").slice(0, 16)}`;
}

export async function loadReviewEvent(
  client: LibsqlClient,
  slug: string,
): Promise<EventRowLite | null> {
  const result = await client.execute({
    sql: "SELECT * FROM events WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  return row ? (row as unknown as EventRowLite) : null;
}

export interface ReviewsIndexItem {
  readonly eventSlug: string;
  readonly eventTitle: string;
  readonly editionActive?: boolean;
  readonly category: EventCategory;
  readonly editionNumber: number | null;
  readonly displayCode: string;
  readonly status: EventStatus;
  readonly workCount: number;
  readonly reviewCount: number;
  readonly href: string;
}

export interface ReviewsIndexView {
  readonly mainEvents: readonly ReviewsIndexItem[];
  readonly specialEvents: readonly ReviewsIndexItem[];
}

const NUMERALS = ["壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖", "拾"] as const;

function editionCode(row: EventRowLite): string {
  const edition =
    row.edition_number === null
      ? ""
      : `第${NUMERALS[row.edition_number - 1] ?? row.edition_number}届`;
  const round = row.round_code === null ? "" : ` · ${row.round_code}`;
  return `${edition}${round}`.trim();
}

function editionOnlyCode(editionNumber: number): string {
  return `第${NUMERALS[editionNumber - 1] ?? editionNumber}届`;
}

/**
 * Independent `/reviews` overview: one row per edition volume for archived
 * rounds, one row per event for current rounds.
 *
 * Archived competitive rounds (and their archived friendship companion) are
 * read as one volume: the row carries the deduplicated work set and the visible
 * review set of the whole volume, and only appears when that set is non-empty.
 * A current round appears even with zero reviews so the current page can link
 * to it; listing it here never grants review write permission. Independent
 * specials keep their own row, and friendship events never become rows of their
 * own (their pages stay reachable directly).
 */
export async function getReviewsIndexView(client: LibsqlClient): Promise<ReviewsIndexView> {
  const result = await client.execute({
    sql: "SELECT * FROM events WHERE taken_down_at IS NULL ORDER BY sort_order ASC, created_at ASC",
  });
  const rows = result.rows as unknown as EventRowLite[];
  const mainEvents: ReviewsIndexItem[] = [];
  const specialEvents: ReviewsIndexItem[] = [];

  const active = activeEditions(rows);
  const inProgress = (r: EventRowLite) =>
    r.category === "powlshaw_main" &&
    !!r.round_code &&
    r.edition_number !== null &&
    active.has(r.edition_number);
  const archivedCompanionsByEdition = new Map<number, EventRowLite[]>();
  for (const row of rows) {
    if (inProgress(row) || row.status !== "archived" || row.edition_number === null) continue;
    if (!isEditionCompanionEvent(row)) continue;
    const bucket = archivedCompanionsByEdition.get(row.edition_number) ?? [];
    bucket.push(row);
    archivedCompanionsByEdition.set(row.edition_number, bucket);
  }

  const activeSpecialRoots = new Set<string>();
  for (const row of rows) {
    if (row.category === "special_event" && row.status !== "archived") {
      activeSpecialRoots.add(row.parent_event_id ?? row.id);
    }
  }
  const archivedSpecialSeriesByRoot = new Map<string, EventRowLite[]>();
  for (const row of rows) {
    if (row.category !== "special_event" || row.status !== "archived") continue;
    const rootId = row.parent_event_id ?? row.id;
    if (activeSpecialRoots.has(rootId)) continue;
    const bucket = archivedSpecialSeriesByRoot.get(rootId) ?? [];
    bucket.push(row);
    archivedSpecialSeriesByRoot.set(rootId, bucket);
  }
  const mergedIds = [...archivedCompanionsByEdition.values()]
    .filter((companions) => companions.length > 1)
    .flatMap((companions) => companions.map((event) => event.id));
  // Count the same reviews as the reader, including free reviews and keeping
  // withdrawn entries available as history. Deduplicate works across rounds.
  const countsResult = await client.execute({
    sql: `WITH visible_works AS MATERIALIZED (
            SELECT es.event_id, es.work_id, e.edition_number
              FROM event_submissions es
              JOIN events e ON e.id = es.event_id AND e.taken_down_at IS NULL
              JOIN event_tracks et ON et.id = es.track_id AND et.event_id = es.event_id
              JOIN works w ON w.id = es.work_id
             WHERE es.advancement_status <> 'withdrawn'
               AND w.visibility IN ('published', 'members_only')
          ), work_counts AS (
            SELECT event_id, COUNT(*) AS works FROM visible_works GROUP BY event_id
          ), edition_counts AS (
            SELECT edition_number, COUNT(DISTINCT work_id) AS works FROM visible_works
             WHERE event_id IN (SELECT value FROM json_each(?))
             GROUP BY edition_number
          ), review_counts AS (
            SELECT r.event_id, COUNT(*) FILTER (WHERE es.advancement_status IS NOT 'withdrawn') AS reviews,
                   COUNT(*) FILTER (WHERE es.advancement_status = 'withdrawn') AS history
              FROM reviews r
              JOIN event_tracks et ON et.id = r.track_id
              LEFT JOIN event_submissions es ON es.id = r.submission_id
              LEFT JOIN works w ON w.id = es.work_id
             WHERE r.deleted_at IS NULL AND ${ELIGIBLE_REVIEW_PREDICATE_SQL}
             GROUP BY r.event_id
          )
          SELECT e.id, w.works, r.reviews, r.history, d.works AS edition_works
            FROM events e
            LEFT JOIN work_counts w ON w.event_id = e.id
            LEFT JOIN review_counts r ON r.event_id = e.id
            LEFT JOIN edition_counts d ON d.edition_number = e.edition_number
           WHERE e.taken_down_at IS NULL`,
    args: [JSON.stringify(mergedIds)],
  });
  const countsById = new Map(
    countsResult.rows.map((row) => [
      String(row["id"]),
      {
        workCount: Number(row["works"] ?? 0),
        reviewCount: Number(row["reviews"] ?? 0),
        hasHistory: Number(row["history"] ?? 0) > 0,
        editionWorkCount: Number(row["edition_works"] ?? 0),
      },
    ]),
  );
  const consumed = new Set<string>();
  for (const row of rows) {
    if (row.status === "archived" && isFriendshipEvent(row)) continue;
    let item: ReviewsIndexItem;

    if (
      row.category === "powlshaw_main" &&
      !inProgress(row) &&
      row.status === "archived" &&
      row.edition_number !== null
    ) {
      if (consumed.has(`edition:${row.edition_number}`)) continue;
      consumed.add(`edition:${row.edition_number}`);
      const companions = archivedCompanionsByEdition.get(row.edition_number) ?? [row];
      for (const companion of companions) consumed.add(companion.id);
      const canonical = selectEditionEntry(
        companions.map((companion) => ({
          row: companion,
          id: companion.id,
          slug: companion.slug,
          editionNumber: companion.edition_number,
          category: companion.category,
          workCount: countsById.get(companion.id)?.workCount ?? 0,
          createdAt: companion.created_at,
        })),
        row.edition_number,
      );
      const editionRow = canonical?.row ?? row;
      const reviewCount = companions.reduce(
        (total, event) => total + (countsById.get(event.id)?.reviewCount ?? 0),
        0,
      );
      if (!reviewCount && !companions.some((event) => countsById.get(event.id)?.hasHistory))
        continue;
      item = {
        eventSlug: editionRow.slug,
        eventTitle: editionRow.title,
        category: editionRow.category,
        editionNumber: editionRow.edition_number,
        displayCode: editionOnlyCode(row.edition_number),
        status: editionRow.status,
        workCount:
          companions.length === 1
            ? (countsById.get(row.id)?.workCount ?? 0)
            : (countsById.get(row.id)?.editionWorkCount ?? 0),
        reviewCount,
        href: `/reviews/${editionRow.slug}`,
      };
    } else if (
      row.category === "special_event" &&
      row.status === "archived" &&
      !activeSpecialRoots.has(row.parent_event_id ?? row.id) &&
      (archivedSpecialSeriesByRoot.get(row.parent_event_id ?? row.id)?.length ?? 0) > 1
    ) {
      const rootId = row.parent_event_id ?? row.id;
      if (consumed.has(`special:${rootId}`)) continue;
      consumed.add(`special:${rootId}`);
      const series = archivedSpecialSeriesByRoot.get(rootId) ?? [row];
      for (const member of series) consumed.add(member.id);
      const rootRow = series.find((m) => m.id === rootId) ?? series[0]!;
      const reviewCount = series.reduce(
        (total, event) => total + (countsById.get(event.id)?.reviewCount ?? 0),
        0,
      );
      if (!reviewCount && !series.some((event) => countsById.get(event.id)?.hasHistory)) continue;
      item = {
        eventSlug: rootRow.slug,
        eventTitle: rootRow.title,
        category: rootRow.category,
        editionNumber: rootRow.edition_number,
        displayCode: editionCode(rootRow),
        status: rootRow.status,
        workCount: series.reduce(
          (sum, event) => sum + (countsById.get(event.id)?.workCount ?? 0),
          0,
        ),
        reviewCount,
        href: `/reviews/${rootRow.slug}`,
      };
    } else {
      if (consumed.has(row.id)) continue;
      const counts = countsById.get(row.id);
      if (!counts) continue;
      // Archived sources stay out of the catalogue until they have a visible
      // review; current rounds stay linkable while the stage is still empty.
      if (
        !inProgress(row) &&
        row.status === "archived" &&
        counts.reviewCount === 0 &&
        !counts.hasHistory
      )
        continue;
      item = {
        eventSlug: row.slug,
        eventTitle: inProgress(row) ? row.title + "·" + row.round_code : row.title,
        ...(inProgress(row) ? { editionActive: true } : {}),
        category: row.category,
        editionNumber: row.edition_number,
        displayCode: editionCode(row),
        status: row.status,
        workCount: counts.workCount,
        reviewCount: counts.reviewCount,
        href: `/reviews/${row.slug}`,
      };
    }

    if (item.category === "powlshaw_main") mainEvents.push(item);
    else specialEvents.push(item);
  }
  return { mainEvents, specialEvents };
}

interface TrackRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly track_variant: TrackVariant;
  readonly is_tea_room: number;
}

interface ReviewJoinRow {
  readonly id: string;
  readonly event_id: string;
  readonly event_slug: string;
  readonly advancement_status: string | null;
  readonly version: number;
  readonly as_self: number;
  readonly self_account: string | null;
  readonly judge_id: string | null;
  readonly judge_display_name: string;
  readonly body_markdown: string;
  readonly body_html: string;
  readonly pass_vote: ReviewPassVote | null;
  readonly created_at: string;
  readonly track_id: string;
  readonly track_slug: string;
  readonly submission_id: string | null;
  readonly work_id: string | null;
  readonly work_slug: string | null;
  readonly work_title: string | null;
  readonly judge_author_id: string | null;
  readonly judge_author_slug: string | null;
  readonly judge_author_name: string | null;
  readonly judge_author_link_visibility: string | null;
  readonly judge_author_claimed_by_user_id: string | null;
}

export const ELIGIBLE_REVIEW_PREDICATE_SQL = `
  et.event_id = r.event_id
  AND (r.submission_id IS NULL OR (
    es.event_id = r.event_id
    AND es.track_id = r.track_id
    AND w.visibility = 'published'
  ))
`;

function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

const PAGE_SUBMISSIONS_SQL = `AND r.submission_id IN (
  SELECT id FROM event_submissions WHERE work_id IN (SELECT value FROM json_each(?))
)`;

async function loadReviewRows(
  client: LibsqlClient,
  eventIds: readonly string[],
  trackSlug: string,
  pageIds?: string,
): Promise<ReviewJoinRow[]> {
  const result = await client.execute({
    sql: `SELECT r.id, r.event_id, es.advancement_status, (SELECT slug FROM events WHERE id=r.event_id) AS event_slug, r.judge_id,r.version,r.as_self,
                 CASE WHEN r.as_self=1 THEN r.reviewer_user_id END AS self_account,
                 COALESCE(u.profile_nickname,r.judge_display_name) AS judge_display_name,
                 r.body_markdown, r.body_html, r.pass_vote, r.created_at,
                 r.track_id, et.slug AS track_slug, r.submission_id,
                 w.id AS work_id, w.slug AS work_slug, w.title AS work_title,
                 ej.author_id AS judge_author_id,
                 a.slug AS judge_author_slug, a.display_name AS judge_author_name,
                 a.link_visibility AS judge_author_link_visibility,
                 a.claimed_by_user_id AS judge_author_claimed_by_user_id
            FROM reviews r
            LEFT JOIN users u ON r.as_self=1 AND u.id=r.reviewer_user_id AND u.is_active=1 AND u.status='active'
            JOIN event_tracks et ON et.id = r.track_id
            LEFT JOIN event_submissions es ON es.id = r.submission_id
            LEFT JOIN works w ON w.id = es.work_id
            LEFT JOIN event_judges ej ON ej.id = r.judge_id AND ej.event_id = r.event_id
            LEFT JOIN authors a ON a.id = ej.author_id
           WHERE r.event_id IN (${sqlPlaceholders(eventIds.length)}) AND r.deleted_at IS NULL
             AND ${ELIGIBLE_REVIEW_PREDICATE_SQL} AND et.slug=?
             ${pageIds ? PAGE_SUBMISSIONS_SQL : ""}
           ORDER BY et.sort_order ASC, r.created_at ASC, r.id ASC`,
    args: [...eventIds, trackSlug, ...(pageIds ? [pageIds] : [])],
  });
  return result.rows as unknown as ReviewJoinRow[];
}

interface CitationRow {
  readonly id: string;
  readonly from_review_id: string;
  readonly to_review_id: string | null;
  readonly quoted_excerpt: string;
  readonly quote_prefix: string;
  readonly quote_suffix: string;
  readonly target_paragraph_index: number;
  readonly from_judge_display_name: string;
  readonly from_work_slug: string | null;
  readonly target_judge: string | null;
  readonly target_slug: string | null;
  readonly target_title: string | null;
  readonly from_work_title: string | null;
}

async function loadCitationRows(
  client: LibsqlClient,
  eventIds: readonly string[],
  trackSlug: string,
): Promise<CitationRow[]> {
  const result = await client.execute({
    sql: `SELECT c.id, c.from_review_id, c.to_review_id, c.quoted_excerpt,
                 c.quote_prefix, c.quote_suffix, c.target_paragraph_index,
                 COALESCE(u.profile_nickname,r.judge_display_name) AS from_judge_display_name,
                 w.slug AS from_work_slug, w.title AS from_work_title,
                 tw.slug AS target_slug, tw.title AS target_title,
                 COALESCE(tu.profile_nickname,tr.judge_display_name) AS target_judge
            FROM review_citations c
            JOIN reviews r ON r.id = c.from_review_id
            LEFT JOIN users u ON r.as_self=1 AND u.id=r.reviewer_user_id AND u.is_active=1 AND u.status='active'
            JOIN event_tracks et ON et.id = r.track_id
            LEFT JOIN event_submissions es ON es.id = r.submission_id
            LEFT JOIN works w ON w.id = es.work_id
            LEFT JOIN reviews tr ON tr.id = c.to_review_id
            LEFT JOIN users tu ON tr.as_self=1 AND tu.id=tr.reviewer_user_id AND tu.is_active=1 AND tu.status='active'
            LEFT JOIN event_tracks tet ON tet.id = tr.track_id
            LEFT JOIN event_submissions tes ON tes.id = tr.submission_id
            LEFT JOIN works tw ON tw.id = tes.work_id
           WHERE r.event_id IN (${sqlPlaceholders(eventIds.length)}) AND r.deleted_at IS NULL
             AND ${ELIGIBLE_REVIEW_PREDICATE_SQL} AND (et.slug=? OR tet.slug=?)
             AND (c.to_review_id IS NULL OR (
               tr.id IS NOT NULL AND tr.event_id = r.event_id AND tr.deleted_at IS NULL
               AND tet.event_id = tr.event_id
               AND (tr.submission_id IS NULL OR (
                 tes.event_id = tr.event_id AND tes.track_id = tr.track_id
                 AND tw.visibility = 'published'
               ))
             ))`,
    args: [...eventIds, trackSlug, trackSlug],
  });
  return result.rows as unknown as CitationRow[];
}

interface PostscriptRow {
  readonly id: string;
  readonly review_id: string;
  readonly parent_postscript_id: string | null;
  readonly display_alias: string;
  readonly is_work_author: number;
  readonly content_text: string;
  readonly created_at: string;
}

async function loadPostscriptRows(
  client: LibsqlClient,
  eventIds: readonly string[],
  trackSlug: string,
  pageIds?: string,
): Promise<PostscriptRow[]> {
  const result = await client.execute({
    sql: `SELECT p.id, p.review_id, p.parent_postscript_id,
                 p.display_alias, p.is_work_author, p.content_text, p.created_at
            FROM review_postscripts p
            JOIN reviews r ON r.id = p.review_id
            JOIN event_tracks et ON et.id = r.track_id
            LEFT JOIN event_submissions es ON es.id = r.submission_id
            LEFT JOIN works w ON w.id = es.work_id
           WHERE r.event_id IN (${sqlPlaceholders(eventIds.length)}) AND r.deleted_at IS NULL
             AND ${ELIGIBLE_REVIEW_PREDICATE_SQL} AND et.slug=?
             ${pageIds ? PAGE_SUBMISSIONS_SQL : ""}
           ORDER BY p.created_at ASC, p.id ASC`,
    args: [...eventIds, trackSlug, ...(pageIds ? [pageIds] : [])],
  });
  return result.rows as unknown as PostscriptRow[];
}

interface SecondRow {
  readonly review_id: string;
  readonly judge_id: string;
  readonly alias: string | null;
}

async function loadSecondRows(
  client: LibsqlClient,
  eventIds: readonly string[],
  trackSlug: string,
  pageIds?: string,
): Promise<SecondRow[]> {
  const result = await client.execute({
    sql: `SELECT rs.review_id, rs.judge_id, ej.judge_persona_alias AS alias
            FROM review_seconds rs
            JOIN reviews r ON r.id = rs.review_id
            JOIN event_tracks et ON et.id=r.track_id AND et.event_id=r.event_id LEFT JOIN event_judges ej ON ej.id = rs.judge_id
           WHERE r.event_id IN (${sqlPlaceholders(eventIds.length)}) AND r.deleted_at IS NULL AND et.slug=?
             ${pageIds ? PAGE_SUBMISSIONS_SQL : ""}
           ORDER BY rs.created_at ASC`,
    args: [...eventIds, trackSlug, ...(pageIds ? [pageIds] : [])],
  });
  return result.rows as unknown as SecondRow[];
}

function excerptFor(bodyMarkdown: string): string {
  return extractReviewExcerpt(extractVisibleText(bodyMarkdown, "count"));
}

function cellFor(row: ReviewJoinRow, excerpt: string): ReviewMatrixCellDto {
  return {
    reviewRef: row.id,
    passVote: row.pass_vote,
    excerpt85: excerpt,
  };
}

export interface ReviewEventViewOptions {
  readonly page?: { offset: number; limit: number; target?: string | undefined };
  readonly eventSlug: string;
  readonly actorId?: string;
  readonly trackSlug?: string;
  readonly now?: Date;
  /** Explicit "手动展开查看" override for the pre-deadline anti-conformity fold. */
  readonly revealFolded?: boolean;
}

interface ViewerContext {
  readonly canWriteReview: boolean;
  readonly submittedWorkSlugs: readonly string[];
  readonly mySelfWorkSlugs: readonly string[];
  readonly mySecondedReviewRefs: readonly string[];
  readonly myEditableReviewRefs: readonly string[];
  readonly myAuthoredReviewRefs: readonly string[];
}

async function loadViewerContext(
  client: LibsqlClient,
  eventIds: readonly string[],
  reviewOpen: boolean,
  actorId: string | undefined,
): Promise<ViewerContext | null> {
  if (actorId === undefined) return null;
  const user = await client.execute({
    sql: "SELECT 1 FROM users WHERE id = ? AND status = 'active' AND is_active = 1 LIMIT 1",
    args: [actorId],
  });
  if (user.rows.length === 0) return null;
  const [submitted, seconded, staff] = await Promise.all([
    client.execute({
      sql: `SELECT DISTINCT w.slug FROM event_submissions es
            JOIN works w ON w.id = es.work_id
            JOIN work_authors wa ON wa.work_id = w.id
            JOIN authors a ON a.id = wa.author_id
           WHERE es.event_id IN (${sqlPlaceholders(eventIds.length)})
             AND a.claimed_by_user_id = ?`,
      args: [...eventIds, actorId],
    }),
    client.execute({
      sql: `SELECT rs.review_id FROM review_seconds rs
            JOIN reviews r ON r.id = rs.review_id
            JOIN event_judges ej ON ej.id = rs.judge_id
           WHERE r.event_id IN (${sqlPlaceholders(eventIds.length)}) AND ej.user_id = ?`,
      args: [...eventIds, actorId],
    }),
    canPlanEvents(client, actorId),
  ]);
  const [editable, authored] = await Promise.all([
    client.execute({
      sql: `SELECT id FROM reviews
             WHERE event_id IN (${sqlPlaceholders(eventIds.length)})
               AND (submission_id IS NULL OR EXISTS (SELECT 1 FROM event_submissions es WHERE es.id=reviews.submission_id AND es.advancement_status <> 'withdrawn'))
               AND (?=1 OR (reviewer_user_id = ? AND ?=1)) AND deleted_at IS NULL`,
      args: [...eventIds, staff ? 1 : 0, actorId, reviewOpen ? 1 : 0],
    }),
    client.execute({
      sql: `SELECT id FROM reviews
             WHERE event_id IN (${sqlPlaceholders(eventIds.length)})
               AND reviewer_user_id = ?
               AND deleted_at IS NULL`,
      args: [...eventIds, actorId],
    }),
  ]);
  const slugs = submitted.rows.map((row) => s(row["slug"]));
  return {
    canWriteReview: reviewOpen,
    submittedWorkSlugs: slugs,
    mySelfWorkSlugs: slugs,
    mySecondedReviewRefs: seconded.rows.map((row) => s(row["review_id"])),
    myEditableReviewRefs: editable.rows.map((row) => s(row["id"])),
    myAuthoredReviewRefs: authored.rows.map((row) => s(row["id"])),
  };
}

function emptyView(event: EventDto): ReviewEventViewDto {
  return {
    event,
    enablePassTicket: false,
    isBeforeReviewDeadline: false,
    tracks: [],
    activeTrackSlug: "",
    reviewerTrails: [],
    matrixRows: [],
    workGroups: [],
    teaRoomReviews: [],
    nextCursor: null,
    viewerState: null,
  };
}

/**
 * Per-event review view (`06 §3`). Both desktop matrix and mobile silk canvas
 * consume the same DTO; the server folds free-alias bodies before the review
 * deadline for a viewer who has not submitted that work.
 */
export async function getReviewEventView(
  client: LibsqlClient,
  options: ReviewEventViewOptions,
): Promise<(ReviewEventViewDto & { totalWorksInTrack?: number }) | null> {
  const eventRow = await loadReviewEvent(client, options.eventSlug);
  if (eventRow === null) return null;
  if (eventRow.taken_down_at != null) return null;
  const event = toEventDto(eventRow as never);
  const [namedRound, scopedEventIds] = await Promise.all([
    currentNamedRound(client, eventRow),
    loadEditionEventIds(client, eventRow),
  ]);
  if (namedRound) {
    const trimmedRound = eventRow.round_code?.trim() ?? "";
    event.title =
      trimmedRound && !eventRow.title.includes(trimmedRound)
        ? `${eventRow.title}·${trimmedRound}`
        : eventRow.title;
  }
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const isBeforeReviewDeadline =
    eventRow.review_deadline_at !== null && nowIso < eventRow.review_deadline_at;
  // The edition envelope is resolved by the shared closure helper: only the main
  // round and its companions (friendship / 外场) belong to the volume, never the
  // winter, summer or crisis rounds that happen to share `edition_number`.

  const tracksResult = await client.execute({
    sql: `SELECT * FROM event_tracks
           WHERE event_id IN (${sqlPlaceholders(scopedEventIds.length)})
           ORDER BY sort_order ASC, slug ASC`,
    args: scopedEventIds,
  });
  const tracksBySlug = new Map<string, TrackRow>();
  for (const track of tracksResult.rows as unknown as TrackRow[]) {
    if (!tracksBySlug.has(track.slug)) tracksBySlug.set(track.slug, track);
  }
  const tracks = [...tracksBySlug.values()];
  if (tracks.length === 0) return emptyView(event);

  const lifecycle = readEventLifecycle(eventRow as never);
  const [viewer, counts, workRows] = await Promise.all([
    loadViewerContext(client, scopedEventIds, lifecycle.reviewOpen, options.actorId),
    client.execute({
      sql: `SELECT et.slug, SUM(r.submission_id IS NULL) AS free_count,
                   SUM(r.submission_id IS NOT NULL AND es.advancement_status <> 'withdrawn') AS work_count
              FROM reviews r
              JOIN event_tracks et ON et.id = r.track_id
              LEFT JOIN event_submissions es ON es.id = r.submission_id
              LEFT JOIN works w ON w.id = es.work_id
             WHERE r.event_id IN (${sqlPlaceholders(scopedEventIds.length)}) AND r.deleted_at IS NULL
               AND ${ELIGIBLE_REVIEW_PREDICATE_SQL}
             GROUP BY et.slug`,
      args: scopedEventIds,
    }),
    client.execute({
      sql: `WITH dedup AS (
            SELECT w.id,w.slug,w.title,w.visibility,w.initial_published_at, es.advancement_status, es.track_id, et.slug AS track_slug,
                   ROW_NUMBER() OVER (
                     PARTITION BY w.id, et.slug
                     ORDER BY es.advancement_status='withdrawn',et.sort_order ASC, et.slug ASC, es.sort_order ASC
                   ) AS dedup_rank
              FROM event_submissions es
              JOIN works w ON w.id = es.work_id
              JOIN event_tracks et ON et.id = es.track_id AND et.event_id = es.event_id
             WHERE es.event_id IN (${sqlPlaceholders(scopedEventIds.length)})
               AND w.visibility = 'published'
          )
          SELECT * FROM dedup
           WHERE dedup_rank = 1
           ORDER BY COALESCE(initial_published_at, '') ASC, id ASC`,
      args: scopedEventIds,
    }),
  ]);
  // The edition envelope spans several events whose sibling rows carry different
  // `track_id` values for the same logical track.
  const workCountByTrack = new Map<string, number>();
  const historyTracks = new Set<string>();
  for (const raw of workRows.rows) {
    const work = raw as unknown as WorkRow & { track_id: string; track_slug: string };
    if (raw["advancement_status"] === "withdrawn") {
      historyTracks.add(work.track_slug);
      continue;
    }
    workCountByTrack.set(work.track_slug, (workCountByTrack.get(work.track_slug) ?? 0) + 1);
  }
  const freeReviewCountByTrack = new Map(
    counts.rows.map((row) => [s(row["slug"]), Number(row["free_count"])]),
  );
  const trackCounts = new Map(
    counts.rows.map((row) => [s(row["slug"]), Number(row["work_count"])]),
  );

  // The bare event URL must open a track that actually has something to read.
  // Historical editions carry theme root tracks (`奇幻组`/`科幻组`) sorted before
  // their round tracks and holding no submissions, so "first non-tea-room"
  // landed on an empty page. A track with no visible work and no submission-less
  // review is not offered at all; an explicit `?track=` pointing at one falls
  // back to the default instead of presenting an empty tab.
  const trackHasContent = (track: TrackRow): boolean =>
    historyTracks.has(track.slug) ||
    (workCountByTrack.get(track.slug) ?? 0) > 0 ||
    (freeReviewCountByTrack.get(track.slug) ?? 0) > 0;
  const requestedTrack =
    options.trackSlug === undefined
      ? undefined
      : tracks.find((track) => track.slug === options.trackSlug);
  const defaultTrack =
    tracks.find((track) => (workCountByTrack.get(track.slug) ?? 0) > 0) ??
    tracks.find((track) => (freeReviewCountByTrack.get(track.slug) ?? 0) > 0) ??
    tracks.find((track) => historyTracks.has(track.slug)) ??
    tracks.find((track) => track.is_tea_room !== 1) ??
    tracks[0]!;
  const activeTrack =
    requestedTrack !== undefined && trackHasContent(requestedTrack) ? requestedTrack : defaultTrack;
  // Keep the active track in the DTO even when the whole event is empty, so the
  // reader always has a valid `activeTrackSlug` to fall back to.
  const visibleTracks = tracks.filter(
    (track) => trackHasContent(track) || track.slug === activeTrack.slug,
  );
  // Keep global numbering and same-slug round deduplication before fetching bodies.
  const trackWorks = workRows.rows.filter((row) => row["track_slug"] === activeTrack.slug);
  const page = options.page;
  const selected = trackWorks
    .map((row, index) => ({ row, index }))
    .filter(
      ({ row, index }) =>
        !page ||
        (index >= page.offset && index < page.offset + page.limit) ||
        row["slug"] === page.target,
    );
  const ids = selected.map(({ row }) => s(row["id"]));
  const pageIds = page ? JSON.stringify(ids) : undefined;
  const [reviews, citations, postscripts, seconds, credits] = await Promise.all([
    loadReviewRows(client, scopedEventIds, activeTrack.slug, pageIds),
    loadCitationRows(client, scopedEventIds, activeTrack.slug),
    loadPostscriptRows(client, scopedEventIds, activeTrack.slug, pageIds),
    loadSecondRows(client, scopedEventIds, activeTrack.slug, pageIds),
    loadWorkCreditsByWorkIds(client, ids),
  ]);
  const judgeBadges = await loadPublicBadgesForRows(
    client,
    reviews.map((row) => ({
      key: row.id,
      userId: row.self_account,
      authorId: row.as_self === 1 ? null : row.judge_author_id,
    })),
  );
  const citationBySource = new Map<string, CitationRow[]>();
  const citationByTarget = new Map<string, CitationRow[]>();
  for (const citation of citations) {
    const source = citationBySource.get(citation.from_review_id) ?? [];
    source.push(citation);
    citationBySource.set(citation.from_review_id, source);
    if (citation.to_review_id !== null) {
      const target = citationByTarget.get(citation.to_review_id) ?? [];
      target.push(citation);
      citationByTarget.set(citation.to_review_id, target);
    }
  }
  const postscriptByReview = new Map<string, PostscriptRow[]>();
  for (const postscript of postscripts) {
    const list = postscriptByReview.get(postscript.review_id) ?? [];
    list.push(postscript);
    postscriptByReview.set(postscript.review_id, list);
  }
  const secondByReview = new Map<string, SecondRow[]>();
  for (const second of seconds) {
    const list = secondByReview.get(second.review_id) ?? [];
    list.push(second);
    secondByReview.set(second.review_id, list);
  }

  const reviewsByTrackWork = new Map<string, ReviewJoinRow[]>();
  const teaRoomReviews: ReviewEntryViewDto[] = [];
  const reviewerTrailMap = new Map<
    string,
    { judgeDisplayName: string; authorLink: PublicAuthorLinkDto | null; reviewCount: number }
  >();

  for (const row of reviews) {
    if (row.submission_id === null) {
      if (row.track_slug !== activeTrack.slug) continue;
      const entry = buildEntry(
        row,
        citationBySource.get(row.id) ?? [],
        citationByTarget.get(row.id) ?? [],
        postscriptByReview.get(row.id) ?? [],
        secondByReview.get(row.id) ?? [],
        viewer,
        judgeBadges,
      );
      if (entry !== null) teaRoomReviews.push(entry);
      continue;
    }

    if (row.track_slug !== activeTrack.slug) continue;
    // Same-slug companion rounds share one track. Keep all their visible reviews.
    if (row.work_id === null) continue;
    const list = reviewsByTrackWork.get(row.work_id) ?? [];
    list.push(row);
    reviewsByTrackWork.set(row.work_id, list);

    const trail = trailKeyFor(row, activeTrack.slug);
    if (!reviewerTrailMap.has(trail)) {
      const link =
        row.judge_author_id !== null &&
        row.judge_author_slug !== null &&
        row.judge_author_name !== null &&
        row.judge_author_claimed_by_user_id !== null
          ? toPublicAuthorLinkDto({
              id: row.judge_author_id,
              slug: row.judge_author_slug,
              display_name: row.judge_author_name,
            } as never)
          : null;
      reviewerTrailMap.set(trail, {
        judgeDisplayName: row.judge_display_name,
        authorLink: link,
        reviewCount: 0,
      });
    }
    const meta = reviewerTrailMap.get(trail)!;
    reviewerTrailMap.set(trail, { ...meta, reviewCount: meta.reviewCount + 1 });
  }

  const matrixRows: ReviewMatrixRowDto[] = [];
  const workGroups: ReviewWorkGroupDto[] = [];
  for (const { row: raw, index } of selected) {
    const work = raw as unknown as WorkRow;
    const workCredits = credits.get(work.id) ?? [];
    const bylines = toPublicWorkBylinesDto(work, workCredits) ?? {
      kind: "signed" as const,
      authors: [],
    };

    const workReviewRows = reviewsByTrackWork.get(work.id) ?? [];
    const cells: Record<string, ReviewMatrixCellDto> = {};
    for (const reviewRow of workReviewRows) {
      const trail = trailKeyFor(reviewRow, activeTrack.slug);
      cells[trail] ??= cellFor(reviewRow, excerptFor(reviewRow.body_markdown));
    }
    const voteSummary = { passCount: 0, failCount: 0, abstainCount: 0 };
    for (const cell of Object.values(cells)) {
      if (cell.passVote === "pass") voteSummary.passCount += 1;
      else if (cell.passVote === "fail") voteSummary.failCount += 1;
      else if (cell.passVote === "abstain") voteSummary.abstainCount += 1;
    }
    matrixRows.push({
      rowKey: `work:${work.slug}`,
      entry: {
        kind: "work",
        indexLabel: String(index + 1),
        workSlug: work.slug,
        ...(raw["advancement_status"] === "withdrawn" ? { withdrawn: true } : {}),
        trackVariant: activeTrack.track_variant,
        title: work.title,
        byline: bylines,
      },
      cellsByReviewerKey: cells,
      voteSummary,
    });

    const hotByParagraph = new Map<number, ReviewHotCitedParagraphDto>();
    const entries: ReviewEntryViewDto[] = [];
    for (const reviewRow of workReviewRows) {
      const incoming = citationByTarget.get(reviewRow.id) ?? [];
      for (const citation of incoming) {
        const paragraphIndex = citation.target_paragraph_index;
        const current = hotByParagraph.get(paragraphIndex);
        hotByParagraph.set(paragraphIndex, {
          paragraphIndex,
          citationCount: (current?.citationCount ?? 0) + 1,
          sampleExcerpt: current?.sampleExcerpt ?? citation.quoted_excerpt,
        });
      }
      const entry = buildEntry(
        reviewRow,
        citationBySource.get(reviewRow.id) ?? [],
        citationByTarget.get(reviewRow.id) ?? [],
        postscriptByReview.get(reviewRow.id) ?? [],
        secondByReview.get(reviewRow.id) ?? [],
        viewer,
        judgeBadges,
      );
      if (entry !== null) entries.push(entry);
    }
    workGroups.push({
      groupKey: `work:${work.slug}`,
      work: {
        kind: "work",
        indexLabel: String(index + 1),
        workSlug: work.slug,
        ...(raw["advancement_status"] === "withdrawn" ? { withdrawn: true } : {}),
        trackVariant: activeTrack.track_variant,
        title: work.title,
        byline: bylines,
        reviewCount: workReviewRows.length,
      },
      hotCitedParagraphs: [...hotByParagraph.values()].sort(
        (a, b) => b.citationCount - a.citationCount,
      ),
      reviews: entries,
    });
  }

  const trackDtos = visibleTracks.map((track) => {
    return {
      slug: track.slug,
      name: track.name,
      variant: track.track_variant,
      isTeaRoom: track.is_tea_room === 1,
      workCount: workCountByTrack.get(track.slug) ?? 0,
      reviewCount: trackCounts.get(track.slug) ?? 0,
    };
  });

  const viewerState =
    viewer === null
      ? null
      : {
          canWriteReview: viewer.canWriteReview,
          submittedWorkSlugs: viewer.submittedWorkSlugs,
          mySelfWorkSlugs: viewer.mySelfWorkSlugs,
          mySecondedReviewRefs: viewer.mySecondedReviewRefs,
          myEditableReviewRefs: viewer.myEditableReviewRefs,
          myAuthoredReviewRefs: viewer.myAuthoredReviewRefs,
        };

  return {
    event,
    enablePassTicket: eventRow.enable_pass_ticket === 1,
    isBeforeReviewDeadline,
    tracks: trackDtos,
    activeTrackSlug: activeTrack.slug,
    reviewerTrails: [...reviewerTrailMap.entries()].map(([reviewerTrailKey, meta]) => ({
      reviewerTrailKey,
      judgeDisplayName: meta.judgeDisplayName,
      authorLink: meta.authorLink,
      reviewCount: meta.reviewCount,
    })),
    matrixRows,
    workGroups,
    ...(page ? { totalWorksInTrack: trackWorks.length } : {}),
    teaRoomReviews,
    // The full reader batches locally. Continuation loaders use the absolute work offset.
    nextCursor: null,
    viewerState,
  };
}

function trailKeyFor(row: ReviewJoinRow, trackSlug: string): string {
  // A bound judge is stable per event; a free alias is per review so two pen
  // names owned by the same account can never be linked publicly.
  if (row.self_account) return opaqueTrail(trackSlug + ":public:" + row.self_account);
  return row.judge_id === null ? `review:${row.id}` : opaqueTrail(`${trackSlug}:${row.judge_id}`);
}

function buildEntry(
  row: ReviewJoinRow,
  outgoing: readonly CitationRow[],
  incoming: readonly CitationRow[],
  postscripts: readonly PostscriptRow[],
  seconds: readonly SecondRow[] = [],
  viewer?: ViewerContext | null,
  badges?: ReadonlyMap<string, PublicAccountBadge>,
): ReviewEntryViewDto | null {
  const plain = extractVisibleText(row.body_markdown, "count");
  const outgoingDtos: {
    citationRef: string;
    targetReviewRef: string | null;
    targetJudgeDisplayName: string | null;
    targetWorkSlug: string | null;
    targetWorkTitle: string | null;
    citation: ReviewCitationDto;
  }[] = outgoing.map((citation) => ({
    citationRef: citation.id,
    targetReviewRef: citation.to_review_id,
    targetJudgeDisplayName: citation.target_judge,
    targetWorkSlug: citation.target_slug,
    targetWorkTitle: citation.target_title,
    citation: {
      kind: "quote",
      quotedExcerpt: citation.quoted_excerpt,
      quotePrefix: citation.quote_prefix,
      quoteSuffix: citation.quote_suffix,
      targetParagraphIndex: citation.target_paragraph_index,
    },
  }));
  const incomingDtos = incoming.map((citation) => ({
    citationRef: citation.id,
    fromReviewRef: citation.from_review_id,
    fromJudgeDisplayName: citation.from_judge_display_name,
    fromWorkSlug: citation.from_work_slug,
    fromWorkTitle: citation.from_work_title,
    quotedExcerpt: citation.quoted_excerpt,
    quotePrefix: citation.quote_prefix,
    quoteSuffix: citation.quote_suffix,
    targetParagraphIndex: citation.target_paragraph_index,
  }));
  const postscriptAliasById = new Map(postscripts.map((p) => [p.id, p.display_alias]));
  const postscriptDtos: {
    postscriptRef: string;
    parentPostscriptRef: string | null;
    replyToDisplayAlias: string | null;
    postscript: ReviewPostscriptDto;
    createdDateLabel: string;
  }[] = postscripts.map((postscript) => {
    const parentRef = postscript.parent_postscript_id ?? null;
    return {
      postscriptRef: postscript.id,
      parentPostscriptRef: parentRef,
      replyToDisplayAlias: parentRef ? (postscriptAliasById.get(parentRef) ?? null) : null,
      postscript: {
        displayAlias: postscript.display_alias,
        isWorkAuthor: postscript.is_work_author === 1,
        contentText: postscript.content_text,
      },
      createdDateLabel: postscript.created_at.slice(0, 10),
    };
  });
  const secondDtos: ReviewSecondDto[] = seconds.map((second) => ({
    judgeDisplayName: second.alias === null || second.alias === "" ? "匿名附议者" : second.alias,
  }));
  const publicProfile = badges?.get(row.id) ?? null;
  return {
    reviewRef: row.id,
    ...(row.as_self === 1 ? { asSelf: true } : {}),
    ...(viewer?.myEditableReviewRefs.includes(row.id)
      ? {
          editSource: {
            eventSlug: row.event_slug,
            version: row.version,
            markdown: row.body_markdown,
          },
        }
      : {}),
    reviewerTrailKey: trailKeyFor(row, row.track_slug),
    judgeDisplayName: row.judge_display_name,
    isBoundJudge: row.judge_id !== null,
    judgeAuthorLink: publicProfile
      ? { slug: publicProfile.slug, displayName: row.judge_display_name }
      : row.judge_author_slug === null || row.judge_author_claimed_by_user_id === null
        ? null
        : { slug: row.judge_author_slug, displayName: row.judge_author_name ?? "" },
    publishedDateLabel: row.created_at.slice(0, 10),
    bodyHtml: row.body_html,
    excerpt60To85: excerptFor(row.body_markdown),
    netWordCount: countNetWords(row.body_markdown),
    canVerticalShort: Array.from(plain.replace(/\s+/g, " ").trim()).length <= 36,
    passVote: row.pass_vote,
    isEditableByViewer: viewer?.myEditableReviewRefs.includes(row.id) === true,
    outgoingCitations: outgoingDtos,
    incomingCitations: incomingDtos,
    seconds: secondDtos,
    postscripts: postscriptDtos,
    archivedRemovedReviews: [],
    ...(publicProfile === null ? {} : { publicProfile }),
  };
}
