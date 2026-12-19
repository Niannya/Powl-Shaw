import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    connection: vi.fn(async () => undefined),
  };
});

describe("Mainland China direct-connection infrastructure (v0.2.5)", () => {
  afterEach(() => {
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

  it("sw.js v4 prioritizes CJK font retention, fails install if core offline shell fails, and never caches /api/", async () => {
    const sw = await readFile(resolve(process.cwd(), "apps/web/public/sw.js"), "utf8");
    expect(sw).toContain('CACHE_NAME = "powlshaw-static-v4"');
    expect(sw).toContain('"/audio/"');
    expect(sw).toContain("nonFontEvictable.concat(fontEvictable)");
    expect(sw).toContain("Failed to precache offline shell asset:");
    expect(sw).not.toContain('"/api/');
  });
});
