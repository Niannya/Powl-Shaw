import { epubWordCount, sanitizeEpubHtml, type EpubChapter } from "./epub-splitter.ts";

/**
 * Plain-text (`.txt`) and Markdown (`.md`) book splitter for co-reading (`07 §4 R2`).
 * - Detects UTF-8 BOM, UTF-16LE/BE BOM, strict UTF-8, and falls back to GB18030.
 * - Splits chapters on Markdown headings (`#`–`###`) or common CJK / English chapter markers.
 * - Produces sanitized HTML5 paragraphs with zero raw HTML pass-through.
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Decodes text bytes using BOM detection, strict UTF-8, then GB18030 fallback. */
export function decodeBookTextBytes(bytes: Uint8Array): string {
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}

/** Rejects binary payloads masquerading as plain text / Markdown. */
export function isReadableTextPayload(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) return false;
  // UTF-16 BOM files legitimately contain 0x00 bytes.
  const hasUtf16Bom =
    bytes.byteLength >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
  if (hasUtf16Bom) return true;

  const probeLen = Math.min(bytes.byteLength, 8192);
  let controlCount = 0;
  for (let i = 0; i < probeLen; i += 1) {
    const b = bytes[i]!;
    if (b === 0x00) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) controlCount += 1;
  }
  return controlCount / probeLen < 0.02;
}

const CJK_CHAPTER_HEADING =
  /^(?:第\s*[零一二三四五六七八九十百千万〇两0-9]{1,8}\s*[章回节卷部篇幕话集](?:[\s　:：·—\-、.].{0,48})?|(?:序章|序言|前言|引言|导言|楔子|引子|尾声|后记|跋|番外|附录|终章|结语)(?:[\s　:：·—\-].{0,40})?|(?:卷|章|节)\s*[一二三四五六七八九十百0-9]{1,5}(?:[\s　:：·—\-].{0,40})?)$/u;

const LATIN_CHAPTER_HEADING =
  /^(?:Chapter|CHAPTER|Part|PART|Book|BOOK|Prologue|PROLOGUE|Epilogue|EPILOGUE|Act|ACT)\b(?:\s+(?:[0-9]{1,4}|[IVXLCDM]{1,8}))?(?:[\s:：.—\-].{0,48})?$/u;

