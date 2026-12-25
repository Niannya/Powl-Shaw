import sharp from "../apps/web/node_modules/sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MOBILE_V3_ENDPOINTS } from "@powlshaw/contracts";
import { createP2Database, seedUser, seedInviteCode, seedReadingBook } from "./helpers/p2-db";
import { issuePasswordResetCode } from "../apps/web/src/server/auth/identity";
import {
  setReadingDeleted,
  takeDownReadingBook,
  upsertReadingBook,
} from "../apps/web/src/server/reading/admin";
import { verifyPush, verifySubscription } from "../apps/revocation-hub/src/token";
import { setStorageProvider, type StorageProvider } from "../apps/web/src/server/storage";
import { POST as postauthLogin } from "../apps/web/src/app/api/mobile/auth/login/route";
import { POST as postauthRegister } from "../apps/web/src/app/api/mobile/auth/register/route";
import { POST as postauthChangePassword } from "../apps/web/src/app/api/mobile/auth/change-password/route";
import { POST as postauthResetPassword } from "../apps/web/src/app/api/mobile/auth/reset-password/route";
import { GET as getreadingLobby } from "../apps/web/src/app/api/mobile/reading/lobby/route";
import { GET as getreadingOverview } from "../apps/web/src/app/api/mobile/reading/overview/route";
import { GET as getreadingEssays } from "../apps/web/src/app/api/mobile/reading/essays/route";
import { GET as getreadingEssaysDetail } from "../apps/web/src/app/api/mobile/reading/essays/detail/route";
import { GET as getsessionMe } from "../apps/web/src/app/api/mobile/session/me/route";
import { GET as getsessionDevices } from "../apps/web/src/app/api/mobile/session/devices/route";
import { POST as postsessionRenew } from "../apps/web/src/app/api/mobile/session/renew/route";
import { POST as postsessionRevoke } from "../apps/web/src/app/api/mobile/session/revoke/route";
import { GET as getprofileGet } from "../apps/web/src/app/api/mobile/profile/get/route";
import { PATCH as patchprofileUpdate } from "../apps/web/src/app/api/mobile/profile/update/route";
import { PUT as putprofileAvatar } from "../apps/web/src/app/api/mobile/profile/avatar/route";
import { POST as postreadingEnroll } from "../apps/web/src/app/api/mobile/reading/enroll/route";
import { POST as postreadingStatus } from "../apps/web/src/app/api/mobile/reading/status/route";
import { POST as postreadingBook } from "../apps/web/src/app/api/mobile/reading/book/route";
import { GET as getreadingMedia } from "../apps/web/src/app/api/mobile/reading/media/route";
import { GET as getreadingMatrix } from "../apps/web/src/app/api/mobile/reading/matrix/route";
import { GET as getreadingBubbles } from "../apps/web/src/app/api/mobile/reading/bubbles/route";
import { POST as postreadingBubblesCreate } from "../apps/web/src/app/api/mobile/reading/bubbles/create/route";
import { POST as postreadingBubblesWithdraw } from "../apps/web/src/app/api/mobile/reading/bubbles/withdraw/route";
import { POST as postreadingBubblesReply } from "../apps/web/src/app/api/mobile/reading/bubbles/reply/route";
import { POST as postreadingBubblesReact } from "../apps/web/src/app/api/mobile/reading/bubbles/react/route";
import { POST as postreadingEssaysSave } from "../apps/web/src/app/api/mobile/reading/essays/save/route";
import { POST as postreadingSync } from "../apps/web/src/app/api/mobile/reading/sync/route";
import { POST as postreadingTime } from "../apps/web/src/app/api/mobile/reading/time/route";
import { POST as postreadingBookmarks } from "../apps/web/src/app/api/mobile/reading/bookmarks/route";
import { GET as getreadingBookmarks } from "../apps/web/src/app/api/mobile/reading/bookmarks/route";
const routes = {
  "POST auth/login": postauthLogin,
  "POST auth/register": postauthRegister,
  "POST auth/change-password": postauthChangePassword,
  "POST auth/reset-password": postauthResetPassword,
  "GET reading/lobby": getreadingLobby,
  "GET reading/overview": getreadingOverview,
  "GET reading/essays": getreadingEssays,
  "GET reading/essays/detail": getreadingEssaysDetail,
  "GET session/me": getsessionMe,
  "GET session/devices": getsessionDevices,
  "POST session/renew": postsessionRenew,
  "POST session/revoke": postsessionRevoke,
  "GET profile/get": getprofileGet,
  "PATCH profile/update": patchprofileUpdate,
  "PUT profile/avatar": putprofileAvatar,
  "POST reading/enroll": postreadingEnroll,
  "POST reading/status": postreadingStatus,
  "POST reading/book": postreadingBook,
  "GET reading/media": getreadingMedia,
  "GET reading/matrix": getreadingMatrix,
  "GET reading/bubbles": getreadingBubbles,
  "POST reading/bubbles/create": postreadingBubblesCreate,
  "POST reading/bubbles/withdraw": postreadingBubblesWithdraw,
  "POST reading/bubbles/reply": postreadingBubblesReply,
  "POST reading/bubbles/react": postreadingBubblesReact,
  "POST reading/essays/save": postreadingEssaysSave,
  "POST reading/sync": postreadingSync,
  "POST reading/time": postreadingTime,
  "POST reading/bookmarks": postreadingBookmarks,
  "GET reading/bookmarks": getreadingBookmarks,
};
vi.mock("server-only", () => ({}));
vi.mock("../packages/db/src/client", async (original) => ({
  ...(await original<typeof import("../packages/db/src/client")>()),
  getDatabase: async () => ({ client: db }),
}));
let db: Awaited<ReturnType<typeof createP2Database>>["client"];
const device = { deviceLabel: "笔记本", devicePlatform: "windows", appVersion: "3.0" };
const credentials = { username: "reader", password: "long-password" };
const book = { bookSlug: "dawn" };
let token = "";
const subscriptionKey = "S".repeat(32),
  pushKey = "P".repeat(32);
