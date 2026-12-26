import { describe, expect, it } from "vitest";
import {
  buildCanonicalParagraph,
  createTextAnchorV3,
  dotsOverlap,
  isGraphemeRange,
  isGraphemeBoundary,
  layoutMarginBubbles,
  mergeHighlightSlices,
  relocateTextAnchorV3,
  snapGraphemeEnd,
  snapGraphemeStart,
  type HighlightMark,
  type MarginAnchor,
  type MarginBubble,
  type MarginViewport,
  type ParagraphToken,
} from "@powlshaw/reader-core";

const leaf = (text: string, nodeId = "a") => ({ type: "text", nodeId, text }) as const;
const paragraph = (text: string) => buildCanonicalParagraph([leaf(text)]);
const loc = { bookId: "book", spineId: "s", paragraphId: "p", contentRevision: 1 };

function oracleIsGraphemeRange(text: string, start: number, end: number): boolean {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    end > text.length
  ) {
    return false;
  }
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
  const boundary = (index: number) =>
    index === text.length || segments.containing(index)?.index === index;
  return boundary(start) && boundary(end);
}

function layoutMarginBubblesBruteForce(
  anchors: readonly MarginAnchor[],
  viewport: MarginViewport,
): MarginBubble[] {
  const half = 22;
  const { width, height, hideSharedBubbles, avoidanceRadius = 12 } = viewport;
  if (hideSharedBubbles || width < 44 || height < 44) return [];
  if (!Number.isFinite(avoidanceRadius) || avoidanceRadius < 0)
    throw new RangeError("Invalid avoidance radius");
  const bubbles: (Omit<MarginBubble, "anchorIds" | "count"> & {
    anchorIds: string[];
    count: number;
  })[] = [];
  const visible = anchors
    .filter(
      (a) =>
        a.visibility === "shared" &&
        a.visible !== false &&
        a.paragraphIndex >= 0 &&
        a.y >= 0 &&
        a.y < height &&
        a.lineEndX >= 0 &&
        a.lineEndX <= width,
    )
    .sort((a, b) => a.y - b.y || a.paragraphIndex - b.paragraphIndex);
  for (const a of visible) {
    const x = Math.max(
      half,
      Math.min(width - half, a.lineEndX + (a.side === "left" ? -half : half)),
    );
    const y = Math.max(half, Math.min(height - half, a.y));
    const nearby = bubbles.filter(
      (b) => Math.abs(b.x - x) < 44 && Math.abs(b.y - y) < 44 + avoidanceRadius,
    );
    const candidates = [y, ...nearby.flatMap((b) => [b.y - 44, b.y + 44])]
      .filter((v) => v >= half && v <= height - half && Math.abs(v - y) <= avoidanceRadius)
      .sort((u, v) => Math.abs(u - y) - Math.abs(v - y));
    const placed = candidates.find((v) => !nearby.some((b) => dotsOverlap(b, { x, y: v })));
    if (placed !== undefined) {
      bubbles.push({ x, y: placed, size: 44, count: 1, anchorIds: [a.id] });
    } else {
      const distance = (b: MarginBubble) => Math.max(Math.abs(b.x - x), Math.abs(b.y - y));
      const target = nearby.reduce((best, b) => (distance(b) < distance(best) ? b : best));
      target.anchorIds.push(a.id);
      target.count++;
    }
  }
  return bubbles;
}

