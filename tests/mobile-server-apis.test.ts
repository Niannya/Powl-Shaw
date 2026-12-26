import {
  loadSalonNotesView,
  loadSalonThreadDetailView,
} from "../apps/web/src/server/queries/salon";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "../apps/web/node_modules/next/server";
import { emptyRoomQuoteRefBlockSchema } from "@powlshaw/contracts";
import {
  createP2Database,
  seedAuthor,
  seedChapter,
  seedEvent,
  seedSalonPost,
  seedSession,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { loadPendingTags } from "../apps/web/src/server/cache/pending-tags";
import { proxy } from "../apps/web/src/proxy";
import { POST as pack } from "../apps/web/src/app/api/mobile/anthology/pack/route";
import { POST as validate } from "../apps/web/src/app/api/mobile/anthology/validate/route";
import { POST as notes } from "../apps/web/src/app/api/mobile/salon/notes/route";
import { POST as readingBook } from "../apps/web/src/app/api/mobile/reading/book/route";
import { GET as resolveQuote } from "../apps/web/src/app/api/works/[slug]/quote-resolve/route";
import { issueCode, exchangeCode } from "../apps/web/src/server/mobile/session";
import { updateSalonPost } from "../apps/web/src/server/salon/write";
import { getSessionActor } from "../apps/web/src/server/auth/session";

vi.mock("server-only", () => ({}));
vi.mock("../packages/db/src/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../packages/db/src/client")>()),
  getDatabase: async () => ({ client: db }),
}));
let db: Awaited<ReturnType<typeof createP2Database>>["client"];
const source = { kind: "event", slug: "series" };
const relation = { roundEventSlug: "round", trackSlug: "track", workSlug: "story" };
const item = { ...relation, chapterSlug: "ch-17", version: 3, visibility: "published" };
const quoteSource = {
  targetType: "work_chapter",
  slug: "story",
  chapterSlug: "ch-17",
  contentRevision: 3,
  textVersion: 1,
  paragraphIndex: 1,
  offsetStart: 1,
  offsetEnd: 5,
  quoteText: "原😀句",
};
const note = { operationId: "op", bodyMarkdown: "thought", visibility: "public" };
const url = "https://powlshaw.com/api/works/story/quote-resolve?ch=ch-17&p=1&s=1&e=5&tv=1&rev=3";

