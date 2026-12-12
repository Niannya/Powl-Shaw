/**
 * Renewal · task-6 — 展厅 `FOLIOS` 读模型（`/salon/folios`）。
 *
 * 真实内存行为优先：每个用例都在 `:memory:` libSQL 上跑真实迁移与真实 SQL，
 * 包括主线落地的 `0005_salon_folios.sql`（`folio_listed` 默认 0 / `folio_status`
 * 默认 'completed'），**不伪造任何查询结果**。
 *
 * 覆盖裁定与红线：
 * - 上线空白：旧稿 `folio_listed` 默认 0，绝不自动陈列；
 * - 只有作者自己勾选（`folio_listed = 1`）才出现；
 * - 盲审零泄露：任一未揭面署名即整条隐藏（`D48`/`D71`）；
 * - guest / member 视图分离：`members_only` 只进成员读路径；
 * - 每作一次：多活动投稿不产生重复行；
 * - 聚合先过滤：主题词计数与回声都只来自可见集合，无模拟计数。
 */
import { describe, expect, it } from "vitest";

import {
  SALON_FOLIOS_ECHO_LIMIT,
  SALON_FOLIOS_EXCERPT_MAX,
  SALON_FOLIOS_MOTIF_MAX_LENGTH,
  SALON_FOLIOS_PAGE_LIMIT,
  decodeSalonFoliosCursor,
  encodeSalonFoliosCursor,
  loadSalonFoliosPreview,
  loadSalonFoliosView,
  parseSalonFoliosQuery,
  toSalonFolioPlainText,
  type SalonFoliosQuery,
  type SalonFoliosSort,
} from "../apps/web/src/server/salon/folios.js";
import type { SessionActor } from "../apps/web/src/server/auth/session.js";
import {
  createP2Database,
  isoAt,
  seedAuthor,
  seedChapter,
  seedComment,
  seedEvent,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedWorkMark,
} from "./helpers/p2-db.js";

type Db = Awaited<ReturnType<typeof createP2Database>>["client"];

const GUEST: SessionActor | null = null;

function memberActor(id = "member-1"): SessionActor {
  return { id, username: "member", role: "member", status: "active" };
}

/** 每个用例一份独立的 `:memory:` 库，迁移全量真实执行。 */
async function createFoliosDatabase(): Promise<Db> {
  const handle = await createP2Database();
  return handle.client;
}

async function setFolio(
  db: Db,
  workId: string,
  listed: 0 | 1,
  status: "completed" | "serializing" | "wip" = "completed",
): Promise<void> {
  await db.execute({
    sql: "UPDATE works SET folio_listed = ?, folio_status = ? WHERE id = ?",
    args: [listed, status, workId],
  });
}

interface SeedFolioInput {
  readonly slug: string;
  readonly title?: string;
  readonly listed?: 0 | 1;
  readonly status?: "completed" | "serializing" | "wip";
  readonly visibility?:
    "draft" | "pending_review" | "submitted_sealed" | "published" | "members_only";
  readonly revealed?: 0 | 1;
  readonly motifTag?: string;
  readonly subtitleHook?: string;
  readonly contentHtml?: string;
  readonly structureMode?: "single" | "multi_chapter";
  readonly publishedAt?: string;
  readonly updatedAt?: string | null;
}

interface SeededFolio {
  readonly workId: string;
  readonly slug: string;
}

async function seedFolio(db: Db, authorId: string, input: SeedFolioInput): Promise<SeededFolio> {
  const workId = await seedWork(db, {
    slug: input.slug,
    title: input.title ?? `《${input.slug}》`,
    subtitleHook: input.subtitleHook ?? "",
    motifTag: input.motifTag ?? "",
    contentHtml: input.contentHtml ?? "<p>正文</p>",
    structureMode: input.structureMode ?? "single",
    visibility: input.visibility ?? "published",
    initialPublishedAt: input.publishedAt ?? isoAt(0),
    contentUpdatedAt: input.updatedAt ?? null,
  });
  await setFolio(db, workId, input.listed ?? 1, input.status ?? "completed");
  await seedWorkAuthor(db, { workId, authorId, isRevealed: input.revealed ?? 1 });
  return { workId, slug: input.slug };
}

