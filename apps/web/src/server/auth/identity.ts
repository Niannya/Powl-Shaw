/**
 * 03 §4 R1 — account lifecycle: invite registration, login, password change,
 * 15-minute one-time reset codes and the suspended/deactivated soft deletion.
 *
 * All multi-row mutations run in a single short write transaction so a ban can
 * never leave a live session, a pending claim or a reset token behind.
 */
import { randomUUID } from "node:crypto";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import {
  cacheTag,
  changePasswordInputSchema,
  loginInputSchema,
  registerWithInviteInputSchema,
  resetPasswordInputSchema,
} from "@powlshaw/contracts";
import { mergePendingTagsWithOverflowInTransaction } from "../cache/pending-tags.ts";
import { recordAdminAuditLog } from "../admin/audit.ts";
import { isAuthorPathReserved, RESERVED_AUTHOR_SLUGS } from "./profile-shared.ts";
import { narrowWorkDependentsInTransaction } from "../works/audience-restriction.ts";
import { hashPassword, isAcceptablePassword, verifyPassword } from "./password";
import {
  checkAuthRateLimit,
  clearAuthFailures,
  enforceNamedAction,
  recordAuthFailure,
} from "./rate-limit";
import {
  createSession,
  persistSession,
  prepareSession,
  type IssuedSession,
  type DeviceSessionOptions,
} from "./session-store";
import {
  RESET_CODE_TTL_MS,
  UNTRUSTED_IP_HASH,
  constantTimeStringEqual,
  generateResetCode,
  hashResetCode,
  sha256Hex,
} from "./tokens";

type Executor = Pick<LibsqlClient, "execute">;
type WriteTransaction = Executor &
  Pick<Awaited<ReturnType<LibsqlClient["transaction"]>>, "batch" | "commit" | "rollback">;

export type IdentityErrorCode =
  | "invalid_input"
  | "invite_invalid"
  | "username_taken"
  | "author_slug_taken"
  | "invalid_credentials"
  | "rate_limited"
  | "account_inactive"
  | "reset_token_invalid"
  | "password_unchanged"
  | "not_found"
  | "forbidden"
  | "last_admin_protected";

export interface IdentityFailure {
  ok: false;
  code: IdentityErrorCode;
  status: 400 | 401 | 403 | 404 | 409 | 429;
  retryAfterSeconds?: number;
}

export type IdentityResult<T> = ({ ok: true } & T) | IdentityFailure;

export interface AuthAttemptContext {
  device?: DeviceSessionOptions;
  ipHash: string;
  now?: Date;
}

export interface RegisteredAccount {
  userId: string;
  username: string;
  authorId: string;
  authorSlug: string;
  session: IssuedSession;
}

// A scoped client lets domain services join an outer receipt transaction.
// Only execute and batch are exposed. The owner alone commits or rolls back.
type AfterCommit = (effect: () => Promise<void>) => void;
const activeWrites = new WeakMap<
  LibsqlClient,
  { tx: WriteTransaction; afterCommit: AfterCommit }
>();
function scopedClient(tx: WriteTransaction, afterCommit: AfterCommit) {
  const scoped = { execute: tx.execute.bind(tx), batch: tx.batch.bind(tx) } as LibsqlClient;
  activeWrites.set(scoped, { tx, afterCommit });
  return scoped;
}
export function withScopedWrite<T>(
  client: LibsqlClient,
  work: (scoped: LibsqlClient) => Promise<T>,
) {
  return withWriteTransaction(client, (tx, afterCommit) => work(scopedClient(tx, afterCommit)));
}

// For staged uploads, allow a receipt to join the domain's own CAS. Storage
// preparation and post-commit cleanup must run outside the database write lock.
const commitHooks = new WeakMap<LibsqlClient, (db: LibsqlClient) => Promise<void>>();
export function withCommitHook(client: LibsqlClient, hook: (db: LibsqlClient) => Promise<void>) {
  const scoped = {
    execute: client.execute.bind(client),
    transaction: client.transaction.bind(client),
  } as LibsqlClient;
  commitHooks.set(scoped, hook);
  return scoped;
}

