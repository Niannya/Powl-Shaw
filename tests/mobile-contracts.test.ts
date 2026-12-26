import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { describe, expect, it, expectTypeOf } from "vitest";
import {
  createTextLocator,
  utf16ToCodePoint,
  codePointToUtf16,
  isGraphemeRange,
  WANDER_TEXT_FORMAT,
  WANDER_TEXT_VERSION,
  plainText,
  extractQuoteParagraphs,
  resolveWanderQuote,
  fnv1a32Utf8,
  paperIndex,
  solveExtraDim,
  changeTheme,
  deriveEffectiveTheme,
  layoutComicPages,
  spreadHeight,
  clusterAnnotationDots,
  dotsOverlap,
  JumpHistory,
  pureFootnoteRunSchema,
  opticalFontSize,
  MOBILE_COPY,
  isCurrentLayoutAck,
  isNewerLayout,
  type NightPaper,
  type ThemePreferences,
  type ThemeChange,
  type ComicLocator,
  type ReaderEnvelope,
  type ReaderCommand,
  type ReaderEvent,
  type PureFootnoteRun,
} from "@powlshaw/contracts";
import { plainText as webPlainText } from "../apps/web/src/server/works/adjacent.ts";
import { extractQuoteParagraphs as webParagraphs } from "../apps/web/src/server/queries/wander.ts";
import { wrapKinsokuLines } from "../apps/web/src/lib/ui/excerpt-card-export.ts";
import { BUILTIN_READING_FONT_OPTIONS } from "../apps/web/src/lib/ui/reading-fonts.ts";
import { P3_UI_COPY, P4_UI_COPY } from "../apps/web/src/config/site-copy.ts";

