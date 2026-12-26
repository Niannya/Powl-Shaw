"use client";

export interface LocalStudioDraftRecord {
  readonly key: string;
  readonly title: string;
  readonly subtitleHook: string;
  readonly motifTag: string;
  readonly contentHtml: string;
  readonly contentDocJson: string | null;
  readonly rawCustomCss: string;
  readonly sidenotesJson: string;
  readonly updatedAt: string;
}

const DB_NAME = "powlshaw-studio-drafts";
const STORE_NAME = "drafts";
const DB_VERSION = 1;

function openStudioDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveLocalStudioDraft(record: LocalStudioDraftRecord): Promise<boolean> {
  const db = await openStudioDb();
  if (!db) {
    try {
      window.localStorage.setItem(`ps:studio:draft:${record.key}`, JSON.stringify(record));
      return true;
    } catch {
      return false;
    }
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function loadLocalStudioDraft(key: string): Promise<LocalStudioDraftRecord | null> {
  const db = await openStudioDb();
  if (!db) {
    try {
      const raw = window.localStorage.getItem(`ps:studio:draft:${key}`);
      if (!raw) return null;
      return JSON.parse(raw) as LocalStudioDraftRecord;
    } catch {
      return null;
    }
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as LocalStudioDraftRecord | undefined) ?? null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function clearLocalStudioDraft(key: string): Promise<void> {
  const db = await openStudioDb();
  if (!db) {
    try {
      window.localStorage.removeItem(`ps:studio:draft:${key}`);
    } catch {
      // Ignore storage error.
    }
    return;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
