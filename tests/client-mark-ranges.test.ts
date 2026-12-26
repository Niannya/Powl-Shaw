import { describe, expect, it } from "vitest";
import {
  selectionText,
  projectMarks,
  sliceParagraphWithMarks,
  verifiedSpans,
} from "../apps/client/src/reader/mark-ranges";
import { resolveLocation } from "../apps/client/src/reader/readerAnchor";
import type { ReaderChapter, ReaderHighlightMark } from "../apps/client/src/ports/types";

const paragraphs = [
  "灯火一，灯火二，灯火三。",
  "  从前有一家人👩‍👧等在窗边。",
  "𠮷字、e\u0301与🇨🇳。",
].map((text, index) => ({ index, id: String(index), text }));
const lines = new Map(paragraphs.map((p) => [p.index, p]));
const chapter: ReaderChapter = {
  index: 3,
  key: "chapter",
  title: "灯",
  paragraphs,
  html: "",
  wordCount: 32,
};
const part = (paragraphIndex: number, startUtf16: number, endUtf16: number) => ({
  paragraphIndex,
  startUtf16,
  endUtf16,
});
const make = (anchor: NonNullable<ReturnType<typeof selectionText>>): ReaderHighlightMark => ({
  id: "one",
  bookId: "book",
  bookTitle: "空山",
  bookAuthor: "",
  chapterIndex: 3,
  chapterKey: "chapter",
  chapterTitle: "灯",
  note: "一条笔记",
  color: "red",
  style: "fill",
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
  visibility: "private_self",
  anchorState: "attached",
  ...anchor,
});

describe("Selections in canonical paragraph text", () => {
  it("saves the third occurrence and keeps the exact UTF-16 context", () => {
    expect(selectionText(lines, [part(0, 8, 10)])).toEqual({
      ...part(0, 8, 10),
      prefix: "灯火一，灯火二，",
      exact: "灯火",
      suffix: "三。",
    });
    expect(selectionText(lines, [part(0, 8, 8)])).toBeNull();
    expect(selectionText(lines, [part(0, -1, 2)])).toBeNull();
  });
  it("expands a partial selection to whole clusters including combining marks and flags", () => {
    for (const [n, word] of [
      [1, "👩‍👧"],
      [2, "𠮷"],
      [2, "e\u0301"],
      [2, "🇨🇳"],
    ] as const) {
      const start = paragraphs[n]!.text.indexOf(word);
      for (let i = 0; i < word.length; i++)
        expect(selectionText(lines, [part(n, start + i, start + i + 1)])?.exact).toBe(word);
    }
  });
  it("paints every span, retaining a single editable annotation", () => {
    const parts = [part(0, 8, 12), part(1, 0, paragraphs[1]!.text.length), part(2, 0, 1)];
    const mark = make(selectionText(lines, parts)!);
    expect(mark.exact).toBe("灯火三。\n  从前有一家人👩‍👧等在窗边。\n𠮷");
    const painted = projectMarks(chapter, [mark]);
    expect(painted.map((p) => p.exact)).toEqual(mark.exact.split("\n"));
    const last = sliceParagraphWithMarks(paragraphs[2]!.text, [painted[2]!]);
    expect(last[0]!.marks[0]).toBe(mark);
    expect(resolveLocation(mark, [chapter])).toMatchObject({
      kind: "sentence",
      position: { paragraphIndex: 0, startUtf16: 8 },
    });
    const altered = {
      ...chapter,
      paragraphs: paragraphs.map((p) => (p.index === 1 ? { ...p, text: "不同的原文" } : p)),
    };
    expect(projectMarks(altered, [mark])).toEqual([]);
    expect(resolveLocation(mark, [altered]).kind).toBe("chapter");
    expect(verifiedSpans({ ...mark, spans: [parts[0]!, parts[0]!] }, lines)).toBeNull();
  });
  it("applies priority without losing nested hit targets", () => {
    const first = make(selectionText(lines, [part(0, 0, 12)])!);
    const second = {
      ...make(selectionText(lines, [part(0, 4, 6)])!),
      id: "two",
      note: "",
      color: "red" as const,
    };
    const slices = sliceParagraphWithMarks(paragraphs[0]!.text, [second, first]);
    expect(slices.map((s) => s.text)).toEqual(["灯火一，", "灯火", "二，灯火三。"]);
    expect(slices[1]!.marks).toEqual([first, second]);
    expect(slices[0]!.marks).toEqual([first]);
  });
});
