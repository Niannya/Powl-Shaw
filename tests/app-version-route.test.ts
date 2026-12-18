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

  it("ignores draft/prerelease/malformed tags, validates repo download URLs, and returns parsed GitHub release", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify([
          { tag_name: "app-v9.9.9", draft: true, prerelease: false },
          { tag_name: "app-v0.3.0-beta.1", draft: false, prerelease: true },
          { tag_name: "app-v0.2.9-extra", draft: false, prerelease: false },
          {
            tag_name: "app-v0.2.3",
            name: "破晓 App v0.2.3",
            draft: false,
            prerelease: false,
            html_url: "https://github.com/Tzimtzum414/PowlShaw/releases/tag/app-v0.2.3",
            published_at: "2026-12-19T00:00:00Z",
            body: "- 阅读纸色与底色解耦\n- 修复多项权限问题",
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
    const response = await GET();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    const json = (await response.json()) as Record<string, unknown>;
    expect(json["source"]).toBe("github");
    expect(json["latestVersion"]).toBe("0.2.3");
    expect(json["tagName"]).toBe("app-v0.2.3");
    expect(json["androidApkUrl"]).toBe(
      "https://github.com/Tzimtzum414/PowlShaw/releases/download/app-v0.2.3/powlshaw-v0.2.3.apk",
    );
    // Untrusted non-repo download URL must be stripped
    expect(json["iosIpaUrl"]).toBeNull();
    expect(json["notesSummary"]).toEqual(["阅读纸色与底色解耦", "修复多项权限问题"]);
  });

  it("returns clean fallback payload when GitHub API fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    const { GET } = await import("../apps/web/src/app/api/app/version/route");
    const response = await GET();
    expect(response.status).toBe(200);
    const json = (await response.json()) as Record<string, unknown>;
    expect(json["source"]).toBe("fallback");
    expect(json["latestVersion"]).toBe("0.2.2");
  });
});
