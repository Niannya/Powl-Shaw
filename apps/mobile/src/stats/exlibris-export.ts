/*
 * Pure Letterpress Ex-Libris Colophon (`3:4`, `540x720 @2x = 1080x1440`) &
 * Daily 4-Style Landscape Excerpt Card (`560px` width) Offscreen Canvas Exporter (`V-15 / V-26 / A4`).
 *
 * Invariants:
 * - Always renders with STANDARD un-dimmed palette (even if reader is currently in Extra-Dim mode).
 * - Awaits `document.fonts.ready` before drawing.
 * - Uses orphan-character pullback (`balanceTitleLines`) so display titles NEVER leave a lone widow glyph.
 * - Pixel budget strictly <= 1.56M px (`1080 * 1440 = 1,555,200`) to avoid mobile WebView blank-canvas limits.
 */
import { Capacitor } from "@capacitor/core";
import { computePaperIndex } from "@/lib/mobile-tokens";
import { DeviceBridge } from "@/native/device-bridge";

export interface ExLibrisExportOptions {
  readonly stableIdentity: string;
  readonly title: string;
  readonly author: string;
  readonly finishedDate: string;
  readonly readingDays: number;
  readonly totalDuration?: string;
  readonly quote?: string;
  readonly editionLabel?: string;
}

export type ExcerptCardStyle = "washi" | "vermilion" | "ink" | "celadon";

export interface ExcerptExportOptions {
  readonly style: ExcerptCardStyle;
  readonly quote: string;
  readonly bookTitle: string;
  readonly author: string;
  readonly note?: string;
}

const PAPER_MAT_HEX: readonly string[] = ["#FEFDFB", "#F2EFE8", "#F0F4F3", "#F0F2F5", "#F6F2EB"];

const NO_START_PUNCT = new Set([
  "，",
  "。",
  "、",
  "；",
  "：",
  "？",
  "！",
  "》",
  "」",
  "』",
  "）",
  "”",
  "’",
]);

/**
 * Kinsoku-aware line wrapper with widow-character pullback (`visual-system.md §3.2 V-26`).
 * If the final line contains only 1 CJK character and the preceding line has >= 4 characters,
 * pulls 1 non-kinsoku character down into the last line.
 */
