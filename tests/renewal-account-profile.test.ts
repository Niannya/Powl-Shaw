import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createRequire } from "node:module";

import type sharpFactory from "../apps/web/node_modules/sharp/lib/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as profileGet, PATCH as profilePatch } from "../apps/web/src/app/api/profile/route.ts";
import { GET as immutableAvatarGet } from "../apps/web/src/app/api/media/avatars/[slug]/[file]/route.ts";
import { POST as avatarPost } from "../apps/web/src/app/api/profile/avatar/route.ts";
import { GET as publicAvatarGet } from "../apps/web/src/app/api/people/[slug]/avatar/route.ts";
import {
  parseAccountProfileInput,
  getOwnerAccountProfile,
  getPublicAccountAvatarKey,
  getPublicAccountProfile,
  processAvatarImage,
  updateAccountAvatar,
  updateOwnerAccountProfile,
} from "../apps/web/src/server/auth/account-profile.ts";
import { hashSessionToken } from "../apps/web/src/server/auth/session.ts";
import {
  LocalStorageProvider,
  setStorageProvider,
  type StorageProvider,
  type PutOptions,
  type StoredObject,
} from "../apps/web/src/server/storage/index.ts";
import type { DatabaseHandle } from "../packages/db/src/client.ts";

import { closeDatabase } from "../packages/db/src/client.ts";
import { createP2Database, seedSession, seedUser } from "./helpers/p2-db.ts";

const webRequire = createRequire(new URL("../apps/web/package.json", import.meta.url));
const sharp = webRequire("sharp") as typeof sharpFactory;

const routeState = vi.hoisted(() => ({ handle: null as DatabaseHandle | null }));
vi.mock("../apps/web/src/server/db/index.ts", () => ({
  getDatabase: async () => routeState.handle,
}));

const NOW = "2026-12-01T00:00:00.000Z";
const TOKEN = "account-profile-token";

function authedRequest(token: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("cookie", `ps_session=${token}`);
  return new Request("http://localhost/api/profile", { ...init, headers });
}

function jsonRequest(method: string, body: unknown, token: string): Request {
  return authedRequest(token, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function sessionToken(client: DatabaseHandle["client"], userId: string): Promise<string> {
  await seedSession(client, { userId, tokenHash: hashSessionToken(TOKEN), createdAt: NOW });
  return TOKEN;
}

async function imageBytes(format: "jpeg" | "png" | "webp" | "gif" | "avif"): Promise<Buffer> {
  const image = sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 180, g: 30, b: 20 } },
  });
  return image[format]().toBuffer();
}

