/**
 * Co-Reading Progress Sync & Offline Queue (`07 §4 R3`, `modern-web-guidance` `full-session-analytics`).
 *
 * - Uses `fetchLater()` when available, falling back to `navigator.sendBeacon()` (with `text/plain`
 *   payload supported by `POST /api/reading/[slug]/progress`) or `fetch(..., { keepalive: true })`.
 * - Buffers failed/offline updates in `localStorage` and replays them automatically once online;
 *   server-side monotonic `MAX(last_chapter_index)` and set-union `completed_chapters_json` guarantee
 *   safe out-of-order delivery.
 */

import { getClientAccountScope } from "./auth-cookie";

const LEGACY_PENDING_QUEUE_KEY = "ps:reading:pending-progress";
const SCOPED_QUEUE_PREFIX = "ps:reading:pending-progress:v2:";

export interface ReadingProgressPayload {
  readonly bookSlug: string;
  readonly lastChapterIndex: number;
  readonly lastScrollParagraph: number;
  readonly completedChapterIndices: readonly number[];
  readonly replaceCompleted?: boolean | undefined;
  readonly spoilerLockEnabled?: boolean | undefined;
  readonly clientRecordedAt: string;
  /** Opaque per-account client scope (`P1-06`). Never sent to server; prevents cross-account replay. */
  readonly accountScope?: string | null | undefined;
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

export function clearPendingReadingProgress(explicitScope?: string | null): void {
  if (typeof window === "undefined") return;
  dropLegacyOwnerlessQueue();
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
 * Unload/background beacon flush (`07 §4 R3`):
 * Dispatches synchronously on `visibilitychange` (`hidden`) or `pagehide` via `navigator.sendBeacon`
 * (or `fetchLater` when supported), falling back to account-scoped `localStorage` queue when offline.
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
    // Fall through to fetchLater / keepalive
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
    // Fall through to keepalive fetch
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
    enqueuePendingProgress(payload);
    return false;
  }
}
