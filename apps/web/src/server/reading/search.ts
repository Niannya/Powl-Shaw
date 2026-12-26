/**
 * In-book co-reading full-text & annotation search.
 * Text follows body access. Shared notes require active enrollment, even on concluded books.
 */
import { CHAPTER_NOTE_PARAGRAPH_INDEX } from "@powlshaw/contracts";
import { decodeHtmlEntities } from "../../lib/server/epub-splitter.ts";
import { loadPublicBadgesForRows } from "../auth/public-badges.ts";
import type { LibsqlClient } from "../db/index.ts";
import { WITHDRAWN_BUBBLE_PLACEHOLDER } from "./bubbles.ts";
import { findReaderBook, readingBodySql, readingInteractionSql } from "./permissions.ts";

type Reader = Pick<LibsqlClient, "execute">;

export interface ReadingTextSearchHitDto {
  readonly chapterIndex: number;
  readonly chapterTitle: string;
  readonly snippet: string;
  readonly matchOffset: number;
}

export interface ReadingBubbleSearchHitDto {
  readonly bubbleRef: string;
  readonly chapterIndex: number;
  readonly chapterTitle: string;
  readonly paragraphIndex: number;
  readonly displayName: string;
  readonly isChapterNote: boolean;
  readonly isMine: boolean;
  readonly quoteExact: string;
  readonly noteText: string;
  readonly createdDateLabel: string;
}

function s(v: unknown): string {
  return typeof v === "string" ? v : String(v ?? "");
}

function n(v: unknown): number {
  return typeof v === "number" ? v : Number(v ?? 0);
}

function stripHtmlToPlain(html: string): string {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|blockquote|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(stripped)
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n+/g, " ")
    .trim();
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

function buildSnippet(
  plain: string,
  needleLower: string,
): { snippet: string; matchOffset: number } | null {
  const hayLower = plain.toLowerCase();
  const idx = hayLower.indexOf(needleLower);
  if (idx < 0) return null;
  const start = Math.max(0, idx - 28);
  const end = Math.min(plain.length, idx + needleLower.length + 46);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < plain.length ? "…" : "";
  return {
    snippet: `${prefix}${plain.slice(start, end)}${suffix}`,
    matchOffset: idx,
  };
}

export async function searchReadingBook(
  client: Reader,
  actorId: string | null,
  bookSlug: string,
  params: {
    readonly scope: "text" | "bubbles";
    readonly q: string;
    readonly limit?: number;
  },
): Promise<
  | {
      readonly ok: true;
      readonly scope: "text" | "bubbles";
      readonly spoilerFiltered: boolean;
      readonly textHits: readonly ReadingTextSearchHitDto[];
      readonly bubbleHits: readonly ReadingBubbleSearchHitDto[];
    }
  | { readonly ok: false; readonly code: string; readonly status: 400 | 401 | 403 | 404 }
