/**
 * Staff work-author relationship management (`moderation` grant):
 * - Unbind a work credit from a claimed account (restoring it to unclaimed & claimable,
 *   reusing its original historical source pen when available)
 * - Rename an unclaimed byline without mutating unrelated works sharing the same author row
 * - Directly assign a work credit to an active user & pen name
 */
import { randomUUID } from "node:crypto";
import { cacheTag, type CacheTag } from "@powlshaw/contracts";
import type { LibsqlClient } from "../db/index.ts";
import { withWriteTransaction } from "../auth/identity.ts";
import { hasGrant } from "../auth/management.ts";
import { isAuthorPathReserved } from "../auth/profile-shared.ts";
import { recordAdminAuditLog } from "../admin/audit.ts";
import { mergePendingTagsInTransaction, type PendingTagsSnapshot } from "../cache/pending-tags.ts";

type Executor = Pick<LibsqlClient, "execute">;
type RowRecord = Record<string, unknown>;

const PEN_NAME_MAX_LENGTH = 24;
const NOTICE_EXCERPT_MAX = 100;

export type AdminWorkAuthorErrorCode =
  | "invalid_input"
  | "not_found"
  | "forbidden"
  | "self_assign_forbidden"
  | "already_unclaimed"
  | "already_claimed"
  | "duplicate_credit";

export interface AdminWorkAuthorFailure {
  readonly ok: false;
  readonly code: AdminWorkAuthorErrorCode;
  readonly status: 400 | 403 | 404 | 409;
}

export interface AdminWorkAuthorSuccess {
  readonly ok: true;
  readonly workSlug: string;
  readonly creditId: string;
  readonly authorId: string;
  readonly authorSlug: string;
  readonly displayName: string;
  readonly claimedByUserId: string | null;
  readonly cacheTags: readonly CacheTag[];
  readonly cacheSnapshot: PendingTagsSnapshot | null;
}

export type AdminWorkAuthorResult = AdminWorkAuthorSuccess | AdminWorkAuthorFailure;

function fail(
  code: AdminWorkAuthorErrorCode,
  status: AdminWorkAuthorFailure["status"],
): AdminWorkAuthorFailure {
  return { ok: false, code, status };
}

function readString(row: RowRecord, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function readNullableString(row: RowRecord, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readNumber(row: RowRecord, key: string): number {
  const value = row[key];
  return typeof value === "number" ? value : Number(value ?? 0) || 0;
}

function slugBaseFromName(name: string): string {
  const ascii = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
  return ascii.length >= 2 ? ascii : `pen-${randomUUID().slice(0, 8)}`;
}

async function ensureUniqueAuthorSlug(executor: Executor, base: string): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;
    if (!(await isAuthorPathReserved(executor, candidate))) return candidate;
  }
  return `pen-${randomUUID()}`;
}

async function createAuthorRow(
  executor: Executor,
  input: { displayName: string; claimedByUserId: string | null; isClaimable: boolean; now: Date },
): Promise<{ id: string; slug: string; displayName: string }> {
  const id = randomUUID();
  const displayName = input.displayName.trim() || "佚名";
  const slug = await ensureUniqueAuthorSlug(executor, slugBaseFromName(displayName));
  await executor.execute({
    sql: `INSERT INTO authors
            (id, slug, display_name, bio_markdown, claimed_by_user_id, is_claimable,
             link_visibility, allow_robots_index, askbox_enabled, askbox_allow_anonymous,
             inbox_rss_token_hash, created_at)
          VALUES (?, ?, ?, '', ?, ?, 'public_grouped', 0, 1, 1, NULL, ?)`,
    args: [
      id,
      slug,
      displayName,
      input.claimedByUserId,
      input.isClaimable ? 1 : 0,
      input.now.toISOString(),
    ],
  });
  return { id, slug, displayName };
}

interface LoadedWorkCredit {
  readonly workId: string;
  readonly workSlug: string;
  readonly workTitle: string;
  readonly workVisibility: string;
  readonly creditId: string;
  readonly authorId: string;
  readonly authorSlug: string;
  readonly displayName: string;
  readonly claimedByUserId: string | null;
  readonly isRevealed: boolean;
}

