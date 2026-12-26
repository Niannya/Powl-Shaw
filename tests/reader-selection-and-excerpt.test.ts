import { afterEach, describe, expect, it, vi } from "vitest";
import {
  READING_BOOK_EXCERPT_MAX_CHARS,
  WORK_EXCERPT_MAX_CHARS,
  clampExcerptText,
  getExcerptMaxChars,
} from "../apps/web/src/lib/ui/excerpt-card-export";
import { extractCleanTextFromRange, rangesOverlap } from "../apps/web/src/lib/ui/bubble-anchors";
import { copyImageBlobToClipboard } from "../apps/web/src/lib/ui/native-bridge";

interface MockNode {
  readonly nodeType: number;
  readonly nodeValue?: string;
  readonly tagName?: string;
  readonly firstChild: MockNode | null;
  nextSibling: MockNode | null;
  getAttribute?: (name: string) => string | null;
}

function textNode(value: string): MockNode {
  return {
    nodeType: 3,
    nodeValue: value,
    firstChild: null,
    nextSibling: null,
  };
}

function elNode(
  tagName: string,
  children: readonly MockNode[],
  attrs: Readonly<Record<string, string>> = {},
): MockNode {
  for (let i = 0; i < children.length; i += 1) {
    children[i]!.nextSibling = children[i + 1] ?? null;
  }
  return {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    firstChild: children[0] ?? null,
    nextSibling: null,
    getAttribute: (name: string) => attrs[name] ?? null,
  };
}

function mockRangeWithChildren(children: readonly MockNode[]): Range {
  const fragment = elNode("div", children);
  return {
    cloneContents: () => fragment as unknown as DocumentFragment,
  } as unknown as Range;
}

describe("Excerpt card limits & cross-paragraph text extraction", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("raises excerpt card caps to 900 chars for reading books and 1500 chars for works/articles", () => {
    expect(READING_BOOK_EXCERPT_MAX_CHARS).toBeGreaterThanOrEqual(800);
    expect(WORK_EXCERPT_MAX_CHARS).toBeGreaterThanOrEqual(1200);
    expect(getExcerptMaxChars("reading_book")).toBe(900);
    expect(getExcerptMaxChars("work")).toBe(1500);

    const book850 = "甲".repeat(850);
    expect(clampExcerptText(book850, "reading_book")).toEqual({
      text: book850,
      truncated: false,
      limit: 900,
    });

    const book950 = "甲".repeat(950);
    const clampedBook = clampExcerptText(book950, "reading_book");
    expect(clampedBook.truncated).toBe(true);
    expect(clampedBook.limit).toBe(900);
    expect(Array.from(clampedBook.text)).toHaveLength(900);
    expect(clampedBook.text.endsWith("…")).toBe(true);

    const work1350 = "乙".repeat(1350);
    expect(clampExcerptText(work1350, "work")).toEqual({
      text: work1350,
      truncated: false,
      limit: 1500,
    });

    const work1600 = "乙".repeat(1600);
    const clampedWork = clampExcerptText(work1600, "work");
    expect(clampedWork.truncated).toBe(true);
    expect(clampedWork.limit).toBe(1500);
    expect(Array.from(clampedWork.text)).toHaveLength(1500);
    expect(clampedWork.text.endsWith("…")).toBe(true);
  });

  it("preserves cross-paragraph breaks, poetry <br> lines, and strips ruby/footnote/bubble chrome", () => {
    vi.stubGlobal("Node", { TEXT_NODE: 3, ELEMENT_NODE: 1 });

    const multiParaRange = mockRangeWithChildren([
      elNode("p", [
        textNode("第一段末尾"),
        elNode("ruby", [textNode("破晓"), elNode("rt", [textNode("pòxiǎo")])]),
        elNode("sup", [textNode("[1]")]),
        textNode("。"),
        elNode("span", [textNode("3")], { "data-bubble-ui": "true" }),
      ]),
      elNode("p", [textNode("第二段开头"), elNode("br", []), textNode("第二段次行。")]),
      elNode("div", [textNode("第三段自定义排版内容。")]),
    ]);

    expect(extractCleanTextFromRange(multiParaRange)).toBe(
      "第一段末尾破晓。\n\n第二段开头\n第二段次行。\n\n第三段自定义排版内容。",
    );
  });

  it("preserves literal newlines inside <pre> blocks", () => {
    vi.stubGlobal("Node", { TEXT_NODE: 3, ELEMENT_NODE: 1 });

    const preRange = mockRangeWithChildren([elNode("pre", [textNode("  第一行\n  第二行")])]);
    expect(extractCleanTextFromRange(preRange)).toBe("第一行\n第二行");
  });

  it("correctly evaluates W3C DOM Range.compareBoundaryPoints overlap semantics", () => {
    vi.stubGlobal("Range", {
      START_TO_START: 0,
      START_TO_END: 1,
      END_TO_END: 2,
      END_TO_START: 3,
    });
    const makeIntervalRange = (start: number, end: number) =>
      ({
        start,
        end,
        compareBoundaryPoints(how: number, other: { start: number; end: number }) {
          if (how === 0) return Math.sign(start - other.start);
          if (how === 1) return Math.sign(end - other.start); // START_TO_END: this.end vs source.start
          if (how === 2) return Math.sign(end - other.end);
          if (how === 3) return Math.sign(start - other.end); // END_TO_START: this.start vs source.end
          return 0;
        },
      }) as unknown as Range;

    const container = makeIntervalRange(10, 100);
    expect(rangesOverlap(makeIntervalRange(20, 50), container)).toBe(true); // inside
    expect(rangesOverlap(makeIntervalRange(0, 20), container)).toBe(true); // overlaps start
    expect(rangesOverlap(makeIntervalRange(80, 120), container)).toBe(true); // overlaps end
    expect(rangesOverlap(makeIntervalRange(0, 10), container)).toBe(false); // strictly before
    expect(rangesOverlap(makeIntervalRange(100, 120), container)).toBe(false); // strictly after
  });
});

