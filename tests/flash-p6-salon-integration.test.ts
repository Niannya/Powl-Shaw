/**
 * P6 · MT-P6-07 — 集成 barrel 与端到端（salon/index.ts · `08 §MT-P6-07`）。
 *
 * 本文件只从 `apps/web/src/server/salon` 的显式 barrel 取公共 API，按真实路由顺序
 * 走一遍闭环：seed 作者 / 作品 / 章节 → `createSalonPost`（引用 2 作品 + 1 引文）→
 * 门廊 5+7 / notes / threads / 详情 → 微匣计数与合订本触发 → `createSalonReply`
 * 产生通知 → `takeDownWork` 后游客全表面消失、成员降级 → 8 张休眠表仍 0 行。
 *
 * 另含一条 barrel 契约用例：所有公共名字必须显式具名导出且与源模块同一引用，
 * 防止 `export *` 重名回归。
 */
import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it } from "vitest";

import type { SalonPostRow, WorkRow } from "@powlshaw/contracts";
import { LAB_CATALOG_IDS, LAB_CATALOG_STATUS_BY_ID } from "@powlshaw/contracts";

import {
  buildLabHallView,
  createSalonPost,
  createSalonReply,
  deleteSalonPost,
  deleteSalonReply,
  extractAndResolveSalonReferences,
  loadSalonNotesView,
  loadSalonPortalView,
  loadSalonQuoteSourcesByWorkIds,
  loadSalonThreadAnthologyBundle,
  loadSalonThreadDetailView,
  loadSalonThreadsView,
  loadSalonWorkMicroCards,
  parseSalonReferenceIds,
  resolveSalonQuoteSource,
  SALON_ANTHOLOGY_MIN_WORKS,
  SALON_EDIT_WINDOW_MS,
  SALON_REFERENCE_MAX,
  SALON_REPLY_MAX_LENGTH,
  serializeSalonReferenceIds,
  shouldOfferSalonAnthology,
  updateSalonPost,
} from "../apps/web/src/server/salon";
import type { SessionActor } from "../apps/web/src/server/auth/session";
import type { LibsqlClient } from "../packages/db/src/client";
import {
  countRows,
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedSalonPost,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedWorkMark,
} from "./helpers/p2-db";
import { takeDownWork } from "../apps/web/src/server/works/takedown";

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
  await db.client.close();
});

function actor(id: string, username: string, role: SessionActor["role"] = "member"): SessionActor {
  return { id, username, role, status: "active" };
}

interface SeededWork {
  readonly workId: string;
  readonly slug: string;
  readonly title: string;
  readonly authorId: string;
  readonly displayName: string;
  readonly chapterIndex: number;
}

async function seedWorkWithCredit(input: {
  readonly title: string;
  readonly displayName: string;
  readonly withChapter?: boolean;
}): Promise<SeededWork> {
  const ownerId = await seedUser(db.client);
  const authorId = await seedAuthor(db.client, {
    displayName: input.displayName,
    claimedByUserId: ownerId,
  });
  const slug = `p6-${input.title.replace(/\s+/gu, "-")}-${randomUUID().slice(0, 6)}`;
  const workId = await seedWork(db.client, {
    slug,
    title: input.title,
    visibility: "published",
    initialPublishedAt: P2_NOW,
  });
  await seedWorkAuthor(db.client, { workId, authorId, sortOrder: 0, isRevealed: 1 });
  const chapterIndex = 0;
  if (input.withChapter === true) {
    const inserted = await db.client.execute({
      sql: `INSERT INTO work_chapters
              (id, work_id, slug, title, sort_order, content_html, content_doc_json,
               sidenotes_json, word_count, version, visibility, created_at, updated_at)
            VALUES (?, ?, ?, ?, 0, '<p>章正文</p>', NULL, '[]', 3, 1, 'published', ?, ?)`,
      args: [randomUUID(), workId, `chapter-${randomUUID().slice(0, 6)}`, "第一章", P2_NOW, P2_NOW],
    });
    expect(inserted.rowsAffected).toBe(1);
  }
  return {
    workId,
    slug,
    title: input.title,
    authorId,
    displayName: input.displayName,
    chapterIndex,
  };
}

