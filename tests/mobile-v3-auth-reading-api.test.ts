import sharp from "../apps/web/node_modules/sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cacheTag, MOBILE_V3_ENDPOINTS, readingOverviewOutput } from "@powlshaw/contracts";
import {
  createP2Database,
  readSiteSetting,
  seedInviteCode,
  seedReadingBook,
  seedSiteSetting,
  seedUser,
} from "./helpers/p2-db";
import { issuePasswordResetCode } from "../apps/web/src/server/auth/identity";
import { createSession } from "../apps/web/src/server/auth/session-store";
import { resolveReadingBookCover } from "../apps/web/src/server/reading/covers";
import { searchReadingBook } from "../apps/web/src/server/reading/search";
import {
  setReadingDeleted,
  takeDownReadingBook,
  upsertReadingBook,
} from "../apps/web/src/server/reading/admin";
import { verifyPush, verifySubscription } from "../apps/revocation-hub/src/token";
import { setStorageProvider, type StorageProvider } from "../apps/web/src/server/storage";
import { GET as getCover } from "../apps/web/src/app/api/media/reading-covers/[slug]/route";
import {
  DELETE as deleteCover,
  POST as uploadCover,
} from "../apps/web/src/app/api/admin/reading/[slug]/cover/route";
import { POST as postauthLogin } from "../apps/web/src/app/api/mobile/auth/login/route";
import { POST as postauthRegister } from "../apps/web/src/app/api/mobile/auth/register/route";
import { POST as postauthChangePassword } from "../apps/web/src/app/api/mobile/auth/change-password/route";
import { POST as postauthResetPassword } from "../apps/web/src/app/api/mobile/auth/reset-password/route";
import { POST as validateCircle } from "../apps/web/src/app/api/mobile/circle/validate/route";
import { GET as getreadingLobby } from "../apps/web/src/app/api/mobile/reading/lobby/route";
import { GET as getCatalog } from "../apps/web/src/app/api/mobile/powlshaw/library/catalog/route";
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
  for (const route of ["GET profile/get", "GET session/me"] as const) {
    expect(await api(route)).toMatchObject({
      username: register.username,
      role: "member",
      nickname: "晓",
      bio: "简介",
      primaryPenName: "作者",
      authorSlug: register.initialAuthorSlug,
      avatarUrl: null,
    });
  }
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
const progressQuery = { ...book, includeProgress: "1" };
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
const jsonLimit = 5 * 1024 * 1024 + 16 * 1024;

function postCircleJson(body: BodyInit, contentLength?: number) {
  const headers = new Headers({
    authorization: "Bearer " + token,
    "content-type": "application/json",
    "X-PowlShaw-Client-Api": "v3",
  });
  if (contentLength !== undefined) headers.set("content-length", String(contentLength));
  const init = { method: "POST", headers, body, duplex: "half" } as const;
  return validateCircle(new Request("https://powlshaw.com/api/mobile/circle/validate", init));
}

it("allows JSON up to the byte limit and rejects an oversized declaration before parsing", async () => {
  const json = JSON.stringify({ refs: [] });
  expect((await postCircleJson(json.padEnd(jsonLimit), jsonLimit)).status).toBe(200);
  const oversized = await postCircleJson(json, jsonLimit + 1);
  expect(oversized.status).toBe(413);
  expect(await oversized.json()).toMatchObject({ error: { code: "payload_too_large" } });
  const malformed = await postCircleJson("{");
  expect(malformed.status).toBe(400);
  expect(await malformed.json()).toMatchObject({ error: { code: "invalid_input" } });
});

it.each([undefined, 1])(
  "cancels oversized JSON mid-stream with declared length %s",
  async (length) => {
    // The final space crosses the byte limit while the decoded string is still shorter.
    const atLimit = new Uint8Array(jsonLimit).fill(32);
    atLimit.set(new TextEncoder().encode('{"refs":[{"kind":"list","entityRef":"书"}]}'));
    let pulls = 0;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++;
          if (pulls === 1) controller.enqueue(atLimit);
          else if (pulls === 2) controller.enqueue(Uint8Array.of(32));
          else controller.close();
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    const response = await postCircleJson(body, length);
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: "payload_too_large" } });
    expect(pulls).toBe(2);
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  },
);

