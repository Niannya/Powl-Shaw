/** 文本启发式：字数统计、段落语言分类、标题/摘要清理。 */
import { classifyParagraphLang } from "./pii.js";

/**
 * 清理提取器可能留下的控制字符、私用区与替换字符。
 * form-feed 是 PDF 的页分隔符，保留为段落分隔而不是直接删除。
 */
export function cleanExtractedText(input: string): string {
  return input
    .replace(/\r\n?/gu, "\n")
    .replace(/\u000C/gu, "\n\n")
    .replace(/[\u0000-\u0008\u000B\u000E-\u001F\u007F-\u009F]/gu, "")
    .replace(/[\uE000-\uF8FF]/gu, "")
    .replace(/\uFFFD/gu, "");
}

export function normalizeWhitespace(input: string): string {
  return cleanExtractedText(input)
    .replace(/[\u00a0\u3000]/gu, " ")
    .replace(/[ \t]+/gu, " ")
    .replace(/ *\n */gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function countWords(text: string): number {
  const cjk = text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/gu)?.length ?? 0;
  const latin = text.match(/[A-Za-z0-9]+(?:['’_-][A-Za-z0-9]+)*/gu)?.length ?? 0;
  return cjk + latin;
}

export function firstNonEmptyLine(text: string, maxLength = 80): string | null {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length > 0 && trimmed.length <= maxLength) return trimmed;
  }
  return null;
}

export function truncateChars(text: string, maxLength: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxLength) return text;
  return `${chars.slice(0, maxLength).join("")}…`;
}

export interface ParagraphLike {
  readonly text: string;
  readonly isTextbox: boolean;
  readonly isMath: boolean;
  readonly isFootnote: boolean;
  readonly isHeading: boolean;
}

/** 段落语言：纯英文/拉丁文段落加 `lang`，其余中文不加。 */
export function paragraphLanguage(text: string): "en" | "und" | null {
  return classifyParagraphLang(text);
}