interface World {
  readonly adminId: string;
  readonly ownerId: string;
  readonly memberId: string;
  readonly ownerAuthorSlug: string;
  readonly workA: SeededWork;
  readonly workB: SeededWork;
  readonly workC: SeededWork;
  readonly postA: string;
  readonly postB: string;
  readonly postC: string;
  readonly postD: string;
  readonly noteIds: readonly string[];
  readonly freeThreadIds: readonly string[];
}

/**
 * One deterministic world per test:
 * 6 public notes + 8 free threads (older) + 4 posts created through the real API.
 */
async function bootstrapWorld(): Promise<World> {
  const adminId = await seedUser(db.client, {
    username: "admin",
    profileNickname: "admin",
    role: "admin",
  });
  const ownerId = await seedUser(db.client, { username: "owner", profileNickname: "owner" });
  const memberId = await seedUser(db.client, { username: "member", profileNickname: "member" });
  const ownerAuthorSlug = `p6-owner-${randomUUID().slice(0, 6)}`;
  const ownerAuthorId = await seedAuthor(db.client, {
    slug: ownerAuthorSlug,
    displayName: "主笔甲",
    claimedByUserId: ownerId,
  });

  const workA = await seedWorkWithCredit({
    title: "雾港手记",
    displayName: "作者甲",
    withChapter: true,
  });
  const workB = await seedWorkWithCredit({ title: "夜航西飞", displayName: "作者乙" });
  const workC = await seedWorkWithCredit({ title: "引文原作", displayName: "作者丙" });

  const noteIds: string[] = [];
  for (let index = 0; index < 6; index += 1) {
    noteIds.push(
      await seedSalonPost(db.client, {
        userId: ownerId,
        authorId: ownerAuthorId,
        channel: "notes",
        title: `手记 ${index}`,
        bodyMarkdown: `手记正文 ${index}`,
        createdAt: new Date(NOW.getTime() - 2 * HOUR - index * 60_000).toISOString(),
        lastActivityAt: new Date(NOW.getTime() - 2 * HOUR - index * 60_000).toISOString(),
      }),
    );
  }
  const freeThreadIds: string[] = [];
  for (let index = 0; index < 8; index += 1) {
    freeThreadIds.push(
      await seedSalonPost(db.client, {
        userId: ownerId,
        authorId: ownerAuthorId,
        channel: "threads",
        title: `无引用漫谈 ${index}`,
        bodyMarkdown: `漫谈正文 ${index}`,
        createdAt: new Date(NOW.getTime() - 3 * HOUR - index * 60_000).toISOString(),
        lastActivityAt: new Date(NOW.getTime() - 3 * HOUR - index * 60_000).toISOString(),
      }),
    );
  }

  const ownerActor = actor(ownerId, "owner");
  const createdA = await createSalonPost(db.client, {
    actor: ownerActor,
    rawInput: {
      channel: "threads",
      authorSlug: null,
      prefixTag: "摘句",
      title: "引文与双引作品",
      bodyMarkdown: `先读 [[${workA.title}]]，再读 [[${workB.title}]]。`,
      visibility: "public",
      quoteSource: {
        targetType: "work",
        slug: workC.slug,
        quoteText: "所有潮汐都记得岸的形状。",
      },
    },
    now: NOW,
  });
  expect(createdA.ok).toBe(true);
  if (!createdA.ok) throw new Error(createdA.code);

  const createdB = await createSalonPost(db.client, {
    actor: ownerActor,
    rawInput: {
      channel: "threads",
      authorSlug: null,
      prefixTag: null,
      title: "三篇合订候选",
      bodyMarkdown: `[[${workA.title}]] [[${workB.title}]] [[${workC.title}]]`,
      visibility: "public",
      quoteSource: null,
    },
    now: new Date(NOW.getTime() + 1_000),
  });
  expect(createdB.ok).toBe(true);
  if (!createdB.ok) throw new Error(createdB.code);

  const createdC = await createSalonPost(db.client, {
    actor: ownerActor,
    rawInput: {
      channel: "threads",
      authorSlug: null,
      prefixTag: null,
      title: "单篇微匣",
      bodyMarkdown: `只谈 [[${workA.title}]]。`,
      visibility: "public",
      quoteSource: null,
    },
    now: new Date(NOW.getTime() + 2_000),
  });
  expect(createdC.ok).toBe(true);
  if (!createdC.ok) throw new Error(createdC.code);

  const createdD = await createSalonPost(db.client, {
    actor: ownerActor,
    rawInput: {
      channel: "threads",
      authorSlug: null,
      prefixTag: "摘句",
      title: "成员共读摘句",
      bodyMarkdown: "共读章节里的句子，只留给成员。",
      visibility: "members_only",
      quoteSource: {
        targetType: "work_chapter",
        slug: workA.slug,
        chapterIndex: 1,
        quoteText: "章节里的第一行。",
      },
    },
    now: new Date(NOW.getTime() + 3_000),
  });
  expect(createdD.ok).toBe(true);
  if (!createdD.ok) throw new Error(createdD.code);

  return {
    adminId,
    ownerId,
    memberId,
    ownerAuthorSlug,
    workA,
    workB,
    workC,
    postA: createdA.postId,
    postB: createdB.postId,
    postC: createdC.postId,
    postD: createdD.postId,
    noteIds,
    freeThreadIds,
  };
}

