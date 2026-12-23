export interface SourceByteRange {
  readonly sourceByteStart: number;
  readonly sourceByteEnd: number;
}

export interface TextLocator {
  readonly paragraphIndex: number;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly startCodePoint: number;
  readonly endCodePoint: number;
  readonly sourceByteStart?: number;
  readonly sourceByteEnd?: number;
}

function checkIndex(index: number) {
  if (!Number.isSafeInteger(index) || index < 0)
    throw new RangeError("Expected a nonnegative integer offset");
}

// Conversion accepts all scalar boundaries. A selection additionally needs grapheme boundaries.
export function utf16ToCodePoint(text: string, offset: number): number {
  checkIndex(offset);
  let units = 0,
    points = 0;
  for (const char of text) {
    if (units === offset) return points;
    units += char.length;
    if (units > offset) throw new RangeError("Offset splits a surrogate pair");
    points++;
  }
  if (units !== offset) throw new RangeError("UTF-16 offset out of bounds");
  return points;
}

export function codePointToUtf16(text: string, offset: number): number {
  checkIndex(offset);
  let units = 0,
    points = 0;
  for (const char of text) {
    if (points === offset) return units;
    units += char.length;
    points++;
  }
  if (points !== offset) throw new RangeError("Code point offset out of bounds");
  return units;
}

export function isGraphemeRange(text: string, start: number, end: number): boolean {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    end > text.length
  )
    return false;
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
  const boundary = (index: number) =>
    index === text.length || segments.containing(index)?.index === index;
  return boundary(start) && boundary(end);
}

/** Offsets are paragraph-relative. TXT bytes are absolute in the original file. */
export function createTextLocator(
  text: string,
  startUtf16: number,
  endUtf16: number,
  paragraphIndex = 0,
  bytes?: SourceByteRange,
): TextLocator {
  checkIndex(paragraphIndex);
  if (!isGraphemeRange(text, startUtf16, endUtf16)) throw new RangeError("Invalid grapheme range");
  if (bytes) {
    checkIndex(bytes.sourceByteStart);
    checkIndex(bytes.sourceByteEnd);
    if (bytes.sourceByteEnd < bytes.sourceByteStart) throw new RangeError("Reversed byte range");
  }
  return {
    ...bytes,
    paragraphIndex,
    startUtf16,
    endUtf16,
    startCodePoint: utf16ToCodePoint(text, startUtf16),
    endCodePoint: utf16ToCodePoint(text, endUtf16),
  };
}
