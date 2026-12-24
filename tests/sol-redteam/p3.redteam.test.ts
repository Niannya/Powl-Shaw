import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SearchResponseDto } from "@powlshaw/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runVerifyMigration } from "../../apps/web/scripts/verify-migration";
import { GET as getOg } from "../../apps/web/src/app/api/og/route";
import { GET as getSearch } from "../../apps/web/src/app/api/search/route";
import { normalizeAnthologyWork } from "../../apps/web/src/lib/server/anthology-normalizer";
import { hashSessionToken } from "../../apps/web/src/server/auth/session";
import { loadAnthologyBundle } from "../../apps/web/src/server/queries/anthology";
import {
  parseSearchFilter,
  searchDirectoryWorks,
} from "../../apps/web/src/server/queries/search-directory";
import { loadWanderFragments } from "../../apps/web/src/server/queries/wander";
import { loadAuthorFeed, loadSalonFeed, loadWorksFeed } from "../../apps/web/src/server/seo/feed";
import { loadSitemapEntries } from "../../apps/web/src/server/seo/sitemap";
import { LocalStorageProvider } from "../../apps/web/src/server/storage/local-storage";
import type { DatabaseHandle } from "../../packages/db/src/client";
import {
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedEvent,
  seedReadingBook,
  seedReview,
  seedSalonPost,
  seedSession,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "../helpers/p2-db";

const database = vi.hoisted(() => ({ handle: undefined as DatabaseHandle | undefined }));
vi.mock("../../apps/web/src/server/db", () => ({ getDatabase: () => database.handle }));

const ORIGIN = "https://p3-fixture.test";
const STAGE_CODE = "#W26-7K3M";
const PUBLIC_GROUPS = ["authors", "book_chapters", "essays", "reviews", "salon", "works"];
let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
  database.handle = handle;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  database.handle = undefined;
  handle?.client.close();
});

