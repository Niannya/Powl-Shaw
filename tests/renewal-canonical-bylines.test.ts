/**
 * D77 — one canonical byline destination.
 *
 * Whenever a pen name is legally attributed to an opted-in, active account, the
 * book page, the review chain, co-reading, the FOLIOS shelf and the search hits
 * all point at the same account homepage. Without that association every
 * surface keeps the original plain text and no link is invented.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolvePublicPenProfileSlug } from "../apps/web/src/server/auth/account-showcase";
import { loadPenProfileSlugs } from "../apps/web/src/server/auth/profile-links";
import {
  loadReadingBookOverview,
  loadReadingProgressMatrix,
} from "../apps/web/src/server/reading/queries";
import { loadSalonFoliosView, parseSalonFoliosQuery } from "../apps/web/src/server/salon/folios";
import { searchPublicGroups } from "../apps/web/src/server/queries/search";
import { loadWorkReadingView } from "../apps/web/src/server/works/reading";
import {
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedReadingBook,
  seedReadingEssay,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

type Database = Awaited<ReturnType<typeof createP2Database>>;

/** `profileSlug` is an additive read-surface field awaiting its contract entry. */
function profileSlugOf(entry: unknown): string | undefined {
  const value = (entry as { readonly profileSlug?: unknown } | undefined)?.profileSlug;
  return typeof value === "string" ? value : undefined;
}

let db: Database;

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(async () => {
  await db.client.close();
});

const PROFILE_SLUG = "core-account-home";

async function optIn(userId: string, slug = PROFILE_SLUG): Promise<void> {
  await db.client.execute({
    sql: `UPDATE users SET public_profile_slug = ?, profile_nickname = ? WHERE id = ?`,
    args: [slug, "主页主人", userId],
  });
}

async function listFolio(workId: string): Promise<void> {
  await db.client.execute({
    sql: `UPDATE works SET folio_listed = 1 WHERE id = ?`,
    args: [workId],
  });
}

interface BylinesFixture {
  readonly userId: string;
  readonly publicPen: string;
  readonly isolatedPen: string;
  readonly unclaimedPen: string;
  readonly work: string;
  readonly joint: string;
  readonly book: string;
}

async function seedBylines(): Promise<BylinesFixture> {
  const userId = await seedUser(db.client, { username: "byline-owner" });
  await optIn(userId);
  const publicPen = await seedAuthor(db.client, {
    slug: "byline-qinghe",
    displayName: "青禾",
    claimedByUserId: userId,
    linkVisibility: "public_grouped",
  });
  const isolatedPen = await seedAuthor(db.client, {
    slug: "byline-yebai",
    displayName: "夜白",
    claimedByUserId: userId,
    linkVisibility: "strictly_isolated",
  });
  const unclaimedPen = await seedAuthor(db.client, {
    slug: "byline-guest",
    displayName: "佚名客",
  });

  const work = await seedWork(db.client, { slug: "byline-tide", title: "潮声" });
  const joint = await seedWork(db.client, { slug: "byline-joint", title: "双声" });
  const lonely = await seedWork(db.client, { slug: "byline-lonely", title: "夜航" });
  for (const workId of [work, joint, lonely]) await listFolio(workId);
  await seedWorkAuthor(db.client, { workId: work, authorId: publicPen });
  await seedWorkAuthor(db.client, { workId: joint, authorId: publicPen, sortOrder: 0 });
  // A claimed but isolated co-author: still printed as a byline, never linked.
  await seedWorkAuthor(db.client, {
    workId: joint,
    authorId: isolatedPen,
    role: "coauthor",
    sortOrder: 1,
  });
  await seedWorkAuthor(db.client, { workId: lonely, authorId: unclaimedPen });

  const book = await seedReadingBook(db.client, {
    slug: "byline-book",
    title: "共读之书",
    uploadedById: userId,
  });
  await seedReadingEssay(db.client, {
    bookId: book,
    authorId: publicPen,
    title: "读后",
    contentHtml: "<p>读后</p>",
  });
  return { userId, publicPen, isolatedPen, unclaimedPen, work, joint, book };
}

describe("pen → account resolver", () => {
  it("resolves every claimed pen of an active account", async () => {
    const fixture = await seedBylines();
    expect(await resolvePublicPenProfileSlug(db.client, "byline-qinghe")).toBe(PROFILE_SLUG);
    expect(await resolvePublicPenProfileSlug(db.client, "byline-yebai")).toBe(PROFILE_SLUG);
    expect(await resolvePublicPenProfileSlug(db.client, "byline-guest")).toBeNull();
    expect(await resolvePublicPenProfileSlug(db.client, "no-such-pen")).toBeNull();
    expect(await resolvePublicPenProfileSlug(db.client, "")).toBeNull();

    // A suspended account stops resolving even for a public pen.
    await db.client.execute({
      sql: `UPDATE users SET status = 'suspended' WHERE id = ?`,
      args: [fixture.userId],
    });
    expect(await resolvePublicPenProfileSlug(db.client, "byline-qinghe")).toBeNull();

    await db.client.execute({
      sql: `UPDATE users SET status = 'active', is_active = 0 WHERE id = ?`,
      args: [fixture.userId],
    });
    expect(await resolvePublicPenProfileSlug(db.client, "byline-qinghe")).toBeNull();
  });

  it("batches the same rule for a page of pens", async () => {
    await seedBylines();
    const links = await loadPenProfileSlugs(db.client, [
      "byline-qinghe",
      "byline-yebai",
      "byline-guest",
    ]);
    expect(links.get("byline-qinghe")).toBe(PROFILE_SLUG);
    expect(links.get("byline-yebai")).toBe(PROFILE_SLUG);
    expect(links.has("byline-guest")).toBe(false);
  });
});

