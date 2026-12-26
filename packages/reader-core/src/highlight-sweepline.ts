import type { Utf16Range } from "./text-anchor.ts";

export interface HighlightMark extends Utf16Range {
  readonly id: string;
  readonly color: string;
  readonly style: string;
  readonly hasNote: boolean;
  readonly createdAt: number;
}
export interface MergedHighlightSlice extends Utf16Range {
  readonly primaryColor: string;
  readonly primaryStyle: string;
  readonly markIds: readonly string[];
}

// Rank once: notes first, then newest, then stable ID (independent of locale).
function priority(a: HighlightMark, b: HighlightMark) {
  return (
    Number(b.hasNote) - Number(a.hasNote) ||
    b.createdAt - a.createdAt ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

// Persistent priority tree: each event copies just the path to its leaf.
// A slice can keep its snapshot without eagerly copying O(n) IDs per endpoint.
type Tree = { first: string; left: Tree; right: Tree } | null;
function update(tree: Tree, lo: number, hi: number, rank: number, id: string | null): Tree {
  if (hi - lo === 1) return id === null ? null : { first: id, left: null, right: null };
  const mid = Math.floor((lo + hi) / 2);
  let left = tree?.left ?? null,
    right = tree?.right ?? null;
  if (rank < mid) left = update(left, lo, mid, rank, id);
  else right = update(right, mid, hi, rank, id);
  const first = left?.first ?? right?.first;
  return first === undefined ? null : { first, left, right };
}
function collect(tree: Tree, ids: string[]) {
  if (!tree) return;
  if (!tree.left && !tree.right) ids.push(tree.first);
  else {
    collect(tree.left, ids);
    collect(tree.right, ids);
  }
}

/** O(n log n) sweep. Only materialize hit lists on demand (quadratic total IDs in the worst case). */
export function mergeHighlightSlices(marks: readonly HighlightMark[]): MergedHighlightSlice[] {
  if (marks.length === 0) return [];
  const byId = new Map<string, HighlightMark>();
  const ranked = [...marks].sort(priority);
  const events: { at: number; rank: number; start: boolean; id: string }[] = [];
  for (let rank = 0; rank < ranked.length; rank++) {
    const mark = ranked[rank]!;
    const { id, startUtf16, endUtf16 } = mark;
    if (
      !Number.isSafeInteger(startUtf16) ||
      !Number.isSafeInteger(endUtf16) ||
      startUtf16 < 0 ||
      endUtf16 <= startUtf16 ||
      !Number.isFinite(mark.createdAt)
    )
      throw new RangeError("Invalid highlight");
    if (byId.has(id)) throw new Error("Duplicate highlight ID");
    byId.set(id, mark);
    events.push(
      { at: startUtf16, rank, start: true, id },
      { at: endUtf16, rank, start: false, id },
    );
  }
  events.sort((a, b) => a.at - b.at || Number(a.start) - Number(b.start));
  const slices: MergedHighlightSlice[] = [];
  let active: Tree = null,
    previous = 0;
  for (const event of events) {
    if (active && previous < event.at) {
      const snapshot: Tree = active;
      const primary = byId.get(snapshot.first)!;
      let hits: string[] | undefined;
      slices.push({
        startUtf16: previous,
        endUtf16: event.at,
        primaryColor: primary.color,
        primaryStyle: primary.style,
        get markIds() {
          if (!hits) {
            hits = [];
            collect(snapshot, hits);
          }
          return hits;
        },
      });
    }
    active = update(active, 0, marks.length, event.rank, event.start ? event.id : null);
    previous = event.at;
  }
  return slices;
}
