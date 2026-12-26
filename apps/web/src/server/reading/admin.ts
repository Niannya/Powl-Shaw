import { queueRevocation, pushRevocation } from "./revocation-push";
import type { RevocationEvent } from "@powlshaw/contracts";
import { randomUUID } from "node:crypto";
import sanitizeHtml from "sanitize-html";

import { cacheTag, type ReadingScheduleWeekDto } from "@powlshaw/contracts";
import { epubWordCount, sanitizeEpubHtml } from "../../lib/server/epub-splitter.ts";

import { canManageReading } from "../auth/management.ts";
import { recordAdminAuditLog } from "../admin/audit.ts";
import { getStorageProvider } from "../storage/index.ts";
import { beginBookReset, finishBookReset } from "./book-reset.ts";
import { parseCompletedIndices, readingLiveSql } from "./permissions.ts";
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
    let pending: RevocationEvent | undefined;
    const outcome = await withWriteTransaction(client, async (tx) => {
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
        const restoring = book["status"] === "taken_down" && input.status !== "taken_down";
        if (restoring) await beginBookReset(tx, String(book["id"]));
        await tx.execute({
          sql: `UPDATE reading_books SET title = ?, book_author = ?, intro_markdown = ?,
                       schedule_weeks_json = ?, status = ?, access_mode = ?, copyright_basis = ?,
                       copyright_note = ?, taken_down_at=CASE WHEN ?='taken_down' THEN taken_down_at ELSE NULL END WHERE id = ?`,
          args: [...values, input.status, String(book["id"])],
        });
        if (restoring) {
          await finishBookReset(tx, String(book["id"]), new Date().toISOString());
          pending = await queueRevocation(tx, String(book["id"]), "restored");
        }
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
        cacheTag.readingIndex(),
        cacheTag.searchFacets(),
      ]);
      return { ok: true, bookSlug: input.slug } as const;
    });
    if (pending) await pushRevocation(client, pending);
    return outcome;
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
  let pending: RevocationEvent | undefined;
  const outcome = await withWriteTransaction(client, async (tx) => {
    if (!(await canManageReading(tx, actorId)))
      return { ok: false, code: "forbidden", status: 403 } as const;
    const result = await tx.execute({
      sql: "SELECT id, slug,status,taken_down_at, deleted_at, deleted_from_status FROM reading_books WHERE slug = ? LIMIT 1",
      args: [bookSlug],
    });
    const book = result.rows[0];
    if (!book) return { ok: false, code: "not_found", status: 404 } as const;
    const bookId = String(book["id"]);
    if (operation === "restore") {
      if (!book["deleted_at"]) return { ok: false, code: "not_deleted", status: 409 } as const;
      await beginBookReset(tx, bookId);
      await tx.execute({
        sql: "UPDATE reading_books SET status=CASE WHEN taken_down_at IS NOT NULL OR deleted_from_status='taken_down' THEN 'taken_down' ELSE status END,deleted_at=NULL,deleted_from_status=NULL WHERE id=?",
        args: [bookId],
      });
      if (
        book["status"] !== "taken_down" &&
        book["taken_down_at"] == null &&
        book["deleted_from_status"] !== "taken_down"
      )
        await rebuildReadingIndex(tx, bookId);
    } else {
      if (operation === "delete" && book["deleted_at"])
        return { ok: false, code: "book_deleted", status: 409 } as const;
      await beginBookReset(tx, bookId);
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
            ? "UPDATE reading_books SET deleted_from_status=status, deleted_at=? WHERE id=?"
            : "UPDATE reading_books SET status = 'taken_down', taken_down_at = ? WHERE id = ?",
        args: [now.toISOString(), bookId],
      });
    }
    await finishBookReset(tx, bookId, now.toISOString());
    if (operation === "down") pending = await queueRevocation(tx, bookId, "taken_down");
    await mergePendingTagsInTransaction(tx, [
      cacheTag.reading(String(book["slug"])),
      cacheTag.readingIndex(),
      cacheTag.searchFacets(),
    ]);
    return { ok: true, bookSlug: String(book["slug"]) } as const;
  });
  if (pending) await pushRevocation(client, pending);
  return outcome;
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
    sql: `SELECT b.id FROM reading_books b WHERE b.slug = ? AND ${readingLiveSql} LIMIT 1`,
    args: [bookSlug],
  });
  const book = bookRes.rows[0];
  if (!book) return null;
  const bookId = String(book["id"]);
  const rows = await client.execute({
    sql: `SELECT c.id, c.chapter_index, c.title, c.word_count,
                 substr(c.sanitized_html, 1, 800) AS sanitized_html_head,
                 (SELECT COUNT(*) FROM margin_bubbles m
                   WHERE m.target_type = 'book_chapter' AND m.target_id = c.id) AS bubble_count
             FROM reading_chapters c
             JOIN reading_books b ON b.id = c.book_id AND ${readingLiveSql}
            WHERE c.book_id = ?
           ORDER BY c.chapter_index ASC`,
    args: [bookId],
  });
  return rows.rows.map((row) => {
    const head = String(row["sanitized_html_head"] ?? "");
    const safeHead = head.length >= 800 ? head.replace(/<[^>]*$/u, "") : head;
    return {
      id: String(row["id"]),
      chapterIndex: Number(row["chapter_index"]),
      title: String(row["title"]),
      wordCount: Number(row["word_count"] ?? 0),
      bubbleCount: Number(row["bubble_count"] ?? 0),
      previewText: previewSnippet(safeHead),
    };
  });
}

