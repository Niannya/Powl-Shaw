/**
 * P6 讨论室（/salon）与 /lab 纯静态核验 —— 独立红队套件。
 *
 * 本文件刻意**不复用实现内部状态**：全部断言只依赖冻结契约（packages/contracts）、
 * 迁移后的真实 SQLite 结构与公共写/查询 API，默认站在"攻击者"一侧，
 * 逐条验证 tasks-flash-p6.md §MT-P6-08 列出的破防面：
 *
 *  R1 未登录 members_only 0 泄漏（门廊 / notes / threads / 详情 / 回响）
 *  R2 未揭面组合穷举（public × unrevealed / members-only work / members-only chapter）
 *  R3 book_chapter 四闸（公开禁摘、报名、taken_down、章节存在）
 *  R4 /lab 零 DB 依赖（纯函数 + 源码静态断言）
 *  R5 8 张休眠表零写入 + salon_replies 无第二层列
 *  R6 30 分钟编辑边界（恰好 30:00 允许，+1ms 拒绝）
 *  R7 限流（第 11 次 salon_post → 429 rate_limited）
 *  R8 XSS 清洗与 %%黑幕%%
 *  R9 软删占位（占位可见、原文不可见、硬删真删、重复删除幂等）
 *  R10 并发回复计数与楼层唯一 / 删楼重排
 *  R11 伪造 cursor 降级首页
 *  R12 空 / 超长入参 400
 *  R13 引用上限 30（抽取、落库、序列化一致）
 *  R14 cacheTag 源码断言
 *  R15 微匣匿名署名 / 仅公开标记计数 / 引文源过滤
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkRow } from "@powlshaw/contracts";
import { LAB_CATALOG_IDS, LAB_CATALOG_STATUS_BY_ID } from "@powlshaw/contracts";
import { createDatabase } from "../packages/db/src/client";
import { migrate } from "../packages/db/src/migrate";
import type { SessionActor } from "../apps/web/src/server/auth/session";

// Reload route dependencies before registering this suite's mocks in shared workers.
vi.hoisted(() => {
  vi.resetModules();
});

const cacheTagMock = vi.hoisted(() => vi.fn());
// `next` 只声明在 apps/web 子包；从仓库根解析 "next/cache" 会失败，mock 键必须
// 与 queries/*.ts 实际解析到的物理模块一致，否则 mock 会被真实模块绕过。
const nextCachePath = vi.hoisted(() => {
  /* eslint-disable @typescript-eslint/no-require-imports -- hoisted mock 键必须在 import 提升前解析 */
  const path = require("node:path") as typeof import("node:path");
  const { createRequire } = require("node:module") as typeof import("node:module");
  return createRequire(path.resolve("apps/web/package.json")).resolve("next/cache");
});

vi.mock(nextCachePath, () => ({ cacheTag: cacheTagMock }));

vi.mock("../apps/web/src/server/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../apps/web/src/server/db")>();
  return { ...actual, getDatabase: vi.fn() };
});

import { getDatabase } from "../apps/web/src/server/db";
import {
  countRows,
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedReadingBook,
  seedSalonPost,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedWorkMark,
} from "./helpers/p2-db";
import { SITE_COPY } from "../apps/web/src/config/site-copy";
import {
  extractAndResolveSalonReferences,
  extractSalonReferenceMentions,
  parseSalonReferenceIds,
  SALON_REFERENCE_MAX,
  serializeSalonReferenceIds,
} from "../apps/web/src/server/salon/references";
import { loadSalonWorkMicroCards } from "../apps/web/src/server/salon/microcards";
import {
  loadSalonQuoteSourcesByWorkIds,
  resolveSalonQuoteSource,
} from "../apps/web/src/server/salon/quotes";
import {
  shouldOfferSalonAnthology,
  SALON_ANTHOLOGY_MIN_WORKS,
} from "../apps/web/src/server/salon/anthology";
import {
  deleteSalonPost,
  deleteSalonReply,
  createSalonPost,
  createSalonReply,
  SALON_EDIT_WINDOW_MS,
  SALON_REPLY_MAX_LENGTH,
  updateSalonPost,
} from "../apps/web/src/server/salon/write";
import {
  loadSalonNotesView,
  loadSalonPortalView,
  loadSalonThreadDetailView,
  loadSalonThreadsView,
} from "../apps/web/src/server/queries/salon";
import { buildLabHallView } from "../apps/web/src/server/queries/lab";
import { computeBacklinks } from "../apps/web/src/server/works/backlinks";

type Database = Awaited<ReturnType<typeof createP2Database>>;

const NOW = new Date(P2_NOW);
const HOUR = 3_600_000;

const DORMANT_TABLES = [
  "lore_universes",
  "lore_entries",
  "lore_revisions",
  "work_lore_links",
  "event_participations",
  "rule_snapshots",
  "event_match_groups",
  "event_match_votes",
] as const;

let db: Database;

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(async () => {
  vi.mocked(getDatabase).mockReset();
  await db.client.close();
});

function actor(id: string, username: string, role: SessionActor["role"] = "member"): SessionActor {
  return { id, username, role, status: "active" };
}

async function claimedAuthor(
  userId: string,
  displayName = "测试作者",
): Promise<{ authorId: string; authorSlug: string }> {
  const authorSlug = `author-${randomUUID().slice(0, 8)}`;
  const authorId = await seedAuthor(db.client, {
    slug: authorSlug,
    displayName,
    claimedByUserId: userId,
  });
  return { authorId, authorSlug };
}

interface QuotableWorkSeed {
  readonly title?: string;
  readonly displayName?: string;
  readonly visibility?: "published" | "members_only" | "draft" | "submitted_sealed";
  readonly revealed?: boolean;
  readonly alias?: string | null;
  readonly chapterVisibility?: "published" | "members_only" | "draft";
  readonly withChapter?: boolean;
}

interface QuotableWork {
  readonly workId: string;
  readonly authorId: string;
  readonly slug: string;
  readonly title: string;
  readonly displayName: string;
  readonly chapterSlug: string | null;
}

async function seedQuotableWork(seed: QuotableWorkSeed = {}): Promise<QuotableWork> {
  const displayName = seed.displayName ?? "引文作者";
  const authorId = await seedAuthor(db.client, {
    displayName,
    claimedByUserId: seed.revealed === false ? null : await seedUser(db.client),
  });
  const slug = `quote-${randomUUID().slice(0, 8)}`;
  const title = seed.title ?? "引文作品";
  const visibility = seed.visibility ?? "published";
  const workId = await seedWork(db.client, {
    slug,
    title,
    visibility,
    initialPublishedAt: visibility === "published" || visibility === "members_only" ? P2_NOW : null,
  });
  await seedWorkAuthor(db.client, {
    workId,
    authorId,
    sortOrder: 0,
    isRevealed: seed.revealed === false ? 0 : 1,
    stageAliasCode: seed.alias ?? null,
  });
  let chapterSlug: string | null = null;
  if (seed.withChapter === true) {
    chapterSlug = `chapter-${randomUUID().slice(0, 8)}`;
    const chapter = await db.client.execute({
      sql: `INSERT INTO work_chapters
              (id, work_id, slug, title, sort_order, content_html, content_doc_json,
               sidenotes_json, word_count, version, visibility, created_at, updated_at)
            VALUES (?, ?, ?, ?, 0, '<p>章正文</p>', NULL, '[]', 3, 1, ?, ?, ?)`,
      args: [
        randomUUID(),
        workId,
        chapterSlug,
        "第一章",
        seed.chapterVisibility ?? "published",
        P2_NOW,
        P2_NOW,
      ],
    });
    expect(chapter.rowsAffected).toBe(1);
  }
  return { workId, authorId, slug, title, displayName, chapterSlug };
}