async function loadWorkAndCredit(
  executor: Executor,
  workSlug: string,
  creditId: string,
): Promise<LoadedWorkCredit | null> {
  const res = await executor.execute({
    sql: `SELECT w.id AS work_id, w.slug AS work_slug, w.title AS work_title, w.visibility AS visibility,
                 wa.id AS credit_id, wa.author_id AS author_id, wa.is_revealed AS is_revealed,
                 a.slug AS author_slug, a.display_name AS display_name,
                 a.claimed_by_user_id AS claimed_by_user_id
            FROM works w
            JOIN work_authors wa ON wa.work_id = w.id
            JOIN authors a ON a.id = wa.author_id
           WHERE w.slug = ? AND wa.id = ?
           LIMIT 1`,
    args: [workSlug, creditId],
  });
  const row = res.rows[0] as RowRecord | undefined;
  if (!row) return null;
  return {
    workId: readString(row, "work_id"),
    workSlug: readString(row, "work_slug"),
    workTitle: readString(row, "work_title"),
    workVisibility: readString(row, "visibility"),
    creditId: readString(row, "credit_id"),
    authorId: readString(row, "author_id"),
    authorSlug: readString(row, "author_slug"),
    displayName: readString(row, "display_name"),
    claimedByUserId: readNullableString(row, "claimed_by_user_id"),
    isRevealed: readNumber(row, "is_revealed") === 1,
  };
}

async function collectWorkCacheTags(
  executor: Executor,
  input: {
    workId: string;
    workSlug: string;
    authorSlugs: readonly string[];
    userIds: readonly string[];
  },
): Promise<CacheTag[]> {
  const tags = new Set<CacheTag>([
    cacheTag.publicProfiles(),
    cacheTag.work(input.workSlug),
    cacheTag.home(),
    cacheTag.searchFacets(),
    cacheTag.feed(),
    cacheTag.eventsIndex(),
    cacheTag.reviewsIndex(),
    cacheTag.salon("folios"),
  ]);
  for (const slug of input.authorSlugs) {
    if (slug) tags.add(cacheTag.author(slug));
  }
  for (const userId of input.userIds) {
    if (!userId) continue;
    tags.add(cacheTag.user(userId));
    const pens = await executor.execute({
      sql: "SELECT slug FROM authors WHERE claimed_by_user_id = ?",
      args: [userId],
    });
    for (const row of pens.rows) {
      const slug = readString(row as RowRecord, "slug");
      if (slug) tags.add(cacheTag.author(slug));
    }
  }
  const eventRows = await executor.execute({
    sql: `SELECT DISTINCT e.id AS id, e.slug AS slug
            FROM event_submissions es
            JOIN events e ON e.id = es.event_id
           WHERE es.work_id = ?`,
    args: [input.workId],
  });
  for (const row of eventRows.rows) {
    const eventId = readString(row as RowRecord, "id");
    const slug = readString(row as RowRecord, "slug");
    if (slug) tags.add(cacheTag.event(slug));
    if (eventId) tags.add(cacheTag.reviews(eventId));
  }
  return [...tags];
}

async function notifyAccountWorkRelation(
  executor: Executor,
  input: {
    userId: string;
    authorId: string;
    workId: string;
    workSlug: string;
    excerpt: string;
    now: Date;
  },
): Promise<void> {
  await executor.execute({
    sql: `INSERT INTO notifications
            (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
             target_id, target_url, excerpt, created_at, read_at)
          VALUES (?, ?, ?, 'claim_decided', '管理员', 'work', ?, ?, ?, ?, NULL)`,
    args: [
      randomUUID(),
      input.userId,
      input.authorId,
      input.workId,
      `/works/${encodeURIComponent(input.workSlug)}`,
      input.excerpt.slice(0, NOTICE_EXCERPT_MAX),
      input.now.toISOString(),
    ],
  });
}

function validatePenName(raw: string): string | null {
  const trimmed = raw.trim();
  const len = Array.from(trimmed).length;
  if (len < 1 || len > PEN_NAME_MAX_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/u.test(trimmed)) return null;
  return trimmed;
}

