import { randomUUID } from "node:crypto";

import { cacheTag, type ReadingScheduleWeekDto } from "@powlshaw/contracts";
import { epubWordCount, sanitizeEpubHtml } from "../../lib/server/epub-splitter.ts";

import { canManageReading } from "../auth/management.ts";
import { recordAdminAuditLog } from "../admin/audit.ts";
import { getStorageProvider } from "../storage/index.ts";
import { parseCompletedIndices } from "./permissions.ts";
import {
  rebuildBookChapterSearchDocument,
  rebuildEssaySearchDocument,
} from "../search/documents.ts";
import { withWriteTransaction } from "../auth/identity.ts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db/index.ts";
import { parseScheduleWeeks, type PublicReadingBookListItemDto } from "./queries.ts";

type Reader = Pick<LibsqlClient, "execute">;

export interface AdminReadingBookInput {
  readonly slug: string;
  readonly title: string;
  readonly bookAuthor: string;
  readonly introMarkdown: string;
  readonly scheduleWeeks: readonly ReadingScheduleWeekDto[];
  readonly status: "recruiting" | "active" | "concluded" | "taken_down";
  readonly createOnly?: boolean;
  readonly accessMode: "enrolled_only" | "concluded_members_readonly";
  readonly copyrightBasis: "public_domain" | "licensed" | "club_internal_study";
  readonly copyrightNote: string;
}

export interface AdminReadingBookListItemDto extends Omit<
  PublicReadingBookListItemDto,
  "status" | "accessMode" | "totalEssaysCount"
> {
  readonly status: AdminReadingBookInput["status"];
  readonly deletedAt: string | null;
  readonly id: string;
  readonly copyrightBasis: string;
  readonly copyrightNote: string;
  readonly takenDownAt: string | null;
}

export type ReadingAdminResult =
  | { readonly ok: true; readonly bookSlug: string }
  | { readonly ok: false; readonly code: string; readonly status: 400 | 401 | 403 | 404 | 409 };

const ADMIN_SELECT = `SELECT b.*,
  (SELECT COUNT(*) FROM reading_enrollments e WHERE e.book_id = b.id) AS enrolled_member_count,
  (SELECT COUNT(*) FROM margin_bubbles m
    WHERE m.target_type = 'book_chapter' AND m.visibility = 'co_reading_shared'
      AND m.target_id IN (SELECT id FROM reading_chapters WHERE book_id = b.id)) AS shared_bubbles_count`;

function validScheduleWeeks(value: unknown): value is readonly ReadingScheduleWeekDto[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => {
      if (typeof entry !== "object" || entry === null) return false;
      const week = entry as Record<string, unknown>;
      return (
        Number.isInteger(week["weekNumber"]) &&
        Number(week["weekNumber"]) > 0 &&
        Number.isInteger(week["targetChapterIndex"]) &&
        Number(week["targetChapterIndex"]) >= 0 &&
        typeof week["label"] === "string" &&
        (week["dueAt"] === null ||
          week["dueAt"] === undefined ||
          (typeof week["dueAt"] === "string" && Number.isFinite(Date.parse(week["dueAt"]))))
      );
    })
  );
}

function validInput(input: AdminReadingBookInput): boolean {
  return (
    typeof input.slug === "string" &&
    /^[a-z0-9-]+$/.test(input.slug) &&
    input.slug.length >= 2 &&
    input.slug.length <= 80 &&
    typeof input.title === "string" &&
    input.title.trim().length >= 1 &&
    input.title.length <= 200 &&
    typeof input.bookAuthor === "string" &&
    input.bookAuthor.trim().length >= 1 &&
    input.bookAuthor.length <= 120 &&
    typeof input.introMarkdown === "string" &&
    input.introMarkdown.length <= 10000 &&
    validScheduleWeeks(input.scheduleWeeks) &&
    ["recruiting", "active", "concluded", "taken_down"].includes(input.status) &&
    ["enrolled_only", "concluded_members_readonly"].includes(input.accessMode) &&
    ["public_domain", "licensed", "club_internal_study"].includes(input.copyrightBasis) &&
    typeof input.copyrightNote === "string" &&
    input.copyrightNote.length <= 500
  );
}

