/**
 * P2 — identity foundation, domain-level.
 *
 * These cases drive the pure server modules (no route handlers, no mocked
 * database): password hashing, token helpers, the two-layer auth limiter, the
 * session store and the identity lifecycle. Each case opens a fresh migrated
 * `:memory:` libSQL database; wall-clock-sensitive session cookies are anchored
 * to `Date.now()`, every other time-sensitive call passes an explicit `now`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseHandle } from "../packages/db/src/client";
import {
  PASSWORD_HASH_ALGORITHM,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  SCRYPT_PARAMS,
  hashPassword,
  isAcceptablePassword,
  passwordHashNeedsRehash,
  verifyPassword,
} from "../apps/web/src/server/auth/password";
import {
  RESET_CODE_ALPHABET,
  RESET_CODE_LENGTH,
  RESET_CODE_TTL_MS,
  UNTRUSTED_CLIENT_IP,
  clientIpFromHeaders,
  constantTimeStringEqual,
  generateResetCode,
  hashIp,
  hashResetCode,
  isWellFormedResetCode,
  normalizeResetCode,
  randomUrlSafeToken,
  sha256Hex,
} from "../apps/web/src/server/auth/tokens";
import {
  AUTH_IP_POLICY,
  AUTH_LOCK_MS,
  AUTH_USER_IP_POLICY,
  AUTH_WINDOW_MS,
  authScopeKeys,
  checkAuthRateLimit,
  clearAuthFailures,
  enforceActionRateLimit,
  enforceNamedAction,
  policyForAction,
  recordAuthFailure,
} from "../apps/web/src/server/auth/rate-limit";
import {
  SESSION_RENEW_AFTER_MS,
  SESSION_TTL_MS,
  applySessionCookies,
  authenticateRequest,
  clearSessionCookies,
  createSession,
  persistSession,
  prepareSession,
  revokeAllUserSessions,
  revokeSessionByToken,
  sessionCookieSpecs,
  touchSession,
} from "../apps/web/src/server/auth/session-store";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import {
  changePassword,
  issuePasswordResetCode,
  login,
  logout,
  registerWithInvite,
  resetPassword,
  updateUserStatus,
} from "../apps/web/src/server/auth/identity";
import type { IdentityFailure, IdentityResult } from "../apps/web/src/server/auth/identity";
import {
  P2_NOW,
  countRows,
  createP2Database,
  isoAt,
  seedAuthor,
  seedChapter,
  seedClaim,
  seedInviteCode,
  seedSession,
  seedUser,
  seedWork,
  seedWorkAuthor,
  type SeedUserInput,
} from "./helpers/p2-db";

const NOW = new Date(P2_NOW);
const NOW_ISO = P2_NOW;
const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const PASSWORD = "correct-horse-8";
const RESET_PASSWORD = "brand-new-pass-9";
const OTHER_PASSWORD = "another-new-pass-7";

function at(offsetMs: number): Date {
  return new Date(NOW.getTime() + offsetMs);
}

let db: DatabaseHandle;
let knownHash: string;

beforeAll(async () => {
  knownHash = await hashPassword(PASSWORD);
});

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(async () => {
  await db.client.close();
});

function requireOk<T extends object>(result: IdentityResult<T>): { ok: true } & T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`expected ok, received ${result.code}`);
  return result;
}

function requireFailure(result: IdentityResult<unknown>): IdentityFailure {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected a failure result");
  return result;
}

async function seedAccount(input: Partial<SeedUserInput> = {}): Promise<string> {
  return seedUser(db.client, { passwordHash: knownHash, ...input });
}

async function seedAdminAccount(): Promise<string> {
  return seedAccount({ username: "seed-admin", role: "admin" });
}

function registrationInput(
  inviteCode: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    inviteCode,
    username: "newbie",
    password: PASSWORD,
    initialDisplayName: "新人",
    initialAuthorSlug: "newbie",
    ...overrides,
  };
}

type CookieResponse = Parameters<typeof applySessionCookies>[0];

interface RecordedCookie {
  name: string;
  value: string;
  options: Record<string, unknown>;
}

function recordingResponse(): { response: CookieResponse; cookies: RecordedCookie[] } {
  const cookies: RecordedCookie[] = [];
  const response = {
    cookies: {
      set(name: string, value: string, options: Record<string, unknown>): void {
        cookies.push({ name, value, options });
      },
    },
  } as unknown as CookieResponse;
  return { response, cookies };
}

function cookieRequest(token: string): Request {
  return new Request("http://localhost/api/me", {
    headers: { cookie: `ps_session=${token}` },
  });
}

async function userRow(userId: string): Promise<Record<string, unknown> | undefined> {
  const result = await db.client.execute({
    sql: "SELECT * FROM users WHERE id = ? LIMIT 1",
    args: [userId],
  });
  return result.rows[0] as Record<string, unknown> | undefined;
}

async function scalarValue(sql: string, args: (string | number | null)[] = []): Promise<unknown> {
  const result = await db.client.execute({ sql, args });
  const row = result.rows[0];
  if (!row) return undefined;
  const values = Object.values(row);
  return values[0];
}

describe("password.ts", () => {
  it("emits scrypt$N$r$p$salt$hash with a 16-byte salt and 64-byte digest", async () => {
    const hash = await hashPassword(PASSWORD);
    const parts = hash.split("$");
    expect(parts).toHaveLength(6);
    expect(parts[0]).toBe(PASSWORD_HASH_ALGORITHM);
    expect(parts[1]).toBe(String(SCRYPT_PARAMS.N));
    expect(parts[2]).toBe(String(SCRYPT_PARAMS.r));
    expect(parts[3]).toBe(String(SCRYPT_PARAMS.p));
    expect(parts[4]).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(parts[5]).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(parts[4] ?? "", "base64url")).toHaveLength(16);
    expect(Buffer.from(parts[5] ?? "", "base64url")).toHaveLength(64);
  });

  it("verifies the right password and rejects wrong, empty and tampered digests", async () => {
    const hash = await hashPassword(PASSWORD);
    await expect(verifyPassword(hash, PASSWORD)).resolves.toBe(true);
    await expect(verifyPassword(hash, "wrong-password")).resolves.toBe(false);
    await expect(verifyPassword(hash, "")).resolves.toBe(false);
    await expect(verifyPassword(hash, `${PASSWORD}!`)).resolves.toBe(false);

    const parts = hash.split("$");
    const digest = parts[5] ?? "";
    const flipped = `${digest[0] === "A" ? "B" : "A"}${digest.slice(1)}`;
    const tampered = [
      parts[0] ?? "",
      parts[1] ?? "",
      parts[2] ?? "",
      parts[3] ?? "",
      parts[4] ?? "",
      flipped,
    ].join("$");
    await expect(verifyPassword(tampered, PASSWORD)).resolves.toBe(false);
  });

  it("salts every hash so the same password yields a different digest", async () => {
    const first = await hashPassword(PASSWORD);
    const second = await hashPassword(PASSWORD);
    expect(first).not.toBe(second);
    expect(first.split("$")[4]).not.toBe(second.split("$")[4]);
    await expect(verifyPassword(first, PASSWORD)).resolves.toBe(true);
    await expect(verifyPassword(second, PASSWORD)).resolves.toBe(true);
  });

  it("accepts lengths exactly at 8 and 200 and rejects 7, 201 and 400", () => {
    expect(isAcceptablePassword("a".repeat(PASSWORD_MIN_LENGTH - 1))).toBe(false);
    expect(isAcceptablePassword("a".repeat(PASSWORD_MIN_LENGTH))).toBe(true);
    expect(isAcceptablePassword("a".repeat(PASSWORD_MAX_LENGTH))).toBe(true);
    expect(isAcceptablePassword("a".repeat(PASSWORD_MAX_LENGTH + 1))).toBe(false);
    expect(isAcceptablePassword("a".repeat(400))).toBe(false);
  });

  it("rejects every non-string password input", () => {
    for (const value of [undefined, null, 0, 123, true, [], {}, () => PASSWORD]) {
      expect(isAcceptablePassword(value)).toBe(false);
    }
  });

  it("fails closed on malformed envelopes instead of throwing", async () => {
    const salt = Buffer.alloc(16, 1).toString("base64url");
    const digest = Buffer.alloc(64, 2).toString("base64url");
    const malformed = [
      "",
      "not-a-hash",
      `scrypt$16384$8$1$${salt}`,
      `bcrypt$16384$8$1$${salt}$${digest}`,
      `scrypt$not-a-number$8$1$${salt}$${digest}`,
      `scrypt$${(1 << 20) + 1}$8$1$${salt}$${digest}`,
      `scrypt$16384$8$0$${salt}$${digest}`,
      `scrypt$16384$0$1$${salt}$${digest}`,
      `scrypt$16384$8$1$${Buffer.alloc(4, 1).toString("base64url")}$${digest}`,
      `scrypt$16384$8$1$${salt}$${Buffer.alloc(31, 2).toString("base64url")}`,
    ];
    for (const candidate of malformed) {
      await expect(verifyPassword(candidate, PASSWORD)).resolves.toBe(false);
    }
  });

  it("flags lower cost, changed cost, wrong algorithm and malformed hashes for rehash", async () => {
    const current = await hashPassword(PASSWORD);
    expect(passwordHashNeedsRehash(current)).toBe(false);

    const [, , r, p, salt, digest] = current.split("$");
    const lowerN = ["scrypt", "8192", r ?? "", p ?? "", salt ?? "", digest ?? ""].join("$");
    expect(passwordHashNeedsRehash(lowerN)).toBe(true);

    const lowerR = ["scrypt", "16384", "4", p ?? "", salt ?? "", digest ?? ""].join("$");
    expect(passwordHashNeedsRehash(lowerR)).toBe(true);
    expect(passwordHashNeedsRehash(current.replace(/^scrypt/, "argon2id"))).toBe(true);
    expect(passwordHashNeedsRehash("")).toBe(true);
  });

  it("round-trips a hash built with explicit scrypt parameters", async () => {
    const params = { N: 1024, r: 8, p: 1, keyLength: 32 };
    const hash = await hashPassword("explicit-params-1", params);
    const parts = hash.split("$");
    expect(parts[1]).toBe("1024");
    expect(Buffer.from(parts[5] ?? "", "base64url")).toHaveLength(32);
    await expect(verifyPassword(hash, "explicit-params-1")).resolves.toBe(true);
    await expect(verifyPassword(hash, "explicit-params-2")).resolves.toBe(false);
  });
});

describe("tokens.ts", () => {
  it("produces URL-safe tokens with the requested entropy and no repeats", () => {
    const token = randomUrlSafeToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);

    const tokens = new Set(Array.from({ length: 50 }, () => randomUrlSafeToken()));
    expect(tokens.size).toBe(50);

    expect(Buffer.from(randomUrlSafeToken(16), "base64url")).toHaveLength(16);
  });

  it("matches the SHA-256 known vector for abc", () => {
    const expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(sha256Hex("abc")).toBe(expected);
    expect(sha256Hex(Buffer.from("abc"))).toBe(expected);
  });

  it("compares strings in constant time with correct true/false results", () => {
    expect(constantTimeStringEqual("same-token", "same-token")).toBe(true);
    expect(constantTimeStringEqual("same-token", "same-tokeN")).toBe(false);
    expect(constantTimeStringEqual("short", "longer-value")).toBe(false);
    expect(constantTimeStringEqual("", "")).toBe(true);
  });

  it("normalizes reset codes through NFKC, upper-casing and separator removal", () => {
    expect(normalizeResetCode("  abcd-2345 efgh ")).toBe("ABCD2345EFGH");
    expect(normalizeResetCode("ＡＢＣＤ-２３４５-ＥＦＧＨ")).toBe("ABCD2345EFGH");
    expect(normalizeResetCode("ABCD2345EFGH")).toBe("ABCD2345EFGH");
  });

  it("accepts exactly 12 alphabet characters and rejects bad lengths or symbols", () => {
    expect(isWellFormedResetCode("ABCD2345EFGH")).toBe(true);
    expect(isWellFormedResetCode("ABCD2345EFG")).toBe(false);
    expect(isWellFormedResetCode("ABCD2345EFGHJ")).toBe(false);
    expect(isWellFormedResetCode("")).toBe(false);
    for (const bad of ["ABCD2345EFG0", "ABCD2345EFG1", "ABCD2345EFGO", "ABCD2345EFGI"]) {
      expect(isWellFormedResetCode(bad)).toBe(false);
    }
    expect(isWellFormedResetCode("abcd2345efgh")).toBe(true);
    expect(isWellFormedResetCode("aBcD-2345 efgh")).toBe(true);
  });

  it("always generates a well-formed 12-character reset code", () => {
    expect(RESET_CODE_LENGTH).toBe(12);
    for (let i = 0; i < 25; i += 1) {
      const code = generateResetCode();
      expect(code).toHaveLength(12);
      expect(isWellFormedResetCode(code)).toBe(true);
      for (const character of code) {
        expect(RESET_CODE_ALPHABET).toContain(character);
      }
    }
  });

  it("hashes reset codes deterministically after normalization", () => {
    const raw = "abcd-2345 efgh";
    expect(hashResetCode(raw)).toBe(hashResetCode("ABCD2345EFGH"));
    expect(hashResetCode(raw)).toBe(sha256Hex("ABCD2345EFGH"));
    expect(hashResetCode(raw)).not.toBe(hashResetCode("ABCD2345EFGJ"));
  });

  it("derives the client IP from Vercel then real-ip on the platform", () => {
    vi.stubEnv("VERCEL", "1");
    try {
      const both = new Headers({
        "x-vercel-forwarded-for": "203.0.113.7, 70.41.3.18",
        "x-real-ip": "10.0.0.1",
      });
      expect(clientIpFromHeaders(both)).toBe("203.0.113.7");
      expect(clientIpFromHeaders(new Headers({ "x-real-ip": "198.51.100.4" }))).toBe(
        "198.51.100.4",
      );
      expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": "203.0.113.55" }))).toBe(
        "unknown",
      );
      expect(clientIpFromHeaders(new Headers({ "x-real-ip": "not an ip!" }))).toBe("unknown");
      expect(clientIpFromHeaders(new Headers())).toBe("unknown");
      expect(clientIpFromHeaders(new Headers({ "x-real-ip": "2001:DB8::1" }))).toBe("2001:db8::1");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("collapses client-supplied forwarding headers off-platform (M14)", () => {
    delete process.env.VERCEL;
    delete process.env.PS_TRUST_PROXY_IP;
    expect(clientIpFromHeaders(new Headers({ "x-real-ip": "203.0.113.9" }))).toBe(
      UNTRUSTED_CLIENT_IP,
    );
    expect(
      clientIpFromHeaders(new Headers({ "x-vercel-forwarded-for": "198.51.100.9, 203.0.113.9" })),
    ).toBe(UNTRUSTED_CLIENT_IP);
  });

  it("hashes IPs with a stable ps-ip preimage and lowercase hex output", () => {
    const digest = hashIp("203.0.113.7");
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(hashIp("203.0.113.7"));
    expect(digest).toBe(sha256Hex("ps-ip:203.0.113.7"));
    expect(digest).not.toBe(hashIp("203.0.113.8"));
  });
});

describe("rate-limit.ts", () => {
  it("declares the 5-per-user-IP and 20-per-IP policies and stable scope keys", () => {
    expect(AUTH_USER_IP_POLICY.limit).toBe(5);
    expect(AUTH_IP_POLICY.limit).toBe(20);
    expect(AUTH_USER_IP_POLICY.windowMs).toBe(AUTH_WINDOW_MS);
    expect(AUTH_USER_IP_POLICY.lockMs).toBe(AUTH_LOCK_MS);
    expect(AUTH_IP_POLICY.windowMs).toBe(AUTH_WINDOW_MS);
    expect(AUTH_IP_POLICY.lockMs).toBe(AUTH_LOCK_MS);
    expect(authScopeKeys({ username: "  Alice ", ipHash: "ip-hash" })).toEqual({
      userIp: "user_ip:alice:ip-hash",
      ip: "ip:ip-hash",
    });
  });

  it("locks user_ip on the fifth failure without blocking another user or IP", async () => {
    const context = { username: "alice", ipHash: "ip-a" };
    for (let i = 0; i < 4; i += 1) {
      await recordAuthFailure(db.client, { ...context, now: at(i * SECOND_MS) });
    }

    const before = await checkAuthRateLimit(db.client, {
      ...context,
      now: at(10 * SECOND_MS),
    });
    expect(before.allowed).toBe(true);
    expect(before.retryAfterSeconds).toBe(0);

    // The preflight is read-only: two extra checks must not bump the counter.
    await checkAuthRateLimit(db.client, { ...context, now: at(10 * SECOND_MS) });
    await checkAuthRateLimit(db.client, { ...context, now: at(10 * SECOND_MS) });
    expect(
      Number(
        await scalarValue("SELECT failure_count FROM auth_rate_limits WHERE scope_key = ?", [
          "user_ip:alice:ip-a",
        ]),
      ),
    ).toBe(4);

    await recordAuthFailure(db.client, { ...context, now: at(4 * SECOND_MS) });
    const blocked = await checkAuthRateLimit(db.client, {
      ...context,
      now: at(5 * SECOND_MS),
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.lockedScopes).toContain("user_ip:alice:ip-a");
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(900);

    const otherUsername = await checkAuthRateLimit(db.client, {
      username: "bob",
      ipHash: "ip-a",
      now: at(5 * SECOND_MS),
    });
    expect(otherUsername.allowed).toBe(true);
    const otherIp = await checkAuthRateLimit(db.client, {
      username: "alice",
      ipHash: "ip-b",
      now: at(5 * SECOND_MS),
    });
    expect(otherIp.allowed).toBe(true);
  });

  it("locks the shared IP layer only after 20 failures across usernames", async () => {
    const ipHash = "ip-shared";
    for (let i = 0; i < 19; i += 1) {
      await recordAuthFailure(db.client, {
        username: `user-${i}`,
        ipHash,
        now: at(i * SECOND_MS),
      });
    }
    const almost = await checkAuthRateLimit(db.client, {
      username: "fresh",
      ipHash,
      now: at(19 * SECOND_MS),
    });
    expect(almost.allowed).toBe(true);

    await recordAuthFailure(db.client, {
      username: "user-19",
      ipHash,
      now: at(19 * SECOND_MS),
    });
    const locked = await checkAuthRateLimit(db.client, {
      username: "fresh-2",
      ipHash,
      now: at(20 * SECOND_MS),
    });
    expect(locked.allowed).toBe(false);
    expect(locked.lockedScopes).toContain(`ip:${ipHash}`);
    expect(locked.lockedScopes).not.toContain(`user_ip:fresh-2:${ipHash}`);
    expect(locked.retryAfterSeconds).toBeGreaterThan(0);
    expect(locked.retryAfterSeconds).toBeLessThanOrEqual(900);
  });

  it("does not extend an active lock when more failures arrive", async () => {
    const context = { username: "alice", ipHash: "ip-a" };
    for (let i = 0; i < 5; i += 1) {
      await recordAuthFailure(db.client, { ...context, now: at(i * SECOND_MS) });
    }
    const lockIso = new Date(at(4 * SECOND_MS).getTime() + AUTH_LOCK_MS).toISOString();
    expect(
      await scalarValue("SELECT locked_until FROM auth_rate_limits WHERE scope_key = ?", [
        "user_ip:alice:ip-a",
      ]),
    ).toBe(lockIso);

    await recordAuthFailure(db.client, { ...context, now: at(5 * SECOND_MS) });
    expect(
      await scalarValue("SELECT locked_until FROM auth_rate_limits WHERE scope_key = ?", [
        "user_ip:alice:ip-a",
      ]),
    ).toBe(lockIso);
    expect(
      Number(
        await scalarValue("SELECT failure_count FROM auth_rate_limits WHERE scope_key = ?", [
          "user_ip:alice:ip-a",
        ]),
      ),
    ).toBe(6);
    const stillLocked = await checkAuthRateLimit(db.client, {
      ...context,
      now: at(6 * SECOND_MS),
    });
    expect(stillLocked.allowed).toBe(false);
    expect(stillLocked.retryAfterSeconds).toBeLessThanOrEqual(900);
  });

  it("clears only the user_ip row and leaves the IP counter intact", async () => {
    const context = { username: "alice", ipHash: "ip-a" };
    for (let i = 0; i < 3; i += 1) {
      await recordAuthFailure(db.client, { ...context, now: at(i * SECOND_MS) });
    }
    expect(await countRows(db.client, "auth_rate_limits")).toBe(2);

    await clearAuthFailures(db.client, { username: "alice", ipHash: "ip-a" });
    expect(
      await countRows(db.client, "auth_rate_limits", "scope_key = ?", ["user_ip:alice:ip-a"]),
    ).toBe(0);
    expect(
      Number(
        await scalarValue("SELECT failure_count FROM auth_rate_limits WHERE scope_key = ?", [
          "ip:ip-a",
        ]),
      ),
    ).toBe(3);
    expect(
      (await checkAuthRateLimit(db.client, { ...context, now: at(10 * SECOND_MS) })).allowed,
    ).toBe(true);
    expect(
      (
        await checkAuthRateLimit(db.client, {
          username: "bob",
          ipHash: "ip-a",
          now: at(10 * SECOND_MS),
        })
      ).allowed,
    ).toBe(true);
  });

  it("starts a fresh counter window once the lock and window expire", async () => {
    const context = { username: "alice", ipHash: "ip-a" };
    for (let i = 0; i < 5; i += 1) {
      await recordAuthFailure(db.client, { ...context, now: at(i * SECOND_MS) });
    }
    const unlockAt = 4 * SECOND_MS + AUTH_LOCK_MS;
    expect(
      (await checkAuthRateLimit(db.client, { ...context, now: at(unlockAt + 1) })).allowed,
    ).toBe(true);

    await recordAuthFailure(db.client, { ...context, now: at(unlockAt + 1) });
    expect(
      Number(
        await scalarValue("SELECT failure_count FROM auth_rate_limits WHERE scope_key = ?", [
          "user_ip:alice:ip-a",
        ]),
      ),
    ).toBe(1);
    expect(
      await scalarValue("SELECT locked_until FROM auth_rate_limits WHERE scope_key = ?", [
        "user_ip:alice:ip-a",
      ]),
    ).toBeNull();
    expect(
      (await checkAuthRateLimit(db.client, { ...context, now: at(unlockAt + 2) })).allowed,
    ).toBe(true);
  });

  it("allows exactly N action hits, resets the window and isolates scopes", async () => {
    const base = {
      scopeKey: "work_save:actor-1",
      actionType: "work_save",
      limit: 3,
      windowMs: MINUTE_MS,
    };
    for (let i = 0; i < 3; i += 1) {
      expect((await enforceActionRateLimit(db.client, { ...base, now: NOW })).allowed).toBe(true);
    }
    const blocked = await enforceActionRateLimit(db.client, {
      ...base,
      now: at(SECOND_MS),
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(59);

    expect(
      (
        await enforceActionRateLimit(db.client, {
          ...base,
          scopeKey: "work_save:actor-2",
          now: at(SECOND_MS),
        })
      ).allowed,
    ).toBe(true);
    expect(
      (
        await enforceActionRateLimit(db.client, {
          ...base,
          scopeKey: "work_publish:actor-1",
          actionType: "work_publish",
          now: at(SECOND_MS),
        })
      ).allowed,
    ).toBe(true);

    const reset = await enforceActionRateLimit(db.client, {
      ...base,
      now: at(MINUTE_MS),
    });
    expect(reset.allowed).toBe(true);
    const row = await db.client.execute({
      sql: "SELECT hit_count, expires_at FROM action_rate_limits WHERE scope_key = ?",
      args: ["work_save:actor-1"],
    });
    expect(Number(row.rows[0]?.["hit_count"])).toBe(1);
    expect(String(row.rows[0]?.["expires_at"])).toBe(isoAt(2 * MINUTE_MS));
  });

  it("is atomic under 20 concurrent action attempts, allowing exactly the limit", async () => {
    const scopeKey = "auth_register:race-actor";
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        enforceActionRateLimit(db.client, {
          scopeKey,
          actionType: "auth_register",
          limit: 5,
          windowMs: MINUTE_MS,
          now: NOW,
        }),
      ),
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(5);
    expect(results.filter((result) => !result.allowed)).toHaveLength(15);
    expect(
      Number(
        await scalarValue("SELECT hit_count FROM action_rate_limits WHERE scope_key = ?", [
          scopeKey,
        ]),
      ),
    ).toBe(5);
  });

  it("maps named actions to their preset window and scopes them by actor", async () => {
    const policy = policyForAction("work_publish");
    await enforceNamedAction(db.client, "work_publish", "actor-1", NOW);
    await enforceNamedAction(db.client, "work_publish", "actor-2", NOW);

    expect(await countRows(db.client, "action_rate_limits")).toBe(2);
    const row = await db.client.execute({
      sql: "SELECT action_type, expires_at FROM action_rate_limits WHERE scope_key = ?",
      args: ["work_publish:actor-1"],
    });
    expect(String(row.rows[0]?.["action_type"])).toBe("work_publish");
    expect(String(row.rows[0]?.["expires_at"])).toBe(
      new Date(NOW.getTime() + policy.windowMs).toISOString(),
    );
  });
});

describe("session-store.ts", () => {
  it("prepares a 32-byte token with a 30-day expiry and a UUID session id", () => {
    const session = prepareSession(NOW);
    expect(Buffer.from(session.token, "base64url")).toHaveLength(32);
    expect(session.expiresAt.toISOString()).toBe(isoAt(SESSION_TTL_MS));
    expect(session.sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it("persists only the SHA-256 token hash and the exact expiry", async () => {
    const userId = await seedUser(db.client);
    const created = await createSession(db.client, userId, NOW);
    const row = await db.client.execute({
      sql: "SELECT id, token_hash, expires_at, created_at FROM sessions WHERE user_id = ?",
      args: [userId],
    });
    const sessionRow = row.rows[0];
    expect(sessionRow).toBeDefined();
    expect(String(sessionRow?.["id"])).toBe(created.sessionId);
    expect(String(sessionRow?.["token_hash"])).toBe(sha256Hex(created.token));
    expect(String(sessionRow?.["token_hash"])).not.toBe(created.token);
    expect(String(sessionRow?.["expires_at"])).toBe(isoAt(SESSION_TTL_MS));
    expect(String(sessionRow?.["created_at"])).toBe(NOW_ISO);

    const prepared = prepareSession(at(SECOND_MS), 60 * SECOND_MS);
    await persistSession(db.client, userId, prepared, at(SECOND_MS));
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(2);
    expect(
      await scalarValue("SELECT expires_at FROM sessions WHERE id = ?", [prepared.sessionId]),
    ).toBe(isoAt(SECOND_MS + 60 * SECOND_MS));
  });

  it("describes both cookies: HttpOnly only for ps_session, Lax, Path=/ and 30d", () => {
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    const specs = sessionCookieSpecs("token-value", expiresAt, true);
    expect(specs).toHaveLength(2);
    const sessionSpec = specs.find((spec) => spec.name === "ps_session");
    expect(sessionSpec).toBeDefined();
    if (!sessionSpec) throw new Error("missing ps_session spec");
    expect(sessionSpec.value).toBe("token-value");
    expect(sessionSpec.httpOnly).toBe(true);
    expect(sessionSpec.sameSite).toBe("lax");
    expect(sessionSpec.path).toBe("/");
    expect(sessionSpec.secure).toBe(true);
    expect(sessionSpec.maxAge).toBeGreaterThanOrEqual(SESSION_TTL_MS / 1000 - 5);
    expect(sessionSpec.maxAge).toBeLessThanOrEqual(SESSION_TTL_MS / 1000);

    const presenceSpec = specs.find((spec) => spec.name === "ps_logged_in");
    expect(presenceSpec).toBeDefined();
    if (!presenceSpec) throw new Error("missing ps_logged_in spec");
    expect(presenceSpec.value).toBe("1");
    expect(presenceSpec.httpOnly).toBe(false);
    expect(presenceSpec.sameSite).toBe("lax");
    expect(presenceSpec.path).toBe("/");
  });

  it("applies both cookies with HttpOnly only on ps_session", () => {
    const { response, cookies } = recordingResponse();
    applySessionCookies(response, "session-token", new Date(Date.now() + SESSION_TTL_MS), true);
    expect(cookies).toHaveLength(2);

    const sessionCookie = cookies.find((cookie) => cookie.name === "ps_session");
    expect(sessionCookie).toBeDefined();
    if (!sessionCookie) throw new Error("missing ps_session cookie");
    expect(sessionCookie.value).toBe("session-token");
    expect(sessionCookie.options["httpOnly"]).toBe(true);
    expect(sessionCookie.options["sameSite"]).toBe("lax");
    expect(sessionCookie.options["path"]).toBe("/");
    expect(sessionCookie.options["secure"]).toBe(true);
    expect(Number(sessionCookie.options["maxAge"])).toBeGreaterThan(SESSION_TTL_MS / 1000 - 5);

    const presenceCookie = cookies.find((cookie) => cookie.name === "ps_logged_in");
    expect(presenceCookie).toBeDefined();
    if (!presenceCookie) throw new Error("missing ps_logged_in cookie");
    expect(presenceCookie.value).toBe("1");
    expect(presenceCookie.options["httpOnly"]).toBe(false);
    expect(presenceCookie.options["sameSite"]).toBe("lax");
    expect(presenceCookie.options["path"]).toBe("/");
  });

  it("clears both cookies with Max-Age=0", () => {
    const { response, cookies } = recordingResponse();
    clearSessionCookies(response);
    expect(cookies).toHaveLength(2);
    const sessionCookie = cookies.find((cookie) => cookie.name === "ps_session");
    expect(sessionCookie).toBeDefined();
    if (!sessionCookie) throw new Error("missing cleared ps_session cookie");
    expect(sessionCookie.value).toBe("");
    expect(sessionCookie.options["maxAge"]).toBe(0);
    expect(sessionCookie.options["httpOnly"]).toBe(true);
    const presenceCookie = cookies.find((cookie) => cookie.name === "ps_logged_in");
    expect(presenceCookie).toBeDefined();
    if (!presenceCookie) throw new Error("missing cleared ps_logged_in cookie");
    expect(presenceCookie.value).toBe("");
    expect(presenceCookie.options["maxAge"]).toBe(0);
    expect(presenceCookie.options["httpOnly"]).toBe(false);
  });

  it("authenticates missing, garbage and expired tokens as null and drops stale rows", async () => {
    expect(
      await authenticateRequest(db.client, new Request("http://localhost/api/me"), NOW),
    ).toEqual({ token: null, actor: null, sessionExpiresAt: null });

    const garbageToken = "not-a-real-token";
    const garbage = await authenticateRequest(db.client, cookieRequest(garbageToken), NOW);
    expect(garbage.token).toBe(garbageToken);
    expect(garbage.actor).toBeNull();
    expect(garbage.sessionExpiresAt).toBeNull();

    const userId = await seedUser(db.client);
    const expiredToken = randomUrlSafeToken(32);
    await seedSession(db.client, {
      userId,
      tokenHash: sha256Hex(expiredToken),
      expiresAt: isoAt(0),
      createdAt: NOW_ISO,
    });
    const expired = await authenticateRequest(db.client, cookieRequest(expiredToken), at(1));
    expect(expired.actor).toBeNull();
    expect(await countRows(db.client, "sessions")).toBe(0);
  });

  it("rejects a manually inserted session for a suspended user and revokes it", async () => {
    const userId = await seedAccount({ username: "suspended", status: "suspended", isActive: 0 });
    const token = randomUrlSafeToken(32);
    await seedSession(db.client, {
      userId,
      tokenHash: sha256Hex(token),
      expiresAt: isoAt(SESSION_TTL_MS),
      createdAt: NOW_ISO,
    });
    const auth = await authenticateRequest(db.client, cookieRequest(token), NOW);
    expect(auth.actor).toBeNull();
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(0);
  });

  it("authenticates a live active session and reports its expiry", async () => {
    const userId = await seedAccount({ username: "member" });
    const token = randomUrlSafeToken(32);
    await seedSession(db.client, {
      userId,
      tokenHash: sha256Hex(token),
      expiresAt: isoAt(SESSION_TTL_MS),
      createdAt: NOW_ISO,
    });
    const auth = await authenticateRequest(db.client, cookieRequest(token), NOW);
    expect(auth.actor).toMatchObject({
      id: userId,
      username: "member",
      role: "member",
      status: "active",
    });
    expect(auth.sessionExpiresAt?.toISOString()).toBe(isoAt(SESSION_TTL_MS));
  });

  it("renews only on the 24h throttle, not on every later request", async () => {
    const userId = await seedUser(db.client);
    const token = randomUrlSafeToken(32);
    await seedSession(db.client, {
      userId,
      tokenHash: sha256Hex(token),
      expiresAt: isoAt(SESSION_TTL_MS),
      createdAt: NOW_ISO,
    });

    const before = await touchSession(db.client, token, at(SESSION_RENEW_AFTER_MS - SECOND_MS));
    expect(before?.expiresAt.toISOString()).toBe(isoAt(SESSION_TTL_MS));

    const renewedAt = SESSION_RENEW_AFTER_MS + SECOND_MS;
    const renewed = await touchSession(db.client, token, at(renewedAt));
    expect(renewed?.expiresAt.toISOString()).toBe(isoAt(renewedAt + SESSION_TTL_MS));

    const throttled = await touchSession(db.client, token, at(renewedAt + HOUR_MS));
    expect(throttled?.expiresAt.toISOString()).toBe(isoAt(renewedAt + SESSION_TTL_MS));

    const secondRenewalAt = 2 * DAY_MS + SECOND_MS;
    const second = await touchSession(db.client, token, at(secondRenewalAt));
    expect(second?.expiresAt.toISOString()).toBe(isoAt(secondRenewalAt + SESSION_TTL_MS));
  });

  it("deletes a session that has already expired", async () => {
    const userId = await seedUser(db.client);
    const token = randomUrlSafeToken(32);
    await seedSession(db.client, {
      userId,
      tokenHash: sha256Hex(token),
      expiresAt: isoAt(0),
      createdAt: NOW_ISO,
    });
    await expect(touchSession(db.client, token, NOW)).resolves.toBeNull();
    expect(await countRows(db.client, "sessions")).toBe(0);
  });

  it("revokes every session except the current token", async () => {
    const userId = await seedUser(db.client);
    const current = await createSession(db.client, userId, NOW);
    const other = await createSession(db.client, userId, NOW);
    await createSession(db.client, userId, NOW);
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(3);

    await revokeAllUserSessions(db.client, userId, current.token);
    const remaining = await db.client.execute({
      sql: "SELECT token_hash FROM sessions WHERE user_id = ?",
      args: [userId],
    });
    expect(remaining.rows).toHaveLength(1);
    expect(String(remaining.rows[0]?.["token_hash"])).toBe(hashSessionToken(current.token));
    expect(remaining.rows.map((row) => String(row["token_hash"]))).not.toContain(
      hashSessionToken(other.token),
    );

    await revokeAllUserSessions(db.client, userId, null);
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(0);
  });

  it("revokes a single token idempotently and tolerates a null token", async () => {
    const userId = await seedUser(db.client);
    const session = await createSession(db.client, userId, NOW);
    await revokeSessionByToken(db.client, session.token);
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(0);
    await revokeSessionByToken(db.client, session.token);
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(0);
    await revokeSessionByToken(db.client, null);
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(0);
  });
});

describe("identity.ts", () => {
  it("registers user, author, redeemed invite and hashed session atomically", async () => {
    const adminId = await seedAdminAccount();
    const inviteCode = "PS-ATOMIC-0001";
    await seedInviteCode(db.client, { code: inviteCode, createdById: adminId, maxUses: 1 });

    const result = requireOk(
      await registerWithInvite(db.client, registrationInput(inviteCode), {
        ipHash: "ip-atomic",
        now: NOW,
      }),
    );
    expect(result.username).toBe("newbie");
    expect(
      await scalarValue("SELECT public_profile_slug FROM users WHERE id = ?", [result.userId]),
    ).toBe("newbie");
    expect(Object.keys(result).sort()).toEqual([
      "authorId",
      "authorSlug",
      "ok",
      "session",
      "userId",
      "username",
    ]);

    const user = await userRow(result.userId);
    expect(String(user?.["username"])).toBe("newbie");
    expect(String(user?.["role"])).toBe("member");
    expect(String(user?.["status"])).toBe("active");
    expect(Number(user?.["is_active"])).toBe(1);
    expect(String(user?.["password_hash"])).toMatch(/^scrypt\$16384\$8\$1\$/);
    await expect(verifyPassword(String(user?.["password_hash"]), PASSWORD)).resolves.toBe(true);

    const author = await db.client.execute({
      sql: "SELECT slug, display_name, claimed_by_user_id, is_claimable, askbox_enabled FROM authors WHERE id = ?",
      args: [result.authorId],
    });
    expect(String(author.rows[0]?.["slug"])).toBe("newbie");
    expect(String(author.rows[0]?.["display_name"])).toBe("新人");
    expect(String(author.rows[0]?.["claimed_by_user_id"])).toBe(result.userId);
    expect(Number(author.rows[0]?.["is_claimable"])).toBe(0);
    expect(Number(author.rows[0]?.["askbox_enabled"])).toBe(1);

    expect(
      await scalarValue("SELECT used_count FROM invite_codes WHERE code = ?", [inviteCode]),
    ).toBe(1);

    const sessionRow = await db.client.execute({
      sql: "SELECT id, token_hash, expires_at, created_at FROM sessions WHERE user_id = ?",
      args: [result.userId],
    });
    expect(sessionRow.rows).toHaveLength(1);
    expect(String(sessionRow.rows[0]?.["id"])).toBe(result.session.sessionId);
    expect(String(sessionRow.rows[0]?.["token_hash"])).toBe(sha256Hex(result.session.token));
    expect(String(sessionRow.rows[0]?.["expires_at"])).toBe(isoAt(SESSION_TTL_MS));
    expect(String(sessionRow.rows[0]?.["created_at"])).toBe(NOW_ISO);
  });

  it("rejects a duplicated username with 409 without consuming the invite", async () => {
    await seedAccount({ username: "taken" });
    const adminId = await seedAdminAccount();
    const inviteCode = "PS-DUPLICATE-1";
    await seedInviteCode(db.client, { code: inviteCode, createdById: adminId });

    const result = requireFailure(
      await registerWithInvite(db.client, registrationInput(inviteCode, { username: "taken" }), {
        ipHash: "ip-duplicate",
        now: NOW,
      }),
    );
    expect(result.code).toBe("username_taken");
    expect(result.status).toBe(409);
    expect(
      await scalarValue("SELECT used_count FROM invite_codes WHERE code = ?", [inviteCode]),
    ).toBe(0);
    expect(await countRows(db.client, "users", "username = ?", ["taken"])).toBe(1);
    expect(await countRows(db.client, "authors")).toBe(0);
  });

  it("rejects unknown and expired invites with 400 and creates nothing", async () => {
    const adminId = await seedAdminAccount();
    const expiredCode = "PS-EXPIRED-0001";
    await seedInviteCode(db.client, {
      code: expiredCode,
      createdById: adminId,
      expiresAt: isoAt(-SECOND_MS),
    });

    const unknown = requireFailure(
      await registerWithInvite(db.client, registrationInput("PS-UNKNOWN-0001"), {
        ipHash: "ip-invite",
        now: NOW,
      }),
    );
    expect(unknown.code).toBe("invite_invalid");
    expect(unknown.status).toBe(400);

    const expired = requireFailure(
      await registerWithInvite(db.client, registrationInput(expiredCode), {
        ipHash: "ip-invite",
        now: NOW,
      }),
    );
    expect(expired.code).toBe("invite_invalid");
    expect(expired.status).toBe(400);
    expect(await countRows(db.client, "users")).toBe(1);
    expect(await countRows(db.client, "authors")).toBe(0);
    expect(
      await scalarValue("SELECT used_count FROM invite_codes WHERE code = ?", [expiredCode]),
    ).toBe(0);
  });

  it("rejects an author slug collision with 409 without consuming the invite", async () => {
    const adminId = await seedAdminAccount();
    await seedAuthor(db.client, { slug: "taken-slug" });
    const inviteCode = "PS-SLUG-COLLISION";
    await seedInviteCode(db.client, { code: inviteCode, createdById: adminId });

    const result = requireFailure(
      await registerWithInvite(
        db.client,
        registrationInput(inviteCode, { initialAuthorSlug: "taken-slug" }),
        { ipHash: "ip-slug", now: NOW },
      ),
    );
    expect(result.code).toBe("author_slug_taken");
    expect(result.status).toBe(409);
    expect(
      await scalarValue("SELECT used_count FROM invite_codes WHERE code = ?", [inviteCode]),
    ).toBe(0);
    expect(await countRows(db.client, "users", "username = ?", ["newbie"])).toBe(0);
    expect(await countRows(db.client, "authors")).toBe(1);
  });

  it("lets exactly one of four concurrent single-use redemptions win", async () => {
    const adminId = await seedAdminAccount();
    const inviteCode = "PS-RACE-REGISTER-1";
    await seedInviteCode(db.client, { code: inviteCode, createdById: adminId, maxUses: 1 });

    const results = await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        registerWithInvite(
          db.client,
          registrationInput(inviteCode, {
            username: `racer-${index}`,
            initialAuthorSlug: `racer-${index}`,
          }),
          { ipHash: "ip-register-race", now: NOW },
        ),
      ),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const failures = results.filter((result) => !result.ok);
    expect(failures).toHaveLength(3);
    for (const failure of failures) {
      if (failure.ok) throw new Error("unreachable");
      expect(failure.code).toBe("invite_invalid");
      expect(failure.status).toBe(400);
    }
    expect(await countRows(db.client, "users", "username LIKE 'racer-%'")).toBe(1);
    expect(await countRows(db.client, "authors")).toBe(1);
    expect(await countRows(db.client, "sessions")).toBe(1);
    expect(
      await scalarValue("SELECT used_count FROM invite_codes WHERE code = ?", [inviteCode]),
    ).toBe(1);
  });

  it("rejects a 201-character registration password as invalid_input, not a crash", async () => {
    const adminId = await seedAdminAccount();
    const inviteCode = "PS-LONG-PASSWORD";
    await seedInviteCode(db.client, { code: inviteCode, createdById: adminId });

    const result = requireFailure(
      await registerWithInvite(
        db.client,
        registrationInput(inviteCode, {
          username: "longpass",
          initialAuthorSlug: "longpass",
          password: "p".repeat(PASSWORD_MAX_LENGTH + 1),
        }),
        { ipHash: "ip-longpass", now: NOW },
      ),
    );
    expect(result.code).toBe("invalid_input");
    expect(result.status).toBe(400);
    expect(await countRows(db.client, "users", "username = ?", ["longpass"])).toBe(0);
    expect(await countRows(db.client, "authors")).toBe(0);
    expect(
      await scalarValue("SELECT used_count FROM invite_codes WHERE code = ?", [inviteCode]),
    ).toBe(0);
  });

  it("logs in a case-insensitive username and stores only the session hash", async () => {
    const userId = await seedAccount({ username: "member" });
    const result = requireOk(
      await login(
        db.client,
        { username: "Member", password: PASSWORD },
        { ipHash: "ip-login", now: NOW },
      ),
    );
    expect(result.actor).toEqual({ id: userId, username: "member", role: "member" });
    expect(Object.keys(result).sort()).toEqual(["actor", "ok", "session"]);
    expect(Object.keys(result.session).sort()).toEqual(["expiresAt", "sessionId", "token"]);

    const row = await db.client.execute({
      sql: "SELECT token_hash, expires_at FROM sessions WHERE user_id = ?",
      args: [userId],
    });
    expect(String(row.rows[0]?.["token_hash"])).toBe(sha256Hex(result.session.token));
    expect(String(row.rows[0]?.["token_hash"])).not.toBe(result.session.token);
    expect(String(row.rows[0]?.["expires_at"])).toBe(isoAt(SESSION_TTL_MS));
  });

  it("uses the same invalid_credentials code for wrong passwords and unknown users", async () => {
    await seedAccount({ username: "member" });
    await seedAccount({ username: "suspended", status: "suspended", isActive: 0 });
    await seedAccount({ username: "deactivated", status: "deactivated", isActive: 0 });

    const wrong = requireFailure(
      await login(
        db.client,
        { username: "member", password: "wrong-password" },
        { ipHash: "ip-matrix", now: NOW },
      ),
    );
    const unknown = requireFailure(
      await login(
        db.client,
        { username: "nobody", password: PASSWORD },
        { ipHash: "ip-matrix", now: NOW },
      ),
    );
    expect(wrong.code).toBe("invalid_credentials");
    expect(wrong.status).toBe(401);
    expect(unknown.code).toBe(wrong.code);
    expect(unknown.status).toBe(wrong.status);

    const suspended = requireFailure(
      await login(
        db.client,
        { username: "suspended", password: PASSWORD },
        { ipHash: "ip-matrix", now: NOW },
      ),
    );
    const deactivated = requireFailure(
      await login(
        db.client,
        { username: "deactivated", password: PASSWORD },
        { ipHash: "ip-matrix", now: NOW },
      ),
    );
    expect(suspended.code).toBe("account_inactive");
    expect(suspended.status).toBe(403);
    expect(deactivated.code).toBe("account_inactive");
    expect(deactivated.status).toBe(403);
    expect(await countRows(db.client, "sessions")).toBe(0);
  });

  it("locks after five failures, rejects a correct password, then clears on login after expiry", async () => {
    await seedAccount({ username: "member" });
    for (let i = 0; i < 5; i += 1) {
      const attempt = requireFailure(
        await login(
          db.client,
          { username: "member", password: `wrong-password-${i}` },
          { ipHash: "ip-lock", now: at(i * SECOND_MS) },
        ),
      );
      expect(attempt.code).toBe("invalid_credentials");
    }

    const locked = requireFailure(
      await login(
        db.client,
        { username: "member", password: PASSWORD },
        { ipHash: "ip-lock", now: at(5 * SECOND_MS) },
      ),
    );
    expect(locked.code).toBe("rate_limited");
    expect(locked.status).toBe(429);
    expect(locked.retryAfterSeconds).toBeGreaterThan(0);
    expect(locked.retryAfterSeconds).toBeLessThanOrEqual(900);
    expect(await countRows(db.client, "sessions")).toBe(0);

    const afterLock = requireOk(
      await login(
        db.client,
        { username: "member", password: PASSWORD },
        { ipHash: "ip-lock", now: at(4 * SECOND_MS + AUTH_LOCK_MS + 1) },
      ),
    );
    expect(afterLock.actor.username).toBe("member");
    expect(
      await countRows(db.client, "auth_rate_limits", "scope_key = ?", ["user_ip:member:ip-lock"]),
    ).toBe(0);
    expect(
      await scalarValue("SELECT failure_count FROM auth_rate_limits WHERE scope_key = ?", [
        "ip:ip-lock",
      ]),
    ).toBe(5);
    expect(await countRows(db.client, "sessions", "user_id = ?", [afterLock.actor.id])).toBe(1);
  });

  it("enforces the current password, rejects a no-op change and revokes other sessions on success", async () => {
    const userId = await seedAccount({ username: "member" });
    const current = await createSession(db.client, userId, NOW);
    const other = await createSession(db.client, userId, NOW);

    const wrong = requireFailure(
      await changePassword(
        db.client,
        { currentPassword: "wrong-old-pass", newPassword: RESET_PASSWORD },
        {
          userId,
          currentToken: current.token,
          currentPassword: "wrong-old-pass",
          newPassword: RESET_PASSWORD,
          ipHash: "ip-change",
          now: NOW,
        },
      ),
    );
    expect(wrong.code).toBe("invalid_credentials");
    expect(wrong.status).toBe(401);
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(2);

    const unchanged = requireFailure(
      await changePassword(
        db.client,
        { currentPassword: PASSWORD, newPassword: PASSWORD },
        {
          userId,
          currentToken: current.token,
          currentPassword: PASSWORD,
          newPassword: PASSWORD,
          ipHash: "ip-change",
          now: at(SECOND_MS),
        },
      ),
    );
    expect(unchanged.code).toBe("password_unchanged");
    expect(unchanged.status).toBe(400);
    await expect(
      verifyPassword(String((await userRow(userId))?.["password_hash"]), PASSWORD),
    ).resolves.toBe(true);

    const changed = requireOk(
      await changePassword(
        db.client,
        { currentPassword: PASSWORD, newPassword: RESET_PASSWORD },
        {
          userId,
          currentToken: current.token,
          currentPassword: PASSWORD,
          newPassword: RESET_PASSWORD,
          ipHash: "ip-change",
          now: at(2 * SECOND_MS),
        },
      ),
    );
    expect(changed.userId).toBe(userId);
    const sessions = await db.client.execute({
      sql: "SELECT token_hash FROM sessions WHERE user_id = ?",
      args: [userId],
    });
    expect(sessions.rows).toHaveLength(1);
    expect(String(sessions.rows[0]?.["token_hash"])).toBe(hashSessionToken(changed.session.token));
    expect(changed.session.token).not.toBe(current.token);
    expect(sessions.rows.map((row) => String(row["token_hash"]))).not.toContain(
      hashSessionToken(other.token),
    );
    const newHash = String((await userRow(userId))?.["password_hash"]);
    await expect(verifyPassword(newHash, RESET_PASSWORD)).resolves.toBe(true);
    await expect(verifyPassword(newHash, PASSWORD)).resolves.toBe(false);
  });

  it("issues reset codes only for an existing active user", async () => {
    const unknown = requireFailure(await issuePasswordResetCode(db.client, "ghost", NOW));
    expect(unknown.code).toBe("not_found");
    expect(unknown.status).toBe(404);

    const suspendedId = await seedAccount({
      username: "suspended-reset",
      status: "suspended",
      isActive: 0,
    });
    const inactive = requireFailure(
      await issuePasswordResetCode(db.client, "suspended-reset", NOW),
    );
    expect(inactive.code).toBe("account_inactive");
    expect(inactive.status).toBe(403);

    const activeId = await seedAccount({ username: "member" });
    const issued = requireOk(await issuePasswordResetCode(db.client, "Member", NOW));
    expect(issued.userId).toBe(activeId);
    expect(issued.code).toHaveLength(12);
    expect(isWellFormedResetCode(issued.code)).toBe(true);
    expect(issued.expiresAt).toBe(isoAt(RESET_CODE_TTL_MS));
    const row = await userRow(activeId);
    expect(String(row?.["reset_token_hash"])).toBe(hashResetCode(issued.code));
    expect(String(row?.["reset_expires_at"])).toBe(isoAt(RESET_CODE_TTL_MS));
    expect(suspendedId).not.toBe(activeId);
  });

  it("resets once: clears the code and all sessions, and swaps the working password", async () => {
    const userId = await seedAccount({ username: "member" });
    await createSession(db.client, userId, NOW);
    await createSession(db.client, userId, NOW);
    const issued = requireOk(await issuePasswordResetCode(db.client, "member", NOW));

    const reset = requireOk(
      await resetPassword(
        db.client,
        { username: "member", resetToken: issued.code, newPassword: RESET_PASSWORD },
        { ipHash: "ip-reset", now: NOW },
      ),
    );
    expect(reset.userId).toBe(userId);
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(0);
    const row = await userRow(userId);
    expect(row?.["reset_token_hash"]).toBeNull();
    expect(row?.["reset_expires_at"]).toBeNull();
    await expect(verifyPassword(String(row?.["password_hash"]), RESET_PASSWORD)).resolves.toBe(
      true,
    );
    await expect(verifyPassword(String(row?.["password_hash"]), PASSWORD)).resolves.toBe(false);

    const replay = requireFailure(
      await resetPassword(
        db.client,
        { username: "member", resetToken: issued.code, newPassword: OTHER_PASSWORD },
        { ipHash: "ip-reset", now: at(SECOND_MS) },
      ),
    );
    expect(replay.code).toBe("reset_token_invalid");
    expect(replay.status).toBe(400);
    await expect(
      verifyPassword(String((await userRow(userId))?.["password_hash"]), RESET_PASSWORD),
    ).resolves.toBe(true);

    const oldLogin = requireFailure(
      await login(
        db.client,
        { username: "member", password: PASSWORD },
        { ipHash: "ip-reset", now: at(2 * SECOND_MS) },
      ),
    );
    expect(oldLogin.code).toBe("invalid_credentials");
    const newLogin = requireOk(
      await login(
        db.client,
        { username: "member", password: RESET_PASSWORD },
        { ipHash: "ip-reset", now: at(3 * SECOND_MS) },
      ),
    );
    expect(newLogin.actor.id).toBe(userId);
  });

  it("rejects wrong and expired reset codes without touching the password or sessions", async () => {
    const userId = await seedAccount({ username: "member" });
    await createSession(db.client, userId, NOW);
    const issued = requireOk(await issuePasswordResetCode(db.client, "member", NOW));

    const wrong = requireFailure(
      await resetPassword(
        db.client,
        { username: "member", resetToken: "AAAA2345EFGH", newPassword: RESET_PASSWORD },
        { ipHash: "ip-reset-bad", now: at(SECOND_MS) },
      ),
    );
    expect(wrong.code).toBe("reset_token_invalid");
    expect(wrong.status).toBe(400);
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(1);

    const expired = requireFailure(
      await resetPassword(
        db.client,
        { username: "member", resetToken: issued.code, newPassword: RESET_PASSWORD },
        { ipHash: "ip-reset-bad", now: at(RESET_CODE_TTL_MS + SECOND_MS) },
      ),
    );
    expect(expired.code).toBe("reset_token_invalid");
    expect(expired.status).toBe(400);
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(1);
    await expect(
      verifyPassword(String((await userRow(userId))?.["password_hash"]), PASSWORD),
    ).resolves.toBe(true);
  });

  it("redeems a raced reset code exactly once and keeps the winner's password", async () => {
    const userId = await seedAccount({ username: "member" });
    await createSession(db.client, userId, NOW);
    const issued = requireOk(await issuePasswordResetCode(db.client, "member", NOW));

    const [first, second] = await Promise.all([
      resetPassword(
        db.client,
        { username: "member", resetToken: issued.code, newPassword: RESET_PASSWORD },
        { ipHash: "ip-reset-race", now: NOW },
      ),
      resetPassword(
        db.client,
        { username: "member", resetToken: issued.code, newPassword: OTHER_PASSWORD },
        { ipHash: "ip-reset-race", now: NOW },
      ),
    ]);
    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    const winnerPassword = first.ok ? RESET_PASSWORD : OTHER_PASSWORD;
    const loserPassword = first.ok ? OTHER_PASSWORD : RESET_PASSWORD;
    const loser = first.ok ? second : first;
    if (loser.ok) throw new Error("expected exactly one redemption");
    expect(loser.code).toBe("reset_token_invalid");
    expect(loser.status).toBe(400);

    const hash = String((await userRow(userId))?.["password_hash"]);
    await expect(verifyPassword(hash, winnerPassword)).resolves.toBe(true);
    await expect(verifyPassword(hash, loserPassword)).resolves.toBe(false);
    await expect(verifyPassword(hash, PASSWORD)).resolves.toBe(false);
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(0);
    expect((await userRow(userId))?.["reset_token_hash"]).toBeNull();
  });

  it("suspends: revokes sessions/tokens, rejects pending claims and leaves works untouched", async () => {
    const adminId = await seedAdminAccount();
    const targetId = await seedAccount({ username: "target" });
    const otherId = await seedAccount({ username: "other" });
    const targetAuthorId = await seedAuthor(db.client, {
      slug: "target-author",
      claimedByUserId: targetId,
      bioMarkdown: "旧简介",
      inboxRssTokenHash: "author-rss-hash",
    });
    const otherAuthorId = await seedAuthor(db.client, { slug: "other-author" });
    const untouchedAuthorId = await seedAuthor(db.client, { slug: "third-author" });
    const targetWorkId = await seedWork(db.client, {
      slug: "target-work",
      visibility: "published",
    });
    await seedWorkAuthor(db.client, { workId: targetWorkId, authorId: targetAuthorId });
    await seedChapter(db.client, { workId: targetWorkId, slug: "chapter-1" });

    const claimByTarget = await seedClaim(db.client, {
      userId: targetId,
      authorId: otherAuthorId,
    });
    const claimOnTarget = await seedClaim(db.client, {
      userId: otherId,
      authorId: targetAuthorId,
    });
    const untouchedClaim = await seedClaim(db.client, {
      userId: otherId,
      authorId: untouchedAuthorId,
    });
    await createSession(db.client, targetId, NOW);
    await createSession(db.client, targetId, NOW);
    await db.client.execute({
      sql: `UPDATE users SET reset_token_hash = 'reset-hash', reset_expires_at = ?,
              inbox_rss_token_hash = 'user-rss-hash' WHERE id = ?`,
      args: [isoAt(RESET_CODE_TTL_MS), targetId],
    });

    const summary = requireOk(
      await updateUserStatus(db.client, {
        targetUserId: targetId,
        status: "suspended",
        actorId: adminId,
        now: NOW,
      }),
    );
    expect(summary).toMatchObject({
      userId: targetId,
      status: "suspended",
      revokedSessions: 2,
      rejectedClaims: 2,
      anonymizedAuthors: 0,
      demotedWorks: 0,
    });

    const user = await userRow(targetId);
    expect(String(user?.["status"])).toBe("suspended");
    expect(Number(user?.["is_active"])).toBe(0);
    expect(user?.["reset_token_hash"]).toBeNull();
    expect(user?.["reset_expires_at"]).toBeNull();
    expect(user?.["inbox_rss_token_hash"]).toBeNull();
    expect(await countRows(db.client, "sessions", "user_id = ?", [targetId])).toBe(0);

    const targetAuthor = await db.client.execute({
      sql: "SELECT bio_markdown, askbox_enabled, claimed_by_user_id, inbox_rss_token_hash FROM authors WHERE id = ?",
      args: [targetAuthorId],
    });
    expect(String(targetAuthor.rows[0]?.["bio_markdown"])).toBe("旧简介");
    expect(String(targetAuthor.rows[0]?.["claimed_by_user_id"])).toBe(targetId);
    expect(targetAuthor.rows[0]?.["inbox_rss_token_hash"]).toBeNull();

    const claims = await db.client.execute({
      sql: "SELECT id, status, reviewed_by_id, reviewed_at FROM pen_name_claims ORDER BY id",
      args: [],
    });
    const byId = new Map(claims.rows.map((row) => [String(row["id"]), row]));
    for (const claimId of [claimByTarget, claimOnTarget]) {
      const claim = byId.get(claimId);
      expect(String(claim?.["status"])).toBe("rejected");
      expect(String(claim?.["reviewed_by_id"])).toBe(adminId);
      expect(String(claim?.["reviewed_at"])).toBe(NOW_ISO);
    }
    expect(String(byId.get(untouchedClaim)?.["status"])).toBe("pending");

    const notifications = await db.client.execute({
      sql: "SELECT recipient_user_id, type, target_type, target_id, target_url, excerpt FROM notifications ORDER BY recipient_user_id",
      args: [],
    });
    expect(notifications.rows).toHaveLength(2);
    const recipients = notifications.rows.map((row) => String(row["recipient_user_id"])).sort();
    expect(recipients).toEqual([targetId, otherId].sort());
    for (const notification of notifications.rows) {
      expect(String(notification["type"])).toBe("claim_decided");
      expect(String(notification["target_type"])).toBe("pen_name_claim");
      expect(String(notification["target_url"])).toBe("/desk/claims");
      expect([claimByTarget, claimOnTarget]).toContain(String(notification["target_id"]));
    }

    const work = await db.client.execute({
      sql: "SELECT visibility, needs_search_reindex FROM works WHERE id = ?",
      args: [targetWorkId],
    });
    expect(String(work.rows[0]?.["visibility"])).toBe("published");
    expect(Number(work.rows[0]?.["needs_search_reindex"])).toBe(0);

    const pending = await db.client.execute({
      sql: "SELECT value_json FROM site_settings WHERE key = ?",
      args: ["cache.pending_tags"],
    });
    const pendingTags = JSON.parse(String(pending.rows[0]?.["value_json"] ?? "[]")) as string[];
    expect(pendingTags).toContain("public-profiles");
  });

  it("deactivates: anonymizes authors, demotes published works/chapters and clears RSS", async () => {
    const adminId = await seedAdminAccount();
    const targetId = await seedAccount({ username: "target" });
    const targetAuthorId = await seedAuthor(db.client, {
      slug: "target-author",
      claimedByUserId: targetId,
      bioMarkdown: "个人简介",
      askboxEnabled: 1,
      askboxAllowAnonymous: 1,
      inboxRssTokenHash: "target-rss-hash",
    });
    const controlAuthorId = await seedAuthor(db.client, { slug: "control-author" });
    const targetWorkId = await seedWork(db.client, {
      slug: "target-work",
      visibility: "published",
    });
    await seedWorkAuthor(db.client, { workId: targetWorkId, authorId: targetAuthorId });
    const chapterId = await seedChapter(db.client, {
      workId: targetWorkId,
      slug: "target-chapter",
      visibility: "published",
    });
    const controlWorkId = await seedWork(db.client, {
      slug: "control-work",
      visibility: "published",
    });
    await seedWorkAuthor(db.client, { workId: controlWorkId, authorId: controlAuthorId });
    await createSession(db.client, targetId, NOW);

    const summary = requireOk(
      await updateUserStatus(db.client, {
        targetUserId: targetId,
        status: "deactivated",
        actorId: adminId,
        now: NOW,
      }),
    );
    expect(summary).toMatchObject({
      status: "deactivated",
      revokedSessions: 1,
      rejectedClaims: 0,
      anonymizedAuthors: 1,
      demotedWorks: 1,
    });

    const author = await db.client.execute({
      sql: "SELECT bio_markdown, askbox_enabled, askbox_allow_anonymous, claimed_by_user_id, inbox_rss_token_hash FROM authors WHERE id = ?",
      args: [targetAuthorId],
    });
    expect(String(author.rows[0]?.["bio_markdown"])).toBe("");
    expect(Number(author.rows[0]?.["askbox_enabled"])).toBe(0);
    expect(Number(author.rows[0]?.["askbox_allow_anonymous"])).toBe(0);
    expect(author.rows[0]?.["claimed_by_user_id"]).toBeNull();
    expect(author.rows[0]?.["inbox_rss_token_hash"]).toBeNull();

    const work = await db.client.execute({
      sql: "SELECT visibility, needs_search_reindex FROM works WHERE id = ?",
      args: [targetWorkId],
    });
    expect(String(work.rows[0]?.["visibility"])).toBe("members_only");
    expect(Number(work.rows[0]?.["needs_search_reindex"])).toBe(1);
    const chapter = await db.client.execute({
      sql: "SELECT visibility FROM work_chapters WHERE id = ?",
      args: [chapterId],
    });
    expect(String(chapter.rows[0]?.["visibility"])).toBe("members_only");
    const control = await db.client.execute({
      sql: "SELECT visibility, needs_search_reindex FROM works WHERE id = ?",
      args: [controlWorkId],
    });
    expect(String(control.rows[0]?.["visibility"])).toBe("published");
    expect(Number(control.rows[0]?.["needs_search_reindex"])).toBe(0);
    expect(await countRows(db.client, "sessions", "user_id = ?", [targetId])).toBe(0);
    const user = await userRow(targetId);
    expect(String(user?.["status"])).toBe("deactivated");
    expect(Number(user?.["is_active"])).toBe(0);

    // The deactivation transaction must register the same fan-out as any other
    // visibility downgrade; the control author's cache surface stays untouched.
    const pending = await db.client.execute({
      sql: "SELECT value_json FROM site_settings WHERE key = ?",
      args: ["cache.pending_tags"],
    });
    const pendingTags = JSON.parse(String(pending.rows[0]?.["value_json"] ?? "[]")) as string[];
    expect(pendingTags).toEqual(
      expect.arrayContaining([
        "work:target-work",
        "author:target-author",
        "home",
        "public-profiles",
      ]),
    );
    expect(pendingTags).not.toContain("work:control-work");
    expect(pendingTags).not.toContain("author:control-author");
  });

  it("updates roles, returns 404 for a missing target and prevents unauthorized self-suspension", async () => {
    const adminId = await seedAdminAccount();
    const targetId = await seedAccount({ username: "promoted", role: "member" });
    await createSession(db.client, targetId, NOW);

    const promoted = requireOk(
      await updateUserStatus(db.client, {
        targetUserId: targetId,
        status: "active",
        role: "curator",
        actorId: adminId,
        now: NOW,
      }),
    );
    expect(promoted.status).toBe("active");
    expect(promoted.revokedSessions).toBe(0);
    const promotedUser = await userRow(targetId);
    expect(String(promotedUser?.["role"])).toBe("curator");
    expect(String(promotedUser?.["status"])).toBe("active");
    expect(await countRows(db.client, "sessions", "user_id = ?", [targetId])).toBe(1);
    const pending = await db.client.execute({
      sql: "SELECT value_json FROM site_settings WHERE key = ?",
      args: ["cache.pending_tags"],
    });
    const pendingTags = JSON.parse(String(pending.rows[0]?.["value_json"] ?? "[]")) as string[];
    expect(pendingTags).not.toContain("public-profiles");

    const missing = requireFailure(
      await updateUserStatus(db.client, {
        targetUserId: "missing-user",
        status: "suspended",
        actorId: adminId,
        now: NOW,
      }),
    );
    expect(missing.code).toBe("not_found");
    expect(missing.status).toBe(404);

    const selfSuspended = requireFailure(
      await updateUserStatus(db.client, {
        targetUserId: targetId,
        status: "suspended",
        actorId: targetId,
        now: at(SECOND_MS),
      }),
    );
    expect(selfSuspended.status).toBe(403);
    expect(await countRows(db.client, "sessions", "user_id = ?", [targetId])).toBe(1);
  });
});

describe("cross-cutting identity invariants", () => {
  it("never uses SELECT * in the foundation and logout resolves to void", async () => {
    const authDir = fileURLToPath(new URL("../apps/web/src/server/auth/", import.meta.url));
    for (const file of [
      "password.ts",
      "tokens.ts",
      "rate-limit.ts",
      "session-store.ts",
      "identity.ts",
    ]) {
      const source = readFileSync(`${authDir}${file}`, "utf8");
      expect(source.toLowerCase()).not.toMatch(/\bselect\s+\*/);
    }

    const userId = await seedUser(db.client);
    const session = await createSession(db.client, userId, NOW);
    const returned = await logout(db.client, session.token);
    expect(returned).toBeUndefined();
    expect(await countRows(db.client, "sessions", "user_id = ?", [userId])).toBe(0);
  });

  it("keeps password hashes and session token hashes out of register/login results", async () => {
    const adminId = await seedAdminAccount();
    const inviteCode = "PS-DTO-LEAK-0001";
    await seedInviteCode(db.client, { code: inviteCode, createdById: adminId });
    const registered = requireOk(
      await registerWithInvite(db.client, registrationInput(inviteCode), {
        ipHash: "ip-dto",
        now: NOW,
      }),
    );
    const loggedIn = requireOk(
      await login(
        db.client,
        { username: "newbie", password: PASSWORD },
        { ipHash: "ip-dto", now: NOW },
      ),
    );
    const serialized = JSON.stringify([registered, loggedIn]);
    expect(serialized).not.toContain("password_hash");
    expect(serialized).not.toContain("token_hash");
    expect(serialized).not.toContain(PASSWORD);
    expect(serialized).not.toContain(knownHash);
    expect(serialized).toContain(registered.session.token);
  });

  it("treats an SQL-injection username as normal invalid input/credentials", async () => {
    await seedAccount({ username: "member" });
    const injectedUsername = "x' OR 1=1 --";

    const adminId = await seedAdminAccount();
    const inviteCode = "PS-INJECTION-1";
    await seedInviteCode(db.client, { code: inviteCode, createdById: adminId });
    const registration = requireFailure(
      await registerWithInvite(
        db.client,
        registrationInput(inviteCode, { username: injectedUsername }),
        { ipHash: "ip-injection", now: NOW },
      ),
    );
    expect(registration.code).toBe("invalid_input");
    expect(registration.status).toBe(400);

    const loginAttempt = requireFailure(
      await login(
        db.client,
        { username: injectedUsername, password: "irrelevant-1" },
        { ipHash: "ip-injection", now: NOW },
      ),
    );
    expect(loginAttempt.code).toBe("invalid_credentials");
    expect(loginAttempt.status).toBe(401);
    expect(await countRows(db.client, "sessions")).toBe(0);
    expect(await countRows(db.client, "users", "username = ?", ["member"])).toBe(1);
  });
});