function avatarForm(bytes: Uint8Array, expectedVersion: number, type = "image/png"): FormData {
  const form = new FormData();
  form.append("expectedVersion", String(expectedVersion));
  form.append("avatar", new Blob([new Uint8Array(bytes)], { type }), "avatar.png");
  return form;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

class RecordingStorage implements StorageProvider {
  readonly mode = "local" as const;
  readonly puts: string[] = [];
  readonly deletes: string[] = [];
  private readonly inner: StorageProvider;
  private readonly afterPut: (() => Promise<void>) | undefined;

  constructor(inner: StorageProvider, afterPut?: () => Promise<void>) {
    this.inner = inner;
    this.afterPut = afterPut;
  }

  async putObject(
    bucket: "staging" | "media" | "backups",
    key: string,
    body: Uint8Array,
    options: PutOptions,
  ): Promise<StoredObject> {
    this.puts.push(key);
    const stored = await this.inner.putObject(bucket, key, body, options);
    if (this.afterPut) await this.afterPut();
    return stored;
  }

  async getObject(
    bucket: "staging" | "media" | "backups",
    key: string,
  ): Promise<Uint8Array | null> {
    return this.inner.getObject(bucket, key);
  }

  async headObject(
    bucket: "staging" | "media" | "backups",
    key: string,
  ): Promise<{ byteSize: number } | null> {
    return this.inner.headObject(bucket, key);
  }

  async deleteObject(bucket: "staging" | "media" | "backups", key: string): Promise<void> {
    this.deletes.push(key);
    await this.inner.deleteObject(bucket, key);
  }

  signGetUrl(bucket: "staging" | "media" | "backups", key: string): Promise<string> {
    return this.inner.signGetUrl(bucket, key, 60);
  }

  signPutUrl(
    bucket: "staging" | "media" | "backups",
    key: string,
    options: { expiresInSeconds: number },
  ): Promise<string> {
    return this.inner.signPutUrl(bucket, key, options);
  }
}

describe("account profile: public publication and optimistic saves", () => {
  let handle: DatabaseHandle;
  let userId: string;
  let otherId: string;
  let token: string;
  let storageRoot: string;
  let storage: LocalStorageProvider;

  beforeEach(async () => {
    handle = await createP2Database();
    routeState.handle = handle;
    userId = await seedUser(handle.client, { username: "quiet-member", role: "member" });
    otherId = await seedUser(handle.client, { username: "someone-else", role: "member" });
    token = await sessionToken(handle.client, userId);
    storageRoot = await mkdtemp(join(tmpdir(), "powlshaw-profile-"));
    storage = new LocalStorageProvider(storageRoot, "test-signing-secret");
    setStorageProvider(storage);
  });

  afterEach(async () => {
    setStorageProvider(undefined);
    await closeDatabase(handle);
    await rm(storageRoot, { recursive: true, force: true });
  });

  it("assigns an opaque profile without using the login name", async () => {
    expect(await getOwnerAccountProfile(handle.client, userId)).toEqual({
      profile: expect.objectContaining({
        nickname: expect.stringMatching(/^破晓读者·[a-f0-9]{4}$/u),
        slug: expect.stringMatching(/^[a-f0-9]{8}$/u),
      }),
      version: 0,
    });
    expect(await getPublicAccountProfile(handle.client, "quiet-member")).toBeNull();

    const saved = await updateOwnerAccountProfile(handle.client, userId, {
      nickname: "  林间信使  ",
      signature: "读书，记下一点风。",
      expectedVersion: 0,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.version).toBe(1);
    expect(saved.profile.nickname).toBe("林间信使");
    expect(saved.profile.signature).toBe("读书，记下一点风。");
    expect(saved.profile.avatarUrl).toBeNull();
    expect(saved.profile.slug).toMatch(/^[A-Za-z0-9_-]{8,64}$/u);
    expect(saved.profile.slug).not.toBe("quiet-member");
    expect(await getPublicAccountProfile(handle.client, saved.profile.slug)).toEqual(saved.profile);

    // An omitted slug stays unchanged, and stale CAS is refused.
    const conflict = await updateOwnerAccountProfile(handle.client, userId, {
      nickname: "另一个人",
      signature: "",
      expectedVersion: 0,
    });
    expect(conflict).toEqual({ ok: false, code: "version_conflict", status: 409 });

    const second = await updateOwnerAccountProfile(handle.client, userId, {
      nickname: "林间信使·二",
      signature: "",
      expectedVersion: 1,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.version).toBe(2);
    expect(second.profile.slug).toBe(saved.profile.slug);

    // Independent of role, username and account markers.
    const row = await handle.client.execute({
      sql: "SELECT username, role, status, is_active FROM users WHERE id = ?",
      args: [userId],
    });
    expect(row.rows[0]?.["username"]).toBe("quiet-member");
    expect(row.rows[0]?.["role"]).toBe("member");
    expect(row.rows[0]?.["status"]).toBe("active");
    expect(row.rows[0]?.["is_active"]).toBe(1);

    // The other account keeps its initial profile.
    expect(await getOwnerAccountProfile(handle.client, otherId)).toEqual({
      profile: expect.objectContaining({
        nickname: expect.stringMatching(/^破晓读者·[a-f0-9]{4}$/u),
        slug: expect.stringMatching(/^[a-f0-9]{8}$/u),
      }),
      version: 0,
    });
  });

  it("hides deactivated and is_active=0 accounts from every public read", async () => {
    const saved = await updateOwnerAccountProfile(handle.client, userId, {
      nickname: "将被隐藏的人",
      signature: "",
      expectedVersion: 0,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    await handle.client.execute({
      sql: "UPDATE users SET status = 'deactivated' WHERE id = ?",
      args: [userId],
    });
    expect(await getPublicAccountProfile(handle.client, saved.profile.slug)).toBeNull();
    expect(await getPublicAccountAvatarKey(handle.client, saved.profile.slug)).toBeNull();

    await handle.client.execute({
      sql: "UPDATE users SET status = 'active', is_active = 0 WHERE id = ?",
      args: [userId],
    });
    expect(await getPublicAccountProfile(handle.client, saved.profile.slug)).toBeNull();
    expect(await getPublicAccountAvatarKey(handle.client, saved.profile.slug)).toBeNull();
  });

  it("validates the JSON body strictly without touching the row", async () => {
    const cases = [
      { nickname: "", signature: "", expectedVersion: 0 },
      { nickname: "ok", signature: "", expectedVersion: -1 },
      { nickname: "ok", signature: "", expectedVersion: 1.5 },
      { nickname: "ok", signature: "", expectedVersion: 0, extra: true },
      { nickname: "x".repeat(25), signature: "", expectedVersion: 0 },
      { nickname: "ok", signature: "x".repeat(61), expectedVersion: 0 },
    ];
    for (const body of cases) {
      expect(parseAccountProfileInput(body)).toBeNull();
      const response = await profilePatch(jsonRequest("PATCH", body, token));
      expect(response.status).toBe(400);
      expect(await readJson(response)).toEqual({ error: "invalid_input" });
    }
    expect(await getOwnerAccountProfile(handle.client, userId)).toEqual({
      profile: expect.objectContaining({
        nickname: expect.stringMatching(/^破晓读者·[a-f0-9]{4}$/u),
        slug: expect.stringMatching(/^[a-f0-9]{8}$/u),
      }),
      version: 0,
    });
  });

  it("route GET/PATCH require a live database session", async () => {
    expect((await profileGet(new Request("http://localhost/api/profile"))).status).toBe(401);
    const saved = await profilePatch(
      jsonRequest(
        "PATCH",
        { nickname: "会话作者", signature: "一句签名", expectedVersion: 0 },
        token,
      ),
    );
    expect(saved.status).toBe(200);
    const body = await readJson(saved);
    expect(body["ok"]).toBe(true);
    expect(typeof body["version"]).toBe("number");

    const current = await profileGet(authedRequest(token));
    expect(current.status).toBe(200);
    const view = await readJson(current);
    expect((view["profile"] as Record<string, unknown>)["nickname"]).toBe("会话作者");

    const stale = await profilePatch(
      jsonRequest("PATCH", { nickname: "并发写", signature: "", expectedVersion: 0 }, token),
    );
    expect(stale.status).toBe(409);
    expect(await readJson(stale)).toEqual({ error: "version_conflict" });
  });
});

describe("account avatar: bounded decode, storage and orphan cleanup", () => {
  let handle: DatabaseHandle;
  let userId: string;
  let slug: string;
  let storageRoot: string;
  let storage: LocalStorageProvider;

  beforeEach(async () => {
    handle = await createP2Database();
    routeState.handle = handle;
    userId = await seedUser(handle.client, { username: "avatar-owner", role: "member" });
    await sessionToken(handle.client, userId);
    storageRoot = await mkdtemp(join(tmpdir(), "powlshaw-avatar-"));
    storage = new LocalStorageProvider(storageRoot, "test-signing-secret");
    setStorageProvider(storage);
    const saved = await updateOwnerAccountProfile(handle.client, userId, {
      nickname: "头像主人",
      signature: "",
      expectedVersion: 0,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error("seed profile failed");
    slug = saved.profile.slug;
  });

  afterEach(async () => {
    setStorageProvider(undefined);
    await closeDatabase(handle);
    await rm(storageRoot, { recursive: true, force: true });
  });

  it("re-encodes a real image to a metadata-free 512×512 WebP", async () => {
    const input = await sharp({
      create: { width: 900, height: 600, channels: 3, background: { r: 20, g: 90, b: 140 } },
    })
      .jpeg()
      .withMetadata({ exif: { IFD0: { ImageDescription: "private-original" } } })
      .toBuffer();

    const optimized = await processAvatarImage(new Uint8Array(input));
    const meta = await sharp(Buffer.from(optimized)).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(512);
    expect(meta.height).toBe(512);
    expect(meta.pages ?? 1).toBe(1);
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
  });

  it("rejects a damaged image with 400", async () => {
    const damaged = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("not-a-real-png"),
    ]);
    await expect(processAvatarImage(new Uint8Array(damaged))).rejects.toMatchObject({
      code: "avatar_invalid",
      status: 400,
    });
  });

  it("rejects GIF, SVG and AVIF with 400", async () => {
    const gif = await imageBytes("gif");
    const avif = await imageBytes("avif");
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    );
    for (const bytes of [gif, avif, svg]) {
      await expect(processAvatarImage(new Uint8Array(bytes))).rejects.toMatchObject({
        code: "avatar_unsupported",
        status: 400,
      });
    }
  });

  it("rejects bytes and dimensions over the safety bound with 413", async () => {
    await expect(processAvatarImage(new Uint8Array(5 * 1024 * 1024 + 1))).rejects.toMatchObject({
      code: "avatar_too_large",
      status: 413,
    });

    const wide = await sharp({
      create: { width: 5000, height: 10, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png()
      .toBuffer();
    await expect(processAvatarImage(new Uint8Array(wide))).rejects.toMatchObject({
      code: "avatar_too_large",
      status: 413,
    });
  });

  it("stores only a random key and serves it through the active slug", async () => {
    const input = await imageBytes("png");
    const result = await updateAccountAvatar(
      handle.client,
      userId,
      new Uint8Array(input),
      1,
      storage,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.version).toBe(2);
    expect(result.profile.avatarUrl).toMatch(
      new RegExp(`^/api/media/avatars/${slug}/[a-f0-9]{64}-512[.]webp$`),
    );
    for (const size of [512, 192, 96]) {
      const file = result.profile.avatarUrl!.split("/").at(-1)!.replace("-512.", `-${size}.`);
      const response = await immutableAvatarGet(new Request("http://localhost/"), {
        params: Promise.resolve({ slug, file }),
      });
      expect(response.headers.get("cache-control")).toContain("immutable");
      const meta = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
      expect([meta.width, meta.height, meta.format]).toEqual([size, size, "webp"]);
    }

    const key = await getPublicAccountAvatarKey(handle.client, slug);
    expect(key).toMatch(/^avatars\/[a-f0-9]{64}\/512\/[0-9a-f-]{36}\.webp$/u);
    const stored = await storage.getObject("media", key!);
    expect(stored).not.toBeNull();
    expect((await getPublicAccountProfile(handle.client, slug))?.avatarUrl).toBe(
      result.profile.avatarUrl,
    );

    const response = await publicAvatarGet(
      new Request(`http://localhost/api/people/${slug}/avatar`),
      { params: Promise.resolve({ slug }) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect((await response.arrayBuffer()).byteLength).toBe(stored!.byteLength);

    const missing = await publicAvatarGet(
      new Request("http://localhost/api/people/does-not-exist/avatar"),
      { params: Promise.resolve({ slug: "does-not-exist" }) },
    );
    expect(missing.status).toBe(404);
  });

  it("does not touch storage when CAS is already stale", async () => {
    const input = await imageBytes("jpeg");
    const uploaded = await updateAccountAvatar(
      handle.client,
      userId,
      new Uint8Array(input),
      1,
      storage,
    );
    expect(uploaded.ok).toBe(true);
    if (!uploaded.ok) return;
    const oldKey = await getPublicAccountAvatarKey(handle.client, slug);

    const recorder = new RecordingStorage(storage);
    const stale = await updateAccountAvatar(
      handle.client,
      userId,
      new Uint8Array(input),
      1,
      recorder,
    );
    expect(stale).toEqual({ ok: false, code: "version_conflict", status: 409 });
    expect(recorder.puts).toEqual([]);
    expect(recorder.deletes).toEqual([]);
    expect(await getPublicAccountAvatarKey(handle.client, slug)).toBe(oldKey);
    expect(await storage.getObject("media", oldKey!)).not.toBeNull();
  });

  it("deletes only the new orphan when the write loses a concurrent race", async () => {
    const input = await imageBytes("webp");
    const first = await updateAccountAvatar(
      handle.client,
      userId,
      new Uint8Array(input),
      1,
      storage,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const oldKey = await getPublicAccountAvatarKey(handle.client, slug);
    const oldBytes = await storage.getObject("media", oldKey!);

    const recorder = new RecordingStorage(storage, async () => {
      await handle.client.execute({
        sql: "UPDATE users SET profile_version = profile_version + 1 WHERE id = ?",
        args: [userId],
      });
    });
    const raced = await updateAccountAvatar(
      handle.client,
      userId,
      new Uint8Array(input),
      first.version,
      recorder,
    );
    expect(raced).toEqual({ ok: false, code: "version_conflict", status: 409 });
    expect(recorder.puts).toHaveLength(3);
    expect(recorder.deletes).toEqual(recorder.puts);
    expect(await storage.getObject("media", recorder.puts[0]!)).toBeNull();
    expect(await getPublicAccountAvatarKey(handle.client, slug)).toBe(oldKey);
    expect(await storage.getObject("media", oldKey!)).toEqual(oldBytes);
  });

  it("keeps the database untouched when storage fails", async () => {
    const failing: StorageProvider = {
      mode: "local",
      putObject: async () => {
        throw new Error("storage_unavailable");
      },
      getObject: (bucket, key) => storage.getObject(bucket, key),
      headObject: (bucket, key) => storage.headObject(bucket, key),
      deleteObject: (bucket, key) => storage.deleteObject(bucket, key),
      signGetUrl: (bucket, key) => storage.signGetUrl(bucket, key, 60),
      signPutUrl: (bucket, key, options) => storage.signPutUrl(bucket, key, options),
    };

    await expect(
      updateAccountAvatar(
        handle.client,
        userId,
        new Uint8Array(await imageBytes("png")),
        1,
        failing,
      ),
    ).rejects.toThrow("storage_unavailable");
    const row = await handle.client.execute({
      sql: "SELECT profile_avatar_key, profile_version FROM users WHERE id = ?",
      args: [userId],
    });
    expect(row.rows[0]?.["profile_avatar_key"]).toBeNull();
    expect(row.rows[0]?.["profile_version"]).toBe(1);
  });

  it("route upload requires a session, published profile and CAS", async () => {
    const bytes = await imageBytes("png");
    const noSession = await avatarPost(
      new Request("http://localhost/api/profile/avatar", {
        method: "POST",
        body: avatarForm(bytes, 1),
      }),
    );
    expect(noSession.status).toBe(401);

    const request = new Request("http://localhost/api/profile/avatar", {
      method: "POST",
      headers: new Headers({ cookie: `ps_session=${TOKEN}` }),
      body: avatarForm(bytes, 1),
    });
    const response = await avatarPost(request);
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body["ok"]).toBe(true);
    expect(body["version"]).toBe(2);

    const stale = await avatarPost(
      new Request("http://localhost/api/profile/avatar", {
        method: "POST",
        headers: new Headers({ cookie: `ps_session=${TOKEN}` }),
        body: avatarForm(bytes, 1),
      }),
    );
    expect(stale.status).toBe(409);

    const invalid = await avatarPost(
      new Request("http://localhost/api/profile/avatar", {
        method: "POST",
        headers: new Headers({ cookie: `ps_session=${TOKEN}` }),
        body: avatarForm(Buffer.from("not an image"), 2),
      }),
    );
    expect(invalid.status).toBe(400);
  });

  it("a new account can upload and remove an avatar before editing text", async () => {
    const freshId = await seedUser(handle.client, { username: "not-published" });
    const freshToken = "fresh-token";
    await seedSession(handle.client, {
      userId: freshId,
      tokenHash: hashSessionToken(freshToken),
      createdAt: NOW,
    });
    const response = await avatarPost(
      new Request("http://localhost/api/profile/avatar", {
        method: "POST",
        headers: new Headers({ cookie: `ps_session=${freshToken}` }),
        body: avatarForm(await imageBytes("png"), 0),
      }),
    );
    expect(response.status).toBe(200);
    const current = await getOwnerAccountProfile(handle.client, freshId);
    expect(current.profile?.avatarUrl).toBeTruthy();
    const removed = await updateAccountAvatar(
      handle.client,
      freshId,
      null,
      current.version,
      storage,
    );
    expect(removed).toMatchObject({ ok: true, profile: { avatarUrl: null } });
    expect(await getPublicAccountAvatarKey(handle.client, current.profile!.slug)).toBeNull();
  });
});
