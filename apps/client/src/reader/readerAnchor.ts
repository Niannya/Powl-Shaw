import { verifiedSpans } from "./mark-ranges";
import type { MarkSpan } from "@/ports/types";
export interface ReaderPosition {
  chapterIndex: number;
  chapterKey?: string;
  paragraphIndex?: number;
  startUtf16?: number;
  viewportRatio?: number;
  page?: number;
  scrollOffset?: number;
  followStrip?: boolean;
  atEnd?: boolean;
  /** 打开书时自动回到的位置；只轻提示那一句，不当作跳转来标整段。 */
  resumed?: boolean;
}

export type ReaderLocation = {
  readonly chapterIndex: number;
  readonly chapterKey?: string;
  readonly paragraphIndex?: number;
  readonly startUtf16?: number;
  readonly endUtf16?: number;
  readonly exact?: string;
  readonly matchTerm?: string;
  readonly spans?: readonly MarkSpan[];
  readonly status?: string;
  readonly resumed?: boolean;
};

type Chapter = { index: number; key: string };
type NoteChapter = Chapter & {
  paragraphs?: readonly { index: number; text: string }[];
};
type Mark = Required<
  Pick<ReaderPosition, "chapterKey" | "chapterIndex" | "paragraphIndex" | "startUtf16">
> & {
  anchorState: "attached" | "needs_relocation" | "detached";
  exact?: string;
  endUtf16?: number;
};

export function canUseReaderSpread(
  width: number,
  enabled: boolean,
  vertical: boolean,
  overflow: boolean,
) {
  return enabled && !vertical && overflow && width >= 760;
}

export type NoteJumpTarget =
  | { kind: "detached"; position: null }
  | { kind: "chapter"; position: ReaderPosition; notice?: string }
  | { kind: "sentence"; position: ReaderPosition };

function matchesParagraph(mark: Mark, chapter: NoteChapter) {
  const { paragraphIndex, startUtf16, endUtf16, exact } = mark;
  if (!Number.isSafeInteger(paragraphIndex) || paragraphIndex < 0) return false;
  if (!Number.isSafeInteger(startUtf16) || startUtf16 < 0) return false;
  // Legacy position-only callers have neither a quote nor chapter text.
  if (!chapter.paragraphs) return exact === undefined && endUtf16 === undefined;
  const text = chapter.paragraphs.find((p) => p.index === paragraphIndex)?.text;
  if (text === undefined || startUtf16 >= text.length) return false;
  if (
    endUtf16 !== undefined &&
    (!Number.isSafeInteger(endUtf16) || endUtf16 <= startUtf16 || endUtf16 > text.length)
  )
    return false;
  if (exact === undefined) return true;
  return (
    exact.length > 0 &&
    (endUtf16 === undefined || endUtf16 === startUtf16 + exact.length) &&
    text.startsWith(exact, startUtf16)
  );
}

/** Resolve only within the book selected by ID. Titles are never identifiers. */
export function resolveNoteJumpTarget(
  mark: Mark,
  chapters: readonly NoteChapter[],
): NoteJumpTarget {
  if (mark.anchorState === "detached") return { kind: "detached", position: null };
  const keyed = mark.chapterKey && chapters.find((ch) => ch.key === mark.chapterKey);
  const chapter = keyed || chapters.find((ch) => ch.index === mark.chapterIndex);
  if (!chapter) return { kind: "detached", position: null };
  const position = { chapterKey: chapter.key, chapterIndex: chapter.index };
  if (mark.anchorState === "needs_relocation" || (mark.chapterKey && !keyed))
    return { kind: "chapter", position, notice: "原文位置已变化" };
  if (mark.paragraphIndex === -1)
    return { kind: "chapter", position: { ...position, paragraphIndex: -1 } };
  if (!matchesParagraph(mark, chapter))
    return { kind: "chapter", position, notice: "原文位置已变化" };
  return {
    kind: "sentence",
    position: { ...position, paragraphIndex: mark.paragraphIndex, startUtf16: mark.startUtf16 },
  };
}

export interface ReadingAnchor extends ReaderPosition {
  chapterKey: string;
  paragraphIndex: number;
  startUtf16: number;
  viewportRatio: number;
}