function post(
  handler: (r: Request) => Promise<Response>,
  data: unknown,
  token = "device",
  cookie?: string,
) {
  return handler(
    new Request("https://powlshaw.com", {
      method: "POST",
      headers: { authorization: "Bearer " + token, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(data),
    }),
  );
}
beforeEach(async () => {
  db = (await createP2Database()).client;
  const userId = await seedUser(db, { id: "reader", profileNickname: "Reader" });
  for (const token of ["web", "wrong-domain", "device"]) {
    const id = await seedSession(db, {
      userId,
      tokenHash: hashSessionToken(token, token === "device" ? "device" : "web"),
      expiresAt: "2099-01-01T00:00:00Z",
    });
    if (token !== "web")
      await db.execute({ sql: "UPDATE sessions SET session_kind='device' WHERE id=?", args: [id] });
  }
  const workId = await seedWork(db, {
    id: "w",
    slug: "story",
    title: "Story",
    visibility: "published",
    structureMode: "multi_chapter",
    contentHtml: "preface",
    rawCustomCss: "forbidden-css",
  });
  await seedChapter(db, { workId, slug: "a", sortOrder: 1, visibility: "members_only" });
  await seedChapter(db, { workId, slug: "b", sortOrder: 1, visibility: "draft" });
  await seedChapter(db, {
    workId,
    slug: "ch-17",
    sortOrder: 1,
    version: 3,
    contentHtml: "<p>" + "x".repeat(13000) + "</p><p>前原😀句后</p>",
    visibility: "published",
  });
  const authorId = await seedAuthor(db, { slug: "pen", claimedByUserId: userId });
  await seedWorkAuthor(db, { workId, authorId });
  for (const slug of ["series", "round"])
    await seedEvent(db, { id: slug, slug, category: "special_event", status: "archived" });
  await db.execute("UPDATE events SET parent_event_id='series' WHERE id='round'");
  const trackId = await seedTrack(db, { id: "t", slug: "track", eventId: "round" });
  await seedSubmission(db, { workId, trackId, eventId: "round" });
});
afterEach(() => db.close());

it("rejects web bearers, missing credentials, and mixed credentials on all writes", async () => {
  for (const handler of [pack, validate, notes]) {
    expect((await post(handler, {}, "wrong-domain")).status).toBe(401);
    expect((await post(handler, {}, "web")).status).toBe(401);
    expect((await handler(new Request(url, { method: "POST" }))).status).toBe(401);
    expect((await post(handler, {}, "device", "ps_session=web")).status).toBe(401);
  }
});
it("pages merged event relations and chapters without gaps, withdrawn or taken-down entries", async () => {
  for (let i = 0; i < 34; i++)
    await seedChapter(db, { workId: "w", slug: "x" + i, sortOrder: 2, visibility: "published" });
  for (let i = 0; i < 18; i++) {
    const workId = await seedWork(db, { slug: "other-" + i, visibility: "published" });
    await seedSubmission(db, {
      workId,
      trackId: "t",
      eventId: "round",
      advancementStatus: i === 0 ? "withdrawn" : "none",
    });
  }
  let cursor = null;
  const slugs = new Set<string>(),
    chapters: string[] = [];
  for (let n = 0; n < 10; n++) {
    const page = await (await post(pack, { phase: "manifest", source, cursor })).json();
    expect(page.works.length).toBeLessThanOrEqual(16);
    expect(
      page.works.flatMap((w: { chapters: unknown[] }) => w.chapters).length,
    ).toBeLessThanOrEqual(32);
    for (const w of page.works) {
      slugs.add(w.workSlug);
      if (w.workSlug === "story") {
        expect(w).toMatchObject(relation);
        for (const c of w.chapters) {
          chapters.push(c.chapterSlug);
          if (c.chapterSlug === "ch-17")
            expect(c).toMatchObject({ version: 3, visibility: "published" });
        }
      }
    }
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  expect(cursor).toBeNull();
  expect(slugs.size).toBe(18);
  expect(slugs.has("other-0")).toBe(false);
  expect(chapters.slice(0, 2)).toEqual(["a", "ch-17"]);
  expect(new Set(chapters).size).toBe(36);
  expect(chapters).toHaveLength(36);
  await db.execute("UPDATE events SET taken_down_at='now' WHERE slug='round'");
  expect((await (await post(pack, { phase: "manifest", source })).json()).works).toEqual([]);
});
it("verifies collection type and uses curated membership beyond the first 30 works", async () => {
  const ids = [];
  for (let n = 0; n < 31; n++) ids.push(await seedWork(db, { visibility: "published" }));
  const postId = await seedSalonPost(db, {
    userId: "reader",
    channel: "threads",
    referencedWorkIds: [...ids, "w"],
  });
  const collection = { kind: "collection", postId };
  const req = { source: collection, phase: "manifest" };
  expect((await post(pack, req)).status).toBe(404);
  await db.execute("UPDATE salon_posts SET prefix_tag='个人合集'");
  const first = await (await post(pack, req)).json();
  const next = await (await post(pack, { ...req, cursor: first.nextCursor })).json();
  expect(next.works.at(-1).workSlug).toBe("story");
  const body = { source: collection, items: [{ workSlug: "story", version: 1 }] };
  expect(
    (await (await post(pack, { ...body, phase: "content" })).json()).items[0].contentHtml,
  ).toBe("preface");
  await db.execute("UPDATE salon_posts SET referenced_work_ids_json='[]'");
  expect((await (await post(validate, body)).json()).instructions[0].action).toBe(
    "remove_relation",
  );
});
it("uses unique point lookups for all eight items, with no content refill query", async () => {
  const open = db.transaction.bind(db);
  const queries: { sql: string; args: unknown[] }[] = [];
  vi.spyOn(db, "transaction").mockImplementationOnce(
    async (mode?: Parameters<typeof db.batch>[1]) => {
      const tx = await open(mode);
      const execute = tx.execute.bind(tx);
      vi.spyOn(tx, "execute").mockImplementation(async (statement) => {
        if (typeof statement !== "string") queries.push(statement as (typeof queries)[number]);
        return execute(statement);
      });
      return tx;
    },
  );
  const response = await post(pack, { phase: "content", source, items: Array(8).fill(item) });
  expect((await response.json()).items).toHaveLength(8);
  expect(queries.filter((q) => q.sql.includes("substr("))).toHaveLength(1);
  let upperBound = 0;
  for (const query of queries) {
    const plan = await db.execute({
      sql: "EXPLAIN QUERY PLAN " + query.sql,
      args: query.args as string[],
    });
    const steps = plan.rows.map((r) => String(r.detail));
    expect(steps.filter((s) => s.startsWith("SCAN ") && !s.includes("VIRTUAL TABLE"))).toEqual([]);
    if (steps.some((s) => s.includes("idx_events_parent"))) {
      expect(query.sql).toMatch(/LIMIT 50\b/);
      upperBound += 100;
      continue;
    }
    const drivers = steps.some((s) => s.includes("VIRTUAL TABLE")) ? 8 : 1;
    // Account for both the unique index and its table row per point probe.
    upperBound += drivers * (1 + steps.filter((s) => s.startsWith("SEARCH ")).length * 2);
  }
  expect(upperBound).toBeLessThanOrEqual(300);
});
it("avoids false removal instructions for a series exceeding the content lookup budget", async () => {
  for (let n = 0; n < 48; n++)
    await seedEvent(db, { slug: "sibling-" + n, category: "special_event", status: "archived" });
  await db.execute("UPDATE events SET parent_event_id='series' WHERE slug LIKE 'sibling-%'");
  const body = { phase: "content", source, items: [item] };
  const retry = await post(pack, body);
  expect(retry.status).toBe(409);
  expect(await retry.json()).toEqual({ error: "request_by_round" });
  expect((await post(pack, { ...body, source: { kind: "event", slug: "round" } })).status).toBe(
    200,
  );
});
it("caps content at eight and chunks by actual JSON bytes without splitting Unicode", async () => {
  const content = { phase: "content", source };
  expect((await post(pack, { ...content, items: Array(9).fill(item) })).status).toBe(400);
  const html = '😀"漢\n'.repeat(220000);
  await db.execute({
    sql: "UPDATE work_chapters SET content_html=? WHERE slug='ch-17'",
    args: [html],
  });
  let offset = 0,
    merged = "";
  for (let i = 0; i < 10; i++) {
    const response = await post(pack, { ...content, items: [{ ...item, offset }] });
    const raw = await response.text();
    expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(raw).not.toMatch(/user_id|forbidden-css|raw_custom_css/);
    const part = JSON.parse(raw).items[0];
    expect(part.contentHtml).not.toMatch(/[\uD800-\uDFFF]/u);
    merged += part.contentHtml;
    if (part.nextOffset === null) break;
    offset = part.nextOffset;
  }
  expect(merged).toBe(html);
});
it("reconciles versions, exact track membership, source loss and global revocations independently", async () => {
  const check = async () =>
    (await (await post(validate, { source, items: [item] })).json()).instructions[0];
  expect(await check()).toMatchObject({ action: "keep" });
  await db.execute("UPDATE work_chapters SET version=4 WHERE slug='ch-17'");
  expect(await check()).toMatchObject({ action: "update", version: 4 });
  await db.execute("UPDATE event_submissions SET advancement_status='withdrawn'");
  expect(await check()).toMatchObject({ action: "remove_relation" });
  expect((await post(pack, { phase: "content", source, items: [item] })).status).toBe(409);
  await db.execute("UPDATE events SET taken_down_at='now' WHERE slug='series'");
  expect(await check()).toMatchObject({ action: "remove_source" });
  await db.execute("UPDATE work_chapters SET visibility='draft' WHERE slug='ch-17'");
  expect(await check()).toMatchObject({ action: "purge_work_ref", rootRef: "work:story#ch:ch-17" });
  await db.execute("UPDATE works SET visibility='submitted_sealed'");
  expect(await check()).toMatchObject({ action: "purge_work_ref", rootRef: "work:story" });
});
it("rechecks archived series membership and parent work revisions for cached chapters", async () => {
  const items = [{ ...item, workVersion: 1, workVisibility: "published" }];
  await db.execute("UPDATE works SET version=2,visibility='members_only'");
  expect((await (await post(validate, { source, items })).json()).instructions[0]).toMatchObject({
    action: "update",
    workVersion: 2,
    workVisibility: "members_only",
  });
  await seedEvent(db, { slug: "reopened", category: "special_event", status: "writing" });
  await db.execute("UPDATE events SET parent_event_id='series' WHERE slug='reopened'");
  expect((await (await post(validate, { source, items })).json()).instructions[0].action).toBe(
    "remove_relation",
  );
  expect((await post(pack, { phase: "content", source, items: [item] })).status).toBe(409);
});
it("rolls back the post, FTS projection, receipt and limiter on a late cache marker failure", async () => {
  await db.execute(
    "CREATE TRIGGER reject_tags BEFORE INSERT ON site_settings BEGIN SELECT RAISE(ABORT,'cache rejected'); END",
  );
  await expect(post(notes, note)).rejects.toThrow("cache rejected");
  for (const table of [
    "salon_posts",
    "search_documents",
    "mobile_mutation_receipts",
    "action_rate_limits",
  ]) {
    expect((await db.execute("SELECT * FROM " + table)).rows).toHaveLength(0);
  }
});
it("stores exactly 20,000 visible code points, including an astral character crossing 8,000", async () => {
  const bodyMarkdown = "<p>" + "中".repeat(7996) + "😀" + "字".repeat(12003) + "</p>";
  expect((await post(notes, { ...note, bodyMarkdown })).status).toBe(200);
  expect((await db.execute("SELECT body_html FROM salon_posts")).rows[0]?.body_html).toBe(
    bodyMarkdown,
  );
  for (const body of [
    bodyMarkdown + "x",
    "<p>&nbsp;<br></p>",
    "<script>unsafe()</script>",
    "\ud800",
  ]) {
    expect(
      (await post(notes, { ...note, operationId: "invalid", bodyMarkdown: body })).status,
    ).toBe(400);
  }
});
it("requires a signed work for the pen and suppresses local excerpt auto-links", async () => {
  const local = { ...note, bodyMarkdown: "@story [[Story]]", localExcerpt: true };
  for (const input of [note, local])
    expect((await post(notes, { ...input, authorSlug: "pen" })).status).toBe(403);
  expect((await post(notes, local)).status).toBe(200);
  expect(
    (await db.execute("SELECT referenced_work_ids_json FROM salon_posts")).rows[0]
      ?.referenced_work_ids_json,
  ).toBe("[]");
  expect(
    (
      await post(notes, {
        ...note,
        operationId: "mention",
        bodyMarkdown: "@story",
        authorSlug: "pen",
      })
    ).status,
  ).toBe(200);
});
it("checks the quote and chapter visibility in the write, retains the complete stable reference and replays once", async () => {
  const payload = { ...note, authorSlug: "pen", quoteSource };
  expect(
    (await post(notes, { ...payload, quoteSource: { ...quoteSource, quoteText: "wrong" } })).status,
  ).toBe(409);
  await db.execute("UPDATE work_chapters SET visibility='members_only' WHERE slug='ch-17'");
  expect((await post(notes, payload)).status).toBe(403);
  await db.execute("UPDATE work_chapters SET visibility='published' WHERE slug='ch-17'");
  const first = await (await post(notes, payload)).json();
  expect(first.postId).toBeTruthy();
  const before = await db.execute("SELECT hit_count FROM action_rate_limits");
  await db.execute("UPDATE work_chapters SET visibility='draft' WHERE slug='ch-17'");
  expect(await (await post(notes, payload)).json()).toEqual(first);
  expect((await post(notes, { ...payload, bodyMarkdown: "changed" })).status).toBe(409);
  expect((await db.execute("SELECT hit_count FROM action_rate_limits")).rows).toEqual(before.rows);
  const rows = (await db.execute("SELECT * FROM salon_posts")).rows;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    prefix_tag: null,
    referenced_work_ids_json: '["w"]',
    channel: "notes",
  });
  expect(JSON.parse(String(rows[0]?.source_ref_json))).toMatchObject({
    ...quoteSource,
    chapterIndex: 2,
  });
  expect(await loadPendingTags(db)).toEqual(expect.arrayContaining(["salon", "salon:notes"]));
});
it("authorizes members-only sources by slug across reorder and preserves the mobile snapshot on edit", async () => {
  const actor = (await getSessionActor(db, "web"))!;
  await db.execute("UPDATE works SET visibility='members_only' WHERE id='w'");
  await db.execute("UPDATE work_chapters SET visibility='members_only' WHERE slug='ch-17'");
  const { postId } = await (
    await post(notes, { ...note, visibility: "members_only", quoteSource })
  ).json();
  const detail = () => loadSalonThreadDetailView(db, actor, postId);
  expect(await loadSalonThreadDetailView(db, null, postId)).toBeNull();
  expect((await loadSalonNotesView(db, null, {})).items).toHaveLength(0);
  expect((await loadSalonNotesView(db, actor, {})).items).toHaveLength(1);
  expect(JSON.stringify(await detail())).toContain(quoteSource.quoteText);
  const snapshot = async () =>
    (await db.execute("SELECT source_ref_json FROM salon_posts")).rows[0]?.source_ref_json;
  const before = await snapshot();
  await db.execute("UPDATE work_chapters SET sort_order=3 WHERE slug='a'");
  const edit = (explicit = false) =>
    updateSalonPost(db, {
      actor,
      postId,
      rawInput: {
        channel: "notes",
        title: null,
        authorSlug: null,
        visibility: "members_only",
        bodyMarkdown: "revised",
        ...(explicit ? { quoteSource: { ...quoteSource, chapterIndex: 2 } } : {}),
      },
    });
  expect(await edit()).toMatchObject({ ok: true });
  expect(await edit(true)).toMatchObject({ ok: true });
  expect(await snapshot()).toBe(before);
  expect(
    (await db.execute("SELECT referenced_work_ids_json FROM salon_posts")).rows[0]
      ?.referenced_work_ids_json,
  ).toBe('["w"]');
  await db.execute("UPDATE work_chapters SET visibility='draft' WHERE slug='ch-17'");
  expect(await detail()).toBeNull();
  expect((await loadSalonNotesView(db, actor, {})).items).toHaveLength(0);
  expect(await edit()).toMatchObject({ ok: false, code: "chapter_not_found" });
});
it("retains a whole-work member quote on edit and hides the note if its parent is unpublished", async () => {
  const actor = (await getSessionActor(db, "web"))!;
  await db.execute("UPDATE works SET visibility='members_only' WHERE id='w'");
  const ref = {
    targetType: "work",
    slug: "story",
    contentRevision: 1,
    textVersion: 1,
    paragraphIndex: 0,
    offsetStart: 0,
    offsetEnd: 7,
    quoteText: "preface",
  };
  const { postId } = await (
    await post(notes, { ...note, visibility: "members_only", quoteSource: ref })
  ).json();
  expect((await loadSalonThreadDetailView(db, actor, postId))?.item.post.quote?.quoteText).toBe(
    "preface",
  );
  expect(await loadSalonThreadDetailView(db, null, postId)).toBeNull();
  const edit = () =>
    updateSalonPost(db, {
      actor,
      postId,
      rawInput: {
        channel: "notes",
        title: null,
        authorSlug: null,
        visibility: "members_only",
        bodyMarkdown: "edited",
      },
    });
  expect(await edit()).toMatchObject({ ok: true });
  const stored = (await db.execute("SELECT source_ref_json FROM salon_posts")).rows[0]
    ?.source_ref_json;
  expect(JSON.parse(String(stored))).toMatchObject(ref);
  await db.execute("UPDATE works SET visibility='draft' WHERE id='w'");
  expect(await loadSalonThreadDetailView(db, actor, postId)).toBeNull();
  expect(await edit()).toMatchObject({ ok: false });
});
it("replays at the ten-post limit and rejects only a new operation", async () => {
  const original = await (await post(notes, note)).json();
  for (let n = 1; n < 10; n++)
    expect((await post(notes, { ...note, operationId: "op" + n })).status).toBe(200);
  expect(await (await post(notes, note)).json()).toEqual(original);
  expect((await post(notes, { ...note, operationId: "over" })).status).toBe(429);
  expect(
    (await db.execute("SELECT entity_id FROM search_documents WHERE doc_type='salon'")).rows,
  ).toHaveLength(10);
});
it("counts the 140-code-point public limit independently of UTF-16 offsets", async () => {
  const html = "😀".repeat(141);
  await db.execute({ sql: "UPDATE works SET content_html=?", args: [html] });
  for (const end of [280, 281, 282]) {
    const result = await resolveQuote(
      new Request("https://powlshaw.com/api/works/story/quote-resolve?p=0&s=0&tv=1&rev=1&e=" + end),
      { params: Promise.resolve({ slug: "story" }) },
    );
    expect(await result.json()).toEqual(
      end === 280 ? { status: "ok", quoteText: html.slice(0, end) } : { status: "unavailable" },
    );
  }
});
it("bypasses cookie auth, recovers ch-17 exactly and never caches or falls back", async () => {
  const req = new NextRequest(url, {
    headers: { cookie: "ps_session=web", "x-ps-internal-user": "spoof" },
  });
  const read = vi.spyOn(req.headers, "get");
  const result = await proxy(req);
  expect(read).not.toHaveBeenCalledWith("cookie");
  expect(result.headers.get("x-middleware-request-cookie")).toBeNull();
  expect(result.headers.get("x-middleware-request-x-ps-internal-user")).toBeNull();
  async function get(path = url) {
    const res = await resolveQuote(new Request(path), {
      params: Promise.resolve({ slug: "story" }),
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    return res.json();
  }
  expect(await get()).toMatchObject({ quoteText: quoteSource.quoteText });
  for (const path of [
    url.replace("rev=3", "rev=4"),
    url.replace("s=1", "s=3"),
    url.replace("tv=1", "tv=2"),
  ])
    expect(await get(path)).toEqual({ status: "unavailable" });
  await db.execute("UPDATE work_chapters SET visibility='members_only'");
  expect(await get()).toEqual({ status: "unavailable" });
  await db.execute("UPDATE work_chapters SET visibility='published'");
  await db.execute("UPDATE works SET visibility='members_only'");
  expect(await get()).toEqual({ status: "unavailable" });
});
it("accepts single-character chapter slugs", () => {
  expect(
    emptyRoomQuoteRefBlockSchema.safeParse({
      kind: "quote_ref",
      id: "b",
      x: 0,
      y: 0,
      material: "bare",
      scale: "note",
      ink: "primary",
      orientation: "horizontal",
      rotation: 0,
      pinned: false,
      workSlug: "story",
      chapterSlug: "a",
      paragraphIndex: 0,
      offsetStart: 0,
      offsetEnd: 1,
    }).success,
  ).toBe(true);
});

it("revokes chapter notes in both guest projections even when the ordinal has a new occupant", async () => {
  const { postId } = await (await post(notes, { ...note, authorSlug: "pen", quoteSource })).json();
  const check = async (visible: boolean) => {
    expect((await loadSalonNotesView(db, null, {})).items).toHaveLength(visible ? 1 : 0);
    expect(!!(await loadSalonThreadDetailView(db, null, postId))).toBe(visible);
  };
  await check(true);
  for (const visibility of ["members_only", "draft"]) {
    await db.execute({
      sql: "UPDATE work_chapters SET visibility=? WHERE slug='ch-17'",
      args: [visibility],
    });
    await check(false);
  }
  await db.execute(
    "UPDATE work_chapters SET slug='another', visibility='published' WHERE slug='ch-17'",
  );
  await check(false);
});

it("serves authorized co-reading manifest/chapters via /api/mobile/reading/book, returns 410 on takedown, and returns ownedAuthorSlugs on session exchange", async () => {
  const { code } = await issueCode(db, "reader", "Test Mobile");
  const exchanged = await exchangeCode(db, code);
  expect(exchanged).not.toBeNull();
  expect(exchanged?.ownedAuthorSlugs).toEqual(["pen"]);

  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO reading_books(id,slug,title,book_author,status,access_mode,copyright_basis,total_chapters,content_revision,uploaded_by_id,created_at)
          VALUES('rb1','cat-case','Cat Case','Author','active','enrolled_only','licensed',1,2,'reader',?)`,
    args: [now],
  });
  await db.execute({
    sql: `INSERT INTO reading_chapters(id,book_id,chapter_index,title,sanitized_html,word_count)
          VALUES('rc1','rb1',1,'Chapter 1','<p>Hello co-reading</p>',2)`,
  });
  // Un-enrolled user gets neutral 404
  expect((await post(readingBook, { bookSlug: "cat-case" })).status).toBe(404);

  await db.execute({
    sql: `INSERT INTO reading_enrollments(id,book_id,user_id,enrolled_at,updated_at)
          VALUES('enr1','rb1','reader',?,?)`,
    args: [now, now],
  });
  const enrCheck = await db.execute(
    "SELECT spoiler_lock_enabled FROM reading_enrollments WHERE id='enr1'",
  );
  expect(enrCheck.rows[0]?.["spoiler_lock_enabled"]).toBe(0);

  // Empty body discovers all live enrolled co-reading books for fresh accounts
  const listRes = await post(readingBook, {});
  expect(listRes.status).toBe(200);
  expect(await listRes.json()).toEqual({
    books: [
      { id: "rb1", slug: "cat-case", title: "Cat Case", bookAuthor: "Author", contentRevision: 2 },
    ],
  });

  const manifestRes = await post(readingBook, { bookSlug: "cat-case" });
  expect(manifestRes.status).toBe(200);
  expect(await manifestRes.json()).toEqual({
    title: "Cat Case",
    contentRevision: 2,
    chapters: [
      {
        ref: "1",
        chapterId: "rc1",
        chapterIndex: 1,
        contentRevision: 2,
        title: "Chapter 1",
        version: 2,
      },
    ],
  });

  const chRes = await post(readingBook, { bookSlug: "cat-case", chapterIndex: 1 });
  expect(chRes.status).toBe(200);
  expect(await chRes.json()).toEqual({
    ref: "1",
    chapterId: "rc1",
    chapterIndex: 1,
    contentRevision: 2,
    title: "Chapter 1",
    html: "<p>Hello co-reading</p>",
    version: 2,
    sharedBubbles: [],
  });

  // Takedown returns explicit 410 taken_down so mobile triggers immediate physical purge
  await db.execute("UPDATE reading_books SET status='taken_down' WHERE id='rb1'");
  const tdRes = await post(readingBook, { bookSlug: "cat-case" });
  expect(tdRes.status).toBe(410);
  expect(await tdRes.json()).toEqual({ error: "taken_down" });
});
