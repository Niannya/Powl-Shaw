import { connection, NextResponse } from "next/server";
import {
  APP_TAG_RE,
  buildDirectDownloadPath,
  fetchLatestAppRelease,
  resolveCanonicalDirectOrigin,
  resolveTaggedAssetTarget,
  sanitizeFingerprint,
  type AppDownloadPlatform,
  type TaggedAssetTarget,
} from "../../../../../../lib/server/app-release";
import { getStorageProvider, type StorageProvider } from "../../../../../../server/storage";

/** Allow slow cellular streaming relays without prematurely terminating Fluid Compute invocations. */
export const maxDuration = 120;

const MAX_BINARY_BYTES = 64 * 1024 * 1024;
/** Buffer-and-mirror cap for R2 caching; larger assets fall back cleanly to direct streaming relay. */
const MAX_R2_MIRROR_BYTES = 32 * 1024 * 1024;
const R2_DOWNLOAD_URL_TTL_SECONDS = 15 * 60;
const RELAY_CONNECT_TIMEOUT_MS = 15_000;
const RELAY_HEAD_TIMEOUT_MS = 10_000;
const MIRROR_TRANSFER_TIMEOUT_MS = 45_000;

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

interface MirroredAsset {
  readonly key: string;
  readonly byteSize: number;
}

const mirroredAssets = new Map<string, MirroredAsset>();
const inFlightMirrors = new Map<string, Promise<MirroredAsset | null>>();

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

function contentTypeForPlatform(platform: AppDownloadPlatform): string {
  return platform === "android"
    ? "application/vnd.android.package-archive"
    : "application/octet-stream";
}

function contentDispositionForFile(fileName: string): string {
  return `attachment; filename="${fileName}"`;
}

function parsePositiveLength(raw: string | null, maxBytes: number): number | null {
  const trimmed = raw?.trim() ?? "";
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maxBytes) return null;
  return parsed;
}

