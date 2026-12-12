/**
 * Explicit per-work disclosure.
 *
 * A sealed body and the byline identities are two separate public acts:
 * `release_body` publishes the sealed manuscript without touching
 * `work_authors.is_revealed`, and `reveal_bylines` reveals the credited names
 * without publishing a sealed body. Nothing calls these implicitly: the event
 * tick, a stage transition or `events.blind_release_mode` must never disclose a
 * work on its own.
 *
 * An active author may disclose only their own name. Event planners and
 * administrators may act as neutral trustees, subject to legacy conflicts.
 */
import type { CacheTag, WorkVisibility } from "@powlshaw/contracts";

import { withWriteTransaction } from "../auth/identity.ts";
import { isActiveAdmin, canPlanEvents } from "../auth/management.ts";
import { isAdminEngagedWithWork } from "../events/conflicts.ts";
import { schedulePendingTagDrain } from "../cache/drain.ts";
import { scheduleSearchReindex } from "../events/reveal-drain.ts";
import { rebuildWorkReviewDocuments, revealWorkCreditsInTransaction } from "../events/reveal.ts";
import type { LibsqlClient } from "../db/index.ts";
import { isWorkOwner } from "./drafts.ts";
import {
  queueWorkWriteTagsInTransaction,
  revalidateWorkTags,
  type WorkWriteCacheEvent,
} from "./write-cache.ts";

export const WORK_DISCLOSURE_ACTIONS = ["release_body", "reveal_bylines"] as const;
export type WorkDisclosureAction = (typeof WORK_DISCLOSURE_ACTIONS)[number];

export interface SetWorkDisclosureParams {
  readonly actorId: string;
  readonly workSlug: string;
  readonly action: WorkDisclosureAction;
  readonly expectedVersion: number;
  readonly now?: Date;
}

export interface SetWorkDisclosureSuccess {
  readonly ok: true;
  readonly action: WorkDisclosureAction;
  readonly workId: string;
  readonly workSlug: string;
  readonly visibility: WorkVisibility;
  readonly version: number;
  readonly cacheTags: readonly CacheTag[];
}

export interface SetWorkDisclosureFailure {
  readonly ok: false;
  readonly code: "invalid_input" | "not_found" | "forbidden" | "invalid_state" | "version_conflict";
  readonly status: 400 | 403 | 404 | 409;
  readonly currentVersion: number | null;
}

export type SetWorkDisclosureOutcome = SetWorkDisclosureSuccess | SetWorkDisclosureFailure;

function failure(
  code: SetWorkDisclosureFailure["code"],
  status: SetWorkDisclosureFailure["status"],
  currentVersion: number | null = null,
): SetWorkDisclosureFailure {
  return { ok: false, code, status, currentVersion };
}

function readNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

interface DisclosureWorkRow {
  readonly id: string;
  readonly slug: string;
  readonly visibility: WorkVisibility;
  readonly version: number;
}

