import { describe, expect, it } from "vitest";
import {
  extractBulletinHeaderMeta,
  parseChangelogVersions,
} from "../apps/web/src/lib/ui/bulletin-changelog";

describe("BulletinDetailRenderer changelog parser", () => {
  const sampleHtml = `
<h3>v0.2.11（2026-12-23）</h3>
<ul><li><strong>Turso 优化</strong>：读行大幅下降。</li></ul>
<h3>v0.2.10（2026-12-22）</h3>
<ul><li>书摘实时同步预览。</li></ul>
<h3>v0.2.9 (2026-12-22)</h3>
<ul><li>全站阅读字体切换。</li></ul>
`;

  it("splits versioned changelog HTML into distinct release segments", () => {
    const parsed = parseChangelogVersions(sampleHtml);
    expect(parsed).not.toBeNull();
    expect(parsed).toHaveLength(3);
    expect(parsed?.[0]).toMatchObject({
      version: "v0.2.11",
      dateLabel: "2026-12-23",
    });
    expect(parsed?.[0]?.contentHtml).toContain("Turso 优化");
    expect(parsed?.[1]).toMatchObject({
      version: "v0.2.10",
      dateLabel: "2026-12-22",
    });
    expect(parsed?.[2]).toMatchObject({
      version: "v0.2.9",
      dateLabel: "2026-12-22",
    });
  });

  it("returns null for non-changelog announcements so regular prose renders intact", () => {
    expect(parseChangelogVersions("<p>普通站务公告详情。</p>")).toBeNull();
    expect(parseChangelogVersions("<h3>活动安排</h3><p>周六晚八点。</p>")).toBeNull();
    expect(parseChangelogVersions(null)).toBeNull();
  });

  it("extracts latest version and strips redundant trailing suffix for B2-H2 headers", () => {
    const meta = extractBulletinHeaderMeta(
      "<p>破晓站点与客户端近期更新日志（截至 v0.2.11）</p>",
      sampleHtml,
    );
    expect(meta.latestVersion).toBe("v0.2.11");
    expect(meta.versionCount).toBe(3);
    expect(meta.cleanSummaryHtml).toBe("<p>破晓站点与客户端近期更新日志</p>");
  });
});
