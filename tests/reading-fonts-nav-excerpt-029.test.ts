import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_READING_FONTS,
  CACHE_TAGS,
  READING_FONT_STORAGE_KEY,
  THEME_INIT_SCRIPT,
  cacheLifeForTag,
  isCacheTag,
} from "@powlshaw/contracts";
import { PRELOAD_FONT_URLS } from "../apps/web/src/lib/ui/fonts-preload.generated";
import {
  BUILTIN_READING_FONT_OPTIONS,
  MAX_CUSTOM_READING_FONT_BYTES,
  cleanCustomFontLabel,
  extractCustomFontId,
  isReadingFontValue,
  quoteCssFontFamily,
  resolveReadingFontStack,
  validateCustomFontBytes,
} from "../apps/web/src/lib/ui/reading-fonts";
import {
  EXCERPT_CARD_PALETTES,
  wrapKinsokuLines,
} from "../apps/web/src/lib/ui/excerpt-card-export";

const repoRoot = resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(repoRoot, relPath), "utf8");
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("v0.2.9 reading-index navigation cache & header wiring", () => {
  it("registers reading-index cache tag with minutes lifetime and invalidates it in reading admin mutations", () => {
    expect(CACHE_TAGS.readingIndex()).toBe("reading-index");
    expect(isCacheTag("reading-index")).toBe(true);
    expect(cacheLifeForTag("reading-index")).toBe("minutes");

    const readingAdmin = readRepoFile("apps/web/src/server/reading/admin.ts");
    expect(readingAdmin).toContain("cacheTag.readingIndex()");

    const adminRoute = readRepoFile("apps/web/src/app/api/admin/reading/route.ts");
    expect(adminRoute).toContain("CACHE_TAGS.readingIndex()");

    const editorialHeader = readRepoFile("apps/web/src/components/editorial/EditorialHeader.tsx");
    expect(editorialHeader).toContain("currentReadingBooks");
    expect(editorialHeader).not.toContain("往期共读");
  });
});

describe("v0.2.9 sitewide reading fonts & local font validation", () => {
  it("preserves strict 3-URL preload quota and registers all 6 OFL + 2 system reading fonts", () => {
    expect(PRELOAD_FONT_URLS).toHaveLength(3);
    expect(BUILTIN_READING_FONTS).toEqual([
      "default",
      "genryumin",
      "fangsong",
      "wenkai",
      "sans",
      "rounded",
      "system_sans",
      "system_serif",
    ]);
    expect(BUILTIN_READING_FONT_OPTIONS.map((o) => o.key)).toEqual([...BUILTIN_READING_FONTS]);
    expect(THEME_INIT_SCRIPT).toContain(READING_FONT_STORAGE_KEY);
    expect(THEME_INIT_SCRIPT).toContain("data-reading-font");
  });

  it("validates TTF/OTF/WOFF2 headers and rejects TTC, legacy WOFF, corrupt, and oversized payloads", () => {
    const makeBuf = (bytes: number[], total = 64) => {
      const arr = new Uint8Array(total);
      bytes.forEach((b, i) => {
        arr[i] = b;
      });
      return arr;
    };
    expect(validateCustomFontBytes(makeBuf([0x00, 0x01, 0x00, 0x00]), "a.ttf")).toEqual({
      ok: true,
    });
    expect(validateCustomFontBytes(makeBuf([0x4f, 0x54, 0x54, 0x4f]), "a.otf")).toEqual({
      ok: true,
    });
    expect(validateCustomFontBytes(makeBuf([0x77, 0x4f, 0x46, 0x32]), "a.woff2")).toEqual({
      ok: true,
    });
    expect(validateCustomFontBytes(makeBuf([0x77, 0x4f, 0x46, 0x46]), "a.woff")).toEqual({
      ok: false,
      code: "invalid_format",
    });
    expect(validateCustomFontBytes(makeBuf([0x74, 0x74, 0x63, 0x66]), "font.ttc")).toEqual({
      ok: false,
      code: "ttc_unsupported",
    });
    expect(validateCustomFontBytes(makeBuf([0x25, 0x50, 0x44, 0x46]), "fake.ttf")).toEqual({
      ok: false,
      code: "invalid_format",
    });
    expect(
      validateCustomFontBytes(new Uint8Array(MAX_CUSTOM_READING_FONT_BYTES + 1), "huge.ttf"),
    ).toEqual({
      ok: false,
      code: "too_large",
    });
  });

  it("sanitizes custom font ids/labels, escapes CSS family names, and resolves unified stacks", () => {
    expect(isReadingFontValue("wenkai")).toBe(true);
    expect(isReadingFontValue("custom:f_1234_abcd")).toBe(true);
    expect(isReadingFontValue("custom:../bad;font")).toBe(false);
    expect(extractCustomFontId("custom:f_1234_abcd")).toBe("f_1234_abcd");
    expect(cleanCustomFontLabel("FZFW_ZhuZi_MinchoS.ttf")).toBe("FZFW ZhuZi MinchoS");
    expect(quoteCssFontFamily('Evil"Font\\Test\n')).toBe('"Evil\\"Font\\\\Test"');

    const customCanvas = resolveReadingFontStack("custom:f_1234_abcd", "canvas");
    expect(customCanvas.family).toContain('"PS-Custom-Font-f_1234_abcd"');
    expect(customCanvas.loadTarget).toBe("PS-Custom-Font-f_1234_abcd");

    const wenkaiCanvas = resolveReadingFontStack("wenkai", "canvas");
    expect(wenkaiCanvas.family).toContain("PS-CJK-Punct-Wenkai");
    expect(wenkaiCanvas.family).toContain("LXGW WenKai");
    expect(wenkaiCanvas.opticalScale).toBeGreaterThan(1);
  });
});

