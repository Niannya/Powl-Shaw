import type { ReadingFont } from "@powlshaw/contracts";
import {
  ensureReadingFontReadyForText,
  extractCustomFontId,
  resolveReadingFontStack,
} from "./reading-fonts";

export type ExcerptCardStyle = "washi" | "vermilion" | "inkstone" | "celadon";

export interface ExcerptCardInput {
  readonly quoteText: string;
  readonly noteText?: string | null;
  readonly noteAuthor?: string | null;
  readonly sourceTitle: string;
  readonly sourceAuthor: string;
  readonly chapterTitle?: string | null;
  readonly sourceKind: "reading_book" | "work";
  /** Optional custom colophon brand tag (e.g. `POWLSHAW · 随笔`). */
  readonly brandLabel?: string | null;
  /** Only provided for revealed, publicly published original works. */
  readonly publicUrlLabel?: string | null;
  readonly dateLabel?: string | null;
  readonly style: ExcerptCardStyle;
  readonly includeNote: boolean;
  readonly includeChapter: boolean;
  readonly includeMeta: boolean;
  readonly includePublicUrl: boolean;
  /** When true, render excerpt quote body using `readingFont` (including built-in OFL & local custom fonts). */
  readonly followReadingFont?: boolean;
  readonly readingFont?: ReadingFont | null;
  /** Optional 2-em first-line paragraph indentation for prose paragraphs. */
  readonly firstLineIndent?: boolean;
}

export const READING_BOOK_EXCERPT_MAX_CHARS = 900;
export const WORK_EXCERPT_MAX_CHARS = 1500;

export function getExcerptMaxChars(sourceKind: "reading_book" | "work"): number {
  return sourceKind === "reading_book" ? READING_BOOK_EXCERPT_MAX_CHARS : WORK_EXCERPT_MAX_CHARS;
}

const MAX_SAFE_CANVAS_PIXELS = 14_000_000;
const MAX_SAFE_CANVAS_HEIGHT = 12_000;

function pickSafeDpr(logicalWidth: number, logicalHeight: number): number {
  const area = Math.max(1, logicalWidth * logicalHeight);
  if (area * 4 <= MAX_SAFE_CANVAS_PIXELS) return 2;
  if (area * 2.25 <= MAX_SAFE_CANVAS_PIXELS) return 1.5;
  return 1;
}

export interface ExcerptCardRenderSummary {
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly truncated: boolean;
}

const FONT_DISPLAY =
  '"PS-CJK-Punct-Display", "Newsreader", "Source Han Serif SC", "Noto Serif SC", Georgia, serif';
const FONT_BODY =
  '"PS-CJK-Punct-Body", "Newsreader", "Source Han Serif SC", "Noto Serif SC", Georgia, serif';
const FONT_MARGINALIA =
  '"PS-CJK-Punct-Fangsong", "Newsreader Italic", "Zhuque Fangsong", "STFangsong", "FangSong", "Noto Serif SC", serif';
const FONT_UI =
  'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
const FONT_MONO = '"JetBrains Mono", ui-monospace, monospace';

export interface ExcerptCardPalette {
  readonly outerBg: string;
  readonly cardBg: string;
  readonly noteBg: string;
  readonly inkPrimary: string;
  readonly inkSecondary: string;
  readonly inkMuted: string;
  readonly noteAuthorInk: string;
  readonly accent: string;
  readonly accentInk: string;
  readonly borderHair: string;
  readonly borderStrong: string;
}

export const EXCERPT_CARD_PALETTES: Readonly<Record<ExcerptCardStyle, ExcerptCardPalette>> = {
  washi: {
    outerBg: "#F4F2EC",
    cardBg: "#FFFFFF",
    noteBg: "#F8F7F3",
    inkPrimary: "#1B1A18",
    inkSecondary: "#53504A",
    inkMuted: "#6B675F",
    noteAuthorInk: "#53504A",
    accent: "#B2342C",
    accentInk: "#9E2A22",
    borderHair: "#E2DFD8",
    borderStrong: "#807B73",
  },
  vermilion: {
    outerBg: "#F6F1EC",
    cardBg: "#FFFFFF",
    noteBg: "#FAF4F3",
    inkPrimary: "#1E1917",
    inkSecondary: "#544C47",
    inkMuted: "#6F655F",
    noteAuthorInk: "#544C47",
    accent: "#B2342C",
    accentInk: "#9E2A22",
    borderHair: "#E6CBC8",
    borderStrong: "#B2342C",
  },
  inkstone: {
    outerBg: "#121110",
    cardBg: "#1C1A18",
    noteBg: "#23201D",
    inkPrimary: "#EBE6DD",
    inkSecondary: "#BFB8AC",
    inkMuted: "#9C9488",
    noteAuthorInk: "#BFB8AC",
    accent: "#CC6258",
    accentInk: "#F09F95",
    borderHair: "#34302B",
    borderStrong: "#7E786E",
  },
  celadon: {
    outerBg: "#EDF3F1",
    cardBg: "#FFFFFF",
    noteBg: "#F4F8F6",
    inkPrimary: "#18201E",
    inkSecondary: "#4B5955",
    inkMuted: "#5B6B67",
    noteAuthorInk: "#4B5955",
    accent: "#2B665B",
    accentInk: "#24574E",
    borderHair: "#D5E1DD",
    borderStrong: "#35786C",
  },
};

