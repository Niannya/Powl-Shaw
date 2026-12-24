import { loadSalonThreadDetailView } from "../apps/web/src/server/queries/salon";
import { searchReadingBook } from "../apps/web/src/server/reading/search";
import {
  upsertBookBookmark,
  listBookBookmarks,
  updateBookBookmarkNote,
  deleteBookBookmark,
} from "../apps/web/src/server/reading/bookmarks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createP2Database, seedUser, seedReadingBook, seedSession } from "./helpers/p2-db";
import * as p from "../apps/web/src/server/reading/permissions";
import { enrollReadingBook } from "../apps/web/src/server/reading/enroll";
import {
  loadReadingBookOverview,
  loadViewerReadingOverview,
} from "../apps/web/src/server/reading/queries";
import { createMarginBubble } from "../apps/web/src/server/reading/bubbles";
import {
  loadRecentBookBubbles,
  loadAllBookBubblesPage,
  listMarginBubbles,
} from "../apps/web/src/server/reading/bubble-queries";
import { setReadingDeleted, takeDownReadingBook } from "../apps/web/src/server/reading/admin";
import { getSessionActor, hashSessionToken } from "../apps/web/src/server/auth/session";
import { resolveProxyActor } from "../apps/web/src/server/proxy/gate";
import { repairSoftDeletedReadingBooks } from "../apps/web/scripts/repair-soft-deleted-reading-books";
import { POST as issue } from "../apps/web/src/app/api/mobile/session/code/route";
import { POST as exchange } from "../apps/web/src/app/api/mobile/session/exchange/route";
import { POST as logout } from "../apps/web/src/app/api/mobile/session/logout/route";
import { POST as sync } from "../apps/web/src/app/api/mobile/reading/sync/route";
import { POST as time } from "../apps/web/src/app/api/mobile/reading/time/route";
import { loadReadingWorkbench } from "../apps/web/src/server/reading/workbench";
import { mutateAdminReadingChapter } from "../apps/web/src/server/reading/admin";
import { pruneMobileHistory } from "../apps/web/src/server/mobile/sync";
import { pruneExpiredCodes } from "../apps/web/src/server/mobile/session";
import { GET as feed } from "../apps/web/src/app/api/mobile/circle/feed/route";
import { POST as validate } from "../apps/web/src/app/api/mobile/circle/validate/route";

vi.mock("../apps/web/src/server/db", () => ({ getDatabase: async () => ({ client }) }));
let client: Awaited<ReturnType<typeof createP2Database>>["client"];
let user: string;
const cookie = { cookie: "ps_session=web" };
const url = "https://powlshaw.com/api/mobile/";
const post = (data: unknown, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(data),
  });
const enroll = (actor = user) =>
  enrollReadingBook(client, actor, { bookSlug: "book", authorSlug: null });
beforeEach(async () => {
  client = (await createP2Database()).client;
  user = await seedUser(client, { role: "admin" });
  await seedSession(client, {
    userId: user,
    tokenHash: hashSessionToken("web"),
    expiresAt: "2099-01-01T00:00:00Z",
  });
  await seedReadingBook(client, {
    uploadedById: user,
    id: "b",
    slug: "book",
    status: "concluded",
    accessMode: "concluded_members_readonly",
  });
  await client.execute(
    "INSERT INTO reading_chapters(id,book_id,chapter_index,title,sanitized_html,word_count) VALUES ('ch','b',9,'Nine','text',1)",
  );
});
afterEach(() => {
  client.close();
  vi.useRealTimers();
});

