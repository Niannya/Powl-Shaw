import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LibsqlClient } from "../packages/db/src/client";
import {
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedChapter,
  seedEvent,
  seedSalonPost,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";
import { upsertSearchDocument } from "../apps/web/src/server/search/documents";
import { loadWorksFeed, loadAuthorFeed, loadSalonFeed } from "../apps/web/src/server/seo/feed";
import { resolveOgRequest } from "../apps/web/src/server/seo/og";
import { loadHomePageData } from "../apps/web/src/server/queries/home";
import { searchPublicGroups } from "../apps/web/src/server/queries/search";
import { loadSalonNotesView, salonNoteHref } from "../apps/web/src/server/queries/salon";
import { loadPastPostDetail } from "../apps/web/src/server/queries/time-machine";
import {
  filterAndSortBooks,
  loadShelfPreferences,
  saveShelfPreferences,
} from "../apps/client/src/features/bookshelf/bookshelf-state";
import {
  booksForDay,
  buildArchive,
  type ArchivePeriod,
} from "../apps/client/src/features/profile/readingArchive";
import { drawPoster } from "../apps/client/src/features/profile/readingPoster";
import { excerptPrefix } from "../apps/client/src/reader/ReaderHud";
import type { ReadingStatsSummary, ShelfBook } from "../apps/client/src/ports/types";

vi.mock("@/components/primitives", () => ({}));

type DatabaseHandle = Awaited<ReturnType<typeof createP2Database>>;

let handle: DatabaseHandle;

async function indexChapter(
  client: LibsqlClient,
  workId: string,
  chapterId: string,
  title: string,
) {
  await upsertSearchDocument(
    client,
    {
      docType: "work_chapter",
      entityId: chapterId,
      relatedWorkId: workId,
      visibilityScope: "public",
      isSpoilerZone: false,
      titleText: title,
      bodyPlain: `wave7 ${title}`,
      nowIso: P2_NOW,
    },
    "work_chapter",
    chapterId,
  );
}

describe("Cycle 3 Wave 7 web privacy and SEO", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T00:00:00.000Z"));
    handle = await createP2Database();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    handle.client.close();
    vi.useRealTimers();
  });

  it("keeps multi-chapter guest discovery limited to published chapters", async () => {
    const cases = [
      ["w-public", "public-work", "Public Work", "published", "public-chapter", "published"],
      ["w-draft", "draft-work", "Draft Work", "draft", "draft-chapter", "draft"],
      [
        "w-members",
        "members-work",
        "Members Work",
        "members_only",
        "members-chapter",
        "members_only",
      ],
    ] as const;
    for (const [id, slug, title, chapterTitle, chapterSlug, chapterVisibility] of cases) {
      const workId = await seedWork(handle.client, {
        id,
        slug,
        title,
        visibility: "published",
        structureMode: "multi_chapter",
      });
      const chapterId = await seedChapter(handle.client, {
        workId,
        slug: chapterSlug,
        title: chapterTitle,
        visibility: chapterVisibility,
      });
      await indexChapter(handle.client, workId, chapterId, chapterTitle);
    }
    const missingId = await seedWork(handle.client, {
      id: "w-missing",
      slug: "missing-work",
      title: "Missing Work",
      visibility: "published",
      structureMode: "multi_chapter",
    });
    expect(missingId).toBe("w-missing");

    const feed = await loadWorksFeed(handle.client, "https://example.test");
    expect(feed).toContain("Public Work");
    expect(feed).toContain("Draft Work");
    expect(feed).toContain("Members Work");
    expect(feed).toContain("Missing Work");
    expect(feed).not.toMatch(/public-chapter|draft-chapter|members-chapter/);

    const home = await loadHomePageData(handle.client, Date.UTC(2026, 11, 25));
    const homeTitles = home.recentWorks.map((item) => item.title);
    expect(homeTitles).toContain("Public Work");
    expect(homeTitles).toEqual(
      expect.arrayContaining(["Draft Work", "Members Work", "Missing Work"]),
    );
    expect(JSON.stringify(home)).not.toMatch(/public-chapter|draft-chapter|members-chapter/);

    const guest = await searchPublicGroups(handle.client, null, "wave7", 10, "works");
    expect(guest.works.map((hit) => hit.title)).toEqual(["Public Work"]);
    expect(JSON.stringify(guest)).not.toMatch(/draft-chapter|members-chapter/);
  });

  it("excludes taken-down events from OG resolution", async () => {
    await seedEvent(handle.client, { id: "event-live", slug: "event-live", title: "Live Event" });
    await seedEvent(handle.client, {
      id: "event-down",
      slug: "event-down",
      title: "Taken Down Event",
    });
    await handle.client.execute({
      sql: "UPDATE events SET taken_down_at = ? WHERE id = ?",
      args: [P2_NOW, "event-down"],
    });

    expect(
      (await resolveOgRequest(handle.client, { type: "event", slug: "event-live" })).kind,
    ).toBe("public");
    expect(
      await resolveOgRequest(handle.client, { type: "event", slug: "event-down" }),
    ).toMatchObject({
      kind: "missing",
      title: null,
      cacheKey: null,
    });
  });

  it("filters hidden works before the account feed limit", async () => {
    const userId = await seedUser(handle.client, { id: "feed-owner", username: "feed-owner" });
    await handle.client.execute({
      sql: "UPDATE users SET public_profile_slug = ? WHERE id = ?",
      args: ["feed-owner", userId],
    });
    const authorId = await seedAuthor(handle.client, {
      id: "feed-author",
      slug: "feed-author",
      displayName: "Feed Author",
      claimedByUserId: userId,
    });
    const ids: string[] = [];
    for (let index = 0; index < 31; index += 1) {
      const id = index === 0 ? "feed-hidden" : `feed-visible-${index}`;
      ids.push(id);
      const workId = await seedWork(handle.client, {
        id,
        slug: id,
        title: index === 0 ? "Hidden Work" : `Visible Work ${index}`,
        visibility: "published",
        initialPublishedAt: `2026-12-${String(31 - index).padStart(2, "0")}T00:00:00.000Z`,
      });
      await seedWorkAuthor(handle.client, { workId, authorId });
    }
    await handle.client.execute({
      sql: "UPDATE users SET profile_hidden_work_ids_json = ? WHERE id = ?",
      args: [JSON.stringify([ids[0]]), userId],
    });

    const xml = await loadAuthorFeed(handle.client, "https://example.test", "feed-owner");
    expect(xml).not.toBeNull();
    expect(xml).not.toContain("Hidden Work");
    expect(xml).toContain("Visible Work 30");
  });

  it("uses one selected active chapter body fetch in Time Machine details", async () => {
    const eventId = await seedEvent(handle.client, {
      id: "tm-event",
      slug: "tm-event",
      title: "Time Machine Event",
      category: "powlshaw_main",
    });
    const trackId = await seedTrack(handle.client, { id: "tm-track", eventId, slug: "tm-track" });
    const workId = await seedWork(handle.client, {
      id: "tm-work",
      slug: "tm-work",
      title: "Time Machine Work",
      visibility: "published",
      structureMode: "multi_chapter",
      contentHtml: "<p>work-body</p>",
    });
    for (const [index, slug] of ["first", "second", "third"].entries()) {
      await seedChapter(handle.client, {
        workId,
        slug,
        title: slug,
        sortOrder: index,
        contentHtml: `<p>${slug}-body</p>`,
        visibility: "published",
      });
    }
    await seedSubmission(handle.client, { eventId, trackId, workId });
    const executeSpy = vi.spyOn(handle.client, "execute");

    const result = await loadPastPostDetail(handle.client, "tm-work", { chapterSlug: "second" });
    expect(result.post).toMatchObject({
      activeChapterSlug: "second",
      contentHtml: "<p>second-body</p>",
    });
    const bodyCalls = executeSpy.mock.calls.filter(([query]) => {
      const sql =
        typeof query === "string"
          ? query
          : typeof query === "object" && query !== null && "sql" in query
            ? String((query as { sql: unknown }).sql)
            : "";
      return sql.includes("SELECT content_html");
    });
    expect(bodyCalls).toHaveLength(1);
    expect(bodyCalls[0]?.[0]).toMatchObject({ args: [workId, "second"] });
  });

  it("bounds salon preview replies and carries the month into RSS and search links", async () => {
    const userId = await seedUser(handle.client, { id: "salon-owner", username: "salon-owner" });
    const postId = await seedSalonPost(handle.client, {
      id: "wave7-note",
      userId,
      title: "Wave7 note",
      bodyHtml: "<p>wave7note</p>",
      bodyMarkdown: "wave7note",
      createdAt: "2026-12-05T00:00:00.000Z",
      lastActivityAt: "2026-12-05T00:00:00.000Z",
    });
    for (let index = 0; index < 25; index += 1) {
      await handle.client.execute({
        sql: `INSERT INTO salon_replies
          (id, post_id, user_id, author_id, display_name, content_html, created_at)
          VALUES (?, ?, ?, NULL, ?, ?, ?)`,
        args: [
          `wave7-reply-${String(index).padStart(2, "0")}`,
          postId,
          userId,
          "Reader",
          `<p>reply ${index}</p>`,
          `2026-12-05T00:${String(index).padStart(2, "0")}:00.000Z`,
        ],
      });
    }
    await upsertSearchDocument(
      handle.client,
      {
        docType: "salon",
        entityId: postId,
        relatedWorkId: null,
        visibilityScope: "public",
        isSpoilerZone: false,
        titleText: "Wave7 note",
        bodyPlain: "wave7note",
        nowIso: P2_NOW,
      },
      "salon",
      postId,
    );

    const view = await loadSalonNotesView(
      handle.client,
      null,
      { month: "2026-12", limit: 1 },
      new Date("2026-12-25T00:00:00.000Z"),
    );
    expect(view.items[0]?.replies).toHaveLength(20);
    expect(view.items[0]?.replies.map((reply) => reply.floorNumber)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );

    const expectedHref = "/salon/notes?month=2026-12#note-wave7-note";
    expect(salonNoteHref(postId, "2026-12-05T00:00:00.000Z")).toBe(expectedHref);
    expect(await loadSalonFeed(handle.client, "https://example.test")).toContain(expectedHref);
    const search = await searchPublicGroups(handle.client, null, "wave7note", 10);
    expect(search.salon[0]?.href).toBe(expectedHref);
  });

  it("keeps home floor data deferred to links and exposes no total counters", async () => {
    const executeSpy = vi.spyOn(handle.client, "execute");
    const home = await loadHomePageData(handle.client, Date.UTC(2026, 11, 25));
    expect(home.colophon).toEqual({ foundedYear: 2017 });
    expect(JSON.stringify(home)).not.toMatch(/"(?:total|floor)/i);
    expect(
      executeSpy.mock.calls.some(([query]) => {
        const sql =
          typeof query === "string"
            ? query
            : typeof query === "object" && query !== null && "sql" in query
              ? String((query as { sql: unknown }).sql)
              : "";
        return sql.includes("FROM json_each(?) selected");
      }),
    ).toBe(false);
  });
});

