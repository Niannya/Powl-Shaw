/**
 * P5.3 — 07 §4 R4: author-owned reading essay upsert and public overview rows.
 *
 * The client-declared quote count is only a lower bound. The server counts every
 * blockquote itself so edited or lying clients cannot bypass the public limit.
 */
import { randomUUID } from "node:crypto";
import sanitizeHtml from "sanitize-html";

import {
  cacheTag,
  countNetWords,
  READING_ESSAY_MAX_PUBLIC_QUOTE_WORDS,
  toPublicReadingEssayDto,
  type PublicReadingEssayDto,
  type ReadingBookRow,
  type ReadingEssayRow,
  type UpsertReadingEssayInput,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { loadPenProfileSlugs, withProfileLinks } from "../auth/profile-links.ts";
import { enforceActionRateLimit } from "../auth/rate-limit.ts";
import { withWriteTransaction } from "../auth/identity.ts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import {
  findReadingBookBySlug,
  findReaderBook,
  readingOverviewSql,
  readingPublicSql,
  readingInteractionSql,
} from "./permissions.ts";
import { rebuildEssaySearchDocument } from "../search/documents.ts";

type Reader = Pick<LibsqlClient, "execute">;

/**
 * 01 §4 R5 — user-generated content is rate limited per account. Kept local so
 * this lane owns its budget without touching the shared `ACTION_POLICIES` table.
 */
const ESSAY_WRITE_WINDOW_MS = 10 * 60 * 1000;
const ESSAY_WRITE_LIMIT = 30;

export type UpsertReadingEssayResult =
  | { readonly ok: true; readonly essayRef: string; readonly created: boolean }
  | {
      readonly ok: false;
      readonly code:
        | "book_unavailable"
        | "author_invalid"
        | "revision_conflict"
        | "quote_limit_exceeded"
        | "invalid_chapter"
        | "rate_limited";
      readonly status: 400 | 403 | 404 | 409 | 429;
      readonly retryAfterSeconds?: number;
    };

function asEssay(row: Record<string, unknown>): ReadingEssayRow {
  return {
    id: String(row["id"] ?? ""),
    book_id: String(row["book_id"] ?? ""),
    author_id: String(row["author_id"] ?? ""),
    title: String(row["title"] ?? ""),
    content_html: sanitizeReadingEssayHtml(String(row["content_html"] ?? "")),
    content_doc_json: String(row["content_doc_json"] ?? "{}"),
    has_spoiler_warning: Number(row["has_spoiler_warning"] ?? 0) === 1 ? 1 : 0,
    max_spoiler_chapter_index:
      row["max_spoiler_chapter_index"] === null ? null : Number(row["max_spoiler_chapter_index"]),
    likes_count: Number(row["likes_count"] ?? 0),
    visibility: String(row["visibility"]) as ReadingEssayRow["visibility"],
    created_at: String(row["created_at"] ?? ""),
    updated_at: String(row["updated_at"] ?? ""),
  };
}

export function sanitizeReadingEssayHtml(contentHtml: string): string {
  return sanitizeHtml(contentHtml, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, "ruby", "rt", "rp"],
    allowedAttributes: { a: ["href", "title"], blockquote: ["cite", "data-chapter-index"] },
    allowedSchemes: ["http", "https", "mailto"],
    allowProtocolRelative: false,
  });
}

export type BookEssayWorkspaceResult =
  | {
      readonly ok: true;
      readonly bookSlug: string;
      readonly totalChapters: number;
      readonly myEssays: readonly {
        readonly essayRef: string;
        readonly authorSlug: string;
        readonly title: string;
        readonly contentHtml: string;
        readonly contentDocJson: string;
        readonly hasSpoilerWarning: boolean;
        readonly maxSpoilerChapterIndex: number | null;
        readonly visibility: ReadingEssayRow["visibility"];
        readonly updatedDateLabel: string;
      }[];
      readonly myHighlights: readonly {
        readonly bubbleRef: string;
        readonly chapterIndex: number;
        readonly chapterTitle: string;
        readonly isChapterNote: boolean;
        readonly quoteExact: string;
        readonly noteText: string;
        readonly visibility: "co_reading_shared" | "private_self";
        readonly createdDateLabel: string;
      }[];
    }
  | { readonly ok: false; readonly code: "book_unavailable"; readonly status: 404 };