type Clip = Pick<DOMRect, "left" | "right" | "top" | "bottom" | "height" | "width">;
function firstVisible(rects: DOMRectList, box: Clip) {
  for (const rect of rects) {
    if (
      rect.width > 0 &&
      rect.height > 0 &&
      rect.right > box.left &&
      rect.left < box.right &&
      rect.bottom > box.top &&
      rect.top < box.bottom
    )
      return rect;
  }
  return null;
}

// A paragraph may wrap across pages and contain several marked text nodes.
// Searching prefixes keeps the predicate monotone even across column breaks.
function firstCharacter(source: HTMLElement, box: Clip) {
  const doc = source.ownerDocument;
  const walker = doc.createTreeWalker(source, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let base = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest("[data-ps-skip]")) continue;
    const text = (node as Text).data;
    range.selectNodeContents(node);
    if (text.length && firstVisible(range.getClientRects(), box)) {
      let lo = 0,
        hi = text.length;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        range.setEnd(node, mid);
        if (firstVisible(range.getClientRects(), box)) hi = mid;
        else lo = mid;
      }
      // Range offsets are UTF-16. Never store the trailing half of a surrogate pair.
      if (lo > 0 && text.charCodeAt(lo) >= 0xdc00 && text.charCodeAt(lo) <= 0xdfff) lo--;
      while (lo < text.length && /\s/u.test(text[lo]!)) lo++;
      if (lo < text.length) {
        range.setStart(node, lo);
        range.setEnd(node, lo + 1);
        const rect = firstVisible(range.getClientRects(), box);
        if (rect) return { rect, startUtf16: base + lo };
      }
    }
    base += text.length;
  }
  return null;
}

export function captureReadingAnchor(
  container: HTMLElement,
  chapter: Chapter | { chapterIndex: number; chapterKey: string },
  pagination?: { track: HTMLElement; page: number; stride: number },
): ReadingAnchor | null {
  const vertical = container.dataset.mode === "vertical";
  // A centered paged track can be narrower than the frame. Its measure clips adjacent pages.
  const clip =
    container.dataset.mode === "paged" ? container.querySelector(".reader-measure") : null;
  const { left, top, width, height } = (clip ?? container).getBoundingClientRect();
  // Escape, backgrounding or a bookmark can arrive during the CSS transition.
  // Measure against the destination column in the track's current coordinates.
  const x = pagination
    ? pagination.track.getBoundingClientRect().left + pagination.page * pagination.stride
    : left;
  const box = { left: x, right: x + width, top, bottom: top + height, width, height };
  if (!box.width || !box.height) return null;
  for (const source of container.querySelectorAll<HTMLElement>("[data-para-index]")) {
    const paragraphIndex = Number(source.dataset.paraIndex);
    if (!Number.isInteger(paragraphIndex) || paragraphIndex < 0 || !source.dataset.paraIndex)
      continue;
    if (!firstVisible(source.getClientRects(), box)) continue;
    const hit = firstCharacter(source, box);
    if (!hit) continue;
    const ratio = vertical
      ? (box.right - hit.rect.right) / box.width
      : (hit.rect.top - box.top) / box.height;
    return {
      chapterIndex: "index" in chapter ? chapter.index : chapter.chapterIndex,
      chapterKey: "key" in chapter ? chapter.key : chapter.chapterKey,
      paragraphIndex,
      startUtf16: hit.startUtf16,
      viewportRatio: Math.max(0, Math.min(1, ratio)),
    };
  }
  return null;
}

function positionRect(container: HTMLElement, { paragraphIndex, startUtf16 }: ReaderPosition) {
  if (paragraphIndex === undefined || paragraphIndex < 0 || !Number.isInteger(paragraphIndex))
    return null;
  const source = container.querySelector<HTMLElement>(`[data-para-index="${paragraphIndex}"]`);
  if (!source) return null;
  if (startUtf16 !== undefined && Number.isInteger(startUtf16) && startUtf16 >= 0) {
    const doc = container.ownerDocument;
    const walker = doc.createTreeWalker(source, NodeFilter.SHOW_TEXT);
    let offset = startUtf16;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest("[data-ps-skip]")) continue;
      const length = (node as Text).length;
      if (offset < length) {
        const range = doc.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const rect = range.getClientRects()[0];
        if (rect?.height && rect.width) return rect;
        break;
      }
      offset -= length;
    }
  }
  return source.getClientRects()[0] ?? null;
}