async function loadWorkBySlug(
  client: Pick<LibsqlClient, "execute">,
  slug: string,
): Promise<DisclosureWorkRow | null> {
  const result = await client.execute({
    sql: "SELECT id, slug, visibility, version FROM works WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  if (row === undefined) return null;
  return {
    id: readString(row["id"]),
    slug: readString(row["slug"]),
    visibility: readString(row["visibility"]) as WorkVisibility,
    version: readNumber(row["version"]),
  };
}

async function isActiveUser(
  client: Pick<LibsqlClient, "execute">,
  userId: string,
): Promise<boolean> {
  const result = await client.execute({
    sql: "SELECT 1 AS active FROM users WHERE id = ? AND status = 'active' AND is_active = 1 LIMIT 1",
    args: [userId],
  });
  return result.rows.length > 0;
}

async function countUnrevealedCredits(
  client: Pick<LibsqlClient, "execute">,
  workId: string,
): Promise<number> {
  const result = await client.execute({
    sql: "SELECT COUNT(*) AS total FROM work_authors WHERE work_id = ? AND is_revealed = 0",
    args: [workId],
  });
  return readNumber(result.rows[0]?.["total"]);
}

async function hasForeignCredits(
  client: Pick<LibsqlClient, "execute">,
  workId: string,
  actorId: string,
) {
  const result = await client.execute({
    sql: `SELECT 1 FROM work_authors wa JOIN authors a ON a.id=wa.author_id
         WHERE wa.work_id=? AND a.claimed_by_user_id IS NOT ? LIMIT 1`,
    args: [workId, actorId],
  });
  return result.rows.length > 0;
}

async function loadCacheScope(
  client: Pick<LibsqlClient, "execute">,
  workId: string,
): Promise<{ authorSlugs: string[]; events: WorkWriteCacheEvent[] }> {
  const authors = await client.execute({
    sql: `SELECT a.slug FROM work_authors wa JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id = ?`,
    args: [workId],
  });
  const events = await client.execute({
    sql: `SELECT e.id, e.slug FROM event_submissions es JOIN events e ON e.id = es.event_id
           WHERE es.work_id = ?`,
    args: [workId],
  });
  return {
    authorSlugs: authors.rows.map((row) => readString(row["slug"])),
    events: events.rows.map((row) => ({
      id: readString(row["id"]),
      slug: readString(row["slug"]),
    })),
  };
}

async function releaseBody(
  tx: Pick<LibsqlClient, "execute">,
  work: DisclosureWorkRow,
  trustee: boolean,
  actorOwnsWork: boolean,
  nowIso: string,
): Promise<{ ok: true; version: number } | { ok: false; outcome: SetWorkDisclosureFailure }> {
  if (!trustee && !actorOwnsWork) return { ok: false, outcome: failure("forbidden", 403) };
  if (work.visibility !== "submitted_sealed") {
    return { ok: false, outcome: failure("invalid_state", 409, work.version) };
  }
  const updated = await tx.execute({
    sql: `UPDATE works
             SET visibility = 'published', version = version + 1, needs_search_reindex = 1,
                 initial_published_at = COALESCE(initial_published_at, ?)
           WHERE id = ? AND version = ? AND visibility = 'submitted_sealed'
           RETURNING version`,
    args: [nowIso, work.id, work.version],
  });
  const row = updated.rows[0];
  if (row === undefined) return { ok: false, outcome: failure("version_conflict", 409) };
  await rebuildWorkReviewDocuments(tx, [work.id], nowIso);
  return { ok: true, version: readNumber(row["version"]) };
}

async function revealBylines(
  tx: Pick<LibsqlClient, "execute">,
  work: DisclosureWorkRow,
  trustee: boolean,
  actorOwnsWork: boolean,
  actorId: string,
): Promise<{ ok: true; version: number } | { ok: false; outcome: SetWorkDisclosureFailure }> {
  if (!trustee) {
    if (!actorOwnsWork) return { ok: false, outcome: failure("forbidden", 403) };
    if (await hasForeignCredits(tx, work.id, actorId)) {
      return { ok: false, outcome: failure("forbidden", 403) };
    }
  }
  if (work.visibility !== "published") {
    return { ok: false, outcome: failure("invalid_state", 409, work.version) };
  }
  // An already-revealed work has no identity left to disclose. Bump the CAS
  // version, but never publish held askbox answers as a side effect of a
  // redundant explicit reveal.
  if ((await countUnrevealedCredits(tx, work.id)) > 0) {
    const revealed = await revealWorkCreditsInTransaction(tx, work.id);
    if (!revealed.ok) {
      return {
        ok: false,
        outcome:
          revealed.code === "not_found"
            ? failure("not_found", 404)
            : failure("invalid_state", 409, work.version),
      };
    }
  }
  const bumped = await tx.execute({
    sql: "UPDATE works SET version = version + 1 WHERE id = ? AND version = ? RETURNING version",
    args: [work.id, work.version],
  });
  const row = bumped.rows[0];
  if (row === undefined) return { ok: false, outcome: failure("version_conflict", 409) };
  return { ok: true, version: readNumber(row["version"]) };
}

export async function setWorkDisclosure(
  client: LibsqlClient,
  params: SetWorkDisclosureParams,
): Promise<SetWorkDisclosureOutcome> {
  if (!Number.isInteger(params.expectedVersion) || params.expectedVersion < 1) {
    return failure("invalid_input", 400);
  }
  const action = params.action;
  if (!WORK_DISCLOSURE_ACTIONS.includes(action)) return failure("invalid_input", 400);
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();

  const outcome = await withWriteTransaction(client, async (tx) => {
    const work = await loadWorkBySlug(tx, params.workSlug);
    if (work === null) return failure("not_found", 404);
    // Authority is resolved before any version is echoed back: an inactive
    // account, or a signed-in stranger, must not learn the work's CAS state.
    if (!(await isActiveUser(tx, params.actorId))) return failure("forbidden", 403);
    const actorOwnsWork = await isWorkOwner(tx, work.id, params.actorId);
    const linked = await tx.execute({
      sql: `SELECT 1 FROM event_submissions es JOIN events e ON e.id = es.event_id
           WHERE es.work_id = ? AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn' LIMIT 1`,
      args: [work.id],
    });
    const trustee =
      !actorOwnsWork &&
      ((await isActiveAdmin(tx, params.actorId)) ||
        (linked.rows.length > 0 && (await canPlanEvents(tx, params.actorId)))) &&
      !(await isAdminEngagedWithWork(tx, work.id, params.actorId));
    if (!trustee && !actorOwnsWork) return failure("forbidden", 403);
    if (work.version !== params.expectedVersion) {
      return failure("version_conflict", 409, work.version);
    }
    const mutation =
      action === "release_body"
        ? await releaseBody(tx, work, trustee, actorOwnsWork, nowIso)
        : await revealBylines(tx, work, trustee, actorOwnsWork, params.actorId);
    if (!mutation.ok) return mutation.outcome;

    const scope = await loadCacheScope(tx, work.id);
    const merge = await queueWorkWriteTagsInTransaction(
      tx,
      { workSlug: work.slug, authorSlugs: scope.authorSlugs, events: scope.events },
      now,
    );
    return {
      ok: true as const,
      action,
      workId: work.id,
      workSlug: work.slug,
      visibility: action === "release_body" ? ("published" as const) : work.visibility,
      version: mutation.version,
      cacheTags: merge.requested,
    };
  });

  if (outcome.ok) {
    scheduleSearchReindex(client);
    await revalidateWorkTags(outcome.cacheTags);
    schedulePendingTagDrain();
  }
  return outcome;
}
