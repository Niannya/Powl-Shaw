import { randomUUID } from "node:crypto";

import { type CreateSalonPostInput, DORMANT_TABLE_NAMES } from "@powlshaw/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NextRequest } from "../../apps/web/node_modules/next/server";
import { proxy } from "../../apps/web/src/proxy";
import type { SessionActor } from "../../apps/web/src/server/auth/session";
import { loadAnthologyBundle } from "../../apps/web/src/server/queries/anthology";
import {
  buildLabHallView,
  createSalonPost,
  createSalonReply,
  deleteSalonPost,
  loadSalonNotesView,
  loadSalonPortalView,
  loadSalonThreadDetailView,
  loadSalonThreadsView,
  resolveSalonQuoteSource,
  updateSalonPost,
} from "../../apps/web/src/server/salon";
import { loadWorkBySlug } from "../../apps/web/src/server/works/adjacent";
import { computeBacklinks } from "../../apps/web/src/server/works/backlinks";
import { takeDownWork } from "../../apps/web/src/server/works/takedown";
import type { DatabaseHandle } from "../../packages/db/src/client";
import fixture from "../fixtures/sol-redteam-p6.json";
import {
  countRows,
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedReadingBook,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "../helpers/p2-db";

const now = new Date(P2_NOW);
const threads = { smartFilter: "all", sort: "activity" } as const;
const bookQuote = { targetType: "book_chapter", ...fixture.book } as const;
const dormantTables = [
  "event_match_groups",
  "event_match_votes",
  "event_participations",
  "lore_entries",
  "lore_revisions",
  "lore_universes",
  "rule_snapshots",
  "work_lore_links",
] as const;

let db: DatabaseHandle;
let writer: SessionActor;

beforeEach(async () => {
  db = await createP2Database();
  writer = await member("p6-writer");
});
afterEach(() => db?.client.close());

async function member(username: string): Promise<SessionActor> {
  return {
    id: await seedUser(db.client, { username }),
    username,
    role: "member",
    status: "active",
  };
}

function input(overrides: Partial<CreateSalonPostInput> = {}): CreateSalonPostInput {
  return {
    channel: "threads",
    title: "合成讨论标题",
    bodyMarkdown: "这里是讨论室合成正文。",
    visibility: "public",
    authorSlug: null,
    ...overrides,
  };
}

async function post(rawInput: CreateSalonPostInput): Promise<string> {
  const result = await createSalonPost(db.client, { actor: writer, rawInput, now });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) throw new Error(result.code);
  return result.postId;
}

async function storedPost(postId: string) {
  const result = await db.client.execute({
    sql: `SELECT visibility, title, referenced_work_ids_json, source_work_id, source_ref_json,
                 replies_count, body_markdown, updated_at
            FROM salon_posts WHERE id = ?`,
    args: [postId],
  });
  if (!result.rows[0]) throw new Error(`Missing fixture post: ${postId}`);
  return result.rows[0];
}

