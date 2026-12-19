import { connection, NextResponse } from "next/server";
import {
  APP_TAG_RE,
  buildDirectDownloadPath,
  fetchLatestAppRelease,
  resolveTaggedAssetTarget,
  type AppDownloadPlatform,
} from "../../../../../../lib/server/app-release";

const MAX_BINARY_BYTES = 64 * 1024 * 1024;
const SAFE_RANGE_RE = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/;
const VALID_CONTENT_RANGE_RE = /^bytes (\d+)-(\d+)\/(\d+)$/;
const ALLOWED_BINARY_MIME_TYPES = new Set([
  "application/octet-stream",
  "application/vnd.android.package-archive",
  "application/zip",
  "application/x-ios-app",
  "binary/octet-stream",
]);

interface ParsedByteRange {
  readonly kind: "explicit" | "suffix";
  readonly start: number;
  readonly end: number | null;
  readonly suffixLength: number;
}

function parseRequestedRange(raw: string | undefined): ParsedByteRange | null {
  if (!raw) return null;
  const match = SAFE_RANGE_RE.exec(raw);
  if (!match) return null;
  if (match[3] !== undefined) {
    const suffixLength = Number.parseInt(match[3], 10);
    if (
      !Number.isSafeInteger(suffixLength) ||
      suffixLength <= 0 ||
      suffixLength > MAX_BINARY_BYTES
    ) {
      return null;
    }
    return { kind: "suffix", start: 0, end: null, suffixLength };
  }
  const start = Number.parseInt(match[1] ?? "", 10);
  const end = match[2] ? Number.parseInt(match[2], 10) : null;
  if (!Number.isSafeInteger(start) || start < 0 || start >= MAX_BINARY_BYTES) return null;
  if (end !== null && (!Number.isSafeInteger(end) || end < start || end >= MAX_BINARY_BYTES)) {
    return null;
  }
  return { kind: "explicit", start, end, suffixLength: 0 };
}

function isValidContentRange(
  header: string | null,
  contentLength: number,
  requested: ParsedByteRange | null,
): boolean {
  if (!header || !requested) return false;
  const match = VALID_CONTENT_RANGE_RE.exec(header);
  if (!match) return false;
  const start = Number.parseInt(match[1] ?? "", 10);
  const end = Number.parseInt(match[2] ?? "", 10);
  const total = Number.parseInt(match[3] ?? "", 10);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    total > MAX_BINARY_BYTES ||
    start < 0 ||
    end < start ||
    end >= total ||
    end - start + 1 !== contentLength
  ) {
    return false;
  }
  if (requested.kind === "explicit") {
    if (start !== requested.start) return false;
    if (requested.end !== null && end > requested.end) return false;
    return true;
  }
  return end === total - 1 && contentLength <= requested.suffixLength;
}

function parsePlatform(raw: string): AppDownloadPlatform | null {
  const lowered = raw.trim().toLowerCase();
  if (lowered === "android" || lowered === "ios") return lowered;
  return null;
}

function errorJson(status: number, error: string): NextResponse {
  return NextResponse.json(
    { error },
    {
      status,
      headers: {
        "cache-control": "no-store, max-age=0",
        "x-content-type-options": "nosniff",
      },
    },
  );
}

