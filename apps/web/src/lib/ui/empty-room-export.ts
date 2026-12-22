import { defaultRoomLayout, wrapRoomText, type RoomLayout } from "./empty-room-layout";
import { layoutVerticalCjkText } from "@powlshaw/contracts";

export interface EmptyRoomExportBlock {
  readonly id: string;
  readonly text: string;
  /** Logical canvas center position in percentage (`0..100`). */
  readonly xPct: number;
  readonly yPct: number;
  readonly orientation: "horizontal" | "vertical";
  readonly scale: "note" | "body" | "pull";
  readonly material: "bare" | "sheet" | "frame";
  readonly ink: "primary" | "muted";
  readonly rotateDeg?: number;
  readonly pinned?: boolean;
  readonly maxCharsPerColumn?: number;
  readonly layout?: RoomLayout | undefined;
  readonly relativeSize?: number | undefined;
}

export interface EmptyRoomExportSilkLink {
  readonly fromBlockId: string;
  readonly toBlockId: string;
}

export interface EmptyRoomExportOptions {
  /** Logical 4:3 width in CSS pixels (default `960`; exported at `2x` DPR -> `1920×1440`). */
  readonly logicalWidth?: number;
  readonly logicalHeight?: number;
  readonly dpr?: number;
  readonly showGrid?: boolean;
  readonly watermark?: string;
}

export interface EmptyRoomRenderSummary {
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly physicalWidth: number;
  readonly physicalHeight: number;
  readonly dpr: number;
  readonly verticalGlyphCount: number;
  readonly fontsReady: boolean;
}

function readCssToken(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const val = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}

function fontSizeForScale(scale: EmptyRoomExportBlock["scale"]): number {
  if (scale === "note") return 15;
  if (scale === "pull") return 26;
  return 19;
}

function fontFamilyForScale(scale: EmptyRoomExportBlock["scale"]): string {
  if (scale === "note") {
    return '"Zhuque Fangsong", "STFangsong", "FangSong", serif';
  }
  return '"Noto Serif SC", "Source Han Serif SC", "Newsreader", Georgia, serif';
}

/**
 * Renders an Empty Room `/wander` composition onto a `2x` DPR 4:3 HTMLCanvasElement (`09 §3 R1`, `D74`, `D75`).
 * - Awaits `document.fonts.ready` before drawing so self-hosted CJK webfont subsets are live.
 * - Routes every vertical CJK text block through `@powlshaw/contracts` `layoutVerticalCjkText` so quotes,
 *   book-title guillemets, dashes, ellipses, and full-width stops align cleanly in Canvas 2D without clipping.
 */
