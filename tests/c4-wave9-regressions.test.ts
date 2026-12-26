import { describe, expect, it } from "vitest";

import {
  buildShelfResults,
  filterAndSortBooks,
} from "../apps/client/src/features/bookshelf/bookshelf-state";
import {
  filterNotes,
  indexNotes,
  notesMarkdown,
  noteSearch,
} from "../apps/client/src/features/profile/notesIndex";
import type { ReaderChapter, ReaderHighlightMark, ShelfBook } from "../apps/client/src/ports/types";
import {
  captureComicPosition,
  comicReadingLine,
  comicScrollTop,
} from "../apps/client/src/reader/comicPosition";
import {
  buildContentsIndex,
  chapterWindowSize,
  filterContents,
  initialChapterWindow,
} from "../apps/client/src/reader/contentsIndex";
import { salonChapterSlug } from "../apps/web/src/server/salon/quotes";

const timestamp = "2026-01-01T00:00:00Z";

describe("comic reading position", () => {
  const view = { scrollTop: 420, clientHeight: 500, scrollHeight: 2000 };
  const frame = { offsetTop: 400, offsetHeight: 800 };
  const resized = { scrollTop: 0, clientHeight: 750, scrollHeight: 3000 };

  it("preserves the frame fraction at 36% of the viewport after reflow", () => {
    expect(comicReadingLine(view)).toBe(600);
    const anchor = captureComicPosition(view, frame);
    expect(anchor).toEqual({ fraction: 0.25 });
    if (!anchor) throw new Error("Expected a visible comic frame");

    const reflowed = { offsetTop: 600, offsetHeight: 1200 };
    const scrollTop = comicScrollTop(resized, reflowed, anchor);
    expect(scrollTop).toBe(630);
    expect(captureComicPosition({ ...resized, scrollTop }, reflowed)).toEqual(anchor);
  });

  it("pins both edges across a resize and favors the cover when the volume fits", () => {
    expect(captureComicPosition({ ...view, scrollTop: 1 }, frame)).toEqual({ edge: "top" });
    expect(captureComicPosition({ ...view, scrollTop: 1499 }, frame)).toEqual({ edge: "bottom" });
    expect(comicScrollTop(resized, frame, { edge: "top" })).toBe(0);
    expect(comicScrollTop(resized, frame, { edge: "bottom" })).toBe(2250);
    const short = { ...resized, scrollHeight: 500 };
    expect(captureComicPosition(short, frame)).toEqual({ edge: "top" });
    expect(comicScrollTop(short, frame, { edge: "bottom" })).toBe(0);
  });

  it("clamps both the captured fraction and the restored scroll offset", () => {
    const first = { offsetTop: 0, offsetHeight: 300 };
    const last = { offsetTop: 1700, offsetHeight: 300 };
    expect(captureComicPosition(view, first)).toEqual({ fraction: 1 });
    expect(captureComicPosition(view, last)).toEqual({ fraction: 0 });
    expect(comicScrollTop(view, first, { fraction: 0 })).toBe(0);
    expect(comicScrollTop(view, last, { fraction: 1 })).toBe(1500);
  });

  it("skips capture until both heights are measurable", () => {
    expect(captureComicPosition({ ...view, clientHeight: 0 }, frame)).toBeNull();
    expect(captureComicPosition(view, { ...frame, offsetHeight: 0 })).toBeNull();
  });
});

describe("chapter contents", () => {
  const chapters = Array.from({ length: 161 }, (_, index): ReaderChapter => ({
    index,
    key: `c${index + 1}`,
    title: `Chapter ${index + 1}`,
    html: "",
    paragraphs: [],
    wordCount: 0,
  }));

  it("indexes only real completed chapters and bookmarks belonging to this book", () => {
    const book = { id: "a", completedChapterKeys: ["c2", "c2", "c161", "c162", ""] };
    const { completed, bookmarkCounts } = buildContentsIndex(book, chapters, [
      { bookId: "a", chapterKey: "c2" },
      { bookId: "a", chapterKey: "c2" },
      { bookId: "a", chapterKey: "c21" },
      { bookId: "a", chapterKey: "c162" },
      { bookId: "a", chapterKey: null },
      { bookId: "b", chapterKey: "c22" },
    ]);
    expect(completed).toEqual(new Set(["c2", "c161"]));
    expect(bookmarkCounts).toEqual(
      new Map([
        ["c2", 2],
        ["c21", 1],
      ]),
    );

    expect(filterContents(chapters, bookmarkCounts, "  CHAPTER 16 ", false)).toEqual([
      chapters[15],
      chapters[159],
      chapters[160],
    ]);
    expect(filterContents(chapters, bookmarkCounts, "", true)).toEqual([chapters[1], chapters[20]]);
    expect(filterContents(chapters, bookmarkCounts, "21", true)).toEqual([chapters[20]]);
  });

  it.each([false, true])(
    "centers the active chapter and clamps the last window (reverse=%s)",
    (reverse) => {
      expect(initialChapterWindow(chapters, "c81", reverse)).toMatchObject({ start: 40, end: 120 });
      expect(initialChapterWindow(chapters, "c161", reverse)).toMatchObject({
        start: 81,
        end: 161,
      });
    },
  );

  it.each([false, true])(
    "covers all 161 chapters exactly once in 80/80/1 windows (reverse=%s)",
    (reverse) => {
      expect(chapterWindowSize).toBe(80);
      let remaining = chapters;
      const seen: ReaderChapter[] = [];
      for (const size of [80, 80, 1]) {
        const { start, end } = initialChapterWindow(remaining, "missing", reverse);
        const page = remaining.slice(start, end);
        expect(page).toHaveLength(size);
        seen.push(...(reverse ? page.reverse() : page));
        remaining = reverse ? remaining.slice(0, start) : remaining.slice(end);
      }
      expect(remaining).toHaveLength(0);
      expect(seen).toEqual(reverse ? [...chapters].reverse() : chapters);
    },
  );
});