describe("Grapheme boundaries", () => {
  it("keeps combining marks in 山\\u302A海 at every [i, j] pair", () => {
    const text = "山\u302A海";
    expect(isGraphemeRange(text, 0, 1)).toBe(false);
    expect(isGraphemeRange(text, 0, 2)).toBe(true);
    expect(isGraphemeRange(text, 1, 2)).toBe(false);
    expect(isGraphemeRange(text, 2, 3)).toBe(true);

    for (let i = 0; i <= text.length; i++) {
      for (let j = i; j <= text.length; j++) {
        expect(isGraphemeRange(text, i, j)).toBe(oracleIsGraphemeRange(text, i, j));
      }
    }

    const p = paragraph(text);
    expect(() => createTextAnchorV3(p, { ...loc, startUtf16: 0, endUtf16: 1 })).toThrow(RangeError);
    expect(createTextAnchorV3(p, { ...loc, startUtf16: 0, endUtf16: 2 }).exact).toBe("山\u302A");
  });

  it("handles 18+ consecutive 🇨🇳 flags without fixed-window RI parity bugs", () => {
    const flags18 = "🇨🇳".repeat(18);
    expect(flags18.length).toBe(72);
    expect(isGraphemeRange(flags18, 0, 66)).toBe(false);
    expect(isGraphemeRange(flags18, 0, 68)).toBe(true);

    for (let k = 0; k <= flags18.length; k++) {
      expect(isGraphemeRange(flags18, 0, k)).toBe(oracleIsGraphemeRange(flags18, 0, k));
      expect(isGraphemeBoundary(flags18, k)).toBe(oracleIsGraphemeRange(flags18, k, k));
    }

    // Even 100 flags (400 UTF-16 code units) surrounded by safe BMP characters
    const longFlags = "前" + "🇨🇳".repeat(100) + "后";
    expect(isGraphemeRange(longFlags, 1, 1 + 398)).toBe(false);
    expect(isGraphemeRange(longFlags, 1, 1 + 400)).toBe(true);
    expect(isGraphemeBoundary(longFlags, 1 + 394)).toBe(false);
    expect(isGraphemeBoundary(longFlags, 1 + 396)).toBe(true);
  });

  it("matches Intl.Segmenter exhaustively across complex Unicode clusters", () => {
    const samples = [
      "👨‍👩‍👧‍👦",
      "A👨‍👩‍👧‍👦B",
      "👩🏽‍🚀",
      "a\u0301\u0327b",
      "\u1100\u1161\u11A8", // Hangul L+V+T
      "\u0915\u094D\u0937", // Devanagari conjunct क्ष
      "\u0915\u094D\u200D\u0937", // Devanagari conjunct with ZWJ
      "x\r\ny",
      "𠀀𠀁", // CJK Extension B surrogate pairs
      "1\uFE0F\u20E32", // Emoji keycap
      "\u0600a", // Prepend + ASCII
      "\uD800a\uDC00", // Lone surrogates
      "序言：山\u302A海与👨‍👩‍👧‍👦和🇨🇳🇨🇳🇨🇳，a\u0301\r\n终章𠀀。",
    ];

    for (const sample of samples) {
      for (let i = 0; i <= sample.length; i++) {
        expect(isGraphemeBoundary(sample, i)).toBe(oracleIsGraphemeRange(sample, i, i));
        for (let j = i; j <= sample.length; j++) {
          expect(isGraphemeRange(sample, i, j)).toBe(oracleIsGraphemeRange(sample, i, j));
        }
      }
    }
  });

  it("matches Intl.Segmenter on a mixed 10,000-char CJK+ASCII+Emoji string", () => {
    const chunks = [
      "微风拂过素纸，行间留白如晨光。",
      "Hello, world! 2026-12-26 ",
      "山\u302A海",
      "👨‍👩‍👧‍👦",
      "👩🏽‍🚀",
      "🇨🇳".repeat(5),
      "a\u0301\u0327",
      "\r\n",
      "𠀀",
    ];
    let text = "";
    let idx = 0;
    while (text.length < 10_000) {
      text += chunks[idx % chunks.length]!;
      idx++;
    }
    const oracleSegs = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
    const oracleBoundary = (pos: number) =>
      pos === text.length || oracleSegs.containing(pos)?.index === pos;

    for (let pos = 0; pos <= text.length; pos++) {
      expect(isGraphemeBoundary(text, pos)).toBe(oracleBoundary(pos));
    }
  });

  it("aligns createTextAnchorV3 prefix and suffix to true whole-grapheme clusters across ±32 boundaries", () => {
    const clusters = ["👨‍👩‍👧‍👦", "🇨🇳", "山\u302A", "𠀀", "👩🏽‍🚀", "a\u0301\u0327"];

    for (const cluster of clusters) {
      // Case 1: cluster straddles the startUtf16 - 32 prefix boundary
      for (let shift = 1; shift < cluster.length; shift++) {
        const tailLen = 32 - shift;
        const text = "前".repeat(10) + cluster + "中".repeat(tailLen) + "目标" + "后".repeat(40);
        const startUtf16 = 10 + cluster.length + tailLen;
        const endUtf16 = startUtf16 + 2;
        const p = paragraph(text);
        const anchor = createTextAnchorV3(p, { ...loc, startUtf16, endUtf16 });

        expect(() => encodeURIComponent(anchor.prefix)).not.toThrow();
        expect(anchor.prefix.length).toBeLessThanOrEqual(32);
        expect(isGraphemeRange(text, startUtf16 - anchor.prefix.length, startUtf16)).toBe(true);
        // Must not include a partial fragment of `cluster`
        expect(anchor.prefix).toBe("中".repeat(tailLen));

        const relocated = relocateTextAnchorV3(anchor, p, 2);
        expect(relocated.status).toBe("relocated");
        if (relocated.status === "relocated") {
          expect(relocated.anchor.startUtf16).toBe(startUtf16);
          expect(relocated.anchor.endUtf16).toBe(endUtf16);
        }
      }

      // Case 2: cluster straddles the endUtf16 + 32 suffix boundary
      for (let shift = 1; shift < cluster.length; shift++) {
        const headLen = 32 - shift;
        const text = "前".repeat(10) + "目标" + "中".repeat(headLen) + cluster + "后".repeat(10);
        const startUtf16 = 10;
        const endUtf16 = 12;
        const p = paragraph(text);
        const anchor = createTextAnchorV3(p, { ...loc, startUtf16, endUtf16 });

        expect(() => encodeURIComponent(anchor.suffix)).not.toThrow();
        expect(anchor.suffix.length).toBeLessThanOrEqual(32);
        expect(isGraphemeRange(text, endUtf16, endUtf16 + anchor.suffix.length)).toBe(true);
        expect(anchor.suffix).toBe("中".repeat(headLen));

        const relocated = relocateTextAnchorV3(anchor, p, 2);
        expect(relocated.status).toBe("relocated");
        if (relocated.status === "relocated") {
          expect(relocated.anchor.startUtf16).toBe(startUtf16);
          expect(relocated.anchor.endUtf16).toBe(endUtf16);
        }
      }
    }

    // Direct snapGraphemeStart / snapGraphemeEnd sanity checks
    expect(snapGraphemeStart("山\u302A海", 1, 3)).toBe(2);
    expect(snapGraphemeEnd("山\u302A海", 1, 0)).toBe(0);
    expect(snapGraphemeStart("🇨🇳🇨🇳", 2, 8)).toBe(4);
    expect(snapGraphemeEnd("🇨🇳🇨🇳", 2, 0)).toBe(0);
  });

  it("relocateTextAnchorV3 skips mid-grapheme substring matches like 山 inside 山\\u302A", () => {
    const anchor = createTextAnchorV3(paragraph("远山如画"), {
      ...loc,
      startUtf16: 1,
      endUtf16: 2,
    });
    // First occurrence "山\u302A" is NOT a whole-grapheme match for "山"; second "山" IS!
    const relocated = relocateTextAnchorV3(anchor, paragraph("山\u302A海，远山如画"), 2);
    expect(relocated.status).toBe("relocated");
    if (relocated.status === "relocated") {
      expect(relocated.anchor.startUtf16).toBe(5);
      expect(relocated.anchor.endUtf16).toBe(6);
    }
  });

  it("toDomSegments binary search produces exact segments across 2,000 runs", () => {
    const tokens: ParagraphToken[] = Array.from({ length: 2000 }, (_, i) =>
      leaf(`字${String(i).padStart(4, "0")}`, `n${i}`),
    );
    const p = buildCanonicalParagraph(tokens);
    // Each run is 5 UTF-16 code units ("字0000")
    expect(p.toDomSegments({ startUtf16: 0, endUtf16: 5 })).toEqual([
      { nodeId: "n0", startUtf16: 0, endUtf16: 5 },
    ]);
    expect(p.toDomSegments({ startUtf16: 9993, endUtf16: 10000 })).toEqual([
      { nodeId: "n1998", startUtf16: 3, endUtf16: 5 },
      { nodeId: "n1999", startUtf16: 0, endUtf16: 5 },
    ]);
    expect(p.toDomSegments({ startUtf16: 5002, endUtf16: 5013 })).toEqual([
      { nodeId: "n1000", startUtf16: 2, endUtf16: 5 },
      { nodeId: "n1001", startUtf16: 0, endUtf16: 5 },
      { nodeId: "n1002", startUtf16: 0, endUtf16: 3 },
    ]);

    for (let i = 0; i < 2000; i++) {
      const start = i * 5 + 1;
      const segs = p.toDomSegments({ startUtf16: start, endUtf16: start + 3 });
      expect(segs).toHaveLength(1);
    }
  });
});

