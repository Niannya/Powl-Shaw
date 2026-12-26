import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  convertPdf,
  extractPdfText,
  isLowQualityPdfText,
} from "../tools/legacy-migration/src/convert/pdf.js";
import { cleanExtractedText } from "../tools/legacy-migration/src/text.js";

const legacySourceRoot = process.env.LEGACY_SOURCE_ROOT ?? "";
const describeRealFixtures = legacySourceRoot ? describe : describe.skip;

describe("pdf extraction hygiene", () => {
  it("removes conversion residue and turns form feeds into paragraph breaks", () => {
    expect(cleanExtractedText("前\u0000文\uE000段\uFFFD\f后段\u0007")).toBe("前文段\n\n后段");
  });

  it("keeps normal PDF text unchanged", async () => {
    const normal = "第一行 正文\n\nEnglish preface with punctuation — and numbers 123.";
    const document = await convertPdf(
      new Uint8Array([1, 2, 3]),
      { sourceId: "2.第二届破晓/正常.pdf", fallbackTitle: "正常" },
      () => normal,
    );

    expect(document.text).toBe(normal);
    expect(document.html).toBe("");
    expect(document.wordCount).toBeGreaterThan(0);
  });

  it("detects pdftotext CMap mojibake without rejecting normal prose", () => {
    const mojibake = `${"¢£”–˛˜—".repeat(30)}中文正文`;
    const normal = "中文正文 with English prose, em dash — and symbols © ® ™.";

    expect(isLowQualityPdfText(mojibake)).toBe(true);
    expect(isLowQualityPdfText(normal)).toBe(false);
    expect(isLowQualityPdfText("")).toBe(false);
  });

  it("cleans PDF residue before text enters FTS", async () => {
    const document = await convertPdf(
      new Uint8Array([1, 2, 3]),
      { sourceId: "2.第二届破晓/乱码.pdf", fallbackTitle: "乱码" },
      () => "乱码\uE000\uFFFD正文\f下一段",
    );

    expect(document.text).toBe("乱码正文\n\n下一段");
    expect(document.wordCount).toBeGreaterThan(0);
  });

  it("keeps scanned PDFs usable when cleaning leaves no text", async () => {
    const document = await convertPdf(
      new Uint8Array([1, 2, 3]),
      { sourceId: "2.第二届破晓/扫描.pdf", fallbackTitle: "扫描" },
      () => "\uFFFD\uE000",
    );

    expect(document.text).toBe("");
    expect(document.wordCount).toBe(0);
    expect(document.layoutPreset).toBe("pdf_spread");
  });
});

describeRealFixtures("real legacy PDF extraction", () => {
  it("falls back to PDF.js when pdftotext loses the Chinese CMap", async () => {
    const relativePath = "9.第九届破晓/第九届破晓外场/外场-《太空电梯》报告体科幻实验.pdf";
    const text = await extractPdfText(
      new Uint8Array(readFileSync(join(legacySourceRoot, relativePath))),
    );

    const compact = text.replace(/\s+/gu, "");
    expect(compact).toContain("《太空电梯》是一次笔者用官方绝密报告重构科幻叙事的创作尝试");
    expect(compact).toContain("注意：本文后续可能有正式出版需求");
    expect(isLowQualityPdfText(text)).toBe(false);
    expect(text).not.toContain("\f");
  }, 60_000);

  it("keeps a normal PDF body while replacing form feeds", async () => {
    const relativePath = "10.第十届破晓/第十届破晓第一轮/《北纬零度的冰山》.pdf";
    const text = await extractPdfText(
      new Uint8Array(readFileSync(join(legacySourceRoot, relativePath))),
    );

    expect(text).toContain("向阳的奶油最易融化");
    expect(text).toContain("平静小岛上的人们一觉醒来");
    expect(text).not.toContain("\f");
  }, 60_000);
});
