import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    connection: vi.fn(async () => undefined),
  };
});

describe("GET /api/app/version", () => {
  afterEach(() => {
    vi.restoreAllMocks();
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

  it("returns clean fallback payload pointing to /releases/latest when both API and Atom fail", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    const { GET } = await import("../apps/web/src/app/api/app/version/route");
    const response = await GET();
    expect(response.status).toBe(200);
    const json = (await response.json()) as Record<string, unknown>;
    expect(json["source"]).toBe("fallback");
    expect(json["latestVersion"]).toBe("0.2.4");
    expect(json["releaseUrl"]).toBe("https://github.com/Tzimtzum414/PowlShaw/releases/latest");
  });
});
