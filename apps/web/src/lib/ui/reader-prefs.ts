"use client";

import { useEffect, useSyncExternalStore } from "react";
import { preserveReadingScrollPosition } from "./reading-fonts";

export const FONT_SIZE_STEPS_PX = [14, 15.5, 17, 19, 21] as const;
export const FONT_STEP_STORAGE_KEY = "ps-book-font-step" as const;
export const GLOBAL_STANDARD_PAPER_KEY = "ps:reader:standard_paper" as const;
const LEGACY_STANDARD_PAPER_KEY = "ps-standard-paper" as const;
export const BOOK_PREFS_EVENT = "ps:book-prefs" as const;

export function perWorkStandardPaperKey(workSlug: string): string {
  return `ps:reader:standard_paper:${workSlug}`;
}

export function subscribeReaderPrefs(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(BOOK_PREFS_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(BOOK_PREFS_EVENT, onStoreChange);
  };
}

export function readFontStepSnapshot(): number {
  if (typeof window === "undefined") return 2;
  try {
    const raw = window.localStorage.getItem(FONT_STEP_STORAGE_KEY);
    if (raw === null) return 2;
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed < FONT_SIZE_STEPS_PX.length) {
      return parsed;
    }
  } catch {
    // Ignore storage access errors.
  }
  return 2;
}

export function writeFontStep(stepIndex: number): void {
  const clamped = Math.min(FONT_SIZE_STEPS_PX.length - 1, Math.max(0, Math.trunc(stepIndex)));
  const px = FONT_SIZE_STEPS_PX[clamped] ?? 17;
  preserveReadingScrollPosition(() => {
    try {
      window.localStorage.setItem(FONT_STEP_STORAGE_KEY, String(clamped));
      document.documentElement.style.setProperty("--reading-font-size", `${px}px`);
      window.dispatchEvent(new Event(BOOK_PREFS_EVENT));
    } catch {
      // Ignore storage error.
    }
  });
}

export function readGlobalStandardPaper(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const primary = window.localStorage.getItem(GLOBAL_STANDARD_PAPER_KEY);
    if (primary !== null) return primary === "1" || primary === "true";
    return window.localStorage.getItem(LEGACY_STANDARD_PAPER_KEY) === "1";
  } catch {
    return false;
  }
}

export function readWorkStandardPaperOverride(workSlug: string | null): boolean | null {
  if (typeof window === "undefined" || !workSlug) return null;
  try {
    const raw = window.localStorage.getItem(perWorkStandardPaperKey(workSlug));
    if (raw === "1" || raw === "true") return true;
    if (raw === "0" || raw === "false") return false;
    return null;
  } catch {
    return null;
  }
}

export function setGlobalStandardPaper(enabled: boolean): void {
  try {
    if (enabled) {
      window.localStorage.setItem(GLOBAL_STANDARD_PAPER_KEY, "1");
      window.localStorage.setItem(LEGACY_STANDARD_PAPER_KEY, "1");
    } else {
      window.localStorage.removeItem(GLOBAL_STANDARD_PAPER_KEY);
      window.localStorage.removeItem(LEGACY_STANDARD_PAPER_KEY);
    }
    window.dispatchEvent(new Event(BOOK_PREFS_EVENT));
  } catch {
    // Ignore storage error.
  }
}

export function setWorkStandardPaperOverride(workSlug: string, enabled: boolean | null): void {
  try {
    const key = perWorkStandardPaperKey(workSlug);
    if (enabled === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, enabled ? "1" : "0");
    }
    window.dispatchEvent(new Event(BOOK_PREFS_EVENT));
  } catch {
    // Ignore storage error.
  }
}

/**
 * Dual-layer `[标准纸本]` escape valve hook (`04 §4 R3`):
 * Combines global `ps:reader:standard_paper` with optional per-work override `ps:reader:standard_paper:<workSlug>`.
 */
export function useReaderPrefs(workSlug: string | null = null) {
  const fontStepIndex = useSyncExternalStore(subscribeReaderPrefs, readFontStepSnapshot, () => 2);
  const globalStandardPaper = useSyncExternalStore(
    subscribeReaderPrefs,
    readGlobalStandardPaper,
    () => false,
  );
  const workOverride = useSyncExternalStore(
    subscribeReaderPrefs,
    () => readWorkStandardPaperOverride(workSlug),
    () => null,
  );

  const effectiveStandardPaper = workOverride !== null ? workOverride : globalStandardPaper;
  const activeFontSizePx = FONT_SIZE_STEPS_PX[fontStepIndex] ?? 17;

  useEffect(() => {
    document.documentElement.style.setProperty("--reading-font-size", `${activeFontSizePx}px`);
  }, [activeFontSizePx]);

  return {
    fontStepIndex,
    activeFontSizePx,
    globalStandardPaper,
    workOverride,
    effectiveStandardPaper,
  };
}
