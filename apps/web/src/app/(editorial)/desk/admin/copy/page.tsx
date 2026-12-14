import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import {
  isCopyOverrideKey,
  MAX_COPY_OVERRIDE_LENGTH,
  siteSettingSchemas,
  type CopyOverridesMap,
} from "@powlshaw/contracts";
import { requireDeskActor } from "@/app/(editorial)/desk/_data";
import { AdminCopyClient } from "@/components/desk/AdminCopyClient";
import { isAnyCopyAtlasKey, sanitizeExtendedCopyOverrides } from "@/config/copy-atlas";
import { PROLOGUE_CURATED_EPIGRAPH_POOL } from "@/config/site-copy";
import {
  COPY_PENDING_KEYS_SETTING_KEY,
  EXTENDED_COPY_SETTING_KEY,
  getResolvedSiteCopyCached,
} from "@/lib/ui/site-copy-server";
import { STATIC_PROLOGUE_AUDIO_PATH } from "@/lib/ui/prologue-audio-manifest.generated";
import { hasGrant } from "@/server/auth/management";
import { getDatabase } from "@/server/db";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return { title: copy.desk.admin.copyOverridesHeading, robots: { index: false, follow: false } };
}

function parseJsonSafe(raw: unknown): unknown {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function sanitizeCopyOverrides(raw: unknown): CopyOverridesMap {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {};
  }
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
  return clean as CopyOverridesMap;
}

function sanitizePendingKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((item): item is string => isAnyCopyAtlasKey(item)))];
}

export default async function DeskAdminCopyPage() {
  const actor = await requireDeskActor("/desk/admin/copy");
  if (!(await hasGrant((await getDatabase()).client, actor.id, "content"))) {
    redirect("/home");
  }

  const handle = await getDatabase();
  const res = await handle.client.execute({
    sql: `SELECT key, value_json
            FROM site_settings
           WHERE key IN ('site.copy_overrides', ?, ?, 'prologue.epigraph_pool', 'prologue.audio_asset_key')`,
    args: [EXTENDED_COPY_SETTING_KEY, COPY_PENDING_KEYS_SETTING_KEY],
  });

  const byKey = new Map<string, unknown>();
  for (const row of res.rows) {
    const key = row["key"];
    if (typeof key === "string") {
      byKey.set(key, parseJsonSafe(row["value_json"]));
    }
  }

  const initialOverrides = sanitizeCopyOverrides(byKey.get("site.copy_overrides"));
  const initialExtendedOverrides = sanitizeExtendedCopyOverrides(
    byKey.get(EXTENDED_COPY_SETTING_KEY),
  );
  const initialPendingKeys = sanitizePendingKeys(byKey.get(COPY_PENDING_KEYS_SETTING_KEY));

  const parsedPool = siteSettingSchemas["prologue.epigraph_pool"].safeParse(
    byKey.get("prologue.epigraph_pool"),
  );
  const initialEpigraphs =
    parsedPool.success && parsedPool.data.length > 0
      ? parsedPool.data
      : [...PROLOGUE_CURATED_EPIGRAPH_POOL];

  const parsedAudio = siteSettingSchemas["prologue.audio_asset_key"].safeParse(
    byKey.get("prologue.audio_asset_key"),
  );
  const initialAudioAssetKey = parsedAudio.success ? parsedAudio.data : null;

  return (
    <DeskNavigation actor={actor}>
      <AdminCopyClient
        actor={{ username: actor.username, role: actor.role }}
        initialOverrides={initialOverrides}
        initialExtendedOverrides={initialExtendedOverrides}
        initialPendingKeys={initialPendingKeys}
        initialEpigraphs={initialEpigraphs}
        initialAudioAssetKey={initialAudioAssetKey}
        builtInAudioPath={STATIC_PROLOGUE_AUDIO_PATH}
      />
    </DeskNavigation>
  );
}