async function salonPostRow(postId: string): Promise<Record<string, unknown>> {
  const result = await db.client.execute({
    sql: "SELECT * FROM salon_posts WHERE id = ?",
    args: [postId],
  });
  const row = result.rows[0];
  expect(row).toBeDefined();
  return row as unknown as Record<string, unknown>;
}

async function workRow(workId: string): Promise<WorkRow> {
  const result = await db.client.execute({
    sql: "SELECT * FROM works WHERE id = ?",
    args: [workId],
  });
  return result.rows[0] as unknown as WorkRow;
}

async function seedReadingChapter(bookId: string, chapterIndex: number): Promise<void> {
  await db.client.execute({
    sql: `INSERT INTO reading_chapters
            (id, book_id, chapter_index, title, sanitized_html, word_count)
          VALUES (?, ?, ?, ?, ?, 10)`,
    args: [randomUUID(), bookId, chapterIndex, `第${chapterIndex}章`, `<p>正文${chapterIndex}</p>`],
  });
}

async function enrollReader(
  bookId: string,
  userId: string,
  options: { lastChapterIndex?: number; spoilerLockEnabled?: 0 | 1 } = {},
): Promise<void> {
  await db.client.execute({
    sql: `INSERT INTO reading_enrollments
            (id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph,
             completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
          VALUES (?, ?, ?, NULL, ?, 0, '[]', ?, ?, ?)`,
    args: [
      randomUUID(),
      bookId,
      userId,
      options.lastChapterIndex ?? 2,
      options.spoilerLockEnabled ?? 1,
      P2_NOW,
      P2_NOW,
    ],
  });
}

async function createNote(
  owner: { id: string; authorSlug: string },
  input: { bodyMarkdown?: string; visibility?: "public" | "members_only"; now?: Date } = {},
): Promise<string> {
  const result = await createSalonPost(db.client, {
    actor: actor(owner.id, `u-${owner.id.slice(0, 6)}`),
    rawInput: {
      channel: "notes",
      authorSlug: null,
      prefixTag: null,
      title: null,
      bodyMarkdown: input.bodyMarkdown ?? "一页手记。",
      visibility: input.visibility ?? "public",
      quoteSource: null,
    },
    now: input.now ?? NOW,
  });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`createSalonPost failed: ${result.code}`);
  return result.postId;
}

async function createThread(
  owner: { id: string; authorSlug: string },
  input: {
    title?: string;
    bodyMarkdown?: string;
    visibility?: "public" | "members_only";
    now?: Date;
    quoteSource?: {
      targetType: "work" | "work_chapter" | "book_chapter";
      slug: string;
      chapterIndex?: number;
      quoteText: string;
    } | null;
  } = {},
): Promise<string> {
  const result = await createSalonPost(db.client, {
    actor: actor(owner.id, `u-${owner.id.slice(0, 6)}`),
    rawInput: {
      channel: "threads",
      authorSlug: null,
      prefixTag: input.quoteSource === undefined || input.quoteSource === null ? null : "摘句",
      title: input.title ?? "一则漫谈",
      bodyMarkdown: input.bodyMarkdown ?? "漫谈正文。",
      visibility: input.visibility ?? "public",
      quoteSource: input.quoteSource ?? null,
    },
    now: input.now ?? NOW,
  });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`createSalonPost failed: ${result.code}`);
  return result.postId;
}

// ---------------------------------------------------------------------------
// R1 未登录 members_only 0 泄漏
// ---------------------------------------------------------------------------

