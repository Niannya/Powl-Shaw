/**
 * P2 — 04 §4 R2 / 15-minute self-withdraw.
 *
 * A freshly published work may be pulled back to `draft` only inside
 * `WORK_SELF_WITHDRAW_WINDOW_MINUTES` and only while nobody else has touched it:
 * no competition submission, no comment, no work mark, no review. The check
 * and the CAS update share one write transaction so a comment landing between
 * the check and the update cannot slip through.
 */
import {
  WORK_SELF_WITHDRAW_WINDOW_MINUTES,
  type CacheTag,
  type WorkVisibility,
} from "@powlshaw/contracts";

import { withWriteTransaction } from "../auth/identity.ts";
import { scheduleSearchReindex } from "../events/reveal-drain.ts";
import {
  rebuildWorkChapterSearchDocument,
  rebuildWorkSearchDocument,
} from "../search/documents.ts";
import type { LibsqlClient } from "../db/index.ts";
import {
  readNumber,
  readString,
  worksWriteFailure,
  type Executor,
  type WorksWriteFailure,
} from "./drafts.ts";
import { queueWorkWriteTagsInTransaction } from "./write-cache.ts";
import { PendingTagsCapacityError, PendingTagsRegistrationError } from "../cache/pending-tags.ts";

export interface WithdrawWorkParams {
  readonly actorId: string;
  readonly workId: string;
  readonly now?: Date;
}

export interface WithdrawWorkSuccess {
  readonly ok: true;
  readonly workId: string;
  readonly workSlug: string;
  readonly visibility: "draft";
  readonly version: number;
  readonly cacheTags: readonly CacheTag[];
}

export type WithdrawWorkOutcome = WithdrawWorkSuccess | WorksWriteFailure;

interface WithdrawWorkRow {
  readonly id: string;
  readonly slug: string;
  readonly visibility: WorkVisibility;
  readonly version: number;
  readonly initialPublishedAt: string | null;
}

const WITHDRAWABLE_VISIBILITIES: ReadonlySet<WorkVisibility> = new Set<WorkVisibility>([
  "published",
  "members_only",
]);

