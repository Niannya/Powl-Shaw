import { layoutVerticalCjkText } from "@powlshaw/contracts";

export type ExcerptCardStyle = "washi" | "vermilion" | "inkstone" | "vertical";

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
}

export const READING_BOOK_EXCERPT_MAX_CHARS = 900;
export const WORK_EXCERPT_MAX_CHARS = 1500;

export function getExcerptMaxChars(sourceKind: "reading_book" | "work"): number {
  return sourceKind === "reading_book" ? READING_BOOK_EXCERPT_MAX_CHARS : WORK_EXCERPT_MAX_CHARS;
}

const MAX_SAFE_CANVAS_PIXELS = 14_000_000;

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

const FONT_DISPLAY = '"Noto Serif SC", "Source Han Serif SC", "Newsreader", Georgia, serif';
const FONT_BODY = '"Noto Serif SC", "Source Han Serif SC", "Newsreader", Georgia, serif';
const FONT_MARGINALIA = '"Zhuque Fangsong", "STFangsong", "FangSong", "Noto Serif SC", serif';
const FONT_UI =
  'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", sans-serif';
const FONT_MONO = '"JetBrains Mono", ui-monospace, monospace';

interface StylePalette {
  readonly outerBg: string;
  readonly cardBg: string;
  readonly noteBg: string;
  readonly inkPrimary: string;
  readonly inkSecondary: string;
  readonly inkMuted: string;
  readonly accent: string;
  readonly accentInk: string;
  readonly borderHair: string;
  readonly borderStrong: string;
}

const PALETTES: Readonly<Record<ExcerptCardStyle, StylePalette>> = {
  washi: {
    outerBg: "#F4F2EC",
    cardBg: "#FFFFFF",
    noteBg: "#F9F8F5",
    inkPrimary: "#1B1A18",
    inkSecondary: "#53504A",
    inkMuted: "#716D65",
    accent: "#B2342C",
    accentInk: "#9E2A22",
    borderHair: "#DFDDD7",
    borderStrong: "#807B73",
  },
  vermilion: {
    outerBg: "#F9F8F5",
    cardBg: "#FFFFFF",
    noteBg: "#FAF4F3",
    inkPrimary: "#1B1A18",
    inkSecondary: "#4F4944",
    inkMuted: "#756C66",
    accent: "#B2342C",
    accentInk: "#9E2A22",
    borderHair: "#E4C9C6",
    borderStrong: "#B2342C",
  },
  inkstone: {
    outerBg: "#141311",
    cardBg: "#1C1A18",
    noteBg: "#22201D",
    inkPrimary: "#EBE6DD",
    inkSecondary: "#BCB5A9",
    inkMuted: "#989084",
    accent: "#CC6258",
    accentInk: "#F09F95",
    borderHair: "#33302C",
    borderStrong: "#7E786E",
  },
  vertical: {
    outerBg: "#F4F2EC",
    cardBg: "#FFFFFF",
    noteBg: "#F9F8F5",
    inkPrimary: "#1B1A18",
    inkSecondary: "#53504A",
    inkMuted: "#716D65",
    accent: "#B2342C",
    accentInk: "#9E2A22",
    borderHair: "#DFDDD7",
    borderStrong: "#807B73",
  },
};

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

function wrapTextToWidth(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const result: string[] = [];
  // Distinguish real paragraph breaks (`\n\n`) from single line breaks (`\n`, e.g. poetry `<br>`).
  const rawLines = text.split("\n");
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]?.trim() ?? "";
    if (!line) {
      if (result.length > 0 && result[result.length - 1] !== "") {
        result.push("");
      }
      continue;
    }
    let current = "";
    for (const ch of Array.from(line)) {
      const candidate = current + ch;
      if (current.length > 0 && ctx.measureText(candidate).width > maxWidth) {
        result.push(current);
        current = ch;
      } else {
        current = candidate;
      }
    }
    if (current.length > 0) result.push(current);
  }
  while (result.length > 0 && result[result.length - 1] === "") {
    result.pop();
  }
  return result;
}

