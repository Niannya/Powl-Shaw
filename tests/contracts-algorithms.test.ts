import { describe, expect, it } from "vitest";
import {
  canRenderVerticalShortReview,
  CHAPTER_NOTE_PARAGRAPH_INDEX,
  computeRoundTopQuartileWordThreshold,
  computeSaddleStitchSheets,
  countNetWords,
  decodeEmptyRoomHash,
  EMPTY_ROOM_MAX_HASH_LENGTH,
  encodeEmptyRoomHash,
  exportEmptyRoomToJsonCanvas,
  extractReviewExcerpt,
  isChapterNoteAnchor,
  isLongReviewWordCount,
  layoutVerticalCjkText,
  rebindTextAnchor,
  resolveVerticalCjkGlyph,
  serializeEmptyRoomJsonCanvas,
  shuffle,
  type EmptyRoomState,
} from "@powlshaw/contracts";

describe("countNetWords (05 R4)", () => {
  it("counts each CJK ideograph and each continuous ASCII alphanumeric word", () => {
    expect(countNetWords("破曉 𠀀，abc123 A 42! / B9")).toBe(7);
  });

  it("counts inline text but ignores markup, Ruby readings, notes, and nested folds", () => {
    expect(
      countNetWords(
        '<p title="not counted">破<em>曉</em><ruby>漢<rt>kan</rt></ruby> XP42</p>' +
          "<sidenote>排除此註 <fold>內嵌摺疊</fold></sidenote>" +
          "<fold><p>排除這段 afterword 123</p></fold><p>終</p>",
      ),
    ).toBe(5);
  });

  it("applies the same exclusions when traversing an editor AST", () => {
    expect(
      countNetWords({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "開場 A1" }] },
          { type: "sidenote", content: [{ type: "text", text: "不計 C4" }] },
          { type: "fold", content: [{ type: "text", text: "不計 D5" }] },
          { type: "paragraph", content: [{ type: "text", text: "終" }] },
        ],
      }),
    ).toBe(4);
  });

  it.each(["", " \n\t，…—！", "<p></p><rt>不計 42</rt>"])(
    "returns zero for text with no counted content: %j",
    (text) => expect(countNetWords(text)).toBe(0),
  );
});

describe("rebindTextAnchor (07 R1)", () => {
  const exact = "春天的第一束晨光";

  it("trusts intact coordinates and measures offsets after removing decorations", () => {
    const paragraph =
      "<ruby>曉<rt>xiǎo</rt></ruby><sup>1</sup><span hidden>隱</span>" +
      '<span aria-hidden="true">隱</span><span style="display: none">隱</span>  \t' +
      exact;
    expect(
      rebindTextAnchor([paragraph, exact], {
        paragraphIndex: 0,
        start: 2,
        end: 2 + exact.length,
        exact,
      }),
    ).toMatchObject({ status: "exact", paragraphIndex: 0, start: 2, end: 2 + exact.length });
  });

  it("uses neighboring quote context after paragraphs move", () => {
    const prefix = "正確前文";
    const suffix = "正確後文";
    expect(
      rebindTextAnchor(["此段已經改過", "別處前文" + exact + "別處後文", prefix + exact + suffix], {
        paragraphIndex: 0,
        start: 0,
        end: exact.length,
        exact,
        prefix,
        suffix,
      }),
    ).toMatchObject({
      status: "context",
      paragraphIndex: 2,
      start: prefix.length,
      end: prefix.length + exact.length,
    });
  });

  it("does not attach a short repeated quote at tied contextual scores", () => {
    expect(
      rebindTextAnchor(["前言書後記", "別處", "前言書後記"], {
        paragraphIndex: 1,
        start: 2,
        end: 3,
        exact: "書",
        prefix: "前言",
        suffix: "後記",
      }),
    ).toMatchObject({ status: "ambiguous_orphaned" });
  });

  it("accepts one changed character exactly five paragraphs away and rejects six away", () => {
    const changed = "春天的第二束晨光";
    expect(
      rebindTextAnchor(["空", "空", "空", "空", "空", changed], {
        paragraphIndex: 0,
        start: 0,
        end: exact.length,
        exact,
      }),
    ).toMatchObject({ status: "fuzzy", paragraphIndex: 5, start: 0, end: changed.length });
    expect(
      rebindTextAnchor(["空", "空", "空", "空", "空", "空", changed], {
        paragraphIndex: 0,
        start: 0,
        end: exact.length,
        exact,
      }),
    ).toMatchObject({ status: "orphaned" });
  });

  it("short-circuits co-reading Chapter Notes (paragraphIndex = -1) without fuzzy matching or orphaning (D75)", () => {
    const chapterNoteAnchor = {
      paragraphIndex: CHAPTER_NOTE_PARAGRAPH_INDEX,
      start: 0,
      end: 0,
      exact: "",
    };
    expect(isChapterNoteAnchor(chapterNoteAnchor)).toBe(true);
    expect(rebindTextAnchor(["第一章正文"], chapterNoteAnchor, "bubble")).toEqual({
      status: "chapter_note",
    });
    // Missing chapter paragraphs still orphan cleanly rather than binding to nothing.
    expect(rebindTextAnchor(null, chapterNoteAnchor, "bubble")).toEqual({ status: "orphaned" });
    // Review citation mode does not treat -1 as a chapter note.
    expect(rebindTextAnchor(["评语正文"], chapterNoteAnchor, "review")).toEqual({
      status: "snapshot",
      exact: "",
    });
  });
});