export async function renderEmptyRoomPostcardCanvas(
  canvas: HTMLCanvasElement,
  blocks: readonly EmptyRoomExportBlock[],
  links: readonly EmptyRoomExportSilkLink[] = [],
  options: EmptyRoomExportOptions = {},
): Promise<EmptyRoomRenderSummary> {
  if (typeof document !== "undefined" && document.fonts?.ready) {
    await document.fonts.ready;
  }

  const logicalWidth = options.logicalWidth ?? 960;
  const logicalHeight = options.logicalHeight ?? 720;
  const dpr = options.dpr ?? 2;
  const showGrid = options.showGrid ?? true;
  const watermark = options.watermark ?? "POWLSHAW · EMPTY ROOM";

  const physicalWidth = Math.round(logicalWidth * dpr);
  const physicalHeight = Math.round(logicalHeight * dpr);
  canvas.width = physicalWidth;
  canvas.height = physicalHeight;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context unavailable");
  }

  const bgPage = readCssToken("--bg-page", "#F7F6F3");
  const bgSheet = readCssToken("--bg-sheet", "#FEFDFB");
  const inkPrimary = readCssToken("--ink-primary", "#1B1A18");
  const inkMuted = readCssToken("--ink-muted", "#6A665E");
  const borderControl = readCssToken("--border-control", "#7D7870");
  const zoneWander = readCssToken("--zone-wander-ink", "#4F545C");
  const vermilion = readCssToken("--accent-vermilion", "#B2342C");

  ctx.save();
  ctx.scale(dpr, dpr);

  // Outer paper margin + white cube postcard sheet
  ctx.fillStyle = bgPage;
  ctx.fillRect(0, 0, logicalWidth, logicalHeight);

  const margin = 28;
  const sheetX = margin;
  const sheetY = margin;
  const sheetW = logicalWidth - margin * 2;
  const sheetH = logicalHeight - margin * 2;

  ctx.fillStyle = bgSheet;
  ctx.fillRect(sheetX, sheetY, sheetW, sheetH);
  ctx.strokeStyle = borderControl;
  ctx.lineWidth = 1;
  ctx.strokeRect(sheetX + 0.5, sheetY + 0.5, sheetW - 1, sheetH - 1);

  // Subtle 28px graphite dot matrix
  if (showGrid) {
    ctx.fillStyle = zoneWander;
    ctx.globalAlpha = 0.14;
    for (let gx = sheetX + 28; gx < sheetX + sheetW - 12; gx += 28) {
      for (let gy = sheetY + 28; gy < sheetY + sheetH - 12; gy += 28) {
        ctx.fillRect(gx, gy, 1.2, 1.2);
      }
    }
    ctx.globalAlpha = 1;
  }

  // Four-corner hairline crop marks (`⌜ ⌝ ⌞ ⌟`)
  const crop = 12;
  ctx.strokeStyle = zoneWander;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1;
  ctx.beginPath();
  // Top-left
  ctx.moveTo(sheetX + 10, sheetY + 10 + crop);
  ctx.lineTo(sheetX + 10, sheetY + 10);
  ctx.lineTo(sheetX + 10 + crop, sheetY + 10);
  // Top-right
  ctx.moveTo(sheetX + sheetW - 10 - crop, sheetY + 10);
  ctx.lineTo(sheetX + sheetW - 10, sheetY + 10);
  ctx.lineTo(sheetX + sheetW - 10, sheetY + 10 + crop);
  // Bottom-left
  ctx.moveTo(sheetX + 10, sheetY + sheetH - 10 - crop);
  ctx.lineTo(sheetX + 10, sheetY + sheetH - 10);
  ctx.lineTo(sheetX + 10 + crop, sheetY + sheetH - 10);
  // Bottom-right
  ctx.moveTo(sheetX + sheetW - 10 - crop, sheetY + sheetH - 10);
  ctx.lineTo(sheetX + sheetW - 10, sheetY + sheetH - 10);
  ctx.lineTo(sheetX + sheetW - 10, sheetY + sheetH - 10 - crop);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Map block centers in logical coordinates
  const centers = new Map<string, { x: number; y: number }>();
  for (const block of blocks) {
    centers.set(block.id, {
      x: sheetX + (block.xPct / 100) * sheetW,
      y: sheetY + (block.yPct / 100) * sheetH,
    });
  }

  // Red silk links between blocks
  if (links.length > 0) {
    ctx.save();
    ctx.strokeStyle = vermilion;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 4]);
    for (const link of links) {
      const a = centers.get(link.fromBlockId);
      const b = centers.get(link.toBlockId);
      if (!a || !b) continue;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo((a.x + b.x) / 2, (a.y + b.y) / 2 + 24, b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  let verticalGlyphCount = 0;

  for (const block of blocks) {
    const center = centers.get(block.id);
    if (!center) continue;
    const format = block.layout ?? defaultRoomLayout(block.scale, block.orientation);
    const fontSize = block.relativeSize
      ? block.relativeSize * sheetW
      : (fontSizeForScale(block.scale) * format.size) / 100;
    const lineHeight = (fontSize * format.leading) / 100;
    const spacing = (fontSize * format.tracking) / 100;
    const alignment = format.align === "start" ? 0 : format.align === "center" ? 0.5 : 1;
    const wrapped = wrapRoomText(block.text, block.maxCharsPerColumn ?? format.wrap);
    const fontFamily = fontFamilyForScale(block.scale);
    const textColor = block.ink === "muted" ? inkMuted : inkPrimary;
    const padX = block.material === "bare" ? 8 : 18;
    const padY = block.material === "bare" ? 8 : 16;

    ctx.save();
    ctx.translate(center.x, center.y);
    if (block.rotateDeg) {
      ctx.rotate((block.rotateDeg * Math.PI) / 180);
    }

    if (block.orientation === "vertical") {
      const layout = layoutVerticalCjkText(wrapped.text, {
        fontSize,
        charStep: fontSize + spacing,
        columnStep: lineHeight,
        maxCharsPerColumn: block.text.length || 1,
      });
      verticalGlyphCount += layout.glyphs.length;

      const boxW = layout.width + padX * 2;
      const boxH = layout.height + padY * 2;
      const originX = -boxW / 2;
      const originY = -boxH / 2;

      if (block.material === "sheet" || block.material === "frame") {
        ctx.fillStyle = bgSheet;
        ctx.fillRect(originX, originY, boxW, boxH);
        ctx.strokeStyle = block.material === "frame" ? zoneWander : borderControl;
        ctx.lineWidth = 1;
        ctx.strokeRect(originX + 0.5, originY + 0.5, boxW - 1, boxH - 1);
      }

      ctx.font = `400 ${fontSize}px ${fontFamily}`;
      ctx.fillStyle = textColor;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const rows = wrapped.text.split("\n").map((line) => Array.from(line).length);
      for (const glyph of layout.glyphs) {
        const gx = originX + padX + glyph.x + glyph.offsetX;
        const offset =
          (layout.maxRows - (rows[glyph.column] ?? 0)) * (fontSize + spacing) * alignment;
        const gy = originY + padY + glyph.y + glyph.offsetY + offset;
        ctx.save();
        ctx.translate(gx, gy);
        if (glyph.rotateDeg !== 0) {
          ctx.rotate((glyph.rotateDeg * Math.PI) / 180);
        }
        ctx.fillText(glyph.displayChar, 0, 0);
        ctx.restore();
      }

      if (block.pinned) {
        ctx.fillStyle = vermilion;
        ctx.beginPath();
        ctx.arc(0, originY + 5, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.font = `400 ${fontSize}px ${fontFamily}`;
      const lines = wrapped.text.split("\n");
      ctx.letterSpacing = `${spacing}px`;
      const maxLineW = lines.reduce((m, line) => Math.max(m, ctx.measureText(line).width), 0);
      const boxW = maxLineW + padX * 2;
      const boxH = lines.length * lineHeight + padY * 2 - (lineHeight - fontSize);
      const originX = -boxW / 2;
      const originY = -boxH / 2;

      if (block.material === "sheet" || block.material === "frame") {
        ctx.fillStyle = bgSheet;
        ctx.fillRect(originX, originY, boxW, boxH);
        ctx.strokeStyle = block.material === "frame" ? zoneWander : borderControl;
        ctx.lineWidth = 1;
        ctx.strokeRect(originX + 0.5, originY + 0.5, boxW - 1, boxH - 1);
      }

      ctx.fillStyle = textColor;
      ctx.textAlign =
        format.align === "start" ? "left" : format.align === "center" ? "center" : "right";
      ctx.textBaseline = "middle";
      lines.forEach((line, idx) => {
        ctx.fillText(
          line,
          originX + padX + maxLineW * alignment,
          originY + padY + fontSize / 2 + idx * lineHeight,
        );
      });

      if (block.pinned) {
        ctx.fillStyle = vermilion;
        ctx.beginPath();
        ctx.arc(0, originY + 5, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  // Quiet mono postcard watermark
  ctx.font = '400 11px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = inkMuted;
  ctx.textAlign = "right";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(watermark, sheetX + sheetW - 22, sheetY + sheetH - 18);

  ctx.restore();

  return {
    logicalWidth,
    logicalHeight,
    physicalWidth,
    physicalHeight,
    dpr,
    verticalGlyphCount,
    fontsReady: true,
  };
}

/**
 * Decodes a `data:image/png;base64,...` URL into a `Blob` in-memory without `fetch()`,
 * avoiding CSP `connect-src 'self'` blocks on Web, Android, and iOS WebViews.
 */
export function dataUrlToPngBlob(dataUrl: string): Blob {
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex < 0) {
    throw new Error("Invalid PNG data URL");
  }
  const base64 = dataUrl.slice(commaIndex + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: "image/png" });
}

/**
 * Generates a downloadable `2x` PNG data URL from an offscreen canvas after `document.fonts.ready`.
 */
export async function exportEmptyRoomPostcardPngDataUrl(
  blocks: readonly EmptyRoomExportBlock[],
  links: readonly EmptyRoomExportSilkLink[] = [],
  options: EmptyRoomExportOptions = {},
): Promise<{ dataUrl: string; summary: EmptyRoomRenderSummary }> {
  const canvas = document.createElement("canvas");
  const summary = await renderEmptyRoomPostcardCanvas(canvas, blocks, links, options);
  return { dataUrl: canvas.toDataURL("image/png"), summary };
}