const sent: unknown[] = [];
type Id = keyof typeof routes;
function invoke(
  id: Id,
  params: Record<string, unknown> = {},
  auth = token,
  headers: Record<string, string> = {},
) {
  const endpoint = MOBILE_V3_ENDPOINTS.find((e) => e.id === id)!;
  const url = new URL(endpoint.path, "https://powlshaw.com");
  if (endpoint.method === "GET")
    for (const [k, v] of Object.entries(params))
      url.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
  return routes[id](
    new Request(url, {
      method: endpoint.method,
      headers: { ...headers, ...(auth ? { authorization: "Bearer " + auth } : {}) },
      ...(endpoint.method === "GET" ? {} : { body: JSON.stringify(params) }),
    }),
  );
}
async function api(
  id: Id,
  params: Record<string, unknown> = {},
  auth = token,
  expected = 200,
  headers: Record<string, string> = {},
) {
  const response = await invoke(id, params, auth, headers);
  const body = await response.json();
  expect(response.status, JSON.stringify([id, body.error])).toBe(expected);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(body.version).toBe("v3");
  expect(body.ok).toBe(expected === 200);
  MOBILE_V3_ENDPOINTS.find((e) => e.id === id)!.output.parse(body);
  return body.ok ? body.data : body.error;
}
const register = {
  ...device,
  ...credentials,
  operationId: "reg",
  inviteCode: "INV-TEST",
  initialAuthorSlug: "writer",
  initialDisplayName: "作者",
};
beforeEach(async () => {
  token = "";
  db = (await createP2Database()).client;
  vi.stubEnv("PUSH_SECRET", pushKey);
  vi.stubEnv("SUBSCRIPTION_SECRET", subscriptionKey);
  vi.stubEnv("REVOCATION_HUB_URL", "https://hub.test");
  sent.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const sig = new Headers(init.headers).get("X-Revocation-Signature")!;
      const event = await verifyPush(pushKey, String(init.body), sig);
      const live = (await db.execute("SELECT content_revision FROM reading_books WHERE id='bk'"))
        .rows[0];
      sent.push([url, event, live?.["content_revision"]]);
      return Response.json({ applied: true });
    }),
  );
  await seedUser(db, { id: "admin", role: "admin" });
  await seedInviteCode(db, { createdById: "admin", code: "INV-TEST", maxUses: 3 });
  await seedReadingBook(db, {
    id: "bk",
    slug: "dawn",
    uploadedById: "admin",
    status: "concluded",
    accessMode: "enrolled_only",
  });
  await db.execute("UPDATE reading_books SET total_chapters=1");
  await db.execute(
    `INSERT INTO reading_chapters(id,book_id,chapter_index,title,sanitized_html) VALUES('ch','bk',1,'第一章','<p>正文</p><img src="/api/private/media/books/bk/pic.png">')`,
  );
  await db.execute(
    `INSERT INTO media_assets(id,owner_type,owner_id,file_name,storage_key,mime_type,chapter_index,status,byte_size,sha256,created_at,updated_at) VALUES('img','reading_book','bk','pic.png','internal/pic.png','image/png',1,'active',2,'hash','now','now')`,
  );
  token = (await api("POST auth/register", register)).token;
});
afterEach(() => {
  db.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setStorageProvider(undefined);
});

