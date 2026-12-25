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
  for (const a of visible) {
    const x = Math.max(
      half,
      Math.min(width - half, a.lineEndX + (a.side === "left" ? -half : half)),
    );
    const y = Math.max(half, Math.min(height - half, a.y));
    const nearby = bubbles.filter(
      (b) => Math.abs(b.x - x) < 44 && Math.abs(b.y - y) < 44 + avoidanceRadius,
    );
    // The nearest legal center is the original center or a forbidden interval boundary.
    const candidates = [y, ...nearby.flatMap((b) => [b.y - 44, b.y + 44])]
      .filter((v) => v >= half && v <= height - half && Math.abs(v - y) <= avoidanceRadius)
      .sort((u, v) => Math.abs(u - y) - Math.abs(v - y));
    const placed = candidates.find((v) => !nearby.some((b) => dotsOverlap(b, { x, y: v })));
    if (placed !== undefined) {
      bubbles.push({ x, y: placed, size: 44, count: 1, anchorIds: [a.id] });
    } else {
      const distance = (b: MarginBubble) => Math.max(Math.abs(b.x - x), Math.abs(b.y - y));
      const target = nearby.reduce((best, b) => (distance(b) < distance(best) ? b : best));
      target.anchorIds.push(a.id);
      target.count++;
    }
  }
  return bubbles;
}