/** Unbind one claimed credit on a work so it returns to unclaimed & claimable status. */
export async function adminUnbindWorkAuthor(
  client: LibsqlClient,
  input: {
    actorId: string;
    workSlug: string;
    creditId: string;
    displayName?: string | null;
    now: Date;
  },
): Promise<AdminWorkAuthorResult> {
  return withWriteTransaction(client, async (tx) => {
    if (!(await hasGrant(tx, input.actorId, "members"))) return fail("forbidden", 403);
    const loaded = await loadWorkAndCredit(tx, input.workSlug, input.creditId);
    if (!loaded) return fail("not_found", 404);
    if (
      loaded.workVisibility === "submitted_sealed" ||
      loaded.workVisibility === "draft" ||
      loaded.workVisibility === "pending_review" ||
      !loaded.isRevealed
    ) {
      return fail("forbidden", 403);
    }
    if (loaded.claimedByUserId === null) return fail("already_unclaimed", 409);

    const requestedName =
      typeof input.displayName === "string" && input.displayName.trim().length > 0
        ? validatePenName(input.displayName)
        : null;
    if (
      typeof input.displayName === "string" &&
      input.displayName.trim().length > 0 &&
      requestedName === null
    ) {
      return fail("invalid_input", 400);
    }

    // If this work came from an approved claim and no custom display name override was passed,
    // reuse its original historical unclaimed author row when still available.
    let targetAuthor: { id: string; slug: string; displayName: string } | null = null;
    if (requestedName === null) {
      const claimRes = await tx.execute({
        sql: `SELECT a.id, a.slug, a.display_name
                FROM pen_name_claims c
                JOIN authors a ON a.id = c.author_id
               WHERE c.user_id = ?
                 AND c.status = 'approved'
                 AND a.claimed_by_user_id IS NULL
                 AND EXISTS (SELECT 1 FROM json_each(c.target_work_ids_json) WHERE value = ?)
               ORDER BY c.reviewed_at DESC, c.created_at DESC
               LIMIT 1`,
        args: [loaded.claimedByUserId, loaded.workId],
      });
      const candidate = claimRes.rows[0] as RowRecord | undefined;
      if (candidate) {
        const candidateId = readString(candidate, "id");
        const alreadyOnWork = await tx.execute({
          sql: "SELECT 1 FROM work_authors WHERE work_id = ? AND author_id = ? LIMIT 1",
          args: [loaded.workId, candidateId],
        });
        if (alreadyOnWork.rows.length === 0) {
          await tx.execute({
            sql: "UPDATE authors SET is_claimable = 1 WHERE id = ? AND claimed_by_user_id IS NULL",
            args: [candidateId],
          });
          targetAuthor = {
            id: candidateId,
            slug: readString(candidate, "slug"),
            displayName: readString(candidate, "display_name"),
          };
        }
      }
    }

    if (targetAuthor === null) {
      targetAuthor = await createAuthorRow(tx, {
        displayName: requestedName ?? loaded.displayName,
        claimedByUserId: null,
        isClaimable: true,
        now: input.now,
      });
    }

    await tx.execute({
      sql: "UPDATE work_authors SET author_id = ? WHERE id = ?",
      args: [targetAuthor.id, loaded.creditId],
    });
    await tx.execute({
      sql: "UPDATE works SET needs_search_reindex = 1 WHERE id = ?",
      args: [loaded.workId],
    });
    await tx.execute({
      sql: `UPDATE pen_name_claims
               SET status = 'rejected', reviewed_by_id = ?, reviewed_at = ?
             WHERE status = 'pending'
               AND (
                 author_id = ?
                 OR EXISTS (SELECT 1 FROM json_each(target_work_ids_json) WHERE value = ?)
               )`,
      args: [input.actorId, input.now.toISOString(), loaded.authorId, loaded.workId],
    });

    await notifyAccountWorkRelation(tx, {
      userId: loaded.claimedByUserId,
      authorId: targetAuthor.id,
      workId: loaded.workId,
      workSlug: loaded.workSlug,
      excerpt: `管理员已解除作品《${loaded.workTitle}》与你账号的关联，现恢复为可认领状态`,
      now: input.now,
    });

    const cacheTags = await collectWorkCacheTags(tx, {
      workId: loaded.workId,
      workSlug: loaded.workSlug,
      authorSlugs: [loaded.authorSlug, targetAuthor.slug],
      userIds: [loaded.claimedByUserId],
    });
    const merge = await mergePendingTagsInTransaction(tx, cacheTags, input.now);
    await recordAdminAuditLog(tx, {
      actorUserId: input.actorId,
      action: "work_author_unbind",
      targetType: "work",
      targetId: loaded.workId,
      metadata: {
        workSlug: loaded.workSlug,
        creditId: loaded.creditId,
        previousUserId: loaded.claimedByUserId,
        restoredDisplayName: targetAuthor.displayName,
      },
      createdAt: input.now.toISOString(),
    });
    return {
      ok: true,
      workSlug: loaded.workSlug,
      creditId: loaded.creditId,
      authorId: targetAuthor.id,
      authorSlug: targetAuthor.slug,
      displayName: targetAuthor.displayName,
      claimedByUserId: null,
      cacheTags,
      cacheSnapshot: merge.snapshot,
    };
  });
}

