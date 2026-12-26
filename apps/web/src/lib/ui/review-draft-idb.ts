/**
 * IndexedDB offline draft store for the in-place `/reviews/[eventSlug]` review composer (`06 §3.1`).
 * Never throws when IndexedDB is unavailable (e.g. private browsing / SSR); fails silently to no-op.
 */

const DB_NAME = "powlshaw-review-drafts-v1";
const STORE_NAME = "drafts";
const DB_VERSION = 1;

export interface ReviewDraftCitation {
  readonly toReviewRef: string;
  readonly targetJudgeDisplayName: string;
  readonly quotedExcerpt: string;
  readonly quotePrefix: string;
  readonly quoteSuffix: string;
  readonly targetParagraphIndex: number;
}

export interface ReviewDraftRecord {
  readonly asSelf?: boolean;
  readonly key: string;
  readonly judgeDisplayName: string;
  readonly bodyMarkdown: string;
  readonly passVote: "pass" | "fail" | "abstain" | null;
  readonly bindPublicJudgeProfile: boolean;
  readonly bindAuthorSlug: string | null;
  readonly citations: readonly ReviewDraftCitation[];
  readonly updatedAt: string;
}

export function buildReviewDraftKey(
  eventSlug: string,
  trackSlug: string,
  workSlug: string | null,
  accountScope: string | null = null,
): string {
  const scopePrefix = accountScope ? `acct:${accountScope}::` : "";
  return `${scopePrefix}${eventSlug}::${trackSlug}::${workSlug ?? "__tea_room__"}`;
}

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || typeof window.indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadReviewDraft(key: string): Promise<ReviewDraftRecord | null> {
  const db = await openDraftDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const val = req.result as ReviewDraftRecord | undefined;
        resolve(val && typeof val.key === "string" ? val : null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function saveReviewDraft(record: ReviewDraftRecord): Promise<boolean> {
  const db = await openDraftDb();
  if (!db) return false;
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
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function clearReviewDraft(key: string): Promise<void> {
  const db = await openDraftDb();
  if (!db) return;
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

/** Clears review drafts belonging to the signed-out account (plus legacy ownerless drafts). */
export async function clearReviewDraftsOnLogout(accountScope?: string | null): Promise<void> {
  const db = await openDraftDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAllKeys();
      req.onsuccess = () => {
        const keys = Array.isArray(req.result) ? req.result : [];
        for (const rawKey of keys) {
          if (typeof rawKey !== "string") continue;
          const isLegacyOwnerless = !rawKey.startsWith("acct:");
          const matchesScope = accountScope ? rawKey.startsWith(`acct:${accountScope}::`) : true;
          if (isLegacyOwnerless || matchesScope) {
            store.delete(rawKey);
          }
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
