/**
 * P5.2 — 07 §4 R3 co-reading enrollment and monotonic progress sync.
 *
 * Enrollment is idempotent (`UNIQUE(book_id, user_id)`): re-enrolling refreshes
 * the optional pen name and the spoiler switch without resetting progress.
 * Progress is merge-only — `last_chapter_index` never moves backwards and the
 * completed set is a union — because the reading room flushes with
 * `navigator.sendBeacon` and those requests can arrive out of order.
 */
import { createHash, randomUUID } from "node:crypto";

import {
  cacheTag,
  type EnrollReadingBookInput,
  type SyncReadingProgressInput,
} from "@powlshaw/contracts";

import { withWriteTransaction } from "../auth/identity.ts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db/index.ts";
import { parseReadingSpans, planReadingTime, writeReadingDays } from "./reading-time.ts";
import {
  enrollmentFromRow,
  readingLiveSql,
  readingEnrollmentSql,
  readingLive,
  findEnrollment,
  findReadingBookBySlug,
  parseCompletedIndices,
} from "./permissions.ts";

type Reader = Pick<LibsqlClient, "execute">;

export type ReadingWriteErrorCode =
  | "operation_conflict"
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
  readonly outsideWindowSeconds?: number;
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
  if (!book || !readingLive(book)) return failure("not_found", 404);

  const author = await resolveClaimedAuthorId(client, actorId, input.authorSlug);
  if (!author.ok) return author;

  const timestamp = now.toISOString();
  return withWriteTransaction(client, async (tx) => {
    const existing = await findEnrollment(tx, book.id, actorId);
    // Re-check inside the write transaction so a concurrent takedown cannot be
    // slipped past the pre-flight read.
    const state = await tx.execute({
      sql: `SELECT ${readingEnrollmentSql()} AS can_enroll FROM reading_books b JOIN users viewer ON viewer.id=?
      WHERE b.id=? AND ${readingLiveSql} AND viewer.status='active' AND viewer.is_active=1`,
      args: [actorId, book.id],
    });
    const stateRow = state.rows[0];
    if (!stateRow) return failure("not_found", 404);
    if (!existing && !Number(stateRow["can_enroll"])) return failure("book_suspended", 409);
    if (existing) {
      await tx.execute({
        sql: "UPDATE reading_enrollments SET author_id = ?, spoiler_lock_enabled = 0, updated_at = ? WHERE id = ? AND user_id = ?",
        args: [author.authorId ?? existing.author_id, timestamp, existing.id, actorId],
      });
      await mergePendingTagsInTransaction(tx, [cacheTag.reading(book.slug)], now);
      return {
        ok: true,
        bookSlug: book.slug,
        enrollmentRef: existing.id,
        alreadyEnrolled: true,
        spoilerLockEnabled: false,
      };
    }

    const enrollmentId = randomUUID();
    await tx.execute({
      sql: `INSERT INTO reading_enrollments
              (id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph,
               current_chapter_index, current_scroll_paragraph, current_scroll_ratio, last_read_at,
               completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
            VALUES (?, ?, ?, ?, 1, 0, 1, 0, 0, '', '[]', 0, ?, ?)`,
      args: [enrollmentId, book.id, actorId, author.authorId, timestamp, timestamp],
    });
    await mergePendingTagsInTransaction(tx, [cacheTag.reading(book.slug)], now);
    return {
      ok: true,
      bookSlug: book.slug,
      enrollmentRef: enrollmentId,
      alreadyEnrolled: false,
      spoilerLockEnabled: false,
    };
  });
}

