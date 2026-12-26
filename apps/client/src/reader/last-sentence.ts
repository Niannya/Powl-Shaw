const segmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "sentence" })
    : null;
const graphemes =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;
const MAX = 160;

function snapForward(text: string, offset: number) {
  if (!graphemes) return offset;
  for (const part of graphemes.segment(text)) {
    if (part.index >= offset) return part.index;
    if (part.index + part.segment.length > offset) return part.index + part.segment.length;
  }
  return text.length;
}

function snapBackward(text: string, offset: number) {
  if (!graphemes) return offset;
  if (offset >= text.length) return text.length;
  let last = 0;
  for (const part of graphemes.segment(text)) {
    if (part.index >= offset) return part.index;
    last = part.index;
    if (part.index + part.segment.length === offset) return offset;
    if (part.index + part.segment.length > offset) return part.index;
  }
  return last;
}

/**
 * 从续读位置起取一句话。位置在句中时只取这一屏看得见的后半句；
 * 后半句太短、认不出上下文时，顺延到下一句。
 */
export function sentenceFrom(text: string, offset: number): { start: number; end: number } | null {
  if (!segmenter || offset >= text.length) return null;
  for (const { index, segment } of segmenter.segment(text)) {
    const end = snapBackward(text, index + segment.trimEnd().length);
    const start = snapForward(
      text,
      Math.max(index + (segment.length - segment.trimStart().length), offset),
    );
    if (end - start < 6 && index + segment.length < text.length) continue;
    if (end > start) return { start, end: snapBackward(text, Math.min(end, start + MAX)) };
  }
  return null;
}
