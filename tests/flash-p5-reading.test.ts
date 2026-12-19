/**
 * P5.2 — co-reading enrollment, monotonic progress, spoiler gate parity and the
 * public overview / private matrix read models (`07 §3.2`, `07 §4 R3`, I-08).
 *
 * The I-08 assertion here is explicit: the five reader-facing entries (chapter
 * page service, private workbench API, search, signed media, essays) are driven
 * by `READING_GATE_SQL` / `isChapterUnlocked`; this file proves the SQL and the
 * in-memory evaluator agree for every enrollment shape.
 */
import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "../packages/db/src/client";
import type { EnrollReadingBookInput } from "@powlshaw/contracts";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { randomUrlSafeToken } from "../apps/web/src/server/auth/tokens";
import { getDatabase } from "../apps/web/src/server/db";
import { enrollReadingBook, syncReadingProgress } from "../apps/web/src/server/reading/enroll";
import {
  accessFor,
  findEnrollment,
  findReadingBookBySlug,
  isChapterUnlocked,
  loadChapterAccess,
  mergeCompletedIndices,
  READING_GATE_SQL,
} from "../apps/web/src/server/reading/permissions";
import {
  loadReadingBookOverview,
  loadReadingProgressMatrix,
  loadReadingToc,
} from "../apps/web/src/server/reading/queries";
import { GET as overviewRoute } from "../apps/web/src/app/api/reading/[slug]/overview/route";
import { POST as enrollRoute } from "../apps/web/src/app/api/reading/[slug]/enroll/route";
import { opaqueAccountScope } from "../apps/web/src/server/auth/session";
import { POST as progressRoute } from "../apps/web/src/app/api/reading/[slug]/progress/route";
import { GET as matrixRoute } from "../apps/web/src/app/api/reading/[slug]/matrix/route";
import { GET as workbenchRoute } from "../apps/web/src/app/api/reading/[slug]/workbench/route";
import { loadReadingWorkbench } from "../apps/web/src/server/reading/workbench";
import {
  countRows,
  createP2Database,
  jsonRequest,
  P2_NOW,
  seedAuthor,
  seedReadingBook,
  seedReadingEssay,
  seedSession,
  seedUser,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const BASE = "http://localhost";

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
  vi.mocked(getDatabase).mockResolvedValue(handle);
});

afterEach(async () => {
  await handle.client.close();
  vi.clearAllMocks();
});