async function loadWithdrawTarget(
  client: Executor,
  workId: string,
): Promise<WithdrawWorkRow | null> {
  const result = await client.execute({
    sql: `SELECT id, slug, visibility, version, initial_published_at
            FROM works WHERE id = ? LIMIT 1`,
    args: [workId],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: readString(row["id"]),
    slug: readString(row["slug"]),
    visibility: readString(row["visibility"]) as WorkVisibility,
    version: readNumber(row["version"]),
    initialPublishedAt:
      row["initial_published_at"] === null ? null : readString(row["initial_published_at"]),
  };
}

async function isWorkOwner(client: Executor, workId: string, actorId: string): Promise<boolean> {
  const result = await client.execute({
    sql: `SELECT 1 AS owned
            FROM work_authors wa
            JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id = ?
             AND wa.role = 'owner'
             AND a.claimed_by_user_id = ?
           LIMIT 1`,
    args: [workId, actorId],
  });
  return result.rows.length > 0;
}

async function loadWorkAuthorSlugs(client: Executor, workId: string): Promise<string[]> {
  const result = await client.execute({
    sql: `SELECT a.slug
            FROM work_authors wa
            JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id = ?
           ORDER BY wa.sort_order ASC, wa.id ASC`,
    args: [workId],
  });
  return result.rows.map((row) => readString(row["slug"]));
}

async function countExternalInteractions(client: Executor, workId: string): Promise<number> {
  const comments = await client.execute({
    sql: `SELECT COUNT(*) AS count FROM comments
           WHERE work_id = ? AND deleted_at IS NULL`,
    args: [workId],
  });
  const marks = await client.execute({
    sql: `SELECT COUNT(*) AS count FROM work_marks
           WHERE target_type = 'work' AND target_id = ?`,
    args: [workId],
  });
  const reviews = await client.execute({
    sql: `SELECT COUNT(*) AS count
            FROM reviews r
            JOIN event_submissions es ON es.id = r.submission_id
           WHERE es.work_id = ? AND r.deleted_at IS NULL`,
    args: [workId],
  });
  return (
    readNumber(comments.rows[0]?.["count"]) +
    readNumber(marks.rows[0]?.["count"]) +
    readNumber(reviews.rows[0]?.["count"])
  );
}

async function countEventSubmissions(client: Executor, workId: string): Promise<number> {
  const result = await client.execute({
    sql: "SELECT COUNT(*) AS count FROM event_submissions WHERE work_id = ?",
    args: [workId],
  });
  return readNumber(result.rows[0]?.["count"]);
}

/** Pure eligibility check used by both the withdraw route and private viewer state. */
export async function canSelfWithdrawWork(
  client: Executor,
  workId: string,
  actorId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const target = await loadWithdrawTarget(client, workId);
  if (target === null) return false;
  if (!WITHDRAWABLE_VISIBILITIES.has(target.visibility)) return false;
  if (!(await isWorkOwner(client, target.id, actorId))) return false;
  if (target.initialPublishedAt === null) return false;
  const publishedMs = Date.parse(target.initialPublishedAt);
  if (!Number.isFinite(publishedMs)) return false;
  if (now.getTime() - publishedMs > WORK_SELF_WITHDRAW_WINDOW_MINUTES * 60_000) return false;
  if ((await countEventSubmissions(client, target.id)) > 0) return false;
  return (await countExternalInteractions(client, target.id)) === 0;
}

export async function withdrawWork(
  client: LibsqlClient,
  params: WithdrawWorkParams,
): Promise<WithdrawWorkOutcome> {
  const now = params.now ?? new Date();
  const initial = await loadWithdrawTarget(client, params.workId);
  if (initial === null) return worksWriteFailure("not_found", 404);
  if (!(await isWorkOwner(client, initial.id, params.actorId))) {
    return worksWriteFailure("forbidden", 403);
  }

  try {
    const outcome = await withWriteTransaction(client, async (tx) => {
      const current = await loadWithdrawTarget(tx, params.workId);
      if (current === null) return worksWriteFailure("not_found", 404);
      if (!(await isWorkOwner(tx, current.id, params.actorId))) {
        return worksWriteFailure("forbidden", 403);
      }
      if (!WITHDRAWABLE_VISIBILITIES.has(current.visibility)) {
        return worksWriteFailure("withdraw_blocked", 409, current.version);
      }
      if (current.initialPublishedAt === null) {
        return worksWriteFailure("withdraw_blocked", 409, current.version);
      }
      const publishedMs = Date.parse(current.initialPublishedAt);
      if (!Number.isFinite(publishedMs)) {
        return worksWriteFailure("withdraw_blocked", 409, current.version);
      }
      const windowMs = WORK_SELF_WITHDRAW_WINDOW_MINUTES * 60_000;
      if (now.getTime() - publishedMs > windowMs) {
        return worksWriteFailure("withdraw_blocked", 409, current.version);
      }
      if ((await countEventSubmissions(tx, current.id)) > 0) {
        return worksWriteFailure("withdraw_blocked", 409, current.version);
      }
      if ((await countExternalInteractions(tx, current.id)) > 0) {
        return worksWriteFailure("withdraw_blocked", 409, current.version);
      }

      const nextVersion = current.version + 1;
      const updated = await tx.execute({
        sql: `UPDATE works
               SET visibility = 'draft', version = ?, needs_search_reindex = 1,
                   content_updated_at = ?
             WHERE id = ? AND version = ?`,
        args: [nextVersion, now.toISOString(), current.id, current.version],
      });
      if (updated.rowsAffected === 0) {
        const fresh = await loadWithdrawTarget(tx, current.id);
        return worksWriteFailure("version_conflict", 409, fresh?.version ?? current.version);
      }
      await tx.execute({
        sql: "UPDATE work_chapters SET visibility = 'draft', updated_at = ? WHERE work_id = ?",
        args: [now.toISOString(), current.id],
      });
      // The withdraw flips the parent to draft in this transaction, so the work and
      // every chapter projection must disappear inside the same transaction rather
      // than waiting for the cron drain (a stale chapter title would leak content
      // the withdrawn work no longer exposes).
      await rebuildWorkSearchDocument(tx, current.id, now.toISOString());
      const chapters = await tx.execute({
        sql: "SELECT id FROM work_chapters WHERE work_id = ?",
        args: [current.id],
      });
      for (const chapter of chapters.rows) {
        await rebuildWorkChapterSearchDocument(tx, String(chapter["id"]), now.toISOString());
      }

      // Read the credited pen names and record the invalidation intent inside
      // the same transaction: a rollback must also discard the cache intent.
      const authorSlugs = await loadWorkAuthorSlugs(tx, current.id);
      const pendingTags = await queueWorkWriteTagsInTransaction(
        tx,
        { workSlug: current.slug, authorSlugs },
        now,
      );

      return {
        ok: true as const,
        workId: current.id,
        workSlug: current.slug,
        visibility: "draft" as const,
        version: nextVersion,
        cacheTags: pendingTags.requested,
      };
    });
    if (outcome.ok) {
      // A withdraw returns the work to draft: its index row must disappear with it.
      scheduleSearchReindex(client);
    }
    return outcome;
  } catch (error) {
    if (error instanceof PendingTagsCapacityError) {
      return worksWriteFailure("pending_tags_capacity", 503);
    }
    if (error instanceof PendingTagsRegistrationError) {
      return worksWriteFailure("pending_tags_registration_failed", 503);
    }
    throw error;
  }
}