async function rebuildReadingIndex(tx: Reader, id: string) {
  const now = new Date().toISOString();
  const chapters = await tx.execute({
    sql: "SELECT id FROM reading_chapters WHERE book_id=?",
    args: [id],
  });
  for (const row of chapters.rows)
    await rebuildBookChapterSearchDocument(tx, String(row["id"]), now);
  const essays = await tx.execute({
    sql: "SELECT id FROM reading_essays WHERE book_id=?",
    args: [id],
  });
  for (const row of essays.rows) await rebuildEssaySearchDocument(tx, String(row["id"]), now);
}

export async function listAdminReadingBooks(
  client: Reader,
): Promise<AdminReadingBookListItemDto[]> {
  const result = await client.execute({
    sql: `${ADMIN_SELECT} FROM reading_books b ORDER BY b.created_at DESC, b.id DESC`,
  });
  return result.rows.map((row) => ({
    id: String(row["id"]),
    slug: String(row["slug"]),
    title: String(row["title"]),
    bookAuthor: String(row["book_author"]),
    introMarkdown: String(row["intro_markdown"]),
    scheduleWeeks: parseScheduleWeeks(String(row["schedule_weeks_json"] ?? "[]")),
    status: String(row["status"]) as AdminReadingBookListItemDto["status"],
    accessMode: String(row["access_mode"]),
    copyrightBasis: String(row["copyright_basis"]),
    copyrightNote: String(row["copyright_note"]),
    deletedAt: row["deleted_at"] == null ? null : String(row["deleted_at"]),
    takenDownAt: row["taken_down_at"] === null ? null : String(row["taken_down_at"]),
    totalChapters: Number(row["total_chapters"] ?? 0),
    enrolledMemberCount: Number(row["enrolled_member_count"] ?? 0),
    totalSharedBubblesCount: Number(row["shared_bubbles_count"] ?? 0),
    createdDateLabel: String(row["created_at"]).slice(0, 10),
  }));
}

export async function upsertReadingBook(
  client: LibsqlClient,
  actorId: string,
  input: AdminReadingBookInput,
): Promise<ReadingAdminResult> {
  if (!(await canManageReading(client, actorId)))
    return { ok: false, code: "forbidden", status: 403 };
  if (typeof input !== "object" || input === null || !validInput(input)) {
    return { ok: false, code: "invalid_input", status: 400 };
  }
  try {
    return await withWriteTransaction(client, async (tx) => {
      if (!(await canManageReading(tx, actorId)))
        return { ok: false, code: "forbidden", status: 403 } as const;
      const existing = await tx.execute({
        sql: "SELECT id, status, deleted_at, title FROM reading_books WHERE slug = ? LIMIT 1",
        args: [input.slug],
      });
      const book = existing.rows[0];
      if (book && input.createOnly) return { ok: false, code: "slug_taken", status: 409 } as const;
      if (book?.["deleted_at"]) return { ok: false, code: "book_deleted", status: 409 } as const;
      if (input.status === "taken_down" && book?.["status"] !== "taken_down")
        return { ok: false, code: "invalid_input", status: 400 } as const;
      const scheduleWeeks = input.scheduleWeeks.map((week) => ({
        weekNumber: week.weekNumber,
        label: week.label,
        targetChapterIndex: week.targetChapterIndex,
        dueAt: week.dueAt ?? null,
      }));
      const values = [
        input.title,
        input.bookAuthor,
        input.introMarkdown,
        JSON.stringify(scheduleWeeks),
        input.status,
        input.accessMode,
        input.copyrightBasis,
        input.copyrightNote,
      ];
      if (book) {
        await tx.execute({
          sql: `UPDATE reading_books SET title = ?, book_author = ?, intro_markdown = ?,
                       schedule_weeks_json = ?, status = ?, access_mode = ?, copyright_basis = ?,
                       copyright_note = ?, taken_down_at=CASE WHEN ?='taken_down' THEN taken_down_at ELSE NULL END WHERE id = ?`,
          args: [...values, input.status, String(book["id"])],
        });
        if (
          input.status !== "taken_down" &&
          (book["status"] === "taken_down" || input.title !== book["title"])
        )
          await rebuildReadingIndex(tx, String(book["id"]));
      } else {
        await tx.execute({
          sql: `INSERT INTO reading_books
                  (id, slug, title, book_author, intro_markdown, schedule_weeks_json, status,
                   access_mode, copyright_basis, copyright_note, taken_down_at, total_chapters,
                   uploaded_by_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)`,
          args: [randomUUID(), input.slug, ...values, actorId, new Date().toISOString()],
        });
      }
      await mergePendingTagsInTransaction(tx, [
        cacheTag.reading(input.slug),
        cacheTag.searchFacets(),
      ]);
      return { ok: true, bookSlug: input.slug } as const;
    });
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      return { ok: false, code: "slug_taken", status: 409 };
    }
    throw error;
  }
}