describe("v0.2.9 refactored 4-style horizontal excerpt cards & kinsoku wrapper", () => {
  const fixedMeasure = (text: string) => {
    let w = 0;
    for (const ch of Array.from(text)) {
      w += /[\x00-\x7f]/.test(ch) ? 9 : 18;
    }
    return w;
  };

  it("keeps Latin words/digits unbroken during Oidashi pullback and keeps paired punctuation intact", () => {
    const cases: Array<{ input: string; maxW: number; mustContain?: string }> = [
      { input: "甲乙丙丁戊2026。", maxW: 126, mustContain: "2026。" },
      { input: "甲乙ABCD。", maxW: 72, mustContain: "ABCD。" },
      { input: "甲乙丙。”", maxW: 72, mustContain: "丙。”" },
      { input: "甲乙《“好", maxW: 72, mustContain: "《“好" },
    ];
    for (const c of cases) {
      const lines = wrapKinsokuLines(fixedMeasure, c.input, c.maxW);
      expect(lines.length).toBeGreaterThan(1);
      for (const line of lines) {
        expect(line.text).not.toMatch(/^[，。、；：？！》」』）】”’.,;:!?]/);
        expect(line.text).not.toMatch(/[《「『（【“‘]$/);
        expect(fixedMeasure(line.text)).toBeLessThanOrEqual(c.maxW + 16);
      }
      if (c.mustContain) {
        expect(lines.some((l) => l.text.includes(c.mustContain!))).toBe(true);
      }
    }
  });

  it("splits extra-long unbroken tokens, author names, chapters, and English titles within maxWidth", () => {
    const overflowInputs = [
      `甲${"A".repeat(100)}`,
      `《题》 · ${"W".repeat(64)}`,
      `第1章 ${"x".repeat(80)}`,
      `《${"LongEnglishBookTitle".repeat(4)}》`,
    ];
    for (const raw of overflowInputs) {
      const lines = wrapKinsokuLines(fixedMeasure, raw, 440, { hangTolerancePx: 0 });
      expect(lines.length).toBeGreaterThan(1);
      expect(lines[0]?.text).not.toBe("《");
      for (const line of lines) {
        expect(fixedMeasure(line.text)).toBeLessThanOrEqual(440);
      }
    }
  });

  it("indents only the first line of each paragraph when firstLineIndentPx is enabled", () => {
    const indented = wrapKinsokuLines(
      fixedMeasure,
      "第一段正文需要换行测试缩进效果。\n\n第二段正文同样只缩进首行。",
      160,
      { firstLineIndentPx: 36 },
    );
    const spacerIdx = indented.findIndex((l) => l.isSpacer);
    expect(spacerIdx).toBeGreaterThan(1);
    expect(indented[0]?.indentPx).toBe(36);
    expect(indented[1]?.indentPx).toBe(0);
    expect(indented[spacerIdx + 1]?.indentPx).toBe(36);
  });

  it("meets WCAG AA >= 4.5:1 contrast across all 4 horizontal excerpt card palettes", () => {
    for (const [styleName, palette] of Object.entries(EXCERPT_CARD_PALETTES)) {
      expect(
        contrastRatio(palette.inkPrimary, palette.cardBg),
        `${styleName} inkPrimary`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(palette.inkSecondary, palette.cardBg),
        `${styleName} inkSecondary`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(palette.inkMuted, palette.cardBg),
        `${styleName} inkMuted`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(palette.accentInk, palette.cardBg),
        `${styleName} accentInk`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(palette.inkSecondary, palette.noteBg),
        `${styleName} noteText`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(palette.noteAuthorInk, palette.noteBg),
        `${styleName} noteAuthor`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("removes vertical style and wires celadon, followReadingFont, firstLineIndent, and mobile offline fonts", () => {
    const exporter = readRepoFile("apps/web/src/lib/ui/excerpt-card-export.ts");
    const dialog = readRepoFile("apps/web/src/components/reading/ExcerptShareDialog.tsx");
    const mobileShell = readRepoFile("apps/mobile/scripts/build-shell.mjs");
    expect(exporter).toContain('"celadon"');
    expect(exporter).not.toContain("drawVerticalCard");
    expect(dialog).toContain("shareCardStyleCeladon");
    expect(dialog).toContain("followReadingFont");
    expect(dialog).toContain("firstLineIndent");
    expect(dialog).not.toContain('"vertical"');
    expect(mobileShell).toContain("reader-font-file");
    expect(mobileShell).toContain("STORAGE_APPEARANCE_UPDATED_AT_KEY");
  });
});
