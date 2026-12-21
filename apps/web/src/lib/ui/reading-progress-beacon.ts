/**
 * Co-Reading Progress Sync, Local Instant Resume & Offline Queue (`07 §4 R3`, `modern-web-guidance` `full-session-analytics`).
 *
 * - Decouples active reading position (`currentChapterIndex`, `currentScrollParagraph`, `currentScrollRatio`)
 *   from the monotonic spoiler-lock frontier (`lastChapterIndex`) so re-reading earlier chapters or exiting
 *   via SPA navigation always resumes at the exact place the reader left off.
 * - Maintains an account-scoped synchronous local resume map (`ps:reading:resume:v1:<scope>`) for zero-latency
 *   restoration across SPA transitions and for non-enrolled concluded-book read-only readers.
 * - Uses `fetch(..., { keepalive: true })` / `navigator.sendBeacon()` / `fetchLater()` with offline replay.
 */

import { getClientAccountScope } from "./auth-cookie";

const LEGACY_PENDING_QUEUE_KEY = "ps:reading:pending-progress";
const SCOPED_QUEUE_PREFIX = "ps:reading:pending-progress:v2:";
const SCOPED_RESUME_PREFIX = "ps:reading:resume:v1:";

export interface ReadingProgressPayload {
  readonly bookSlug: string;
  readonly lastChapterIndex: number;
  readonly lastScrollParagraph: number;
  readonly currentChapterIndex?: number | undefined;
  readonly currentScrollParagraph?: number | undefined;
  readonly currentScrollRatio?: number | undefined;
  readonly updatePosition?: boolean | undefined;
  readonly completedChapterIndices: readonly number[];
  readonly replaceCompleted?: boolean | undefined;
  readonly spoilerLockEnabled?: boolean | undefined;
  readonly clientRecordedAt: string;
  /** Opaque per-account client scope (`P1-06`). Prevents cross-account replay. */
  readonly accountScope?: string | null | undefined;
}

export interface LocalReadingResumeEntry {
  readonly bookSlug: string;
  readonly chapterIndex: number;
  readonly scrollParagraph: number;
  readonly scrollRatio: number;
  readonly savedAt: string;
}

type FetchLaterFn = (
  input: string,
  init?: RequestInit & { activateAfter?: number },
) => { readonly activated: boolean };

function resolveQueueScope(explicitScope?: string | null): string | null {
  if (typeof explicitScope === "string" && explicitScope.length > 0) return explicitScope;
  return getClientAccountScope();
}

function queueStorageKey(scope: string): string {
  return `${SCOPED_QUEUE_PREFIX}${scope}`;
}

function resumeStorageKey(scope: string): string {
  return `${SCOPED_RESUME_PREFIX}${scope}`;
}

