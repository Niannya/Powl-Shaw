/**
 * P3 — server-side discovery queries: `/` prologue, `/home`, `/wander`, `/search` directory.
 *
 * Each case opens a fresh migrated `:memory:` database; the pure loaders receive a
 * real client. Only deterministic data is seeded, so assertions can be exact.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  FOUNDED_YEAR,
  SEARCH_SORT_KEYS,
  type SearchFilterQueryDto,
  type SearchPageViewDto,
} from "@powlshaw/contracts";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { loadHomePageData } from "../apps/web/src/server/queries/home";
import { loadPrologueData } from "../apps/web/src/server/queries/prologue";
import {
  parseSearchFilter,
  searchDirectoryWorks,
} from "../apps/web/src/server/queries/search-directory";
import { loadWanderFragments } from "../apps/web/src/server/queries/wander";
import {
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedSiteSetting,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

const DAY = 86_400_000;

interface SeedEventExtraInput {
  id: string;
  slug: string;
  title: string;
  category?: "powlshaw_main" | "special_event";
  editionNumber?: number | null;
  status?: "prep" | "writing" | "review" | "talk" | "archived";
  coverNumeral?: string | null;
  createdAt?: string;
  writingDeadlineAt?: string | null;
}

async function seedEventExtra(client: LibsqlClient, input: SeedEventExtraInput): Promise<string> {
  await client.execute({
    sql: `INSERT INTO events
            (id, parent_event_id, slug, title, category, edition_number, round_code,
             status, blind_release_mode, cover_numeral, writing_deadline_at, created_at)
          VALUES (?, NULL, ?, ?, ?, ?, NULL, ?, 'immediate', ?, ?, ?)`,
    args: [
      input.id,
      input.slug,
      input.title,
      input.category ?? "powlshaw_main",
      input.editionNumber ?? null,
      input.status ?? "writing",
      input.coverNumeral ?? null,
      input.writingDeadlineAt ?? null,
      input.createdAt ?? P2_NOW,
    ],
  });
  return input.id;
}

interface SeedBulletinInput {
  id: string;
  authorUserId: string;
  bodyHtml?: string;
  detailHtml?: string | null;
  isPinned?: 0 | 1;
  publishedAt: string;
}

async function seedBulletin(client: LibsqlClient, input: SeedBulletinInput): Promise<string> {
  await client.execute({
    sql: `INSERT INTO bulletins
            (id, body_md, body_html, detail_markdown, detail_html, author_user_id,
             is_pinned, published_at, created_at)
          VALUES (?, '', ?, NULL, ?, ?, ?, ?, ?)`,
    args: [
      input.id,
      input.bodyHtml ?? "<p>公告</p>",
      input.detailHtml ?? null,
      input.authorUserId,
      input.isPinned ?? 0,
      input.publishedAt,
      input.publishedAt,
    ],
  });
  return input.id;
}

function filterOf(partial: Partial<SearchFilterQueryDto> = {}): SearchFilterQueryDto {
  return {
    query: "",
    includeTracks: [],
    excludeTracks: [],
    includeAuthorSlugs: [],
    excludeAuthorSlugs: [],
    includeTags: [],
    excludeTags: [],
    includeMotifTags: [],
    excludeMotifTags: [],
    editions: [],
    eventCategories: [],
    minWords: null,
    maxWords: null,
    sort: "published_desc",
    view: "table",
    page: 1,
    ...partial,
  };
}

function itemSlugs(page: SearchPageViewDto): string[] {
  return page.groups[0]?.items.flatMap((item) => ("slug" in item ? [item.slug] : [])) ?? [];
}

let handle: DatabaseHandle;
let client: LibsqlClient;

beforeEach(async () => {
  handle = await createP2Database();
  client = handle.client;
});

describe("loadPrologueData", () => {
  it("returns exactly the frozen DTO keys and no totals", async () => {
    const data = await loadPrologueData(client);
    expect(Object.keys(data).sort()).toEqual([
      "audioAssetKey",
      "copy",
      "epigraphPool",
      "foundedYear",
    ]);
    expect(JSON.stringify(data)).not.toMatch(/"total/i);
  });

  it("locks the founding year to 2017", async () => {
    const data = await loadPrologueData(client);
    expect(data.foundedYear).toBe(2017);
    expect(data.foundedYear).toBe(FOUNDED_YEAR);
  });

  it("falls back to the 12-sentence default pool when no setting exists", async () => {
    const data = await loadPrologueData(client);
    expect(data.epigraphPool.length).toBeGreaterThanOrEqual(1);
    expect(data.epigraphPool.length).toBeLessThanOrEqual(200);
    expect(data.epigraphPool).toHaveLength(12);
  });

  it("honours a valid custom epigraph pool and rejects malformed JSON", async () => {
    await seedSiteSetting(client, "prologue.epigraph_pool", ["一", "二", "三"]);
    expect((await loadPrologueData(client)).epigraphPool).toEqual(["一", "二", "三"]);

    await seedSiteSetting(client, "prologue.epigraph_pool", ["", 1]);
    expect((await loadPrologueData(client)).epigraphPool).toHaveLength(12);
  });

  it("keeps a safe audio asset key and nulls unsafe ones", async () => {
    await seedSiteSetting(client, "prologue.audio_asset_key", "/audio/prologue/theme.mp3");
    expect((await loadPrologueData(client)).audioAssetKey).toBe("/audio/prologue/theme.mp3");

    await seedSiteSetting(client, "prologue.audio_asset_key", "https://evil.example/x.mp3");
    expect((await loadPrologueData(client)).audioAssetKey).toBeNull();

    await seedSiteSetting(client, "prologue.audio_asset_key", null);
    expect((await loadPrologueData(client)).audioAssetKey).toBeNull();
  });

  it("applies only known site-copy overrides and ignores unknown keys", async () => {
    await seedSiteSetting(client, "site.copy_overrides", {
      "prologue.brandTitle": "破晓·改",
      "prologue.notAKey": "越界",
    });
    const copy = (await loadPrologueData(client)).copy;
    expect(copy.brandTitle).toBe("破晓·改");
    expect(Object.keys(copy)).not.toContain("notAKey");
    expect(copy.primaryActionLabel.length).toBeGreaterThan(0);
  });
});

describe("loadHomePageData", () => {
  async function seedHomeFixtures(nowMs = Date.parse(P2_NOW)): Promise<void> {
    const editorId = await seedUser(client, { id: "user-editor", username: "secret-editor-name" });
    const writerId = await seedUser(client, { id: "user-writer", username: "home-writer" });
    const authorA = await seedAuthor(client, {
      id: "author-a",
      slug: "su-wan",
      displayName: "苏晚",
      claimedByUserId: writerId,
    });
    const authorB = await seedAuthor(client, {
      id: "author-b",
      slug: "shen-zhou",
      displayName: "沈舟",
      claimedByUserId: writerId,
    });
    for (let index = 0; index < 14; index += 1) {
      const workId = await seedWork(client, {
        id: `work-recent-${index}`,
        slug: `recent-${index}`,
        title: `近作 ${index}`,
        subtitleHook: `近作钩子 ${index}`,
        motifTag: index === 0 ? "灯" : "",
        visibility: "published",
        initialPublishedAt: isoAt(-index * DAY),
        contentUpdatedAt: isoAt(-index * DAY),
      });
      await seedWorkAuthor(client, {
        workId,
        authorId: index % 2 === 0 ? authorA : authorB,
        isRevealed: 1,
      });
    }
    const nullDateWork = await seedWork(client, {
      id: "work-no-date",
      slug: "no-date",
      title: "无日期",
      visibility: "published",
      initialPublishedAt: null,
    });
    await client.execute({
      sql: "UPDATE works SET initial_published_at = NULL WHERE id = 'work-no-date'",
      args: [],
    });
    await seedWorkAuthor(client, { workId: nullDateWork, authorId: authorA, isRevealed: 1 });
    await seedWork(client, { id: "work-draft", slug: "draft-only", visibility: "draft" });
    await seedWork(client, {
      id: "work-members",
      slug: "members-only",
      visibility: "members_only",
      initialPublishedAt: isoAt(DAY),
    });

    await seedEventExtra(client, {
      id: "event-main-1",
      slug: "powlshaw-1",
      status: "archived",
      title: "第一期",
      editionNumber: 1,
      createdAt: "2024-02-01T00:00:00.000Z",
    });
    await seedEventExtra(client, {
      id: "event-main-2",
      slug: "powlshaw-2",
      status: "archived",
      title: "第二期",
      editionNumber: 2,
      createdAt: "2024-06-01T00:00:00.000Z",
    });
    await seedEventExtra(client, {
      id: "event-main-3",
      slug: "powlshaw-3",
      title: "第三期",
      editionNumber: 3,
      status: "writing",
      createdAt: "2025-06-01T00:00:00.000Z",
    });
    await seedEventExtra(client, {
      id: "event-main-4-archived",
      slug: "powlshaw-4",
      title: "第四期",
      editionNumber: 4,
      status: "archived",
      createdAt: "2025-09-01T00:00:00.000Z",
    });
    await seedEventExtra(client, {
      id: "event-special-2023a",
      slug: "special-a",
      status: "archived",
      title: "特别企划甲",
      category: "special_event",
      createdAt: "2023-05-01T00:00:00.000Z",
      writingDeadlineAt: "2023-06-01T00:00:00.000Z",
    });
    await seedEventExtra(client, {
      id: "event-special-2023b",
      slug: "special-b",
      status: "archived",
      title: "特别企划乙",
      category: "special_event",
      createdAt: "2023-09-01T00:00:00.000Z",
    });
    await seedEventExtra(client, {
      id: "event-special-2024",
      slug: "special-c",
      title: "特别企划丙",
      category: "special_event",
      createdAt: "2024-09-01T00:00:00.000Z",
    });

    await seedBulletin(client, {
      id: "bulletin-pinned-old",
      authorUserId: editorId,
      isPinned: 1,
      publishedAt: "2026-01-01T00:00:00.000Z",
      bodyHtml: "<p>旧置顶</p>",
    });
    await seedBulletin(client, {
      id: "bulletin-unpinned-new",
      authorUserId: editorId,
      publishedAt: "2026-03-01T00:00:00.000Z",
      bodyHtml: "<p>新公告</p>",
    });
    await seedBulletin(client, {
      id: "bulletin-pinned-new",
      authorUserId: editorId,
      isPinned: 1,
      publishedAt: "2026-02-01T00:00:00.000Z",
      bodyHtml: "<p>新置顶</p>",
      detailHtml: "<p>详细正文</p>",
    });
    void nowMs;
  }

  it("uses the featured special event for the cover when configured", async () => {
    await seedHomeFixtures();
    await seedSiteSetting(client, "home.featured_event_id", "event-special-2024");
    const home = await loadHomePageData(client);
    expect(home.cover.kind).toBe("special_event");
    expect(home.cover.eventSlug).toBe("special-c");
    expect(home.cover.numeral).toBe("2024");
    expect(home.cover.links.map((link) => link.href)).toContain("/events");
  });

  it("falls back to the newest non-archived main event", async () => {
    await seedHomeFixtures();
    const home = await loadHomePageData(client);
    expect(home.cover.kind).toBe("main_event");
    expect(home.cover.numeral).toBe("03");
    expect(home.cover.eventSlug).toBe("powlshaw-3");
    expect(home.cover.links.map((link) => link.href)).toContain("/powlshaw");
  });

  it("keeps the home links on the first round while its siblings are in preparation", async () => {
    await seedEventExtra(client, {
      id: "first",
      slug: "first",
      title: "第10届破晓",
      editionNumber: 10,
      status: "archived",
    });
    await client.execute("UPDATE events SET round_code='一轮',sort_order=0 WHERE id='first'");
    await seedEventExtra(client, {
      id: "next",
      slug: "next",
      title: "第10届破晓",
      editionNumber: 10,
      status: "prep",
    });
    await client.execute("UPDATE events SET round_code='二轮',sort_order=1 WHERE id='next'");
    const home = await loadHomePageData(client);
    expect(home.cover.eventSlug).toBe("first");
    expect(home.cover.links.map((link) => link.href)).toContain("/reviews/first");
  });

  it("renders the deterministic off-season cover when no event exists", async () => {
    const home = await loadHomePageData(client, Date.UTC(2026, 5, 1));
    expect(home.cover.kind).toBe("offseason_archive");
    expect(home.cover.numeral).toBe("2026");
    expect(home.cover.eventSlug).toBeNull();
    expect(home.cover.keywords).toEqual([]);
  });

  it("returns the latest 12 published works only", async () => {
    await seedHomeFixtures();
    const home = await loadHomePageData(client);
    expect(home.recentWorks).toHaveLength(12);
    const titles = home.recentWorks.map((item) => item.title);
    expect(titles[0]).toBe("近作 0");
    expect(titles[11]).toBe("近作 11");
    expect(titles).not.toContain("近作 12");
    expect(titles).not.toContain("无日期");
    expect(titles.some((title) => title.includes("draft"))).toBe(false);
  });

  it("preserves motifTag, signed bylines and never leaks usernames", async () => {
    await seedHomeFixtures();
    const home = await loadHomePageData(client);
    const first = home.recentWorks[0];
    expect(first?.motifTag).toBe("灯");
    expect(first?.tags).toEqual([]);
    expect(first?.bylines.kind).toBe("signed");
    const serialized = JSON.stringify(home.recentWorks);
    expect(serialized).toContain("苏晚");
    expect(serialized).not.toContain("secret-editor-name");
  });

  it("orders bulletins pinned first then newest, with detailHtml passthrough", async () => {
    await seedHomeFixtures();
    const home = await loadHomePageData(client);
    expect(home.bulletins.map((bulletin) => bulletin.bodyHtml)).toEqual([
      "<p>新置顶</p>",
      "<p>旧置顶</p>",
      "<p>新公告</p>",
    ]);
    expect(home.bulletins[0]?.isPinned).toBe(true);
    expect(home.bulletins[0]?.detailHtml).toBe("<p>详细正文</p>");
    expect(home.bulletins[1]?.detailHtml).toBeNull();
  });

  it("hides future-dated bulletins until their publish time", async () => {
    await seedHomeFixtures();
    await seedBulletin(client, {
      id: "bulletin-future",
      authorUserId: "user-editor",
      bodyHtml: "<p>尚未到点</p>",
      publishedAt: "2027-01-01T00:00:00.000Z",
    });
    const home = await loadHomePageData(client);
    expect(home.bulletins.map((bulletin) => bulletin.bodyHtml)).not.toContain("<p>尚未到点</p>");
  });

  it("lists only archived main-event editions in ascending order", async () => {
    await seedHomeFixtures();
    const home = await loadHomePageData(client);
    expect(home.chronicleEditions.map((edition) => edition.editionNumber)).toEqual([1, 2, 4]);
    expect(home.chronicleEditions.every((edition) => edition.href === "/powlshaw")).toBe(true);
    expect(home.chronicleEditions[0]?.year).toBe(2024);
  });

  it("groups archived special events by UTC year", async () => {
    await seedHomeFixtures();
    const home = await loadHomePageData(client);
    expect(home.chronicleSpecialYears).toEqual([{ year: 2023, eventCount: 2, href: "/events" }]);
  });

  it("exposes no total counters anywhere in the DTO", async () => {
    await seedHomeFixtures();
    const home = await loadHomePageData(client);
    expect(Object.keys(home).sort()).toEqual([
      "bulletins",
      "chronicleEditions",
      "chronicleSpecialYears",
      "colophon",
      "cover",
      "recentWorks",
    ]);
    expect(home.colophon.foundedYear).toBe(2017);
    expect(JSON.stringify(home)).not.toMatch(/"total/i);
  });
});

describe("loadWanderFragments", () => {
  const CONTENT = [
    "<p>第一段的第一句话足够长足够清晰。第二句话也同样足够长足够清楚。</p>",
    "<p>第二段里也有一句足够长的句子。再加一句同样足够长的收尾。</p>",
  ].join("");

  async function seedWanderFixtures(): Promise<void> {
    const writerId = await seedUser(client, {
      id: "user-wander-writer",
      username: "wander-writer",
    });
    const revealed = await seedAuthor(client, {
      id: "author-revealed",
      slug: "su-wan",
      displayName: "苏晚",
      claimedByUserId: writerId,
    });
    const hidden = await seedAuthor(client, {
      id: "author-hidden",
      slug: "hidden-shen",
      displayName: "沈舟",
    });
    const publicWork = await seedWork(client, {
      id: "work-public",
      slug: "public-quotes",
      title: "公开作品",
      visibility: "published",
      contentHtml: CONTENT,
      initialPublishedAt: isoAt(0),
    });
    await seedWorkAuthor(client, { workId: publicWork, authorId: revealed, isRevealed: 1 });

    const unrevealedWork = await seedWork(client, {
      id: "work-unrevealed",
      slug: "unrevealed",
      title: "未揭面",
      visibility: "published",
      contentHtml: CONTENT,
      initialPublishedAt: isoAt(-DAY),
    });
    await seedWorkAuthor(client, {
      workId: unrevealedWork,
      authorId: hidden,
      isRevealed: 0,
      stageAliasCode: "alias-hidden",
    });
    await seedWork(client, {
      id: "work-draft-wander",
      slug: "draft-wander",
      title: "草稿",
      visibility: "draft",
      contentHtml: CONTENT,
    });
    const membersWork = await seedWork(client, {
      id: "work-members-wander",
      slug: "members-wander",
      title: "会员",
      visibility: "members_only",
      contentHtml: CONTENT,
    });
    await seedWorkAuthor(client, { workId: membersWork, authorId: revealed, isRevealed: 1 });

    const mixedWork = await seedWork(client, {
      id: "work-mixed",
      slug: "mixed",
      title: "混合署名",
      visibility: "published",
      contentHtml: CONTENT,
      initialPublishedAt: isoAt(-2 * DAY),
    });
    await seedWorkAuthor(client, {
      workId: mixedWork,
      authorId: revealed,
      isRevealed: 1,
      stageAliasCode: "alias-shared",
    });
    await seedWorkAuthor(client, {
      workId: mixedWork,
      authorId: hidden,
      isRevealed: 0,
      stageAliasCode: "alias-shared",
    });

    const orphanWork = await seedWork(client, {
      id: "work-orphan",
      slug: "orphan",
      title: "无署名",
      visibility: "published",
      contentHtml: CONTENT,
    });
    void orphanWork;
  }

  it("only emits fragments from published works whose credits are all revealed", async () => {
    await seedWanderFixtures();
    const pool = await loadWanderFragments(client);
    expect(pool.fragments.length).toBeGreaterThanOrEqual(1);
    expect(pool.fragments.length).toBeLessThanOrEqual(3);
    expect(pool.fragments.every((fragment) => fragment.workSlug === "public-quotes")).toBe(true);
    const titles = new Set(pool.fragments.map((fragment) => fragment.sourceTitle));
    expect(titles).toEqual(new Set(["公开作品"]));
  });

  it("exposes only the revealed pen name and public work href", async () => {
    await seedWanderFixtures();
    const pool = await loadWanderFragments(client);
    for (const fragment of pool.fragments) {
      expect(fragment.kind).toBe("work_quote");
      expect(fragment.sourceAuthorLabel).toBe("苏晚");
      expect(fragment.sourceHref).toBe("/works/public-quotes");
      expect(fragment.text).not.toContain("<");
      expect(fragment.text.length).toBeGreaterThanOrEqual(12);
      expect(fragment.text.length).toBeLessThanOrEqual(120);
    }
  });

  it("builds stable, offset-addressable fragment ids without private identity", async () => {
    await seedWanderFixtures();
    const pool = await loadWanderFragments(client);
    for (const fragment of pool.fragments) {
      expect(fragment.fragmentId).toMatch(/^w:work-public:\d+:\d+-\d+$/);
      expect(fragment.fragmentId).not.toContain("author-revealed");
      expect(fragment.offsetEnd).toBeGreaterThan(fragment.offsetStart);
      expect(fragment.paragraphIndex).toBeGreaterThanOrEqual(0);
    }
  });

  it("is deterministic across calls", async () => {
    await seedWanderFixtures();
    const first = await loadWanderFragments(client);
    const second = await loadWanderFragments(client);
    expect(second).toEqual(first);
  });

  it("returns an empty pool when nothing qualifies", async () => {
    const pool = await loadWanderFragments(client);
    expect(pool).toEqual({ fragments: [] });
  });
});

describe("parseSearchFilter", () => {
  it("parses repeated and comma-separated include/exclude dimensions", () => {
    const params = new URLSearchParams();
    params.append("includeTrack", "literary");
    params.append("includeTracks", "fantasy,scifi");
    params.append("excludeTracks", "special");
    params.append("includeAuthor", "su-wan");
    params.append("excludeAuthor", "shen-zhou,liu-xi");
    params.append("includeTags", "灯,雪");
    params.append("excludeTags", "灰");
    params.append("includeMotifTags", "灯");
    params.append("excludeMotifTags", "霜");
    params.append("editions", "3,1");
    params.append("eventCategory", "special_event");
    params.append("minWords", "1000");
    params.append("maxWords", "8000");
    params.append("sort", "words_desc");
    params.append("view", "timeline");
    params.append("page", "2");
    params.append("q", "  破晓  ");
    const filter = parseSearchFilter(params);
    expect(filter.includeTracks).toEqual(["literary", "fantasy", "scifi"]);
    expect(filter.excludeTracks).toEqual(["special"]);
    expect(filter.includeAuthorSlugs).toEqual(["su-wan"]);
    expect(filter.excludeAuthorSlugs).toEqual(["shen-zhou", "liu-xi"]);
    expect(filter.includeTags).toEqual(["灯", "雪"]);
    expect(filter.excludeTags).toEqual(["灰"]);
    expect(filter.excludeMotifTags).toEqual(["霜"]);
    expect(filter.editions).toEqual([1, 3]);
    expect(filter.eventCategories).toEqual(["special_event"]);
    expect(filter.minWords).toBe(1000);
    expect(filter.maxWords).toBe(8000);
    expect(filter.sort).toBe("words_desc");
    expect(filter.view).toBe("timeline");
    expect(filter.page).toBe(2);
    expect(filter.query).toBe("破晓");
  });

  it("provides AO3-compatible defaults", () => {
    const filter = parseSearchFilter({});
    expect(filter).toEqual(filterOf());
    expect(SEARCH_SORT_KEYS).toContain(filter.sort);
    expect(filter.page).toBe(1);
  });

  it("ignores unknown keys and invalid enum/number values", () => {
    const filter = parseSearchFilter({
      sort: "alphabetical",
      view: "gallery",
      page: "-4",
      edition: "zero",
      includeTrack: "unknown",
      eventCategory: "meeting",
      mystery: "x",
    });
    expect(filter.sort).toBe("published_desc");
    expect(filter.view).toBe("table");
    expect(filter.page).toBe(1);
    expect(filter.editions).toEqual([]);
    expect(filter.includeTracks).toEqual([]);
    expect(filter.eventCategories).toEqual([]);
  });

  it("accepts the legacy single-track/author/tag keys", () => {
    const filter = parseSearchFilter({ track: "fantasy", author: "su-wan", tag: "灯" });
    expect(filter.includeTracks).toEqual(["fantasy"]);
    expect(filter.includeAuthorSlugs).toEqual(["su-wan"]);
    expect(filter.includeTags).toEqual(["灯"]);
  });
});

describe("searchDirectoryWorks", () => {
  async function seedSearchFixtures(): Promise<void> {
    await seedUser(client, { id: "user-reader", username: "reader" });
    await seedUser(client, { id: "user-private", username: "private-reader" });
    const authorA = await seedAuthor(client, {
      id: "author-a",
      slug: "author-a",
      displayName: "甲",
      claimedByUserId: "user-reader",
    });
    const authorB = await seedAuthor(client, {
      id: "author-b",
      slug: "author-b",
      displayName: "乙",
      claimedByUserId: "user-reader",
    });
    const authorC = await seedAuthor(client, {
      id: "author-c",
      slug: "author-c",
      displayName: "丙",
      claimedByUserId: "user-reader",
    });
    await seedEventExtra(client, {
      id: "event-ed3",
      slug: "powlshaw-3",
      title: "第三期",
      editionNumber: 3,
      status: "writing",
    });
    await seedEventExtra(client, {
      id: "event-ed1",
      slug: "special-1",
      title: "特别期",
      category: "special_event",
      editionNumber: 1,
    });
    await seedTrack(client, {
      id: "track-literary",
      eventId: "event-ed3",
      slug: "literary",
      name: "文学",
      trackVariant: "literary",
    });
    await seedTrack(client, {
      id: "track-fantasy",
      eventId: "event-ed3",
      slug: "fantasy",
      name: "幻想",
      trackVariant: "fantasy",
    });
    await seedTrack(client, {
      id: "track-fantasy-1",
      eventId: "event-ed1",
      slug: "fantasy",
      name: "幻想",
      trackVariant: "fantasy",
    });

    const lamp = await seedWork(client, {
      id: "work-lamp",
      slug: "work-lamp",
      title: "灯",
      motifTag: "灯",
      visibility: "published",
      wordCount: 5000,
      initialPublishedAt: "2026-01-01T00:00:00.000Z",
    });
    await seedWorkAuthor(client, { workId: lamp, authorId: authorA, isRevealed: 1 });
    await client.execute({
      sql: `INSERT INTO work_marks (id, user_id, target_type, target_id, tags_json, is_public, updated_at)
            VALUES ('mark-lamp-public', 'user-reader', 'work', ?, ?, 1, '2026-12-01T00:00:00.000Z'),
                   ('mark-lamp-private', 'user-private', 'work', ?, ?, 0, '2026-12-01T00:00:00.000Z')`,
      args: [lamp, JSON.stringify(["海", "灯下"]), lamp, JSON.stringify(["私密"])],
    });
    await seedSubmission(client, {
      id: "sub-lamp",
      eventId: "event-ed3",
      trackId: "track-literary",
      workId: lamp,
    });
    await client.execute({
      sql: "UPDATE event_submissions SET advancement_status = 'finalist', selected_keywords_json = ? WHERE id = 'sub-lamp'",
      args: [JSON.stringify(["灯", "雪"])],
    });

    const beta = await seedWork(client, {
      id: "work-beta",
      slug: "work-beta",
      title: "乙作",
      visibility: "published",
      wordCount: 1000,
      initialPublishedAt: "2026-02-01T00:00:00.000Z",
    });
    await seedWorkAuthor(client, {
      workId: beta,
      authorId: authorB,
      isRevealed: 0,
      stageAliasCode: "alias-b",
    });
    await seedSubmission(client, {
      id: "sub-beta",
      eventId: "event-ed1",
      trackId: "track-fantasy-1",
      workId: beta,
    });

    const gamma = await seedWork(client, {
      id: "work-gamma",
      slug: "work-gamma",
      title: "混合署名",
      visibility: "published",
      wordCount: 3000,
      initialPublishedAt: null,
    });
    await client.execute({
      sql: "UPDATE works SET initial_published_at = NULL WHERE id = 'work-gamma'",
      args: [],
    });
    await seedWorkAuthor(client, { workId: gamma, authorId: authorA, isRevealed: 1 });
    await seedWorkAuthor(client, {
      workId: gamma,
      authorId: authorB,
      isRevealed: 0,
      stageAliasCode: "alias-b",
    });
    await seedSubmission(client, {
      id: "sub-gamma",
      eventId: "event-ed3",
      trackId: "track-fantasy",
      workId: gamma,
    });

    await seedWork(client, {
      id: "work-draft-search",
      slug: "work-draft-search",
      visibility: "draft",
      motifTag: "灯",
      wordCount: 4000,
    });
    const members = await seedWork(client, {
      id: "work-members-search",
      slug: "work-members-search",
      visibility: "members_only",
      motifTag: "灯",
      wordCount: 4500,
      initialPublishedAt: "2026-04-01T00:00:00.000Z",
    });
    await seedWorkAuthor(client, { workId: members, authorId: authorA, isRevealed: 1 });

    const lonely = await seedWork(client, {
      id: "work-delta",
      slug: "work-delta",
      title: "丙作",
      visibility: "published",
      wordCount: 200,
      initialPublishedAt: "2026-03-01T00:00:00.000Z",
    });
    await seedWorkAuthor(client, { workId: lonely, authorId: authorC, isRevealed: 1 });
  }

  it("preserves custom track names through directory facets and filtering", async () => {
    await seedSearchFixtures();
    const { customTrackVariant, customTrackName, isTrackVariant } =
      await import("@powlshaw/contracts");
    const category = customTrackVariant("  非虚构,纪实 / 2026  ");
    expect(customTrackName(category)).toBe("非虚构,纪实 / 2026");
    expect(isTrackVariant("custom:%20")).toBe(false);
    expect(isTrackVariant("custom:%")).toBe(false);
    await client.execute({
      sql: "UPDATE event_tracks SET track_variant=? WHERE id='track-literary'",
      args: [category],
    });
    const page = await searchDirectoryWorks(client, parseSearchFilter({ includeTrack: category }));
    expect(page.facets.tracks).toEqual([category]);
    expect(itemSlugs(page)).toEqual(["work-lamp"]);
    expect(
      itemSlugs(await searchDirectoryWorks(client, parseSearchFilter({ excludeTrack: category }))),
    ).not.toContain("work-lamp");
    await client.execute(
      "UPDATE event_submissions SET advancement_status='withdrawn' WHERE id='sub-lamp'",
    );
    expect((await searchDirectoryWorks(client, filterOf())).facets.tracks).toEqual([]);
  });

  it("only exposes published works to the directory", async () => {
    await seedSearchFixtures();
    const page = await searchDirectoryWorks(client, filterOf());
    expect(page.totalCount).toBe(4);
    expect(itemSlugs(page).sort()).toEqual(["work-beta", "work-delta", "work-gamma", "work-lamp"]);
    expect(page.pageSize).toBe(50);
    expect(page.groups).toHaveLength(1);
    expect(page.groups[0]?.groupKey).toBe("works");
    expect(page.groups[0]?.groupLabel).toBe("作品");
    expect(page.hasIncludeExcludeConflict).toBe(false);
  });

  it("exposes members_only works only to the member audience", async () => {
    await seedSearchFixtures();
    const guest = await searchDirectoryWorks(client, filterOf());
    expect(itemSlugs(guest)).not.toContain("work-members-search");
    const member = await searchDirectoryWorks(client, filterOf(), { memberView: true });
    expect(itemSlugs(member)).toContain("work-members-search");
    expect(member.totalCount).toBe(guest.totalCount + 1);
  });

  it("filters by public reader tags separately from motif tags", async () => {
    await seedSearchFixtures();
    const tagged = await searchDirectoryWorks(client, filterOf({ includeTags: ["海"] }));
    expect(itemSlugs(tagged)).toEqual(["work-lamp"]);
    const excluded = await searchDirectoryWorks(client, filterOf({ excludeTags: ["海"] }));
    expect(itemSlugs(excluded)).not.toContain("work-lamp");
    const motif = await searchDirectoryWorks(client, filterOf({ includeMotifTags: ["灯"] }));
    expect(itemSlugs(motif)).toEqual(["work-lamp"]);
  });

  it("include_author requires every credit to have been revealed", async () => {
    await seedSearchFixtures();
    const page = await searchDirectoryWorks(client, filterOf({ includeAuthorSlugs: ["author-a"] }));
    expect(itemSlugs(page)).toEqual(["work-lamp"]);
    expect(page.totalCount).toBe(1);
  });

  it("exclude_author uses NOT EXISTS: an unrevealed credit cannot change the result", async () => {
    await seedSearchFixtures();
    const page = await searchDirectoryWorks(client, filterOf({ excludeAuthorSlugs: ["author-b"] }));
    // `author-b` only holds unrevealed credits, so excluding them is a no-op.
    expect(page.totalCount).toBe(4);
    expect(itemSlugs(page)).toContain("work-gamma");
    expect(itemSlugs(page)).toContain("work-beta");
  });

  it("exclude_author removes works with a revealed matching credit", async () => {
    await seedSearchFixtures();
    const page = await searchDirectoryWorks(client, filterOf({ excludeAuthorSlugs: ["author-c"] }));
    expect(page.totalCount).toBe(3);
    expect(itemSlugs(page)).not.toContain("work-delta");
  });

  it("exclude wins over include on the same author dimension", async () => {
    await seedSearchFixtures();
    const page = await searchDirectoryWorks(
      client,
      filterOf({ includeAuthorSlugs: ["author-a"], excludeAuthorSlugs: ["author-a"] }),
    );
    expect(page.hasIncludeExcludeConflict).toBe(true);
    expect(page.totalCount).toBe(3);
    expect(itemSlugs(page).sort()).toEqual(["work-beta", "work-delta", "work-gamma"]);
  });

  it("filters by edition, track and event category", async () => {
    await seedSearchFixtures();
    const edition = await searchDirectoryWorks(client, filterOf({ editions: [3] }));
    expect(itemSlugs(edition).sort()).toEqual(["work-gamma", "work-lamp"]);

    const fantasy = await searchDirectoryWorks(client, filterOf({ includeTracks: ["fantasy"] }));
    expect(itemSlugs(fantasy).sort()).toEqual(["work-beta", "work-gamma"]);

    const special = await searchDirectoryWorks(
      client,
      filterOf({ eventCategories: ["special_event"] }),
    );
    expect(itemSlugs(special)).toEqual(["work-beta"]);
  });

  it("keeps works visible when an event is removed or an entry withdrawn, without its facets or badge", async () => {
    await seedSearchFixtures();
    await client.execute("UPDATE events SET taken_down_at='2026-12-13' WHERE id='event-ed3'");
    await client.execute(
      "UPDATE event_submissions SET advancement_status='withdrawn' WHERE id='sub-beta'",
    );
    const hidden = await searchDirectoryWorks(client, filterOf({ sort: "edition_desc" }));
    expect(itemSlugs(hidden).sort()).toEqual([
      "work-beta",
      "work-delta",
      "work-gamma",
      "work-lamp",
    ]);
    expect(hidden.facets.editions).toEqual([]);
    expect(JSON.stringify(hidden.groups)).not.toMatch(/powlshaw-3|special-1/);
    for (const filter of [
      filterOf({ editions: [3] }),
      filterOf({ includeTracks: ["fantasy"] }),
      filterOf({ eventCategories: ["special_event"] }),
    ]) {
      expect((await searchDirectoryWorks(client, filter)).totalCount).toBe(0);
    }
    const home = await loadHomePageData(client);
    expect(JSON.stringify(home.recentWorks)).not.toMatch(/powlshaw-3|special-1/);
    await client.execute("UPDATE events SET taken_down_at=NULL WHERE id='event-ed3'");
    const visible = await searchDirectoryWorks(client, filterOf({ editions: [3] }));
    expect(itemSlugs(visible).sort()).toEqual(["work-gamma", "work-lamp"]);
    expect(visible.facets.editions).toEqual([3]);
  });

  it("filters motif tags and word ranges", async () => {
    await seedSearchFixtures();
    const lamp = await searchDirectoryWorks(client, filterOf({ includeMotifTags: ["灯"] }));
    expect(itemSlugs(lamp)).toEqual(["work-lamp"]);

    const notLamp = await searchDirectoryWorks(client, filterOf({ excludeMotifTags: ["灯"] }));
    expect(itemSlugs(notLamp).sort()).toEqual(["work-beta", "work-delta", "work-gamma"]);

    const ranged = await searchDirectoryWorks(client, filterOf({ minWords: 1000, maxWords: 3000 }));
    expect(itemSlugs(ranged).sort()).toEqual(["work-beta", "work-gamma"]);
  });

  it("sorts by words and by edition with nulls last", async () => {
    await seedSearchFixtures();
    const words = await searchDirectoryWorks(client, filterOf({ sort: "words_desc" }));
    expect(itemSlugs(words)).toEqual(["work-lamp", "work-gamma", "work-beta", "work-delta"]);

    const edition = await searchDirectoryWorks(client, filterOf({ sort: "edition_desc" }));
    expect(itemSlugs(edition)).toEqual(["work-gamma", "work-lamp", "work-beta", "work-delta"]);
  });

  it("paginates at 50 works per page", async () => {
    await seedSearchFixtures();
    const authorC = "author-c";
    for (let index = 0; index < 55; index += 1) {
      const workId = await seedWork(client, {
        id: `work-bulk-${index}`,
        slug: `bulk-${String(index).padStart(2, "0")}`,
        title: `批量 ${index}`,
        visibility: "published",
        wordCount: 100 + index,
        initialPublishedAt: isoAt(-index * 1000),
      });
      await seedWorkAuthor(client, { workId, authorId: authorC, isRevealed: 1 });
    }
    const first = await searchDirectoryWorks(client, filterOf({ page: 1 }));
    expect(first.totalCount).toBe(59);
    expect(first.groups[0]?.items).toHaveLength(50);
    const firstHead = first.groups[0]?.items[0];
    expect(firstHead !== undefined && "indexLabel" in firstHead ? firstHead.indexLabel : null).toBe(
      "01",
    );

    const second = await searchDirectoryWorks(client, filterOf({ page: 2 }));
    expect(second.groups[0]?.items).toHaveLength(9);
    const secondHead = second.groups[0]?.items[0];
    expect(
      secondHead !== undefined && "indexLabel" in secondHead ? secondHead.indexLabel : null,
    ).toBe("51");
  });

  it("derives facets from published data only", async () => {
    await seedSearchFixtures();
    const page = await searchDirectoryWorks(client, filterOf());
    expect(page.facets.editions).toEqual([3, 1]);
    expect(page.facets.authors.map((author) => author.slug).sort()).toEqual([
      "author-a",
      "author-c",
    ]);
    expect(page.facets.tags).toEqual(["海", "灯下"]);
    expect(page.facets.motifTags).toEqual(["灯"]);
  });
});
