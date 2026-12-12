import { hasGrant } from "../auth/management";
/**
 * P4 — 06 §5 askbox writes (D55 / I-06).
 *
 * A muted member can still submit: the row is written and the response is the
 * same as any other pending question, so a shadowban is never observable. The
 * mute is enforced on every read path (drawer, inbox, RSS, author profile).
 */
import { randomUUID } from "node:crypto";

import {
  cacheTag,
  type CacheTag,
  type AnswerAskboxItemInput,
  type SubmitAskboxQuestionInput,
} from "@powlshaw/contracts";

import { withWriteTransaction } from "../auth/identity.ts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db/index.ts";
import { realJudgeExistsSql } from "../events/judge-visibility.ts";
import { renderReviewBodyHtml } from "../reviews/write.ts";

export const ASKBOX_GLOBAL_HOURLY_LIMIT = 10;
export const ASKBOX_TARGET_DAILY_LIMIT = 3;

export type AskboxWriteErrorCode =
  | "invalid_input"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "version_conflict"
  | "anonymous_not_allowed"
  | "askbox_disabled";

export interface AskboxWriteFailure {
  readonly ok: false;
  readonly code: AskboxWriteErrorCode;
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly currentVersion?: number;
}

export interface SubmitAskboxQuestionSuccess {
  readonly ok: true;
  readonly itemRef: string;
  readonly status: "pending_private";
  readonly cacheTags: readonly CacheTag[];
}

export interface AnswerAskboxItemSuccess {
  readonly ok: true;
  readonly itemRef: string;
  readonly status: "answered_held" | "answered_public";
  readonly version: number;
  readonly cacheTags: readonly CacheTag[];
}

function failure(
  code: AskboxWriteErrorCode,
  status: number,
  extra: { retryAfterSeconds?: number; currentVersion?: number } = {},
): AskboxWriteFailure {
  return { ok: false, code, status, ...extra };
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
  readonly role: "member" | "curator" | "admin";
  readonly status: string;
  readonly is_active: number;
}

async function loadActor(
  tx: Pick<LibsqlClient, "execute">,
  actorId: string,
): Promise<ActorRow | null> {
  const result = await tx.execute({
    sql: "SELECT id,profile_nickname AS username, role, status, is_active FROM users WHERE id = ? LIMIT 1",
    args: [actorId],
  });
  const row = result.rows[0];
  if (!row) return null;
  if (s(row["status"]) !== "active" || n(row["is_active"]) !== 1) return null;
  return row as unknown as ActorRow;
}

async function resolveTarget(
  tx: Pick<LibsqlClient, "execute">,
  input: SubmitAskboxQuestionInput,
): Promise<
  | {
      ok: true;
      targetAuthorId: string | null;
      targetEventId: string | null;
      targetWorkId: string | null;
      authorSlug: string | null;
      eventSlug: string | null;
      workSlug: string | null;
      isAnonymous: boolean;
    }
  | AskboxWriteFailure