it("evaluates SQL and TS against the five D94 truth tables", async () => {
  const sql = [
    p.readingPublicSql(),
    p.readingOverviewSql(),
    p.readingBodySql(),
    p.readingEnrollmentSql(),
    p.readingInteractionSql(),
  ];
  for (const status of ["active", "recruiting", "concluded", "taken_down"])
    for (const deleted of [true, false])
      for (const active of [true, false])
        for (const enrolled of [true, false]) {
          const live = status !== "taken_down",
            pub = live && !deleted,
            write = active && enrolled && live;
          const expected = [
            pub,
            pub || write,
            write || (active && pub && status === "concluded"),
            active && pub,
            write,
          ];
          const book = p.bookFromRow({
            status,
            deleted_at: deleted ? "date" : null,
            taken_down_at: null,
            access_mode: "concluded_members_readonly",
          });
          expect(Object.values(p.readingPredicates(book, active, enrolled))).toEqual(expected);
          const result = await client.execute({
            sql: `SELECT ${sql.map((expr, i) => expr + " AS p" + i).join(",")} FROM
   (SELECT ? status,? deleted_at,NULL taken_down_at,NULL deleted_from_status,'concluded_members_readonly' access_mode) b,
   (SELECT 'active' status,? is_active) viewer,(SELECT ? id) enr`,
            args: [status, book.deleted_at ?? null, +active, enrolled ? "e" : null],
          });
          expect(Object.values(result.rows[0]!).map(Boolean)).toEqual(expected);
        }
  for (const flags of [{ taken_down_at: "now" }, { deleted_from_status: "taken_down" }]) {
    expect(
      Object.values(p.readingPredicates(p.bookFromRow({ status: "active", ...flags }), true, true)),
    ).toEqual(Array(5).fill(false));
  }
});

async function bubble() {
  const other = await seedUser(client);
  await client.execute({
    sql: "INSERT INTO margin_bubbles(id,target_type,target_id,user_id,display_name,quote_exact,note_text,created_at,updated_at) VALUES ('m','book_chapter','ch',?,'reader','q','shared','now','now')",
    args: [other],
  });
}
it("permits late enrollment, shows future chapters and shared notes after soft delete, blocks takedown even after restore", async () => {
  expect(await enroll()).toMatchObject({ ok: true });
  await bubble();
  expect(await setReadingDeleted(client, user, "book", true)).toMatchObject({ ok: true });
  expect(await p.findReadingBookBySlug(client, "book")).toMatchObject({
    status: "concluded",
    deleted_from_status: "concluded",
    deleted_at: expect.any(String),
  });
  expect(await loadReadingBookOverview(client, "book")).toBeNull();
  expect(await loadViewerReadingOverview(client, user, "book")).toBeTruthy();
  expect(await enroll(await seedUser(client))).toMatchObject({ ok: false });
  expect(await p.loadChapterAccess(client, "b", user, 9)).toMatchObject({
    ok: true,
    access: { canWriteBubbles: true },
  });
  expect(await loadRecentBookBubbles(client, user, "book")).toMatchObject([
    { isSpoilerFolded: false, noteText: "shared" },
  ]);
  expect(
    await loadAllBookBubblesPage(client, user, "book", { chapterIndex: 9, q: "shared" }),
  ).toMatchObject({ ok: true, data: { items: [{ noteText: "shared", isSpoilerFolded: false }] } });
  const note = {
    targetType: "book_chapter",
    targetRef: "ch",
    authorSlug: null,
    quoteExact: "",
    quotePrefix: "",
    quoteSuffix: "",
    paragraphIndex: -1,
    charOffsetStart: 0,
    charOffsetEnd: 0,
    noteText: "whole chapter",
    visibility: "co_reading_shared",
  } as const;
  expect(await createMarginBubble(client, user, note)).toMatchObject({ ok: true });
  const visible = await listMarginBubbles(client, user, { bookSlug: "book", chapterIndex: 9 });
  expect(visible).toMatchObject({
    ok: true,
    bubbles: expect.arrayContaining([expect.objectContaining({ noteText: "shared" })]),
  });
  expect(await takeDownReadingBook(client, user, "book")).toMatchObject({ ok: true });
  expect(await setReadingDeleted(client, user, "book", false)).toMatchObject({ ok: true });
  expect(await p.loadChapterAccess(client, "b", user, 9)).toMatchObject({ ok: false });
});
it("repairs only the legacy soft-delete signature, once", async () => {
  await seedReadingBook(client, {
    uploadedById: user,
    id: "other",
    status: "taken_down",
    accessMode: "enrolled_only",
  });
  await client.execute(
    "UPDATE reading_books SET status='taken_down',deleted_at='date',deleted_from_status='active',taken_down_at=CASE WHEN id='other' THEN 'date' END",
  );
  expect(await repairSoftDeletedReadingBooks(client)).toBe(1);
  expect((await p.findReadingBookById(client, "b"))?.status).toBe("taken_down");
  expect(await repairSoftDeletedReadingBooks(client, true)).toBe(1);
  expect(await repairSoftDeletedReadingBooks(client, true)).toBe(0);
  expect(await p.findReadingBookById(client, "b")).toMatchObject({
    status: "active",
    deleted_at: "date",
  });
  expect((await p.findReadingBookById(client, "other"))?.status).toBe("taken_down");
});

