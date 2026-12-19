"use client";

import { deleteNativeDataFile, readNativeDataUtf8, writeNativeDataUtf8 } from "./native-bridge";

export const OFFLINE_DB_NAME = "powlshaw-offline-reading-v1";
export const OFFLINE_STORE_NAME = "entries";
export const OFFLINE_AUTO_CACHE_KEY = "ps-offline-auto-cache";
export const OFFLINE_MAX_RECENT_ITEMS = 30;
export const OFFLINE_CHANGE_EVENT = "ps-offline-cache-change";

const NATIVE_LIBRARY_DIR = "offline-library";
const NATIVE_INDEX_PATH = `${NATIVE_LIBRARY_DIR}/index.json`;

export interface OfflineReadingMeta {
  readonly key: string;
  readonly kind: "work" | "reading";
  readonly title: string;
  readonly subtitle: string | null;
  readonly authorLabel: string;
  readonly href: string;
  readonly wordCount: number;
  readonly pinned: boolean;
  readonly savedAt: number;
  readonly updatedAt: number;
}

export interface OfflineReadingEntry extends OfflineReadingMeta {
  readonly contentHtml: string;
}

export interface OfflineReadingSaveInput {
  readonly key: string;
  readonly kind: "work" | "reading";
  readonly title: string;
  readonly subtitle?: string | null;
  readonly authorLabel: string;
  readonly href: string;
  readonly wordCount: number;
  readonly contentHtml: string;
}

function safeNativeFilename(key: string): string {
  const encoded = Array.from(key)
    .map((ch) => (/[a-zA-Z0-9_-]/.test(ch) ? ch : `_${ch.codePointAt(0)?.toString(16) ?? "x"}_`))
    .join("");
  return `${NATIVE_LIBRARY_DIR}/items/${encoded.slice(0, 120)}.json`;
}