function query(overrides: Partial<SalonFoliosQuery> = {}): SalonFoliosQuery {
  return {
    view: "stream",
    scope: "all",
    mode: "all",
    motif: null,
    sort: "published",
    cursor: null,
    ...overrides,
  };
}

describe("salon folios · 可见性与盲审", () => {
  it("游客只看到已勾选、已公开、全部揭面的作品；旧稿默认不陈列", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "lin-shen", displayName: "林深" });

    const visible = await seedFolio(db, authorId, { slug: "wu-gang", title: "《雾港与无名钟》" });
    await seedFolio(db, authorId, { slug: "legacy-draft", listed: 0 });
    await seedFolio(db, authorId, { slug: "members-only", visibility: "members_only" });
    await seedFolio(db, authorId, { slug: "still-draft", visibility: "draft" });
    await seedFolio(db, authorId, { slug: "sealed", visibility: "submitted_sealed" });
    await seedFolio(db, authorId, { slug: "blind", revealed: 0 });

    const view = await loadSalonFoliosView(db, GUEST, query());
    expect(view.entries.map((entry) => entry.slug)).toEqual([visible.slug]);
    expect(view.hasAny).toBe(true);
  });

  it("成员视角纳入 members_only，但盲审稿件对成员同样不可见", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "shen-chi", displayName: "沈迟" });
    await seedFolio(db, authorId, { slug: "gong-kai" });
    await seedFolio(db, authorId, { slug: "jin-cheng-yuan", visibility: "members_only" });
    await seedFolio(db, authorId, { slug: "mang-shen", revealed: 0, visibility: "members_only" });

    const guestView = await loadSalonFoliosView(db, GUEST, query());
    expect(guestView.entries.map((entry) => entry.slug)).toEqual(["gong-kai"]);

    const memberView = await loadSalonFoliosView(db, memberActor(), query());
    expect(memberView.entries.map((entry) => entry.slug).sort()).toEqual([
      "gong-kai",
      "jin-cheng-yuan",
    ]);
  });

  it("多活动归属只占一条，出处取最新一届", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "chen-mo", displayName: "陈默" });
    const work = await seedFolio(db, authorId, { slug: "bei-fang" });

    const older = await seedEvent(db, {
      slug: "edition-9",
      title: "第 9 届正赛",
      status: "archived",
    });
    const newer = await seedEvent(db, { slug: "edition-10", title: "第 10 届正赛" });
    const olderTrack = await seedTrack(db, { eventId: older, slug: "lit" });
    const newerTrack = await seedTrack(db, { eventId: newer, slug: "lit" });
    await db.execute({ sql: "UPDATE events SET edition_number = 9 WHERE id = ?", args: [older] });
    await db.execute({ sql: "UPDATE events SET edition_number = 10 WHERE id = ?", args: [newer] });
    await seedSubmission(db, { eventId: older, trackId: olderTrack, workId: work.workId });
    await seedSubmission(db, { eventId: newer, trackId: newerTrack, workId: work.workId });

    const view = await loadSalonFoliosView(db, GUEST, query());
    expect(view.entries).toHaveLength(1);
    expect(view.entries[0]?.coEvent).toEqual({ slug: "edition-10", title: "第 10 届正赛" });

    const standalone = await loadSalonFoliosView(db, GUEST, query({ scope: "standalone" }));
    expect(standalone.entries).toHaveLength(0);

    const eventOnly = await loadSalonFoliosView(db, GUEST, query({ scope: "event" }));
    expect(eventOnly.entries.map((entry) => entry.slug)).toEqual(["bei-fang"]);
  });

  it("活动被撤下时只摘掉出处，不替作者隐藏作品本身", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "su-wen", displayName: "苏文" });
    const work = await seedFolio(db, authorId, { slug: "jiu-ying" });
    const event = await seedEvent(db, { slug: "edition-11", title: "第 11 届正赛" });
    const track = await seedTrack(db, { eventId: event, slug: "lit" });
    await seedSubmission(db, { eventId: event, trackId: track, workId: work.workId });

    const before = await loadSalonFoliosView(db, GUEST, query());
    expect(before.entries[0]?.coEvent).toEqual({ slug: "edition-11", title: "第 11 届正赛" });

    await db.execute({
      sql: "UPDATE events SET taken_down_at = ? WHERE id = ?",
      args: [isoAt(3 * 60_000), event],
    });

    const after = await loadSalonFoliosView(db, GUEST, query());
    expect(after.entries.map((entry) => entry.slug)).toEqual(["jiu-ying"]);
    expect(after.entries[0]?.coEvent).toBeNull();

    const standalone = await loadSalonFoliosView(db, GUEST, query({ scope: "standalone" }));
    expect(standalone.entries.map((entry) => entry.slug)).toEqual(["jiu-ying"]);

    const eventOnly = await loadSalonFoliosView(db, GUEST, query({ scope: "event" }));
    expect(eventOnly.entries).toHaveLength(0);
  });
});