function drawHorizontalCard(
  canvas: HTMLCanvasElement,
  input: ExcerptCardInput,
  quote: string,
  truncated: boolean,
): ExcerptCardRenderSummary {
  const palette = PALETTES[input.style];
  const logicalWidth = 560;
  const outerPad = 24;
  const cardX = outerPad;
  const cardW = logicalWidth - outerPad * 2;
  const innerPadX = 36;
  const innerPadTop = input.style === "vermilion" ? 42 : 36;
  const innerPadBottom = 30;
  const contentW = cardW - innerPadX * 2;

  // Measure text heights using an initial context
  canvas.width = logicalWidth * 2;
  canvas.height = 400 * 2;
  const measureCtx = canvas.getContext("2d");
  if (!measureCtx) throw new Error("Canvas 2D context unavailable");

  const quoteCharCount = Array.from(quote).length;
  const quoteFontSize =
    quoteCharCount > 900
      ? 15
      : quoteCharCount > 500
        ? 16
        : quoteCharCount > 240
          ? 17
          : quoteCharCount > 120
            ? 19
            : 21;
  const quoteLineHeight = Math.round(quoteFontSize * 1.82);
  measureCtx.font = `400 ${quoteFontSize}px ${FONT_BODY}`;
  const quoteLines = wrapTextToWidth(measureCtx, quote, contentW);
  const quoteBlockHeight = quoteLines.reduce(
    (sum, line) => sum + (line === "" ? Math.round(quoteLineHeight * 0.55) : quoteLineHeight),
    0,
  );

  const rawNote = input.includeNote && input.noteText ? input.noteText.trim() : "";
  const trimmedNote =
    input.sourceKind === "reading_book" && rawNote.length > 280
      ? `${rawNote.slice(0, 279).trimEnd()}…`
      : rawNote;
  const noteFontSize = 15;
  const noteLineHeight = 27;
  let noteLines: string[] = [];
  let noteBlockHeight = 0;
  if (trimmedNote.length > 0) {
    measureCtx.font = `400 ${noteFontSize}px ${FONT_MARGINALIA}`;
    noteLines = wrapTextToWidth(measureCtx, trimmedNote, contentW - 32);
    const noteTextH = noteLines.reduce((sum, line) => sum + (line === "" ? 12 : noteLineHeight), 0);
    noteBlockHeight = 24 + noteTextH + (input.noteAuthor ? 24 : 0) + 16;
  }

  const chapterLine =
    input.includeChapter && input.chapterTitle?.trim() ? input.chapterTitle.trim() : "";
  const urlLine =
    input.includePublicUrl && input.sourceKind === "work" && input.publicUrlLabel?.trim()
      ? input.publicUrlLabel.trim()
      : "";

  const headerZoneH = input.style === "vermilion" ? 44 : 26;
  const metaTitleH = 26;
  const metaSubH = (chapterLine ? 22 : 0) + (urlLine ? 20 : 0);
  const footerZoneH = 28 + metaTitleH + metaSubH + (input.includeMeta ? 34 : 10);

  const cardH = Math.max(
    420,
    innerPadTop +
      headerZoneH +
      quoteBlockHeight +
      (noteBlockHeight > 0 ? 24 + noteBlockHeight : 0) +
      32 +
      footerZoneH +
      innerPadBottom,
  );
  const logicalHeight = cardH + outerPad * 2;
  const safeDpr = pickSafeDpr(logicalWidth, logicalHeight);

  canvas.width = Math.round(logicalWidth * safeDpr);
  canvas.height = Math.round(logicalHeight * safeDpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  ctx.save();
  ctx.scale(safeDpr, safeDpr);

  // Outer washi/inkstone margin
  ctx.fillStyle = palette.outerBg;
  ctx.fillRect(0, 0, logicalWidth, logicalHeight);

  // Elevated card surface
  const cardY = outerPad;
  ctx.fillStyle = palette.cardBg;
  ctx.fillRect(cardX, cardY, cardW, cardH);

  // Hairline perimeter border
  ctx.strokeStyle = palette.borderHair;
  ctx.lineWidth = 1;
  ctx.strokeRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1);

  // Signature top accent rule
  if (input.style === "vermilion") {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(cardX, cardY, cardW, 3);
    ctx.strokeStyle = palette.borderHair;
    ctx.strokeRect(cardX + 8.5, cardY + 10.5, cardW - 17, cardH - 19);
  } else {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(cardX, cardY, cardW, 2);
  }

  let cursorY = cardY + innerPadTop;
  const contentX = cardX + innerPadX;

  // Opening typographic quotation mark
  if (input.style === "vermilion") {
    ctx.font = `400 44px ${FONT_DISPLAY}`;
    ctx.fillStyle = palette.accent;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("“", contentX - 4, cursorY - 10);
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.fillStyle = palette.accentInk;
    ctx.textAlign = "right";
    ctx.fillText(
      input.sourceKind === "reading_book" ? "SHARED EXCERPT" : "EXCERPT",
      cardX + cardW - innerPadX,
      cursorY + 4,
    );
    cursorY += headerZoneH;
  } else {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(contentX, cursorY + 4, 24, 1.5);
    cursorY += headerZoneH;
  }

  // Quote body lines
  ctx.font = `400 ${quoteFontSize}px ${FONT_BODY}`;
  ctx.fillStyle = palette.inkPrimary;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  for (const line of quoteLines) {
    if (line === "") {
      cursorY += Math.round(quoteLineHeight * 0.55);
      continue;
    }
    ctx.fillText(line, contentX, cursorY);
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

    let ny = boxY + 16;
    ctx.font = `400 ${noteFontSize}px ${FONT_MARGINALIA}`;
    ctx.fillStyle = palette.inkSecondary;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    for (const line of noteLines) {
      if (line === "") {
        ny += 12;
        continue;
      }
      ctx.fillText(line, contentX + 16, ny);
      ny += noteLineHeight;
    }
    if (input.noteAuthor?.trim()) {
      ctx.font = `500 12px ${FONT_UI}`;
      ctx.fillStyle = palette.inkMuted;
      ctx.textAlign = "right";
      ctx.fillText(`—— ${input.noteAuthor.trim()}`, contentX + contentW - 14, ny + 4);
    }
    cursorY = boxY + boxH;
  }

  // Source colophon divider
  cursorY = cardY + cardH - innerPadBottom - footerZoneH;
  ctx.strokeStyle = palette.borderHair;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(contentX, cursorY);
  ctx.lineTo(contentX + contentW, cursorY);
  ctx.stroke();

  cursorY += 18;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  // Book / work title & author
  const sourceLine = input.sourceAuthor.trim()
    ? `《${input.sourceTitle}》 · ${input.sourceAuthor.trim()}`
    : `《${input.sourceTitle}》`;
  ctx.font = `500 15px ${FONT_DISPLAY}`;
  ctx.fillStyle = palette.inkPrimary;
  ctx.fillText(sourceLine, contentX, cursorY, contentW);
  cursorY += 24;

  if (chapterLine) {
    ctx.font = `500 12.5px ${FONT_UI}`;
    ctx.fillStyle = palette.inkSecondary;
    ctx.fillText(chapterLine, contentX, cursorY, contentW);
    cursorY += 22;
  }

  if (urlLine) {
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.fillStyle = palette.inkMuted;
    ctx.fillText(urlLine, contentX, cursorY, contentW);
    cursorY += 20;
  }

  if (input.includeMeta) {
    const bottomY = cardY + cardH - innerPadBottom;
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.fillStyle = palette.inkMuted;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillText(input.dateLabel ?? new Date().toISOString().slice(0, 10), contentX, bottomY);
    ctx.textAlign = "right";
    ctx.fillStyle = palette.accentInk;
    ctx.fillText(
      input.brandLabel?.trim() ||
        (input.sourceKind === "reading_book" ? "POWLSHAW · 共读" : "POWLSHAW · 破晓"),
      contentX + contentW,
      bottomY,
    );
  }

  ctx.restore();
  return { logicalWidth, logicalHeight, truncated };
}

