import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MOBILE_V3_ENDPOINTS, type MobileV3Response } from "@powlshaw/contracts";
import {
  createP2Database,
  seedUser,
  seedSession,
  seedWork,
  seedAuthor,
  seedWorkAuthor,
  seedEvent,
  seedTrack,
  seedSubmission,
  seedReview,
  seedChapter,
  seedReadingBook,
  seedSalonPost,
} from "./helpers/p2-db";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import * as publicBadges from "../apps/web/src/server/auth/public-badges";
import { loadInboxPage } from "../apps/web/src/server/notifications/inbox";
import { hashInboxRssToken, renderInboxRss } from "../apps/web/src/server/notifications/rss";
import { WITHDRAWN_BUBBLE_PLACEHOLDER } from "../apps/web/src/server/reading/bubbles";
import { createSalonReply, deleteSalonReply } from "../apps/web/src/server/salon/write";
import { GET as feed } from "../apps/web/src/app/api/mobile/circle/feed/route";
import { POST as validate } from "../apps/web/src/app/api/mobile/circle/validate/route";
import {
  GET as shares,
  POST as saveShare,
} from "../apps/web/src/app/api/mobile/circle/shares/route";
import {
  GET as excerpts,
  POST as saveExcerpt,
} from "../apps/web/src/app/api/mobile/circle/excerpts/route";
import { POST as replyExcerpt } from "../apps/web/src/app/api/mobile/circle/excerpts/reply/route";
import { POST as reactExcerpt } from "../apps/web/src/app/api/mobile/circle/excerpts/react/route";
import { GET as bulletins } from "../apps/web/src/app/api/mobile/powlshaw/bulletins/route";
import { GET as salonList } from "../apps/web/src/app/api/mobile/powlshaw/salon/list/route";
import { GET as salonDetail } from "../apps/web/src/app/api/mobile/powlshaw/salon/detail/route";
import { POST as salonNote } from "../apps/web/src/app/api/mobile/powlshaw/salon/notes/route";
import { POST as salonReply } from "../apps/web/src/app/api/mobile/powlshaw/salon/reply/route";
import { GET as catalog } from "../apps/web/src/app/api/mobile/powlshaw/library/catalog/route";
import { GET as work } from "../apps/web/src/app/api/mobile/powlshaw/library/work/route";
import { GET as summary } from "../apps/web/src/app/api/mobile/inbox/summary/route";
import { GET as inbox } from "../apps/web/src/app/api/mobile/inbox/list/route";
import { POST as markRead } from "../apps/web/src/app/api/mobile/inbox/read/route";