function dropLegacyOwnerlessQueue(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LEGACY_PENDING_QUEUE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function readPendingQueue(scope: string | null): Record<string, ReadingProgressPayload> {
  if (typeof window === "undefined" || !scope) return {};
  dropLegacyOwnerlessQueue();
  try {
    const raw = window.localStorage.getItem(queueStorageKey(scope));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, ReadingProgressPayload>;
  } catch {
    return {};
  }
}

function writePendingQueue(
  scope: string | null,
  queue: Record<string, ReadingProgressPayload>,
): void {
  if (typeof window === "undefined" || !scope) return;
  try {
    const keys = Object.keys(queue);
    if (keys.length === 0) {
      window.localStorage.removeItem(queueStorageKey(scope));
    } else {
      window.localStorage.setItem(queueStorageKey(scope), JSON.stringify(queue));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function readLocalReadingResumeRaw(explicitScope?: string | null): string {
  const scope = resolveQueueScope(explicitScope);
  if (typeof window === "undefined" || !scope) return "";
  try {
    return window.localStorage.getItem(resumeStorageKey(scope)) ?? "";
  } catch {
    return "";
  }
}

const RESUME_CHANGED_EVENT = "ps:reading-resume-changed";

export function subscribeLocalReadingResume(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key.startsWith(SCOPED_RESUME_PREFIX)) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(RESUME_CHANGED_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(RESUME_CHANGED_EVENT, listener);
  };
}

export function parseLocalReadingResumeMap(raw: string): Record<string, LocalReadingResumeEntry> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, LocalReadingResumeEntry> = {};
    for (const [slug, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null) continue;
      const rec = value as Record<string, unknown>;
      const chapterIndex = Number(rec["chapterIndex"]);
      const scrollParagraph = Number(rec["scrollParagraph"]);
      const scrollRatio = Number(rec["scrollRatio"] ?? 0);
      const savedAt = typeof rec["savedAt"] === "string" ? rec["savedAt"] : "";
      if (!Number.isInteger(chapterIndex) || chapterIndex < 1) continue;
      out[slug] = {
        bookSlug: slug,
        chapterIndex,
        scrollParagraph:
          Number.isInteger(scrollParagraph) && scrollParagraph >= 0 ? scrollParagraph : 0,
        scrollRatio: Number.isFinite(scrollRatio) ? Math.min(1, Math.max(0, scrollRatio)) : 0,
        savedAt,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function readAllLocalReadingResumes(
  explicitScope?: string | null,
): Record<string, LocalReadingResumeEntry> {
  return parseLocalReadingResumeMap(readLocalReadingResumeRaw(explicitScope));
}

export function readLocalReadingResume(
  bookSlug: string,
  explicitScope?: string | null,
): LocalReadingResumeEntry | null {
  return readAllLocalReadingResumes(explicitScope)[bookSlug] ?? null;
}

export function saveLocalReadingResume(
  entry: LocalReadingResumeEntry,
  explicitScope?: string | null,
): void {
  const scope = resolveQueueScope(explicitScope);
  if (typeof window === "undefined" || !scope || !entry.bookSlug) return;
  try {
    const map = readAllLocalReadingResumes(scope);
    map[entry.bookSlug] = {
      bookSlug: entry.bookSlug,
      chapterIndex: Math.max(1, Math.trunc(entry.chapterIndex)),
      scrollParagraph: Math.max(0, Math.trunc(entry.scrollParagraph)),
      scrollRatio: Number.isFinite(entry.scrollRatio)
        ? Math.min(1, Math.max(0, Math.round(entry.scrollRatio * 1000) / 1000))
        : 0,
      savedAt: entry.savedAt || new Date().toISOString(),
    };
    window.localStorage.setItem(resumeStorageKey(scope), JSON.stringify(map));
    window.dispatchEvent(new Event(RESUME_CHANGED_EVENT));
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

export function clearLocalReadingResume(explicitScope?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (explicitScope) {
      window.localStorage.removeItem(resumeStorageKey(explicitScope));
      return;
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(SCOPED_RESUME_PREFIX)) keysToRemove.push(k);
    }
    for (const k of keysToRemove) window.localStorage.removeItem(k);
    window.dispatchEvent(new Event(RESUME_CHANGED_EVENT));
  } catch {
    // Ignore storage errors
  }
}

export function clearPendingReadingProgress(explicitScope?: string | null): void {
  if (typeof window === "undefined") return;
  dropLegacyOwnerlessQueue();
  clearLocalReadingResume(explicitScope);
  try {
    if (explicitScope) {
      window.localStorage.removeItem(queueStorageKey(explicitScope));
      return;
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(SCOPED_QUEUE_PREFIX)) keysToRemove.push(k);
    }
    for (const k of keysToRemove) window.localStorage.removeItem(k);
    window.dispatchEvent(new Event(RESUME_CHANGED_EVENT));
  } catch {
    // Ignore storage errors
  }
}

export function enqueuePendingProgress(payload: ReadingProgressPayload): void {
  const scope = resolveQueueScope(payload.accountScope);
  if (!scope) return;
  const queue = readPendingQueue(scope);
  const prev = queue[payload.bookSlug];
  const scopedPayload: ReadingProgressPayload = { ...payload, accountScope: scope };
  if (prev && payload.replaceCompleted !== true) {
    const mergedCompleted = Array.from(
      new Set([...prev.completedChapterIndices, ...payload.completedChapterIndices]),
    ).sort((a, b) => a - b);
    queue[payload.bookSlug] = {
      ...scopedPayload,
      lastChapterIndex: Math.max(prev.lastChapterIndex, payload.lastChapterIndex),
      lastScrollParagraph:
        payload.lastChapterIndex >= prev.lastChapterIndex
          ? payload.lastScrollParagraph
          : prev.lastScrollParagraph,
      completedChapterIndices: mergedCompleted,
    };
  } else {
    queue[payload.bookSlug] = scopedPayload;
  }
  writePendingQueue(scope, queue);
}

function wirePayload(payload: ReadingProgressPayload): ReadingProgressPayload {
  const scope = resolveQueueScope(payload.accountScope);
  return scope ? { ...payload, accountScope: scope } : payload;
}

export async function postReadingProgress(payload: ReadingProgressPayload): Promise<{
  readonly ok: boolean;
  readonly data?: {
    readonly lastChapterIndex: number;
    readonly lastScrollParagraph: number;
    readonly currentChapterIndex?: number;
    readonly currentScrollParagraph?: number;
    readonly currentScrollRatio?: number;
    readonly lastReadAt?: string;
    readonly completedChapterIndices: readonly number[];
    readonly spoilerLockEnabled: boolean;
  };
}> {
  const scope = resolveQueueScope(payload.accountScope);
  const url = `/api/reading/${encodeURIComponent(payload.bookSlug)}/progress`;
  try {
    const progressInit: RequestInit & { priority?: "high" | "low" | "auto" } = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(wirePayload(payload)),
      priority: "low",
    };
    const res = await fetch(url, progressInit);
    if (!res.ok) {
      if (res.status >= 500) enqueuePendingProgress(payload);
      return { ok: false };
    }
    const data = (await res.json()) as {
      lastChapterIndex: number;
      lastScrollParagraph: number;
      currentChapterIndex?: number;
      currentScrollParagraph?: number;
      currentScrollRatio?: number;
      lastReadAt?: string;
      completedChapterIndices: number[];
      spoilerLockEnabled: boolean;
    };
    const queue = readPendingQueue(scope);
    if (queue[payload.bookSlug]) {
      delete queue[payload.bookSlug];
      writePendingQueue(scope, queue);
    }
    return { ok: true, data };
  } catch {
    enqueuePendingProgress(payload);
    return { ok: false };
  }
}

export async function flushPendingReadingProgress(explicitScope?: string | null): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const scope = resolveQueueScope(explicitScope);
  if (!scope) {
    dropLegacyOwnerlessQueue();
    return;
  }
  const queue = readPendingQueue(scope);
  const entries = Object.values(queue);
  for (const payload of entries) {
    if (payload.accountScope && payload.accountScope !== scope) continue;
    await postReadingProgress({ ...payload, accountScope: scope });
  }
}

/**
 * Unload/navigation beacon flush (`07 §4 R3`):
 * Dispatches synchronously on SPA unmount, `visibilitychange` (`hidden`), or `pagehide`
 * via `navigator.sendBeacon` or `fetch(..., { keepalive: true })`, falling back to account-scoped
 * `localStorage` queue when offline.
 */
export function sendReadingProgressBeacon(payload: ReadingProgressPayload): boolean {
  if (typeof window === "undefined") return false;
  const url = `/api/reading/${encodeURIComponent(payload.bookSlug)}/progress`;
  const serialized = JSON.stringify(wirePayload(payload));

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    enqueuePendingProgress(payload);
    return false;
  }

  try {
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([serialized], { type: "text/plain;charset=UTF-8" });
      const queued = navigator.sendBeacon(url, blob);
      if (queued) return true;
    }
  } catch {
    // Fall through to fetch keepalive / fetchLater
  }

  try {
    void fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: serialized,
      keepalive: true,
    });
    return true;
  } catch {
    // Fall through to fetchLater / offline queue
  }

  try {
    const maybeFetchLater = (globalThis as unknown as { fetchLater?: FetchLaterFn }).fetchLater;
    if (typeof maybeFetchLater === "function") {
      maybeFetchLater(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: serialized,
      });
      return true;
    }
  } catch {
    // Fall through to offline queue
  }

  enqueuePendingProgress(payload);
  return false;
}

