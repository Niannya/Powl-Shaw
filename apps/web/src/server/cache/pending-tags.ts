/**
 * P2 — 01 §5.1 / 04 §4 R4 / D22 durable cache-invalidation queue.
 *
 * `cache.pending_tags` is a set of `CacheTag`s that still need an off-request
 * `revalidateTag()`. Every write path registers its intent here, then hands the
 * same tags to `next/cache`. Writes and confirms use a `BEGIN IMMEDIATE`
 * transaction so a read-modify-write can never overwrite a concurrent writer.
 *
 * Re-registration of an already queued tag is tracked in
 * `cache.pending_tags_gen`: every merge assigns a fresh generation to each of
 * its requested tags, and a confirm/drain only removes a tag whose generation
 * still matches the snapshot taken before it was revalidated. A removed and
 * later re-registered tag must never reuse its prior generation.
 */
import { randomUUID } from "node:crypto";

import { isCacheTag, type CacheTag } from "@powlshaw/contracts";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { withWriteTransaction } from "../auth/identity.ts";

export const PENDING_TAGS_KEY = "cache.pending_tags";
export const PENDING_TAGS_GEN_KEY = "cache.pending_tags_gen";
/** tag → { generation, at } recorded after the first dispatch of a drain. */
export const PENDING_TAGS_DISPATCHED_KEY = "cache.pending_tags_dispatched";
export const PENDING_TAGS_CORRUPT_KEY = "cache.pending_tags_corrupt";
/**
 * Durable overflow for high-fanout D22 fan-out (a popular work with thousands of
 * public readers/reviewers). Author tags that do not fit under
 * `PENDING_TAGS_HARD_LIMIT` land here instead of rejecting the takedown; each
 * drain promotes a bounded batch back into the main queue, so every tag is
 * eventually revalidated without truncation.
 */
export const PENDING_TAGS_BULK_KEY = "cache.pending_tags_bulk";
const PENDING_TAGS_BULK_CHUNK_PREFIX = "cache.pending_tags_bulk:chunk:";
const PENDING_TAGS_BULK_CHUNK_SIZE = 500;
/**
 * Confirmed generations move here instead of vanishing. The next drain replays
 * each settled generation once, so a crash between the confirming commit and
 * Next.js's post-response platform flush is repaired by the following cron tick
 * instead of losing the expiry forever. A platform-side acknowledgement is
 * still unavailable without a custom cache handler, so the bound is "the next
 * successful drain", not an immediate receipt.
 */
export const PENDING_TAGS_SETTLED_KEY = "cache.pending_tags_settled";
const MAX_SETTLED_GENERATIONS = 8;
export const PENDING_TAGS_CONFIRM_DELAY_MS = 30_000;
/** One drain batch / soft queue size. The queue is never truncated to this. */
export const MAX_PENDING_TAGS = 500;
/** Hard ceiling: an explicit, typed failure instead of silently dropping tags. */
export const PENDING_TAGS_HARD_LIMIT = 2_000;
const MAX_DRAIN_ROUNDS = 8;
const WRITE_TX_ATTEMPTS = 24;

export type SqlExecutor = Pick<LibsqlClient, "execute">;

/** SQLite / libSQL contention is retryable; a caller-level CAS conflict is not. */
function isRetryableWriteError(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  const rawCode = (error as { rawCode?: unknown }).rawCode;
  return (
    code === "SQLITE_BUSY" ||
    code === "SQLITE_LOCKED" ||
    code === "SQLITE_BUSY_SNAPSHOT" ||
    code === "TRANSACTION_ACTIVE" ||
    rawCode === 5 ||
    rawCode === 6 ||
    rawCode === 517
  );
}

/**
 * `BEGIN IMMEDIATE` on an embedded/file database can surface `SQLITE_BUSY` when
 * another writer commits between attempts. Retry with a short jittered backoff;
 * the transaction body re-reads the queue every time, so a retry is always safe.
 */
