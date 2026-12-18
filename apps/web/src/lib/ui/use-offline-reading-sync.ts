"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { MOBILE_APP_COPY } from "@/config/site-copy";
import type { BookShellActionSlot } from "@/lib/ui/book-shell-context";
import { triggerNativeHaptic } from "@/lib/ui/native-bridge";
import {
  readOfflineReadingEntry,
  upsertOfflineReadingEntry,
  type OfflineReadingSaveInput,
} from "@/lib/ui/offline-cache";

/**
 * Dual-track offline sync hook for `/works/[slug]*` and `/reading/[slug]/[chapter]`:
 * - Automatically caches the rendered work/chapter into IndexedDB (+ native Capacitor Filesystem)
 *   when auto-cache is enabled (capped at 30 unpinned recent entries).
 * - Exposes a `BookShellActionSlot` for explicit one-tap pinning (`离线保存` / `已离线保存`).
 */
export function useOfflineReadingSync(
  input: OfflineReadingSaveInput | null,
): BookShellActionSlot | undefined {
  const [pinned, setPinned] = useState(false);
  const [saving, setSaving] = useState(false);

  const key = input?.key ?? null;
  const kind = input?.kind ?? "work";
  const title = input?.title ?? "";
  const subtitle = input?.subtitle ?? null;
  const authorLabel = input?.authorLabel ?? "";
  const href = input?.href ?? "";
  const wordCount = input?.wordCount ?? 0;
  const contentHtml = input?.contentHtml ?? "";

  useEffect(() => {
    if (!key || contentHtml.trim().length === 0) return;
    let cancelled = false;
    const payload: OfflineReadingSaveInput = {
      key,
      kind,
      title,
      subtitle,
      authorLabel,
      href,
      wordCount,
      contentHtml,
    };
    void (async () => {
      const existing = await readOfflineReadingEntry(key);
      if (!cancelled && existing) {
        setPinned(existing.pinned);
      }
      const saved = await upsertOfflineReadingEntry(payload, { mode: "auto" });
      if (!cancelled && saved) {
        setPinned(saved.pinned);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authorLabel, contentHtml, href, key, kind, subtitle, title, wordCount]);

  const handleTogglePin = useCallback(() => {
    if (!key || contentHtml.trim().length === 0 || saving) return;
    setSaving(true);
    triggerNativeHaptic("light");
    const payload: OfflineReadingSaveInput = {
      key,
      kind,
      title,
      subtitle,
      authorLabel,
      href,
      wordCount,
      contentHtml,
    };
    void upsertOfflineReadingEntry(payload, { mode: pinned ? "unpin" : "pin" })
      .then((result) => {
        if (result) {
          setPinned(result.pinned);
        }
      })
      .finally(() => {
        setSaving(false);
      });
  }, [authorLabel, contentHtml, href, key, kind, pinned, saving, subtitle, title, wordCount]);

  return useMemo(() => {
    if (!key || contentHtml.trim().length === 0) return undefined;
    return {
      label: pinned ? MOBILE_APP_COPY.offlineSavedAction : MOBILE_APP_COPY.offlineSaveAction,
      compactLabel: pinned
        ? MOBILE_APP_COPY.offlineSavedCompact
        : MOBILE_APP_COPY.offlineSaveCompact,
      pressed: pinned,
      disabled: saving,
      onClick: handleTogglePin,
    };
  }, [contentHtml, handleTogglePin, key, pinned, saving]);
}