describe("TextLocator", () => {
  const text = "甲𠀀🚀e\u0301👨‍👩‍👧‍👦乙";
  it("round-trips every scalar boundary including combining and ZWJ sequences", () => {
    for (let i = 0; i <= Array.from(text).length; i++) {
      const units = Array.from(text).slice(0, i).join("").length;
      expect(codePointToUtf16(text, i)).toBe(units);
      expect(utf16ToCodePoint(text, units)).toBe(i);
    }
  });
  it("keeps file bytes separate from both paragraph-relative half-open ranges", () => {
    const bytes = { sourceByteStart: 103, sourceByteEnd: 111 };
    expect(createTextLocator(text, 1, 5, 3, bytes)).toEqual({
      ...bytes,
      paragraphIndex: 3,
      startUtf16: 1,
      endUtf16: 5,
      startCodePoint: 1,
      endCodePoint: 3,
    });
    expect(createTextLocator("", 0, 0).endCodePoint).toBe(0);
    expect(() => createTextLocator(text, 1, 5, 0, { ...bytes, sourceByteEnd: 0 })).toThrow(
      RangeError,
    );
  });
  it("rejects split pairs, invalid offsets and partial graphemes", () => {
    for (const offset of [-1, 0.5, NaN, Infinity, text.length + 1]) {
      expect(() => utf16ToCodePoint(text, offset)).toThrow(RangeError);
      expect(() => codePointToUtf16(text, offset)).toThrow(RangeError);
    }
    expect(() => utf16ToCodePoint(text, 2)).toThrow(RangeError);
    for (const [start, end] of [
      [1, 2],
      [2, 3],
      [5, 6],
      [7, 9],
      [8, 7],
      [-1, 0],
      [0, 99],
    ] as const) {
      expect(isGraphemeRange(text, start, end)).toBe(false);
      expect(() => createTextLocator(text, start, end)).toThrow(RangeError);
    }
  });
});
describe("wander-text-v1", () => {
  it("matches both server functions without normalizing whitespace or entities twice", () => {
    expect(WANDER_TEXT_FORMAT).toBe("wander-text-v1");
    expect(WANDER_TEXT_VERSION).toBe(1);
    for (const html of [
      "",
      "<P> 甲&nbsp;<em>𠀀</em>乙<br /> &amp;lt; &gt; </P><p>  </p>",
      "<blockquote>甲\n乙</blockquote><ol><li>&quot;A&#39;</li><li>🚀</li></ol>",
      "<table><tr><td>A</td><th>B</th></tr></table><pre>e\u0301</pre>",
      "<H6>末</H6><section>&lt;em&gt;</section><article>文<BR>章</article>",
    ]) {
      expect(plainText(html)).toBe(webPlainText(html));
      expect(extractQuoteParagraphs(html)).toEqual(webParagraphs(html));
    }
    expect(extractQuoteParagraphs("<p> 甲<em>乙</em>丙<br> &amp;lt;</p>")).toEqual([
      "甲 乙 丙",
      "&lt;",
    ]);
  });
  it("recovers exact text or rejects invalid grapheme and version coordinates", () => {
    const html = "<p>序</p><p>甲𠀀e\u0301乙</p>";
    const ref = { textVersion: 1, paragraphIndex: 1, offsetStart: 1, offsetEnd: 5 };
    expect(resolveWanderQuote(html, ref)).toBe("𠀀e\u0301");
    for (const change of [
      { textVersion: 2 },
      { paragraphIndex: 2 },
      { offsetStart: 2 },
      { offsetEnd: 4 },
      { offsetEnd: 1 },
      { offsetStart: 6 },
      { offsetEnd: 9 },
    ])
      expect(resolveWanderQuote(html, { ...ref, ...change })).toBeNull();
  });
  it("caps at 140 code points, not UTF-16 units", () => {
    const ref = { textVersion: 1, paragraphIndex: 0, offsetStart: 0, offsetEnd: 280 };
    expect(resolveWanderQuote("𠀀".repeat(140), ref)).toBe("𠀀".repeat(140));
    expect(resolveWanderQuote("甲".repeat(141), { ...ref, offsetEnd: 141 })).toBeNull();
  });
});
describe("stable book identity", () => {
  it.each([
    ["", 2166136261],
    ["hello", 1335831723],
    ["work:破晓", 1199602543],
    ["𠀀🚀", 909323770],
  ] as const)("hashes UTF-8 bytes for %s", (key, hash) => {
    expect(fnv1a32Utf8(key)).toBe(hash);
    expect(paperIndex(key)).toBe(hash % 5);
  });
  it("covers the five paper indices", () =>
    expect(new Set(Array.from({ length: 100 }, (_, i) => paperIndex("event:" + i)))).toEqual(
      new Set([0, 1, 2, 3, 4]),
    ));
});

