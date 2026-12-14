import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { R2StorageProvider } from "../apps/web/src/server/storage/r2-storage";
import { PRIVATE_MEDIA_CACHE_CONTROL } from "../apps/web/src/server/storage/types";

const STORAGE_ROOT = mkdtempSync(join(tmpdir(), "powlshaw-p1-media-cache-"));
const PREVIOUS_STORAGE_DIR = process.env["POWLSHAW_LOCAL_STORAGE_DIR"];
const PREVIOUS_SIGNING_SECRET = process.env["STORAGE_SIGNING_SECRET"];
process.env["POWLSHAW_LOCAL_STORAGE_DIR"] = STORAGE_ROOT;
process.env["STORAGE_SIGNING_SECRET"] = "p1-media-cache-secret";

const MEDIA_KEY = "cas/work/p1-media-cache.webp";
const MEDIA_BYTES = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

type LocalStorageModule = typeof import("../apps/web/src/server/storage/local-storage");
type LocalStorageProviderInstance = InstanceType<LocalStorageModule["LocalStorageProvider"]>;
type MediaRedirect = (
  decision: { allow: true; storageKey: string; fileName: string },
  request: Request,
) => Promise<Response>;

interface LocalR2RouteContext {
  params: Promise<{ bucket: string; key: string[] }>;
}

type LocalR2Get = (request: Request, context: LocalR2RouteContext) => Promise<Response>;

function r2Provider(): R2StorageProvider {
  return new R2StorageProvider({
    endpoint: "https://r2.invalid",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    buckets: { staging: "staging-bucket", media: "media-bucket", backups: "backups-bucket" },
  });
}