async function withWriteRetry<T>(
  client: LibsqlClient,
  work: (tx: SqlExecutor) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < WRITE_TX_ATTEMPTS; attempt += 1) {
    try {
      return await withWriteTransaction(client, work);
    } catch (error) {
      if (!isRetryableWriteError(error) || attempt === WRITE_TX_ATTEMPTS - 1) throw error;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(2 ** attempt, 10) + Math.floor(Math.random() * 5)),
      );
    }
  }
  throw new Error("unreachable");
}

/** A non-capacity failure while persisting the queue inside a write tx. */
export class PendingTagsRegistrationError extends Error {
  readonly code = "pending_tags_registration_failed";

  constructor(readonly reason: unknown) {
    super("Pending cache invalidation queue could not be persisted");
    this.name = "PendingTagsRegistrationError";
  }
}

export class PendingTagsCapacityError extends Error {
  readonly code = "pending_tags_capacity";

  constructor(readonly pendingCount: number) {
    super(
      `Pending cache invalidation queue exceeded ${PENDING_TAGS_HARD_LIMIT} entries; drain it before adding more`,
    );
    this.name = "PendingTagsCapacityError";
  }
}

// Keep numeric generations readable for rows from before this change. All new
// registrations use UUIDs, so draining a tag cannot reset its generation.
export type RegistrationGeneration = string | number;
type Registrations = Record<string, RegistrationGeneration>;

export interface PendingTagsDispatchRecord {
  /** `null` for a legacy entry registered before generations existed. */
  readonly generation: RegistrationGeneration | null;
  readonly at: string;
}

type Dispatches = Record<string, PendingTagsDispatchRecord>;

export interface PendingTagsSnapshot {
  readonly raw: string;
  /** tag → generation at the moment the merge committed. */
  readonly registrations: Readonly<Registrations>;
}

export interface PendingTagsMerge {
  /** Operation's own tags (not the whole queue), for responses and revalidation. */
  readonly requested: CacheTag[];
  readonly tags: CacheTag[];
  readonly snapshot: PendingTagsSnapshot | null;
  readonly overCapacity: boolean;
}

interface PendingTagsState {
  readonly tags: CacheTag[];
  readonly raw: string | null;
  readonly registrations: Registrations;
  readonly dispatched: Dispatches;
  readonly corrupt: boolean;
}

function normalizeTags(tags: readonly string[]): CacheTag[] {
  const accepted = new Set<CacheTag>();
  for (const tag of tags) {
    if (isCacheTag(tag)) accepted.add(tag);
  }
  return Array.from(accepted);
}

function parseRegistrations(raw: unknown): Registrations {
  if (typeof raw !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const registrations: Registrations = {};
    for (const [tag, value] of Object.entries(parsed)) {
      if (!isCacheTag(tag)) continue;
      if (
        (typeof value === "string" && value.length > 0) ||
        (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
      ) {
        registrations[tag] = value;
      }
    }
    return registrations;
  } catch {
    return {};
  }
}

function parseDispatches(raw: unknown): Dispatches {
  if (typeof raw !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const dispatches: Dispatches = {};
    for (const [tag, value] of Object.entries(parsed)) {
      if (!isCacheTag(tag) || value === null || typeof value !== "object") continue;
      const record = value as { generation?: unknown; at?: unknown };
      if (typeof record.at !== "string" || !Number.isFinite(Date.parse(record.at))) continue;
      const generation = record.generation;
      if (
        generation !== null &&
        !(
          (typeof generation === "string" && generation.length > 0) ||
          (typeof generation === "number" && Number.isSafeInteger(generation) && generation >= 0)
        )
      ) {
        continue;
      }
      dispatches[tag] = { generation, at: record.at };
    }
    return dispatches;
  } catch {
    return {};
  }
}

async function readState(executor: SqlExecutor): Promise<PendingTagsState> {
  const result = await executor.execute({
    sql: "SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?)",
    args: [PENDING_TAGS_KEY, PENDING_TAGS_GEN_KEY, PENDING_TAGS_DISPATCHED_KEY],
  });
  let raw: string | null = null;
  let registrationsRaw: unknown = null;
  let dispatchedRaw: unknown = null;
  for (const row of result.rows) {
    if (row["key"] === PENDING_TAGS_KEY) {
      raw = typeof row["value_json"] === "string" ? row["value_json"] : null;
    } else if (row["key"] === PENDING_TAGS_GEN_KEY) {
      registrationsRaw = row["value_json"];
    } else if (row["key"] === PENDING_TAGS_DISPATCHED_KEY) {
      dispatchedRaw = row["value_json"];
    }
  }

  let tags: CacheTag[] = [];
  let corrupt = false;
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        tags = normalizeTags(parsed.filter((value): value is string => typeof value === "string"));
      } else {
        corrupt = true;
      }
    } catch {
      corrupt = true;
    }
  }

  return {
    tags,
    raw,
    registrations: parseRegistrations(registrationsRaw),
    dispatched: parseDispatches(dispatchedRaw),
    corrupt,
  };
}