export async function loadMyBookEssayWorkspace(
  client: Reader,
  actorId: string,
  bookSlug: string,
): Promise<BookEssayWorkspaceResult> {
  const book = await findReaderBook(client, bookSlug, actorId);
  if (!book) {
    return { ok: false, code: "book_unavailable", status: 404 };
  }
  const [essays, highlights] = await Promise.all([
    client.execute({
      sql: `SELECT e.id, a.slug AS author_slug, e.title, e.content_html, e.content_doc_json,
                   e.has_spoiler_warning, e.max_spoiler_chapter_index, e.visibility, e.updated_at
              FROM reading_essays e JOIN authors a ON a.id = e.author_id
             WHERE e.book_id = ? AND a.claimed_by_user_id = ?
             ORDER BY e.updated_at DESC, e.id DESC`,
      args: [book.id, actorId],
    }),
    client.execute({
      sql: `SELECT m.id, ch.chapter_index, ch.title, m.paragraph_index, m.quote_exact,
                   m.note_text, m.visibility, m.created_at
              FROM margin_bubbles m
              JOIN reading_chapters ch ON m.target_type = 'book_chapter' AND ch.id = m.target_id
              JOIN reading_books b ON b.id = ch.book_id
              JOIN users viewer ON viewer.id = ?
              JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
             WHERE m.user_id = ? AND b.id = ? AND ${readingInteractionSql()}
             ORDER BY ch.chapter_index ASC, m.created_at ASC, m.id ASC`,
      args: [actorId, actorId, book.id],
    }),
  ]);
  return {
    ok: true,
    bookSlug,
    totalChapters: book.totalChapters,
    myEssays: essays.rows.map((row) => ({
      essayRef: String(row["id"]),
      authorSlug: String(row["author_slug"]),
      title: String(row["title"]),
      contentHtml: sanitizeReadingEssayHtml(String(row["content_html"] ?? "")),
      contentDocJson: String(row["content_doc_json"] ?? "{}"),
      hasSpoilerWarning: Number(row["has_spoiler_warning"]) === 1,
      maxSpoilerChapterIndex:
        row["max_spoiler_chapter_index"] === null ? null : Number(row["max_spoiler_chapter_index"]),
      visibility: String(row["visibility"]) as ReadingEssayRow["visibility"],
      updatedDateLabel: String(row["updated_at"]).slice(0, 10),
    })),
    myHighlights: highlights.rows.map((row) => ({
      bubbleRef: String(row["id"]),
      chapterIndex: Number(row["chapter_index"]),
      chapterTitle: String(row["title"]),
      isChapterNote: Number(row["paragraph_index"]) === -1,
      quoteExact: String(row["quote_exact"] ?? ""),
      noteText: String(row["note_text"] ?? ""),
      visibility:
        String(row["visibility"]) === "private_self" ? "private_self" : "co_reading_shared",
      createdDateLabel: String(row["created_at"]).slice(0, 10),
    })),
  };
}