describe("Cycle 3 Wave 7 client state and pure logic", () => {
  const book = (overrides: Partial<ShelfBook> = {}): ShelfBook => ({
    id: "book-1",
    origin: "local",
    stableIdentity: "stable-1",
    title: "Book One",
    author: "Author One",
    description: "description",
    format: "EPUB",
    groupIds: [],
    storageMode: "copy",
    bindingStatus: "ready",
    currentChapterIndex: 0,
    currentChapterTitle: "Chapter One",
    totalChapters: 2,
    completedChapterKeys: [],
    progressPercent: 0,
    isFinished: false,
    lastOpenedAt: null,
    importedAt: "2026-12-01T00:00:00.000Z",
    fileSizeBytes: 100,
    offlineReady: true,
    ...overrides,
  });

  it("sanitizes bookshelf persistence and clears search results when the query is empty", () => {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });

    saveShelfPreferences({ viewMode: "list", sortBy: "title", filter: "all" });
    expect(loadShelfPreferences()).toEqual({ viewMode: "list", sortBy: "title", filter: "all" });
    saveShelfPreferences({ viewMode: "large", sortBy: "progress", filter: "group-private" });
    expect(loadShelfPreferences()).toEqual({
      viewMode: "large",
      sortBy: "progress",
      filter: "all",
    });

    values.set("powlshaw.bookshelf.v1", "not-json");
    expect(loadShelfPreferences()).toEqual({ viewMode: "grid", sortBy: "recent", filter: "all" });
    values.set(
      "powlshaw.bookshelf.v1",
      JSON.stringify({ viewMode: "bad", sortBy: "title", filter: "all" }),
    );
    expect(loadShelfPreferences()).toEqual({ viewMode: "grid", sortBy: "recent", filter: "all" });

    const books = [book({ id: "a", title: "Alpha" }), book({ id: "b", title: "Beta" })];
    expect(filterAndSortBooks(books, "all", "alp", "title").map((item) => item.id)).toEqual(["a"]);
    expect(filterAndSortBooks(books, "all", "", "title").map((item) => item.id)).toEqual([
      "a",
      "b",
    ]);

    const source = readFileSync("apps/client/src/features/bookshelf/BookshelfView.tsx", "utf8");
    expect(source).toMatch(/changeSearch\(null\)/);
    expect(source).toMatch(/setLimit\(BATCH_SIZE\)/);
  });

  it("matches selected calendar days by exact id, unique title, and safe ambiguity rules", () => {
    const stats: ReadingStatsSummary = {
      totalMinutes: 20,
      monthActiveDays: 1,
      finishedCount: 0,
      notesCount: 0,
      days: [{ date: "2026-12-05", minutes: 20, booksRead: ["same-title"] }],
    };
    const exactBooks = [
      book({ id: "same-title", title: "Shared Title" }),
      book({ id: "other-id", title: "Shared Title" }),
    ];
    expect(booksForDay(stats, exactBooks, "2026-12-05", "id")).toMatchObject([
      { key: "same-title", title: "Shared Title", author: "Author One" },
    ]);

    const uniqueTitle = booksForDay(
      { ...stats, days: [{ ...stats.days[0]!, booksRead: ["Unique Title"] }] },
      [book({ id: "unique-id", title: "Unique Title" })],
      "2026-12-05",
      "title",
    );
    expect(uniqueTitle[0]).toMatchObject({ key: "Unique Title", title: "Unique Title" });
    expect(uniqueTitle[0]).toHaveProperty("author", "Author One");

    const ambiguous = booksForDay(
      { ...stats, days: [{ ...stats.days[0]!, booksRead: ["Shared Title"] }] },
      exactBooks,
      "2026-12-05",
      "title",
    );
    expect(ambiguous[0]).toEqual({ key: "Shared Title", title: "Shared Title" });

    const takenDown = booksForDay(
      stats,
      [book({ id: "same-title", coReadingTakenDown: true })],
      "2026-12-05",
      "id",
    );
    expect(takenDown[0]).toEqual({ key: "same-title", title: "Book One" });
  });

  it("defaults reading posters to privacy and aggregates a seven-day weekday rhythm", () => {
    const period: ArchivePeriod = { scope: "month", year: 2026, month: 12 };
    const stats: ReadingStatsSummary = {
      totalMinutes: 85,
      monthActiveDays: 3,
      finishedCount: 0,
      notesCount: 0,
      days: [
        { date: "2026-12-01", minutes: 30, booksRead: ["secret-id"] },
        { date: "2026-12-08", minutes: 45, booksRead: ["secret-id"] },
        { date: "2026-12-02", minutes: 10, booksRead: ["secret-id"] },
      ],
    };
    const archive = buildArchive(stats, [book({ id: "secret-id", title: "SECRET TITLE" })], period);
    const renderedText: string[] = [];
    const context = {
      fillStyle: "",
      font: "",
      textAlign: "left" as CanvasTextAlign,
      setTransform: () => undefined,
      measureText: (value: string) => ({ width: value.length }),
      fillText: (value: string) => renderedText.push(value),
      fillRect: () => undefined,
      beginPath: () => undefined,
      arc: () => undefined,
      fill: () => undefined,
      strokeRect: () => undefined,
      ellipse: () => undefined,
      stroke: () => undefined,
    };
    const canvas = {
      getContext: () => context,
      ownerDocument: { defaultView: { getComputedStyle: () => ({ getPropertyValue: () => "" }) } },
    } as unknown as HTMLCanvasElement;

    drawPoster(canvas, archive, "washi");
    expect(renderedText).not.toContain("SECRET TITLE");
    expect(renderedText).toContain("75");
    expect(renderedText).toContain("10");

    const modalSource = readFileSync(
      "apps/client/src/features/profile/ReadingReportModal.tsx",
      "utf8",
    );
    expect(modalSource).toMatch(/powlshaw-reading-\$\{archive\.key \|\| "all"\}-\$\{theme\}\.png/);
    expect(modalSource).not.toMatch(/filename[^\n]*book\.title/);
  });

  it("truncates excerpts on grapheme boundaries without splitting surrogate pairs", () => {
    expect(excerptPrefix("AB😀C", 4)).toBe("AB😀");
    expect(excerptPrefix("甲😀乙", 2)).toBe("甲");
    expect(excerptPrefix("甲😀乙", 3)).toBe("甲😀");
    expect(excerptPrefix("👨‍👩‍👧‍👦 family", 2)).toBe("");
    for (const result of [excerptPrefix("AB😀C", 4), excerptPrefix("甲😀乙", 2)]) {
      expect(Array.from(result).join("")).toBe(result);
      expect(result).not.toMatch(/[\uD800-\uDFFF](?![\uDC00-\uDFFF])/u);
    }
  });
});
