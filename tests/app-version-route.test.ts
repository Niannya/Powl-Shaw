import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    connection: vi.fn(async () => undefined),
  };
});

function asset(tag: string, name: string, id: number) {
  return {
    name,
    id,
    size: id * 100,
    browser_download_url: `https://github.com/Tzimtzum414/PowlShaw/releases/download/${tag}/${name}`,
  };
}

function androidRelease(tag: string, id = 1) {
  return { tag_name: tag, assets: [asset(tag, "release.apk", id)] };
}

describe("GET /api/app/version", () => {
  beforeEach(() => {
    // A depleted one-shot mock must never fall through to the real network.
    vi.stubGlobal("fetch", async () => {
      throw new Error("Unexpected upstream request");
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("picks highest semver, skips metadata bullets in favor of highlights section, and validates repo URLs", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify([
          { tag_name: "app-v9.9.9", draft: true, prerelease: false },
          { tag_name: "app-v0.3.0-beta.1", draft: false, prerelease: true },
          { tag_name: "app-v0.2.9-extra", draft: false, prerelease: false },
          {
            tag_name: "app-v0.2.2",
            name: "破晓 App v0.2.2",
            draft: false,
            prerelease: false,
            html_url: "https://github.com/Tzimtzum414/PowlShaw/releases/tag/app-v0.2.2",
            published_at: "2026-12-18T19:00:00Z",
            body: "- 旧版本内容",
            assets: [],
          },
          {
            tag_name: "app-v0.2.3",
            name: "破晓 App v0.2.3",
            draft: false,
            prerelease: false,
            html_url: "https://github.com/Tzimtzum414/PowlShaw/releases/tag/app-v0.2.3",
            published_at: "2026-12-19T12:00:00Z",
            body: [
              "- **线上站点**：`https://powlshaw.vercel.app`",
              "- **应用包名**：`com.powlshaw.app`",
              "- **Android 签名状态**：正式 Release Keystore 签名",
              "",
              "### 核心更新亮点（v0.2.3）",
              "- **阅读纸色与底色解耦**：支持后台修改",
              "- **修复多项移动端布局与权限问题**：全面优化",
              "",
              "### 下载与安装说明",
              "- 忽略下载步骤说明",
            ].join("\n"),
            assets: [
              {
                name: "powlshaw-v0.2.3.apk",
                browser_download_url:
                  "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v0.2.3/powlshaw-v0.2.3.apk",
              },
              {
                name: "evil.ipa",
                browser_download_url: "https://evil.example.com/fake.ipa",
              },
            ],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const { GET } = await import("../apps/web/src/app/api/app/version/route");
    const response = await GET(new Request("https://powlshaw.vercel.app/api/app/version?fresh=1"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
    const json = (await response.json()) as Record<string, unknown>;
    expect(json["source"]).toBe("github");
    expect(json["latestVersion"]).toBe("0.2.3");
    expect(json["tagName"]).toBe("app-v0.2.3");
    expect(json["releaseUrl"]).toBe(
      "https://github.com/Tzimtzum414/PowlShaw/releases/tag/app-v0.2.3",
    );
    expect(json["androidApkUrl"]).toBe(
      "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v0.2.3/powlshaw-v0.2.3.apk",
    );
    expect(json["iosIpaUrl"]).toBeNull();
    expect(json["notesSummary"]).toEqual([
      "阅读纸色与底色解耦：支持后台修改",
      "修复多项移动端布局与权限问题：全面优化",
    ]);
  });

  it("falls back to rate-limit-free GitHub releases.atom when API returns 403", async () => {
    const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <link rel="alternate" type="text/html" href="https://github.com/Tzimtzum414/PowlShaw/releases/tag/app-v0.2.3"/>
    <title>破晓 PowlShaw App v0.2.3</title>
    <updated>2026-12-19T12:00:00Z</updated>
    <content type="html">&lt;ul&gt;&lt;li&gt;线上站点：https://powlshaw.vercel.app&lt;/li&gt;&lt;/ul&gt;&lt;h3&gt;核心更新亮点（v0.2.3）&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;&lt;strong&gt;根治巨型 Logo&lt;/strong&gt;：移除启动图主题背景&lt;/li&gt;&lt;li&gt;实时同步更新日志&lt;/li&gt;&lt;/ul&gt;</content>
  </entry>
</feed>`;
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("API rate limit exceeded", { status: 403 }))
      .mockResolvedValueOnce(
        new Response(atomXml, { status: 200, headers: { "content-type": "application/atom+xml" } }),
      );

    const { GET } = await import("../apps/web/src/app/api/app/version/route");
    const response = await GET(new Request("https://powlshaw.vercel.app/api/app/version?fresh=1"));
    expect(response.status).toBe(200);
    const json = (await response.json()) as Record<string, unknown>;
    expect(json["source"]).toBe("atom");
    expect(json["latestVersion"]).toBe("0.2.3");
    expect(json["releaseUrl"]).toBe(
      "https://github.com/Tzimtzum414/PowlShaw/releases/tag/app-v0.2.3",
    );
    expect(json["notesSummary"]).toEqual(["根治巨型 Logo：移除启动图主题背景", "实时同步更新日志"]);
  });

  it("shares concurrent automatic checks but manual refresh retrieves the latest version", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json([androidRelease("app-v0.2.5")]));
    const { GET } = await import("../apps/web/src/app/api/app/version/route");
    await Promise.all(Array.from({ length: 20 }, () => GET()));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await GET(new Request("https://example.test/api/app/version?fresh=1"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not renew an expired success on upstream failure or cache the failure", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json([androidRelease("app-v0.2.6")]))
      .mockRejectedValue(new Error("offline"));
    const { GET } = await import("../apps/web/src/app/api/app/version/route");
    expect(await (await GET()).json()).toMatchObject({ source: "github" });
    now.mockReturnValue(32000);
    const failed = await GET();
    expect(await failed.json()).toMatchObject({ source: "fallback" });
    expect(failed.headers.get("cache-control")).toContain("no-store");
    fetchMock.mockResolvedValueOnce(Response.json([androidRelease("app-v0.2.7")]));
    expect(await (await GET()).json()).toMatchObject({ source: "github", latestVersion: "0.2.7" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("selects the highest numeric tag with a verified platform download", async () => {
    const tag = "app-v0.2.10";
    const newer = "app-v0.2.11";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json([
        androidRelease("app-v01.0.0"),
        androidRelease("app-v18446744073709551616.0.0"),
        {
          tag_name: "app-v0.2.12",
          assets: [
            { ...asset("app-v0.2.12", "pending.apk", 20), state: "starter" },
            { ...asset("app-v0.2.12", "empty.ipa", 21), size: 0 },
          ],
        },
        {
          tag_name: newer,
          assets: [
            asset(tag, "wrong-tag.apk", 10),
            { ...asset(newer, "wrong-platform.ipa", 11), name: "release.apk" },
          ],
        },
        androidRelease("app-v0.2.9"),
        {
          tag_name: tag,
          assets: [asset(newer, "broken-android-arm64-release.apk", 3), asset(tag, "valid.apk", 4)],
        },
      ]),
    );
    const { fetchLatestAppRelease } = await import("../apps/web/src/lib/server/app-release");
    expect(await fetchLatestAppRelease(false)).toMatchObject({
      tagName: tag,
      androidApkSizeBytes: 400,
      directIosIpaUrl: null,
    });
  });

  it("replaces exact-tag and latest fingerprints, including removed platforms", async () => {
    const tag = "app-v0.2.8";
    const old = androidRelease(tag);
    old.assets.push(asset(tag, "old.ipa", 2));
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(old))
      .mockResolvedValueOnce(Response.json([old]))
      .mockResolvedValueOnce(Response.json([androidRelease(tag, 3)]))
      .mockResolvedValueOnce(Response.json([{ tag_name: tag, assets: [] }]));
    const { fetchLatestAppRelease, resolveTaggedAssetTarget } =
      await import("../apps/web/src/lib/server/app-release");
    expect((await resolveTaggedAssetTarget(tag, "android"))?.fingerprint).toBe("gh1-s100");
    await fetchLatestAppRelease(false);
    expect((await resolveTaggedAssetTarget(tag, "ios"))?.fingerprint).toBe("gh2-s200");
    expect(await fetchLatestAppRelease(true)).toMatchObject({
      androidApkSizeBytes: 300,
      iosIpaUrl: null,
      directIosIpaUrl: null,
    });
    expect(await resolveTaggedAssetTarget(tag, "ios")).toBeNull();
    expect((await resolveTaggedAssetTarget(tag, "android"))?.fingerprint).toBe("gh3-s300");
    expect((await fetchLatestAppRelease(true)).source).toBe("fallback");
    expect(await resolveTaggedAssetTarget(tag, "android")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("shares a simultaneous exact lookup across platforms, including missing installers", async () => {
    const tag = "app-v0.2.8";
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(androidRelease(tag)));
    const { resolveTaggedAssetTarget } = await import("../apps/web/src/lib/server/app-release");
    const [android, ios] = await Promise.all([
      resolveTaggedAssetTarget(tag, "android"),
      resolveTaggedAssetTarget(tag, "ios"),
    ]);
    expect(android?.fingerprint).toBe("gh1-s100");
    expect(ios).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not publish a late exact-tag response over a newer list snapshot", async () => {
    const tag = "app-v0.2.8";
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(Response.json([androidRelease(tag, 2)]));
    const { fetchLatestAppRelease, resolveTaggedAssetTarget } =
      await import("../apps/web/src/lib/server/app-release");
    const old = resolveTaggedAssetTarget(tag, "android");
    await fetchLatestAppRelease(true);
    finish(Response.json(androidRelease(tag)));
    expect((await old)?.fingerprint).toBe("gh2-s200");
    expect((await resolveTaggedAssetTarget(tag, "android"))?.fingerprint).toBe("gh2-s200");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("expires latest and exact tag targets after the same 30 seconds", async () => {
    const tag = "app-v0.2.8";
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json([androidRelease(tag)]))
      .mockResolvedValueOnce(Response.json(androidRelease(tag, 2)))
      .mockResolvedValueOnce(Response.json(androidRelease(tag, 3)));
    const { fetchLatestAppRelease, resolveTaggedAssetTarget } =
      await import("../apps/web/src/lib/server/app-release");
    await fetchLatestAppRelease(false);
    for (const [time, id] of [
      [30999, 1],
      [31000, 2],
      [60999, 2],
      [61000, 3],
    ] as const) {
      now.mockReturnValue(time);
      expect((await resolveTaggedAssetTarget(tag, "android"))?.fingerprint).toBe(
        `gh${id}-s${id}00`,
      );
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each(["fallback", "github"] as const)(
    "promotes an automatic check to manual feedback on %s",
    async (source) => {
      const { createAppUpdateCheck } = await import("../apps/web/src/lib/ui/app-update-check");
      const setItem = vi.fn();
      vi.stubGlobal("window", {
        Capacitor: {
          isNativePlatform: () => true,
          Plugins: { App: { getInfo: async () => ({ version: "0.2.5" }) } },
        },
        localStorage: { getItem: () => null, setItem },
      });
      let finish!: (response: Response) => void;
      let begin!: () => void;
      const response = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      const started = new Promise<void>((resolve) => {
        begin = resolve;
      });
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        begin();
        return response;
      });
      const notify = vi.fn();
      const open = vi.fn();
      const check = createAppUpdateCheck(notify, open, new AbortController().signal);
      const auto = check(false);
      await started;
      const manual = check(true);
      expect(notify).toHaveBeenCalledWith("updateCheckingStatus");
      finish(Response.json({ source, latestVersion: "0.2.5" }));
      await Promise.all([auto, manual]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenLastCalledWith(
        source === "fallback" ? "updateErrorStatus" : "updateLatestStatus",
      );
      expect(setItem).toHaveBeenCalledTimes(source === "fallback" ? 0 : 1);
    },
  );

  it("returns clean fallback payload pointing to /releases/latest when both API and Atom fail", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    const clientPkg = (await import("../apps/client/package.json")).default;
    const { GET } = await import("../apps/web/src/app/api/app/version/route");
    const response = await GET();
    expect(response.status).toBe(200);
    const json = (await response.json()) as Record<string, unknown>;
    expect(json["source"]).toBe("fallback");
    expect(json["latestVersion"]).toBe(clientPkg.version);
    expect(json["latestVersion"]).toBe("3.0.3");
    expect(json["tagName"]).toBe("app-v3.0.3");
    const release = (await import("../apps/web/src/config/mobile-releases/3.0.3.json")).default;
    expect(json["notesSummary"]).toEqual(release.highlights);
    expect(json["releaseUrl"]).toBe("https://github.com/Tzimtzum414/PowlShaw/releases/latest");
  });

  it("prefers the slim arm64-v8a Android APK when both arm64 and universal APKs are published", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            tag_name: "app-v3.0.1",
            name: "破晓 PowlShaw App v3.0.1",
            draft: false,
            prerelease: false,
            html_url: "https://github.com/Tzimtzum414/PowlShaw/releases/tag/app-v3.0.1",
            published_at: "2026-12-25T15:00:00Z",
            body: "### 核心更新亮点（v3.0.1）\n- 修复闪退并瘦身",
            assets: [
              {
                name: "PowlShaw-v3.0.1-android-release.apk",
                size: 98000000,
                browser_download_url:
                  "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v3.0.1/PowlShaw-v3.0.1-android-release.apk",
              },
              {
                name: "PowlShaw-v3.0.1-android-arm64-release.apk",
                size: 25000000,
                browser_download_url:
                  "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v3.0.1/PowlShaw-v3.0.1-android-arm64-release.apk",
              },
            ],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const { GET } = await import("../apps/web/src/app/api/app/version/route");
    const response = await GET(new Request("https://powlshaw.com/api/app/version?fresh=1"));
    expect(response.status).toBe(200);
    const json = (await response.json()) as Record<string, unknown>;
    expect(json["androidApkUrl"]).toBe(
      "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v3.0.1/PowlShaw-v3.0.1-android-arm64-release.apk",
    );
    expect(json["androidApkSizeBytes"]).toBe(25000000);
  });
});
