import { describe, expect, it } from "vitest";
import {
  buildCanonicalParagraph,
  createTextAnchorV3,
  relocateTextAnchorV3,
  mergeHighlightSlices,
  layoutMarginBubbles,
  solveSelectionDockPosition,
  dotsOverlap,
  utf16ToCodePoint,
  type ParagraphToken,
  type HighlightMark,
  type MarginAnchor,
  type SelectionDockInput,
} from "@powlshaw/reader-core";

const leaf = (text: string, nodeId = "a") => ({ type: "text", nodeId, text }) as const;
const paragraph = (text: string) => buildCanonicalParagraph([leaf(text)]);
const location = { bookId: "book", spineId: "s", paragraphId: "p", contentRevision: 1 };

describe("canonical UTF-16 text", () => {
  it("round trips local offsets across notes, ruby and decoration without normalizing whitespace", () => {
    const tokens: ParagraphToken[] = [
      leaf(" 甲🌙"),
      { type: "element", tag: "a", role: "noteref", children: [leaf("1", "note")] },
      {
        type: "element",
        tag: "ruby",
        children: [
          leaf("乙", "b"),
          { type: "element", tag: "rp", children: [leaf("(")] },
          { type: "element", tag: "rt", children: [leaf("yi")] },
        ],
      },
      { type: "element", tag: "aside", role: "footnote", children: [leaf("注释")] },
      { type: "element", tag: "span", role: "decoration", children: [leaf("☆")] },
      leaf("丙。", "c"),
    ];
    const p = buildCanonicalParagraph(tokens);
    expect(p.canonicalText).toBe(" 甲🌙乙丙。");
    expect(p.runs.map((r) => [r.startUtf16, r.endUtf16])).toEqual([
      [0, 4],
      [4, 5],
      [5, 7],
    ]);
    expect(p.toCanonicalOffset("a", 3)).toBeNull();
    expect(p.toCanonicalOffset("note", 0)).toBeNull();
    expect(p.toCanonicalOffset("b", 0)).toBe(4);
    expect(p.toCanonicalOffset("c", 1)).toBe(6);
    expect(utf16ToCodePoint(p.canonicalText, 4)).toBe(3);
    const anchor = createTextAnchorV3(p, { ...location, startUtf16: 2, endUtf16: 6 });
    expect(anchor).toMatchObject({ ...location, exact: "🌙乙丙", prefix: " 甲", suffix: "。" });
    expect(p.toDomSegments(anchor)).toEqual([
      { nodeId: "a", startUtf16: 2, endUtf16: 4 },
      { nodeId: "b", startUtf16: 0, endUtf16: 1 },
      { nodeId: "c", startUtf16: 0, endUtf16: 1 },
    ]);
    expect(() => createTextAnchorV3(p, { ...location, startUtf16: 3, endUtf16: 6 })).toThrow(
      RangeError,
    );
    expect(() => paragraph("a\u0301").toDomSegments({ startUtf16: 0, endUtf16: 1 })).toThrow(
      RangeError,
    );
  });
  it("uses both contexts and refuses ties even at the original offsets", () => {
    const anchor = createTextAnchorV3(paragraph("风起时"), {
      ...location,
      startUtf16: 1,
      endUtf16: 2,
    });
    expect(relocateTextAnchorV3(anchor, paragraph("风起云涌，风起时"), 2)).toMatchObject({
      status: "relocated",
      anchor: { startUtf16: 6, endUtf16: 7, contentRevision: 2 },
    });
    for (const text of ["风起时，风起时", "风起云涌，再起时", "已删除"])
      expect(relocateTextAnchorV3(anchor, paragraph(text)).status).toBe("needs_relocation");
    const overlap = createTextAnchorV3(paragraph("aa"), {
      ...location,
      startUtf16: 0,
      endUtf16: 2,
    });
    expect(relocateTextAnchorV3(overlap, paragraph("aaa")).status).toBe("needs_relocation");
  });
});

