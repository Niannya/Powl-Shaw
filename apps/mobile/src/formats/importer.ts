import { openEpub } from "./epub-loader";
import { openCbz, textPages } from "./md-cbz-loader";
import { MAX_MOBI_BYTES, inspectMobi, mobiPages, mobiText, unsupported } from "./mobi-gate";
import { readExact, MAX_BOOK_BYTES, type ByteSource } from "./streaming-zip";
import {
  detectEncoding,
  encodingPreview,
  rebindMark,
  type Encoding,
  type IndexedParagraph,
} from "./txt-stream";

const block = 65536;
// SHA-256 compression constants. WebCrypto digest requires a contiguous input.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n));
export async function streamingSha256(source: ByteSource, onRead?: (bytes: number) => void) {
  if (!Number.isSafeInteger(source.size) || source.size < 0 || source.size > MAX_BOOK_BYTES)
    unsupported();
  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  function compress(bytes: Uint8Array) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i + 64 <= bytes.length; i += 64) {
      for (let j = 0; j < 16; j++) w[j] = view.getUint32(i + 4 * j);
      for (let j = 16; j < 64; j++) {
        const x = w[j - 15]!,
          y = w[j - 2]!;
        w[j] =
          w[j - 16]! +
          (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) +
          w[j - 7]! +
          (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
      }
      let a = state[0]!,
        b = state[1]!,
        c = state[2]!,
        d = state[3]!,
        e = state[4]!,
        f = state[5]!,
        g = state[6]!,
        h = state[7]!;
      for (let j = 0; j < 64; j++) {
        const t =
          h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + K[j]! + w[j]!;
        const u = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        h = g;
        g = f;
        f = e;
        e = (d + t) | 0;
        d = c;
        c = b;
        b = a;
        a = (t + u) | 0;
      }
      state[0] = state[0]! + a;
      state[1] = state[1]! + b;
      state[2] = state[2]! + c;
      state[3] = state[3]! + d;
      state[4] = state[4]! + e;
      state[5] = state[5]! + f;
      state[6] = state[6]! + g;
      state[7] = state[7]! + h;
    }
  }
  const rem = source.size % 64,
    tail = new Uint8Array(rem < 56 ? 64 : 128);
  let lastYield = performance.now();
  for (let offset = 0; offset < source.size; offset += block) {
    const chunk = await readExact(source, offset, Math.min(block, source.size - offset));
    compress(chunk);
    if (chunk.length % 64) tail.set(chunk.subarray(chunk.length - rem));
    onRead?.(offset + chunk.length);
    // In-memory ByteSources may resolve in microtasks indefinitely. Give the
    // shell a chance to present progress between hash windows.
    if (typeof window !== "undefined" && performance.now() - lastYield >= 16) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  }
  tail[rem] = 128;
  new DataView(tail.buffer).setBigUint64(tail.length - 8, BigInt(source.size) * 8n);
  compress(tail);
  return Array.from(state, (n) => n.toString(16).padStart(8, "0")).join("");
}

export interface TxtParagraph extends IndexedParagraph {
  sourceByteEnd: number;
}
function checkSize(source: ByteSource, max = MAX_BOOK_BYTES) {
  if (!Number.isSafeInteger(source.size) || source.size <= 0 || source.size > max) unsupported();
}
// Newline bytes cannot be trail bytes in UTF-8, GB18030 or Big5.
// For very long lines advance to a complete character before splitting.
export async function* txtParagraphs(source: ByteSource, encoding: Encoding) {
  checkSize(source);
  const wide = encoding.startsWith("utf-16"),
    step = wide ? 2 : 1;
  const decoder = new TextDecoder(encoding, { ignoreBOM: true });
  let start = 0,
    carry = new Uint8Array(0),
    skipLF = false;
  for (let pos = 0; pos < source.size; pos += block) {
    const chunk = await readExact(source, pos, Math.min(block, source.size - pos));
    const data = new Uint8Array(carry.length + chunk.length);
    data.set(carry);
    data.set(chunk, carry.length);
    const base = pos - carry.length;
    const final = pos + chunk.length === source.size;
    function unit(i: number) {
      return !wide
        ? data[i]!
        : encoding === "utf-16le"
          ? data[i]! + 256 * data[i + 1]!
          : 256 * data[i]! + data[i + 1]!;
    }
    if (!pos) {
      if (wide && unit(0) === 0xfeff) start = 2;
      if (encoding === "utf-8" && data[0] === 239 && data[1] === 187 && data[2] === 191) start = 3;
    }
    function row(end: number): TxtParagraph {
      const bytes = data.slice(start - base, end);
      const text = decoder.decode(bytes, { stream: true }) + decoder.decode();
      if (text.includes("\0")) unsupported();
      return { bytes, text, sourceByteStart: start, sourceByteEnd: base + end };
    }
    let i = start - base;
    while (i + step <= data.length) {
      const b = unit(i);
      if (skipLF) {
        skipLF = false;
        if (b === 10) {
          i += step;
          start = base + i;
          continue;
        }
      }
      if (b === 10 || b === 13) {
        if (i > start - base) yield row(i);
        skipLF = b === 13;
        i += step;
        start = base + i;
        continue;
      }
      if (i - (start - base) >= 2 * block) {
        yield row(i);
        start = base + i;
      }
      if (!final && i + 4 > data.length) break;
      if (wide)
        i += b >= 0xd800 && b <= 0xdbff && unit(i + 2) >= 0xdc00 && unit(i + 2) <= 0xdfff ? 4 : 2;
      else if (b < 128) i++;
      else if (encoding === "utf-8") {
        i++;
        while (i < data.length && (data[i]! & 192) === 128 && i - (start - base) < 2 * block + 4)
          i++;
      } else {
        const trail = data[i + 1]!;
        if (
          b >= 129 &&
          b <= 254 &&
          encoding === "gb18030" &&
          trail >= 48 &&
          trail <= 57 &&
          data[i + 2]! >= 129 &&
          data[i + 2]! <= 254 &&
          data[i + 3]! >= 48 &&
          data[i + 3]! <= 57
        )
          i += 4;
        else i += b >= 129 && b <= 254 && trail >= 64 && trail <= 254 && trail !== 127 ? 2 : 1;
      }
    }
    if (final) {
      if (start < source.size) yield row(data.length);
    } else carry = data.slice(start - base);
  }
}

