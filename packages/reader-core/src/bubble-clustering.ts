import { dotsOverlap } from "@powlshaw/contracts";

export interface MarginAnchor {
  readonly id: string;
  readonly paragraphIndex: number;
  /** Outer edge of the last line and its vertical center, in viewport CSS pixels. */
  readonly lineEndX: number;
  readonly y: number;
  readonly side?: "left" | "right";
  readonly visibility: "shared" | "private_self";
  readonly visible?: boolean;
}
export interface MarginViewport {
  readonly width: number;
  readonly height: number;
  readonly hideSharedBubbles?: boolean;
  readonly avoidanceRadius?: number;
}
export interface MarginBubble {
  readonly x: number;
  readonly y: number;
  readonly size: 44;
  readonly count: number;
  readonly anchorIds: readonly string[];
}
const half = 22;

/** Public margin counts never include personal notes. Centers stay fixed after clustering. */
export function layoutMarginBubbles(
  anchors: readonly MarginAnchor[],
  viewport: MarginViewport,
): MarginBubble[] {
  const { width, height, hideSharedBubbles, avoidanceRadius = 12 } = viewport;
  if (hideSharedBubbles || width < 44 || height < 44) return [];
  if (!Number.isFinite(avoidanceRadius) || avoidanceRadius < 0)
    throw new RangeError("Invalid avoidance radius");
  const bubbles: (Omit<MarginBubble, "anchorIds" | "count"> & {
    anchorIds: string[];
    count: number;
  })[] = [];
  const visible = anchors
    .filter(
      (a) =>
        a.visibility === "shared" &&
        a.visible !== false &&
        a.paragraphIndex >= 0 &&
        a.y >= 0 &&
        a.y < height &&
        a.lineEndX >= 0 &&
        a.lineEndX <= width,
    )
    .sort((a, b) => a.y - b.y || a.paragraphIndex - b.paragraphIndex);
  const yBand = 44 + avoidanceRadius;
  const maxY = height - half;
  let activeStart = 0;
  for (const a of visible) {
    const x = Math.max(
      half,
      Math.min(width - half, a.lineEndX + (a.side === "left" ? -half : half)),
    );
    const y = Math.max(half, Math.min(maxY, a.y));
    const minNearbyY = y - yBand;
    // `y` is monotonically non-decreasing and placed bubble centers never move, so any
    // bubble with `b.y <= y - (44 + avoidanceRadius)` can never be nearby for this or any later anchor.
    while (activeStart < bubbles.length && bubbles[activeStart]!.y <= minNearbyY) {
      activeStart++;
    }
    const nearby: (typeof bubbles)[number][] = [];
    for (let i = activeStart; i < bubbles.length; i++) {
      const b = bubbles[i]!;
      if (Math.abs(b.x - x) < 44 && Math.abs(b.y - y) < yBand) {
        nearby.push(b);
      }
    }
    if (nearby.length === 0) {
      bubbles.push({ x, y, size: 44, count: 1, anchorIds: [a.id] });
      continue;
    }
    // The nearest legal center is the original center or a forbidden interval boundary.
    const candidates: number[] = [y];
    for (let i = 0; i < nearby.length; i++) {
      const by = nearby[i]!.y;
      const above = by - 44;
      if (above >= half && above <= maxY && Math.abs(above - y) <= avoidanceRadius) {
        candidates.push(above);
      }
      const below = by + 44;
      if (below >= half && below <= maxY && Math.abs(below - y) <= avoidanceRadius) {
        candidates.push(below);
      }
    }
    candidates.sort((u, v) => Math.abs(u - y) - Math.abs(v - y));
    let placed: number | undefined;
    for (let i = 0; i < candidates.length; i++) {
      const v = candidates[i]!;
      let overlaps = false;
      for (let j = 0; j < nearby.length; j++) {
        if (dotsOverlap(nearby[j]!, { x, y: v })) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        placed = v;
        break;
      }
    }
    if (placed !== undefined) {
      bubbles.push({ x, y: placed, size: 44, count: 1, anchorIds: [a.id] });
    } else {
      let target = nearby[0]!;
      let bestDist = Math.max(Math.abs(target.x - x), Math.abs(target.y - y));
      for (let i = 1; i < nearby.length; i++) {
        const b = nearby[i]!;
        const dist = Math.max(Math.abs(b.x - x), Math.abs(b.y - y));
        if (dist < bestDist) {
          bestDist = dist;
          target = b;
        }
      }
      target.anchorIds.push(a.id);
      target.count++;
    }
  }
  return bubbles;
}