/** Public and members-only essays follow overview visibility, including former catalog books. */
export async function loadExpandedReadingEssay(
  client: Reader,
  actorId: string | null,
  bookSlug: string,
  essayRef: string,
): Promise<{
  readonly essayRef: string;
  readonly title: string;
  readonly contentHtml: string;
  readonly author: { readonly slug: string; readonly displayName: string };
  readonly hasSpoilerWarning: boolean;
  readonly maxSpoilerChapterIndex: number | null;
  readonly publishedDateLabel: string;
} | null> {
  const result = await client.execute({
    sql: `SELECT e.id, e.title, e.content_html, e.has_spoiler_warning,
                 e.max_spoiler_chapter_index, e.created_at, a.slug, a.display_name
            FROM reading_essays e
            JOIN reading_books b ON b.id = e.book_id
            LEFT JOIN users viewer ON viewer.id = ? AND viewer.status='active' AND viewer.is_active=1
            LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
            JOIN authors a ON a.id = e.author_id
           WHERE b.slug = ? AND e.id = ? AND ${readingOverviewSql()}
             AND (e.visibility = 'public' OR (e.visibility = 'members_only' AND viewer.id IS NOT NULL))
           LIMIT 1`,
    args: [actorId, bookSlug, essayRef],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    essayRef: String(row["id"]),
    title: String(row["title"]),
    contentHtml: sanitizeReadingEssayHtml(String(row["content_html"] ?? "")),
    author: { slug: String(row["slug"]), displayName: String(row["display_name"]) },
    hasSpoilerWarning: Number(row["has_spoiler_warning"]) === 1,
    maxSpoilerChapterIndex:
      row["max_spoiler_chapter_index"] === null ? null : Number(row["max_spoiler_chapter_index"]),
    publishedDateLabel: String(row["created_at"]).slice(0, 10),
  };
}

export type ReadingEssayDetailResult =
  | { readonly kind: "not_found" }
  | { readonly kind: "login_required"; readonly bookSlug: string; readonly bookTitle: string }
  | {
      readonly kind: "ok";
      readonly bookSlug: string;
      readonly bookTitle: string;
      readonly bookAuthor: string;
      readonly essay: {
        readonly essayRef: string;
        readonly title: string;
        readonly contentHtml: string;
        readonly author: {
          readonly slug: string;
          readonly displayName: string;
          readonly profileSlug?: string;
        };
        readonly visibility: ReadingEssayRow["visibility"];
        readonly hasSpoilerWarning: boolean;
        readonly maxSpoilerChapterIndex: number | null;
        readonly publishedDateLabel: string;
      };
    };

/**
 * Loads one reading essay for `/reading/[slug]/essays/[essayId]` (linked from `/search`).
 * Enforces `taken_down` block and gates `members_only` essays behind login.
 */
export async function loadReadingEssayDetail(
  client: LibsqlClient,
  actorId: string | null,
  bookSlug: string,
  essayRef: string,
): Promise<ReadingEssayDetailResult> {
  const result = await client.execute({
    sql: `SELECT e.id, e.title, e.content_html, e.visibility, e.has_spoiler_warning,
                 e.max_spoiler_chapter_index, e.created_at,
                 b.slug AS book_slug, b.title AS book_title, b.book_author AS book_author,
                 a.slug AS author_slug, a.display_name AS author_display_name, viewer.id IS NOT NULL AS signed_in
            FROM reading_essays e
            JOIN reading_books b ON b.id = e.book_id
            LEFT JOIN users viewer ON viewer.id = ? AND viewer.status='active' AND viewer.is_active=1
            LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
            JOIN authors a ON a.id = e.author_id
           WHERE b.slug = ? AND e.id = ? AND ${readingOverviewSql()}
           LIMIT 1`,
    args: [actorId, bookSlug, essayRef],
  });
  const row = result.rows[0];
  if (!row) return { kind: "not_found" };

  const visibility = String(row["visibility"]) as ReadingEssayRow["visibility"];
  const resolvedBookSlug = String(row["book_slug"]);
  const bookTitle = String(row["book_title"]);
  if (visibility !== "public" && !Number(row["signed_in"])) {
    return { kind: "login_required", bookSlug: resolvedBookSlug, bookTitle };
  }

  const baseAuthor = {
    slug: String(row["author_slug"]),
    displayName: String(row["author_display_name"]),
  };
  const links = await loadPenProfileSlugs(client, [baseAuthor.slug]);
  const author = withProfileLinks([baseAuthor], links)[0] ?? baseAuthor;

  return {
    kind: "ok",
    bookSlug: resolvedBookSlug,
    bookTitle,
    bookAuthor: String(row["book_author"]),
    essay: {
      essayRef: String(row["id"]),
      title: String(row["title"]),
      contentHtml: sanitizeReadingEssayHtml(String(row["content_html"] ?? "")),
      author,
      visibility,
      hasSpoilerWarning: Number(row["has_spoiler_warning"]) === 1,
      maxSpoilerChapterIndex:
        row["max_spoiler_chapter_index"] === null ? null : Number(row["max_spoiler_chapter_index"]),
      publishedDateLabel: String(row["created_at"]).slice(0, 10),
    },
  };
}

/** Count each outermost quotation once, including text after nested quotations. */
export function countQuotedBlockquoteWords(contentHtml: string): number {
  let total = 0;
  let depth = 0;
  let start = 0;
  for (const match of contentHtml.matchAll(
    /<(\/?)blockquote(?=[\s>])(?:[^<>"']|"[^"]*"|'[^']*')*>/giu,
  )) {
    if (match[1] !== "/") {
      if (depth++ === 0) start = match.index + match[0].length;
    } else if (depth > 0 && --depth === 0) {
      total += countNetWords(contentHtml.slice(start, match.index));
    }
  }
  return depth === 0 ? total : total + countNetWords(contentHtml.slice(start));
}

export async function upsertReadingEssay(
  client: LibsqlClient,
  actorId: string,
  input: UpsertReadingEssayInput,
  now: Date = new Date(),
  // Web upserts omit the target. Mobile passes null for create, or the exact verified row.
  target?: { essayId: string; revision: string } | null,
): Promise<UpsertReadingEssayResult> {
  const limited = await enforceActionRateLimit(client, {
    scopeKey: `reading_essay:${actorId}`,
    actionType: "reading_essay",
    limit: ESSAY_WRITE_LIMIT,
    windowMs: ESSAY_WRITE_WINDOW_MS,
    now,
  });
  if (!limited.allowed) {
    return {
      ok: false,
      code: "rate_limited",
      status: 429,
      retryAfterSeconds: limited.retryAfterSeconds,
    };
  }

  const book = await findReaderBook(client, input.bookSlug, actorId);
  if (!book) {
    return { ok: false, code: "book_unavailable", status: 404 };
  }

  const author = await client.execute({
    sql: "SELECT id FROM authors WHERE slug = ? AND claimed_by_user_id = ? LIMIT 1",
    args: [input.authorSlug, actorId],
  });
  const authorId = author.rows[0]?.["id"];
  if (typeof authorId !== "string") {
    return { ok: false, code: "author_invalid", status: 403 };
  }

  const contentHtml = sanitizeReadingEssayHtml(input.contentHtml);
  const quotedWords = Math.max(
    countQuotedBlockquoteWords(contentHtml),
    input.quotedOriginalWordsCount,
  );
  if (input.visibility === "public" && quotedWords > READING_ESSAY_MAX_PUBLIC_QUOTE_WORDS) {
    return { ok: false, code: "quote_limit_exceeded", status: 400 };
  }

  const chapter = input.maxSpoilerChapterIndex;
  if (
    chapter !== null &&
    (!Number.isInteger(chapter) || chapter < 1 || chapter > book.totalChapters)
  ) {
    return { ok: false, code: "invalid_chapter", status: 400 };
  }

  const nowIso = now.toISOString();
  const result = await withWriteTransaction(client, async (tx) => {
    const current = await findReaderBook(tx, input.bookSlug, actorId);
    if (!current || current.id !== book.id) {
      return { ok: false, code: "book_unavailable", status: 404 } as const;
    }
    const existing = await tx.execute({
      sql: `SELECT id, visibility, updated_at FROM reading_essays
            WHERE book_id = ? AND author_id = ? AND (? IS NULL OR id = ?)
            ORDER BY updated_at DESC, id DESC LIMIT 1`,
      args: [book.id, authorId, target?.essayId ?? null, target?.essayId ?? null],
    });
    const existingId = existing.rows[0]?.["id"];
    const created = typeof existingId !== "string";
    if ((target && target.essayId !== existingId) || (target === null && !created)) {
      return { ok: false, code: "revision_conflict", status: 409 } as const;
    }
    const essayRef = created ? randomUUID() : existingId;
    if (created) {
      await tx.execute({
        sql: `INSERT INTO reading_essays
                (id, book_id, author_id, title, content_html, content_doc_json, has_spoiler_warning,
                 max_spoiler_chapter_index, likes_count, visibility, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        args: [
          essayRef,
          book.id,
          authorId,
          input.title,
          contentHtml,
          input.contentDocJson,
          input.hasSpoilerWarning ? 1 : 0,
          chapter,
          input.visibility,
          nowIso,
          nowIso,
        ],
      });
    } else {
      const updated = await tx.execute({
        sql: `UPDATE reading_essays
                 SET title = ?, content_html = ?, content_doc_json = ?, has_spoiler_warning = ?,
                     max_spoiler_chapter_index = ?, visibility = ?, updated_at = ?
              WHERE id = ? AND book_id = ? AND author_id = ? AND updated_at = ?
                AND EXISTS (SELECT 1 FROM authors a
                             WHERE a.id = reading_essays.author_id AND a.claimed_by_user_id = ?)`,
        args: [
          input.title,
          contentHtml,
          input.contentDocJson,
          input.hasSpoilerWarning ? 1 : 0,
          chapter,
          input.visibility,
          nowIso,
          essayRef,
          book.id,
          authorId,
          target?.revision ?? String(existing.rows[0]?.["updated_at"]),
          actorId,
        ],
      });
      if (updated.rowsAffected !== 1 && target) {
        return { ok: false, code: "revision_conflict", status: 409 } as const;
      }
      if (updated.rowsAffected !== 1) throw new Error("Expected exactly one essay update");
    }
    // 01 §5.5 — converge the essay document in the same transaction as its row.
    await rebuildEssaySearchDocument(tx, essayRef, nowIso);
    const publicChanged =
      input.visibility === "public" || existing.rows[0]?.["visibility"] === "public";
    await mergePendingTagsInTransaction(
      tx,
      [cacheTag.reading(book.slug), ...(publicChanged ? [cacheTag.user(actorId)] : [])],
      now,
    );
    return { ok: true, essayRef, created } as const;
  });

  return result;
}

/** Only public essays from publicly listed books enter this projection. */
export async function listPublicReadingEssays(
  client: Reader,
  bookSlug: string,
): Promise<PublicReadingEssayDto[]> {
  const book: ReadingBookRow | null = await findReadingBookBySlug(client, bookSlug);
  if (!book || book.status === "taken_down") return [];
  const result = await client.execute({
    sql: `SELECT e.* FROM reading_essays e JOIN reading_books b ON b.id = e.book_id
           WHERE e.book_id = ? AND e.visibility = 'public' AND ${readingPublicSql()}
           ORDER BY e.created_at DESC, e.id DESC`,
    args: [book.id],
  });
  const essays: PublicReadingEssayDto[] = [];
  for (const row of result.rows) {
    const essay = toPublicReadingEssayDto(asEssay(row), book);
    if (essay) essays.push(essay);
  }
  return essays;
}