async function challenge() {
  const response = await issue(post({ deviceLabel: "test" }, cookie));
  expect(response.status).toBe(200);
  return (await response.json()).code as string;
}
async function device() {
  const code = await challenge();
  const response = await exchange(post({ code }));
  expect(response.status).toBe(200);
  expect((await exchange(post({ code }))).status).toBe(401);
  return (await response.json()).token as string;
}
it("expires hashed challenges at 30s and rejects mixed credentials and cross-kind tokens", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const code = await challenge();
  expect(
    (await client.execute("SELECT code_hash FROM mobile_session_codes")).rows[0]?.["code_hash"],
  ).toBe(hashSessionToken(code));
  vi.setSystemTime(Date.now() + 30000);
  expect((await exchange(post({ code }))).status).toBe(401);
  const token = await device(),
    auth = { authorization: "Bearer " + token };
  expect(await getSessionActor(client, token)).toBeNull();
  expect(await resolveProxyActor(client, token, Math.floor(Date.now() / 1000))).toBeNull();
  expect((await issue(post({}, { ...auth, ...cookie }))).status).toBe(401);
  expect((await logout(post({}, { ...auth, ...cookie }))).status).toBe(401);
  expect((await logout(post({}, { authorization: "Bearer web" }))).status).toBe(401);
  await client.execute(
    "INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at,parent_session_id) SELECT 'child',user_id,'childhash',expires_at,created_at,id FROM sessions WHERE session_kind='device'",
  );
  expect((await logout(post({}, auth))).status).toBe(200);
  expect((await client.execute("SELECT session_kind FROM sessions")).rows).toEqual([
    { session_kind: "web" },
  ]);
});
it("advances past invisible candidates in one batch and revalidates cached references", async () => {
  await enroll();
  await bubble();
  const headers = { authorization: "Bearer " + (await device()) };
  await client.execute(
    "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<30) INSERT INTO mobile_circle_feed(kind,entity_ref,created_at) SELECT 'bubble','gone'||i,'now' FROM n",
  );
  const get = async (cursor = "") =>
    (await feed(new Request(url + "circle/feed" + cursor, { headers }))).json();
  // Vitest infers only the last (string) overload of Client.execute.
  type Transaction = Awaited<ReturnType<typeof client.transaction>>;
  const reader: Pick<Transaction, "execute"> = client;
  const reads = vi.spyOn(reader, "execute");
  expect(await get()).toMatchObject({ items: [], cursor: 2 });
  const queries = reads.mock.calls
    .map(([q]) => q)
    .filter((q) => typeof q !== "string" && q.sql.includes("mobile_circle_feed"));
  reads.mockRestore();
  expect(queries).toHaveLength(1);
  const query = queries[0];
  if (!query || typeof query === "string") throw Error("expected bound feed query");
  const plan = await client.execute({ ...query, sql: "EXPLAIN QUERY PLAN " + query.sql });
  const detail = plan.rows.map((row) => String(row["detail"])).join("\n");
  expect(detail).toMatch(/SEARCH mobile_circle_feed USING INTEGER PRIMARY KEY/);
  expect(detail).toContain("uniq_reading_enrollment");
  expect(detail).not.toMatch(/SCAN (?:m|ch|b|viewer|enr|x)\b/);
  expect(await get("?cursor=2")).toMatchObject({ items: [{ entityRef: "m" }], cursor: 1 });
  const refs = [{ kind: "bubble", entityRef: "m" }];
  const check = async () => (await validate(post({ refs }, headers))).json();
  expect(await check()).toEqual({ valid: refs });
  for (const update of [
    "visibility='private_self'",
    "visibility='co_reading_shared',note_text='[批注已撤回]'",
  ]) {
    await client.execute("UPDATE margin_bubbles SET " + update);
    expect(await check()).toEqual({ valid: [] });
  }
  await client.execute("UPDATE margin_bubbles SET note_text='note'");
  await client.execute("UPDATE reading_books SET status='taken_down'");
  expect(await check()).toEqual({ valid: [] });
  expect((await validate(post({ refs: Array(101).fill(refs[0]) }, headers))).status).toBe(400);
});
it("validates live excerpt visibility and removes withdrawn or private cache entries", async () => {
  const headers = { authorization: "Bearer " + (await device()) };
  await client.execute({
    sql: "INSERT INTO local_reading_shares(id,user_id,book_identity,policy_mask,updated_at) VALUES('s',?,'book',0,'now')",
    args: [user],
  });
  await client.execute({
    sql: "INSERT INTO local_reading_excerpts(id,user_id,share_id,quote_text,visibility,created_at,updated_at) VALUES('x',?,'s','quote','members_only','now','now')",
    args: [user],
  });
  const refs = [{ kind: "excerpt", entityRef: "x" }];
  const check = async () => (await validate(post({ refs }, headers))).json();
  expect(await check()).toEqual({ valid: refs });
  await client.execute("UPDATE local_reading_excerpts SET visibility='private_self'");
  expect(await check()).toEqual({ valid: [] });
  await client.execute("DELETE FROM local_reading_excerpts");
  expect(await check()).toEqual({ valid: [] });
});
it("accepts up to an hour of mobile time and rejects oversized or malformed batches", async () => {
  await enroll();
  const headers = { authorization: "Bearer " + (await device()) };
  const send = (spans: unknown[]) =>
    time(post({ bookSlug: "book", operationId: "hour", spans }, headers));
  const span = { startSec: 1700000000, endSec: 1700003600 };
  expect((await send(Array(25).fill(span))).status).toBe(400);
  expect((await send([{ ...span, endSec: span.endSec + 1 }])).status).toBe(400);
  expect((await send([{ ...span, endSec: span.startSec }])).status).toBe(400);
  expect(await (await send([span])).json()).toMatchObject({ ok: true, outsideWindowSeconds: 3600 });
});
it("bounds stream pages, resets on soft deletion and keeps subscriptions private", async () => {
  const headers = { authorization: "Bearer " + (await device()) };
  const read = () => sync(post({ bookSlug: "book", epoch: 1, cursor: 0 }, headers));
  expect((await read()).status).toBe(404);
  await enroll();
  expect((await read()).status).toBe(200);
  await client.execute(
    "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<101) INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,op,created_at) SELECT s.id,n.i,'chapter','ch','upsert','now' FROM mobile_streams s,n",
  );
  const page = await (await read()).json();
  expect(page.changes).toHaveLength(100);
  expect(page.changes[0]).toMatchObject({
    entityRef: "9",
    chapterId: "ch",
    chapterIndex: 9,
    contentRevision: 1,
  });
  expect(page).toMatchObject({ cursor: 100, hasMore: true });
  await setReadingDeleted(client, user, "book", true);
  expect(await (await read()).json()).toMatchObject({
    reset: true,
    epoch: 2,
    cursor: 102,
    changes: [],
  });
  expect((await sync(post({ userId: "someone-else" }, headers))).status).toBe(400);
});
it("separates readers with identical labels and never returns account IDs in the filter", async () => {
  await enroll();
  await bubble();
  const other = await seedUser(client);
  await client.execute({
    sql: "INSERT INTO margin_bubbles(id,target_type,target_id,user_id,display_name,quote_exact,note_text,created_at,updated_at) VALUES ('m2','book_chapter','ch',?,'reader','q','shared','now','now')",
    args: [other],
  });
  await client.execute("UPDATE users SET profile_nickname='reader'");
  const read = async () => {
    const result = await loadReadingWorkbench(client, user, "book", 9);
    if (!result.ok) throw Error(result.reason);
    return JSON.parse(JSON.stringify(result.workbench)) as {
      bubbles: { readerKey: string }[];
      coReaderOptions: { readerKey: string; displayName: string }[];
    };
  };
  const { bubbles, coReaderOptions } = await read();
  expect(coReaderOptions).toHaveLength(2);
  expect(new Set(coReaderOptions.map((o) => o.displayName)).size).toBe(1);
  expect(new Set(coReaderOptions.map((o) => o.readerKey)).size).toBe(2);
  for (const option of coReaderOptions) {
    expect(option.readerKey).toMatch(/^[\w-]{22}$/);
    expect(bubbles.filter((b) => b.readerKey === option.readerKey)).toHaveLength(1);
  }
  expect(JSON.stringify(coReaderOptions)).not.toContain(other);
  expect((await read()).coReaderOptions).toEqual(coReaderOptions);
});

