import { isReadableTextPayload } from "../../lib/server/text-book-splitter.ts";

/** 01 §4 R4 — magic-byte verification, no SVG, strict per-purpose caps. */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
export const MAX_EPUB_BYTES = 25 * 1024 * 1024;
export const MAX_EPUB_BYTES_PRO = 50 * 1024 * 1024;

export type DetectedMime =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/gif"
  | "application/pdf"
  | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  | "application/epub+zip"
  | "text/plain"
  | "text/markdown"
  | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  | "application/zip";

const IMAGE_MIMES: readonly string[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value);
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.slice(start, start + length));
}

export function detectMime(bytes: Uint8Array): DetectedMime | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (ascii(bytes, 0, 6) === "GIF87a" || ascii(bytes, 0, 6) === "GIF89a") return "image/gif";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "image/webp";
  if (ascii(bytes, 0, 5) === "%PDF-") return "application/pdf";
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    const names = listZipEntryNames(bytes);
    if (names !== null) {
      if (names.has("word/document.xml")) return DOCX_MIME;
      if (names.has("xl/workbook.xml")) return XLSX_MIME;
      if (names.has("meta-inf/container.xml")) return "application/epub+zip";
      return "application/zip";
    }
    const head = new TextDecoder("latin1").decode(bytes.slice(0, 4096));
    if (head.includes("word/document.xml")) return DOCX_MIME;
    if (head.includes("xl/workbook.xml")) return XLSX_MIME;
    if (head.includes("mimetype") && head.includes("epub")) return "application/epub+zip";
    return "application/zip";
  }
  return null;
}

export function isSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder("utf-8").decode(bytes.slice(0, 512)).trimStart().toLowerCase();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

export interface MimePolicy {
  allowed: readonly string[];
  maxBytes: number;
}

export function policyForPurpose(purpose: string, options: { pro?: boolean } = {}): MimePolicy {
  switch (purpose) {
    case "work_media":
      return { allowed: IMAGE_MIMES, maxBytes: MAX_IMAGE_BYTES };
    case "reading_book":
      // 07 §4 R2 — split EPUB, plain text (.txt), or Markdown (.md). PDF is strictly rejected.
      return {
        allowed: ["application/epub+zip", "text/plain", "text/markdown"],
        maxBytes: options.pro ? MAX_EPUB_BYTES_PRO : MAX_EPUB_BYTES,
      };
    case "work_docx":
      return { allowed: [DOCX_MIME], maxBytes: MAX_DOCUMENT_BYTES };
    case "work_pdf":
      return { allowed: ["application/pdf"], maxBytes: MAX_DOCUMENT_BYTES };
    case "reviews_xlsx":
      return { allowed: [XLSX_MIME], maxBytes: MAX_DOCUMENT_BYTES };
    default:
      return { allowed: [], maxBytes: 0 };
  }
}

export class UploadValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "UploadValidationError";
    this.code = code;
  }
}

export function validateUpload(input: {
  purpose: string;
  expectedMime: string;
  bytes: Uint8Array;
  declaredBytes?: number;
  maxBytes?: number;
  pro?: boolean;
}): { mime: DetectedMime } {
  const policy = policyForPurpose(input.purpose, input.pro === undefined ? {} : { pro: input.pro });
  const maxBytes = Math.min(policy.maxBytes, input.maxBytes ?? policy.maxBytes);
  if (input.bytes.byteLength === 0)
    throw new UploadValidationError("empty", "empty upload rejected");
  if (input.declaredBytes !== undefined && input.declaredBytes !== input.bytes.byteLength) {
    throw new UploadValidationError(
      "length_mismatch",
      `declared ${input.declaredBytes} bytes but received ${input.bytes.byteLength}`,
    );
  }
  if (input.bytes.byteLength > maxBytes) {
    throw new UploadValidationError("too_large", `upload exceeds ${maxBytes} bytes`);
  }
  if (isSvg(input.bytes))
    throw new UploadValidationError("svg_forbidden", "image/svg+xml is forbidden");
  let mime = detectMime(input.bytes);
  if (
    !mime &&
    (input.expectedMime === "text/plain" || input.expectedMime === "text/markdown") &&
    policy.allowed.includes(input.expectedMime) &&
    isReadableTextPayload(input.bytes)
  ) {
    mime = input.expectedMime;
  }
  if (!mime) throw new UploadValidationError("unknown_mime", "unrecognized file signature");
  if (
    !policy.allowed.includes(mime) ||
    (input.expectedMime !== mime && input.expectedMime !== "application/octet-stream")
  ) {
    throw new UploadValidationError(
      "mime_mismatch",
      `expected ${input.expectedMime}, detected ${mime}`,
    );
  }
  return { mime };
}