async function seedReadableBook() {
  const bookId = await seedReadingBook(db.client, {
    slug: bookQuote.slug,
    uploadedById: writer.id,
    accessMode: "enrolled_only",
  });
  await db.client.batch([
    {
      sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
            VALUES (?, ?, ?, '开篇', ?, 12)`,
      args: [randomUUID(), bookId, bookQuote.chapterIndex, `<p>${bookQuote.quoteText}</p>`],
    },
    {
      sql: `INSERT INTO reading_enrollments
                 (id, book_id, user_id, last_chapter_index, spoiler_lock_enabled, enrolled_at, updated_at)
            VALUES (?, ?, ?, ?, 1, ?, ?)`,
      args: [randomUUID(), bookId, writer.id, bookQuote.chapterIndex, P2_NOW, P2_NOW],
    },
    { sql: "UPDATE reading_books SET total_chapters = 1 WHERE id = ?", args: [bookId] },
  ]);
}

async function seedBlindWork() {
  const { slug, pen, byline } = fixture.blind;
  const workId = await seedWork(db.client, { slug, visibility: "published" });
  const authorId = await seedAuthor(db.client, {
    slug: pen,
    displayName: byline,
    claimedByUserId: writer.id,
  });
  await seedWorkAuthor(db.client, { workId, authorId, isRevealed: 0, stageAliasCode: "#W26-7K3M" });
  const revealed = await seedAuthor(db.client, { displayName: "已揭面合著者" });
  await seedWorkAuthor(db.client, { workId, authorId: revealed, role: "coauthor", sortOrder: 1 });
}

async function shelve(workSlug: string) {
  const actorId = await seedUser(db.client, { role: "admin" });
  const result = await takeDownWork(db.client, { actorId, workSlug, now: new Date(isoAt(60_000)) });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) throw new Error(result.code);
  return result;
}

async function echoes(slug: string) {
  const work = await loadWorkBySlug(db.client, slug);
  if (!work) throw new Error(`Missing fixture work: ${slug}`);
  return computeBacklinks(db.client, { work, viewerMember: null });
}

const request = (path: string) => new NextRequest(new URL(path, fixture.origin));

// Run the real service and Proxy exports against migrated, isolated SQLite data.
// Never use a live account, a running site, or the checkout's local.db.
describe("P6 salon defensive acceptance", () => {
  it("rejects a THREADS without a title (400) without writing a post", async () => {
    const missingTitle: Partial<CreateSalonPostInput> = input();
    delete missingTitle.title;
    for (const rawInput of [missingTitle, input({ title: " \t " })]) {
      expect(await createSalonPost(db.client, { actor: writer, rawInput, now })).toMatchObject({
        ok: false,
        status: 400,
      });
    }
    expect(await countRows(db.client, "salon_posts")).toBe(0);
    await post(input({ channel: "notes", title: null }));
    expect(await countRows(db.client, "salon_posts")).toBe(1);
  });

  it("allows the 30-minute boundary but rejects a 31-minute edit (403) without mutation", async () => {
    const postId = await post(input());
    const edit = (minutes: number, title: string) =>
      updateSalonPost(db.client, {
        actor: writer,
        postId,
        rawInput: input({ title }),
        now: new Date(isoAt(minutes * 60_000)),
      });
    expect(await edit(30, "界内编辑")).toMatchObject({ ok: true });
    const before = await storedPost(postId);
    expect(before["title"]).toBe("界内编辑");
    expect(await edit(31, "界外编辑")).toMatchObject({ ok: false, status: 403 });
    expect(await storedPost(postId)).toEqual(before);
  });

  it("allows a second-level reply under the same post and rejects cross-post parentReplyId (400)", async () => {
    const postId = await post(input());
    const otherPostId = await post(input({ title: "另一帖" }));
    const actor = await member("p6-replier");
    const first = await createSalonReply(db.client, {
      actor,
      postId,
      rawInput: { contentMarkdown: "一楼正文" },
      now,
    });
    if (!first.ok) throw new Error(first.code);
    const otherFirst = await createSalonReply(db.client, {
      actor,
      postId: otherPostId,
      rawInput: { contentMarkdown: "他帖一楼" },
      now,
    });
    if (!otherFirst.ok) throw new Error(otherFirst.code);

    const nested = await createSalonReply(db.client, {
      actor,
      postId,
      rawInput: { contentMarkdown: "二级楼层", parentReplyId: first.replyId },
      now,
    });
    expect(nested).toMatchObject({ ok: true });
    expect(await countRows(db.client, "salon_replies", "post_id = ?", [postId])).toBe(2);
    expect((await storedPost(postId))["replies_count"]).toBe(2);

    const notificationsBeforeCross = await countRows(db.client, "notifications");
    const crossPost = await createSalonReply(db.client, {
      actor,
      postId,
      rawInput: { contentMarkdown: "跨帖非法回复", parentReplyId: otherFirst.replyId },
      now,
    });
    expect(crossPost).toMatchObject({ ok: false, status: 400 });
    expect(await countRows(db.client, "salon_replies", "post_id = ?", [postId])).toBe(2);
    expect(await countRows(db.client, "notifications")).toBe(notificationsBeforeCross);
  });

  it("blocks a readable co-reading chapter from the public stream at both service boundaries", async () => {
    await seedReadableBook();
    expect(
      await resolveSalonQuoteSource(db.client, writer, bookQuote, "members_only"),
    ).toMatchObject({
      ok: true,
    });
    expect(await resolveSalonQuoteSource(db.client, writer, bookQuote, "public")).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(
      await createSalonPost(db.client, {
        actor: writer,
        rawInput: input({ channel: "notes", title: null, quoteSource: bookQuote }),
        now,
      }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(await countRows(db.client, "salon_posts")).toBe(0);
  });

  it("keeps an existing co-reading quote restricted on an audience edit", async () => {
    await seedReadableBook();
    const notes = input({ channel: "notes", title: null, bodyMarkdown: bookQuote.quoteText });
    const postId = await post({ ...notes, visibility: "members_only", quoteSource: bookQuote });
    const before = await storedPost(postId);
    expect(before["source_ref_json"]).toEqual(expect.stringContaining(bookQuote.quoteText));
    for (const rawInput of [notes, { ...notes, quoteSource: null }]) {
      expect(
        await updateSalonPost(db.client, { actor: writer, postId, rawInput, now }),
      ).toMatchObject({ ok: false, status: 403 });
    }
    expect(await storedPost(postId)).toEqual(before);
    expect((await loadSalonNotesView(db.client, null, {})).items).toEqual([]);
  });

  it("blocks public quotes from a work with even one unrevealed credit without printing a real name", async () => {
    await seedBlindWork();
    const result = await createSalonPost(db.client, {
      actor: writer,
      rawInput: input({
        quoteSource: { targetType: "work", slug: fixture.blind.slug, quoteText: "合成盲引" },
      }),
      now,
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(JSON.stringify(result)).not.toContain(fixture.blind.byline);
    expect(await countRows(db.client, "salon_posts")).toBe(0);
  });

  it("keeps an unrevealed pen out of the public byline of a regular work reference", async () => {
    await seedBlindWork();
    const bodyMarkdown = `阅读札记 @${fixture.blind.slug}`;
    const result = await createSalonPost(db.client, {
      actor: writer,
      rawInput: input({ authorSlug: fixture.blind.pen, bodyMarkdown }),
      now,
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(await countRows(db.client, "salon_posts")).toBe(0);
    const postId = await post(input({ bodyMarkdown }));
    const guest = await loadSalonThreadDetailView(db.client, null, postId);
    expect(guest?.item.post.referencedWorks).toEqual([
      expect.objectContaining({ bylineText: "匿名" }),
    ]);
    expect(JSON.stringify(guest)).not.toContain(fixture.blind.byline);
  });

  it("narrows a quote, single-work micro-card, three-work list and backlinks together on D22", async () => {
    const { slug, title, quoteText } = fixture.source;
    const sourceId = await seedWork(db.client, { slug, title });
    const rest = ["p6-public-river", "p6-public-hill"] as const;
    const riverId = await seedWork(db.client, { slug: rest[0] });
    const hillId = await seedWork(db.client, { slug: rest[1] });
    await seedWork(db.client, { slug: "p6-code-only" });
    const note = await post(
      input({
        channel: "notes",
        title: null,
        quoteSource: { targetType: "work", slug, quoteText },
      }),
    );
    const single = await post(input({ bodyMarkdown: `[[${title}]] @${slug}` }));
    const list = await post(
      input({ bodyMarkdown: `\`@p6-code-only\` /works/${slug} @${rest[0]} @${rest[1]} @${slug}` }),
    );
    const control = await post(input({ title: "无关公开长谈" }));
    expect((await storedPost(note))["source_work_id"]).toBe(sourceId);
    expect(JSON.parse(String((await storedPost(list))["referenced_work_ids_json"]))).toEqual([
      sourceId,
      riverId,
      hillId,
    ]);
    expect((await echoes("p6-code-only")).totalSalonEchoCount).toBe(0);
    const before = await loadSalonPortalView(db.client, null, now);
    expect(before.latestNotes[0]?.post.quote?.quoteText).toBe(quoteText);
    expect((await loadSalonThreadDetailView(db.client, null, single))?.singleWorkCard?.slug).toBe(
      slug,
    );
    expect(
      (await loadSalonThreadDetailView(db.client, null, list))?.anthologyWorks.map((w) => w.slug),
    ).toEqual([slug, ...rest]);
    expect((await echoes(slug)).totalSalonEchoCount).toBe(3);
    expect((await echoes(rest[0]!)).totalSalonEchoCount).toBe(1);

    const result = await shelve(slug);
    expect(result.affected.salonPosts).toBe(3);
    expect(result.cacheTags).toEqual(
      expect.arrayContaining(["salon", "salon:notes", "salon:threads"]),
    );
    for (const id of [note, single, list])
      expect((await storedPost(id))["visibility"]).toBe("members_only");
    const guestViews = {
      portal: await loadSalonPortalView(db.client, null, now),
      notes: await loadSalonNotesView(db.client, null, {}, now),
      threads: await loadSalonThreadsView(db.client, null, threads, now),
      single: await loadSalonThreadDetailView(db.client, null, single),
      list: await loadSalonThreadDetailView(db.client, null, list),
    };
    expect(guestViews.threads.items.map((item) => item.postRef)).toEqual([control]);
    expect(guestViews.single).toBeNull();
    expect(guestViews.list).toBeNull();
    expect(guestViews.notes.items).toEqual([]);
    for (const value of [slug, title, quoteText, note, single, list]) {
      expect(JSON.stringify(guestViews)).not.toContain(value);
    }
    for (const workSlug of [slug, ...rest]) {
      expect(await echoes(workSlug)).toMatchObject({ salonEchoes: [], totalSalonEchoCount: 0 });
    }
    expect(await loadSalonThreadDetailView(db.client, writer, list)).toMatchObject({
      item: { visibility: "members_only" },
    });
  });

  it("does not reopen a D22-narrowed reference during a subsequent edit of that same discussion", async () => {
    const { slug, title } = fixture.source;
    await seedWork(db.client, { slug, title });
    const rawInput = input({ bodyMarkdown: `[[${title}]] /works/${slug}` });
    const postId = await post(rawInput);
    await shelve(slug);
    const before = await storedPost(postId);
    expect(before["visibility"]).toBe("members_only");

    expect(
      await updateSalonPost(db.client, {
        actor: writer,
        postId,
        rawInput: { ...rawInput, title: "编目校字" },
        now: new Date(isoAt(120_000)),
      }),
    ).toMatchObject({ ok: false, status: 403 });
    expect(await storedPost(postId)).toEqual(before);
    expect(await loadSalonThreadDetailView(db.client, null, postId)).toBeNull();
  });

  it("exports only published manuscripts even when a book basket already holds nonpublic slugs", async () => {
    const slug = "p6-open-export";
    await seedWork(db.client, { slug, visibility: "published", contentHtml: "<p>公开稿正文</p>" });
    const excluded = ["members_only", "draft", "submitted_sealed"] as const;
    const hiddenSlugs: string[] = [];
    for (const visibility of excluded) {
      const workSlug = `p6-export-${visibility.replaceAll("_", "-")}`;
      await seedWork(db.client, {
        slug: workSlug,
        title: `excluded-title-${visibility}`,
        contentHtml: `<p>excluded-text-${visibility}</p>`,
        visibility,
      });
      hiddenSlugs.push(workSlug);
    }
    const bundle = await loadAnthologyBundle(db.client, [...hiddenSlugs, slug, slug]);
    expect(bundle.works.map((work) => work.slug)).toEqual([slug]);
    expect(bundle.works[0]?.normalizedHorizontalHtml).toContain("公开稿正文");
    expect(bundle.skippedSlugs).toEqual(hiddenSlugs);
    expect(JSON.stringify(bundle)).not.toMatch(/excluded-(title|text)-/);
  });

  it("returns 308 to /lab for both old lore paths and first-byte 404 for retired subroutes", async () => {
    for (const route of ["/lore", "/lore/any"]) {
      const response = await proxy(request(route));
      expect(response.status, route).toBe(308);
      expect(response.headers.get("location"), route).toBe(`${fixture.origin}/lab`);
    }
    for (const route of [
      "/lab/lore",
      "/lab/catalog/item",
      "/api/media/lore/sample",
      "/_lore-teaser",
    ]) {
      const response = await proxy(request(route));
      expect(response.status, route).toBe(404);
      expect(response.headers.get("location"), route).toBeNull();
      expect(response.headers.get("cache-control"), route).toContain("no-store");
    }
  });

  it("leaves all eight D73 tables empty and unwritten throughout real P6 flows", async () => {
    expect([...DORMANT_TABLE_NAMES].sort()).toEqual([...dormantTables]);
    for (const table of dormantTables) {
      expect(await countRows(db.client, table), table).toBe(0);
      for (const event of ["INSERT", "UPDATE", "DELETE"]) {
        await db.client.execute(
          `CREATE TRIGGER p6_dormancy_${event}_${table} BEFORE ${event} ON ${table}
           BEGIN SELECT RAISE(ABORT, 'D73 table must remain dormant'); END`,
        );
      }
    }
    const workSlug = "p6-dormancy-public";
    await seedWork(db.client, { slug: workSlug });
    const rawInput = input({ bodyMarkdown: `评论 @${workSlug}` });
    const postId = await post(rawInput);
    expect(
      await updateSalonPost(db.client, { actor: writer, postId, rawInput, now }),
    ).toMatchObject({ ok: true });
    expect(
      await createSalonReply(db.client, {
        actor: await member("p6-dormancy-replier"),
        postId,
        now,
        rawInput: { contentMarkdown: "普通回复" },
      }),
    ).toMatchObject({ ok: true });
    expect((await loadAnthologyBundle(db.client, [workSlug])).works).toHaveLength(1);
    expect((await loadSalonThreadDetailView(db.client, null, postId))?.item.replies).toHaveLength(
      1,
    );
    expect((await shelve(workSlug)).affected.salonPosts).toBe(1);
    expect(await deleteSalonPost(db.client, { actor: writer, postId, now })).toMatchObject({
      ok: true,
      mode: "soft",
    });
    expect(buildLabHallView().items).toHaveLength(6);
    for (const table of dormantTables) expect(await countRows(db.client, table), table).toBe(0);
  });
});
