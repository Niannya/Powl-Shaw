import { dotsOverlap, type AnnotationDot } from "@powlshaw/contracts";

interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export interface DropletViewport {
  width: number;
  height: number;
  hideSharedBubbles?: boolean;
  safeArea?: Partial<Bounds>;
  edgeGuard?: number;
  hinge?: Bounds;
}
export function clusterDroplets<T extends AnnotationDot>(
  input: readonly T[],
  viewport: DropletViewport,
) {
  const { width, height, hinge, safeArea = {}, edgeGuard = 20 } = viewport;
  const clusters: { x: number; y: number; count: number; label: string; dots: T[] }[] = [];
  let fallbackFooterCount = 0;
  if (viewport.hideSharedBubbles) return { clusters, fallbackFooterCount };
  function safe({ x, y }: { x: number; y: number }) {
    return (
      x - 22 >= Math.max(20, edgeGuard, safeArea.left ?? 0) &&
      x + 22 <= width - Math.max(20, edgeGuard, safeArea.right ?? 0) &&
      y - 22 >= (safeArea.top ?? 0) &&
      y + 22 <= height - (safeArea.bottom ?? 0) &&
      (!hinge ||
        x + 22 <= hinge.left ||
        x - 22 >= hinge.right ||
        y + 22 <= hinge.top ||
        y - 22 >= hinge.bottom)
    );
  }
  const sorted = input
    .filter((p) => p.visibility !== "private_self" && p.paragraphIndex >= 0 && safe(p))
    .sort((a, b) => a.paragraphIndex - b.paragraphIndex);
  const groups: T[][] = [];
  for (const p of sorted) {
    const group = groups.at(-1),
      first = group?.[0];
    if (group && first && first.column === p.column && dotsOverlap(first, p)) group.push(p);
    else groups.push([p]);
  }
  // Recheck actual rounded positions across all columns. Never move an accepted
  // target: a centroid collision must not join distant dialogue chains.
  for (const dots of groups) {
    const x = Math.round(dots.reduce((s, d) => s + d.x, 0) / dots.length);
    const y = Math.round(dots.reduce((s, d) => s + d.y, 0) / dots.length);
    const count = dots.reduce((s, d) => s + (d.count ?? 1), 0);
    if (!safe({ x, y }) || clusters.some((c) => dotsOverlap(c, { x, y })))
      fallbackFooterCount += count;
    else clusters.push({ x, y, count, label: count > 99 ? "99+" : String(count), dots });
  }
  return { clusters, fallbackFooterCount };
}