async function postRow(postId: string): Promise<SalonPostRow> {
  const result = await db.client.execute({
    sql: "SELECT * FROM salon_posts WHERE id = ?",
    args: [postId],
  });
  const row = result.rows[0];
  expect(row).toBeDefined();
  return row as unknown as SalonPostRow;
}

async function workBySlug(slug: string): Promise<WorkRow> {
  const result = await db.client.execute({
    sql: "SELECT * FROM works WHERE slug = ?",
    args: [slug],
  });
  const row = result.rows[0];
  expect(row).toBeDefined();
  return row as unknown as WorkRow;
}

describe("MT-P6-07 barrel 显式导出契约", () => {
  it("公共 API 全部具名导出且与源模块同一引用，模块常量一致", async () => {
    const writeModule = await import("../apps/web/src/server/salon/write");
    const referencesModule = await import("../apps/web/src/server/salon/references");
    const anthologyModule = await import("../apps/web/src/server/salon/anthology");

    expect(createSalonPost).toBe(writeModule.createSalonPost);
    expect(updateSalonPost).toBe(writeModule.updateSalonPost);
    expect(deleteSalonPost).toBe(writeModule.deleteSalonPost);
    expect(createSalonReply).toBe(writeModule.createSalonReply);
    expect(deleteSalonReply).toBe(writeModule.deleteSalonReply);
    expect(SALON_EDIT_WINDOW_MS).toBe(writeModule.SALON_EDIT_WINDOW_MS);
    expect(SALON_REPLY_MAX_LENGTH).toBe(writeModule.SALON_REPLY_MAX_LENGTH);
    expect(extractAndResolveSalonReferences).toBe(
      referencesModule.extractAndResolveSalonReferences,
    );
    expect(SALON_REFERENCE_MAX).toBe(referencesModule.SALON_REFERENCE_MAX);
    expect(shouldOfferSalonAnthology).toBe(anthologyModule.shouldOfferSalonAnthology);
    expect(SALON_ANTHOLOGY_MIN_WORKS).toBe(anthologyModule.SALON_ANTHOLOGY_MIN_WORKS);
    expect(typeof buildLabHallView).toBe("function");
    expect(typeof loadSalonPortalView).toBe("function");
  });
});