function toMeta(entry: OfflineReadingMeta): OfflineReadingMeta {
  return {
    key: entry.key,
    kind: entry.kind,
    title: entry.title,
    subtitle: entry.subtitle,
    authorLabel: entry.authorLabel,
    href: entry.href,
    wordCount: entry.wordCount,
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

async function idbGetAll(db: IDBDatabase): Promise<OfflineReadingEntry[]> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(OFFLINE_STORE_NAME, "readonly");
      const req = tx.objectStore(OFFLINE_STORE_NAME).getAll();
      req.onsuccess = () =>
        resolve(Array.isArray(req.result) ? (req.result as OfflineReadingEntry[]) : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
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
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbDeleteKeys(db: IDBDatabase, keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(OFFLINE_STORE_NAME, "readwrite");
      const store = tx.objectStore(OFFLINE_STORE_NAME);
      for (const key of keys) {
        store.delete(key);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function syncNativeMirror(
  allEntries: readonly OfflineReadingMeta[],
  writtenEntry?: OfflineReadingEntry,
  removedKeys: readonly string[] = [],
): Promise<void> {
  if (writtenEntry) {
    await writeNativeDataUtf8(safeNativeFilename(writtenEntry.key), JSON.stringify(writtenEntry));
  }
  for (const key of removedKeys) {
    await deleteNativeDataFile(safeNativeFilename(key));
  }
  const indexPayload = {
    version: 1,
    updatedAt: Date.now(),
    items: allEntries
      .map((entry) => ({
        ...toMeta(entry),
        filePath: safeNativeFilename(entry.key),
      }))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt),
  };
  await writeNativeDataUtf8(NATIVE_INDEX_PATH, JSON.stringify(indexPayload));
}

export function sortOfflineEntries<T extends OfflineReadingMeta>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
}

export async function listOfflineReadingEntries(): Promise<OfflineReadingMeta[]> {
  const db = await openOfflineDb();
  if (db) {
    try {
      const rows = await idbGetAll(db);
      return sortOfflineEntries(rows.map(toMeta));
    } finally {
      db.close();
    }
  }

  // Fallback to native Capacitor Filesystem index if IndexedDB is unavailable.
  const raw = await readNativeDataUtf8(NATIVE_INDEX_PATH);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { items?: OfflineReadingMeta[] };
    return Array.isArray(parsed.items) ? sortOfflineEntries(parsed.items) : [];
  } catch {
    return [];
  }
}

export async function readOfflineReadingEntry(key: string): Promise<OfflineReadingEntry | null> {
  const db = await openOfflineDb();
  if (db) {
    try {
      const hit = await idbGet(db, key);
      if (hit) return hit;
    } finally {
      db.close();
    }
  }

  const raw = await readNativeDataUtf8(safeNativeFilename(key));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as OfflineReadingEntry;
  } catch {
    return null;
  }
}

export async function upsertOfflineReadingEntry(
  input: OfflineReadingSaveInput,
  options: { readonly mode: "auto" | "pin" | "unpin" },
): Promise<OfflineReadingEntry | null> {
  if (!input.contentHtml || input.contentHtml.trim().length === 0) {
    return null;
  }
  if (options.mode === "auto" && !isOfflineAutoCacheEnabled()) {
    // Still refresh an already pinned entry so the reader keeps the latest text.
    const existing = await readOfflineReadingEntry(input.key);
    if (!existing?.pinned) return null;
  }

  const db = await openOfflineDb();
  const now = Date.now();
  let existing: OfflineReadingEntry | null = null;
  let allBefore: OfflineReadingEntry[] = [];

  if (db) {
    existing = await idbGet(db, input.key);
  } else {
    existing = await readOfflineReadingEntry(input.key);
  }

  const nextPinned =
    options.mode === "pin" ? true : options.mode === "unpin" ? false : Boolean(existing?.pinned);

  const entry: OfflineReadingEntry = {
    key: input.key,
    kind: input.kind,
    title: input.title,
    subtitle: input.subtitle ?? null,
    authorLabel: input.authorLabel,
    href: input.href,
    wordCount: input.wordCount,
    pinned: nextPinned,
    savedAt: existing?.savedAt ?? now,
    updatedAt: now,
    contentHtml: input.contentHtml,
  };

  let evictedKeys: string[] = [];
  if (db) {
    try {
      const putOk = await idbPut(db, entry);
      if (!putOk) return null;
      allBefore = await idbGetAll(db);
      const unpinned = allBefore
        .filter((item) => !item.pinned)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      if (unpinned.length > OFFLINE_MAX_RECENT_ITEMS) {
        evictedKeys = unpinned.slice(OFFLINE_MAX_RECENT_ITEMS).map((item) => item.key);
        await idbDeleteKeys(db, evictedKeys);
      }
      const remaining = allBefore.filter((item) => !evictedKeys.includes(item.key));
      await syncNativeMirror(remaining, entry, evictedKeys);
    } finally {
      db.close();
    }
  } else {
    const existingMeta = await listOfflineReadingEntries();
    const merged: OfflineReadingMeta[] = [
      ...existingMeta.filter((item) => item.key !== entry.key),
      toMeta(entry),
    ];
    await syncNativeMirror(merged, entry, []);
  }

  notifyOfflineChanged();
  return entry;
}

export async function removeOfflineReadingEntry(key: string): Promise<void> {
  const db = await openOfflineDb();
  let remaining: OfflineReadingMeta[] = [];
  if (db) {
    try {
      await idbDeleteKeys(db, [key]);
      remaining = await idbGetAll(db);
    } finally {
      db.close();
    }
  } else {
    const existingMeta = await listOfflineReadingEntries();
    remaining = existingMeta.filter((item) => item.key !== key);
  }
  await syncNativeMirror(remaining, undefined, [key]);
  notifyOfflineChanged();
}

export async function clearOfflineReadingEntries(
  scope: "recent" | "reading" | "all",
): Promise<void> {
  const db = await openOfflineDb();
  let removedKeys: string[] = [];
  let remaining: OfflineReadingEntry[] = [];
  const shouldRemove = (item: OfflineReadingMeta): boolean => {
    if (scope === "all") return true;
    if (scope === "reading") return item.kind === "reading";
    return !item.pinned;
  };
  if (db) {
    try {
      const all = await idbGetAll(db);
      const targets = all.filter(shouldRemove);
      removedKeys = targets.map((item) => item.key);
      await idbDeleteKeys(db, removedKeys);
      remaining = all.filter((item) => !shouldRemove(item));
    } finally {
      db.close();
    }
  } else {
    const raw = await readNativeDataUtf8(NATIVE_INDEX_PATH);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { items?: OfflineReadingMeta[] };
        const items = Array.isArray(parsed.items) ? parsed.items : [];
        removedKeys = items.filter(shouldRemove).map((item) => item.key);
        const keptMeta = items.filter((item) => !shouldRemove(item));
        const loaded: OfflineReadingEntry[] = [];
        for (const meta of keptMeta) {
          const entry = await readOfflineReadingEntry(meta.key);
          if (entry) loaded.push(entry);
        }
        remaining = loaded;
      } catch {
        // Ignore malformed native index
      }
    }
  }
  await syncNativeMirror(remaining, undefined, removedKeys);
  notifyOfflineChanged();
}
