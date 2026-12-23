import { Reader, ZipReader, type FileEntry } from "@zip.js/zip.js";

export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

const MiB = 1024 * 1024;
export const MAX_BOOK_BYTES = 512 * MiB;
export const CHUNK = 128 * 1024;

export async function readExact(source: ByteSource, start: number, length: number) {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(length) ||
    start < 0 ||
    length < 0 ||
    start + length > source.size
  )
    throw new Error("Invalid range");
  const bytes = await source.read(start, length);
  if (bytes.byteLength !== length) throw new Error("Short read");
  return bytes;
}

class OffsetReader extends Reader<ByteSource> {
  private readonly source: ByteSource;
  constructor(source: ByteSource) {
    super(source);
    if (!Number.isSafeInteger(source.size) || source.size < 22 || source.size > MAX_BOOK_BYTES)
      throw new Error("Invalid archive size");
    this.source = source;
    this.size = source.size;
  }
  override async readUint8Array(offset: number, length: number) {
    const count = Math.min(length, this.size - offset);
    // Bound central directory buffers as well as the native I/O window.
    if (count > 16 * MiB) throw new Error("ZIP metadata too large");
    if (count <= CHUNK) return readExact(this.source, offset, count);
    const data = new Uint8Array(count);
    for (let i = 0; i < count; i += CHUNK)
      data.set(await readExact(this.source, offset + i, Math.min(count - i, CHUNK)), i);
    return data;
  }
}

export function safePath(name: string) {
  if (
    !name ||
    name.length > 2048 ||
    name.startsWith("/") ||
    /[\\:?#]|%(?:2e|2f|5c|25|00|3a)/i.test(name) ||
    Array.from(name).some((c) => c.charCodeAt(0) < 32) ||
    name
      .replace(/\/$/, "")
      .split("/")
      .some((p) => !p || p === ".." || p === ".")
  )
    throw new Error("Unsafe ZIP path");
  return name;
}

export async function openZip(source: ByteSource) {
  const zip = new ZipReader(new OffsetReader(source), {
    useWebWorkers: false,
    checkSignature: true,
  });
  const files = new Map<string, FileEntry>();
  let total = 0,
    count = 0;
  try {
    for await (const entry of zip.getEntriesGenerator()) {
      if (++count > 20_000) throw new Error("Too many entries");
      safePath(new TextDecoder().decode(entry.rawFilename));
      const name = safePath(entry.filename);
      if (entry.encrypted || entry.zipCrypto || name.toLowerCase() === "meta-inf/encryption.xml")
        throw new Error("Encrypted archive");
      const { uncompressedSize: size, compressedSize: packed } = entry;
      total += size;
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        !Number.isSafeInteger(packed) ||
        packed < 0 ||
        packed > source.size ||
        size > 64 * MiB ||
        total > 1024 * MiB ||
        size > packed * 200 ||
        total > source.size * 200
      )
        throw new Error("Expansion limit");
      if (files.has(name)) throw new Error("Duplicate ZIP entry");
      if (!entry.directory) files.set(name, entry);
    }
  } catch (error) {
    await zip.close();
    throw error;
  }

  function getSize(name: string) {
    return files.get(name)?.uncompressedSize ?? 0;
  }
  async function bytes(name: string, limit = 64 * MiB) {
    const entry = files.get(name);
    if (!entry || entry.uncompressedSize > limit) throw new Error("Missing or oversized ZIP entry");
    const data = new Uint8Array(entry.uncompressedSize);
    let cursor = 0;
    await entry.getData(
      new WritableStream<Uint8Array>({
        write(chunk) {
          if (cursor + chunk.length > data.length) throw new Error("Expansion limit");
          data.set(chunk, cursor);
          cursor += chunk.length;
        },
      }),
      { checkSignature: true, useWebWorkers: false },
    );
    if (cursor !== data.length) throw new Error("ZIP length mismatch");
    return data;
  }
  return {
    names: [...files.keys()],
    getSize,
    bytes,
    async text(name: string) {
      return new TextDecoder("utf-8", { fatal: true }).decode(await bytes(name, 8 * MiB));
    },
    async close() {
      files.clear();
      await zip.close();
    },
  };
}