describe("salon folios · 形态、主题词与连载", () => {
  it("形态筛选与连载章节标注", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "zhou-xu", displayName: "周叙" });

    await seedFolio(db, authorId, { slug: "wan-ben", status: "completed" });
    const serial = await seedFolio(db, authorId, {
      slug: "lian-zai",
      status: "serializing",
      structureMode: "multi_chapter",
    });
    await seedFolio(db, authorId, { slug: "xi-zuo", status: "wip" });
    await seedChapter(db, { workId: serial.workId, sortOrder: 0, title: "序章" });
    await seedChapter(db, { workId: serial.workId, sortOrder: 3, title: "第四章：无名钟" });

    const serializing = await loadSalonFoliosView(db, GUEST, query({ mode: "serializing" }));
    expect(serializing.entries.map((entry) => entry.slug)).toEqual(["lian-zai"]);
    expect(serializing.entries[0]?.chapter).toEqual({ index: 4, title: "第四章：无名钟" });

    const wip = await loadSalonFoliosView(db, GUEST, query({ mode: "wip" }));
    expect(wip.entries.map((entry) => entry.slug)).toEqual(["xi-zuo"]);

    const all = await loadSalonFoliosView(db, GUEST, query());
    expect(all.entries.find((entry) => entry.slug === "wan-ben")?.chapter).toBeNull();
  });

  it("主题词索引只统计可见集合的真实条数，且不受自身筛选收缩", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "mix", displayName: "混写" });
    await seedFolio(db, authorId, { slug: "a", motifTag: "都市怪谈" });
    await seedFolio(db, authorId, { slug: "b", motifTag: "都市怪谈" });
    await seedFolio(db, authorId, { slug: "c", motifTag: "短诗" });
    await seedFolio(db, authorId, { slug: "hidden", motifTag: "都市怪谈", revealed: 0 });
    await seedFolio(db, authorId, { slug: "unlisted", motifTag: "短诗", listed: 0 });

    const view = await loadSalonFoliosView(db, GUEST, query());
    expect(view.motifs).toEqual([
      { tag: "都市怪谈", count: 2 },
      { tag: "短诗", count: 1 },
    ]);

    const filtered = await loadSalonFoliosView(db, GUEST, query({ motif: "短诗" }));
    expect(filtered.entries.map((entry) => entry.slug)).toEqual(["c"]);
    expect(filtered.motifs).toEqual(view.motifs);
  });
});

