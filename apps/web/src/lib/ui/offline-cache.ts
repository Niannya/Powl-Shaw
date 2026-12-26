"use client";

import { getClientAccountScope } from "./auth-cookie";
import {
  getCapacitor,
  isCapacitorNative,
  deleteNativeDataFile,
  readNativeDataUtf8,
  writeNativeDataUtf8,
} from "./native-bridge";

export const OFFLINE_DB_NAME = "powlshaw-offline-reading-v1";
export const OFFLINE_STORE_NAME = "entries";
export const OFFLINE_AUTO_CACHE_KEY = "ps-offline-auto-cache";
export const OFFLINE_MAX_RECENT_ITEMS = 30;
export const OFFLINE_CHANGE_EVENT = "ps-offline-cache-change";

const AUTO_REFRESH_INTERVAL_MS = 5 * 60_000;
const NATIVE_LIBRARY_DIR = "offline-library";
const NATIVE_INDEX_PATH = `${NATIVE_LIBRARY_DIR}/index.json`;
const NATIVE_SESSION_PATH = `${NATIVE_LIBRARY_DIR}/session.json`;

// Deduplicate redundant `offline-library/session.json` bridge writes per Filesystem instance.
const syncedNativeScopeByPlugin = new WeakMap<object, string>();

/** Syncs the active opaque account scope into native Data storage so `offline.html` can gate member items. */
export function syncNativeOfflineSessionScope(scope: string | null): Promise<void> {
  // Queued behind any save in flight, which could otherwise restore the scope a sign-out just removed.
  return enqueueWrite(() => writeNativeSessionScope(scope));
}

async function writeNativeSessionScope(scope: string | null): Promise<void> {
  if (!isCapacitorNative()) return;
  const fs = getCapacitor()?.Plugins?.Filesystem;
  if (scope) {
    const ok = await writeNativeDataUtf8(
      NATIVE_SESSION_PATH,
      JSON.stringify({ activeScope: scope }),
    );
    if (ok && fs) syncedNativeScopeByPlugin.set(fs, scope);
  } else {
    await deleteNativeDataFile(NATIVE_SESSION_PATH);
    if (fs) syncedNativeScopeByPlugin.delete(fs);
  }
}

export interface OfflineReadingMeta {
  readonly key: string;
  readonly kind: "work" | "reading";
  /** `"member"` entries (co-reading & members-only works) are isolated per signed-in account (`P1-08`). */
  readonly accessScope?: "public" | "member";
  readonly ownerScope?: string | null;
  readonly title: string;
  readonly subtitle: string | null;
  readonly authorLabel: string;
  readonly href: string;
  readonly wordCount: number;
  /** Position within the book, for previous / next links in the native offline center. */
  readonly chapterOrder?: number;
  readonly pinned: boolean;
  readonly savedAt: number;
  readonly updatedAt: number;
}

export interface OfflineReadingEntry extends OfflineReadingMeta {
  readonly contentHtml: string;
  readonly paragraphMode?: "cjk_indent" | "modern_block";
}

export interface OfflineReadingSaveInput {
  readonly key: string;
  readonly kind: "work" | "reading";
  readonly accessScope?: "public" | "member";
  readonly ownerScope?: string | null;
  readonly title: string;
  readonly subtitle?: string | null;
  readonly authorLabel: string;
  readonly href: string;
  readonly wordCount: number;
  readonly chapterOrder?: number;
  readonly contentHtml: string;
  readonly paragraphMode?: "cjk_indent" | "modern_block";
}

const CONTENT_FIELDS = [
  "kind",
  "accessScope",
  "ownerScope",
  "title",
  "subtitle",
  "authorLabel",
  "href",
  "wordCount",
  "chapterOrder",
  "contentHtml",
  "paragraphMode",
] as const satisfies readonly (keyof OfflineReadingEntry)[];

function hasSameContent(a: OfflineReadingEntry, b: OfflineReadingEntry): boolean {
  return CONTENT_FIELDS.every((field) => a[field] === b[field]);
}

function safeNativeFilename(key: string): string {
  const encoded = Array.from(key)
    .map((ch) => (/[a-zA-Z0-9_-]/.test(ch) ? ch : `_${ch.codePointAt(0)?.toString(16) ?? "x"}_`))
    .join("");
  return `${NATIVE_LIBRARY_DIR}/items/${encoded.slice(0, 120)}.json`;
}

