import { createHash } from "node:crypto";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { tryDecodeURIComponent } from "../http/percent-decode.ts";

export const SESSION_COOKIE = "ps_session";
export const LOGGED_IN_COOKIE = "ps_logged_in";

export type UserRole = "member" | "curator" | "admin";

export interface SessionActor {
  id: string;
  username: string;
  role: UserRole;
  status: "active" | "suspended" | "deactivated";
}

export function hashSessionToken(token: string, kind: "web" | "device" = "web"): string {
  // Separate storage namespaces even for older cookie-only proxy lookups.
  return (kind === "device" ? "device:" : "") + createHash("sha256").update(token).digest("hex");
}

/**
 * Stable, irreversible, opaque per-account client storage scope (`P0-07`, `P1-06`, `P1-08`).
 * Never reveals `userId`, `username`, or `reviewer_user_id`.
 */
export function opaqueAccountScope(userId: string): string {
  return createHash("sha256").update(`ps-account-scope-v1:${userId}`).digest("hex").slice(0, 16);
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return tryDecodeURIComponent(rest.join("="));
  }
  return null;
}

export function readSessionToken(request: Request): string | null {
  if (request.headers.has("authorization")) return null;
  return readCookie(request.headers.get("cookie"), SESSION_COOKIE);
}

/** 03 §4 — writes must always verify the session against the database. */
export async function getSessionActor(
  client: LibsqlClient,
  token: string | null,
  now = new Date(),
  kind: "web" | "device" = "web",
): Promise<SessionActor | null> {
  if (!token) return null;
  const result = await client.execute({
    sql: `SELECT u.id AS id, u.username AS username, u.role AS role, u.status AS status, u.is_active AS is_active
            FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ? AND s.session_kind = ? AND s.expires_at > ?
             AND (s.parent_session_id IS NULL OR EXISTS (
               SELECT 1 FROM sessions parent
               WHERE parent.id = s.parent_session_id AND parent.user_id = s.user_id
                 AND parent.session_kind = 'device' AND parent.expires_at > ?
             ))`,
    args: [hashSessionToken(token, kind), kind, now.toISOString(), now.toISOString()],
  });
  const row = result.rows[0];
  if (!row || row["status"] !== "active" || Number(row["is_active"] ?? 0) !== 1) return null;
  return {
    id: String(row["id"]),
    username: String(row["username"]),
    role: String(row["role"]) as UserRole,
    status: "active",
  };
}

export async function resolveActor(
  client: LibsqlClient,
  request: Request,
): Promise<SessionActor | null> {
  return getSessionActor(client, readSessionToken(request));
}

export function isStaff(actor: SessionActor | null): boolean {
  return actor?.role === "admin" || actor?.role === "curator";
}