describe("V6 review metrics & silk excerpt extraction (06 §3.1, 06 §4 R1)", () => {
  it("flags reviews >= 240 words or in top 25% of a round (>= 4 reviews)", () => {
    expect(isLongReviewWordCount(240)).toBe(true);
    expect(isLongReviewWordCount(239)).toBe(false);
    expect(isLongReviewWordCount(0)).toBe(false);

    // Tiny round (< 4 reviews) does not promote short notes solely via quartile.
    expect(computeRoundTopQuartileWordThreshold([30, 40, 50])).toBeNull();
    expect(isLongReviewWordCount(50, [30, 40, 50])).toBe(false);

    // 8-review round: top 25% is top 2 => threshold 180.
    const round = [40, 75, 90, 110, 130, 150, 180, 210];
    expect(computeRoundTopQuartileWordThreshold(round)).toBe(180);
    expect(isLongReviewWordCount(180, round)).toBe(true);
    expect(isLongReviewWordCount(150, round)).toBe(false);
  });

  it("extracts 60–85 char excerpts at nearest sentence punctuation or falls back to 75 + ……", () => {
    const shortText = "这是一段少于八十五字的评语。";
    expect(extractReviewExcerpt(shortText)).toBe(shortText);

    const withPeriodInWindow = `${"甲".repeat(65)}。${"乙".repeat(40)}`;
    expect(extractReviewExcerpt(withPeriodInWindow)).toBe(`${"甲".repeat(65)}。`);

    const withQuoteClose = `${"甲".repeat(62)}。」${"乙".repeat(40)}`;
    expect(extractReviewExcerpt(withQuoteClose)).toBe(`${"甲".repeat(62)}。」`);

    const withSimplifiedQuote = `${"甲".repeat(62)}。”${"乙".repeat(40)}`;
    expect(extractReviewExcerpt(withSimplifiedQuote)).toBe(`${"甲".repeat(62)}。”`);

    const withDoubleEllipsis = `${"甲".repeat(65)}……${"乙".repeat(40)}`;
    expect(extractReviewExcerpt(withDoubleEllipsis)).toBe(`${"甲".repeat(65)}……`);

    const noSentenceEnd = "丙".repeat(120);
    expect(extractReviewExcerpt(noSentenceEnd)).toBe(`${"丙".repeat(75)}……`);
  });

  it("identifies <= 36 char short reviews eligible for optional vertical layout", () => {
    expect(canRenderVerticalShortReview("")).toBe(false);
    expect(canRenderVerticalShortReview("字".repeat(36))).toBe(true);
    expect(canRenderVerticalShortReview("字".repeat(37))).toBe(false);
  });
});

