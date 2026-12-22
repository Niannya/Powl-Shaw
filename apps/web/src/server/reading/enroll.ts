/**
 * P5.2 — 07 §4 R3 co-reading enrollment and monotonic progress sync.
 *
 * Enrollment is idempotent (`UNIQUE(book_id, user_id)`): re-enrolling refreshes
 * the optional pen name and the spoiler switch without resetting progress.
 * Progress is merge-only — `last_chapter_index` never moves backwards and the
 * completed set is a union — because the reading room flushes with
 * `navigator.sendBeacon` and those requests can arrive out of order.
 */
import { randomUUID } from "node:crypto";

import {
  cacheTag,
  readingTimeIntervalSchema,
  type EnrollReadingBookInput,
  type SyncReadingProgressInput,
} from "@powlshaw/contracts";

import { withWriteTransaction } from "../auth/identity.ts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db/index.ts";
import { findEnrollment, findReadingBookBySlug, parseCompletedIndices } from "./permissions.ts";

type Reader = Pick<LibsqlClient, "execute">;

export type ReadingWriteErrorCode =
  | "unauthorized"
  | "invalid_input"
  | "not_found"
  | "book_suspended"
  | "not_enrolled"
  | "author_invalid";

export interface ReadingWriteFailure {
  readonly ok: false;
  readonly code: ReadingWriteErrorCode;
  readonly status: number;
}

export interface EnrollmentSuccess {
  readonly ok: true;
  readonly bookSlug: string;
  readonly enrollmentRef: string;
  readonly alreadyEnrolled: boolean;
  readonly spoilerLockEnabled: boolean;
}

export interface ProgressSuccess {
  readonly readingSeconds: number;
  readonly ok: true;
  readonly lastChapterIndex: number;
  readonly lastScrollParagraph: number;
  readonly currentChapterIndex: number;
  readonly currentScrollParagraph: number;
  readonly currentScrollRatio: number;
  readonly lastReadAt: string;
  readonly completedChapterIndices: readonly number[];
  readonly spoilerLockEnabled: boolean;
  readonly updatedAt: string;
}

function failure(code: ReadingWriteErrorCode, status: number): ReadingWriteFailure {
  return { ok: false, code, status };
}