it("logs only the endpoint and error code on an unexpected mobile catalog failure", async () => {
  const url = "https://powlshaw.com/api/mobile/powlshaw/library/catalog";
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const execute = vi.spyOn(db, "execute");
  try {
    expect((await getCatalog(new Request(url + "?limit=invalid"))).status).toBe(400);
    expect(log).not.toHaveBeenCalled();
    execute.mockRejectedValueOnce(new Error("untrusted database detail"));
    expect((await getCatalog(new Request(url))).status).toBe(500);
    expect(log.mock.calls).toEqual([["GET powlshaw/library/catalog", "internal_error"]]);
  } finally {
    execute.mockRestore();
    log.mockRestore();
  }
});

it("does not echo unexpected errors in mobile reading logs or responses", async () => {
  const sentinel = "SENTINEL_PRIVATE_DATABASE_DETAIL";
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const execute = vi.spyOn(db, "execute").mockRejectedValueOnce(new Error(sentinel));
  try {
    const error = await api("GET reading/lobby", {}, "", 500);
    expect(error.code).toBe("internal_error");
    expect(JSON.stringify(error)).not.toContain(sentinel);
    expect(log.mock.calls).toEqual([["GET reading/lobby", "internal_error"]]);
  } finally {
    execute.mockRestore();
    log.mockRestore();
  }
});

const coverSetting = {
  storageKey: "reading-covers/bk/front.webp",
  mimeType: "image/webp",
  sha256: "a".repeat(64),
  updatedAt: "2026-01-01T00:00:00Z",
};
const coverContext = { params: Promise.resolve({ slug: "dawn" }) };
const readCover = () =>
  getCover(new Request("https://powlshaw.com/api/media/reading-covers/dawn"), coverContext);

it("serves private, no-store covers and blocks a takedown during the storage read", async () => {
  await seedSiteSetting(db, "reading.cover.bk", coverSetting);
  const bytes = Uint8Array.of(1, 2, 3);
  const getObject = vi.fn(async () => bytes);
  setStorageProvider({ getObject } as unknown as StorageProvider);
  const live = await readCover();
  expect(live.status).toBe(200);
  expect(live.headers.get("cache-control")).toContain("private, no-store");
  expect(live.headers.get("x-content-type-options")).toBe("nosniff");
  expect(new Uint8Array(await live.arrayBuffer())).toEqual(bytes);
  expect(getObject).toHaveBeenCalledWith("media", coverSetting.storageKey);

  getObject.mockImplementationOnce(async () => {
    await db.execute("UPDATE reading_books SET status='taken_down'");
    return bytes;
  });
  const withdrawn = await readCover();
  expect(withdrawn.status).toBe(404);
  expect(withdrawn.headers.get("cache-control")).toContain("private, no-store");
  expect((await readCover()).status).toBe(404);
  expect(getObject).toHaveBeenCalledTimes(2);
});

it("rejects unsafe cover settings before storage and discards replaced covers in flight", async () => {
  const getObject = vi.fn(async () => Uint8Array.of(1));
  setStorageProvider({ getObject } as unknown as StorageProvider);
  for (const invalid of [
    { storageKey: "books/bk/chapter.png" },
    { storageKey: "reading-covers/other/front.webp" },
    { mimeType: "image/svg+xml" },
    { sha256: "z".repeat(64) },
    { sha256: "a".repeat(12) },
  ]) {
    await seedSiteSetting(db, "reading.cover.bk", { ...coverSetting, ...invalid });
    expect((await readCover()).status).toBe(404);
  }
  expect(getObject).not.toHaveBeenCalled();
  for (const replacement of [
    { sha256: "a".repeat(63) + "b" },
    { mimeType: "image/jpeg" },
    { storageKey: "reading-covers/bk/replacement.webp" },
  ]) {
    await seedSiteSetting(db, "reading.cover.bk", coverSetting);
    getObject.mockImplementationOnce(async () => {
      await seedSiteSetting(db, "reading.cover.bk", { ...coverSetting, ...replacement });
      return Uint8Array.of(1);
    });
    expect((await readCover()).status).toBe(404);
  }
  expect(getObject).toHaveBeenCalledTimes(3);
});