async function handleDownload(
  request: Request,
  context: { params: Promise<{ tag: string; platform: string }> },
  isHead: boolean,
): Promise<Response> {
  await connection();
  const { tag: rawTag, platform: rawPlatform } = await context.params;
  const platform = parsePlatform(rawPlatform);
  if (!platform) return errorJson(400, "invalid_platform");

  const tag = rawTag.trim();
  if (tag === "latest") {
    const latest = await fetchLatestAppRelease(false);
    if (!APP_TAG_RE.test(latest.tagName)) {
      return errorJson(503, "release_unavailable");
    }
    const targetPath = buildDirectDownloadPath(latest.tagName, platform);
    return new NextResponse(null, {
      status: 307,
      headers: {
        location: new URL(targetPath, request.url).toString(),
        "cache-control": "public, max-age=60, s-maxage=60, stale-while-revalidate=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  if (!APP_TAG_RE.test(tag)) {
    return errorJson(400, "invalid_tag");
  }

  const target = await resolveTaggedAssetTarget(tag, platform);
  if (!target) {
    return errorJson(404, "asset_not_found");
  }

  const upstreamHeaders: Record<string, string> = {
    "user-agent": "PowlShaw-App-Download-Relay",
    accept: "application/octet-stream, application/vnd.android.package-archive, */*",
  };
  const incomingRange = request.headers.get("range")?.trim();
  const parsedRange = parseRequestedRange(incomingRange);
  if (incomingRange && !parsedRange) {
    return errorJson(416, "invalid_range");
  }
  const hasRange = parsedRange !== null;
  if (hasRange && incomingRange) {
    upstreamHeaders["range"] = incomingRange;
  }

  let upstream: Response;
  try {
    upstream = await fetch(target.url, {
      method: isHead ? "HEAD" : "GET",
      headers: upstreamHeaders,
      redirect: "follow",
      signal: AbortSignal.timeout(isHead ? 10_000 : 25_000),
      cache: "no-store",
    });
  } catch {
    return errorJson(502, "upstream_unreachable");
  }

  if (upstream.status === 404) {
    return errorJson(404, "asset_not_found");
  }
  if (upstream.status === 416 && hasRange) {
    return errorJson(416, "range_not_satisfiable");
  }
  const isPartial = upstream.status === 206;
  if (upstream.status !== 200 && !(hasRange && isPartial)) {
    return errorJson(502, "upstream_error");
  }

  const upstreamMime =
    (upstream.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ALLOWED_BINARY_MIME_TYPES.has(upstreamMime)) {
    return errorJson(502, "unexpected_upstream_content");
  }

  const rawLength = upstream.headers.get("content-length")?.trim() ?? "";
  const parsedLength = /^\d+$/.test(rawLength) ? Number.parseInt(rawLength, 10) : null;
  if (
    parsedLength === null ||
    !Number.isSafeInteger(parsedLength) ||
    parsedLength <= 0 ||
    parsedLength > MAX_BINARY_BYTES
  ) {
    return errorJson(502, "invalid_asset_size");
  }

  const contentRange = upstream.headers.get("content-range")?.trim() ?? null;
  if (isPartial && !isValidContentRange(contentRange, parsedLength, parsedRange)) {
    return errorJson(502, "invalid_content_range");
  }

  const headers = new Headers({
    "content-type":
      platform === "android"
        ? "application/vnd.android.package-archive"
        : "application/octet-stream",
    "content-disposition": `attachment; filename="${target.fileName}"`,
    "x-content-type-options": "nosniff",
    "accept-ranges": "bytes",
    vary: "Range",
    "cache-control": isPartial
      ? "public, max-age=300"
      : "public, max-age=86400, s-maxage=604800, immutable",
    "x-powlshaw-download-relay": "direct",
  });
  if (!isPartial) {
    headers.set("cdn-cache-control", "public, max-age=604800");
  }
  if (parsedLength !== null && parsedLength > 0) {
    headers.set("content-length", String(parsedLength));
  }
  if (isPartial && contentRange) {
    headers.set("content-range", contentRange);
  }
  const etag = upstream.headers.get("etag");
  if (etag) {
    headers.set("etag", etag);
  }

  return new NextResponse(isHead ? null : upstream.body, {
    status: isPartial ? 206 : 200,
    headers,
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ tag: string; platform: string }> },
): Promise<Response> {
  return handleDownload(request, context, false);
}

export async function HEAD(
  request: Request,
  context: { params: Promise<{ tag: string; platform: string }> },
): Promise<Response> {
  return handleDownload(request, context, true);
}
