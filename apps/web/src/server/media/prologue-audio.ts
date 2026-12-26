import { prologueAudioAssetKeySchema } from "@powlshaw/contracts";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { getStorageProvider } from "../storage";
import type { StorageProvider } from "../storage/types";

export const PROLOGUE_AUDIO_TTL_SECONDS = 120;

export type PrologueAudioDecision =
  { kind: "not_found" } | { kind: "unavailable" } | { kind: "redirect"; location: string };

/** Reads the V6 prologue soundtrack key; malformed or absent settings mean "no audio". */
export async function readPrologueAudioAssetKey(client: LibsqlClient): Promise<string | null> {
  const result = await client.execute({
    sql: "SELECT value_json FROM site_settings WHERE key = 'prologue.audio_asset_key' LIMIT 1",
    args: [],
  });
  const raw = result.rows[0]?.["value_json"];
  if (typeof raw !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const key = prologueAudioAssetKeySchema.safeParse(parsed);
  return key.success ? key.data : null;
}

/** 01 §3 — Range-aware 120s redirect; public /audio/* assets stay same-origin. */
export async function resolvePrologueAudio(
  client: LibsqlClient,
  input: { requestUrl: string; range: string | null },
  storage: Pick<StorageProvider, "signGetUrl"> = getStorageProvider(),
): Promise<PrologueAudioDecision> {
  let assetKey: string | null;
  try {
    assetKey = await readPrologueAudioAssetKey(client);
  } catch {
    return { kind: "unavailable" };
  }
  if (assetKey === null) return { kind: "not_found" };
  if (assetKey.startsWith("/")) {
    return { kind: "redirect", location: new URL(assetKey, input.requestUrl).toString() };
  }
  try {
    const signed = await storage.signGetUrl(
      "media",
      assetKey,
      PROLOGUE_AUDIO_TTL_SECONDS,
      input.range === null ? undefined : { range: input.range },
    );
    return {
      kind: "redirect",
      location: signed.startsWith("http") ? signed : new URL(signed, input.requestUrl).toString(),
    };
  } catch {
    return { kind: "unavailable" };
  }
}
