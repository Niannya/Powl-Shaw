/**
 * P5.3 — 07 §3.3 co-reading bubble list for one chapter.
 *
 * The list obeys the same gate as the chapter page (`loadChapterAccess`, the
 * I-08 double branch): a spoiler-locked chapter returns `spoiler_locked` and a
 * `taken_down` book returns `taken_down`, byte-for-byte like the reading room.
 *
 * Visibility: only `co_reading_shared` rows are shown to other members; a
 * `private_self` row is visible to its owner alone. Whole-chapter notes
 * (`paragraph_index = -1`) are ordinary rows of the same list, flagged as
 * `isChapterNote` so the drawer can pin them into the dedicated slot.
 *
 * Reads are batched — every bubble, every reaction and every set of replies for
 * the whole chapter arrive in a fixed number of statements, never one per row —
 * and `user_id` never leaves this module: ownership is reduced to `isMine`.
 */
import { CHAPTER_NOTE_PARAGRAPH_INDEX, type MarginBubbleViewDto } from "@powlshaw/contracts";

import { loadPublicBadgesForRows, type PublicAccountBadge } from "../auth/public-badges.ts";
import type { LibsqlClient } from "../db/index.ts";
import { WITHDRAWN_BUBBLE_PLACEHOLDER } from "./bubbles.ts";
import {
  findEnrollment,
  findReadingBookBySlug,
  loadChapterAccess,
  parseCompletedIndices,
  READING_GATE_SQL,
  type ReadingDenial,
} from "./permissions.ts";

type Reader = Pick<LibsqlClient, "execute" | "batch">;

export type BubbleListErrorCode =
  Exclude<ReadingDenial, "forbidden" | "login_required"> | "invalid_input";

export interface BubbleListFailure {
  readonly ok: false;
  readonly code: BubbleListErrorCode;
  readonly status: number;
}

export interface BubbleListSuccess {
  readonly ok: true;
  readonly bubbles: readonly MarginBubbleViewDto[];
}

function failure(code: BubbleListErrorCode, status: number): BubbleListFailure {
  return { ok: false, code, status };
}