it("bounds declared and streamed multipart cover sizes before storage", async () => {
  const session = await createSession(db, "admin");
  const putObject = vi.fn();
  setStorageProvider({ putObject } as unknown as StorageProvider);
  const oversize = 8 * 1024 * 1024 + 16 * 1024 + 1;
  for (const declared of [oversize, 1, undefined]) {
    const cancel = vi.fn();
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      controller.enqueue(new Uint8Array(oversize));
      if (pull.mock.calls.length > 1) controller.close();
    });
    const body = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    const headers = new Headers({
      cookie: `ps_session=${session.token}`,
      "content-type": "multipart/form-data; boundary=cover",
    });
    if (declared !== undefined) headers.set("content-length", String(declared));
    const init = { method: "POST", headers, body, duplex: "half" } as const;
    const result = await uploadCover(
      new Request("https://powlshaw.com/api/admin/reading/dawn/cover", init),
      coverContext,
    );
    expect(result.status).toBe(413);
    expect(pull).toHaveBeenCalledTimes(declared === oversize ? 0 : 1);
    if (declared !== oversize) expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  }
  expect(putObject).not.toHaveBeenCalled();
});

it("scopes legacy covers by book and hides public URLs on an enrolled soft-deleted book", async () => {
  await enroll();
  await seedSiteSetting(db, "reading.cover.bk", {
    ...coverSetting,
    storageKey: "reading-covers/other/front.webp",
  });
  expect((await api("GET reading/overview", book)).coverUrl).toBeNull();
  await seedSiteSetting(db, "reading.cover.bk", coverSetting);
  expect((await api("GET reading/overview", book)).coverUrl).toContain(
    "/api/media/reading-covers/dawn",
  );
  await db.execute("UPDATE reading_books SET deleted_at='now' WHERE id='bk'");
  const overview = await api("GET reading/overview", book);
  expect(overview).toMatchObject({ softDeleted: true, enrolled: true, coverUrl: null });
  expect(overview.chapters.items).toHaveLength(1);
  expect((await api("POST reading/book", { kind: "shelf" })).items[0].coverUrl).toBeNull();
});

