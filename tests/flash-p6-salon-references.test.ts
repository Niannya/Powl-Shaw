/**
 * P6 — 讨论室自动作品引用解析（08 §3.1 / §4 R1 / §MT-P6-01）。
 *
 * 纯函数部分直接断言三种语法（`/works/[slug]` / `@slug` / `[[标题]]`）的抽取、
 * 代码块忽略、去重保序与 30 篇上限；解析部分每个用例打开一份迁移后的
 * `:memory:` 数据库，用真实 SQL 验证「可见性过滤 / 标题精确匹配与最新优先 /
 * 揭面状态 / members_only 门禁 / 首现顺序去重 / 参数化注入不破库」。
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import {
  SALON_REFERENCE_MAX,
  extractAndResolveSalonReferences,
  extractSalonReferenceMentions,
  parseSalonReferenceIds,
  resolveSalonReferences,
  serializeSalonReferenceIds,
  type ResolvedSalonReference,
  type SalonReferenceResolveOptions,
} from "../apps/web/src/server/salon/references";
import {
  countRows,
  createP2Database,
  isoAt,
  seedAuthor,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

const ALLOW_MEMBERS: SalonReferenceResolveOptions = { allowMembersOnly: true };
const GUEST: SalonReferenceResolveOptions = { allowMembersOnly: false };

let handle: DatabaseHandle;
let client: LibsqlClient;

beforeEach(async () => {
  handle = await createP2Database();
  client = handle.client;
});

interface SeedCreditInput {
  readonly name: string;
  readonly revealed?: 0 | 1;
}

interface SeedReferenceWorkInput {
  readonly id?: string;
  readonly slug: string;
  readonly title?: string;
  readonly visibility?:
    "draft" | "pending_review" | "submitted_sealed" | "published" | "members_only";
  readonly initialPublishedAt?: string | null;
  readonly credits?: readonly SeedCreditInput[];
}

async function seedReferenceWork(input: SeedReferenceWorkInput): Promise<string> {
  const workId = await seedWork(client, {
    slug: input.slug,
    title: input.title ?? input.slug,
    visibility: input.visibility ?? "published",
    ...(input.id === undefined ? {} : { id: input.id }),
    ...(input.initialPublishedAt === undefined
      ? {}
      : { initialPublishedAt: input.initialPublishedAt }),
  });
  for (const [sortOrder, credit] of (input.credits ?? []).entries()) {
    const authorId = await seedAuthor(client, { displayName: credit.name });
    await seedWorkAuthor(client, {
      workId,
      authorId,
      sortOrder,
      isRevealed: credit.revealed ?? 1,
    });
  }
  return workId;
}

function mention(slug: string): { kind: "mention"; raw: string; value: string } {
  return { kind: "mention", raw: `@${slug}`, value: slug };
}

function ref(workId: string, slug: string, title = slug): ResolvedSalonReference {
  return { workId, slug, title, visibility: "published", creditsRevealed: true };
}

describe("extractSalonReferenceMentions — 三种语法", () => {
  it("按正文出现顺序抽取 /works/slug、@slug 与 [[标题]]", () => {
    const mentions = extractSalonReferenceMentions(
      "先看 /works/first-work，再 @second-work，最后引用 [[第三篇]]。",
    );
    expect(mentions).toEqual([
      { kind: "slug", raw: "/works/first-work", value: "first-work" },
      { kind: "mention", raw: "@second-work", value: "second-work" },
      { kind: "wiki_title", raw: "[[第三篇]]", value: "第三篇" },
    ]);
  });

  it("忽略围栏代码块与行内代码中的引用", () => {
    const markdown = [
      "```md",
      "/works/fenced-work",
      "@fenced-mention",
      "[[围栏标题]]",
      "```",
      "`/works/inline-work @inline-mention [[行内标题]]`",
      "正文 /works/live-work",
    ].join("\n");
    expect(extractSalonReferenceMentions(markdown)).toEqual([
      { kind: "slug", raw: "/works/live-work", value: "live-work" },
    ]);
  });

  it("同语法重复出现只保留首次，跨语法留给 workId 去重", () => {
    const mentions = extractSalonReferenceMentions("@alpha @alpha /works/alpha [[同名]] [[同名]]");
    expect(mentions.map((item) => `${item.kind}:${item.value}`)).toEqual([
      "mention:alpha",
      "slug:alpha",
      "wiki_title:同名",
    ]);
  });

  it("抽取只受病态输入扫描上限约束，30 篇截断留给 workId 去重之后（R-F1）", () => {
    const tokens = Array.from(
      { length: SALON_REFERENCE_MAX * 4 + 5 },
      (_, index) => `@work-${index}`,
    );
    const mentions = extractSalonReferenceMentions(tokens.join(" "));
    expect(mentions).toHaveLength(SALON_REFERENCE_MAX * 4);
    expect(mentions[0]).toEqual(mention("work-0"));
    expect(mentions.at(-1)).toEqual(mention(`work-${SALON_REFERENCE_MAX * 4 - 1}`));
  });

  it("跨行行内代码整体忽略（R-F2：同长反引号回引，遮蔽跨行但不跨空行）", () => {
    expect(extractSalonReferenceMentions("前文 `引用\n/works/inline-secret` 后文")).toEqual([]);
    expect(
      extractSalonReferenceMentions("```md\n/works/fenced\n```\n正文 `跨行\n@inline-mention` 尾"),
    ).toEqual([]);
  });

  it("未闭合反引号不吞掉后文真实引用（R-F2 反例）", () => {
    const markdown = "孤立 `反引号没有闭合\n\n引用 @real-work 仍然有效\n\n另一段 ` 收尾";
    expect(extractSalonReferenceMentions(markdown)).toEqual([mention("real-work")]);
  });

  it("拒绝 ULID、大写、空 slug 与超过 160 字的标题", () => {
    const overlong = `[[${"标".repeat(161)}]]`;
    expect(extractSalonReferenceMentions(overlong)).toEqual([]);
    expect(extractSalonReferenceMentions("[[a[b]]]")).toEqual([]);
    expect(
      extractSalonReferenceMentions("@UPPER @_bad /works/ @ 与 /works/01arz3ndektsv4rrffq69g5fav"),
    ).toEqual([]);
    const maxLength = extractSalonReferenceMentions(`[[${"标".repeat(160)}]]`);
    expect(maxLength).toHaveLength(1);
    expect(maxLength[0]?.value).toHaveLength(160);
  });

  it("空正文没有任何引用", () => {
    expect(extractSalonReferenceMentions("")).toEqual([]);
    expect(extractSalonReferenceMentions("只是一段没有引用的碎念。")).toEqual([]);
  });
});

describe("resolveSalonReferences — 可见性与标题解析", () => {
  it("只保留可见作品并保持首次出现的顺序", async () => {
    const alpha = await seedReferenceWork({
      slug: "alpha",
      title: "阿尔法",
      credits: [{ name: "甲" }],
    });
    const beta = await seedReferenceWork({
      slug: "beta",
      title: "贝塔",
      credits: [{ name: "乙", revealed: 0 }],
    });
    const refs = await resolveSalonReferences(
      client,
      extractSalonReferenceMentions("@beta 与 /works/alpha 与 [[贝塔]]"),
      ALLOW_MEMBERS,
    );
    expect(refs).toEqual([
      {
        workId: beta,
        slug: "beta",
        title: "贝塔",
        visibility: "published",
        creditsRevealed: true,
      },
      {
        workId: alpha,
        slug: "alpha",
        title: "阿尔法",
        visibility: "published",
        creditsRevealed: true,
      },
    ]);
  });

  it("draft/pending_review/submitted_sealed 一律丢弃", async () => {
    const published = await seedReferenceWork({ slug: "published-work", title: "公开" });
    await seedReferenceWork({ slug: "draft-work", visibility: "draft" });
    await seedReferenceWork({ slug: "pending-work", visibility: "pending_review" });
    await seedReferenceWork({ slug: "sealed-work", visibility: "submitted_sealed" });
    const refs = await resolveSalonReferences(
      client,
      extractSalonReferenceMentions("@draft-work @pending-work @sealed-work /works/published-work"),
      ALLOW_MEMBERS,
    );
    expect(refs.map((item) => item.slug)).toEqual(["published-work"]);
    expect(refs[0]?.workId).toBe(published);
  });

  it("members_only 仅在 allowMembersOnly 时保留", async () => {
    await seedReferenceWork({ slug: "public-work" });
    await seedReferenceWork({ slug: "members-work", visibility: "members_only" });
    const mentions = extractSalonReferenceMentions("@public-work @members-work");
    expect(
      (await resolveSalonReferences(client, mentions, GUEST)).map((item) => item.slug),
    ).toEqual(["public-work"]);
    const allowed = await resolveSalonReferences(client, mentions, ALLOW_MEMBERS);
    expect(allowed.map((item) => item.slug)).toEqual(["public-work", "members-work"]);
    expect(allowed[1]?.visibility).toBe("members_only");
  });

  it("[[标题]] 精确匹配，冲突取 initial_published_at 最新一篇", async () => {
    const older = await seedReferenceWork({
      id: "work-older",
      slug: "older-work",
      title: "同名",
      initialPublishedAt: isoAt(-5_000),
    });
    const newer = await seedReferenceWork({
      id: "work-newer",
      slug: "newer-work",
      title: "同名",
      initialPublishedAt: isoAt(-1_000),
    });
    const refs = await resolveSalonReferences(
      client,
      extractSalonReferenceMentions("[[同名]] 与 [[同名·别篇]]"),
      ALLOW_MEMBERS,
    );
    expect(refs).toHaveLength(1);
    expect(refs[0]?.workId).toBe(newer);
    expect(refs[0]?.slug).toBe("newer-work");
    void older;
  });

  it("标题并列时按 id 升序取第一条，且不可见作品不参与冲突", async () => {
    const tieA = await seedReferenceWork({
      id: "work-a",
      slug: "tie-a",
      title: "并列",
      initialPublishedAt: isoAt(0),
    });
    await seedReferenceWork({
      id: "work-z",
      slug: "tie-z",
      title: "并列",
      initialPublishedAt: isoAt(0),
    });
    await seedReferenceWork({
      id: "work-0",
      slug: "hidden-newest",
      title: "并列",
      visibility: "draft",
      initialPublishedAt: isoAt(10_000),
    });
    const refs = await resolveSalonReferences(
      client,
      extractSalonReferenceMentions("[[并列]]"),
      GUEST,
    );
    expect(refs).toHaveLength(1);
    expect(refs[0]?.workId).toBe(tieA);
  });

  it("同一作品经多种语法重复引用只保留一次", async () => {
    const workId = await seedReferenceWork({ slug: "one-work", title: "一篇" });
    const refs = await resolveSalonReferences(
      client,
      extractSalonReferenceMentions("@one-work /works/one-work [[一篇]] [[一篇]]"),
      ALLOW_MEMBERS,
    );
    expect(refs).toEqual([
      {
        workId,
        slug: "one-work",
        title: "一篇",
        visibility: "published",
        creditsRevealed: true,
      },
    ]);
  });

  it("16 篇作品各以 @slug 与 /works/slug 双写时全部解析（R-F1：30 条上限不早于去重）", async () => {
    const works: { readonly workId: string; readonly slug: string }[] = [];
    for (let index = 0; index < 16; index += 1) {
      const slug = `double-write-${index}`;
      works.push({ workId: await seedReferenceWork({ slug }), slug });
    }
    const markdown = works.map((work) => `@${work.slug} /works/${work.slug}`).join(" ");
    const refs = await resolveSalonReferences(
      client,
      extractSalonReferenceMentions(markdown),
      GUEST,
    );
    expect(refs.map((item) => item.workId)).toEqual(works.map((work) => work.workId));
  });

  it("解析结果按 workId 去重后只保留首现 30 篇（R-F1 尾闸）", async () => {
    const workIds: string[] = [];
    const slugs: string[] = [];
    for (let index = 0; index < SALON_REFERENCE_MAX + 5; index += 1) {
      const slug = `over-limit-${index}`;
      slugs.push(slug);
      workIds.push(await seedReferenceWork({ slug }));
    }
    const refs = await resolveSalonReferences(
      client,
      extractSalonReferenceMentions(slugs.map((slug) => `@${slug}`).join(" ")),
      GUEST,
    );
    expect(refs).toHaveLength(SALON_REFERENCE_MAX);
    expect(refs.map((item) => item.workId)).toEqual(workIds.slice(0, SALON_REFERENCE_MAX));
    expect(refs.map((item) => item.slug)).toEqual(slugs.slice(0, SALON_REFERENCE_MAX));
  });

  it("无引用的帖子不查库即返回空数组", async () => {
    expect(await resolveSalonReferences(client, [], ALLOW_MEMBERS)).toEqual([]);
    expect(await resolveSalonReferences(client, [mention("missing-work")], GUEST)).toEqual([]);
  });

  it("恶意标题只作为参数绑定，不破坏 works 表", async () => {
    await seedReferenceWork({ slug: "safe-work" });
    const hostile = "x'); DROP TABLE works; --";
    const refs = await resolveSalonReferences(
      client,
      extractSalonReferenceMentions(`[[${hostile}]] /works/safe-work`),
      GUEST,
    );
    expect(refs.map((item) => item.slug)).toEqual(["safe-work"]);
    expect(await countRows(client, "works")).toBe(1);
  });
});

describe("引用序列化与整体解析", () => {
  it("serializeSalonReferenceIds 去重保序并截断到 30", () => {
    expect(serializeSalonReferenceIds([ref("w1", "one"), ref("w2", "two"), ref("w1", "one")])).toBe(
      JSON.stringify(["w1", "w2"]),
    );
    const many = Array.from({ length: SALON_REFERENCE_MAX + 3 }, (_, index) =>
      ref(`w-${index}`, `slug-${index}`),
    );
    const parsed = JSON.parse(serializeSalonReferenceIds(many)) as string[];
    expect(parsed).toHaveLength(SALON_REFERENCE_MAX);
    expect(parsed[0]).toBe("w-0");
    expect(parsed.at(-1)).toBe(`w-${SALON_REFERENCE_MAX - 1}`);
  });

  it("parseSalonReferenceIds 只接受非空字符串数组", () => {
    expect(parseSalonReferenceIds(null)).toEqual([]);
    expect(parseSalonReferenceIds("")).toEqual([]);
    expect(parseSalonReferenceIds("not json")).toEqual([]);
    expect(parseSalonReferenceIds('{"id":"w1"}')).toEqual([]);
    expect(parseSalonReferenceIds('["w1","","w2",3,null,"w1"]')).toEqual(["w1", "w2"]);
    expect(parseSalonReferenceIds(serializeSalonReferenceIds([ref("w9", "nine")]))).toEqual(["w9"]);
  });

  it("extractAndResolveSalonReferences 串起抽取 → 解析 → 去重", async () => {
    const workId = await seedReferenceWork({ slug: "live-work", title: "在场" });
    await seedReferenceWork({ slug: "members-work", visibility: "members_only" });
    const markdown = [
      "```",
      "/works/members-work",
      "```",
      "`@ghost-work`",
      "@live-work 与 /works/live-work 与 [[在场]]，另见 @members-work。",
    ].join("\n");
    expect(
      (await extractAndResolveSalonReferences(client, markdown, GUEST)).map((item) => item.workId),
    ).toEqual([workId]);
    expect(
      (await extractAndResolveSalonReferences(client, markdown, ALLOW_MEMBERS)).map(
        (item) => item.slug,
      ),
    ).toEqual(["live-work", "members-work"]);
  });
});
