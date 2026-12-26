import { randomUUID } from "node:crypto";
import { z } from "@powlshaw/contracts";
import { withWriteTransaction } from "../auth/identity.ts";
import { enforceNamedAction } from "../auth/rate-limit.ts";
import type { LibsqlClient } from "../db/index.ts";
import {
  findReaderBook,
  findReadingBookBySlug,
  loadChapterAccess,
  readingLive,
  readingBodySql,
} from "./permissions.ts";

type Reader = Pick<LibsqlClient, "execute">;

const MAX_BOOKMARKS_PER_BOOK = 200;

export interface ReadingBookmarkDto {
  readonly id: string;
  readonly chapterIndex: number;
  readonly chapterTitle: string;
  readonly paragraphIndex: number;
  readonly charOffset: number;
  readonly quoteSnippet: string;
  readonly noteLabel: string;
  readonly createdDateLabel: string;
  readonly updatedAt: string;
}

export const createBookmarkSchema = z.strictObject({
  chapterIndex: z.number().int().min(1),
  paragraphIndex: z.number().int().min(0).max(50_000),
  charOffset: z.number().int().min(0).max(200_000).default(0),
  quoteSnippet: z.string().trim().max(160).default(""),
  noteLabel: z.string().trim().max(120).default(""),
});

export const updateBookmarkNoteSchema = z.strictObject({
  noteLabel: z.string().trim().max(120),
});

function s(v: unknown): string {
  return typeof v === "string" ? v : String(v ?? "");
}

function n(v: unknown): number {
  return typeof v === "number" ? v : Number(v ?? 0);
}

export async function listBookBookmarks(
  client: Reader,
  actorId: string | null,
  bookSlug: string,
): Promise<
  | { readonly ok: true; readonly bookmarks: readonly ReadingBookmarkDto[] }
  | { readonly ok: false; readonly code: string; readonly status: 401 | 403 | 404 }
> {
  if (!actorId) return { ok: false, code: "unauthorized", status: 401 };
  const book = await findReaderBook(client, bookSlug, actorId);
  if (!book) return { ok: false, code: "not_found", status: 404 };
  if (!book.canRead) return { ok: false, code: "not_enrolled", status: 403 };

  const res = await client.execute({
    sql: `SELECT bm.id, c.chapter_index AS chapter_index, bm.paragraph_index, bm.char_offset,
                 bm.quote_snippet, bm.note_label, bm.created_at, bm.updated_at,
                 c.title AS chapter_title
            FROM reading_bookmarks bm
            JOIN reading_chapters c ON c.id = bm.chapter_id AND c.book_id = bm.book_id
            JOIN reading_books b ON b.id = c.book_id
            JOIN users viewer ON viewer.id = ?
            LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
           WHERE bm.book_id = ? AND bm.user_id = viewer.id AND ${readingBodySql()}
           ORDER BY c.chapter_index ASC, bm.paragraph_index ASC, bm.created_at DESC`,
    args: [actorId, book.id],
  });

  const bookmarks: ReadingBookmarkDto[] = res.rows.map((row) => ({
    id: s(row["id"]),
    chapterIndex: n(row["chapter_index"]),
    chapterTitle: s(row["chapter_title"]),
    paragraphIndex: n(row["paragraph_index"]),
    charOffset: n(row["char_offset"]),
    quoteSnippet: s(row["quote_snippet"]),
    noteLabel: s(row["note_label"]),
    createdDateLabel: s(row["created_at"]).slice(0, 10),
    updatedAt: s(row["updated_at"]),
  }));

  return { ok: true, bookmarks };
}

export async function upsertBookBookmark(
  client: LibsqlClient,
  actorId: string | null,
  bookSlug: string,
  rawInput: unknown,
): Promise<
  | { readonly ok: true; readonly bookmark: ReadingBookmarkDto; readonly created: boolean }
  | {
      readonly ok: false;
      readonly code: string;
      readonly status: 400 | 401 | 403 | 404 | 429;
      readonly retryAfterSeconds?: number;
    }
