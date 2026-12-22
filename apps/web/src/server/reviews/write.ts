/**
 * P4 — 06 §2/§3/§4/§5: free-signature review writes.
 *
 * `reviews.reviewer_user_id` is the silent anti-abuse key: it is written here
 * for own-edit/delete, rate limits and one-vote-per-submission enforcement, and
 * it is never selected into a DTO, HTML page, workbook or sovereign archive.
 * A free alias writes `judge_id = NULL`; only an explicit profile binding
 * creates an `event_judges` row.
 */
import {
  cacheTag,
  countNetWords,
  extractReviewExcerpt,
  type CacheTag,
  type CreateReviewPostscriptInput,
  type ToggleReviewSecondInput,
  type UpsertReviewInput,
} from "@powlshaw/contracts";

import { extractVisibleText } from "./queries.ts";
import { canPlanEvents } from "../auth/management.ts";
import { enforceNamedAction } from "../auth/rate-limit.ts";
import { withWriteTransaction } from "../auth/identity.ts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import { renderReviewBodyHtml } from "../../lib/server/review-body-html.ts";
import type { LibsqlClient } from "../db/index.ts";
import { eventAllowsReview, isEventTakenDown } from "../events/lifecycle.ts";
import { rebuildReviewSearchDocument } from "../search/documents.ts";

export type ReviewWriteErrorCode =
  | "invalid_input"
  | "invalid_parent"
  | "forbidden"
  | "not_found"
  | "version_conflict"
  | "event_closed"
  | "review_exists"
  | "vote_already_cast"
  | "self_vote"
  | "author_not_claimed"
  | "postscript_exists"
  | "not_work_review"
  | "rate_limited";

export interface ReviewWriteFailure {
  readonly ok: false;
  readonly code: ReviewWriteErrorCode;
  readonly status: number;
  readonly currentVersion?: number;
  readonly reason?: string;
  readonly retryAfterSeconds?: number;
}

export function reviewWriteFailure(
  code: ReviewWriteErrorCode,
  status: number,
  extra: { currentVersion?: number; reason?: string; retryAfterSeconds?: number } = {},
): ReviewWriteFailure {
  return { ok: false, code, status, ...extra };
}

/**
 * 06 §6 — every review write consumes a named `action_rate_limits` bucket
 * outside the transaction, before any idempotent write. Callers surface the
 * failure as `429` plus `Retry-After: retryAfterSeconds`.
 */
async function reviewRateLimit(
  client: LibsqlClient,
  actionType: "review_write" | "review_second" | "postscript_create",
  actorId: string,
  now: Date,
): Promise<ReviewWriteFailure | null> {
  const decision = await enforceNamedAction(client, actionType, actorId, now);
  if (decision.allowed) return null;
  return reviewWriteFailure("rate_limited", 429, {
    reason: "rate_limited",
    retryAfterSeconds: decision.retryAfterSeconds,
  });
}