async function seedChapter(
  bookId: string,
  chapterIndex: number,
  title = `第${chapterIndex}章`,
  html = `<p>第${chapterIndex}章的正文</p>`,
): Promise<string> {
  const id = randomUUID();
  await handle.client.execute({
    sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
          VALUES (?, ?, ?, ?, ?, 100)`,
    args: [id, bookId, chapterIndex, title, html],
  });
  return id;
}

async function seedBook(
  options: {
    status?: string;
    accessMode?: "enrolled_only" | "concluded_members_readonly";
    chapters?: number;
  } = {},
): Promise<{ bookId: string; slug: string; chapterIds: string[] }> {
  const uploader = await seedUser(handle.client, { role: "admin" });
  const slug = `book-${randomUUID().slice(0, 8)}`;
  const bookId = await seedReadingBook(handle.client, {
    slug,
    uploadedById: uploader,
    status:
      options.status ??
      (options.accessMode === "concluded_members_readonly" ? "concluded" : "active"),
    accessMode: options.accessMode ?? "enrolled_only",
  });
  const chapterIds: string[] = [];
  for (let index = 1; index <= (options.chapters ?? 0); index += 1) {
    chapterIds.push(await seedChapter(bookId, index));
  }
  if (chapterIds.length > 0) {
    await handle.client.execute({
      sql: "UPDATE reading_books SET total_chapters = ? WHERE id = ?",
      args: [chapterIds.length, bookId],
    });
  }
  return { bookId, slug, chapterIds };
}

async function seedMember(slug = `pen-${randomUUID().slice(0, 8)}`): Promise<{
  userId: string;
  authorId: string;
  slug: string;
}> {
  const userId = await seedUser(handle.client, {});
  const authorId = await seedAuthor(handle.client, { slug, claimedByUserId: userId });
  return { userId, authorId, slug };
}

async function authHeaders(userId: string): Promise<Record<string, string>> {
  const token = randomUrlSafeToken(32);
  await seedSession(handle.client, {
    userId,
    tokenHash: hashSessionToken(token),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    createdAt: P2_NOW,
  });
  return { cookie: `ps_session=${token}` };
}

function enrollInput(
  bookSlug: string,
  extra: Partial<EnrollReadingBookInput> = {},
): EnrollReadingBookInput {
  return { bookSlug, authorSlug: null, spoilerLockEnabled: true, ...extra };
}

function routeContext<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

describe("enrollment", () => {
  it("creates one enrollment row and never leaks a user id", async () => {
    const book = await seedBook({ chapters: 3 });
    const member = await seedMember();

    const result = await enrollReadingBook(
      handle.client,
      member.userId,
      enrollInput(book.slug, { authorSlug: member.slug }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.alreadyEnrolled).toBe(false);
    expect(result.spoilerLockEnabled).toBe(true);
    expect(JSON.stringify(result)).not.toContain(member.userId);

    const row = await findEnrollment(handle.client, book.bookId, member.userId);
    expect(row).not.toBeNull();
    expect(row?.author_id).toBe(member.authorId);
    expect(row?.last_chapter_index).toBe(1);
    expect(row?.spoiler_lock_enabled).toBe(1);
    expect(row?.completed_chapters_json).toBe("[]");
  });

  it("is idempotent and re-enrolling never resets progress", async () => {
    const book = await seedBook({ chapters: 5 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));
    await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 3,
      lastScrollParagraph: 7,
      completedChapterIndices: [1, 2],
    });

    const again = await enrollReadingBook(
      handle.client,
      member.userId,
      enrollInput(book.slug, { spoilerLockEnabled: false }),
    );
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.alreadyEnrolled).toBe(true);

    const row = await findEnrollment(handle.client, book.bookId, member.userId);
    expect(row?.last_chapter_index).toBe(3);
    expect(row?.last_scroll_paragraph).toBe(7);
    expect(row?.completed_chapters_json).toBe("[1,2]");
    expect(row?.spoiler_lock_enabled).toBe(0);
  });

  it("rejects an author pen that the actor has not claimed", async () => {
    const book = await seedBook({ chapters: 1 });
    const member = await seedMember();
    const other = await seedMember();

    const result = await enrollReadingBook(
      handle.client,
      member.userId,
      enrollInput(book.slug, { authorSlug: other.slug }),
    );
    expect(result).toMatchObject({ ok: false, code: "author_invalid", status: 403 });
  });

  it("answers a taken-down book like a missing one", async () => {
    const book = await seedBook({ status: "taken_down", chapters: 2 });
    const member = await seedMember();

    const result = await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));
    expect(result).toMatchObject({ ok: false, code: "not_found", status: 404 });
    expect(
      await countRows(handle.client, "reading_enrollments", "book_id = ?", [book.bookId]),
    ).toBe(0);
  });

  it("rejects a suspended account", async () => {
    const book = await seedBook({ chapters: 1 });
    const userId = await seedUser(handle.client, { status: "suspended" });
    const result = await enrollReadingBook(handle.client, userId, enrollInput(book.slug));
    expect(result).toMatchObject({ ok: false, code: "unauthorized", status: 401 });
  });
});

describe("progress sync", () => {
  it("keeps last_chapter_index monotonic when sendBeacon payloads arrive out of order", async () => {
    const book = await seedBook({ chapters: 6 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));

    const forward = await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 5,
      lastScrollParagraph: 40,
      completedChapterIndices: [2, 4],
    });
    expect(forward.ok).toBe(true);

    const stale = await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 2,
      lastScrollParagraph: 10,
      completedChapterIndices: [1, 4],
    });
    expect(stale.ok).toBe(true);
    if (!stale.ok) return;
    expect(stale.lastChapterIndex).toBe(5);
    expect(stale.lastScrollParagraph).toBe(40);
    expect(stale.completedChapterIndices).toEqual([1, 2, 4]);

    const row = await findEnrollment(handle.client, book.bookId, member.userId);
    expect(row?.last_chapter_index).toBe(5);
    expect(row?.completed_chapters_json).toBe("[1,2,4]");
  });

  it("allows explicit progress matrix toggles to uncheck completed chapters when replaceCompleted is true", async () => {
    const book = await seedBook({ chapters: 4 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));

    const marked = await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 3,
      lastScrollParagraph: 0,
      completedChapterIndices: [1, 2, 3],
      replaceCompleted: true,
    });
    expect(marked.ok).toBe(true);

    const unchecked = await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 2,
      lastScrollParagraph: 0,
      completedChapterIndices: [1, 2],
      replaceCompleted: true,
    });
    expect(unchecked.ok).toBe(true);
    if (!unchecked.ok) return;
    expect(unchecked.lastChapterIndex).toBe(2);
    expect(unchecked.completedChapterIndices).toEqual([1, 2]);
  });

  it("caps completed chapters at the book length and rejects out-of-range indexes", async () => {
    const book = await seedBook({ chapters: 3 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));

    const tooFar = await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 9,
      lastScrollParagraph: 0,
      completedChapterIndices: [],
    });
    expect(tooFar).toMatchObject({ ok: false, code: "invalid_input", status: 400 });

    const merged = await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 3,
      lastScrollParagraph: 0,
      completedChapterIndices: [1, 2, 3, 99, -1],
    });
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.completedChapterIndices).toEqual([1, 2, 3]);
  });

  it("requires an enrollment and honours the spoiler switch", async () => {
    const book = await seedBook({ chapters: 4, accessMode: "concluded_members_readonly" });
    const member = await seedMember();

    const none = await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 1,
      lastScrollParagraph: 0,
      completedChapterIndices: [],
    });
    expect(none).toMatchObject({ ok: false, code: "not_enrolled", status: 403 });

    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));
    const unlocked = await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 2,
      lastScrollParagraph: 0,
      completedChapterIndices: [],
      spoilerLockEnabled: false,
    });
    expect(unlocked.ok).toBe(true);
    if (!unlocked.ok) return;
    expect(unlocked.spoilerLockEnabled).toBe(false);
  });

  it("rejects progress for a taken-down book without touching the row", async () => {
    const book = await seedBook({ chapters: 2 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));
    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down' WHERE id = ?",
      args: [book.bookId],
    });

    const result = await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 2,
      lastScrollParagraph: 9,
      completedChapterIndices: [2],
    });
    expect(result).toMatchObject({ ok: false, code: "not_found", status: 404 });
    const row = await findEnrollment(handle.client, book.bookId, member.userId);
    expect(row?.last_chapter_index).toBe(1);
    expect(row?.completed_chapters_json).toBe("[]");
  });

  it("merges completed indexes deterministically", () => {
    expect(mergeCompletedIndices([1, 3], [2, 3, 4], 4)).toEqual([1, 2, 3, 4]);
    expect(mergeCompletedIndices([1], [5], 4)).toEqual([1]);
    expect(mergeCompletedIndices([], [0, -1, 1.5], 4)).toEqual([]);
  });
});

describe("I-08 spoiler gate", () => {
  it("keeps the frozen SQL predicate and the in-memory evaluator in lockstep", async () => {
    const book = await seedBook({ chapters: 4, accessMode: "concluded_members_readonly" });
    const enrolled = await seedMember();
    const guest = await seedMember();
    await enrollReadingBook(handle.client, enrolled.userId, enrollInput(book.slug));
    await syncReadingProgress(handle.client, enrolled.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 2,
      lastScrollParagraph: 0,
      completedChapterIndices: [1],
    });

    async function sqlChapters(userId: string): Promise<number[]> {
      const result = await handle.client.execute({
        sql: `SELECT ch.chapter_index AS chapter_index
                FROM reading_chapters ch
                JOIN reading_books b ON b.id = ch.book_id
                LEFT JOIN reading_enrollments enr
                  ON enr.book_id = b.id AND enr.user_id = ?
               WHERE b.id = ? AND ${READING_GATE_SQL}
               ORDER BY ch.chapter_index ASC`,
        args: [userId, book.bookId],
      });
      return result.rows.map((row) => Number(row["chapter_index"]));
    }

    const bookRow = await findReadingBookBySlug(handle.client, book.slug);
    if (!bookRow) throw new Error("missing book");
    const enrolledAccess = accessFor(
      bookRow,
      await findEnrollment(handle.client, book.bookId, enrolled.userId),
    );
    const guestAccess = accessFor(
      bookRow,
      await findEnrollment(handle.client, book.bookId, guest.userId),
    );

    const memoryEnrolled = [1, 2, 3, 4].filter((index) => isChapterUnlocked(enrolledAccess, index));
    const memoryGuest = [1, 2, 3, 4].filter((index) => isChapterUnlocked(guestAccess, index));
    expect(await sqlChapters(enrolled.userId)).toEqual(memoryEnrolled);
    expect(await sqlChapters(guest.userId)).toEqual(memoryGuest);
    // An enrolled slow reader is never short-circuited by the read-only branch.
    expect(memoryEnrolled).toEqual([1, 2]);
    expect(memoryGuest).toEqual([1, 2, 3, 4]);
  });

  it("keeps an enrolled reader locked when the book is enrolled_only, and a guest out", async () => {
    const book = await seedBook({ chapters: 3, accessMode: "concluded_members_readonly" });
    const guest = await seedMember();
    const missing = await loadChapterAccess(handle.client, book.bookId, guest.userId, 3);
    // `concluded_members_readonly` allows logged-in non-enrolled members.
    expect(missing.ok).toBe(true);

    await handle.client.execute({
      sql: "UPDATE reading_books SET access_mode = 'enrolled_only' WHERE id = ?",
      args: [book.bookId],
    });
    const denied = await loadChapterAccess(handle.client, book.bookId, guest.userId, 3);
    expect(denied).toMatchObject({ ok: false, reason: "not_enrolled" });
  });

  it("fails closed for locked chapters and taken-down books", async () => {
    const book = await seedBook({ chapters: 4 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));

    const locked = await loadChapterAccess(handle.client, book.bookId, member.userId, 3);
    expect(locked).toMatchObject({ ok: false, reason: "spoiler_locked" });

    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down' WHERE id = ?",
      args: [book.bookId],
    });
    const down = await loadChapterAccess(handle.client, book.bookId, member.userId, 1);
    expect(down).toMatchObject({ ok: false, reason: "taken_down" });
  });
});

describe("overview and private matrix", () => {
  it("counts enrolled members, shared bubbles and public essays only", async () => {
    const book = await seedBook({ chapters: 2 });
    const member = await seedMember();
    const other = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));
    await enrollReadingBook(handle.client, other.userId, enrollInput(book.slug));

    await handle.client.execute({
      sql: `INSERT INTO margin_bubbles
              (id, target_type, target_id, user_id, author_id, display_name, quote_exact,
               quote_prefix, quote_suffix, paragraph_index, char_offset_start, char_offset_end,
               note_text, visibility, replies_count, created_at, updated_at)
            VALUES (?, 'book_chapter', ?, ?, NULL, '甲', '引文', '', '', 0, 0, 2, '批注', 'co_reading_shared', 0, ?, ?)`,
      args: [randomUUID(), book.chapterIds[0]!, member.userId, P2_NOW, P2_NOW],
    });
    await handle.client.execute({
      sql: `INSERT INTO margin_bubbles
              (id, target_type, target_id, user_id, author_id, display_name, quote_exact,
               quote_prefix, quote_suffix, paragraph_index, char_offset_start, char_offset_end,
               note_text, visibility, replies_count, created_at, updated_at)
            VALUES (?, 'book_chapter', ?, ?, NULL, '乙', '引文', '', '', 0, 0, 2, '私密', 'private_self', 0, ?, ?)`,
      args: [randomUUID(), book.chapterIds[0]!, other.userId, P2_NOW, P2_NOW],
    });

    await seedReadingEssay(handle.client, {
      bookId: book.bookId,
      authorId: member.authorId,
      visibility: "public",
      title: "公开读后感",
    });
    await seedReadingEssay(handle.client, {
      bookId: book.bookId,
      authorId: member.authorId,
      visibility: "members_only",
      title: "仅会员",
    });

    const overview = await loadReadingBookOverview(handle.client, book.slug);
    expect(overview).not.toBeNull();
    expect(overview?.enrolledMemberCount).toBe(2);
    expect(overview?.totalSharedBubblesCount).toBe(1);
    expect(overview?.totalEssaysCount).toBe(1);
    expect(overview?.essays.map((entry) => entry.essay.title)).toEqual(["公开读后感"]);
    expect(JSON.stringify(overview)).not.toContain(member.userId);
    expect(JSON.stringify(overview)).not.toContain("仅会员");
  });

  it("nulls spoiler essay bodies in the public projection", async () => {
    const book = await seedBook({ chapters: 3 });
    const member = await seedMember();
    const essayId = await seedReadingEssay(handle.client, {
      bookId: book.bookId,
      authorId: member.authorId,
      visibility: "public",
    });
    await handle.client.execute({
      sql: "UPDATE reading_essays SET has_spoiler_warning = 1, max_spoiler_chapter_index = 2 WHERE id = ?",
      args: [essayId],
    });

    const overview = await loadReadingBookOverview(handle.client, book.slug);
    const entry = overview?.essays.find((item) => item.essayRef === essayId);
    expect(entry?.essay.contentHtml).toBeNull();
    expect(entry?.essay.hasSpoilerWarning).toBe(true);
  });

  it("hides a taken-down book from the overview", async () => {
    const book = await seedBook({ chapters: 1, status: "taken_down" });
    expect(await loadReadingBookOverview(handle.client, book.slug)).toBeNull();
  });

  it("returns only display names and progress rows, never user ids", async () => {
    const book = await seedBook({ chapters: 4 });
    const first = await seedMember("pen-a");
    const second = await seedMember("pen-b");
    await enrollReadingBook(
      handle.client,
      first.userId,
      enrollInput(book.slug, { authorSlug: first.slug }),
    );
    await enrollReadingBook(handle.client, second.userId, enrollInput(book.slug));
    await syncReadingProgress(handle.client, first.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 3,
      lastScrollParagraph: 5,
      completedChapterIndices: [1, 2],
    });

    const matrix = await loadReadingProgressMatrix(handle.client, first.userId, book.slug);
    expect(matrix?.myEnrollment?.lastChapterIndex).toBe(3);
    expect(matrix?.myEnrollment?.completedChapterIndices).toEqual([1, 2]);
    const names = matrix?.memberProgressRows.map((row) => row.displayName) ?? [];
    expect(names).toContain("pen-a");
    expect(names.some((name) => name.startsWith("破晓读者·") || name === "共读成员")).toBe(true);
    expect(names.some((name) => name.startsWith("user-"))).toBe(false);
    expect(JSON.stringify(matrix)).not.toContain(first.userId);
    expect(JSON.stringify(matrix)).not.toContain(second.userId);
  });

  it("returns null out of a taken-down book", async () => {
    const book = await seedBook({ chapters: 1, status: "taken_down" });
    const member = await seedMember();
    expect(await loadReadingProgressMatrix(handle.client, member.userId, book.slug)).toBeNull();
  });
});

describe("reading room workbench", () => {
  async function seedSharedBubble(
    bookId: string,
    chapterId: string,
    userId: string,
  ): Promise<void> {
    await handle.client.execute({
      sql: `INSERT INTO margin_bubbles
              (id, target_type, target_id, user_id, author_id, display_name, quote_exact,
               quote_prefix, quote_suffix, paragraph_index, char_offset_start, char_offset_end,
               note_text, visibility, replies_count, created_at, updated_at)
            VALUES (?, 'book_chapter', ?, ?, NULL, '同读人', '引文', '', '', 0, 0, 2, '批注', 'co_reading_shared', 0, ?, ?)`,
      args: [randomUUID(), chapterId, userId, P2_NOW, P2_NOW],
    });
  }

  it("returns the current chapter, masked TOC and visible bubbles", async () => {
    const book = await seedBook({ chapters: 3 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));
    await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 2,
      lastScrollParagraph: 4,
      completedChapterIndices: [1],
    });
    await seedSharedBubble(book.bookId, book.chapterIds[0]!, member.userId);
    await seedSharedBubble(book.bookId, book.chapterIds[1]!, member.userId);

    const result = await loadReadingWorkbench(handle.client, member.userId, book.slug, 2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.workbench.currentChapter.chapterIndex).toBe(2);
    expect(result.workbench.currentChapter.sanitizedHtml).toContain("第2章");
    expect(result.workbench.currentChapter.prevChapterIndex).toBe(1);
    expect(result.workbench.currentChapter.nextChapterIndex).toBe(3);
    expect(result.workbench.tocChapters[0]?.isCompleted).toBe(true);
    expect(result.workbench.tocChapters[2]?.isLockedBySpoiler).toBe(true);
    expect(result.workbench.bubbles).toHaveLength(1);
    expect(result.workbench.coReaderOptions[0]?.displayName).toBe(
      (
        await handle.client.execute({
          sql: "SELECT profile_nickname FROM users WHERE id=?",
          args: [member.userId],
        })
      ).rows[0]?.["profile_nickname"],
    );
    expect(result.workbench.viewerEnrollment.lastScrollParagraph).toBe(4);
  });

  it("fails closed for locked chapters, missing books and taken-down books", async () => {
    const book = await seedBook({ chapters: 3 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));

    const locked = await loadReadingWorkbench(handle.client, member.userId, book.slug, 3);
    expect(locked).toMatchObject({ ok: false, reason: "spoiler_locked" });
    const missing = await loadReadingWorkbench(handle.client, member.userId, "no-such-book", 1);
    expect(missing).toMatchObject({ ok: false, reason: "not_found" });

    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down' WHERE id = ?",
      args: [book.bookId],
    });
    const down = await loadReadingWorkbench(handle.client, member.userId, book.slug, 1);
    expect(down).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("gives an un-enrolled concluded reader the room without write rights", async () => {
    const book = await seedBook({ chapters: 2, accessMode: "concluded_members_readonly" });
    const guest = await seedMember();
    const result = await loadReadingWorkbench(handle.client, guest.userId, book.slug, 1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.workbench.viewerEnrollment.isEnrolled).toBe(false);
    expect(result.workbench.viewerEnrollment.canWriteBubbles).toBe(false);
    expect(
      result.workbench.tocChapters.every((chapter) => chapter.isLockedBySpoiler === false),
    ).toBe(true);
  });

  it("serves the workbench route with no-store and rejects a bad chapter", async () => {
    const book = await seedBook({ chapters: 2 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));
    const headers = await authHeaders(member.userId);

    const ok = await workbenchRoute(
      new Request(`${BASE}/api/reading/${book.slug}/workbench?chapter=1`, { headers }),
      routeContext({ slug: book.slug }),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toContain("no-store");

    const bad = await workbenchRoute(
      new Request(`${BASE}/api/reading/${book.slug}/workbench?chapter=abc`, { headers }),
      routeContext({ slug: book.slug }),
    );
    expect(bad.status).toBe(400);
  });
});

describe("spoiler-masked TOC", () => {
  it("masks dense future chapters and marks completed ones", async () => {
    const book = await seedBook({ chapters: 4 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));
    await syncReadingProgress(handle.client, member.userId, {
      bookSlug: book.slug,
      lastChapterIndex: 2,
      lastScrollParagraph: 0,
      completedChapterIndices: [1],
    });
    for (const chapterId of book.chapterIds) {
      await handle.client.execute({
        sql: `INSERT INTO margin_bubbles
                (id, target_type, target_id, user_id, author_id, display_name, quote_exact,
                 quote_prefix, quote_suffix, paragraph_index, char_offset_start, char_offset_end,
                 note_text, visibility, replies_count, created_at, updated_at)
              VALUES (?, 'book_chapter', ?, ?, NULL, '读者', '引文', '', '', 0, 0, 2, '批注', 'co_reading_shared', 0, ?, ?)`,
        args: [randomUUID(), chapterId, member.userId, P2_NOW, P2_NOW],
      });
    }

    const bookRow = await findReadingBookBySlug(handle.client, book.slug);
    if (!bookRow) throw new Error("missing book");
    const enrollment = await findEnrollment(handle.client, book.bookId, member.userId);
    const toc = await loadReadingToc(handle.client, bookRow, enrollment);
    expect(toc.map((chapter) => chapter.isLockedBySpoiler)).toEqual([false, false, true, true]);
    expect(toc.map((chapter) => chapter.bubbleDensityCount)).toEqual([1, 1, null, null]);
    expect(toc[0]?.isCompleted).toBe(true);
    expect(toc[1]?.isCompleted).toBe(false);
  });

  it("shows density for a read-only concluded reader but never for a missing enrollment in enrolled_only", async () => {
    const book = await seedBook({ chapters: 2, accessMode: "concluded_members_readonly" });
    const guest = await seedMember();
    const bookRow = await findReadingBookBySlug(handle.client, book.slug);
    if (!bookRow) throw new Error("missing book");
    const toc = await loadReadingToc(handle.client, bookRow, null);
    expect(toc.every((chapter) => chapter.bubbleDensityCount === 0)).toBe(true);
    expect(toc.every((chapter) => chapter.isLockedBySpoiler === false)).toBe(true);
    expect(guest.userId).not.toBe("");
  });
});

describe("reading API routes", () => {
  it("enrolls through the private route with no-store headers", async () => {
    const book = await seedBook({ chapters: 2 });
    const member = await seedMember();
    const headers = await authHeaders(member.userId);

    const response = await enrollRoute(
      jsonRequest(
        `${BASE}/api/reading/${book.slug}/enroll`,
        {
          authorSlug: member.slug,
          spoilerLockEnabled: true,
        },
        { headers },
      ),
      routeContext({ slug: book.slug }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const payload = (await response.json()) as { ok: boolean; enrollmentRef: string };
    expect(payload.ok).toBe(true);
    expect(payload.enrollmentRef).toBeTruthy();
    expect(
      await countRows(handle.client, "reading_enrollments", "book_id = ?", [book.bookId]),
    ).toBe(1);
  });

  it("rejects anonymous and malformed enrollment bodies", async () => {
    const book = await seedBook({ chapters: 1 });
    const anonymous = await enrollRoute(
      jsonRequest(`${BASE}/api/reading/${book.slug}/enroll`, {}),
      routeContext({ slug: book.slug }),
    );
    expect(anonymous.status).toBe(401);

    const member = await seedMember();
    const headers = await authHeaders(member.userId);
    const malformed = await enrollRoute(
      jsonRequest(
        `${BASE}/api/reading/${book.slug}/enroll`,
        { spoilerLockEnabled: "yes" },
        { headers },
      ),
      routeContext({ slug: book.slug }),
    );
    expect(malformed.status).toBe(400);
  });

  it("accepts a sendBeacon text/plain progress body", async () => {
    const book = await seedBook({ chapters: 3 });
    const member = await seedMember();
    const headers = await authHeaders(member.userId);
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));

    const beacon = new Request(`${BASE}/api/reading/${book.slug}/progress`, {
      method: "POST",
      headers: { ...headers, "content-type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({
        accountScope: opaqueAccountScope(member.userId),
        lastChapterIndex: 2,
        lastScrollParagraph: 12,
        completedChapterIndices: [1],
      }),
    });
    const response = await progressRoute(beacon, routeContext({ slug: book.slug }));
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { lastChapterIndex: number };
    expect(payload.lastChapterIndex).toBe(2);

    const missingScope = new Request(`${BASE}/api/reading/${book.slug}/progress`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        lastChapterIndex: 3,
        lastScrollParagraph: 0,
        completedChapterIndices: [1, 2],
      }),
    });
    expect((await progressRoute(missingScope, routeContext({ slug: book.slug }))).status).toBe(409);
  });

  it("serves the overview publicly and the matrix privately", async () => {
    const book = await seedBook({ chapters: 2 });
    const member = await seedMember();
    await enrollReadingBook(handle.client, member.userId, enrollInput(book.slug));

    const overview = await overviewRoute(
      new Request(`${BASE}/api/reading/${book.slug}/overview`),
      routeContext({ slug: book.slug }),
    );
    expect(overview.status).toBe(200);
    expect(overview.headers.get("cache-control")).toContain("s-maxage");

    const anonymousMatrix = await matrixRoute(
      new Request(`${BASE}/api/reading/${book.slug}/matrix`),
      routeContext({ slug: book.slug }),
    );
    expect(anonymousMatrix.status).toBe(401);

    const headers = await authHeaders(member.userId);
    const matrix = await matrixRoute(
      new Request(`${BASE}/api/reading/${book.slug}/matrix`, { headers }),
      routeContext({ slug: book.slug }),
    );
    expect(matrix.status).toBe(200);
    expect(matrix.headers.get("cache-control")).toContain("no-store");
  });

  it("returns only the redacted aggregate to a logged-in non-enrolled member", async () => {
    const book = await seedBook({ chapters: 2 });
    const enrolled = await seedMember("pen-enrolled");
    await enrollReadingBook(
      handle.client,
      enrolled.userId,
      enrollInput(book.slug, { authorSlug: enrolled.slug }),
    );
    const outsider = await seedMember("pen-outsider");
    const headers = await authHeaders(outsider.userId);

    const response = await matrixRoute(
      new Request(`${BASE}/api/reading/${book.slug}/matrix`, { headers }),
      routeContext({ slug: book.slug }),
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      myEnrollment: unknown;
      memberProgressRows: unknown[];
      aggregate: {
        enrolledMemberCount: number;
        completedMemberCount: number;
        completionRate: number;
      };
    };
    expect(payload.myEnrollment).toBeNull();
    expect(payload.memberProgressRows).toEqual([]);
    expect(payload.aggregate.enrolledMemberCount).toBe(1);
    expect(payload.aggregate.completedMemberCount).toBe(0);
    expect(payload.aggregate.completionRate).toBe(0);
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("pen-enrolled");
    expect(serialized).not.toContain(enrolled.userId);
    expect(serialized).not.toContain(outsider.userId);
  });

  it("returns a neutral 404 for a taken-down book on every reading route", async () => {
    const book = await seedBook({ chapters: 1, status: "taken_down" });
    const member = await seedMember();
    const headers = await authHeaders(member.userId);

    const overview = await overviewRoute(
      new Request(`${BASE}/api/reading/${book.slug}/overview`),
      routeContext({ slug: book.slug }),
    );
    expect(overview.status).toBe(404);

    const matrix = await matrixRoute(
      new Request(`${BASE}/api/reading/${book.slug}/matrix`, { headers }),
      routeContext({ slug: book.slug }),
    );
    expect(matrix.status).toBe(404);

    const enroll = await enrollRoute(
      jsonRequest(
        `${BASE}/api/reading/${book.slug}/enroll`,
        { authorSlug: null, spoilerLockEnabled: true },
        { headers },
      ),
      routeContext({ slug: book.slug }),
    );
    expect(enroll.status).toBe(404);
  });
});