describe("salon folios · 分页与排序", () => {
  it("keyset 分页不重不漏，非法或跨排序游标退回首页", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "pager", displayName: "分页" });
    for (let index = 0; index < SALON_FOLIOS_PAGE_LIMIT + 1; index += 1) {
      await seedFolio(db, authorId, {
        slug: `work-${String(index).padStart(2, "0")}`,
        publishedAt: isoAt(index * 60_000),
      });
    }

    const first = await loadSalonFoliosView(db, GUEST, query());
    expect(first.entries).toHaveLength(SALON_FOLIOS_PAGE_LIMIT);
    expect(first.nextCursor).not.toBeNull();

    const second = await loadSalonFoliosView(db, GUEST, {
      ...query(),
      cursor: first.nextCursor,
    });
    expect(second.entries).toHaveLength(1);
    expect(second.nextCursor).toBeNull();

    const slugs = [...first.entries, ...second.entries].map((entry) => entry.slug);
    expect(new Set(slugs).size).toBe(SALON_FOLIOS_PAGE_LIMIT + 1);

    const broken = await loadSalonFoliosView(db, GUEST, { ...query(), cursor: "not-a-cursor" });
    expect(broken.entries).toHaveLength(SALON_FOLIOS_PAGE_LIMIT);

    const wrongSort = encodeSalonFoliosCursor(
      "updated",
      first.entries[0]?.publishedAt ?? isoAt(0),
      first.entries[0]?.workId ?? "x",
    );
    const wrong = await loadSalonFoliosView(db, GUEST, { ...query(), cursor: wrongSort });
    expect(wrong.entries[0]?.slug).toBe(first.entries[0]?.slug);
  });

  it("21+ 篇隔离：书卷流与随缘分页都不重不漏，随缘首页稳定", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "bulk", displayName: "批量" });
    const total = 25;
    for (let index = 0; index < total; index += 1) {
      await seedFolio(db, authorId, {
        slug: `bulk-${String(index).padStart(2, "0")}`,
        publishedAt: isoAt(index * 60_000),
      });
    }

    async function walk(sort: SalonFoliosSort): Promise<string[]> {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < total; page += 1) {
        const view = await loadSalonFoliosView(db, GUEST, { ...query(), sort, cursor });
        seen.push(...view.entries.map((entry) => entry.slug));
        if (view.nextCursor === null) break;
        cursor = view.nextCursor;
      }
      return seen;
    }

    const stream = await walk("published");
    expect(stream).toHaveLength(total);
    expect(new Set(stream).size).toBe(total);

    const randomFirst = await loadSalonFoliosView(db, GUEST, { ...query(), sort: "random" });
    const randomAgain = await loadSalonFoliosView(db, GUEST, { ...query(), sort: "random" });
    const randomFirstSlugs = randomFirst.entries.map((entry) => entry.slug);
    expect(randomAgain.entries.map((entry) => entry.slug)).toEqual(randomFirstSlugs);

    const random = await walk("random");
    expect(random).toHaveLength(total);
    expect(new Set(random).size).toBe(total);
    expect(random.slice(0, SALON_FOLIOS_PAGE_LIMIT)).toEqual(randomFirstSlugs);
  });

  it("最近修订排序把新近改动浮起；随缘顺序同一天内稳定", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "sort", displayName: "排序" });
    await seedFolio(db, authorId, {
      slug: "old-but-revised",
      publishedAt: isoAt(0),
      updatedAt: isoAt(10 * 60_000),
    });
    await seedFolio(db, authorId, {
      slug: "new-but-untouched",
      publishedAt: isoAt(5 * 60_000),
      updatedAt: null,
    });

    const byPublished = await loadSalonFoliosView(db, GUEST, query());
    expect(byPublished.entries.map((entry) => entry.slug)).toEqual([
      "new-but-untouched",
      "old-but-revised",
    ]);

    const byUpdated = await loadSalonFoliosView(db, GUEST, query({ sort: "updated" }));
    expect(byUpdated.entries.map((entry) => entry.slug)).toEqual([
      "old-but-revised",
      "new-but-untouched",
    ]);

    const randomA = await loadSalonFoliosView(db, GUEST, {
      ...query({ sort: "random" }),
      cursor: "x",
    });
    const randomB = await loadSalonFoliosView(db, GUEST, query({ sort: "random" }));
    expect(randomA.entries.map((entry) => entry.slug)).toEqual(
      randomB.entries.map((entry) => entry.slug),
    );
    expect(randomB.entries).toHaveLength(2);
    expect(randomB.nextCursor).toBeNull();
  });
});

