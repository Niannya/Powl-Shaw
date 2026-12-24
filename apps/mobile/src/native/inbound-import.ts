import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { ByteSource } from "../formats/streaming-zip";

export const MAX_IMPORT_BYTES = 512 * 1024 * 1024;
export const MAX_RANGE_BYTES = 128 * 1024;
export interface StagedBook {
  stagingId: string;
  fileName: string;
  bytes: number;
  sha256: string;
}
export interface ImportProgress {
  importId: string;
  fileName: string;
  bytesCopied: number;
  /** -1 while a provider pipe has unknown length. */
  totalBytes: number;
  percent: number;
}
export interface ImportEvents {
  importReady: StagedBook;
  importProgress: ImportProgress;
  importRejected: { code: "USE_OPEN_DOCUMENT" | "IMPORT_FAILED" | "READ_TIMEOUT" };
}
export interface StagingRange {
  stagingId: string;
  offset: number;
  length: number;
}
export interface InboundImportPlugin {
  pickDocument(): Promise<StagedBook>;
  addListener<K extends keyof ImportEvents>(
    event: K,
    listener: (event: ImportEvents[K]) => void,
  ): Promise<PluginListenerHandle>;
  readStagingRange(range: StagingRange): Promise<{ bytes: number[]; totalBytes?: number }>;
  /** Only after format, archive expansion and duplicate checks pass. */
  commitStagingToPersonal(options: {
    stagingId: string;
    bookId: string;
    ext: "epub" | "txt" | "md" | "cbz" | "zip" | "mobi" | "azw3";
  }): Promise<void>;
  discardStaging(options: { stagingId: string }): Promise<void>;
}

const nativeImport = registerPlugin<InboundImportPlugin>("PowlShawInboundImport");

export const InboundImport: InboundImportPlugin = {
  pickDocument: () => nativeImport.pickDocument(),
  addListener: (event, listener) => nativeImport.addListener(event, listener),
  readStagingRange: (range) => nativeImport.readStagingRange(range),
  discardStaging: (options) => nativeImport.discardStaging(options),
  commitStagingToPersonal: (options) => commitChecked(options, nativeImport),
};

/** Resolve the actual length from staging. Never trust a provider's MIME type,
 * filename or declared length when deciding which validation to perform. */
export async function commitChecked(
  options: Parameters<InboundImportPlugin["commitStagingToPersonal"]>[0],
  native: Pick<InboundImportPlugin, "readStagingRange" | "commitStagingToPersonal">,
) {
  const { stagingId, ext } = options;
  const { totalBytes } = await native.readStagingRange({ stagingId, offset: 0, length: 0 });
  if (!totalBytes) throw new Error("Invalid staged file");
  const source = stagingByteSource({ stagingId, bytes: totalBytes }, native);
  const head = await source.read(0, Math.min(4096, source.size));
  const signature = String.fromCharCode(...head.subarray(0, 5));
  const archive = signature.startsWith("PK\x03\x04");
  if (ext === "txt" || ext === "md") {
    if (archive || signature === "%PDF-") throw new Error("Invalid text document");
    const { detectEncoding } = await import("../formats/txt-stream");
    detectEncoding(head);
  } else if (ext === "epub" || ext === "cbz" || ext === "zip") {
    if (!archive) throw new Error("Invalid archive signature");
    const { openZip } = await import("../formats/streaming-zip");
    const zip = await openZip(source);
    try {
      if (
        ext === "epub" &&
        (!zip.getSize("META-INF/container.xml") ||
          zip.getSize("mimetype") !== 20 ||
          (await zip.text("mimetype")) !== "application/epub+zip")
      )
        throw new Error("Invalid EPUB");
      if (!zip.names.some((name) => /\.(?:png|jpe?g|webp|gif|avif)$/i.test(name)) && ext === "cbz")
        throw new Error("No comic pages");
    } finally {
      await zip.close();
    }
  } else {
    // MOBI and AZW3 still require the separate reader admission gate.
    throw new Error("Unsupported import format");
  }
  await native.commitStagingToPersonal(options);
}

/** Reader-compatible exact reads. No whole-book allocation or encoded string. */
export async function readStagingRange(
  range: StagingRange,
  native: Pick<InboundImportPlugin, "readStagingRange"> = InboundImport,
): Promise<Uint8Array> {
  const { offset, length } = range;
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    length > MAX_RANGE_BYTES ||
    offset + length > MAX_IMPORT_BYTES
  ) {
    throw new RangeError("Invalid staging range");
  }
  const { bytes } = await native.readStagingRange(range);
  if (bytes.length !== length || bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255))
    throw new RangeError("Invalid staging response");
  return Uint8Array.from(bytes);
}
/** The format readers can request 256 KiB text blocks. Keep each native call bounded. */
export function stagingByteSource(
  { stagingId, bytes: size }: Pick<StagedBook, "stagingId" | "bytes">,
  native: Pick<InboundImportPlugin, "readStagingRange"> = InboundImport,
): ByteSource {
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_IMPORT_BYTES)
    throw new RangeError("Invalid staged size");
  return {
    size,
    async read(offset, length) {
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0 ||
        length > 2 * MAX_RANGE_BYTES ||
        offset + length > size
      )
        throw new RangeError("Invalid staged read");
      const firstLength = Math.min(length, MAX_RANGE_BYTES);
      const first = await readStagingRange({ stagingId, offset, length: firstLength }, native);
      if (firstLength === length) return first;
      const result = new Uint8Array(length);
      result.set(first);
      result.set(
        await readStagingRange(
          {
            stagingId,
            offset: offset + firstLength,
            length: length - firstLength,
          },
          native,
        ),
        firstLength,
      );
      return result;
    },
  };
}