function drawVerticalCard(
  canvas: HTMLCanvasElement,
  input: ExcerptCardInput,
  quote: string,
  truncated: boolean,
): ExcerptCardRenderSummary {
  const palette = PALETTES.vertical;
  const quoteCharCount = Array.from(quote).length;
  const fontSize =
    quoteCharCount > 600 ? 15 : quoteCharCount > 260 ? 16 : quoteCharCount > 160 ? 17 : 20;
  const charStep = Math.round(fontSize * 1.24);
  const columnStep = Math.round(fontSize * 1.92);
  const maxCharsPerColumn =
    quoteCharCount > 600 ? 24 : quoteCharCount > 260 ? 21 : quoteCharCount > 160 ? 18 : 15;

  const layout = layoutVerticalCjkText(quote, {
    fontSize,
    charStep,
    columnStep,
    maxCharsPerColumn,
  });

  const outerPad = 24;
  const padTop = 44;
  const padBottom = 56;
  const padRight = 44;
  const padLeft = 36;

  // Measure left vertical colophon first so long titles/authors expand `metaColWidth` cleanly
  // without colliding into the vertical quote columns.
  const cardH = Math.max(440, padTop + layout.height + padBottom);
  const colophonParts = [
    `《${input.sourceTitle}》`,
    input.sourceAuthor.trim(),
    input.includeChapter && input.chapterTitle?.trim() ? input.chapterTitle.trim() : "",
  ].filter(Boolean);
  const colophonText = colophonParts.join(" · ");
  const colophonLayout = layoutVerticalCjkText(colophonText, {
    fontSize: 13,
    charStep: 16,
    columnStep: 22,
    maxCharsPerColumn: Math.max(12, Math.floor((cardH - 130) / 16)),
  });
  const metaColWidth = Math.max(92, colophonLayout.width + 12);

  const cardW = Math.max(460, padLeft + metaColWidth + 28 + layout.width + padRight);
  const logicalWidth = cardW + outerPad * 2;
  const logicalHeight = cardH + outerPad * 2;
  const safeDpr = pickSafeDpr(logicalWidth, logicalHeight);

  canvas.width = Math.round(logicalWidth * safeDpr);
  canvas.height = Math.round(logicalHeight * safeDpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  ctx.save();
  ctx.scale(safeDpr, safeDpr);

  ctx.fillStyle = palette.outerBg;
  ctx.fillRect(0, 0, logicalWidth, logicalHeight);

  const cardX = outerPad;
  const cardY = outerPad;
  ctx.fillStyle = palette.cardBg;
  ctx.fillRect(cardX, cardY, cardW, cardH);
  ctx.strokeStyle = palette.borderHair;
  ctx.lineWidth = 1;
  ctx.strokeRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1);
  ctx.fillStyle = palette.accent;
  ctx.fillRect(cardX, cardY, cardW, 2);

  // Draw vertical quote columns on the right side (traditional R-to-L reading order)
  const textOriginX = cardX + cardW - padRight - layout.width;
  const textOriginY = cardY + padTop;

  // Faint vertical column guidelines
  ctx.strokeStyle = palette.borderHair;
  ctx.lineWidth = 0.75;
  for (let col = 0; col <= layout.columnCount; col += 1) {
    const gx = textOriginX + col * columnStep;
    ctx.beginPath();
    ctx.moveTo(gx, textOriginY - 8);
    ctx.lineTo(gx, textOriginY + layout.height + 8);
    ctx.stroke();
  }

  ctx.font = `400 ${fontSize}px ${FONT_BODY}`;
  ctx.fillStyle = palette.inkPrimary;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const glyph of layout.glyphs) {
    const gx = textOriginX + glyph.x + glyph.offsetX;
    const gy = textOriginY + glyph.y + glyph.offsetY;
    ctx.save();
    ctx.translate(gx, gy);
    if (glyph.rotateDeg !== 0) {
      ctx.rotate((glyph.rotateDeg * Math.PI) / 180);
    }
    ctx.fillText(glyph.displayChar, 0, 0);
    ctx.restore();
  }

  // Left vertical colophon column: title, author, chapter (layout measured above)
  const colophonX = cardX + padLeft;
  const colophonY = cardY + cardH - padBottom - colophonLayout.height;

  ctx.font = `400 13px ${FONT_MARGINALIA}`;
  ctx.fillStyle = palette.inkSecondary;
  for (const glyph of colophonLayout.glyphs) {
    const gx = colophonX + glyph.x + glyph.offsetX;
    const gy = colophonY + glyph.y + glyph.offsetY;
    ctx.save();
    ctx.translate(gx, gy);
    if (glyph.rotateDeg !== 0) {
      ctx.rotate((glyph.rotateDeg * Math.PI) / 180);
    }
    ctx.fillText(glyph.displayChar, 0, 0);
    ctx.restore();
  }

  // Vermilion seal square above colophon
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 1.25;
  ctx.strokeRect(colophonX + 4, cardY + padTop, 22, 22);
  ctx.font = `500 11px ${FONT_DISPLAY}`;
  ctx.fillStyle = palette.accentInk;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("晓", colophonX + 15, cardY + padTop + 11.5);

  // Quiet bottom mono colophon
  if (input.includeMeta) {
    ctx.font = `400 10.5px ${FONT_MONO}`;
    ctx.fillStyle = palette.inkMuted;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(
      `${input.dateLabel ?? new Date().toISOString().slice(0, 10)} · POWLSHAW`,
      cardX + padLeft,
      cardY + cardH - 22,
    );
  }

  ctx.restore();
  return { logicalWidth, logicalHeight, truncated };
}

export async function renderExcerptCardCanvas(
  canvas: HTMLCanvasElement,
  input: ExcerptCardInput,
): Promise<ExcerptCardRenderSummary> {
  if (typeof document !== "undefined" && document.fonts?.ready) {
    await document.fonts.ready;
  }
  const { text, truncated } = clampExcerptText(input.quoteText, input.sourceKind);
  if (input.style === "vertical") {
    return drawVerticalCard(canvas, input, text, truncated);
  }
  return drawHorizontalCard(canvas, input, text, truncated);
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
