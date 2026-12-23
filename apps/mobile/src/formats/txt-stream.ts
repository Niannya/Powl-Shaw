import { createTextLocator, rebindTextAnchor, type TextLocator } from "@powlshaw/contracts";
import { CHUNK, MAX_BOOK_BYTES, readExact, type ByteSource } from "./streaming-zip";

export type Encoding = "utf-8" | "gb18030" | "big5" | "utf-16le" | "utf-16be";

export function detectEncoding(bytes: Uint8Array): Encoding {
  if (bytes[0] === 255 && bytes[1] === 254) return "utf-16le";
  if (bytes[0] === 254 && bytes[1] === 255) return "utf-16be";
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return "utf-8";
  let even = 0,
    odd = 0;
  bytes.forEach((b, i) => {
    if (!b) {
      if (i % 2) odd++;
      else even++;
    }
  });
  const pairs = Math.floor(bytes.length / 2);
  if (pairs && odd > pairs * 0.4 && !even) return "utf-16le";
  if (pairs && even > pairs * 0.4 && !odd) return "utf-16be";
  if (even + odd) throw new Error("Binary data");
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
    return "utf-8";
  } catch {
    return "gb18030";
  }
}

export async function* decodeText(source: ByteSource, encoding?: Encoding, chunkSize = CHUNK) {
  if (
    !Number.isInteger(chunkSize) ||
    chunkSize < 65536 ||
    chunkSize > 262144 ||
    !Number.isSafeInteger(source.size) ||
    source.size < 0 ||
    source.size > MAX_BOOK_BYTES
  )
    throw new Error("Invalid text size");
  let decoder: TextDecoder | undefined;
  for (let start = 0; start < source.size; start += chunkSize) {
    const chunk = await readExact(source, start, Math.min(chunkSize, source.size - start));
    decoder ??= new TextDecoder(encoding ?? detectEncoding(chunk));
    const text = decoder.decode(chunk, { stream: true });
    if (text.includes("\0")) throw new Error("Binary data");
    yield text;
  }
  if (decoder) yield decoder.decode();
}

export async function encodingPreview(source: ByteSource) {
  const windows = [];
  let utf16: Encoding = "utf-16le";
  for (const percent of [0, 50, 98]) {
    const start = Math.floor((source.size * percent) / 200) * 2;
    const data = await readExact(source, start, Math.min(4096, source.size - start));
    if (!percent && detectEncoding(data) === "utf-16be") utf16 = "utf-16be";
    const preview = (label: Encoding) =>
      new TextDecoder(label).decode(data, { stream: start + data.length < source.size });
    windows.push({
      percent,
      start,
      utf8: preview("utf-8"),
      gb18030: preview("gb18030"),
      big5: preview("big5"),
      utf16: preview(utf16),
    });
  }
  return windows;
}

// Index one bounded paragraph at a time. A byte range must start and end on
// actual decoder boundaries. In particular a dangling lead byte cannot match.
export interface IndexedParagraph {
  text: string;
  sourceByteStart: number;
  bytes: Uint8Array;
}
interface Mark {
  locator: TextLocator;
  quote: string;
  prefix?: string;
  suffix?: string;
}
export function rebindMark<T extends Mark>(
  mark: T,
  rows: readonly IndexedParagraph[],
  encoding: Encoding,
) {
  const {
    sourceByteStart: start,
    sourceByteEnd: end,
    paragraphIndex,
    startUtf16,
    endUtf16,
  } = mark.locator;
  const lost = { ...mark, anchor_state: "needs_relocation" as const };
  if (!mark.quote.trim() || mark.quote.includes("\uFFFD")) return lost;
  try {
    if (start !== undefined || end !== undefined) {
      if (start === undefined || end === undefined || !(start < end)) return lost;
      const index = rows.findIndex(
        (r) => r.sourceByteStart <= start && r.sourceByteStart + r.bytes.length >= end,
      );
      const row = rows[index];
      if (!row) return lost;
      const offset = (n: number) =>
        new TextDecoder(encoding, { fatal: true, ignoreBOM: row.sourceByteStart !== 0 }).decode(
          row.bytes.subarray(0, n - row.sourceByteStart),
        ).length;
      const a = offset(start),
        b = offset(end);
      if (a >= b || row.text.slice(a, b).includes("\uFFFD")) return lost;
      return {
        ...mark,
        anchor_state: "bound" as const,
        locator: createTextLocator(row.text, a, b, index, {
          sourceByteStart: start,
          sourceByteEnd: end,
        }),
      };
    }
    const result = rebindTextAnchor(
      rows.map((r) => r.text),
      {
        paragraphIndex,
        start: startUtf16,
        end: endUtf16,
        exact: mark.quote,
        prefix: mark.prefix ?? "",
        suffix: mark.suffix ?? "",
      },
    );
    if (result.status === "context" || result.status === "exact") {
      const text = rows[result.paragraphIndex]!.text;
      if (text.slice(result.start, result.end) === mark.quote)
        return {
          ...mark,
          anchor_state: "bound" as const,
          locator: createTextLocator(text, result.start, result.end, result.paragraphIndex),
        };
    }
  } catch {
    return lost;
  }
  return lost;
}