function isRestrictedEntry(entry: Pick<OfflineReadingMeta, "kind" | "accessScope">): boolean {
  // Conservative default (`P1-A`): untagged pre-v0.2.5 cached entries stay hidden until re-authorized.
  return entry.accessScope !== "public";
}

function isVisibleToViewer(
  entry: Pick<OfflineReadingMeta, "kind" | "accessScope" | "ownerScope">,
  viewerScope: string | null,
): boolean {
  if (!isRestrictedEntry(entry)) return true;
  if (!viewerScope) return false;
  // Entries explicitly tagged with an ownerScope require an exact match; legacy untagged reading entries
  // written before v0.2.5 are hidden once signed out and never cross-exposed to another account.
  return typeof entry.ownerScope === "string" && entry.ownerScope === viewerScope;
}

function toMeta(entry: OfflineReadingMeta): OfflineReadingMeta {
  return {
    key: entry.key,
    kind: entry.kind,
    ...(entry.accessScope ? { accessScope: entry.accessScope } : {}),
    ...(entry.ownerScope !== undefined ? { ownerScope: entry.ownerScope } : {}),
    title: entry.title,
    subtitle: entry.subtitle,
    authorLabel: entry.authorLabel,
    href: entry.href,
    wordCount: entry.wordCount,
    ...(entry.chapterOrder !== undefined ? { chapterOrder: entry.chapterOrder } : {}),
    pinned: entry.pinned,
    savedAt: entry.savedAt,
    updatedAt: entry.updatedAt,
  };
}

function notifyOfflineChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(OFFLINE_CHANGE_EVENT));
  }
}