export async function takeDownReadingBook(
  client: LibsqlClient,
  actorId: string,
  bookSlug: string,
  now = new Date(),
): Promise<ReadingAdminResult> {
  return changeVisibility(client, actorId, bookSlug, "down", now);
}

export function setReadingDeleted(
  client: LibsqlClient,
  actorId: string,
  slug: string,
  deleted: boolean,
) {
  return changeVisibility(client, actorId, slug, deleted ? "delete" : "restore", new Date());
}

async function changeVisibility(
  client: LibsqlClient,
  actorId: string,
  bookSlug: string,
  operation: "down" | "delete" | "restore",
  now: Date,
): Promise<ReadingAdminResult> {
  return withWriteTransaction(client, async (tx) => {
    if (!(await canManageReading(tx, actorId)))
      return { ok: false, code: "forbidden", status: 403 } as const;
    const result = await tx.execute({
      sql: "SELECT id, slug, deleted_at, deleted_from_status FROM reading_books WHERE slug = ? LIMIT 1",
      args: [bookSlug],
    });
    const book = result.rows[0];
    if (!book) return { ok: false, code: "not_found", status: 404 } as const;
    const bookId = String(book["id"]);
    if (operation === "restore") {
      if (!book["deleted_at"]) return { ok: false, code: "not_deleted", status: 409 } as const;
      await tx.execute({
        sql: "UPDATE reading_books SET status=deleted_from_status,deleted_at=NULL,deleted_from_status=NULL WHERE id=?",
        args: [bookId],
      });
      if (book["deleted_from_status"] !== "taken_down") await rebuildReadingIndex(tx, bookId);
    } else {
      if (book["deleted_at"]) return { ok: false, code: "book_deleted", status: 409 } as const;
      await tx.execute({
        sql: `DELETE FROM search_documents_fts WHERE rowid IN (
              SELECT d.rowid FROM search_documents d
               WHERE (d.doc_type = 'book_chapter' AND d.entity_id IN
                        (SELECT id FROM reading_chapters WHERE book_id = ?))
                  OR (d.doc_type = 'essay' AND d.entity_id IN
                        (SELECT id FROM reading_essays WHERE book_id = ?)))`,
        args: [bookId, bookId],
      });
      await tx.execute({
        sql: `DELETE FROM search_documents WHERE
              (doc_type = 'book_chapter' AND entity_id IN
                (SELECT id FROM reading_chapters WHERE book_id = ?))
              OR (doc_type = 'essay' AND entity_id IN
                (SELECT id FROM reading_essays WHERE book_id = ?))`,
        args: [bookId, bookId],
      });
      await tx.execute({
        sql:
          operation === "delete"
            ? "UPDATE reading_books SET deleted_from_status=status, status='taken_down',deleted_at=? WHERE id=?"
            : "UPDATE reading_books SET status = 'taken_down', taken_down_at = ? WHERE id = ?",
        args: [now.toISOString(), bookId],
      });
    }
    await mergePendingTagsInTransaction(tx, [
      cacheTag.reading(String(book["slug"])),
      cacheTag.searchFacets(),
    ]);
    return { ok: true, bookSlug: String(book["slug"]) } as const;
  });
}