it("rechecks admin uploads at commit and allows cleanup after withdrawal", async () => {
  const session = await createSession(db, "admin");
  const url = "https://powlshaw.com/api/admin/reading/dawn/cover";
  const headers = { cookie: `ps_session=${session.token}` };
  const bytes = await sharp({
    create: { width: 2, height: 3, channels: 3, background: "#345678" },
  })
    .png()
    .toBuffer();
  const body = new FormData();
  body.set("file", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "front.png");
  const upload = () =>
    uploadCover(new Request(url, { method: "POST", headers, body }), coverContext);
  const putObject = vi.fn(async () => {});
  const deleteObject = vi.fn(async () => {});
  setStorageProvider({ putObject, deleteObject } as unknown as StorageProvider);
  const saved = await upload();
  expect(saved.status).toBe(200);
  const cover = await resolveReadingBookCover(db, "bk");
  expect(cover?.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(await saved.json()).toEqual({
    ok: true,
    coverUrl: `/api/media/reading-covers/dawn?v=${cover?.sha256.slice(0, 12)}`,
  });
  expect(putObject).toHaveBeenCalledWith(
    "media",
    cover?.storageKey,
    expect.any(Uint8Array),
    expect.objectContaining({ cacheControl: "private, no-store" }),
  );
  expect(await readSiteSetting(db, "cache.pending_tags")).toEqual(
    expect.arrayContaining([cacheTag.reading("dawn"), cacheTag.readingIndex()]),
  );
  await db.execute("DELETE FROM site_settings WHERE key='cache.pending_tags'");
  putObject.mockImplementationOnce(async () => {
    await db.execute("UPDATE reading_books SET deleted_at='now'");
  });
  expect((await upload()).status).toBe(404);
  expect(deleteObject).toHaveBeenCalledTimes(1);
  expect(deleteObject).not.toHaveBeenCalledWith("media", cover?.storageKey);
  expect(await resolveReadingBookCover(db, "bk")).toEqual(cover);
  expect(await readSiteSetting(db, "cache.pending_tags")).toBeNull();
  expect((await readCover()).status).toBe(404);
  expect((await upload()).status).toBe(404);
  await db.execute("UPDATE reading_books SET deleted_at=NULL, status='taken_down'");
  expect((await upload()).status).toBe(404);
  expect(putObject).toHaveBeenCalledTimes(2);
  const result = await deleteCover(new Request(url, { method: "DELETE", headers }), coverContext);
  expect(result.status).toBe(200);
  expect(await readSiteSetting(db, "reading.cover.bk")).toMatchObject({
    source: "removed",
    version: 2,
  });
  expect(await resolveReadingBookCover(db, "bk")).toBeNull();
  expect(deleteObject).toHaveBeenCalledWith("media", cover?.storageKey);
  expect(await readSiteSetting(db, "cache.pending_tags")).toEqual(
    expect.arrayContaining([cacheTag.reading("dawn"), cacheTag.readingIndex()]),
  );
});

it("keeps chapter images private even as covers and rechecks access after storage reads", async () => {
  const bytes = await sharp({
    create: { width: 120, height: 180, channels: 3, background: "#345678" },
  })
    .png()
    .toBuffer();
  const getObject = vi.fn(async () => bytes);
  setStorageProvider({ getObject } as unknown as StorageProvider);
  const cover = { ...book, mediaRef: "pic.png", kind: "cover" };
  const expected = {
    coverMediaRef: null,
    coverUrl: null,
    editionNo: "NO. 01",
    enrolledCount: 0,
    bubbleCount: 0,
    essayCount: 0,
  };
  expect((await api("GET reading/lobby", {}, "")).items[0]).toMatchObject(expected);
  expect(await api("GET reading/overview", book, "")).toMatchObject(expected);
  await api("GET reading/media", { ...book, mediaRef: "pic.png" }, "", 401);
  await api("GET reading/media", cover, "", 401);
  await api("GET reading/media", cover, token, 403);
  expect(getObject).not.toHaveBeenCalled();
  await enroll();
  const image = await invoke("GET reading/media", cover);
  expect(image.status).toBe(200);
  expect(image.headers.get("cache-control")).toBe("private, no-store");
  expect(Buffer.from(await image.arrayBuffer())).toEqual(bytes);
  await db.execute(`INSERT INTO media_assets(id,owner_type,owner_id,file_name,storage_key,mime_type,chapter_index,status,byte_size,sha256,created_at,updated_at)
    VALUES('vector','reading_book','bk','unsafe.svg','vector','image/svg+xml',1,'active',2,'hash','earlier','earlier')`);
  await api("GET reading/media", { ...cover, mediaRef: "unsafe.svg" }, token, 404);
  expect(await api("POST reading/book", { kind: "manifest", ...book })).toMatchObject({
    coverMediaRef: null,
  });
  const thumb = { ...cover, kind: "thumbnail", width: "240" };
  await api("GET reading/media", thumb, "", 401);
  expect(
    await sharp(
      Buffer.from(await (await invoke("GET reading/media", thumb)).arrayBuffer()),
    ).metadata(),
  ).toMatchObject({ width: 240, height: 360, format: "png" });
  await db.execute("UPDATE reading_books SET deleted_at='now'");
  await api("GET reading/media", cover, "", 401);
  expect((await invoke("GET reading/media", cover)).status).toBe(200);
  expect((await invoke("GET reading/media", { ...book, mediaRef: "pic.png" })).status).toBe(200);
  await db.execute("UPDATE reading_books SET deleted_at=NULL");
  getObject.mockImplementationOnce(async () => {
    await db.execute("UPDATE reading_books SET status='taken_down'");
    return bytes;
  });
  await api("GET reading/media", cover, token, 404);
  await api("GET reading/media", thumb, token, 404);
});

it.each(["deleted_at", "taken_down_at"])(
  "rechecks text hits after a mid-scan %s change",
  async (field) => {
    await enroll();
    const user = String(
      (await db.execute("SELECT user_id FROM reading_enrollments")).rows[0]?.["user_id"],
    );
    await db.execute("UPDATE reading_books SET total_chapters=17");
    await db.execute(`WITH RECURSIVE chapters(i) AS (
    SELECT 2 UNION ALL SELECT i+1 FROM chapters WHERE i<17
  ) INSERT INTO reading_chapters(id,book_id,chapter_index,title,sanitized_html)
    SELECT 'ch'||i,'bk',i,'More','<p>More</p>' FROM chapters`);
    let batches = 0;
    const result = await searchReadingBook(
      {
        async execute(stmt) {
          const sql = typeof stmt === "string" ? stmt : stmt.sql;
          if (sql.includes("c.sanitized_html") && ++batches === 2) {
            await db.execute(
              field === "deleted_at"
                ? "UPDATE reading_books SET deleted_at='now'"
                : "UPDATE reading_books SET taken_down_at='now'",
            );
          }
          return db.execute(stmt);
        },
      },
      user,
      book.bookSlug,
      { scope: "text", q: "正文" },
    );
    expect(batches).toBe(2);
    if (field === "deleted_at") {
      expect(result).toMatchObject({ ok: true, textHits: [{ chapterIndex: 1 }] });
    } else {
      expect(result).toEqual({ ok: false, code: "not_found", status: 404 });
    }
  },
);

it("reads both progress tracks only on opt-in, without writing or querying progress separately", async () => {
  await enroll();
  await db.execute("UPDATE reading_books SET total_chapters=2");
  await db.execute(
    `INSERT INTO reading_chapters(id,book_id,chapter_index,title,sanitized_html)
     VALUES('ch2','bk',2,'Two','<p>Second</p>')`,
  );
  await db.execute(
    `UPDATE reading_enrollments SET current_chapter_index=1,current_scroll_paragraph=4,
     current_scroll_ratio=0.375,last_chapter_index=2,last_scroll_paragraph=7,
     completed_chapters_json='[2,1,2]',reading_seconds=185,updated_at='2026-01-02T03:04:05.678Z'`,
  );
  const legacy = await api("GET reading/overview", book);
  expect(legacy).not.toHaveProperty("viewerProgress");
  expect(legacy).toMatchObject({ status: "concluded", enrolled: true });
  const viewerProgress = {
    currentLocator: { chapterIndex: 1, paragraphIndex: 4, offsetUtf16: 0, scrollRatio: 0.375 },
    furthestLocator: { chapterIndex: 2, paragraphIndex: 7, offsetUtf16: 0 },
    chapterCompletions: [1, 2],
    readingSeconds: 185,
    revision: Date.parse("2026-01-02T03:04:05.678Z"),
  };
  await db.execute("UPDATE sessions SET last_seen_at='2000-01-01T00:00:00Z'");
  await db.execute("PRAGMA query_only=ON");
  const queries = vi.spyOn(db, "execute");
  try {
    expect(await api("GET reading/overview", progressQuery)).toEqual({ ...legacy, viewerProgress });
    // Device actor, overview (including its enrollment join), chapter page.
    expect(queries.mock.calls.length).toBe(3);
  } finally {
    queries.mockRestore();
    await db.execute("PRAGMA query_only=OFF");
  }
  expect(
    readingOverviewOutput.safeParse({ ...legacy, enrolled: false, viewerProgress }).success,
  ).toBe(false);
  await api("GET reading/overview", { ...book, includeProgress: "true" }, token, 400);
  await api("GET reading/matrix", progressQuery, token, 400);
  await api("POST reading/book", { kind: "manifest", ...progressQuery }, token, 400);
  expect(await api("POST reading/book", { kind: "manifest", ...book })).not.toHaveProperty(
    "viewerProgress",
  );
});

it("isolates overview progress by authenticated enrollment on the same book", async () => {
  await enroll();
  await db.execute("UPDATE reading_enrollments SET reading_seconds=91");
  const other = (
    await api(
      "POST auth/register",
      { ...register, username: "other", initialAuthorSlug: "poet" },
      "",
    )
  ).token;
  for (const auth of ["", "invalid", other]) {
    const overview = await api("GET reading/overview", progressQuery, auth);
    expect(overview.enrolled).toBe(false);
    expect(overview).not.toHaveProperty("viewerProgress");
  }
  await api("GET reading/overview", { ...progressQuery, userId: "reader" }, other, 400);
  await api("POST reading/enroll", { ...book, operationId: "join" }, other);
  expect((await api("GET reading/overview", progressQuery, other)).viewerProgress).toMatchObject({
    chapterCompletions: [],
    readingSeconds: 0,
  });
  expect((await api("GET reading/overview", progressQuery)).viewerProgress.readingSeconds).toBe(91);
});

it("pages roots and replies together using timestamp ties, opaque readers and only page interactions", async () => {
  await enroll();
  const root = await api("POST reading/bubbles/create", bubble);
  const other = (
    await api(
      "POST auth/register",
      {
        ...register,
        username: "visitor",
        initialAuthorSlug: "visitor",
        initialDisplayName: "Visitor",
      },
      "",
    )
  ).token;
  await api("POST reading/enroll", { ...book, operationId: "join" }, other);
  await api("POST reading/bubbles/create", {
    ...bubble,
    operationId: "hidden",
    visibility: "private_self",
  });
  for (const id of ["first", "second"]) {
    await api(
      "POST reading/bubbles/reply",
      { bubbleRef: root.id, operationId: id, noteText: id },
      other,
    );
  }
  const time = "2026-01-01T00:00:00.000Z";
  await db.execute({ sql: "UPDATE margin_bubbles SET created_at=?", args: [time] });
  await db.execute({ sql: "UPDATE margin_bubble_replies SET created_at=?", args: [time] });
  const thread = { ...book, chapterIndex: 1 };
  const expected = (await api("GET reading/bubbles", thread, other)).items;
  expect(expected).toHaveLength(3);
  const refs = expected.map((item: { bubbleRef: string }) => item.bubbleRef);
  expect(refs).toEqual([...refs].sort());
  let cursor = null;
  for (const item of expected) {
    const page = await api(
      "GET reading/bubbles",
      { ...thread, limit: 1, ...(cursor ? { cursor } : {}) },
      other,
    );
    expect(page.items).toEqual([item]);
    expect(item).toMatchObject({ paragraphIndex: -1, rootRef: root.id, createdAt: time });
    cursor = page.nextCursor;
  }
  expect(cursor).toBeNull();
  const replies = expected.filter(
    (item: { parentRef: string | null }) => item.parentRef === root.id,
  );
  expect(replies).toHaveLength(2);
  const readerRef = replies[0].readerRef;
  expect(readerRef).toMatch(/^[A-Za-z0-9_-]{22}$/u);
  const batch = vi.spyOn(db, "batch");
  try {
    const page = await api("GET reading/bubbles", { ...thread, readerRef, limit: 1 }, other);
    expect(page.items).toEqual([replies[0]]);
    expect(page.nextCursor).toEqual({ sortKey: time, id: replies[0].bubbleRef });
    const hydrating = batch.mock.calls.find(([statements]) =>
      JSON.stringify(statements).includes("margin_bubble_reactions"),
    )?.[0];
    expect(hydrating).toBeDefined();
    expect(JSON.stringify(hydrating)).toContain(replies[0].bubbleRef);
    expect(JSON.stringify(hydrating)).not.toContain(replies[1].bubbleRef);
    expect(
      (await api("GET reading/bubbles", { ...thread, readerRef, cursor: page.nextCursor }, other))
        .items,
    ).toEqual([replies[1]]);
    expect(
      (await api("GET reading/bubbles", { ...thread, readerRef: "unknown" }, other)).items,
    ).toEqual([]);
  } finally {
    batch.mockRestore();
  }
});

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
  expect(list.items.find((i: { bubbleRef: string }) => i.bubbleRef === bubbleRef)).toMatchObject({
    isMine: true,
    viewerLiked: false,
    likeCount: 1,
  });
  const otherRows = (await api("GET reading/bubbles", thread, other)).items;
  expect(otherRows.find((i: { bubbleRef: string }) => i.bubbleRef === bubbleRef)).toMatchObject({
    isMine: false,
    viewerLiked: true,
    likeCount: 1,
  });
  expect(otherRows.find((i: { parentRef: string }) => i.parentRef === bubbleRef)).toMatchObject({
    isMine: true,
    rootRef: bubbleRef,
  });
  expect((await api("GET reading/lobby")).items[0]).toMatchObject({
    bubbleCount: 1,
    enrolledCount: 2,
  });
  await db.execute("UPDATE reading_books SET total_chapters=4");
  await db.execute(
    "UPDATE reading_enrollments SET completed_chapters_json='[1,3,4]',reading_seconds=185",
  );
  expect((await api("GET reading/matrix", book)).items[0]).toMatchObject({
    completedChapterIndices: [1, 3, 4],
    totalMinutes: 3,
  });
  expect(list.items.find((i: { parentRef: string }) => i.parentRef === bubbleRef).noteText).toBe(
    "回复",
  );
  expect((await api("GET reading/matrix", book)).items).toHaveLength(2);
  await api("POST reading/bubbles/withdraw", {
    bubbleRef,
    operationId: "withdraw",
    expectedRevision: note.revision,
  });
  expect((await api("GET reading/overview", book)).bubbleCount).toBe(0);
  const pending = String(
    (await db.execute("SELECT value_json FROM site_settings WHERE key='cache.pending_tags'"))
      .rows[0]?.["value_json"],
  );
  expect(pending).toContain("reading-index");
  expect(pending).toContain("reading:dawn");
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
it("pins direct and draft edits to the verified essay even when a sibling was updated later", async () => {
  await enroll();
  const first = await api("POST reading/essays/save", essay);
  await db.execute(`INSERT INTO reading_essays
    (id,book_id,author_id,title,content_html,visibility,created_at,updated_at)
    SELECT 'sibling',book_id,author_id,'Sibling','<p>Other</p>','public',
      '2000-01-01T00:00:00Z','2099-01-01T00:00:00Z' FROM reading_essays`);
  const edit = {
    ...essay,
    essayRef: first.id,
    operationId: "edit-first",
    expectedRevision: first.revision,
    visibility: "members_only",
    title: "Edited",
    blocks: [{ kind: "paragraph", text: "Edited body" }],
  };
  const saved = await api("POST reading/essays/save", edit);
  expect(saved.id).toBe(first.id);
  await api("POST reading/essays/save", { ...edit, operationId: "stale" }, token, 409);
  const draft = await api("POST reading/essays/save", {
    ...edit,
    expectedRevision: saved.revision,
    operationId: "draft-first",
    visibility: "draft",
  });
  const published = await api("POST reading/essays/save", {
    ...edit,
    essayRef: draft.id,
    operationId: "publish-first",
    expectedRevision: draft.revision,
  });
  expect(published.id).toBe(first.id);
  const rows = (
    await db.execute("SELECT id,title,visibility,content_html FROM reading_essays ORDER BY title")
  ).rows;
  expect(rows).toMatchObject([
    {
      id: first.id,
      title: "Edited",
      visibility: "members_only",
      content_html: expect.stringContaining("Edited body"),
    },
    { id: "sibling", title: "Sibling", visibility: "public", content_html: "<p>Other</p>" },
  ]);
  await db.execute(
    "CREATE TRIGGER skip_essay BEFORE UPDATE ON reading_essays BEGIN SELECT RAISE(IGNORE); END",
  );
  await api(
    "POST reading/essays/save",
    {
      ...edit,
      operationId: "missed-update",
      expectedRevision: published.revision,
    },
    token,
    409,
  );
});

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
  await api("GET reading/overview", progressQuery, token, 404);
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
  await enroll();
  await api("POST reading/bubbles/create", bubble);
  await api("POST reading/essays/save", essay);
  const avatar = response.data.avatarUrl;
  expect((await api("GET reading/matrix", book)).items[0].avatarUrl).toBe(avatar);
  expect(
    (await api("GET reading/bubbles", { ...book, chapterIndex: 1 })).items[0].authorAvatarUrl,
  ).toBe(avatar);
  expect((await api("GET reading/essays", book, "")).items[0]).toMatchObject({
    authorAvatarUrl: avatar,
    hasSpoilerWarning: true,
    quoteCountChars: 1000,
    excerpt: "书".repeat(100),
    body: essay.blocks.map((b) => b.text).join("\n"),
  });
  expect((await api("GET reading/overview", book, "")).essayCount).toBe(1);
  const pending = String(
    (await db.execute("SELECT value_json FROM site_settings WHERE key='cache.pending_tags'"))
      .rows[0]?.["value_json"],
  );
  expect(pending).toContain("author:writer");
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
  // Standalone status calls schedule recovery without waiting for the hub.
  await vi.waitFor(() => expect(sent).toHaveLength(1));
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
  expect(await api("GET reading/overview", progressQuery)).toMatchObject({
    softDeleted: true,
    viewerProgress: { readingSeconds: 0 },
  });
  await api("POST reading/enroll", { ...book, operationId: "again" });
  const other = (
    await api(
      "POST auth/register",
      { ...register, username: "other", initialAuthorSlug: "poet" },
      "",
    )
  ).token;
  await api("GET reading/overview", progressQuery, other, 404);
  await api("POST reading/enroll", { ...book, operationId: "join" }, other, 409);
  expect(sent).toHaveLength(0);
});
