/**
 * P5.3 — 07 §3.3 / §4 R4 margin bubble writes (D07, D10, D49, D53, D75).
 *
 * Three polymorphic target types (`work` / `work_chapter` / `book_chapter`) share
 * one row shape. A whole-chapter note is the zero-migration sentinel
 * `paragraph_index = -1` (`CHAPTER_NOTE_PARAGRAPH_INDEX`): empty quotes, zero
 * offsets and a non-empty note, so `rebindTextAnchor` never fuzz-matches it to a
 * paragraph (`07 §4 R1`).
 *
 * Every book-chapter write re-enters the same spoiler / `taken_down` gate as the
 * reading room (`resolveBubbleTarget` -> `loadChapterAccess`). Replies and
 * reactions live in their own tables (`07 §4 R4`), so a concurrent burst can
 * never overwrite a JSON column; the reply counter is bumped by one atomic
 * `UPDATE ... replies_count = replies_count + 1`, and the reply itself is an
 * `INSERT ... SELECT` guarded on the parent row still being live.
 */
import { randomUUID } from "node:crypto";

import {
  cacheTag,
  CHAPTER_NOTE_PARAGRAPH_INDEX,
  formatVisibleDisplayName,
  type CacheTag,
  type CreateMarginBubbleInput,
  type ToggleBubbleReactionInput,
} from "@powlshaw/contracts";

import { enforceActionRateLimit } from "../auth/rate-limit.ts";
import { withWriteTransaction } from "../auth/identity.ts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db/index.ts";
import { READING_GATE_SQL, resolveBubbleTarget, type BubbleTarget } from "./permissions.ts";

type Reader = Pick<LibsqlClient, "execute">;

/** 07 §3.3 — interim body of a withdrawn bubble that still has replies. */
export const WITHDRAWN_BUBBLE_PLACEHOLDER = "[批注已撤回]";
export const BUBBLE_WRITE_LIMIT = 30;
export const BUBBLE_WRITE_WINDOW_MS = 10 * 60 * 1000;
export const BUBBLE_REPLY_LIMIT = 60;
export const BUBBLE_REPLY_WINDOW_MS = 10 * 60 * 1000;
export const BUBBLE_REPLY_MAX_LENGTH = 1000;
export const BUBBLE_NOTE_MAX_LENGTH = 1000;
export const BUBBLE_EXCERPT_MAX_LENGTH = 100;
const BUBBLE_REACTION_LIMIT = 120;

// mb denotes the row being created or interacted with. An inner enrollment
// join makes the concluded branch read-only, even if access changes after a precheck.
const BUBBLE_TARGET_WRITE_SQL = `(
  (mb.target_type = 'book_chapter' AND EXISTS (
    SELECT 1 FROM reading_chapters ch
    JOIN reading_books b ON b.id = ch.book_id
    JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = ?
    WHERE ch.id = mb.target_id AND ${READING_GATE_SQL}
  ))
  OR (mb.target_type = 'work' AND EXISTS (
    SELECT 1 FROM works w WHERE w.id = mb.target_id AND w.visibility IN ('published', 'members_only')
  ))
  OR (mb.target_type = 'work_chapter' AND EXISTS (
    SELECT 1 FROM work_chapters c JOIN works w ON w.id = c.work_id
    WHERE c.id = mb.target_id AND c.visibility IN ('published', 'members_only')
      AND w.visibility IN ('published', 'members_only')
  ))
)`;

const BUBBLE_INTERACTION_SQL = `
  (mb.user_id = ? OR mb.visibility = 'co_reading_shared') AND mb.note_text <> ?
  AND ${BUBBLE_TARGET_WRITE_SQL}`;

function interactionArgs(actorId: string): [string, string, string] {
  return [actorId, WITHDRAWN_BUBBLE_PLACEHOLDER, actorId];
}

export type BubbleWriteErrorCode =
  | "unauthorized"
  | "invalid_input"
  | "invalid_parent"
  | "not_found"
  | "taken_down"
  | "not_enrolled"
  | "spoiler_locked"
  | "forbidden"
  | "author_invalid"
  | "rate_limited";

export interface BubbleWriteFailure {
  readonly ok: false;
  readonly code: BubbleWriteErrorCode;
  readonly status: number;
  readonly retryAfterSeconds?: number;
}