type ProgressInput = SyncReadingProgressInput & { operationId?: string };
export async function syncReadingProgress(
  client: LibsqlClient,
  actorId: string,
  input: ProgressInput,
  now = new Date(),
): Promise<ProgressSuccess | ReadingWriteFailure> {
  const spans = parseReadingSpans(input.readingIntervals, input.operationId !== undefined);
  if (!spans || (input.timeOnly && !spans.length)) return failure("invalid_input", 400);
  const operationId = input.operationId;
  if (
    operationId !== undefined &&
    (typeof operationId !== "string" || !operationId.trim() || operationId.length > 128)
  )
    return failure("invalid_input", 400);
  if (!spans.length && !operationId) {
    if (!(await loadActiveActor(client, actorId))) return failure("unauthorized", 401);
    return updatePosition(client, actorId, input, now);
  }
  return withWriteTransaction(client, async (tx) => {
    const state = await tx.execute({
      sql: `SELECT enr.*, b.id AS live_book FROM users viewer
        LEFT JOIN reading_books b ON b.slug=? AND ${readingLiveSql}
        LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=viewer.id
        WHERE viewer.id=? AND viewer.status='active' AND viewer.is_active=1`,
      args: [input.bookSlug, actorId],
    });
    const row = state.rows[0];
    if (!row) return failure("unauthorized", 401);
    if (!row["live_book"]) return failure("not_found", 404);
    if (!row["id"]) return failure("not_enrolled", 403);
    const enrollment = enrollmentFromRow(row);
    const digest = operationId
      ? createHash("sha256")
          .update(
            JSON.stringify([
              "reading",
              enrollment.id,
              spans,
              input.timeOnly ? null : Object.entries(input).sort(([a], [b]) => a.localeCompare(b)),
            ]),
          )
          .digest("hex")
      : "";
    if (operationId) {
      // Bound retention work per mutation using the created_at index.
      await tx.execute({
        sql: `DELETE FROM mobile_mutation_receipts WHERE (user_id,operation_id) IN
        (SELECT user_id,operation_id FROM mobile_mutation_receipts WHERE created_at<? ORDER BY created_at LIMIT 8)`,
        args: [new Date(now.getTime() - 30 * 86400000).toISOString()],
      });
      const prior = (
        await tx.execute({
          sql: "SELECT digest,response_json FROM mobile_mutation_receipts WHERE user_id=? AND operation_id=?",
          args: [actorId, operationId],
        })
      ).rows[0];
      if (prior)
        return prior["digest"] === digest
          ? (JSON.parse(String(prior["response_json"])) as ProgressSuccess)
          : failure("operation_conflict", 409);
    }
    const { delta, outsideWindowSeconds, writes } = await planReadingTime(
      tx,
      enrollment.id,
      spans,
      now,
      enrollment.enrolled_at,
      enrollment.reading_time_through ?? 0,
    );
    // Each enrollment UPDATE emits a mobile change. Apply the aggregate in
    // the position write, or leave the resume fields alone for a time flush.
    let position: ProgressSuccess | ReadingWriteFailure;
    if (input.timeOnly) {
      if (delta || enrollment.spoiler_lock_enabled !== 0) {
        await tx.execute({
          sql: `UPDATE reading_enrollments SET reading_seconds=reading_seconds+?,
                  spoiler_lock_enabled=0 WHERE id=?`,
          args: [delta, enrollment.id],
        });
      }
      position = { ...progressFromRow(row), readingSeconds: n(row["reading_seconds"]) + delta };
    } else {
      position = await updatePosition(tx, actorId, input, now, delta);
      if (!position.ok) return position;
    }
    await writeReadingDays(tx, writes);
    const response = { ...position, outsideWindowSeconds };
    if (operationId)
      await tx.execute({
        sql: "INSERT INTO mobile_mutation_receipts(user_id,operation_id,digest,response_json,created_at) VALUES (?,?,?,?,?)",
        args: [actorId, operationId, digest, JSON.stringify(response), now.toISOString()],
      });
    return response;
  });
}