> {
  if (!actorId) return { ok: false, code: "unauthorized", status: 401 };
  const rawQ = params.q.replace(/\s+/gu, " ").trim().slice(0, 64);
  const q = rawQ.normalize("NFKC").slice(0, 64);
  if (rawQ.length < 1) return { ok: false, code: "invalid_input", status: 400 };
  const book = await findReaderBook(client, bookSlug, actorId);
  if (!book) return { ok: false, code: "not_found", status: 404 };
  if (!book.canRead || (params.scope === "bubbles" && !book.canInteract)) {
    return { ok: false, code: "not_enrolled", status: 403 };
  }
  const safeLimit = Math.max(1, Math.min(params.limit ?? 30, 60));
  const rawLike = `%${escapeLike(rawQ)}%`;
  const nfkcLike = `%${escapeLike(q)}%`;
  const maxChapterCap = book.totalChapters > 0 ? book.totalChapters : 0;

  if (params.scope === "bubbles") {
    const res = await client.execute({
      sql: `SELECT m.id, m.user_id, m.author_id, m.visibility, m.display_name, m.paragraph_index,
                   m.quote_exact, m.note_text, m.created_at,
                   c.chapter_index, c.title AS chapter_title
              FROM margin_bubbles m
              JOIN reading_chapters c ON m.target_type = 'book_chapter' AND c.id = m.target_id
              JOIN reading_books b ON b.id = c.book_id
              JOIN users viewer ON viewer.id = ?
              LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
              LEFT JOIN users u
                ON m.author_id IS NULL AND u.id = m.user_id AND u.status = 'active' AND u.is_active = 1
             WHERE c.book_id = ? AND ${readingInteractionSql()}
               AND (? = 0 OR c.chapter_index <= ?)
               AND m.note_text <> ?
               AND (m.visibility = 'co_reading_shared' OR m.user_id = ?)
               AND (
                 m.quote_exact LIKE ? ESCAPE '\\'
                 OR m.quote_exact LIKE ? ESCAPE '\\'
                 OR m.note_text LIKE ? ESCAPE '\\'
                 OR m.note_text LIKE ? ESCAPE '\\'
                 OR COALESCE(NULLIF(u.profile_nickname, ''), m.display_name) LIKE ? ESCAPE '\\'
                 OR COALESCE(NULLIF(u.profile_nickname, ''), m.display_name) LIKE ? ESCAPE '\\'
               )
             ORDER BY c.chapter_index ASC, m.created_at DESC
             LIMIT ?`,
      args: [
        actorId,
        book.id,
        maxChapterCap,
        maxChapterCap,
        WITHDRAWN_BUBBLE_PLACEHOLDER,
        actorId,
        rawLike,
        nfkcLike,
        rawLike,
        nfkcLike,
        rawLike,
        nfkcLike,
        safeLimit,
      ],
    });
    const badges = await loadPublicBadgesForRows(
      client,
      res.rows
        .filter((row) => s(row["visibility"]) === "co_reading_shared")
        .map((row) => ({
          key: s(row["id"]),
          userId: s(row["user_id"]),
          authorId: row["author_id"] === null ? null : s(row["author_id"]),
          anonymous: false,
        })),
    );
    const bubbleHits: ReadingBubbleSearchHitDto[] = res.rows.map((row) => {
      const id = s(row["id"]);
      const authorId = row["author_id"] === null ? null : s(row["author_id"]);
      const badge = s(row["visibility"]) === "co_reading_shared" ? badges.get(id) : undefined;
      const paragraphIndex = n(row["paragraph_index"]);
      return {
        bubbleRef: id,
        chapterIndex: n(row["chapter_index"]),
        chapterTitle: s(row["chapter_title"]),
        paragraphIndex,
        displayName: authorId === null && badge ? badge.nickname : s(row["display_name"]),
        isChapterNote: paragraphIndex === CHAPTER_NOTE_PARAGRAPH_INDEX,
        isMine: s(row["user_id"]) === actorId,
        quoteExact: s(row["quote_exact"]),
        noteText: s(row["note_text"]),
        createdDateLabel: s(row["created_at"]).slice(0, 10),
      };
    });
    return { ok: true, scope: "bubbles", spoilerFiltered: false, textHits: [], bubbleHits };
  }

  const needleLower = q.toLowerCase();
  const textHits: ReadingTextSearchHitDto[] = [];
  const batchSize = 16;
  let afterIndex = 0;
  while (textHits.length < safeLimit) {
    const chaptersRes = await client.execute({
      sql: `SELECT c.chapter_index, c.title, c.sanitized_html
            FROM reading_chapters c
            JOIN reading_books b ON b.id = c.book_id
            JOIN users viewer ON viewer.id = ?
            LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
           WHERE c.book_id = ? AND c.chapter_index > ? AND ${readingBodySql()}
             AND (? = 0 OR c.chapter_index <= ?)
           ORDER BY c.chapter_index ASC LIMIT ?`,
      args: [actorId, book.id, afterIndex, maxChapterCap, maxChapterCap, batchSize],
    });
    for (const row of chaptersRes.rows) {
      const chIdx = n(row["chapter_index"]);
      const title = s(row["title"]);
      const plain = stripHtmlToPlain(s(row["sanitized_html"])).normalize("NFKC");
      const hit = buildSnippet(plain, needleLower);
      if (hit) {
        textHits.push({
          chapterIndex: chIdx,
          chapterTitle: title,
          snippet: hit.snippet,
          matchOffset: hit.matchOffset,
        });
      } else if (title.normalize("NFKC").toLowerCase().includes(needleLower)) {
        textHits.push({
          chapterIndex: chIdx,
          chapterTitle: title,
          snippet: plain.slice(0, 68) + (plain.length > 68 ? "…" : ""),
          matchOffset: 0,
        });
      }
      if (textHits.length >= safeLimit) break;
    }
    if (chaptersRes.rows.length < batchSize) break;
    afterIndex = n(chaptersRes.rows.at(-1)!["chapter_index"]);
    if (maxChapterCap && afterIndex >= maxChapterCap) break;
  }

  if (textHits.length) {
    // An empty later batch can also mean that access was revoked during the scan.
    const latest = await findReaderBook(client, bookSlug, actorId);
    if (!latest || latest.id !== book.id) return { ok: false, code: "not_found", status: 404 };
    if (!latest.canRead) return { ok: false, code: "not_enrolled", status: 403 };
  }
  return { ok: true, scope: "text", spoilerFiltered: false, textHits, bubbleHits: [] };
}