it("resets an existing book subscription exactly once on a chapter rename", async () => {
  await enroll();
  const headers = { authorization: "Bearer " + (await device()) };
  const read = async () =>
    (await sync(post({ bookSlug: "book", epoch: 1, cursor: 0 }, headers))).json();
  expect(await read()).toMatchObject({ contentRevision: 1, reset: false });
  expect(
    await mutateAdminReadingChapter(client, user, "book", {
      action: "rename",
      chapterId: "ch",
      title: "new",
    }),
  ).toMatchObject({ ok: true });
  expect(await read()).toMatchObject({ contentRevision: 2, reset: true, epoch: 2, cursor: 1 });
});

it("bounds cleanup and resets only readers behind the compacted floor", async () => {
  await enroll();
  const headers = { authorization: "Bearer " + (await device()) };
  const read = async (cursor: number) =>
    (await sync(post({ bookSlug: "book", epoch: 1, cursor }, headers))).json();
  await read(0);
  await client.execute(
    "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<2501) INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,op,created_at) SELECT s.id,n.i,'chapter','ch','upsert','now' FROM mobile_streams s,n",
  );
  const now = new Date();
  for (const sql of [
    "INSERT INTO mobile_session_codes(code_hash,user_id,device_label,expires_at,created_at) SELECT 'code'||i,?,'device',stamp,stamp FROM rows_to_add",
    "INSERT INTO mobile_mutation_receipts(user_id,operation_id,digest,response_json,created_at) SELECT ?,'op'||i,'hash','{}',stamp FROM rows_to_add",
  ])
    await client.execute({
      sql: `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<502), rows_to_add AS (SELECT i,CASE WHEN i=502 THEN '2099-01-01' ELSE '2001-01-01' END stamp FROM n) ${sql}`,
      args: [user],
    });
  expect(await pruneExpiredCodes(client, now)).toBe(500);
  expect(await pruneMobileHistory(client, now)).toEqual({
    mobile_mutation_receipts: 500,
    mobile_changes: 500,
  });
  expect(await read(499)).toMatchObject({ reset: true, cursor: 2501 });
  expect(await read(500)).toMatchObject({ reset: false, cursor: 600 });
  expect(await pruneExpiredCodes(client, now)).toBe(1);
  expect(await pruneMobileHistory(client, now)).toEqual({
    mobile_mutation_receipts: 1,
    mobile_changes: 1,
  });
  expect(await read(500)).toMatchObject({ reset: true });
  expect(await read(501)).toMatchObject({ reset: false });
  expect((await client.execute("SELECT COUNT(*) AS n FROM mobile_changes")).rows[0]?.n).toBe(2000);
});

