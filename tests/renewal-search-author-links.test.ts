/** D80 — all claimed signatures resolve to one active account homepage. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadPenProfileSlugs } from "../apps/web/src/server/auth/profile-links";
import { searchPublicGroups } from "../apps/web/src/server/queries/search";
import { loadAuthorFeed, loadWorksFeed } from "../apps/web/src/server/seo/feed";
import { loadSitemapEntries } from "../apps/web/src/server/seo/sitemap";
import { createP2Database, seedAuthor, seedUser, seedWork, seedWorkAuthor } from "./helpers/p2-db";

type Database = Awaited<ReturnType<typeof createP2Database>>;

const ORIGIN = "https://powlshaw.com";
const ACCOUNT_HOME = "link-account-home";
const SECOND_HOME = "link-second-home";

let db: Database;

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(async () => {
  await db.client.close();
});

async function optIn(userId: string, profileSlug: string): Promise<void> {
  await db.client.execute({
    sql: `UPDATE users SET public_profile_slug = ?, profile_nickname = ? WHERE id = ?`,
    args: [profileSlug, "主页主人", userId],
  });
}

function pathsOf(entries: ReadonlyArray<{ url: string }>): string[] {
  return entries.map((entry) => new URL(entry.url).pathname);
}

function authorsPaths(paths: readonly string[]): string[] {
  return paths.filter((path) => path.startsWith("/authors/"));
}

interface AuthorLinksFixture {
  readonly owner: string;
  readonly publicPenSlug: string;
  readonly isolatedPenSlug: string;
  readonly unclaimedPenSlug: string;
  readonly publicWorkSlug: string;
  readonly isolatedWorkSlug: string;
  readonly unclaimedWorkSlug: string;
}

/**
 * One active account, three pens:
 * - `link-public` 青禾  → opted in, public, indexable, one revealed work;
 * - `link-isolated` 夜白 → claimed by the same account but strictly isolated,
 *   still `allow_robots_index = 1` so the old sitemap would have collected it;
 * - `link-unclaimed` 佚名客 → nobody claimed it;
 * plus a second opted-in public pen `link-alt` 青蘅 of the same account (two
 * pens, one homepage) and a second account `link-owner-two` / `link-public-two`.
 */
async function seedAuthorLinks(): Promise<AuthorLinksFixture> {
  const owner = await seedUser(db.client, { username: "link-owner" });
  await optIn(owner, ACCOUNT_HOME);
  const other = await seedUser(db.client, { username: "link-owner-two" });
  await optIn(other, SECOND_HOME);

  const publicPen = await seedAuthor(db.client, {
    slug: "link-public",
    displayName: "青禾",
    claimedByUserId: owner,
    linkVisibility: "public_grouped",
    allowRobotsIndex: 1,
  });
  const altPen = await seedAuthor(db.client, {
    slug: "link-alt",
    displayName: "青蘅",
    claimedByUserId: owner,
    linkVisibility: "public_grouped",
    allowRobotsIndex: 1,
  });
  const isolatedPen = await seedAuthor(db.client, {
    slug: "link-isolated",
    displayName: "夜白",
    claimedByUserId: owner,
    linkVisibility: "strictly_isolated",
    allowRobotsIndex: 1,
  });
  const unclaimedPen = await seedAuthor(db.client, {
    slug: "link-unclaimed",
    displayName: "佚名客",
    allowRobotsIndex: 1,
  });
  const secondPen = await seedAuthor(db.client, {
    slug: "link-public-two",
    displayName: "白露",
    claimedByUserId: other,
    linkVisibility: "public_grouped",
    allowRobotsIndex: 1,
  });

  const publicWork = await seedWork(db.client, {
    slug: "link-work-public",
    title: "潮声",
    initialPublishedAt: "2026-03-01T00:00:00.000Z",
  });
  const altWork = await seedWork(db.client, { slug: "link-work-alt", title: "春岸" });
  const isolatedWork = await seedWork(db.client, {
    slug: "link-work-isolated",
    title: "夜航",
    initialPublishedAt: "2026-04-01T00:00:00.000Z",
  });
  const unclaimedWork = await seedWork(db.client, {
    slug: "link-work-unclaimed",
    title: "孤舟",
    initialPublishedAt: "2026-05-01T00:00:00.000Z",
  });
  const secondWork = await seedWork(db.client, { slug: "link-work-two", title: "双岸" });
  await seedWorkAuthor(db.client, { workId: publicWork, authorId: publicPen });
  await seedWorkAuthor(db.client, { workId: altWork, authorId: altPen });
  await seedWorkAuthor(db.client, { workId: isolatedWork, authorId: isolatedPen });
  await seedWorkAuthor(db.client, { workId: unclaimedWork, authorId: unclaimedPen });
  await seedWorkAuthor(db.client, { workId: secondWork, authorId: secondPen });

  return {
    owner,
    publicPenSlug: "link-public",
    isolatedPenSlug: "link-isolated",
    unclaimedPenSlug: "link-unclaimed",
    publicWorkSlug: "link-work-public",
    isolatedWorkSlug: "link-work-isolated",
    unclaimedWorkSlug: "link-work-unclaimed",
  };
}