/** Rename an unclaimed byline on a single work without affecting unrelated works. */
export async function adminRenameUnclaimedAuthor(
  client: LibsqlClient,
  input: {
    actorId: string;
    workSlug: string;
    creditId: string;
    displayName: string;
    now: Date;
  },
): Promise<AdminWorkAuthorResult> {
  const validName = validatePenName(input.displayName);
  if (validName === null) return fail("invalid_input", 400);

  return withWriteTransaction(client, async (tx) => {
    if (!(await hasGrant(tx, input.actorId, "moderation"))) return fail("forbidden", 403);
    const loaded = await loadWorkAndCredit(tx, input.workSlug, input.creditId);
    if (!loaded) return fail("not_found", 404);
    if (
      loaded.workVisibility === "submitted_sealed" ||
      loaded.workVisibility === "draft" ||
      loaded.workVisibility === "pending_review" ||
      !loaded.isRevealed
    ) {
      return fail("forbidden", 403);
    }
    if (loaded.claimedByUserId !== null) return fail("already_claimed", 409);

    const sharedRes = await tx.execute({
      sql: "SELECT COUNT(*) AS n FROM work_authors WHERE author_id = ? AND id <> ?",
      args: [loaded.authorId, loaded.creditId],
    });
    const sharedWithOtherWorks = readNumber(sharedRes.rows[0] as RowRecord, "n") > 0;

    let targetAuthor: { id: string; slug: string; displayName: string };
    if (sharedWithOtherWorks) {
      targetAuthor = await createAuthorRow(tx, {
        displayName: validName,
        claimedByUserId: null,
        isClaimable: true,
        now: input.now,
      });
      await tx.execute({
        sql: "UPDATE work_authors SET author_id = ? WHERE id = ?",
        args: [targetAuthor.id, loaded.creditId],
      });
    } else {
      await tx.execute({
        sql: "UPDATE authors SET display_name = ?, is_claimable = 1 WHERE id = ? AND claimed_by_user_id IS NULL",
        args: [validName, loaded.authorId],
      });
      targetAuthor = { id: loaded.authorId, slug: loaded.authorSlug, displayName: validName };
    }

    await tx.execute({
      sql: "UPDATE works SET needs_search_reindex = 1 WHERE id = ?",
      args: [loaded.workId],
    });
    await tx.execute({
      sql: `UPDATE pen_name_claims
               SET status = 'rejected', reviewed_by_id = ?, reviewed_at = ?
             WHERE status = 'pending'
               AND (
                 author_id = ?
                 OR EXISTS (SELECT 1 FROM json_each(target_work_ids_json) WHERE value = ?)
               )`,
      args: [input.actorId, input.now.toISOString(), loaded.authorId, loaded.workId],
    });

    const cacheTags = await collectWorkCacheTags(tx, {
      workId: loaded.workId,
      workSlug: loaded.workSlug,
      authorSlugs: [loaded.authorSlug, targetAuthor.slug],
      userIds: [],
    });
    const merge = await mergePendingTagsInTransaction(tx, cacheTags, input.now);
    await recordAdminAuditLog(tx, {
      actorUserId: input.actorId,
      action: "work_author_rename_unclaimed",
      targetType: "work",
      targetId: loaded.workId,
      metadata: {
        workSlug: loaded.workSlug,
        creditId: loaded.creditId,
        previousDisplayName: loaded.displayName,
        newDisplayName: targetAuthor.displayName,
      },
      createdAt: input.now.toISOString(),
    });
    return {
      ok: true,
      workSlug: loaded.workSlug,
      creditId: loaded.creditId,
      authorId: targetAuthor.id,
      authorSlug: targetAuthor.slug,
      displayName: targetAuthor.displayName,
      claimedByUserId: null,
      cacheTags,
      cacheSnapshot: merge.snapshot,
    };
  });
}