async function member(name: string): Promise<{ userId: string; cookie: string }> {
  const token = `fixture-${name}`;
  const userId = await seedUser(handle.client, { username: name });
  await seedSession(handle.client, {
    userId,
    tokenHash: hashSessionToken(token),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  return { userId, cookie: `ps_session=${token}` };
}

async function search(query: string, cookie?: string) {
  const url = new URL("/api/search", ORIGIN);
  url.searchParams.set("q", query);
  const response = await getSearch(new Request(url, { headers: cookie ? { cookie } : {} }));
  expect(response.status).toBe(200);
  return { headers: response.headers, body: (await response.json()) as SearchResponseDto };
}

async function indexExcerpt(
  type: "work" | "review" | "book_chapter" | "lore",
  entityId: string,
  excerpt: string,
  workId: string | null = null,
) {
  // One-character queries below exercise the actual parameterized SQL fallback.
  await handle.client.execute({
    sql: `INSERT INTO search_documents
            (doc_type, entity_id, related_work_id, visibility_scope, plain_excerpt_text, updated_at)
          VALUES (?, ?, ?, 'public', ?, ?)`,
    args: [type, entityId, workId, excerpt, P2_NOW],
  });
}

async function bubble(
  target: "work" | "book_chapter",
  targetId: string,
  owner: string,
  id: string,
) {
  await handle.client.execute({
    sql: `INSERT INTO margin_bubbles
            (id, target_type, target_id, user_id, display_name, quote_exact, note_text,
             visibility, paragraph_index, created_at, updated_at)
          VALUES (?, ?, ?, ?, '读者', '引文', '灯下笔记', 'private', 0, ?, ?)`,
    args: [id, target, targetId, owner, P2_NOW, P2_NOW],
  });
}

async function addReadingChapter(bookId: string, index: number): Promise<string> {
  const id = `${bookId}-${index}`;
  await handle.client.execute({
    sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
          VALUES (?, ?, ?, ?, '<p>灯下阅读。</p>', 5)`,
    args: [id, bookId, index, `灯下第 ${index} 章`],
  });
  await indexExcerpt("book_chapter", id, `灯下第 ${index} 章`);
  return id;
}

function ogRequest(slug: string, cookie?: string) {
  const url = new URL("/api/og", ORIGIN);
  url.searchParams.set("type", "work");
  url.searchParams.set("slug", slug);
  return new Request(url, { headers: cookie ? { cookie } : {} });
}

async function readFullSheet(response: Response): Promise<Buffer> {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  const png = Buffer.from(await response.arrayBuffer());
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  return png;
}

function offlineFontRequests() {
  const fetchStub = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetchStub);
  return fetchStub;
}

describe("P3 | migration acceptance", () => {
  it("requires the eight actual D73 tables to exist and have zero rows", async () => {
    const bundleDir = await mkdtemp(join(tmpdir(), "powlshaw-p3-d73-"));
    try {
      await copyFile(
        new URL("../fixtures/sol-redteam-p3.json", import.meta.url),
        join(bundleDir, "manifest.json"),
      );
      const options = {
        client: handle.client,
        bundleDir,
        storage: new LocalStorageProvider(join(bundleDir, "storage")),
      };
      const dormant = async () =>
        (await runVerifyMigration(options)).checks.find(
          ({ name }) => name === "dormant_tables_untouched",
        );
      expect(await dormant()).toMatchObject({ ok: true });
      await handle.client.execute("DROP TABLE work_lore_links");
      expect(await dormant()).toMatchObject({
        ok: false,
        detail: expect.stringContaining("work_lore_links"),
      });
    } finally {
      await rm(bundleDir, { recursive: true, force: true });
    }
  });
});

describe("P3 | search privacy", () => {
  it("keeps directory results independent of unclaimed credit names", async () => {
    const a = await seedAuthor(handle.client, { slug: "fixture-a", displayName: "隐藏甲" });
    const b = await seedAuthor(handle.client, { slug: "fixture-b", displayName: "隐藏乙" });
    const signed = await seedAuthor(handle.client, {
      claimedByUserId: await seedUser(handle.client),
      slug: "fixture-signed",
    });
    const anonWork = await seedWork(handle.client, { slug: "blind-page" });
    const signedWork = await seedWork(handle.client, { slug: "signed-page" });
    const creditId = await seedWorkAuthor(handle.client, {
      workId: anonWork,
      authorId: a,
      isRevealed: 0,
      stageAliasCode: STAGE_CODE,
    });
    await seedWorkAuthor(handle.client, { workId: signedWork, authorId: signed });
    const directory = (slug?: string) =>
      searchDirectoryWorks(
        handle.client,
        parseSearchFilter(new URLSearchParams(slug ? { excludeAuthor: slug } : {})),
      );
    const unfiltered = await directory();
    expect(unfiltered.totalCount).toBe(2);
    expect(unfiltered.groups[0]?.items).toHaveLength(2);
    const excludingA = await directory("fixture-a");
    expect(excludingA.totalCount).toBe(unfiltered.totalCount);
    expect(excludingA.groups).toEqual(unfiltered.groups);
    await handle.client.execute({
      sql: "UPDATE work_authors SET author_id = ? WHERE id = ?",
      args: [b, creditId],
    });
    expect(await directory("fixture-a")).toEqual(excludingA);
    expect(await directory("fixture-signed")).toMatchObject({ totalCount: 1 });
    expect(JSON.stringify(excludingA.groups)).not.toMatch(/隐藏甲|隐藏乙/);
  });

  it("returns six public groups and only the signed-in reader's notes, with cookie-aware cache policy", async () => {
    const first = await member("reader-one");
    const second = await member("reader-two");
    const alias = await seedAuthor(handle.client, {
      slug: "masked-pen-name",
      displayName: "隐名作者",
      claimedByUserId: first.userId,
      linkVisibility: "strictly_isolated",
    });
    const publicId = await seedWork(handle.client, { slug: "lamp-public", title: "灯下手记" });
    const memberId = await seedWork(handle.client, {
      slug: "lamp-member",
      title: "会员灯笺",
      visibility: "members_only",
    });
    await seedWorkAuthor(handle.client, {
      workId: publicId,
      authorId: alias,
      isRevealed: 0,
      stageAliasCode: STAGE_CODE,
    });
    await indexExcerpt("work", publicId, "灯下手记");
    await indexExcerpt("work", memberId, "会员灯笺");
    await indexExcerpt("lore", "retired-record", "不进入分组的灯下资料");
    await bubble("work", publicId, first.userId, "first-note");
    await bubble("work", publicId, second.userId, "second-note");
    const guest = await search("灯");
    const one = await search("灯", first.cookie);
    const two = await search("灯", second.cookie);
    for (const result of [guest, one, two]) {
      expect(Object.keys(result.body.groups).sort()).toEqual(PUBLIC_GROUPS);
      expect(JSON.stringify(result.body)).toContain("隐名作者");
      expect(JSON.stringify(result.body)).not.toMatch(
        /masked-pen-name|reader-one|reader-two|retired-record/,
      );
    }
    expect(guest.body.groups.works.map(({ href }) => href)).toEqual(["/works/lamp-public"]);
    expect(guest.body.myBubbles).toBeNull();
    expect(guest.body.totalCount).toBe(1);
    expect(one.body.groups.works.map(({ href }) => href).sort()).toEqual([
      "/works/lamp-member",
      "/works/lamp-public",
    ]);
    expect(one.body.myBubbles?.map(({ href }) => href)).toEqual([
      "/works/lamp-public#bubble-first-note",
    ]);
    expect(two.body.myBubbles?.map(({ href }) => href)).toEqual([
      "/works/lamp-public#bubble-second-note",
    ]);
    for (const result of [one, two]) {
      expect(result.headers.get("cache-control")).toMatch(/\bprivate\b.*\bno-store\b/);
      expect(result.body.totalCount).toBe(3);
    }
    for (const result of [guest, one, two]) {
      expect(result.headers.get("vary")?.toLowerCase()).toMatch(/\bcookie\b/);
    }
  });

  it("uses live work visibility for review hits even when a search document still says public", async () => {
    const reader = await member("review-reader");
    const event = await seedEvent(handle.client, { slug: "fixture-review", status: "archived" });
    const trackId = await seedTrack(handle.client, { eventId: event });
    const workId = await seedWork(handle.client, { slug: "reviewed-work", title: "有灯的作品" });
    const submissionId = await seedSubmission(handle.client, { eventId: event, trackId, workId });
    const review = await seedReview(handle.client, {
      eventId: event,
      trackId,
      submissionId,
      reviewerUserId: reader.userId,
    });
    await indexExcerpt("review", review, "灯下评语", workId);
    expect((await search("灯")).body.groups.reviews).toMatchObject([{ title: "有灯的作品" }]);
    await handle.client.execute({
      sql: "UPDATE works SET visibility = 'members_only' WHERE id = ?",
      args: [workId],
    });
    expect((await search("灯")).body.groups.reviews).toEqual([]);
    expect((await search("灯", reader.cookie)).body.groups.reviews).toMatchObject([
      { title: "有灯的作品" },
    ]);
    await handle.client.execute({
      sql: "UPDATE works SET visibility = 'submitted_sealed' WHERE id = ?",
      args: [workId],
    });
    expect((await search("灯", reader.cookie)).body.groups.reviews).toEqual([]);
  });

  it("shows all concluded chapters and only the viewer’s own notes regardless of progress", async () => {
    const slow = await member("slow-reader");
    const visitor = await member("non-enrolled-reader");
    const bookId = await seedReadingBook(handle.client, {
      slug: "slow-book",
      uploadedById: slow.userId,
      status: "concluded",
      accessMode: "concluded_members_readonly",
    });
    await addReadingChapter(bookId, 1);
    const later = await addReadingChapter(bookId, 2);
    await handle.client.execute({
      sql: `INSERT INTO reading_enrollments
              (id, book_id, user_id, last_chapter_index, spoiler_lock_enabled, enrolled_at, updated_at)
            VALUES ('slow-enrollment', ?, ?, 1, 1, ?, ?)`,
      args: [bookId, slow.userId, P2_NOW, P2_NOW],
    });
    await bubble("book_chapter", later, slow.userId, "later-note");
    const guest = (await search("灯")).body;
    const enrolled = (await search("灯", slow.cookie)).body;
    const unenrolled = (await search("灯", visitor.cookie)).body;
    expect(guest.groups.book_chapters).toEqual([]);
    expect(enrolled.groups.book_chapters.map(({ href }) => href)).toEqual([
      "/reading/slow-book#chapter-1",
      "/reading/slow-book#chapter-2",
    ]);
    expect(enrolled.myBubbles).toMatchObject([{ href: "/reading/slow-book#bubble-later-note" }]);
    expect(unenrolled.groups.book_chapters.map(({ href }) => href)).toEqual([
      "/reading/slow-book#chapter-1",
      "/reading/slow-book#chapter-2",
    ]);
    expect(unenrolled.myBubbles).toEqual([]);
    await handle.client.execute(
      "UPDATE reading_enrollments SET spoiler_lock_enabled = 0 WHERE id = 'slow-enrollment'",
    );
    expect((await search("灯", slow.cookie)).body.myBubbles).toMatchObject([
      { href: "/reading/slow-book#bubble-later-note" },
    ]);
  });

  it("revokes search for a taken-down reading book, including its owner's own note", async () => {
    const reader = await member("book-reader");
    const bookId = await seedReadingBook(handle.client, {
      slug: "withdrawn-book",
      uploadedById: reader.userId,
      status: "concluded",
      accessMode: "concluded_members_readonly",
    });
    const chapterId = await addReadingChapter(bookId, 1);
    await bubble("book_chapter", chapterId, reader.userId, "withdrawn-note");
    const before = (await search("灯", reader.cookie)).body;
    expect(before.groups.book_chapters).toHaveLength(1);
    expect(before.myBubbles).toHaveLength(1);
    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down' WHERE id = ?",
      args: [bookId],
    });
    const after = (await search("灯", reader.cookie)).body;
    expect(after.groups.book_chapters).toEqual([]);
    expect(after.myBubbles).toEqual([]);
  });
});

describe("P3 | public discovery surfaces", () => {
  it("includes mixed credits while excluding sealed and members-only prose from the wander pool", async () => {
    const writerId = await seedUser(handle.client, { username: "wander-public-account" });
    const publicAuthor = await seedAuthor(handle.client, {
      displayName: "公开笔名",
      claimedByUserId: writerId,
    });
    const hiddenAuthor = await seedAuthor(handle.client, { displayName: "隐藏笔名" });
    const cases = [
      ["fully-signed", "公开长句春日来信从北方缓缓飘来。", "published"],
      ["mixed-credits", "混合长句星辰已经洒满寂静的河流。", "published"],
      ["member-prose", "会员长句冬夜长街尽头传来一封书信。", "members_only"],
      ["sealed-prose", "封存长句花影在远山绿野之间摇曳着。", "submitted_sealed"],
    ] as const;
    for (const [slug, text, visibility] of cases) {
      const workId = await seedWork(handle.client, {
        slug,
        visibility,
        contentHtml: `<p>${text}</p>`,
      });
      await seedWorkAuthor(handle.client, { workId, authorId: publicAuthor });
      if (slug === "mixed-credits") {
        await seedWorkAuthor(handle.client, {
          workId,
          authorId: hiddenAuthor,
          role: "coauthor",
          sortOrder: 1,
          isRevealed: 0,
        });
      }
    }
    const pool = await loadWanderFragments(handle.client);
    expect(pool.fragments.toSorted((a, b) => a.workSlug.localeCompare(b.workSlug))).toMatchObject([
      { workSlug: "fully-signed", text: cases[0][1], sourceAuthorLabel: "公开笔名" },
      { workSlug: "mixed-credits", text: cases[1][1], sourceAuthorLabel: "公开笔名" },
    ]);
    expect(JSON.stringify(pool)).not.toMatch(/会员长句|封存长句|隐藏笔名/);
  });

  it("returns the same full no-store sheet for every non-public OG work and a missing one", async () => {
    offlineFontRequests();
    const reader = await member("og-reader");
    for (const visibility of [
      "draft",
      "pending_review",
      "submitted_sealed",
      "members_only",
    ] as const) {
      await seedWork(handle.client, {
        slug: visibility,
        visibility,
        title: `不同内页 ${visibility}`,
        subtitleHook: `内页副题 ${visibility}`,
      });
    }
    const response = await getOg(ogRequest("absent-work"));
    const generic = await readFullSheet(response);
    for (const slug of [
      "draft",
      "pending_review",
      "submitted_sealed",
      "members_only",
      "absent-work",
    ]) {
      const result = await getOg(ogRequest(slug, reader.cookie));
      expect(result.headers.get("cache-control")).toMatch(/\bprivate\b.*\bno-store\b/);
      expect(result.headers.get("vary")?.toLowerCase()).toMatch(/\bcookie\b/);
      expect((await readFullSheet(result)).equals(generic)).toBe(true);
    }
  });

  it("renders distinguishable public titles with rare glyphs offline rather than returning the generic sheet", async () => {
    const outbound = offlineFontRequests();
    await seedWork(handle.client, { slug: "rare-a", title: "Archive A 𠮷龘" });
    await seedWork(handle.client, { slug: "rare-b", title: "Archive B 𠮷龘" });
    const response = await getOg(ogRequest("rare-a"));
    expect(response.headers.get("cache-control")).toMatch(/\bpublic\b/);
    const first = await readFullSheet(response);
    const second = await readFullSheet(await getOg(ogRequest("rare-b")));
    const generic = await readFullSheet(await getOg(ogRequest("missing-rare")));
    expect(first.equals(second)).toBe(false);
    expect(first.equals(generic)).toBe(false);
    expect(outbound).not.toHaveBeenCalled();
  });

  it("rechecks anthology visibility and omits unclaimed authors and aliases", async () => {
    const hidden = await seedAuthor(handle.client, { displayName: "匿名作者真名" });
    const publicId = await seedWork(handle.client, {
      slug: "anonymous-print",
      rawCustomCss: ".private-print {color: red}",
      visibility: "published",
    });
    const revoked = await seedWork(handle.client, {
      slug: "revoked-print",
      title: "撤回导出内容",
      visibility: "published",
    });
    await seedWorkAuthor(handle.client, {
      workId: publicId,
      authorId: hidden,
      stageAliasCode: STAGE_CODE,
      isRevealed: 0,
    });
    for (const visibility of [
      "draft",
      "pending_review",
      "submitted_sealed",
      "members_only",
    ] as const) {
      await seedWork(handle.client, {
        slug: `anthology-${visibility}`,
        visibility,
        title: "非公开导出内容",
      });
      expect(() =>
        normalizeAnthologyWork({
          slug: `anthology-${visibility}`,
          title: "非公开导出内容",
          bylineText: "匿名作者真名",
          bylineRevealed: false,
          contentHtml: "<p>非公开导出内容</p>",
          layoutPreset: "classic_book",
          wordCount: 6,
          initialPublishedAt: null,
          visibility,
        }),
      ).toThrow();
    }
    expect((await loadAnthologyBundle(handle.client, ["revoked-print"])).works).toHaveLength(1);
    await handle.client.execute({
      sql: "UPDATE works SET visibility = 'members_only' WHERE id = ?",
      args: [revoked],
    });
    const slugs = [
      "revoked-print",
      "anthology-draft",
      "anthology-pending_review",
      "anthology-submitted_sealed",
      "anthology-members_only",
    ];
    const bundle = await loadAnthologyBundle(handle.client, ["anonymous-print", ...slugs]);
    expect(bundle.skippedSlugs).toEqual(slugs);
    expect(bundle.works).toMatchObject([{ slug: "anonymous-print", bylineText: "" }]);
    expect(JSON.stringify(bundle)).not.toMatch(
      /匿名作者真名|private-print|撤回导出内容|非公开导出内容/,
    );
  });

  it("keeps unclaimed attributions and member-only material out of feeds", async () => {
    const userId = await seedUser(handle.client, { username: "account-fixture" });
    const reveal = await seedAuthor(handle.client, {
      claimedByUserId: userId,
      slug: "public-pen",
      displayName: "公开笔名",
    });
    const hidden = await seedAuthor(handle.client, {
      slug: "isolated-pen",
      displayName: "隐藏真名",
      claimedByUserId: null,
      linkVisibility: "strictly_isolated",
    });
    const named = await seedWork(handle.client, { slug: "published-rss", title: "公开条目" });
    const anon = await seedWork(handle.client, { slug: "anonymous-rss", title: "匿名条目" });
    const privateWork = await seedWork(handle.client, {
      slug: "member-rss",
      title: "会员正文",
      visibility: "members_only",
    });
    await seedWorkAuthor(handle.client, { workId: named, authorId: reveal });
    await seedWorkAuthor(handle.client, {
      workId: anon,
      authorId: hidden,
      isRevealed: 0,
      stageAliasCode: STAGE_CODE,
    });
    await seedWorkAuthor(handle.client, { workId: privateWork, authorId: reveal });
    await seedSalonPost(handle.client, { userId, title: "公开讨论" });
    await seedSalonPost(handle.client, {
      userId,
      title: "共读会员讨论",
      bodyHtml: "<p>会员摘句</p>",
      visibility: "members_only",
    });
    const works = await loadWorksFeed(handle.client, ORIGIN);
    const signed = await loadAuthorFeed(handle.client, ORIGIN, "public-pen");
    const isolated = await loadAuthorFeed(handle.client, ORIGIN, "isolated-pen");
    const salon = await loadSalonFeed(handle.client, ORIGIN);
    expect(works).toContain("公开条目");
    expect(works).toContain("匿名条目");
    expect(works).not.toContain("隐藏真名");
    expect(signed).toContain("/works/published-rss");
    expect(isolated).toBeNull();
    expect(salon).toContain("公开讨论");
    expect([works, signed, isolated, salon].join(" ")).not.toMatch(
      /会员正文|member-rss|共读会员讨论|会员摘句|account-fixture/,
    );
  });

  it("lists only the five static pages plus the live, opted-in work and public account URLs", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", ORIGIN);
    const revoked = await seedWork(handle.client, {
      slug: "revoked-index",
      visibility: "published",
      allowRobotsIndex: 1,
    });
    await seedWork(handle.client, {
      slug: "public-index",
      visibility: "published",
      allowRobotsIndex: 1,
    });
    await seedWork(handle.client, {
      slug: "noindex-work",
      visibility: "published",
      allowRobotsIndex: 0,
    });
    await seedWork(handle.client, {
      slug: "sealed-index",
      visibility: "submitted_sealed",
      allowRobotsIndex: 1,
    });
    const owner = await seedUser(handle.client, { username: "indexed-author" });
    await handle.client.execute({
      sql: "UPDATE users SET public_profile_slug='indexed-home' WHERE id=?",
      args: [owner],
    });
    await seedAuthor(handle.client, {
      slug: "public-author",
      claimedByUserId: owner,
      linkVisibility: "strictly_isolated",
      allowRobotsIndex: 1,
    });
    await seedAuthor(handle.client, { slug: "noindex-author", allowRobotsIndex: 0 });
    const urls = async () =>
      (await loadSitemapEntries(handle.client)).map(({ url }) => new URL(url).pathname);
    expect(await urls()).toContain("/works/revoked-index");
    await handle.client.execute({
      sql: "UPDATE works SET visibility = 'members_only' WHERE id = ?",
      args: [revoked],
    });
    expect(await urls()).toEqual([
      "/",
      "/home",
      "/about",
      "/powlshaw",
      "/events",
      "/works/public-index",
      "/authors/indexed-home",
    ]);
  });
});