function n(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function s(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

export { renderReviewBodyHtml } from "../../lib/server/review-body-html.ts";

interface ReviewActorRow {
  readonly id: string;
  readonly nickname: string;
  readonly role: "member" | "curator" | "admin";
  readonly status: string;
  readonly is_active: number;
}

async function loadActor(
  tx: Pick<LibsqlClient, "execute">,
  actorId: string,
): Promise<ReviewActorRow | null> {
  const result = await tx.execute({
    sql: "SELECT id, role, profile_nickname,status, is_active FROM users WHERE id = ? LIMIT 1",
    args: [actorId],
  });
  const row = result.rows[0];
  if (!row || s(row["status"]) !== "active" || n(row["is_active"]) !== 1) return null;
  return {
    id: s(row["id"]),
    nickname: s(row["profile_nickname"]),
    role: s(row["role"]) as ReviewActorRow["role"],
    status: s(row["status"]),
    is_active: n(row["is_active"]),
  };
}

interface EventRef {
  readonly id: string;
  readonly slug: string;
  readonly status: string;
  readonly intake_open: number | null;
  readonly enable_pass_ticket: number;
  readonly review_open: number | null;
  readonly taken_down_at: string | null;
}

async function loadEvent(
  tx: Pick<LibsqlClient, "execute">,
  slug: string,
): Promise<EventRef | null> {
  const result = await tx.execute({
    sql: `SELECT id, slug, status, intake_open, review_open,enable_pass_ticket, taken_down_at
            FROM events WHERE slug = ? LIMIT 1`,
    args: [slug],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: s(row["id"]),
    slug: s(row["slug"]),
    status: s(row["status"]),
    intake_open: row["intake_open"] === null ? null : Number(row["intake_open"]),
    enable_pass_ticket: Number(row["enable_pass_ticket"]),
    review_open: row["review_open"] === null ? null : Number(row["review_open"]),
    taken_down_at: typeof row["taken_down_at"] === "string" ? row["taken_down_at"] : null,
  };
}

interface TrackRef {
  readonly id: string;
  readonly slug: string;
  readonly isTeaRoom: boolean;
}

async function loadTrack(
  tx: Pick<LibsqlClient, "execute">,
  eventId: string,
  slug: string,
): Promise<TrackRef | null> {
  const result = await tx.execute({
    sql: `SELECT id, slug, is_tea_room FROM event_tracks
           WHERE event_id = ? AND slug = ? LIMIT 1`,
    args: [eventId, slug],
  });
  const row = result.rows[0];
  if (!row) return null;
  return { id: s(row["id"]), slug: s(row["slug"]), isTeaRoom: n(row["is_tea_room"]) === 1 };
}

interface SubmissionRef {
  readonly id: string;
  readonly workId: string;
  readonly workSlug: string;
  readonly trackId: string;
  readonly isSelf: boolean;
}

async function loadSubmissionForWork(
  tx: Pick<LibsqlClient, "execute">,
  eventId: string,
  workSlug: string,
  actorId: string,
): Promise<SubmissionRef | null> {
  const result = await tx.execute({
    sql: `SELECT es.id, es.track_id, w.id AS work_id, w.slug AS work_slug,
                 CASE WHEN EXISTS (
                   SELECT 1 FROM work_authors wa
                    JOIN authors a ON a.id = wa.author_id
                   WHERE wa.work_id = w.id AND a.claimed_by_user_id = ?
                 ) THEN 1 ELSE 0 END AS is_self
            FROM event_submissions es
            JOIN works w ON w.id = es.work_id
           WHERE es.event_id = ? AND w.slug = ? AND es.advancement_status <> 'withdrawn'
             AND w.visibility IN ('published', 'members_only')
           LIMIT 1`,
    args: [actorId, eventId, workSlug],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: s(row["id"]),
    workId: s(row["work_id"]),
    workSlug: s(row["work_slug"]),
    trackId: s(row["track_id"]),
    isSelf: n(row["is_self"]) === 1,
  };
}

async function loadBoundJudgeId(
  tx: Pick<LibsqlClient, "execute">,
  eventId: string,
  actorId: string,
): Promise<string> {
  const existing = await tx.execute({
    sql: "SELECT id FROM event_judges WHERE event_id = ? AND user_id = ? LIMIT 1",
    args: [eventId, actorId],
  });
  const id = existing.rows[0]?.["id"];
  if (typeof id === "string") return id;
  const { randomUUID } = await import("node:crypto");
  const judgeId = randomUUID();
  await tx.execute({
    sql: `INSERT INTO event_judges
            (id, event_id, user_id, author_id, judge_persona_alias, sort_order, created_at)
          VALUES (?, ?, ?, ?, ?, 0, ?)`,
    args: [judgeId, eventId, actorId, null, "", new Date().toISOString()],
  });
  return judgeId;
}

interface ExistingReviewRow {
  readonly id: string;
  readonly event_id: string;
  readonly version: number;
  readonly submission_id: string | null;
  readonly judge_id: string | null;
  readonly judge_display_name: string;
  readonly reviewer_user_id: string | null;
  readonly pass_vote: string | null;
  readonly deleted_at: string | null;
  readonly track_id: string;
}

async function loadReviewById(
  tx: Pick<LibsqlClient, "execute">,
  reviewId: string,
): Promise<ExistingReviewRow | null> {
  const result = await tx.execute({
    sql: `SELECT id, event_id, version, submission_id, judge_id, judge_display_name, reviewer_user_id,
                 pass_vote, deleted_at, track_id
            FROM reviews WHERE id = ?
              AND EXISTS (SELECT 1 FROM events WHERE id=reviews.event_id AND taken_down_at IS NULL)
              AND (submission_id IS NULL OR EXISTS (
                SELECT 1 FROM event_submissions s JOIN works w ON w.id=s.work_id
                WHERE s.id=reviews.submission_id AND s.event_id=reviews.event_id AND s.advancement_status<>'withdrawn'
                AND w.visibility IN ('published','members_only'))) LIMIT 1`,
    args: [reviewId],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: s(row["id"]),
    event_id: s(row["event_id"]),
    version: n(row["version"]),
    submission_id: typeof row["submission_id"] === "string" ? row["submission_id"] : null,
    judge_id: typeof row["judge_id"] === "string" ? row["judge_id"] : null,
    judge_display_name: s(row["judge_display_name"]),
    reviewer_user_id: typeof row["reviewer_user_id"] === "string" ? row["reviewer_user_id"] : null,
    pass_vote: typeof row["pass_vote"] === "string" ? row["pass_vote"] : null,
    deleted_at: typeof row["deleted_at"] === "string" ? row["deleted_at"] : null,
    track_id: s(row["track_id"]),
  };
}

export interface ReviewWriteSuccess {
  readonly ok: true;
  readonly reviewId: string;
  readonly version: number;
  readonly netWordCount: number;
  readonly excerpt: string;
  readonly cacheTags: readonly CacheTag[];
}

export type ReviewWriteOutcome = ReviewWriteSuccess | ReviewWriteFailure;

export interface UpsertReviewOptions {
  /** Optional time-on-task from the writing surface (`review_seconds`). */
  readonly seconds?: number;
}

export async function upsertReview(
  client: LibsqlClient,
  actorId: string,
  input: UpsertReviewInput,
  now = new Date(),
  options: UpsertReviewOptions = {},
): Promise<ReviewWriteOutcome> {
  const limited = await reviewRateLimit(client, "review_write", actorId, now);
  if (limited) return limited;
  const netWordCount = countNetWords(input.bodyMarkdown);
  if (netWordCount === 0) {
    return reviewWriteFailure("invalid_input", 400, { reason: "empty_body" });
  }
  const nowIso = now.toISOString();

  return withWriteTransaction(client, async (tx) => {
    const actor = await loadActor(tx, actorId);
    if (!actor) return reviewWriteFailure("forbidden", 403);
    const event = await loadEvent(tx, input.eventSlug);
    if (!event) return reviewWriteFailure("not_found", 404);
    const staff = await canPlanEvents(tx, actorId);
    const isEditingExisting = input.reviewRef !== undefined;
    if (isEventTakenDown(event) || (!eventAllowsReview(event) && (!isEditingExisting || !staff))) {
      return reviewWriteFailure("event_closed", 409, {
        reason: isEventTakenDown(event) ? "taken_down" : event.status,
      });
    }
    const track = await loadTrack(tx, event.id, input.trackSlug);
    if (!track) return reviewWriteFailure("not_found", 404, { reason: "track" });

    const submission =
      input.workSlug === null || input.workSlug === undefined
        ? null
        : await loadSubmissionForWork(tx, event.id, input.workSlug, actorId);
    if (input.workSlug !== null && input.workSlug !== undefined && submission === null) {
      return reviewWriteFailure("not_found", 404, { reason: "work" });
    }
    if (!isEditingExisting && input.passVote != null && event.enable_pass_ticket !== 1) {
      return reviewWriteFailure("invalid_input", 400, { reason: "pass_ticket_disabled" });
    }
    if (!input.reviewRef && submission !== null && submission.isSelf && input.passVote !== null) {
      return reviewWriteFailure("self_vote", 403);
    }
    if (track.isTeaRoom && submission !== null) {
      return reviewWriteFailure("invalid_input", 400, { reason: "tea_room_has_no_work" });
    }
    if (submission !== null && submission.trackId !== track.id) {
      return reviewWriteFailure("invalid_input", 400, { reason: "work_track_mismatch" });
    }
    if (!track.isTeaRoom && submission === null && input.passVote !== null) {
      return reviewWriteFailure("invalid_input", 400, { reason: "vote_requires_work" });
    }

    let existing: ExistingReviewRow | null = null;
    if (input.reviewRef !== undefined) {
      existing = await loadReviewById(tx, input.reviewRef);
      if (!existing || existing.deleted_at !== null) {
        return reviewWriteFailure("not_found", 404, { reason: "review" });
      }
      if (existing.event_id !== event.id || (!staff && existing.reviewer_user_id !== actorId)) {
        return reviewWriteFailure("forbidden", 403);
      }
      if (existing.track_id !== track.id) {
        return reviewWriteFailure("invalid_input", 400, { reason: "track_immutable" });
      }
      if (existing.submission_id !== (submission?.id ?? null)) {
        return reviewWriteFailure("invalid_input", 400, { reason: "submission_immutable" });
      }
      if (input.expectedVersion !== existing.version) {
        return reviewWriteFailure("version_conflict", 409, {
          currentVersion: existing.version,
        });
      }
      if (
        input.passVote != null &&
        event.enable_pass_ticket !== 1 &&
        existing.pass_vote !== input.passVote
      ) {
        return reviewWriteFailure("invalid_input", 400, { reason: "pass_ticket_disabled" });
      }
    } else {
      const duplicate = await tx.execute({
        sql: `SELECT id FROM reviews
               WHERE event_id = ? AND reviewer_user_id = ? AND deleted_at IS NULL
                 AND ((? IS NULL AND submission_id IS NULL) OR submission_id = ?)
               LIMIT 1`,
        args: [event.id, actorId, submission?.id ?? null, submission?.id ?? null],
      });
      if (duplicate.rows.length > 0) {
        return reviewWriteFailure("review_exists", 409, {
          reason: "duplicate_review_for_submission",
        });
      }
    }

    if (!existing && submission !== null && input.passVote !== null) {
      const vote = await tx.execute({
        sql: `SELECT id FROM reviews
               WHERE submission_id = ? AND reviewer_user_id = ? AND pass_vote IS NOT NULL
                 AND deleted_at IS NULL AND (? IS NULL OR id <> ?)
               LIMIT 1`,
        args: [submission.id, actorId, null, null],
      });
      if (vote.rows.length > 0) {
        return reviewWriteFailure("vote_already_cast", 409);
      }
    }

    const citationTargets: NonNullable<UpsertReviewInput["citations"]>[number][] = [];
    for (const citation of existing ? [] : (input.citations ?? [])) {
      const target = await loadReviewById(tx, citation.toReviewRef);
      if (!target || target.deleted_at !== null) {
        return reviewWriteFailure("not_found", 404, { reason: "citation_target" });
      }
      const targetRow = await tx.execute({
        sql: "SELECT event_id FROM reviews WHERE id = ? LIMIT 1",
        args: [citation.toReviewRef],
      });
      if (s(targetRow.rows[0]?.["event_id"]) !== event.id) {
        return reviewWriteFailure("invalid_input", 400, { reason: "citation_cross_event" });
      }
      citationTargets.push(citation);
    }

    let judgeId: string | null = null;
    if (!existing && input.bindPublicJudgeProfile && !input.asSelf) {
      if (!input.bindAuthorSlug) {
        return reviewWriteFailure("invalid_input", 400, { reason: "bind_author_required" });
      }
      const author = await tx.execute({
        sql: "SELECT id, claimed_by_user_id FROM authors WHERE slug = ? LIMIT 1",
        args: [input.bindAuthorSlug],
      });
      const authorRow = author.rows[0];
      if (!authorRow) return reviewWriteFailure("not_found", 404, { reason: "author" });
      if (s(authorRow["claimed_by_user_id"]) !== actorId) {
        return reviewWriteFailure("author_not_claimed", 403);
      }
      judgeId = await loadBoundJudgeId(tx, event.id, actorId);
      // Security: bind ONLY `author_id` without setting `judge_persona_alias` so ordinary members
      // cannot self-escalate into curator-appointed event-judge privileges (askbox team access, cron alerts).
      await tx.execute({
        sql: "UPDATE event_judges SET author_id = ? WHERE id = ?",
        args: [s(authorRow["id"]), judgeId],
      });
    }

    const bodyHtml = renderReviewBodyHtml(input.bodyMarkdown);
    const excerpt = extractReviewExcerpt(extractVisibleText(input.bodyMarkdown, "count"));

    let reviewId: string;
    let version: number;
    if (existing !== null) {
      version = existing.version + 1;
      const updated = await tx.execute({
        sql: `UPDATE reviews
                 SET edit_history_json = CASE
                       WHEN json_valid(edit_history_json)
                            AND json_type(edit_history_json) = 'array'
                            AND json_array_length(edit_history_json) >= 50
                         THEN json_remove(
                           json_insert(edit_history_json,'$[#]',json_object(
                             'version',version,'body',body_markdown,'at',updated_at,'editor',last_editor_id)),
                           '$[0]')
                       ELSE json_insert(
                         CASE
                           WHEN json_valid(edit_history_json) AND json_type(edit_history_json) = 'array'
                             THEN edit_history_json
                           ELSE '[]'
                         END,
                         '$[#]',
                         json_object('version',version,'body',body_markdown,'at',updated_at,'editor',last_editor_id))
                     END,
                     last_editor_id=?,body_markdown = ?, body_html = ?,
                     version = ?, updated_at = ?
               WHERE id = ? AND version = ? AND deleted_at IS NULL`,
        args: [
          actorId,
          input.bodyMarkdown,
          bodyHtml,
          version,
          nowIso,
          existing.id,
          existing.version,
        ],
      });
      if (updated.rowsAffected === 0) {
        return reviewWriteFailure("version_conflict", 409, {
          currentVersion: existing.version,
        });
      }
      reviewId = existing.id;
    } else {
      reviewId = cryptoRandomId();
      version = 1;
      await tx.execute({
        sql: `INSERT INTO reviews
                (id, event_id, track_id, submission_id, judge_id, judge_display_name,
                 reviewer_user_id, as_self, body_markdown, body_html, pass_vote,
                 import_dedup_hash, version, deleted_at, updated_at, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, NULL, ?, ?)`,
        args: [
          reviewId,
          event.id,
          track.id,
          submission?.id ?? null,
          judgeId,
          input.asSelf ? actor.nickname : input.judgeDisplayName,
          actorId,
          input.asSelf ? 1 : 0,
          input.bodyMarkdown,
          bodyHtml,
          input.passVote,
          nowIso,
          nowIso,
        ],
      });
    }

    for (const citation of citationTargets) {
      await tx.execute({
        sql: `INSERT INTO review_citations
                (id, from_review_id, to_review_id, quoted_excerpt, quote_prefix, quote_suffix,
                 target_paragraph_index, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          cryptoRandomId(),
          reviewId,
          citation.toReviewRef,
          citation.quotedExcerpt,
          citation.quotePrefix,
          citation.quoteSuffix,
          citation.targetParagraphIndex,
          nowIso,
        ],
      });
    }

    if (typeof options.seconds === "number" && Number.isFinite(options.seconds)) {
      const secondsJudgeId = await loadBoundJudgeId(tx, event.id, actorId);
      await tx.execute({
        sql: `INSERT INTO review_seconds (review_id, judge_id, created_at)
              VALUES (?, ?, ?)
              ON CONFLICT(review_id, judge_id) DO UPDATE SET created_at = excluded.created_at`,
        args: [reviewId, secondsJudgeId, nowIso],
      });
    }

    // 01 §5.5 — the review body becomes a searchable document in the same
    // transaction as the review row, so a committed review is never unsearchable.
    await rebuildReviewSearchDocument(tx, reviewId, nowIso);

    const tags: string[] = [
      cacheTag.reviews(event.id),
      cacheTag.reviewsIndex(),
      cacheTag.publicProfiles(),
      cacheTag.searchFacets(),
      cacheTag.event(event.slug),
    ];
    if (submission !== null) {
      tags.push(cacheTag.work(submission.workSlug));
      const authors = await tx.execute({
        sql: `SELECT a.slug FROM work_authors wa JOIN authors a ON a.id = wa.author_id
               WHERE wa.work_id = ?`,
        args: [submission.workId],
      });
      for (const row of authors.rows) tags.push(cacheTag.author(s(row["slug"])));
    }
    const merge = await mergePendingTagsInTransaction(tx, [...new Set(tags)], now);
    return {
      ok: true as const,
      reviewId,
      version,
      netWordCount,
      excerpt,
      cacheTags: merge.requested,
    };
  });
}

function cryptoRandomId(): string {
  // `randomUUID` keeps ids opaque; reviewRef is intentionally the raw id because
  // the DTO never derives meaning from it.
  return globalThis.crypto.randomUUID();
}

export interface ReviewSecondSuccess {
  readonly ok: true;
  readonly reviewId: string;
  readonly secondCount: number;
  readonly seconded: boolean;
  readonly cacheTags: readonly CacheTag[];
}

export type ReviewSecondOutcome = ReviewSecondSuccess | ReviewWriteFailure;

export async function toggleReviewSecond(
  client: LibsqlClient,
  actorId: string,
  input: ToggleReviewSecondInput,
  now = new Date(),
): Promise<ReviewSecondOutcome> {
  const limited = await reviewRateLimit(client, "review_second", actorId, now);
  if (limited) return limited;
  return withWriteTransaction(client, async (tx) => {
    const actor = await loadActor(tx, actorId);
    if (!actor) return reviewWriteFailure("forbidden", 403);
    const review = await loadReviewById(tx, input.reviewRef);
    if (!review || review.deleted_at !== null) return reviewWriteFailure("not_found", 404);
    if (review.submission_id === null) return reviewWriteFailure("not_work_review", 409);
    if (review.reviewer_user_id === actorId)
      return reviewWriteFailure("forbidden", 403, {
        reason: "self_second",
      });
    const secondsJudgeId = await loadBoundJudgeId(tx, review.event_id, actorId);
    if (input.action === "add") {
      await tx.execute({
        sql: `INSERT INTO review_seconds (review_id, judge_id, created_at)
              VALUES (?, ?, ?) ON CONFLICT(review_id, judge_id) DO NOTHING`,
        args: [review.id, secondsJudgeId, now.toISOString()],
      });
    } else {
      await tx.execute({
        sql: "DELETE FROM review_seconds WHERE review_id = ? AND judge_id = ?",
        args: [review.id, secondsJudgeId],
      });
    }
    const count = await tx.execute({
      sql: "SELECT COUNT(*) AS n FROM review_seconds WHERE review_id = ?",
      args: [review.id],
    });
    const details = await tx.execute({
      sql: `SELECT r.event_id, e.slug, r.submission_id, w.slug AS work_slug
              FROM reviews r JOIN events e ON e.id = r.event_id
              LEFT JOIN event_submissions es ON es.id = r.submission_id
              LEFT JOIN works w ON w.id = es.work_id
             WHERE r.id = ? LIMIT 1`,
      args: [review.id],
    });
    const row = details.rows[0];
    // Consumers read `reviews:<eventId>`; a review-scoped tag has no reader and
    // only inflates the pending-tag queue.
    const tags: CacheTag[] = row
      ? [cacheTag.reviews(s(row["event_id"])), cacheTag.event(s(row["slug"]))]
      : [cacheTag.reviews(review.event_id)];
    if (row && typeof row["work_slug"] === "string") tags.push(cacheTag.work(row["work_slug"]));
    const merge = await mergePendingTagsInTransaction(tx, [...new Set(tags)], now);
    return {
      ok: true as const,
      reviewId: review.id,
      secondCount: n(count.rows[0]?.["n"]),
      seconded: input.action === "add",
      cacheTags: merge.requested,
    };
  });
}

export interface ReviewPostscriptSuccess {
  readonly ok: true;
  readonly postscriptId: string;
  readonly cacheTags: readonly CacheTag[];
}

export type ReviewPostscriptOutcome = ReviewPostscriptSuccess | ReviewWriteFailure;

/**
 * Multi-level postscripts (`06 §4 R4`): a work author (optionally anonymous),
 * the original reviewer (speaking under their existing `judge_display_name`
 * without exposing `reviewer_user_id`), or an event planner may append notes
 * and reply to existing postscripts under the same review.
 */
export async function createReviewPostscript(
  client: LibsqlClient,
  actorId: string,
  input: CreateReviewPostscriptInput,
  now = new Date(),
): Promise<ReviewPostscriptOutcome> {
  const limited = await reviewRateLimit(client, "postscript_create", actorId, now);
  if (limited) return limited;
  return withWriteTransaction(client, async (tx) => {
    const actor = await loadActor(tx, actorId);
    if (!actor) return reviewWriteFailure("forbidden", 403);
    const review = await loadReviewById(tx, input.reviewRef);
    if (!review || review.deleted_at !== null) return reviewWriteFailure("not_found", 404);

    let parentPostscriptId: string | null = null;
    if (input.parentPostscriptRef !== undefined && input.parentPostscriptRef !== null) {
      const parentCheck = await tx.execute({
        sql: `SELECT id FROM review_postscripts
               WHERE id = ? AND review_id = ? LIMIT 1`,
        args: [input.parentPostscriptRef, review.id],
      });
      if (parentCheck.rows.length === 0) {
        return reviewWriteFailure("invalid_parent", 400);
      }
      parentPostscriptId = input.parentPostscriptRef;
    }

    let displayAlias = "编务";
    let isWorkAuthor = 0;
    let authorId: string | null = null;
    if (input.authorSlug !== null && input.authorSlug !== undefined) {
      const author = await tx.execute({
        sql: "SELECT id, display_name, claimed_by_user_id FROM authors WHERE slug = ? LIMIT 1",
        args: [input.authorSlug],
      });
      const row = author.rows[0];
      if (!row) return reviewWriteFailure("not_found", 404, { reason: "author" });
      if (s(row["claimed_by_user_id"]) !== actorId) {
        return reviewWriteFailure("forbidden", 403);
      }
      const ownedWork = await tx.execute({
        sql: `SELECT wa.is_revealed,
                     NOT EXISTS(
                       SELECT 1 FROM work_authors pending
                        WHERE pending.work_id = es.work_id AND pending.is_revealed <> 1
                     ) AS all_revealed
                FROM event_submissions es
                JOIN work_authors wa ON wa.work_id = es.work_id
               WHERE es.id = ? AND wa.author_id = ? LIMIT 1`,
        args: [review.submission_id, s(row["id"])],
      });
      const ownedRow = ownedWork.rows[0];
      if (!ownedRow) {
        return reviewWriteFailure("forbidden", 403, { reason: "not_work_author" });
      }
      authorId = s(row["id"]);
      isWorkAuthor = 1;
      const canRevealCredit =
        Number(ownedRow["is_revealed"] ?? 0) === 1 && Number(ownedRow["all_revealed"] ?? 0) === 1;
      displayAlias =
        input.asAnonymousWorkAuthor || !canRevealCredit ? "匿名作者" : s(row["display_name"]);
    } else if (review.reviewer_user_id === actorId) {
      displayAlias = review.judge_display_name;
    } else if (!(await canPlanEvents(tx, actorId))) {
      return reviewWriteFailure("forbidden", 403);
    }

    const postscriptId = cryptoRandomId();
    await tx.execute({
      sql: `INSERT INTO review_postscripts
              (id, review_id, parent_postscript_id, user_id, author_id, display_alias,
               is_work_author, content_text, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        postscriptId,
        review.id,
        parentPostscriptId,
        actorId,
        authorId,
        displayAlias,
        isWorkAuthor,
        input.contentText,
        now.toISOString(),
      ],
    });
    const merge = await mergePendingTagsInTransaction(
      tx,
      [cacheTag.reviews(review.event_id), cacheTag.reviewsIndex(), cacheTag.home()],
      now,
    );
    return { ok: true as const, postscriptId, cacheTags: merge.requested };
  });
}

export async function deleteReview(
  client: LibsqlClient,
  actorId: string,
  reviewRef: string,
  expectedVersion: number,
  now = new Date(),
) {
  if (typeof reviewRef !== "string" || !Number.isSafeInteger(expectedVersion))
    return reviewWriteFailure("invalid_input", 400);
  const limited = await reviewRateLimit(client, "review_write", actorId, now);
  if (limited) return limited;
  return withWriteTransaction(client, async (tx) => {
    if (!(await loadActor(tx, actorId))) return reviewWriteFailure("forbidden", 403);
    const row = await loadReviewById(tx, reviewRef);
    if (!row || row.deleted_at !== null) return reviewWriteFailure("not_found", 404);
    const target = (
      await tx.execute({
        sql: `SELECT e.slug,w.slug AS work_slug FROM events e
      LEFT JOIN event_submissions es ON es.event_id=e.id AND es.id=?
      LEFT JOIN works w ON w.id=es.work_id WHERE e.id=? AND e.taken_down_at IS NULL
      AND (? IS NULL OR (es.advancement_status <> 'withdrawn' AND w.visibility IN ('published','members_only')))`,
        args: [row.submission_id, row.event_id, row.submission_id],
      })
    ).rows[0];
    const event = target ? await loadEvent(tx, s(target["slug"])) : null;
    if (!event) return reviewWriteFailure("not_found", 404);
    if (
      !(await canPlanEvents(tx, actorId)) &&
      (row.reviewer_user_id !== actorId || !eventAllowsReview(event))
    )
      return reviewWriteFailure("forbidden", 403);
    if (row.version !== expectedVersion)
      return reviewWriteFailure("version_conflict", 409, { currentVersion: row.version });
    const iso = now.toISOString();
    const deleted = await tx.execute({
      sql: `UPDATE reviews
               SET deleted_at=?,updated_at=?,version=version+1,last_editor_id=?,
                   edit_history_json = CASE
                     WHEN json_valid(edit_history_json)
                          AND json_type(edit_history_json) = 'array'
                          AND json_array_length(edit_history_json) >= 50
                       THEN json_remove(
                         json_insert(edit_history_json,'$[#]',json_object('version',version,'body',body_markdown,'at',updated_at,'editor',last_editor_id)),
                         '$[0]')
                     ELSE json_insert(
                       CASE
                         WHEN json_valid(edit_history_json) AND json_type(edit_history_json) = 'array'
                           THEN edit_history_json
                         ELSE '[]'
                       END,
                       '$[#]',
                       json_object('version',version,'body',body_markdown,'at',updated_at,'editor',last_editor_id))
                   END
             WHERE id=? AND version=? AND deleted_at IS NULL`,
      args: [iso, iso, actorId, reviewRef, expectedVersion],
    });
    if (deleted.rowsAffected !== 1) {
      return reviewWriteFailure("version_conflict", 409, { currentVersion: row.version });
    }
    await rebuildReviewSearchDocument(tx, reviewRef, iso);
    const tags = [
      cacheTag.reviews(event.id),
      cacheTag.event(event.slug),
      cacheTag.reviewsIndex(),
      cacheTag.publicProfiles(),
      cacheTag.searchFacets(),
      cacheTag.home(),
      ...(target?.["work_slug"] ? [cacheTag.work(s(target["work_slug"]))] : []),
    ];
    await mergePendingTagsInTransaction(tx, tags, now);
    return { ok: true as const, cacheTags: tags };
  });
}
