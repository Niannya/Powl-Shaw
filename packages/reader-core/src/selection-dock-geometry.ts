export interface DockRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export type DockPlacement = "top" | "bottom";
export interface SelectionDockInput {
  /** Rects already transformed to overlay CSS pixels. */
  readonly rects: readonly DockRect[];
  readonly focusRect: DockRect;
  readonly handleRects?: readonly DockRect[];
  readonly viewport: { width: number; height: number };
  readonly insets: {
    top: number;
    bottom: number;
    left?: number;
    right?: number;
    imeBottom?: number;
  };
  readonly width: number;
  readonly height: 84;
  readonly previousPlacement?: DockPlacement;
}
export interface SelectionDockPosition {
  x: number;
  y: number;
  placement: DockPlacement;
  arrowOffsetX: number;
  /** Use a scrollable bottom bar instead of the floating dock and its arrow. */
  fallbackBar?: true;
}
function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}
function area(a: DockRect, b: DockRect) {
  return (
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  );
}
export function solveSelectionDockPosition(input: SelectionDockInput): SelectionDockPosition {
  const {
    viewport,
    insets,
    width,
    height,
    focusRect: focus,
    previousPlacement,
    handleRects = [],
  } = input;
  const left = (insets.left ?? 0) + 12;
  const right = viewport.width - (insets.right ?? 0) - 12;
  const top = insets.top;
  const bottom = viewport.height - Math.max(insets.bottom, insets.imeBottom ?? 0);
  if (right - left < Math.max(268, width) || bottom - top < height) {
    return {
      x: left,
      y: Math.max(top, bottom - height),
      placement: "bottom",
      arrowOffsetX: 0,
      fallbackBar: true,
    };
  }
  if (width < 268 || width > 336 || height !== 84)
    throw new RangeError("Invalid floating dock dimensions");
  const rects = input.rects.filter((r) => r.width > 0 && r.height > 0);
  const focusX = focus.x + focus.width / 2;
  const x = clamp(focusX - width / 2, left, right - width);
  const arrowOffsetX = clamp(focusX - x, 14, width - 14);
  const first = rects.reduce((v, r) => Math.min(v, r.y), focus.y);
  const last = rects.reduce((v, r) => Math.max(v, r.y + r.height), focus.y + focus.height);
  const safe = { x: left, y: top, width: right - left, height: bottom - top };
  function score(placement: DockPlacement) {
    const above = placement === "top";
    const ideal = above ? first - 10 - height : last + 10;
    const y = clamp(ideal, top, bottom - height);
    const dock = { x, y, width, height };
    const overlap = (items: readonly DockRect[]) =>
      items.reduce((sum, r) => sum + area(dock, r), 0);
    const distance = Math.abs((above ? y + height : y) - (focus.y + focus.height / 2));
    const switchCost = previousPlacement && previousPlacement !== placement ? 32 : 0;
    const cost =
      (width * height - area(dock, safe)) * 100 +
      Math.abs(ideal - y) * 10 +
      overlap(handleRects) * 10 +
      overlap(rects) +
      distance * 0.1 +
      switchCost +
      (above ? 0 : 12);
    return { cost, position: { x, y, placement, arrowOffsetX } };
  }
  const upper = score("top"),
    lower = score("bottom");
  return upper.cost <= lower.cost ? upper.position : lower.position;
}
