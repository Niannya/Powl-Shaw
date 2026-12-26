import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bookFromRow, readingPredicates } from "../apps/web/src/server/reading/permissions";
import { changeTheme } from "../packages/contracts/src/mobile/extra-dim";
import { getClientPort } from "../apps/client/src/ports/client-port";
import type {
  ReaderChapter,
  ReaderHighlightMark,
  ReaderWindow,
  ReaderWindowRequest,
  SearchHit,
} from "../apps/client/src/ports/types";
import { BookWindow } from "../apps/client/src/reader/book-window";
import { splitHits } from "../apps/client/src/reader/earlier-hits";
import { sentenceFrom } from "../apps/client/src/reader/last-sentence";
import { projectMarks, selectionText } from "../apps/client/src/reader/mark-ranges";
import {
  buildReaderNoteLocation,
  resolveLocation,
  validateReaderNoteLocation,
} from "../apps/client/src/reader/readerAnchor";
import { alignMarkup, inlineGroups, type MarkupNode } from "../apps/client/src/reader/rich-text";
import { quoteIsVisible, readerExcerptProps } from "../apps/client/src/reader/ReaderSelection";
import { validateExcerptSource } from "../apps/client/src/reader/ExcerptAndLightbox";
import { conflictPreview } from "../apps/client/src/features/profile/conflictPreview";
import {
  deriveEffectiveTheme,
  getReadingSurfaceCssVars,
  resolveReadingPaperPalette,
  resolveShellSurfaceHex,
} from "../apps/client/src/lib/v3-tokens";

// Root Vitest has package aliases but no client @/ alias. Keep the real implementations.
vi.mock("@/reader/mark-ranges", () => import("../apps/client/src/reader/mark-ranges"));
vi.mock("@/ports/client-port", () => import("../apps/client/src/ports/client-port"));
vi.mock("@/lib/v3-tokens", () => import("../apps/client/src/lib/v3-tokens"));
vi.mock("@/components/primitives", () => ({}));

const clientSource = (relativePath: string) =>
  readFileSync(join("apps/client/src", relativePath), "utf8");

afterEach(() => vi.unstubAllGlobals());

function browserPort() {
  const data = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    },
  });
  return getClientPort();
}

const toc = Array.from({ length: 9 }, (_, i) => ({
  index: 2 * i,
  key: `chapter-${i}`,
  title: `第${i + 1}章`,
}));
function chapter(index: number, lines = [`正文第${index}段`]): ReaderChapter {
  return {
    ...toc[index / 2]!,
    paragraphs: lines.map((text, i) => ({ index: i, id: String(i), text })),
    wordCount: lines.join("").length,
    html: "",
  };
}

function nativeWindow(opening: ReaderWindow = { chapters: [chapter(2)] }) {
  const acquired = ["opening"];
  const released: string[] = [];
  const requests: number[] = [];
  let active = 0;
  let peak = 0;
  const view = new BookWindow(
    {
      async loadBookChapters() {
        throw new Error("Windowed readers must not load the full book");
      },
      async loadBookWindow(_, request: ReaderWindowRequest) {
        if (request.mode === "contents") return { toc };
        if (request.mode === "open") return { toc, windowId: "opening", ...opening };
        const index = request.chapterIndex;
        requests.push(index);
        const windowId = `body-${index}-${requests.length}`;
        acquired.push(windowId);
        peak = Math.max(peak, ++active);
        // All requests in the same navigation burst contend before any IPC result returns.
        await Promise.resolve();
        active--;
        return { chapters: [chapter(index)], windowId };
      },
      async releaseBookWindow(bookId, id) {
        released.push(`${bookId}/${id}`);
      },
    },
    "book",
  );
  return {
    view,
    requests,
    released,
    peak: () => peak,
    close() {
      view.close();
      view.close();
      expect(released.slice().sort()).toEqual(acquired.map((id) => "book/" + id).sort());
      expect(view.chapters).toEqual([]);
    },
  };
}

const opening = { mode: "open", chapterIndex: 2 } as const;

