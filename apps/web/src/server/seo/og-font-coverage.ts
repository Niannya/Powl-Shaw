// ImageResponse can fetch external font assets for missing glyphs. Read the
// Unicode cmap of the local TrueType/OpenType font before handing it any text.
type GlyphCoverage = (codePoint: number) => boolean;

const glyphCache = new WeakMap<Buffer, GlyphCoverage | null>();

function lowerBound(count: number, endAt: (index: number) => number, codePoint: number): number {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (endAt(mid) < codePoint) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function coverageFormat4(table: Buffer): GlyphCoverage | null {
  if (table.length < 16) return null;
  const count = table.readUInt16BE(6) / 2;
  const ends = 14;
  const starts = ends + 2 * count + 2;
  const deltas = starts + 2 * count;
  const ranges = deltas + 2 * count;
  if (!Number.isInteger(count) || count === 0 || ranges + 2 * count > table.length) return null;

  return (codePoint) => {
    const index = 2 * lowerBound(count, (i) => table.readUInt16BE(ends + 2 * i), codePoint);
    if (index === 2 * count || codePoint < table.readUInt16BE(starts + index)) return false;
    const delta = table.readInt16BE(deltas + index);
    const rangeAddress = ranges + index;
    const rangeOffset = table.readUInt16BE(rangeAddress);
    if (rangeOffset === 0) return ((codePoint + delta) & 0xffff) !== 0;
    const glyphAddress =
      rangeAddress + rangeOffset + 2 * (codePoint - table.readUInt16BE(starts + index));
    if (glyphAddress + 2 > table.length) return false;
    const glyph = table.readUInt16BE(glyphAddress);
    return glyph !== 0 && ((glyph + delta) & 0xffff) !== 0;
  };
}

function coverageFormat12(table: Buffer): GlyphCoverage | null {
  if (table.length < 16) return null;
  const count = table.readUInt32BE(12);
  if (count === 0 || 16 + 12 * count > table.length) return null;
  return (codePoint) => {
    const index = lowerBound(count, (i) => table.readUInt32BE(20 + 12 * i), codePoint);
    if (index === count) return false;
    const address = 16 + 12 * index;
    const start = table.readUInt32BE(address);
    return codePoint >= start && table.readUInt32BE(address + 8) + codePoint - start !== 0;
  };
}

function readCmapCoverage(cmap: Buffer): GlyphCoverage | null {
  const records = cmap.readUInt16BE(2);
  if (4 + 8 * records > cmap.length) return null;
  // The bundled font contains equivalent Unicode and Windows format 12 maps.
  // For overrides, use the last supported Unicode record (OpenType parser order).
  for (let i = records - 1; i >= 0; i -= 1) {
    const record = 4 + 8 * i;
    const platform = cmap.readUInt16BE(record);
    const encoding = cmap.readUInt16BE(record + 2);
    if (platform !== 0 && !(platform === 3 && (encoding === 1 || encoding === 10))) continue;
    const offset = cmap.readUInt32BE(record + 4);
    if (offset + 4 > cmap.length) continue;
    const format = cmap.readUInt16BE(offset);
    if (format === 12 && offset + 8 <= cmap.length) {
      const end = offset + cmap.readUInt32BE(offset + 4);
      if (end <= cmap.length) return coverageFormat12(cmap.subarray(offset, end));
    } else if (format === 4) {
      const end = offset + cmap.readUInt16BE(offset + 2);
      if (end <= cmap.length) return coverageFormat4(cmap.subarray(offset, end));
    }
  }
  return null;
}

function readFontCoverage(font: Buffer): GlyphCoverage | null {
  if (font.length < 12) return null;
  const tableCount = font.readUInt16BE(4);
  if (12 + 16 * tableCount > font.length) return null;
  for (let i = 0; i < tableCount; i += 1) {
    const record = 12 + 16 * i;
    if (font.toString("ascii", record, record + 4) !== "cmap") continue;
    const offset = font.readUInt32BE(record + 8);
    const length = font.readUInt32BE(record + 12);
    if (length < 4 || offset + length > font.length) return null;
    return readCmapCoverage(font.subarray(offset, offset + length));
  }
  return null;
}

export function fontGlyphCoverage(font: Buffer): GlyphCoverage | null {
  const cached = glyphCache.get(font);
  if (cached !== undefined) return cached;
  const coverage = readFontCoverage(font);
  glyphCache.set(font, coverage);
  return coverage;
}