> {
  if (!actorId) return { ok: false, code: "unauthorized", status: 401 };
  const limited = await enforceNamedAction(client, "bookmark_write", actorId);
  if (!limited.allowed) {
    return {
      ok: false,
      code: "rate_limited",
      status: 429,
      retryAfterSeconds: limited.retryAfterSeconds,
    };
  }
  const parsed = createBookmarkSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, code: "invalid_input", status: 400 };
  const book = await findReadingBookBySlug(client, bookSlug);
  if (!book || !readingLive(book)) return { ok: false, code: "not_found", status: 404 };

  const nowIso = new Date().toISOString();
  const quoteSnippet = parsed.data.quoteSnippet.replace(/\s+/g, " ").trim().slice(0, 160);
  const noteLabel = parsed.data.noteLabel.trim().slice(0, 120);

  // Enforce per-book bookmark cap atomically inside a write transaction to prevent TOCTOU bypass.
  const writeOutcome = await withWriteTransaction(client, async (tx) => {
    const access = await loadChapterAccess(tx, book.id, actorId, parsed.data.chapterIndex);
    if (!access.ok)
      return {
        ok: false as const,
        code: access.reason,
        status:
          access.reason === "not_found" || access.reason === "taken_down"
            ? (404 as const)
            : (403 as const),
      };
    const countCheck = (
      await tx.execute({
        sql: `SELECT COUNT(*) AS total,
                     EXISTS(
                       SELECT 1 FROM reading_bookmarks
                        WHERE chapter_id = ? AND user_id = ? AND paragraph_index = ?
                     ) AS anchor_exists
                FROM reading_bookmarks
               WHERE book_id = ? AND user_id = ?`,
        args: [access.chapter.id, actorId, parsed.data.paragraphIndex, book.id, actorId],
      })
    ).rows[0];
    const anchorExisted = Number(countCheck?.["anchor_exists"] ?? 0) === 1;
    if (!anchorExisted && Number(countCheck?.["total"] ?? 0) >= MAX_BOOKMARKS_PER_BOOK) {
      return { ok: false as const, code: "bookmark_limit_reached", status: 400 as const };
    }

    const candidateId = `rbm-${randomUUID()}`;
    const upserted = await tx.execute({
      sql: `INSERT INTO reading_bookmarks
              (id, book_id, chapter_id, chapter_index, user_id, paragraph_index, char_offset,
               quote_snippet, note_label, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(chapter_id, user_id, paragraph_index) DO UPDATE SET
              chapter_index = excluded.chapter_index,
              char_offset = excluded.char_offset,
              quote_snippet = excluded.quote_snippet,
              note_label = excluded.note_label,
              updated_at = excluded.updated_at
            RETURNING id, created_at`,
      args: [
        candidateId,
        book.id,
        access.chapter.id,
        access.chapter.chapter_index,
        actorId,
        parsed.data.paragraphIndex,
        parsed.data.charOffset,
        quoteSnippet,
        noteLabel,
        nowIso,
        nowIso,
      ],
    });
    const savedRow = upserted.rows[0];
    const savedId = savedRow ? s(savedRow["id"]) : candidateId;
    const savedCreatedAt = savedRow ? s(savedRow["created_at"]) : nowIso;
    const created = savedId === candidateId;
    return { ok: true as const, savedId, savedCreatedAt, created, access };
  });

  if (!writeOutcome.ok) return writeOutcome;
  const { savedId, savedCreatedAt, created, access } = writeOutcome;

  return {
    ok: true,
    created,
    bookmark: {
      id: savedId,
      chapterIndex: access.chapter.chapter_index,
      chapterTitle: access.chapter.title,
      paragraphIndex: parsed.data.paragraphIndex,
      charOffset: parsed.data.charOffset,
      quoteSnippet,
      noteLabel,
      createdDateLabel: savedCreatedAt.slice(0, 10),
      updatedAt: nowIso,
    },
  };
}

export async function updateBookBookmarkNote(
  client: LibsqlClient,
  actorId: string | null,
  bookSlug: string,
  bookmarkId: string,
  rawInput: unknown,
): Promise<
  | {
      readonly ok: true;
      readonly id: string;
      readonly noteLabel: string;
      readonly updatedAt: string;
    }
  | { readonly ok: false; readonly code: string; readonly status: 400 | 401 | 403 | 404 }
> {
  if (!actorId) return { ok: false, code: "unauthorized", status: 401 };
  const parsed = updateBookmarkNoteSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, code: "invalid_input", status: 400 };
  return withWriteTransaction(client, async (tx) => {
    const book = await findReaderBook(tx, bookSlug, actorId);
    if (!book?.canRead) return { ok: false as const, code: "not_found", status: 404 as const };

    const noteLabel = parsed.data.noteLabel.trim().slice(0, 120);
    const nowIso = new Date().toISOString();
    const res = await tx.execute({
      sql: `UPDATE reading_bookmarks SET note_label = ?, updated_at = ?
           WHERE id = ? AND book_id = ? AND user_id = ?`,
      args: [noteLabel, nowIso, bookmarkId, book.id, actorId],
    });
    if (res.rowsAffected === 0)
      return { ok: false as const, code: "not_found", status: 404 as const };
    return { ok: true as const, id: bookmarkId, noteLabel, updatedAt: nowIso };
  });
}

export async function deleteBookBookmark(
  client: LibsqlClient,
  actorId: string | null,
  bookSlug: string,
  bookmarkId: string,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly code: string; readonly status: 401 | 404 }
> {
  if (!actorId) return { ok: false, code: "unauthorized", status: 401 };
  return withWriteTransaction(client, async (tx) => {
    const book = await findReaderBook(tx, bookSlug, actorId);
    if (!book?.canRead) return { ok: false as const, code: "not_found", status: 404 as const };

    const res = await tx.execute({
      sql: `DELETE FROM reading_bookmarks WHERE id = ? AND book_id = ? AND user_id = ?`,
      args: [bookmarkId, book.id, actorId],
    });
    if (res.rowsAffected === 0)
      return { ok: false as const, code: "not_found", status: 404 as const };
    return { ok: true as const };
  });
}