/** Directly assign a work credit to a specific active account and pen name. */
export async function adminAssignWorkAuthor(
  client: LibsqlClient,
  input: {
    actorId: string;
    workSlug: string;
    creditId: string;
    targetUserId: string;
    penName?: string | null;
    now: Date;
  },
): Promise<AdminWorkAuthorResult> {
  const requestedPen =
    typeof input.penName === "string" && input.penName.trim().length > 0
      ? validatePenName(input.penName)
      : null;
  if (
    typeof input.penName === "string" &&
    input.penName.trim().length > 0 &&
    requestedPen === null
  ) {
    return fail("invalid_input", 400);
  }

  return withWriteTransaction(client, async (tx) => {
    if (!(await hasGrant(tx, input.actorId, "members"))) return fail("forbidden", 403);
    const loaded = await loadWorkAndCredit(tx, input.workSlug, input.creditId);
    if (!loaded) return fail("not_found", 404);
    if (
      loaded.workVisibility === "submitted_sealed" ||
      loaded.workVisibility === "draft" ||
      loaded.workVisibility === "pending_review" ||
      !loaded.isRevealed
    ) {
      return fail("forbidden", 403);
    }
    if (loaded.claimedByUserId === null && input.targetUserId === input.actorId) {
      return fail("self_assign_forbidden", 403);
    }

    const userRes = await tx.execute({
      sql: "SELECT id, username, profile_nickname FROM users WHERE id = ? AND status = 'active' AND is_active = 1 LIMIT 1",
      args: [input.targetUserId],
    });
    const userRow = userRes.rows[0] as RowRecord | undefined;
    if (!userRow) return fail("not_found", 404);

    let targetAuthor: { id: string; slug: string; displayName: string } | null = null;
    if (requestedPen !== null) {
      const existingPen = await tx.execute({
        sql: `SELECT id, slug, display_name FROM authors
               WHERE claimed_by_user_id = ? AND (display_name = ? OR slug = ?)
               ORDER BY created_at ASC, id ASC
               LIMIT 1`,
        args: [input.targetUserId, requestedPen, requestedPen],
      });
      const found = existingPen.rows[0] as RowRecord | undefined;
      if (found) {
        targetAuthor = {
          id: readString(found, "id"),
          slug: readString(found, "slug"),
          displayName: readString(found, "display_name"),
        };
      } else {
        targetAuthor = await createAuthorRow(tx, {
          displayName: requestedPen,
          claimedByUserId: input.targetUserId,
          isClaimable: false,
          now: input.now,
        });
      }
    } else {
      const firstPen = await tx.execute({
        sql: `SELECT id, slug, display_name FROM authors
               WHERE claimed_by_user_id = ?
               ORDER BY created_at ASC, id ASC
               LIMIT 1`,
        args: [input.targetUserId],
      });
      const found = firstPen.rows[0] as RowRecord | undefined;
      if (found) {
        targetAuthor = {
          id: readString(found, "id"),
          slug: readString(found, "slug"),
          displayName: readString(found, "display_name"),
        };
      } else {
        const fallbackName =
          readString(userRow, "profile_nickname").trim() || readString(userRow, "username").trim();
        targetAuthor = await createAuthorRow(tx, {
          displayName: fallbackName || loaded.displayName || "成员",
          claimedByUserId: input.targetUserId,
          isClaimable: false,
          now: input.now,
        });
      }
    }

    if (targetAuthor.id !== loaded.authorId) {
      const duplicate = await tx.execute({
        sql: "SELECT 1 FROM work_authors WHERE work_id = ? AND author_id = ? AND id <> ? LIMIT 1",
        args: [loaded.workId, targetAuthor.id, loaded.creditId],
      });
      if (duplicate.rows.length > 0) return fail("duplicate_credit", 409);

      await tx.execute({
        sql: "UPDATE work_authors SET author_id = ? WHERE id = ?",
        args: [targetAuthor.id, loaded.creditId],
      });

      // Close emptied unclaimed historical pen so stale blank pens do not linger in claim search.
      if (loaded.claimedByUserId === null) {
        const remaining = await tx.execute({
          sql: "SELECT COUNT(*) AS n FROM work_authors WHERE author_id = ?",
          args: [loaded.authorId],
        });
        if (readNumber(remaining.rows[0] as RowRecord, "n") === 0) {
          await tx.execute({
            sql: "UPDATE authors SET is_claimable = 0 WHERE id = ? AND claimed_by_user_id IS NULL",
            args: [loaded.authorId],
          });
        }
      }
    }

    await tx.execute({
      sql: "UPDATE works SET needs_search_reindex = 1 WHERE id = ?",
      args: [loaded.workId],
    });
    await tx.execute({
      sql: `UPDATE pen_name_claims
               SET status = 'rejected', reviewed_by_id = ?, reviewed_at = ?
             WHERE status = 'pending'
               AND (
                 author_id = ?
                 OR EXISTS (SELECT 1 FROM json_each(target_work_ids_json) WHERE value = ?)
               )`,
      args: [input.actorId, input.now.toISOString(), loaded.authorId, loaded.workId],
    });

    if (loaded.claimedByUserId && loaded.claimedByUserId !== input.targetUserId) {
      await notifyAccountWorkRelation(tx, {
        userId: loaded.claimedByUserId,
        authorId: loaded.authorId,
        workId: loaded.workId,
        workSlug: loaded.workSlug,
        excerpt: `管理员已调整作品《${loaded.workTitle}》的作者归属`,
        now: input.now,
      });
    }
    await notifyAccountWorkRelation(tx, {
      userId: input.targetUserId,
      authorId: targetAuthor.id,
      workId: loaded.workId,
      workSlug: loaded.workSlug,
      excerpt: `管理员已将作品《${loaded.workTitle}》关联至你的笔名「${targetAuthor.displayName}」`,
      now: input.now,
    });

    const affectedUsers = [
      input.targetUserId,
      ...(loaded.claimedByUserId ? [loaded.claimedByUserId] : []),
    ];
    const cacheTags = await collectWorkCacheTags(tx, {
      workId: loaded.workId,
      workSlug: loaded.workSlug,
      authorSlugs: [loaded.authorSlug, targetAuthor.slug],
      userIds: affectedUsers,
    });
    const merge = await mergePendingTagsInTransaction(tx, cacheTags, input.now);
    await recordAdminAuditLog(tx, {
      actorUserId: input.actorId,
      action: "work_author_assign",
      targetType: "work",
      targetId: loaded.workId,
      metadata: {
        workSlug: loaded.workSlug,
        creditId: loaded.creditId,
        previousUserId: loaded.claimedByUserId,
        targetUserId: input.targetUserId,
        displayName: targetAuthor.displayName,
      },
      createdAt: input.now.toISOString(),
    });
    return {
      ok: true,
      workSlug: loaded.workSlug,
      creditId: loaded.creditId,
      authorId: targetAuthor.id,
      authorSlug: targetAuthor.slug,
      displayName: targetAuthor.displayName,
      claimedByUserId: input.targetUserId,
      cacheTags,
      cacheSnapshot: merge.snapshot,
    };
  });
}
