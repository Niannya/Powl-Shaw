/** TXT：UTF-8 / GB18030 自动识别，按段落生成 HTML 并做 PII 脱敏。 */
import { ConversionError } from "../errors.js";
import { applyParagraphLanguages, escapeHtml, mergePiiReports, redactPii } from "../pii.js";
import { countWords, normalizeWhitespace, truncateChars } from "../text.js";
import type { ConvertedDocument } from "./docx.js";

export interface TxtDecodeResult {
  readonly text: string;
  readonly encoding: "utf-8" | "gb18030";
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function decodeTextBuffer(buffer: Uint8Array): TxtDecodeResult {
  try {
    const utf8 = stripBom(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
    return { text: utf8, encoding: "utf-8" };
  } catch {
    const gb = stripBom(new TextDecoder("gb18030").decode(buffer));
    return { text: gb, encoding: "gb18030" };
  }
}

function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/u)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
    .map((paragraph) => {
      const escaped = escapeHtml(paragraph).replace(/\n/gu, "<br />");
      return applyParagraphLanguages(`<p>${escaped}</p>`);
    })
    .join("\n");
}

export interface TxtOptions {
  readonly sourceId: string;
  readonly fallbackTitle: string;
}

export function convertTxt(buffer: Uint8Array, options: TxtOptions): ConvertedDocument {
  const decoded = decodeTextBuffer(buffer);
  const normalized = normalizeWhitespace(decoded.text);
  if (countWords(normalized) === 0) {
    throw new ConversionError("empty_document", `TXT 无有效正文: ${options.sourceId}`);
  }
  const redacted = redactPii(normalized, options.sourceId);
  const htmlRedacted = redactPii(textToHtml(redacted.text), options.sourceId);
  const report = mergePiiReports([redacted.report, htmlRedacted.report]);
  return {
    html: htmlRedacted.text,
    title: truncateChars(options.fallbackTitle, 120),
    wordCount: countWords(redacted.text),
    layoutPreset: "classic_book",
    piiFindings: report.findings,
    text: redacted.text,
    report,
  };
}