async function quarantineCorrupt(
  executor: SqlExecutor,
  raw: string,
  nowIso: string,
): Promise<void> {
  await executor.execute({
    sql: `INSERT INTO site_settings (key, value_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [PENDING_TAGS_CORRUPT_KEY, JSON.stringify({ detectedAt: nowIso, raw }), nowIso],
  });
}

/** Persists queue + generations together; callers must already hold a write tx. */
async function writeState(
  executor: SqlExecutor,
  tags: readonly CacheTag[],
  registrations: Readonly<Registrations>,
  dispatched: Readonly<Dispatches>,
  nowIso: string,
): Promise<void> {
  const kept: Registrations = {};
  const keptDispatches: Dispatches = {};
  for (const tag of tags) {
    const generation = registrations[tag];
    if (generation !== undefined) kept[tag] = generation;
    const record = dispatched[tag];
    if (record === undefined) continue;
    const matches =
      generation === undefined ? record.generation === null : record.generation === generation;
    if (matches) keptDispatches[tag] = record;
  }
  await executor.execute({
    sql: `INSERT INTO site_settings (key, value_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [PENDING_TAGS_KEY, JSON.stringify(tags), nowIso],
  });
  await executor.execute({
    sql: `INSERT INTO site_settings (key, value_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [PENDING_TAGS_GEN_KEY, JSON.stringify(kept), nowIso],
  });
  await executor.execute({
    sql: `INSERT INTO site_settings (key, value_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [PENDING_TAGS_DISPATCHED_KEY, JSON.stringify(keptDispatches), nowIso],
  });
}

export async function loadPendingTags(client: SqlExecutor): Promise<CacheTag[]> {
  const state = await readState(client);
  return state.tags;
}

/**
 * Transactional read-merge-write. Re-registering an existing tag bumps its
 * generation, which keeps a concurrent confirm from clearing the newer intent.
 */
export async function mergePendingTagsInTransaction(
  tx: SqlExecutor,
  tags: readonly string[],
  now = new Date(),
): Promise<PendingTagsMerge> {
  const accepted = normalizeTags(tags);
  const nowIso = now.toISOString();
  const state = await readState(tx);
  if (state.corrupt && state.raw !== null) {
    await quarantineCorrupt(tx, state.raw, nowIso);
  }

  if (accepted.length === 0 && !state.corrupt) {
    return {
      requested: [],
      tags: state.tags,
      snapshot:
        state.raw === null ? null : { raw: state.raw, registrations: { ...state.registrations } },
      overCapacity: state.tags.length > MAX_PENDING_TAGS,
    };
  }

  const merged = Array.from(new Set<CacheTag>([...(state.corrupt ? [] : state.tags), ...accepted]));
  if (merged.length > PENDING_TAGS_HARD_LIMIT) {
    throw new PendingTagsCapacityError(merged.length);
  }

  const registrations: Registrations = state.corrupt ? {} : { ...state.registrations };
  if (accepted.length > 0) {
    const generation = randomUUID();
    for (const tag of accepted) registrations[tag] = generation;
  }
  const dispatched: Dispatches = state.corrupt ? {} : { ...state.dispatched };
  for (const tag of accepted) delete dispatched[tag];
  await writeState(tx, merged, registrations, dispatched, nowIso);
  return {
    requested: accepted,
    tags: merged,
    snapshot: { raw: JSON.stringify(merged), registrations: { ...registrations } },
    overCapacity: merged.length > MAX_PENDING_TAGS,
  };
}

function normalizeTags2(raw: unknown): CacheTag[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeTags(parsed.filter((tag): tag is string => typeof tag === "string"));
  } catch {
    return [];
  }
}

/**
 * Reads the overflow sidecar. Large fan-outs are chunked so one Turso row can
 * never approach the SQLite/libSQL row-size ceiling; the legacy single key is
 * still read so a deploy does not lose an in-flight overflow.
 */
export async function loadOverflowPendingTags(client: SqlExecutor): Promise<CacheTag[]> {
  const result = await client.execute({
    sql: "SELECT key, value_json FROM site_settings WHERE key = ? OR key LIKE ? ORDER BY key",
    args: [PENDING_TAGS_BULK_KEY, `${PENDING_TAGS_BULK_CHUNK_PREFIX}%`],
  });
  const tags: CacheTag[] = [];
  for (const row of result.rows) {
    tags.push(...normalizeTags2(row["value_json"]));
  }
  return normalizeTags(tags);
}

async function writeBulk(
  executor: SqlExecutor,
  tags: readonly CacheTag[],
  nowIso: string,
): Promise<void> {
  const unique = Array.from(new Set(tags));
  const chunks: CacheTag[][] = [];
  for (let index = 0; index < unique.length; index += PENDING_TAGS_BULK_CHUNK_SIZE) {
    chunks.push(unique.slice(index, index + PENDING_TAGS_BULK_CHUNK_SIZE));
  }
  const keys = chunks.map(
    (_, index) => `${PENDING_TAGS_BULK_CHUNK_PREFIX}${String(index).padStart(4, "0")}`,
  );
  for (let index = 0; index < chunks.length; index += 1) {
    const key = keys[index];
    const chunk = chunks[index];
    if (key === undefined || chunk === undefined) continue;
    await executor.execute({
      sql: `INSERT INTO site_settings (key, value_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      args: [key, JSON.stringify(chunk), nowIso],
    });
  }
  if (keys.length === 0) {
    await executor.execute({
      sql: "DELETE FROM site_settings WHERE key = ? OR key LIKE ?",
      args: [PENDING_TAGS_BULK_KEY, `${PENDING_TAGS_BULK_CHUNK_PREFIX}%`],
    });
    return;
  }
  const placeholders = keys.map(() => "?").join(", ");
  await executor.execute({
    sql: `DELETE FROM site_settings
           WHERE (key = ? OR key LIKE ?) AND key NOT IN (${placeholders})`,
    args: [PENDING_TAGS_BULK_KEY, `${PENDING_TAGS_BULK_CHUNK_PREFIX}%`, ...keys],
  });
}

/**
 * D22 variant: keeps the queue under the hard limit by moving excess `author:`
 * tags to the durable bulk sidecar in the same transaction. Credited authors,
 * events and every non-author tag always enter the main queue first.
 */
export async function mergePendingTagsWithOverflowInTransaction(
  tx: SqlExecutor,
  tags: readonly string[],
  now = new Date(),
): Promise<PendingTagsMerge> {
  const accepted = normalizeTags(tags);
  let state = await readState(tx);
  if (state.corrupt) return mergePendingTagsInTransaction(tx, accepted, now);
  let existing = new Set(state.tags);
  let room = Math.max(0, PENDING_TAGS_HARD_LIMIT - state.tags.length);
  const newNonAuthor = accepted.filter(
    (tag) => !existing.has(tag) && !tag.startsWith("author:"),
  ).length;

  // A popular work can leave the queue full of author tags. Make room for the
  // operation's own non-author tags (work/event/review/salon) by moving the
  // oldest queued author tags into the durable bulk sidecar in the same tx.
  // A takedown must never roll back because a previous takedown had many
  // readers.
  if (newNonAuthor > room) {
    const deficit = newNonAuthor - room;
    const evicted = state.tags.filter((tag) => tag.startsWith("author:")).slice(0, deficit);
    if (evicted.length < deficit) {
      // The queue is full of non-author tags. Park this operation's tags in the
      // durable sidecar instead of rolling the takedown back; the next drain
      // promotes non-author tags first.
      const merge = await mergePendingTagsInTransaction(tx, [], now);
      const bulk = await loadOverflowPendingTags(tx);
      await writeBulk(tx, [...bulk, ...accepted], now.toISOString());
      return { ...merge, requested: accepted };
    }
    const evictedSet = new Set(evicted);
    const bulk = await loadOverflowPendingTags(tx);
    await writeBulk(tx, [...bulk, ...evicted], now.toISOString());
    await writeState(
      tx,
      state.tags.filter((tag) => !evictedSet.has(tag)),
      state.registrations,
      state.dispatched,
      now.toISOString(),
    );
    state = await readState(tx);
    existing = new Set(state.tags);
    room = Math.max(0, PENDING_TAGS_HARD_LIMIT - state.tags.length);
  }

  // Reserve queue slots for the operation's non-author tags first, then admit
  // as many new author tags as still fit.
  let authorSlots = Math.max(0, room - newNonAuthor);
  const keep: CacheTag[] = [];
  const overflow: CacheTag[] = [];
  for (const tag of accepted) {
    const isNew = !existing.has(tag);
    if (!tag.startsWith("author:")) {
      keep.push(tag);
      continue;
    }
    if (isNew && authorSlots === 0) {
      overflow.push(tag);
      continue;
    }
    keep.push(tag);
    if (isNew) authorSlots -= 1;
  }
  if (overflow.length === 0) return mergePendingTagsInTransaction(tx, accepted, now);
  const merge = await mergePendingTagsInTransaction(tx, keep, now);
  const bulk = await loadOverflowPendingTags(tx);
  await writeBulk(tx, [...bulk, ...overflow], now.toISOString());
  return { ...merge, requested: accepted };
}

export async function mergePendingTags(
  client: LibsqlClient,
  tags: readonly string[],
  now = new Date(),
): Promise<PendingTagsMerge> {
  return withWriteRetry(client, (tx) => mergePendingTagsInTransaction(tx, tags, now));
}

interface SettledGeneration {
  readonly generation: string;
  readonly tags: CacheTag[];
  readonly settledAt: string;
  replayed: boolean;
}

function parseSettled(raw: unknown): SettledGeneration[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: SettledGeneration[] = [];
    for (const value of parsed) {
      if (value === null || typeof value !== "object") continue;
      const record = value as Record<string, unknown>;
      if (typeof record.generation !== "string" || typeof record.settledAt !== "string") continue;
      if (!Array.isArray(record.tags)) continue;
      const tags = normalizeTags(
        record.tags.filter((tag): tag is string => typeof tag === "string"),
      );
      if (tags.length === 0) continue;
      entries.push({
        generation: record.generation,
        tags,
        settledAt: record.settledAt,
        replayed: record.replayed === true,
      });
    }
    return compactSettled(entries);
  } catch {
    return [];
  }
}

async function readSetting(executor: SqlExecutor, key: string): Promise<unknown> {
  const result = await executor.execute({
    sql: "SELECT value_json FROM site_settings WHERE key = ? LIMIT 1",
    args: [key],
  });
  return result.rows[0]?.["value_json"] ?? null;
}

function compactSettled(entries: readonly SettledGeneration[]): SettledGeneration[] {
  const kept = [...entries];
  while (kept.length > MAX_SETTLED_GENERATIONS) {
    const replayedIndex = kept.findIndex((entry) => entry.replayed);
    if (replayedIndex >= 0) kept.splice(replayedIndex, 1);
    else kept.shift();
  }
  return kept;
}

async function writeSettled(
  executor: SqlExecutor,
  entries: readonly SettledGeneration[],
  nowIso: string,
): Promise<void> {
  await executor.execute({
    sql: `INSERT INTO site_settings (key, value_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [PENDING_TAGS_SETTLED_KEY, JSON.stringify(compactSettled(entries)), nowIso],
  });
}

export interface DrainResult {
  /** Tags whose queued generation was confirmed and removed in this drain. */
  revalidated: CacheTag[];
  remaining: CacheTag[];
  conflicts: number;
  /** True when a corrupt `cache.pending_tags` value was quarantined and reset. */
  corrupt: boolean;
  /** Number of batch transactions committed. */
  batches: number;
  /** Tags dispatched for the first time in this drain (kept queued). */
  dispatched: CacheTag[];
  /** Tags already dispatched once and still waiting out the confirm delay. */
  deferred: CacheTag[];
  /** Tags whose revalidation callback threw in this drain. */
  failed: CacheTag[];
  /** Durable high-fanout overflow still waiting for promotion (count). */
  bulkRemaining: number;
}

interface DrainAttempt {
  readonly applied: boolean;
  readonly cleared: CacheTag[];
}

async function applyDrainBatch(
  client: LibsqlClient,
  confirmed: readonly CacheTag[],
  dispatched: Readonly<Dispatches>,
  snapshot: PendingTagsState,
  nowIso: string,
): Promise<DrainAttempt> {
  return withWriteRetry(client, async (tx) => {
    const fresh = await readState(tx);
    if (fresh.corrupt || fresh.raw !== snapshot.raw) return { applied: false, cleared: [] };
    const cleared = confirmed.filter(
      (tag) => fresh.registrations[tag] === snapshot.registrations[tag],
    );
    const clearedSet = new Set(cleared);
    const remaining = fresh.tags.filter((tag) => !clearedSet.has(tag));
    await writeState(tx, remaining, fresh.registrations, dispatched, nowIso);
    if (cleared.length > 0) {
      const settled = parseSettled(await readSetting(tx, PENDING_TAGS_SETTLED_KEY));
      settled.push({
        generation: randomUUID(),
        tags: cleared,
        settledAt: nowIso,
        replayed: false,
      });
      await writeSettled(tx, settled, nowIso);
    }
    return { applied: true, cleared };
  });
}

/**
 * Drains `cache.pending_tags` in bounded batches using a two-pass handshake:
 * the first drain dispatches each tag and records `{ generation, at }` in
 * `cache.pending_tags_dispatched`; a later drain at least
 * `PENDING_TAGS_CONFIRM_DELAY_MS` afterwards dispatches the same generation
 * again and only then removes it. A re-registration bumps the generation, so a
 * stale confirmation can never erase newer intent. Failed dispatches stay
 * queued and are reported. Concurrent writers are detected through the raw
 * queue CAS and retried.
 */
export async function drainPendingTags(
  client: LibsqlClient,
  revalidate: (tag: CacheTag) => void | Promise<void>,
  maxRetries = 3,
  now = new Date(),
): Promise<DrainResult> {
  const revalidated: CacheTag[] = [];
  const dispatched: CacheTag[] = [];
  const deferred: CacheTag[] = [];
  const failed: CacheTag[] = [];
  let conflicts = 0;
  let corrupt = false;
  let batches = 0;
  const visited = new Set<CacheTag>();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();

  const result = async (): Promise<DrainResult> => ({
    revalidated: [...new Set(revalidated)],
    remaining: await loadPendingTags(client),
    conflicts,
    corrupt,
    batches,
    dispatched: [...new Set(dispatched)],
    deferred: [...new Set(deferred)],
    failed: [...new Set(failed)],
    bulkRemaining: (await loadOverflowPendingTags(client)).length,
  });

  // Repair the crash window: a generation confirmed by the previous drain but
  // never flushed by the platform is re-emitted once on the next drain. This is
  // idempotent (revalidateTag is a set operation) and bounded by the settled
  // ring, so a later cron tick closes a lost purge without unbounded replay.
  const settled = parseSettled(await readSetting(client, PENDING_TAGS_SETTLED_KEY));
  const pendingReplay = settled.filter((entry) => !entry.replayed);
  if (pendingReplay.length > 0) {
    // Revalidate outside the write transaction: a slow platform callback must
    // never hold the Turso/SQLite write lock or roll back the replay flags.
    const replayedGenerations = new Set<string>();
    for (const entry of pendingReplay) {
      try {
        for (const tag of entry.tags) await revalidate(tag);
        revalidated.push(...entry.tags);
        replayedGenerations.add(entry.generation);
      } catch {
        failed.push(...entry.tags);
      }
    }
    if (replayedGenerations.size > 0) {
      await withWriteRetry(client, async (tx) => {
        const fresh = parseSettled(await readSetting(tx, PENDING_TAGS_SETTLED_KEY));
        for (const entry of fresh) {
          if (replayedGenerations.has(entry.generation)) entry.replayed = true;
        }
        await writeSettled(tx, fresh, nowIso);
      });
    }
  }

  // Promote one bounded batch of high-fanout overflow per drain. Promotion is
  // atomic with the bulk CAS; a crash leaves the batch in the sidecar.
  try {
    await withWriteRetry(client, async (tx) => {
      const bulk = await loadOverflowPendingTags(tx);
      if (bulk.length === 0) return;
      const ordered = [
        ...bulk.filter((tag) => !tag.startsWith("author:")),
        ...bulk.filter((tag) => tag.startsWith("author:")),
      ];
      const state = await readState(tx);
      const room = Math.max(0, PENDING_TAGS_HARD_LIMIT - state.tags.length);
      if (room === 0) return;
      const take = ordered.slice(0, Math.min(MAX_PENDING_TAGS, room));
      await mergePendingTagsInTransaction(tx, take, now);
      await writeBulk(tx, ordered.slice(take.length), nowIso);
      batches += 1;
    });
  } catch {
    // Keep the overflow durable for the next tick rather than failing the drain.
  }

  for (let round = 0; round < MAX_DRAIN_ROUNDS; round += 1) {
    let progressed = false;
    for (let attempt = 0; attempt < maxRetries; attempt += 1) {
      const state = await readState(client);
      if (state.corrupt) {
        if (state.raw !== null) {
          const raw = state.raw;
          const applied = await withWriteRetry(client, async (tx) => {
            const fresh = await readState(tx);
            if (fresh.raw !== raw || !fresh.corrupt) return false;
            await quarantineCorrupt(tx, raw, nowIso);
            await writeState(tx, [], {}, {}, nowIso);
            return true;
          });
          if (applied) {
            corrupt = true;
            batches += 1;
            progressed = true;
          }
        }
        break;
      }

      const batch = state.tags.filter((tag) => !visited.has(tag)).slice(0, MAX_PENDING_TAGS);
      if (batch.length === 0) return result();

      const nextDispatched: Dispatches = { ...state.dispatched };
      const confirmed: CacheTag[] = [];
      for (const tag of batch) {
        const generation = state.registrations[tag];
        const record = state.dispatched[tag];
        const matches =
          record !== undefined &&
          (generation === undefined
            ? record.generation === null
            : record.generation === generation);
        if (matches) {
          const dispatchedAt = Date.parse(record.at);
          if (
            Number.isFinite(dispatchedAt) &&
            nowMs - dispatchedAt < PENDING_TAGS_CONFIRM_DELAY_MS
          ) {
            deferred.push(tag);
            continue;
          }
          try {
            await revalidate(tag);
            confirmed.push(tag);
            delete nextDispatched[tag];
          } catch {
            failed.push(tag);
          }
          continue;
        }
        try {
          await revalidate(tag);
          nextDispatched[tag] = { generation: generation ?? null, at: nowIso };
          dispatched.push(tag);
        } catch {
          failed.push(tag);
        }
      }

      const applied = await applyDrainBatch(client, confirmed, nextDispatched, state, nowIso);
      if (!applied.applied) {
        conflicts += 1;
        continue;
      }
      batches += 1;
      progressed = true;
      revalidated.push(...applied.cleared);
      for (const tag of batch) visited.add(tag);
      break;
    }
    if (!progressed) break;
  }

  return result();
}