> {
  const isAnonymous = input.isAnonymous;
  if (input.scopeType === "author_room") {
    if (!input.targetAuthorSlug) return failure("invalid_input", 400);
    const result = await tx.execute({
      sql: `SELECT a.id,a.slug,a.askbox_enabled,a.askbox_allow_anonymous
 FROM authors a LEFT JOIN users u ON u.id=a.claimed_by_user_id
 WHERE (a.slug=? OR u.public_profile_slug=?) AND (u.id IS NULL OR (u.status='active' AND u.is_active=1))
 ORDER BY (a.id=u.askbox_author_id) DESC,a.created_at,a.id LIMIT 1`,
      args: [input.targetAuthorSlug, input.targetAuthorSlug],
    });
    const row = result.rows[0];
    if (!row) return failure("not_found", 404);
    if (n(row["askbox_enabled"]) !== 1) return failure("askbox_disabled", 403);
    if (isAnonymous && n(row["askbox_allow_anonymous"]) !== 1) {
      return failure("anonymous_not_allowed", 403);
    }
    return {
      ok: true,
      targetAuthorId: s(row["id"]),
      targetEventId: null,
      targetWorkId: null,
      authorSlug: s(row["slug"]),
      eventSlug: null,
      workSlug: null,
      isAnonymous,
    };
  }

  if (!input.targetEventSlug) return failure("invalid_input", 400);
  const event = await tx.execute({
    sql: "SELECT id, slug FROM events WHERE slug = ? AND taken_down_at IS NULL LIMIT 1",
    args: [input.targetEventSlug],
  });
  const eventRow = event.rows[0];
  if (!eventRow) return failure("not_found", 404);
  const eventId = s(eventRow["id"]);
  let workId: string | null = null;
  let workSlug: string | null = null;
  if (input.targetWorkSlug) {
    const work = await tx.execute({
      sql: `SELECT w.id, w.slug, w.visibility
              FROM works w
              JOIN event_submissions es ON es.work_id = w.id
             WHERE w.slug = ? AND es.event_id = ?
             LIMIT 1`,
      args: [input.targetWorkSlug, eventId],
    });
    const workRow = work.rows[0];
    if (!workRow) return failure("not_found", 404);
    if (s(workRow["visibility"]) !== "published") return failure("not_found", 404);
    workId = s(workRow["id"]);
    workSlug = s(workRow["slug"]);
  }
  return {
    ok: true,
    targetAuthorId: null,
    targetEventId: eventId,
    targetWorkId: workId,
    authorSlug: null,
    eventSlug: s(eventRow["slug"]),
    workSlug,
    isAnonymous,
  };
}

/**
 * Member question. Author-room scope targets one author; event-talk may target
 * the event itself or one submitted work, never both a work and an author.
 */
export async function submitAskboxQuestion(
  client: LibsqlClient,
  actorId: string,
  input: SubmitAskboxQuestionInput,
  now = new Date(),
): Promise<SubmitAskboxQuestionSuccess | AskboxWriteFailure> {
  return withWriteTransaction(client, async (tx) => {
    const actor = await loadActor(tx, actorId);
    if (actor === null) return failure("forbidden", 403);
    if (input.questionText.trim().length === 0 || input.questionText.length > 1000) {
      return failure("invalid_input", 400);
    }
    if (
      input.scopeType === "event_talk" &&
      input.targetWorkSlug !== null &&
      input.targetAuthorSlug !== null
    ) {
      return failure("invalid_input", 400);
    }

    let senderAuthorId: string | null = null;
    let senderName = actor.username;
    if (input.senderAuthorSlug) {
      const author = await tx.execute({
        sql: "SELECT id,display_name FROM authors WHERE slug = ? AND claimed_by_user_id = ? LIMIT 1",
        args: [input.senderAuthorSlug, actorId],
      });
      senderAuthorId = author.rows[0] ? s(author.rows[0]["id"]) : null;
      if (senderAuthorId === null) return failure("forbidden", 403);
      senderName = s(author.rows[0]?.["display_name"]);
    }

    const target = await resolveTarget(tx, input);
    if (!target.ok) return target;

    const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
    const global = await tx.execute({
      sql: "SELECT COUNT(*) AS n FROM askbox_items WHERE sender_user_id = ? AND created_at >= ?",
      args: [actorId, hourAgo],
    });
    if (n(global.rows[0]?.["n"]) >= ASKBOX_GLOBAL_HOURLY_LIMIT) {
      return failure("rate_limited", 429, { retryAfterSeconds: 3600 });
    }
    const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();
    const targetColumn =
      target.targetAuthorId !== null
        ? "target_author_id"
        : target.targetWorkId !== null
          ? "target_work_id"
          : "target_event_id";
    const targetValue = target.targetAuthorId ?? target.targetWorkId ?? target.targetEventId ?? "";
    const perTarget = await tx.execute({
      sql: `SELECT COUNT(*) AS n FROM askbox_items
             WHERE sender_user_id = ? AND ${targetColumn} = ? AND created_at >= ?`,
      args: [actorId, targetValue, dayAgo],
    });
    if (n(perTarget.rows[0]?.["n"]) >= ASKBOX_TARGET_DAILY_LIMIT) {
      return failure("rate_limited", 429, { retryAfterSeconds: 86_400 });
    }

    // Persist the same status and rate-limit history regardless of recipient mutes.
    // Each recipient's read path applies current mutes, so unmuting restores rows.
    const itemRef = randomUUID();
    await tx.execute({
      sql: `INSERT INTO askbox_items
              (id, scope_type, target_event_id, target_author_id, target_work_id,
               sender_user_id,sender_author_id, sender_display_name, is_anonymous, question_text,
               answer_markdown, answer_html, answered_by_id, version, status,
               answered_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 1, 'pending_private', NULL, ?)`,
      args: [
        itemRef,
        input.scopeType,
        target.targetEventId,
        target.targetAuthorId,
        target.targetWorkId,
        actorId,
        input.isAnonymous ? null : senderAuthorId,
        input.isAnonymous ? null : senderName,
        input.isAnonymous ? 1 : 0,
        input.questionText,
        now.toISOString(),
      ],
    });
    const tags: CacheTag[] = [cacheTag.feed(), cacheTag.home()];
    if (target.authorSlug !== null) tags.push(cacheTag.author(target.authorSlug));
    if (target.eventSlug !== null) tags.push(cacheTag.event(target.eventSlug));
    if (target.workSlug !== null) tags.push(cacheTag.work(target.workSlug));
    const merge = await mergePendingTagsInTransaction(tx, [...new Set(tags)], now);
    return { ok: true, itemRef, status: "pending_private", cacheTags: merge.requested };
  });
}

