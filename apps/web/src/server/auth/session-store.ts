/**
 * 01 §4 R5 — server-side sessions (`ps_session`, 30 days, 24h renewal throttle).
 *
 * The database only stores the SHA-256 digest of an opaque 32-byte token.
 * Signing in also issues the non-HttpOnly `ps_logged_in=1` presence flag so the
 * chrome and the author page can avoid anonymous network requests; clearing
 * `ps_session` always clears the flag in the same response.
 */
import { randomUUID } from "node:crypto";
import type { NextResponse } from "next/server";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import {
  LOGGED_IN_COOKIE,
  SESSION_COOKIE,
  getSessionActor,
  hashSessionToken,
  readSessionToken,
  type SessionActor,
} from "./session";
import { randomUrlSafeToken } from "./tokens";
import { clearedSessionCookies } from "../proxy/internal-signature";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

export interface DeviceSessionOptions {
  kind: "device";
  deviceLabel?: string;
  devicePlatform?: string;
  appVersion?: string;
  prepareToken?: (sessionId: string) => string;
  recordIssue?: (
    tx: Pick<LibsqlClient, "execute">,
    userId: string,
    session: IssuedSession,
  ) => Promise<void>;
}
export type SessionOptions = { kind: "web"; parentSessionId?: string } | DeviceSessionOptions;

export interface IssuedSession {
  sessionId: string;
  token: string;
  expiresAt: Date;
}

export interface SessionCookieSpec {
  name: string;
  value: string;
  httpOnly: boolean;
  sameSite: "lax";
  path: "/";
  secure: boolean;
  maxAge: number;
}

export function secureCookies(): boolean {
  // `Secure` is non-negotiable in production: an env typo must not silently
  // downgrade the session cookies. Local http dev may still opt in.
  if (process.env.NODE_ENV === "production") return true;
  return process.env["PS_SECURE_COOKIES"] === "1";
}

/** Builds token material without touching the database (usable inside a transaction). */
export function prepareSession(
  now: Date = new Date(),
  ttlMs: number = SESSION_TTL_MS,
): IssuedSession {
  return {
    sessionId: randomUUID(),
    token: randomUrlSafeToken(32),
    expiresAt: new Date(now.getTime() + ttlMs),
  };
}

/** Persists a prepared session; accepts a transaction executor as well as a client. */
export async function persistSession(
  executor: Pick<LibsqlClient, "execute">,
  userId: string,
  session: IssuedSession,
  now: Date = new Date(),
  options: SessionOptions = { kind: "web" },
): Promise<void> {
  if (options.kind === "device" && options.deviceLabel) {
    if (options.prepareToken) session.token = options.prepareToken(session.sessionId);
    await executor.execute({
      sql: `INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at,session_kind,device_label,device_platform,app_version,last_seen_at)
 VALUES(?,?,?,?,?,'device',?,?,?,?)`,
      args: [
        session.sessionId,
        userId,
        hashSessionToken(session.token, "device"),
        session.expiresAt.toISOString(),
        now.toISOString(),
        options.deviceLabel,
        options.devicePlatform ?? null,
        options.appVersion ?? null,
        now.toISOString(),
      ],
    });
    await options.recordIssue?.(executor, userId, session);
    return;
  }
  await executor.execute({
    sql: `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at,session_kind,parent_session_id)
          VALUES (?, ?, ?, ?, ?,?,?)`,
    args: [
      session.sessionId,
      userId,
      hashSessionToken(session.token, options.kind),
      session.expiresAt.toISOString(),
      now.toISOString(),
      options.kind,
      options.kind === "web" ? (options.parentSessionId ?? null) : null,
    ],
  });
}

export async function getLiveDevice(client: LibsqlClient, token: string, now = new Date()) {
  const actor = await getSessionActor(client, token, now, "device");
  if (!actor) return null;
  const hash = hashSessionToken(token, "device");
  const device = (
    await client.execute({
      sql: "SELECT id,expires_at,device_label,device_platform,app_version,last_seen_at FROM sessions WHERE token_hash=? AND session_kind='device' AND user_id=? AND expires_at>?",
      args: [hash, actor.id, now.toISOString()],
    })
  ).rows[0];
  if (!device) return null;
  const cutoff = new Date(now.getTime() - SESSION_RENEW_AFTER_MS).toISOString();
  if (!device["last_seen_at"] || String(device["last_seen_at"]) <= cutoff)
    await client.execute({
      sql: "UPDATE sessions SET last_seen_at=? WHERE token_hash=? AND session_kind='device' AND (last_seen_at IS NULL OR last_seen_at<=?)",
      args: [now.toISOString(), hash, cutoff],
    });
  return { actor, device, token };
}

