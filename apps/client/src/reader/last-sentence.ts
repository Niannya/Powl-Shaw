const segmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "sentence" })
    : null;
const MAX = 160;

/**
 * 从续读位置起取一句话。位置在句中时只取这一屏看得见的后半句；
 * 后半句太短、认不出上下文时，顺延到下一句。
 */
export function sentenceFrom(text: string, offset: number): { start: number; end: number } | null {
  if (!segmenter || offset >= text.length) return null;
  for (const { index, segment } of segmenter.segment(text)) {
    const end = index + segment.trimEnd().length;
    const start = Math.max(index + (segment.length - segment.trimStart().length), offset);
    if (end - start < 6 && index + segment.length < text.length) continue;
    if (end > start) return { start, end: Math.min(end, start + MAX) };
  }
  return null;
}