const heading =
  /^(?:第[零〇一二三四五六七八九十百千万两壹贰叁\d０-９]+[章回卷节部篇]|序章|序言|尾声|后记|番外|chapter\s+\w+)/iu;
type ChapterIndex = { title: string; paragraphIndex: number; sourceByteStart: number };
function chapterStart(row: TxtParagraph, index: number): ChapterIndex | undefined {
  const line = row.text.trim();
  const title = line.length <= 120 && heading.test(line) ? line : "";
  if (title || !index)
    return {
      title: title || "正文",
      paragraphIndex: index,
      sourceByteStart: row.sourceByteStart,
    };
}

function byteSource(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.length,
    read: async (start, length) => bytes.subarray(start, start + length),
  };
}

/** Keep the same paragraph boundaries as byte-based mark rebinding, including whitespace. */
export async function decodeTxtChaptersFromBytes(rawBytes: Uint8Array, encoding: Encoding) {
  const chapters: (ChapterIndex & { paragraphs: string[] })[] = [];
  let count = 0;
  for await (const row of txtParagraphs(byteSource(rawBytes), encoding)) {
    const start = chapterStart(row, count++);
    if (start) chapters.push({ ...start, paragraphs: [] });
    chapters.at(-1)!.paragraphs.push(row.text);
  }
  if (!count) unsupported();
  return chapters;
}

type Mark = Parameters<typeof rebindMark>[0];
function rebindChapterMark<T extends Mark>(
  mark: T,
  paragraphs: TxtParagraph[],
  chapters: ChapterIndex[],
  encoding: Encoding,
) {
  const rebound = rebindMark(mark, paragraphs, encoding);
  if (rebound.anchor_state !== "bound") return rebound;
  const globalIndex = rebound.locator.paragraphIndex;
  const chapterIndex = chapters.findLastIndex((chapter) => chapter.paragraphIndex <= globalIndex);
  return {
    ...rebound,
    chapterIndex,
    locator: {
      ...rebound.locator,
      paragraphIndex: globalIndex - chapters[chapterIndex]!.paragraphIndex,
    },
  };
}

type Generation<T extends Mark> = {
  generation: number;
  encoding: Encoding;
  paragraphs: TxtParagraph[];
  chapters: ChapterIndex[];
  marks: ReturnType<typeof rebindChapterMark<T>>[];
};
export async function redecodeTxtBook<T extends Mark>(
  source: ByteSource,
  encoding: Encoding,
  old: { generation: number; marks: readonly T[] },
  hooks: {
    preview?: (windows: Awaited<ReturnType<typeof encodingPreview>>) => void | Promise<void>;
    stage?: (draft: Generation<T>) => Promise<void>;
    swap: (draft: Generation<T>, expectedGeneration: number) => void | Promise<void>;
    signal?: AbortSignal;
  },
) {
  checkSize(source);
  const check = () => hooks.signal?.throwIfAborted();
  check();
  const expectedGeneration = old.generation;
  const windows = await encodingPreview(source);
  await hooks.preview?.(windows);
  check();
  const paragraphs: TxtParagraph[] = [],
    chapters: ChapterIndex[] = [];
  for await (const row of txtParagraphs(source, encoding)) {
    check();
    const start = chapterStart(row, paragraphs.length);
    if (start) chapters.push(start);
    paragraphs.push(row);
  }
  if (!paragraphs.length) unsupported();
  const draft = {
    generation: expectedGeneration + 1,
    encoding,
    paragraphs,
    chapters,
    marks: old.marks.map((mark) => rebindChapterMark(mark, paragraphs, chapters, encoding)),
  };
  check();
  await hooks.stage?.(draft);
  check();
  // Storage owns one transactional compare-and-swap of the active generation.
  await hooks.swap(draft, expectedGeneration);
  return draft;
}

