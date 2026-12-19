/**
 * 01 §4 R5 — two-layer login rate limiting plus the shared UGC action limiter.
 *
 * `auth_rate_limits` is keyed by:
 *   - `user_ip:<username>:<ip_sha256>` (5 failures / 15 min → 15 min lock)
 *   - `ip:<ip_sha256>`                  (20 failures / 15 min → 15 min lock)
 * A per-username key alone intentionally never exists: it would let an attacker
 * lock a real administrator out of their own account (01 §4 R5).
 *
 * `action_rate_limits` reuses the same conditional-upsert shape as the P1
 * upload presigner so a single SQL statement is the whole gate.
 */
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { UNTRUSTED_IP_HASH } from "./tokens";

export const AUTH_WINDOW_MS = 15 * 60 * 1000;
export const AUTH_LOCK_MS = 15 * 60 * 1000;

export interface AuthLimiterPolicy {
  limit: number;
  windowMs: number;
  lockMs: number;
}

export const AUTH_USER_IP_POLICY: AuthLimiterPolicy = Object.freeze({
  limit: 5,
  windowMs: AUTH_WINDOW_MS,
  lockMs: AUTH_LOCK_MS,
});
export const AUTH_IP_POLICY: AuthLimiterPolicy = Object.freeze({
  limit: 20,
  windowMs: AUTH_WINDOW_MS,
  lockMs: AUTH_LOCK_MS,
});
/**
 * M14 — when the deployment cannot prove the client IP, all requests share the
 * single `untrusted` bucket. A 20/15min global cap would let an attacker lock
 * the whole site out of sign-in, so the degraded bucket is a wider backstop:
 * the per-account layer (5/15min) still pins targeted accounts, while one
 * attacker can never exhaust the shared bucket quickly enough to lock everyone
 * out. Trusted-platform deployments keep the strict 20/15min layer.
 */
export const AUTH_UNTRUSTED_IP_POLICY: AuthLimiterPolicy = Object.freeze({
  limit: 100,
  windowMs: AUTH_WINDOW_MS,
  lockMs: AUTH_LOCK_MS,
});

function ipLayerPolicy(ipHash: string): AuthLimiterPolicy {
  return ipHash === UNTRUSTED_IP_HASH ? AUTH_UNTRUSTED_IP_POLICY : AUTH_IP_POLICY;
}

export interface AuthAttemptContext {
  username: string;
  ipHash: string;
  now?: Date;
}

export interface AuthRateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  lockedScopes: string[];
}

export function authScopeKeys(input: Pick<AuthAttemptContext, "username" | "ipHash">): {
  userIp: string;
  ip: string;
} {
  const username = input.username.trim().toLowerCase();
  return {
    userIp: `user_ip:${username}:${input.ipHash}`,
    ip: `ip:${input.ipHash}`,
  };
}