interface AnswerTargetRow {
  readonly id: string;
  readonly scope_type: "event_talk" | "author_room";
  readonly status: string;
  readonly version: number;
  readonly sender_user_id: string;
  readonly target_event_id: string | null;
  readonly target_author_id: string | null;
  readonly target_work_id: string | null;
  readonly event_slug: string | null;
  readonly event_status: string | null;
  readonly work_slug: string | null;
  readonly author_slug: string | null;
  readonly author_claimed_by: string | null;
  readonly author_askbox_enabled: number | null;
}

async function loadAnswerTarget(
  tx: Pick<LibsqlClient, "execute">,
  itemRef: string,
): Promise<AnswerTargetRow | null> {
  const result = await tx.execute({
    sql: `SELECT i.*, e.slug AS event_slug, e.status AS event_status,
                 w.slug AS work_slug, a.slug AS author_slug,
                 a.claimed_by_user_id AS author_claimed_by,
                 a.askbox_enabled AS author_askbox_enabled
            FROM askbox_items i
            LEFT JOIN events e ON e.id = i.target_event_id
            LEFT JOIN works w ON w.id = i.target_work_id
            LEFT JOIN authors a ON a.id = i.target_author_id
           WHERE i.id = ? AND (i.scope_type='author_room' OR (e.id IS NOT NULL AND e.taken_down_at IS NULL)) LIMIT 1`,
    args: [itemRef],
  });
  const row = result.rows[0];
  return row ? (row as unknown as AnswerTargetRow) : null;
}

async function canAnswer(
  tx: Pick<LibsqlClient, "execute">,
  item: AnswerTargetRow,
  actor: ActorRow,
): Promise<boolean> {
  if (item.scope_type === "author_room") {
    return item.author_claimed_by === actor.id;
  }
  if (await hasGrant(tx, actor.id, "events")) return true;
  if (item.target_event_id !== null) {
    // Alias-less `event_judges` rows are the `review_seconds` FK sentinel
    // created when a member writes or seconds a review; they are not judges.
    const judge = await tx.execute({
      sql: realJudgeExistsSql(),
      args: [item.target_event_id, actor.id],
    });
    if (judge.rows.length > 0) return true;
  }
  if (item.target_work_id !== null) {
    const owner = await tx.execute({
      sql: `SELECT 1 FROM work_authors wa JOIN authors a ON a.id = wa.author_id
             WHERE wa.work_id = ? AND a.claimed_by_user_id = ? LIMIT 1`,
      args: [item.target_work_id, actor.id],
    });
    if (owner.rows.length > 0) return true;
  }
  return false;
}

