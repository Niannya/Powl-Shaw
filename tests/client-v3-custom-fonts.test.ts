import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { HardcoverCover } from "../apps/client/src/features/bookshelf/HardcoverCover";
import { computePaperIndex, READING_FONT_PRESETS } from "../apps/client/src/lib/v3-tokens";
import type { CustomReadingFont } from "../apps/client/src/ports/types";
import {
  formatExcerptAttribution,
  validateExcerptSource,
  wrapKinsokuLines,
} from "../apps/client/src/reader/ExcerptAndLightbox";
import { ReaderFontFaces, readingFonts } from "../apps/client/src/reader/ReaderTypographyDrawer";

vi.mock("@/components/primitives", () => ({ Icon: () => null }));
vi.mock("@/ports/client-port", () => ({}));
vi.mock("@/lib/v3-tokens", () => import("../apps/client/src/lib/v3-tokens"));

function customFont(extension: string): CustomReadingFont {
  return {
    id: "custom-" + extension,
    name: "书宋 " + extension,
    family: '书宋 "甲"\\乙</style>',
    fileName: "sample." + extension,
    url: 'asset://localhost/"甲"\\乙</style>/sample.' + extension,
    bytes: 1024,
  };
}

const escapedFamily = String.raw`"书宋 \"甲\"\\乙\3c /style>"`;

describe("custom reading fonts", () => {
  it("keeps the presets and appends escaped families in import order at scale 1", () => {
    const fonts = [customFont("ttf"), customFont("woff2")];
    const choices = readingFonts(fonts);
    expect(choices.slice(0, READING_FONT_PRESETS.length)).toEqual(READING_FONT_PRESETS);
    expect(choices.slice(READING_FONT_PRESETS.length)).toMatchObject(
      fonts.map(({ id, name }) => ({
        key: id,
        label: name,
        cssFamily: escapedFamily + ", var(--font-body-serif)",
        opticalScale: 1,
        source: "custom",
      })),
    );
  });

  it.each(["ttf", "otf", "woff", "woff2", "ttc"])("quotes the family and .%s URL in CSS", (ext) => {
    const style = ReaderFontFaces({ fonts: [customFont(ext)] });
    const url = String.raw`"asset://localhost/\"甲\"\\乙\3c /style>/sample.${ext}"`;
    expect(style.type).toBe("style");
    expect(style.props.children).toBe(
      `@font-face{font-family:${escapedFamily};src:url(${url});font-display:swap}`,
    );
  });
});

describe("excerpt cards", () => {
  it("accepts visible excerpts and blocks hidden, revoked or private text", () => {
    const source = { available: true, visibility: "public", quote: "春风" } as const;
    expect(validateExcerptSource(source)).toBeNull();
    expect(validateExcerptSource({ ...source, visibility: "circle" })).toBeNull();
    for (const change of [
      { visibility: "private_self" },
      { revoked: true },
      { isVisible: () => false },
      { quote: "[黑幕]春风[/黑幕]" },
    ] as const) {
      expect(validateExcerptSource({ ...source, ...change })).not.toBeNull();
    }
  });

  it("trims attribution and omits separators for missing fields", () => {
    expect(formatExcerptAttribution(" 诗集 ", " 佚名 ", " 卷一 ")).toEqual({
      title: "《诗集》",
      byline: "佚名 · 卷一",
    });
    expect(formatExcerptAttribution(" ", " ", "卷一")).toEqual({ title: "", byline: "卷一" });
  });

  it("keeps paired punctuation with text and preserves blank lines", () => {
    expect(wrapKinsokuLines("春风《诗》\r\n\r\n山水间。", (line) => line.length, 3)).toEqual([
      "春风",
      "《诗》",
      "",
      "山水",
      "间。",
    ]);
  });

  it("uses the four short theme names in picker order", () => {
    // The theme list is private to the modal.
    const source = readFileSync(
      new URL("../apps/client/src/reader/ExcerptAndLightbox.tsx", import.meta.url),
      "utf8",
    );
    const themes = /const EXCERPT_THEMES\b[^=]*=\s*\[([\s\S]*?)\];/u.exec(source)?.[1] ?? "";
    expect(Array.from(themes.matchAll(/label:\s*"([^"]+)"/gu), (match) => match[1])).toEqual([
      "素白",
      "暖纸",
      "墨黑",
      "浅青",
    ]);
  });
});

describe("hardcover paper tones", () => {
  // Use the client's own React instance so hooks run without a browser.
  const clientRequire = createRequire(new URL("../apps/client/package.json", import.meta.url));
  const { createElement } = clientRequire("react");
  const { renderToStaticMarkup } = clientRequire("react-dom/server");

  it.each([
    ["site:书-2", 0],
    ["site:书-5", 1],
    ["site:书-1", 2],
    ["site:书-7", 3],
    ["site:书-3", 4],
  ] as const)("keeps %s on tone %i across devices", (stableIdentity, tone) => {
    expect(computePaperIndex(stableIdentity)).toBe(tone);
    for (const id of ["local-a", "local-b"]) {
      const book = {
        id,
        stableIdentity,
        title: id,
        author: "",
        format: "EPUB",
        progressPercent: 0,
      };
      const cover: string = renderToStaticMarkup(createElement(HardcoverCover, { book }));
      expect(cover.match(/data-paper-index="(\d+)"/u)?.[1]).toBe(String(tone));
    }
  });
});