describe("copyImageBlobToClipboard across native app and browsers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("prefers native PowlShawClipboard.copyImage inside Capacitor apps", async () => {
    const copyImage = vi.fn(async () => ({ copied: true }));
    const impact = vi.fn(async () => undefined);
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false }),
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          PowlShawClipboard: { copyImage },
          Haptics: { impact },
        },
      },
    });
    vi.stubGlobal(
      "FileReader",
      class {
        result: string | null = null;
        onloadend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        readAsDataURL() {
          this.result = "data:image/png;base64,iVBORw0KGgo=";
          this.onloadend?.();
        }
      },
    );

    const outcome = await copyImageBlobToClipboard(
      new Blob(["png"], { type: "image/png" }),
      "excerpt.png",
    );
    expect(outcome).toBe("copied_native");
    expect(copyImage).toHaveBeenCalledWith({
      base64: "iVBORw0KGgo=",
      filename: "excerpt.png",
    });
    expect(impact).toHaveBeenCalledTimes(1);
  });

  it("writes synchronous Blob ClipboardItem on Chromium/Firefox and falls back cleanly when denied", async () => {
    const write = vi.fn(async () => undefined);
    const createdPayloads: unknown[] = [];
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 Chrome/135.0.0.0",
      clipboard: { write },
    });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(items: Record<string, unknown>) {
          createdPayloads.push(items["image/png"]);
        }
      },
    );

    const pngBlob = new Blob(["png"], { type: "image/png" });
    const outcome = await copyImageBlobToClipboard(pngBlob, "test.png");
    expect(outcome).toBe("copied_web");
    expect(write).toHaveBeenCalledTimes(1);
    expect(createdPayloads[0]).toBe(pngBlob);

    write.mockRejectedValue(new Error("NotAllowedError"));
    const deniedOutcome = await copyImageBlobToClipboard(pngBlob, "test.png");
    expect(deniedOutcome).toBe("unsupported");
  });

  it("uses Promise-wrapped ClipboardItem first on Safari/WebKit", async () => {
    const write = vi.fn(async () => undefined);
    const createdPayloads: unknown[] = [];
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
      clipboard: { write },
    });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(items: Record<string, unknown>) {
          createdPayloads.push(items["image/png"]);
        }
      },
    );

    const outcome = await copyImageBlobToClipboard(
      new Blob(["png"], { type: "image/png" }),
      "safari.png",
    );
    expect(outcome).toBe("copied_web");
    expect(createdPayloads[0]).toBeInstanceOf(Promise);
  });
});
