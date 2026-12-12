/**
 * P3 — sitemap opt-in rows and RSS 2.0 feeds (`/feed.xml`, `/salon/feed.xml`,
 * `/authors/:slug/feed.xml`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { getDatabase } from "../apps/web/src/server/db";
import { GET as authorFeedRoute } from "../apps/web/src/app/api/feed/authors/[slug]/route";
import { GET as salonFeedRoute } from "../apps/web/src/app/api/feed/salon/route";
import { GET as worksFeedRoute } from "../apps/web/src/app/api/feed/works/route";
import {
  escapeXml,
  loadAuthorFeed,
  loadSalonFeed,
  loadWorksFeed,
  renderRssFeed,
  rssResponse,
  RSS_CACHE_CONTROL,
} from "../apps/web/src/server/seo/feed";
import { getSitemapEntries, loadSitemapEntries } from "../apps/web/src/server/seo/sitemap";
import {
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedSalonPost,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/seo/feed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../apps/web/src/server/seo/feed")>();
  return {
    ...actual,
    getWorksFeedCached: async () => actual.loadWorksFeed(client, ORIGIN),
    getSalonFeedCached: async () => actual.loadSalonFeed(client, ORIGIN),
    getAuthorFeedCached: async (slug: string) => actual.loadAuthorFeed(client, ORIGIN, slug),
  };
});

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const dbMock = vi.mocked(getDatabase);
const ORIGIN = "https://powlshaw.com";
const PUBDATE = "Tue, 01 Dec 2026 00:00:00 GMT";

let handle: DatabaseHandle;
let client: LibsqlClient;

beforeEach(async () => {
  handle = await createP2Database();
  client = handle.client;
  dbMock.mockReset();
  dbMock.mockResolvedValue(handle);
});

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function statics(entries: Awaited<ReturnType<typeof loadSitemapEntries>>): string[] {
  return entries
    .slice(0, 5)
    .map((entry) => new URL(entry.url).pathname)
    .sort();
}

describe("renderRssFeed", () => {
  it("escapes all five XML metacharacters", () => {
    expect(escapeXml(`& < > " '`)).toBe("&amp; &lt; &gt; &quot; &apos;");
    expect(escapeXml("A&B")).toBe("A&amp;B");
    expect(escapeXml("&amp;")).toBe("&amp;amp;");
  });

  it("emits a valid RSS 2.0 channel with a self atom link", () => {
    const xml = renderRssFeed({
      title: "破晓 · 新作",
      description: "最新作品",
      siteUrl: ORIGIN,
      selfPath: "/feed.xml",
      lastBuildDate: new Date(P2_NOW),
      items: [
        {
          title: "灯",
          link: "/works/lamp",
          description: "灯 & 雪",
          pubDate: "2026-12-01T00:00:00.000Z",
          authorLabel: "苏晚",
        },
      ],
    });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<rss version="2.0"');
    expect(xml).toContain('xmlns:atom="http://www.w3.org/2005/Atom"');
    expect(xml).toContain('<atom:link href="https://powlshaw.com/feed.xml" rel="self"');
    expect(xml).toContain("<title>破晓 · 新作</title>");
    expect(xml).toContain("<link>https://powlshaw.com/</link>");
    expect(xml).toContain("<link>https://powlshaw.com/works/lamp</link>");
    expect(xml).toContain(`<pubDate>${PUBDATE}</pubDate>`);
    expect(xml).toContain("灯 &amp; 雪");
    expect(xml).toContain("<dc:creator>苏晚</dc:creator>");
    expect(xml).not.toContain("<![CDATA[");
  });

  it("keeps absolute item links and omits invalid dates", () => {
    const xml = renderRssFeed({
      title: "t",
      description: "d",
      siteUrl: `${ORIGIN}/`,
      selfPath: "feed.xml",
      items: [{ title: "x", link: "https://example.test/x", description: "y", pubDate: "nope" }],
    });
    expect(xml).toContain("<link>https://example.test/x</link>");
    expect(xml).toContain('href="https://powlshaw.com/feed.xml"');
    expect(xml).not.toContain("<pubDate>");
  });

  it("sets a public, non-private cache header", () => {
    const response = rssResponse("<rss/>");
    expect(response.headers.get("Content-Type")).toBe("application/rss+xml; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe(RSS_CACHE_CONTROL);
    expect(RSS_CACHE_CONTROL).toBe("public, s-maxage=600, stale-while-revalidate=3600");
    expect(response.headers.get("Cache-Control")).not.toContain("private");
  });
});

describe("works feed", () => {
  async function seedWorksFeed(): Promise<void> {
    const writerId = await seedUser(client, { id: "user-feed-writer", username: "feed-writer" });
    const author = await seedAuthor(client, {
      id: "author-feed",
      slug: "su-wan",
      displayName: "苏晚",
      claimedByUserId: writerId,
    });
    const hidden = await seedAuthor(client, {
      id: "author-hidden-feed",
      slug: "hidden",
      displayName: "隐秘笔名",
    });
    for (let index = 0; index < 35; index += 1) {
      const workId = await seedWork(client, {
        id: `work-feed-${index}`,
        slug: `feed-${String(index).padStart(2, "0")}`,
        title: `作品 ${index}`,
        subtitleHook: index === 0 ? "灯 & 雪" : `钩子 ${index}`,
        visibility: "published",
        initialPublishedAt: isoAt(-index * 86_400_000),
      });
      await seedWorkAuthor(client, { workId, authorId: author, isRevealed: 1 });
    }
    const noHook = await seedWork(client, {
      id: "work-feed-nohook",
      slug: "feed-no-hook",
      title: "无钩子",
      visibility: "published",
      contentHtml: "<p>正文开篇足够长足以作为摘要。</p>",
      initialPublishedAt: isoAt(-3_600_000),
    });
    await seedWorkAuthor(client, { workId: noHook, authorId: author, isRevealed: 1 });
    const unrevealed = await seedWork(client, {
      id: "work-feed-unrevealed",
      slug: "feed-unrevealed",
      title: "未揭面",
      visibility: "published",
      initialPublishedAt: isoAt(-7_200_000),
    });
    await seedWorkAuthor(client, {
      workId: unrevealed,
      authorId: hidden,
      isRevealed: 0,
      stageAliasCode: "alias-hidden",
    });
    await seedWork(client, {
      id: "work-feed-draft",
      slug: "feed-draft",
      visibility: "draft",
      initialPublishedAt: isoAt(0),
    });
    const membersWork = await seedWork(client, {
      id: "work-feed-members",
      slug: "feed-members",
      visibility: "members_only",
      initialPublishedAt: isoAt(0),
    });
    await seedWorkAuthor(client, { workId: membersWork, authorId: author, isRevealed: 1 });
    const sealed = await seedWork(client, {
      id: "work-feed-sealed",
      slug: "feed-sealed",
      visibility: "submitted_sealed",
      initialPublishedAt: isoAt(0),
    });
    await seedWorkAuthor(client, { workId: sealed, authorId: author, isRevealed: 1 });
  }

  it("caps at 30 items and excludes every non-published visibility", async () => {
    await seedWorksFeed();
    const xml = await loadWorksFeed(client, ORIGIN);
    expect(occurrences(xml, "<item>")).toBe(30);
    expect(xml).toContain("<title>破晓 · 新作</title>");
    expect(xml).toContain("/works/feed-00");
    expect(xml).not.toContain("/works/feed-draft");
    expect(xml).not.toContain("/works/feed-members");
    expect(xml).not.toContain("/works/feed-sealed");
    expect(xml).not.toContain("<![CDATA[");
  });

  it("uses the subtitle hook, escapes it, and falls back to plain excerpt", async () => {
    await seedWorksFeed();
    const xml = await loadWorksFeed(client, ORIGIN);
    expect(xml).toContain("灯 &amp; 雪");
    const noHookItem = xml.slice(xml.indexOf("/works/feed-no-hook"));
    expect(noHookItem).toContain("正文开篇足够长足以作为摘要。");
    expect(xml).not.toContain("&lt;p&gt;正文");
  });

  it("prints only revealed author labels and never usernames", async () => {
    await seedWorksFeed();
    const xml = await loadWorksFeed(client, ORIGIN);
    expect(xml).toContain("<dc:creator>苏晚</dc:creator>");
    expect(xml).toContain("<dc:creator>匿名</dc:creator>");
    expect(xml).not.toContain("隐秘笔名");
    expect(xml).not.toContain("user-");
  });

  it("serves the route with the public RSS cache header", async () => {
    await seedWorksFeed();
    const response = await worksFeedRoute();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/rss+xml; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe(RSS_CACHE_CONTROL);
    expect(await response.text()).toContain('<rss version="2.0"');
  });
});

describe("salon feed", () => {
  async function seedSalonFeed(): Promise<void> {
    const user = await seedUser(client, { id: "user-salon", username: "private-user" });
    await seedSalonPost(client, {
      id: "post-note",
      userId: user,
      displayName: "苏晚",
      channel: "notes",
      bodyHtml: "<p>一条公开随记。</p>",
      visibility: "public",
      createdAt: "2026-12-02T00:00:00.000Z",
    });
    // `seedSalonPost` treats a null title as "use the default", so clear it explicitly.
    await client.execute("UPDATE salon_posts SET title = NULL WHERE id = 'post-note'");
    const authorId = await seedAuthor(client, {
      slug: "salon-pen",
      claimedByUserId: user,
      displayName: "沈舟",
    });
    await client.execute({
      sql: "UPDATE users SET profile_nickname='新昵称' WHERE id=?",
      args: [user],
    });
    await seedSalonPost(client, {
      id: "post-thread",
      authorId,
      userId: user,
      displayName: "沈舟",
      channel: "threads",
      title: "公开长评",
      bodyHtml: "<p>长评正文。</p>",
      visibility: "public",
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    await seedSalonPost(client, {
      id: "post-members",
      userId: user,
      displayName: "会员",
      channel: "notes",
      title: "会员帖",
      bodyHtml: "<p>会员内容。</p>",
      visibility: "members_only",
      createdAt: "2026-12-03T00:00:00.000Z",
    });
    await seedSalonPost(client, {
      id: "post-deleted",
      userId: user,
      displayName: "已删",
      channel: "notes",
      title: "已删帖",
      bodyHtml: "<p>已删内容。</p>",
      visibility: "public",
      deletedAt: "2026-12-04T00:00:00.000Z",
      createdAt: "2026-12-04T00:00:00.000Z",
    });
  }

  it("lists only public, non-deleted posts with notes anchors and thread permalinks", async () => {
    await seedSalonFeed();
    const xml = await loadSalonFeed(client, ORIGIN);
    expect(xml).toContain("<title>破晓 · 展厅</title>");
    expect(xml).toContain("<dc:creator>新昵称</dc:creator>");
    expect(xml).toContain("<dc:creator>沈舟</dc:creator>");
    expect(xml).not.toContain("<dc:creator>苏晚</dc:creator>");
    expect(occurrences(xml, "<item>")).toBe(2);
    // `08 §1` has no `/salon/notes/[id]` route: a notes item must land on the
    // notes-stream anchor (`#note-<postId>`), the same href `/search` hands out,
    // otherwise every notes entry in the public feed is a 404.
    expect(xml).toContain("/salon/notes#note-post-note");
    expect(xml).not.toContain("/salon/notes/post-note");
    expect(xml).toContain("/salon/threads/post-thread");
    expect(xml).not.toContain("post-members");
    expect(xml).not.toContain("post-deleted");
    expect(xml).not.toContain("private-user");
  });

  it("falls back to the excerpt when a salon post has no title", async () => {
    await seedSalonFeed();
    const xml = await loadSalonFeed(client, ORIGIN);
    expect(xml).toContain("<title>一条公开随记。</title>");
    expect(xml).toContain("<title>公开长评</title>");
  });

  it("serves the salon route", async () => {
    await seedSalonFeed();
    const response = await salonFeedRoute();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(RSS_CACHE_CONTROL);
  });
});

describe("author feed", () => {
  async function seedAuthorFeed(): Promise<void> {
    const author = await seedAuthor(client, {
      id: "author-owner",
      slug: "su-wan",
      displayName: "苏晚",
    });
    const other = await seedAuthor(client, {
      id: "author-other",
      slug: "other",
      displayName: "其他人",
    });
    for (let index = 0; index < 2; index += 1) {
      const workId = await seedWork(client, {
        id: `work-author-${index}`,
        slug: `author-work-${index}`,
        title: `本人作品 ${index}`,
        visibility: "published",
        initialPublishedAt: isoAt(index * 86_400_000),
      });
      await seedWorkAuthor(client, { workId, authorId: author, isRevealed: 1 });
    }
    const unrevealed = await seedWork(client, {
      id: "work-author-unrevealed",
      slug: "author-unrevealed",
      title: "未揭面作品",
      visibility: "published",
      initialPublishedAt: isoAt(0),
    });
    await seedWorkAuthor(client, {
      workId: unrevealed,
      authorId: author,
      isRevealed: 0,
      stageAliasCode: "alias",
    });
    const draft = await seedWork(client, {
      id: "work-author-draft",
      slug: "author-draft",
      title: "草稿",
      visibility: "draft",
    });
    await seedWorkAuthor(client, { workId: draft, authorId: author, isRevealed: 1 });
    const foreign = await seedWork(client, {
      id: "work-author-foreign",
      slug: "author-foreign",
      title: "他人作品",
      visibility: "published",
      initialPublishedAt: isoAt(0),
    });
    await seedWorkAuthor(client, { workId: foreign, authorId: other, isRevealed: 1 });
  }

  it("returns only that author's published, revealed works", async () => {
    await seedAuthorFeed();
    const xml = await loadAuthorFeed(client, ORIGIN, "su-wan");
    expect(xml).not.toBeNull();
    expect(xml ?? "").toContain("<title>苏晚 · 破晓</title>");
    // One-homepage ruling (2026-12-12): `su-wan` is unclaimed, so it has no
    // page and no account homepage. Its feed may not advertise a `/authors`
    // address of any kind (self link included) and falls back to the site root.
    expect(xml ?? "").not.toContain("/authors/");
    expect(xml ?? "").not.toContain("atom:link");
    expect(xml ?? "").toContain(`<link>${ORIGIN}/</link>`);
    expect(occurrences(xml ?? "", "<item>")).toBe(2);
    expect(xml ?? "").not.toContain("author-unrevealed");
    expect(xml ?? "").not.toContain("author-draft");
    expect(xml ?? "").not.toContain("author-foreign");
  });

  it("returns null for an unknown author", async () => {
    expect(await loadAuthorFeed(client, ORIGIN, "missing")).toBeNull();
  });

  it("serves the author route and a plain-text 404 for unknown authors", async () => {
    await seedAuthorFeed();
    const ok = await authorFeedRoute(new Request("http://localhost/authors/su-wan/feed.xml"), {
      params: Promise.resolve({ slug: "su-wan" }),
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Content-Type")).toBe("application/rss+xml; charset=utf-8");
    expect(ok.headers.get("Cache-Control")).toBe(RSS_CACHE_CONTROL);

    const missing = await authorFeedRoute(new Request("http://localhost/authors/nope/feed.xml"), {
      params: Promise.resolve({ slug: "nope" }),
    });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Content-Type")).toContain("text/plain");
    expect(missing.headers.get("Cache-Control")).toBe("no-store");
    expect(await missing.text()).toBe("Not Found");

    const malformed = await authorFeedRoute(new Request("http://localhost/authors/Bad Slug!"), {
      params: Promise.resolve({ slug: "Bad Slug!" }),
    });
    expect(malformed.status).toBe(404);
  });
});

describe("sitemap opt-in rows", () => {
  it("keeps exactly the five static paths first and dedupes", async () => {
    const entries = await loadSitemapEntries(client);
    expect(entries).toHaveLength(5);
    expect(statics(entries)).toEqual(["/", "/about", "/events", "/home", "/powlshaw"]);
    expect(
      entries.map((entry) => new URL(entry.url).origin).every((origin) => origin === ORIGIN),
    ).toBe(true);
  });

  it("adds only allow_robots_index=1 published works, sorted by slug", async () => {
    await seedWork(client, {
      id: "work-sm-a",
      slug: "sitemap-a",
      visibility: "published",
      allowRobotsIndex: 1,
      contentUpdatedAt: "2026-06-01T00:00:00.000Z",
      initialPublishedAt: "2026-01-01T00:00:00.000Z",
    });
    await seedWork(client, {
      id: "work-sm-b",
      slug: "sitemap-b",
      visibility: "published",
      allowRobotsIndex: 1,
      initialPublishedAt: "2026-02-01T00:00:00.000Z",
    });
    await seedWork(client, {
      id: "work-sm-optout",
      slug: "sitemap-optout",
      visibility: "published",
      allowRobotsIndex: 0,
    });
    await seedWork(client, {
      id: "work-sm-draft",
      slug: "sitemap-draft",
      visibility: "draft",
      allowRobotsIndex: 1,
    });
    const entries = await loadSitemapEntries(client);
    const paths = entries.map((entry) => new URL(entry.url).pathname);
    expect(paths).toContain("/works/sitemap-a");
    expect(paths).toContain("/works/sitemap-b");
    expect(paths).not.toContain("/works/sitemap-optout");
    expect(paths).not.toContain("/works/sitemap-draft");
    expect(paths.indexOf("/works/sitemap-a")).toBeLessThan(paths.indexOf("/works/sitemap-b"));
    const entryA = entries.find((entry) => entry.url.endsWith("/works/sitemap-a"));
    expect(entryA?.lastModified).toEqual(new Date("2026-06-01T00:00:00.000Z"));
  });

  it("indexes no pen name even when it opted into robots", async () => {
    await seedAuthor(client, {
      id: "author-sm",
      slug: "sitemap-author",
      displayName: "公开作者",
      allowRobotsIndex: 1,
      createdAt: "2026-05-01T00:00:00.000Z",
    });
    await seedAuthor(client, {
      id: "author-sm-hidden",
      slug: "sitemap-hidden",
      displayName: "隐藏作者",
      allowRobotsIndex: 0,
    });
    const entries = await loadSitemapEntries(client);
    const paths = entries.map((entry) => new URL(entry.url).pathname);
    // One-homepage ruling (2026-12-12): a pen name is no longer an indexable
    // address at all — `/authors/<pen>` only 307s to an account homepage or
    // 404s. `sitemap-author` is unclaimed, so even with `allow_robots_index = 1`
    // it would be a dead link and must stay out; so must every other pen.
    expect(paths).not.toContain("/authors/sitemap-author");
    expect(paths).not.toContain("/authors/sitemap-hidden");
    expect(paths.filter((path) => path.startsWith("/authors/"))).toEqual([]);
    expect(paths.filter((path) => path.startsWith("/people/"))).toEqual([]);
  });

  it("degrades to the static five only when the database cannot be opened", async () => {
    dbMock.mockRejectedValueOnce(new Error("database unavailable"));
    const entries = await getSitemapEntries();
    expect(entries).toHaveLength(5);
  });

  it("surfaces query failures instead of swallowing them", async () => {
    dbMock.mockResolvedValueOnce({
      ...handle,
      client: {
        execute: () => Promise.reject(new Error("query exploded")),
      } as unknown as LibsqlClient,
    });
    await expect(getSitemapEntries()).rejects.toThrow("query exploded");
  });
});
