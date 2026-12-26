import { describe, expect, it } from "vitest";
import { createP2Database, seedUser } from "./helpers/p2-db";
import { enrollReadingBook, syncReadingProgress } from "../apps/web/src/server/reading/enroll";
import { loadReadingProgressMatrix } from "../apps/web/src/server/reading/queries";
import { loadReadingWorkbench } from "../apps/web/src/server/reading/workbench";
import { pickFresherResume } from "../apps/web/src/lib/ui/reading-progress-beacon";

async function seedReadingBook(
  client: Awaited<ReturnType<typeof createP2Database>>["client"],
  uploaderId: string,
  slug = "test-book",
  chapterCount = 5,
) {
  const bookId = `book-${slug}`;
  await client.execute({
    sql: `INSERT INTO reading_books
            (id, slug, title, book_author, intro_markdown, schedule_weeks_json, status, access_mode, copyright_basis, total_chapters, uploaded_by_id, created_at)
          VALUES (?, ?, '测试共读书', '测试作者', '', '[]', 'active', 'enrolled_only', 'public_domain', ?, ?, '2026-12-01T00:00:00.000Z')`,
    args: [bookId, slug, chapterCount, uploaderId],
  });
  for (let i = 1; i <= chapterCount; i += 1) {
    await client.execute({
      sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
            VALUES (?, ?, ?, ?, ?, 300)`,
      args: [`ch-${slug}-${i}`, bookId, i, `第 ${i} 章`, `<p>正文一</p><p>正文二</p>`],
    });
  }
  return bookId;
}

describe("co-reading dual-track reading progress resume", () => {
  it("tracks active current_chapter_index & ratio independently of monotonic spoiler frontier, tolerates initial clock skew, and rejects stale out-of-order beacons", async () => {
    const { client } = await createP2Database();
    try {
      const userId = await seedUser(client, { username: "reader1" });
      await seedReadingBook(client, userId, "novel-a", 6);

      const enrollTime = new Date("2026-12-21T10:00:00.000Z");
      const enrolled = await enrollReadingBook(
        client,
        userId,
        { bookSlug: "novel-a", authorSlug: null, spoilerLockEnabled: true },
        enrollTime,
      );
      expect(enrolled.ok).toBe(true);

      // Client device clock is 8 seconds BEHIND server enrollment time -> must STILL persist first scroll!
      const skewedScroll = await syncReadingProgress(
        client,
        userId,
        {
          bookSlug: "novel-a",
          lastChapterIndex: 1,
          lastScrollParagraph: 14,
          currentChapterIndex: 1,
          currentScrollParagraph: 14,
          currentScrollRatio: 0.375,
          updatePosition: true,
          completedChapterIndices: [],
          clientRecordedAt: "2026-12-21T09:59:52.000Z",
        },
        new Date("2026-12-21T10:00:02.000Z"),
      );
      expect(skewedScroll).toMatchObject({
        ok: true,
        lastChapterIndex: 1,
        currentChapterIndex: 1,
        currentScrollParagraph: 14,
        currentScrollRatio: 0.375,
      });

      // Advance forward to Chapter 5
      const advanced = await syncReadingProgress(
        client,
        userId,
        {
          bookSlug: "novel-a",
          lastChapterIndex: 5,
          lastScrollParagraph: 0,
          currentChapterIndex: 5,
          currentScrollParagraph: 0,
          currentScrollRatio: 0,
          updatePosition: true,
          completedChapterIndices: [1, 2, 3, 4],
          clientRecordedAt: "2026-12-21T10:05:00.000Z",
        },
        new Date("2026-12-21T10:05:00.000Z"),
      );
      expect(advanced).toMatchObject({ ok: true, lastChapterIndex: 5, currentChapterIndex: 5 });

      // Go back to re-read Chapter 2 paragraph 9 ratio 0.62 -> frontier MUST stay 5, resume MUST become Chapter 2!
      const reread = await syncReadingProgress(
        client,
        userId,
        {
          bookSlug: "novel-a",
          lastChapterIndex: 2,
          lastScrollParagraph: 9,
          currentChapterIndex: 2,
          currentScrollParagraph: 9,
          currentScrollRatio: 0.62,
          updatePosition: true,
          completedChapterIndices: [1, 2, 3, 4],
          clientRecordedAt: "2026-12-21T10:06:00.000Z",
        },
        new Date("2026-12-21T10:06:00.000Z"),
      );
      expect(reread).toMatchObject({
        ok: true,
        lastChapterIndex: 5,
        currentChapterIndex: 2,
        currentScrollParagraph: 9,
        currentScrollRatio: 0.62,
      });

      // Stale out-of-order beacon from 5 seconds earlier arrives late -> must NOT overwrite Chapter 2!
      const staleBeacon = await syncReadingProgress(
        client,
        userId,
        {
          bookSlug: "novel-a",
          lastChapterIndex: 5,
          lastScrollParagraph: 3,
          currentChapterIndex: 5,
          currentScrollParagraph: 3,
          currentScrollRatio: 0.1,
          updatePosition: true,
          completedChapterIndices: [1, 2, 3, 4],
          clientRecordedAt: "2026-12-21T10:05:55.000Z",
        },
        new Date("2026-12-21T10:06:01.000Z"),
      );
      expect(staleBeacon).toMatchObject({
        ok: true,
        lastChapterIndex: 5,
        currentChapterIndex: 2,
        currentScrollParagraph: 9,
        currentScrollRatio: 0.62,
      });

      // Matrix & workbench default load both resume to Chapter 2 paragraph 9 ratio 0.62
      const matrix = await loadReadingProgressMatrix(client, userId, "novel-a");
      expect(matrix?.myEnrollment).toMatchObject({
        lastChapterIndex: 5,
        currentChapterIndex: 2,
        currentScrollParagraph: 9,
        currentScrollRatio: 0.62,
      });

      const wb = await loadReadingWorkbench(client, userId, "novel-a", null);
      expect(wb.ok).toBe(true);
      if (wb.ok) {
        expect(wb.workbench.currentChapter.chapterIndex).toBe(2);
        expect(wb.workbench.viewerEnrollment).toMatchObject({
          lastChapterIndex: 5,
          currentChapterIndex: 2,
          currentScrollParagraph: 9,
          currentScrollRatio: 0.62,
        });
      }

      // Matrix manual rewind below currentChapterIndex while spoiler lock is ON clamps currentChapterIndex safely
      const rewound = await syncReadingProgress(
        client,
        userId,
        {
          bookSlug: "novel-a",
          lastChapterIndex: 1,
          lastScrollParagraph: 0,
          completedChapterIndices: [],
          replaceCompleted: true,
          clientRecordedAt: "2026-12-21T10:10:00.000Z",
        },
        new Date("2026-12-21T10:10:00.000Z"),
      );
      expect(rewound).toMatchObject({
        ok: true,
        lastChapterIndex: 1,
        currentChapterIndex: 1,
        currentScrollParagraph: 0,
        currentScrollRatio: 0,
      });
    } finally {
      client.close();
    }
  });

  it("pickFresherResume chooses the fresher timestamp and respects maxChapter", () => {
    const picked = pickFresherResume(
      {
        chapterIndex: 2,
        scrollParagraph: 5,
        scrollRatio: 0.2,
        savedAt: "2026-12-21T10:00:00.000Z",
      },
      {
        bookSlug: "novel-a",
        chapterIndex: 4,
        scrollParagraph: 18,
        scrollRatio: 0.55,
        savedAt: "2026-12-21T10:01:00.000Z",
      },
      { maxChapter: 3 },
    );
    expect(picked).toEqual({
      chapterIndex: 3,
      scrollParagraph: 18,
      scrollRatio: 0.55,
      source: "local",
    });

    const readonlyOnlyLocal = pickFresherResume(null, {
      bookSlug: "novel-b",
      chapterIndex: 6,
      scrollParagraph: 11,
      scrollRatio: 0.4,
      savedAt: "2026-12-21T10:02:00.000Z",
    });
    expect(readonlyOnlyLocal).toEqual({
      chapterIndex: 6,
      scrollParagraph: 11,
      scrollRatio: 0.4,
      source: "local",
    });
  });
});
