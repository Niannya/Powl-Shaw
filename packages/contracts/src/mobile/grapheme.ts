// Adjacent printable ASCII and unified ideographs are independent graphemes.
// Keep the entire run of other code units between such boundaries. In particular,
// a fixed lookbehind cannot decide regional-indicator parity or long ZWJ sequences.
function plain(code: number) {
  return (code >= 0x20 && code <= 0x7e) || (code >= 0x4e00 && code <= 0x9fff);
}

function independent(text: string, pos: number) {
  return (
    pos === 0 ||
    pos === text.length ||
    (plain(text.charCodeAt(pos - 1)) && plain(text.charCodeAt(pos)))
  );
}

let segmenter: Intl.Segmenter | undefined;
function clusterAt(text: string, pos: number) {
  let left = pos - 1;
  while (!independent(text, left)) left--;
  let right = pos + 1;
  while (!independent(text, right)) right++;
  // Older WebViews without a segmenter can only use the known-safe boundaries.
  if (typeof Intl.Segmenter !== "function") return { left, right };
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const part = segmenter.segment(text.slice(left, right)).containing(pos - left)!;
  const start = left + part.index;
  return { left: start, right: start + part.segment.length };
}

export function isGraphemeBoundary(text: string, pos: number): boolean {
  return (
    Number.isInteger(pos) &&
    pos >= 0 &&
    pos <= text.length &&
    (independent(text, pos) || clusterAt(text, pos).left === pos)
  );
}

export function isGraphemeRange(text: string, start: number, end: number): boolean {
  return (
    start <= end &&
    isGraphemeBoundary(text, start) &&
    (start === end || isGraphemeBoundary(text, end))
  );
}

function clamp(pos: number, min: number, max: number) {
  return Number.isFinite(pos) ? Math.min(max, Math.max(min, Math.trunc(pos))) : min;
}

/** Trim the beginning of a context snippet forward to a cluster boundary. */
export function snapGraphemeStart(text: string, pos: number, limit = text.length): number {
  const max = clamp(limit, 0, text.length);
  const cursor = clamp(pos, 0, max);
  if (independent(text, cursor)) return cursor;
  const hit = clusterAt(text, cursor);
  return hit.left === cursor ? cursor : Math.min(max, hit.right);
}

/** Trim the end of a context snippet backward to a cluster boundary. */
export function snapGraphemeEnd(text: string, pos: number, limit = 0): number {
  const min = clamp(limit, 0, text.length);
  const cursor = clamp(pos, min, text.length);
  return independent(text, cursor) ? cursor : Math.max(min, clusterAt(text, cursor).left);
}
