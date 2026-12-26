import { describe, expect, it } from "vitest";
import type { ReaderHighlightMark, SearchHit, ShelfBook } from "../apps/client/src/ports/types";
import {
  buildPaletteSections,
  canOpenNoteLocation,
  createContextualCommands,
  createSearchSequenceGuard,
  runLatestSearch,
} from "../apps/client/src/features/auth/commandResults";

const book = (id: string, title: string, author = "作者") => ({ id, title, author }) as ShelfBook;

const mark = (anchorState: ReaderHighlightMark["anchorState"]) =>
  ({
    id: `mark-${anchorState}`,
    bookId: "book-1",
    bookTitle: "甲书",
    bookAuthor: "作者",
    chapterIndex: 0,
    chapterKey: "ch-1",
    chapterTitle: "第一章",
    paragraphIndex: 1,
    startUtf16: 2,
    endUtf16: 4,
    exact: "关键词摘录",
    prefix: "",
    suffix: "",
    color: "red",
    style: "line",
    note: "我的笔记",
    visibility: "private_self",
    anchorState,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }) as ReaderHighlightMark;

describe("command palette result model", () => {
  it("creates contextual quick commands for an empty query", () => {
    const commands = createContextualCommands({ isDark: true });
    const sections = buildPaletteSections({ query: "", commands });
    expect(sections[0]?.id).toBe("commands");
    expect(sections[0]?.items.map((item) => item.label)).toEqual([
      "切换到日间",
      "更换阅读纸色",
      "打开共读",
      "打开破晓",
      "打开我的",
    ]);
    expect(sections[0]?.hasMore).toBe(false);
  });

  it("keeps the priority order and caps every section at four items", () => {
    const hits = Array.from(
      { length: 5 },
      (_, index) =>
        ({
          bookId: "book-1",
          bookTitle: "甲书",
          chapterIndex: index,
          chapterTitle: `关键词章 ${index}`,
          paragraphIndex: 0,
          snippet: "关键词",
          matchTerm: "关键词",
        }) as SearchHit,
    );
    const sections = buildPaletteSections({
      query: "关键词",
      activeChapters: Array.from({ length: 5 }, (_, index) => ({
        index,
        title: `关键词章 ${index}`,
      })),
      books: Array.from({ length: 5 }, (_, index) => book(`book-${index}`, `关键词书 ${index}`)),
      marks: Array.from({ length: 5 }, () => mark("attached")),
      hits,
      commands: Array.from({ length: 5 }, (_, index) => ({
        id: `find-${index}`,
        label: `查找关键词 ${index}`,
        keywords: ["关键词"],
      })),
    });
    expect(sections.map((section) => section.id)).toEqual([
      "chapters",
      "books",
      "notes",
      "fullText",
      "commands",
    ]);
    expect(sections.every((section) => section.items.length <= 4)).toBe(true);
    expect(sections.every((section) => section.hasMore)).toBe(true);
  });

  it("omits the original-book jump for detached notes", () => {
    expect(canOpenNoteLocation(mark("attached"))).toBe(true);
    expect(canOpenNoteLocation(mark("needs_relocation"))).toBe(true);
    expect(canOpenNoteLocation(mark("detached"))).toBe(false);
  });

  it("discards stale asynchronous search responses", async () => {
    const guard = createSearchSequenceGuard();
    let resolveFirst!: (value: string) => void;
    let resolveSecond!: (value: string) => void;
    const first = runLatestSearch(
      "first",
      () => new Promise<string>((resolve) => (resolveFirst = resolve)),
      guard,
    );
    const second = runLatestSearch(
      "second",
      () => new Promise<string>((resolve) => (resolveSecond = resolve)),
      guard,
    );
    resolveSecond("new");
    resolveFirst("old");
    await expect(second).resolves.toBe("new");
    await expect(first).resolves.toBeNull();
  });
});