export interface CreateMarginBubbleSuccess {
  readonly ok: true;
  readonly bubbleRef: string;
  readonly isChapterNote: boolean;
  readonly cacheTags: readonly CacheTag[];
}

export interface WithdrawMarginBubbleSuccess {
  readonly ok: true;
  readonly bubbleRef: string;
  /** `true` when the row survived as the `[批注已撤回]` placeholder. */
  readonly placeholder: boolean;
}

export interface AddMarginBubbleReplySuccess {
  readonly ok: true;
  readonly replyRef: string;
  readonly repliesCount: number;
}

export interface ToggleMarginBubbleReactionSuccess {
  readonly ok: true;
  readonly bubbleRef: string;
  readonly kind: "clever" | "agree";
  readonly added: boolean;
  readonly active: boolean;
  readonly cleverCount: number;
  readonly agreeCount: number;
}

function failure(
  code: BubbleWriteErrorCode,
  status: number,
  retryAfterSeconds?: number,
): BubbleWriteFailure {
  return retryAfterSeconds === undefined
    ? { ok: false, code, status }
    : { ok: false, code, status, retryAfterSeconds };
}

function s(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function n(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

interface ActorRow {
  readonly id: string;
  readonly profileNickname: string;
  readonly status: string;
  readonly is_active: number;
}

/**
 * `work` target gate (`07 §4 R4`): only a publicly viewable work accepts bubbles.
 * `works.visibility` uses `published` / `members_only` (04 §5.1); any other state
 * (`draft` / `pending_review` / `submitted_sealed`) stays closed to co-readers.
 */
async function loadActiveActor(tx: Reader, actorId: string): Promise<ActorRow | null> {
  const result = await tx.execute({
    sql: "SELECT id, profile_nickname, status, is_active FROM users WHERE id = ? LIMIT 1",
    args: [actorId],
  });
  const row = result.rows[0];
  if (!row) return null;
  if (s(row["status"]) !== "active" || n(row["is_active"]) !== 1) return null;
  return {
    id: s(row["id"]),
    profileNickname: formatVisibleDisplayName(
      row["profile_nickname"] === null ? null : s(row["profile_nickname"]),
      "共读成员",
    ),
    status: s(row["status"]),
    is_active: n(row["is_active"]),
  };
}

/**
 * Resolves the optional pen name. The actor must own the author row; the
 * display name shown to co-readers is the pen name or public nickname, never the raw username.
 */
async function resolvePenName(
  tx: Reader,
  actor: ActorRow,
  authorSlug: string | null,
  enrollmentAuthorId: string | null = null,
): Promise<{ ok: true; authorId: string | null; displayName: string } | BubbleWriteFailure> {
  const authorRef = authorSlug ?? enrollmentAuthorId;
  if (authorRef === null) {
    return { ok: true, authorId: null, displayName: actor.profileNickname };
  }
  const result = await tx.execute({
    sql: `SELECT id, display_name FROM authors WHERE ${authorSlug === null ? "id" : "slug"} = ? AND claimed_by_user_id = ? LIMIT 1`,
    args: [authorRef, actor.id],
  });
  const row = result.rows[0];
  if (!row) return failure("author_invalid", 403);
  const displayName = s(row["display_name"]).trim();
  if (displayName.length === 0) return failure("author_invalid", 403);
  return { ok: true, authorId: s(row["id"]), displayName };
}

interface BubbleRow {
  readonly id: string;
  readonly target_type: "work" | "work_chapter" | "book_chapter";
  readonly target_id: string;
  readonly user_id: string;
  readonly author_id: string | null;
  readonly display_name: string;
  readonly chapter_note: number;
  readonly note_text: string;
  readonly replies_count: number;
}

async function loadBubble(
  tx: Reader,
  bubbleRef: string,
  viewerId: string | null = null,
): Promise<BubbleRow | null> {
  const result = await tx.execute({
    sql: `SELECT id, target_type, target_id, user_id, author_id, display_name,
                 note_text, replies_count,
                 CASE WHEN paragraph_index < 0 THEN 1 ELSE 0 END AS chapter_note
            FROM margin_bubbles WHERE id = ?
               AND (? IS NULL OR user_id = ? OR visibility = 'co_reading_shared') LIMIT 1`,
    args: [bubbleRef, viewerId, viewerId],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: s(row["id"]),
    target_type: s(row["target_type"]) as BubbleRow["target_type"],
    target_id: s(row["target_id"]),
    user_id: s(row["user_id"]),
    author_id: row["author_id"] === null ? null : s(row["author_id"]),
    display_name: s(row["display_name"]),
    chapter_note: n(row["chapter_note"]),
    note_text: s(row["note_text"]),
    replies_count: n(row["replies_count"]),
  };
}

interface BubbleChapterContext {
  readonly enrollmentAuthorId: string | null;
  readonly bookSlug: string;
  readonly chapterIndex: number;
}

function interactionAuthorId(
  actorId: string,
  bubble: BubbleRow,
  chapter: BubbleChapterContext | null,
): string | null {
  // Address one's own bubble from its pen, even if enrollment used the main identity.
  const bubbleAuthorId = bubble.user_id === actorId ? bubble.author_id : null;
  return bubbleAuthorId ?? chapter?.enrollmentAuthorId ?? null;
}

/**
 * Shared read gate for existing bubbles: the target must still be readable for
 * this actor. Every target type (including `work`) re-runs the same visibility
 * and spoiler / `taken_down` checks through `resolveBubbleTarget`.
 */
async function resolveBubbleReadContext(
  client: Reader,
  actorId: string,
  bubble: BubbleRow,
): Promise<{ ok: true; chapter: BubbleChapterContext | null } | BubbleWriteFailure> {
  const resolved = await resolveBubbleTarget(client, actorId, bubble.target_type, bubble.target_id);
  if (!resolved.ok) {
    const reason = resolved.reason;
    if (reason === "taken_down") return failure("taken_down", 404);
    if (reason === "spoiler_locked") return failure("spoiler_locked", 403);
    if (reason === "not_enrolled") return failure("not_enrolled", 403);
    if (reason === "login_required") return failure("unauthorized", 401);
    if (reason === "forbidden") return failure("forbidden", 403);
    return failure("not_found", 404);
  }
  const book = resolved.target.book;
  const chapter = resolved.target.chapter;
  if (book === undefined || chapter === undefined) return { ok: true, chapter: null };
  if (!chapter.isEnrolled) return failure("not_enrolled", 403);
  return {
    ok: true,
    chapter: {
      bookSlug: book.slug,
      chapterIndex: chapter.chapterIndex,
      enrollmentAuthorId: chapter.enrollmentAuthorId,
    },
  };
}

/**
 * 07 §3.3 / §4 R1 — creates a margin bubble on any of the three targets.
 *
 * `book_chapter` targets are only writable by enrolled members: the concluded
 * read-only branch widens reading, never writing (`canWriteBubbles`). The
 * schema-level checks (chapter-note sentinel, quote/offset pairing) are re-run
 * here so a direct service call cannot bypass `createMarginBubbleInputSchema`.
 */
export async function createMarginBubble(
  client: LibsqlClient,
  actorId: string,
  input: CreateMarginBubbleInput,
  now = new Date(),
): Promise<CreateMarginBubbleSuccess | BubbleWriteFailure> {
  const noteText = typeof input.noteText === "string" ? input.noteText : "";
  if (noteText.length > BUBBLE_NOTE_MAX_LENGTH) return failure("invalid_input", 400);
  const paragraphIndex = input.paragraphIndex;
  if (paragraphIndex < 0) {
    if (paragraphIndex !== CHAPTER_NOTE_PARAGRAPH_INDEX) return failure("invalid_input", 400);
    if (
      input.quoteExact !== "" ||
      input.quotePrefix !== "" ||
      input.quoteSuffix !== "" ||
      input.charOffsetStart !== 0 ||
      input.charOffsetEnd !== 0
    ) {
      return failure("invalid_input", 400);
    }
    if (noteText.trim().length === 0) return failure("invalid_input", 400);
  } else {
    if (input.quoteExact.length === 0) return failure("invalid_input", 400);
    if (input.charOffsetEnd <= input.charOffsetStart) return failure("invalid_input", 400);
  }

  const actor = await loadActiveActor(client, actorId);
  if (actor === null) return failure("unauthorized", 401);

  const resolved = await resolveBubbleTarget(client, actorId, input.targetType, input.targetRef);
  if (!resolved.ok) {
    const reason = resolved.reason;
    if (reason === "taken_down") return failure("taken_down", 404);
    if (reason === "spoiler_locked") return failure("forbidden", 403);
    if (reason === "not_enrolled") return failure("not_enrolled", 403);
    if (reason === "login_required") return failure("unauthorized", 401);
    if (reason === "forbidden") return failure("forbidden", 403);
    return failure("not_found", 404);
  }
  const target: BubbleTarget = resolved.target;

  let cacheTags: readonly CacheTag[] = [];
  if (target.targetType === "book_chapter") {
    const book = target.book;
    if (book === undefined) return failure("not_found", 404);
    if (!target.chapter?.isEnrolled) return failure("not_enrolled", 403);
    cacheTags = [cacheTag.reading(book.slug)];
  }

  const pen = await resolvePenName(
    client,
    actor,
    input.authorSlug ?? null,
    target.chapter?.enrollmentAuthorId,
  );
  if (!pen.ok) return pen;

  const limit = await enforceActionRateLimit(client, {
    scopeKey: `bubble_write:${actorId}`,
    actionType: "bubble_write",
    limit: BUBBLE_WRITE_LIMIT,
    windowMs: BUBBLE_WRITE_WINDOW_MS,
    now,
  });
  if (!limit.allowed) return failure("rate_limited", 429, limit.retryAfterSeconds);

  const bubbleRef = randomUUID();
  const stamp = now.toISOString();
  const insert = {
    sql: `WITH mb(target_type, target_id) AS (VALUES (?, ?))
          INSERT INTO margin_bubbles
            (id, target_type, target_id, user_id, author_id, display_name, quote_exact,
             quote_prefix, quote_suffix, paragraph_index, char_offset_start, char_offset_end,
             note_text, visibility, replies_count, created_at, updated_at)
          SELECT ?, mb.target_type, mb.target_id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?
            FROM mb WHERE ${BUBBLE_TARGET_WRITE_SQL}`,
    args: [
      target.targetType,
      target.targetId,
      bubbleRef,
      actorId,
      pen.authorId,
      pen.displayName,
      input.quoteExact,
      input.quotePrefix,
      input.quoteSuffix,
      paragraphIndex,
      input.charOffsetStart,
      input.charOffsetEnd,
      noteText,
      input.visibility,
      stamp,
      stamp,
      actorId,
    ],
  };
  const inserted =
    cacheTags.length === 0
      ? await client.execute(insert)
      : await withWriteTransaction(client, async (tx) => {
          const result = await tx.execute(insert);
          if (result.rowsAffected === 1) await mergePendingTagsInTransaction(tx, cacheTags, now);
          return result;
        });
  if (inserted.rowsAffected !== 1) return failure("not_found", 404);

  const isChapterNote =
    target.targetType === "book_chapter" && paragraphIndex === CHAPTER_NOTE_PARAGRAPH_INDEX;
  return { ok: true, bubbleRef, isChapterNote, cacheTags };
}

/**
 * `07 §4 R4` — withdraw. A bubble with another member’s reply keeps its anchors but
 * swaps its body for `[批注已撤回]`; otherwise the bubble is deleted outright and
 * the ON DELETE CASCADE clears reactions.
 */
export async function withdrawMarginBubble(
  client: LibsqlClient,
  actorId: string,
  bubbleRef: string,
  now = new Date(),
): Promise<WithdrawMarginBubbleSuccess | BubbleWriteFailure> {
  const actor = await loadActiveActor(client, actorId);
  if (actor === null) return failure("unauthorized", 401);
  const bubble = await loadBubble(client, bubbleRef);
  if (bubble === null) return failure("not_found", 404);
  if (bubble.user_id !== actorId) return failure("forbidden", 403);

  const limit = await enforceActionRateLimit(client, {
    scopeKey: `bubble_withdraw:${actorId}`,
    actionType: "bubble_withdraw",
    limit: BUBBLE_WRITE_LIMIT,
    windowMs: BUBBLE_WRITE_WINDOW_MS,
    now,
  });
  if (!limit.allowed) return failure("rate_limited", 429, limit.retryAfterSeconds);

  return withWriteTransaction(client, async (tx) => {
    const current = await loadBubble(tx, bubbleRef);
    if (!current) return failure("not_found", 404);
    if (current.user_id !== actorId) return failure("forbidden", 403);
    const context = await resolveBubbleReadContext(tx, actorId, current);
    if (!context.ok) return context;
    if (current.note_text === WITHDRAWN_BUBBLE_PLACEHOLDER) {
      return { ok: true, bubbleRef, placeholder: true };
    }

    const deleted = await tx.execute({
      sql: `DELETE FROM margin_bubbles
             WHERE id = ? AND user_id = ?
               AND NOT EXISTS (SELECT 1 FROM margin_bubble_replies r
                  WHERE r.bubble_id = margin_bubbles.id AND r.user_id <> margin_bubbles.user_id)
             RETURNING visibility`,
      args: [bubbleRef, actorId],
    });
    const removed = deleted.rows[0];
    const changed =
      removed ??
      (
        await tx.execute({
          sql: `UPDATE margin_bubbles SET note_text = ?, updated_at = MAX(updated_at, ?)
             WHERE id = ? AND user_id = ? RETURNING visibility`,
          args: [WITHDRAWN_BUBBLE_PLACEHOLDER, now.toISOString(), bubbleRef, actorId],
        })
      ).rows[0];
    if (!changed) return failure("not_found", 404);
    if (changed["visibility"] === "co_reading_shared" && context.chapter) {
      await mergePendingTagsInTransaction(tx, [cacheTag.reading(context.chapter.bookSlug)], now);
    }
    return { ok: true, bubbleRef, placeholder: !removed };
  });
}

async function loadWorkReplyUrl(client: Reader, bubble: BubbleRow): Promise<string | null> {
  if (bubble.target_type === "work_chapter") {
    const result = await client.execute({
      sql: `SELECT w.slug AS work_slug, c.slug AS chapter_slug
              FROM work_chapters c JOIN works w ON w.id = c.work_id
             WHERE c.id = ? LIMIT 1`,
      args: [bubble.target_id],
    });
    const row = result.rows[0];
    if (!row) return null;
    return `/works/${s(row["work_slug"])}/${s(row["chapter_slug"])}`;
  }
  if (bubble.target_type !== "work") return null;
  const result = await client.execute({
    sql: "SELECT slug FROM works WHERE id = ? LIMIT 1",
    args: [bubble.target_id],
  });
  const row = result.rows[0];
  return row ? `/works/${s(row["slug"])}` : null;
}

/**
 * `07 §4 R4` — reply to a shared bubble (or one's own private bubble), optionally
 * nested under an existing reply in the same bubble.
 *
 * Rechecks visibility in the atomic reply/counter/notification batch.
 */
export async function addMarginBubbleReply(
  client: LibsqlClient,
  actorId: string,
  bubbleRef: string,
  contentText: string,
  now = new Date(),
  parentReplyRef: string | null = null,
): Promise<AddMarginBubbleReplySuccess | BubbleWriteFailure> {
  const text = typeof contentText === "string" ? contentText : "";
  if (text.trim().length === 0 || text.length > BUBBLE_REPLY_MAX_LENGTH) {
    return failure("invalid_input", 400);
  }
  let normalizedParentReplyId: string | null = null;
  if (parentReplyRef !== null && parentReplyRef !== undefined) {
    if (typeof parentReplyRef !== "string" || parentReplyRef.trim().length === 0) {
      return failure("invalid_parent", 400);
    }
    normalizedParentReplyId = parentReplyRef.trim();
  }

  const actor = await loadActiveActor(client, actorId);
  if (actor === null) return failure("unauthorized", 401);
  const bubble = await loadBubble(client, bubbleRef, actorId);
  if (bubble === null) return failure("not_found", 404);
  if (bubble.note_text === WITHDRAWN_BUBBLE_PLACEHOLDER) return failure("forbidden", 403);

  const context = await resolveBubbleReadContext(client, actorId, bubble);
  if (!context.ok) return context;

  let parentReply: { id: string; userId: string; authorId: string | null } | null = null;
  if (normalizedParentReplyId !== null) {
    const parentRow = (
      await client.execute({
        sql: `SELECT id, user_id, author_id
                FROM margin_bubble_replies
               WHERE id = ? AND bubble_id = ?
               LIMIT 1`,
        args: [normalizedParentReplyId, bubble.id],
      })
    ).rows[0];
    if (!parentRow) return failure("invalid_parent", 400);
    parentReply = {
      id: s(parentRow["id"]),
      userId: s(parentRow["user_id"]),
      authorId: parentRow["author_id"] === null ? null : s(parentRow["author_id"]),
    };
  }

  const pen = await resolvePenName(
    client,
    actor,
    null,
    interactionAuthorId(actorId, bubble, context.chapter),
  );
  if (!pen.ok) return pen;

  const limit = await enforceActionRateLimit(client, {
    scopeKey: `bubble_reply:${actorId}`,
    actionType: "bubble_reply",
    limit: BUBBLE_REPLY_LIMIT,
    windowMs: BUBBLE_REPLY_WINDOW_MS,
    now,
  });
  if (!limit.allowed) return failure("rate_limited", 429, limit.retryAfterSeconds);

  const replyRef = randomUUID();
  const stamp = now.toISOString();
  const shouldNotifyBubbleOwner = bubble.user_id !== actorId;
  const shouldNotifyParentAuthor =
    parentReply !== null && parentReply.userId !== actorId && parentReply.userId !== bubble.user_id;
  let targetUrl: string | null = null;
  if (shouldNotifyBubbleOwner || shouldNotifyParentAuthor) {
    const chapter = context.chapter;
    targetUrl = chapter
      ? `/reading/${chapter.bookSlug}/${chapter.chapterIndex}`
      : await loadWorkReplyUrl(client, bubble);
  }

  const statements = [
    {
      sql: `INSERT INTO margin_bubble_replies
              (id, bubble_id, parent_reply_id, user_id, author_id, display_name, content_text, created_at)
            SELECT ?, mb.id, ?, ?, ?, ?, ?, ? FROM margin_bubbles mb
             WHERE mb.id = ? AND ${BUBBLE_INTERACTION_SQL}`,
      args: [
        replyRef,
        parentReply?.id ?? null,
        actorId,
        pen.authorId,
        pen.displayName,
        text,
        stamp,
        bubble.id,
        ...interactionArgs(actorId),
      ],
    },
    {
      sql: `UPDATE margin_bubbles SET replies_count = replies_count + 1, updated_at = MAX(updated_at, ?)
             WHERE id = ? AND EXISTS (SELECT 1 FROM margin_bubble_replies WHERE id = ? AND bubble_id = margin_bubbles.id)
            RETURNING replies_count`,
      args: [stamp, bubble.id, replyRef],
    },
  ];
  if (targetUrl !== null && shouldNotifyBubbleOwner) {
    statements.push({
      sql: `INSERT INTO notifications
              (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
               target_id, target_url, excerpt, created_at, read_at)
            SELECT ?, mb.user_id, mb.author_id, 'bubble_replied', r.display_name, 'bubble',
                   mb.id, ?, ?, r.created_at, NULL
              FROM margin_bubble_replies r JOIN margin_bubbles mb ON mb.id = r.bubble_id
             WHERE r.id = ? AND mb.user_id <> r.user_id`,
      args: [randomUUID(), targetUrl, text.slice(0, BUBBLE_EXCERPT_MAX_LENGTH), replyRef],
    });
  }
  if (targetUrl !== null && shouldNotifyParentAuthor && parentReply !== null) {
    statements.push({
      sql: `INSERT INTO notifications
              (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
               target_id, target_url, excerpt, created_at, read_at)
            SELECT ?, pr.user_id, pr.author_id, 'bubble_replied', r.display_name, 'bubble',
                   mb.id, ?, ?, r.created_at, NULL
              FROM margin_bubble_replies r
              JOIN margin_bubble_replies pr ON pr.id = r.parent_reply_id
              JOIN margin_bubbles mb ON mb.id = r.bubble_id
             WHERE r.id = ? AND pr.user_id <> r.user_id AND pr.user_id <> mb.user_id`,
      args: [randomUUID(), targetUrl, text.slice(0, BUBBLE_EXCERPT_MAX_LENGTH), replyRef],
    });
  }
  // A reply, counter and notification either commit together or not at all.
  const [inserted, bumped] = await client.batch(statements, "write");
  if (inserted?.rowsAffected !== 1) return failure("not_found", 404);
  return { ok: true, replyRef, repliesCount: n(bumped?.rows[0]?.["replies_count"]) };
}

/**
 * `07 §3.3` — `〔妙批〕` / `〔同感〕` light reactions. `UNIQUE(bubble_id, user_id,
 * kind)` makes both directions idempotent; counts are read back in the same
 * transaction so the response is never stale.
 */
export async function toggleMarginBubbleReaction(
  client: LibsqlClient,
  actorId: string,
  input: ToggleBubbleReactionInput,
  now = new Date(),
): Promise<ToggleMarginBubbleReactionSuccess | BubbleWriteFailure> {
  const bubbleRef = typeof input.bubbleRef === "string" ? input.bubbleRef : "";
  if (bubbleRef.length === 0) return failure("invalid_input", 400);
  if (input.kind !== "clever" && input.kind !== "agree") return failure("invalid_input", 400);
  if (input.action !== "add" && input.action !== "remove") return failure("invalid_input", 400);
  const kind = input.kind;
  const action = input.action;

  const actor = await loadActiveActor(client, actorId);
  if (actor === null) return failure("unauthorized", 401);
  const bubble = await loadBubble(client, bubbleRef, actorId);
  if (bubble === null) return failure("not_found", 404);

  const context = await resolveBubbleReadContext(client, actorId, bubble);
  if (!context.ok) return context;

  if (bubble.note_text === WITHDRAWN_BUBBLE_PLACEHOLDER) return failure("forbidden", 403);

  const pen = await resolvePenName(
    client,
    actor,
    null,
    interactionAuthorId(actorId, bubble, context.chapter),
  );
  if (!pen.ok) return pen;

  const limit = await enforceActionRateLimit(client, {
    scopeKey: `bubble_reaction:${actorId}`,
    actionType: "bubble_reaction",
    limit: BUBBLE_REACTION_LIMIT,
    windowMs: BUBBLE_WRITE_WINDOW_MS,
    now,
  });
  if (!limit.allowed) return failure("rate_limited", 429, limit.retryAfterSeconds);

  const mutation =
    action === "add"
      ? {
          sql: `INSERT INTO margin_bubble_reactions (id, bubble_id, user_id, display_name, kind, created_at)
              SELECT ?, mb.id, ?, ?, ?, ? FROM margin_bubbles mb
               WHERE mb.id = ? AND ${BUBBLE_INTERACTION_SQL}
              ON CONFLICT(bubble_id, user_id, kind) DO NOTHING`,
          args: [
            randomUUID(),
            actorId,
            pen.displayName,
            kind,
            now.toISOString(),
            bubble.id,
            ...interactionArgs(actorId),
          ],
        }
      : {
          sql: `DELETE FROM margin_bubble_reactions WHERE bubble_id = ? AND user_id = ? AND kind = ?
                AND EXISTS (SELECT 1 FROM margin_bubbles mb
                             WHERE mb.id = ? AND ${BUBBLE_INTERACTION_SQL})`,
          args: [bubble.id, actorId, kind, bubble.id, ...interactionArgs(actorId)],
        };
  const [write, counts] = await client.batch(
    [
      mutation,
      {
        sql: `SELECT SUM(CASE WHEN r.kind = 'clever' THEN 1 ELSE 0 END) AS clever,
                 SUM(CASE WHEN r.kind = 'agree' THEN 1 ELSE 0 END) AS agree,
                  COALESCE(MAX(r.user_id = ? AND r.kind = ?), 0) AS active
            FROM margin_bubbles mb LEFT JOIN margin_bubble_reactions r ON r.bubble_id = mb.id
           WHERE mb.id = ? AND ${BUBBLE_INTERACTION_SQL}
           GROUP BY mb.id`,
        args: [actorId, kind, bubble.id, ...interactionArgs(actorId)],
      },
    ],
    "write",
  );
  const row = counts?.rows[0];
  if (!row) return failure("not_found", 404);
  return {
    ok: true,
    bubbleRef: bubble.id,
    kind,
    added: action === "add" && write?.rowsAffected === 1,
    active: n(row["active"]) === 1,
    cleverCount: n(row["clever"]),
    agreeCount: n(row["agree"]),
  };
}