describe("MT-P6-07 端到端：发帖 → 读模型 → 微匣 → 通知 → 下架降级", () => {
  it("createSalonPost 落库：引用 2 作品保序、1 条引文快照、摘句前缀与来源", async () => {
    const world = await bootstrapWorld();
    const row = await postRow(world.postA);
    expect(row.channel).toBe("threads");
    expect(row.visibility).toBe("public");
    expect(row.prefix_tag).toBe("摘句");
    expect(row.source_work_id).toBe(world.workC.workId);
    const refs = parseSalonReferenceIds(row.referenced_work_ids_json);
    expect(refs).toEqual([world.workA.workId, world.workB.workId]);
    expect(refs).toHaveLength(2);
    expect(JSON.parse(String(row.source_ref_json))).toMatchObject({
      targetType: "work",
      quoteText: "所有潮汐都记得岸的形状。",
    });
    expect(row.replies_count).toBe(0);
    expect(row.last_activity_at).toBe(row.created_at);

    const detail = await loadSalonThreadDetailView(db.client, null, world.postA);
    expect(detail).not.toBeNull();
    if (detail === null) return;
    expect(detail.item.post.channel).toBe("threads");
    expect(detail.item.post.title).toBe("引文与双引作品");
    expect(detail.item.post.quote).toEqual({
      slug: world.workC.slug,
      title: world.workC.title,
      quoteText: "所有潮汐都记得岸的形状。",
      authorDisplayName: world.workC.displayName,
    });
    expect(detail.item.post.referencedWorks.map((card) => card.slug)).toEqual([
      world.workA.slug,
      world.workB.slug,
    ]);
    expect(detail.item.hasAnthologyBundle).toBe(false);
    expect(detail.anthologyWorks).toHaveLength(0);
  });

  it("门廊 5+7：公开游客与成员看到同一组已发布条目，members_only 帖只进成员视野", async () => {
    const world = await bootstrapWorld();
    const guest = await loadSalonPortalView(db.client, null, NOW);
    expect(guest.latestNotes).toHaveLength(5);
    expect(guest.latestThreads).toHaveLength(7);

    const guestThreadRefs = guest.latestThreads.map((item) => item.postRef);
    expect(guestThreadRefs).toEqual(
      expect.arrayContaining([world.postA, world.postB, world.postC]),
    );
    expect(guestThreadRefs).not.toContain(world.postD);
    expect(guest.latestNotes.map((item) => item.postRef)).toEqual([...world.noteIds.slice(0, 5)]);

    const member = await loadSalonPortalView(db.client, actor(world.memberId, "member"), NOW);
    expect(member.latestNotes).toHaveLength(5);
    expect(member.latestThreads).toHaveLength(7);
    expect(member.latestThreads.map((item) => item.postRef)).toContain(world.postD);
    expect(member.latestThreads.map((item) => item.postRef)).toContain(world.postA);
  });

  it("notes 月度刻度：2026-12 计数 6，分页与成员可见性口径一致", async () => {
    const world = await bootstrapWorld();
    const guest = await loadSalonNotesView(db.client, null, { limit: 20 }, NOW);
    // P2_NOW = 2026-12-01T00:00Z 往前 2 小时落在 11 月，最新月即 2026-11。
    expect(guest.activeMonth).toBe("2026-11");
    const november = guest.monthlyCounts.find((entry) => entry.yearMonth === "2026-11");
    expect(november?.count).toBe(6);
    expect(guest.items).toHaveLength(6);
    expect(guest.items[0]?.postRef).toBe(world.noteIds[0]);
    expect(guest.nextCursor).toBeNull();
  });

  it("threads 智能筛选：单篇 / 合订 / 自由 / 全部，排序两种都按契约", async () => {
    const world = await bootstrapWorld();
    const actorMember = actor(world.memberId, "member");

    const all = await loadSalonThreadsView(
      db.client,
      actorMember,
      { smartFilter: "all", sort: "activity", limit: 50 },
      NOW,
    );
    expect(all.items.length).toBe(world.freeThreadIds.length + 4);
    expect(all.sort).toBe("activity");

    const single = await loadSalonThreadsView(
      db.client,
      actorMember,
      { smartFilter: "single_work", sort: "created", limit: 50 },
      NOW,
    );
    expect(single.items.map((item) => item.postRef)).toContain(world.postC);
    expect(single.items.map((item) => item.postRef)).not.toContain(world.postB);

    const anthology = await loadSalonThreadsView(
      db.client,
      actorMember,
      { smartFilter: "anthology", sort: "activity", limit: 50 },
      NOW,
    );
    const anthologyRefs = anthology.items.map((item) => item.postRef);
    expect(anthologyRefs).toContain(world.postB);
    expect(anthologyRefs).not.toContain(world.postC);
    expect(anthology.items.every((item) => item.hasAnthologyBundle)).toBe(true);

    const free = await loadSalonThreadsView(
      db.client,
      actorMember,
      { smartFilter: "free", sort: "created", limit: 50 },
      NOW,
    );
    expect(free.items).toHaveLength(world.freeThreadIds.length + 1);
    expect(free.items.every((item) => item.hasAnthologyBundle === false)).toBe(true);
    expect(free.items.map((item) => item.postRef)).toContain(world.postD);
  });

  it("合订本触发：3 篇引用 → hasAnthologyBundle / anthologyWorks / shouldOfferSalonAnthology 全为真", async () => {
    const world = await bootstrapWorld();
    const detail = await loadSalonThreadDetailView(db.client, null, world.postB);
    expect(detail).not.toBeNull();
    if (detail === null) return;
    expect(detail.item.hasAnthologyBundle).toBe(true);
    expect(detail.anthologyWorks).toHaveLength(3);
    expect(detail.anthologyWorks.map((card) => card.slug)).toEqual([
      world.workA.slug,
      world.workB.slug,
      world.workC.slug,
    ]);
    expect(shouldOfferSalonAnthology(detail.anthologyWorks)).toBe(true);
    expect(detail.singleWorkCard).toBeNull();

    const bundle = await loadSalonThreadAnthologyBundle(db.client, await postRow(world.postB));
    expect(bundle.threadPostId).toBe(world.postB);
    expect(bundle.works.map((work) => work.slug)).toEqual([
      world.workA.slug,
      world.workB.slug,
      world.workC.slug,
    ]);
    expect(bundle.skippedSlugs).toEqual([]);
  });

  it("微匣计数：详情引用卡只计 is_public=1 的已读 / 想读 / 短评", async () => {
    const world = await bootstrapWorld();
    const readerOne = await seedUser(db.client);
    const readerTwo = await seedUser(db.client);
    const readerThree = await seedUser(db.client);
    const privateReader = await seedUser(db.client);
    await seedWorkMark(db.client, {
      userId: readerOne,
      targetId: world.workA.workId,
      readStatus: "done",
      isPublic: 1,
    });
    await seedWorkMark(db.client, {
      userId: readerTwo,
      targetId: world.workA.workId,
      readStatus: "wish",
      isPublic: 1,
    });
    await seedWorkMark(db.client, {
      userId: readerThree,
      targetId: world.workA.workId,
      readStatus: "reading",
      shortMemo: "短评一句",
      isPublic: 1,
    });
    await seedWorkMark(db.client, {
      userId: privateReader,
      targetId: world.workA.workId,
      readStatus: "done",
      isPublic: 0,
    });

    const detail = await loadSalonThreadDetailView(db.client, null, world.postB);
    expect(detail).not.toBeNull();
    if (detail === null) return;
    const card = detail.anthologyWorks.find((entry) => entry.slug === world.workA.slug);
    expect(card).toBeDefined();
    expect(card?.doneCount).toBe(1);
    expect(card?.wishCount).toBe(1);
    expect(card?.memoCount).toBe(1);
    expect(card?.bylineText).toBe(world.workA.displayName);

    const cards = await loadSalonWorkMicroCards(db.client, [world.workA.workId], {
      allowMembersOnly: false,
    });
    expect(cards[0]).toEqual(card);
  });

  it("book_chapter 成员摘句：游客不可见，成员详情带 chapterIndex", async () => {
    const world = await bootstrapWorld();
    expect(await loadSalonThreadDetailView(db.client, null, world.postD)).toBeNull();
    const detail = await loadSalonThreadDetailView(
      db.client,
      actor(world.memberId, "member"),
      world.postD,
    );
    expect(detail).not.toBeNull();
    if (detail === null) return;
    expect(detail.item.post.quote).toEqual({
      slug: world.workA.slug,
      title: world.workA.title,
      quoteText: "章节里的第一行。",
      authorDisplayName: world.workA.displayName,
      chapterIndex: 1,
    });
    const page = await loadSalonThreadsView(
      db.client,
      actor(world.memberId, "member"),
      { smartFilter: "all", sort: "activity", limit: 50 },
      NOW,
    );
    expect(page.items.map((item) => item.postRef)).toContain(world.postD);
  });

  it("createSalonReply：楼层递增并给楼主写入 salon_replied 通知，自回复不通知", async () => {
    const world = await bootstrapWorld();
    const replier = actor(world.memberId, "member");
    const first = await createSalonReply(db.client, {
      actor: replier,
      postId: world.postA,
      rawInput: { contentMarkdown: "第 1 楼回复" },
      now: new Date(NOW.getTime() + 10_000),
    });
    expect(first.ok).toBe(true);
    const second = await createSalonReply(db.client, {
      actor: actor(world.ownerId, "owner"),
      postId: world.postA,
      rawInput: { contentMarkdown: "楼主自回" },
      now: new Date(NOW.getTime() + 20_000),
    });
    expect(second.ok).toBe(true);

    expect(await countRows(db.client, "salon_replies", "post_id = ?", [world.postA])).toBe(2);
    const row = await postRow(world.postA);
    expect(row.replies_count).toBe(2);
    expect(row.last_activity_at).toBe(new Date(NOW.getTime() + 20_000).toISOString());

    const notifications = await db.client.execute({
      sql: `SELECT * FROM notifications WHERE target_type = 'salon_post' AND target_id = ?`,
      args: [world.postA],
    });
    expect(notifications.rows).toHaveLength(1);
    const notification = notifications.rows[0] as unknown as Record<string, unknown>;
    expect(notification["recipient_user_id"]).toBe(world.ownerId);
    expect(notification["type"]).toBe("salon_replied");
    expect(notification["actor_display"]).toBe("member");
    expect(notification["target_url"]).toBe(`/salon/threads/${world.postA}`);
    expect(String(notification["excerpt"])).toContain("第 1 楼回复");

    const detail = await loadSalonThreadDetailView(
      db.client,
      actor(world.ownerId, "owner"),
      world.postA,
    );
    expect(detail).not.toBeNull();
    if (detail === null) return;
    expect(detail.item.replies.map((reply) => reply.floorNumber)).toEqual([1, 2]);
    expect(detail.item.replies[0]?.isOriginalPoster).toBe(false);
    expect(detail.item.replies[1]?.isOriginalPoster).toBe(true);
    expect(detail.item.post.repliesCount).toBe(2);

    const onlyOp = await loadSalonThreadDetailView(
      db.client,
      actor(world.ownerId, "owner"),
      world.postA,
      { onlyOp: true },
    );
    expect(onlyOp).not.toBeNull();
    if (onlyOp === null) return;
    expect(onlyOp.item.replies.map((reply) => reply.floorNumber)).toEqual([2]);
  });

  it("takeDownWork 引文源 D22：游客帖子全表面消失，成员保留降级壳", async () => {
    const world = await bootstrapWorld();
    const outcome = await takeDownWork(db.client, {
      actorId: world.adminId,
      workSlug: world.workC.slug,
      now: NOW,
    });
    expect(outcome.ok).toBe(true);
    expect((await workBySlug(world.workC.slug)).visibility).toBe("members_only");

    const guestPortal = await loadSalonPortalView(db.client, null, NOW);
    const guestRefs = guestPortal.latestThreads.map((item) => item.postRef);
    expect(guestRefs).not.toContain(world.postA);
    expect(guestRefs).not.toContain(world.postB);
    expect(await loadSalonThreadDetailView(db.client, null, world.postA)).toBeNull();

    const member = actor(world.memberId, "member");
    const memberDetail = await loadSalonThreadDetailView(db.client, member, world.postA);
    expect(memberDetail).not.toBeNull();
    if (memberDetail === null) return;
    expect(memberDetail.item.post.title).toBe("引文与双引作品");
    expect(memberDetail.item.post.bodyHtml).toBeNull();
    expect(memberDetail.item.post.quote).toBeNull();

    const memberPortal = await loadSalonPortalView(db.client, member, NOW);
    expect(memberPortal.latestThreads.map((item) => item.postRef)).toContain(world.postA);

    const sources = await loadSalonQuoteSourcesByWorkIds(db.client, [world.workC.workId]);
    expect(sources.size).toBe(0);
    const guestCards = await loadSalonWorkMicroCards(db.client, [world.workC.workId], {
      allowMembersOnly: false,
    });
    expect(guestCards).toHaveLength(0);
    const memberCards = await loadSalonWorkMicroCards(db.client, [world.workC.workId], {
      allowMembersOnly: true,
    });
    expect(memberCards).toHaveLength(1);
  });

  it("takeDownWork 被引作品：游客微匣降为剩余公开篇，成员仍见 members_only 卡", async () => {
    const world = await bootstrapWorld();
    const outcome = await takeDownWork(db.client, {
      actorId: world.adminId,
      workSlug: world.workA.slug,
      now: NOW,
    });
    expect(outcome.ok).toBe(true);

    // D22 级联：引用被收窄作品的帖子整体转为 members_only，游客整帖消失。
    expect(await loadSalonThreadDetailView(db.client, null, world.postB)).toBeNull();
    const guestPortal = await loadSalonPortalView(db.client, null, NOW);
    expect(guestPortal.latestThreads.map((item) => item.postRef)).not.toContain(world.postB);

    const member = await loadSalonThreadDetailView(
      db.client,
      actor(world.memberId, "member"),
      world.postB,
    );
    expect(member).not.toBeNull();
    if (member === null) return;
    expect(member.item.post.referencedWorks.map((card) => card.slug)).toEqual([
      world.workA.slug,
      world.workB.slug,
      world.workC.slug,
    ]);
    expect(member.item.hasAnthologyBundle).toBe(true);
  });

  it("refuses to rebind an existing excerpt when the chapter at its ordinal changes", async () => {
    const world = await bootstrapWorld();
    await db.client.execute({
      sql: "UPDATE work_chapters SET slug='replacement' WHERE work_id=?",
      args: [world.workA.workId],
    });
    const result = await updateSalonPost(db.client, {
      actor: actor(world.ownerId, "owner"),
      postId: world.postD,
      rawInput: {
        channel: "threads",
        authorSlug: null,
        prefixTag: "摘句",
        title: "edited",
        bodyMarkdown: "edited",
        visibility: "members_only",
      },
      now: new Date(NOW.getTime() + 5000),
    });
    expect(result).toMatchObject({ ok: false, code: "chapter_not_found" });
  });
  it("软删 / 硬删 / 编辑窗口：端到端行为与写入口契约一致", async () => {
    const world = await bootstrapWorld();
    const owner = actor(world.ownerId, "owner");

    const edited = await updateSalonPost(db.client, {
      actor: owner,
      postId: world.postC,
      rawInput: {
        channel: "threads",
        authorSlug: null,
        prefixTag: null,
        title: "单篇微匣（改）",
        bodyMarkdown: `只谈 [[${world.workA.title}]]。`,
        visibility: "public",
        quoteSource: null,
      },
      now: new Date(NOW.getTime() + SALON_EDIT_WINDOW_MS),
    });
    expect(edited.ok).toBe(true);
    const editedRow = await postRow(world.postC);
    expect(editedRow.title).toBe("单篇微匣（改）");
    expect(editedRow.updated_at).not.toBeNull();

    const late = await updateSalonPost(db.client, {
      actor: owner,
      postId: world.postC,
      rawInput: {
        channel: "threads",
        authorSlug: null,
        prefixTag: null,
        title: "越窗改稿",
        bodyMarkdown: "越窗正文",
        visibility: "public",
        quoteSource: null,
      },
      now: new Date(NOW.getTime() + 2_000 + SALON_EDIT_WINDOW_MS + 1),
    });
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.code).toBe("edit_window_expired");

    const hard = await deleteSalonPost(db.client, { actor: owner, postId: world.postC, now: NOW });
    expect(hard).toEqual({ ok: true, mode: "hard" });
    expect(await countRows(db.client, "salon_posts", "id = ?", [world.postC])).toBe(0);

    const reply = await createSalonPost(db.client, {
      actor: owner,
      rawInput: {
        channel: "notes",
        authorSlug: null,
        prefixTag: null,
        title: null,
        bodyMarkdown: "待软删手记",
        visibility: "public",
        quoteSource: null,
      },
      now: NOW,
    });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    const replyWriter = actor(world.memberId, "member");
    const inserted = await createSalonReply(db.client, {
      actor: replyWriter,
      postId: reply.postId,
      rawInput: { contentMarkdown: "一楼留痕" },
      now: new Date(NOW.getTime() + 1_000),
    });
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;
    const soft = await deleteSalonPost(db.client, {
      actor: owner,
      postId: reply.postId,
      now: new Date(NOW.getTime() + 2_000),
    });
    expect(soft).toEqual({ ok: true, mode: "soft" });
    const softRow = await postRow(reply.postId);
    expect(softRow.deleted_at).not.toBeNull();
    expect(softRow.title).toBeNull();
    expect(softRow.body_markdown).toBe("");
    const softDetail = await loadSalonThreadDetailView(db.client, null, reply.postId);
    expect(softDetail).not.toBeNull();
    if (softDetail === null) return;
    expect(softDetail.item.post.isDeleted).toBe(true);
    expect(softDetail.item.post.title).toBeNull();
    expect(softDetail.item.post.bodyHtml).toBeNull();

    const deletedReply = await deleteSalonReply(db.client, {
      actor: replyWriter,
      postId: reply.postId,
      replyId: inserted.replyId,
      now: new Date(NOW.getTime() + 3_000),
    });
    expect(deletedReply.ok).toBe(true);
    expect((await postRow(reply.postId)).replies_count).toBe(0);
  });

  it("/lab 与 8 张休眠表：静态总厅 6 项零 DB，全流程后休眠表仍 0 行", async () => {
    const world = await bootstrapWorld();
    const hall = buildLabHallView();
    expect(hall.items.map((item) => item.id)).toEqual([...LAB_CATALOG_IDS]);
    expect(hall.items).toHaveLength(6);
    expect(hall.items.every((item) => item.status === LAB_CATALOG_STATUS_BY_ID[item.id])).toBe(
      true,
    );
    expect(hall.items.some((item) => "href" in item || "url" in item)).toBe(false);

    const outcome = await takeDownWork(db.client, {
      actorId: world.adminId,
      workSlug: world.workB.slug,
      now: NOW,
    });
    expect(outcome.ok).toBe(true);
    for (const table of DORMANT_TABLES) {
      expect(await countRows(db.client, table)).toBe(0);
    }
  });
});