describe("salon folios · 摘录、回声与计数", () => {
  it("摘录优先扉页引语，正文兜底剥标签且零图片", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "excerpt", displayName: "摘录" });
    await seedFolio(db, authorId, {
      slug: "with-hook",
      subtitleHook: "风从窗缝里进来，钟声在水面碎成两半。",
      contentHtml: "<p>正文被覆盖</p>",
    });
    await seedFolio(db, authorId, {
      slug: "html-only",
      contentHtml:
        '<p>开头第一段。</p><p><img src="/x.png" alt="图" />第二段<script>alert(1)</script>与引号“呼吸”。</p><style>.x{}</style>',
    });
    await seedFolio(db, authorId, {
      slug: "very-long",
      contentHtml: `<p>${"字".repeat(SALON_FOLIOS_EXCERPT_MAX + 40)}</p>`,
    });

    const view = await loadSalonFoliosView(db, GUEST, query());
    const bySlug = new Map(view.entries.map((entry) => [entry.slug, entry]));

    expect(bySlug.get("with-hook")?.excerpt).toBe("风从窗缝里进来，钟声在水面碎成两半。");
    const html = bySlug.get("html-only")?.excerpt ?? "";
    expect(html).toContain("开头第一段。");
    expect(html).toContain("第二段");
    expect(html).not.toContain("<");
    expect(html).not.toContain("alert(1)");
    expect(html).not.toContain(".x{}");

    const long = bySlug.get("very-long")?.excerpt ?? "";
    expect(long.endsWith("…")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(SALON_FOLIOS_EXCERPT_MAX + 1);
  });

  it("展厅回声只取可见作品的公开评论，最多五条，已删除不计", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "echo", displayName: "回声" });
    const visible = await seedFolio(db, authorId, { slug: "visible-work" });
    const hidden = await seedFolio(db, authorId, { slug: "hidden-work", revealed: 0 });
    const membersOnly = await seedFolio(db, authorId, {
      slug: "members-work",
      visibility: "members_only",
    });

    for (let index = 0; index < SALON_FOLIOS_ECHO_LIMIT + 1; index += 1) {
      await seedComment(db, {
        workId: visible.workId,
        displayName: `读者${index}`,
        contentHtml: `<p>评 ${index}</p>`,
        createdAt: isoAt(index * 60_000),
      });
    }
    await seedComment(db, {
      workId: hidden.workId,
      displayName: "盲审读者",
      contentHtml: "<p>不该出现</p>",
      createdAt: isoAt(99 * 60_000),
    });
    await seedComment(db, {
      workId: membersOnly.workId,
      displayName: "成员读者",
      contentHtml: "<p>仅成员可见</p>",
      createdAt: isoAt(98 * 60_000),
    });
    await seedComment(db, {
      workId: visible.workId,
      displayName: "已删除",
      contentHtml: "<p>已删除</p>",
      createdAt: isoAt(100 * 60_000),
      deletedAt: isoAt(101 * 60_000),
    });

    const guestView = await loadSalonFoliosView(db, GUEST, query());
    expect(guestView.echoes).toHaveLength(SALON_FOLIOS_ECHO_LIMIT);
    expect(guestView.echoes.every((echo) => echo.workSlug === "visible-work")).toBe(true);
    expect(guestView.echoes.map((echo) => echo.displayName)).not.toContain("已删除");

    const memberView = await loadSalonFoliosView(db, memberActor(), query());
    expect(memberView.echoes.map((echo) => echo.workSlug)).toContain("members-work");
    expect(memberView.echoes.map((echo) => echo.workSlug)).not.toContain("hidden-work");
  });

  it("账号发言采用实时昵称，署名和匿名回声保留原名，私密身份及剧透不进入回声栏", async () => {
    const db = await createFoliosDatabase();
    const userId = await seedUser(db, { username: "folio-owner" });
    await db.execute({
      sql: "UPDATE users SET public_profile_slug='one-profile', profile_nickname='新昵称' WHERE id=?",
      args: [userId],
    });
    const authorId = await seedAuthor(db, {
      slug: "echo-legacy",
      displayName: "署名",
      claimedByUserId: userId,
      linkVisibility: "strictly_isolated",
    });
    const { workId } = await seedFolio(db, authorId, { slug: "echo-nickname" });
    await seedComment(db, { workId, userId, displayName: "旧昵称" });
    await seedComment(db, { workId, userId, authorId, displayName: "署名" });
    await seedComment(db, { workId, userId, authorId, displayName: "匿名", isWorkAuthorAnon: 1 });
    await seedComment(db, {
      workId,
      userId,
      displayName: "剧透",
      hasHeimuSpoiler: 1,
      contentHtml: "<p>谜底</p>",
    });
    const view = await loadSalonFoliosView(db, GUEST, query());
    expect(view.entries[0]?.byline[0]).toMatchObject({
      displayName: "署名",
      profileSlug: "one-profile",
    });
    expect(view.echoes).toHaveLength(3);
    for (const name of ["新昵称", "署名"]) {
      expect(view.echoes.find((e) => e.displayName === name)?.badge?.slug).toBe("one-profile");
    }
    expect(view.echoes.find((e) => e.displayName === "匿名")).not.toHaveProperty("badge");
    expect(JSON.stringify(view)).not.toContain(userId);
    expect(JSON.stringify(view.echoes)).not.toContain("谜底");
  });

  it("已读/想读只统计公开点格子，私有标记不计数", async () => {
    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "marks", displayName: "记号" });
    const work = await seedFolio(db, authorId, { slug: "marked-work" });
    const readerA = await seedUser(db);
    const readerB = await seedUser(db);
    const readerC = await seedUser(db);

    await seedWorkMark(db, { userId: readerA, targetId: work.workId, readStatus: "done" });
    await seedWorkMark(db, { userId: readerB, targetId: work.workId, readStatus: "wish" });
    await seedWorkMark(db, {
      userId: readerC,
      targetId: work.workId,
      readStatus: "done",
      isPublic: 0,
    });

    const view = await loadSalonFoliosView(db, GUEST, query());
    expect(view.entries[0]?.doneCount).toBe(1);
    expect(view.entries[0]?.wishCount).toBe(1);
  });
});