it("issues device-only grants, deduplicates without persisting secrets, updates a versioned profile and revokes", async () => {
  expect((await api("POST auth/register", register, "")).token).toBe(token);
  const first = token;
  const login = { ...device, ...credentials, operationId: "login" };
  const [grant, retry] = await Promise.all([
    api("POST auth/login", login, ""),
    api("POST auth/login", login, ""),
  ]);
  expect(retry).toEqual(grant);
  token = grant.token;
  expect((await api("POST auth/login", login, "")).token).toBe(token);
  expect((await api("GET session/me")).sessionRef).toBe(grant.sessionRef);
  await api("GET session/me", {}, token, 401, { cookie: "ps_session=x" });
  const devices = await api("GET session/devices", { limit: 1 });
  expect(devices.items).toHaveLength(1);
  expect(
    (await api("GET session/devices", { limit: 1, cursor: devices.nextCursor })).items[0]
      .sessionRef,
  ).not.toBe(devices.items[0].sessionRef);
  const renewed = await api("POST session/renew", {
    ...device,
    deviceLabel: "新设备",
    operationId: "renew",
  });
  token = renewed.token;
  expect((await api("GET session/me")).deviceLabel).toBe("新设备");
  const p = await api("GET profile/get");
  const patch = {
    expectedRevision: p.revision,
    nickname: "晓",
    bio: "简介",
    primaryPenName: "作者",
    operationId: "profile",
  };
  const updated = await api("PATCH profile/update", patch);
  expect(updated).toMatchObject({ nickname: "晓", bio: "简介", revision: p.revision + 1 });
  expect(await api("PATCH profile/update", patch)).toEqual(updated);
  expect((await api("PATCH profile/update", { ...patch, nickname: "风" }, token, 409)).code).toBe(
    "operation_conflict",
  );
  expect(
    (await api("PATCH profile/update", { ...patch, operationId: "stale" }, token, 409)).code,
  ).toBe("revision_conflict");
  const receipts = JSON.stringify(
    (await db.execute("SELECT * FROM mobile_mutation_receipts")).rows,
  );
  expect(receipts).not.toContain(token);
  expect(receipts).not.toContain(credentials.password);
  await api("POST session/revoke", { sessionRef: grant.sessionRef, operationId: "out" });
  await api("POST auth/login", login, "", 401);
  await api("GET session/me", {}, token, 401);
  await api("GET session/me", {}, first);
});
it("rotates all sessions on change and reset", async () => {
  const changed = await api("POST auth/change-password", {
    ...device,
    operationId: "change",
    currentPassword: credentials.password,
    newPassword: "second-pass",
  });
  await api("GET session/me", {}, token, 401);
  const reset = await issuePasswordResetCode(db, "reader");
  if (!reset.ok) throw Error("reset");
  const next = await api(
    "POST auth/reset-password",
    {
      ...device,
      operationId: "reset",
      username: "reader",
      newPassword: "final-pass",
      resetToken: reset.code,
    },
    "",
  );
  await api("GET session/me", {}, changed.token, 401);
  await api("GET session/me", {}, next.token);
});
const enroll = () => api("POST reading/enroll", { ...book, operationId: "join" });
const bubble = {
  operationId: "note",
  targetType: "book_chapter",
  targetRef: "ch",
  authorSlug: null,
  quoteExact: "",
  quotePrefix: "",
  quoteSuffix: "",
  charOffsetStart: 0,
  charOffsetEnd: 0,
  paragraphIndex: -1,
  noteText: "整章批注",
  visibility: "co_reading_shared",
};
it("enrolls late, keeps private notes isolated, supports replies and desired-state reactions", async () => {
  expect((await api("GET reading/lobby", {}, "")).items[0].enrolled).toBe(false);
  expect((await enroll()).enrolled).toBe(true);
  expect((await api("GET reading/overview", book)).enrolled).toBe(true);
  const note = await api("POST reading/bubbles/create", bubble);
  expect(await api("POST reading/bubbles/create", bubble)).toEqual(note);
  const bubbleRef = note.id;
  await api("POST reading/bubbles/create", {
    ...bubble,
    visibility: "private_self",
    targetRef: "dawn:1",
    operationId: "private",
  });
  const other = (
    await api(
      "POST auth/register",
      { ...register, username: "other", initialAuthorSlug: "poet", initialDisplayName: "诗人" },
      "",
    )
  ).token;
  await api("POST reading/enroll", { ...book, operationId: "join" }, other);
  const thread = { ...book, chapterIndex: 1 };
  expect((await api("GET reading/bubbles", thread, other)).items).toHaveLength(1);
  await api(
    "POST reading/bubbles/reply",
    { bubbleRef, operationId: "reply", noteText: "回复" },
    other,
  );
  const reaction = { bubbleRef, operationId: "like", kind: "agree", desiredState: true };
  expect(await api("POST reading/bubbles/react", reaction, other)).toEqual({
    count: 1,
    active: true,
  });
  expect(
    await api("POST reading/bubbles/react", { ...reaction, operationId: "like-again" }, other),
  ).toEqual({ count: 1, active: true });
  const list = await api("GET reading/bubbles", thread);
  expect(list.items).toHaveLength(3);
  expect(list.items.find((i: { parentRef: string }) => i.parentRef === bubbleRef).noteText).toBe(
    "回复",
  );
  expect((await api("GET reading/matrix", book)).items).toHaveLength(2);
  await api("POST reading/bubbles/withdraw", {
    bubbleRef,
    operationId: "withdraw",
    expectedRevision: note.revision,
  });
  expect((await api("GET reading/bubbles", thread)).items[0].noteText).toBe("[批注已撤回]");
});

