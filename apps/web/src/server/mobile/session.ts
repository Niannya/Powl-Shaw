import { getDatabase, type LibsqlClient } from "../db";
import { withWriteTransaction } from "../auth/identity";
import { enforceActionRateLimit } from "../auth/rate-limit";
import { getSessionActor, hashSessionToken, opaqueAccountScope } from "../auth/session";
import { persistSession, prepareSession } from "../auth/session-store";
import { randomUrlSafeToken } from "../auth/tokens";
import { privateJson } from "../http/private-response";

const SESSION_CODE_RATE_LIMIT = 60;
const SESSION_CODE_RATE_WINDOW_MS = 60_000;
const MAX_ACTIVE_UNREDEEMED_CODES = 5;

export class MobileSessionCodeRateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super("rate_limited");
    this.name = "MobileSessionCodeRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export async function pruneExpiredCodes(client: LibsqlClient, now: Date, limit: 8 | 500 = 500) {
  const result = await client.execute({
    sql: `DELETE FROM mobile_session_codes WHERE code_hash IN (
      SELECT code_hash FROM mobile_session_codes INDEXED BY idx_mobile_codes_expires
      WHERE expires_at <= ? ORDER BY expires_at LIMIT ?
    )`,
    args: [now.toISOString(), limit],
  });
  return result.rowsAffected;
}

export async function issueCode(
  client: LibsqlClient,
  userId: string,
  deviceLabel: string,
  now = new Date(),
) {
  return withWriteTransaction(client, async (tx) => {
    const db = tx as unknown as LibsqlClient;
    await pruneExpiredCodes(db, now, 8);
    const limited = await enforceActionRateLimit(db, {
      scopeKey: `mobile_session_code:${userId}`,
      actionType: "mobile_session_code",
      limit: SESSION_CODE_RATE_LIMIT,
      windowMs: SESSION_CODE_RATE_WINDOW_MS,
      now,
    });
    if (!limited.allowed) throw new MobileSessionCodeRateLimitError(limited.retryAfterSeconds);

    const stamp = now.toISOString();
    const active = await tx.execute({
      sql: `SELECT COUNT(*) AS active_count
            FROM mobile_session_codes
            WHERE user_id=? AND consumed_at IS NULL AND expires_at>?`,
      args: [userId, stamp],
    });
    const activeCount = Number(active.rows[0]?.["active_count"] ?? 0);
    const excess = Math.max(0, activeCount - MAX_ACTIVE_UNREDEEMED_CODES + 1);
    if (excess > 0) {
      await tx.execute({
        sql: `DELETE FROM mobile_session_codes WHERE code_hash IN (
          SELECT code_hash FROM mobile_session_codes
          WHERE user_id=? AND consumed_at IS NULL AND expires_at>?
          ORDER BY created_at ASC, code_hash ASC LIMIT ?
        )`,
        args: [userId, stamp, excess],
      });
    }

    const code = randomUrlSafeToken();
    const expiresAt = new Date(now.getTime() + 30_000).toISOString();
    await tx.execute({
      sql: `INSERT INTO mobile_session_codes(code_hash,user_id,device_label,expires_at,created_at)
 VALUES(?,?,?,?,?)`,
      args: [hashSessionToken(code), userId, deviceLabel, expiresAt, stamp],
    });
    return { code, expiresAt };
  });
}

export async function exchangeCode(client: LibsqlClient, code: string) {
  return withWriteTransaction(client, async (tx) => {
    const now = new Date();
    const result = await tx.execute({
      sql: `UPDATE mobile_session_codes SET consumed_at=?
 WHERE code_hash=? AND consumed_at IS NULL AND expires_at>?
 AND EXISTS(SELECT 1 FROM users u WHERE u.id=mobile_session_codes.user_id AND u.status='active' AND u.is_active=1)
 RETURNING user_id`,
      args: [now.toISOString(), hashSessionToken(code), now.toISOString()],
    });
    if (!result.rows[0]) return null;
    const userId = String(result.rows[0]["user_id"]);
    const session = prepareSession(now);
    await persistSession(tx, userId, session, now, { kind: "device" });
    const ownedAuthors = await tx.execute({
      sql: "SELECT slug FROM authors WHERE claimed_by_user_id=? ORDER BY slug ASC",
      args: [userId],
    });
    return {
      tokenType: "Bearer",
      token: session.token,
      expiresAt: session.expiresAt.toISOString(),
      accountScope: opaqueAccountScope(userId),
      ownedAuthorSlugs: ownedAuthors.rows.map((row) => String(row["slug"])),
    };
  });
}

export function unauthorized() {
  return privateJson({ error: "unauthorized" }, 401);
}
export function invalidInput() {
  return privateJson({ error: "invalid_input" }, 400);
}

export async function withDevice(
  request: Request,
  handle: (client: LibsqlClient, userId: string, token: string) => Promise<Response>,
) {
  if (request.headers.has("cookie")) return unauthorized();
  const token = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return unauthorized();
  const { client } = await getDatabase();
  const actor = await getSessionActor(client, token, new Date(), "device");
  if (!actor) return unauthorized();
  return handle(client, actor.id, token);
}