export async function withWriteTransaction<T>(
  client: LibsqlClient,
  work: (tx: WriteTransaction, afterCommit: AfterCommit) => Promise<T>,
): Promise<T> {
  const active = activeWrites.get(client);
  if (active) return work(active.tx, active.afterCommit);
  const tx = (await client.transaction("write")) as WriteTransaction;
  const effects: Array<() => Promise<void>> = [];
  const afterCommit: AfterCommit = (effect) => effects.push(effect);
  let value: T;
  try {
    value = await work(tx, afterCommit);
    const hook = commitHooks.get(client);
    if (hook && value !== null) await hook(scopedClient(tx, afterCommit));
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
  // Only the outer owner reaches this point. A failed effect cannot roll back a commit.
  for (const effect of effects) await effect();
  return value;
}

export function normalizeUsername(value: string): string {
  return value.trim().normalize("NFKC").toLowerCase();
}

/** Thrown inside the write transaction when the last active admin would be lost. */
class ProfilePathTaken extends Error {}
class MemberForbiddenError extends Error {}
class LastAdminProtectedError extends Error {}

function failure(
  code: IdentityErrorCode,
  status: IdentityFailure["status"],
  retryAfterSeconds?: number,
): IdentityFailure {
  return retryAfterSeconds === undefined
    ? { ok: false, code, status }
    : { ok: false, code, status, retryAfterSeconds };
}

function isUniqueViolation(error: unknown, target: string): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed/i.test(message) && message.includes(target);
}

export interface UserCredentialRow {
  id: string;
  username: string;
  password_hash: string;
  role: "member" | "curator" | "admin";
  status: "active" | "suspended" | "deactivated";
  is_active: number;
}