vi.mock("server-only", () => ({}));
vi.mock("../packages/db/src/client", async (original) => ({
  ...(await original<typeof import("../packages/db/src/client")>()),
  getDatabase: async () => ({ client: db }),
}));
let db: Awaited<ReturnType<typeof createP2Database>>["client"];
const handlers = {
  "GET circle/feed": feed,
  "POST circle/validate": validate,
  "GET circle/shares": shares,
  "POST circle/shares": saveShare,
  "GET circle/excerpts": excerpts,
  "POST circle/excerpts": saveExcerpt,
  "POST circle/excerpts/reply": replyExcerpt,
  "POST circle/excerpts/react": reactExcerpt,
  "GET powlshaw/bulletins": bulletins,
  "GET powlshaw/salon/list": salonList,
  "GET powlshaw/salon/detail": salonDetail,
  "POST powlshaw/salon/notes": salonNote,
  "POST powlshaw/salon/reply": salonReply,
  "GET powlshaw/library/catalog": catalog,
  "GET powlshaw/library/work": work,
  "GET inbox/summary": summary,
  "GET inbox/list": inbox,
  "POST inbox/read": markRead,
};
type Id = keyof typeof handlers;
beforeEach(async () => {
  db = (await createP2Database()).client;
  for (const userId of ["alice", "bob"]) {
    await seedUser(db, { id: userId, profileNickname: "昵称" + userId });
    const id = await seedSession(db, {
      userId,
      tokenHash: hashSessionToken(userId, "device"),
      expiresAt: "2099-01-01T00:00:00Z",
    });
    await db.execute({ sql: "UPDATE sessions SET session_kind='device' WHERE id=?", args: [id] });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

async function call<I extends Id>(
  id: I,
  input: Record<string, unknown> = {},
  token = "alice",
  status = 200,
  cookie = false,
) {
  const spec = MOBILE_V3_ENDPOINTS.find((s) => s.id === id)!;
  const url = new URL(spec.path, "https://powlshaw.com");
  if (spec.method === "GET")
    for (const [key, value] of Object.entries(input))
      url.searchParams.set(key, typeof value === "string" ? value : JSON.stringify(value));
  const response = await handlers[id](
    new Request(url, {
      method: spec.method,
      headers: {
        "X-PowlShaw-Client-Api": "v3",
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...(cookie ? { cookie: "ps_session=web" } : {}),
      },
      ...(spec.method === "POST" ? { body: JSON.stringify(input) } : {}),
    }),
  );
  const raw = await response.json();
  expect(response.status, id + " " + JSON.stringify(raw)).toBe(status);
  expect(response.headers.get("cache-control")).toContain("private, no-store");
  expect(JSON.stringify(raw)).not.toContain("reviewer_user_id");
  const result = spec.output.parse(raw) as MobileV3Response<Id>;
  expect(result.ok).toBe(status === 200);
  return result;
}
async function ok<I extends Id>(id: I, input: Record<string, unknown> = {}, token = "alice") {
  const result = await call(id, input, token);
  if (!result.ok) throw new Error(result.error.code);
  return result.data as SuccessData<MobileV3Response<I>>;
}

type SuccessData<T> = T extends { ok: true; data: infer D } ? D : never;

it("propagates Next prerender aborts and logs only the operation and code on real failures", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const abort = Object.assign(new Error("prerender"), { digest: "DYNAMIC_SERVER_USAGE" });
  vi.spyOn(db, "execute")
    .mockRejectedValueOnce(abort)
    .mockRejectedValueOnce(new Error("internal detail"));
  const id = "GET powlshaw/salon/list";
  await expect(call(id, {}, "")).rejects.toBe(abort);
  expect(log).not.toHaveBeenCalled();
  await call(id, {}, "", 500);
  expect(log.mock.calls).toEqual([[id, "internal_error"]]);
});

it("requires a live device and rejects mixed credentials for every private operation", async () => {
  for (const id of Object.keys(handlers) as Id[]) {
    if (MOBILE_V3_ENDPOINTS.find((s) => s.id === id)?.auth !== "required") continue;
    for (const token of ["", "invalid", "alice"]) await call(id, {}, token, 401, token === "alice");
  }
  await db.execute("DELETE FROM sessions");
  await call("GET inbox/summary", {}, "alice", 401);
  await call("GET powlshaw/salon/list", {}, "alice", 401);
});

const book = (bookIdentity: string) => ({
  kind: "book",
  operationId: "create-" + bookIdentity,
  expectedRevision: 0,
  bookIdentity,
  policyMask: 3,
  title: bookIdentity,
  author: "书作者",
});
async function share(identity: string) {
  const card = await ok("POST circle/shares", book(identity));
  if (card.kind !== "book") throw new Error("expected book");
  return card.shareId;
}
const withdraw = (identity: string) => ({
  kind: "book",
  operationId: "withdraw-" + identity,
  expectedRevision: 1,
  bookIdentity: identity,
  policyMask: 0,
});
it("reuses a committed share for a retry without overwriting changed or withdrawn metadata", async () => {
  const input = { ...book("retry"), policyMask: 19, progress: 0.375, reuseMatching: true };
  const first = await ok("POST circle/shares", input);
  expect(await ok("POST circle/shares", { ...input, operationId: "second-attempt" })).toEqual(
    first,
  );
  await call(
    "POST circle/shares",
    { ...input, operationId: "changed-progress", progress: 0.75 },
    "alice",
    409,
  );
  if (first.kind !== "book") throw new Error("book");
  await ok("POST circle/excerpts", {
    shareId: first.shareId,
    operationId: "retry-excerpt",
    quoteText: "文",
    noteText: "",
    visibility: "public",
    expectedRevision: 0,
  });
  expect((await ok("GET circle/feed", {}, "bob")).items[0]).toMatchObject({
    excerpt: { book: { progress: 0.375 } },
  });
  await ok("POST circle/shares", withdraw("retry"));
  await call("POST circle/shares", { ...input, operationId: "stale-retry" }, "alice", 409);
});

it("checks policy, ownership, revisions and live list contents on both reads and retries", async () => {
  const save = "POST circle/shares";
  for (const policyMask of [-1, 128, 1])
    await call(save, { ...book("hidden"), policyMask }, "alice", 400);
  const first = await share("sensitive");
  expect(await share("sensitive")).toBe(first);
  const second = await share("other");
  await call(save, { ...book("sensitive"), operationId: "stale" }, "alice", 409);
  await call(save, { ...book("sensitive"), title: "changed" }, "alice", 409);
  const list = {
    kind: "list",
    operationId: "list",
    expectedRevision: 0,
    title: "书单",
    description: "推荐",
    visibility: "public",
    items: [
      { shareId: first, recommendation: "秘密推荐" },
      { shareId: second, recommendation: "常读常新" },
    ],
  };
  await call(save, list, "bob", 403);
  const card = await ok(save, list);
  if (card.kind !== "list") throw new Error("expected list");
  expect(card.items.map((item) => item.recommendation)).toEqual(["秘密推荐", "常读常新"]);
  expect(await ok(save, list)).toEqual(card);
  const refs = [{ kind: "list", entityRef: card.listId }];
  expect(await ok("POST circle/validate", { refs }, "bob")).toEqual({ valid: refs });
  expect((await ok("GET circle/feed", {}, "bob")).items[0]).toMatchObject({ list: card });
  const listTarget = { entityKind: "list", excerptRef: card.listId };
  const like = { ...listTarget, operationId: "list-like", desiredState: true };
  expect(await ok("POST circle/excerpts/react", like, "bob")).toEqual({ active: true, count: 1 });
  expect(await ok("POST circle/excerpts/react", like, "bob")).toEqual({ active: true, count: 1 });
  await ok(
    "POST circle/excerpts/reply",
    { ...listTarget, operationId: "list-reply", body: "好书" },
    "bob",
  );
  expect((await ok("GET circle/feed", {}, "bob")).items[0]).toMatchObject({
    likeCount: 1,
    viewerLiked: true,
    replyCount: 1,
    replies: [{ body: "好书" }],
  });
  expect((await ok("GET circle/feed")).items[0]).toMatchObject({ viewerLiked: false });
  expect(
    await ok(
      "POST circle/excerpts/react",
      { ...like, operationId: "list-unlike", desiredState: false },
      "bob",
    ),
  ).toEqual({ active: false, count: 0 });
  expect((await ok("GET circle/shares", { kind: "book" })).items).toHaveLength(2);
  await ok(save, withdraw("sensitive"));
  for (const result of [
    await ok("GET circle/feed", {}, "bob"),
    await ok("GET circle/shares", { kind: "list" }),
    await ok(save, list),
  ]) {
    expect(JSON.stringify(result)).not.toMatch(/sensitive|秘密推荐/);
    expect(JSON.stringify(result)).toContain("常读常新");
  }
  expect(await ok(save, book("sensitive"))).toMatchObject({
    policyMask: 0,
    title: null,
    author: null,
  });
  await ok(save, withdraw("other"));
  expect((await ok("GET circle/feed", {}, "bob")).items).toEqual([]);
  await call("POST circle/excerpts/react", { ...like, operationId: "gone" }, "bob", 404);
  expect((await ok("GET circle/shares")).items).toEqual([]);
  expect(await ok("POST circle/validate", { refs })).toEqual({ valid: [] });
  await call(save, list, "alice", 404);
});

it("keeps private lists owner-only and updates their visibility with optimistic locking", async () => {
  const shareId = await share("local");
  const input = {
    kind: "list",
    operationId: "private",
    expectedRevision: 0,
    title: "私人",
    description: "",
    visibility: "private_self",
    items: [{ shareId, recommendation: "hello" }],
  };
  const card = await ok("POST circle/shares", input);
  if (card.kind !== "list") throw new Error("expected list");
  expect((await ok("GET circle/feed")).items).toEqual([]);
  const update = {
    ...input,
    operationId: "publish",
    listId: card.listId,
    expectedRevision: 1,
    visibility: "members_only",
  };
  expect(await ok("POST circle/shares", update)).toMatchObject({ revision: 2 });
  await call("POST circle/shares", { ...update, operationId: "stale" }, "alice", 409);
  expect((await ok("GET circle/feed", { kind: "list" }, "bob")).items).toHaveLength(1);
  await ok("POST circle/shares", {
    ...update,
    operationId: "hide",
    expectedRevision: 2,
    visibility: "private_self",
  });
  expect((await ok("GET circle/feed", {}, "bob")).items).toEqual([]);
  await ok("POST circle/shares", { ...update, operationId: "show", expectedRevision: 3 });
  expect((await ok("GET circle/feed", {}, "bob")).items).toHaveLength(1);
});

it("removes revoked fields from nested books and enforces private excerpt revisions", async () => {
  const shareId = await share("local");
  await ok("POST circle/shares", {
    kind: "list",
    operationId: "list",
    expectedRevision: 0,
    title: "合集",
    description: "",
    visibility: "public",
    items: [{ shareId, recommendation: "推荐" }],
  });
  const excerpt = {
    shareId,
    operationId: "private",
    expectedRevision: 0,
    visibility: "private_self",
    quoteText: "private quote",
    noteText: "",
  };
  const { id: excerptRef } = await ok("POST circle/excerpts", excerpt);
  expect((await ok("GET circle/excerpts", {}, "bob")).items).toEqual([]);
  expect((await ok("GET circle/excerpts")).items).toHaveLength(1);
  await call(
    "POST circle/excerpts/react",
    { operationId: "blocked", excerptRef, desiredState: true },
    "bob",
    404,
  );
  const edit = {
    ...excerpt,
    operationId: "publish",
    expectedRevision: 1,
    excerptRef,
    visibility: "members_only",
  };
  const updated = await ok("POST circle/excerpts", edit);
  expect(updated.revision).toBeGreaterThan(1);
  expect(
    await call("POST circle/excerpts", { ...edit, operationId: "stale" }, "alice", 409),
  ).toMatchObject({
    error: { code: "revision_conflict", details: { currentRevision: updated.revision } },
  });
  await ok("POST circle/shares", {
    kind: "book",
    bookIdentity: "local",
    operationId: "mask",
    policyMask: 1,
    expectedRevision: 1,
    title: "local",
  });
  const first = await ok("GET circle/feed", { limit: 1 }, "bob");
  expect(first.items).toMatchObject([
    {
      kind: "excerpt",
      excerpt: { revision: updated.revision, book: { author: null, title: "local" } },
    },
  ]);
  const second = await ok("GET circle/feed", { cursor: first.nextCursor }, "bob");
  expect(second.items).toMatchObject([
    { kind: "list", list: { items: [{ book: { author: null, title: "local" } }] } },
  ]);
  expect(second.nextCursor).toBeNull();
});

it("deduplicates excerpts, replies and desired-state reactions, including stale outbox deliveries", async () => {
  const shareId = await share("book");
  const input = {
    shareId,
    operationId: "excerpt",
    quoteText: "原文",
    noteText: "感想",
    visibility: "public",
    expectedRevision: 0,
  };
  await call("POST circle/excerpts", input, "bob", 403);
  const { id: excerptRef } = await ok("POST circle/excerpts", input);
  expect(await ok("POST circle/excerpts", input)).toEqual({ id: excerptRef, revision: 1 });
  expect((await ok("GET circle/excerpts", { shareId }, "bob")).items[0]).toMatchObject({
    excerptRef,
    book: { title: "book" },
  });
  const refs = [{ kind: "excerpt", entityRef: excerptRef }];
  expect(await ok("POST circle/validate", { refs }, "bob")).toEqual({ valid: refs });
  expect((await ok("GET circle/feed", { kind: "excerpt" }, "bob")).items[0]).toMatchObject({
    entityRef: excerptRef,
  });
  const reply = { excerptRef, body: "回应", operationId: "reply" };
  const send = () => ok("POST circle/excerpts/reply", reply, "bob");
  expect(await send()).toEqual(await send());
  expect((await db.execute("SELECT id FROM local_excerpt_replies")).rows).toHaveLength(1);
  const like = (operationId: string, desiredState: boolean) =>
    ok("POST circle/excerpts/react", { operationId, desiredState, excerptRef }, "bob");
  expect(await like("on", true)).toEqual({ active: true, count: 1 });
  expect(await like("again", true)).toEqual({ active: true, count: 1 });
  expect((await ok("GET circle/feed", { kind: "excerpt" }, "bob")).items[0]).toMatchObject({
    likeCount: 1,
    viewerLiked: true,
    replyCount: 1,
    replies: [{ body: "回应" }],
  });
  expect(await like("off", false)).toEqual({ active: false, count: 0 });
  await like("on", true);
  expect((await db.execute("SELECT * FROM local_excerpt_reactions")).rows).toHaveLength(0);
  const legacy = new Request("https://powlshaw.com", { headers: { authorization: "Bearer bob" } });
  expect(await (await feed(legacy)).json()).toMatchObject({ items: [{ entityRef: excerptRef }] });
  expect(
    await (
      await validate(new Request(legacy, { method: "POST", body: JSON.stringify({ refs }) }))
    ).json(),
  ).toEqual({ valid: refs });
  await ok("POST circle/shares", withdraw("book"));
  expect((await ok("GET circle/excerpts", {}, "bob")).items).toEqual([]);
  expect(await ok("POST circle/validate", { refs })).toEqual({ valid: [] });
  expect(await (await feed(legacy)).json()).toMatchObject({ items: [] });
  await call("POST circle/excerpts/reply", { ...reply, operationId: "later" }, "bob", 404);
});

async function seedBubbleWithInteractions(id = "m") {
  await seedReadingBook(db, {
    id: "bk",
    slug: "novel",
    uploadedById: "alice",
    status: "concluded",
  });
  await db.execute(
    "INSERT INTO reading_chapters(id,book_id,chapter_index,title,sanitized_html,word_count) VALUES ('ch','bk',1,'One','text',1)",
  );
  await db.execute(
    "INSERT INTO reading_enrollments(id,user_id,book_id,enrolled_at,updated_at) VALUES('e','alice','bk','now','now')",
  );
  await db.execute(
    "INSERT INTO margin_bubbles(id,target_type,target_id,user_id,display_name,quote_exact,note_text,visibility,created_at,updated_at) VALUES(?,'book_chapter','ch','alice','Alice','q','note','co_reading_shared','now','now')",
    [id],
  );
  await db.execute(
    "INSERT INTO margin_bubble_reactions(id,bubble_id,user_id,display_name,kind,created_at) VALUES('r',?,'alice','Alice','agree','2026-01-01T00:00:00Z')",
    [id],
  );
  await db.execute(
    "INSERT INTO margin_bubble_replies(id,bubble_id,user_id,display_name,content_text,created_at) VALUES('q',?,'alice','Alice','hello','2026-01-01T00:00:00Z')",
    [id],
  );
}

it("checks live D94 membership and takedowns on bubble feed and validation", async () => {
  await seedBubbleWithInteractions();
  const refs = [{ kind: "bubble", entityRef: "m" }];
  expect((await ok("GET circle/feed", {}, "bob")).items).toEqual([]);
  await db.execute("UPDATE reading_books SET deleted_at='now'");
  expect((await ok("GET circle/feed")).items[0]).toMatchObject({
    bookSlug: "novel",
    note: "note",
    likeCount: 1,
    viewerLiked: true,
    replyCount: 1,
    replies: [{ body: "hello" }],
  });
  expect(await ok("POST circle/validate", { refs })).toEqual({ valid: refs });
  await db.execute("UPDATE reading_books SET status='taken_down'");
  expect((await ok("GET circle/feed")).items).toEqual([]);
  expect(await ok("POST circle/validate", { refs })).toEqual({ valid: [] });
});

it.each([
  ["takedown", "UPDATE reading_books SET status='taken_down'"],
  ["membership loss", "DELETE FROM reading_enrollments"],
  ["private visibility", "UPDATE margin_bubbles SET visibility='private_self'"],
  ["withdrawal", "UPDATE margin_bubbles SET note_text=?"],
] as const)("drops the bubble and its interactions after mid-feed %s", async (reason, sql) => {
  // A still-visible entry behind the revoked page boundary must remain reachable.
  await ok("POST circle/excerpts", {
    shareId: await share("kept"),
    operationId: "kept-excerpt",
    quoteText: "保留",
    noteText: "",
    visibility: "public",
    expectedRevision: 0,
  });
  await seedBubbleWithInteractions("0-bubble");
  const load = publicBadges.loadPublicAccountBadges;
  // The reply badges load first. Revoke only after the feed author's badge has loaded.
  const badges = vi
    .spyOn(publicBadges, "loadPublicAccountBadges")
    .mockImplementationOnce(load)
    .mockImplementationOnce(async (...args) => {
      const result = await load(...args);
      await db.execute({
        sql,
        args: reason === "withdrawal" ? [WITHDRAWN_BUBBLE_PLACEHOLDER] : [],
      });
      return result;
    });
  const page = await ok("GET circle/feed", { limit: 1 });
  expect(badges).toHaveBeenCalledTimes(2);
  expect(page.items).toEqual([]);
  expect(page.nextCursor).not.toBeNull();
  expect(page.nextCursor?.id).not.toBe("0-bubble");
  // Rejoining must not replay the boundary row, even when its ID sorts before the redacted ID.
  if (reason === "membership loss") {
    await db.execute(
      "INSERT INTO reading_enrollments(id,user_id,book_id,enrolled_at,updated_at) VALUES('rejoined','alice','bk','now','now')",
    );
  }
  const next = await ok("GET circle/feed", { cursor: page.nextCursor });
  expect(next.items).toMatchObject([{ kind: "excerpt", excerpt: { quoteText: "保留" } }]);
  expect(next.nextCursor).toBeNull();
});

it("applies D94 to mobile inbox, web inbox, counts and RSS, including former authors", async () => {
  await seedBubbleWithInteractions();
  await db.execute({
    sql: "UPDATE users SET inbox_rss_token_hash=? WHERE id='alice'",
    args: [hashInboxRssToken("fixture")],
  });
  await db.execute(`INSERT INTO notifications
    (id,recipient_user_id,type,actor_display,target_type,target_id,target_url,excerpt,created_at)
    VALUES ('notice','alice','bubble_replied','成员','bubble','m','/reading/novel','notice-text','2026-01-01T00:00:00Z')`);
  async function check(visible: boolean) {
    const unreadCount = Number(visible);
    const items = visible ? [{ notificationRef: "notice" }] : [];
    expect(await ok("GET inbox/list")).toMatchObject({ unreadCount, items });
    expect(await ok("GET inbox/summary")).toEqual({ unreadCount });
    expect(await loadInboxPage(db, "alice", { filter: "all" })).toMatchObject({
      ok: true,
      unreadCount,
      items,
    });
    const rss = await renderInboxRss(db, "fixture");
    expect(rss?.includes("notice-text")).toBe(visible);
  }

  await db.execute("UPDATE reading_books SET status='active'");
  await check(true);
  await db.execute("UPDATE reading_books SET deleted_at='now'");
  await check(true);
  await db.execute("DELETE FROM reading_enrollments");
  await check(false);
  await db.execute("UPDATE reading_books SET deleted_at=NULL");
  await check(true); // Unenrolled author on a live book.
  await db.execute("UPDATE margin_bubbles SET user_id='bob'");
  await check(false);
  await db.execute(
    "UPDATE reading_books SET status='concluded',access_mode='concluded_members_readonly'",
  );
  await check(true);
  await db.execute("UPDATE margin_bubbles SET user_id='alice'");
  await db.execute("UPDATE reading_books SET status='active',taken_down_at='now'");
  await check(false);
  await db.execute("UPDATE reading_books SET taken_down_at=NULL,deleted_from_status='taken_down'");
  await check(false);
  await db.execute("UPDATE reading_books SET deleted_from_status=NULL,status='taken_down'");
  await check(false);
});

it("paginates published bulletins starting with the pinned changelog", async () => {
  for (const [id, pin, time] of [
    ["bulletin-site-changelog", 1, "2020"],
    ["ordinary", 0, "2021"],
    ["future", 1, "2099"],
  ] as const)
    await db.execute({
      sql: `INSERT INTO bulletins(id,body_md,body_html,detail_html,author_user_id,is_pinned,published_at,created_at)
      VALUES(?,?,?,?,'alice',?,?,'now')`,
      args: [id, id, "<p>" + id + "</p>", "<h3>版本变更</h3>", pin, time + "-01-01T00:00:00Z"],
    });
  const first = await ok("GET powlshaw/bulletins", { limit: 1 }, "");
  expect(first.items).toMatchObject([
    { pinned: true, bodyMarkdown: expect.stringContaining("版本变更") },
  ]);
  const tail = await ok("GET powlshaw/bulletins", { cursor: first.nextCursor }, "");
  expect(tail.items).toMatchObject([{ pinned: false, title: "ordinary" }]);
  expect(tail.nextCursor).toBeNull();
});

it("supports guest browsing, member-only posts, folios and atomic outbox note and reply replay", async () => {
  await seedSalonPost(db, {
    id: "thread",
    userId: "alice",
    channel: "threads",
    visibility: "members_only",
  });
  await seedWork(db, { slug: "folio", visibility: "published" });
  await db.execute("UPDATE works SET folio_listed=1");
  const note = {
    operationId: "note",
    title: "随想",
    bodyMarkdown: "这是一篇随笔",
    visibility: "public",
  };
  const receipt = await ok("POST powlshaw/salon/notes", note);
  expect(await ok("POST powlshaw/salon/notes", note)).toEqual(receipt);
  await call("POST powlshaw/salon/notes", { ...note, title: "修改" }, "alice", 409);
  const guest = await ok("GET powlshaw/salon/list", {}, "");
  expect(guest.items.map((r) => r.kind).sort()).toEqual(["folio", "note"]);
  const folio = guest.items.find((r) => r.kind === "folio")!;
  expect(await ok("GET powlshaw/salon/detail", { postRef: folio.postRef }, "")).toMatchObject({
    kind: "folio",
    title: "folio",
  });
  expect((await ok("GET powlshaw/salon/list", { kind: "thread" })).items).toMatchObject([
    { postRef: "thread" },
  ]);
  await call("GET powlshaw/salon/detail", { postRef: "thread" }, "", 404);
  expect(await ok("GET powlshaw/salon/detail", { postRef: "thread" })).toMatchObject({
    visibility: "members_only",
  });
  const postRef = receipt.id;
  const react = {
    operationId: "salon-like",
    entityKind: "salon",
    excerptRef: postRef,
    desiredState: true,
  };
  expect(await ok("POST circle/excerpts/react", react, "bob")).toEqual({ active: true, count: 1 });
  expect(await ok("GET powlshaw/salon/detail", { postRef }, "bob")).toMatchObject({
    viewerLiked: true,
    likeCount: 1,
  });
  expect(await ok("GET powlshaw/salon/detail", { postRef }, "")).toMatchObject({
    viewerLiked: false,
    likeCount: 1,
  });
  await call(
    "POST circle/excerpts/react",
    { ...react, operationId: "missing", excerptRef: "missing" },
    "bob",
    404,
  );
  const reply = { operationId: "salon-reply", postRef, bodyMarkdown: "好文章" };
  const posted = await ok("POST powlshaw/salon/reply", reply, "bob");
  expect(await ok("POST powlshaw/salon/reply", reply, "bob")).toEqual(posted);
  await call("POST powlshaw/salon/reply", { ...reply, bodyMarkdown: "different" }, "bob", 409);
  const detail = await ok("GET powlshaw/salon/detail", { postRef }, "");
  expect(detail).toMatchObject({
    bodyMarkdown: note.bodyMarkdown,
    replies: { items: [{ replyRef: posted.id, bodyMarkdown: "好文章" }] },
  });
  expect((await ok("GET inbox/summary")).unreadCount).toBe(1);
  await ok("POST powlshaw/salon/reply", { ...reply, operationId: "child", parentRef: posted.id });
  const page = await ok("GET powlshaw/salon/detail", { postRef, limit: 1 }, "");
  expect(page.replies.items[0]?.parentRef).toBe(posted.id);
  expect(
    (await ok("GET powlshaw/salon/detail", { postRef, cursor: page.replies.nextCursor }, ""))
      .replies.items,
  ).toHaveLength(1);
});

it("keeps recent in publication order while reply follows real inserts and deletions", async () => {
  await seedSalonPost(db, {
    id: "older-post",
    userId: "alice",
    createdAt: "2026-01-01T00:00:00.000Z",
    lastActivityAt: "2026-01-01T00:00:00.000Z",
  });
  await seedSalonPost(db, {
    id: "newer-post",
    userId: "alice",
    createdAt: "2026-02-01T00:00:00.000Z",
    lastActivityAt: "2026-02-01T00:00:00.000Z",
  });
  const actor = { id: "bob", username: "bob", role: "member", status: "active" } as const;
  const postId = "older-post";
  const added = await createSalonReply(db, {
    actor,
    postId,
    rawInput: { contentMarkdown: "Reply", parentReplyId: null },
    now: new Date("2026-03-01T00:00:00.000Z"),
  });
  if (!added.ok) throw new Error(added.code);
  const recent = await ok("GET powlshaw/salon/list", { sort: "recent" }, "");
  expect(await ok("GET powlshaw/salon/list", {}, "")).toEqual(recent);
  expect(recent.items).toMatchObject([
    { postRef: "newer-post" },
    { postRef: postId, replyCount: 1, lastReplyAt: "2026-03-01T00:00:00.000Z" },
  ]);

  const first = await ok("GET powlshaw/salon/list", { sort: "reply", limit: 1 }, "");
  expect(first.items).toMatchObject([
    { postRef: "older-post", lastReplyAt: "2026-03-01T00:00:00.000Z" },
  ]);
  expect(first.nextCursor).not.toBeNull();

  const second = await ok(
    "GET powlshaw/salon/list",
    { sort: "reply", limit: 1, cursor: first.nextCursor },
    "",
  );
  expect(second.items).toMatchObject([
    { postRef: "newer-post", lastReplyAt: "2026-02-01T00:00:00.000Z" },
  ]);
  expect(second.nextCursor).toBeNull();
  const removed = await deleteSalonReply(db, {
    actor,
    postId,
    replyId: added.replyId,
    now: new Date("2026-03-02T00:00:00.000Z"),
  });
  expect(removed.ok).toBe(true);
  const restored = await ok("GET powlshaw/salon/list", { sort: "reply" }, "");
  expect(restored.items).toMatchObject([
    { postRef: "newer-post" },
    { postRef: postId, replyCount: 0, lastReplyAt: "2026-01-01T00:00:00.000Z" },
  ]);
});

it.each(["recent", "reply"])("merges filtered folios across tied %s cursors", async (sort) => {
  const stamp = "2026-05-01T00:00:00.000Z";
  for (const id of ["z", "a"]) {
    await seedSalonPost(db, { id, userId: "alice", createdAt: stamp, lastActivityAt: stamp });
  }
  await db.execute("UPDATE salon_posts SET channel='folios'");
  await seedWork(db, { slug: "tied", visibility: "published", initialPublishedAt: stamp });
  await seedWork(db, {
    slug: "other-month",
    visibility: "published",
    initialPublishedAt: "2026-06-01T00:00:00.000Z",
  });
  await seedWork(db, { slug: "hidden", visibility: "members_only", initialPublishedAt: stamp });
  await db.execute("UPDATE works SET folio_listed=1,folio_pinned=slug<>'tied'");
  const input = { kind: "folio", month: "2026-05", sort, limit: 1 };
  let cursor: unknown = null;
  for (const postRef of ["z", "work:tied", "a"]) {
    const page = await ok("GET powlshaw/salon/list", { ...input, cursor }, "");
    expect(page.items.map((item) => item.postRef)).toEqual([postRef]);
    cursor = page.nextCursor;
  }
  expect(cursor).toBeNull();
  await call("GET powlshaw/salon/list", { ...input, cursor: { id: "a", sortKey: 1 } }, "", 400);
});

it("keeps reply sorting and cursors stable for every Salon kind", async () => {
  const kinds = [
    ["note", "notes"],
    ["thread", "threads"],
    ["folio", "folios"],
  ] as const;
  const tiedAt = "2026-05-01T00:00:00.000Z";

  for (const [kind, channel] of kinds) {
    for (const id of [`${kind}-a`, `${kind}-b`, `${kind}-c`]) {
      await seedSalonPost(db, {
        id,
        userId: "alice",
        channel: channel === "folios" ? "notes" : channel,
        createdAt: tiedAt,
        lastActivityAt: tiedAt,
      });
      await db.execute({
        sql: "UPDATE salon_posts SET channel=?, is_pinned=? WHERE id=?",
        args: [channel, id.endsWith("-c") ? 0 : 1, id],
      });
    }
    for (const [postId, replyId] of [
      [`${kind}-a`, `${kind}-reply-a`],
      [`${kind}-b`, `${kind}-reply-b`],
    ] as const)
      await db.execute({
        sql: `INSERT INTO salon_replies
          (id,post_id,user_id,author_id,display_name,content_html,created_at)
          VALUES(?,?,?,?,?,?,?)`,
        args: [replyId, postId, "bob", null, "Bob", "<p>Reply</p>", tiedAt],
      });
  }

  for (const [kind] of kinds) {
    const seen: string[] = [];
    let cursor: unknown;
    for (;;) {
      const page = await ok(
        "GET powlshaw/salon/list",
        { kind, sort: "reply", limit: 1, ...(cursor ? { cursor } : {}) },
        "",
      );
      seen.push(...page.items.map((item) => item.postRef));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toEqual([`${kind}-b`, `${kind}-a`, `${kind}-c`]);
  }
});

it("keeps the library public-only for all viewers, including requested chapters", async () => {
  const eventId = await seedEvent(db, { slug: "event", status: "archived" });
  const trackId = await seedTrack(db, { eventId });
  const authorId = await seedAuthor(db, { claimedByUserId: "alice", displayName: "署名" });
  for (const visibility of [
    "published",
    "draft",
    "pending_review",
    "submitted_sealed",
    "members_only",
  ] as const) {
    const slug = visibility.replaceAll("_", "-");
    const workId = await seedWork(db, {
      slug,
      visibility,
      contentHtml: '<p>公开正文<span class="ps-block-heimu">伏笔</span></p><script>bad()</script>',
      rawCustomCss: "private-css",
    });
    await seedWorkAuthor(db, { workId, authorId });
    await seedSubmission(db, { eventId, trackId, workId });
    if (visibility !== "published")
      for (const token of ["", "alice"])
        await call("GET powlshaw/library/work", { slug }, token, 404);
  }
  const listed = await ok(
    "GET powlshaw/library/catalog",
    { eventSlug: "event", query: "署名" },
    "",
  );
  expect(listed.items).toMatchObject([
    {
      slug: "published",
      penNames: ["署名"],
      penName: "署名",
      editionSlug: "event",
      ordinal: "01",
      trackLabel: expect.any(String),
      wordCount: expect.any(Number),
    },
  ]);
  expect(listed.editions).toMatchObject([
    { id: eventId, slug: "event", workCount: 1, kind: expect.stringMatching(/^(contest|event)$/) },
  ]);
  expect((await ok("GET powlshaw/library/catalog")).items).toEqual(listed.items);
  const body = await ok("GET powlshaw/library/work", { slug: "published" }, "");
  expect(body.allowBookshelf).toBe(false);
  expect(body.sanitizedHtml).toContain("公开正文");
  expect(body.hasHeimuSpoiler).toBe(true);
  expect(body.sanitizedHtml).toContain("ps-block-heimu");
  expect(JSON.stringify(body)).not.toMatch(/script|private-css|bad\(\)/);
  const workId = await seedWork(db, {
    slug: "serial",
    structureMode: "multi_chapter",
    visibility: "published",
  });
  await seedChapter(db, { workId, slug: "first", visibility: "published", sortOrder: 1 });
  await seedChapter(db, { workId, slug: "hidden", visibility: "draft", sortOrder: 2 });
  await call("GET powlshaw/library/work", { slug: "serial", chapterSlug: "hidden" }, "alice", 404);
  expect(await ok("GET powlshaw/library/work", { slug: "serial" }, "")).toMatchObject({
    chapterSlug: "first",
    allowBookshelf: false,
  });
});

it("projects rich Salon links and the selected multi-chapter reading view", async () => {
  const authorId = await seedAuthor(db, { claimedByUserId: "alice", displayName: "Pen" });
  const sourceWorkId = await seedWork(db, {
    slug: "rich-source",
    title: "Rich source",
    structureMode: "multi_chapter",
    contentHtml: "<p>preface</p>",
    createdAt: "2026-02-03T00:00:00Z",
  });
  await seedWorkAuthor(db, { workId: sourceWorkId, authorId });
  const chapterId = await seedChapter(db, {
    workId: sourceWorkId,
    slug: "chapter-two",
    title: "Chapter two",
    sortOrder: 2,
    contentHtml:
      '<h2>Heading</h2><p>Body <em>emphasis</em></p><blockquote>Quote</blockquote><ul><li>Item</li></ul><span class="ps-block-heimu" data-heimu="true">Manual</span>',
    wordCount: 12,
  });
  await db.execute({
    sql: "UPDATE work_chapters SET sidenotes_json=? WHERE id=?",
    args: [
      JSON.stringify([{ id: "side-1", index: 0, label: "A", contentHtml: "<p>Side body</p>" }]),
      chapterId,
    ],
  });
  const secondWorkId = await seedWork(db, { slug: "linked-work", title: "Linked work" });
  await seedWorkAuthor(db, { workId: secondWorkId, authorId });
  const collectionId = await seedSalonPost(db, {
    id: "collection-rich",
    userId: "alice",
    channel: "threads",
    createdAt: "2026-02-04T00:00:00Z",
    bodyMarkdown: "Collection intro",
    bodyHtml: "<h3>Collection intro</h3><ol><li>One</li></ol>",
  });
  await db.execute({
    sql: `UPDATE salon_posts SET prefix_tag=?, channel='folios', referenced_work_ids_json=?, source_work_id=?, source_ref_json=? WHERE id=?`,
    args: [
      "\u4e2a\u4eba\u5408\u96c6",
      JSON.stringify([sourceWorkId, secondWorkId]),
      sourceWorkId,
      JSON.stringify({
        targetType: "work_chapter",
        chapterSlug: "chapter-two",
        quoteText: "Quoted passage",
      }),
      collectionId,
    ],
  });
  const rich = (
    await ok("GET powlshaw/salon/list", { kind: "folio", month: "2026-02" }, "")
  ).items.find((item) => item.postRef === collectionId);
  expect(rich).toMatchObject({
    kind: "folio",
    folioType: "personal_collection",
    quoteText: "Quoted passage",
    sourceWork: { slug: "rich-source", chapterSlug: "chapter-two" },
    linkedWorks: [{ slug: "rich-source" }, { slug: "linked-work" }],
    publishedMonth: "2026-02",
    likeCount: 0,
    viewerLiked: false,
  });
  expect(rich?.sanitizedHtml).toContain("<h3>");
  expect(
    (await ok("GET powlshaw/salon/list", { kind: "folio", month: "2026-01" }, "")).items,
  ).toEqual([]);

  const workView = await ok(
    "GET powlshaw/library/work",
    { slug: "rich-source", chapterSlug: "chapter-two" },
    "",
  );
  expect(workView).toMatchObject({
    chapterSlug: "chapter-two",
    sanitizedHtml: expect.stringContaining("<h2>Heading</h2>"),
    toc: [{ slug: "chapter-two", ordinal: 1, isCurrent: true }],
    currentChapter: { slug: "chapter-two", ordinal: 1 },
    sidenotes: [{ id: "side-1", label: "A", body: "Side body" }],
    adjacent: {
      prev: { slug: "linked-work", title: "Linked work", penName: "Pen" },
      next: { slug: "linked-work", title: "Linked work", penName: "Pen" },
    },
    comments: [],
    allowBookshelf: false,
  });
  expect(workView.sanitizedHtml).toContain("ps-block-heimu");

  const reviewEventId = await seedEvent(db, { slug: "review-event", status: "archived" });
  const reviewTrackId = await seedTrack(db, { eventId: reviewEventId, slug: "track-a" });
  const reviewAuthorId = await seedAuthor(db, {
    claimedByUserId: "alice",
    displayName: "Reviewer",
  });
  const reviewWorkId = await seedWork(db, { slug: "reviewed-work", visibility: "published" });
  await seedWorkAuthor(db, { workId: reviewWorkId, authorId: reviewAuthorId });
  const reviewSubmissionId = await seedSubmission(db, {
    eventId: reviewEventId,
    trackId: reviewTrackId,
    workId: reviewWorkId,
  });
  await seedReview(db, {
    eventId: reviewEventId,
    trackId: reviewTrackId,
    submissionId: reviewSubmissionId,
  });
  const withTrack = await ok("GET powlshaw/library/work", { slug: "reviewed-work" }, "");
  expect(withTrack.backlinks).toContainEqual(
    expect.objectContaining({
      kind: "event",
      targetSlug: "review-event",
      trackSlug: "track-a",
    }),
  );
  await db.execute({ sql: "UPDATE event_tracks SET slug='' WHERE id=?", args: [reviewTrackId] });
  const withoutTrack = await ok("GET powlshaw/library/work", { slug: "reviewed-work" }, "");
  const reviewLink = withoutTrack.backlinks.find((item) => item.kind === "event");
  expect(reviewLink).toMatchObject({ kind: "event", targetSlug: "review-event" });
  expect(reviewLink).not.toHaveProperty("trackSlug");
});

it("paginates tied inbox timestamps, protects recipients, and never repeats a mark-all on replay", async () => {
  async function notify(id: string, user = "alice") {
    await db.execute({
      sql: `INSERT INTO notifications(id,recipient_user_id,type,actor_display,target_type,target_id,target_url,excerpt,created_at)
     VALUES(?,?,'salon_replied','成员','salon_post','post','/salon/threads/post','hello','2026-01-01T00:00:00Z')`,
      args: [id, user],
    });
  }
  await notify("a");
  await notify("b");
  await notify("other", "bob");
  expect(await ok("GET inbox/summary")).toEqual({ unreadCount: 2 });
  const first = await ok("GET inbox/list", { limit: 1 });
  expect(first.items).toMatchObject([{ notificationRef: "b", isRead: false }]);
  expect((await ok("GET inbox/list", { cursor: first.nextCursor })).items).toMatchObject([
    { notificationRef: "a" },
  ]);
  await call("GET inbox/list", { cursor: "bad" }, "alice", 400);
  const one = { operationId: "single", notificationRefs: ["b", "other"] };
  expect(await ok("POST inbox/read", one)).toEqual({ unreadCount: 1 });
  expect((await ok("GET inbox/list", { filter: "unread" })).items).toMatchObject([
    { notificationRef: "a" },
  ]);
  const all = { operationId: "all", all: true };
  expect(await ok("POST inbox/read", all)).toEqual({ unreadCount: 0 });
  expect(
    (
      await db.execute(
        "SELECT id FROM notifications WHERE recipient_user_id='alice' AND read_at IS NULL",
      )
    ).rows,
  ).toHaveLength(0);
  await notify("new");
  await ok("POST inbox/read", all);
  for (const token of ["alice", "bob"])
    expect(await ok("GET inbox/summary", {}, token)).toEqual({ unreadCount: 1 });
});
