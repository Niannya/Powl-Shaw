/**
 * P3 — 合订本归一化与批量取稿（09 §3 R2）。
 *
 * 纯函数部分直接断言 HTML 结果；查询部分每个用例打开一份迁移后的 `:memory:`
 * 数据库，用真实 SQL 验证「仅 published / 去重保序 / 50 篇上限 / 署名只读
 * authors.display_name / 侧记透传 / A5 页数估算」。
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { AnthologyBundleDto } from "@powlshaw/contracts";

import {
  ANTHOLOGY_ANONYMOUS_BYLINE,
  ANTHOLOGY_MAX_WORKS,
  ANTHOLOGY_POEM_LINE_MAX_CHARS,
  AnthologyNormalizationError,
  anthologyFlowForLayout,
  estimateA5Pages,
  normalizeAnthologyWork,
  type NormalizeAnthologyWorkInput,
} from "../apps/web/src/lib/server/anthology-normalizer";
import {
  loadAnthologyBundle,
  normalizeAnthologySlugs,
} from "../apps/web/src/server/queries/anthology";
import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import {
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

const BASE_INPUT: NormalizeAnthologyWorkInput = {
  slug: "demo-work",
  title: "题名",
  bylineText: "署名甲",
  contentHtml: "<p>正文</p>",
  layoutPreset: "classic_book",
  wordCount: 100,
  initialPublishedAt: P2_NOW,
  visibility: "published",
  bylineRevealed: true,
};

function normalize(overrides: Partial<NormalizeAnthologyWorkInput> = {}) {
  return normalizeAnthologyWork({ ...BASE_INPUT, ...overrides });
}

function first<T>(items: readonly T[]): T {
  const item = items[0];
  if (item === undefined) throw new Error("expected at least one item");
  return item;
}

function textOf(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

const POEM_LINE_PREFIX = `<p class="anthology-poem-line" data-orientation="horizontal">`;

describe("normalizeAnthologyWork — 自由 CSS 剥离与安全清理", () => {
  it("移除 <style>、样式表 <link> 与全部内联 style 属性，保留语义标签", () => {
    const result = normalize({
      contentHtml:
        '<style>p{color:red}</style><link rel="stylesheet" href="/x.css">' +
        '<p style="writing-mode:vertical-rl;color:red">第一行</p><em style="x">重点</em>',
    });
    const html = result.normalizedHorizontalHtml;
    expect(html).not.toMatch(/<style/i);
    expect(html).not.toMatch(/stylesheet/i);
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html).toContain("<p>第一行</p>");
    expect(html).toContain("<em>重点</em>");
  });

  it("清除 script / 事件属性 / javascript: URL，并丢弃工作区外的图片", () => {
    const result = normalize({
      contentHtml:
        '<p onclick="alert(1)">安全</p><script>alert(2)</script>' +
        '<a href="javascript:alert(3)" onmouseover="x">链接</a>' +
        '<img src="https://evil.example/x.png" onerror="alert(4)">',
    });
    const html = result.normalizedHorizontalHtml;
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onclick|onmouseover|onerror/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).toContain("安全");
    expect(html).toContain("链接");
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it("classic_book 保留指向本篇媒体路由的插图", () => {
    const result = normalize({
      contentHtml:
        '<figure><img src="/api/media/works/demo-work/pic.png" alt="插图">' +
        "<figcaption>图注</figcaption></figure>",
    });
    const html = result.normalizedHorizontalHtml;
    expect(html).toContain("<img");
    expect(html).toContain('src="/api/media/works/demo-work/pic.png"');
    expect(html).toContain('alt="插图"');
    expect(html).toContain("<figcaption>图注</figcaption>");
  });
});

describe("normalizeAnthologyWork — quiet_poetry 横排诗行", () => {
  it("每个段落归一为带横排标记的独立诗行，残留竖排类名被清除", () => {
    const result = normalize({
      layoutPreset: "quiet_poetry",
      contentHtml: '<p class="vertical-rl">孤帆远影碧空尽</p><p>唯见长江天际流</p>',
    });
    const lines = result.normalizedHorizontalHtml.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(`${POEM_LINE_PREFIX}孤帆远影碧空尽</p>`);
    expect(lines[1]).toBe(`${POEM_LINE_PREFIX}唯见长江天际流</p>`);
    expect(result.normalizedHorizontalHtml).not.toMatch(/vertical|tategaki|upright/i);
  });

  it("<br> 连打拆成多行且不产生空行", () => {
    const result = normalize({
      layoutPreset: "quiet_poetry",
      contentHtml: "<p>甲<br><br>乙<br>丙</p>",
    });
    expect(result.normalizedHorizontalHtml).toBe(
      [`${POEM_LINE_PREFIX}甲</p>`, `${POEM_LINE_PREFIX}乙</p>`, `${POEM_LINE_PREFIX}丙</p>`].join(
        "\n",
      ),
    );
  });

  it("超长诗行按 120 码点确定性切分", () => {
    const result = normalize({
      layoutPreset: "quiet_poetry",
      contentHtml: `<p>${"诗".repeat(300)}</p>`,
    });
    const lines = result.normalizedHorizontalHtml.split("\n");
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line.startsWith(POEM_LINE_PREFIX)).toBe(true);
      expect(Array.from(textOf(line)).length).toBeLessThanOrEqual(ANTHOLOGY_POEM_LINE_MAX_CHARS);
    }
    expect(lines.map(textOf).join("")).toHaveLength(300);
  });

  it("跨 <br> 的行内标签在行尾闭合、下一行重新打开", () => {
    const result = normalize({
      layoutPreset: "quiet_poetry",
      contentHtml: "<p><em>甲<br>乙</em></p>",
    });
    const lines = result.normalizedHorizontalHtml.split("\n");
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toContain("<em>");
      expect(line).toContain("</em>");
    }
    expect(textOf(first(lines))).toBe("甲");
    expect(textOf(lines[1] ?? "")).toBe("乙");
  });

  it("非诗笺版式收敛为经典书页流（stage_script / pdf_spread / parallel_columns）", () => {
    for (const layoutPreset of ["stage_script", "pdf_spread", "parallel_columns"]) {
      expect(anthologyFlowForLayout(layoutPreset)).toBe("classic_book");
      const result = normalize({
        layoutPreset,
        contentHtml: "<p>第一幕</p><p>第二幕</p>",
      });
      expect(result.normalizedHorizontalHtml).toContain("<p>第一幕</p>");
      expect(result.normalizedHorizontalHtml).not.toContain("anthology-poem-line");
    }
  });

  it("long_gallery 为纯文字合订本：丢弃插图与图注外壳、保留图注文字", () => {
    const result = normalize({
      layoutPreset: "long_gallery",
      contentHtml:
        '<figure><img src="/api/media/works/demo-work/pic.png" alt="插图">' +
        "<figcaption>图注</figcaption></figure><p>正文</p>",
    });
    const html = result.normalizedHorizontalHtml;
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/<figure|<figcaption/i);
    expect(html).toContain("图注");
    expect(html).toContain("<p>正文</p>");
  });
});

describe("normalizeAnthologyWork — 署名 / 元数据", () => {
  it("未揭面（含阶段码）只输出佚名，绝不放行传入真名", () => {
    expect(normalize({ bylineRevealed: false, bylineText: "真名甲" }).bylineText).toBe(
      ANTHOLOGY_ANONYMOUS_BYLINE,
    );
    expect(normalize({ bylineRevealed: false, bylineText: "阶段码甲" }).bylineText).toBe(
      ANTHOLOGY_ANONYMOUS_BYLINE,
    );
  });

  it("已揭面署名裁剪空白；空署名回落佚名", () => {
    expect(normalize({ bylineText: "  笔名甲  " }).bylineText).toBe("笔名甲");
    expect(normalize({ bylineText: "   " }).bylineText).toBe(ANTHOLOGY_ANONYMOUS_BYLINE);
  });

  it("标题裁剪；发布年月取 UTC，缺失或非法为 null", () => {
    expect(normalize({ title: "  题名甲  " }).title).toBe("题名甲");
    expect(normalize().publishedYearMonth).toBe("2026-12");
    expect(normalize({ initialPublishedAt: null }).publishedYearMonth).toBeNull();
    expect(normalize({ initialPublishedAt: "not-a-date" }).publishedYearMonth).toBeNull();
  });

  it("wordCount 归一为非负整数", () => {
    expect(normalize({ wordCount: -5 }).wordCount).toBe(0);
    expect(normalize({ wordCount: 12.9 }).wordCount).toBe(12);
    expect(normalize({ wordCount: Number.NaN }).wordCount).toBe(0);
  });

  it("非 published 输入直接抛 not_published（纵深防御）", () => {
    for (const visibility of ["draft", "pending_review", "submitted_sealed", "members_only"]) {
      let caught: unknown;
      try {
        normalize({ visibility });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AnthologyNormalizationError);
      expect((caught as AnthologyNormalizationError).code).toBe("not_published");
    }
  });

  it("estimateA5Pages：ceil(总字数/1200) + 2/篇，最少 4 页", () => {
    expect(estimateA5Pages([])).toBe(4);
    expect(estimateA5Pages([{ wordCount: 64 }])).toBe(4);
    expect(estimateA5Pages([{ wordCount: 2400 }])).toBe(4);
    expect(estimateA5Pages([{ wordCount: 2400 }, { wordCount: 0 }])).toBe(6);
    expect(estimateA5Pages([{ wordCount: 1000 }, { wordCount: 800 }])).toBe(6);
  });
});

let client: LibsqlClient;

beforeEach(async () => {
  const handle: DatabaseHandle = await createP2Database();
  client = handle.client;
});

function bylineOf(bundle: AnthologyBundleDto, slug: string): string {
  const work = bundle.works.find((entry) => entry.slug === slug);
  if (work === undefined) throw new Error(`missing work ${slug}`);
  return work.bylineText;
}

describe("loadAnthologyBundle — 复核 / 去重 / 上限", () => {
  it("只收录 published，其余按请求顺序进入 skippedSlugs", async () => {
    await seedWork(client, { slug: "pub-b", title: "乙" });
    await seedWork(client, { slug: "pub-a", title: "甲" });
    await seedWork(client, { slug: "draft-a", visibility: "draft" });
    await seedWork(client, { slug: "members-x", visibility: "members_only" });
    await seedWork(client, { slug: "sealed-x", visibility: "submitted_sealed" });

    const bundle = await loadAnthologyBundle(client, [
      "pub-b",
      "draft-a",
      "pub-a",
      "members-x",
      "missing",
      "sealed-x",
    ]);
    expect(bundle.works.map((work) => work.slug)).toEqual(["pub-b", "pub-a"]);
    expect(bundle.skippedSlugs).toEqual(["draft-a", "members-x", "missing", "sealed-x"]);
  });

  it("重复 slug 只保留首次出现，标签空白被裁剪", async () => {
    await seedWork(client, { slug: "dup-a" });
    await seedWork(client, { slug: "dup-b" });
    const bundle = await loadAnthologyBundle(client, [" dup-a ", "dup-a", "", "dup-b", "dup-a"]);
    expect(bundle.works.map((work) => work.slug)).toEqual(["dup-a", "dup-b"]);
    expect(bundle.skippedSlugs).toEqual([]);
    expect(normalizeAnthologySlugs([" a ", "", "a", 42 as unknown as string])).toEqual(["a"]);
  });

  it("超过 50 篇时截断并记录溢出 slug", async () => {
    const slugs = Array.from(
      { length: ANTHOLOGY_MAX_WORKS + 2 },
      (_, index) => `cap-${String(index + 1).padStart(2, "0")}`,
    );
    for (const slug of slugs) {
      await seedWork(client, { slug, wordCount: 1 });
    }
    const bundle = await loadAnthologyBundle(client, slugs);
    expect(bundle.works).toHaveLength(ANTHOLOGY_MAX_WORKS);
    expect(first(bundle.works).slug).toBe("cap-01");
    expect(bundle.works[ANTHOLOGY_MAX_WORKS - 1]?.slug).toBe("cap-50");
    expect(bundle.skippedSlugs).toEqual(["cap-51", "cap-52"]);
    expect(bundle.estimatedA5Pages).toBe(
      Math.ceil(ANTHOLOGY_MAX_WORKS / 1200) + ANTHOLOGY_MAX_WORKS * 2,
    );
  });

  it("空列表返回空合订本与最小页数", async () => {
    await expect(loadAnthologyBundle(client, [])).resolves.toEqual({
      works: [],
      skippedSlugs: [],
      estimatedA5Pages: 4,
    });
  });
});

describe("loadAnthologyBundle — 署名与侧记", () => {
  it("已揭面署名读 display_name；多人按 sort_order 以「、」连接", async () => {
    const owner = await seedUser(client);
    const single = await seedWork(client, { slug: "sign-single" });
    const singleAuthor = await seedAuthor(client, {
      displayName: "公开甲",
      claimedByUserId: owner,
    });
    await seedWorkAuthor(client, { workId: single, authorId: singleAuthor, isRevealed: 1 });

    const team = await seedWork(client, { slug: "sign-team" });
    const firstAuthor = await seedAuthor(client, { displayName: "甲笔名", claimedByUserId: owner });
    const secondAuthor = await seedAuthor(client, {
      displayName: "乙笔名",
      claimedByUserId: owner,
    });
    await seedWorkAuthor(client, {
      workId: team,
      authorId: secondAuthor,
      sortOrder: 1,
      isRevealed: 1,
    });
    await seedWorkAuthor(client, {
      workId: team,
      authorId: firstAuthor,
      sortOrder: 0,
      isRevealed: 1,
    });

    const bundle = await loadAnthologyBundle(client, ["sign-single", "sign-team"]);
    expect(bylineOf(bundle, "sign-single")).toBe("公开甲");
    expect(bylineOf(bundle, "sign-team")).toBe("甲笔名、乙笔名");
  });

  it("未认领与无 credit 的署名留空，合订本不出现账号名", async () => {
    const hidden = await seedWork(client, { slug: "sign-hidden" });
    const hiddenAuthor = await seedAuthor(client, { displayName: "马甲真名" });
    await seedWorkAuthor(client, {
      workId: hidden,
      authorId: hiddenAuthor,
      stageAliasCode: "隔离马甲01",
      isRevealed: 0,
    });
    await seedWork(client, { slug: "sign-nocredit" });

    const userId = await seedUser(client, { username: "leak-user" });
    const linked = await seedWork(client, { slug: "sign-linked" });
    const linkedAuthor = await seedAuthor(client, {
      displayName: "公开笔名",
      claimedByUserId: userId,
    });
    await seedWorkAuthor(client, { workId: linked, authorId: linkedAuthor, isRevealed: 1 });

    const bundle = await loadAnthologyBundle(client, [
      "sign-hidden",
      "sign-nocredit",
      "sign-linked",
    ]);
    expect(bylineOf(bundle, "sign-hidden")).toBe("");
    expect(bylineOf(bundle, "sign-nocredit")).toBe("");
    expect(bylineOf(bundle, "sign-linked")).toBe("公开笔名");
    expect(JSON.stringify(bundle)).not.toContain("leak-user");
    expect(JSON.stringify(bundle)).not.toContain("马甲真名");
  });

  it("侧记只透传结构合法的条目（同 projectSidenotes 口径）", async () => {
    const workId = await seedWork(client, { slug: "note-work" });
    const valid = { id: "s1", index: 2, label: "注一", contentHtml: "<p>注解</p>" };
    await client.execute({
      sql: "UPDATE works SET sidenotes_json = ? WHERE id = ?",
      args: [
        JSON.stringify([
          valid,
          { id: "", index: 1, label: "空 id", contentHtml: "<p>x</p>" },
          { id: "s2", index: 1.5, label: "小数", contentHtml: "<p>x</p>" },
          { id: "s3", index: 0, label: 3, contentHtml: "<p>x</p>" },
        ]),
        workId,
      ],
    });
    const brokenId = await seedWork(client, { slug: "note-broken" });
    await client.execute({
      sql: "UPDATE works SET sidenotes_json = ? WHERE id = ?",
      args: ["not-json", brokenId],
    });

    const bundle = await loadAnthologyBundle(client, ["note-work", "note-broken"]);
    const noted = bundle.works.find((work) => work.slug === "note-work");
    expect(noted?.sidenotes).toEqual([valid]);
    expect(bundle.works.find((work) => work.slug === "note-broken")?.sidenotes).toEqual([]);
  });
});

describe("loadAnthologyBundle — 归一化贯通", () => {
  it("quiet_poetry 经查询层输出横排诗行，CSS/脚本不残留", async () => {
    await seedWork(client, {
      slug: "poem-work",
      layoutPreset: "quiet_poetry",
      contentHtml:
        '<style>p{color:red}</style><p class="vertical-rl" style="color:red">孤帆远影碧空尽</p>' +
        "<script>alert(1)</script>",
    });
    const bundle = await loadAnthologyBundle(client, ["poem-work"]);
    const html = first(bundle.works).normalizedHorizontalHtml;
    expect(html).toMatch(/^<p class="anthology-poem-line" data-orientation="horizontal">/);
    expect(html).toContain("孤帆远影碧空尽");
    expect(html).not.toMatch(/<style|<script|\sstyle=|vertical/i);
  });

  it("页数按 wordCount 估算", async () => {
    await seedWork(client, { slug: "page-a", wordCount: 1000 });
    await seedWork(client, { slug: "page-b", wordCount: 800 });
    const bundle = await loadAnthologyBundle(client, ["page-a", "page-b"]);
    expect(bundle.estimatedA5Pages).toBe(6);
  });
});