it("credits overlapping Bearer intervals exactly once across time and sync without moving resume", async () => {
  await enroll();
  const headers = { authorization: "Bearer " + (await device()) };
  await client.execute(
    "UPDATE reading_enrollments SET enrolled_at='2020-01-01T00:00:00Z',last_chapter_index=9,last_scroll_paragraph=12",
  );
  const endSec = Math.floor(Date.now() / 1000);
  const payload = {
    bookSlug: "book",
    operationId: "spans",
    spans: [{ startSec: endSec - 60, endSec }],
  };
  for (let i = 0; i < 2; i++)
    expect(await (await time(post(payload, headers))).json()).toMatchObject({
      ok: true,
      readingSeconds: 60,
    });
  const flush = {
    bookSlug: "book",
    operationId: "sync",
    timeOnly: true,
    readingIntervals: [{ startEpochSec: endSec - 90, endEpochSec: endSec - 30 }],
  };
  const res = await sync(post(flush, headers));
  expect(await res.json()).toMatchObject({ ok: true, readingSeconds: 90 });
  expect(await (await time(post(flush, headers))).json()).toMatchObject({
    ok: true,
    readingSeconds: 90,
  });
  expect((await sync(post({ ...flush, readingIntervals: [] }, headers))).status).toBe(400);
  expect((await time(post(flush))).status).toBe(401);
  expect(
    (
      await client.execute(
        "SELECT last_chapter_index,last_scroll_paragraph,reading_seconds FROM reading_enrollments",
      )
    ).rows[0],
  ).toEqual({ last_chapter_index: 9, last_scroll_paragraph: 12, reading_seconds: 90 });
});