async function authorHit(name: string): Promise<{ href: string; title: string } | undefined> {
  const groups = await searchPublicGroups(db.client, null, name, 10);
  return (groups.authors ?? []).find((entry) => entry.title === name);
}

describe("search hits use account homepages", () => {
  it("sends a publicly linked pen to its account homepage", async () => {
    await seedAuthorLinks();
    const hit = await authorHit("青禾");
    expect(hit?.href).toBe(`/authors/${ACCOUNT_HOME}`);
  });

  it("keeps an unclaimed pen out of the author group entirely", async () => {
    await seedAuthorLinks();
    // Someone else's unclaimed pen is not "an author you can follow", so the
    // group has no row to mis-link; the work itself stays reachable by title.
    const hit = await authorHit("佚名客");
    expect(hit).toBeUndefined();
  });

  it("links a previously isolated pen to the same account homepage", async () => {
    await seedAuthorLinks();
    const hit = await authorHit("夜白");
    expect(hit?.href).toBe(`/authors/${ACCOUNT_HOME}`);
  });

  it("keeps retired /people addresses out of every search group", async () => {
    await seedAuthorLinks();
    for (const query of ["青禾", "青蘅", "夜白", "佚名客", "白露"]) {
      const groups = await searchPublicGroups(db.client, null, query, 10);
      const hrefs = [
        ...(groups.authors ?? []),
        ...(groups.works ?? []),
        ...(groups.reviews ?? []),
        ...(groups.essays ?? []),
        ...(groups.salon ?? []),
        ...(groups.book_chapters ?? []),
      ].map((entry) => entry.href);
      expect(hrefs.filter((href) => href.startsWith("/people/"))).toEqual([]);
    }
  });
});

describe("sitemap collects one homepage per account", () => {
  it("lists the account homepage and never a pen address", async () => {
    await seedAuthorLinks();
    const entries = await loadSitemapEntries(db.client);
    const paths = pathsOf(entries);
    expect(authorsPaths(paths)).toEqual([`/authors/${ACCOUNT_HOME}`, `/authors/${SECOND_HOME}`]);
    expect(paths).toContain(`/authors/${ACCOUNT_HOME}`);
    expect(paths).toContain(`/authors/${SECOND_HOME}`);
    expect(paths).not.toContain("/authors/link-account-home-typo");
  });

  it("collapses two opted-in pens of one account into a single URL", async () => {
    await seedAuthorLinks();
    const paths = pathsOf(await loadSitemapEntries(db.client));
    expect(paths.filter((path) => path === `/authors/${ACCOUNT_HOME}`)).toHaveLength(1);
  });

  it("drops unclaimed and isolated pens instead of indexing a 404", async () => {
    const fixture = await seedAuthorLinks();
    const paths = pathsOf(await loadSitemapEntries(db.client));
    expect(paths.join("\n")).not.toContain(fixture.unclaimedPenSlug);
    expect(paths.join("\n")).not.toContain(fixture.isolatedPenSlug);
    expect(paths.join("\n")).not.toContain(fixture.publicPenSlug);
    expect(paths.join("\n")).not.toContain("佚名客");
  });

  it("drops a pen whose account stopped being active", async () => {
    const fixture = await seedAuthorLinks();
    await db.client.execute({
      sql: `UPDATE users SET status = 'suspended' WHERE id = ?`,
      args: [fixture.owner],
    });
    const paths = pathsOf(await loadSitemapEntries(db.client));
    expect(paths).not.toContain(`/authors/${ACCOUNT_HOME}`);
    expect(authorsPaths(paths)).toEqual([`/authors/${SECOND_HOME}`]);
  });
});

