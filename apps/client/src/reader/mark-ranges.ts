import {
  isGraphemeRange,
  mergeHighlightSlices,
  snapGraphemeStart,
  snapGraphemeEnd,
} from "@powlshaw/reader-core";
import type { MarkSpan, ReaderHighlightMark, ReaderParagraph, ReaderChapter } from "@/ports/types";

/** Canonical offsets count the source text only, including text inside nested marks. */
export function offsetInParagraph(source: HTMLElement, target: Node, offset: number) {
  if (!source.contains(target)) return null;
  let count = 0;
  const visit = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const size = (node as Text).length;
      count += node === target ? Math.min(size, offset) : size;
      return node === target;
    }
    if (node instanceof Element && node.hasAttribute("data-ps-skip")) return node.contains(target);
    for (let i = 0; i < node.childNodes.length; i++) {
      if (node === target && offset === i) return true;
      if (visit(node.childNodes[i]!)) return true;
    }
    return node === target;
  };
  return visit(source) ? count : null;
}

type Paragraphs = ReadonlyMap<number, Pick<ReaderParagraph, "index" | "text">>;
type TextPart = MarkSpan & { text: string };
function partOf(span: MarkSpan, paragraphs: Paragraphs): TextPart | null {
  const { paragraphIndex, startUtf16, endUtf16 } = span;
  const para = paragraphs.get(paragraphIndex);
  if (
    !para ||
    !Number.isSafeInteger(startUtf16) ||
    !Number.isSafeInteger(endUtf16) ||
    startUtf16 < 0 ||
    endUtf16 > para.text.length ||
    startUtf16 >= endUtf16 ||
    !isGraphemeRange(para.text, startUtf16, endUtf16)
  )
    return null;
  return { paragraphIndex, startUtf16, endUtf16, text: para.text.slice(startUtf16, endUtf16) };
}

/** A browser can put a selection handle between the parts of a single grapheme.
 * Expand to whole characters and trim only the two outside edges. */
export function selectionText(paragraphs: Paragraphs, ranges: readonly MarkSpan[]) {
  const parts: TextPart[] = [];
  for (const range of ranges) {
    const { paragraphIndex, startUtf16, endUtf16 } = range;
    const para = paragraphs.get(paragraphIndex);
    if (
      !para ||
      !Number.isSafeInteger(startUtf16) ||
      !Number.isSafeInteger(endUtf16) ||
      startUtf16 < 0 ||
      endUtf16 < startUtf16 ||
      endUtf16 > para.text.length
    )
      return null;
    if (startUtf16 === endUtf16) continue;
    const part = partOf(
      {
        paragraphIndex,
        startUtf16: snapGraphemeEnd(para.text, startUtf16),
        endUtf16: snapGraphemeStart(para.text, endUtf16),
      },
      paragraphs,
    );
    if (!part || paragraphIndex <= (parts.at(-1)?.paragraphIndex ?? -1)) return null;
    parts.push(part);
  }
  const from = parts.findIndex((p) => !!p.text.trim());
  let to = parts.length;
  while (to > 0 && !parts[to - 1]!.text.trim()) to--;
  if (from < 0) return null;
  const visible = parts.slice(from, to);
  const first = visible[0]!,
    last = visible.at(-1)!;
  const left = paragraphs.get(first.paragraphIndex)!.text,
    right = paragraphs.get(last.paragraphIndex)!.text;
  const start = snapGraphemeEnd(
    left,
    first.startUtf16 + first.text.length - first.text.trimStart().length,
  );
  const end = snapGraphemeStart(right, last.startUtf16 + last.text.trimEnd().length);
  const spans = visible.map(({ paragraphIndex, startUtf16, endUtf16 }, i) => ({
    paragraphIndex,
    startUtf16: i === 0 ? start : startUtf16,
    endUtf16: i === visible.length - 1 ? end : endUtf16,
  }));
  const exact = spans.map((s) => partOf(s, paragraphs)!.text).join("\n");
  return {
    ...spans[0]!,
    exact,
    prefix: left.slice(snapGraphemeStart(left, start - 24, start), start),
    suffix: right.slice(end, snapGraphemeEnd(right, end + 24, end)),
    ...(spans.length > 1 && { spans }),
  };
}

export function validMarkRange(mark: ReaderHighlightMark, text: string) {
  const { startUtf16: start, endUtf16: end } = mark;
  return start < end && isGraphemeRange(text, start, end) && text.slice(start, end) === mark.exact;
}