async function lockedUntil(client: LibsqlClient, scopeKey: string): Promise<string | null> {
  const result = await client.execute({
    sql: "SELECT locked_until FROM auth_rate_limits WHERE scope_key = ? LIMIT 1",
    args: [scopeKey],
  });
  const value = result.rows[0]?.["locked_until"];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function retrySeconds(lockedUntilIso: string, now: Date): number {
  const until = Date.parse(lockedUntilIso);
  if (!Number.isFinite(until)) return 0;
  return Math.max(0, Math.ceil((until - now.getTime()) / 1000));
}

/** Read-only preflight; must not mutate counters. */
export async function checkAuthRateLimit(
  client: LibsqlClient,
  context: AuthAttemptContext,
): Promise<AuthRateLimitDecision> {
  const now = context.now ?? new Date();
  const keys = authScopeKeys(context);
  const lockedScopes: string[] = [];
  let retryAfterSeconds = 0;
  for (const scopeKey of [keys.userIp, keys.ip]) {
    const until = await lockedUntil(client, scopeKey);
    if (until === null) continue;
    const seconds = retrySeconds(until, now);
    if (seconds > 0) {
      lockedScopes.push(scopeKey);
      retryAfterSeconds = Math.max(retryAfterSeconds, seconds);
    }
  }
  return { allowed: lockedScopes.length === 0, retryAfterSeconds, lockedScopes };
}

interface CounterPolicy {
  scopeKey: string;
  policy: AuthLimiterPolicy;
}

async function bumpCounter(
  client: LibsqlClient,
  { scopeKey, policy }: CounterPolicy,
  now: Date,
): Promise<void> {
  const stamp = now.toISOString();
  const cutoff = new Date(now.getTime() - policy.windowMs).toISOString();
  const lockUntil = new Date(now.getTime() + policy.lockMs).toISOString();
  await client.execute({
    sql: `INSERT INTO auth_rate_limits (scope_key, failure_count, window_started_at, locked_until, updated_at)
          VALUES (?, 1, ?, NULL, ?)
          ON CONFLICT(scope_key) DO UPDATE SET
            failure_count = CASE
              WHEN auth_rate_limits.window_started_at <= ? THEN 1
              ELSE auth_rate_limits.failure_count + 1 END,
            window_started_at = CASE
              WHEN auth_rate_limits.window_started_at <= ? THEN excluded.window_started_at
              ELSE auth_rate_limits.window_started_at END,
            locked_until = CASE
              WHEN auth_rate_limits.locked_until IS NOT NULL
                   AND auth_rate_limits.locked_until > excluded.updated_at
                THEN auth_rate_limits.locked_until
              WHEN auth_rate_limits.window_started_at <= ? THEN NULL
              WHEN auth_rate_limits.failure_count + 1 >= ? THEN ?
              ELSE NULL END,
            updated_at = excluded.updated_at`,
    args: [scopeKey, stamp, stamp, cutoff, cutoff, cutoff, policy.limit, lockUntil, stamp],
  });
}

/** Records one failed login/reset/change attempt against both layers. */
export async function recordAuthFailure(
  client: LibsqlClient,
  context: AuthAttemptContext,
): Promise<void> {
  const now = context.now ?? new Date();
  const keys = authScopeKeys(context);
  await bumpCounter(client, { scopeKey: keys.userIp, policy: AUTH_USER_IP_POLICY }, now);
  await bumpCounter(client, { scopeKey: keys.ip, policy: ipLayerPolicy(context.ipHash) }, now);
}

/**
 * A successful login clears the per-account layer only. The IP layer keeps
 * counting so distributed password spraying cannot reset it with one success.
 */
export async function clearAuthFailures(
  client: LibsqlClient,
  context: Pick<AuthAttemptContext, "username" | "ipHash">,
): Promise<void> {
  const keys = authScopeKeys(context);
  await client.execute({
    sql: "DELETE FROM auth_rate_limits WHERE scope_key = ?",
    args: [keys.userIp],
  });
}

export interface ActionRateLimitInput {
  /** Full namespace, e.g. `work_save:<userId>` or `work_comment:<userId>`. */
  scopeKey: string;
  actionType: string;
  limit: number;
  windowMs: number;
  now?: Date;
}

export interface ActionRateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

/** One conditional upsert; `rowsAffected === 0` means the window is exhausted. */
export async function enforceActionRateLimit(
  client: LibsqlClient,
  input: ActionRateLimitInput,
): Promise<ActionRateLimitDecision> {
  const now = input.now ?? new Date();
  const stamp = now.toISOString();
  const expiresAt = new Date(now.getTime() + input.windowMs).toISOString();
  const result = await client.execute({
    sql: `INSERT INTO action_rate_limits (scope_key, action_type, hit_count, window_started_at, expires_at, updated_at)
          VALUES (?, ?, 1, ?, ?, ?)
          ON CONFLICT(scope_key) DO UPDATE SET
            hit_count = CASE WHEN expires_at <= excluded.updated_at THEN 1 ELSE hit_count + 1 END,
            window_started_at = CASE WHEN expires_at <= excluded.updated_at THEN excluded.window_started_at ELSE window_started_at END,
            expires_at = CASE WHEN expires_at <= excluded.updated_at THEN excluded.expires_at ELSE expires_at END,
            updated_at = excluded.updated_at
          WHERE expires_at <= excluded.updated_at OR hit_count < ?`,
    args: [input.scopeKey, input.actionType, stamp, expiresAt, stamp, input.limit],
  });
  if (result.rowsAffected === 1) return { allowed: true, retryAfterSeconds: 0 };

  const current = await client.execute({
    sql: "SELECT expires_at FROM action_rate_limits WHERE scope_key = ? LIMIT 1",
    args: [input.scopeKey],
  });
  const expires = String(current.rows[0]?.["expires_at"] ?? "");
  const remaining = Date.parse(expires);
  return {
    allowed: false,
    retryAfterSeconds: Number.isFinite(remaining)
      ? Math.max(1, Math.ceil((remaining - now.getTime()) / 1000))
      : 1,
  };
}

export interface ActionPolicy {
  limit: number;
  windowMs: number;
}

const minutes = (value: number): number => value * 60 * 1000;

/** 01 §4 R5 — shared presets; routes may narrow but never widen them silently. */
export const ACTION_POLICIES: Readonly<Record<string, ActionPolicy>> = Object.freeze({
  auth_register: { limit: 5, windowMs: minutes(60) },
  // M14 — shared (untrusted-IP) variants keep a single attacker from
  // exhausting the whole deployment's registration/reset quota.
  auth_register_untrusted: { limit: 30, windowMs: minutes(60) },
  auth_login: { limit: 20, windowMs: minutes(15) },
  auth_reset: { limit: 5, windowMs: minutes(15) },
  auth_reset_untrusted: { limit: 60, windowMs: minutes(15) },
  auth_change_password: { limit: 5, windowMs: minutes(15) },
  work_save: { limit: 120, windowMs: minutes(10) },
  work_publish: { limit: 20, windowMs: minutes(10) },
  work_withdraw: { limit: 5, windowMs: minutes(15) },
  work_mark: { limit: 60, windowMs: minutes(10) },
  work_comment: { limit: 30, windowMs: minutes(10) },
  work_preview: { limit: 120, windowMs: minutes(5) },
  claim_submit: { limit: 5, windowMs: minutes(60) },
  author_profile_update: { limit: 15, windowMs: minutes(10) },
  avatar_upload: { limit: 8, windowMs: minutes(10) },
  pen_name_write: { limit: 20, windowMs: minutes(10) },
  rss_token_rotate: { limit: 10, windowMs: minutes(15) },
  bookmark_write: { limit: 60, windowMs: minutes(10) },
  reading_bubble_reveal: { limit: 60, windowMs: minutes(10) },
  askbox_submit: { limit: 30, windowMs: minutes(10) },
  askbox_submit_target: { limit: 15, windowMs: minutes(10) },
  askbox_reply: { limit: 30, windowMs: minutes(10) },
  // 08 §4 R1 — salon write paths (posting is the scarce action; edits/replies/deletes are looser).
  salon_post: { limit: 10, windowMs: minutes(10) },
  salon_post_update: { limit: 30, windowMs: minutes(10) },
  salon_reply: { limit: 30, windowMs: minutes(10) },
  salon_delete: { limit: 20, windowMs: minutes(10) },
  // 06 §6 — review writes share `action_rate_limits`; the review body, the
  // second toggle and the single postscript each get their own namespace so a
  // vote farmer cannot launder attempts across surfaces.
  review_write: { limit: 20, windowMs: minutes(10) },
  review_second: { limit: 60, windowMs: minutes(10) },
  postscript_create: { limit: 20, windowMs: minutes(10) },
});

export function policyForAction(actionType: string): ActionPolicy {
  return ACTION_POLICIES[actionType] ?? { limit: 30, windowMs: minutes(10) };
}

/** Convenience wrapper: `<actionType>:<actorKey>` scope with the preset policy. */
export async function enforceNamedAction(
  client: LibsqlClient,
  actionType: string,
  actorKey: string,
  now: Date = new Date(),
): Promise<ActionRateLimitDecision> {
  const policy = policyForAction(actionType);
  return enforceActionRateLimit(client, {
    scopeKey: `${actionType}:${actorKey}`,
    actionType,
    limit: policy.limit,
    windowMs: policy.windowMs,
    now,
  });
}