export interface ZipInspection {
  entries: number;
  compressedBytes: number;
  uncompressedBytes: number;
}

const ZIP_EOCD = 0x06054b50;
const ZIP_CENTRAL = 0x02014b50;

function findZipEocd(bytes: Uint8Array, view: DataView): number {
  if (bytes.byteLength < 22) return -1;
  const minOffset = Math.max(0, bytes.byteLength - 65_557);
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset -= 1) {
    if (
      view.getUint32(offset, true) === ZIP_EOCD &&
      offset + 22 + view.getUint16(offset + 20, true) === bytes.byteLength
    ) {
      return offset;
    }
  }
  return -1;
}

function normalizeZipEntryName(raw: string): string {
  return raw
    .replace(/\\/gu, "/")
    .replace(/^(?:\.\/|\/)+/u, "")
    .toLowerCase();
}

/** Reads ZIP central directory entry names without decompressing (bomb-safe). */
function listZipEntryNames(bytes: Uint8Array): Set<string> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findZipEocd(bytes, view);
  if (eocd < 0) return null;
  const entries = view.getUint16(eocd + 10, true);
  if (entries > ZIP_MAX_ENTRIES) return null;
  let cursor = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder("utf-8");
  const names = new Set<string>();
  for (let index = 0; index < entries; index += 1) {
    if (cursor + 46 > bytes.byteLength || view.getUint32(cursor, true) !== ZIP_CENTRAL) {
      return null;
    }
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const nextCursor = cursor + 46 + nameLength + extraLength + commentLength;
    if (nextCursor > bytes.byteLength) return null;
    names.add(
      normalizeZipEntryName(decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength))),
    );
    cursor = nextCursor;
  }
  return names;
}

/** Reads the ZIP central directory without decompressing (bomb-safe). */
export function inspectZip(bytes: Uint8Array): ZipInspection {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findZipEocd(bytes, view);
  if (eocd < 0)
    throw new UploadValidationError("zip_corrupt", "ZIP end-of-central-directory not found");
  const entries = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  if (entries === 0xffff || cursor === 0xffffffff) {
    throw new UploadValidationError("zip_bomb", "ZIP64 archives are not permitted");
  }
  let compressedBytes = 0;
  let uncompressedBytes = 0;
  for (let index = 0; index < entries; index += 1) {
    if (cursor + 46 > bytes.byteLength || view.getUint32(cursor, true) !== ZIP_CENTRAL) {
      throw new UploadValidationError("zip_corrupt", "invalid ZIP central directory entry");
    }
    const entryCompressed = view.getUint32(cursor + 20, true);
    const entryUncompressed = view.getUint32(cursor + 24, true);
    if (entryCompressed === 0xffffffff || entryUncompressed === 0xffffffff) {
      throw new UploadValidationError("zip_bomb", "ZIP64 entry sizes are not permitted");
    }
    compressedBytes += entryCompressed;
    uncompressedBytes += entryUncompressed;
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, compressedBytes, uncompressedBytes };
}

export const ZIP_MAX_ENTRIES = 2_000;
export const ZIP_MAX_UNCOMPRESSED_BYTES = 500 * 1024 * 1024;
export const ZIP_MAX_RATIO = 100;

export function assertZipSafe(inspection: ZipInspection): void {
  if (inspection.entries > ZIP_MAX_ENTRIES) {
    throw new UploadValidationError("zip_bomb", `too many ZIP entries: ${inspection.entries}`);
  }
  if (inspection.uncompressedBytes > ZIP_MAX_UNCOMPRESSED_BYTES) {
    throw new UploadValidationError("zip_bomb", "ZIP uncompressed size exceeds the cap");
  }
  const ratio = inspection.uncompressedBytes / Math.max(1, inspection.compressedBytes);
  if (ratio > ZIP_MAX_RATIO) {
    throw new UploadValidationError(
      "zip_bomb",
      `ZIP expansion ratio too high: ${ratio.toFixed(1)}`,
    );
  }
}