function mark(fields: Partial<ReaderHighlightMark>): ReaderHighlightMark {
  return {
    id: `mark-${fields.note || fields.exact}`,
    partition: "personal",
    bookId: null,
    bookTitle: "",
    bookAuthor: "",
    chapterIndex: 0,
    chapterKey: "intro",
    chapterTitle: "序章",
    paragraphIndex: 0,
    startUtf16: 0,
    endUtf16: fields.exact?.length ?? 0,
    exact: "",
    prefix: "",
    suffix: "",
    color: "yellow",
    style: "fill",
    note: "",
    visibility: "private_self",
    anchorState: fields.bookId ? "attached" : "detached",
    createdAt: timestamp,
    updatedAt: timestamp,
    ...fields,
  };
}

describe("reading notes", () => {
  const filters = { book: "", color: "all", kind: "all", search: noteSearch("") } as const;

  it("separates highlights from annotated excerpts and standalone notes", () => {
    const highlight = mark({ bookId: "a", exact: "原文", note: "  " });
    const annotated = mark({ bookId: "a", exact: "摘录", note: "感想" });
    const note = mark({ note: "仅笔记" });
    const { marks } = indexNotes([highlight, annotated, note, mark({ note: " ", exact: "\n" })]);
    expect(filterNotes(marks, filters)).toEqual([highlight, annotated, note]);
    expect(filterNotes(marks, { ...filters, kind: "noted" })).toEqual([annotated, note]);
    expect(filterNotes(marks, { ...filters, kind: "highlight" })).toEqual([highlight]);
  });

  it("matches metacharacters literally and keeps the original text and offsets", () => {
    const search = noteSearch("  [a].*+  ");
    const text = "İ前[A].*+中[a].*+后";
    expect(search.matches(text)).toBe(true);
    expect(search.matches("a123")).toBe(false);
    expect(search.split(text)).toEqual([
      { text: "İ前", matched: false },
      { text: "[A].*+", matched: true },
      { text: "中", matched: false },
      { text: "[a].*+", matched: true },
      { text: "后", matched: false },
    ]);
  });

  it("groups by partition and book ID, sharing only the picker option for removed books", () => {
    const same = { bookId: "a", bookTitle: "同名" };
    const one = mark({ ...same, note: "甲" });
    const two = mark({ ...same, bookId: "b", note: "乙" });
    const shared = mark({ ...same, note: "丙", partition: "account" });
    const again = mark({ ...same, note: "丁" });
    const removed = [mark({ note: "戊" }), mark({ note: "己" })];
    const { marks, books } = indexNotes([one, two, shared, again, ...removed]);
    expect([...books.values()]).toEqual(["同名（1）", "同名（2）", "同名（3）", "原书已移除"]);
    expect([...books.keys()].map((book) => filterNotes(marks, { ...filters, book }))).toEqual([
      [one, again],
      [two],
      [shared],
      removed,
    ]);
    const sections = notesMarkdown(marks).split(/^## /m).slice(1);
    expect(sections.map((section) => section.match(/[甲乙丙丁戊己]/g))).toEqual([
      ["甲", "丁"],
      ["乙"],
      ["丙"],
      ["戊"],
      ["己"],
    ]);
  });

  it("escapes headings, quotations and notes while ordering chapters and paragraphs", () => {
    const book = { bookId: "a", bookTitle: "甲\n# 乙", bookAuthor: "A&B" };
    const later = mark({
      ...book,
      chapterKey: "end",
      chapterTitle: "<终>",
      chapterIndex: 2,
      note: "[x](y)",
    });
    const intro = { ...book, chapterIndex: 1 };
    const second = mark({ ...intro, paragraphIndex: 2, note: "*重点*" });
    const first = mark({ ...intro, paragraphIndex: 1, exact: "> 引文\n<script>" });
    expect(notesMarkdown([later, second, first])).toBe(
      [
        "# PowlShaw 读书笔记",
        "## 《甲 \\# 乙》 · A&amp;B",
        "### 序章",
        "> &gt; 引文  \n> &lt;script&gt;",
        "**我的笔记**",
        "\\*重点\\*",
        "### &lt;终&gt;",
        "**我的笔记**",
        "\\[x\\]\\(y\\)\n",
      ].join("\n\n"),
    );
  });

  it("exports only the retained personal note after takedown, without a quote block", () => {
    const retained = mark({
      partition: "account",
      note: "> 私人笔记",
      prefix: "不可导出的前文",
      suffix: "不可导出的后文",
    });
    expect(notesMarkdown([retained])).toBe(
      "# PowlShaw 读书笔记\n\n## 原书已移除\n\n### 序章\n\n**我的笔记**\n\n&gt; 私人笔记\n",
    );
  });
});

function book(
  title: string,
  author: string,
  format: ShelfBook["format"],
  progressPercent = 0,
): ShelfBook {
  return {
    id: title,
    stableIdentity: title,
    origin: format === "COREADING" ? "coreading" : "local",
    title,
    author,
    format,
    groupIds: [],
    storageMode: "copy",
    bindingStatus: "ready",
    currentChapterIndex: 0,
    currentChapterTitle: "序章",
    totalChapters: 1,
    completedChapterKeys: [],
    progressPercent,
    isFinished: progressPercent === 100,
    importedAt: timestamp,
    fileSizeBytes: 1024,
    offlineReady: true,
  };
}

describe("bookshelf facets", () => {
  it("collects missing author variants under 作者不详 and labels the shared format", () => {
    const books = [
      book("A", " ", "EPUB"),
      book("B", "未知作者", "EPUB"),
      book("C", "Unknown author", "COREADING"),
      book("D", "Ada", "TXT"),
    ];
    const { authors, formats, matches } = buildShelfResults(books, "all", "", "title", {
      author: "作者不详",
      format: "",
    });
    expect(authors).toContainEqual({ label: "作者不详", count: 3 });
    expect(formats).toHaveLength(2);
    expect(formats).toContainEqual({ label: "EPUB", count: 2 });
    expect(formats).toContainEqual({ label: "共读", count: 1 });
    expect(matches).toEqual(books.slice(0, 3));
  });

  const shelf = [
    book("Sea 1", " Ada ", "EPUB", 20),
    book("Sea 2", "Ada", "EPUB", 80),
    book("Sea 3", "Bo", "EPUB", 50),
    book("Sea 4", "Ada", "TXT", 60),
    book("Sea 5", "Bo", "TXT", 70),
    book("Land", "Ada", "EPUB", 90),
    book("Sea 6", "Ada", "EPUB", 100),
    book("Sea 7", "Ada", "EPUB"),
  ];
  const facets = { author: "Ada", format: "EPUB" };

  it("counts each alternative under the opposite facet, reading status and query", () => {
    const { authors, formats } = buildShelfResults(shelf, "reading", " SEA ", "progress", facets);
    expect(authors).toEqual([
      { label: "Ada", count: 2 },
      { label: "Bo", count: 1 },
    ]);
    expect(formats).toEqual([
      { label: "EPUB", count: 2 },
      { label: "TXT", count: 1 },
    ]);
  });

  it("combines both facets with status and search before sorting by progress", () => {
    const matches = filterAndSortBooks(shelf, "reading", " SEA ", "progress", facets);
    expect(matches.map((item) => item.title)).toEqual(["Sea 2", "Sea 1"]);
  });
});

describe("salonChapterSlug whole-work references", () => {
  it("rejects a mismatched primary key even when the slug matches", () => {
    const raw = JSON.stringify({ targetType: "work", workId: "other", slug: "current" });
    expect(salonChapterSlug(raw, "work-a", "current")).toBe(false);
  });

  it("accepts a matching primary key despite a stale snapshot slug", () => {
    const raw = JSON.stringify({ targetType: "work", workId: "work-a", slug: "legacy" });
    expect(salonChapterSlug(raw, "work-a", "current")).toBeNull();
  });

  it("checks legacy slug-only snapshots when a primary key is absent", () => {
    const raw = JSON.stringify({ targetType: "work", slug: "legacy" });
    expect(salonChapterSlug(raw, "work-a", "current")).toBe(false);
    expect(salonChapterSlug(raw, "work-a", "legacy")).toBeNull();
  });
});
