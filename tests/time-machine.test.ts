import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "../packages/db/src/client.ts";
import { evaluateGate } from "../apps/web/src/server/proxy/gate.ts";
import {
  formatChineseDate,
  formatChineseEditionNumber,
  loadPastCategoryArchive,
  loadPastHomeFeed,
  loadPastMonthlyArchive,
  loadPastPostDetail,
} from "../apps/web/src/server/queries/time-machine.ts";
import { createP2Database, seedAuthor, seedUser } from "./helpers/p2-db.ts";

describe("Time Machine (/past) real-time taxonomy, blind safety & read-only gate", () => {
  let db: DatabaseHandle;

  beforeAll(async () => {
    db = await createP2Database();
    const c = db.client;
    const now = "2026-12-10T10:00:00.000Z";

    const userId = await seedUser(c, { username: "retro_tester" });
    const authorA = await seedAuthor(c, {
      slug: "author-alpha",
      displayName: "林间星",
      claimedByUserId: userId,
    });
    const authorSecret = await seedAuthor(c, {
      slug: "author-secret",
      displayName: "绝密真身笔名",
      claimedByUserId: userId,
    });

    // 1. Single-round main edition (4th) + friendship event attached to 4th
    await c.execute({
      sql: `INSERT INTO events (id, slug, title, category, edition_number, status, sort_order, created_at)
            VALUES ('ev-main-4', 'legacy-4', '第4届破晓', 'powlshaw_main', 4, 'archived', 1, '2021-02-24T00:00:00.000Z')`,
      args: [],
    });
    await c.execute({
      sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, sort_order)
            VALUES ('tr-4-scifi', 'ev-main-4', 'scifi', '科幻组', 'scifi', 1),
                   ('tr-4-fantasy', 'ev-main-4', 'fantasy', '奇幻组', 'fantasy', 2)`,
      args: [],
    });
    await c.execute({
      sql: `INSERT INTO events (id, slug, title, category, edition_number, status, sort_order, created_at)
            VALUES ('ev-friend-4', 'legacy-4-friendship', '第4届破晓友谊赛', 'special_event', 4, 'archived', 2, '2021-05-01T00:00:00.000Z')`,
      args: [],
    });
    await c.execute({
      sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, sort_order)
            VALUES ('tr-friend-4', 'ev-friend-4', 'special', '活动文集', 'special', 1)`,
      args: [],
    });

    // 2. Multi-round main edition (11th) with active blind round
    await c.execute({
      sql: `INSERT INTO events (id, slug, title, category, edition_number, round_code, status, capabilities_config_json, sort_order, created_at)
            VALUES ('ev-main-11-r1', 'ps-11-r1', '第11届破晓 · 第一轮', 'powlshaw_main', 11, 'r1', 'review', '{"visibilityMode":"stage_anonymous"}', 1, '2026-11-01T00:00:00.000Z'),
                   ('ev-main-11-r2', 'ps-11-r2', '第11届破晓 · 第二轮', 'powlshaw_main', 11, 'r2', 'archived', '{"visibilityMode":"public_signed"}', 2, '2026-12-01T00:00:00.000Z')`,
      args: [],
    });
    await c.execute({
      sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, sort_order)
            VALUES ('tr-11-r1-lit', 'ev-main-11-r1', 'literary', '新月', 'literary', 1),
                   ('tr-11-r2-lit', 'ev-main-11-r2', 'literary', '新月', 'literary', 1)`,
      args: [],
    });

    // 3. D91 multi-round special event + taken-down event
    await c.execute({
      sql: `INSERT INTO events (id, slug, title, category, status, sort_order, created_at)
            VALUES ('ev-spec-parent', 'pawlkmon-go', 'PawlkMon Go', 'special_event', 'archived', 1, '2026-08-01T00:00:00.000Z')`,
      args: [],
    });
    await c.execute({
      sql: `INSERT INTO events (id, parent_event_id, slug, title, category, round_code, status, sort_order, created_at)
            VALUES ('ev-spec-r1', 'ev-spec-parent', 'pawlkmon-go-r1', '第一轮', 'special_event', 'r1', 'archived', 1, '2026-08-02T00:00:00.000Z')`,
      args: [],
    });
    await c.execute({
      sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, sort_order)
            VALUES ('tr-spec-r1', 'ev-spec-r1', 'special', '活动文集', 'special', 1)`,
      args: [],
    });
    await c.execute({
      sql: `INSERT INTO events (id, slug, title, category, status, taken_down_at, sort_order, created_at)
            VALUES ('ev-taken-down', 'secret-hidden-event', '已撤下活动', 'special_event', 'archived', '2026-12-05T00:00:00.000Z', 1, '2026-07-01T00:00:00.000Z')`,
      args: [],
    });
    await c.execute({
      sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, sort_order)
            VALUES ('tr-taken-down', 'ev-taken-down', 'special', '活动文集', 'special', 1)`,
      args: [],
    });

    // 4. Works: published (scifi, friendship, blind, multi-chapter standalone, special round), plus non-public works
    await c.execute({
      sql: `INSERT INTO works (id, slug, title, subtitle_hook, structure_mode, content_html, word_count, visibility, initial_published_at, created_at)
            VALUES ('w-4-scifi', 'star-train', '星际列车', '关于旧铁轨', 'single', '<p>这是第四届科幻组的旧站作品正文。</p>', 1200, 'published', '2021-02-25T10:00:00.000Z', '2021-02-25T10:00:00.000Z'),
                   ('w-4-friend', 'friend-tea', '友谊茶室', '', 'single', '<p>第四届友谊赛作品。</p>', 800, 'published', '2021-05-05T10:00:00.000Z', '2021-05-05T10:00:00.000Z'),
                   ('w-11-blind', 'blind-echo', '盲审回声', '', 'single', '<p>这是一篇尚在盲审期的作品。</p>', 1500, 'published', '2026-11-15T10:00:00.000Z', '2026-11-15T10:00:00.000Z'),
                   ('w-spec-r1', 'pocket-isle', '袖珍群岛', '', 'single', '<p>多轮特别活动作品。</p>', 900, 'published', '2026-08-10T10:00:00.000Z', '2026-08-10T10:00:00.000Z'),
                   ('w-standalone', 'folio-chronicle', '无归属长篇', '独立公开稿', 'multi_chapter', '', 2400, 'published', '2026-12-09T10:00:00.000Z', '2026-12-09T10:00:00.000Z'),
                   ('w-draft', 'secret-draft', '未公开草稿', '', 'single', '<p>不应出现在旧站。</p>', 500, 'draft', NULL, ?),
                   ('w-members', 'members-story', '仅社员可见', '', 'single', '<p>社员专属正文。</p>', 500, 'members_only', ?, ?),
                   ('w-sealed', 'sealed-entry', '封存稿件', '', 'single', '<p>封存密文。</p>', 500, 'submitted_sealed', NULL, ?)`,
      args: [now, now, now, now],
    });

    // Multi-chapter rows for w-standalone (2 published, 1 draft)
    await c.execute({
      sql: `INSERT INTO work_chapters (id, work_id, slug, title, sort_order, content_html, word_count, visibility, created_at, updated_at)
            VALUES ('ch-1', 'w-standalone', 'ch-01', '第一章 · 启程', 1, '<p>第一章公开正文。</p>', 1200, 'published', ?, ?),
                   ('ch-2', 'w-standalone', 'ch-02', '第二章 · 折返', 2, '<p>第二章公开正文。</p>', 1200, 'published', ?, ?),
                   ('ch-3', 'w-standalone', 'ch-03', '第三章 · 秘密草稿', 3, '<p>第三章绝不可见。</p>', 900, 'draft', ?, ?)`,
      args: [now, now, now, now, now, now],
    });

    // Authors / credits (w-11-blind is unrevealed!)
    await c.execute({
      sql: `INSERT INTO work_authors (id, work_id, author_id, sort_order, role, stage_alias_code, is_revealed)
            VALUES ('wa-1', 'w-4-scifi', ?, 0, 'owner', NULL, 1),
                   ('wa-2', 'w-4-friend', ?, 0, 'owner', NULL, 1),
                   ('wa-3', 'w-11-blind', ?, 0, 'owner', '#W11-BLIND', 0),
                   ('wa-4', 'w-spec-r1', ?, 0, 'owner', NULL, 1),
                   ('wa-5', 'w-standalone', ?, 0, 'owner', NULL, 1)`,
      args: [authorA, authorA, authorSecret, authorA, authorA],
    });

    // Submissions
    await c.execute({
      sql: `INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at)
            VALUES ('sub-1', 'ev-main-4', 'tr-4-scifi', 'w-4-scifi', '2021-02-25T00:00:00.000Z'),
                   ('sub-2', 'ev-friend-4', 'tr-friend-4', 'w-4-friend', '2021-05-05T00:00:00.000Z'),
                   ('sub-3', 'ev-main-11-r1', 'tr-11-r1-lit', 'w-11-blind', '2026-11-15T00:00:00.000Z'),
                   ('sub-4', 'ev-spec-r1', 'tr-spec-r1', 'w-spec-r1', '2026-08-10T00:00:00.000Z'),
                   ('sub-5', 'ev-taken-down', 'tr-taken-down', 'w-standalone', '2026-07-10T00:00:00.000Z')`,
      args: [],
    });

    // Public nested comments + soft-deleted comment + comment on non-public work
    await c.execute({
      sql: `INSERT INTO comments (id, work_id, display_name, parent_comment_id, content_html, deleted_at, created_at)
            VALUES ('cm-1', 'w-4-scifi', '老社员甲', NULL, '<p>当年看这篇很震撼！</p>', NULL, '2021-02-26T00:00:00.000Z'),
                   ('cm-2', 'w-4-scifi', '老社员乙', 'cm-1', '<p>同感，火车意象极佳。</p>', NULL, '2021-02-26T01:00:00.000Z'),
                   ('cm-3', 'w-4-scifi', '已删评论者', NULL, '<p>已删除不可见</p>', '2021-03-01T00:00:00.000Z', '2021-02-27T00:00:00.000Z'),
                   ('cm-4', 'w-members', '社员留言', NULL, '<p>不应出现在旧站近期评论</p>', NULL, '2026-12-10T00:00:00.000Z')`,
      args: [],
    });
  });

  afterAll(() => {
    db.client.close();
  });

  it("formats Chinese edition numerals and dates accurately", () => {
    expect(formatChineseEditionNumber(4)).toBe("四");
    expect(formatChineseEditionNumber(10)).toBe("十");
    expect(formatChineseEditionNumber(11)).toBe("十一");
    expect(formatChineseEditionNumber(20)).toBe("二十");
    expect(formatChineseDate("2021-02-25T10:00:00.000Z")).toBe("2021年2月25日");
    expect(formatChineseDate(null)).toBeNull();
  });

  it("maps live editions, multi-round events, friendships, and standalone works onto the legacy category tree", async () => {
    const { sidebar, feed } = await loadPastHomeFeed(db.client, {
      nowIso: "2026-12-12T00:00:00.000Z",
    });

    // Only the 5 published works appear; draft/members_only/submitted_sealed are excluded.
    expect(feed.posts.map((p) => p.slug).sort()).toEqual([
      "blind-echo",
      "folio-chronicle",
      "friend-tea",
      "pocket-isle",
      "star-train",
    ]);

    // Taken-down event is omitted from categories; standalone work whose only submission
    // was to a taken-down event automatically falls into `未分类`.
    expect(sidebar.categories.some((c) => c.name === "已撤下活动")).toBe(false);
    expect(sidebar.uncategorizedNode.slug).toBe("uncategorized");
    expect(sidebar.uncategorizedNode.count).toBe(1);

    // 4th edition attaches tracks + legacy-4-friendship under `友谊赛`
    const ed4 = sidebar.mainEditions.find((c) => c.slug === "powlshaw-4");
    expect(ed4?.name).toBe("第四届“破晓”征文");
    expect(ed4?.count).toBe(2);
    expect(ed4?.children.map((c) => c.name)).toEqual(["科幻组", "奇幻组", "友谊赛"]);

    // 11th edition builds 3-level tree: edition -> round -> track
    const ed11 = sidebar.mainEditions.find((c) => c.slug === "powlshaw-11");
    expect(ed11?.name).toBe("第十一届“破晓”征文");
    expect(ed11?.children[0]?.name).toBe("第一轮");
    expect(ed11?.children[0]?.children[0]?.name).toBe("新月");
    expect(ed11?.children[0]?.children[0]?.count).toBe(1);

    // D91 multi-round special event builds parent -> round child
    const pawlkmon = sidebar.specialEvents.find((c) => c.slug === "event-pawlkmon-go");
    expect(pawlkmon?.count).toBe(1);
    expect(pawlkmon?.children.map((c) => c.name)).toEqual(["第一轮"]);

    // Category drill-down works at root, round, and track levels
    const { view: friendView } = await loadPastCategoryArchive(db.client, [
      "powlshaw-4",
      "friendship",
    ]);
    expect(friendView?.feed.posts.map((p) => p.slug)).toEqual(["friend-tea"]);
  });

  it("enforces D48/D54 blind safety on bylines, dates, monthly archives, and search", async () => {
    const { feed, sidebar } = await loadPastHomeFeed(db.client, {
      nowIso: "2026-12-12T00:00:00.000Z",
    });

    const blindPost = feed.posts.find((p) => p.slug === "blind-echo");
    expect(blindPost?.isBlind).toBe(true);
    expect(blindPost?.byline).toBe("#W11-BLIND");
    expect(blindPost?.byline).not.toContain("绝密真身笔名");
    expect(blindPost?.dateLabel).toBeNull();
    expect(blindPost?.publishedAt).toBeNull();

    // Blind work's submission month (2026-11) must NOT appear in monthly archives
    expect(sidebar.archives.some((a) => a.year === 2026 && a.month === 11)).toBe(false);
    const novArchive = await loadPastMonthlyArchive(db.client, 2026, 11, {
      nowIso: "2026-12-12T00:00:00.000Z",
    });
    expect(novArchive.feed.posts).toEqual([]);

    // Searching unrevealed author's real pen name must NEVER match blind work
    const leakSearch = await loadPastHomeFeed(db.client, {
      query: "绝密真身笔名",
      nowIso: "2026-12-12T00:00:00.000Z",
    });
    expect(leakSearch.feed.posts).toEqual([]);

    // Searching revealed pen name finds revealed works
    const validSearch = await loadPastHomeFeed(db.client, {
      query: "林间星",
      nowIso: "2026-12-12T00:00:00.000Z",
    });
    expect(validSearch.feed.posts.some((p) => p.slug === "star-train")).toBe(true);
    expect(validSearch.feed.posts.some((p) => p.slug === "blind-echo")).toBe(false);
  });

  it("renders multi-chapter published chapters only and preserves nested non-deleted comments", async () => {
    const { post: multi } = await loadPastPostDetail(db.client, "folio-chronicle", {
      chapterSlug: "ch-02",
    });
    expect(multi?.chapters.map((ch) => ch.slug)).toEqual(["ch-01", "ch-02"]);
    expect(multi?.activeChapterSlug).toBe("ch-02");
    expect(multi?.contentHtml).toContain("第二章公开正文");

    // Requesting a draft chapter falls back to first published chapter
    const { post: multiFallback } = await loadPastPostDetail(db.client, "folio-chronicle", {
      chapterSlug: "ch-03",
    });
    expect(multiFallback?.activeChapterSlug).toBe("ch-01");
    expect(multiFallback?.contentHtml).not.toContain("第三章绝不可见");

    // Nested public comments preserved; soft-deleted excluded; non-public work recent comments excluded
    const { post: scifi, sidebar } = await loadPastPostDetail(db.client, "star-train");
    expect(scifi?.commentCount).toBe(2);
    expect(scifi?.comments).toHaveLength(1);
    expect(scifi?.comments[0]?.displayName).toBe("老社员甲");
    expect(scifi?.comments[0]?.replies).toHaveLength(1);
    expect(scifi?.comments[0]?.replies[0]?.displayName).toBe("老社员乙");
    expect(sidebar.recentComments.some((cm) => cm.postSlug === "members-story")).toBe(false);
  });

  it("enforces first-byte 404 and noindex in proxy gate for non-published /past/post slugs", async () => {
    const nowSeconds = Math.floor(Date.parse("2026-12-12T00:00:00.000Z") / 1000);
    const homeGate = await evaluateGate({
      client: db.client,
      pathname: "/past",
      sessionToken: null,
      nowSeconds,
    });
    expect(homeGate.kind).toBe("pass");
    if (homeGate.kind === "pass") expect(homeGate.noindex).toBe(true);

    const pubPostGate = await evaluateGate({
      client: db.client,
      pathname: "/past/post/star-train",
      sessionToken: null,
      nowSeconds,
    });
    expect(pubPostGate.kind).toBe("pass");
    if (pubPostGate.kind === "pass") expect(pubPostGate.noindex).toBe(true);

    for (const blockedSlug of ["secret-draft", "members-story", "sealed-entry", "does-not-exist"]) {
      const decision = await evaluateGate({
        client: db.client,
        pathname: `/past/post/${blockedSlug}`,
        sessionToken: null,
        nowSeconds,
      });
      expect(decision.kind, blockedSlug).toBe("deny");
      if (decision.kind === "deny") {
        expect(decision.status).toBe(404);
        expect(decision.noindex).toBe(true);
      }
    }
  });
});