const NO_LINE_START = new Set([..."，。、；：？！…—―·》」』）】”’.,;:!?)]}%"]);
const NO_LINE_END = new Set([..."《「『（【“‘(["]);

export interface WrappedExcerptLine {
  readonly text: string;
  readonly isSpacer: boolean;
  readonly indentPx: number;
}

export function clampExcerptText(
  raw: string,
  sourceKind: "reading_book" | "work",
): { readonly text: string; readonly truncated: boolean; readonly limit: number } {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  const limit = getExcerptMaxChars(sourceKind);
  const chars = Array.from(normalized);
  if (chars.length <= limit) return { text: normalized, truncated: false, limit };
  return {
    text: `${chars
      .slice(0, limit - 1)
      .join("")
      .trimEnd()}…`,
    truncated: true,
    limit,
  };
}

function clampByCodePoints(raw: string, maxChars: number): string {
  const chars = Array.from(raw);
  if (chars.length <= maxChars) return raw;
  return `${chars
    .slice(0, maxChars - 1)
    .join("")
    .trimEnd()}…`;
}

function tokenizeLineForWrap(line: string): string[] {
  const rawTokens: string[] = [];
  const pattern = /[A-Za-z0-9]+(?:[._:/-][A-Za-z0-9]+)*|\s+|./gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(line)) !== null) {
    rawTokens.push(match[0]);
  }
  // Group consecutive closing punctuation (e.g. `。”`, `》，`) and consecutive opening brackets (`《“`)
  // as atomic tokens so kinsoku rules never split a paired punctuation cluster across lines.
  const grouped: string[] = [];
  for (const tok of rawTokens) {
    const prev = grouped[grouped.length - 1];
    if (prev && isClosingPunctToken(prev) && isClosingPunctToken(tok)) {
      grouped[grouped.length - 1] = prev + tok;
    } else if (prev && isOpeningPunctToken(prev) && isOpeningPunctToken(tok)) {
      grouped[grouped.length - 1] = prev + tok;
    } else {
      grouped.push(tok);
    }
  }
  return grouped;
}

function isClosingPunctToken(token: string): boolean {
  if (!token) return false;
  for (const ch of Array.from(token)) {
    if (!NO_LINE_START.has(ch)) return false;
  }
  return true;
}

function isOpeningPunctToken(token: string): boolean {
  if (!token) return false;
  for (const ch of Array.from(token)) {
    if (!NO_LINE_END.has(ch)) return false;
  }
  return true;
}

/**
 * Token-preserving Kinsoku + Oidashi CJK/Latin line wrapper:
 * - Never splits intact Latin words or digits during Oidashi pullback (`2026。`, `ABCD。`)
 * - Keeps consecutive closing punctuation (`。”`) and opening brackets (`《“`) intact
 * - Guarantees NO line overflows `maxWidth + hangTolerance` even for extra-long unbroken tokens/URLs
 * - Supports optional 2-em first-line indentation per paragraph
 */