function hasAllowedBinaryMime(headers: Headers): boolean {
  const mime = (headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return ALLOWED_BINARY_MIME_TYPES.has(mime);
}

/** Both Android APK and iOS IPA packages are ZIP archives beginning with `PK\x03\x04`. */
function isZipPackageMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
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

function tryGetR2Storage(): StorageProvider | null {
  try {
    const provider = getStorageProvider();
    return provider.mode === "r2" ? provider : null;
  } catch {
    return null;
  }
}

/**
 * Fetch upstream headers with a bounded connect/response timeout that is cleared as soon
 * as headers arrive, preventing Node/undici `AbortSignal.timeout()` from terminating a
 * slow Mainland China download body stream mid-transfer.
 */
async function fetchWithHeaderTimeout(
  url: string,
  init: Omit<RequestInit, "signal">,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveMirrorFingerprint(target: TaggedAssetTarget): Promise<string | null> {
  if (target.fingerprint) return target.fingerprint;
  try {
    const probe = await fetchWithHeaderTimeout(
      target.url,
      {
        method: "HEAD",
        headers: {
          "user-agent": "PowlShaw-App-Download-Relay",
          accept: "application/octet-stream, application/vnd.android.package-archive, */*",
        },
        redirect: "follow",
        cache: "no-store",
      },
      6_000,
    );
    if (probe.status !== 200 || !hasAllowedBinaryMime(probe.headers)) return null;
    const byteSize = parsePositiveLength(probe.headers.get("content-length"), MAX_R2_MIRROR_BYTES);
    const etag = sanitizeFingerprint(probe.headers.get("etag") ?? "");
    if (!byteSize || !etag) return null;
    return `etag-${etag}-s${byteSize}`;
  } catch {
    return null;
  }
}

async function ensureR2Mirror(input: {
  readonly storage: StorageProvider;
  readonly tag: string;
  readonly platform: AppDownloadPlatform;
  readonly target: TaggedAssetTarget;
  readonly allowPopulate: boolean;
}): Promise<MirroredAsset | null> {
  const { storage, tag, platform, target, allowPopulate } = input;
  if (target.byteSize !== null && target.byteSize > MAX_R2_MIRROR_BYTES) {
    return null;
  }
  const fingerprint = await resolveMirrorFingerprint(target);
  if (!fingerprint) return null;

  const mirrorKey = `app-releases/${tag}/${platform}/${fingerprint}/${target.fileName}`;
  const warm = mirroredAssets.get(mirrorKey);
  if (warm) return warm;

  try {
    const existing = await storage.headObject("media", mirrorKey);
    if (existing && existing.byteSize > 0) {
      const hit: MirroredAsset = { key: mirrorKey, byteSize: existing.byteSize };
      mirroredAssets.set(mirrorKey, hit);
      return hit;
    }
  } catch {
    return null;
  }

  if (!allowPopulate) return null;

  const pending = inFlightMirrors.get(mirrorKey);
  if (pending) return pending;

  const populate = (async (): Promise<MirroredAsset | null> => {
    try {
      const upstream = await fetch(target.url, {
        method: "GET",
        headers: {
          "user-agent": "PowlShaw-App-Download-Relay",
          accept: "application/octet-stream, application/vnd.android.package-archive, */*",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(MIRROR_TRANSFER_TIMEOUT_MS),
        cache: "no-store",
      });
      if (upstream.status !== 200 || !hasAllowedBinaryMime(upstream.headers)) {
        await upstream.body?.cancel().catch(() => undefined);
        return null;
      }
      const declaredLength = parsePositiveLength(
        upstream.headers.get("content-length"),
        MAX_R2_MIRROR_BYTES,
      );
      if (declaredLength === null) {
        await upstream.body?.cancel().catch(() => undefined);
        return null;
      }
      const bytes = new Uint8Array(await upstream.arrayBuffer());
      if (bytes.byteLength !== declaredLength || !isZipPackageMagic(bytes)) {
        return null;
      }
      await storage.putObject("media", mirrorKey, bytes, {
        contentType: contentTypeForPlatform(platform),
        contentLength: bytes.byteLength,
        contentDisposition: contentDispositionForFile(target.fileName),
        cacheControl: "public, max-age=86400, immutable",
      });
      const stored: MirroredAsset = { key: mirrorKey, byteSize: bytes.byteLength };
      mirroredAssets.set(mirrorKey, stored);
      return stored;
    } catch {
      return null;
    }
  })();

  inFlightMirrors.set(mirrorKey, populate);
  try {
    return await populate;
  } finally {
    if (inFlightMirrors.get(mirrorKey) === populate) {
      inFlightMirrors.delete(mirrorKey);
    }
  }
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

  const reqUrl = new URL(request.url);
  const relayMode = reqUrl.searchParams.get("relay") === "1";
  const resolveJson = !isHead && reqUrl.searchParams.get("resolve") === "1";
  const canonicalOrigin = resolveCanonicalDirectOrigin(request.url);

  const tag = rawTag.trim();
  if (tag === "latest") {
    const latest = await fetchLatestAppRelease(false);
    if (!APP_TAG_RE.test(latest.tagName)) {
      return errorJson(503, "release_unavailable");
    }
    const targetUrl = new URL(buildDirectDownloadPath(latest.tagName, platform), canonicalOrigin);
    if (relayMode) targetUrl.searchParams.set("relay", "1");
    if (resolveJson) targetUrl.searchParams.set("resolve", "1");
    return new NextResponse(null, {
      status: 307,
      headers: {
        location: targetUrl.toString(),
        "cache-control": resolveJson
          ? "private, no-store, max-age=0"
          : "public, max-age=60, s-maxage=60, stale-while-revalidate=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  if (!APP_TAG_RE.test(tag)) {
    return errorJson(400, "invalid_tag");
  }

  const incomingRange = request.headers.get("range")?.trim();
  const parsedRange = parseRequestedRange(incomingRange);
  if (incomingRange && !parsedRange) {
    return errorJson(416, "invalid_range");
  }

  const target = await resolveTaggedAssetTarget(tag, platform);
  if (!target) {
    return errorJson(404, "asset_not_found");
  }

  const canonicalDirectUrl = new URL(
    buildDirectDownloadPath(tag, platform),
    canonicalOrigin,
  ).toString();
  const canonicalRelayUrl = `${canonicalDirectUrl}?relay=1`;
  const contentType = contentTypeForPlatform(platform);
  const contentDisposition = contentDispositionForFile(target.fileName);

  // Primary delivery: serve from Cloudflare R2 presigned URL so clients receive an authoritative
  // `Content-Length` (bypassing Next.js 16.4.5+ FORBIDDEN_HEADERS stripping), native Range/206
  // resume, zero Function body timeout, and native Android `Intent.ACTION_VIEW` handoff.
  const r2Storage = !relayMode ? tryGetR2Storage() : null;
  if (r2Storage) {
    const mirrored = await ensureR2Mirror({
      storage: r2Storage,
      tag,
      platform,
      target,
      allowPopulate: !isHead,
    });
    if (mirrored) {
      try {
        if (isHead) {
          if (r2Storage.signHeadUrl) {
            const signedHead = await r2Storage.signHeadUrl(
              "media",
              mirrored.key,
              R2_DOWNLOAD_URL_TTL_SECONDS,
            );
            return new NextResponse(null, {
              status: 307,
              headers: {
                location: signedHead,
                "cache-control": "private, no-store, max-age=0",
                "x-content-type-options": "nosniff",
                "x-powlshaw-download-relay": "r2-presigned",
                "x-powlshaw-asset-bytes": String(mirrored.byteSize),
              },
            });
          }
        } else {
          // Do not sign `Range` so mobile browsers & download managers can freely issue 206 resume requests.
          const signedGet = await r2Storage.signGetUrl(
            "media",
            mirrored.key,
            R2_DOWNLOAD_URL_TTL_SECONDS,
            {
              responseContentDisposition: contentDisposition,
              responseContentType: contentType,
            },
          );
          if (resolveJson) {
            return NextResponse.json(
              {
                url: signedGet,
                directUrl: canonicalDirectUrl,
                relayUrl: canonicalRelayUrl,
                fileName: target.fileName,
                byteSize: mirrored.byteSize,
                delivery: "r2",
              },
              {
                status: 200,
                headers: {
                  "cache-control": "private, no-store, max-age=0",
                  "x-content-type-options": "nosniff",
                },
              },
            );
          }
          return new NextResponse(null, {
            status: 307,
            headers: {
              location: signedGet,
              "cache-control": "private, no-store, max-age=0",
              "x-content-type-options": "nosniff",
              "x-powlshaw-download-relay": "r2-presigned",
              "x-powlshaw-asset-bytes": String(mirrored.byteSize),
            },
          });
        }
      } catch {
        // Fall through to streaming relay below if R2 presigning fails.
      }
    }
  }

  if (resolveJson) {
    let byteSize = target.byteSize;
    if (byteSize === null) {
      try {
        const probe = await fetchWithHeaderTimeout(
          target.url,
          {
            method: "HEAD",
            headers: {
              "user-agent": "PowlShaw-App-Download-Relay",
              accept: "application/octet-stream, application/vnd.android.package-archive, */*",
            },
            redirect: "follow",
            cache: "no-store",
          },
          RELAY_HEAD_TIMEOUT_MS,
        );
        if (probe.status === 404) {
          return errorJson(404, "asset_not_found");
        }
        if (probe.status === 200 && hasAllowedBinaryMime(probe.headers)) {
          byteSize = parsePositiveLength(probe.headers.get("content-length"), MAX_BINARY_BYTES);
        }
      } catch {
        // Keep byteSize null and still return canonical relay URL.
      }
    }
    return NextResponse.json(
      {
        url: relayMode ? canonicalRelayUrl : canonicalDirectUrl,
        directUrl: canonicalDirectUrl,
        relayUrl: canonicalRelayUrl,
        fileName: target.fileName,
        byteSize,
        delivery: "relay",
      },
      {
        status: 200,
        headers: {
          "cache-control": "private, no-store, max-age=0",
          "x-content-type-options": "nosniff",
        },
      },
    );
  }

  const upstreamHeaders: Record<string, string> = {
    "user-agent": "PowlShaw-App-Download-Relay",
    accept: "application/octet-stream, application/vnd.android.package-archive, */*",
  };
  const hasRange = parsedRange !== null;
  if (hasRange && incomingRange) {
    upstreamHeaders["range"] = incomingRange;
  }

  let upstream: Response;
  try {
    upstream = await fetchWithHeaderTimeout(
      target.url,
      {
        method: isHead ? "HEAD" : "GET",
        headers: upstreamHeaders,
        redirect: "follow",
        cache: "no-store",
      },
      isHead ? RELAY_HEAD_TIMEOUT_MS : RELAY_CONNECT_TIMEOUT_MS,
    );
  } catch {
    return errorJson(502, "upstream_unreachable");
  }

  if (upstream.status === 404) {
    await upstream.body?.cancel().catch(() => undefined);
    return errorJson(404, "asset_not_found");
  }
  if (upstream.status === 416 && hasRange) {
    await upstream.body?.cancel().catch(() => undefined);
    return errorJson(416, "range_not_satisfiable");
  }
  const isPartial = upstream.status === 206;
  if (upstream.status !== 200 && !(hasRange && isPartial)) {
    await upstream.body?.cancel().catch(() => undefined);
    return errorJson(502, "upstream_error");
  }

  if (!hasAllowedBinaryMime(upstream.headers)) {
    await upstream.body?.cancel().catch(() => undefined);
    return errorJson(502, "unexpected_upstream_content");
  }

  const parsedLength = parsePositiveLength(
    upstream.headers.get("content-length"),
    MAX_BINARY_BYTES,
  );
  if (parsedLength === null) {
    await upstream.body?.cancel().catch(() => undefined);
    return errorJson(502, "invalid_asset_size");
  }

  const contentRange = upstream.headers.get("content-range")?.trim() ?? null;
  if (isPartial && !isValidContentRange(contentRange, parsedLength, parsedRange)) {
    await upstream.body?.cancel().catch(() => undefined);
    return errorJson(502, "invalid_content_range");
  }

  const headers = new Headers({
    "content-type": contentType,
    "content-disposition": contentDisposition,
    "x-content-type-options": "nosniff",
    "accept-ranges": "bytes",
    vary: "Range",
    "cache-control": isPartial
      ? "public, max-age=300"
      : "public, max-age=86400, s-maxage=604800, immutable",
    "x-powlshaw-download-relay": "direct",
    "x-powlshaw-asset-bytes": String(parsedLength),
  });
  if (!isPartial) {
    headers.set("cdn-cache-control", "public, max-age=604800");
  }
  headers.set("content-length", String(parsedLength));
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
