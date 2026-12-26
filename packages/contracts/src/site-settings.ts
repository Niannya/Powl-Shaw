import { z } from "zod";
import { isCacheTag, type CacheTag } from "./cache-tags.ts";
import {
  COPY_OVERRIDE_KEYS,
  isCopyOverrideKey,
  MAX_COPY_OVERRIDE_LENGTH,
  type CopyOverrideKey,
} from "./site-copy-schema.ts";

export { COPY_OVERRIDE_KEYS, isCopyOverrideKey, MAX_COPY_OVERRIDE_LENGTH, type CopyOverrideKey };

/** V6.0 active migration phases (`10 §1`, `D73` removed `"events"`). */
export const MIGRATION_PHASES = ["works", "reviews"] as const;
export type MigrationPhase = (typeof MIGRATION_PHASES)[number];

/** Safe non-traversing prologue audio asset key (`audio/...` or `/audio/...`, no `..`, `//`, or schemes). */
export const SAFE_PROLOGUE_AUDIO_KEY_REGEX =
  /^\/?audio\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.(?:mp3|ogg|opus|m4a|wav)$/i;

export const prologueAudioAssetKeySchema = z
  .string()
  .min(1)
  .max(256)
  .regex(
    SAFE_PROLOGUE_AUDIO_KEY_REGEX,
    "Audio asset key must be a safe non-traversing audio/<file>.(mp3|ogg|opus|m4a|wav) path",
  )
  .nullable();

export type CopyOverridesMap = Partial<Readonly<Record<CopyOverrideKey, string>>>;

export const copyOverridesSchema = z.custom<CopyOverridesMap>((value) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  for (const [key, entry] of Object.entries(value)) {
    if (!isCopyOverrideKey(key)) return false;
    if (
      typeof entry !== "string" ||
      entry.length === 0 ||
      entry.length > MAX_COPY_OVERRIDE_LENGTH
    ) {
      return false;
    }
  }
  return true;
}, "Invalid site.copy_overrides map: keys must match CopyOverrideKey whitelist and values must be 1..500 chars");

/**
 * Authoritative V6.0 `site_settings` registry (`01 §5.1`, `D73`).
 * - Removed `lore.mode` (dormant per `D73`), `wander.almanac_seed` (replaced by Empty Room),
 *   and retired `wander.etching_pool` (Empty Room converged to pure-text white cube);
 * - Added `prologue.audio_asset_key`.
 */
export const siteSettingSchemas = Object.freeze({
  "home.featured_event_id": z.string().min(1).nullable(),
  "cache.pending_tags": z.array(z.custom<CacheTag>(isCacheTag, "Unregistered cache tag")),
  "clock.excluded_work_ids": z.array(z.string().min(1)),
  "about.charter_md": z.string(),
  "backup.last_verified_at": z.iso.datetime({ precision: 3 }).nullable(),
  "migration.frozen_phases": z.array(z.enum(MIGRATION_PHASES)),
  "prologue.epigraph_pool": z.array(z.string().min(1).max(200)),
  "prologue.audio_asset_key": prologueAudioAssetKeySchema,
  "site.copy_overrides": copyOverridesSchema,
});

export const SITE_SETTINGS = siteSettingSchemas;
export const SITE_SETTING_KEYS = Object.freeze(Object.keys(siteSettingSchemas) as SiteSettingKey[]);

export type SiteSettingKey = keyof typeof siteSettingSchemas;
export type SiteSettingValue<K extends SiteSettingKey> = z.output<(typeof siteSettingSchemas)[K]>;

export function isSiteSettingKey(key: unknown): key is SiteSettingKey {
  return typeof key === "string" && Object.hasOwn(siteSettingSchemas, key);
}
