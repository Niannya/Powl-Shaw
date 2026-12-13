"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

const STORAGE_KEY = "ps:nav-history";
const MAX_ENTRIES = 30;

let fallbackEntries: string[] | undefined;

function toInAppUrl(url: string): string | null {
  if (typeof window === "undefined" || !url.startsWith("/") || url.startsWith("//")) {
    return null;
  }

  const origin = window.location.origin;
  try {
    const parsed = new URL(url, origin);
    return parsed.origin === origin && !parsed.pathname.startsWith("//")
      ? parsed.pathname + parsed.search
      : null;
  } catch {
    return null;
  }
}

function readEntries(): string[] {
  if (fallbackEntries) return fallbackEntries;

  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(stored)) return [];

    const entries: string[] = [];
    for (const entry of stored.slice(-MAX_ENTRIES)) {
      const url = typeof entry === "string" ? toInAppUrl(entry) : null;
      if (url && url !== entries.at(-1)) entries.push(url);
    }
    return entries;
  } catch {
    return [];
  }
}

function writeEntries(entries: string[]): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    fallbackEntries = undefined;
  } catch {
    fallbackEntries = entries;
  }
}

function previousEntryIndex(entries: readonly string[], currentUrl: string): number {
  return entries.length - (entries.at(-1) === currentUrl ? 2 : 1);
}

export function recordNavigationEntry(url: string): void {
  const entry = toInAppUrl(url);
  if (entry === null) return;

  const entries = readEntries();
  if (entries.at(-1) === entry) return;

  writeEntries([...entries, entry].slice(-MAX_ENTRIES));
}

export function popPreviousInAppUrl(currentUrl: string): string | null {
  const current = toInAppUrl(currentUrl);
  if (current === null) return null;

  const entries = readEntries();
  const index = previousEntryIndex(entries, current);
  const previous = entries[index] ?? null;
  if (previous !== null) {
    // Consume the destination so a redirect back to this page can still advance through history.
    // The tracker records the destination that actually commits.
    writeEntries(entries.slice(0, index));
  }
  return previous;
}

export function NavigationHistoryTracker() {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (pathname === null || searchParams === null) return;

    recordNavigationEntry(window.location.pathname + window.location.search);
  }, [pathname, searchParams]);
  return null;
}