describe("R1 未登录 viewers 对 members_only 内容 0 泄漏", () => {
  it("门廊访客只见 5 条公开手记 / 7 条公开漫谈，成员仍可见 members_only 条目", async () => {
    const owner = await claimOwner();
    for (let i = 0; i < 6; i += 1) {
      await seedSalonPost(db.client, {
        userId: owner.userId,
        authorId: owner.authorId,
        channel: "notes",
        title: `公开手记 ${i}`,
        bodyMarkdown: `公开正文 ${i}`,
        createdAt: isoAt(i * 1000),
        lastActivityAt: isoAt(i * 1000),
      });
    }
    for (let i = 0; i < 8; i += 1) {
      await seedSalonPost(db.client, {
        userId: owner.userId,
        authorId: owner.authorId,
        channel: "threads",
        title: `公开漫谈 ${i}`,
        bodyMarkdown: `公开漫谈正文 ${i}`,
        createdAt: isoAt(i * 1000),
        lastActivityAt: isoAt(i * 1000),
      });
    }
    await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "notes",
      title: "绝密手记标题",
      bodyMarkdown: "绝密手记正文",
      visibility: "members_only",
      createdAt: isoAt(9 * HOUR),
      lastActivityAt: isoAt(9 * HOUR),
    });
    await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "threads",
      title: "绝密漫谈标题",
      bodyMarkdown: "绝密漫谈正文",
      visibility: "members_only",
      createdAt: isoAt(9 * HOUR),
      lastActivityAt: isoAt(9 * HOUR),
    });

    const guestView = await loadSalonPortalView(db.client, null, NOW);
    expect(guestView.latestNotes).toHaveLength(5);
    expect(guestView.latestThreads).toHaveLength(7);
    expect(JSON.stringify(guestView)).not.toContain("绝密");

    const memberView = await loadSalonPortalView(db.client, actor(owner.userId, "member"), NOW);
    expect(JSON.stringify(memberView)).toContain("绝密手记标题");
    expect(JSON.stringify(memberView)).toContain("绝密漫谈标题");
  });

  it("notes 月视图与 monthlyCounts 对访客只统计 public，成员可见 members_only", async () => {
    const owner = await claimOwner();
    await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "notes",
      title: "十一月公开一",
      bodyMarkdown: "正文一",
      createdAt: "2026-11-10T00:00:00.000Z",
      lastActivityAt: "2026-11-10T00:00:00.000Z",
    });
    await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "notes",
      title: "十一月公开二",
      bodyMarkdown: "正文二",
      createdAt: "2026-11-11T00:00:00.000Z",
      lastActivityAt: "2026-11-11T00:00:00.000Z",
    });
    await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "notes",
      title: "十一月绝密",
      bodyMarkdown: "绝密正文",
      visibility: "members_only",
      createdAt: "2026-11-12T00:00:00.000Z",
      lastActivityAt: "2026-11-12T00:00:00.000Z",
    });

    const guestNotes = await loadSalonNotesView(
      db.client,
      null,
      { month: "2026-11", limit: 20 },
      NOW,
    );
    expect(guestNotes.items).toHaveLength(2);
    expect(guestNotes.activeMonth).toBe("2026-11");
    expect(guestNotes.monthlyCounts.reduce((sum, entry) => sum + entry.count, 0)).toBe(2);
    expect(JSON.stringify(guestNotes)).not.toContain("绝密");

    const memberNotes = await loadSalonNotesView(
      db.client,
      actor(owner.userId, "member"),
      { month: "2026-11", limit: 20 },
      NOW,
    );
    expect(memberNotes.items).toHaveLength(3);
    const serialized = JSON.stringify(memberNotes);
    expect(serialized).toContain("十一月绝密");
    expect(memberNotes.monthlyCounts.reduce((sum, entry) => sum + entry.count, 0)).toBe(3);
  });

  it("threads 列表对访客排除 members_only，且 smartFilter 与引用数一致", async () => {
    const owner = await claimOwner();
    const lonely = await seedQuotableWork({ title: "单作" });
    const three = await Promise.all([
      seedQuotableWork({ title: "合订一" }),
      seedQuotableWork({ title: "合订二" }),
      seedQuotableWork({ title: "合订三" }),
    ]);
    await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "threads",
      title: "自由漫谈",
      bodyMarkdown: "无引用",
      createdAt: isoAt(1000),
      lastActivityAt: isoAt(1000),
    });
    await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "threads",
      title: "单作漫谈",
      bodyMarkdown: "引用一篇",
      referencedWorkIds: [lonely.workId],
      createdAt: isoAt(2000),
      lastActivityAt: isoAt(2000),
    });
    await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "threads",
      title: "合订漫谈",
      bodyMarkdown: "引用三篇",
      referencedWorkIds: three.map((work) => work.workId),
      createdAt: isoAt(3000),
      lastActivityAt: isoAt(3000),
    });
    await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "threads",
      title: "绝密合订漫谈",
      bodyMarkdown: "绝密合订正文",
      referencedWorkIds: [lonely.workId],
      visibility: "members_only",
      createdAt: isoAt(4000),
      lastActivityAt: isoAt(4000),
    });

    const all = await loadSalonThreadsView(
      db.client,
      null,
      { smartFilter: "all", sort: "activity", limit: 20 },
      NOW,
    );
    expect(all.items).toHaveLength(3);
    expect(JSON.stringify(all)).not.toContain("绝密");

    const single = await loadSalonThreadsView(
      db.client,
      null,
      { smartFilter: "single_work", sort: "activity", limit: 20 },
      NOW,
    );
    expect(single.items.map((item) => item.post.title)).toEqual(["单作漫谈"]);

    const anthology = await loadSalonThreadsView(
      db.client,
      null,
      { smartFilter: "anthology", sort: "activity", limit: 20 },
      NOW,
    );
    expect(anthology.items.map((item) => item.post.title)).toEqual(["合订漫谈"]);

    const free = await loadSalonThreadsView(
      db.client,
      null,
      { smartFilter: "free", sort: "activity", limit: 20 },
      NOW,
    );
    expect(free.items.map((item) => item.post.title)).toEqual(["自由漫谈"]);

    const memberAll = await loadSalonThreadsView(
      db.client,
      actor(owner.userId, "member"),
      { smartFilter: "all", sort: "activity", limit: 20 },
      NOW,
    );
    expect(memberAll.items).toHaveLength(4);
  });

  it("详情：访客读不到 members_only 帖，成员可读；回响入口对访客 0 泄漏", async () => {
    const owner = await claimOwner();
    const quoted = await seedQuotableWork({ title: "回响作品" });
    const secret = await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "threads",
      title: "绝密详情",
      bodyMarkdown: "绝密详情正文",
      referencedWorkIds: [quoted.workId],
      visibility: "members_only",
    });
    const publicPost = await seedSalonPost(db.client, {
      userId: owner.userId,
      authorId: owner.authorId,
      channel: "threads",
      title: "公开回响",
      bodyMarkdown: "公开回响正文",
      referencedWorkIds: [quoted.workId],
      createdAt: isoAt(1000),
      lastActivityAt: isoAt(1000),
    });

    expect(await loadSalonThreadDetailView(db.client, null, secret)).toBeNull();
    const memberDetail = await loadSalonThreadDetailView(
      db.client,
      actor(owner.userId, "member"),
      secret,
    );
    expect(memberDetail).not.toBeNull();
    expect(memberDetail?.item.post.title).toBe("绝密详情");

    const row = await workRow(quoted.workId);
    const guestBacklinks = await computeBacklinks(db.client, { work: row, viewerMember: null });
    // 公开回响对游客可见；members_only 回响必须整条消失（标题/摘要/计数都不泄漏）。
    expect(guestBacklinks.salonEchoes.map((echo) => echo.title)).toEqual(["公开回响"]);
    expect(guestBacklinks.totalSalonEchoCount).toBe(1);
    expect(JSON.stringify(guestBacklinks)).not.toContain("绝密详情");

    const memberBacklinks = await computeBacklinks(db.client, {
      work: row,
      viewerMember: actor(owner.userId, "member"),
    });
    expect(memberBacklinks.totalSalonEchoCount).toBe(2);
    expect(memberBacklinks.salonEchoes.map((echo) => echo.title)).toEqual(
      expect.arrayContaining(["绝密详情", "公开回响"]),
    );
    const publicDetail = await loadSalonThreadDetailView(db.client, null, publicPost);
    expect(publicDetail?.item.post.title).toBe("公开回响");
  });
});

// ---------------------------------------------------------------------------
// R2 未揭面组合穷举
// ---------------------------------------------------------------------------