describe("layoutMarginBubbles sliding-window exactness & performance", () => {
  function seededRandom(seed: number) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s / 0x100000000;
    };
  }

  it("matches brute-force across 1,000-anchor random & adversarial datasets with varying avoidanceRadius", () => {
    const radii = [0, 12, 24, 44, 80];
    for (const avoidanceRadius of radii) {
      const rand = seededRandom(1337 + avoidanceRadius);
      const viewport: MarginViewport = { width: 390, height: 12000, avoidanceRadius };
      const anchors: MarginAnchor[] = Array.from({ length: 1000 }, (_, i) => ({
        id: `a-${i}`,
        paragraphIndex: i % 300,
        lineEndX: rand() < 0.25 ? 24 + Math.floor(rand() * 40) : 320 + Math.floor(rand() * 50),
        y: Math.floor(rand() * 11980),
        side: rand() < 0.25 ? "left" : "right",
        visibility: rand() < 0.9 ? "shared" : "private_self",
        visible: rand() < 0.95,
      }));
      const actual = layoutMarginBubbles(anchors, viewport);
      const expected = layoutMarginBubblesBruteForce(anchors, viewport);
      expect(actual).toEqual(expected);
    }

    // Adversarial out-of-order nudging: bubble 0 nudges down (+R), bubble 1 nudges up (-R)
    const adversarialViewport: MarginViewport = { width: 360, height: 2000, avoidanceRadius: 30 };
    const adversarial: MarginAnchor[] = [
      { id: "blocker", paragraphIndex: 0, lineEndX: 308, y: 100, visibility: "shared" },
      { id: "nudge-down", paragraphIndex: 1, lineEndX: 308, y: 120, visibility: "shared" },
      {
        id: "left-side",
        paragraphIndex: 2,
        lineEndX: 40,
        y: 125,
        side: "left",
        visibility: "shared",
      },
      { id: "after-gap", paragraphIndex: 3, lineEndX: 308, y: 185, visibility: "shared" },
      { id: "near-down", paragraphIndex: 4, lineEndX: 308, y: 190, visibility: "shared" },
      { id: "far-below", paragraphIndex: 5, lineEndX: 308, y: 260, visibility: "shared" },
    ];
    expect(layoutMarginBubbles(adversarial, adversarialViewport)).toEqual(
      layoutMarginBubblesBruteForce(adversarial, adversarialViewport),
    );
  });

  it("handles 2,000 anchors in a tall viewport", () => {
    const viewport: MarginViewport = { width: 390, height: 40000, avoidanceRadius: 12 };
    const anchors: MarginAnchor[] = Array.from({ length: 2000 }, (_, i) => ({
      id: `perf-${i}`,
      paragraphIndex: i,
      lineEndX: 330,
      y: i * 18,
      visibility: "shared",
    }));
    const bubbles = layoutMarginBubbles(anchors, viewport);
    expect(bubbles.reduce((sum, b) => sum + b.count, 0)).toBe(2000);
  });
});

describe("highlight-sweepline edge cases", () => {
  it("handles empty input and preserves lazy markIds ordering", () => {
    expect(mergeHighlightSlices([])).toEqual([]);
    const marks: HighlightMark[] = [
      {
        id: "a",
        startUtf16: 0,
        endUtf16: 10,
        color: "red",
        style: "fill",
        hasNote: false,
        createdAt: 1,
      },
      {
        id: "b",
        startUtf16: 2,
        endUtf16: 8,
        color: "green",
        style: "line",
        hasNote: true,
        createdAt: 2,
      },
    ];
    const slices = mergeHighlightSlices(marks);
    expect(slices).toHaveLength(3);
    expect(slices[1]?.primaryColor).toBe("green");
    expect(slices[1]?.markIds).toEqual(["b", "a"]);
  });
});