const MARKDOWN_HEADING = /^(#{1,3})\s+(.+?)\s*#*$/u;

function matchChapterHeading(
  line: string,
  prevBlank: boolean,
  isMarkdown: boolean,
): { title: string; level: number } | null {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.length > 72) return null;

  if (isMarkdown) {
    const md = MARKDOWN_HEADING.exec(trimmed);
    if (md) {
      const level = md[1]?.length ?? 1;
      const title = (md[2] ?? "").trim();
      if (title.length > 0 && title.length <= 64) {
        return { title, level };
      }
    }
  }

  // Require blank line (or start of file) before plain-text headings to avoid mid-dialogue false splits.
  if (!prevBlank) return null;
  if (/[，,；;！？!?”"」』]$/.test(trimmed)) return null;
  if (trimmed.endsWith("。") && trimmed.length > 24) return null;

  if (CJK_CHAPTER_HEADING.test(trimmed) || LATIN_CHAPTER_HEADING.test(trimmed)) {
    return { title: trimmed.replace(/\s+/gu, " "), level: 1 };
  }
  return null;
}

function renderInlineMarkdown(line: string): string {
  let out = escapeHtml(line);
  out = out.replace(/\*\*([^*]+)\*\*/gu, "<strong>$1</strong>");
  out = out.replace(/(?<!\*)\*([^*]+)\*(?!\*)/gu, "<em>$1</em>");
  out = out.replace(/`([^`]+)`/gu, "<code>$1</code>");
  return out;
}

function linesToHtml(lines: readonly string[], isMarkdown: boolean): string {
  const blocks: string[] = [];
  let paragraphLines: string[] = [];
  let quoteLines: string[] = [];
  let listItems: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    if (isMarkdown) {
      blocks.push(`<p>${paragraphLines.map(renderInlineMarkdown).join("<br />")}</p>`);
    } else {
      for (const line of paragraphLines) {
        blocks.push(`<p>${escapeHtml(line)}</p>`);
      }
    }
    paragraphLines = [];
  };

  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    blocks.push(
      `<blockquote>${quoteLines.map((l) => `<p>${isMarkdown ? renderInlineMarkdown(l) : escapeHtml(l)}</p>`).join("")}</blockquote>`,
    );
    quoteLines = [];
  };

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push(
      `<ul>${listItems.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join("")}</ul>`,
    );
    listItems = [];
  };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      flushParagraph();
      flushQuote();
      flushList();
      continue;
    }

    if (isMarkdown) {
      if (/^(?:---+|\*\*\*+|___+)$/u.test(trimmed)) {
        flushParagraph();
        flushQuote();
        flushList();
        blocks.push("<hr />");
        continue;
      }
      const subHeading = /^(#{1,6})\s+(.+?)\s*#*$/u.exec(trimmed);
      if (subHeading) {
        flushParagraph();
        flushQuote();
        flushList();
        const level = Math.min(6, Math.max(2, subHeading[1]!.length));
        blocks.push(`<h${level}>${renderInlineMarkdown(subHeading[2]!.trim())}</h${level}>`);
        continue;
      }
      if (trimmed.startsWith(">")) {
        flushParagraph();
        flushList();
        quoteLines.push(trimmed.replace(/^>\s?/u, ""));
        continue;
      }
      const ul = /^[-*+]\s+(.+)$/u.exec(trimmed);
      if (ul) {
        flushParagraph();
        flushQuote();
        listItems.push(ul[1]!.trim());
        continue;
      }
    } else if (/^[—\-=*·•]{3,}$/u.test(trimmed)) {
      flushParagraph();
      blocks.push("<hr />");
      continue;
    }

    flushQuote();
    flushList();
    paragraphLines.push(trimmed);
  }

  flushParagraph();
  flushQuote();
  flushList();

  return sanitizeEpubHtml(blocks.join("\n"));
}

export function splitTextBook(
  bytes: Uint8Array,
  options: { readonly isMarkdown?: boolean; readonly fallbackTitle?: string } = {},
): EpubChapter[] {
  if (!isReadableTextPayload(bytes)) {
    throw new Error("Uploaded text file is empty or contains unreadable binary data");
  }
  const isMarkdown = options.isMarkdown ?? false;
  const normalized = decodeBookTextBytes(bytes).replace(/\r\n?/g, "\n").trim();
  if (normalized.length === 0) {
    throw new Error("Uploaded text file has no readable content");
  }

  const lines = normalized.split("\n");

  // For Markdown, choose the shallowest heading level that appears >= 2 times (prefer # or ##).
  let mdSplitLevel: number | null = null;
  if (isMarkdown) {
    const counts = new Map<number, number>();
    for (const line of lines) {
      const m = MARKDOWN_HEADING.exec(line.trim());
      if (m) {
        const lvl = m[1]!.length;
        counts.set(lvl, (counts.get(lvl) ?? 0) + 1);
      }
    }
    for (const lvl of [1, 2, 3]) {
      if ((counts.get(lvl) ?? 0) >= 2) {
        mdSplitLevel = lvl;
        break;
      }
    }
    if (mdSplitLevel === null) {
      for (const lvl of [1, 2, 3]) {
        if ((counts.get(lvl) ?? 0) >= 1) {
          mdSplitLevel = lvl;
          break;
        }
      }
    }
  }

  const rawChapters: Array<{ title: string; lines: string[] }> = [];
  let currentTitle: string | null = null;
  let currentLines: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const prevBlank = i === 0 || (lines[i - 1]?.trim().length ?? 0) === 0;
    const match = matchChapterHeading(line, prevBlank, isMarkdown);
    const isSplitHeading =
      match !== null && (!isMarkdown || mdSplitLevel === null || match.level <= mdSplitLevel);

    if (isSplitHeading) {
      if (currentLines.some((l) => l.trim().length > 0)) {
        rawChapters.push({
          title:
            currentTitle ?? (rawChapters.length === 0 ? "序" : `第${rawChapters.length + 1}章`),
          lines: currentLines,
        });
      }
      currentTitle = match.title;
      currentLines = [];
      continue;
    }
    currentLines.push(line);
  }

  if (currentLines.some((l) => l.trim().length > 0)) {
    rawChapters.push({
      title:
        currentTitle ??
        options.fallbackTitle ??
        (rawChapters.length === 0 ? "正文" : `第${rawChapters.length + 1}章`),
      lines: currentLines,
    });
  }

  const chapters: EpubChapter[] = [];
  for (const item of rawChapters) {
    const html = linesToHtml(item.lines, isMarkdown);
    if (epubWordCount(html) === 0) continue;
    chapters.push({
      index: chapters.length + 1,
      title: item.title.slice(0, 120),
      html,
      images: [],
    });
  }

  if (chapters.length === 0) {
    throw new Error("Uploaded text file contains no readable chapters");
  }
  return chapters;
}