describe("从导入到换章", () => {
  it("opens both persisted TXT bytes and Markdown chapters and relocates a search hit", async () => {
    const port = browserPort();
    const imported = await port.importBrowserFiles(
      [
        new File(["\uFEFF第一章 起\r\n河边\r\n第二章 归\r\n𠮷野的灯塔"], "归途.txt"),
        new File(["# 起\n河边\n\n## 归\n𠮷野的灯塔"], "夜航.md"),
      ],
      "copy",
    );
    expect(imported.map((b) => b.format)).toEqual(["TXT", "MD"]);
    const shelf = await port.listShelfBooks();
    expect(shelf.map((b) => b.id).sort()).toEqual(imported.map((b) => b.id).sort());
    for (const book of shelf) {
      const view = new BookWindow(port, book.id);
      expect(await view.open({ mode: "open", chapterIndex: 0 })).toBe(true);
      expect(view.chapters).toHaveLength(2);
      expect((await view.load(1))?.paragraphs.at(-1)?.text).toBe("𠮷野的灯塔");
      const hits = await port.searchFullText("灯塔", book.id);
      expect(hits).toHaveLength(1);
      expect(resolveLocation(hits[0]!, view.chapters)).toMatchObject({
        kind: "sentence",
        position: { chapterIndex: 1, startUtf16: "𠮷野的".length },
      });
      view.close();
    }
  });

  it("prefetches by directory order, coalesces demand and releases only the cold body", async () => {
    const { view, requests, released, close } = nativeWindow();
    await view.open(opening);
    await view.load({ from: 0, prefetch: 1 });
    const backwards = view.load({ from: 2, prefetch: -1 });
    const duplicate = view.load({ from: 2, prefetch: -1 });
    await Promise.all([backwards, duplicate, view.load(0)]);
    expect(requests).toEqual([0]);
    view.activate(2);
    expect((await view.load({ from: 2, prefetch: 1 }))?.index).toBe(4);
    view.activate(4);
    await view.load({ from: 4, prefetch: 1 });
    expect(requests).toEqual([0, 4, 6]);
    expect(released).toEqual(["book/body-0-1"]);
    expect(view.chapters.map((c) => c.key)).toEqual(toc.map((c) => c.key));
    expect(view.chapters.filter((c) => !c.deferred).map((c) => c.index)).toEqual([2, 4, 6]);
    close();
  });

  it("discards superseded prefetch results when the reader reverses direction", async () => {
    const { view, requests, released, peak, close } = nativeWindow();
    await view.open(opening);
    const next = view.load({ from: 2, prefetch: 1 });
    const previous = view.load({ from: 2, prefetch: -1 });
    expect(await next).toBeUndefined();
    expect((await previous)?.index).toBe(0);
    expect(requests).toEqual([4, 0]);
    expect(peak()).toBeLessThanOrEqual(2);
    expect(released).toEqual(["book/body-4-1"]);
    expect(view.chapters.find((c) => c.index === 4)?.deferred).toBe(true);
    close();
  });

  it("bounds concurrent misses, honors the last jump and releases late replies after closing", async () => {
    const { view, peak, requests, close } = nativeWindow();
    await view.open(opening);
    const burst = [4, 6, 8, 10, 12, 14, 16].map((index) => view.load(index));
    const results = await Promise.all(burst);
    expect(results.slice(0, -1).every((result) => result === undefined)).toBe(true);
    expect(requests).toEqual([4, 16]);
    expect(results.at(-1)?.index).toBe(16);
    expect(view.chapters.filter((c) => !c.deferred).length).toBeLessThanOrEqual(3);
    const pending = view.load(0);
    view.close();
    expect(await pending).toBeUndefined();
    close();
    expect(peak()).toBe(1);
  });

  it.each([
    ["empty", []],
    ["deferred", [{ ...chapter(2, []), deferred: true }]],
  ] as const)(
    "recovers the %s opening from the directory without leaking its handle",
    async (_, chapters) => {
      const { view, close } = nativeWindow({ chapters });
      expect(await view.open(opening)).toBe(true);
      const body = await view.load(2);
      expect(body?.deferred).toBeFalsy();
      expect(body?.paragraphs[0]?.text).toBe("正文第2段");
      close();
    },
  );
});

const part = (paragraphIndex: number, startUtf16: number, endUtf16: number) => ({
  paragraphIndex,
  startUtf16,
  endUtf16,
});