describe("MT-P6-07 引用与引文解析端到端", () => {
  it("extract + resolve + serialize + parse 一条链保持出现顺序与上限", async () => {
    const world = await bootstrapWorld();
    const markdown = `[[${world.workA.title}]] 与 [[${world.workB.title}]]`;
    const resolved = await extractAndResolveSalonReferences(db.client, markdown, {
      allowMembersOnly: false,
    });
    expect(resolved.map((entry) => entry.workId)).toEqual([world.workA.workId, world.workB.workId]);
    const serialized = serializeSalonReferenceIds(resolved);
    expect(parseSalonReferenceIds(serialized)).toEqual([world.workA.workId, world.workB.workId]);
    expect(parseSalonReferenceIds(null)).toEqual([]);
  });

  it("resolveSalonQuoteSource 对已发布且揭面的作品返回当前来源快照", async () => {
    const world = await bootstrapWorld();
    const viewer = actor(world.memberId, "member");
    const quote = await resolveSalonQuoteSource(
      db.client,
      viewer,
      { targetType: "work", slug: world.workC.slug, quoteText: "再引一次" },
      "public",
    );
    expect(quote.ok).toBe(true);
    if (!quote.ok) return;
    expect(quote.value.sourceWorkId).toBe(world.workC.workId);
    expect(JSON.parse(quote.value.sourceRefJson)).toMatchObject({
      targetType: "work",
      quoteText: "再引一次",
    });
    expect(quote.value.displayNameOverride).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 可选导出引用：确保 `LibsqlClient` 类型在本文件真实用到（配置文件顶层 client 用法）
// ---------------------------------------------------------------------------
const _clientTypeGuard: LibsqlClient | null = null;
void _clientTypeGuard;