/**
 * Compares server resume timestamp vs local resume timestamp and picks the fresher chapter/position.
 */
export function pickFresherResume(
  server: {
    readonly chapterIndex: number;
    readonly scrollParagraph: number;
    readonly scrollRatio: number;
    readonly savedAt: string;
  } | null,
  local: LocalReadingResumeEntry | null,
  options?: { readonly maxChapter?: number | undefined },
): {
  readonly chapterIndex: number;
  readonly scrollParagraph: number;
  readonly scrollRatio: number;
  readonly source: "server" | "local";
} | null {
  const clampChapter = (ch: number) => {
    const base = Math.max(1, Math.trunc(ch));
    return options?.maxChapter && options.maxChapter > 0
      ? Math.min(base, options.maxChapter)
      : base;
  };
  if (!server && !local) return null;
  if (!local) {
    return {
      chapterIndex: clampChapter(server!.chapterIndex),
      scrollParagraph: Math.max(0, server!.scrollParagraph),
      scrollRatio: Math.min(1, Math.max(0, server!.scrollRatio)),
      source: "server",
    };
  }
  if (!server) {
    return {
      chapterIndex: clampChapter(local.chapterIndex),
      scrollParagraph: Math.max(0, local.scrollParagraph),
      scrollRatio: Math.min(1, Math.max(0, local.scrollRatio)),
      source: "local",
    };
  }
  const serverMs = Date.parse(server.savedAt);
  const localMs = Date.parse(local.savedAt);
  const useLocal =
    Number.isFinite(localMs) && (!Number.isFinite(serverMs) || localMs > serverMs);
  if (useLocal) {
    return {
      chapterIndex: clampChapter(local.chapterIndex),
      scrollParagraph: Math.max(0, local.scrollParagraph),
      scrollRatio: Math.min(1, Math.max(0, local.scrollRatio)),
      source: "local",
    };
  }
  return {
    chapterIndex: clampChapter(server.chapterIndex),
    scrollParagraph: Math.max(0, server.scrollParagraph),
    scrollRatio: Math.min(1, Math.max(0, server.scrollRatio)),
    source: "server",
  };
}
