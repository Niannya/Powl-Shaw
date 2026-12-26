/**
 * `/` 门廊 discovery query (`09 §2.1`, `D66`, `D69`, `I-04`).
 *
 * The payload is deliberately tiny and free of aggregates: the epigraph pool,
 * the optional soundtrack key, the frozen founding year and the prologue copy.
 * No `Math.random()` and no work/review totals are allowed inside the cached
 * scope, so the static shell can render `pool[0]` and let the CSP-pinned
 * bootstrap script swap in another line on the first frame.
 */
import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";

import {
  FOUNDED_YEAR,
  isCopyOverrideKey,
  MAX_COPY_OVERRIDE_LENGTH,
  prologueAudioAssetKeySchema,
  siteSettingSchemas,
  type CopyOverridesMap,
  type ProloguePayloadDto,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { DEFAULT_EPIGRAPH_POOL, SITE_COPY, resolveSiteCopy } from "../../config/site-copy";
import { getDatabase } from "../db/index.ts";

const EPIGRAPH_POOL_KEY = "prologue.epigraph_pool";
const AUDIO_ASSET_KEY = "prologue.audio_asset_key";
const COPY_OVERRIDES_KEY = "site.copy_overrides";

/** Hard ceiling from `01 §5.1` / `09 §2.1`; a corrupted setting may not bloat the page. */
const EPIGRAPH_POOL_MAX = 200;

async function readSettingJson(client: LibsqlClient, key: string): Promise<unknown> {
  const result = await client.execute({
    sql: "SELECT value_json FROM site_settings WHERE key = ? LIMIT 1",
    args: [key],
  });
  const raw = result.rows[0]?.["value_json"];
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/**
 * Keep only white-listed dot-path keys with 1..500 char values, so one unknown
 * key in a legitimately stored map cannot discard every valid override.
 */
function sanitizeCopyOverrides(raw: unknown): CopyOverridesMap | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isCopyOverrideKey(key)) continue;
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > MAX_COPY_OVERRIDE_LENGTH
    ) {
      continue;
    }
    clean[key] = value;
  }
  return Object.keys(clean).length > 0 ? (clean as CopyOverridesMap) : null;
}

/**
 * Pure loader used by tests and by the cached wrapper. Missing or malformed
 * settings silently fall back to the frozen defaults (`D67` / `I-04`).
 */
export async function loadPrologueData(client: LibsqlClient): Promise<ProloguePayloadDto> {
  const [rawPool, rawAudio, rawOverrides] = await Promise.all([
    readSettingJson(client, EPIGRAPH_POOL_KEY),
    readSettingJson(client, AUDIO_ASSET_KEY),
    readSettingJson(client, COPY_OVERRIDES_KEY),
  ]);

  const pool = siteSettingSchemas["prologue.epigraph_pool"].safeParse(rawPool);
  const epigraphPool =
    pool.success && pool.data.length > 0
      ? Object.freeze(pool.data.slice(0, EPIGRAPH_POOL_MAX))
      : DEFAULT_EPIGRAPH_POOL;

  const audio = prologueAudioAssetKeySchema.safeParse(rawAudio);
  const audioAssetKey = audio.success ? audio.data : null;

  const overrides = sanitizeCopyOverrides(rawOverrides);
  const copy = overrides === null ? SITE_COPY.prologue : resolveSiteCopy(overrides).prologue;

  return { epigraphPool, audioAssetKey, foundedYear: FOUNDED_YEAR, copy };
}

/** `'prologue'` + `'site-copy'` are the only tags `01 §4` registers for `/`. */
async function getPrologueDataCached(): Promise<ProloguePayloadDto> {
  "use cache";
  cacheLife("hours");
  cacheTag("prologue", "site-copy");
  const handle = await getDatabase();
  return loadPrologueData(handle.client);
}

/**
 * Gate `/` payload for the current request.
 *
 * User ruling `A` (2026-12-08): every runtime render of `/` must be individually
 * nonce-authorized, because Next regenerates a Flight payload with merged prefetch
 * hints (and fresh content) that no build-time SHA-256 list can cover. `connection()`
 * opts this route out of the prerendered shell while the inner `'use cache'` keeps
 * the data cache and its tags, so `revalidateSiteConfigTags(["prologue", "site-copy"])`
 * still publishes portal edits on the next request. `D66`'s "static shell" is recorded
 * as an architecture exception in `docs/handoff/state-core.md`.
 */
export async function getPrologueCachedData(): Promise<ProloguePayloadDto> {
  await connection();
  return getPrologueDataCached();
}
