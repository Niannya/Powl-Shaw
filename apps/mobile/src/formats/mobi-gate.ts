import { cleanDocument, sanitizeChapter } from "./html-sanitizer";
import { readExact, type ByteSource } from "./streaming-zip";

export const MAX_MOBI_BYTES = 64 * 1024 * 1024;
const textBudget = 32 * 1024 * 1024;
export function unsupported(): never {
  throw Object.assign(new Error("此文件暂不支持"), { code: "UNSUPPORTED_FORMAT" });
}
async function view(source: ByteSource, offset: number, size: number) {
  const b = await readExact(source, offset, size);
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

// Big-endian PalmDB offsets. Keep just the index, never non-text records.
export async function inspectMobi(source: ByteSource) {
  try {
    if (!Number.isSafeInteger(source.size) || source.size < 96 || source.size > MAX_MOBI_BYTES)
      unsupported();
    const pdb = await view(source, 0, 78);
    const signature = String.fromCharCode(...new Uint8Array(pdb.buffer, pdb.byteOffset + 60, 8));
    if (signature !== "BOOKMOBI" && signature !== "TEXtREAd") unsupported();
    const count = pdb.getUint16(76);
    if (count < 2 || 78 + count * 8 >= source.size) unsupported();
    const offsets = new Uint32Array(count + 1);
    for (let i = 0; i < count; i += 8192) {
      const n = Math.min(count - i, 8192);
      const table = await view(source, 78 + i * 8, n * 8);
      for (let j = 0; j < n; j++) {
        const start = table.getUint32(j * 8);
        if (
          start < 78 + count * 8 ||
          start >= source.size ||
          (i + j > 0 && start <= offsets[i + j - 1]!)
        )
          unsupported();
        offsets[i + j] = start;
      }
    }
    offsets[count] = source.size;
    const headerSize = offsets[1]! - offsets[0]!;
    const h = await view(source, offsets[0]!, Math.min(headerSize, 264));
    const compression = h.getUint16(0),
      textLength = h.getUint32(4),
      records = h.getUint16(8),
      recordSize = h.getUint16(10);
    if (
      (compression !== 1 && compression !== 2) ||
      h.getUint16(12) !== 0 ||
      !textLength ||
      textLength > textBudget ||
      !records ||
      records >= count ||
      !recordSize ||
      records * recordSize < textLength ||
      offsets[records + 1]! - offsets[1]! > textBudget
    )
      unsupported();
    let encoding = "windows-1252",
      flags = 0;
    if (signature === "BOOKMOBI") {
      const len = h.getUint32(20),
        charset = h.getUint32(28),
        version = h.getUint32(36);
      if (
        h.getUint32(16) !== 0x4d4f4249 ||
        len < 24 ||
        len + 16 > headerSize ||
        version > 8 ||
        ![1252, 65001].includes(charset)
      )
        unsupported();
      if (len >= 160 && ![0, 0xffffffff].includes(h.getUint32(172))) unsupported();
      // KF8 fragment/skeleton indexes need a separate reconstruction engine.
      if (
        version === 8 &&
        len >= 240 &&
        [248, 252].some((i) => ![0, 0xffffffff].includes(h.getUint32(i)))
      )
        unsupported();
      if (len >= 228) flags = h.getUint32(240);
      if (charset === 65001) encoding = "utf-8";
    }
    return { compression, encoding, records, recordSize, textLength, offsets, flags };
  } catch {
    return unsupported();
  }
}

function payload(data: Uint8Array, flags: number) {
  let end = data.length;
  for (let mask = flags >>> 1; mask; mask >>>= 1) {
    if (!(mask & 1)) continue;
    let size = 0;
    for (let i = 0; ; i++) {
      if (i >= 4 || i >= end) unsupported();
      const b = data[end - 1 - i]!;
      size += (b & 127) * 2 ** (7 * i);
      if (b & 128) {
        if (size <= i || size > end) unsupported();
        break;
      }
    }
    end -= size;
  }
  if (flags & 1) end -= 1 + (data[end - 1]! & 3);
  if (end <= 0) unsupported();
  return data.subarray(0, end);
}

function expand(input: Uint8Array, capacity: number) {
  const out = new Uint8Array(capacity);
  let n = 0;
  function put(b: number) {
    if (n >= capacity) unsupported();
    out[n++] = b;
  }
  for (let i = 0; i < input.length;) {
    const b = input[i++]!;
    if (b > 0 && b < 9) {
      if (i + b > input.length) unsupported();
      for (let j = 0; j < b; j++) put(input[i++]!);
    } else if (b < 128) put(b);
    else if (b >= 192) {
      put(32);
      put(b ^ 128);
    } else {
      if (i === input.length) unsupported();
      const pair = ((b & 63) << 8) | input[i++]!;
      const distance = pair >>> 3;
      if (!distance || distance > n) unsupported();
      for (let j = 0; j < (pair & 7) + 3; j++) put(out[n - distance]!);
    }
  }
  return out.subarray(0, n);
}

export async function* mobiText(source: ByteSource) {
  const header = await inspectMobi(source);
  try {
    const decoder = new TextDecoder(header.encoding, { fatal: true });
    let left = header.textLength;
    for (let i = 1; i <= header.records; i++) {
      const offset = header.offsets[i]!,
        size = header.offsets[i + 1]! - offset;
      if (size > 65536) unsupported();
      const raw = payload(await readExact(source, offset, size), header.flags);
      const max = Math.min(header.recordSize, left);
      const bytes = header.compression === 2 ? expand(raw, max) : raw;
      if (bytes.length > max || !bytes.length) unsupported();
      left -= bytes.length;
      const text = decoder.decode(bytes, { stream: true });
      if (text.includes("\0")) unsupported();
      yield text;
    }
    if (left) unsupported();
    const tail = decoder.decode();
    if (tail) yield tail;
  } catch {
    return unsupported();
  }
}

// Inert template prevents fetches even while parsing loose legacy HTML.
// Split at block boundaries, retaining incomplete tags across Palm records.
export async function* mobiPages(source: ByteSource) {
  function page(html: string) {
    const doc = cleanDocument(),
      template = doc.createElement("template");
    if (!/<[a-z]/i.test(html)) {
      const pre = doc.createElement("pre");
      pre.textContent = html;
      doc.body.append(pre);
    } else {
      template.innerHTML = html;
      doc.body.append(template.content);
    }
    try {
      return sanitizeChapter(doc);
    } catch {
      return unsupported();
    }
  }
  let pending = "";
  for await (const chunk of mobiText(source)) {
    pending += chunk;
    const sections = pending.split(/<mbp:pagebreak\b[^>]*>|(?=<h[12][\s>])/i);
    pending = sections.pop()!;
    for (const part of sections) if (part.trim()) yield page(part);
    if (pending.length > 65536) {
      const p = pending.lastIndexOf("</p>");
      const boundary = Math.max(p < 0 ? 0 : p + 4, pending.lastIndexOf("\n") + 1);
      if (boundary > 3 || pending.length > 131072) {
        const cut = boundary > 3 ? boundary : 65536;
        yield page(pending.slice(0, cut));
        pending = pending.slice(cut);
      }
    }
  }
  if (pending.trim()) yield page(pending);
}
