/**
 * P2 — identity HTTP routes + admin identity routes.
 *
 * Each case opens a fresh migrated `:memory:` database and points the route
 * handlers' `getDatabase()` at it. Routes use the wall clock, so seeded reset
 * codes and session expiries are anchored to `Date.now()`; `P2_NOW` remains the
 * deterministic creation stamp for audit columns.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibsqlClient } from "../packages/db/src/client";
import type { DatabaseHandle } from "../packages/db/src/client";
import { hashPassword } from "../apps/web/src/server/auth/password";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { hashResetCode, randomUrlSafeToken } from "../apps/web/src/server/auth/tokens";
import { listInviteCodes } from "../apps/web/src/server/auth/admin";
import { getDatabase } from "../apps/web/src/server/db";
import { POST as registerRoute } from "../apps/web/src/app/api/auth/register/route";
import { POST as loginRoute } from "../apps/web/src/app/api/auth/login/route";
import { POST as logoutRoute } from "../apps/web/src/app/api/auth/logout/route";
import { POST as resetPasswordRoute } from "../apps/web/src/app/api/auth/reset-password/route";
import { POST as changePasswordRoute } from "../apps/web/src/app/api/auth/change-password/route";
import { POST as adminInvitesRoute } from "../apps/web/src/app/api/admin/invites/route";
import { POST as adminUserStatusRoute } from "../apps/web/src/app/api/admin/users/[id]/status/route";
import {
  countRows,
  createP2Database,
  jsonRequest,
  P2_NOW,
  seedAuthor,
  seedInviteCode,
  seedSession,
  seedUser,
  seedWork,
  seedWorkAuthor,
  type SeedUserInput,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const BASE = "http://localhost";
const INVITE_CODE = "PS-AAAA-BBBB-CCCC";
const PASSWORD = "correct-horse-1";

interface LoggedInAccount {
  userId: string;
  token: string;
  cookie: string;
}

function url(path: string): string {
  return `${BASE}${path}`;
}

function futureIso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function cookieHeader(token: string): Record<string, string> {
  return { cookie: `ps_session=${token}` };
}

async function prepare(): Promise<DatabaseHandle> {
  const handle = await createP2Database();
  vi.mocked(getDatabase).mockResolvedValue(handle);
  return handle;
}

async function seedLoggedIn(
  client: LibsqlClient,
  input: SeedUserInput = {},
): Promise<LoggedInAccount> {
  const userId = await seedUser(client, input);
  const token = randomUrlSafeToken(32);
  await seedSession(client, {
    userId,
    tokenHash: hashSessionToken(token),
    expiresAt: futureIso(7 * 24 * 60 * 60 * 1000),
    createdAt: P2_NOW,
  });
  return { userId, token, cookie: cookieHeader(token)["cookie"] ?? "" };
}

async function seedOpenInvite(client: LibsqlClient, code: string = INVITE_CODE): Promise<string> {
  const adminId = await seedUser(client, { username: "seed-admin", role: "admin" });
  await seedInviteCode(client, { code, createdById: adminId, maxUses: 1 });
  return adminId;
}

function registerBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    inviteCode: INVITE_CODE,
    username: "newbie",
    password: PASSWORD,
    initialDisplayName: "新人",
    initialAuthorSlug: "newbie",
    ...overrides,
  };
}

function loginBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { username: "member", password: PASSWORD, ...overrides };
}

function statusRequestContext(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function setCookieLines(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  return headers.getSetCookie?.() ?? [];
}

function cookieNamed(response: Response, name: string): string | undefined {
  return setCookieLines(response).find((line) => line.startsWith(`${name}=`));
}

async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

beforeEach(() => {
  vi.mocked(getDatabase).mockReset();
});

describe("POST /api/auth/register", () => {
  it("creates the account and issues both session cookies", async () => {
    const { client } = await prepare();
    await seedOpenInvite(client);

    const response = await registerRoute(
      jsonRequest(url("/api/auth/register"), {
        ...registerBody(),
        nextPath: "https://evil.example/steal",
      }),
    );

    expect(response.status).toBe(201);
    expect(await jsonBody(response)).toEqual({
      ok: true,
      accountScope: expect.stringMatching(/^[a-f0-9]{16}$/),
    });
    expect(response.headers.get("location")).toBeNull();

    const sessionCookie = cookieNamed(response, "ps_session");
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).toContain("SameSite=lax");
    const presenceCookie = cookieNamed(response, "ps_logged_in");
    expect(presenceCookie).toContain("ps_logged_in=1");
    expect(presenceCookie).not.toContain("HttpOnly");

    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")).toBe("Cookie");

    expect(await countRows(client, "users", "username = ?", ["newbie"])).toBe(1);
    expect(await countRows(client, "sessions")).toBe(1);
    expect(await countRows(client, "authors", "slug = ?", ["newbie"])).toBe(1);
  });

  it("rejects an unknown invite without issuing cookies", async () => {
    const { client } = await prepare();
    await seedOpenInvite(client);

    const response = await registerRoute(
      jsonRequest(url("/api/auth/register"), registerBody({ inviteCode: "PS-ZZZZ-ZZZZ-ZZZZ" })),
    );

    expect(response.status).toBe(400);
    expect(await jsonBody(response)).toEqual({ error: "invite_invalid" });
    expect(setCookieLines(response)).toEqual([]);
    expect(await countRows(client, "users")).toBe(1);
  });

  it("rejects an expired invite", async () => {
    const { client } = await prepare();
    const adminId = await seedUser(client, { username: "seed-admin", role: "admin" });
    await seedInviteCode(client, {
      code: INVITE_CODE,
      createdById: adminId,
      expiresAt: futureIso(-60_000),
    });

    const response = await registerRoute(jsonRequest(url("/api/auth/register"), registerBody()));

    expect(response.status).toBe(400);
    expect(await jsonBody(response)).toEqual({ error: "invite_invalid" });
    expect(await countRows(client, "users")).toBe(1);
  });

  it("rejects a duplicate username with 409", async () => {
    const { client } = await prepare();
    await seedOpenInvite(client);
    await seedUser(client, { username: "taken" });

    const response = await registerRoute(
      jsonRequest(url("/api/auth/register"), registerBody({ username: "taken" })),
    );

    expect(response.status).toBe(409);
    expect(await jsonBody(response)).toEqual({ error: "username_taken" });
    expect(setCookieLines(response)).toEqual([]);
  });

  it("lets exactly one of two concurrent redemptions of a single-use invite win", async () => {
    const { client } = await prepare();
    await seedOpenInvite(client);

    const [first, second] = await Promise.all([
      registerRoute(jsonRequest(url("/api/auth/register"), registerBody())),
      registerRoute(jsonRequest(url("/api/auth/register"), registerBody())),
    ]);

    expect([first.status, second.status].filter((status) => status === 201)).toHaveLength(1);
    expect([first.status, second.status].filter((status) => status === 400)).toHaveLength(1);
    expect(await countRows(client, "users", "username = ?", ["newbie"])).toBe(1);
    expect(await countRows(client, "sessions")).toBe(1);
    expect(await countRows(client, "invite_codes", "used_count = 1")).toBe(1);
  });

  it("rejects malformed JSON with 400 invalid_json", async () => {
    await prepare();

    const response = await registerRoute(
      new Request(url("/api/auth/register"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
    );

    expect(response.status).toBe(400);
    expect(await jsonBody(response)).toEqual({ error: "invalid_json" });
  });
});

describe("POST /api/auth/login", () => {
  it("sets both cookies and persists a session on valid credentials", async () => {
    const { client } = await prepare();
    const userId = await seedUser(client, {
      username: "member",
      passwordHash: await hashPassword(PASSWORD),
    });

    const response = await loginRoute(jsonRequest(url("/api/auth/login"), loginBody()));

    expect(response.status).toBe(200);
    expect(await jsonBody(response)).toEqual({
      ok: true,
      accountScope: expect.stringMatching(/^[a-f0-9]{16}$/),
    });
    expect(cookieNamed(response, "ps_session")).toContain("HttpOnly");
    expect(cookieNamed(response, "ps_logged_in")).toContain("ps_logged_in=1");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await countRows(client, "sessions", "user_id = ?", [userId])).toBe(1);
  });

  it("returns 401 without cookies for a wrong password", async () => {
    const { client } = await prepare();
    await seedUser(client, { username: "member", passwordHash: await hashPassword(PASSWORD) });

    const response = await loginRoute(
      jsonRequest(url("/api/auth/login"), loginBody({ password: "wrong-password-1" })),
    );

    expect(response.status).toBe(401);
    expect(await jsonBody(response)).toEqual({ error: "invalid_credentials" });
    expect(setCookieLines(response)).toEqual([]);
    expect(await countRows(client, "sessions")).toBe(0);
  });

  it("locks the sixth failed attempt with 429 and Retry-After", async () => {
    const { client } = await prepare();
    await seedUser(client, { username: "member", passwordHash: await hashPassword(PASSWORD) });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failed = await loginRoute(
        jsonRequest(url("/api/auth/login"), loginBody({ password: "wrong-password-1" })),
      );
      expect(failed.status).toBe(401);
    }

    const limited = await loginRoute(
      jsonRequest(url("/api/auth/login"), loginBody({ password: "wrong-password-1" })),
    );
    expect(limited.status).toBe(429);
    expect(await jsonBody(limited)).toEqual({ error: "rate_limited" });
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(Number.isFinite(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(setCookieLines(limited)).toEqual([]);
    expect(await countRows(client, "sessions")).toBe(0);
  });

  it("rejects a suspended account with 403", async () => {
    const { client } = await prepare();
    await seedUser(client, {
      username: "member",
      passwordHash: await hashPassword(PASSWORD),
      status: "suspended",
      isActive: 0,
    });

    const response = await loginRoute(jsonRequest(url("/api/auth/login"), loginBody()));

    expect(response.status).toBe(403);
    expect(await jsonBody(response)).toEqual({ error: "account_inactive" });
    expect(setCookieLines(response)).toEqual([]);
  });

  it("rejects malformed JSON with 400 invalid_json", async () => {
    await prepare();

    const response = await loginRoute(
      new Request(url("/api/auth/login"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "not-json",
      }),
    );

    expect(response.status).toBe(400);
    expect(await jsonBody(response)).toEqual({ error: "invalid_json" });
  });
});

describe("POST /api/auth/logout", () => {
  it("revokes the session and clears both cookies with 204", async () => {
    const { client } = await prepare();
    const account = await seedLoggedIn(client, { username: "member" });

    const response = await logoutRoute(
      new Request(url("/api/auth/logout"), {
        method: "POST",
        headers: cookieHeader(account.token),
      }),
    );

    expect(response.status).toBe(204);
    expect(cookieNamed(response, "ps_session")).toContain("Max-Age=0");
    expect(cookieNamed(response, "ps_logged_in")).toContain("Max-Age=0");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await countRows(client, "sessions", "user_id = ?", [account.userId])).toBe(0);
  });

  it("is idempotent without a session and still clears both cookies", async () => {
    await prepare();

    const response = await logoutRoute(new Request(url("/api/auth/logout"), { method: "POST" }));

    expect(response.status).toBe(204);
    expect(cookieNamed(response, "ps_session")).toContain("Max-Age=0");
    expect(cookieNamed(response, "ps_logged_in")).toContain("Max-Age=0");
  });
});

describe("POST /api/auth/reset-password", () => {
  it("redeems a fresh code, revokes all sessions and clears cookies", async () => {
    const { client } = await prepare();
    const account = await seedLoggedIn(client, {
      username: "lost",
      passwordHash: await hashPassword("old-password-1"),
      resetTokenHash: hashResetCode("ABCD2345EFGH"),
      resetExpiresAt: futureIso(10 * 60 * 1000),
    });

    const response = await resetPasswordRoute(
      jsonRequest(url("/api/auth/reset-password"), {
        username: "lost",
        resetToken: "ABCD2345EFGH",
        newPassword: "new-password-2",
      }),
    );

    expect(response.status).toBe(200);
    expect(await jsonBody(response)).toEqual({ ok: true });
    expect(cookieNamed(response, "ps_session")).toContain("Max-Age=0");
    expect(cookieNamed(response, "ps_logged_in")).toContain("Max-Age=0");
    expect(await countRows(client, "sessions", "user_id = ?", [account.userId])).toBe(0);

    const row = await client.execute({
      sql: "SELECT reset_token_hash, reset_expires_at FROM users WHERE id = ? LIMIT 1",
      args: [account.userId],
    });
    expect(row.rows[0]?.["reset_token_hash"]).toBeNull();
    expect(row.rows[0]?.["reset_expires_at"]).toBeNull();

    const loginResponse = await loginRoute(
      jsonRequest(url("/api/auth/login"), { username: "lost", password: "new-password-2" }),
    );
    expect(loginResponse.status).toBe(200);
  });

  it("rejects an expired code and keeps existing sessions alive", async () => {
    const { client } = await prepare();
    const account = await seedLoggedIn(client, {
      username: "lost",
      passwordHash: await hashPassword("old-password-1"),
      resetTokenHash: hashResetCode("ABCD2345EFGH"),
      resetExpiresAt: futureIso(-60_000),
    });

    const response = await resetPasswordRoute(
      jsonRequest(url("/api/auth/reset-password"), {
        username: "lost",
        resetToken: "ABCD2345EFGH",
        newPassword: "new-password-2",
      }),
    );

    expect(response.status).toBe(400);
    expect(await jsonBody(response)).toEqual({ error: "reset_token_invalid" });
    expect(setCookieLines(response)).toEqual([]);
    expect(await countRows(client, "sessions", "user_id = ?", [account.userId])).toBe(1);
  });
});

describe("POST /api/auth/change-password", () => {
  it("returns 401 for an anonymous request", async () => {
    await prepare();

    const response = await changePasswordRoute(
      jsonRequest(url("/api/auth/change-password"), {
        currentPassword: "old-password-1",
        newPassword: "new-password-2",
      }),
    );

    expect(response.status).toBe(401);
    expect(await jsonBody(response)).toEqual({ error: "unauthorized" });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")).toBe("Cookie");
  });

  it("returns 401 without touching the session when the current password is wrong", async () => {
    const { client } = await prepare();
    const account = await seedLoggedIn(client, {
      username: "member",
      passwordHash: await hashPassword("old-password-1"),
    });

    const response = await changePasswordRoute(
      jsonRequest(
        url("/api/auth/change-password"),
        { currentPassword: "wrong-password-1", newPassword: "new-password-2" },
        { headers: cookieHeader(account.token) },
      ),
    );

    expect(response.status).toBe(401);
    expect(await jsonBody(response)).toEqual({ error: "invalid_credentials" });
    expect(setCookieLines(response)).toEqual([]);
    expect(await countRows(client, "sessions", "user_id = ?", [account.userId])).toBe(1);
  });

  it("revokes other sessions, rotates the current session token and issues its cookie", async () => {
    const { client } = await prepare();
    const account = await seedLoggedIn(client, {
      username: "member",
      passwordHash: await hashPassword("old-password-1"),
    });
    const otherToken = randomUrlSafeToken(32);
    await seedSession(client, {
      userId: account.userId,
      tokenHash: hashSessionToken(otherToken),
      expiresAt: futureIso(7 * 24 * 60 * 60 * 1000),
      createdAt: P2_NOW,
    });

    const response = await changePasswordRoute(
      jsonRequest(
        url("/api/auth/change-password"),
        { currentPassword: "old-password-1", newPassword: "new-password-2" },
        { headers: cookieHeader(account.token) },
      ),
    );

    expect(response.status).toBe(200);
    expect(await jsonBody(response)).toEqual({ ok: true });
    const reissued = cookieNamed(response, "ps_session");
    expect(reissued).toBeDefined();
    expect(reissued).not.toContain(`ps_session=${account.token}`);
    expect(cookieNamed(response, "ps_logged_in")).toContain("ps_logged_in=1");

    expect(await countRows(client, "sessions", "user_id = ?", [account.userId])).toBe(1);
    expect(
      await countRows(client, "sessions", "token_hash = ?", [hashSessionToken(account.token)]),
    ).toBe(0);
    expect(
      await countRows(client, "sessions", "token_hash = ?", [hashSessionToken(otherToken)]),
    ).toBe(0);
    const rotatedToken = reissued?.slice("ps_session=".length).split(";")[0] ?? "";
    expect(rotatedToken.length).toBeGreaterThan(20);
    expect(
      await countRows(client, "sessions", "token_hash = ?", [hashSessionToken(rotatedToken)]),
    ).toBe(1);
  });

  it("rejects malformed JSON for an authenticated caller", async () => {
    const { client } = await prepare();
    const account = await seedLoggedIn(client, { username: "member" });

    const response = await changePasswordRoute(
      new Request(url("/api/auth/change-password"), {
        method: "POST",
        headers: { "content-type": "application/json", ...cookieHeader(account.token) },
        body: "{",
      }),
    );

    expect(response.status).toBe(400);
    expect(await jsonBody(response)).toEqual({ error: "invalid_json" });
  });
});

describe("POST /api/admin/invites", () => {
  it("returns 401 for an anonymous caller", async () => {
    await prepare();

    const response = await adminInvitesRoute(
      jsonRequest(url("/api/admin/invites"), {
        batchLabel: "winter-2026",
        maxUses: 3,
        expiresAt: null,
      }),
    );

    expect(response.status).toBe(401);
    expect(await jsonBody(response)).toEqual({ error: "unauthorized" });
  });

  it("returns 403 for a non-admin member", async () => {
    const { client } = await prepare();
    const account = await seedLoggedIn(client, { username: "member", role: "member" });

    const response = await adminInvitesRoute(
      jsonRequest(
        url("/api/admin/invites"),
        { batchLabel: "winter-2026", maxUses: 3, expiresAt: null },
        { headers: cookieHeader(account.token) },
      ),
    );

    expect(response.status).toBe(403);
    expect(await jsonBody(response)).toEqual({ error: "forbidden" });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("lets an admin issue a human-readable code", async () => {
    const { client } = await prepare();
    const admin = await seedLoggedIn(client, { username: "boss", role: "admin" });
    const expiresAt = futureIso(7 * 24 * 60 * 60 * 1000);

    const response = await adminInvitesRoute(
      jsonRequest(
        url("/api/admin/invites"),
        { batchLabel: "winter-2026", maxUses: 3, expiresAt },
        { headers: cookieHeader(admin.token) },
      ),
    );

    expect(response.status).toBe(201);
    const payload = await jsonBody(response);
    expect(String(payload["code"])).toMatch(/^PS(?:-[A-HJ-NP-Z2-9]{4}){3}$/);
    expect(payload["maxUses"]).toBe(3);
    expect(payload["expiresAt"]).toBe(expiresAt);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("vary")).toBe("Cookie");

    const stored = await client.execute({
      sql: `SELECT created_by_id, batch_label, max_uses, used_count, expires_at
              FROM invite_codes WHERE id = ? AND code = ? LIMIT 1`,
      args: [String(payload["id"]), String(payload["code"])],
    });
    const row = stored.rows[0];
    expect(row?.["created_by_id"]).toBe(admin.userId);
    expect(row?.["batch_label"]).toBe("winter-2026");
    expect(Number(row?.["max_uses"])).toBe(3);
    expect(Number(row?.["used_count"])).toBe(0);
    expect(row?.["expires_at"]).toBe(expiresAt);

    const listed = await listInviteCodes(client);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.code).toBe(String(payload["code"]));
  });

  it("rejects an invalid maxUses with 400 invalid_input", async () => {
    const { client } = await prepare();
    const admin = await seedLoggedIn(client, { username: "boss", role: "admin" });

    const response = await adminInvitesRoute(
      jsonRequest(
        url("/api/admin/invites"),
        { batchLabel: "winter-2026", maxUses: 0, expiresAt: null },
        { headers: cookieHeader(admin.token) },
      ),
    );

    expect(response.status).toBe(400);
    expect(await jsonBody(response)).toEqual({ error: "invalid_input" });
    expect(await countRows(client, "invite_codes")).toBe(0);
  });
});

describe("POST /api/admin/users/[id]/status", () => {
  it("returns 401 for an anonymous caller", async () => {
    await prepare();

    const response = await adminUserStatusRoute(
      jsonRequest(url("/api/admin/users/whatever/status"), { status: "suspended" }),
      statusRequestContext("whatever"),
    );

    expect(response.status).toBe(401);
    expect(await jsonBody(response)).toEqual({ error: "unauthorized" });
  });

  it("returns 403 for a non-admin member", async () => {
    const { client } = await prepare();
    const account = await seedLoggedIn(client, { username: "member", role: "member" });

    const response = await adminUserStatusRoute(
      jsonRequest(
        url(`/api/admin/users/${account.userId}/status`),
        { status: "suspended" },
        { headers: cookieHeader(account.token) },
      ),
      statusRequestContext(account.userId),
    );

    expect(response.status).toBe(403);
    expect(await jsonBody(response)).toEqual({ error: "forbidden" });
  });

  it("refuses to demote the last remaining active admin", async () => {
    const { client } = await prepare();
    const admin = await seedLoggedIn(client, { username: "boss", role: "admin" });

    const response = await adminUserStatusRoute(
      jsonRequest(
        url(`/api/admin/users/${admin.userId}/status`),
        { status: "active", role: "member" },
        { headers: cookieHeader(admin.token) },
      ),
      statusRequestContext(admin.userId),
    );

    expect(response.status).toBe(400);
    expect(await jsonBody(response)).toEqual({ error: "invalid_input" });
    expect(await countRows(client, "users", "id = ? AND role = 'admin'", [admin.userId])).toBe(1);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("rejects role updates for both superadmins", async () => {
    const { client } = await prepare();
    const boss = await seedLoggedIn(client, { username: "boss", role: "admin" });
    const second = await seedLoggedIn(client, { username: "second", role: "admin" });

    const demoted = await adminUserStatusRoute(
      jsonRequest(
        url(`/api/admin/users/${second.userId}/status`),
        { status: "active", role: "member" },
        { headers: cookieHeader(boss.token) },
      ),
      statusRequestContext(second.userId),
    );
    expect(demoted.status).toBe(400);
    expect(await countRows(client, "users", "id = ? AND role = 'admin'", [second.userId])).toBe(1);

    const survivor = await adminUserStatusRoute(
      jsonRequest(
        url(`/api/admin/users/${boss.userId}/status`),
        { status: "active", role: "member" },
        { headers: cookieHeader(boss.token) },
      ),
      statusRequestContext(boss.userId),
    );
    expect(survivor.status).toBe(400);
    expect(await jsonBody(survivor)).toEqual({ error: "invalid_input" });
  });

  it("refuses to let an admin suspend themselves", async () => {
    const { client } = await prepare();
    const admin = await seedLoggedIn(client, { username: "boss", role: "admin" });

    const response = await adminUserStatusRoute(
      jsonRequest(
        url(`/api/admin/users/${admin.userId}/status`),
        { status: "suspended" },
        { headers: cookieHeader(admin.token) },
      ),
      statusRequestContext(admin.userId),
    );

    expect(response.status).toBe(400);
    expect(await jsonBody(response)).toEqual({ error: "cannot_modify_self" });
    expect(await countRows(client, "users", "id = ? AND status = 'active'", [admin.userId])).toBe(
      1,
    );
  });

  it("suspends another user in one transaction and returns the summary", async () => {
    const { client } = await prepare();
    const admin = await seedLoggedIn(client, { username: "boss", role: "admin" });
    const target = await seedLoggedIn(client, {
      username: "target",
      resetTokenHash: "reset-hash",
      resetExpiresAt: futureIso(10 * 60 * 1000),
      inboxRssTokenHash: "account-rss-hash",
    });
    const authorId = await seedAuthor(client, {
      claimedByUserId: target.userId,
      inboxRssTokenHash: "author-rss-hash",
    });

    const response = await adminUserStatusRoute(
      jsonRequest(
        url(`/api/admin/users/${target.userId}/status`),
        { status: "suspended" },
        { headers: cookieHeader(admin.token) },
      ),
      statusRequestContext(target.userId),
    );

    expect(response.status).toBe(200);
    const payload = await jsonBody(response);
    expect(payload["status"]).toBe("suspended");
    expect(payload["revokedSessions"]).toBe(1);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")).toBe("Cookie");

    const row = await client.execute({
      sql: `SELECT status, is_active, reset_token_hash, reset_expires_at, inbox_rss_token_hash
              FROM users WHERE id = ? LIMIT 1`,
      args: [target.userId],
    });
    expect(row.rows[0]?.["status"]).toBe("suspended");
    expect(Number(row.rows[0]?.["is_active"])).toBe(0);
    expect(row.rows[0]?.["reset_token_hash"]).toBeNull();
    expect(row.rows[0]?.["reset_expires_at"]).toBeNull();
    expect(row.rows[0]?.["inbox_rss_token_hash"]).toBeNull();

    const author = await client.execute({
      sql: "SELECT inbox_rss_token_hash FROM authors WHERE id = ? LIMIT 1",
      args: [authorId],
    });
    expect(author.rows[0]?.["inbox_rss_token_hash"]).toBeNull();
    expect(await countRows(client, "sessions", "user_id = ?", [target.userId])).toBe(0);
    expect(await countRows(client, "sessions", "user_id = ?", [admin.userId])).toBe(1);
  });

  it("deactivates a user, anonymises their author and demotes published works", async () => {
    const { client } = await prepare();
    const admin = await seedLoggedIn(client, { username: "boss", role: "admin" });
    const target = await seedLoggedIn(client, {
      username: "leaver",
      resetTokenHash: "reset-hash",
      resetExpiresAt: futureIso(10 * 60 * 1000),
      inboxRssTokenHash: "account-rss-hash",
    });
    const authorId = await seedAuthor(client, {
      claimedByUserId: target.userId,
      bioMarkdown: "旧简介",
      askboxEnabled: 1,
    });
    const workId = await seedWork(client, { visibility: "published" });
    await seedWorkAuthor(client, { workId, authorId });

    const response = await adminUserStatusRoute(
      jsonRequest(
        url(`/api/admin/users/${target.userId}/status`),
        { status: "deactivated" },
        { headers: cookieHeader(admin.token) },
      ),
      statusRequestContext(target.userId),
    );

    expect(response.status).toBe(200);
    const payload = await jsonBody(response);
    expect(payload["status"]).toBe("deactivated");
    expect(payload["anonymizedAuthors"]).toBe(1);
    expect(payload["demotedWorks"]).toBe(1);

    const author = await client.execute({
      sql: `SELECT claimed_by_user_id, bio_markdown, askbox_enabled, inbox_rss_token_hash
              FROM authors WHERE id = ? LIMIT 1`,
      args: [authorId],
    });
    expect(author.rows[0]?.["claimed_by_user_id"]).toBeNull();
    expect(author.rows[0]?.["bio_markdown"]).toBe("");
    expect(Number(author.rows[0]?.["askbox_enabled"])).toBe(0);
    expect(author.rows[0]?.["inbox_rss_token_hash"]).toBeNull();

    const work = await client.execute({
      sql: "SELECT visibility, needs_search_reindex FROM works WHERE id = ? LIMIT 1",
      args: [workId],
    });
    expect(work.rows[0]?.["visibility"]).toBe("members_only");
    expect(Number(work.rows[0]?.["needs_search_reindex"])).toBe(1);

    expect(await countRows(client, "sessions", "user_id = ?", [target.userId])).toBe(0);
    expect(await countRows(client, "sessions", "user_id = ?", [admin.userId])).toBe(1);
  });

  it("returns 404 for an unknown target user", async () => {
    const { client } = await prepare();
    const admin = await seedLoggedIn(client, { username: "boss", role: "admin" });
    const missingId = randomUUID();

    const response = await adminUserStatusRoute(
      jsonRequest(
        url(`/api/admin/users/${missingId}/status`),
        { status: "suspended" },
        { headers: cookieHeader(admin.token) },
      ),
      statusRequestContext(missingId),
    );

    expect(response.status).toBe(404);
    expect(await jsonBody(response)).toEqual({ error: "not_found" });
  });

  it("ignores a body userId that disagrees with the route id", async () => {
    const { client } = await prepare();
    const admin = await seedLoggedIn(client, { username: "boss", role: "admin" });
    const target = await seedLoggedIn(client, { username: "target" });
    const decoy = await seedUser(client, { username: "decoy" });

    const response = await adminUserStatusRoute(
      jsonRequest(
        url(`/api/admin/users/${target.userId}/status`),
        { userId: decoy, status: "suspended" },
        { headers: cookieHeader(admin.token) },
      ),
      statusRequestContext(target.userId),
    );

    expect(response.status).toBe(200);
    expect(
      await countRows(client, "users", "id = ? AND status = 'suspended'", [target.userId]),
    ).toBe(1);
    expect(await countRows(client, "users", "id = ? AND status = 'active'", [decoy])).toBe(1);
  });
});