// The verifier exports only the aggregate audit. Run its actual private functions
// with its own Culori dependency and capture every call to dim.group.
function referenceAudit() {
  const path = new URL("../apps/web/scripts/verify-tokens-contrast.mjs", import.meta.url);
  const source = readFileSync(path, "utf8");
  const start = source.indexOf("const toRgb =");
  const end = source.indexOf("async function auditMobileSources");
  if (start < 0 || end <= start) throw new Error("Verifier entry points changed");
  return runInNewContext(
    source.slice(start, end) + "\n;({papers:READING_SURFACE_PAPERS.night,checkMobileReading})",
    { ...createRequire(path)("culori") },
  ) as {
    papers: (NightPaper & { key: string })[];
    checkMobileReading: (
      audit: unknown,
      paper: NightPaper,
      label: string,
      dark: boolean,
      issues: string[],
    ) => void;
  };
}
describe("role-aware extra dim", () => {
  it("matches all 180 verifier groups bit-for-bit across every role and background", () => {
    const { papers, checkMobileReading } = referenceAudit();
    const issues: string[] = [];
    const expected: unknown[] = [],
      actual: unknown[] = [];
    const ignore = { group: () => undefined };
    const audit = {
      running: ignore,
      reading: ignore,
      paletteChecks: 0,
      minChannel: 255,
      dim: { group: (label: string, roles: unknown) => expected.push([label, roles]) },
    };
    expect(papers).toHaveLength(5);
    for (const paper of papers) {
      checkMobileReading(audit, paper, paper.key, true, issues);
      for (const level of [15, 30, 45] as const) {
        const { sheet, body, secondary, muted, states } = solveExtraDim(paper, level);
        expect(states[0]?.bg).toBe(sheet);
        for (const { color, stroke, bg, dotted } of states) {
          actual.push([
            paper.key + " dim=" + level + "% " + color,
            {
              body: [body, bg, 5.2],
              secondary: [secondary, bg, 4.55],
              muted: [muted, bg, 4.55],
              stroke: [stroke, bg, 3.15],
              dotted: [dotted, bg, 4.24],
            },
          ]);
        }
      }
    }
    expect(issues).toEqual([]);
    expect(expected).toHaveLength(180);
    expect(actual).toEqual(expected);
  });
});
const initial: ThemePreferences = {
  themePreference: "system",
  dayPaper: "mist",
  nightPaper: "sage",
  extraDim: 0,
  appearanceRevision: 0,
};
function layout(seq: number, appearanceRevision: number): ReaderEnvelope<ReaderCommand> {
  return {
    protocol: 1,
    sessionId: "session",
    generation: 1,
    seq,
    appearanceRevision,
    payload: { type: "layout", fontSize: 18, lineHeight: 1.8, paper: "sage", columns: 1 },
  };
}
function ack(command: ReaderEnvelope<ReaderCommand>): ReaderEnvelope<ReaderEvent> {
  return { ...command, ackSeq: command.seq, payload: { type: "layoutApplied" } };
}
describe("appearance revision and reader envelopes", () => {
  it("resolves 4,374 three-step paths and rejects stale writes in 157,464 delivery orders", () => {
    const changes: readonly (ThemeChange | "flip" | "comic")[] = [
      { type: "theme", value: "light" },
      { type: "theme", value: "dark" },
      { type: "theme", value: "system" },
      { type: "dim", value: 0 },
      { type: "dim", value: 15 },
      { type: "dim", value: 30 },
      { type: "dim", value: 45 },
      "flip",
      "comic",
    ];
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    let paths = 0,
      deliveries = 0,
      stale = 0;
    const starts = (["system", "light", "dark"] as const).flatMap((pref) =>
      (["light", "dark"] as const).map((os) => ({ pref, os })),
    );
    const triples = changes.flatMap((a) =>
      changes.flatMap((b) => changes.map((c) => [a, b, c] as const)),
    );
    for (const { pref, os } of starts) {
      for (const actions of triples) {
        let state: ThemePreferences = { ...initial, themePreference: pref };
        let system: "light" | "dark" = os,
          comic = false;
        let preference: ThemePreferences["themePreference"] = pref,
          dim = 0,
          revision = 0;
        const commands = actions.map((action, index) => {
          if (action === "flip") system = system === "dark" ? "light" : "dark";
          else if (action === "comic") comic = !comic;
          else {
            state = changeTheme(Object.freeze(state), action);
            revision++;
            if (action.type === "dim") dim = action.value;
            else {
              preference = action.value;
              if (preference !== "dark") dim = 0;
            }
          }
          const result = deriveEffectiveTheme(
            Object.freeze(state),
            system,
            comic ? "comic" : "text",
          );
          const dark =
            (!comic && dim !== 0) ||
            preference === "dark" ||
            (preference === "system" && system === "dark");
          if (
            result.theme !== (dark ? "dark" : "light") ||
            result.paper !== (dark ? "sage" : "mist") ||
            result.extraDim !== (comic ? 0 : dim) ||
            state.themePreference !== preference ||
            state.extraDim !== dim ||
            result.appearanceRevision !== revision
          )
            throw new Error(JSON.stringify({ pref, os, actions, state, result }));
          return layout(index + 1, result.appearanceRevision);
        });
        paths++;
        const replies = commands.map(ack);
        for (const incoming of orders) {
          let applied = layout(0, 0);
          for (const i of incoming) {
            const next = commands[i]!;
            if (isNewerLayout(applied, next)) {
              if (next.seq <= applied.seq) stale++;
              applied = next;
            }
          }
          if (applied !== commands[2]) stale++;
          for (const outgoing of orders) {
            deliveries++;
            let accepted = 0;
            for (const i of outgoing)
              if (isCurrentLayoutAck(commands[2]!, replies[i]!)) {
                accepted++;
                if (i !== 2) stale++;
              }
            if (accepted !== 1) stale++;
          }
        }
      }
    }
    expect({ paths, deliveries, stale }).toEqual({ paths: 4374, deliveries: 157464, stale: 0 });
  });
  it("restores light after dim, pauses in comics and exports unfiltered colors", () => {
    for (const [value, factor] of [
      [0, 0.88],
      [15, 0.84],
      [30, 0.78],
      [45, 0.72],
    ] as const) {
      const state = changeTheme(initial, { type: "dim", value });
      expect(deriveEffectiveTheme(state, "dark").lineArtBrightness).toBe(factor);
      expect(deriveEffectiveTheme(state, "light", "comic")).toMatchObject({
        extraDim: 0,
        lineArtBrightness: 1,
      });
      expect(deriveEffectiveTheme(state, "dark", "export")).toMatchObject({
        extraDim: 0,
        lineArtBrightness: 1,
      });
      expect(
        deriveEffectiveTheme(changeTheme(state, { type: "dim", value: 0 }), "light").theme,
      ).toBe("light");
    }
  });
  it("rejects foreign sessions, generations, old revisions and unrelated acknowledgments", () => {
    const sent = layout(5, 4);
    for (const invalid of [{ sessionId: "other" }, { generation: 0 }, { appearanceRevision: 3 }]) {
      expect(isNewerLayout(sent, { ...layout(6, 4), ...invalid })).toBe(false);
      expect(isCurrentLayoutAck(sent, { ...ack(sent), ...invalid })).toBe(false);
    }
    expect(isCurrentLayoutAck(sent, { ...ack(sent), payload: { type: "ready" } })).toBe(false);
  });
  it("limits commands, events and image taps to the narrow protocol", () => {
    expectTypeOf<ReaderCommand["type"]>().toEqualTypeOf<
      | "open"
      | "navigate"
      | "turn"
      | "layout"
      | "marks"
      | "annotations"
      | "suspend"
      | "resume"
      | "destroy"
    >();
    expectTypeOf<ReaderEvent["type"]>().toEqualTypeOf<
      | "ready"
      | "opened"
      | "position"
      | "selection"
      | "layoutApplied"
      | "footnoteTap"
      | "imageTap"
      | "intent"
      | "externalLink"
      | "error"
    >();
    expectTypeOf<Extract<ReaderEvent, { type: "imageTap" }>>().toEqualTypeOf<{
      type: "imageTap";
      assetHandle: string;
    }>();
    expect(layout(1, 0).protocol).toBe(1);
  });
  it("accepts literal footnote runs and rejects markup and extra fields", () => {
    const runs: PureFootnoteRun[] = [
      { type: "text", text: "1 < 2" },
      { type: "em", text: "甲" },
      { type: "strong", text: "乙" },
      { type: "sup", text: "1" },
      { type: "sub", text: "2" },
      { type: "break" },
    ];
    for (const run of runs) expect(pureFootnoteRunSchema.parse(run)).toEqual(run);
    for (const bad of [
      { type: "html", text: "a" },
      { type: "break", text: "ignored" },
      { type: "text", text: "<b>bad</b>" },
      { type: "em", text: "x", html: "y" },
    ])
      expect(pureFootnoteRunSchema.safeParse(bad).success).toBe(false);
  });
  it("rounds optical sizes for every built-in font to tenths", () => {
    expect(BUILTIN_READING_FONT_OPTIONS).toHaveLength(8);
    for (const { opticalScale } of BUILTIN_READING_FONT_OPTIONS)
      for (const base of [16, 18, 20])
        expect(opticalFontSize(base, opticalScale)).toBe(Math.round(base * opticalScale * 10) / 10);
  });
});
describe("comic slots", () => {
  const single = { width: 23, height: 20 },
    wide = { width: 24, height: 20 };
  it("checks 349,520 layouts for missing pages, collisions, side inversions and spurious blanks", () => {
    let layouts = 0;
    for (let length = 1; length <= 8; length++) {
      for (let bits = 0; bits < 4 ** length; bits++) {
        const slotDeltas: Record<number, 1> = {};
        const pages = Array.from({ length }, (_, i) => {
          if (bits & (2 << (2 * i))) slotDeltas[i] = 1;
          return bits & (1 << (2 * i)) ? wide : single;
        });
        for (const singleCover of [false, true])
          for (const direction of ["ltr", "rtl"] as const) {
            const placements = layoutComicPages(pages, { singleCover, direction, slotDeltas });
            if (placements.length !== length) throw new Error("Dropped page");
            let next = 0;
            for (let i = 0; i < length; i++) {
              const p = placements[i]!;
              const full = pages[i] === wide || (i === 0 && singleCover);
              const min = next + (slotDeltas[i] ?? 0);
              const spread = full ? Math.ceil(min / 2) : Math.floor(min / 2);
              const side = full
                ? "full"
                : (min % 2 === 0) === (direction === "ltr")
                  ? "left"
                  : "right";
              if (
                p.sourceOrdinal !== i ||
                p.spread !== spread ||
                p.side !== side ||
                p.slot !== (full ? 2 * spread : min)
              )
                throw new Error(JSON.stringify({ bits, length, singleCover, direction, i, p }));
              next = p.slot + (full ? 2 : 1);
            }
            layouts++;
          }
      }
    }
    expect(layouts).toBe(349520);
  });
  it("inserts a manual blank after a single cover without changing the source locator", () => {
    const locator: ComicLocator = {
      bookId: "book",
      contentRevision: 3,
      pageAssetId: "p1",
      sourceOrdinal: 1,
      normalizedFocus: { x: 0.5, y: 0.7 },
    };
    const pages = [single, single, single, wide];
    const before = layoutComicPages(pages, { singleCover: true });
    const after = layoutComicPages(pages, { singleCover: true, slotDeltas: { 1: 1 } });
    expect(before[locator.sourceOrdinal]).toMatchObject({ slot: 2, side: "left" });
    expect(after[locator.sourceOrdinal]).toMatchObject({ slot: 3, side: "right" });
    expect(after.map((p) => p.slot)).toEqual([0, 3, 4, 6]);
  });
  it("shares one floored height for either gutter and respects the viewport", () => {
    expect(spreadHeight(1000, 900, 0.75, 0.75)).toBe(666);
    expect(spreadHeight(1000, 900, 0.75, 0.75, 2)).toBe(665);
    expect(spreadHeight(1000, 499.8, 0.9, 0.6)).toBe(499);
    expect(() => layoutComicPages([{ width: 1, height: 0 }])).toThrow(RangeError);
  });
});