export function wrapKinsokuLines(
  measureWidth: (text: string) => number,
  text: string,
  maxWidth: number,
  options?: { readonly firstLineIndentPx?: number; readonly hangTolerancePx?: number },
): WrappedExcerptLine[] {
  const firstIndent = Math.max(0, options?.firstLineIndentPx ?? 0);
  const hangTolerance = options?.hangTolerancePx ?? 16;
  const result: WrappedExcerptLine[] = [];
  const rawLines = text.split("\n");

  for (let i = 0; i < rawLines.length; i += 1) {
    const trimmed = rawLines[i]?.trim() ?? "";
    if (!trimmed) {
      if (result.length > 0 && !result[result.length - 1]!.isSpacer) {
        result.push({ text: "", isSpacer: true, indentPx: 0 });
      }
      continue;
    }

    const paragraphStart = result.length;
    const tokens = tokenizeLineForWrap(trimmed);
    let curTokens: string[] = [];
    let isFirstLineOfParagraph = true;
    const currentIndent = () => (isFirstLineOfParagraph ? firstIndent : 0);
    const currentLimit = () => Math.max(40, maxWidth - currentIndent());

    const pushLine = (lineText: string) => {
      const cleaned = lineText.trimEnd();
      if (!cleaned) return;
      result.push({
        text: cleaned,
        isSpacer: false,
        indentPx: currentIndent(),
      });
      isFirstLineOfParagraph = false;
    };

    const appendOverwideText = (oversized: string) => {
      let chunk = "";
      for (const ch of Array.from(oversized)) {
        const limit = currentLimit();
        if (chunk.length > 0 && measureWidth(chunk + ch) > limit) {
          pushLine(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      if (chunk.length > 0) {
        curTokens = [chunk];
      }
    };

    const placeTokenOnFreshLine = (token: string) => {
      if (/^\s+$/.test(token)) {
        curTokens = [];
        return;
      }
      const limit = currentLimit();
      if (measureWidth(token) > limit && Array.from(token).length > 1) {
        curTokens = [];
        appendOverwideText(token);
      } else {
        curTokens = [token];
      }
    };

    for (let t = 0; t < tokens.length; t += 1) {
      const token = tokens[t]!;
      if (curTokens.length === 0 && /^\s+$/.test(token)) continue;

      const limit = currentLimit();
      const currentText = curTokens.join("");
      const candidate = currentText + token;

      if (curTokens.length === 0) {
        placeTokenOnFreshLine(token);
        continue;
      }

      if (measureWidth(candidate) <= limit) {
        curTokens.push(token);
        continue;
      }

      // Overflow branch
      if (isClosingPunctToken(token)) {
        if (measureWidth(candidate) <= limit + hangTolerance) {
          pushLine(candidate);
          curTokens = [];
          continue;
        }
        // Oidashi (推落): pull back whole trailing token(s) so Latin/digit tokens stay intact
        // and the remaining line never ends with an opening bracket (`《`, `“`).
        const carried: string[] = [token];
        while (curTokens.length > 1) {
          const popped = curTokens.pop()!;
          carried.unshift(popped);
          if (curTokens.length > 0 && !isOpeningPunctToken(curTokens[curTokens.length - 1]!)) {
            break;
          }
        }
        // Also pull any remaining trailing opening brackets off the previous line.
        while (curTokens.length > 1 && isOpeningPunctToken(curTokens[curTokens.length - 1]!)) {
          carried.unshift(curTokens.pop()!);
        }
        const leftText = curTokens.join("").trimEnd();
        const carriedText = carried.join("");
        if (leftText.length > 0 && measureWidth(carriedText) <= currentLimit() + hangTolerance) {
          pushLine(leftText);
          placeTokenOnFreshLine(carriedText);
          continue;
        }
        // If pulling back cannot fit cleanly, flush current line and wrap the carried run safely.
        if (leftText.length > 0) {
          pushLine(leftText);
          placeTokenOnFreshLine(carriedText);
          continue;
        }
        curTokens = [];
        appendOverwideText(candidate);
        continue;
      }

      // Regular token overflow: pull back any trailing opening brackets (`《`, `「`, `“`) so they
      // stay attached to the following token on the new line.
      const carriedOpeners: string[] = [];
      while (curTokens.length > 0 && isOpeningPunctToken(curTokens[curTokens.length - 1]!)) {
        carriedOpeners.unshift(curTokens.pop()!);
      }
      if (curTokens.length > 0) {
        pushLine(curTokens.join(""));
        const combined = carriedOpeners.join("") + (/^\s+$/.test(token) ? "" : token);
        placeTokenOnFreshLine(combined);
      } else {
        // The entire line consisted only of opening brackets (e.g. `《` + 80-char English title):
        // keep openers attached to the token and wrap cleanly across lines.
        const combined = carriedOpeners.join("") + (/^\s+$/.test(token) ? "" : token);
        appendOverwideText(combined);
      }
    }

    if (curTokens.length > 0) {
      pushLine(curTokens.join(""));
    }

    // A closing book title mark still leaves just one visible Han character.
    const last = result.at(-1);
    const previous = result.at(-2);
    if (result.length - paragraphStart < 2 || !previous || !last) continue;
    if (!/^\p{Script=Han}》?$/u.test(last.text)) continue;
    const chars = Array.from(
      new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(previous.text),
      (part) => part.segment,
    );
    if (chars.length < 4) continue;
    const pulled = chars.pop()!;
    const remaining = chars.join("");
    // Preserve atomic Latin tokens, paired punctuation and the previous line's kinsoku.
    if (
      isClosingPunctToken(pulled) ||
      isOpeningPunctToken(chars.at(-1)!) ||
      tokenizeLineForWrap(previous.text).at(-1) !== pulled ||
      remaining.endsWith(" ") ||
      measureWidth(pulled + last.text) > currentLimit()
    )
      continue;
    result[result.length - 2] = { ...previous, text: remaining };
    result[result.length - 1] = { ...last, text: pulled + last.text };
  }

  while (result.length > 0 && result[result.length - 1]!.isSpacer) {
    result.pop();
  }
  return result;
}

function wrapBoundedLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const wrapped = wrapKinsokuLines((s) => ctx.measureText(s).width, text, maxWidth, {
    hangTolerancePx: 0,
  }).filter((line) => !line.isSpacer);
  if (wrapped.length <= maxLines) {
    return wrapped.map((l) => l.text);
  }
  const kept = wrapped.slice(0, maxLines).map((l) => l.text);
  let last = kept[maxLines - 1] ?? "";
  while (Array.from(last).length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
    last = Array.from(last).slice(0, -1).join("");
  }
  kept[maxLines - 1] = `${last.trimEnd()}…`;
  return kept;
}

/**
 * Draws a bilingual label like `POWLSHAW · 共读` aligned to the right edge by splitting
 * Latin/ASCII runs (`FONT_MONO`) from CJK runs (`FONT_UI`, strictly `>= 12px` Layer 0 compliant).
 */
function drawRightAlignedBilingualText(
  ctx: CanvasRenderingContext2D,
  text: string,
  rightX: number,
  baselineY: number,
  color: string,
  latinFontSize = 11,
): void {
  const segments = text.match(/[A-Za-z0-9.\-_/ ]+|[^A-Za-z0-9.\-_/ ]+/gu) ?? [text];
  const cjkFontSize = Math.max(12, latinFontSize + 1);
  const measured = segments.map((seg) => {
    const isAsciiOnly = /^[\x20-\x7e]+$/.test(seg);
    const font = isAsciiOnly
      ? `400 ${latinFontSize}px ${FONT_MONO}`
      : `500 ${cjkFontSize}px ${FONT_UI}`;
    ctx.font = font;
    return { seg, font, width: ctx.measureText(seg).width };
  });
  const totalWidth = measured.reduce((sum, item) => sum + item.width, 0);
  let x = rightX - totalWidth;
  ctx.fillStyle = color;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (const item of measured) {
    ctx.font = item.font;
    ctx.fillText(item.seg, x, baselineY);
    x += item.width;
  }
}

function drawHorizontalCard(
  canvas: HTMLCanvasElement,
  input: ExcerptCardInput,
  quote: string,
  initialTruncated: boolean,
): ExcerptCardRenderSummary {
  const palette = EXCERPT_CARD_PALETTES[input.style];
  const logicalWidth = 560;
  const outerPad = 24;
  const cardX = outerPad;
  const cardW = logicalWidth - outerPad * 2;
  const innerPadX = input.style === "vermilion" ? 42 : 36;
  const innerPadTop = input.style === "vermilion" ? 40 : 34;
  const innerPadBottom = 28;
  const contentW = cardW - innerPadX * 2;
  const quoteMaxW = input.style === "celadon" ? contentW - 18 : contentW;

  const activeFont =
    input.followReadingFont && input.readingFont
      ? resolveReadingFontStack(input.readingFont, "canvas")
      : { family: FONT_BODY, loadTarget: null, loadFamilies: [], opticalScale: 1 };

  canvas.width = logicalWidth * 2;
  canvas.height = 420 * 2;
  const measureCtx = canvas.getContext("2d");
  if (!measureCtx) throw new Error("Canvas 2D context unavailable");

  const quoteCharCount = Array.from(quote).length;
  const baseQuoteSize =
    quoteCharCount > 900
      ? 15
      : quoteCharCount > 500
        ? 16
        : quoteCharCount > 240
          ? 17
          : quoteCharCount > 120
            ? 19
            : 21;
  const quoteFontSize = Math.round(baseQuoteSize * activeFont.opticalScale * 10) / 10;
  const quoteLineHeight = Math.round(quoteFontSize * 1.84);
  const firstLineIndentPx = input.firstLineIndent ? Math.round(quoteFontSize * 2) : 0;

  measureCtx.font = `400 ${quoteFontSize}px ${activeFont.family}`;
  let quoteLines = wrapKinsokuLines((s) => measureCtx.measureText(s).width, quote, quoteMaxW, {
    firstLineIndentPx,
  });

  const rawNote = input.includeNote && input.noteText ? input.noteText.trim() : "";
  const trimmedNote =
    input.sourceKind === "reading_book"
      ? clampByCodePoints(rawNote, 280)
      : clampByCodePoints(rawNote, 600);
  const noteFontSize = 14.5;
  const noteLineHeight = 26;
  let noteLines: WrappedExcerptLine[] = [];
  if (trimmedNote.length > 0) {
    measureCtx.font = `400 ${noteFontSize}px ${FONT_MARGINALIA}`;
    noteLines = wrapKinsokuLines(
      (s) => measureCtx.measureText(s).width,
      trimmedNote,
      contentW - 32,
    );
  }

  // Measure non-squashed wrapped footer metadata
  const sourceLine = input.sourceAuthor.trim()
    ? `《${input.sourceTitle}》 · ${input.sourceAuthor.trim()}`
    : `《${input.sourceTitle}》`;
  measureCtx.font = `500 15px ${FONT_DISPLAY}`;
  const sourceLines = wrapBoundedLines(measureCtx, sourceLine, contentW, 2);

  const chapterText =
    input.includeChapter && input.chapterTitle?.trim() ? input.chapterTitle.trim() : "";
  measureCtx.font = `500 12.5px ${FONT_UI}`;
  const chapterLines = chapterText ? wrapBoundedLines(measureCtx, chapterText, contentW, 2) : [];

  const urlText =
    input.includePublicUrl && input.sourceKind === "work" && input.publicUrlLabel?.trim()
      ? input.publicUrlLabel.trim()
      : "";
  measureCtx.font = `400 11px ${FONT_MONO}`;
  const urlLines = urlText ? wrapBoundedLines(measureCtx, urlText, contentW, 1) : [];

  const headerZoneH = input.style === "vermilion" ? 48 : input.style === "celadon" ? 36 : 32;
  const footerMetaH =
    sourceLines.length * 23 +
    chapterLines.length * 20 +
    (urlLines.length > 0 ? 18 : 0) +
    (input.includeMeta ? 28 : 4);
  const footerZoneH = 18 + footerMetaH;

  // Enforce strict safe canvas height so dense multi-line excerpts never blow mobile WebView pixel budgets.
  const maxBodyBudgetH =
    MAX_SAFE_CANVAS_HEIGHT -
    outerPad * 2 -
    innerPadTop -
    headerZoneH -
    30 -
    footerZoneH -
    innerPadBottom;
  let truncated = initialTruncated;

  const measureNoteHeight = (lines: readonly WrappedExcerptLine[]) => {
    if (lines.length === 0) return 0;
    const textH = lines.reduce((sum, l) => sum + (l.isSpacer ? 12 : noteLineHeight), 0);
    return 16 + textH + (input.noteAuthor?.trim() ? 24 : 0) + 14;
  };
  const measureQuoteHeight = (lines: readonly WrappedExcerptLine[]) =>
    lines.reduce(
      (sum, l) => sum + (l.isSpacer ? Math.round(quoteLineHeight * 0.6) : quoteLineHeight),
      0,
    );

  // Cap note lines first if overly tall (at most 28% of body budget when quote is also long)
  if (noteLines.length > 0 && measureNoteHeight(noteLines) > Math.round(maxBodyBudgetH * 0.35)) {
    const capped: WrappedExcerptLine[] = [];
    let used = 0;
    const noteCap = Math.round(maxBodyBudgetH * 0.3);
    for (const l of noteLines) {
      const h = l.isSpacer ? 12 : noteLineHeight;
      if (used + h > noteCap && capped.length > 0) {
        truncated = true;
        break;
      }
      capped.push(l);
      used += h;
    }
    if (capped.length > 0 && !capped[capped.length - 1]!.isSpacer) {
      const last = capped[capped.length - 1]!;
      capped[capped.length - 1] = { ...last, text: `${last.text.replace(/…$/, "")}…` };
    }
    noteLines = capped;
  }

  let noteBlockHeight = measureNoteHeight(noteLines);
  const maxQuoteBudgetH = Math.max(
    quoteLineHeight * 4,
    maxBodyBudgetH - (noteBlockHeight > 0 ? 22 + noteBlockHeight : 0),
  );
  if (measureQuoteHeight(quoteLines) > maxQuoteBudgetH) {
    const capped: WrappedExcerptLine[] = [];
    let used = 0;
    for (const l of quoteLines) {
      const h = l.isSpacer ? Math.round(quoteLineHeight * 0.6) : quoteLineHeight;
      if (used + h > maxQuoteBudgetH && capped.length > 0) {
        truncated = true;
        break;
      }
      capped.push(l);
      used += h;
    }
    while (capped.length > 0 && capped[capped.length - 1]!.isSpacer) capped.pop();
    if (capped.length > 0) {
      const last = capped[capped.length - 1]!;
      capped[capped.length - 1] = { ...last, text: `${last.text.replace(/…$/, "")}…` };
    }
    quoteLines = capped;
  }

  const quoteBlockHeight = measureQuoteHeight(quoteLines);
  noteBlockHeight = measureNoteHeight(noteLines);
  const bodyNeededH = quoteBlockHeight + (noteBlockHeight > 0 ? 22 + noteBlockHeight : 0);
  const minCardH = quoteCharCount <= 120 && noteBlockHeight === 0 ? 390 : 420;
  const cardH = Math.max(
    minCardH,
    innerPadTop + headerZoneH + bodyNeededH + 30 + footerZoneH + innerPadBottom,
  );
  const logicalHeight = Math.min(MAX_SAFE_CANVAS_HEIGHT, cardH + outerPad * 2);
  const safeDpr = pickSafeDpr(logicalWidth, logicalHeight);

  canvas.width = Math.round(logicalWidth * safeDpr);
  canvas.height = Math.round(logicalHeight * safeDpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  ctx.save();
  ctx.scale(safeDpr, safeDpr);

  // Outer paper/inkstone margin
  ctx.fillStyle = palette.outerBg;
  ctx.fillRect(0, 0, logicalWidth, logicalHeight);

  // Card sheet
  const cardY = outerPad;
  const effectiveCardH = logicalHeight - outerPad * 2;
  ctx.fillStyle = palette.cardBg;
  ctx.fillRect(cardX, cardY, cardW, effectiveCardH);

  // Hairline border
  ctx.strokeStyle = palette.borderHair;
  ctx.lineWidth = 1;
  ctx.strokeRect(cardX + 0.5, cardY + 0.5, cardW - 1, effectiveCardH - 1);

  // Distinct style-specific top/frame architecture
  if (input.style === "vermilion") {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(cardX, cardY, cardW, 3);
    ctx.strokeStyle = palette.borderHair;
    ctx.strokeRect(cardX + 9.5, cardY + 10.5, cardW - 19, effectiveCardH - 20);
  } else if (input.style === "inkstone") {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(cardX, cardY, cardW, 2);
    ctx.fillStyle = "#292623";
    ctx.fillRect(cardX + 1, cardY + 2, cardW - 2, 1);
  } else if (input.style === "celadon") {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(cardX, cardY, cardW, 2.5);
  } else {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(cardX, cardY, cardW, 2);
  }

  const contentX = cardX + innerPadX;
  const headerY = cardY + innerPadTop;
  const excerptEnglishTag = input.sourceKind === "reading_book" ? "SHARED EXCERPT" : "EXCERPT";

  // Top Header per style (keeping refined English tags across all 4 styles)
  if (input.style === "vermilion") {
    ctx.font = `400 44px ${FONT_DISPLAY}`;
    ctx.fillStyle = palette.accent;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("“", contentX - 4, headerY - 10);
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.fillStyle = palette.accentInk;
    ctx.textAlign = "right";
    ctx.fillText(excerptEnglishTag, contentX + contentW, headerY + 4);
  } else if (input.style === "inkstone") {
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(contentX, headerY + 12);
    ctx.lineTo(contentX, headerY);
    ctx.lineTo(contentX + 12, headerY);
    ctx.stroke();
    ctx.font = `500 10.5px ${FONT_MONO}`;
    ctx.fillStyle = palette.inkMuted;
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.fillText(excerptEnglishTag, contentX + contentW, headerY + 1);
  } else if (input.style === "celadon") {
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(contentX + 3.5, headerY + 6.5, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `500 10.5px ${FONT_MONO}`;
    ctx.fillStyle = palette.accentInk;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(excerptEnglishTag, contentX + 13, headerY + 1);
    if (input.includeMeta) {
      ctx.font = `400 10.5px ${FONT_MONO}`;
      ctx.fillStyle = palette.inkMuted;
      ctx.textAlign = "right";
      ctx.fillText(
        input.dateLabel ?? new Date().toISOString().slice(0, 10),
        contentX + contentW,
        headerY + 1,
      );
    }
  } else {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(contentX, headerY + 5, 24, 1.5);
    ctx.font = `500 10.5px ${FONT_MONO}`;
    ctx.fillStyle = palette.inkMuted;
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.fillText(excerptEnglishTag, contentX + contentW, headerY);
  }

  // Optical vertical centering when short quotes sit inside `minCardH`
  const bodyZoneTop = headerY + headerZoneH;
  const footerTopY = cardY + effectiveCardH - innerPadBottom - footerZoneH;
  const availableBodyH = footerTopY - 24 - bodyZoneTop;
  const opticalOffsetY =
    availableBodyH > bodyNeededH ? Math.round((availableBodyH - bodyNeededH) * 0.42) : 0;

  let cursorY = bodyZoneTop + opticalOffsetY;
  const quoteDrawX = input.style === "celadon" ? contentX + 18 : contentX;

  // Celadon signature vertical spine line running alongside the quote block
  if (input.style === "celadon") {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(contentX, cursorY + 3, 2.5, Math.max(24, quoteBlockHeight - 8));
  }

  // Quote prose body
  ctx.font = `400 ${quoteFontSize}px ${activeFont.family}`;
  ctx.fillStyle = palette.inkPrimary;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  for (const line of quoteLines) {
    if (line.isSpacer) {
      cursorY += Math.round(quoteLineHeight * 0.6);
      continue;
    }
    ctx.fillText(line.text, quoteDrawX + line.indentPx, cursorY);
    cursorY += quoteLineHeight;
  }

  // Optional reader margin note / thought block
  if (noteLines.length > 0) {
    cursorY += 22;
    const boxY = cursorY;
    const boxH = noteBlockHeight;
    ctx.fillStyle = palette.noteBg;
    ctx.fillRect(contentX, boxY, contentW, boxH);
    ctx.fillStyle = palette.accent;
    ctx.fillRect(contentX, boxY, 2.5, boxH);
    if (input.style === "vermilion") {
      ctx.strokeStyle = palette.borderHair;
      ctx.lineWidth = 0.75;
      ctx.strokeRect(contentX + 0.5, boxY + 0.5, contentW - 1, boxH - 1);
    }

    let ny = boxY + 14;
    ctx.font = `400 ${noteFontSize}px ${FONT_MARGINALIA}`;
    ctx.fillStyle = palette.inkSecondary;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    for (const line of noteLines) {
      if (line.isSpacer) {
        ny += 12;
        continue;
      }
      ctx.fillText(line.text, contentX + 16, ny);
      ny += noteLineHeight;
    }
    if (input.noteAuthor?.trim()) {
      ctx.font = `500 12px ${FONT_UI}`;
      ctx.fillStyle = palette.noteAuthorInk;
      ctx.textAlign = "right";
      ctx.fillText(`—— ${input.noteAuthor.trim()}`, contentX + contentW - 14, ny + 4);
    }
  }

  // Footer divider (vermilion uses centered `❖` ornament; others use clean hairline)
  let fy = footerTopY;
  if (input.style === "vermilion") {
    const midX = cardX + cardW / 2;
    ctx.strokeStyle = palette.borderHair;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(contentX, fy);
    ctx.lineTo(midX - 16, fy);
    ctx.moveTo(midX + 16, fy);
    ctx.lineTo(contentX + contentW, fy);
    ctx.stroke();
    ctx.font = `400 11px ${FONT_DISPLAY}`;
    ctx.fillStyle = palette.accent;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("❖", midX, fy);
  } else {
    ctx.strokeStyle = palette.borderHair;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(contentX, fy);
    ctx.lineTo(contentX + contentW, fy);
    ctx.stroke();
  }

  fy += 16;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  // Book / work title & author (wrapped cleanly, zero horizontal squashing)
  ctx.font = `500 15px ${FONT_DISPLAY}`;
  ctx.fillStyle = palette.inkPrimary;
  for (const line of sourceLines) {
    ctx.fillText(line, contentX, fy);
    fy += 23;
  }

  if (chapterLines.length > 0) {
    ctx.font = `500 12.5px ${FONT_UI}`;
    ctx.fillStyle = palette.inkSecondary;
    for (const line of chapterLines) {
      ctx.fillText(line, contentX, fy);
      fy += 20;
    }
  }

  if (urlLines.length > 0) {
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.fillStyle = palette.inkMuted;
    ctx.fillText(urlLines[0]!, contentX, fy);
  }

  if (input.includeMeta) {
    const bottomY = cardY + effectiveCardH - innerPadBottom + 2;
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.fillStyle = palette.inkMuted;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillText(
      input.style === "celadon"
        ? "POWLSHAW · EST. 2017"
        : (input.dateLabel ?? new Date().toISOString().slice(0, 10)),
      contentX,
      bottomY,
    );
    const brandText =
      input.brandLabel?.trim() ||
      (input.sourceKind === "reading_book" ? "POWLSHAW · 共读" : "POWLSHAW · 破晓");
    drawRightAlignedBilingualText(
      ctx,
      brandText,
      contentX + contentW,
      bottomY,
      palette.accentInk,
      11,
    );
  }

  ctx.restore();
  return { logicalWidth, logicalHeight, truncated };
}

const FONT_READY_TIMEOUT_MS = 1800;
const MAX_CONFIRMED_GLYPHS_PER_FAMILY = 2000;
const confirmedFontGlyphs = new Map<string, Set<string>>();

function getConfirmedSet(family: string): Set<string> {
  let set = confirmedFontGlyphs.get(family);
  if (!set) {
    set = new Set<string>();
    confirmedFontGlyphs.set(family, set);
  }
  return set;
}

function getMissingCharsForFamilies(families: readonly string[], rawText: string): string {
  if (families.length === 0 || !rawText) return "";
  const missing = new Set<string>();
  const sampleChars = Array.from(rawText).slice(0, 1600);
  for (const ch of sampleChars) {
    if (/\s/.test(ch)) continue;
    for (const family of families) {
      if (!confirmedFontGlyphs.get(family)?.has(ch)) {
        missing.add(ch);
        break;
      }
    }
  }
  return [...missing].join("");
}

function markCharsConfirmed(families: readonly string[], rawText: string): void {
  const sampleChars = Array.from(rawText).slice(0, 1600);
  for (const family of families) {
    const set = getConfirmedSet(family);
    for (const ch of sampleChars) {
      if (/\s/.test(ch)) continue;
      if (set.size >= MAX_CONFIRMED_GLYPHS_PER_FAMILY && !set.has(ch)) {
        const oldest = set.values().next().value;
        if (oldest !== undefined) set.delete(oldest);
      }
      set.add(ch);
    }
  }
}

async function loadFamiliesStrict(families: readonly string[], sample: string): Promise<boolean> {
  if (typeof document === "undefined" || !document.fonts?.load || families.length === 0) {
    return false;
  }
  const uniqueSample = [...new Set(Array.from(sample))].slice(0, 1600).join("");
  if (!uniqueSample) return false;
  const results = await Promise.allSettled(
    families.map((fam) => document.fonts.load(`400 18px "${fam}"`, uniqueSample)),
  );
  let loadedAny = false;
  for (let i = 0; i < families.length; i += 1) {
    const r = results[i];
    if (r?.status === "fulfilled" && r.value.some((face) => face.status === "loaded")) {
      markCharsConfirmed([families[i]!], uniqueSample);
      loadedAny = true;
    }
  }
  return loadedAny;
}

function isCustomFontFaceLoadedSync(font: ReadingFont | null | undefined): boolean {
  if (!font || typeof document === "undefined" || !document.fonts) return true;
  const customId = extractCustomFontId(font);
  if (!customId) return true;
  const { loadTarget } = resolveReadingFontStack(font, "canvas");
  if (!loadTarget) return false;
  for (const face of document.fonts) {
    const fam = face.family.replace(/^["']|["']$/g, "");
    if (fam === loadTarget && face.status === "loaded") return true;
  }
  return false;
}

/**
 * Synchronously draws the excerpt card onto `canvas` using already-loaded font faces so
 * style/toggle edits repaint visibly inside the current frame (`< 16ms`).
 */
export function drawExcerptCardSync(
  canvas: HTMLCanvasElement,
  input: ExcerptCardInput,
): ExcerptCardRenderSummary {
  const { text, truncated } = clampExcerptText(input.quoteText, input.sourceKind);
  return drawHorizontalCard(canvas, input, text, truncated);
}

/**
 * Checks whether all fonts/shards required for `input` are already warm in memory.
 * Returns `false` synchronously (`0ms`) when warm; otherwise awaits only missing font shards
 * with a bounded timeout and returns `true` so callers can trigger a single crisp repaint.
 */
export async function ensureExcerptFontsReady(
  input: ExcerptCardInput,
  onLateReady?: () => void,
): Promise<boolean> {
  if (typeof document === "undefined" || !document.fonts) return false;
  const { text } = clampExcerptText(input.quoteText, input.sourceKind);
  const titleAndAuthor = `${input.sourceTitle}${input.sourceAuthor}`;
  const noteChars = input.includeNote && input.noteText ? input.noteText : "";

  const displayFamilies = ["PS-CJK-Punct-Display", "Newsreader", "Source Han Serif SC"];
  const bodyFamilies = ["PS-CJK-Punct-Body", "Newsreader", "Source Han Serif SC"];
  const fangsongFamilies = ["PS-CJK-Punct-Fangsong", "Zhuque Fangsong"];

  const tasks: Promise<boolean>[] = [];
  const missingDisplay = getMissingCharsForFamilies(displayFamilies, titleAndAuthor);
  if (missingDisplay.length > 0) {
    tasks.push(loadFamiliesStrict(displayFamilies, missingDisplay));
  }

  if (input.followReadingFont && input.readingFont) {
    const customId = extractCustomFontId(input.readingFont);
    if (customId) {
      if (!isCustomFontFaceLoadedSync(input.readingFont)) {
        tasks.push(
          ensureReadingFontReadyForText(input.readingFont, text).then(() =>
            isCustomFontFaceLoadedSync(input.readingFont),
          ),
        );
      }
    } else {
      const { loadFamilies } = resolveReadingFontStack(input.readingFont, "canvas");
      if (loadFamilies.length > 0) {
        const missingCustomBuiltin = getMissingCharsForFamilies(loadFamilies, text);
        if (missingCustomBuiltin.length > 0) {
          tasks.push(loadFamiliesStrict(loadFamilies, missingCustomBuiltin));
        }
      }
    }
  } else {
    const missingBody = getMissingCharsForFamilies(bodyFamilies, text);
    if (missingBody.length > 0) {
      tasks.push(loadFamiliesStrict(bodyFamilies, missingBody));
    }
  }

  if (noteChars.trim().length > 0) {
    const missingNote = getMissingCharsForFamilies(fangsongFamilies, noteChars);
    if (missingNote.length > 0) {
      tasks.push(loadFamiliesStrict(fangsongFamilies, missingNote));
    }
  }

  if (tasks.length === 0) return false;

  let timedOut = false;
  const allSettled = Promise.allSettled(tasks).then((list) =>
    list.some((item) => item.status === "fulfilled" && item.value),
  );
  if (onLateReady) {
    void allSettled.then((loadedAny) => {
      if (timedOut && loadedAny) {
        onLateReady();
      }
    });
  }
  const outcome = await Promise.race([
    allSettled,
    new Promise<boolean>((resolve) =>
      window.setTimeout(() => {
        timedOut = true;
        resolve(false);
      }, FONT_READY_TIMEOUT_MS),
    ),
  ]);
  if (outcome && document.fonts.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => undefined),
      new Promise<void>((resolve) => window.setTimeout(resolve, FONT_READY_TIMEOUT_MS)),
    ]);
  }
  return outcome;
}

export async function renderExcerptCardCanvas(
  canvas: HTMLCanvasElement,
  input: ExcerptCardInput,
): Promise<ExcerptCardRenderSummary> {
  await ensureExcerptFontsReady(input);
  return drawExcerptCardSync(canvas, input);
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error("PNG encoding failed"));
    }, "image/png");
  });
}

export async function exportExcerptCardPngBlob(
  input: ExcerptCardInput,
): Promise<{ readonly blob: Blob; readonly summary: ExcerptCardRenderSummary }> {
  const canvas = document.createElement("canvas");
  const summary = await renderExcerptCardCanvas(canvas, input);
  const blob = await canvasToPngBlob(canvas);
  return { blob, summary };
}