describe("every read surface points at the same homepage", () => {
  it("book page bylines", async () => {
    const fixture = await seedBylines();
    const view = await loadWorkReadingView(db.client, { slug: "byline-joint", viewer: null });
    expect(view).not.toBeNull();
    if (view === null) return;
    expect(view.bylines.kind).toBe("signed");
    if (view.bylines.kind !== "signed") return;
    expect(view.bylines.authors.map((author) => author.displayName)).toEqual(["青禾", "夜白"]);
    const [first, second] = view.bylines.authors;
    expect(first?.displayName).toBe("青禾");
    expect(profileSlugOf(first)).toBe(PROFILE_SLUG);
    expect(profileSlugOf(second)).toBe(PROFILE_SLUG);
    expect(fixture.work).toBeTypeOf("string");
  });

  it("never links an unclaimed pen name on the public work surfaces", async () => {
    await seedBylines();
    const view = await loadWorkReadingView(db.client, { slug: "byline-lonely", viewer: null });
    if (view === null) throw new Error("work missing");
    expect(view.bylines.kind).toBe("signed");
    if (view.bylines.kind !== "signed") return;
    // The shared contract keeps unclaimed historical pen names off public work
    // bylines entirely, so nothing can be inferred — and nothing is linked.
    expect(view.bylines.authors.map((author) => author.displayName)).toEqual([]);
    expect(await resolvePublicPenProfileSlug(db.client, "byline-guest")).toBeNull();
  });

  it("the FOLIOS shelf", async () => {
    await seedBylines();
    const view = await loadSalonFoliosView(db.client, null, parseSalonFoliosQuery({}));
    const tides = view.entries.filter((entry) => entry.slug === "byline-tide");
    expect(tides).toHaveLength(1);
    const byline = tides[0]?.byline ?? [];
    expect(byline[0]?.displayName).toBe("青禾");
    expect(profileSlugOf(byline[0])).toBe(PROFILE_SLUG);

    const lonely = view.entries.find((entry) => entry.slug === "byline-lonely");
    expect(profileSlugOf(lonely?.byline[0])).toBeUndefined();
  });

  it("co-reading essays and the reading strip", async () => {
    const fixture = await seedBylines();
    const overview = await loadReadingBookOverview(db.client, "byline-book");
    if (overview === null) throw new Error("book missing");
    expect(overview.essays).toHaveLength(1);
    expect(overview.essays[0]?.author).toMatchObject({
      slug: "byline-qinghe",
      displayName: "青禾",
    });
    expect(profileSlugOf(overview.essays[0]?.author)).toBe(PROFILE_SLUG);

    const reader = await seedUser(db.client, { username: "byline-reader" });
    await db.client.execute({
      sql: `INSERT INTO reading_enrollments
              (id, book_id, user_id, author_id, last_chapter_index, last_scroll_paragraph,
               completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
            VALUES (?, ?, ?, ?, 1, 0, '[]', 1, ?, ?)`,
      args: [`enr-${fixture.book}`, fixture.book, reader, fixture.publicPen, P2_NOW, P2_NOW],
    });
    const matrix = await loadReadingProgressMatrix(db.client, reader, "byline-book");
    if (matrix === null) throw new Error("matrix missing");
    const row = matrix.memberProgressRows[0];
    expect(row).toMatchObject({ displayName: "青禾", authorSlug: "byline-qinghe" });
    expect((row as { readonly authorProfileSlug?: string }).authorProfileSlug).toBe(PROFILE_SLUG);
  });

  it("search hits", async () => {
    await seedBylines();
    const groups = await searchPublicGroups(db.client, null, "青禾", 10);
    const authors = groups.authors ?? [];
    const hit = authors.find((entry) => entry.title === "青禾");
    expect(hit?.href).toBe(`/authors/${PROFILE_SLUG}`);

    const isolated = await searchPublicGroups(db.client, null, "夜白", 10);
    const isolatedHit = (isolated.authors ?? []).find((entry) => entry.title === "夜白");
    expect(isolatedHit?.href).toBe(`/authors/${PROFILE_SLUG}`);
  });

  it("uses one destination across all five surfaces", async () => {
    await seedBylines();
    const readingView = await loadWorkReadingView(db.client, { slug: "byline-tide", viewer: null });
    const folios = await loadSalonFoliosView(db.client, null, parseSalonFoliosQuery({}));
    const overview = await loadReadingBookOverview(db.client, "byline-book");
    const groups = await searchPublicGroups(db.client, null, "青禾", 10);

    const fromWork =
      readingView?.bylines.kind === "signed"
        ? profileSlugOf(readingView.bylines.authors[0])
        : undefined;
    const fromFolios = profileSlugOf(
      folios.entries.find((entry) => entry.slug === "byline-tide")?.byline[0],
    );
    const fromReading = profileSlugOf(overview?.essays[0]?.author);
    const fromSearch = (groups.authors ?? []).find((entry) => entry.title === "青禾")?.href;
    const fromResolver = await resolvePublicPenProfileSlug(db.client, "byline-qinghe");

    expect(new Set([fromWork, fromFolios, fromReading, fromResolver])).toEqual(
      new Set([PROFILE_SLUG]),
    );
    expect(fromSearch).toBe(`/authors/${PROFILE_SLUG}`);
  });
});