function mark(id: number, startUtf16: number, endUtf16: number): HighlightMark {
  return {
    id: String(id),
    startUtf16,
    endUtf16,
    color: "c" + id,
    style: "s" + id,
    hasNote: id === 2,
    createdAt: id,
  };
}
describe("highlight sweep", () => {
  it("keeps all five hits and resolves shared endpoints with stable priority", () => {
    const input = [
      mark(1, 0, 8),
      mark(2, 1, 7),
      mark(3, 2, 6),
      mark(4, 3, 5),
      mark(5, 3, 5),
      mark(6, 5, 8),
    ];
    const slices = mergeHighlightSlices(input);
    expect(slices.map((s) => [s.startUtf16, s.endUtf16, ...s.markIds])).toEqual([
      [0, 1, "1"],
      [1, 2, "2", "1"],
      [2, 3, "2", "3", "1"],
      [3, 5, "2", "5", "4", "3", "1"],
      [5, 6, "2", "6", "3", "1"],
      [6, 7, "2", "6", "1"],
      [7, 8, "6", "1"],
    ]);
    expect(slices[3]).toMatchObject({ primaryColor: "c2", primaryStyle: "s2" });
    expect(mergeHighlightSlices(input.reverse())).toEqual(slices);
  });
  it("sweeps 500 nested ranges with immutable historical hit lists", () => {
    const marks = Array.from({ length: 500 }, (_, i) => mark(i, i, 1000 - i));
    const slices = mergeHighlightSlices(marks);
    expect(slices).toHaveLength(999);
    expect(slices[499]?.markIds).toHaveLength(500);
    expect(slices.reduce((n, s) => n + s.markIds.length, 0)).toBe(250000);
  }, 2000);
});

describe("margin bubbles", () => {
  const viewport = { width: 360, height: 640 };
  const item = (y: number, id: string): MarginAnchor => ({
    id,
    paragraphIndex: 1,
    lineEndX: 308,
    y,
    visibility: "shared",
  });
  it("nudges before merging and excludes all invisible and private records", () => {
    const anchors: MarginAnchor[] = [
      item(50, "a"),
      item(86, "b"),
      item(87, "c"),
      { ...item(87, "d"), visibility: "private_self" },
      { ...item(87, "e"), paragraphIndex: -1 },
      { ...item(87, "f"), visible: false },
      item(640, "g"),
      { ...item(87, "h"), lineEndX: 50, side: "left" },
    ];
    const bubbles = layoutMarginBubbles(anchors, viewport);
    expect(bubbles).toEqual([
      { x: 330, y: 50, size: 44, count: 1, anchorIds: ["a"] },
      { x: 330, y: 94, size: 44, count: 2, anchorIds: ["b", "c"] },
      { x: 28, y: 87, size: 44, count: 1, anchorIds: ["h"] },
    ]);
    expect(layoutMarginBubbles(anchors, { ...viewport, hideSharedBubbles: true })).toEqual([]);
  });
  it("has disjoint Chebyshev touch areas even at viewport edges", () => {
    const bubbles = layoutMarginBubbles(
      Array.from({ length: 140 }, (_, i) => item(i * 4, String(i))),
      viewport,
    );
    expect(bubbles.reduce((n, b) => n + b.count, 0)).toBe(140);
    bubbles.forEach((b, i) => {
      expect(b.y).toBeGreaterThanOrEqual(22);
      expect(bubbles.slice(i + 1).some((other) => dotsOverlap(b, other))).toBe(false);
    });
  });
});

describe("SelectionDock", () => {
  function input(y: number): SelectionDockInput {
    const focusRect = { x: 350, y, width: 8, height: 20 };
    return {
      rects: [{ x: 0, y: 0, width: 0, height: 0 }, focusRect],
      focusRect,
      viewport: { width: 360, height: 720 },
      insets: { top: 24, bottom: 20 },
      width: 300,
      height: 84,
    };
  }
  it("fits the 10px gap, horizontal gutters and safe areas including IME", () => {
    expect(solveSelectionDockPosition(input(200))).toEqual({
      placement: "top",
      x: 48,
      y: 106,
      arrowOffsetX: 286,
    });
    expect(solveSelectionDockPosition(input(40))).toMatchObject({ placement: "bottom", y: 70 });
    expect(
      solveSelectionDockPosition({
        ...input(320),
        insets: { top: 24, bottom: 20, imeBottom: 360 },
        previousPlacement: "bottom",
      }).placement,
    ).toBe("top");
    expect(
      solveSelectionDockPosition({
        ...input(200),
        handleRects: [{ x: 230, y: 176, width: 30, height: 20 }],
      }).placement,
    ).toBe("bottom");
    expect(
      solveSelectionDockPosition({
        ...input(200),
        rects: [{ x: 20, y: 180, width: 310, height: 20 }],
      }).y,
    ).toBe(86);
  });
  it("keeps the last side through tiny focus jitter but flips for real collisions", () => {
    for (const y of [117, 118, 119])
      expect(
        solveSelectionDockPosition({ ...input(y), previousPlacement: "bottom" }).placement,
      ).toBe("bottom");
    expect(solveSelectionDockPosition({ ...input(117), previousPlacement: "top" }).placement).toBe(
      "top",
    );
    expect(solveSelectionDockPosition({ ...input(80), previousPlacement: "top" }).placement).toBe(
      "bottom",
    );
  });
});