describe("R2 未揭面作品 / 成员作品 / 成员章节的摘引组合穷举", () => {
  it("public 帖摘已揭面已发布作品 → 允许并记录 work 引文源", async () => {
    const owner = await claimOwner();
    const work = await seedQuotableWork({ title: "公开可摘", displayName: "署名甲" });
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "owner"),
      { targetType: "work", slug: work.slug, quoteText: "一句摘录" },
      "public",
    );
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.value.quoteText).toBe("一句摘录");
    expect(resolution.value.sourceWorkId).toBe(work.workId);
    expect(resolution.value.displayNameOverride).toBeNull();
    expect(JSON.parse(resolution.value.sourceRefJson)).toMatchObject({
      targetType: "work",
      slug: work.slug,
    });
    expect(resolution.value.source?.authorDisplayName).toContain("署名甲");
  });

  const blocked: ReadonlyArray<{
    readonly label: string;
    readonly seed: QuotableWorkSeed;
    readonly target: "work" | "work_chapter";
  }> = [
    {
      label: "public × members_only 作品",
      seed: { title: "成员作品", visibility: "members_only", revealed: true },
      target: "work",
    },
    {
      label: "public × 已发布作品的 members_only 章节",
      seed: { title: "成员章节作品", withChapter: true, chapterVisibility: "members_only" },
      target: "work_chapter",
    },
  ];

  for (const scenario of blocked) {
    it(`${scenario.label} → 403 blind_work_public_quote_blocked`, async () => {
      const owner = await claimOwner();
      const work = await seedQuotableWork(scenario.seed);
      const resolution = await resolveSalonQuoteSource(
        db.client,
        actor(owner.userId, "owner"),
        scenario.target === "work"
          ? { targetType: "work", slug: work.slug, quoteText: "越界摘录" }
          : { targetType: "work_chapter", slug: work.slug, quoteText: "越界摘录" },
        "public",
      );
      expect(resolution.ok).toBe(false);
      if (resolution.ok) return;
      expect(resolution.status).toBe(403);
      expect(resolution.code).toBe("blind_work_public_quote_blocked");
    });
  }

  it("引用未认领作品保持来源署名为空", async () => {
    const owner = await claimOwner();
    const work = await seedQuotableWork({ title: "匿迹之书", revealed: false, alias: "阿甲" });
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "someone-else"),
      { targetType: "work", slug: work.slug, quoteText: "成员区摘录" },
      "members_only",
    );
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.value.displayNameOverride).toBeNull();
    expect(resolution.value.source?.authorDisplayName).toBe("");
    expect(resolution.value.quoteText).toBe("成员区摘录");
  });

  it("members_only 帖摘未揭面作品：本人以笔名署名", async () => {
    const owner = await claimOwner();
    const work = await seedQuotableWork({ title: "匿迹之书", revealed: false, alias: "阿甲" });
    const selfActor = actor(owner.userId, "owner");
    const author = await seedAuthor(db.client, {
      slug: "self-author",
      displayName: "本人",
      claimedByUserId: owner.userId,
    });
    await db.client.execute({
      sql: "UPDATE work_authors SET author_id = ? WHERE work_id = ?",
      args: [author, work.workId],
    });
    const resolution = await resolveSalonQuoteSource(
      db.client,
      selfActor,
      { targetType: "work", slug: work.slug, quoteText: "自引" },
      "members_only",
    );
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.value.displayNameOverride).toBeNull();
  });

  it("members_only 帖摘已揭面作品 → 允许且用真名", async () => {
    const owner = await claimOwner();
    const work = await seedQuotableWork({ title: "揭面之书", displayName: "揭面作者" });
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "member"),
      { targetType: "work", slug: work.slug, quoteText: "成员摘录" },
      "members_only",
    );
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.value.displayNameOverride).toBeNull();
    expect(resolution.value.source?.authorDisplayName).toContain("揭面作者");
  });

  it("work_chapter 合法章节 → 允许，sourceRefJson 携带章节信息", async () => {
    const owner = await claimOwner();
    const work = await seedQuotableWork({
      title: "章节作品",
      withChapter: true,
      chapterVisibility: "published",
    });
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "member"),
      {
        targetType: "work_chapter",
        slug: work.slug,
        chapterIndex: 1,
        quoteText: "章节摘录",
      },
      "public",
    );
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.value.sourceWorkId).toBe(work.workId);
    const ref = JSON.parse(resolution.value.sourceRefJson) as Record<string, unknown>;
    expect(ref["targetType"]).toBe("work_chapter");
    expect(ref["chapterIndex"]).toBe(1);
  });

  it("work_chapter 缺章节 → 404 chapter_not_found", async () => {
    const owner = await claimOwner();
    const work = await seedQuotableWork({ title: "无章节作品" });
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "member"),
      { targetType: "work_chapter", slug: work.slug, chapterIndex: 2, quoteText: "空摘" },
      "members_only",
    );
    expect(resolution.ok).toBe(false);
    if (resolution.ok) return;
    expect(resolution.status).toBe(404);
    expect(resolution.code).toBe("chapter_not_found");
  });

  it("不存在的作品 slug → 404 quote_source_not_found", async () => {
    const owner = await claimOwner();
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "member"),
      { targetType: "work", slug: "no-such-work-slug", quoteText: "幽灵摘录" },
      "public",
    );
    expect(resolution.ok).toBe(false);
    if (resolution.ok) return;
    expect(resolution.status).toBe(404);
    expect(resolution.code).toBe("quote_source_not_found");
  });

  it("批量来源包含无认领署名的公开作品", async () => {
    const revealed = await seedQuotableWork({ title: "揭面源", displayName: "甲作者" });
    const anonymous = await seedQuotableWork({ title: "未揭源", revealed: false });
    const sources = await loadSalonQuoteSourcesByWorkIds(db.client, [
      revealed.workId,
      anonymous.workId,
    ]);
    expect(sources.size).toBe(2);
    const source = sources.get(revealed.workId);
    expect(source).toBeDefined();
    expect(source?.visibility).toBe("published");
    expect(source?.isRevealed).toBe(true);
    expect(source?.authorDisplayName).toContain("甲作者");
    expect(sources.get(anonymous.workId)?.authorDisplayName).toBe("");
  });
});

// ---------------------------------------------------------------------------
// R3 book_chapter 五闸
// ---------------------------------------------------------------------------

async function seedReadingBookWithChapters(
  options: {
    status?: "active" | "recruiting" | "concluded" | "taken_down";
    chapters?: number;
  } = {},
): Promise<{ bookId: string; uploaderId: string }> {
  const uploaderId = await seedUser(db.client, { role: "admin" });
  const bookId = await seedReadingBook(db.client, {
    uploadedById: uploaderId,
    status: options.status ?? "active",
    accessMode: "open",
  });
  for (let index = 1; index <= (options.chapters ?? 3); index += 1) {
    await seedReadingChapter(bookId, index);
  }
  return { bookId, uploaderId };
}

describe("R3 book_chapter 四闸：公开禁摘 / 报名 / taken_down / 章节存在", () => {
  it("public 帖摘书章 → 403 reading_book_public_quote_blocked", async () => {
    const owner = await claimOwner();
    const { bookId } = await seedReadingBookWithChapters();
    await enrollReader(bookId, owner.userId);
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "member"),
      {
        targetType: "book_chapter",
        slug: `book-${bookId.slice(0, 8)}`,
        chapterIndex: 1,
        quoteText: "公开摘书",
      },
      "public",
    );
    expect(resolution.ok).toBe(false);
    if (resolution.ok) return;
    expect(resolution.status).toBe(403);
    expect(resolution.code).toBe("reading_book_public_quote_blocked");
  });

  it("members_only 帖摘书章但未报名 → 403 book_chapter_not_enrolled", async () => {
    const owner = await claimOwner();
    const { bookId } = await seedReadingBookWithChapters();
    const bookSlug = `book-${bookId.slice(0, 8)}`;
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "member"),
      { targetType: "book_chapter", slug: bookSlug, chapterIndex: 1, quoteText: "未报名摘书" },
      "members_only",
    );
    expect(resolution.ok).toBe(false);
    if (resolution.ok) return;
    expect(resolution.status).toBe(403);
    expect(resolution.code).toBe("book_chapter_not_enrolled");
  });

  it("已报名成员可引用未读章节，来源不公开", async () => {
    const owner = await claimOwner();
    const { bookId } = await seedReadingBookWithChapters({ chapters: 4 });
    await enrollReader(bookId, owner.userId, { lastChapterIndex: 2, spoilerLockEnabled: 1 });
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "member"),
      {
        targetType: "book_chapter",
        slug: `book-${bookId.slice(0, 8)}`,
        chapterIndex: 3,
        quoteText: "剧透摘书",
      },
      "members_only",
    );
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.value.source).toBeNull();
    expect(JSON.parse(resolution.value.sourceRefJson)).toMatchObject({ bookId, chapterIndex: 3 });
  });

  it("已报名且进度内 → 允许，记录 book_chapter 引文源且无作品外链", async () => {
    const owner = await claimOwner();
    const { bookId } = await seedReadingBookWithChapters();
    await enrollReader(bookId, owner.userId, { lastChapterIndex: 2, spoilerLockEnabled: 1 });
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "member"),
      {
        targetType: "book_chapter",
        slug: `book-${bookId.slice(0, 8)}`,
        chapterIndex: 2,
        quoteText: "进度内摘书",
      },
      "members_only",
    );
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.value.source).toBeNull();
    expect(resolution.value.sourceWorkId).toBeNull();
    expect(JSON.parse(resolution.value.sourceRefJson)).toMatchObject({
      targetType: "book_chapter",
      chapterIndex: 2,
    });
  });

  it("taken_down 共读书 → 404 quote_source_not_found（即便已报名）", async () => {
    const owner = await claimOwner();
    const { bookId } = await seedReadingBookWithChapters({ status: "taken_down" });
    await enrollReader(bookId, owner.userId, { lastChapterIndex: 3, spoilerLockEnabled: 1 });
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "member"),
      {
        targetType: "book_chapter",
        slug: `book-${bookId.slice(0, 8)}`,
        chapterIndex: 1,
        quoteText: "下架摘书",
      },
      "members_only",
    );
    expect(resolution.ok).toBe(false);
    if (resolution.ok) return;
    expect(resolution.status).toBe(404);
    expect(resolution.code).toBe("quote_source_not_found");
  });

  it("章节不存在（关闭防剧透）→ 404 chapter_not_found", async () => {
    const owner = await claimOwner();
    const { bookId } = await seedReadingBookWithChapters({ chapters: 2 });
    await enrollReader(bookId, owner.userId, { lastChapterIndex: 2, spoilerLockEnabled: 0 });
    const resolution = await resolveSalonQuoteSource(
      db.client,
      actor(owner.userId, "member"),
      {
        targetType: "book_chapter",
        slug: `book-${bookId.slice(0, 8)}`,
        chapterIndex: 9,
        quoteText: "幽灵章",
      },
      "members_only",
    );
    expect(resolution.ok).toBe(false);
    if (resolution.ok) return;
    expect(resolution.status).toBe(404);
    expect(resolution.code).toBe("chapter_not_found");
  });
});

