import { NextResponse } from "next/server";
import { localStorageAllowed } from "../../../../../../server/storage";
import { tryDecodePathSegments } from "../../../../../../server/http/percent-decode";
import {
  LocalStorageProvider,
  DEFAULT_LOCAL_STORAGE_ROOT,
  storageSigningSecret,
  verifyStorageSignature,
} from "../../../../../../server/storage/local-storage";
import {
  isBucketName,
  PRIVATE_MEDIA_CACHE_CONTROL,
  type PresignGetOptions,
} from "../../../../../../server/storage/types";

const MAX_LOCAL_PUT_BYTES = 50 * 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  webp: "image/webp",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  pdf: "application/pdf",
  epub: "application/epub+zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  json: "application/json",
};

function contentTypeFor(key: string): string {
  const extension = key.split(".").pop()?.toLowerCase() ?? "";
  return CONTENT_TYPES[extension] ?? "application/octet-stream";
}

const CACHE_CONTROL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 .,=_-]*$/u;

interface ByteRange {
  start: number;
  end: number;
}

function parseByteRange(value: string, total: number): ByteRange | "invalid" | "unsatisfiable" {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(value.trim());
  if (!match) return "invalid";
  const startText = match[1] ?? "";
  const endText = match[2] ?? "";
  if (startText === "" && endText === "") return "invalid";
  if (startText === "") {
    const suffixLength = Number(endText);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return "unsatisfiable";
    return { start: Math.max(0, total - suffixLength), end: total - 1 };
  }
  const start = Number(startText);
  const end = endText === "" ? total - 1 : Number(endText);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return "invalid";
  if (start >= total) return "unsatisfiable";
  return { start, end: Math.min(end, total - 1) };
}

function payloadBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

interface RouteContext {
  params: Promise<{ bucket: string; key: string[] }>;
}

/** Local R2 emulation: signed PUT with an exact byte count, signed GET. */
export async function PUT(request: Request, context: RouteContext): Promise<Response> {
  if (!localStorageAllowed()) return new Response(null, { status: 404 });
  const { bucket, key } = await context.params;
  const decodedKey = tryDecodePathSegments(key);
  if (decodedKey === null || !isBucketName(bucket)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const storageKey = decodedKey.join("/");

  const url = new URL(request.url);
  const expires = Number(url.searchParams.get("expires"));
  const signature = url.searchParams.get("sig") ?? "";
  const verified = verifyStorageSignature({
    secret: storageSigningSecret(),
    bucket,
    key: storageKey,
    method: "PUT",
    expiresAt: expires,
    signature,
  });
  if (!verified.ok) return NextResponse.json({ error: verified.reason }, { status: 403 });

  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength === 0) return NextResponse.json({ error: "empty_body" }, { status: 400 });
  if (body.byteLength > MAX_LOCAL_PUT_BYTES) {
    return NextResponse.json({ error: "too_large" }, { status: 413 });
  }
  const headerLength = request.headers.get("content-length");
  if (headerLength !== null && Number(headerLength) !== body.byteLength) {
    return NextResponse.json({ error: "length_mismatch" }, { status: 400 });
  }
  const declared = url.searchParams.get("contentLength");
  if (declared !== null && Number(declared) !== body.byteLength) {
    return NextResponse.json({ error: "length_mismatch" }, { status: 400 });
  }

  const provider = new LocalStorageProvider(DEFAULT_LOCAL_STORAGE_ROOT);
  const stored = await provider.putObject(bucket, storageKey, body, {
    contentType: request.headers.get("content-type") ?? contentTypeFor(storageKey),
    contentLength: body.byteLength,
  });
  return NextResponse.json(
    { key: stored.key, byteSize: stored.byteSize, sha256: stored.sha256 },
    { status: 201 },
  );
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  if (!localStorageAllowed()) return new Response(null, { status: 404 });
  const { bucket, key } = await context.params;
  const decodedKey = tryDecodePathSegments(key);
  if (decodedKey === null || !isBucketName(bucket)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const storageKey = decodedKey.join("/");

  const url = new URL(request.url);
  const expires = Number(url.searchParams.get("expires"));
  const signature = url.searchParams.get("sig") ?? "";
  const signedCacheControl = url.searchParams.get("response-cache-control");
  const signedRange = url.searchParams.get("range");
  if (signedCacheControl !== null && !CACHE_CONTROL_PATTERN.test(signedCacheControl)) {
    return NextResponse.json({ error: "invalid_cache_control" }, { status: 400 });
  }
  const overrides: PresignGetOptions = {};
  if (signedCacheControl !== null) overrides.responseCacheControl = signedCacheControl;
  if (signedRange !== null) overrides.range = signedRange;

  const verified = verifyStorageSignature({
    secret: storageSigningSecret(),
    bucket,
    key: storageKey,
    method: "GET",
    expiresAt: expires,
    signature,
    overrides,
  });
  if (!verified.ok) return NextResponse.json({ error: verified.reason }, { status: 403 });

  const provider = new LocalStorageProvider(DEFAULT_LOCAL_STORAGE_ROOT);
  const bytes = await provider.getObject(bucket, storageKey);
  if (!bytes) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const cacheControl = signedCacheControl ?? PRIVATE_MEDIA_CACHE_CONTROL;
  const rangeHeader = signedRange ?? request.headers.get("range");
  const headers = new Headers({
    "content-type": contentTypeFor(storageKey),
    "cache-control": cacheControl,
    "accept-ranges": "bytes",
  });
  if (rangeHeader === null) {
    headers.set("content-length", String(bytes.byteLength));
    return new Response(payloadBytes(bytes), { status: 200, headers });
  }

  const range = parseByteRange(rangeHeader, bytes.byteLength);
  if (typeof range === "string") {
    headers.set("content-range", `bytes */${bytes.byteLength}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set("content-range", `bytes ${range.start}-${range.end}/${bytes.byteLength}`);
  headers.set("content-length", String(range.end - range.start + 1));
  return new Response(payloadBytes(bytes.subarray(range.start, range.end + 1)), {
    status: 206,
    headers,
  });
}
