"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  const key = input?.key ?? null;
  const request = useRef(0);
  const [state, setState] = useState<{
    key: string;
    pinned: boolean;
    status: "idle" | "saving" | "error";
  } | null>(null);
  const pinned = state?.key === key && state.pinned;
  const saving = state?.key === key && state.status === "saving";
  const failed = state?.key === key && state.status === "error";
  const kind = input?.kind ?? "work";
  const accessScope = input?.accessScope;
  const ownerScope = input?.ownerScope;
  const title = input?.title ?? "";
  const subtitle = input?.subtitle ?? null;
  const authorLabel = input?.authorLabel ?? "";
  const href = input?.href ?? "";
  const wordCount = input?.wordCount ?? 0;
  const contentHtml = input?.contentHtml ?? "";

  useEffect(() => {
    if (!key || contentHtml.trim().length === 0) return;
    const id = ++request.current;
    let cancelled = false;
    const payload: OfflineReadingSaveInput = {
      key,
      kind,
      ...(accessScope ? { accessScope } : {}),
      ...(ownerScope !== undefined ? { ownerScope } : {}),
      title,
      subtitle,
      authorLabel,
      href,
      wordCount,
      contentHtml,
    };
    void (async () => {
      const existing = await readOfflineReadingEntry(key, ownerScope);
      if (cancelled || id !== request.current) return;
      setState({ key, pinned: existing?.pinned ?? false, status: "idle" });
      const saved = await upsertOfflineReadingEntry(payload, { mode: "auto" });
      if (!cancelled && id === request.current && saved) {
        setState({ key, pinned: saved.pinned, status: "idle" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    accessScope,
    authorLabel,
    contentHtml,
    href,
    key,
    kind,
    ownerScope,
    subtitle,
    title,
    wordCount,
  ]);

  const handleTogglePin = useCallback(() => {
    if (!key || contentHtml.trim().length === 0 || saving) return;
    const id = ++request.current;
    setState({ key, pinned, status: "saving" });
    triggerNativeHaptic("light");
    const payload: OfflineReadingSaveInput = {
      key,
      kind,
      ...(accessScope ? { accessScope } : {}),
      ...(ownerScope !== undefined ? { ownerScope } : {}),
      title,
      subtitle,
      authorLabel,
      href,
      wordCount,
      contentHtml,
    };
    void upsertOfflineReadingEntry(payload, { mode: pinned ? "unpin" : "pin" })
      .catch(() => null)
      .then((result) => {
        if (id === request.current) {
          setState({ key, pinned: result?.pinned ?? pinned, status: result ? "idle" : "error" });
        }
      });
  }, [
    accessScope,
    authorLabel,
    contentHtml,
    href,
    key,
    kind,
    ownerScope,
    pinned,
    saving,
    subtitle,
    title,
    wordCount,
  ]);

  return useMemo(() => {
    if (!key || contentHtml.trim().length === 0) return undefined;
    return {
      label: failed
        ? MOBILE_APP_COPY.offlineRetryAction
        : pinned
          ? MOBILE_APP_COPY.offlineSavedAction
          : MOBILE_APP_COPY.offlineSaveAction,
      compactLabel: failed
        ? MOBILE_APP_COPY.offlineRetryAction
        : pinned
          ? MOBILE_APP_COPY.offlineSavedCompact
          : MOBILE_APP_COPY.offlineSaveCompact,
      pressed: pinned,
      disabled: saving,
      onClick: handleTogglePin,
    };
  }, [contentHtml, failed, handleTogglePin, key, pinned, saving]);
}