describe("annotation hit rectangles", () => {
  const dot = (y: number, x = 0, column = 0) => ({ x, y, column, paragraphIndex: y });
  it("merges overlapping diagonals but keeps touching edges distinct", () => {
    expect(dotsOverlap(dot(0), dot(43, 43))).toBe(true);
    expect(clusterAnnotationDots([dot(0), dot(43, 43)])).toHaveLength(1);
    expect(clusterAnnotationDots([dot(0), dot(44), dot(88)])).toHaveLength(3);
  });
  it("rechecks moved centers and across-column collisions", () => {
    expect(clusterAnnotationDots([dot(0), dot(40), dot(60)])).toMatchObject([{ count: 3 }]);
    expect(clusterAnnotationDots([dot(0), dot(2, 43, 1)])).toHaveLength(1);
    const groups = clusterAnnotationDots(Array.from({ length: 24 }, (_, i) => dot(i * 25)));
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.reduce((n, g) => n + g.count, 0)).toBe(24);
    for (const [i, g] of groups.entries())
      expect(groups.slice(i + 1).some((h) => dotsOverlap(g, h))).toBe(false);
  });
  it("excludes private and chapter notes and honors clean first reads", () => {
    const dots = [
      dot(-1),
      { ...dot(2), visibility: "private_self" as const },
      { ...dot(5), count: 100 },
    ];
    expect(clusterAnnotationDots(dots, true)).toEqual([]);
    expect(clusterAnnotationDots(dots)).toMatchObject([{ count: 100, label: "99+" }]);
  });
});
describe("jump memory and copy", () => {
  it("retains 20 jumps, previews the last three and clears the session", () => {
    const history = new JumpHistory<number>();
    const cluster = "👩‍👩‍👦";
    for (let i = 0; i < 21; i++)
      history.push({
        locator: i,
        chapter: "序",
        pageLabel: "20%",
        excerpt: cluster.repeat(17) + "e\u0301尾",
      });
    expect(history.size).toBe(20);
    expect(history.memorySlip().map((s) => s.locator)).toEqual([20, 19, 18]);
    expect(history.memorySlip()[0]).toMatchObject({
      chapter: "序",
      pageLabel: "20%",
      excerpt: cluster.repeat(17) + "e\u0301",
    });
    for (let i = 20; i >= 1; i--) expect(history.pop()?.locator).toBe(i);
    expect(history.pop()).toBeUndefined();
    history.push({ locator: 0, chapter: "序", pageLabel: "1", excerpt: "甲" });
    history.clear();
    expect(history.memorySlip()).toEqual([]);
  });
  it("uses the V2.3 tabs and site destination names", () => {
    expect(MOBILE_COPY.tabs).toEqual(["书架", "共读", "社区", "我的"]);
    expect(MOBILE_COPY.community[0].links[0]).toBe(P4_UI_COPY.events.currentPeriodPowlshawTitle);
    expect(MOBILE_COPY.community[1].links[3]).toBe(P3_UI_COPY.colophon.bulletinsIconAria);
    expect(MOBILE_COPY.reader.text).toEqual(["目录", "搜索", "排版", "笔记"]);
    expect(MOBILE_COPY.reader.shared[3]).toBe("批注");
    expect(MOBILE_COPY.reader.comic).toEqual(["目录", "缩略图", "显示", "设置"]);
    expect(MOBILE_COPY.selection.selected(12)).toBe("已选 12 字");
    expect(MOBILE_COPY.study.occurrences(5)).toBe("本书出场记录（共 5 处）");
  });
});
describe("Canvas widow pullback", () => {
  const measure = (s: string) => Array.from(s).length * 10;
  const lines = (s: string, width: number) =>
    wrapKinsokuLines(measure, s, width, { hangTolerancePx: 0 }).map((l) => l.text);
  it("keeps 真相 together in 关于三花猫娘发疯病例之真相 with and without title marks", () => {
    const title = "关于三花猫娘发疯病例之真相";
    for (const [raw, last] of [
      [title, "真相"],
      ["《" + title + "》", "真相》"],
    ] as const) {
      const wrapped = lines(raw, measure(raw) - measure(last) + 10);
      expect(wrapped.at(-1)).toBe(last);
      expect(wrapped.join("")).toBe(raw);
      for (let width = 40; width <= measure(raw); width += 10)
        expect(lines(raw, width).at(-1)).not.toMatch(/^相》?$/u);
    }
  });
  it("pulls one whole Extension B character per paragraph, preserving indentation and spacers", () => {
    const wrapped = wrapKinsokuLines(measure, "甲乙丙𠀀戊\n\n甲乙丙丁戊", 50, {
      firstLineIndentPx: 10,
    });
    expect(wrapped.map((l) => [l.text, l.indentPx])).toEqual([
      ["甲乙丙", 10],
      ["𠀀戊", 0],
      ["", 0],
      ["甲乙丙", 10],
      ["丁戊", 0],
    ]);
  });
  it("respects short lines, punctuation, explicit breaks and intact Latin tokens", () => {
    expect(wrapKinsokuLines((s) => measure(s) * 2, "甲乙丙丁", 60).map((l) => l.text)).toEqual([
      "甲乙丙",
      "丁",
    ]);
    for (const first of ["甲乙丙，", "甲乙《丙", "ABCD"])
      expect(lines(first + "相", 40)).toEqual([first, "相"]);
    expect(lines("甲乙丙丁\n相", 40)).toEqual(["甲乙丙丁", "相"]);
  });
});