export function verifiedSpans(
  mark: Partial<MarkSpan> & { spans?: readonly MarkSpan[]; exact?: string },
  lines: Paragraphs,
) {
  if (!Array.isArray(mark.spans) || mark.spans.length < 2 || mark.spans.length > lines.size)
    return null;
  const parts: TextPart[] = [];
  for (const span of mark.spans) {
    if (!span || span.paragraphIndex <= (parts.at(-1)?.paragraphIndex ?? -1)) break;
    const part = partOf(span, lines);
    if (!part) break;
    parts.push(part);
  }
  const first = parts[0];
  if (
    !first ||
    first.paragraphIndex !== mark.paragraphIndex ||
    first.startUtf16 !== mark.startUtf16 ||
    first.endUtf16 !== mark.endUtf16 ||
    parts.length !== mark.spans.length ||
    parts.map((p) => p.text).join("\n") !== mark.exact
  )
    return null;

  return parts;
}

/** Manual [黑幕] is a live UI state. Check every participating paragraph. */
export function readerSpansRevealed(
  root: HTMLElement,
  chapter: Pick<ReaderChapter, "paragraphs">,
  location: Pick<MarkSpan, "paragraphIndex"> & { spans?: readonly MarkSpan[] | undefined },
) {
  const indexes = location.spans?.length
    ? location.spans.map((span) => span.paragraphIndex)
    : [location.paragraphIndex];
  const lines = new Map(chapter.paragraphs.map((paragraph) => [paragraph.index, paragraph]));
  return indexes.every((index) => {
    const paragraph = lines.get(index);
    if (!paragraph) return false;
    if (!paragraph.hasHeimu) return true;
    const source = root.querySelector<HTMLElement>(`[data-para-index="${index}"]`);
    return source?.closest<HTMLElement>(".ps-heimu")?.dataset.revealed === "true";
  });
}

export type PaintedMark = ReaderHighlightMark & { readonly original?: ReaderHighlightMark };
export function projectMarks(
  chapter: ReaderChapter,
  marks: readonly ReaderHighlightMark[],
): PaintedMark[] {
  const lines = new Map(chapter.paragraphs.map((para) => [para.index, para]));
  const out: PaintedMark[] = [];
  for (const mark of marks) {
    if (
      mark.anchorState !== "attached" ||
      (mark.chapterKey ? mark.chapterKey !== chapter.key : mark.chapterIndex !== chapter.index)
    )
      continue;
    if (!mark.spans) {
      const p = lines.get(mark.paragraphIndex);
      if (p && validMarkRange(mark, p.text)) out.push(mark);
      continue;
    }
    const parts = verifiedSpans(mark, lines);
    if (!parts) continue;
    for (const { text, ...span } of parts)
      out.push({ ...mark, ...span, exact: text, original: mark });
  }
  return out;
}

export function originalMark(mark: PaintedMark) {
  return mark.original ?? mark;
}

interface VisualSlice {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly primary?: { readonly color: string; readonly style: string };
  readonly marks: readonly ReaderHighlightMark[];
}

/** Painting needs the top colour only. Materialize the full stack on a hit. */
export function sliceParagraphWithMarks(
  text: string,
  marks: readonly PaintedMark[],
): readonly VisualSlice[] {
  const byId = new Map<string, ReaderHighlightMark>();
  const ranges = marks
    .filter((m) => validMarkRange(m, text))
    .map((m) => {
      byId.set(m.id, originalMark(m));
      return {
        id: m.id,
        startUtf16: m.startUtf16,
        endUtf16: m.endUtf16,
        color: m.color,
        style: m.style,
        hasNote: !!m.note.trim(),
        createdAt: Date.parse(m.createdAt) || 0,
      };
    });
  const result: VisualSlice[] = [];
  let cursor = 0;
  const plain = (end: number) =>
    result.push({ start: cursor, end, text: text.slice(cursor, end), marks: [] });
  for (const slice of mergeHighlightSlices(ranges)) {
    if (slice.startUtf16 > cursor) plain(slice.startUtf16);
    result.push({
      start: slice.startUtf16,
      end: slice.endUtf16,
      text: text.slice(slice.startUtf16, slice.endUtf16),
      primary: { color: slice.primaryColor, style: slice.primaryStyle },
      get marks() {
        return slice.markIds.map((id) => byId.get(id)!);
      },
    });
    cursor = slice.endUtf16;
  }
  if (cursor < text.length || !result.length) plain(text.length);
  return result;
}