async function mutedForAnswerer(
  tx: Pick<LibsqlClient, "execute">,
  item: AnswerTargetRow,
  actorId: string,
): Promise<boolean> {
  if (item.target_author_id !== null) {
    const result = await tx.execute({
      sql: "SELECT 1 FROM askbox_mutes WHERE muted_user_id = ? AND author_id = ? LIMIT 1",
      args: [item.sender_user_id, item.target_author_id],
    });
    return result.rows.length > 0;
  }
  if (item.target_work_id === null) return false;

  // A work-target question reaches every credit independently. A coauthor
  // who muted the sender cannot answer from their inbox; another credit can.
  // Staff/judges without a matching credit act on the event, not on a pen name.
  const result = await tx.execute({
    sql: `SELECT COUNT(*) AS total, COUNT(m.author_id) AS muted
            FROM work_authors wa JOIN authors a ON a.id = wa.author_id
            LEFT JOIN askbox_mutes m ON m.author_id = wa.author_id AND m.muted_user_id = ?
           WHERE wa.work_id = ? AND a.claimed_by_user_id = ?`,
    args: [item.sender_user_id, item.target_work_id, actorId],
  });
  const total = n(result.rows[0]?.["total"]);
  return total > 0 && n(result.rows[0]?.["muted"]) === total;
}

/** Owner / staff answer. Event-talk answers stay held until the reveal. */
export async function answerAskboxItem(
  client: LibsqlClient,
  actorId: string,
  input: AnswerAskboxItemInput,
  now = new Date(),
): Promise<AnswerAskboxItemSuccess | AskboxWriteFailure> {
  return withWriteTransaction(client, async (tx) => {
    const actor = await loadActor(tx, actorId);
    if (actor === null) return failure("forbidden", 403);
    const item = await loadAnswerTarget(tx, input.itemRef);
    if (item === null) return failure("not_found", 404);
    if (item.status === "reported" || item.status === "archived_hidden") {
      return failure("not_found", 404);
    }
    if (!(await canAnswer(tx, item, actor))) return failure("forbidden", 403);
    if (await mutedForAnswerer(tx, item, actorId)) return failure("not_found", 404);
    if (item.author_askbox_enabled === 0 && item.scope_type === "author_room") {
      return failure("askbox_disabled", 403);
    }

    const isEventTalk = item.scope_type === "event_talk";
    const revealed = item.event_status === "talk" || item.event_status === "archived";
    const status = isEventTalk && !revealed ? "answered_held" : "answered_public";
    const version = item.version + 1;
    const updated = await tx.execute({
      sql: `UPDATE askbox_items
               SET answer_markdown = ?, answer_html = ?, answered_by_id = ?,
                   version = ?, status = ?, answered_at = ?
             WHERE id = ? AND version = ?`,
      args: [
        input.answerMarkdown,
        renderReviewBodyHtml(input.answerMarkdown),
        actorId,
        version,
        status,
        now.toISOString(),
        item.id,
        input.expectedVersion,
      ],
    });
    if (updated.rowsAffected === 0) {
      return failure("version_conflict", 409, { currentVersion: item.version });
    }

    const tags: CacheTag[] = [cacheTag.feed(), cacheTag.home()];
    if (item.author_slug !== null) tags.push(cacheTag.author(item.author_slug));
    if (item.event_slug !== null) tags.push(cacheTag.event(item.event_slug));
    if (item.work_slug !== null) tags.push(cacheTag.work(item.work_slug));
    if (item.target_work_id !== null && status === "answered_public") {
      // Work-target answers are also projected onto each eligible credit's page.
      const credits = await tx.execute({
        sql: `SELECT a.slug FROM work_authors wa JOIN authors a ON a.id = wa.author_id
               WHERE wa.work_id = ?`,
        args: [item.target_work_id],
      });
      for (const credit of credits.rows) tags.push(cacheTag.author(String(credit["slug"])));
    }
    const merge = await mergePendingTagsInTransaction(tx, [...new Set(tags)], now);
    return { ok: true, itemRef: item.id, status, version, cacheTags: merge.requested };
  });
}

export { failure as askboxWriteFailure };