async function updatePosition(
  client: Reader,
  actorId: string,
  input: ProgressInput,
  now: Date,
  creditedSeconds = 0,
): Promise<ProgressSuccess | ReadingWriteFailure> {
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
  // chapters) while keeping `last_chapter_index` monotonic as the furthest progress marker.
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

  // Explicit progress replacement can rewind the resume pointer independently of visibility.
  const rewind =
    "(incoming.recorded_at >= enr.updated_at AND enr.current_chapter_index > incoming.chapter)";
  const result = await client.execute({
    sql: `WITH incoming(chapter, paragraph, cur_chapter, cur_paragraph, cur_ratio, completed, credited_seconds, recorded_at, server_now, stale_cutoff)
          AS (VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?))
          UPDATE reading_enrollments AS enr
             SET last_chapter_index = ${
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
                     ? `CASE WHEN ${rewind} THEN incoming.chapter ELSE enr.current_chapter_index END`
                     : isPositionUpdate
                       ? `CASE WHEN ${acceptPositionExpr} THEN incoming.cur_chapter ELSE enr.current_chapter_index END`
                       : `CASE WHEN incoming.chapter > enr.last_chapter_index THEN incoming.chapter ELSE enr.current_chapter_index END`
                 },
                 current_scroll_paragraph = ${
                   input.replaceCompleted === true
                     ? `CASE WHEN ${rewind} THEN 0 ELSE enr.current_scroll_paragraph END`
                     : isPositionUpdate
                       ? `CASE WHEN ${acceptPositionExpr} THEN incoming.cur_paragraph ELSE enr.current_scroll_paragraph END`
                       : `CASE WHEN incoming.chapter > enr.last_chapter_index
                            OR (incoming.chapter = enr.last_chapter_index AND incoming.recorded_at >= enr.updated_at)
                          THEN incoming.paragraph ELSE enr.current_scroll_paragraph END`
                 },
                 current_scroll_ratio = ${
                   input.replaceCompleted === true
                     ? `CASE WHEN ${rewind} THEN 0 ELSE enr.current_scroll_ratio END`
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
                 spoiler_lock_enabled = 0,
                 reading_seconds = enr.reading_seconds + incoming.credited_seconds,
                 updated_at = ${
                   input.replaceCompleted === true
                     ? "MAX(enr.updated_at, incoming.recorded_at)"
                     : isPositionUpdate
                       ? `CASE WHEN ${acceptPositionExpr} OR incoming.chapter >= enr.last_chapter_index
                            THEN MAX(enr.updated_at, incoming.server_now)
                            ELSE enr.updated_at END`
                       : `CASE WHEN incoming.chapter >= enr.last_chapter_index
                   THEN MAX(enr.updated_at, incoming.recorded_at)
                   ELSE enr.updated_at END`
                 }
            FROM reading_books b, incoming
           WHERE enr.book_id = b.id AND b.slug = ? AND ${readingLiveSql} AND enr.user_id = ?
             AND (b.total_chapters <= 0 OR (incoming.chapter <= b.total_chapters AND incoming.cur_chapter <= b.total_chapters))
          ${returning}`,
    args: [
      input.lastChapterIndex,
      Math.max(0, input.lastScrollParagraph),
      targetCurrentChapter,
      targetCurrentParagraph,
      targetCurrentRatio,
      JSON.stringify(input.completedChapterIndices),
      creditedSeconds,
      timestamp,
      serverNowIso,
      staleSessionCutoffIso,
      input.bookSlug,
      actorId,
    ],
  });
  const row = result.rows[0];
  if (!row) {
    const book = await findReadingBookBySlug(client, input.bookSlug);
    if (!book || !readingLive(book)) return failure("not_found", 404);
    if (
      book.total_chapters > 0 &&
      (input.lastChapterIndex > book.total_chapters || targetCurrentChapter > book.total_chapters)
    ) {
      return failure("invalid_input", 400);
    }
    return failure("not_enrolled", 403);
  }
  return progressFromRow(row);
}
function progressFromRow(row: Record<string, unknown>): ProgressSuccess {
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
    spoilerLockEnabled: false,
    updatedAt: s(row["updated_at"]),
  };
}
