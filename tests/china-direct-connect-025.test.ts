import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StorageProvider } from "../apps/web/src/server/storage/types";

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    connection: vi.fn(async () => undefined),
  };
});

describe("Mainland China direct-connection infrastructure (v0.2.5)", () => {
  const originalSiteUrl = process.env["NEXT_PUBLIC_SITE_URL"];

  afterEach(() => {
    if (originalSiteUrl === undefined) {
      delete process.env["NEXT_PUBLIC_SITE_URL"];
    } else {
      process.env["NEXT_PUBLIC_SITE_URL"] = originalSiteUrl;
    }
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("GET/HEAD /api/ping answers 200 without DB and strictly allowlists Capacitor shell CORS origins", async () => {
    const { GET, HEAD } = await import("../apps/web/src/app/api/ping/route");

    const capAndroid = await GET(
      new Request("https://powlshaw.com/api/ping", {
        headers: { origin: "https://localhost" },
      }),
    );
    expect(capAndroid.status).toBe(200);
    expect(capAndroid.headers.get("cache-control")).toContain("no-store");
    expect(capAndroid.headers.get("access-control-allow-origin")).toBe("https://localhost");
    expect(await capAndroid.json()).toMatchObject({ ok: true });

    const capIos = await HEAD(
      new Request("https://powlshaw.com/api/ping", {
        method: "HEAD",
        headers: { origin: "capacitor://localhost" },
      }),
    );
    expect(capIos.status).toBe(200);
    expect(capIos.headers.get("access-control-allow-origin")).toBe("capacitor://localhost");

    const evil = await GET(
      new Request("https://powlshaw.com/api/ping", {
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(evil.status).toBe(200);
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("GET /api/app/version includes directAndroidApkUrl & directIosIpaUrl and edge SWR headers", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            tag_name: "app-v0.2.5",
            name: "破晓 App v0.2.5",
            draft: false,
            prerelease: false,
            html_url: "https://github.com/Tzimtzum414/PowlShaw/releases/tag/app-v0.2.5",
            published_at: "2026-12-20T00:00:00Z",
            body: "### 核心更新亮点\n- 国内直连优化",
            assets: [
              {
                name: "PowlShaw-v0.2.5-android-release.apk",
                browser_download_url:
                  "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v0.2.5/PowlShaw-v0.2.5-android-release.apk",
              },
              {
                name: "evil.ipa",
                browser_download_url: "https://evil.example/fake.ipa",
              },
            ],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const { GET } = await import("../apps/web/src/app/api/app/version/route");
    const res = await GET(new Request("https://powlshaw.com/api/app/version"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("s-maxage=60");
    expect(res.headers.get("cache-control")).toContain("stale-while-revalidate=300");
    const json = (await res.json()) as Record<string, unknown>;
    expect(json["directAndroidApkUrl"]).toBe("/api/app/download/app-v0.2.5/android");
    expect(json["directIosIpaUrl"]).toBeNull();
  });

  it("GET/HEAD /api/app/download validates params, redirects latest, relays verified APK with Range & immutable edge cache, and blocks HTML spoofing", async () => {
    const { GET, HEAD } =
      await import("../apps/web/src/app/api/app/download/[tag]/[platform]/route");

    const badPlatform = await GET(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/win"),
      {
        params: Promise.resolve({ tag: "app-v0.2.5", platform: "win" }),
      },
    );
    expect(badPlatform.status).toBe(400);

    const badTag = await GET(
      new Request("https://powlshaw.com/api/app/download/..%2Fetc/android"),
      {
        params: Promise.resolve({ tag: "../etc", platform: "android" }),
      },
    );
    expect(badTag.status).toBe(400);

    // 1. `latest` redirects 307 to tagged immutable route
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            tag_name: "app-v0.2.5",
            draft: false,
            prerelease: false,
            assets: [
              {
                name: "PowlShaw-v0.2.5-android-release.apk",
                browser_download_url:
                  "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v0.2.5/PowlShaw-v0.2.5-android-release.apk",
              },
            ],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const latestRes = await GET(
      new Request("https://powlshaw.com/api/app/download/latest/android"),
      { params: Promise.resolve({ tag: "latest", platform: "android" }) },
    );
    expect(latestRes.status).toBe(307);
    expect(latestRes.headers.get("location")).toBe(
      "https://powlshaw.com/api/app/download/app-v0.2.5/android",
    );

    // 2. Full 200 download gets immutable edge cache; partial 206 download enforces Content-Range and skips immutable CDN cache
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          status: 200,
          headers: {
            "content-type": "application/vnd.android.package-archive",
            "content-length": "4",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          status: 206,
          headers: {
            "content-type": "application/vnd.android.package-archive",
            "content-length": "4",
            "content-range": "bytes 0-3/1024",
          },
        }),
      );
    const fullApkRes = await GET(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android"),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(fullApkRes.status).toBe(200);
    expect(fullApkRes.headers.get("cache-control")).toContain("immutable");
    expect(fullApkRes.headers.get("cdn-cache-control")).toContain("max-age=604800");
    expect(fullApkRes.headers.get("vary")).toBe("Range");

    const apkRes = await GET(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android", {
        headers: { range: "bytes=0-3" },
      }),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(apkRes.status).toBe(206);
    expect(apkRes.headers.get("content-type")).toBe("application/vnd.android.package-archive");
    expect(apkRes.headers.get("content-disposition")).toContain(
      "PowlShaw-v0.2.5-android-release.apk",
    );
    expect(apkRes.headers.get("cache-control")).not.toContain("immutable");
    expect(apkRes.headers.get("cdn-cache-control")).toBeNull();
    expect(apkRes.headers.get("content-range")).toBe("bytes 0-3/1024");
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v0.2.5/PowlShaw-v0.2.5-android-release.apk",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ range: "bytes=0-3" }),
      }),
    );
    const bytes = new Uint8Array(await apkRes.arrayBuffer());
    expect(Array.from(bytes)).toEqual([0x50, 0x4b, 0x03, 0x04]);

    // 3. Rejects spoofed HTML, JSON, and invalid partial responses from upstream with 502 + no-store
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("<html>error</html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      )
      .mockResolvedValueOnce(
        new Response('{"message":"rate limited"}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2]), {
          status: 206,
          headers: { "content-type": "application/octet-stream", "content-length": "2" },
        }),
      );
    const htmlReject = await HEAD(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android", { method: "HEAD" }),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(htmlReject.status).toBe(502);
    expect(htmlReject.headers.get("cache-control")).toContain("no-store");

    const jsonReject = await GET(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android"),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(jsonReject.status).toBe(502);
    expect(jsonReject.headers.get("cache-control")).toContain("no-store");

    const badPartialReject = await GET(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android", {
        headers: { range: "bytes=0-1" },
      }),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(badPartialReject.status).toBe(502);

    // 4. Rejects empty range `bytes=-`, missing Content-Length, and mismatched Content-Range length
    const emptyRange = await GET(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android", {
        headers: { range: "bytes=-" },
      }),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(emptyRange.status).toBe(416);

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2]), {
          status: 206,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": "2",
            "content-range": "bytes 0-5/1024",
          },
        }),
      );
    const missingLenReject = await GET(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android"),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(missingLenReject.status).toBe(502);

    const mismatchedRangeReject = await GET(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android", {
        headers: { range: "bytes=0-1" },
      }),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(mismatchedRangeReject.status).toBe(502);
  });

  it("sw.js v5 prioritizes CJK font retention, fails install if core offline shell fails, and never caches /api/", async () => {
    const sw = await readFile(resolve(process.cwd(), "apps/web/public/sw.js"), "utf8");
    expect(sw).toContain('CACHE_NAME = "powlshaw-static-v5"');
    expect(sw).toContain('"/audio/"');
    expect(sw).toContain("nonFontEvictable.concat(fontEvictable)");
    expect(sw).toContain("Failed to precache offline shell asset:");
    expect(sw).not.toContain('"/api/');
  });

  it("mirrors verified APK into R2, serves no-store 307 presigned GET/HEAD + ?resolve=1 JSON, and canonicalizes vercel.app", async () => {
    process.env["NEXT_PUBLIC_SITE_URL"] = "https://powlshaw.com";
    const storedObjects = new Map<string, Uint8Array>();
    const putObject = vi.fn(async (bucket: string, key: string, body: Uint8Array) => {
      storedObjects.set(`${bucket}:${key}`, body);
      return { bucket: bucket as "media", key, byteSize: body.byteLength, sha256: "abc" };
    });
    const headObject = vi.fn(async (bucket: string, key: string) => {
      const hit = storedObjects.get(`${bucket}:${key}`);
      return hit ? { byteSize: hit.byteLength } : null;
    });
    const signGetUrl = vi.fn(async (_bucket: string, key: string) => {
      return `https://example.r2.cloudflarestorage.com/powlshaw-media/${key}?X-Amz-Signature=getsig`;
    });
    const signHeadUrl = vi.fn(async (_bucket: string, key: string) => {
      return `https://example.r2.cloudflarestorage.com/powlshaw-media/${key}?X-Amz-Signature=headsig`;
    });
    const mockR2: StorageProvider = {
      mode: "r2",
      putObject,
      getObject: vi.fn(async () => null),
      headObject,
      deleteObject: vi.fn(async () => undefined),
      signGetUrl,
      signHeadUrl,
      signPutUrl: vi.fn(async () => ""),
    };
    const { setStorageProvider } = await import("../apps/web/src/server/storage");
    setStorageProvider(mockR2);

    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tag_name: "app-v0.2.5",
            draft: false,
            prerelease: false,
            assets: [
              {
                id: 987654,
                name: "PowlShaw-v0.2.5-android-release.apk",
                size: zipBytes.byteLength,
                updated_at: "2026-12-20T09:00:00Z",
                browser_download_url:
                  "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v0.2.5/PowlShaw-v0.2.5-android-release.apk",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(zipBytes, {
          status: 200,
          headers: {
            "content-type": "application/vnd.android.package-archive",
            "content-length": String(zipBytes.byteLength),
          },
        }),
      );

    const { GET, HEAD } =
      await import("../apps/web/src/app/api/app/download/[tag]/[platform]/route");

    // 1. Cold GET populates R2 and returns a non-cached 307 to presigned R2 GET URL
    const coldRes = await GET(
      new Request("https://powlshaw.vercel.app/api/app/download/app-v0.2.5/android"),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(coldRes.status).toBe(307);
    expect(coldRes.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(coldRes.headers.get("x-powlshaw-download-relay")).toBe("r2-presigned");
    expect(coldRes.headers.get("x-powlshaw-asset-bytes")).toBe(String(zipBytes.byteLength));
    expect(coldRes.headers.get("location")).toContain("X-Amz-Signature=getsig");
    expect(putObject).toHaveBeenCalledTimes(1);
    expect(signGetUrl).toHaveBeenCalledWith(
      "media",
      expect.stringMatching(
        /^app-releases\/app-v0\.2\.5\/android\/gh987654-s8-t\d+\/PowlShaw-v0\.2\.5-android-release\.apk$/,
      ),
      900,
      expect.objectContaining({
        responseContentDisposition: 'attachment; filename="PowlShaw-v0.2.5-android-release.apk"',
        responseContentType: "application/vnd.android.package-archive",
      }),
    );

    // 2. Warm ?resolve=1 JSON returns R2 URL + canonical powlshaw.com URL without re-fetching GitHub
    const resolveRes = await GET(
      new Request("https://powlshaw.vercel.app/api/app/download/app-v0.2.5/android?resolve=1"),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    const resolvedJson = (await resolveRes.json()) as Record<string, unknown>;
    expect(resolvedJson).toMatchObject({
      delivery: "r2",
      directUrl: "https://powlshaw.com/api/app/download/app-v0.2.5/android",
      relayUrl: "https://powlshaw.com/api/app/download/app-v0.2.5/android?relay=1",
      fileName: "PowlShaw-v0.2.5-android-release.apk",
      byteSize: zipBytes.byteLength,
    });
    expect(String(resolvedJson["url"])).toContain("X-Amz-Signature=getsig");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 3. Warm HEAD uses dedicated HeadObject presign (never sends HEAD to a GET signature)
    const headRes = await HEAD(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android", { method: "HEAD" }),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(headRes.status).toBe(307);
    expect(headRes.headers.get("location")).toContain("X-Amz-Signature=headsig");
    expect(signHeadUrl).toHaveBeenCalledTimes(1);

    // 4. Explicit ?relay=1 bypasses R2 mirror and relays directly
    fetchMock.mockResolvedValueOnce(
      new Response(zipBytes, {
        status: 200,
        headers: {
          "content-type": "application/vnd.android.package-archive",
          "content-length": String(zipBytes.byteLength),
        },
      }),
    );
    const relayRes = await GET(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android?relay=1"),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(relayRes.status).toBe(200);
    expect(relayRes.headers.get("x-powlshaw-download-relay")).toBe("direct");
    expect(relayRes.headers.get("x-powlshaw-asset-bytes")).toBe(String(zipBytes.byteLength));
  });

  it("refuses to mirror non-ZIP binaries into R2 and canonicalizes latest redirect from vercel.app", async () => {
    process.env["NEXT_PUBLIC_SITE_URL"] = "https://powlshaw.com";
    const putObject = vi.fn();
    const { setStorageProvider } = await import("../apps/web/src/server/storage");
    setStorageProvider({
      mode: "r2",
      putObject,
      getObject: vi.fn(async () => null),
      headObject: vi.fn(async () => null),
      deleteObject: vi.fn(async () => undefined),
      signGetUrl: vi.fn(async () => "https://example.r2.cloudflarestorage.com/x"),
      signHeadUrl: vi.fn(async () => "https://example.r2.cloudflarestorage.com/x"),
      signPutUrl: vi.fn(async () => ""),
    });

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              tag_name: "app-v0.2.5",
              draft: false,
              prerelease: false,
              assets: [
                {
                  id: 111,
                  name: "PowlShaw-v0.2.5-android-release.apk",
                  size: 4,
                  updated_at: "2026-12-20T09:00:00Z",
                  browser_download_url:
                    "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v0.2.5/PowlShaw-v0.2.5-android-release.apk",
                },
              ],
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        // Non-ZIP payload must never be written to R2
        new Response(new Uint8Array([0x00, 0x01, 0x02, 0x03]), {
          status: 200,
          headers: { "content-type": "application/octet-stream", "content-length": "4" },
        }),
      )
      .mockResolvedValueOnce(
        // Relay fallback response
        new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          status: 200,
          headers: { "content-type": "application/octet-stream", "content-length": "4" },
        }),
      );

    const { GET } = await import("../apps/web/src/app/api/app/download/[tag]/[platform]/route");
    const latestFromVercel = await GET(
      new Request("https://powlshaw.vercel.app/api/app/download/latest/android?resolve=1"),
      { params: Promise.resolve({ tag: "latest", platform: "android" }) },
    );
    expect(latestFromVercel.status).toBe(307);
    expect(latestFromVercel.headers.get("location")).toBe(
      "https://powlshaw.com/api/app/download/app-v0.2.5/android?resolve=1",
    );
    expect(latestFromVercel.headers.get("cache-control")).toBe("private, no-store, max-age=0");

    const fallbackRes = await GET(
      new Request("https://powlshaw.com/api/app/download/app-v0.2.5/android"),
      { params: Promise.resolve({ tag: "app-v0.2.5", platform: "android" }) },
    );
    expect(putObject).not.toHaveBeenCalled();
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.headers.get("x-powlshaw-download-relay")).toBe("direct");
  });

  it("client app-download helpers canonicalize vercel.app origins, format byte sizes, and validate resolved payloads", async () => {
    const {
      formatDownloadByteSize,
      isDifferentOrigin,
      resolveCanonicalDownloadUrl,
      resolveDirectDownloadTarget,
    } = await import("../apps/web/src/lib/ui/app-download");

    expect(
      resolveCanonicalDownloadUrl(
        "/api/app/download/app-v0.2.5/android",
        "https://powlshaw.vercel.app",
        "https://powlshaw.com",
      ),
    ).toBe("https://powlshaw.com/api/app/download/app-v0.2.5/android");
    expect(
      resolveCanonicalDownloadUrl(
        "/api/app/download/app-v0.2.5/android",
        "https://mirror.example.org",
        "https://powlshaw.com",
      ),
    ).toBe("https://mirror.example.org/api/app/download/app-v0.2.5/android");
    expect(
      resolveCanonicalDownloadUrl(
        "/api/app/download/app-v0.2.5/android",
        "http://localhost:3000",
        "https://powlshaw.com",
      ),
    ).toBe("http://localhost:3000/api/app/download/app-v0.2.5/android");
    expect(
      resolveCanonicalDownloadUrl(
        "https://github.com/Tzimtzum414/PowlShaw/releases/latest",
        "https://powlshaw.vercel.app",
      ),
    ).toBe("https://github.com/Tzimtzum414/PowlShaw/releases/latest");

    expect(formatDownloadByteSize(3_559_910)).toBe("3.56 MB");
    expect(formatDownloadByteSize(806_782)).toBe("807 KB");
    expect(formatDownloadByteSize(null)).toBeNull();

    expect(
      isDifferentOrigin(
        "https://df0019f8c05ed250970dec7d62de7b14.r2.cloudflarestorage.com/powlshaw-media/a.apk",
        "https://powlshaw.com",
      ),
    ).toBe(true);
    expect(
      isDifferentOrigin(
        "https://powlshaw.com/api/app/download/app-v0.2.5/android",
        "https://powlshaw.com",
      ),
    ).toBe(false);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        url: "https://example.r2.cloudflarestorage.com/powlshaw-media/a.apk?sig=1",
        directUrl: "https://powlshaw.com/api/app/download/app-v0.2.5/android",
        relayUrl: "https://powlshaw.com/api/app/download/app-v0.2.5/android?relay=1",
        fileName: "PowlShaw-v0.2.5-android-release.apk",
        byteSize: 3559910,
        delivery: "r2",
      }),
    );
    const resolved = await resolveDirectDownloadTarget("/api/app/download/app-v0.2.5/android");
    expect(resolved).toMatchObject({
      delivery: "r2",
      byteSize: 3559910,
      fileName: "PowlShaw-v0.2.5-android-release.apk",
    });
  });

  it("R2StorageProvider signs GET attachment overrides without pinning Range and signs dedicated HEAD URLs", async () => {
    const { R2StorageProvider } = await import("../apps/web/src/server/storage/r2-storage");
    const r2 = new R2StorageProvider({
      endpoint: "https://account123.r2.cloudflarestorage.com",
      accessKeyId: "test-ak",
      secretAccessKey: "test-sk",
      buckets: {
        staging: "powlshaw-staging",
        media: "powlshaw-media",
        backups: "powlshaw-backups",
      },
    });
    const key = "app-releases/app-v0.2.5/android/gh123/PowlShaw-v0.2.5-android-release.apk";
    const getUrl = new URL(
      await r2.signGetUrl("media", key, 900, {
        responseContentDisposition: 'attachment; filename="PowlShaw-v0.2.5-android-release.apk"',
        responseContentType: "application/vnd.android.package-archive",
      }),
    );
    expect(getUrl.origin).toBe("https://account123.r2.cloudflarestorage.com");
    expect(getUrl.searchParams.get("response-content-disposition")).toBe(
      'attachment; filename="PowlShaw-v0.2.5-android-release.apk"',
    );
    expect(getUrl.searchParams.get("response-content-type")).toBe(
      "application/vnd.android.package-archive",
    );
    expect(getUrl.searchParams.get("response-cache-control")).toBe("private, no-store");
    expect(getUrl.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(getUrl.searchParams.get("X-Amz-Signature")).toBeTruthy();

    const headUrl = new URL(await r2.signHeadUrl("media", key, 900));
    expect(headUrl.origin).toBe("https://account123.r2.cloudflarestorage.com");
    expect(headUrl.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(headUrl.searchParams.get("X-Amz-Signature")).toBeTruthy();
  });
});
