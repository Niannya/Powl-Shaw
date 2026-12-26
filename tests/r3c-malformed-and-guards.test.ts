/**
 * r3c — auth-lane hardening regressions (t19 M8 / M10 / M14).
 *
 * M10: malformed percent-encoding and malformed session cookies must answer
 *      4xx, never throw `URIError` out of a handler.
 * M14: platform forwarding headers are only trusted on Vercel (or an explicit
 *      self-hosted opt-in); otherwise every request shares one honest bucket.
 * M8:  the last active admin can never be demoted or deactivated.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate, type DatabaseHandle } from "../packages/db/src/index.js";
import { createMemoryDatabase } from "../packages/db/src/index.js";
import { readCookie, readSessionToken } from "../apps/web/src/server/auth/session";
import {
  tryDecodePathSegments,
  tryDecodeURIComponent,
} from "../apps/web/src/server/http/percent-decode";
import {
  UNTRUSTED_CLIENT_IP,
  UNTRUSTED_IP_HASH,
  clientIpFromHeaders,
  hashIp,
  isCloudflareProxyIp,
  isPlatformClientIpTrusted,
} from "../apps/web/src/server/auth/tokens";
import {
  AUTH_UNTRUSTED_IP_POLICY,
  checkAuthRateLimit,
  recordAuthFailure,
} from "../apps/web/src/server/auth/rate-limit";
import { updateUserStatus } from "../apps/web/src/server/auth/identity";
import { GET as mediaWorkRoute } from "../apps/web/src/app/api/media/works/[workRef]/[file]/route";
import { GET as drawerMediaRoute } from "../apps/web/src/app/api/private/media/drawer/[userId]/[file]/route";

const NOW = new Date("2026-01-01T00:00:00.000Z");

describe("M10 — malformed percent-encoding never escapes as a 500", () => {
  it("returns null for a lone % instead of throwing", () => {
    expect(tryDecodeURIComponent("%")).toBeNull();
    expect(tryDecodeURIComponent("%E0%A4%A")).toBeNull();
    expect(tryDecodeURIComponent("fine.png")).toBe("fine.png");
    expect(tryDecodeURIComponent("%E4%B8%AD.png")).toBe("中.png");
    expect(tryDecodePathSegments(["cas", "%", "x.png"])).toBeNull();
    expect(tryDecodePathSegments(["cas", "a.png"])).toEqual(["cas", "a.png"]);
  });

  it("treats a malformed ps_session cookie as absent", () => {
    expect(readCookie("ps_session=%", "ps_session")).toBeNull();
    expect(readCookie("ps_session=%E0%A4%A", "ps_session")).toBeNull();
    expect(readCookie("ps_session=%41", "ps_session")).toBe("A");
    expect(
      readSessionToken(
        new Request("https://powlshaw.test/", { headers: { cookie: "ps_session=%" } }),
      ),
    ).toBeNull();
  });

  it("serves 404 (not 500) for a malformed work media reference", async () => {
    const response = await mediaWorkRoute(
      new Request("https://powlshaw.test/api/media/works/%25/x.png") as unknown as Parameters<
        typeof mediaWorkRoute
      >[0],
      { params: Promise.resolve({ workRef: "%", file: "x.png" }) },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("serves 404 (not 500) for a malformed drawer media reference", async () => {
    const response = await drawerMediaRoute(
      new Request(
        "https://powlshaw.test/api/private/media/drawer/%25/x.png",
      ) as unknown as Parameters<typeof drawerMediaRoute>[0],
      { params: Promise.resolve({ userId: "%", file: "x.png" }) },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });
});

describe("M14 — platform IP headers are trusted only on the platform", () => {
  const realVercel = process.env.VERCEL;
  const realOptIn = process.env.PS_TRUST_PROXY_IP;

  afterEach(() => {
    vi.unstubAllEnvs();
    if (realVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = realVercel;
    if (realOptIn === undefined) delete process.env.PS_TRUST_PROXY_IP;
    else process.env.PS_TRUST_PROXY_IP = realOptIn;
  });

  it("collapses rotated spoofed headers into one untrusted bucket off-platform", () => {
    delete process.env.VERCEL;
    delete process.env.PS_TRUST_PROXY_IP;
    expect(isPlatformClientIpTrusted()).toBe(false);
    for (const spoof of ["203.0.113.1", "203.0.113.2", "198.51.100.9", "not-an-ip"]) {
      expect(clientIpFromHeaders(new Headers({ "x-real-ip": spoof }))).toBe(UNTRUSTED_CLIENT_IP);
      expect(clientIpFromHeaders(new Headers({ "x-vercel-forwarded-for": spoof }))).toBe(
        UNTRUSTED_CLIENT_IP,
      );
    }
  });

  it("keeps the platform parse when VERCEL=1", () => {
    vi.stubEnv("VERCEL", "1");
    expect(isPlatformClientIpTrusted()).toBe(true);
    expect(
      clientIpFromHeaders(
        new Headers({
          "x-vercel-forwarded-for": "203.0.113.7, 70.41.3.18",
          "x-real-ip": "10.0.0.1",
        }),
      ),
    ).toBe("203.0.113.7");
    expect(clientIpFromHeaders(new Headers({ "x-real-ip": "2001:DB8::1" }))).toBe("2001:db8::1");
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": "203.0.113.55" }))).toBe("unknown");
  });

  it("unwraps cf-connecting-ip only when the platform peer IP belongs to Cloudflare", () => {
    vi.stubEnv("VERCEL", "1");
    expect(isCloudflareProxyIp("172.70.114.23")).toBe(true);
    expect(isCloudflareProxyIp("104.24.12.8")).toBe(true);
    expect(isCloudflareProxyIp("2606:4700:4700::1111")).toBe(true);
    expect(isCloudflareProxyIp("::ffff:172.70.114.23")).toBe(true);
    expect(isCloudflareProxyIp("203.0.113.7")).toBe(false);
    expect(isCloudflareProxyIp("2001:db8::1")).toBe(false);

    // Legitimate Cloudflare proxy hop (IPv4 & IPv6): unwrap real visitor IP.
    expect(
      clientIpFromHeaders(
        new Headers({
          "x-vercel-forwarded-for": "172.70.114.23",
          "cf-connecting-ip": "198.51.100.42",
        }),
      ),
    ).toBe("198.51.100.42");
    expect(
      clientIpFromHeaders(
        new Headers({
          "x-vercel-forwarded-for": "2606:4700:3030::6815:1001",
          "cf-connecting-ip": "2001:DB8::99",
        }),
      ),
    ).toBe("2001:db8::99");

    // Malformed cf-connecting-ip falls back safely to the attested peer IP.
    expect(
      clientIpFromHeaders(
        new Headers({
          "x-vercel-forwarded-for": "172.70.114.23",
          "cf-connecting-ip": "not-an-ip",
        }),
      ),
    ).toBe("172.70.114.23");

    // Direct-to-Vercel attacker spoofing cf-connecting-ip is ignored.
    expect(
      clientIpFromHeaders(
        new Headers({
          "x-vercel-forwarded-for": "203.0.113.7",
          "cf-connecting-ip": "198.51.100.99",
        }),
      ),
    ).toBe("203.0.113.7");

    // Off-platform: even a forged Cloudflare peer IP + cf-connecting-ip stays untrusted.
    vi.unstubAllEnvs();
    delete process.env.VERCEL;
    delete process.env.PS_TRUST_PROXY_IP;
    expect(
      clientIpFromHeaders(
        new Headers({
          "x-vercel-forwarded-for": "172.70.114.23",
          "cf-connecting-ip": "198.51.100.42",
        }),
      ),
    ).toBe(UNTRUSTED_CLIENT_IP);
  });

  it("keeps the wider untrusted backstop while the per-account layer still pins", async () => {
    const shared = await createMemoryDatabase();
    await migrate(shared.client);
    // Distinct usernames keep the 5-per-account layer out of the shared bucket.
    for (let attempt = 0; attempt < AUTH_UNTRUSTED_IP_POLICY.limit - 1; attempt += 1) {
      await recordAuthFailure(shared.client, {
        username: `spray-${attempt}`,
        ipHash: UNTRUSTED_IP_HASH,
        now: NOW,
      });
    }
    const probe = { username: "probe", ipHash: UNTRUSTED_IP_HASH, now: NOW };
    expect((await checkAuthRateLimit(shared.client, probe)).allowed).toBe(true);
    await recordAuthFailure(shared.client, {
      username: "spray-final",
      ipHash: UNTRUSTED_IP_HASH,
      now: NOW,
    });
    expect((await checkAuthRateLimit(shared.client, probe)).allowed).toBe(false);

    // A single account is still pinned at 5 failures even though the shared
    // bucket is wider.
    const perAccount = await createMemoryDatabase();
    await migrate(perAccount.client);
    const account = { username: "victim", ipHash: UNTRUSTED_IP_HASH, now: NOW };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const checked = await checkAuthRateLimit(perAccount.client, account);
      if (!checked.allowed) break;
      await recordAuthFailure(perAccount.client, account);
    }
    expect((await checkAuthRateLimit(perAccount.client, account)).allowed).toBe(false);
  });

  it("keeps the strict 20-failure IP layer for trusted platforms", async () => {
    const handle: DatabaseHandle = await createMemoryDatabase();
    await migrate(handle.client);
    const trusted = { username: "target", ipHash: hashIp("203.0.113.7"), now: NOW };
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await recordAuthFailure(handle.client, trusted);
    }
    expect((await checkAuthRateLimit(handle.client, trusted)).allowed).toBe(false);
  });
});

describe("M8 — the last active admin cannot be removed", () => {
  let handle: DatabaseHandle;

  beforeEach(async () => {
    handle = await createMemoryDatabase();
    await migrate(handle.client);
  });

  async function seedUser(
    id: string,
    username: string,
    role: "member" | "curator" | "admin",
  ): Promise<void> {
    await handle.client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, status, is_active, created_at)
            VALUES (?, ?, 'x', ?, 'active', 1, ?)`,
      args: [id, username, role, NOW.toISOString()],
    });
  }

  it("refuses a sole admin demoting themselves by role", async () => {
    await seedUser("admin-1", "boss", "admin");
    const result = await updateUserStatus(handle.client, {
      targetUserId: "admin-1",
      status: "active",
      role: "member",
      actorId: "admin-1",
      now: NOW,
    });
    expect(result).toMatchObject({ ok: false, code: "last_admin_protected", status: 409 });
    const row = await handle.client.execute({
      sql: "SELECT role FROM users WHERE id = 'admin-1'",
    });
    expect(row.rows[0]?.["role"]).toBe("admin");
  });

  it("refuses suspending the sole active admin", async () => {
    await seedUser("admin-1", "boss", "admin");
    const result = await updateUserStatus(handle.client, {
      targetUserId: "admin-1",
      status: "suspended",
      actorId: "admin-1",
      now: NOW,
    });
    expect(result).toMatchObject({ ok: false, code: "last_admin_protected", status: 409 });
  });

  it("protects every superadmin even when another active admin remains", async () => {
    await seedUser("admin-1", "boss", "admin");
    await seedUser("admin-2", "second", "admin");
    const first = await updateUserStatus(handle.client, {
      targetUserId: "admin-2",
      status: "suspended",
      actorId: "admin-1",
      now: NOW,
    });
    expect(first).toMatchObject({ ok: false, code: "last_admin_protected", status: 409 });
    const second = await updateUserStatus(handle.client, {
      targetUserId: "admin-1",
      status: "active",
      role: "member",
      actorId: "admin-1",
      now: NOW,
    });
    expect(second).toMatchObject({ ok: false, code: "last_admin_protected", status: 409 });
  });

  it("still allows demoting when the target is not an admin", async () => {
    await seedUser("admin-1", "boss", "admin");
    await seedUser("member-1", "member", "member");
    const result = await updateUserStatus(handle.client, {
      targetUserId: "member-1",
      status: "suspended",
      actorId: "admin-1",
      now: NOW,
    });
    expect(result.ok).toBe(true);
  });
});