describe("feeds keep no /authors address for an unlinkable pen", () => {
  it("points a linked pen's channel at its homepage and keeps its own feed URL", async () => {
    await seedAuthorLinks();
    const xml = await loadAuthorFeed(db.client, ORIGIN, "link-public");
    expect(xml).not.toBeNull();
    const body = xml ?? "";
    expect(body).toContain(`<link>${ORIGIN}/authors/${ACCOUNT_HOME}</link>`);
    expect(body).toContain(`<atom:link href="${ORIGIN}/authors/link-public/feed.xml" rel="self"`);
    expect(body).toContain(`<link>${ORIGIN}/works/link-work-public</link>`);
    expect(body).not.toContain(`<link>${ORIGIN}/authors/link-public</link>`);
  });

  it("serves an unclaimed pen without any /authors address", async () => {
    await seedAuthorLinks();
    const body = (await loadAuthorFeed(db.client, ORIGIN, "link-unclaimed")) ?? "";
    expect(body).toContain("<item>");
    expect(body).toContain(`<link>${ORIGIN}/</link>`);
    expect(body).not.toContain("/authors/");
    expect(body).not.toContain("atom:link");
  });

  it("keeps the previously isolated pen feed while linking its account", async () => {
    await seedAuthorLinks();
    const body = (await loadAuthorFeed(db.client, ORIGIN, "link-isolated")) ?? "";
    expect(body).toContain("<item>");
    expect(body).toContain(`<link>${ORIGIN}/authors/${ACCOUNT_HOME}</link>`);
    expect(body).toContain(`<atom:link href="${ORIGIN}/authors/link-isolated/feed.xml" rel="self"`);
    expect(body).not.toContain("/people/");
  });

  it("keeps the works feed free of pen addresses", async () => {
    await seedAuthorLinks();
    const body = await loadWorksFeed(db.client, ORIGIN);
    expect(body).not.toContain("/authors/");
    expect(body).toContain(`<link>${ORIGIN}/works/link-work-public</link>`);
  });
});

describe("the three states stay consistent across surfaces", () => {
  it("agrees on every producer for each pen", async () => {
    const fixture = await seedAuthorLinks();
    const paths = pathsOf(await loadSitemapEntries(db.client));
    const links = await loadPenProfileSlugs(db.client, [
      fixture.publicPenSlug,
      fixture.isolatedPenSlug,
      fixture.unclaimedPenSlug,
    ]);

    const cases = [
      { pen: fixture.publicPenSlug, name: "青禾", work: fixture.publicWorkSlug },
      { pen: fixture.isolatedPenSlug, name: "夜白", work: fixture.isolatedWorkSlug },
      { pen: fixture.unclaimedPenSlug, name: "佚名客", work: fixture.unclaimedWorkSlug },
    ] as const;

    for (const entry of cases) {
      const linked = links.get(entry.pen);
      const hit = await authorHit(entry.name);
      const feed = (await loadAuthorFeed(db.client, ORIGIN, entry.pen)) ?? "";

      // The reader-visible destination is an account homepage, a work, or (for
      // the linked pen only) its own rewrite-served feed — never the pen page.
      const expectedHref = linked === undefined ? `/works/${entry.work}` : `/authors/${linked}`;
      if (entry.pen === fixture.unclaimedPenSlug) {
        // An unclaimed pen never enters the author group (pre-existing rule),
        // so nothing can link it anywhere.
        expect(hit).toBeUndefined();
      } else {
        expect(hit?.href).toBe(expectedHref);
      }

      // Nothing indexes the pen, and no feed hands out a pen page.
      expect(paths.filter((path) => path.includes(entry.pen))).toEqual([]);
      expect(feed).not.toContain(`<link>${ORIGIN}/authors/${entry.pen}</link>`);
      expect(feed).not.toContain(`href="${ORIGIN}/authors/${entry.pen}"`);

      if (linked === undefined) {
        // Unlinkable pens advertise no feed of their own.
        expect(feed).not.toContain("atom:link");
        expect(feed).toContain(`<link>${ORIGIN}/</link>`);
      } else {
        expect(feed).toContain(`<link>${ORIGIN}/authors/${linked}</link>`);
      }
    }
  });

  it("resolves claimed signatures independent of homepage display settings", async () => {
    const fixture = await seedAuthorLinks();
    const links = await loadPenProfileSlugs(db.client, [fixture.isolatedPenSlug]);
    expect(links.get(fixture.isolatedPenSlug)).toBe(ACCOUNT_HOME);
  });
});