export async function findUserByUsername(
  client: Executor,
  username: string,
): Promise<UserCredentialRow | null> {
  const result = await client.execute({
    sql: `SELECT id, username, password_hash, role, status, is_active
            FROM users WHERE username = ? LIMIT 1`,
    args: [normalizeUsername(username)],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: String(row["id"]),
    username: String(row["username"]),
    password_hash: String(row["password_hash"]),
    role: String(row["role"]) as UserCredentialRow["role"],
    status: String(row["status"]) as UserCredentialRow["status"],
    is_active: Number(row["is_active"]),
  };
}

/** A real scrypt digest so unknown usernames cost the same as known ones. */
let dummyDigest: Promise<string> | null = null;
async function dummyPasswordHash(): Promise<string> {
  dummyDigest ??= hashPassword("powlshaw-timing-equalizer");
  return dummyDigest;
}

export interface RegisterOptions extends AuthAttemptContext {
  /** Test seam; production uses the schema default. */
  now?: Date;
}

export async function registerWithInvite(
  client: LibsqlClient,
  rawInput: unknown,
  context: RegisterOptions,
): Promise<IdentityResult<RegisteredAccount>> {
  const parsed = registerWithInviteInputSchema.safeParse(rawInput);
  if (!parsed.success) return failure("invalid_input", 400);
  const input = parsed.data;
  if (!isAcceptablePassword(input.password)) return failure("invalid_input", 400);
  const now = context.now ?? new Date();
  const actionLimit = await enforceNamedAction(
    client,
    context.ipHash === UNTRUSTED_IP_HASH ? "auth_register_untrusted" : "auth_register",
    `ip:${context.ipHash}`,
    now,
  );
  if (!actionLimit.allowed) return failure("rate_limited", 429, actionLimit.retryAfterSeconds);
  const username = normalizeUsername(input.username);
  const nowIso = now.toISOString();

  if (RESERVED_AUTHOR_SLUGS.has(username) || (await findUserByUsername(client, username)))
    return failure("username_taken", 409);
  const authorSlug = input.initialAuthorSlug.trim().toLowerCase();
  if (RESERVED_AUTHOR_SLUGS.has(authorSlug) || (await isAuthorPathReserved(client, authorSlug))) {
    return failure("author_slug_taken", 409);
  }

  const passwordHash = await hashPassword(input.password);
  const userId = randomUUID();
  const authorId = randomUUID();
  const preparedSession = prepareSession(now);
  try {
    const result = await withWriteTransaction(client, async (tx) => {
      const redeemed = await tx.execute({
        sql: `UPDATE invite_codes
                 SET used_count = used_count + 1
               WHERE code = ?
                 AND used_count < max_uses
                 AND (expires_at IS NULL OR expires_at > ?)`,
        args: [input.inviteCode.trim(), nowIso],
      });
      if (redeemed.rowsAffected !== 1) return null;

      // The account route and historical author redirects share /authors/.
      const reserved = await tx.execute({
        sql: `SELECT slug AS path FROM authors WHERE slug=?
              UNION ALL SELECT public_profile_slug FROM users WHERE public_profile_slug IN (?,?)
              UNION ALL SELECT value FROM users,json_each(profile_merged_slugs_json) WHERE value IN (?,?) LIMIT 1`,
        args: [username, username, authorSlug, username, authorSlug],
      });
      if (reserved.rows.length) throw new ProfilePathTaken(String(reserved.rows[0]?.["path"]));
      await tx.execute({
        sql: `INSERT INTO users (id, username, password_hash, role, status, is_active, created_at)
              VALUES (?, ?, ?, 'member', 'active', 1, ?)`,
        args: [userId, username, passwordHash, nowIso],
      });
      await tx.execute({
        sql: `INSERT INTO authors
                (id, slug, display_name, bio_markdown, claimed_by_user_id, is_claimable,
                 link_visibility, allow_robots_index, askbox_enabled, askbox_allow_anonymous,
                 inbox_rss_token_hash, created_at)
              VALUES (?, ?, ?, '', ?, 0, 'public_grouped', 0, 1, 1, NULL, ?)`,
        args: [authorId, authorSlug, input.initialDisplayName.trim(), userId, nowIso],
      });
      await tx.execute({
        sql: "UPDATE users SET public_profile_slug = username, profile_nickname = ? WHERE id = ?",
        args: [input.initialDisplayName.trim(), userId],
      });
      await persistSession(tx, userId, preparedSession, now, context.device);
      return { userId, authorId };
    });
    if (!result) return failure("invite_invalid", 400);
  } catch (error) {
    if (error instanceof ProfilePathTaken)
      return failure(error.message === username ? "username_taken" : "author_slug_taken", 409);
    if (isUniqueViolation(error, "users.username")) return failure("username_taken", 409);
    if (isUniqueViolation(error, "authors.slug")) return failure("author_slug_taken", 409);
    throw error;
  }

  return {
    ok: true,
    userId,
    username,
    authorId,
    authorSlug,
    session: preparedSession,
  };
}

export interface LoggedInAccount {
  actor: { id: string; username: string; role: UserCredentialRow["role"] };
  session: IssuedSession;
}

export async function login(
  client: LibsqlClient,
  rawInput: unknown,
  context: AuthAttemptContext,
): Promise<IdentityResult<LoggedInAccount>> {
  const parsed = loginInputSchema.safeParse(rawInput);
  if (!parsed.success) return failure("invalid_input", 400);
  const username = normalizeUsername(parsed.data.username);
  const now = context.now ?? new Date();
  const limit = await checkAuthRateLimit(client, {
    username,
    ipHash: context.ipHash,
    now,
  });
  if (!limit.allowed) {
    return failure("rate_limited", 429, limit.retryAfterSeconds);
  }

  const user = await findUserByUsername(client, username);
  const digest = user?.password_hash ?? (await dummyPasswordHash());
  const valid = await verifyPassword(digest, parsed.data.password);
  if (!user || !valid) {
    await recordAuthFailure(client, { username, ipHash: context.ipHash, now });
    return failure("invalid_credentials", 401);
  }
  if (user.status !== "active" || user.is_active !== 1) {
    await recordAuthFailure(client, { username, ipHash: context.ipHash, now });
    return failure("account_inactive", 403);
  }

  await clearAuthFailures(client, { username, ipHash: context.ipHash });
  const session = context.device
    ? await withWriteTransaction(client, async (tx) => {
        const unchanged = await tx.execute({
          sql: "SELECT 1 FROM users WHERE id=? AND password_hash=? AND status='active' AND is_active=1",
          args: [user.id, digest],
        });
        if (!unchanged.rows.length) return null;
        const issued = prepareSession(now);
        await persistSession(tx, user.id, issued, now, context.device);
        return issued;
      })
    : await createSession(client, user.id, now);
  if (!session) return failure("invalid_credentials", 401);
  return {
    ok: true,
    actor: { id: user.id, username: user.username, role: user.role },
    session,
  };
}

export async function logout(client: LibsqlClient, token: string | null): Promise<void> {
  if (!token) return;
  await client.execute({
    sql: "DELETE FROM sessions WHERE token_hash = ?",
    args: [sha256Hex(token)],
  });
}

export interface ChangePasswordInput {
  device?: DeviceSessionOptions;
  userId: string;
  currentToken: string | null;
  currentPassword: string;
  newPassword: string;
  ipHash: string;
  now?: Date;
}

export async function changePassword(
  client: LibsqlClient,
  rawInput: unknown,
  context: ChangePasswordInput,
): Promise<IdentityResult<{ userId: string; session: IssuedSession }>> {
  const parsed = changePasswordInputSchema.safeParse(rawInput);
  if (!parsed.success) return failure("invalid_input", 400);
  if (!isAcceptablePassword(parsed.data.newPassword)) return failure("invalid_input", 400);
  const now = context.now ?? new Date();
  const result = await client.execute({
    sql: "SELECT id, username, password_hash FROM users WHERE id = ? LIMIT 1",
    args: [context.userId],
  });
  const row = result.rows[0];
  if (!row) return failure("not_found", 404);
  const username = normalizeUsername(String(row["username"]));

  const limit = await checkAuthRateLimit(client, {
    username,
    ipHash: context.ipHash,
    now,
  });
  if (!limit.allowed) return failure("rate_limited", 429, limit.retryAfterSeconds);

  const stored = String(row["password_hash"]);
  const valid = await verifyPassword(stored, parsed.data.currentPassword);
  if (!valid) {
    await recordAuthFailure(client, { username, ipHash: context.ipHash, now });
    return failure("invalid_credentials", 401);
  }
  if (parsed.data.newPassword === parsed.data.currentPassword) {
    return failure("password_unchanged", 400);
  }
  const newHash = await hashPassword(parsed.data.newPassword);
  const rotatedSession = prepareSession(now);
  const changed = await withWriteTransaction(client, async (tx) => {
    const result = await tx.execute({
      sql: "UPDATE users SET password_hash = ? WHERE id = ? AND password_hash=? AND status='active' AND is_active=1",
      args: [newHash, context.userId, stored],
    });
    if (!result.rowsAffected) return false;
    // Revoke every existing session (including the pre-change token) and issue a rotated session atomically.
    await tx.execute({
      sql: "DELETE FROM sessions WHERE user_id = ?",
      args: [context.userId],
    });
    await persistSession(tx, context.userId, rotatedSession, now, context.device);
    return true;
  });
  if (!changed) return failure("invalid_credentials", 401);
  await clearAuthFailures(client, { username, ipHash: context.ipHash });
  return { ok: true, userId: context.userId, session: rotatedSession };
}

export interface IssuedResetCode {
  code: string;
  expiresAt: string;
}

/** Admin-only: mint a 12-character one-time reset code valid for 15 minutes. */
export async function issuePasswordResetCode(
  client: Executor,
  username: string,
  now: Date = new Date(),
): Promise<IdentityResult<{ userId: string; code: string; expiresAt: string }>> {
  const user = await findUserByUsername(client, username);
  if (!user) return failure("not_found", 404);
  if (user.status !== "active") return failure("account_inactive", 403);
  const code = generateResetCode();
  const expiresAt = new Date(now.getTime() + RESET_CODE_TTL_MS).toISOString();
  await client.execute({
    sql: "UPDATE users SET reset_token_hash = ?, reset_expires_at = ? WHERE id = ?",
    args: [hashResetCode(code), expiresAt, user.id],
  });
  return { ok: true, userId: user.id, code, expiresAt };
}

export async function resetPassword(
  client: LibsqlClient,
  rawInput: unknown,
  context: AuthAttemptContext,
): Promise<IdentityResult<{ userId: string; session?: IssuedSession }>> {
  const parsed = resetPasswordInputSchema.safeParse(rawInput);
  if (!parsed.success) return failure("invalid_input", 400);
  if (!isAcceptablePassword(parsed.data.newPassword)) return failure("invalid_input", 400);
  const now = context.now ?? new Date();
  const actionLimit = await enforceNamedAction(
    client,
    context.ipHash === UNTRUSTED_IP_HASH ? "auth_reset_untrusted" : "auth_reset",
    `ip:${context.ipHash}`,
    now,
  );
  if (!actionLimit.allowed) return failure("rate_limited", 429, actionLimit.retryAfterSeconds);
  const username = normalizeUsername(parsed.data.username);
  const limit = await checkAuthRateLimit(client, {
    username,
    ipHash: context.ipHash,
    now,
  });
  if (!limit.allowed) return failure("rate_limited", 429, limit.retryAfterSeconds);

  const result = await client.execute({
    sql: `SELECT id, status, is_active, password_hash, reset_token_hash, reset_expires_at
            FROM users WHERE username = ? LIMIT 1`,
    args: [username],
  });
  const row = result.rows[0];
  const expectedHash = typeof row?.["reset_token_hash"] === "string" ? row["reset_token_hash"] : "";
  const expiresAt = typeof row?.["reset_expires_at"] === "string" ? row["reset_expires_at"] : "";
  const submittedHash = hashResetCode(parsed.data.resetToken);
  const expiry = Date.parse(expiresAt);
  const tokenValid =
    row !== undefined &&
    expectedHash.length > 0 &&
    Number.isFinite(expiry) &&
    expiry > now.getTime() &&
    constantTimeStringEqual(expectedHash, submittedHash);
  if (!tokenValid) {
    await recordAuthFailure(client, { username, ipHash: context.ipHash, now });
    return failure("reset_token_invalid", 400);
  }
  if (String(row["status"]) !== "active" || Number(row["is_active"] ?? 0) !== 1) {
    return failure("account_inactive", 403);
  }

  const userId = String(row["id"]);
  const newHash = await hashPassword(parsed.data.newPassword);
  const session = context.device ? prepareSession(now) : undefined;
  const consumed = await withWriteTransaction(client, async (tx) => {
    // Single-use is enforced with a compare-and-set on the digest + active account check.
    const claimedCode = await tx.execute({
      sql: `UPDATE users
               SET reset_token_hash = NULL, reset_expires_at = NULL
             WHERE id = ? AND reset_token_hash = ? AND status = 'active' AND is_active = 1`,
      args: [userId, expectedHash],
    });
    if (claimedCode.rowsAffected !== 1) return false;
    await tx.execute({
      sql: "UPDATE users SET password_hash = ? WHERE id = ?",
      args: [newHash, userId],
    });
    await tx.execute({ sql: "DELETE FROM sessions WHERE user_id = ?", args: [userId] });
    if (session) await persistSession(tx, userId, session, now, context.device);
    return true;
  });
  if (!consumed) return failure("reset_token_invalid", 400);
  await clearAuthFailures(client, { username, ipHash: context.ipHash });
  return { ok: true, userId, ...(session ? { session } : {}) };
}

export interface StatusChangeSummary {
  userId: string;
  status: "active" | "suspended" | "deactivated";
  revokedSessions: number;
  rejectedClaims: number;
  anonymizedAuthors: number;
  demotedWorks: number;
}

/**
 * 03 §4 R1 — one transaction for status, sessions, tokens, RSS keys, pending
 * claims and (for deactivation) the author/works anonymisation.
 */
export async function updateUserStatus(
  client: LibsqlClient,
  input: {
    targetUserId: string;
    status: "active" | "suspended" | "deactivated";
    role?: "member" | "curator" | "admin" | undefined;
    requirePreReview?: boolean | undefined;
    actorId: string;
    now?: Date;
  },
): Promise<IdentityResult<StatusChangeSummary>> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const existing = await client.execute({
    sql: "SELECT id, role, status, is_active FROM users WHERE id = ? LIMIT 1",
    args: [input.targetUserId],
  });
  const row = existing.rows[0];
  if (!row) return failure("not_found", 404);

  const currentStatus = String(row["status"]);
  const currentIsActive = Number(row["is_active"] ?? 0) === 1;
  const statusChanged =
    currentStatus !== input.status || currentIsActive !== (input.status === "active");
  const currentRole = String(row["role"]);
  const nextRole = input.role ?? currentRole;
  const nextPreReview =
    input.requirePreReview === undefined ? undefined : input.requirePreReview ? 1 : 0;

  let summary: StatusChangeSummary;
  try {
    summary = await withWriteTransaction(client, async (tx) => {
      const { canManageMember, isActiveAdmin } = await import("./management.ts");
      if (
        !(await canManageMember(tx, input.actorId, input.targetUserId)) ||
        (input.role !== undefined && !(await isActiveAdmin(tx, input.actorId)))
      )
        throw new MemberForbiddenError();
      if (currentRole === "admin" && (nextRole !== "admin" || input.status !== "active"))
        throw new LastAdminProtectedError();
      if (nextPreReview === undefined) {
        await tx.execute({
          sql: "UPDATE users SET status = ?, is_active = ?, role = ? WHERE id = ?",
          args: [input.status, input.status === "active" ? 1 : 0, nextRole, input.targetUserId],
        });
      } else {
        await tx.execute({
          sql: "UPDATE users SET status = ?, is_active = ?, role = ?, require_pre_review = ? WHERE id = ?",
          args: [
            input.status,
            input.status === "active" ? 1 : 0,
            nextRole,
            nextPreReview,
            input.targetUserId,
          ],
        });
      }

      let revokedSessions = 0;
      let rejectedClaimsCount = 0;
      if (input.status !== "active") {
        const sessions = await tx.execute({
          sql: "DELETE FROM sessions WHERE user_id = ?",
          args: [input.targetUserId],
        });
        revokedSessions = sessions.rowsAffected;
        await tx.execute({
          sql: `UPDATE users
                 SET reset_token_hash = NULL, reset_expires_at = NULL, inbox_rss_token_hash = NULL
               WHERE id = ?`,
          args: [input.targetUserId],
        });
        await tx.execute({
          sql: "UPDATE authors SET inbox_rss_token_hash = NULL WHERE claimed_by_user_id = ?",
          args: [input.targetUserId],
        });

        // Only reject pending claims when suspending or deactivating an account (never on active pre-review toggles).
        const pending = await tx.execute({
          sql: `SELECT pc.id AS id, pc.user_id AS user_id
                FROM pen_name_claims pc
                JOIN authors a ON a.id = pc.author_id
               WHERE pc.status = 'pending'
                 AND (pc.user_id = ? OR a.claimed_by_user_id = ?)`,
          args: [input.targetUserId, input.targetUserId],
        });
        rejectedClaimsCount = pending.rows.length;
        for (const claim of pending.rows) {
          await tx.execute({
            sql: `UPDATE pen_name_claims
                   SET status = 'rejected', reviewed_by_id = ?, reviewed_at = ?
                 WHERE id = ? AND status = 'pending'`,
            args: [input.actorId, nowIso, String(claim["id"])],
          });
          await tx.execute({
            sql: `INSERT INTO notifications
                  (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
                   target_id, target_url, excerpt, created_at, read_at)
                VALUES (?, ?, NULL, 'claim_decided', '系统', 'pen_name_claim', ?, '/desk/claims', ?, ?, NULL)`,
            args: [
              randomUUID(),
              String(claim["user_id"]),
              String(claim["id"]),
              "账号状态变更，认领申请已驳回",
              nowIso,
            ],
          });
        }
      }

      await recordAdminAuditLog(tx, {
        actorUserId: input.actorId,
        action: "user_status_update",
        targetType: "user",
        targetId: input.targetUserId,
        metadata: {
          previousStatus: currentStatus,
          status: input.status,
          role: nextRole,
          requirePreReview: input.requirePreReview ?? null,
        },
        createdAt: nowIso,
      });

      let anonymizedAuthors = 0;
      let demotedWorks = 0;
      if (input.status === "deactivated") {
        const related = await tx.execute({
          sql: `SELECT DISTINCT w.id, w.slug
                FROM works w JOIN work_authors wa ON wa.work_id = w.id
                JOIN authors a ON a.id = wa.author_id
               WHERE w.visibility IN ('published', 'members_only') AND a.claimed_by_user_id = ?`,
          args: [input.targetUserId],
        });
        const works = related.rows.map((work) => ({
          id: String(work["id"]),
          slug: String(work["slug"]),
        }));
        if (works.length > 0) {
          const demoted = await tx.execute({
            sql: `UPDATE works
                   SET visibility = 'members_only', version = version + 1, needs_search_reindex = 1
                 WHERE visibility = 'published' AND id IN (SELECT value FROM json_each(?))`,
            args: [JSON.stringify(works.map((work) => work.id))],
          });
          demotedWorks = demoted.rowsAffected;
        }
        // Reassert the dependent scope on already narrowed works too; older
        // records may still have published chapters or companion projections.
        const { cacheTags: workTags } = await narrowWorkDependentsInTransaction(
          tx,
          works,
          input.actorId,
          nowIso,
        );
        const anonymized = await tx.execute({
          sql: `UPDATE authors
                 SET bio_markdown = '', askbox_enabled = 0, askbox_allow_anonymous = 0,
                     claimed_by_user_id = NULL, inbox_rss_token_hash = NULL
               WHERE claimed_by_user_id = ?
               RETURNING slug`,
          args: [input.targetUserId],
        });
        anonymizedAuthors = anonymized.rows.length;
        // Profile anonymisation still needs invalidation with no published works.
        const cacheTags = new Set<string>([
          ...workTags,
          cacheTag.publicProfiles(),
          cacheTag.home(),
          cacheTag.prologue(),
          cacheTag.searchFacets(),
          cacheTag.wander(),
          cacheTag.feed(),
          cacheTag.reviewsIndex(),
        ]);
        for (const row of anonymized.rows) cacheTags.add(cacheTag.author(String(row["slug"])));
        await mergePendingTagsWithOverflowInTransaction(tx, [...cacheTags], now);
      } else if (statusChanged) {
        // Suspension/reactivation flips the public account profile's active
        // predicate without touching its row. Register the invalidation with
        // the status write so a failed cache call cannot replay the old page.
        await mergePendingTagsWithOverflowInTransaction(tx, [cacheTag.publicProfiles()], now);
      }

      return {
        userId: input.targetUserId,
        status: input.status,
        revokedSessions,
        rejectedClaims: rejectedClaimsCount,
        anonymizedAuthors,
        demotedWorks,
      } satisfies StatusChangeSummary;
    });
  } catch (error) {
    if (error instanceof MemberForbiddenError) return failure("forbidden", 403);
    if (error instanceof LastAdminProtectedError) return failure("last_admin_protected", 409);
    throw error;
  }
  return { ok: true, ...summary };
}