export function balanceCjkLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 4,
): string[] {
  const chars = Array.from(text.trim());
  if (chars.length === 0) return [];
  const lines: string[] = [];
  let current = "";

  for (const ch of chars) {
    const next = current + ch;
    if (current && ctx.measureText(next).width > maxWidth && !NO_START_PUNCT.has(ch)) {
      lines.push(current);
      current = ch;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);

  if (lines.length >= 2) {
    const lastIdx = lines.length - 1;
    const lastChars = Array.from(lines[lastIdx]!);
    const prevChars = Array.from(lines[lastIdx - 1]!);
    if (lastChars.length === 1 && prevChars.length >= 4) {
      const pulled = prevChars.pop()!;
      if (!NO_START_PUNCT.has(pulled)) {
        lines[lastIdx - 1] = prevChars.join("");
        lines[lastIdx] = pulled + lastChars.join("");
      }
    }
  }

  if (lines.length > maxLines) {
    const trimmed = lines.slice(0, maxLines);
    const tail = Array.from(trimmed[maxLines - 1]!);
    trimmed[maxLines - 1] = tail.slice(0, Math.max(1, tail.length - 1)).join("") + "…";
    return trimmed;
  }
  return lines;
}

function drawSunBirdMark(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number) {
  const scale = size / 64;
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(scale, scale);

  // Vermilion sun disk
  ctx.fillStyle = "#9E3E37";
  ctx.beginPath();
  ctx.arc(38, 22, 9.5, 0, Math.PI * 2);
  ctx.fill();

  // Dawn bird silhouette
  ctx.strokeStyle = "#1C1A18";
  ctx.lineWidth = 2.4;
  ctx.lineCap = "square";
  ctx.lineJoin = "miter";
  ctx.beginPath();
  ctx.moveTo(10, 38);
  ctx.quadraticCurveTo(22, 24, 34, 33);
  ctx.quadraticCurveTo(44, 24, 54, 29);
  ctx.moveTo(28, 36);
  ctx.lineTo(18, 49);
  ctx.stroke();

  ctx.restore();
}

export async function renderExLibrisPng(options: ExLibrisExportOptions): Promise<Blob> {
  if (typeof document !== "undefined" && document.fonts?.ready) {
    await document.fonts.ready;
  }
  const logicalW = 540;
  const logicalH = 720;
  const dpr = 2;
  const canvas = document.createElement("canvas");
  canvas.width = logicalW * dpr;
  canvas.height = logicalH * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建纪念卡画布");

  ctx.scale(dpr, dpr);

  const paperIndex = computePaperIndex(options.stableIdentity);
  const matColor = PAPER_MAT_HEX[paperIndex] ?? PAPER_MAT_HEX[0]!;

  // Outer 24px deterministic paperIndex mat
  ctx.fillStyle = matColor;
  ctx.fillRect(0, 0, logicalW, logicalH);

  // Inner 492x672 pure letterpress sheet with 1px hairline border (ZERO corner ornaments)
  const pad = 24;
  const innerW = logicalW - pad * 2;
  const innerH = logicalH - pad * 2;
  ctx.fillStyle = "#FEFDFB";
  ctx.fillRect(pad, pad, innerW, innerH);
  ctx.strokeStyle = "#CFC8BC";
  ctx.lineWidth = 1;
  ctx.strokeRect(pad + 0.5, pad + 0.5, innerW - 1, innerH - 1);

  const left = pad + 32;
  const right = logicalW - pad - 32;
  const contentW = right - left;

  // Masthead: calibrated true-caps FINIS + Vermilion sun BrandMark
  ctx.fillStyle = "#6F6A62";
  ctx.font = '500 12px "Newsreader", Georgia, serif';
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText("F  I  N  I  S", left, pad + 34);
  if (options.editionLabel) {
    ctx.textAlign = "center";
    ctx.fillText(options.editionLabel.toUpperCase(), logicalW / 2, pad + 34);
  }
  drawSunBirdMark(ctx, right - 14, pad + 34, 28);

  // 0.42 optical center: title + author + optional <=72-char quote
  const titleLines = (() => {
    ctx.font = '400 30px "Noto Serif SC", "Songti SC", serif';
    return balanceCjkLines(ctx, `《${options.title.replace(/^《|》$/g, "")}》`, contentW - 24, 3);
  })();
  const centerY = pad + innerH * 0.42;
  const lineH = 40;
  const startY = centerY - ((titleLines.length - 1) * lineH) / 2;

  ctx.fillStyle = "#1C1A18";
  ctx.font = '400 30px "Noto Serif SC", "Songti SC", serif';
  ctx.textAlign = "center";
  titleLines.forEach((line, idx) => {
    ctx.fillText(line, logicalW / 2, startY + idx * lineH);
  });

  const authorY = startY + titleLines.length * lineH + 10;
  ctx.fillStyle = "#58544E";
  ctx.font = '400 15px "Zhuque Fangsong", "Noto Serif SC", serif';
  ctx.fillText(options.author || "佚名", logicalW / 2, authorY);

  if (options.quote?.trim()) {
    const trimmedQuote = Array.from(options.quote.trim()).slice(0, 72).join("");
    ctx.font = '400 13.5px "Zhuque Fangsong", "Noto Serif SC", serif';
    const quoteLines = balanceCjkLines(ctx, trimmedQuote, contentW - 48, 3);
    const quoteStartY = authorY + 42;
    ctx.fillStyle = "#58544E";
    ctx.textAlign = "left";
    ctx.strokeStyle = "#DED8CE";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left + 16, quoteStartY - 8);
    ctx.lineTo(left + 16, quoteStartY + (quoteLines.length - 1) * 22 + 8);
    ctx.stroke();
    quoteLines.forEach((line, idx) => {
      ctx.fillText(line, left + 28, quoteStartY + idx * 22);
    });
  }

  // Bottom 3-cell (or 2-cell) personal letterpress colophon
  const colophonTop = logicalH - pad - 118;
  ctx.fillStyle = "#1C1A18";
  ctx.fillRect(left, colophonTop, contentW, 1.5);

  const cells: { label: string; value: string }[] = [
    { label: "读完日期", value: options.finishedDate },
    { label: "阅读天数", value: `${options.readingDays} 天` },
    ...(options.totalDuration ? [{ label: "累计时长", value: options.totalDuration }] : []),
  ];
  const cellW = contentW / cells.length;
  cells.forEach((cell, idx) => {
    const cx = left + idx * cellW + cellW / 2;
    if (idx > 0) {
      ctx.strokeStyle = "#E2DCD2";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left + idx * cellW, colophonTop + 12);
      ctx.lineTo(left + idx * cellW, colophonTop + 62);
      ctx.stroke();
    }
    ctx.fillStyle = "#6F6A62";
    ctx.font = "500 11px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(cell.label, cx, colophonTop + 26);

    ctx.fillStyle = "#1C1A18";
    ctx.font = '400 12.5px "JetBrains Mono", monospace';
    ctx.fillText(cell.value, cx, colophonTop + 48);
  });

  ctx.strokeStyle = "#E2DCD2";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(left, colophonTop + 72);
  ctx.lineTo(right, colophonTop + 72);
  ctx.stroke();

  ctx.fillStyle = "#6F6A62";
  ctx.font = "500 11.5px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("读于 破晓 PowlShaw", left, colophonTop + 94);
  ctx.font = '500 10.5px "Newsreader", Georgia, serif';
  ctx.textAlign = "right";
  ctx.fillText("EST. 2017", right, colophonTop + 94);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("生成图片失败"))),
      "image/png",
    );
  });
}