function s(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function n(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

const READABLE_BUBBLES = `
  JOIN reading_chapters ch ON m.target_type = 'book_chapter' AND ch.id = m.target_id
  JOIN reading_books b ON b.id = ch.book_id
  LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = ?`;
const BUBBLE_VISIBILITY = `ch.id = ? AND ${READING_GATE_SQL}
  AND (m.visibility = 'co_reading_shared' OR m.user_id = ?)`;

/**
 * Every gate denial the list can surface. `forbidden` is the catch-all denial for
 * a closed target and maps to 403; `login_required` is impossible for a reader
 * already holding a session, so it folds into `not_found` instead of leaking.
 */
const GATE_DENIAL: Readonly<Record<ReadingDenial, BubbleListErrorCode>> = Object.freeze({
  not_found: "not_found",
  taken_down: "taken_down",
  login_required: "not_found",
  not_enrolled: "not_enrolled",
  spoiler_locked: "spoiler_locked",
  forbidden: "not_found",
});

export interface ListMarginBubblesQuery {
  readonly bookSlug: string;
  readonly chapterIndex: number;
}

interface BubbleRow {
  readonly id: string;
  readonly display_name: string;
  readonly author_slug: string | null;
  readonly author_id: string | null;
  readonly user_id: string;
  readonly visibility: "co_reading_shared" | "private_self";
  readonly paragraph_index: number;
  readonly char_offset_start: number;
  readonly char_offset_end: number;
  readonly quote_exact: string;
  readonly quote_prefix: string;
  readonly quote_suffix: string;
  readonly note_text: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ReactionRow {
  readonly bubble_id: string;
  readonly user_id: string;
  readonly display_name: string;
  readonly kind: "clever" | "agree";
}

interface ReplyRow {
  readonly id: string;
  readonly bubble_id: string;
  readonly parent_reply_id: string | null;
  readonly user_id: string;
  readonly display_name: string;
  readonly author_slug: string | null;
  readonly author_id: string | null;
  readonly content_text: string;
  readonly created_at: string;
}

/**
 * Lists every bubble anchored to one chapter of one book. `actorId === null`
 * short-circuits at the gate (`login_required`) — bubbles are never public.
 */
export async function listMarginBubbles(
  client: Reader,
  actorId: string | null,
  query: ListMarginBubblesQuery,
): Promise<BubbleListSuccess | BubbleListFailure> {
  if (!Number.isInteger(query.chapterIndex)) return failure("invalid_input", 400);
  const book = await findReadingBookBySlug(client, query.bookSlug);
  if (book === null) return failure("not_found", 404);
  if (book.status === "taken_down") return failure("taken_down", 404);

  const lookup = await loadChapterAccess(client, book.id, actorId, query.chapterIndex);
  if (!lookup.ok) {
    const reason = lookup.reason;
    if (reason === "taken_down" || reason === "not_found") return failure(GATE_DENIAL[reason], 404);
    return failure(GATE_DENIAL[reason], 403);
  }

  return loadTargetBubbles(client, actorId, "book_chapter", lookup.chapter.id);
}

export async function listWorkMarginBubbles(
  client: Reader,
  actorId: string,
  targetType: "work" | "work_chapter",
  targetId: string,
): Promise<MarginBubbleViewDto[]> {
  const result = await loadTargetBubbles(client, actorId, targetType, targetId);
  return result.ok ? [...result.bubbles] : [];
}

async function loadTargetBubbles(
  client: Reader,
  actorId: string | null,
  targetType: "work" | "work_chapter" | "book_chapter",
  targetId: string,
): Promise<BubbleListSuccess> {
  const bookChapter = targetType === "book_chapter";
  const readableBubbles = bookChapter
    ? READABLE_BUBBLES
    : `LEFT JOIN work_chapters c ON m.target_type = 'work_chapter' AND c.id = m.target_id
       JOIN works w ON w.id = COALESCE(c.work_id, m.target_id)`;
  const visibility = bookChapter
    ? BUBBLE_VISIBILITY
    : `m.target_type = ? AND m.target_id = ?
       AND w.visibility IN ('published', 'members_only')
       AND (m.target_type = 'work' OR c.visibility IN ('published', 'members_only'))
       AND (m.visibility = 'co_reading_shared' OR m.user_id = ?)`;
  const gateArgs = bookChapter ? [actorId, targetId, actorId] : [targetType, targetId, actorId];
  const order = bookChapter
    ? `(CASE WHEN ch.id = ? THEN 0 ELSE 1 END), m.paragraph_index ASC`
    : "m.paragraph_index ASC";
  const [rows, reactionResult, replyResult] = await client.batch(
    [
      {
        sql: `SELECT m.id, m.display_name, m.user_id, m.visibility, m.paragraph_index,
                   m.char_offset_start, m.char_offset_end, m.quote_exact, m.quote_prefix,
                   m.quote_suffix, m.note_text, m.created_at, m.updated_at, a.slug AS author_slug,
                   a.id AS author_id
              FROM margin_bubbles m ${readableBubbles}
              LEFT JOIN authors a ON a.id = m.author_id
             WHERE ${visibility}
             ORDER BY ${order}, m.created_at ASC, m.id ASC`,
        args: bookChapter ? [...gateArgs, CHAPTER_NOTE_PARAGRAPH_INDEX] : gateArgs,
      },
      {
        sql: `SELECT r.bubble_id, r.user_id, r.display_name, r.kind
              FROM margin_bubbles m ${readableBubbles}
              JOIN margin_bubble_reactions r ON r.bubble_id = m.id
             WHERE ${visibility}
             ORDER BY r.created_at ASC, r.id ASC`,
        args: gateArgs,
      },
      {
        sql: `SELECT r.id, r.bubble_id, r.parent_reply_id, r.user_id, r.display_name, r.content_text, r.created_at,
                   a.slug AS author_slug, a.id AS author_id
              FROM margin_bubbles m ${readableBubbles}
              JOIN margin_bubble_replies r ON r.bubble_id = m.id
              LEFT JOIN authors a ON a.id = r.author_id
             WHERE ${visibility}
             ORDER BY r.created_at ASC, r.id ASC`,
        args: gateArgs,
      },
    ],
    "read",
  );

  const bubbles: BubbleRow[] = (rows?.rows ?? []).map((row) => ({
    id: s(row["id"]),
    display_name: s(row["display_name"]),
    author_slug: row["author_slug"] === null ? null : s(row["author_slug"]),
    author_id: row["author_id"] === null ? null : s(row["author_id"]),
    user_id: s(row["user_id"]),
    visibility: s(row["visibility"]) === "private_self" ? "private_self" : "co_reading_shared",
    paragraph_index: n(row["paragraph_index"]),
    char_offset_start: n(row["char_offset_start"]),
    char_offset_end: n(row["char_offset_end"]),
    quote_exact: s(row["quote_exact"]),
    quote_prefix: s(row["quote_prefix"]),
    quote_suffix: s(row["quote_suffix"]),
    note_text: s(row["note_text"]),
    created_at: s(row["created_at"]),
    updated_at: s(row["updated_at"]),
  }));
  if (bubbles.length === 0) return { ok: true, bubbles: [] };

  const reactions: ReactionRow[] = (reactionResult?.rows ?? []).map((row) => ({
    bubble_id: s(row["bubble_id"]),
    user_id: s(row["user_id"]),
    display_name: s(row["display_name"]),
    kind: s(row["kind"]) === "agree" ? "agree" : "clever",
  }));
  const replyRows: ReplyRow[] = (replyResult?.rows ?? []).map((row) => ({
    id: s(row["id"]),
    bubble_id: s(row["bubble_id"]),
    parent_reply_id:
      row["parent_reply_id"] === null || row["parent_reply_id"] === undefined
        ? null
        : s(row["parent_reply_id"]),
    user_id: s(row["user_id"]),
    display_name: s(row["display_name"]),
    author_slug: row["author_slug"] === null ? null : s(row["author_slug"]),
    author_id: row["author_id"] === null ? null : s(row["author_id"]),
    content_text: s(row["content_text"]),
    created_at: s(row["created_at"]),
  }));

  const reactionsByBubble = new Map<string, ReactionRow[]>();
  for (const reaction of reactions) {
    const bucket = reactionsByBubble.get(reaction.bubble_id);
    if (bucket) bucket.push(reaction);
    else reactionsByBubble.set(reaction.bubble_id, [reaction]);
  }
  const repliesByBubble = new Map<string, ReplyRow[]>();
  for (const reply of replyRows) {
    const bucket = repliesByBubble.get(reply.bubble_id);
    if (bucket) bucket.push(reply);
    else repliesByBubble.set(reply.bubble_id, [reply]);
  }

  const shareableBubbleIds = new Set(
    bubbles
      .filter(
        (bubble) =>
          bubble.visibility === "co_reading_shared" &&
          bubble.note_text !== WITHDRAWN_BUBBLE_PLACEHOLDER,
      )
      .map((bubble) => bubble.id),
  );
  const badges = await loadPublicBadgesForRows(client, [
    ...bubbles
      .filter((bubble) => shareableBubbleIds.has(bubble.id))
      .map((bubble) => ({
        key: bubble.id,
        userId: bubble.user_id,
        authorId: bubble.author_id,
        anonymous: false,
      })),
    ...replyRows
      .filter((reply) => shareableBubbleIds.has(reply.bubble_id))
      .map((reply) => ({
        key: reply.id,
        userId: reply.user_id,
        authorId: reply.author_id,
        anonymous: false,
      })),
  ]);
  const withBadge = (key: string, entry: MarginBubbleViewDto["replies"][number]) => {
    const badge = badges.get(key);
    return badge === undefined ? entry : { ...entry, publicProfile: badge };
  };

  const views: MarginBubbleViewDto[] = bubbles.map((bubble) => {
    const own = reactionsByBubble.get(bubble.id) ?? [];
    const cleverNames = own
      .filter((reaction) => reaction.kind === "clever")
      .map((reaction) => reaction.display_name);
    const agreeNames = own
      .filter((reaction) => reaction.kind === "agree")
      .map((reaction) => reaction.display_name);
    const replies = repliesByBubble.get(bubble.id) ?? [];
    const replyDisplayById = new Map<string, string>();
    for (const reply of replies) {
      const resolvedName =
        reply.author_id === null
          ? (badges.get(reply.id)?.nickname ?? reply.display_name)
          : reply.display_name;
      replyDisplayById.set(reply.id, resolvedName);
    }
    const bubbleBadge = shareableBubbleIds.has(bubble.id) ? badges.get(bubble.id) : undefined;
    return {
      bubbleRef: bubble.id,
      displayName:
        bubble.author_id === null && bubbleBadge ? bubbleBadge.nickname : bubble.display_name,
      authorSlug: bubble.author_slug,
      isMine: actorId !== null && bubble.user_id === actorId,
      isChapterNote: bubble.paragraph_index === CHAPTER_NOTE_PARAGRAPH_INDEX,
      visibility: bubble.visibility,
      anchor: {
        paragraphIndex: bubble.paragraph_index,
        start: bubble.char_offset_start,
        end: bubble.char_offset_end,
        exact: bubble.quote_exact,
        prefix: bubble.quote_prefix,
        suffix: bubble.quote_suffix,
      },
      noteText: bubble.note_text,
      ...(bubbleBadge === undefined ? {} : { publicProfile: bubbleBadge }),
      isWithdrawnPlaceholder: bubble.note_text === WITHDRAWN_BUBBLE_PLACEHOLDER,
      createdDateLabel: bubble.created_at.slice(0, 10),
      updatedAt: bubble.updated_at,
      reactions: {
        cleverCount: cleverNames.length,
        cleverNames,
        myClever: actorId !== null && own.some((r) => r.kind === "clever" && r.user_id === actorId),
        agreeCount: agreeNames.length,
        agreeNames,
        myAgree: actorId !== null && own.some((r) => r.kind === "agree" && r.user_id === actorId),
      },
      replies: replies.map((reply) =>
        withBadge(reply.id, {
          replyRef: reply.id,
          parentReplyRef: reply.parent_reply_id,
          replyToDisplayName: reply.parent_reply_id
            ? (replyDisplayById.get(reply.parent_reply_id) ?? null)
            : null,
          displayName: replyDisplayById.get(reply.id) ?? reply.display_name,
          authorSlug: reply.author_slug,
          isMine: actorId !== null && reply.user_id === actorId,
          contentText: reply.content_text,
          createdDateLabel: reply.created_at.slice(0, 10),
        }),
      ),
    };
  });

  return { ok: true, bubbles: views };
}

export interface RecentReadingBubblePreviewDto {
  readonly bubbleRef: string;
  readonly chapterIndex: number;
  readonly chapterTitle: string;
  readonly displayName: string;
  readonly publicProfile?: PublicAccountBadge;
  readonly createdDateLabel: string;
  readonly isChapterNote: boolean;
  readonly isSpoilerFolded: boolean;
  readonly quoteExact: string | null;
  readonly noteText: string | null;
}

/**
 * Loads the latest shared co-reading highlights & margin notes for `/reading/[slug]`.
 * - Strictly requires an enrolled member (or concluded members-readonly member); returns `null` for guests/non-enrolled.
 * - Honors `spoiler_lock_enabled`: bubbles from chapters past the viewer's progress frontier arrive with
 *   `isSpoilerFolded: true` and `quoteExact: null, noteText: null` so initial HTML never leaks spoiler text.
 */
export async function loadRecentBookBubbles(
  client: Reader,
  actorId: string | null,
  bookSlug: string,
  limit = 8,
): Promise<readonly RecentReadingBubblePreviewDto[] | null> {
  if (!actorId) return null;
  const book = await findReadingBookBySlug(client, bookSlug);
  if (!book || book.status === "taken_down") return null;

  const enrollment = await findEnrollment(client, book.id, actorId);
  const canRead =
    enrollment !== null ||
    (book.status === "concluded" && book.access_mode === "concluded_members_readonly");
  if (!canRead) return null;

  const safeLimit = Math.max(1, Math.min(limit, 20));
  const res = await client.execute({
    sql: `SELECT m.id, m.user_id, m.author_id, m.display_name, m.paragraph_index,
                 m.quote_exact, m.note_text, m.created_at,
                 c.chapter_index, c.title AS chapter_title
            FROM margin_bubbles m
            JOIN reading_chapters c ON m.target_type = 'book_chapter' AND c.id = m.target_id
           WHERE c.book_id = ?
             AND m.visibility = 'co_reading_shared'
             AND m.note_text <> ?
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT ?`,
    args: [book.id, WITHDRAWN_BUBBLE_PLACEHOLDER, safeLimit],
  });
  if (res.rows.length === 0) return [];

  const completed = enrollment
    ? new Set(parseCompletedIndices(enrollment.completed_chapters_json))
    : new Set<number>();
  const spoilerOn = enrollment !== null && enrollment.spoiler_lock_enabled === 1;
  const frontier = enrollment?.last_chapter_index ?? 0;

  const badges = await loadPublicBadgesForRows(
    client,
    res.rows.map((row) => ({
      key: s(row["id"]),
      userId: s(row["user_id"]),
      authorId: row["author_id"] === null ? null : s(row["author_id"]),
      anonymous: false,
    })),
  );

  return res.rows.map((row) => {
    const id = s(row["id"]);
    const chapterIndex = n(row["chapter_index"]);
    const folded = spoilerOn && chapterIndex > frontier && !completed.has(chapterIndex);
    const badge = badges.get(id);
    const authorId = row["author_id"] === null ? null : s(row["author_id"]);
    return {
      bubbleRef: id,
      chapterIndex,
      chapterTitle: s(row["chapter_title"]),
      displayName: authorId === null && badge ? badge.nickname : s(row["display_name"]),
      ...(badge ? { publicProfile: badge } : {}),
      createdDateLabel: s(row["created_at"]).slice(0, 10),
      isChapterNote: n(row["paragraph_index"]) === CHAPTER_NOTE_PARAGRAPH_INDEX,
      isSpoilerFolded: folded,
      quoteExact: folded ? null : s(row["quote_exact"]),
      noteText: folded ? null : s(row["note_text"]),
    };
  });
}

export async function loadSingleBookBubbleReveal(
  client: Reader,
  actorId: string | null,
  bookSlug: string,
  bubbleRef: string,
): Promise<
  | { readonly ok: true; readonly quoteExact: string; readonly noteText: string }
  | { readonly ok: false; readonly code: string; readonly status: 401 | 403 | 404 }
> {
  if (!actorId) return { ok: false, code: "unauthorized", status: 401 };
  const book = await findReadingBookBySlug(client, bookSlug);
  if (!book || book.status === "taken_down") return { ok: false, code: "not_found", status: 404 };
  const enrollment = await findEnrollment(client, book.id, actorId);
  const canRead =
    enrollment !== null ||
    (book.status === "concluded" && book.access_mode === "concluded_members_readonly");
  if (!canRead) return { ok: false, code: "not_enrolled", status: 403 };

  const res = await client.execute({
    sql: `SELECT m.quote_exact, m.note_text
            FROM margin_bubbles m
            JOIN reading_chapters c ON m.target_type = 'book_chapter' AND c.id = m.target_id
           WHERE m.id = ? AND c.book_id = ?
             AND m.visibility = 'co_reading_shared'
             AND m.note_text <> ?
           LIMIT 1`,
    args: [bubbleRef, book.id, WITHDRAWN_BUBBLE_PLACEHOLDER],
  });
  const row = res.rows[0];
  if (!row) return { ok: false, code: "not_found", status: 404 };
  return { ok: true, quoteExact: s(row["quote_exact"]), noteText: s(row["note_text"]) };
}