/** Called with final column geometry. Subtracting the track cancels its current translation. */
export function placeReaderPosition(
  container: HTMLElement,
  position: ReaderPosition,
  pagination?: { track: HTMLElement; stride: number },
) {
  if (position.atEnd) {
    if (pagination) return Number.MAX_SAFE_INTEGER;
    if (container.dataset.mode === "vertical") container.scrollLeft = -container.scrollWidth;
    else container.scrollTop = container.scrollHeight;
    return 0;
  }
  const rect = positionRect(container, position);
  if (pagination) {
    if (!rect) return position.paragraphIndex === undefined ? (position.page ?? 0) : 0;
    const x = rect.left - pagination.track.getBoundingClientRect().left;
    return Math.floor((x + 1) / pagination.stride);
  }
  const box = container.getBoundingClientRect();
  const ratio = position.viewportRatio;
  const fallback = position.paragraphIndex === undefined ? (position.scrollOffset ?? 0) : 0;
  if (container.dataset.mode === "vertical") {
    container.scrollLeft = rect
      ? container.scrollLeft +
        rect.right -
        box.right +
        (ratio === undefined ? 12 : ratio * box.width)
      : fallback;
  } else {
    container.scrollTop = rect
      ? container.scrollTop + rect.top - box.top - (ratio === undefined ? 16 : ratio * box.height)
      : fallback;
  }
  return 0;
}

// A paged frame owns its transform in React. Route imperative jumps through that same
// layout pass so that folios, margin dots and the next turn stay in sync.
const frames = new WeakMap<
  HTMLElement,
  {
    apply: (position: ReaderPosition) => boolean;
    retain?: () => void;
  }
>();

export function bindReaderFrame(
  container: HTMLElement,
  apply: (position: ReaderPosition) => boolean,
  retain?: () => void,
) {
  frames.set(container, { apply, ...(retain && { retain }) });
  return () => frames.delete(container);
}

// A reflow is not a jump. Let the layout owner keep its original character
// instead of replacing it with the start of a temporary, narrower page.
export function retainReadingAnchor(container: HTMLElement) {
  frames.get(container)?.retain?.();
}

export function restoreReadingAnchor(container: HTMLElement, anchor: ReaderPosition | null) {
  if (!anchor) return false;
  const frame = frames.get(container);
  if (frame) return frame.apply(anchor);
  if (container.dataset.mode === "paged") return false;
  placeReaderPosition(container, anchor);
  return true;
}

/** Same-chapter jump. The caller owns cross-chapter navigation and explicit history. */
export function jumpToReaderLocation(container: HTMLElement, position: ReaderPosition) {
  return restoreReadingAnchor(container, {
    ...position,
    viewportRatio: position.viewportRatio ?? 0.2,
  });
}

export function resolveLocation(
  location: ReaderLocation,
  chapters: readonly NoteChapter[],
): NoteJumpTarget {
  const {
    status,
    chapterIndex,
    chapterKey = "",
    paragraphIndex = -1,
    startUtf16 = 0,
    matchTerm,
  } = location;
  let exact = location.exact;
  if (location.spans) {
    const chapter =
      (chapterKey && chapters.find((c) => c.key === chapterKey)) ||
      chapters.find((c) => c.index === chapterIndex);
    const parts = verifiedSpans(location, new Map(chapter?.paragraphs?.map((p) => [p.index, p])));
    exact = parts?.[0]?.text ?? "";
  }
  const anchor = resolveNoteJumpTarget(
    {
      chapterIndex,
      chapterKey,
      paragraphIndex,
      startUtf16,
      ...(exact !== undefined && { exact }),
      ...(location.endUtf16 !== undefined && { endUtf16: location.endUtf16 }),
      anchorState: status === "detached" || status === "needs_relocation" ? status : "attached",
    },
    chapters,
  );
  if (!matchTerm || anchor.kind !== "sentence") return anchor;
  const text = chapters
    .find((c) => c.index === anchor.position.chapterIndex)
    ?.paragraphs?.find((p) => p.index === paragraphIndex)?.text;
  const pattern = new RegExp(matchTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const offset = text === undefined ? undefined : pattern.exec(text)?.index;
  return offset === undefined
    ? anchor
    : { ...anchor, position: { ...anchor.position, startUtf16: offset } };
}