export interface AdminReadingChapterItemDto {
  readonly id: string;
  readonly chapterIndex: number;
  readonly title: string;
  readonly wordCount: number;
  readonly bubbleCount: number;
  readonly previewText: string;
}

export type AdminReadingChapterOp =
  | { readonly action: "rename"; readonly chapterId: string; readonly title: string }
  | { readonly action: "delete"; readonly chapterId: string }
  | { readonly action: "merge_prev"; readonly chapterId: string }
  | { readonly action: "move"; readonly chapterId: string; readonly direction: "up" | "down" };

export type ReadingChapterMutationResult =
  | {
      readonly ok: true;
      readonly bookSlug: string;
      readonly totalChapters: number;
      readonly chapters: readonly AdminReadingChapterItemDto[];
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly status: 400 | 401 | 403 | 404 | 409;
    };

function previewSnippet(html: string): string {
  const plain = html
    .replace(/<[^>]*>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const chars = Array.from(plain);
  return chars.length <= 140 ? plain : `${chars.slice(0, 138).join("")}……`;
}

export async function listAdminReadingChapters(
  client: Reader,
  bookSlug: string,
): Promise<AdminReadingChapterItemDto[] | null> {
  const bookRes = await client.execute({
    sql: "SELECT id FROM reading_books WHERE slug = ? LIMIT 1",
    args: [bookSlug],
  });
  const book = bookRes.rows[0];
  if (!book) return null;
  const bookId = String(book["id"]);
  const rows = await client.execute({
    sql: `SELECT c.id, c.chapter_index, c.title, c.word_count, c.sanitized_html,
                 (SELECT COUNT(*) FROM margin_bubbles m
                   WHERE m.target_type = 'book_chapter' AND m.target_id = c.id) AS bubble_count
            FROM reading_chapters c
           WHERE c.book_id = ?
           ORDER BY c.chapter_index ASC`,
    args: [bookId],
  });
  return rows.rows.map((row) => ({
    id: String(row["id"]),
    chapterIndex: Number(row["chapter_index"]),
    title: String(row["title"]),
    wordCount: Number(row["word_count"] ?? 0),
    bubbleCount: Number(row["bubble_count"] ?? 0),
    previewText: previewSnippet(String(row["sanitized_html"] ?? "")),
  }));
}

function countHtmlProseBlocks(html: string): number {
  const matches = html.match(/<(?:p|blockquote|li|h2|h3|pre)(?=[\s>])/giu);
  return matches ? matches.length : 0;
}

async function compactChapterIndices(
  tx: Reader,
  bookId: string,
  orderedIds: readonly string[],
  oldIndexById: ReadonlyMap<string, number>,
): Promise<void> {
  // Shift all chapter_index values negative first so UNIQUE(book_id, chapter_index) never collides.
  await tx.execute({
    sql: "UPDATE reading_chapters SET chapter_index = -chapter_index - 100000 WHERE book_id = ?",
    args: [bookId],
  });
  await tx.execute({
    sql: `UPDATE media_assets
             SET chapter_index = -chapter_index - 100000
           WHERE owner_type = 'reading_book' AND owner_id = ? AND chapter_index IS NOT NULL`,
    args: [bookId],
  });
  const newIndexByOld = new Map<number, number>();
  for (let i = 0; i < orderedIds.length; i += 1) {
    const id = orderedIds[i]!;
    const nextIndex = i + 1;
    await tx.execute({
      sql: "UPDATE reading_chapters SET chapter_index = ? WHERE id = ?",
      args: [nextIndex, id],
    });
    await tx.execute({
      sql: "UPDATE reading_bookmarks SET chapter_index = ? WHERE chapter_id = ?",
      args: [nextIndex, id],
    });
    const oldIndex = oldIndexById.get(id);
    if (oldIndex !== undefined) {
      newIndexByOld.set(oldIndex, nextIndex);
      await tx.execute({
        sql: `UPDATE media_assets
                 SET chapter_index = ?
               WHERE owner_type = 'reading_book' AND owner_id = ? AND chapter_index = ?`,
        args: [nextIndex, bookId, -oldIndex - 100000],
      });
    }
  }
  await tx.execute({
    sql: "UPDATE reading_books SET total_chapters = ? WHERE id = ?",
    args: [orderedIds.length, bookId],
  });
  const enrRows = await tx.execute({
    sql: "SELECT id, last_chapter_index, completed_chapters_json FROM reading_enrollments WHERE book_id = ?",
    args: [bookId],
  });
  for (const row of enrRows.rows) {
    const oldLast = Number(row["last_chapter_index"] ?? 1);
    const mappedLast = newIndexByOld.get(oldLast);
    let nextLast = oldLast;
    if (orderedIds.length === 0) {
      nextLast = 1;
    } else if (mappedLast !== undefined) {
      nextLast = mappedLast;
    } else {
      // Chapter at oldLast was deleted/merged: map to nearest surviving chapter <= oldLast (or clamp).
      let fallback = 1;
      for (const [oldIdx, newIdx] of newIndexByOld.entries()) {
        if (oldIdx < oldLast && newIdx > fallback) fallback = newIdx;
      }
      nextLast = Math.min(Math.max(1, fallback), orderedIds.length);
    }

    const completed = parseCompletedIndices(String(row["completed_chapters_json"] ?? "[]"));
    const remapped = new Set<number>();
    for (const ch of completed) {
      const mapped = newIndexByOld.get(ch);
      if (mapped !== undefined) {
        remapped.add(mapped);
      }
    }
    const nextJson = JSON.stringify([...remapped].sort((a, b) => a - b));
    if (nextJson !== String(row["completed_chapters_json"] ?? "[]") || nextLast !== oldLast) {
      await tx.execute({
        sql: "UPDATE reading_enrollments SET last_chapter_index = ?, completed_chapters_json = ? WHERE id = ?",
        args: [nextLast, nextJson, String(row["id"])],
      });
    }
  }
  const essayRows = await tx.execute({
    sql: `SELECT id, max_spoiler_chapter_index FROM reading_essays
           WHERE book_id = ? AND max_spoiler_chapter_index IS NOT NULL`,
    args: [bookId],
  });
  for (const row of essayRows.rows) {
    const oldMax = Number(row["max_spoiler_chapter_index"]);
    const mapped = newIndexByOld.get(oldMax);
    const nextMax =
      orderedIds.length === 0
        ? null
        : mapped !== undefined
          ? mapped
          : Math.min(Math.max(1, oldMax), orderedIds.length);
    if (nextMax !== oldMax) {
      await tx.execute({
        sql: "UPDATE reading_essays SET max_spoiler_chapter_index = ? WHERE id = ?",
        args: [nextMax, String(row["id"])],
      });
    }
  }
}

export async function mutateAdminReadingChapter(
  client: LibsqlClient,
  actorId: string,
  bookSlug: string,
  op: AdminReadingChapterOp,
): Promise<ReadingChapterMutationResult> {
  if (!(await canManageReading(client, actorId))) {
    return { ok: false, code: "forbidden", status: 403 };
  }
  let orphanMediaKeys: string[] = [];
  const txResult = await withWriteTransaction(client, async (tx) => {
    if (!(await canManageReading(tx, actorId))) {
      return { ok: false, code: "forbidden", status: 403 } as const;
    }
    const bookRes = await tx.execute({
      sql: "SELECT id, slug, status, deleted_at FROM reading_books WHERE slug = ? LIMIT 1",
      args: [bookSlug],
    });
    const book = bookRes.rows[0];
    if (!book || book["deleted_at"] !== null) {
      return { ok: false, code: "not_found", status: 404 } as const;
    }
    if (String(book["status"]) === "taken_down") {
      return { ok: false, code: "book_taken_down", status: 403 } as const;
    }
    const bookId = String(book["id"]);
    const chaptersRes = await tx.execute({
      sql: `SELECT id, chapter_index, title, sanitized_html, word_count
              FROM reading_chapters
             WHERE book_id = ?
             ORDER BY chapter_index ASC`,
      args: [bookId],
    });
    const rows = chaptersRes.rows.map((r) => ({
      id: String(r["id"]),
      chapterIndex: Number(r["chapter_index"]),
      title: String(r["title"]),
      sanitizedHtml: String(r["sanitized_html"] ?? ""),
      wordCount: Number(r["word_count"] ?? 0),
    }));
    const targetIdx = rows.findIndex((r) => r.id === op.chapterId);
    if (targetIdx < 0) return { ok: false, code: "not_found", status: 404 } as const;
    const target = rows[targetIdx]!;
    const oldIndexById = new Map(rows.map((r) => [r.id, r.chapterIndex]));
    const nowIso = new Date().toISOString();

    if (op.action === "rename") {
      const nextTitle = op.title.trim();
      if (nextTitle.length === 0 || nextTitle.length > 160) {
        return { ok: false, code: "invalid_input", status: 400 } as const;
      }
      await tx.execute({
        sql: "UPDATE reading_chapters SET title = ? WHERE id = ?",
        args: [nextTitle, target.id],
      });
      await rebuildBookChapterSearchDocument(tx, target.id, nowIso);
    } else if (op.action === "delete") {
      const bubbleRes = await tx.execute({
        sql: "SELECT COUNT(*) AS n FROM margin_bubbles WHERE target_type = 'book_chapter' AND target_id = ?",
        args: [target.id],
      });
      if (Number(bubbleRes.rows[0]?.["n"] ?? 0) > 0) {
        return { ok: false, code: "chapter_has_bubbles", status: 409 } as const;
      }
      const mediaKeysRes = await tx.execute({
        sql: "SELECT storage_key FROM media_assets WHERE owner_type = 'reading_book' AND owner_id = ? AND chapter_index = ?",
        args: [bookId, target.chapterIndex],
      });
      orphanMediaKeys = mediaKeysRes.rows
        .map((r) => String(r["storage_key"] ?? ""))
        .filter((key) => key.length > 0);
      await tx.execute({
        sql: `DELETE FROM search_documents_fts WHERE rowid IN (
                SELECT rowid FROM search_documents WHERE doc_type = 'book_chapter' AND entity_id = ?)`,
        args: [target.id],
      });
      await tx.execute({
        sql: "DELETE FROM search_documents WHERE doc_type = 'book_chapter' AND entity_id = ?",
        args: [target.id],
      });
      await tx.execute({
        sql: "DELETE FROM media_assets WHERE owner_type = 'reading_book' AND owner_id = ? AND chapter_index = ?",
        args: [bookId, target.chapterIndex],
      });
      await tx.execute({
        sql: "DELETE FROM reading_chapters WHERE id = ?",
        args: [target.id],
      });
      const remaining = rows.filter((r) => r.id !== target.id).map((r) => r.id);
      await compactChapterIndices(tx, bookId, remaining, oldIndexById);
    } else if (op.action === "merge_prev") {
      if (targetIdx === 0) {
        return { ok: false, code: "invalid_input", status: 400 } as const;
      }
      const prev = rows[targetIdx - 1]!;
      const prevBlockCount = countHtmlProseBlocks(prev.sanitizedHtml);
      const headingOffset = target.title ? 1 : 0;
      const paraOffset = prevBlockCount + headingOffset;
      const safeHeading = target.title
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      const mergedHtml = sanitizeEpubHtml(
        `${prev.sanitizedHtml}\n${safeHeading ? `<h2>${safeHeading}</h2>\n` : ""}${target.sanitizedHtml}`,
      );
      const mergedWords = epubWordCount(mergedHtml);
      await tx.execute({
        sql: "UPDATE reading_chapters SET sanitized_html = ?, word_count = ? WHERE id = ?",
        args: [mergedHtml, mergedWords, prev.id],
      });
      await tx.execute({
        sql: `UPDATE margin_bubbles
                 SET target_id = ?,
                     paragraph_index = CASE WHEN paragraph_index >= 0 THEN paragraph_index + ? ELSE paragraph_index END
               WHERE target_type = 'book_chapter' AND target_id = ?`,
        args: [prev.id, paraOffset, target.id],
      });
      const bmRows = await tx.execute({
        sql: "SELECT id, user_id, paragraph_index FROM reading_bookmarks WHERE chapter_id = ?",
        args: [target.id],
      });
      for (const bm of bmRows.rows) {
        const bmId = String(bm["id"]);
        const bmUserId = String(bm["user_id"]);
        const nextPara = Number(bm["paragraph_index"]) + paraOffset;
        const collision = await tx.execute({
          sql: "SELECT 1 FROM reading_bookmarks WHERE chapter_id = ? AND user_id = ? AND paragraph_index = ? LIMIT 1",
          args: [prev.id, bmUserId, nextPara],
        });
        if (collision.rows.length > 0) {
          await tx.execute({ sql: "DELETE FROM reading_bookmarks WHERE id = ?", args: [bmId] });
        } else {
          await tx.execute({
            sql: "UPDATE reading_bookmarks SET chapter_id = ?, chapter_index = ?, paragraph_index = ? WHERE id = ?",
            args: [prev.id, prev.chapterIndex, nextPara, bmId],
          });
        }
      }
      await tx.execute({
        sql: `UPDATE media_assets SET chapter_index = ?
               WHERE owner_type = 'reading_book' AND owner_id = ? AND chapter_index = ?`,
        args: [prev.chapterIndex, bookId, target.chapterIndex],
      });
      await tx.execute({
        sql: `DELETE FROM search_documents_fts WHERE rowid IN (
                SELECT rowid FROM search_documents WHERE doc_type = 'book_chapter' AND entity_id = ?)`,
        args: [target.id],
      });
      await tx.execute({
        sql: "DELETE FROM search_documents WHERE doc_type = 'book_chapter' AND entity_id = ?",
        args: [target.id],
      });
      await tx.execute({
        sql: "DELETE FROM reading_chapters WHERE id = ?",
        args: [target.id],
      });
      const remaining = rows.filter((r) => r.id !== target.id).map((r) => r.id);
      await compactChapterIndices(tx, bookId, remaining, oldIndexById);
      await rebuildBookChapterSearchDocument(tx, prev.id, nowIso);
    } else if (op.action === "move") {
      const swapIdx = op.direction === "up" ? targetIdx - 1 : targetIdx + 1;
      if (swapIdx < 0 || swapIdx >= rows.length) {
        return { ok: false, code: "invalid_input", status: 400 } as const;
      }
      const ordered = rows.map((r) => r.id);
      const tmp = ordered[targetIdx]!;
      const swapped = ordered[swapIdx]!;
      ordered[targetIdx] = swapped;
      ordered[swapIdx] = tmp;
      await compactChapterIndices(tx, bookId, ordered, oldIndexById);
      await rebuildBookChapterSearchDocument(tx, tmp, nowIso);
      await rebuildBookChapterSearchDocument(tx, swapped, nowIso);
    } else {
      return { ok: false, code: "invalid_input", status: 400 } as const;
    }

    await recordAdminAuditLog(tx, {
      actorUserId: actorId,
      action: `reading_chapter_${op.action}`,
      targetType: "reading_book",
      targetId: bookId,
      metadata: { bookSlug, chapterId: target.id, chapterIndex: target.chapterIndex },
      createdAt: nowIso,
    });
    await mergePendingTagsInTransaction(tx, [
      cacheTag.reading(String(book["slug"])),
      cacheTag.searchFacets(),
    ]);
    const refreshed = (await listAdminReadingChapters(tx, bookSlug)) ?? [];
    return {
      ok: true as const,
      bookSlug: String(book["slug"]),
      totalChapters: refreshed.length,
      chapters: refreshed,
    };
  });

  if (txResult.ok && orphanMediaKeys.length > 0) {
    try {
      const storage = getStorageProvider();
      await Promise.all(
        orphanMediaKeys.map((key) => storage.deleteObject("media", key).catch(() => undefined)),
      );
    } catch {
      // Storage provider may be unconfigured in memory-only unit tests; GC handles leftovers.
    }
  }
  return txResult;
}