it("registers scoped deltas and refuses sync or time after takedown", async () => {
  await enroll();
  const headers = { authorization: "Bearer " + (await device()) };
  const read = () => sync(post({ bookSlug: "book", epoch: 1, cursor: 0 }, headers));
  expect((await read()).status).toBe(200);
  await bubble();
  expect(await (await read()).json()).toMatchObject({ changes: [{ entityRef: "m" }] });
  const now = Math.floor(Date.now() / 1000);
  const send = () =>
    time(
      post(
        { bookSlug: "book", operationId: "time", spans: [{ startSec: now - 5, endSec: now }] },
        headers,
      ),
    );
  expect((await send()).status).toBe(200);
  await client.execute("UPDATE reading_books SET taken_down_at='now'");
  expect((await read()).status).toBe(404);
  expect((await send()).status).toBe(404);
});

it("keeps soft-deleted book Salon quotes for enrolled members only until takedown", async () => {
  await enroll();
  const actor = await getSessionActor(client, "web");
  await client.execute({
    sql: "INSERT INTO salon_posts(id,user_id,display_name,channel,referenced_work_ids_json,body_markdown,body_html,source_ref_json,visibility,last_activity_at,created_at) VALUES('post',?,'reader','notes','[]','note','note',?,'members_only','now','now')",
    args: [user, JSON.stringify({ targetType: "book_chapter", bookId: "b", chapterIndex: 9 })],
  });
  await client.execute("UPDATE reading_books SET deleted_at='now'");
  expect(await loadSalonThreadDetailView(client, actor, "post")).not.toBeNull();
  expect(await loadSalonThreadDetailView(client, null, "post")).toBeNull();
  expect(await loadSalonThreadDetailView(client, { ...actor!, id: "other" }, "post")).toBeNull();
  await client.execute("UPDATE reading_books SET status='taken_down'");
  expect(await loadSalonThreadDetailView(client, actor, "post")).toBeNull();
});
it.each(["text", "bubbles", "list"] as const)(
  "gates %s inside the protected SELECT after takedown",
  async (scope) => {
    await enroll();
    await client.execute({
      sql: "INSERT INTO margin_bubbles(id,target_type,target_id,user_id,display_name,quote_exact,note_text,created_at,updated_at) VALUES ('m','book_chapter','ch',?,'reader','text','text','now','now')",
      args: [user],
    });
    expect(
      (await upsertBookBookmark(client, user, "book", { chapterIndex: 9, paragraphIndex: 0 })).ok,
    ).toBe(true);
    const execute = client.execute.bind(client);
    const reader = {
      execute: async (statement: Parameters<typeof execute>[0]) => {
        const result = await execute(statement);
        await execute("UPDATE reading_books SET status='taken_down'");
        return result;
      },
    };
    if (scope === "list")
      expect(await listBookBookmarks(reader, user, "book")).toEqual({ ok: true, bookmarks: [] });
    else
      expect(await searchReadingBook(reader, user, "book", { scope, q: "text" })).toMatchObject({
        ok: true,
        textHits: [],
        bubbleHits: [],
      });
  },
);
it.each(["upsert", "note", "delete"])(
  "rechecks bookmark %s in the write transaction",
  async (action) => {
    await enroll();
    const input = { chapterIndex: 9, paragraphIndex: 0, noteLabel: "old" };
    const result = await upsertBookBookmark(client, user, "book", input);
    if (!result.ok) throw Error(result.code);
    const id = result.bookmark.id;
    const begin = client.transaction.bind(client);
    const spy = vi.spyOn(client, "transaction").mockImplementationOnce(async () => {
      await client.execute("UPDATE reading_books SET status='taken_down'");
      return begin("write");
    });
    const outcome =
      action === "upsert"
        ? await upsertBookBookmark(client, user, "book", { ...input, noteLabel: "new" })
        : action === "note"
          ? await updateBookBookmarkNote(client, user, "book", id, { noteLabel: "new" })
          : await deleteBookBookmark(client, user, "book", id);
    expect(spy).toHaveBeenCalledWith("write");
    expect(outcome).toMatchObject({ ok: false, status: 404 });
    expect((await client.execute("SELECT note_label FROM reading_bookmarks")).rows).toEqual([
      { note_label: "old" },
    ]);
  },
);