const essay = {
  ...book,
  operationId: "essay",
  authorSlug: "writer",
  title: "读后",
  expectedRevision: 0,
  visibility: "public",
  hasSpoilerWarning: true,
  blocks: [
    { kind: "quote", text: "书".repeat(1000) },
    { kind: "paragraph", text: "结局 <b>原文</b>" },
  ],
  quotedOriginalWordsCount: 0,
};
it("recounts quotes, serves unmasked public essays and enforces revisions and visibility", async () => {
  await enroll();
  expect(
    (
      await api(
        "POST reading/essays/save",
        { ...essay, blocks: [...essay.blocks, { kind: "quote", text: "多" }] },
        token,
        400,
      )
    ).code,
  ).toBe("quote_limit_exceeded");
  const saved = await api("POST reading/essays/save", essay);
  const ref = { essayRef: saved.id };
  const detail = await api("GET reading/essays/detail", ref, "");
  expect(detail).toMatchObject({
    blocks: essay.blocks,
    quotedOriginalWordsCount: 1000,
    hasSpoilerWarning: true,
  });
  expect((await api("GET reading/essays", book, "")).items[0].essayRef).toBe(saved.id);
  await api("POST reading/essays/save", {
    ...essay,
    ...ref,
    operationId: "edit",
    expectedRevision: saved.revision,
    visibility: "members_only",
  });
  await api("GET reading/essays/detail", ref, "", 404);
  expect((await api("GET reading/essays", book, "")).items).toEqual([]);
});
it("merges position and 5-minute spans, preserves bookmarks and legacy transport", async () => {
  await enroll();
  await db.execute("UPDATE reading_enrollments SET enrolled_at='2026-01-01T00:00:00Z'");
  const endEpochSec = Math.floor(Date.now() / 1000) - 1;
  const readingTimeIntervals = [{ startEpochSec: endEpochSec - 300, endEpochSec }];
  const locator = { chapterIndex: 1, paragraphIndex: 0, offsetUtf16: 2 };
  const sync = {
    ...book,
    currentLocator: locator,
    furthestLocator: locator,
    chapterCompletions: [1],
    readingTimeIntervals,
    operationId: "sync",
  };
  const result = await api("POST reading/sync", sync);
  expect(result).toMatchObject({
    creditedSeconds: 300,
    chapterCompletions: [1],
    currentLocator: locator,
  });
  expect(await api("POST reading/sync", sync)).toEqual(result);
  expect(
    (await api("POST reading/time", { ...book, operationId: "time", readingTimeIntervals }))
      .creditedSeconds,
  ).toBe(0);
  await api("POST reading/bookmarks", {
    ...book,
    locator,
    desiredState: true,
    operationId: "mark",
  });
  expect((await api("GET reading/bookmarks", book)).items[0].locator).toEqual(locator);
  await api("POST reading/bookmarks", {
    ...book,
    locator,
    desiredState: false,
    operationId: "remove",
  });
  expect((await api("GET reading/bookmarks", book)).items).toEqual([]);
  expect((await (await invoke("POST reading/book", book)).json()).chapters[0].chapterId).toBe("ch");
  await api("POST reading/book", book, token, 400, { "X-PowlShaw-Client-Api": "v3" });
  expect((await api("POST reading/book", { kind: "shelf" })).items[0].bookRef).toBe("bk");
  expect((await api("POST reading/book", { kind: "manifest", ...book })).items[0].title).toBe(
    "第一章",
  );
});
it("signs scoped tickets and committed revisions, streams media privately and blocks instantly on takedown", async () => {
  await enroll();
  const books = [{ bookRef: "bk", revision: 0 }];
  const grant = (await api("POST reading/status", { books })).subscription;
  expect(grant.url).toBe("wss://hub.test/ws");
  expect((await verifySubscription(subscriptionKey, grant.ticket))?.books).toEqual(["bk"]);
  await api(
    "POST reading/status",
    { books: Array.from({ length: 101 }, (_, i) => ({ bookRef: String(i), revision: 0 })) },
    token,
    400,
  );
  const chapter = { ...book, kind: "chapter", chapterIndex: 1, contentRevision: 1 };
  expect((await api("POST reading/book", chapter)).mediaRefs).toEqual(["pic.png"]);
  const getObject = vi.fn(async () => new Uint8Array([1, 2]));
  setStorageProvider({ getObject } as unknown as StorageProvider);
  const image = { ...book, mediaRef: "pic.png" };
  const response = await invoke("GET reading/media", image);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.has("location")).toBe(false);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2]));
  await api("POST reading/essays/save", essay);
  expect((await takeDownReadingBook(db, "admin", "dawn")).ok).toBe(true);
  expect(sent[0]).toEqual([
    "https://hub.test/internal/revoke",
    { bookRef: "bk", status: "taken_down", revision: 2 },
    2,
  ]);
  await api("GET reading/media", image, token, 404);
  expect(getObject).toHaveBeenCalledTimes(1);
  await api("GET reading/overview", book, "", 404);
  await api("POST reading/book", chapter, token, 404);
  expect((await api("GET reading/essays", book, "")).items).toEqual([]);
  expect((await api("POST reading/status", { books })).books[0]).toMatchObject({
    status: "taken_down",
    canRead: false,
  });
  expect(
    (
      await upsertReadingBook(db, "admin", {
        slug: "dawn",
        title: "书",
        bookAuthor: "作者",
        introMarkdown: "",
        scheduleWeeks: [],
        status: "active",
        accessMode: "enrolled_only",
        copyrightBasis: "public_domain",
        copyrightNote: "",
      })
    ).ok,
  ).toBe(true);
  expect(sent[1]).toEqual([
    "https://hub.test/internal/revoke",
    { bookRef: "bk", status: "restored", revision: 3 },
    3,
  ]);
  await api("POST reading/book", chapter, token, 409);
});
it("keeps drafts private until the owner publishes the same revision", async () => {
  await enroll();
  const draft = await api("POST reading/essays/save", { ...essay, visibility: "draft" });
  const ref = { essayRef: draft.id };
  const other = (
    await api(
      "POST auth/register",
      { ...register, username: "other", initialAuthorSlug: "poet" },
      "",
    )
  ).token;
  expect((await api("GET reading/essays", book)).items[0].visibility).toBe("draft");
  expect((await api("GET reading/essays", book, other)).items).toEqual([]);
  await api("GET reading/essays/detail", ref, other, 404);
  await api("GET reading/essays/detail", ref, "", 404);
  expect((await api("GET reading/essays/detail", ref)).blocks).toEqual(essay.blocks);
  const published = await api("POST reading/essays/save", {
    ...essay,
    ...ref,
    operationId: "publish",
    expectedRevision: draft.revision,
  });
  expect((await api("GET reading/essays", book, "")).items[0].essayRef).toEqual(published.id);
  await api("GET reading/essays/detail", ref, token, 404);
});
it("limits device touches to one day and validates a multipart avatar with profile CAS", async () => {
  const me = await api("GET session/me");
  const seen = async () =>
    String(
      (
        await db.execute({
          sql: "SELECT last_seen_at FROM sessions WHERE id=?",
          args: [me.sessionRef],
        })
      ).rows[0]?.["last_seen_at"],
    );
  const initial = await seen();
  await api("GET session/devices");
  expect(await seen()).toBe(initial);
  await db.execute("UPDATE sessions SET last_seen_at='2020-01-01T00:00:00Z'");
  await api("GET session/me");
  expect(await seen()).not.toBe("2020-01-01T00:00:00Z");
  const putObject = vi.fn(async (_bucket: string, key: string) => ({ key }));
  setStorageProvider({ putObject } as unknown as StorageProvider);
  const file = await sharp({
    create: { width: 128, height: 128, channels: 3, background: "#123456" },
  })
    .png()
    .toBuffer();
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(file)], { type: "image/png" }), "avatar.png");
  form.set("operationId", "avatar");
  form.set("expectedRevision", "0");
  const upload = async () =>
    routes["PUT profile/avatar"](
      new Request("https://powlshaw.com/api/mobile/profile/avatar", {
        method: "PUT",
        headers: { authorization: "Bearer " + token },
        body: form,
      }),
    );
  const response = await (await upload()).json();
  expect(response.data.avatarUrl).toMatch(/^\/api\/media\/avatars\//);
  expect(await (await upload()).json()).toEqual(response);
  expect(putObject).toHaveBeenCalledTimes(3);
});
it("recovers missed broadcasts on status reconciliation", async () => {
  await enroll();
  vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
  await takeDownReadingBook(db, "admin", "dawn");
  expect(sent).toHaveLength(0);
  await db.execute(
    "UPDATE site_settings SET updated_at='2000-01-01' WHERE key='mobile.revocation.bk'",
  );
  await api("POST reading/status", { books: [{ bookRef: "bk", revision: 1 }] });
  expect(sent).toHaveLength(1);
  await api("POST reading/enroll", { ...book, operationId: "join" }, token, 404);
});
it("never forwards upstream capabilities or bytes after a mid-fetch takedown", async () => {
  await enroll();
  const signGetUrl = vi.fn(async () => "https://storage.test/image?secret=private");
  setStorageProvider({ mode: "r2", signGetUrl } as unknown as StorageProvider);
  const image = { ...book, mediaRef: "pic.png" };
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(new Uint8Array([42]), {
      headers: { location: "https://storage.test/image?secret=private", "cache-control": "public" },
    }),
  );
  const response = await invoke("GET reading/media", image);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.has("location")).toBe(false);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([42]));
  vi.mocked(fetch).mockImplementationOnce(async () => {
    await takeDownReadingBook(db, "admin", "dawn");
    return new Response(new Uint8Array([42]));
  });
  await api("GET reading/media", image, token, 404);
  await api("GET reading/media", image, token, 404);
  expect(signGetUrl).toHaveBeenCalledTimes(2);
});
it("refuses Web cookies, invalid credentials and overlarge status sets, and pages equal sort keys", async () => {
  await api(
    "POST auth/login",
    { ...credentials, ...device, password: "wrong-password", operationId: "bad" },
    "",
    401,
  );
  await api("POST reading/enroll", { ...book, operationId: "cookie" }, token, 401, {
    cookie: "ps_session=x",
  });
  await api("GET reading/lobby", { cursor: { id: "x", sortKey: 1 } }, "", 400);
  await seedReadingBook(db, {
    id: "other",
    slug: "other",
    status: "recruiting",
    uploadedById: "admin",
  });
  const page = await api("GET reading/lobby", { limit: 1 }, "invalid");
  const next = await api("GET reading/lobby", { limit: 1, cursor: page.nextCursor }, "");
  expect(page.items[0].bookRef).not.toBe(next.items[0].bookRef);
  expect(next.nextCursor).toBeNull();
  await api("POST reading/enroll", { bookSlug: "other", operationId: "recruit" });
  const books = [
    { bookRef: "other", revision: 1 },
    { bookRef: "bk", revision: 1 },
  ];
  const status = await api("POST reading/status", { books });
  expect(status.books.map((b: { canRead: boolean }) => b.canRead)).toEqual([true, false]);
  await api("POST reading/status", { books: [books[0], books[0]] }, token, 400);
});
it("separates soft deletion from takedown", async () => {
  await enroll();
  await setReadingDeleted(db, "admin", "dawn", true);
  await api("GET reading/overview", book, "", 404);
  expect((await api("GET reading/overview", book)).softDeleted).toBe(true);
  await api("POST reading/enroll", { ...book, operationId: "again" });
  const other = (
    await api(
      "POST auth/register",
      { ...register, username: "other", initialAuthorSlug: "poet" },
      "",
    )
  ).token;
  await api("POST reading/enroll", { ...book, operationId: "join" }, other, 409);
  expect(sent).toHaveLength(0);
});