export interface ImportProgress {
  stage: "hash" | "index" | "done";
  percent: number;
  detail: string;
}
export async function importBook(
  source: ByteSource,
  name: string,
  options: {
    encoding?: Encoding;
    onProgress?: (event: ImportProgress) => void;
    onPage?: (page: Document, index: number) => Promise<void> | void;
    onParagraph?: (row: TxtParagraph, index: number) => Promise<void> | void;
    singleCover?: boolean;
  } = {},
) {
  const ext = name.split(".").pop()!.toLowerCase();
  const mobi = ext === "mobi" || ext === "azw3";
  if (!mobi && !["epub", "txt", "md", "markdown", "cbz", "zip"].includes(ext)) unsupported();
  checkSize(source, mobi ? MAX_MOBI_BYTES : MAX_BOOK_BYTES);
  const magic = await readExact(source, 0, Math.min(5, source.size));
  if (/^%PDF-|^Rar!/.test(String.fromCharCode(...magic))) unsupported();
  if (mobi) await inspectMobi(source);
  const emit = options.onProgress;
  let last = -1;
  function progress(stage: ImportProgress["stage"], value: number, detail: string) {
    const percent = Math.floor(value);
    if (percent > last) {
      last = percent;
      emit?.({ stage, percent, detail });
    }
  }
  progress("hash", 0, "正在读取文件");
  // Capture the same bounded reads that are hashed, before any decoding.
  const rawBytes = ext === "txt" ? new Uint8Array(source.size) : undefined;
  const hashSource: ByteSource = rawBytes
    ? {
        size: source.size,
        async read(offset, length) {
          const chunk = await readExact(source, offset, length);
          rawBytes.set(chunk, offset);
          return chunk;
        },
      }
    : source;
  const stableIdentity =
    "sha256:" +
    (await streamingSha256(hashSource, (n) =>
      progress("hash", (60 * n) / source.size, "正在读取文件"),
    ));
  progress("index", 61, "正在解析内容");
  function done<T extends { format: string }>(result: T) {
    progress("done", 100, "导入完成");
    return { ...result, stableIdentity };
  }
  if (ext === "epub") {
    const book = await openEpub(source);
    return done({ format: "epub" as const, book, isFixedLayout: book.isFixedLayout });
  }
  if (mobi) {
    const pages = () => mobiPages(source);
    if (options.onPage) {
      let index = 0;
      for await (const page of pages()) await options.onPage(page, index++);
      if (!index) unsupported();
    } else {
      let read = 0;
      for await (const text of mobiText(source)) {
        read += text.length;
        progress("index", 61 + Math.min(38, (38 * read) / source.size), "正在检查正文");
      }
    }
    return done({ format: "mobi" as const, pages });
  }
  if (ext === "md" || ext === "markdown") {
    const pages = () => textPages(source, true, options.encoding);
    if (options.onPage) {
      let index = 0;
      for await (const page of pages()) await options.onPage(page, index++);
    }
    return done({ format: "md" as const, pages });
  }
  if (rawBytes) {
    const encoding = options.encoding ?? detectEncoding(rawBytes.subarray(0, block));
    const paragraphs = () => txtParagraphs(byteSource(rawBytes), encoding);
    const chapters: ChapterIndex[] = [];
    let count = 0;
    for await (const row of paragraphs()) {
      const start = chapterStart(row, count);
      if (start) chapters.push(start);
      if (options.onParagraph) await options.onParagraph(row, count);
      count++;
      progress("index", 61 + (38 * row.sourceByteEnd) / source.size, "正在划分章节");
    }
    if (!count) unsupported();
    return done({
      format: "txt" as const,
      rawBytes,
      encoding,
      chapters,
      paragraphs,
      paragraphCount: count,
    });
  }
  const comic = await openCbz(source);
  try {
    const pages = [];
    for (let i = 0; i < comic.pages.length; i++) {
      const { width, height, wide, sourceOrdinal, bytes, mimeType, assetPath } =
        await comic.page(i);
      pages.push({
        name: comic.pages[i]!,
        width,
        height,
        wide,
        sourceOrdinal,
        bytes,
        mimeType,
        assetPath,
      });
      progress("index", 61 + (38 * (i + 1)) / comic.pages.length, "正在读取图片尺寸");
    }
    const ratios = pages
      .slice(options.singleCover !== false && pages.length > 1 ? 1 : 0)
      .map((p) => p.height / p.width)
      .sort((a, b) => a - b);
    const median =
      (ratios[Math.floor((ratios.length - 1) / 2)]! + ratios[Math.floor(ratios.length / 2)]!) / 2;
    return done({
      format: "cbz" as const,
      pages,
      autoScroll: median >= 2.2,
      page: comic.page,
      close: comic.close,
    });
  } catch (error) {
    await comic.close();
    throw error;
  }
}
