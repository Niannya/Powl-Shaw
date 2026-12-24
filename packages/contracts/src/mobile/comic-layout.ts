export interface ComicLocator {
  readonly bookId: string;
  readonly contentRevision: number;
  readonly pageAssetId: string;
  readonly sourceOrdinal: number;
  readonly normalizedFocus: { readonly x: number; readonly y: number };
}

export interface ComicLayoutOptions {
  readonly singleCover?: boolean;
  readonly direction?: "ltr" | "rtl";
  /** A manual shift inserts a blank immediately before the specified zero-based source page. */
  readonly slotDeltas?: Readonly<Partial<Record<number, 1>>>;
}

export interface ComicPlacement {
  readonly sourceOrdinal: number;
  readonly slot: number;
  readonly spread: number;
  readonly side: "left" | "right" | "full";
}

export function layoutComicPages(
  pages: readonly { width: number; height: number }[],
  options: ComicLayoutOptions = {},
): ComicPlacement[] {
  let cursor = 0;
  return pages.map(({ width, height }, sourceOrdinal) => {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
      throw new RangeError("Invalid page dimensions");
    if (options.slotDeltas?.[sourceOrdinal] === 1) cursor++;
    const full = (sourceOrdinal === 0 && options.singleCover) || 20 * width > 23 * height;
    if (full && cursor % 2) cursor++;
    const slot = cursor;
    cursor += full ? 2 : 1;
    const left = slot % 2 === (options.direction === "rtl" ? 1 : 0);
    return {
      sourceOrdinal,
      slot,
      spread: Math.floor(slot / 2),
      side: full ? "full" : left ? "left" : "right",
    };
  });
}

export function spreadHeight(
  width: number,
  height: number,
  r1: number,
  r2: number,
  gap: 0 | 2 = 0,
) {
  if (![width, height, r1, r2].every((n) => Number.isFinite(n) && n > 0) || width < gap)
    throw new RangeError("Invalid spread geometry");
  return Math.floor(Math.min(height, (width - gap) / (r1 + r2)));
}

interface Point {
  readonly x: number;
  readonly y: number;
}
export interface AnnotationDot extends Point {
  readonly paragraphIndex: number;
  readonly column: number;
  readonly visibility?: "private_self" | "shared";
  readonly count?: number;
}

export function dotsOverlap(a: Point, b: Point): boolean {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) < 44;
}

function place(dots: AnnotationDot[]) {
  const x = Math.round(dots.reduce((sum, p) => sum + p.x, 0) / dots.length);
  const y = Math.round(dots.reduce((sum, p) => sum + p.y, 0) / dots.length);
  const count = dots.reduce((sum, p) => sum + (p.count ?? 1), 0);
  return { x, y, count, label: count > 99 ? "99+" : String(count), dots };
}

/** Input is in reading order, after excluding unsafe margins and folds. */
export function clusterAnnotationDots(dots: readonly AnnotationDot[], cleanPage = false) {
  const placed: ReturnType<typeof place>[] = [];
  if (cleanPage) return placed;
  const groups: AnnotationDot[][] = [];
  for (const dot of dots) {
    if (dot.visibility === "private_self" || dot.paragraphIndex < 0) continue;
    // Compare to the first point, not the last, to keep chains of short lines local.
    const group = groups.at(-1);
    if (group && group[0]!.column === dot.column && dotsOverlap(group[0]!, dot)) group.push(dot);
    else groups.push([dot]);
  }
  // Rounding and centroid movement can introduce new collisions, even across columns.
  for (const group of groups) {
    let current = place(group);
    let i = 0;
    while (i < placed.length) {
      const other = placed[i]!;
      if (!dotsOverlap(other, current)) {
        i++;
        continue;
      }
      placed.splice(i, 1);
      current = place([...other.dots, ...current.dots]);
      i = 0;
    }
    placed.push(current);
  }
  return placed;
}