export function isOfflineAutoCacheEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(OFFLINE_AUTO_CACHE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setOfflineAutoCacheEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(OFFLINE_AUTO_CACHE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage restrictions
  }
  notifyOfflineChanged();
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(OFFLINE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(OFFLINE_STORE_NAME)) {
          db.createObjectStore(OFFLINE_STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetAll(db: IDBDatabase): Promise<OfflineReadingEntry[] | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(OFFLINE_STORE_NAME, "readonly");
      const req = tx.objectStore(OFFLINE_STORE_NAME).getAll();
      req.onsuccess = () =>
        resolve(Array.isArray(req.result) ? (req.result as OfflineReadingEntry[]) : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(db: IDBDatabase, key: string): Promise<OfflineReadingEntry | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(OFFLINE_STORE_NAME, "readonly");
      const req = tx.objectStore(OFFLINE_STORE_NAME).get(key);
      req.onsuccess = () => resolve((req.result as OfflineReadingEntry | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(db: IDBDatabase, entry: OfflineReadingEntry): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(OFFLINE_STORE_NAME, "readwrite");
      tx.objectStore(OFFLINE_STORE_NAME).put(entry);
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbDeleteKeys(db: IDBDatabase, keys: readonly string[]): Promise<boolean> {
  if (keys.length === 0) return true;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(OFFLINE_STORE_NAME, "readwrite");
      const store = tx.objectStore(OFFLINE_STORE_NAME);
      for (const key of keys) {
        store.delete(key);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

// An automatic refresh, manual pin, or sign-out can arrive while a write is in flight.
// Keep the entire read/modify/write sequence in order, including native index updates.
let writes = Promise.resolve();
function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const result = writes.then(task);
  writes = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function readNativeIndex(): Promise<OfflineReadingMeta[] | null> {
  const raw = await readNativeDataUtf8(NATIVE_INDEX_PATH);
  if (raw === null) return [];
  if (raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw) as { items?: OfflineReadingMeta[] };
    return Array.isArray(parsed.items) &&
      parsed.items.every(
        (item) =>
          typeof item?.key === "string" &&
          item.key.length > 0 &&
          typeof item.pinned === "boolean" &&
          (item.kind === "reading" || item.kind === "work") &&
          typeof item.title === "string" &&
          typeof item.href === "string" &&
          Number.isFinite(item.updatedAt),
      )
      ? parsed.items
      : null;
  } catch {
    return null;
  }
}

function withinLimit(items: readonly OfflineReadingMeta[]): OfflineReadingMeta[] {
  let recent = 0;
  return sortOfflineEntries(items).filter(
    (item) => item.pinned || ++recent <= OFFLINE_MAX_RECENT_ITEMS,
  );
}

function writeNativeIndex(entries: readonly OfflineReadingMeta[]): Promise<boolean> {
  const indexPayload = {
    version: 1,
    updatedAt: Date.now(),
    items: entries.map((entry) => ({
      ...toMeta(entry),
      filePath: safeNativeFilename(entry.key),
    })),
  };
  return writeNativeDataUtf8(NATIVE_INDEX_PATH, JSON.stringify(indexPayload));
}

async function syncNativeMirror(
  before: readonly OfflineReadingMeta[],
  after: readonly OfflineReadingMeta[],
  writtenEntry: OfflineReadingEntry,
): Promise<boolean> {
  const path = safeNativeFilename(writtenEntry.key);
  if (before.some((item) => item.key !== writtenEntry.key && safeNativeFilename(item.key) === path))
    return false;
  const previous = await readNativeDataUtf8(path);
  if (previous === undefined || !(await writeNativeDataUtf8(path, JSON.stringify(writtenEntry))))
    return false;
  // Commit the addition before evicting anything. Keep evictions indexed
  // until their files are gone, even if a second index write fails.
  const retained = new Set(after.map((item) => item.key));
  const evicted = before.filter((item) => !retained.has(item.key));
  if (!(await writeNativeIndex([...after, ...evicted]))) {
    if (previous !== null) await writeNativeDataUtf8(path, previous);
    else await deleteNativeDataFile(path);
    return false;
  }
  if (evicted.length)
    await removeNativeEntries([...after, ...evicted], (item) => !retained.has(item.key));
  return true;
}

async function removeNativeEntries(
  items: readonly OfflineReadingMeta[],
  shouldRemove: (item: OfflineReadingMeta) => boolean,
) {
  const remaining: OfflineReadingMeta[] = [];
  let complete = true;
  for (const item of items) {
    if (!shouldRemove(item)) remaining.push(item);
    else if (!(await deleteNativeDataFile(safeNativeFilename(item.key)))) {
      remaining.push(item);
      complete = false;
    }
  }
  // A failed commit leaves the old index visible. Retrying a missing file
  // is idempotent on both native platforms.
  if (remaining.length !== items.length && !(await writeNativeIndex(remaining))) return false;
  return complete;
}

export function sortOfflineEntries<T extends OfflineReadingMeta>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
}

export async function listOfflineReadingEntries(
  explicitViewerScope?: string | null,
): Promise<OfflineReadingMeta[] | null> {
  const viewerScope =
    explicitViewerScope !== undefined ? explicitViewerScope : getClientAccountScope();
  const nativeRows = isCapacitorNative() ? await readNativeIndex() : [];
  if (!nativeRows) return null;
  const byKey = new Map(nativeRows.map((item) => [item.key, toMeta(item)]));
  const db = await openOfflineDb();
  if (db) {
    try {
      const rows = await idbGetAll(db);
      if (!rows) return null;
      for (const row of rows) byKey.set(row.key, toMeta(row));
    } finally {
      db.close();
    }
  }
  return sortOfflineEntries(
    [...byKey.values()].filter((item) => isVisibleToViewer(item, viewerScope)),
  );
}

export async function readOfflineReadingEntry(
  key: string,
  explicitViewerScope?: string | null,
): Promise<OfflineReadingEntry | null> {
  const viewerScope =
    explicitViewerScope !== undefined ? explicitViewerScope : getClientAccountScope();
  const db = await openOfflineDb();
  if (db) {
    try {
      const hit = await idbGet(db, key);
      if (hit) return isVisibleToViewer(hit, viewerScope) ? hit : null;
    } finally {
      db.close();
    }
  }

  if (!isCapacitorNative() || !(await readNativeIndex())?.some((item) => item.key === key))
    return null;
  const raw = await readNativeDataUtf8(safeNativeFilename(key));
  if (!raw) return null;
  try {
    const entry = JSON.parse(raw) as OfflineReadingEntry;
    return entry.key === key && isVisibleToViewer(entry, viewerScope) ? entry : null;
  } catch {
    return null;
  }
}

export function upsertOfflineReadingEntry(
  input: OfflineReadingSaveInput,
  options: { readonly mode: "auto" | "pin" | "unpin" },
): Promise<OfflineReadingEntry | null> {
  return enqueueWrite(async () => {
    if (!input.contentHtml.trim()) return null;
    const accessScope: "public" | "member" =
      input.accessScope ?? (input.kind === "reading" ? "member" : "public");
    const ownerScope =
      accessScope === "member" ? (input.ownerScope ?? getClientAccountScope()) : null;
    // Never write a member-restricted work or co-reading chapter without a verified account scope (`P1-08`).
    if (accessScope === "member" && !ownerScope) return null;
    const db = await openOfflineDb();
    const native = isCapacitorNative();
    if (!db && !native) return null;
    try {
      const nativeRows = native ? await readNativeIndex() : [];
      if (!nativeRows) return null;
      const previous = db ? await idbGet(db, input.key) : null;
      const existing = previous ?? nativeRows.find((item) => item.key === input.key);
      if (options.mode === "auto" && !isOfflineAutoCacheEnabled() && !existing?.pinned) return null;
      const now = Date.now();
      const entry: OfflineReadingEntry = {
        ...input,
        accessScope,
        ownerScope,
        subtitle: input.subtitle ?? null,
        pinned: options.mode === "auto" ? Boolean(existing?.pinned) : options.mode === "pin",
        savedAt: existing?.savedAt ?? now,
        updatedAt: now,
      };

      if (native && accessScope === "member" && ownerScope) {
        const fs = getCapacitor()?.Plugins?.Filesystem;
        if (!fs || syncedNativeScopeByPlugin.get(fs) !== ownerScope) {
          await writeNativeSessionScope(ownerScope);
        }
      }

      // Reopening an unchanged page: the stored text (and its native mirror) can stay as it is.
      const unchanged =
        options.mode === "auto" &&
        previous !== null &&
        hasSameContent(previous, entry) &&
        (!native ||
          nativeRows.some(
            (item) => item.key === entry.key && item.updatedAt === previous.updatedAt,
          ));
      if (unchanged && Math.abs(now - previous.updatedAt) < AUTO_REFRESH_INTERVAL_MS) {
        const peers = native ? nativeRows : ((db && (await idbGetAll(db))) ?? []);
        // Eviction goes by `updatedAt`, so a page opened again after others still has to move up.
        if (!peers.some((item) => item.key !== entry.key && item.updatedAt > previous.updatedAt))
          return previous;
      }

      if (db && !(await idbPut(db, entry))) return null;

      if (native) {
        const rows = [toMeta(entry), ...nativeRows.filter((item) => item.key !== entry.key)];
        // Nothing was added when only the time changed, so eviction can wait for the next real save.
        const mirrored = unchanged
          ? await writeNativeIndex(sortOfflineEntries(rows))
          : await syncNativeMirror(nativeRows, withinLimit(rows), entry);
        if (!mirrored) {
          if (db) {
            if (previous) await idbPut(db, previous);
            else await idbDeleteKeys(db, [entry.key]);
          }
          return null;
        }
      }
      if (db && !entry.pinned) {
        const all = (await idbGetAll(db)) ?? [];
        const retained = new Set(
          withinLimit([entry, ...all.filter((i) => i.key !== entry.key)]).map((i) => i.key),
        );
        await idbDeleteKeys(
          db,
          all.filter((i) => !retained.has(i.key)).map((i) => i.key),
        );
      }
      notifyOfflineChanged();
      return entry;
    } finally {
      db?.close();
    }
  });
}

function removeMatching(shouldRemove: (item: OfflineReadingMeta) => boolean): Promise<boolean> {
  return enqueueWrite(async () => {
    const db = await openOfflineDb();
    const native = isCapacitorNative();
    const idbMissingInNative = !db && native && typeof indexedDB !== "undefined";
    try {
      const items = native ? await readNativeIndex() : [];
      if (!items || (!db && !native)) return false;
      // A failed IDB transaction must not unlist the native copy.
      if (db) {
        const rows = await idbGetAll(db);
        if (
          !rows ||
          !(await idbDeleteKeys(
            db,
            rows.filter(shouldRemove).map((item) => item.key),
          ))
        )
          return false;
      }
      const nativeOk = native ? await removeNativeEntries(items, shouldRemove) : true;
      // When IDB failed to open on native, native cleanup still completes (`Neon #2`), while
      // returning false alerts callers that the IDB mirror could not be verified.
      return nativeOk && !idbMissingInNative;
    } finally {
      db?.close();
      notifyOfflineChanged();
    }
  });
}

export function removeOfflineReadingEntry(key: string): Promise<boolean> {
  return removeMatching((item) => item.key === key);
}

export function clearOfflineReadingEntries(
  scope: "recent" | "reading" | "restricted" | "all",
): Promise<boolean> {
  return removeMatching((item) => {
    if (scope === "all") return true;
    if (scope === "restricted") return isRestrictedEntry(item);
    if (scope === "reading") return item.kind === "reading";
    return !item.pinned;
  });
}