function markedPassage() {
  const body = chapter(2, ["𠮷野的风", "藏在树后", "直到天亮"]);
  const paragraphs = body.paragraphs.map((p) => ({ ...p, hasHeimu: p.index !== 0 }));
  const lines = new Map(paragraphs.map((p) => [p.index, p]));
  const quote = selectionText(lines, [part(0, 2, 5), part(1, 0, 4), part(2, 0, 2)])!;
  const mark: ReaderHighlightMark = {
    id: "m",
    bookId: "book",
    bookTitle: "夜航",
    bookAuthor: "",
    chapterIndex: body.index,
    chapterKey: body.key,
    chapterTitle: body.title,
    note: "保留这条笔记",
    color: "red",
    style: "fill",
    visibility: "private_self",
    anchorState: "attached",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    ...quote,
  };
  return { body: { ...body, paragraphs }, mark };
}

describe("选区、原文与书摘", () => {
  it("keeps sibling bookmarks when adding twice or removing an exact ID", async () => {
    const port = browserPort();
    const [book] = await port.importBrowserFiles(
      [new File(["# 归途\n𠮷野的风\n山间的灯塔"], "夜航.md")],
      "copy",
    );
    const [body] = await port.loadBookChapters(book!.id);
    const ref = {
      bookId: book!.id,
      chapterIndex: body!.index,
      chapterKey: body!.key,
      chapterTitle: body!.title,
    };
    const first = { ...ref, paragraphIndex: 0, startUtf16: 2, offsetUtf16: 1, excerpt: "野的风" };
    const sibling = { ...ref, paragraphIndex: 1, offsetUtf16: 3, excerpt: "灯塔" };
    await port.toggleBookmark(first);
    await port.toggleBookmark(sibling);
    await port.toggleBookmark(first);
    const bookmarks = await port.listBookmarks(book!.id);
    expect(bookmarks).toHaveLength(2);
    const original = bookmarks.find((item) => item.paragraphIndex === 0)!;
    const retained = bookmarks.find((item) => item.paragraphIndex === 1)!;
    expect(original.startUtf16).toBe(2);
    expect(retained.startUtf16).toBe(3);
    // An explicit ID takes precedence even if the viewport has moved to the sibling.
    await port.toggleBookmark({ ...sibling, bookmarkId: original.id });
    await port.toggleBookmark({ ...sibling, bookmarkId: original.id });
    expect(await port.listBookmarks(book!.id)).toEqual([retained]);
  });

  it("round-trips a cross-paragraph anchor in UTF-16 and refuses drift in a later span", () => {
    const { body, mark } = markedPassage();
    const saved: ReaderHighlightMark = JSON.parse(JSON.stringify(mark));
    expect(saved.exact).toBe("野的风\n藏在树后\n直到");
    expect(projectMarks(body, [saved]).map((m) => m.exact)).toEqual(saved.exact.split("\n"));
    const locator = buildReaderNoteLocation(saved);
    expect(locator.spans).not.toBe(saved.spans);
    expect(validateReaderNoteLocation(locator, body)).toMatchObject({
      exact: saved.exact,
      startUtf16: 2,
      spans: saved.spans,
    });
    const jump = resolveLocation({ ...locator, chapterIndex: saved.chapterIndex }, [body]);
    expect(jump).toMatchObject({
      kind: "sentence",
      position: { paragraphIndex: 0, startUtf16: 2 },
    });
    expect(body.paragraphs[0]!.text.slice(jump.position?.startUtf16)).toBe("野的风");
    const edited = chapter(2, ["𠮷野的风", "藏在树后", "不同的文字"]);
    expect(validateReaderNoteLocation(locator, edited)).toBeNull();
    expect(resolveLocation(saved, [edited]).kind).toBe("chapter");
    expect(projectMarks(edited, [saved])).toEqual([]);
  });

  it("keeps the whole ruby base under a single reading across style and cue boundaries", () => {
    const text = "望𠮷野山";
    function element(nodeName: string, ...children: (string | MarkupNode)[]): MarkupNode {
      return {
        nodeName,
        nodeType: 1,
        nodeValue: null,
        childNodes: children.map((child) =>
          typeof child === "string"
            ? { nodeType: 3, nodeName: "#text", nodeValue: child, childNodes: [] }
            : child,
        ),
      };
    }
    const base = element(
      "ruby",
      element("em", "𠮷"),
      "野",
      element("rp", "("),
      element("rt", "よしの"),
      element("rp", ")"),
    );
    const rich = alignMarkup(element("p", "望", base, "山"), chapter(2, [text]).paragraphs)?.get(0);
    expect(rich?.rubies).toEqual([{ start: 1, end: 4, text: "よしの" }]);
    const groups = inlineGroups(0, text.length, rich, { start: 3, end: 5 });
    const ruby = groups.filter((g) => g.ruby);
    expect(ruby.map((g) => g.ruby)).toEqual(["よしの"]);
    expect(ruby[0]!.pieces.map((p) => text.slice(p.start, p.end))).toEqual(["𠮷", "野"]);
    expect(
      groups
        .flatMap((g) => g.pieces)
        .map((p) => text.slice(p.start, p.end))
        .join(""),
    ).toBe(text);
  });

  it.each(["𠮷", "e\u0301", "👩‍👧", "🇨🇳"])("snaps both sentence edges at %s", (cluster) => {
    const text = cluster + "灯火映在远处的海面上。";
    const boundaries = new Intl.Segmenter("zh", { granularity: "grapheme" });
    for (const [line, offset] of [
      [text, 1],
      ["海".repeat(159) + text, 0],
    ] as const) {
      const cue = sentenceFrom(line, offset)!;
      const stops = new Set([...boundaries.segment(line)].map((s) => s.index).concat(line.length));
      expect(stops.has(cue.start) && stops.has(cue.end)).toBe(true);
      if (offset) expect(line.slice(cue.start, cue.end)).toContain("灯火");
      else expect(cue.end).toBe(159);
      expect(cue.end - cue.start).toBeLessThanOrEqual(160);
    }
  });

  it("keeps capped search results distinct from proof of a first occurrence", async () => {
    const port = browserPort();
    const [book] = await port.importBrowserFiles(
      [new File([Array.from({ length: 90 }, (_, i) => `灯塔在第${i}段`).join("\n")], "海岸.md")],
      "copy",
    );
    const hits = await port.searchFullText("灯塔", book!.id);
    expect(hits).toHaveLength(80);
    const unsorted: SearchHit[] = hits.slice().reverse();
    const split = splitHits(unsorted, hits[42]!);
    expect(split.earlier).toEqual(hits.slice(0, 42).reverse());
    expect(split.later).toEqual(hits.slice(43));
    expect(unsorted[0]).toBe(hits.at(-1));
    expect(splitHits(hits, hits[0]!)).toMatchObject({ earlier: [], earlierUnknown: true });
    const short = hits.slice(0, 2);
    expect(splitHits(short, hits[0]!).earlierUnknown).toBe(false);
    expect(splitHits(Object.assign(short, { hasMore: true }), hits[0]!).earlierUnknown).toBe(true);
  });

  it("rechecks every manual 黑幕 at share time and blocks withdrawn books immediately", () => {
    const { body, mark } = markedPassage();
    const revealed = new Set([1]);
    const track = {
      querySelector(selector: string) {
        const line = body.paragraphs.find((p) => selector === `[data-para-index="${p.index}"]`);
        if (!line) return null;
        return {
          closest: (parent: string) =>
            parent === ".ps-heimu" && line.hasHeimu
              ? { dataset: { revealed: String(revealed.has(line.index)) } }
              : null,
        };
      },
    };
    const canvas = {
      dataset: { readerBook: mark.bookId, readerChapter: String(body.index) },
      querySelector: (selector: string) => (selector === ".reader-track" ? track : null),
    };
    vi.stubGlobal("document", {
      querySelectorAll: (selector: string) =>
        selector === ".ps-reader-root .reader-canvas" ? [canvas] : [],
    });
    const preview = (withdrawn: boolean, marks: ReaderHighlightMark[] = [mark]) =>
      readerExcerptProps(
        {
          book: {
            id: mark.bookId,
            origin: "coreading",
            bindingStatus: "ready",
            coReadingTakenDown: withdrawn,
          },
          chapters: [body],
          marks,
          isLoggedIn: true,
        } as unknown as Parameters<typeof readerExcerptProps>[0],
        { ...mark, revealed: true, mark },
      );
    expect(quoteIsVisible("book", body, mark)).toBe(false);
    expect(preview(false).source.heimuLocked).toBe(true);
    revealed.add(2);
    const { source, quote, note } = preview(false);
    expect(note).toBeUndefined();
    expect(validateExcerptSource({ ...source, quote })).toBeNull();
    expect(preview(false, []).source.available).toBe(false);
    canvas.dataset.readerBook = "other-book";
    expect(validateExcerptSource({ ...source, quote })).not.toBeNull();
    canvas.dataset.readerBook = mark.bookId;
    revealed.delete(1);
    expect(source.isVisible?.()).toBe(false);
    expect(validateExcerptSource({ ...source, quote })).not.toBeNull();
    revealed.add(1);
    const denied = preview(true);
    expect(denied.source).toMatchObject({ revoked: true, available: false });
    expect(validateExcerptSource({ ...denied.source, quote })).not.toBeNull();
    expect(denied.note).toBeUndefined();
    expect(mark.note).toBe("保留这条笔记");
  });

  it("D94 permits late enrollment and soft-deleted member access, with no revocation grace", () => {
    const book = bookFromRow({ status: "concluded", id: "book" });
    expect(readingPredicates(book, true, false).enrollment).toBe(true);
    const hidden = { ...book, deleted_at: "2026-01-01" };
    expect(readingPredicates(hidden, true, true)).toMatchObject({
      public: false,
      body: true,
      enrollment: false,
      interaction: true,
    });
    expect(readingPredicates(hidden, true, false).body).toBe(false);
    for (const override of [
      { status: "taken_down" },
      { taken_down_at: "now" },
      { deleted_from_status: "taken_down" },
    ] as const) {
      expect(readingPredicates({ ...book, ...override }, true, true)).toEqual({
        public: false,
        overview: false,
        body: false,
        enrollment: false,
        interaction: false,
      });
    }
  });
});