function countHtmlProseBlocks(html: string): number {
  // Use the same HTML parser as EPUB import. Each frame inherits exclusion
  // from bubble controls and outer prose blocks (collectProseParagraphs).
  const excluded: boolean[] = [];
  let count = 0;
  sanitizeHtml(html, {
    parser: { recognizeSelfClosing: true },
    onOpenTag(name, attrs) {
      const skip = excluded.at(-1) || attrs["data-bubble-ui"] === "true";
      const block = /^(?:p|blockquote|li|h2|h3|pre)$/u.test(name);
      if (!skip && block) count++;
      excluded.push(skip || block);
    },
    onCloseTag() {
      excluded.pop();
    },
  });
  return count;
}

async function remapEnrollmentsAndEssaysAndNotifications(
  tx: Reader,
  bookId: string,
  bookSlug: string,
  activeTotalChapters: number,
  newIndexByOld: ReadonlyMap<number, number>,
  chapterNewIndexById: ReadonlyMap<string, number>,
): Promise<void> {
  await tx.execute({
    sql: "UPDATE reading_books SET total_chapters = ? WHERE id = ?",
    args: [activeTotalChapters, bookId],
  });
  for (const [chapterId, nextIndex] of chapterNewIndexById.entries()) {
    await tx.execute({
      sql: `UPDATE notifications
               SET target_url = ?
             WHERE target_type = 'bubble'
               AND target_id IN (
                 SELECT id FROM margin_bubbles
                  WHERE target_type = 'book_chapter' AND target_id = ?
               )`,
      args: [`/reading/${bookSlug}/${nextIndex}`, chapterId],
    });
  }
  const enrRows = await tx.execute({
    sql: "SELECT id, last_chapter_index, last_scroll_paragraph, completed_chapters_json FROM reading_enrollments WHERE book_id = ?",
    args: [bookId],
  });
  for (const row of enrRows.rows) {
    const oldLast = Number(row["last_chapter_index"] ?? 1);
    const mappedLast = newIndexByOld.get(oldLast);
    let nextLast = oldLast;
    if (activeTotalChapters === 0) {
      nextLast = 1;
    } else if (mappedLast !== undefined) {
      nextLast = Math.min(Math.max(1, mappedLast), activeTotalChapters);
    } else {
      let fallback = 1;
      for (const [oldIdx, newIdx] of newIndexByOld.entries()) {
        if (oldIdx < oldLast && newIdx > fallback) fallback = newIdx;
      }
      nextLast = Math.min(Math.max(1, fallback), activeTotalChapters);
    }

    const oldParagraph = Number(row["last_scroll_paragraph"] ?? 0);
    const nextParagraph = mappedLast === undefined ? 0 : oldParagraph;
    const completed = parseCompletedIndices(String(row["completed_chapters_json"] ?? "[]"));
    const remapped = new Set<number>();
    for (const ch of completed) {
      const mapped = newIndexByOld.get(ch);
      if (mapped !== undefined) {
        remapped.add(mapped);
      }
    }
    const nextJson = JSON.stringify([...remapped].sort((a, b) => a - b));
    if (
      nextJson !== String(row["completed_chapters_json"] ?? "[]") ||
      nextLast !== oldLast ||
      nextParagraph !== oldParagraph
    ) {
      await tx.execute({
        sql: "UPDATE reading_enrollments SET last_chapter_index = ?, last_scroll_paragraph = ?, completed_chapters_json = ? WHERE id = ?",
        args: [nextLast, nextParagraph, nextJson, String(row["id"])],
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
      activeTotalChapters === 0
        ? null
        : mapped !== undefined
          ? Math.min(Math.max(1, mapped), activeTotalChapters)
          : Math.min(Math.max(1, oldMax), activeTotalChapters);
    if (nextMax !== oldMax) {
      await tx.execute({
        sql: "UPDATE reading_essays SET max_spoiler_chapter_index = ? WHERE id = ?",
        args: [nextMax, String(row["id"])],
      });
    }
  }
  // Keep salon co-reading quote snapshots aligned with chapter swaps/merges/deletes (`P1-E`)
  // so reordered chapters never expose a higher chapter to readers with lower progress.
  const quotePosts = await tx.execute({
    sql: `SELECT id, source_ref_json FROM salon_posts
           WHERE source_ref_json IS NOT NULL
             AND json_valid(source_ref_json)
             AND json_extract(source_ref_json, '$.targetType') = 'book_chapter'
             AND (
               CAST(json_extract(source_ref_json, '$.bookId') AS TEXT) = ?
               OR CAST(json_extract(source_ref_json, '$.bookSlug') AS TEXT) = ?
             )`,
    args: [bookId, bookSlug],
  });
  for (const row of quotePosts.rows) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(String(row["source_ref_json"])) as Record<string, unknown>;
    } catch {
      // Malformed snapshot stays untouched and blocked by the gate.
      continue;
    }
    const oldCh = Number(parsed["chapterIndex"]);
    if (!Number.isInteger(oldCh) || oldCh < 1) continue;
    const mapped = newIndexByOld.get(oldCh);
    const nextCh = mapped !== undefined ? mapped : 0;
    if (nextCh !== oldCh) {
      parsed["chapterIndex"] = nextCh;
      await tx.execute({
        sql: "UPDATE salon_posts SET source_ref_json = ? WHERE id = ?",
        args: [JSON.stringify(parsed), String(row["id"])],
      });
    }
  }
}

async function compactChapterIndices(
  tx: Reader,
  bookId: string,
  bookSlug: string,
  orderedIds: readonly string[],
  oldIndexById: ReadonlyMap<string, number>,
  activeChapterIds: ReadonlySet<string>,
  mergedTargetOldToSurvivorOld?: ReadonlyMap<number, number>,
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
  const chapterNewIndexById = new Map<string, number>();
  const mappings: Array<{
    readonly id: string;
    readonly nextIndex: number;
    readonly oldIndex: number | undefined;
  }> = [];
  for (let i = 0; i < orderedIds.length; i += 1) {
    const id = orderedIds[i]!;
    const nextIndex = i + 1;
    const oldIndex = oldIndexById.get(id);
    mappings.push({ id, nextIndex, oldIndex });
    if (oldIndex !== undefined) {
      newIndexByOld.set(oldIndex, nextIndex);
      chapterNewIndexById.set(id, nextIndex);
    }
  }
  // Batch updates in chunks of 50 with CASE expressions to minimize Turso round-trips
  // while keeping identical consistency on any executor exposing only `execute`.
  const CHUNK = 50;
  for (let start = 0; start < mappings.length; start += CHUNK) {
    const slice = mappings.slice(start, start + CHUNK);
    const idPlaceholders = slice.map(() => "?").join(", ");
    const chapterWhen = slice.map(() => "WHEN ? THEN ?").join(" ");
    await tx.execute({
      sql: `UPDATE reading_chapters
               SET chapter_index = CASE id ${chapterWhen} END
             WHERE id IN (${idPlaceholders})`,
      args: [...slice.flatMap((m) => [m.id, m.nextIndex]), ...slice.map((m) => m.id)],
    });
    await tx.execute({
      sql: `UPDATE reading_bookmarks
               SET chapter_index = CASE chapter_id ${chapterWhen} END
             WHERE chapter_id IN (${idPlaceholders})`,
      args: [...slice.flatMap((m) => [m.id, m.nextIndex]), ...slice.map((m) => m.id)],
    });
    const mediaSlice = slice.filter(
      (m): m is { readonly id: string; readonly nextIndex: number; readonly oldIndex: number } =>
        m.oldIndex !== undefined,
    );
    if (mediaSlice.length > 0) {
      const mediaPlaceholders = mediaSlice.map(() => "?").join(", ");
      const mediaWhen = mediaSlice.map(() => "WHEN ? THEN ?").join(" ");
      await tx.execute({
        sql: `UPDATE media_assets
                 SET chapter_index = CASE chapter_index ${mediaWhen} END
               WHERE owner_type = 'reading_book'
                 AND owner_id = ?
                 AND chapter_index IN (${mediaPlaceholders})`,
        args: [
          ...mediaSlice.flatMap((m) => [-m.oldIndex - 100000, m.nextIndex]),
          bookId,
          ...mediaSlice.map((m) => -m.oldIndex - 100000),
        ],
      });
    }
  }
  if (mergedTargetOldToSurvivorOld) {
    for (const [mergedOldIdx, survivorOldIdx] of mergedTargetOldToSurvivorOld) {
      const survivorNewIdx = newIndexByOld.get(survivorOldIdx);
      if (survivorNewIdx !== undefined) {
        newIndexByOld.set(mergedOldIdx, survivorNewIdx);
      }
    }
  }
  const activeCount = orderedIds.filter((id) => activeChapterIds.has(id)).length;
  await remapEnrollmentsAndEssaysAndNotifications(
    tx,
    bookId,
    bookSlug,
    activeCount,
    newIndexByOld,
    chapterNewIndexById,
  );
}

/** O(1) adjacent swap (`PERF-03`): updates only the two affected chapters instead of rewriting the whole book. */
async function swapAdjacentChapters(
  tx: Reader,
  bookId: string,
  bookSlug: string,
  first: { readonly id: string; readonly chapterIndex: number },
  second: { readonly id: string; readonly chapterIndex: number },
  activeTotalChapters: number,
  allOldIndices: readonly number[],
): Promise<void> {
  const tempA = -first.chapterIndex - 100000;
  const tempB = -second.chapterIndex - 100000;
  await tx.execute({
    sql: "UPDATE reading_chapters SET chapter_index = ? WHERE id = ?",
    args: [tempA, first.id],
  });
  await tx.execute({
    sql: "UPDATE reading_chapters SET chapter_index = ? WHERE id = ?",
    args: [first.chapterIndex, second.id],
  });
  await tx.execute({
    sql: "UPDATE reading_chapters SET chapter_index = ? WHERE id = ?",
    args: [second.chapterIndex, first.id],
  });
  await tx.execute({
    sql: "UPDATE reading_bookmarks SET chapter_index = ? WHERE chapter_id = ?",
    args: [second.chapterIndex, first.id],
  });
  await tx.execute({
    sql: "UPDATE reading_bookmarks SET chapter_index = ? WHERE chapter_id = ?",
    args: [first.chapterIndex, second.id],
  });
  await tx.execute({
    sql: `UPDATE media_assets SET chapter_index = ?
           WHERE owner_type = 'reading_book' AND owner_id = ? AND chapter_index = ?`,
    args: [tempA, bookId, first.chapterIndex],
  });
  await tx.execute({
    sql: `UPDATE media_assets SET chapter_index = ?
           WHERE owner_type = 'reading_book' AND owner_id = ? AND chapter_index = ?`,
    args: [tempB, bookId, second.chapterIndex],
  });
  await tx.execute({
    sql: `UPDATE media_assets SET chapter_index = ?
           WHERE owner_type = 'reading_book' AND owner_id = ? AND chapter_index = ?`,
    args: [second.chapterIndex, bookId, tempA],
  });
  await tx.execute({
    sql: `UPDATE media_assets SET chapter_index = ?
           WHERE owner_type = 'reading_book' AND owner_id = ? AND chapter_index = ?`,
    args: [first.chapterIndex, bookId, tempB],
  });

  const newIndexByOld = new Map<number, number>();
  for (const idx of allOldIndices) {
    newIndexByOld.set(idx, idx);
  }
  newIndexByOld.set(first.chapterIndex, second.chapterIndex);
  newIndexByOld.set(second.chapterIndex, first.chapterIndex);

  const chapterNewIndexById = new Map<string, number>([
    [first.id, second.chapterIndex],
    [second.id, first.chapterIndex],
  ]);
  await remapEnrollmentsAndEssaysAndNotifications(
    tx,
    bookId,
    bookSlug,
    activeTotalChapters,
    newIndexByOld,
    chapterNewIndexById,
  );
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
      sql: `SELECT id, slug, ${readingLiveSql} AS live, total_chapters, deleted_at FROM reading_books b WHERE slug = ? LIMIT 1`,
      args: [bookSlug],
    });
    const book = bookRes.rows[0];
    if (!book || book["deleted_at"] !== null) {
      return { ok: false, code: "not_found", status: 404 } as const;
    }
    if (!book["live"]) {
      return { ok: false, code: "book_taken_down", status: 403 } as const;
    }
    const bookId = String(book["id"]);
    const currentTotalChapters = Number(book["total_chapters"] ?? 0);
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
    const activeChapterIds = new Set(
      rows
        .filter(
          (r) =>
            !(
              currentTotalChapters > 0 &&
              r.chapterIndex > currentTotalChapters &&
              r.sanitizedHtml === "" &&
              r.wordCount === 0
            ),
        )
        .map((r) => r.id),
    );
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
      await beginBookReset(tx, bookId);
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
      await beginBookReset(tx, bookId);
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
      await compactChapterIndices(
        tx,
        bookId,
        String(book["slug"]),
        remaining,
        oldIndexById,
        activeChapterIds,
      );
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
      await beginBookReset(tx, bookId);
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
      await tx.execute({
        sql: `UPDATE reading_enrollments
                 SET last_chapter_index = ?, last_scroll_paragraph = last_scroll_paragraph + ?
               WHERE book_id = ? AND last_chapter_index = ?`,
        args: [prev.chapterIndex, paraOffset, bookId, target.chapterIndex],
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
      await compactChapterIndices(
        tx,
        bookId,
        String(book["slug"]),
        remaining,
        oldIndexById,
        activeChapterIds,
        new Map([[target.chapterIndex, prev.chapterIndex]]),
      );
      await rebuildBookChapterSearchDocument(tx, prev.id, nowIso);
    } else if (op.action === "move") {
      const swapIdx = op.direction === "up" ? targetIdx - 1 : targetIdx + 1;
      if (swapIdx < 0 || swapIdx >= rows.length) {
        return { ok: false, code: "invalid_input", status: 400 } as const;
      }
      const first = rows[targetIdx]!;
      const second = rows[swapIdx]!;
      if (activeChapterIds.has(first.id) !== activeChapterIds.has(second.id)) {
        return { ok: false, code: "invalid_input", status: 400 } as const;
      }
      await beginBookReset(tx, bookId);
      await swapAdjacentChapters(
        tx,
        bookId,
        String(book["slug"]),
        first,
        second,
        activeChapterIds.size,
        rows.map((r) => r.chapterIndex),
      );
      await rebuildBookChapterSearchDocument(tx, first.id, nowIso);
      await rebuildBookChapterSearchDocument(tx, second.id, nowIso);
    } else {
      return { ok: false, code: "invalid_input", status: 400 } as const;
    }

    await finishBookReset(tx, bookId, nowIso);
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
      cacheTag.readingIndex(),
      cacheTag.searchFacets(),
    ]);
    const refreshed = (await listAdminReadingChapters(tx, bookSlug)) ?? [];
    const totalRes = await tx.execute({
      sql: "SELECT total_chapters FROM reading_books WHERE id = ? LIMIT 1",
      args: [bookId],
    });
    const finalTotalChapters = Number(totalRes.rows[0]?.["total_chapters"] ?? refreshed.length);
    return {
      ok: true as const,
      bookSlug: String(book["slug"]),
      totalChapters: finalTotalChapters,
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