describe("R2 presigned GET pins the private byte cache policy", () => {
  const provider = r2Provider();

  it("signs response-cache-control=private, no-store into media GETs", async () => {
    const url = await provider.signGetUrl("media", MEDIA_KEY, 120);
    expect(url).toContain("response-cache-control=private%2C%20no-store");
    const parsed = new URL(url);
    expect(parsed.searchParams.get("response-cache-control")).toBe(PRIVATE_MEDIA_CACHE_CONTROL);
  });

  it("keeps the policy when a range override is signed", async () => {
    const url = new URL(await provider.signGetUrl("media", MEDIA_KEY, 120, { range: "bytes=0-3" }));
    expect(url.searchParams.get("response-cache-control")).toBe(PRIVATE_MEDIA_CACHE_CONTROL);
  });

  it("never lets a caller weaken the media policy", async () => {
    const url = new URL(
      await provider.signGetUrl("media", MEDIA_KEY, 120, {
        responseCacheControl: "public, max-age=31536000",
      }),
    );
    expect(url.searchParams.get("response-cache-control")).toBe(PRIVATE_MEDIA_CACHE_CONTROL);
  });

  it("emits path-style presigned PUT and GET URLs matching the R2_ENDPOINT CSP origin without empty CRC32 checksums", async () => {
    const endpoint = "https://example-account.r2.cloudflarestorage.com";
    const r2 = new R2StorageProvider({
      endpoint,
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      buckets: {
        staging: "powlshaw-staging",
        media: "powlshaw-media",
        backups: "powlshaw-backups",
      },
    });

    const putUrl = new URL(
      await r2.signPutUrl("staging", "uploads/u1/job-1", {
        expiresInSeconds: 900,
        contentLength: 476356,
        contentType: "application/epub+zip",
      }),
    );
    const getUrl = new URL(await r2.signGetUrl("media", MEDIA_KEY, 120));

    expect(putUrl.origin).toBe(endpoint);
    expect(putUrl.pathname).toBe("/powlshaw-staging/uploads/u1/job-1");
    expect(putUrl.searchParams.get("x-amz-checksum-crc32")).toBeNull();
    expect(putUrl.searchParams.get("x-amz-sdk-checksum-algorithm")).toBeNull();

    expect(getUrl.origin).toBe(endpoint);
    expect(getUrl.pathname).toBe(`/powlshaw-media/${MEDIA_KEY}`);

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("R2_ENDPOINT", endpoint);
    vi.resetModules();
    try {
      const { default: nextConfig } = await import("../apps/web/next.config");
      const routes = await nextConfig.headers?.();
      const csp = routes
        ?.find(({ source }) => source === "/:path*")
        ?.headers.find(({ key }) => key === "Content-Security-Policy")?.value;
      const directives = new Map(
        (csp ?? "")
          .split("; ")
          .map((entry) => entry.split(" "))
          .map(([name, ...values]) => [name, values]),
      );
      expect(directives.get("connect-src")).toContain(putUrl.origin);
      expect(directives.get("img-src")).toContain(getUrl.origin);
      expect(directives.get("media-src")).toContain(getUrl.origin);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe("local R2 emulator serves private bytes with range support", () => {
  let provider: LocalStorageProviderInstance;
  let routeGet: LocalR2Get;
  let mediaRedirect: MediaRedirect;

  beforeAll(async () => {
    const local = await import("../apps/web/src/server/storage/local-storage");
    provider = new local.LocalStorageProvider();
    await provider.putObject("media", MEDIA_KEY, MEDIA_BYTES, {
      contentType: "image/webp",
      contentLength: MEDIA_BYTES.byteLength,
    });
    const route = await import("../apps/web/src/app/api/internal/local-r2/[bucket]/[...key]/route");
    routeGet = route.GET;
    const respond = await import("../apps/web/src/server/media/respond");
    mediaRedirect = respond.mediaRedirect;
  });

  async function fetchSigned(signedUrl: string, headers: Record<string, string> = {}) {
    const request = new Request(new URL(signedUrl, "http://localhost"), { headers });
    const params = Promise.resolve({ bucket: "media", key: MEDIA_KEY.split("/") });
    return routeGet(request, { params });
  }

  it("returns full bytes with cache-control private, no-store", async () => {
    const signed = await provider.signGetUrl("media", MEDIA_KEY, 120);
    expect(signed).toContain("response-cache-control=private%2C%20no-store");
    const response = await fetchSigned(signed);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_MEDIA_CACHE_CONTROL);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(MEDIA_BYTES);
  });

  it("serves a presigned range as 206 with Content-Range and the same policy", async () => {
    const signed = await provider.signGetUrl("media", MEDIA_KEY, 120, { range: "bytes=2-5" });
    const response = await fetchSigned(signed);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(response.headers.get("content-length")).toBe("4");
    expect(response.headers.get("cache-control")).toBe(PRIVATE_MEDIA_CACHE_CONTROL);
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([2, 3, 4, 5]);
  });

  it("serves a browser Range header as 206 without dropping the policy", async () => {
    const signed = await provider.signGetUrl("media", MEDIA_KEY, 120);
    const response = await fetchSigned(signed, { range: "bytes=0-3" });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-3/10");
    expect(response.headers.get("cache-control")).toBe(PRIVATE_MEDIA_CACHE_CONTROL);
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([0, 1, 2, 3]);
  });

  it("rejects a tampered response-cache-control override", async () => {
    const signed = await provider.signGetUrl("media", MEDIA_KEY, 120);
    const tampered = signed.replace(
      "response-cache-control=private%2C%20no-store",
      "response-cache-control=public%2C%20max-age%3D999",
    );
    expect(tampered).not.toBe(signed);
    const response = await fetchSigned(tampered);
    expect(response.status).toBe(403);
  });

  it("carries the signed policy from the 307 into the final bytes", async () => {
    const redirect = await mediaRedirect(
      { allow: true, storageKey: MEDIA_KEY, fileName: "p1-media-cache.webp" },
      new Request("http://localhost/api/media/works/pub-work/p1-media-cache.webp"),
    );
    expect(redirect.status).toBe(307);
    const location = redirect.headers.get("location") ?? "";
    expect(location).toContain("/api/internal/local-r2/media/cas/work/p1-media-cache.webp");
    expect(location).toContain("response-cache-control=private%2C%20no-store");
    const response = await fetchSigned(location);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_MEDIA_CACHE_CONTROL);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(MEDIA_BYTES);
  });
});

afterAll(async () => {
  await rm(STORAGE_ROOT, { recursive: true, force: true });
  if (PREVIOUS_STORAGE_DIR === undefined) delete process.env["POWLSHAW_LOCAL_STORAGE_DIR"];
  else process.env["POWLSHAW_LOCAL_STORAGE_DIR"] = PREVIOUS_STORAGE_DIR;
  if (PREVIOUS_SIGNING_SECRET === undefined) delete process.env["STORAGE_SIGNING_SECRET"];
  else process.env["STORAGE_SIGNING_SECRET"] = PREVIOUS_SIGNING_SECRET;
});