describe("V6 Empty Room #room= reference-only codec (09 §3 R1, D74)", () => {
  const sampleState: EmptyRoomState = {
    v: 1,
    showGrid: true,
    blocks: [
      {
        id: "b1",
        kind: "quote_ref",
        workSlug: "winter-bell",
        paragraphIndex: 2,
        offsetStart: 4,
        offsetEnd: 28,
        x: 120,
        y: 180,
        material: "sheet",
        scale: "body",
        ink: "primary",
        orientation: "horizontal",
        rotation: -2,
        pinned: true,
      },
      {
        id: "b3",
        kind: "user_note",
        text: "风从纸边吹过",
        x: 420,
        y: 520,
        material: "frame",
        scale: "pull",
        ink: "primary",
        orientation: "vertical",
        rotation: 4,
        pinned: false,
      },
    ],
    links: [["b1", "b3"]],
  };

  it("round-trips valid Empty Room states within the 2000-character hash limit", () => {
    const encoded = encodeEmptyRoomHash(sampleState);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    expect(encoded.hash.startsWith("#room=")).toBe(true);
    expect(encoded.hash.length).toBeLessThanOrEqual(EMPTY_ROOM_MAX_HASH_LENGTH);

    const decoded = decodeEmptyRoomHash(encoded.hash);
    expect(decoded).toEqual({ ok: true, state: sampleState });
  });

  it("preserves Chinese work slugs in shared rooms and Canvas exports", () => {
    const state: EmptyRoomState = {
      ...sampleState,
      blocks: sampleState.blocks.map((block) =>
        block.kind === "quote_ref" ? { ...block, workSlug: "海上的小船-7e75f187" } : block,
      ),
    };
    const encoded = encodeEmptyRoomHash(state);
    expect(encoded.ok).toBe(true);
    if (encoded.ok) expect(decodeEmptyRoomHash(encoded.hash)).toEqual({ ok: true, state });
    expect(serializeEmptyRoomJsonCanvas(state)).not.toBeNull();
  });

  it("rejects ULID work slugs, control characters, dangling links, and oversized hashes", () => {
    const withUlid: EmptyRoomState = {
      ...sampleState,
      blocks: [
        {
          ...sampleState.blocks[0]!,
          kind: "quote_ref",
          workSlug: "01arz3ndektsv4rrffq69g5fav",
          paragraphIndex: 0,
          offsetStart: 0,
          offsetEnd: 10,
        },
      ],
      links: [],
    };
    expect(encodeEmptyRoomHash(withUlid)).toEqual({ ok: false, reason: "invalid_state" });

    const withDanglingLink: EmptyRoomState = {
      ...sampleState,
      links: [["b1", "nonexistent"]],
    };
    expect(encodeEmptyRoomHash(withDanglingLink)).toEqual({ ok: false, reason: "invalid_state" });

    // Rejects prototype-reserved block ids, retired etching_ref blocks, Bidi override controls, and unprefixed >1994 payloads.
    const withProtoId: EmptyRoomState = {
      ...sampleState,
      blocks: [{ ...sampleState.blocks[1]!, id: "__proto__" }],
      links: [],
    };
    expect(encodeEmptyRoomHash(withProtoId)).toEqual({ ok: false, reason: "invalid_state" });

    const withRetiredEtching = {
      v: 1,
      showGrid: false,
      blocks: [
        {
          id: "b2",
          kind: "etching_ref",
          etchingId: "owl",
          x: 680,
          y: 140,
          material: "bare",
          scale: "note",
          ink: "muted",
          orientation: "horizontal",
          rotation: 0,
          pinned: false,
        },
      ],
      links: [],
    } as unknown as EmptyRoomState;
    expect(encodeEmptyRoomHash(withRetiredEtching)).toEqual({ ok: false, reason: "invalid_state" });
    const retiredHash = `#room=${Buffer.from(JSON.stringify(withRetiredEtching), "utf8").toString("base64url")}`;
    expect(decodeEmptyRoomHash(retiredHash)).toEqual({ ok: false, reason: "invalid_state" });

    const withBidiNote: EmptyRoomState = {
      ...sampleState,
      blocks: [{ ...sampleState.blocks[1]!, kind: "user_note", text: "正常\u202E反转" }],
      links: [],
    };
    expect(encodeEmptyRoomHash(withBidiNote)).toEqual({ ok: false, reason: "invalid_state" });

    // Normalizes Windows CRLF in user_note cleanly and preserves sourceKind/chapterSlug on quote_ref.
    const withCrlfAndChapter: EmptyRoomState = {
      v: 1,
      showGrid: false,
      blocks: [
        {
          ...sampleState.blocks[0]!,
          kind: "quote_ref",
          sourceKind: "review_quote",
          chapterSlug: "chapter-1",
          refId: "rev-01",
          workSlug: "winter-bell",
          paragraphIndex: 1,
          offsetStart: 0,
          offsetEnd: 12,
        },
        {
          ...sampleState.blocks[1]!,
          kind: "user_note",
          text: "第一行\r\n第二行",
        },
      ],
      links: [],
    };
    const encodedCrlf = encodeEmptyRoomHash(withCrlfAndChapter);
    expect(encodedCrlf.ok).toBe(true);
    if (encodedCrlf.ok) {
      const decodedCrlf = decodeEmptyRoomHash(encodedCrlf.hash);
      expect(decodedCrlf.ok).toBe(true);
      if (decodedCrlf.ok) {
        expect(decodedCrlf.state.blocks[1]).toMatchObject({
          kind: "user_note",
          text: "第一行\n第二行",
        });
        expect(decodedCrlf.state.blocks[0]).toMatchObject({
          sourceKind: "review_quote",
          chapterSlug: "chapter-1",
        });
      }
    }

    expect(decodeEmptyRoomHash("A".repeat(EMPTY_ROOM_MAX_HASH_LENGTH - 5))).toEqual({
      ok: false,
      reason: "hash_too_long",
    });

    const oversized: EmptyRoomState = {
      v: 1,
      showGrid: false,
      blocks: Array.from({ length: 16 }, (_, idx) => ({
        id: `n${idx}`,
        kind: "user_note" as const,
        text: "长".repeat(120),
        x: idx * 40,
        y: idx * 30,
        material: "sheet" as const,
        scale: "body" as const,
        ink: "primary" as const,
        orientation: "horizontal" as const,
        rotation: 0,
        pinned: false,
      })),
      links: [],
    };
    expect(encodeEmptyRoomHash(oversized).ok).toBe(false);
    expect(decodeEmptyRoomHash(`#room=${"A".repeat(EMPTY_ROOM_MAX_HASH_LENGTH + 1)}`)).toEqual({
      ok: false,
      reason: "hash_too_long",
    });
    expect(decodeEmptyRoomHash("#room=!!!not-base64url!!!")).toEqual({
      ok: false,
      reason: "malformed_encoding",
    });
  });

  it("exports validated Empty Room state to standard JSON Canvas v1.0 (.canvas) with zero attribution leakage (D75)", () => {
    const exported = exportEmptyRoomToJsonCanvas(sampleState, {
      resolvedQuotesByBlockId: { b1: "雪落在旧站台的钟面上。" },
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    expect(exported.document.nodes).toHaveLength(2);
    expect(exported.document.nodes[0]).toMatchObject({
      id: "b1",
      type: "text",
      text: "雪落在旧站台的钟面上。",
      color: "1",
    });
    expect(exported.document.nodes[1]).toMatchObject({
      id: "b3",
      type: "text",
      text: "风从纸边吹过",
    });
    expect(exported.document.edges).toEqual([
      { id: "silk-1", fromNode: "b1", toNode: "b3", color: "1" },
    ]);

    const serialized = serializeEmptyRoomJsonCanvas(sampleState, {
      resolvedQuotesByBlockId: { b1: "雪落在旧站台的钟面上。" },
    });
    expect(serialized).not.toBeNull();
    expect(serialized).not.toContain("winter-bell");
    expect(JSON.parse(serialized!)).toEqual(
      exportEmptyRoomToJsonCanvas(sampleState, {
        resolvedQuotesByBlockId: { b1: "雪落在旧站台的钟面上。" },
      }).ok
        ? (
            exportEmptyRoomToJsonCanvas(sampleState, {
              resolvedQuotesByBlockId: { b1: "雪落在旧站台的钟面上。" },
            }) as { ok: true; document: unknown }
          ).document
        : null,
    );

    const invalid = { ...sampleState, links: [["b1", "missing"] as [string, string]] };
    expect(exportEmptyRoomToJsonCanvas(invalid)).toEqual({ ok: false, reason: "invalid_state" });
    expect(serializeEmptyRoomJsonCanvas(invalid)).toBeNull();
  });
});

describe("V6 Canvas 2D vertical CJK glyph layout engine (09 §3 R1, D75)", () => {
  it("maps CJK brackets/quotes to vertical forms, rotates dashes/ellipses 90deg, and nudges full-width stops", () => {
    expect(resolveVerticalCjkGlyph("「")).toMatchObject({ displayChar: "﹁", rotateDeg: 0 });
    expect(resolveVerticalCjkGlyph("」")).toMatchObject({ displayChar: "﹂", rotateDeg: 0 });
    expect(resolveVerticalCjkGlyph("《")).toMatchObject({ displayChar: "︽", rotateDeg: 0 });
    expect(resolveVerticalCjkGlyph("》")).toMatchObject({ displayChar: "︾", rotateDeg: 0 });
    expect(resolveVerticalCjkGlyph("（")).toMatchObject({ displayChar: "︵", rotateDeg: 0 });
    expect(resolveVerticalCjkGlyph("）")).toMatchObject({ displayChar: "︶", rotateDeg: 0 });
    expect(resolveVerticalCjkGlyph("—")).toMatchObject({ displayChar: "—", rotateDeg: 90 });
    expect(resolveVerticalCjkGlyph("…")).toMatchObject({ displayChar: "…", rotateDeg: 90 });
    expect(resolveVerticalCjkGlyph("。")).toMatchObject({
      displayChar: "。",
      rotateDeg: 0,
      offsetXRatio: 0.55,
      offsetYRatio: -0.52,
    });
    expect(resolveVerticalCjkGlyph("晓")).toMatchObject({
      displayChar: "晓",
      rotateDeg: 0,
      offsetXRatio: 0,
      offsetYRatio: 0,
    });
  });

  it("places vertical columns right-to-left, handles explicit newlines, soft wraps, and surrogate pairs", () => {
    const result = layoutVerticalCjkText("「破晓」\n𠀀——。", {
      fontSize: 20,
      maxCharsPerColumn: 3,
    });
    // Line 1 ("「破晓」", 4 chars) wraps into 2 columns (3 + 1); Line 2 ("𠀀——。", 4 chars) wraps into 2 columns (3 + 1).
    expect(result.columnCount).toBe(4);
    expect(result.maxRows).toBe(3);
    expect(result.glyphs).toHaveLength(8);

    // Column 0 is rightmost; column 3 is leftmost.
    const col0 = result.glyphs.find((g) => g.column === 0 && g.row === 0)!;
    const col3 = result.glyphs.find((g) => g.column === 3 && g.row === 0)!;
    expect(col0.displayChar).toBe("﹁");
    expect(col0.x).toBeGreaterThan(col3.x);

    // Surrogate-pair ideograph stays intact as one glyph and em-dash rotates 90°.
    const col2Row0 = result.glyphs.find((g) => g.column === 2 && g.row === 0)!;
    const col2Row1 = result.glyphs.find((g) => g.column === 2 && g.row === 1)!;
    expect(col2Row0.displayChar).toBe("𠀀");
    expect(col2Row1.rotateDeg).toBe(90);

    // Final full-width period shifts upper-right in px.
    expect(col3.displayChar).toBe("。");
    expect(col3.offsetX).toBeCloseTo(11, 5);
    expect(col3.offsetY).toBeCloseTo(-10.4, 5);

    expect(layoutVerticalCjkText("", { fontSize: 18 })).toEqual({
      glyphs: [],
      columnCount: 0,
      maxRows: 0,
      width: 0,
      height: 0,
    });
    expect(() => layoutVerticalCjkText("字", { fontSize: 0 })).toThrow(RangeError);
    expect(() => layoutVerticalCjkText("字", { fontSize: 18, maxCharsPerColumn: 0 })).toThrow(
      RangeError,
    );
  });
});

describe("computeSaddleStitchSheets (09 R2)", () => {
  it("produces page pairs in the specified alternating front/back order", () => {
    expect(computeSaddleStitchSheets(8)).toEqual([
      [8, 1],
      [2, 7],
      [6, 3],
      [4, 5],
    ]);
    expect(computeSaddleStitchSheets(0)).toEqual([]);
  });

  it.each([-1, 1.25, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid page count %s",
    (count) => expect(() => computeSaddleStitchSheets(count)).toThrow(),
  );
});

describe("deterministic shuffle (09 R1)", () => {
  const items = Object.freeze(["甲", "乙", "丙", "丁", "戊", "己"]);

  it("replays the same shuffle and preserves all items including duplicates", () => {
    const original = [...items, items[0]];
    const input = Object.freeze([...original]);
    const ordered = shuffle(input, "本轮抽签");
    expect(ordered).toEqual(shuffle(input, "本轮抽签"));
    expect([...ordered].sort()).toEqual([...original].sort());
    expect(input).toEqual(original);
    expect(shuffle([], 0)).toEqual([]);
    expect(shuffle(["甲"], 0)).toEqual(["甲"]);
  });
});
