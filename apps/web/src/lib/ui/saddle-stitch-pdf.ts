import { PDFDocument } from "pdf-lib";

// Landscape A4 in PostScript points (`297mm × 210mm`)
export const A4_LANDSCAPE_W = 841.89;
export const A4_LANDSCAPE_H = 595.28;
const HALF_A4_W = A4_LANDSCAPE_W / 2;

export interface SaddleStitchSheetSpec {
  /** 1-based physical A4 sheet index (`1..P/4`). */
  readonly sheetNumber: number;
  /** Front side `[leftPage, rightPage]` (`null` denotes a padded blank page). */
  readonly front: readonly [number | null, number | null];
  /** Back side `[leftPage, rightPage]` (`null` denotes a padded blank page). */
  readonly back: readonly [number | null, number | null];
}

/**
 * Pure imposition order calculator (`09 §3 R2`):
 * Pads source page count to multiple of 4 (`P`), then produces each sheet `s = 0..P/4-1`:
 * - Front side: `[P - 2s, 2s + 1]` (1-indexed)
 * - Back side:  `[2s + 2, P - 2s - 1]` (1-indexed)
 * For an 8-page booklet this yields: `(8,1), (2,7), (6,3), (4,5)`.
 */
export function computeSaddleStitchSheetOrder(pageCount: number): readonly SaddleStitchSheetSpec[] {
  if (!Number.isInteger(pageCount) || pageCount <= 0) {
    return [];
  }
  const paddedTotal = Math.ceil(pageCount / 4) * 4;
  const sheetCount = paddedTotal / 4;
  const pageOrBlank = (n: number): number | null => (n >= 1 && n <= pageCount ? n : null);
  const sheets: SaddleStitchSheetSpec[] = [];

  for (let s = 0; s < sheetCount; s += 1) {
    sheets.push({
      sheetNumber: s + 1,
      front: [pageOrBlank(paddedTotal - 2 * s), pageOrBlank(2 * s + 1)],
      back: [pageOrBlank(2 * s + 2), pageOrBlank(paddedTotal - 2 * s - 1)],
    });
  }
  return sheets;
}

/**
 * Pure client-side A4 Landscape Double-Sided Saddle-Stitch Imposition (`09 §3 R2`):
 * Uses `computeSaddleStitchSheetOrder` so UI preview and generated PDF share one single source of truth.
 */
export async function imposeSaddleStitchA4Pdf(sourceBytes: Uint8Array): Promise<Uint8Array> {
  const srcDoc = await PDFDocument.load(sourceBytes);
  const srcCount = srcDoc.getPageCount();
  if (srcCount === 0) {
    throw new Error("empty_pdf");
  }

  const sheets = computeSaddleStitchSheetOrder(srcCount);
  const outDoc = await PDFDocument.create();

  const drawSlot = async (
    targetPage: ReturnType<PDFDocument["addPage"]>,
    oneBasedPageNumber: number | null,
    slotX: number,
  ) => {
    if (oneBasedPageNumber === null || oneBasedPageNumber < 1 || oneBasedPageNumber > srcCount) {
      return;
    }
    const [embedded] = await outDoc.embedPdf(srcDoc, [oneBasedPageNumber - 1]);
    if (!embedded) return;
    const scale = Math.min(HALF_A4_W / embedded.width, A4_LANDSCAPE_H / embedded.height);
    const drawW = embedded.width * scale;
    const drawH = embedded.height * scale;
    const offsetX = slotX + (HALF_A4_W - drawW) / 2;
    const offsetY = (A4_LANDSCAPE_H - drawH) / 2;
    targetPage.drawPage(embedded, {
      x: offsetX,
      y: offsetY,
      width: drawW,
      height: drawH,
    });
  };

  for (const sheet of sheets) {
    // Front side: [P - 2s, 2s + 1]
    const front = outDoc.addPage([A4_LANDSCAPE_W, A4_LANDSCAPE_H]);
    await drawSlot(front, sheet.front[0], 0);
    await drawSlot(front, sheet.front[1], HALF_A4_W);

    // Back side: [2s + 2, P - 2s - 1]
    const back = outDoc.addPage([A4_LANDSCAPE_W, A4_LANDSCAPE_H]);
    await drawSlot(back, sheet.back[0], 0);
    await drawSlot(back, sheet.back[1], HALF_A4_W);
  }

  return outDoc.save();
}
