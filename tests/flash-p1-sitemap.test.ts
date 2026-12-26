/** D80 — one homepage per active account with an indexable signature. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createP2Database, seedAuthor, seedUser, seedWork, seedWorkAuthor } from "./helpers/p2-db";

type Database = Awaited<ReturnType<typeof createP2Database>>;

const ORIGIN = "https://sitemap.test";
const HOME = "sitemap-account-home";

const getDatabase = vi.fn();
vi.mock("../apps/web/src/server/db/index", () => ({ getDatabase: () => getDatabase() }));

let db: Database;

beforeEach(async () => {
  db = await createP2Database();
  getDatabase.mockReset();
  getDatabase.mockResolvedValue({ client: db.client });
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", ORIGIN);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await db.client.close();
});

interface SitemapRow {
  readonly url: string;
  readonly lastModified?: string | Date | undefined;
  readonly changeFrequency?: string | undefined;
  readonly priority?: number | undefined;
}

async function loadSitemap(): Promise<SitemapRow[]> {
  const { getSitemapEntries } = await import("../apps/web/src/server/seo/sitemap");
  return [...(await getSitemapEntries())];
}

function paths(entries: ReadonlyArray<{ url: string }>): string[] {
  return entries.map((entry) => new URL(entry.url).pathname);
}

async function optedInUser(username: string, profileSlug: string): Promise<string> {
  const id = await seedUser(db.client, { username });
  await db.client.execute({
    sql: `UPDATE users SET public_profile_slug = ?, profile_nickname = ? WHERE id = ?`,
    args: [profileSlug, "主页主人", id],
  });
  return id;
}

describe("sitemap author entries", () => {
  it("starts with the five static paths and no author addresses", async () => {
    const entries = await loadSitemap();
    expect(paths(entries).slice(0, 5)).toEqual(["/", "/home", "/about", "/powlshaw", "/events"]);
    expect(paths(entries).filter((path) => path.startsWith("/authors/"))).toEqual([]);
  });

  it("lists an account homepage once for a publicly linked pen", async () => {
    const owner = await optedInUser("sm-owner", HOME);
    const pen = await seedAuthor(db.client, {
      slug: "sm-pen",
      displayName: "青禾",
      claimedByUserId: owner,
      linkVisibility: "public_grouped",
      allowRobotsIndex: 1,
    });
    const work = await seedWork(db.client, {
      slug: "sm-work",
      title: "潮声",
      allowRobotsIndex: 1,
    });
    await seedWorkAuthor(db.client, { workId: work, authorId: pen });

    const list = paths(await loadSitemap());
    expect(list).toContain(`/authors/${HOME}`);
    expect(list.filter((path) => path === `/authors/${HOME}`)).toHaveLength(1);
    expect(list).toContain("/works/sm-work");
    expect(list.join("\n")).not.toContain("/people/");
    expect(list.join("\n")).not.toContain("sm-pen");
  });

  it("collapses several opted-in pens of one account into one URL", async () => {
    const owner = await optedInUser("sm-multi", HOME);
    for (const [slug, name] of [
      ["sm-pen-a", "青禾"],
      ["sm-pen-b", "白露"],
      ["sm-pen-c", "青蘅"],
    ] as const) {
      await seedAuthor(db.client, {
        slug,
        displayName: name,
        claimedByUserId: owner,
        linkVisibility: "public_grouped",
        allowRobotsIndex: 1,
      });
    }
    const list = paths(await loadSitemap());
    expect(list.filter((path) => path === `/authors/${HOME}`)).toHaveLength(1);
  });

  it("drops an unclaimed pen even when it opted into robots", async () => {
    await seedAuthor(db.client, {
      slug: "sm-unclaimed",
      displayName: "佚名客",
      allowRobotsIndex: 1,
    });
    const list = paths(await loadSitemap());
    expect(list.join("\n")).not.toContain("sm-unclaimed");
    expect(list.filter((path) => path.startsWith("/authors/"))).toEqual([]);
  });

  it("drops an isolated pen of an otherwise linked account", async () => {
    const owner = await optedInUser("sm-isolated", HOME);
    await seedAuthor(db.client, {
      slug: "sm-public",
      displayName: "青禾",
      claimedByUserId: owner,
      linkVisibility: "public_grouped",
      allowRobotsIndex: 1,
    });
    await seedAuthor(db.client, {
      slug: "sm-secret",
      displayName: "夜白",
      claimedByUserId: owner,
      linkVisibility: "strictly_isolated",
      allowRobotsIndex: 1,
    });
    const list = paths(await loadSitemap());
    expect(list).toContain(`/authors/${HOME}`);
    expect(list.join("\n")).not.toContain("sm-secret");
  });

  it("drops a pen whose account is suspended or deactivated", async () => {
    const owner = await optedInUser("sm-gone", HOME);
    await seedAuthor(db.client, {
      slug: "sm-pen",
      displayName: "青禾",
      claimedByUserId: owner,
      linkVisibility: "public_grouped",
      allowRobotsIndex: 1,
    });
    await db.client.execute({
      sql: `UPDATE users SET status = 'suspended' WHERE id = ?`,
      args: [owner],
    });
    expect(paths(await loadSitemap())).not.toContain(`/authors/${HOME}`);

    await db.client.execute({
      sql: `UPDATE users SET status = 'active', is_active = 0 WHERE id = ?`,
      args: [owner],
    });
    expect(paths(await loadSitemap())).not.toContain(`/authors/${HOME}`);
  });

  it("drops a pen whose owner never published a profile slug", async () => {
    const owner = await seedUser(db.client, { username: "sm-noslug" });
    await db.client.execute({
      sql: "UPDATE users SET public_profile_slug=NULL WHERE id=?",
      args: [owner],
    });
    await seedAuthor(db.client, {
      slug: "sm-pen",
      displayName: "青禾",
      claimedByUserId: owner,
      linkVisibility: "public_grouped",
      allowRobotsIndex: 1,
    });
    const list = paths(await loadSitemap());
    expect(list.join("\n")).not.toContain("sm-pen");
    expect(list.filter((path) => path.startsWith("/authors/"))).toEqual([]);
  });

  it("ignores a pen that did not opt into robots indexing", async () => {
    const owner = await optedInUser("sm-noindex", HOME);
    await seedAuthor(db.client, {
      slug: "sm-pen",
      displayName: "青禾",
      claimedByUserId: owner,
      linkVisibility: "public_grouped",
      allowRobotsIndex: 0,
    });
    expect(paths(await loadSitemap())).not.toContain(`/authors/${HOME}`);
  });

  it("keeps only safe slugs and the opt-in works set", async () => {
    const owner = await optedInUser("sm-safe", HOME);
    await seedAuthor(db.client, {
      slug: "sm-safe-pen",
      displayName: "青禾",
      claimedByUserId: owner,
      linkVisibility: "public_grouped",
      allowRobotsIndex: 1,
    });
    const listed = await seedWork(db.client, {
      slug: "sm-listed",
      title: "在架",
      allowRobotsIndex: 1,
      contentUpdatedAt: "2026-06-01T00:00:00.000Z",
    });
    const hidden = await seedWork(db.client, {
      slug: "sm-hidden",
      title: "不索引",
      allowRobotsIndex: 0,
    });
    expect(listed).not.toBe(hidden);
    const entries = await loadSitemap();
    const list = paths(entries);
    expect(list).toContain("/works/sm-listed");
    expect(list).not.toContain("/works/sm-hidden");
    const worksEntry = entries.find((entry) => new URL(entry.url).pathname === "/works/sm-listed");
    expect(worksEntry?.url).toBe(`${ORIGIN}/works/sm-listed`);
  });

  it("falls back to the static five when the database cannot open", async () => {
    getDatabase.mockRejectedValue(new Error("no database"));
    expect(paths(await loadSitemap())).toEqual(["/", "/home", "/about", "/powlshaw", "/events"]);
  });

  it("surfaces a query failure instead of serving a half-empty sitemap", async () => {
    const broken = {
      execute: () => Promise.reject(new Error("query exploded")),
    };
    getDatabase.mockResolvedValue({ client: broken });
    await expect(loadSitemap()).rejects.toThrow(/query exploded/u);
  });
});
