import { hasGrant } from "../auth/management.ts";
import { recordAdminAuditLog } from "../admin/audit.ts";
/**
 * P2 — 04 §4 R4 / D22 0 秒下架级联.
 *
 * The audience, dependent surfaces and cache intent change in one transaction.
 * Next is asked to expire the tags only after that transaction commits.
 */
import type { CacheTag } from "@powlshaw/contracts";

import { withWriteTransaction } from "../auth/identity.ts";
import { schedulePendingTagDrain } from "../cache/drain.ts";
import { scheduleSearchReindex } from "../events/reveal-drain.ts";
import {
  mergePendingTagsWithOverflowInTransaction,
  type PendingTagsSnapshot,
} from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db/index.ts";
import {
  narrowWorkDependentsInTransaction,
  type TakeDownAffected,
} from "./audience-restriction.ts";
import {
  readNumber,
  readString,
  worksWriteFailure,
  type Executor,
  type WorksWriteFailure,
} from "./drafts.ts";
import { isUlidLike } from "./ids.ts";
import { revalidateWorkTags } from "./write-cache.ts";

export type { TakeDownAffected };

export interface TakeDownWorkParams {
  readonly actorId: string;
  readonly workSlug: string;
  readonly now?: Date;
}

export interface TakeDownWorkSuccess {
  readonly ok: true;
  readonly workId: string;
  readonly workSlug: string;
  readonly version: number;
  readonly excluded: true;
  readonly affected: TakeDownAffected;
  readonly cacheTags: readonly CacheTag[];
  /** Generation snapshot of the queue entry committed with the visibility change. */
  readonly cacheSnapshot: PendingTagsSnapshot | null;
}

export type TakeDownWorkOutcome = TakeDownWorkSuccess | WorksWriteFailure;

interface TakeDownWorkRow {
  readonly id: string;
  readonly slug: string;
  readonly visibility: string;
  readonly version: number;
}

async function loadWorkBySlug(client: Executor, slug: string): Promise<TakeDownWorkRow | null> {
  const result = await client.execute({
    sql: "SELECT id, slug, visibility, version FROM works WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: readString(row["id"]),
    slug: readString(row["slug"]),
    visibility: readString(row["visibility"]),
    version: readNumber(row["version"]),
  };
}

export async function takeDownWork(
  client: LibsqlClient,
  params: TakeDownWorkParams,
): Promise<TakeDownWorkOutcome> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  if (isUlidLike(params.workSlug)) return worksWriteFailure("invalid_input", 400);
  const outcome = await withWriteTransaction(client, async (tx) => {
    if (!(await hasGrant(tx, params.actorId, "moderation")))
      return worksWriteFailure("forbidden", 403);
    const current = await loadWorkBySlug(tx, params.workSlug);
    // D22 only narrows a readable audience; it never releases an unpublished work.
    if (
      current === null ||
      (current.visibility !== "published" && current.visibility !== "members_only")
    ) {
      return worksWriteFailure("not_found", 404);
    }

    const nextVersion = current.version + 1;
    const updated = await tx.execute({
      sql: `UPDATE works
               SET visibility = 'members_only', version = ?, needs_search_reindex = 1
             WHERE id = ? AND version = ?`,
      args: [nextVersion, current.id, current.version],
    });
    if (updated.rowsAffected === 0) {
      const fresh = await loadWorkBySlug(tx, params.workSlug);
      return worksWriteFailure("version_conflict", 409, fresh?.version ?? current.version);
    }

    const { affected, cacheTags } = await narrowWorkDependentsInTransaction(
      tx,
      [current],
      params.actorId,
      nowIso,
    );
    const merge = await mergePendingTagsWithOverflowInTransaction(tx, cacheTags, now);
    await recordAdminAuditLog(tx, {
      actorUserId: params.actorId,
      action: "work_takedown",
      targetType: "work",
      targetId: current.id,
      metadata: { workSlug: current.slug, previousVisibility: current.visibility },
      createdAt: nowIso,
    });
    return {
      ok: true as const,
      workId: current.id,
      workSlug: current.slug,
      version: nextVersion,
      excluded: true as const,
      affected,
      cacheTags,
      cacheSnapshot: merge.snapshot,
    };
  });
  if (outcome.ok) {
    // D22 narrows the reader audience: the work's document must leave the index
    // (or narrow scope) before the cron fallback would run.
    scheduleSearchReindex(client);
    // Best-effort expiry for the current request. The durable queue keeps the
    // registrations until the two-pass drain observes a later dispatch; never
    // confirm from a single synchronous expiry (it is not a backend ack).
    await revalidateWorkTags(outcome.cacheTags);
    schedulePendingTagDrain();
  }
  return outcome;
}