export async function createSession(
  client: LibsqlClient,
  userId: string,
  now: Date = new Date(),
  ttlMs: number = SESSION_TTL_MS,
  options?: SessionOptions,
): Promise<IssuedSession> {
  const session = prepareSession(now, ttlMs);
  await persistSession(client, userId, session, now, options);
  return session;
}

export async function revokeSessionByToken(
  client: LibsqlClient,
  token: string | null,
  kind: "web" | "device" = "web",
): Promise<void> {
  if (!token) return;
  await client.execute({
    sql: "DELETE FROM sessions WHERE token_hash = ? AND session_kind=?",
    args: [hashSessionToken(token, kind), kind],
  });
}

/** Self-service password change keeps the current session and revokes every other. */
export async function revokeAllUserSessions(
  client: LibsqlClient,
  userId: string,
  exceptToken: string | null = null,
): Promise<void> {
  await client.execute({
    sql: "DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?",
    args: [userId, exceptToken ? hashSessionToken(exceptToken) : ""],
  });
}

export interface SessionTouch {
  expiresAt: Date;
}

/**
 * Extends a live session at most once every 24 hours. Expired rows are deleted
 * and reported as `null` so callers can clear both cookies on that response.
 */
export async function touchSession(
  client: LibsqlClient,
  token: string,
  now: Date = new Date(),
): Promise<SessionTouch | null> {
  const tokenHash = hashSessionToken(token);
  const result = await client.execute({
    sql: `SELECT expires_at, created_at FROM sessions WHERE token_hash = ? AND session_kind='web' LIMIT 1`,
    args: [tokenHash],
  });
  const row = result.rows[0];
  if (!row) return null;
  const expiresAt = String(row["expires_at"]);
  const createdAt = String(row["created_at"]);
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= now.getTime()) {
    await client.execute({ sql: "DELETE FROM sessions WHERE token_hash = ?", args: [tokenHash] });
    return null;
  }
  const createdMs = Date.parse(createdAt);
  if (Number.isFinite(createdMs) && now.getTime() - createdMs >= SESSION_RENEW_AFTER_MS) {
    const renewed = new Date(now.getTime() + SESSION_TTL_MS);
    await client.execute({
      sql: "UPDATE sessions SET expires_at = ?, created_at = ? WHERE token_hash = ? AND session_kind='web'",
      args: [renewed.toISOString(), now.toISOString(), tokenHash],
    });
    return { expiresAt: renewed };
  }
  return { expiresAt: new Date(expiresMs) };
}

export interface RequestAuthentication {
  token: string | null;
  actor: SessionActor | null;
  sessionExpiresAt: Date | null;
}

/**
 * Route-handler authentication: always verifies the session against the
 * database (never trusts `x-ps-internal-user`) and renews on the 24h throttle.
 */
export async function authenticateRequest(
  client: LibsqlClient,
  request: Request,
  now: Date = new Date(),
): Promise<RequestAuthentication> {
  const token = readSessionToken(request);
  if (!token) return { token: null, actor: null, sessionExpiresAt: null };
  const actor = await getSessionActor(client, token, now);
  if (!actor) {
    await revokeSessionByToken(client, token);
    return { token, actor: null, sessionExpiresAt: null };
  }
  const touched = await touchSession(client, token, now);
  if (touched === null) {
    // The session expired (or was revoked) between the actor read and the
    // renewal step; never authenticate against a row that no longer exists.
    return { token, actor: null, sessionExpiresAt: null };
  }
  return { token, actor, sessionExpiresAt: touched.expiresAt };
}

export function sessionCookieSpecs(
  token: string,
  expiresAt: Date,
  secure: boolean = secureCookies(),
): SessionCookieSpec[] {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  return [
    {
      name: SESSION_COOKIE,
      value: token,
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure,
      maxAge,
    },
    {
      name: LOGGED_IN_COOKIE,
      value: "1",
      httpOnly: false,
      sameSite: "lax",
      path: "/",
      secure,
      maxAge,
    },
  ];
}

export function applySessionCookies(
  response: NextResponse,
  token: string,
  expiresAt: Date,
  secure: boolean = secureCookies(),
): void {
  for (const { name, ...options } of sessionCookieSpecs(token, expiresAt, secure)) {
    response.cookies.set(name, name === SESSION_COOKIE ? token : "1", options);
  }
}

/** Logout / ban / expired-session response: both cookies cleared, `Max-Age=0`. */
export function clearSessionCookies(response: NextResponse): void {
  for (const { name, ...options } of clearedSessionCookies(secureCookies())) {
    response.cookies.set(name, "", options);
  }
}

export function requestHasSessionCookie(request: Request): boolean {
  return readSessionToken(request) !== null;
}