describe("salon folios · 空态、预览与查询解析", () => {
  it("没有任何收录时 hasAny 为 false（首次空态）；预览最多四条", async () => {
    const empty = await createFoliosDatabase();
    const emptyAuthor = await seedAuthor(empty, { slug: "empty", displayName: "空" });
    await seedFolio(empty, emptyAuthor, { slug: "not-listed", listed: 0 });
    const emptyView = await loadSalonFoliosView(empty, GUEST, query());
    expect(emptyView.hasAny).toBe(false);
    expect(emptyView.entries).toHaveLength(0);

    const db = await createFoliosDatabase();
    const authorId = await seedAuthor(db, { slug: "preview", displayName: "预览" });
    for (let index = 0; index < 6; index += 1) {
      await seedFolio(db, authorId, { slug: `preview-${index}`, publishedAt: isoAt(index * 1000) });
    }
    const preview = await loadSalonFoliosPreview(db, GUEST);
    expect(preview.entries).toHaveLength(4);
    expect(preview.hasAny).toBe(true);
  });

  it("查询解析对非法值一律回落默认，motif 超长直接丢弃", async () => {
    expect(parseSalonFoliosQuery({})).toEqual(query());
    expect(
      parseSalonFoliosQuery({ view: "catalog", scope: "event", mode: "wip", sort: "updated" }),
    ).toEqual(query({ view: "catalog", scope: "event", mode: "wip", sort: "updated" }));

    const invalid = parseSalonFoliosQuery({
      view: "grid",
      scope: "nope",
      mode: "done",
      sort: "hot",
      motif: "x".repeat(SALON_FOLIOS_MOTIF_MAX_LENGTH + 1),
    });
    expect(invalid).toEqual(query());

    expect(parseSalonFoliosQuery({ motif: ["短诗", "ignored"] }).motif).toBe("短诗");
    expect(parseSalonFoliosQuery({ cursor: "abc" }).cursor).toBe("abc");
  });

  it("游标编解码可往返，篡改或跨排序会被拒绝", () => {
    const raw = encodeSalonFoliosCursor("published", "2026-12-01T00:00:00.000Z", "work-1");
    expect(decodeSalonFoliosCursor(raw, "published")).toEqual({
      sort: "published",
      sortValue: "2026-12-01T00:00:00.000Z",
      id: "work-1",
      seed: 0,
    });
    expect(decodeSalonFoliosCursor(raw, "updated")).toBeNull();
    expect(decodeSalonFoliosCursor("!!!", "published")).toBeNull();
    expect(
      decodeSalonFoliosCursor(
        Buffer.from("v1|published|not-a-date|work-1").toString("base64url"),
        "published",
      ),
    ).toBeNull();
  });

  it("纯文本投影对空串与实体安全", () => {
    expect(toSalonFolioPlainText("")).toBe("");
    expect(toSalonFolioPlainText("<p>&nbsp;&amp;&lt;</p>")).toBe("&<");
    expect(toSalonFolioPlainText("<p>甲 乙</p>")).toBe("甲 乙");
  });
});
