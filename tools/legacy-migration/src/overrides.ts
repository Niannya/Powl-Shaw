import { readFile } from "node:fs/promises";

export interface LegacyWorkOverride {
  readonly title?: string;
  readonly subtitleHook?: string;
  readonly authorName?: string;
  /** Another source path whose imported row is the canonical record for this work. */
  readonly canonicalSourceId?: string;
  /** Manual review found a planning/administrative document rather than a work. */
  readonly skipReason?: "non_work";
}

export interface LegacyOverrides {
  readonly version: 1;
  readonly works: Readonly<Record<string, LegacyWorkOverride>>;
}

type MutableLegacyWorkOverride = {
  -readonly [Key in keyof LegacyWorkOverride]: LegacyWorkOverride[Key];
};

const EMPTY_OVERRIDES: LegacyOverrides = { version: 1, works: {} };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOverrides(raw: string): LegacyOverrides {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.works)) {
    throw new Error("legacy_overrides_invalid");
  }
  const works: Record<string, LegacyWorkOverride> = {};
  for (const [sourceId, value] of Object.entries(parsed.works)) {
    if (!isRecord(value)) throw new Error(`legacy_override_invalid:${sourceId}`);
    const override: MutableLegacyWorkOverride = {};
    if (typeof value.title === "string" && value.title.trim().length > 0) {
      override.title = value.title.trim();
    }
    if (typeof value.subtitleHook === "string" && value.subtitleHook.trim().length > 0) {
      override.subtitleHook = value.subtitleHook.trim();
    }
    if (typeof value.authorName === "string" && value.authorName.trim().length > 0) {
      override.authorName = value.authorName.trim();
    }
    if (typeof value.canonicalSourceId === "string" && value.canonicalSourceId.trim().length > 0) {
      override.canonicalSourceId = value.canonicalSourceId.trim();
    }
    if (value.skipReason === "non_work") override.skipReason = "non_work";
    works[sourceId] = override;
  }
  return { version: 1, works };
}

/**
 * The versioned override file intentionally uses JSON syntax, which is a valid YAML 1.2
 * subset. That keeps the migration tool dependency-free while preserving the spec's
 * `overrides.yaml` contract.
 */
export async function loadLegacyOverrides(path: string): Promise<LegacyOverrides> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_OVERRIDES;
    throw error;
  }
  return parseOverrides(raw);
}