function s(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function n(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

interface ActorRow {
  readonly id: string;
  readonly username: string;
  readonly status: string;
  readonly is_active: number;
}

export async function loadActiveActor(
  client: Pick<LibsqlClient, "execute">,
  actorId: string,
): Promise<ActorRow | null> {
  const result = await client.execute({
    sql: "SELECT id, username, status, is_active FROM users WHERE id = ? LIMIT 1",
    args: [actorId],
  });
  const row = result.rows[0];
  if (!row) return null;
  if (s(row["status"]) !== "active" || n(row["is_active"]) !== 1) return null;
  return {
    id: s(row["id"]),
    username: s(row["username"]),
    status: s(row["status"]),
    is_active: n(row["is_active"]),
  };
}

async function resolveClaimedAuthorId(
  tx: Reader,
  actorId: string,
  authorSlug: string | null | undefined,
): Promise<{ ok: true; authorId: string | null } | ReadingWriteFailure> {
  if (!authorSlug) return { ok: true, authorId: null };
  const result = await tx.execute({
    sql: "SELECT id, claimed_by_user_id FROM authors WHERE slug = ? LIMIT 1",
    args: [authorSlug],
  });
  const row = result.rows[0];
  if (!row) return failure("author_invalid", 403);
  if (s(row["claimed_by_user_id"]) !== actorId) return failure("author_invalid", 403);
  return { ok: true, authorId: s(row["id"]) };
}

export async function enrollReadingBook(
  client: LibsqlClient,
  actorId: string,
  input: EnrollReadingBookInput,
  now: Date = new Date(),
): Promise<EnrollmentSuccess | ReadingWriteFailure> {
  const actor = await loadActiveActor(client, actorId);
  if (!actor) return failure("unauthorized", 401);

  const book = await findReadingBookBySlug(client, input.bookSlug);
  // A withdrawn book answers exactly like a book that never existed (`07 §4 R2`).
  if (!book || book.status === "taken_down") return failure("not_found", 404);

  const author = await resolveClaimedAuthorId(client, actorId, input.authorSlug);
  if (!author.ok) return author;

  const timestamp = now.toISOString();
  return withWriteTransaction(client, async (tx) => {
    const existing = await findEnrollment(tx, book.id, actorId);
    // Re-check inside the write transaction so a concurrent takedown cannot be
    // slipped past the pre-flight read.
    const state = await tx.execute({
      sql: "SELECT status, deleted_at FROM reading_books WHERE id = ? LIMIT 1",
      args: [book.id],
    });
    const stateRow = state.rows[0];
    if (!stateRow || stateRow["status"] === "taken_down") return failure("not_found", 404);
    if (!existing && stateRow["deleted_at"] != null) {
      // Ordinary suspension blocks only NEW enrollment. A current reader keeps
      // their enrollment, progress and the unchanged spoiler gate.
      return failure("book_suspended", 409);
    }
    if (existing) {
      await tx.execute({
        sql: "UPDATE reading_enrollments SET author_id = ?, spoiler_lock_enabled = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        args: [
          author.authorId ?? existing.author_id,
          (input.spoilerLockEnabled ?? true) ? 1 : 0,
          timestamp,
          existing.id,
          actorId,
        ],
      });
      await mergePendingTagsInTransaction(tx, [cacheTag.reading(book.slug)], now);
      return {
        ok: true,
        bookSlug: book.slug,
        enrollmentRef: existing.id,
        alreadyEnrolled: true,
        spoilerLockEnabled: input.spoilerLockEnabled ?? true,
      };
    }

    const enrollmentId = randomUUID();
    await tx.execute({
      sql: `INSERT INTO reading_enrollments
              (id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph,
               current_chapter_index, current_scroll_paragraph, current_scroll_ratio, last_read_at,
               completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
            VALUES (?, ?, ?, ?, 1, 0, 1, 0, 0, '', '[]', ?, ?, ?)`,
      args: [
        enrollmentId,
        book.id,
        actorId,
        author.authorId,
        (input.spoilerLockEnabled ?? true) ? 1 : 0,
        timestamp,
        timestamp,
      ],
    });
    await mergePendingTagsInTransaction(tx, [cacheTag.reading(book.slug)], now);
    return {
      ok: true,
      bookSlug: book.slug,
      enrollmentRef: enrollmentId,
      alreadyEnrolled: false,
      spoilerLockEnabled: input.spoilerLockEnabled ?? true,
    };
  });
}

function mergeReadingIntervals(input: SyncReadingProgressInput["readingIntervals"], now: Date) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 24) return null;
  // A fast client clock must neither advance the watermark past server time
  // nor prevent chapter progress. Credit only the elapsed part of each span.
  const limit = Math.floor(now.getTime() / 1000);
  const spans: { startEpochSec: number; endEpochSec: number }[] = [];
  for (const interval of input) {
    const parsed = readingTimeIntervalSchema.safeParse(interval);
    if (!parsed.success) return null;
    const { startEpochSec, endEpochSec } = parsed.data;
    if (startEpochSec < limit)
      spans.push({ startEpochSec, endEpochSec: Math.min(endEpochSec, limit) });
  }
  const merged: typeof spans = [];
  for (const span of spans.sort((a, b) => a.startEpochSec - b.startEpochSec)) {
    const prev = merged.at(-1);
    if (prev && span.startEpochSec <= prev.endEpochSec)
      prev.endEpochSec = Math.max(prev.endEpochSec, span.endEpochSec);
    else merged.push(span);
  }
  return merged.reduce((sum, span) => sum + span.endEpochSec - span.startEpochSec, 0) <= 3600
    ? merged
    : null;
}