function preview(entityLabel: string, localText: string, remoteText: string) {
  return conflictPreview({
    id: "edit",
    entityLabel,
    bookTitle: "夜航",
    localText,
    remoteText,
    localUpdatedAt: "2026-01-01",
    remoteUpdatedAt: "2026-01-02",
  });
}

describe("同步冲突与纸色", () => {
  it.each(["2026", "https://example.invalid/notes/8", "const page_index = 1;"])(
    "preserves plain note %s and extracts a readable structured summary",
    (text) => {
      expect(
        preview("marks", text, JSON.stringify({ book_title: "夜航", exact: "海风", note: "再读" })),
      ).toMatchObject({
        label: "划线与笔记",
        local: text,
        remote: "《夜航》\n「海风」\n再读",
        copyOnly: false,
      });
    },
  );
  it("summarizes non-note records and never exposes serialized rows or SQL", () => {
    expect(preview("reading_progress", '{"fraction":0.375}', '{"deleted_at":"now"}')).toMatchObject(
      { local: "已读 37.5%", remote: "此记录已删除", copyOnly: true },
    );
    expect(preview("reading_sessions", '{"reading_seconds":125}', "raw")).toMatchObject({
      local: "阅读 2 分 5 秒",
      remote: "阅读时长发生变化",
    });
    const safe = preview("notes", "SELECT * FROM reading_progress", '{"row_id":"hidden"}');
    for (const side of [safe.local, safe.remote]) {
      expect(side).toMatch(/\p{Script=Han}/u);
      expect(side).not.toMatch(/SELECT|reading_progress|row_id|hidden|[{}]/i);
    }
  });
  it("uses white for new readers while keeping a saved paper across a Library visit", async () => {
    const port = browserPort();
    const fresh = await port.getTypographyPrefs();
    expect(fresh.dayPaper).toBe("default");
    await port.saveTypographyPrefs({ ...fresh, dayPaper: "sage" });
    const saved = await port.getTypographyPrefs();
    const shell = resolveShellSurfaceHex("gallery", false);
    const library = resolveReadingPaperPalette({ ...saved, isDark: false, dayPaper: "default" });
    expect(getReadingSurfaceCssVars(library)["--bg-page"]?.toUpperCase()).toBe("#FFFFFF");
    expect(resolveShellSurfaceHex("gallery", false)).toBe(shell);
    expect(resolveShellSurfaceHex("gallery", true)).toBe("#0b0b0c");
    expect((await port.getTypographyPrefs()).dayPaper).toBe("sage");
    expect(resolveReadingPaperPalette({ ...saved, isDark: false }).sheet).not.toBe(library.sheet);
  });
  it("switches effective palettes with the system and clears Extra-Dim on return to day", () => {
    const prefs = {
      themePreference: "system",
      dayPaper: "default",
      nightPaper: "obsidian",
      extraDim: 0,
      appearanceRevision: 0,
    } as const;
    const dim = changeTheme(prefs, { type: "dim", value: 45 });
    const day = changeTheme(dim, { type: "theme", value: "light" });
    for (const [state, systemTheme, expected] of [
      [prefs, "light", "default"],
      [prefs, "dark", "obsidian"],
      [dim, "light", "obsidian"],
      [day, "dark", "default"],
    ] as const) {
      const theme = deriveEffectiveTheme({ ...state, systemTheme });
      expect(theme).toBe(expected === "default" ? "light" : "dark");
      const palette = resolveReadingPaperPalette({ ...state, isDark: theme === "dark" });
      expect(palette.key).toBe(expected);
      expect(palette.theme).toBe(theme);
      expect(palette.extraDim).toBe(state.extraDim);
      if (state === dim) {
        const vars = getReadingSurfaceCssVars(palette);
        expect(vars["--zone-salon-ink"]).toBe(palette.salonText);
        for (const background of [palette.sheet, palette.whisper]) {
          expect(
            (luminance(palette.salonText) + 0.05) / (luminance(background) + 0.05),
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

function luminance(hex: string) {
  expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const value = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
    return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  }, 0);
}

describe("Wave 8 bookshelf, community and profile journeys", () => {
  it("keeps the redesigned shelf, community and catalog copy direct", () => {
    const emptyHero = clientSource("features/bookshelf/BookshelfEmptyHero.tsx");
    expect(emptyHero).toContain("书架还是空的");
    expect(emptyHero).toContain("浏览器支持 TXT 和 Markdown");
    expect(emptyHero).toContain("支持 EPUB、TXT、MD、MOBI、AZW3、CBZ、ZIP");
    expect(emptyHero).toContain("导入本地电子书");
    expect(emptyHero).toContain("去共读室看看");
    expect(emptyHero).toContain("从云盘恢复");

    const toolbar = clientSource("features/bookshelf/BookshelfToolbar.tsx");
    for (const label of [
      "书架",
      "导入",
      "搜索书架",
      "视图与排序",
      "显示视图",
      "排序方式",
      "管理分组",
    ]) {
      expect(toolbar).toContain(label);
    }
    expect(toolbar).toContain("rounded-[5px]");
    expect(toolbar).toContain("min-h-[44px]");

    const coReading = clientSource("features/coreading/CoReadingView.tsx");
    for (const label of [
      "共读",
      "想读",
      "共读分区",
      "刷新共读大厅",
      "刷新书友圈",
      "发摘句短评",
      "新建书单",
    ]) {
      expect(coReading).toContain(label);
    }

    const space = clientSource("features/powlshaw/PowlshawSpaceView.tsx");
    for (const label of [
      "破晓",
      "展厅",
      "文库",
      "搜索破晓内容",
      "刷新破晓内容",
      "搜索篇名或笔名",
    ]) {
      expect(space).toContain(label);
    }

    const catalog = clientSource("features/powlshaw/LibraryCatalogView.tsx");
    for (const label of [
      "筛选赛道",
      "全部赛道",
      "最近阅读",
      "正在加载文库…",
      "没有匹配的作品",
      "暂无作品",
      "刷新目录",
      "查看全部作品",
    ]) {
      expect(catalog).toContain(label);
    }
  });

  it("keeps profile settings on the PowlShaw naming boundary and exposes safe mirrors and fonts", () => {
    const profile = clientSource("features/profile/ProfileDashboardView.tsx");
    expect(profile).toContain('about: "关于 PowlShaw"');
    expect(profile).not.toContain('about: "关于破晓"');
    expect(profile).toContain('fonts: "本地阅读字体"');
    expect(profile).toContain('aria-label="界面纸色"');
    expect(profile).toContain("rounded-[5px]!");

    const settings = clientSource("features/profile/SettingsSheets.tsx");
    for (const label of [
      "高级 / 网络连接",
      "当前服务器",
      "服务器地址",
      "测试连接",
      "保存",
      "恢复默认",
      "导入本地字体",
    ]) {
      expect(settings).toContain(label);
    }
    expect(settings).toContain('placeholder={info.defaultOrigin || "https://powlshaw.com"}');
    expect(settings).toContain('aria-describedby="mirror-help"');
    expect(settings).toContain("请只使用可信的镜像。测试连接不会更改当前服务器。");
    expect(settings).toContain(
      'accept=".ttf,.otf,.woff,.woff2,.ttc,font/*,application/octet-stream"',
    );
    expect(settings).toContain("支持 TTF、OTF、WOFF、WOFF2 和 TTC 字体");
    expect(settings).toContain("每个文件不超过 96 MiB");
    expect(settings).toContain("[--ps-radius-drawer:18px]");

    const byos = clientSource("features/profile/ByosSyncSheet.tsx");
    expect(byos).toContain('title="跨设备云同步"');
    expect(byos).toContain("一键同步");
    expect(byos).toContain("选择你的个人云盘，在多台设备间同步进度、划线与笔记");
    expect(byos).toContain("PowlShaw 只能访问它在 Google Drive 中创建的文件");
    expect(byos).toContain("min-h-12");
  });

  it("keeps Ex-Libris on four papers with accessible coarse-pointer controls", () => {
    const excerpt = clientSource("reader/ExcerptAndLightbox.tsx");
    const tokens = clientSource("styles/v3-tokens.css");
    const clientStyles = clientSource("styles/v3-client.css");
    const paperTokens = clientSource("lib/v3-tokens.ts");
    const themes = /const EXCERPT_THEMES\b[^=]*=\s*\[([\s\S]*?)\];/u.exec(excerpt)?.[1] ?? "";
    expect(Array.from(themes.matchAll(/key:\s*"([^"]+)"/gu), (match) => match[1])).toEqual([
      "washi",
      "vermilion",
      "inkstone",
      "celadon",
    ]);
    expect(Array.from(themes.matchAll(/label:\s*"([^"]+)"/gu), (match) => match[1])).toEqual([
      "素白",
      "暖纸",
      "墨黑",
      "浅青",
    ]);
    expect(excerpt).toContain('role="group" aria-label="纸色"');
    expect(excerpt).toContain("grid-cols-4");
    expect(excerpt).toContain("min-h-[44px] min-w-[44px]");
    expect(excerpt).toContain("rounded-[5px]!");
    expect(excerpt).toContain("POWLSHAW · EX LIBRIS");
    expect(excerpt).not.toContain("素纸刊页");
    expect(tokens).toContain("--ps-touch-target: 44px");
    expect(tokens).toContain("--ps-radius-control: 5px");
    expect(tokens).toContain("--ps-radius-modal: 6px");
    expect(tokens).toContain("--ps-radius-drawer: 18px");
    expect(tokens).toContain("--ps-radius-switch: 9999px");
    expect(tokens).toContain("color-mix(in oklab");
    expect(paperTokens).toContain('page: "#0b0b0c"');
    expect(clientStyles).toContain("@media (pointer: coarse)");

    for (const relativePath of [
      "features/bookshelf/BookshelfEmptyHero.tsx",
      "features/bookshelf/BookshelfToolbar.tsx",
      "features/coreading/CoReadingView.tsx",
      "features/powlshaw/PowlshawSpaceView.tsx",
      "features/powlshaw/LibraryCatalogView.tsx",
      "features/profile/ProfileDashboardView.tsx",
      "features/profile/SettingsSheets.tsx",
      "features/profile/ByosSyncSheet.tsx",
      "reader/ExcerptAndLightbox.tsx",
    ]) {
      expect(clientSource(relativePath).charCodeAt(0)).not.toBe(0xfeff);
    }
  });
});