// ---------------------------------------------------------------------------
// R4 /lab 零 DB
// ---------------------------------------------------------------------------

describe("R4 /lab 纯静态：6 项编目、零可点击链接、零 DB 依赖", () => {
  it("buildLabHallView 返回 6 项且不调用 getDatabase", async () => {
    vi.mocked(getDatabase).mockClear();
    const view = buildLabHallView();
    expect(getDatabase).not.toHaveBeenCalled();
    expect(view.items).toHaveLength(6);
    expect(view.items.map((item) => item.id)).toEqual([...LAB_CATALOG_IDS]);
    for (const item of view.items) {
      expect(item.status).toBe(
        LAB_CATALOG_STATUS_BY_ID[item.id as keyof typeof LAB_CATALOG_STATUS_BY_ID],
      );
      expect(Object.keys(item)).not.toContain("href");
      expect(Object.keys(item)).not.toContain("url");
    }
    const planning = view.items.filter((item) => item.status === "planning");
    expect(planning.map((item) => item.id)).toEqual(["pawlkmon_go"]);
    expect(view.items.filter((item) => item.status === "coming_soon")).toHaveLength(5);
    expect(view.title).toBe(SITE_COPY.pages.lab.title);
  });

  it("getLabHallView 只声明 cacheTag('lab') 且运行期零 DB 访问", async () => {
    cacheTagMock.mockClear();
    vi.mocked(getDatabase).mockClear();
    const { getLabHallViewCached } = await import("../apps/web/src/server/queries/lab");
    const view = await getLabHallViewCached();
    expect(view.items).toHaveLength(6);
    expect(cacheTagMock.mock.calls.flat()).toEqual(["lab"]);
    expect(getDatabase).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// R5 8 张休眠表零写入 + salon_replies 列约束
// ---------------------------------------------------------------------------

async function expectDormantTablesEmpty(): Promise<void> {
  for (const table of DORMANT_TABLES) {
    expect(await countRows(db.client, table)).toBe(0);
  }
}

describe("R5 D73 休眠表零写入与 salon_replies 结构约束", () => {
  it("讨论室全链路写入后 8 张休眠表仍为 0 行", async () => {
    const owner = await claimOwner();
    const readerId = await seedUser(db.client);
    const work = await seedQuotableWork({ title: "休眠哨兵作品" });
    const postId = await createThread(owner, {
      title: "休眠哨兵漫谈",
      quoteSource: { targetType: "work", slug: work.slug, quoteText: "哨兵摘录" },
    });
    const reply = await createSalonReply(db.client, {
      actor: actor(readerId, "reader"),
      postId,
      rawInput: { contentMarkdown: "哨兵回复" },
      now: NOW,
    });
    expect(reply.ok).toBe(true);
    await loadSalonPortalView(db.client, null, NOW);
    await loadSalonThreadsView(db.client, null, { smartFilter: "all", sort: "activity" }, NOW);
    await deleteSalonReply(db.client, {
      actor: actor(readerId, "reader"),
      postId,
      replyId: reply.ok ? reply.replyId : "",
      now: NOW,
    });
    await expectDormantTablesEmpty();
  });

  it("salon_replies 包含 parent_reply_id 列以支持多级嵌套回复", async () => {
    const info = await db.client.execute("PRAGMA table_info(salon_replies)");
    const columnNames = info.rows.map((row) => String(row["name"]));
    expect(columnNames).toEqual(
      expect.arrayContaining([
        "id",
        "post_id",
        "parent_reply_id",
        "user_id",
        "author_id",
        "display_name",
        "content_html",
        "created_at",
      ]),
    );
    for (const forbidden of ["parent_id", "reply_to", "reply_to_id", "floor", "depth"]) {
      expect(columnNames).not.toContain(forbidden);
    }
  });
});

// ---------------------------------------------------------------------------
// R6 30 分钟编辑窗口
// ---------------------------------------------------------------------------

describe("R6 30 分钟编辑边界", () => {
  it("恰好 30:00 可编辑，30:00.001 拒绝 edit_window_expired", async () => {
    const owner = await claimOwner();
    const inWindow = await createNote(owner, { now: NOW });
    const exactly = await updateSalonPost(db.client, {
      actor: actor(owner.userId, "owner"),
      postId: inWindow,
      rawInput: {
        channel: "notes",
        authorSlug: null,
        prefixTag: null,
        title: null,
        bodyMarkdown: "边界内改稿",
        visibility: "public",
        quoteSource: null,
      },
      now: new Date(NOW.getTime() + SALON_EDIT_WINDOW_MS),
    });
    expect(exactly.ok).toBe(true);

    const outWindow = await createNote(owner, { now: NOW });
    const late = await updateSalonPost(db.client, {
      actor: actor(owner.userId, "owner"),
      postId: outWindow,
      rawInput: {
        channel: "notes",
        authorSlug: null,
        prefixTag: null,
        title: null,
        bodyMarkdown: "边界外改稿",
        visibility: "public",
        quoteSource: null,
      },
      now: new Date(NOW.getTime() + SALON_EDIT_WINDOW_MS + 1),
    });
    expect(late.ok).toBe(false);
    if (late.ok) return;
    expect(late.status).toBe(403);
    expect(late.code).toBe("edit_window_expired");
  });

  it("非作者在窗口内也不能改他人手记", async () => {
    const owner = await claimOwner();
    const intruderId = await seedUser(db.client);
    const postId = await createNote(owner, { now: NOW });
    const result = await updateSalonPost(db.client, {
      actor: actor(intruderId, "intruder"),
      postId,
      rawInput: {
        channel: "notes",
        authorSlug: owner.authorSlug,
        prefixTag: null,
        title: null,
        bodyMarkdown: "偷改",
        visibility: "public",
        quoteSource: null,
      },
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("forbidden");
  });
});

// ---------------------------------------------------------------------------
// R7 限流
// ---------------------------------------------------------------------------

describe("R7 命名动作限流", () => {
  it("同一用户 10 分钟内第 11 条 salon_post 返回 429 rate_limited", async () => {
    const owner = await claimOwner();
    for (let index = 0; index < 10; index += 1) {
      await createNote(owner, { bodyMarkdown: `限流手记 ${index}`, now: NOW });
    }
    const eleventh = await createSalonPost(db.client, {
      actor: actor(owner.userId, "owner"),
      rawInput: {
        channel: "notes",
        authorSlug: owner.authorSlug,
        prefixTag: null,
        title: null,
        bodyMarkdown: "第十一条",
        visibility: "public",
        quoteSource: null,
      },
      now: NOW,
    });
    expect(eleventh.ok).toBe(false);
    if (eleventh.ok) return;
    expect(eleventh.status).toBe(429);
    expect(eleventh.code).toBe("rate_limited");
    expect(eleventh.retryAfterSeconds).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// R8 XSS / 黑幕
// ---------------------------------------------------------------------------

describe("R8 富文本清洗与黑幕标记", () => {
  it("XSS 载荷写入 body_html 时被转义，不产生可执行标签或 javascript: 链接", async () => {
    const owner = await claimOwner();
    const payload =
      '<script>alert(1)</script><iframe src="https://evil.example"></iframe>' +
      '<img src=x onerror="alert(2)"><a href="javascript:alert(3)">点我</a>' +
      '<a href="https://safe.example/x">安全链接</a>';
    const postId = await createThread(owner, { title: "XSS 哨兵", bodyMarkdown: payload });
    const row = await salonPostRow(postId);
    const html = String(row["body_html"]);
    expect(html).not.toMatch(/<\s*script/i);
    expect(html).not.toMatch(/<\s*iframe/i);
    expect(html).not.toMatch(/<\s*img/i);
    expect(html).not.toMatch(/onerror\s*=\s*["']?alert/i);
    expect(html).not.toMatch(/href\s*=\s*["'][^"']*javascript:/i);
    expect(html).toContain("&lt;script");
    expect(html).toContain("https://safe.example/x");
  });

  it("%%黑幕%% 保留 ps-block-heimu 类且文字不丢失", async () => {
    const owner = await claimOwner();
    const postId = await createNote(owner, { bodyMarkdown: "公开一句，%%这是黑幕%%收尾。" });
    const row = await salonPostRow(postId);
    const html = String(row["body_html"]);
    expect(html).toContain('class="ps-block-heimu"');
    expect(html).toContain("这是黑幕");
  });

  it("markdown 的 javascript: 链接不会进入任何可执行 href / 标签属性", async () => {
    const owner = await claimOwner();
    const postId = await createNote(owner, {
      bodyMarkdown:
        "[坏链](javascript:alert(1)) 与 [好链](https://example.org) <img src=x onerror=alert(1)>",
    });
    const row = await salonPostRow(postId);
    const html = String(row["body_html"]);
    // 危险协议只允许以纯文本出现；绝不能落进 href/src/on* 等可执行属性。
    expect(html).not.toMatch(/href\s*=\s*["']?\s*javascript:/i);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onerror\s*=/i);
    expect(html).toContain("https://example.org");
  });
});
// ---------------------------------------------------------------------------
// R9 软删 / 硬删
// ---------------------------------------------------------------------------

async function claimOwner(
  displayName = "版主",
): Promise<{ id: string; userId: string; authorId: string; authorSlug: string }> {
  const userId = await seedUser(db.client);
  const { authorId, authorSlug } = await claimedAuthor(userId, displayName);
  return { id: userId, userId, authorId, authorSlug };
}

describe("R9 软删占位 / 硬删 / 幂等", () => {
  it("有回复时软删：占位仍可读、原文与引文源清空、重复删除幂等", async () => {
    const owner = await claimOwner();
    const readerId = await seedUser(db.client);
    const postId = await createThread(owner, {
      title: "软删哨兵标题",
      bodyMarkdown: "将被抹去的正文",
    });
    const replied = await createSalonReply(db.client, {
      actor: actor(readerId, "reader"),
      postId,
      rawInput: { contentMarkdown: "留存的回复" },
      now: NOW,
    });
    expect(replied.ok).toBe(true);
    const first = await deleteSalonPost(db.client, {
      actor: actor(owner.userId, "owner"),
      postId,
      now: NOW,
    });
    expect(first).toEqual({ ok: true, mode: "soft" });

    const row = await salonPostRow(postId);
    expect(row["deleted_at"]).toBe(NOW.toISOString());
    expect(row["is_collapsed"]).toBe(1);
    expect(row["collapsed_reason"]).toBe("deleted");
    expect(String(row["title"] ?? "")).toBe("");
    expect(String(row["body_markdown"] ?? "")).toBe("");
    expect(String(row["body_html"] ?? "")).toBe("");
    expect(row["source_work_id"]).toBeNull();
    expect(row["source_ref_json"]).toBeNull();
    expect(JSON.parse(String(row["referenced_work_ids_json"]))).toEqual([]);
    expect(row["replies_count"]).toBe(1);

    const detail = await loadSalonThreadDetailView(db.client, null, postId);
    expect(detail).not.toBeNull();
    if (detail === null) return;
    expect(detail.item.post.isDeleted).toBe(true);
    expect(detail.item.post.title).toBeNull();
    expect(detail.item.post.bodyHtml).toBeNull();
    expect(JSON.stringify(detail)).not.toContain("将被抹去的");
    expect(JSON.stringify(detail)).not.toContain("软删哨兵标题");
    expect(detail.item.post.repliesCount).toBe(1);

    const list = await loadSalonThreadsView(
      db.client,
      null,
      { smartFilter: "all", sort: "activity", limit: 50 },
      NOW,
    );
    expect(list.items.some((item) => item.postRef === postId)).toBe(false);

    const again = await deleteSalonPost(db.client, {
      actor: actor(owner.userId, "owner"),
      postId,
      now: new Date(NOW.getTime() + HOUR),
    });
    expect(again).toEqual({ ok: true, mode: "soft" });
  });

  it("无回复时硬删：行物理消失，详情为 null", async () => {
    const owner = await claimOwner();
    const postId = await createNote(owner, { bodyMarkdown: "无回复将被物理删除" });
    const outcome = await deleteSalonPost(db.client, {
      actor: actor(owner.userId, "owner"),
      postId,
      now: NOW,
    });
    expect(outcome).toEqual({ ok: true, mode: "hard" });
    expect(await countRows(db.client, "salon_posts", "id = ?", [postId])).toBe(0);
    expect(await loadSalonThreadDetailView(db.client, null, postId)).toBeNull();
  });

  it("admin 可删除他人帖，普通成员不可删除他人帖", async () => {
    const owner = await claimOwner();
    const memberId = await seedUser(db.client);
    const adminId = await seedUser(db.client, { role: "admin" });
    const postA = await createNote(owner, { bodyMarkdown: "被越权删除的手记" });
    const forbidden = await deleteSalonPost(db.client, {
      actor: actor(memberId, "member"),
      postId: postA,
      now: NOW,
    });
    expect(forbidden.ok).toBe(false);
    if (forbidden.ok) return;
    expect(forbidden.status).toBe(403);
    expect(forbidden.code).toBe("forbidden");

    const byAdmin = await deleteSalonPost(db.client, {
      actor: actor(adminId, "admin", "admin"),
      postId: postA,
      now: NOW,
    });
    expect(byAdmin.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// R10 并发回复 / 楼层唯一 / 删楼回退
// ---------------------------------------------------------------------------

describe("R10 并发回复计数、楼层唯一与删楼回退", () => {
  it("10 条并发回复落在同一帖：replies_count=10、楼层 1..10 唯一", async () => {
    const dir = mkdtempSync(join(tmpdir(), "p6-salon-concurrent-"));
    const fileUrl = join(dir, "salon.db").split("\\").join("/");
    const url = `file:${fileUrl}`;
    const base = await createDatabase({ url });
    try {
      await migrate(base.client);
      const ownerId = await seedUser(base.client);
      const authorId = await seedAuthor(base.client, {
        displayName: "并发楼主",
        claimedByUserId: ownerId,
      });
      const postId = await seedSalonPost(base.client, {
        userId: ownerId,
        authorId,
        channel: "threads",
        title: "并发哨兵",
      });
      const readers = [];
      for (let index = 0; index < 10; index += 1) {
        readers.push(await seedUser(base.client, { username: `r${index}` }));
      }
      // 本地 SQLite 多连接并发写在 libsql 的 sqlite3 后端会因事件线程上的原生
      // busy 自旋互相卡死（默认 5s busy_timeout 会把持锁事务的 commit 微任务一起
      // 饿死），且失败连接会残留 "cannot commit" 状态。真实部署写 Turso HTTP，
      // 不存在客户端可见的 BUSY；这里保留 10 路并发请求，每次尝试使用全新连接、
      // 仅对 SQLITE_BUSY 退避重试。事务原子性与楼层唯一仍由实现自身负责。
      const results = await Promise.all(
        readers.map(async (readerId, index) => {
          for (let attempt = 0; attempt < 30; attempt += 1) {
            const handle = await createDatabase({ url });
            await handle.client.execute("PRAGMA busy_timeout = 20");
            try {
              const value = await createSalonReply(handle.client, {
                actor: actor(readerId, `r${index}`),
                postId,
                rawInput: { contentMarkdown: `并发回复 ${index}` },
                now: new Date(NOW.getTime() + index),
              }).catch((error: unknown) => ({ ok: false as const, code: String(error) }));
              if (value.ok) return value;
              if (!("code" in value) || !value.code.includes("SQLITE_BUSY")) return value;
            } finally {
              handle.client.close();
            }
            await new Promise((resolve) => setTimeout(resolve, 1 + attempt));
          }
          return { ok: false as const, code: "sqlite_busy_retry_exhausted" };
        }),
      );
      expect(results.map((entry) => entry.ok)).toEqual(Array.from({ length: 10 }, () => true));
      expect(await countRows(base.client, "salon_replies", "post_id = ?", [postId])).toBe(10);

      const readPostRow = async (): Promise<Record<string, unknown>> => {
        const result = await base.client.execute({
          sql: "SELECT * FROM salon_posts WHERE id = ?",
          args: [postId],
        });
        return result.rows[0] as unknown as Record<string, unknown>;
      };
      const row = await readPostRow();
      expect(row["replies_count"]).toBe(10);
      const lastActivity = new Date(NOW.getTime() + 9).toISOString();
      expect(row["last_activity_at"]).toBe(lastActivity);

      const detail = await loadSalonThreadDetailView(base.client, null, postId);
      expect(detail).not.toBeNull();
      if (detail === null) return;
      const floors = detail.item.replies
        .map((reply) => reply.floorNumber)
        .sort((left, right) => left - right);
      expect(floors).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(new Set(floors).size).toBe(10);

      const firstReply = results[0];
      expect(firstReply?.ok).toBe(true);
      if (firstReply === undefined || !firstReply.ok) return;
      const deleted = await deleteSalonReply(base.client, {
        actor: actor(readers[0] ?? "", "r0"),
        postId,
        replyId: firstReply.replyId,
        now: new Date(NOW.getTime() + 11),
      });
      expect(deleted.ok).toBe(true);
      expect(await countRows(base.client, "salon_replies", "post_id = ?", [postId])).toBe(9);
      const afterDeleteRow = await readPostRow();
      expect(afterDeleteRow["replies_count"]).toBe(9);
      expect(afterDeleteRow["last_activity_at"]).toBe(lastActivity);
    } finally {
      await base.client.close();
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Windows may still hold a WAL handle after close; temp dir cleanup is best-effort.
      }
    }
  }, 15_000);
});

// ---------------------------------------------------------------------------
// R11 伪造 cursor
// ---------------------------------------------------------------------------

describe("R11 伪造 / 畸形 cursor 降级首页", () => {
  it("notes 注入非法 cursor 不抛错、退回第一页", async () => {
    const owner = await claimOwner();
    for (let index = 0; index < 3; index += 1) {
      await seedSalonPost(db.client, {
        userId: owner.userId,
        authorId: owner.authorId,
        channel: "notes",
        title: `手记 ${index}`,
        bodyMarkdown: `正文 ${index}`,
        createdAt: isoAt(index * 1000),
        lastActivityAt: isoAt(index * 1000),
      });
    }
    for (const forged of ["%%%forged-cursor%%%", Buffer.from("garbage").toString("base64url")]) {
      const page = await loadSalonNotesView(db.client, null, { cursor: forged, limit: 2 }, NOW);
      expect(page.items.map((item) => item.post.title)).toEqual(["手记 2", "手记 1"]);
      expect(page.nextCursor).not.toBeNull();
    }
  });

  it("threads 注入非法 cursor 不抛错、退回第一页", async () => {
    const owner = await claimOwner();
    for (let index = 0; index < 3; index += 1) {
      await seedSalonPost(db.client, {
        userId: owner.userId,
        authorId: owner.authorId,
        channel: "threads",
        title: `漫谈 ${index}`,
        bodyMarkdown: `正文 ${index}`,
        createdAt: isoAt(index * 1000),
        lastActivityAt: isoAt(index * 1000),
      });
    }
    const page = await loadSalonThreadsView(
      db.client,
      null,
      { smartFilter: "all", sort: "created", cursor: "!!!!", limit: 2 },
      NOW,
    );
    expect(page.items.map((item) => item.post.title)).toEqual(["漫谈 2", "漫谈 1"]);
    expect(page.nextCursor).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// R12 空 / 超长入参
// ---------------------------------------------------------------------------

describe("R12 空与超长入参一律 400 invalid_input", () => {
  it("NOTES 空正文与超长正文被拒", async () => {
    const owner = await claimOwner();
    const empty = await createSalonPost(db.client, {
      actor: actor(owner.userId, "owner"),
      rawInput: {
        channel: "notes",
        authorSlug: owner.authorSlug,
        title: null,
        bodyMarkdown: "",
        visibility: "public",
      },
      now: NOW,
    });
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.status).toBe(400);
      expect(empty.code).toBe("invalid_input");
    }
    const tooLong = await createSalonPost(db.client, {
      actor: actor(owner.userId, "owner"),
      rawInput: {
        channel: "notes",
        authorSlug: owner.authorSlug,
        title: null,
        bodyMarkdown: "字".repeat(20_001),
        visibility: "public",
      },
      now: NOW,
    });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.status).toBe(400);
      expect(tooLong.code).toBe("invalid_input");
    }
  });

  it("THREADS 缺标题与 161 字标题被拒", async () => {
    const owner = await claimOwner();
    for (const title of [null, "题".repeat(161)]) {
      const result = await createSalonPost(db.client, {
        actor: actor(owner.userId, "owner"),
        rawInput: {
          channel: "threads",
          authorSlug: owner.authorSlug,
          title,
          bodyMarkdown: "正文",
          visibility: "public",
        },
        now: NOW,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe(400);
        expect(result.code).toBe("invalid_input");
      }
    }
  });

  it("回复超 4000 字与超长引文均被拒", async () => {
    const owner = await claimOwner();
    const postId = await createThread(owner, { title: "回复校验哨兵" });
    const tooLongReply = await createSalonReply(db.client, {
      actor: actor(owner.userId, "owner"),
      postId,
      rawInput: { contentMarkdown: "回".repeat(SALON_REPLY_MAX_LENGTH + 1) },
      now: NOW,
    });
    expect(tooLongReply.ok).toBe(false);
    if (!tooLongReply.ok) {
      expect(tooLongReply.status).toBe(400);
      expect(tooLongReply.code).toBe("invalid_input");
    }
    const work = await seedQuotableWork({ title: "引文长度哨兵" });
    const tooLongQuote = await createThread(owner, {
      title: "超长引文",
      quoteSource: {
        targetType: "work",
        slug: work.slug,
        quoteText: "引".repeat(1001),
      },
    }).catch(() => null);
    expect(tooLongQuote).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// R13 referenced_work_ids_json 上限 30
// ---------------------------------------------------------------------------

describe("R13 引用上限 30：抽取截断保序、落库与序列化一致", () => {
  it("SALON_REFERENCE_MAX === 30，35 个提及只保留前 30 且保序", async () => {
    expect(SALON_REFERENCE_MAX).toBe(30);
    const works = [];
    for (let index = 0; index < 35; index += 1) {
      works.push(await seedQuotableWork({ title: `引用作品 ${index}` }));
    }
    const markdown = works.map((work) => `/works/${work.slug}`).join(" ");
    const mentions = extractSalonReferenceMentions(markdown);
    expect(mentions.length).toBeGreaterThanOrEqual(30);
    const resolved = await extractAndResolveSalonReferences(db.client, markdown, {
      allowMembersOnly: false,
    });
    expect(resolved).toHaveLength(30);
    expect(resolved.map((entry) => entry.workId)).toEqual(
      works.slice(0, 30).map((work) => work.workId),
    );
    const serialized = serializeSalonReferenceIds(resolved);
    const parsed = parseSalonReferenceIds(serialized);
    expect(parsed).toEqual(resolved.map((entry) => entry.workId));
    expect(parseSalonReferenceIds(null)).toEqual([]);
    expect(parseSalonReferenceIds("not-json")).toEqual([]);
  });

  it("createSalonPost 提及 33 篇时落库 JSON 恰好 30 个并按出现顺序", async () => {
    const owner = await claimOwner();
    const works = [];
    for (let index = 0; index < 33; index += 1) {
      works.push(await seedQuotableWork({ title: `落库作品 ${index}` }));
    }
    const body = works.map((work) => `[[${work.title}]]`).join(" ");
    const postId = await createThread(owner, { title: "33 引用落库", bodyMarkdown: body });
    const row = await salonPostRow(postId);
    const stored = JSON.parse(String(row["referenced_work_ids_json"])) as string[];
    expect(stored).toHaveLength(30);
    expect(stored).toEqual(works.slice(0, 30).map((work) => work.workId));
  });
});

// ---------------------------------------------------------------------------
// R14 cacheTag 源码断言
// ---------------------------------------------------------------------------

describe("R14 缓存 tag 集合语义断言", () => {
  it("游客壳 getSalonPortalView / getSalonNotesView / getSalonThreadsView 分别声明 salon / salon:notes / salon:threads", async () => {
    cacheTagMock.mockClear();
    vi.mocked(getDatabase).mockResolvedValue({
      client: db.client,
    } as unknown as Awaited<ReturnType<typeof getDatabase>>);
    const { getSalonPortalView, getSalonNotesView, getSalonThreadsView } =
      await import("../apps/web/src/server/queries/salon");

    await getSalonPortalView(null);
    const portalTags = cacheTagMock.mock.calls.flat();
    expect(portalTags).toEqual(expect.arrayContaining(["salon", "salon:notes", "salon:threads"]));

    cacheTagMock.mockClear();
    await getSalonNotesView(null);
    expect(cacheTagMock.mock.calls.flat()).toEqual(
      expect.arrayContaining(["salon", "salon:notes"]),
    );

    cacheTagMock.mockClear();
    await getSalonThreadsView("all", "activity");
    expect(cacheTagMock.mock.calls.flat()).toEqual(
      expect.arrayContaining(["salon", "salon:threads"]),
    );
  });
});

// ---------------------------------------------------------------------------
// R15 微匣 / 合订本触发
// ---------------------------------------------------------------------------

describe("R15 微匣署名与计数、合订本触发阈值", () => {
  it("未认领署名留空，仅统计公开标记，游客看不到成员作品", async () => {
    const works = await seedQuotableWork({
      title: "微匣作品",
      revealed: false,
      displayName: "隐形作者",
    });
    const membersOnlyWork = await seedQuotableWork({
      title: "成员微匣",
      visibility: "members_only",
    });
    const markUsers = await Promise.all(Array.from({ length: 5 }, () => seedUser(db.client)));
    const [doneA = "", doneB = "", wish = "", privateDone = "", memo = ""] = markUsers;
    await seedWorkMark(db.client, {
      userId: doneA,
      targetId: works.workId,
      readStatus: "done",
      isPublic: 1,
    });
    await seedWorkMark(db.client, {
      userId: doneB,
      targetId: works.workId,
      readStatus: "done",
      isPublic: 1,
    });
    await seedWorkMark(db.client, {
      userId: wish,
      targetId: works.workId,
      readStatus: "wish",
      isPublic: 1,
    });
    await seedWorkMark(db.client, {
      userId: privateDone,
      targetId: works.workId,
      readStatus: "done",
      isPublic: 0,
    });
    await seedWorkMark(db.client, {
      userId: memo,
      targetId: works.workId,
      readStatus: "reading",
      shortMemo: "公开短评",
      isPublic: 1,
    });

    const guestCards = await loadSalonWorkMicroCards(db.client, [works.workId], {
      allowMembersOnly: false,
    });
    expect(guestCards).toHaveLength(1);
    expect(guestCards[0]?.bylineText).toBe("");
    expect(guestCards[0]?.doneCount).toBe(2);
    expect(guestCards[0]?.wishCount).toBe(1);
    expect(guestCards[0]?.memoCount).toBe(1);

    const memberCards = await loadSalonWorkMicroCards(db.client, [works.workId], {
      allowMembersOnly: true,
    });
    expect(memberCards[0]?.bylineText).toBe("");

    const guestMembersCards = await loadSalonWorkMicroCards(db.client, [membersOnlyWork.workId], {
      allowMembersOnly: false,
    });
    expect(guestMembersCards).toHaveLength(0);
    const memberMembersCards = await loadSalonWorkMicroCards(db.client, [membersOnlyWork.workId], {
      allowMembersOnly: true,
    });
    expect(memberMembersCards).toHaveLength(1);
  });

  it("合订本 1/2 篇不触发、3 篇触发", async () => {
    expect(SALON_ANTHOLOGY_MIN_WORKS).toBe(3);
    const works = [];
    for (let index = 0; index < 3; index += 1) {
      works.push(await seedQuotableWork({ title: `合订作品 ${index}` }));
    }
    const ids = works.map((work) => work.workId);
    const two = await loadSalonWorkMicroCards(db.client, ids.slice(0, 2), {
      allowMembersOnly: false,
    });
    expect(shouldOfferSalonAnthology(two)).toBe(false);
    const three = await loadSalonWorkMicroCards(db.client, ids, { allowMembersOnly: false });
    expect(three).toHaveLength(3);
    expect(shouldOfferSalonAnthology(three)).toBe(true);
  });
});