export async function syncReadingProgress(
  client: LibsqlClient,
  actorId: string,
  input: SyncReadingProgressInput,
  now: Date = new Date(),
): Promise<ProgressSuccess | ReadingWriteFailure> {
  const actor = await loadActiveActor(client, actorId);
  if (!actor) return failure("unauthorized", 401);

  const spans = mergeReadingIntervals(input.readingIntervals, now);
  if (!spans || (input.timeOnly && !input.readingIntervals?.length))
    return failure("invalid_input", 400);
  // Disjoint spans all compare against the pre-update watermark. Only the last
  // end can advance it, so even concurrent retries need no read-modify-write.
  const timeSet = spans.length
    ? `reading_seconds = enr.reading_seconds + ${spans.map(() => "MAX(0, ? - MAX(?, enr.reading_time_through))").join(" + ")},
                 reading_time_through = MAX(enr.reading_time_through, ?),`
    : "";
  const timeArgs = spans.flatMap((span) => [span.endEpochSec, span.startEpochSec]);
  if (spans.length) timeArgs.push(spans.at(-1)!.endEpochSec);
  const returning = `RETURNING last_chapter_index, last_scroll_paragraph,
                    current_chapter_index, current_scroll_paragraph, current_scroll_ratio, last_read_at,
                    completed_chapters_json, spoiler_lock_enabled, updated_at, reading_seconds`;
  const serverNowIso = now.toISOString();
  const staleSessionCutoffIso = new Date(now.getTime() - 30_000).toISOString();
  const recordedAt = Date.parse(input.clientRecordedAt ?? "");
  const timestamp = Number.isFinite(recordedAt)
    ? new Date(Math.min(recordedAt, now.getTime())).toISOString()
    : serverNowIso;
  // Active reading-room writes carry `updatePosition: true` (or explicit `currentChapterIndex`).
  // They update the active resume pointer (`current_*`) freely (including when re-reading earlier
  // chapters) while keeping `last_chapter_index` monotonic as the spoiler-lock frontier.
  const isPositionUpdate =
    input.updatePosition === true ||
    input.currentChapterIndex !== undefined ||
    input.currentScrollParagraph !== undefined ||
    input.currentScrollRatio !== undefined;
  const targetCurrentChapter = Math.max(1, input.currentChapterIndex ?? input.lastChapterIndex);
  const targetCurrentParagraph = Math.max(
    0,
    input.currentScrollParagraph ?? input.lastScrollParagraph,
  );
  const targetCurrentRatio =
    typeof input.currentScrollRatio === "number" && Number.isFinite(input.currentScrollRatio)
      ? Math.min(1, Math.max(0, Math.round(input.currentScrollRatio * 1000) / 1000))
      : 0;
  // Accept a position update when:
  // 1) no reading position was recorded yet (`last_read_at = ''`),
  // 2) this payload's client timestamp is >= the last stored reading timestamp, OR
  // 3) the previous session write is older than 30s (prevents cross-device clock skew from blocking updates).
  const acceptPositionExpr = `(enr.last_read_at = '' OR incoming.recorded_at >= enr.last_read_at OR enr.updated_at < incoming.stale_cutoff)`;

  const result = input.timeOnly
    ? await client.execute({
        sql: `UPDATE reading_enrollments AS enr
                 SET ${timeSet} updated_at = MAX(enr.updated_at, ?)
               WHERE enr.book_id = (SELECT id FROM reading_books WHERE slug = ? AND status <> 'taken_down')
                 AND enr.user_id = ?
               ${returning}`,
        args: [...timeArgs, serverNowIso, input.bookSlug, actorId],
      })
    : await client.execute({
        sql: `WITH incoming(chapter, paragraph, cur_chapter, cur_paragraph, cur_ratio, completed, spoiler_lock, recorded_at, server_now, stale_cutoff)
          AS (VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?))
          UPDATE reading_enrollments AS enr
             SET ${timeSet} last_chapter_index = ${
               input.replaceCompleted === true
                 ? "CASE WHEN incoming.recorded_at >= enr.updated_at THEN MAX(1, incoming.chapter) ELSE enr.last_chapter_index END"
                 : "MAX(enr.last_chapter_index, incoming.chapter)"
             },
                 last_scroll_paragraph = ${
                   input.replaceCompleted === true
                     ? "CASE WHEN incoming.recorded_at >= enr.updated_at AND MAX(1, incoming.chapter) <> enr.last_chapter_index THEN 0 ELSE enr.last_scroll_paragraph END"
                     : `CASE WHEN incoming.chapter > enr.last_chapter_index
                   OR (incoming.chapter = enr.last_chapter_index AND (incoming.recorded_at >= enr.updated_at OR (${
                     isPositionUpdate ? "1" : "0"
                   } = 1 AND ${acceptPositionExpr})))
                   THEN incoming.paragraph ELSE enr.last_scroll_paragraph END`
                 },
                 current_chapter_index = ${
                   input.replaceCompleted === true
                     ? `CASE WHEN incoming.recorded_at >= enr.updated_at
                          AND COALESCE(incoming.spoiler_lock, enr.spoiler_lock_enabled) = 1
                          AND enr.current_chapter_index > MAX(1, incoming.chapter)
                        THEN MAX(1, incoming.chapter)
                        ELSE enr.current_chapter_index END`
                     : isPositionUpdate
                       ? `CASE WHEN ${acceptPositionExpr} THEN incoming.cur_chapter ELSE enr.current_chapter_index END`
                       : `CASE WHEN incoming.chapter > enr.last_chapter_index THEN incoming.chapter ELSE enr.current_chapter_index END`
                 },
                 current_scroll_paragraph = ${
                   input.replaceCompleted === true
                     ? `CASE WHEN incoming.recorded_at >= enr.updated_at
                          AND COALESCE(incoming.spoiler_lock, enr.spoiler_lock_enabled) = 1
                          AND enr.current_chapter_index > MAX(1, incoming.chapter)
                        THEN 0
                        ELSE enr.current_scroll_paragraph END`
                     : isPositionUpdate
                       ? `CASE WHEN ${acceptPositionExpr} THEN incoming.cur_paragraph ELSE enr.current_scroll_paragraph END`
                       : `CASE WHEN incoming.chapter > enr.last_chapter_index
                            OR (incoming.chapter = enr.last_chapter_index AND incoming.recorded_at >= enr.updated_at)
                          THEN incoming.paragraph ELSE enr.current_scroll_paragraph END`
                 },
                 current_scroll_ratio = ${
                   input.replaceCompleted === true
                     ? `CASE WHEN incoming.recorded_at >= enr.updated_at
                          AND COALESCE(incoming.spoiler_lock, enr.spoiler_lock_enabled) = 1
                          AND enr.current_chapter_index > MAX(1, incoming.chapter)
                        THEN 0
                        ELSE enr.current_scroll_ratio END`
                     : isPositionUpdate
                       ? `CASE WHEN ${acceptPositionExpr} THEN incoming.cur_ratio ELSE enr.current_scroll_ratio END`
                       : `CASE WHEN incoming.chapter > enr.last_chapter_index THEN 0 ELSE enr.current_scroll_ratio END`
                 },
                 last_read_at = ${
                   isPositionUpdate
                     ? `CASE WHEN ${acceptPositionExpr} THEN incoming.recorded_at ELSE enr.last_read_at END`
                     : "enr.last_read_at"
                 },
                 completed_chapters_json = ${
                   input.replaceCompleted === true
                     ? `CASE WHEN incoming.recorded_at >= enr.updated_at THEN (
                   SELECT json_group_array(chapter) FROM (
                     SELECT DISTINCT value AS chapter FROM json_each(incoming.completed) WHERE type = 'integer'
                     ORDER BY chapter
                   ) WHERE chapter >= 1 AND (b.total_chapters <= 0 OR chapter <= b.total_chapters)
                 ) ELSE enr.completed_chapters_json END`
                     : `(
                   SELECT json_group_array(chapter) FROM (
                     SELECT value AS chapter FROM json_each(
                       CASE WHEN json_valid(enr.completed_chapters_json) THEN
                         CASE WHEN json_type(enr.completed_chapters_json) = 'array'
                           THEN enr.completed_chapters_json ELSE '[]' END
                       ELSE '[]' END
                     ) WHERE type = 'integer'
                     UNION
                     SELECT value AS chapter FROM json_each(incoming.completed) WHERE type = 'integer'
                     ORDER BY chapter
                   ) WHERE chapter >= 1 AND (b.total_chapters <= 0 OR chapter <= b.total_chapters)
                 )`
                 },
                 spoiler_lock_enabled = CASE WHEN incoming.recorded_at >= enr.updated_at OR enr.updated_at < incoming.stale_cutoff
                   THEN COALESCE(incoming.spoiler_lock, enr.spoiler_lock_enabled)
                   ELSE enr.spoiler_lock_enabled END,
                 updated_at = ${
                   input.replaceCompleted === true
                     ? "MAX(enr.updated_at, incoming.recorded_at)"
                     : isPositionUpdate
                       ? `CASE WHEN ${acceptPositionExpr} OR incoming.chapter >= enr.last_chapter_index OR incoming.spoiler_lock IS NOT NULL
                            THEN MAX(enr.updated_at, incoming.server_now)
                            ELSE enr.updated_at END`
                       : `CASE WHEN incoming.chapter >= enr.last_chapter_index
                   OR incoming.spoiler_lock IS NOT NULL THEN MAX(enr.updated_at, incoming.recorded_at)
                   ELSE enr.updated_at END`
                 }
            FROM reading_books b, incoming
           WHERE enr.book_id = b.id AND b.slug = ? AND b.status <> 'taken_down' AND enr.user_id = ?
             AND (b.total_chapters <= 0 OR (incoming.chapter <= b.total_chapters AND incoming.cur_chapter <= b.total_chapters))
          ${returning}`,
        args: [
          input.lastChapterIndex,
          Math.max(0, input.lastScrollParagraph),
          targetCurrentChapter,
          targetCurrentParagraph,
          targetCurrentRatio,
          JSON.stringify(input.completedChapterIndices),
          input.spoilerLockEnabled === undefined ? null : Number(input.spoilerLockEnabled),
          timestamp,
          serverNowIso,
          staleSessionCutoffIso,
          ...timeArgs,
          input.bookSlug,
          actorId,
        ],
      });
  const row = result.rows[0];
  if (!row) {
    const book = await findReadingBookBySlug(client, input.bookSlug);
    if (!book || book.status === "taken_down") return failure("not_found", 404);
    if (
      !input.timeOnly &&
      book.total_chapters > 0 &&
      (input.lastChapterIndex > book.total_chapters || targetCurrentChapter > book.total_chapters)
    ) {
      return failure("invalid_input", 400);
    }
    return failure("not_enrolled", 403);
  }
  return {
    ok: true,
    readingSeconds: n(row["reading_seconds"]),
    lastChapterIndex: n(row["last_chapter_index"]),
    lastScrollParagraph: n(row["last_scroll_paragraph"]),
    currentChapterIndex: n(row["current_chapter_index"]),
    currentScrollParagraph: n(row["current_scroll_paragraph"]),
    currentScrollRatio: n(row["current_scroll_ratio"]),
    lastReadAt: s(row["last_read_at"]),
    completedChapterIndices: parseCompletedIndices(s(row["completed_chapters_json"])),
    spoilerLockEnabled: n(row["spoiler_lock_enabled"]) === 1,
    updatedAt: s(row["updated_at"]),
  };
}