const EXCERPT_PALETTES: Readonly<
  Record<
    ExcerptCardStyle,
    {
      readonly label: string;
      readonly bg: string;
      readonly sheet: string;
      readonly ink: string;
      readonly muted: string;
      readonly accent: string;
    }
  >
> = {
  washi: {
    label: "素纸刊页",
    bg: "#F7F6F3",
    sheet: "#FEFDFB",
    ink: "#1C1A18",
    muted: "#6F6A62",
    accent: "#1C1A18",
  },
  vermilion: {
    label: "朱砂批笺",
    bg: "#F7F6F3",
    sheet: "#FEFDFB",
    ink: "#1C1A18",
    muted: "#6F6A62",
    accent: "#9E3E37",
  },
  ink: {
    label: "墨砚夜读",
    bg: "#161412",
    sheet: "#221F1C",
    ink: "#EBE6DE",
    muted: "#A69E92",
    accent: "#CC6258",
  },
  celadon: {
    label: "青瓷清笺",
    bg: "#F2F4F4",
    sheet: "#FBFDFD",
    ink: "#1B2229",
    muted: "#5E6B73",
    accent: "#35634A",
  },
};

export const EXCERPT_STYLE_LIST: readonly {
  readonly key: ExcerptCardStyle;
  readonly label: string;
}[] = [
  { key: "washi", label: EXCERPT_PALETTES.washi.label },
  { key: "vermilion", label: EXCERPT_PALETTES.vermilion.label },
  { key: "ink", label: EXCERPT_PALETTES.ink.label },
  { key: "celadon", label: EXCERPT_PALETTES.celadon.label },
];

/**
 * Daily 4-style 560px-wide landscape excerpt card (`素纸刊页 / 朱砂批笺 / 墨砚夜读 / 青瓷清笺`).
 */
export async function renderExcerptCardPng(options: ExcerptExportOptions): Promise<Blob> {
  if (typeof document !== "undefined" && document.fonts?.ready) {
    await document.fonts.ready;
  }
  const p = EXCERPT_PALETTES[options.style];
  const logicalW = 560;
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.font = '400 18px "Noto Serif SC", serif';
  const quoteLines = balanceCjkLines(probe, options.quote, logicalW - 96, 12);
  const noteLines = options.note?.trim()
    ? balanceCjkLines(probe, options.note.trim(), logicalW - 112, 6)
    : [];

  const logicalH = Math.max(
    320,
    136 + quoteLines.length * 32 + (noteLines.length ? 36 + noteLines.length * 24 : 0),
  );
  const dpr = 2;
  const canvas = document.createElement("canvas");
  canvas.width = logicalW * dpr;
  canvas.height = logicalH * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建书摘图画布");
  ctx.scale(dpr, dpr);

  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, logicalW, logicalH);
  ctx.fillStyle = p.sheet;
  ctx.fillRect(20, 20, logicalW - 40, logicalH - 40);
  ctx.fillStyle = p.accent;
  ctx.fillRect(20, 20, logicalW - 40, 2);

  let y = 66;
  ctx.fillStyle = p.ink;
  ctx.font = '400 18px "Noto Serif SC", serif';
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const line of quoteLines) {
    ctx.fillText(line, 48, y);
    y += 32;
  }

  if (noteLines.length > 0) {
    y += 12;
    ctx.fillStyle = p.accent;
    ctx.fillRect(48, y - 10, 2, noteLines.length * 24 + 4);
    ctx.fillStyle = p.muted;
    ctx.font = '400 14px "Zhuque Fangsong", "Noto Serif SC", serif';
    for (const line of noteLines) {
      ctx.fillText(line, 62, y);
      y += 24;
    }
  }

  const footerY = logicalH - 44;
  ctx.fillStyle = p.muted;
  ctx.font = "500 12px system-ui, -apple-system, sans-serif";
  ctx.fillText(`《${options.bookTitle}》 · ${options.author || "佚名"}`, 48, footerY);
  ctx.textAlign = "right";
  ctx.font = '500 11px "Newsreader", Georgia, serif';
  ctx.fillText("POWLSHAW · EST. 2017", logicalW - 48, footerY);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("生成书摘图失败"))),
      "image/png",
    );
  });
}

export function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/**
 * Acknowledged cross-platform file export (`P1-19`):
 * - Native Android/iOS: calls `DeviceBridge.exportFile` (SAF `ACTION_CREATE_DOCUMENT` / `UIActivityViewController`)
 *   and distinguishes real `"saved"` vs `"cancelled"` vs thrown failure.
 * - Web browser fallback: uses blob anchor download and returns `"saved"`.
 */
export async function saveOrDownloadBlob(
  blob: Blob,
  fileName: string,
  title?: string,
): Promise<"saved" | "cancelled"> {
  if (Capacitor.isNativePlatform()) {
    const base64 = await blobToBase64(blob);
    const res = await DeviceBridge.exportFile({
      filename: fileName,
      mimeType: blob.type || "application/octet-stream",
      base64,
      ...(title ? { title } : {}),
    });
    return res.status;
  }
  triggerBlobDownload(blob, fileName);
  return "saved";
}
