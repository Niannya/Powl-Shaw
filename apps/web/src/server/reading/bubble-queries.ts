/**
 * P5.3 — 07 §3.3 co-reading bubble list for one chapter.
 *
 * Shared notes require active enrollment. Private notes remain author-only.
 *
 * Visibility: only `co_reading_shared` rows are shown to other members; a
 * `private_self` row is visible to its owner alone. Whole-chapter notes
 * (`paragraph_index = -1`) are ordinary rows of the same list, flagged as
 * `isChapterNote` so the drawer can pin them into the dedicated slot.
 *
 * Mobile selects a flat chronological window first. Web and work lists
 * keep their existing chapter order. Both paths batch hydration and expose
 * only ownership flags and opaque per-book reader keys.
 */
import { createHmac } from "node:crypto";
import {
  CHAPTER_NOTE_PARAGRAPH_INDEX,
  type MarginBubbleViewDto,
  type MobileV3Request,
} from "@powlshaw/contracts";

import { loadPublicBadgesForRows, type PublicAccountBadge } from "../auth/public-badges.ts";
import type { LibsqlClient } from "../db/index.ts";
import { WITHDRAWN_BUBBLE_PLACEHOLDER } from "./bubbles.ts";
import {
  findEnrollment,
  findReadingBookBySlug,
  loadChapterAccess,
  readingInteractionSql,
  readingLive,
  readingLiveSql,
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
  readonly bubbles: readonly (MarginBubbleViewDto & { readonly readerKey?: string })[];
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
  JOIN users viewer ON viewer.id=?
  JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id`;
const BUBBLE_VISIBILITY = `ch.id = ? AND ${readingInteractionSql()}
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
  if (!readingLive(book)) return failure("taken_down", 404);

  const lookup = await loadChapterAccess(client, book.id, actorId, query.chapterIndex);
  if (!lookup.ok) {
    const reason = lookup.reason;
    if (reason === "taken_down" || reason === "not_found") return failure(GATE_DENIAL[reason], 404);
    return failure(GATE_DENIAL[reason], 403);
  }

  if (!lookup.access.canWriteBubbles) return { ok: true, bubbles: [] };
  return loadTargetBubbles(client, actorId, "book_chapter", lookup.chapter.id, book.id);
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

export function readingReaderKey(bookId: string, userId: string): string {
  const secret =
    process.env.INTERNAL_REWRITE_SECRET ||
    (process.env.NODE_ENV !== "production" ? "development-only" : null);
  if (!secret) throw new Error("Missing INTERNAL_REWRITE_SECRET");
  return createHmac("sha256", secret)
    .update(JSON.stringify(["reading-filter", bookId, userId]))
    .digest("base64url")
    .slice(0, 22);
}

interface BubbleWindow {
  rootIds: string[];
  reactionIds: string[];
  replyIds: string[];
}

export async function listMarginBubblePage(
  client: Reader,
  actorId: string,
  query: MobileV3Request<"GET reading/bubbles">,
) {
  const { bookSlug, chapterIndex, readerRef, cursor, limit = 40 } = query;
  const target = (
    await client.execute({
      sql: `SELECT b.id AS book_id, ch.id AS chapter_id, ${readingLiveSql} AS live,
        ${readingInteractionSql()} AS enrolled
      FROM reading_books b JOIN users viewer ON viewer.id=?
      LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=viewer.id
      LEFT JOIN reading_chapters ch ON ch.book_id=b.id AND ch.chapter_index=?
      WHERE b.slug=? LIMIT 1`,
      args: [actorId, chapterIndex, bookSlug],
    })
  ).rows[0];
  if (!target) return failure("not_found", 404);
  if (!target["live"]) return failure("taken_down", 404);
  if (!target["enrolled"]) return failure("not_enrolled", 403);
  if (!target["chapter_id"]) return failure("not_found", 404);
  const chapterId = s(target["chapter_id"]);
  const bookId = s(target["book_id"]);
  const empty = { ok: true as const, chapterId, bubbles: [], entries: [], nextCursor: null };
  const roots = `FROM margin_bubbles m ${READABLE_BUBBLES}`;
  const replies = `${roots} JOIN margin_bubble_replies r ON r.bubble_id=m.id`;
  const gate = [actorId, chapterId, actorId];
  let authorId: string | undefined;
  if (readerRef) {
    // Resolve only distinct visible participants, including reply-only readers.
    // The HMAC cannot be inverted or compared with a raw account ID from the client.
    const participants = await client.execute({
      sql: `SELECT m.user_id ${roots} WHERE ${BUBBLE_VISIBILITY}
            UNION SELECT r.user_id ${replies} WHERE ${BUBBLE_VISIBILITY}`,
      args: [...gate, ...gate],
    });
    authorId = participants.rows
      .map((row) => s(row["user_id"]))
      .find((id) => readingReaderKey(bookId, id) === readerRef);
    if (!authorId) return empty;
  }
  const where = (alias: "m" | "r") => `WHERE ${BUBBLE_VISIBILITY}
    ${authorId ? `AND ${alias}.user_id=?` : ""}
    ${cursor ? `AND (${alias}.created_at,${alias}.id) > (?,?)` : ""}`;
  const args = [
    ...gate,
    ...(authorId ? [authorId] : []),
    ...(cursor ? [cursor.sortKey, cursor.id] : []),
  ];
  const page = await client.execute({
    sql: `SELECT m.id AS id, m.id AS root_id, m.created_at AS created_at, m.user_id AS user_id ${roots} ${where("m")}
          UNION ALL
          SELECT r.id, r.bubble_id, r.created_at, r.user_id ${replies} ${where("r")}
          ORDER BY created_at, id LIMIT ?`,
    args: [...args, ...args, limit + 1],
  });
  if (!page.rows.length) return empty;
  const rows = page.rows.slice(0, limit);
  const entries = rows.map((row) => ({
    bubbleRef: s(row["id"]),
    readerRef: readingReaderKey(bookId, s(row["user_id"])),
    createdAt: s(row["created_at"]),
  }));
  const last = entries.at(-1);
  // Reply-only pages need the parent's anchor but not its reactions or sibling replies.
  const result = await loadTargetBubbles(client, actorId, "book_chapter", chapterId, bookId, {
    rootIds: [...new Set(rows.map((row) => s(row["root_id"])))],
    reactionIds: rows.filter((row) => row["id"] === row["root_id"]).map((row) => s(row["id"])),
    replyIds: rows.filter((row) => row["id"] !== row["root_id"]).map((row) => s(row["id"])),
  });
  return {
    ...result,
    chapterId,
    entries,
    nextCursor:
      page.rows.length > limit && last ? { id: last.bubbleRef, sortKey: last.createdAt } : null,
  };
}

async function loadTargetBubbles(
  client: Reader,
  actorId: string | null,
  targetType: "work" | "work_chapter" | "book_chapter",
  targetId: string,
  bookId?: string,
  window?: BubbleWindow,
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
    ? `(CASE WHEN m.paragraph_index = ? THEN 0 ELSE 1 END), m.paragraph_index ASC`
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
WHERE ${visibility} ${window ? "AND m.id IN (SELECT value FROM json_each(?))" : ""}
              ORDER BY ${order}, m.created_at ASC, m.id ASC`,
        args: [
          ...gateArgs,
          ...(window ? [JSON.stringify(window.rootIds)] : []),
          ...(bookChapter ? [CHAPTER_NOTE_PARAGRAPH_INDEX] : []),
        ],
      },
      {
        sql: `SELECT r.bubble_id, r.user_id,
                     CASE
                       WHEN r.display_name = u.username THEN COALESCE(NULLIF(trim(u.profile_nickname), ''), '共读成员')
                       ELSE r.display_name
                     END AS display_name,
                     r.kind
              FROM margin_bubbles m ${readableBubbles}
              JOIN margin_bubble_reactions r ON r.bubble_id = m.id
              LEFT JOIN users u ON u.id = r.user_id
WHERE ${visibility} ${window ? "AND r.bubble_id IN (SELECT value FROM json_each(?))" : ""}
              ORDER BY r.created_at ASC, r.id ASC`,
        args: window ? [...gateArgs, JSON.stringify(window.reactionIds)] : gateArgs,
      },
      {
        sql: `SELECT r.id, r.bubble_id, r.parent_reply_id, r.user_id, r.display_name, r.content_text, r.created_at,
                   a.slug AS author_slug, a.id AS author_id
              FROM margin_bubbles m ${readableBubbles}
              JOIN margin_bubble_replies r ON r.bubble_id = m.id
              LEFT JOIN authors a ON a.id = r.author_id
WHERE ${visibility} ${window ? "AND r.id IN (SELECT value FROM json_each(?))" : ""}
              ORDER BY r.created_at ASC, r.id ASC`,
        args: window ? [...gateArgs, JSON.stringify(window.replyIds)] : gateArgs,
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

  const views = bubbles.map((bubble) => {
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
      ...(bookId ? { readerKey: readingReaderKey(bookId, bubble.user_id) } : {}),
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
 * Requires a live book and an enrolled member.
 */
export async function loadRecentBookBubbles(
  client: Reader,
  actorId: string | null,
  bookSlug: string,
  limit = 8,
): Promise<readonly RecentReadingBubblePreviewDto[] | null> {
  if (!actorId) return null;
  const book = await findReadingBookBySlug(client, bookSlug);
  if (!book || !readingLive(book)) return null;

  const enrollment = await findEnrollment(client, book.id, actorId);
  if (!enrollment) return null;

  const safeLimit = Math.max(1, Math.min(limit, 20));
  const res = await client.execute({
    sql: `SELECT m.id, m.user_id, m.author_id, m.display_name, m.paragraph_index,
                 m.quote_exact, m.note_text, m.created_at,
                 c.chapter_index, c.title AS chapter_title
            FROM margin_bubbles m
            JOIN reading_chapters c ON m.target_type = 'book_chapter' AND c.id = m.target_id
            JOIN reading_books b ON b.id=c.book_id AND ${readingLiveSql}
           WHERE c.book_id = ?
             AND m.visibility = 'co_reading_shared'
             AND m.note_text <> ?
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT ?`,
    args: [book.id, WITHDRAWN_BUBBLE_PLACEHOLDER, safeLimit],
  });
  if (res.rows.length === 0) return [];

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
      isSpoilerFolded: false,
      quoteExact: s(row["quote_exact"]),
      noteText: s(row["note_text"]),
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
  if (!book || !readingLive(book)) return { ok: false, code: "not_found", status: 404 };
  const enrollment = await findEnrollment(client, book.id, actorId);
  if (!enrollment) return { ok: false, code: "not_enrolled", status: 403 };

  const res = await client.execute({
    sql: `SELECT m.quote_exact, m.note_text
            FROM margin_bubbles m
            JOIN reading_chapters c ON m.target_type = 'book_chapter' AND c.id = m.target_id
            JOIN reading_books b ON b.id=c.book_id AND ${readingLiveSql}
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

export type BookAnnotationsSort = "newest" | "oldest" | "chapter" | "popular" | "replies";
export type BookAnnotationsScope = "all" | "quotes" | "chapter_note" | "mine";

export interface BookAnnotationListItemDto {
  readonly bubbleRef: string;
  readonly chapterIndex: number;
  readonly chapterTitle: string;
  readonly displayName: string;
  readonly publicProfile?: PublicAccountBadge;
  readonly isMine: boolean;
  readonly visibility: "co_reading_shared" | "private_self";
  readonly createdDateLabel: string;
  readonly createdAt: string;
  readonly isChapterNote: boolean;
  readonly isSpoilerFolded: boolean;
  readonly quoteExact: string | null;
  readonly noteText: string | null;
  readonly agreeCount: number;
  readonly cleverCount: number;
  readonly repliesCount: number;
}

export interface BookAnnotationsPageDto {
  readonly bookSlug: string;
  readonly bookTitle: string;
  readonly bookAuthor: string;
  readonly totalChapters: number;
  readonly spoilerLockEnabled: boolean;
  readonly items: readonly BookAnnotationListItemDto[];
  readonly totalCount: number;
  readonly totalFilteredCount: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly chapterOptions: readonly { readonly chapterIndex: number; readonly title: string }[];
  readonly memberOptions: readonly { readonly displayName: string; readonly count: number }[];
}

const ANNOTATIONS_DEFAULT_PAGE_SIZE = 40;

/**
 * Full-book annotations list for `/reading/[slug]/annotations`.
 * Requires a live book and an enrolled member.
 */
export async function loadAllBookBubblesPage(
  client: Reader,
  actorId: string | null,
  bookSlug: string,
  options: {
    readonly sort?: BookAnnotationsSort;
    readonly scope?: BookAnnotationsScope;
    readonly chapterIndex?: number | null;
    readonly member?: string;
    readonly q?: string;
    readonly page?: number;
    readonly pageSize?: number;
  } = {},
): Promise<
  | { readonly ok: true; readonly data: BookAnnotationsPageDto }
  | {
      readonly ok: false;
      readonly code: "unauthorized" | "not_enrolled" | "not_found";
      readonly status: 401 | 403 | 404;
    }
> {
  if (!actorId) return { ok: false, code: "unauthorized", status: 401 };
  const book = await findReadingBookBySlug(client, bookSlug);
  if (!book || !readingLive(book)) return { ok: false, code: "not_found", status: 404 };

  const enrollment = await findEnrollment(client, book.id, actorId);
  if (!enrollment) return { ok: false, code: "not_enrolled", status: 403 };

  const scope = options.scope ?? "all";
  const member = options.member?.trim() ?? "";
  const qLower = options.q?.trim().toLowerCase() ?? "";
  const chFilter = options.chapterIndex ?? null;

  const extraWhere: string[] = [];
  const extraArgs: Array<string | number> = [];
  if (scope === "mine") {
    extraWhere.push("m.user_id = ?");
    extraArgs.push(actorId);
  } else if (scope === "quotes") {
    extraWhere.push("m.paragraph_index <> ?");
    extraArgs.push(CHAPTER_NOTE_PARAGRAPH_INDEX);
  } else if (scope === "chapter_note") {
    extraWhere.push("m.paragraph_index = ?");
    extraArgs.push(CHAPTER_NOTE_PARAGRAPH_INDEX);
  }
  if (chFilter !== null) {
    extraWhere.push("c.chapter_index = ?");
    extraArgs.push(chFilter);
  }
  const extraWhereSql = extraWhere.length > 0 ? ` AND ${extraWhere.join(" AND ")}` : "";

  const [bubbleRes, chapterRes] = await client.batch(
    [
      {
        sql: `WITH scoped_bubbles AS (
                SELECT m.id, m.user_id, m.author_id, m.display_name, m.paragraph_index,
                       m.visibility, m.quote_exact, m.note_text, m.created_at,
                       c.chapter_index, c.title AS chapter_title
                  FROM margin_bubbles m
                  JOIN reading_chapters c ON m.target_type = 'book_chapter' AND c.id = m.target_id
            JOIN reading_books b ON b.id=c.book_id AND ${readingLiveSql}
                 WHERE c.book_id = ?
                   AND (m.visibility = 'co_reading_shared' OR m.user_id = ?)
                   AND m.note_text <> ?
                   ${extraWhereSql}
              )
              SELECT sb.*,
                     COALESCE(rx.agree_cnt, 0) AS agree_cnt,
                     COALESCE(rx.clever_cnt, 0) AS clever_cnt,
                     COALESCE(rp.replies_cnt, 0) AS replies_cnt
                FROM scoped_bubbles sb
                LEFT JOIN (
                  SELECT r.bubble_id,
                         SUM(CASE WHEN r.kind = 'agree' THEN 1 ELSE 0 END) AS agree_cnt,
                         SUM(CASE WHEN r.kind = 'clever' THEN 1 ELSE 0 END) AS clever_cnt
                    FROM margin_bubble_reactions r
                    JOIN scoped_bubbles sb2 ON sb2.id = r.bubble_id
                   GROUP BY r.bubble_id
                ) rx ON rx.bubble_id = sb.id
                LEFT JOIN (
                  SELECT p.bubble_id, COUNT(*) AS replies_cnt
                    FROM margin_bubble_replies p
                    JOIN scoped_bubbles sb3 ON sb3.id = p.bubble_id
                   GROUP BY p.bubble_id
                ) rp ON rp.bubble_id = sb.id
               ORDER BY sb.created_at DESC, sb.id DESC`,
        args: [book.id, actorId, WITHDRAWN_BUBBLE_PLACEHOLDER, ...extraArgs],
      },
      {
        sql: `SELECT c.chapter_index, c.title FROM reading_chapters c JOIN reading_books b ON b.id=c.book_id AND ${readingLiveSql} WHERE c.book_id = ? ORDER BY chapter_index ASC`,
        args: [book.id],
      },
    ],
    "read",
  );

  const rawRows = bubbleRes?.rows ?? [];
  const badges = await loadPublicBadgesForRows(
    client,
    rawRows
      .filter((row) => s(row["visibility"]) === "co_reading_shared")
      .map((row) => ({
        key: s(row["id"]),
        userId: s(row["user_id"]),
        authorId: row["author_id"] === null ? null : s(row["author_id"]),
        anonymous: false,
      })),
  );

  const memberCounter = new Map<string, number>();
  const allItems: BookAnnotationListItemDto[] = rawRows.map((row) => {
    const id = s(row["id"]);
    const chIdx = n(row["chapter_index"]);
    const visibility =
      s(row["visibility"]) === "private_self" ? "private_self" : "co_reading_shared";
    const badge = visibility === "co_reading_shared" ? badges.get(id) : undefined;
    const authorId = row["author_id"] === null ? null : s(row["author_id"]);
    const displayName = authorId === null && badge ? badge.nickname : s(row["display_name"]);
    memberCounter.set(displayName, (memberCounter.get(displayName) ?? 0) + 1);
    return {
      bubbleRef: id,
      chapterIndex: chIdx,
      chapterTitle: s(row["chapter_title"]),
      displayName,
      ...(badge ? { publicProfile: badge } : {}),
      isMine: s(row["user_id"]) === actorId,
      visibility,
      createdDateLabel: s(row["created_at"]).slice(0, 10),
      createdAt: s(row["created_at"]),
      isChapterNote: n(row["paragraph_index"]) === CHAPTER_NOTE_PARAGRAPH_INDEX,
      isSpoilerFolded: false,
      quoteExact: s(row["quote_exact"]),
      noteText: s(row["note_text"]),
      agreeCount: n(row["agree_cnt"]),
      cleverCount: n(row["clever_cnt"]),
      repliesCount: n(row["replies_cnt"]),
    };
  });

  let filtered = allItems.filter((item) => {
    if (member && item.displayName !== member) return false;
    if (qLower) {
      const haystack = [
        item.displayName,
        item.chapterTitle,
        item.quoteExact ?? "",
        item.noteText ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(qLower)) return false;
    }
    return true;
  });

  const sort = options.sort ?? "newest";
  filtered = [...filtered].sort((a, b) => {
    switch (sort) {
      case "oldest":
        return a.createdAt.localeCompare(b.createdAt);
      case "chapter":
        return a.chapterIndex - b.chapterIndex || b.createdAt.localeCompare(a.createdAt);
      case "popular":
        return (
          b.agreeCount + b.cleverCount - (a.agreeCount + a.cleverCount) ||
          b.createdAt.localeCompare(a.createdAt)
        );
      case "replies":
        return b.repliesCount - a.repliesCount || b.createdAt.localeCompare(a.createdAt);
      case "newest":
      default:
        return b.createdAt.localeCompare(a.createdAt);
    }
  });

  const pageSize = Math.max(10, Math.min(options.pageSize ?? ANNOTATIONS_DEFAULT_PAGE_SIZE, 100));
  const totalFilteredCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalFilteredCount / pageSize));
  const requestedPage =
    Number.isInteger(options.page) && (options.page ?? 1) >= 1 ? (options.page ?? 1) : 1;
  const page = Math.min(requestedPage, totalPages);
  const start = (page - 1) * pageSize;
  const pageItems = filtered.slice(start, start + pageSize);

  const chapterOptions = (chapterRes?.rows ?? []).map((row) => ({
    chapterIndex: n(row["chapter_index"]),
    title: s(row["title"]),
  }));
  const memberOptions = [...memberCounter.entries()]
    .map(([displayName, count]) => ({ displayName, count }))
    .sort((a, b) => b.count - a.count || a.displayName.localeCompare(b.displayName));

  return {
    ok: true,
    data: {
      bookSlug: book.slug,
      bookTitle: book.title,
      bookAuthor: book.book_author,
      totalChapters: book.total_chapters,
      spoilerLockEnabled: false,
      items: pageItems,
      totalCount: allItems.length,
      totalFilteredCount,
      page,
      pageSize,
      totalPages,
      chapterOptions,
      memberOptions,
    },
  };
}
