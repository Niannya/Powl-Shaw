import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createSyncExecutor,
  openDualPartitionStore,
  purgeBook,
  purgeWorkRef,
  resumePendingPurgeJobs,
  stableIdentity,
  importFromGoldenSnapshot,
  type StoragePartition,
  type PurgeHooks,
  type DualPartitionStore,
} from "../apps/mobile/src/storage";

import type {
  GoldenStateSnapshot,
  StoredBook,
  StoredMark,
} from "../apps/mobile/src/storage/golden-store";
import * as storageRepository from "../apps/mobile/src/storage/repository";
import * as nativeModule from "../apps/mobile/src/native";
import {
  DEFAULT_READER_PREFS,
  mirrorAccountPartition,
  importLocalBookFile,
  loadAsset,
  redecodeTxtBookFromStoredBytes,
} from "../apps/mobile/src/storage";

let dir: string, store: DualPartitionStore, db: StoragePartition;
let crash: string, busy: string;
const revoke = vi.fn(),
  quarantine = vi.fn();
const hooks: PurgeHooks = {
  revoke,
  quarantineDelete: async (plan) => {
    quarantine(plan);
    if (crash === "files") throw Error("files");
  },
};
function open() {
  const adapter = createSyncExecutor(
    ({ partition, scope, bookId }) =>
      new DatabaseSync(join(dir, [partition, scope, bookId].filter(Boolean).join("_"))),
  );
  return openDualPartitionStore(
    {
      ...adapter,
      execute: async (s) => {
        if (crash === "account" && /DELETE FROM spine_items/i.test(s.sql)) throw Error("account");
        if (crash === "fts" && /DELETE FROM fts/i.test(s.sql)) throw Error("fts");
        return adapter.execute(s);
      },
      checkpointTruncate: async (h) => {
        const result = await adapter.checkpointTruncate(h);
        if (busy && (busy === "fts") === h.handle.includes("indexes/"))
          return { ...result, busy: 1 };
        return result;
      },
    },
    hooks,
  );
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "powl-storage-"));
  crash = busy = "";
  vi.clearAllMocks();
  store = await open();
  db = await store.account("guest");
});
afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});
function book(
  id: string,
  source_kind: "site_work" | "site_anthology" | "reading_book" | "local" = "site_anthology",
) {
  return {
    id,
    source_kind,
    title: id,
    stable_identity: id,
    format: "TXT",
    created_at: 1,
    remote_ref: source_kind === "site_work" ? "work:w1" : id,
  };
}
function chapter(id: string, slug: string, n: number, ch = "c1") {
  const key = id + "_" + n;
  return db.writeChapter(
    {
      id: key,
      book_id: id,
      canonical_work_slug: slug,
      canonical_chapter_slug: ch,
      kind: "chapter_html",
      relative_path: key,
      size: 5,
      digest: key,
      mime: "text/html",
      state: "ready",
    },
    {
      id: key,
      book_id: id,
      ordinal: n,
      kind: "chapter",
      canonical_work_slug: slug,
      canonical_chapter_slug: ch,
      href: "work:" + slug + "#ch:" + ch,
      asset_id: key,
      fts_rowid: n,
    },
    slug === "w1" ? "erasedsentinel " + ch : "retainedsentinel",
  );
}
const mark = {
  id: "m",
  book_id: "a",
  kind: "note",
  canonical_work_slug: "w1",
  canonical_chapter_slug: "c1",
  quote: "restricted",
  note: "mine",
  locator_json: '{"exact":"restricted"}',
  updated_at: 1,
} as const;
async function seed() {
  await db.put("local_books", book("a"));
  await chapter("a", "w1", 1);
  await chapter("a", "w10", 2);
  await db.upsertMark(mark);
  await db.upsertMark({ ...mark, id: "pure", kind: "highlight", note: "  " });
}
it("installs exactly 20 strict tables, FK, scope checks and partial indexes", async () => {
  const raw = new DatabaseSync(join(dir, "account_guest"));
  try {
    const tables = raw
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
      .all();
    expect(tables.map((t) => t.name)).toEqual(
      "local_books assets spine_items shelves shelf_books preferences reading_progress reading_sessions marks drafts remote_cache publications byos_accounts byos_devices sync_outbox applied_operations sync_cursors sync_conflicts byos_tombstones jobs"
        .split(" ")
        .sort(),
    );
    expect(
      raw
        .prepare("SELECT name FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL")
        .all()
        .map((r) => r.name),
    ).toEqual(
      expect.arrayContaining([
        "idx_spine_work_ref",
        "idx_marks_pinned",
        "idx_marks_work",
        "idx_byos_single_active",
      ]),
    );
    expect(raw.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
    expect(() => raw.exec("INSERT INTO shelves VALUES ('s','device','s',0,0)")).toThrow();
  } finally {
    raw.close();
  }
  await expect(db.put("reading_progress", { book_id: "missing", updated_at: 1 })).rejects.toThrow();
  await expect(db.put("local_books", book("wrong", "local"))).rejects.toThrow();
  await expect(store.account("../guest")).rejects.toThrow();
  await seed();
  await expect(db.upsertMark({ ...mark, pinned: 2 as 1 })).rejects.toThrow();
  await expect(db.upsertMark({ ...mark, anchor_state: "bad" as "anchored" })).rejects.toThrow();
  const account = {
    id: "x",
    provider: "gdrive",
    active: 1,
    account_ref: "x",
    vault_id: "v",
    credential_ref: "c",
    state: "active",
  } as const;
  await store.personal.put("byos_accounts", account);
  await expect(store.personal.put("byos_accounts", { ...account, id: "y" })).rejects.toThrow();
  await store.personal.put("byos_accounts", { ...account, id: "z", active: 0 });
  expect(await (await store.account("other")).list("local_books")).toEqual([]);
});
it("projects a single editable work mark and isolates volume memos and per-book D93 settings", async () => {
  await seed();
  await db.put("local_books", book("b", "site_work"));
  await chapter("b", "w1", 1);
  await db.upsertMark({
    ...mark,
    id: "vol",
    canonical_work_slug: null,
    canonical_chapter_slug: null,
    kind: "book_note",
  });
  await db.upsertMark({ ...mark, book_id: "b", note: "edited" });
  expect((await db.marksFor("a", "w1")).map((m) => m.note)).toContain("edited");
  expect(await db.marksFor("b", "w1")).toHaveLength(2);
  expect(await db.marksFor("a")).toMatchObject([{ id: "vol" }]);
  expect(await db.marksFor("b")).toEqual([]);
  expect(await db.hideSharedBubbles("a")).toBe(false);
  await db.setHideSharedBubbles("a", true);
  await chapter("a", "w1", 3, "c2");
  await store.close();
  store = await open();
  db = await store.account("guest");
  expect(await db.hideSharedBubbles("a")).toBe(true);
  expect(await db.hideSharedBubbles("b")).toBe(false);
});
it("D79 checks each anthology, D22 scrubs every projection without prefix collisions", async () => {
  await seed();
  for (const id of ["b", "c"]) {
    await db.put("local_books", book(id, id === "b" ? "site_work" : "site_anthology"));
    await chapter(id, "w1", 1);
  }
  await purgeWorkRef(db, "work:w1", {
    reason: "D79",
    activeMembershipCount: (id) => (id === "a" ? 0 : 1),
  });
  expect(await db.search("a", "erasedsentinel")).toEqual([]);
  expect(await db.search("b", "erasedsentinel")).toEqual([1]);
  expect(await db.search("c", "erasedsentinel")).toEqual([1]);
  expect(await db.marksFor("b", "w1")).toHaveLength(2);
  await purgeWorkRef(db, "work:w1");
  expect(await db.list("marks")).toMatchObject([
    {
      note: "mine",
      book_id: null,
      quote: null,
      locator_json: null,
      canonical_work_slug: null,
      canonical_chapter_slug: null,
      anchor_state: "detached",
    },
  ]);
  expect(await db.list("spine_items")).toMatchObject([{ canonical_work_slug: "w10" }]);
  expect(await db.search("a", "retainedsentinel")).toEqual([2]);
});
it("deletes only the exact chapter and its cache, sync, draft excerpts and progress", async () => {
  await seed();
  await chapter("a", "w1", 3, "c10");
  for (const ref of ["work:w1#ch:c1", "work:w1#ch:c10"]) {
    await db.put("remote_cache", { kind: "body", remote_ref: ref, payload_json: "{}" });
    await db.put("sync_outbox", {
      operation_id: ref,
      channel: "powlshaw",
      root_ref: "work:w1",
      entity_ref: ref,
      op: "put",
      payload_json: "{}",
      state: "pending",
    });
    await db.put("sync_conflicts", {
      id: ref,
      entity_ref: ref,
      local_version_json: "{}",
      remote_version_json: "{}",
      state: "open",
      created_at: 1,
    });
  }
  await db.put("drafts", {
    id: "d",
    book_id: "a",
    canonical_work_slug: "w1",
    kind: "reading_essay",
    body_json: '{"text":"own","quote":"restricted"}',
    updated_at: 1,
  });
  await db.put("drafts", {
    id: "other",
    book_id: "a",
    canonical_work_slug: "w10",
    kind: "reading_essay",
    body_json: '{"quote":"allowed"}',
    updated_at: 1,
  });
  await db.put("drafts", {
    id: "otherChapter",
    book_id: "a",
    canonical_work_slug: "w1",
    remote_ref: "work:w1#ch:c10",
    kind: "reading_essay",
    body_json: '{"quote":"allowed"}',
    updated_at: 1,
  });
  await db.put("reading_progress", {
    book_id: "a",
    current_locator: '{"href":"work:w1#ch:c1"}',
    completed_json: '["a_1","a_2"]',
    updated_at: 1,
  });
  await purgeWorkRef(db, "work:w1#ch:c1");
  expect(await db.search("a", "erasedsentinel")).toEqual([3]);
  expect((await db.list("assets")).map((a) => a.id)).toEqual(["a_2", "a_3"]);
  for (const t of ["remote_cache", "sync_conflicts", "sync_outbox"] as const) {
    const rows = await db.list(t);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).toContain("c10");
  }
  expect(await db.list("reading_progress")).toMatchObject([
    { current_locator: null, completed_json: '["a_2"]' },
  ]);
  expect(await db.list("drafts")).toMatchObject([
    { body_json: '{"text":"own"}' },
    { body_json: '{"quote":"allowed"}' },
    { body_json: '{"quote":"allowed"}' },
  ]);
});
it.each(["fts", "account", "files"])(
  "blocks reads after a crash at %s and resumes on cold start",
  async (phase) => {
    await seed();
    crash = phase;
    const result = purgeBook(db, "a");
    expect(revoke).toHaveBeenCalledOnce();
    await expect(result).rejects.toThrow(phase);
    await expect(db.list("local_books")).rejects.toThrow();
    await store.close();
    crash = "";
    store = await open();
    db = await store.account("guest");
    expect(await db.list("local_books")).toEqual([]);
    expect(await db.list("assets")).toEqual([]);
    expect(await db.list("marks")).toMatchObject([
      { note: "mine", quote: null, locator_json: null },
    ]);
    expect(await db.list("jobs")).toMatchObject([{ phase: "completed" }]);
    expect(quarantine).toHaveBeenCalled();
    expect(quarantine.mock.calls.at(-1)?.[0]).toMatchObject({
      scope: "acct:guest",
      affectedBooks: [{ id: "a", destroy: true, paths: ["a_1", "a_2"], ftsRowIds: [1, 2] }],
      ftsFiles: ["indexes/a.fts.sqlite"],
    });
  },
);
it.each(["fts", "account"])(
  "refuses a busy %s checkpoint and verifies secure delete on disk",
  async (target) => {
    await seed();
    expect(await db.search("a", "erasedsentinel")).toEqual([1]);
    const file = join(dir, "account_guest_a");
    const before = new DatabaseSync(file);
    try {
      before.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      expect(readFileSync(file).includes(Buffer.from("erasedsentinel"))).toBe(true);
    } finally {
      before.close();
    }
    busy = target;
    await expect(purgeWorkRef(db, "work:w1")).rejects.toThrow(/busy/i);
    const raw = new DatabaseSync(join(dir, "account_guest"));
    try {
      expect(raw.prepare("SELECT phase FROM jobs").get()?.phase).not.toBe("completed");
    } finally {
      raw.close();
    }
    busy = "";
    await resumePendingPurgeJobs(db);
    expect(await db.search("a", "erasedsentinel")).toEqual([]);
    const fts = new DatabaseSync(file);
    try {
      expect(fts.prepare("SELECT v FROM fts_config WHERE k='secure-delete'").get()?.v).toBe(1);
      expect(fts.prepare("SELECT rowid FROM fts").all()).toEqual([{ rowid: 2 }]);
    } finally {
      fts.close();
    }
    expect(readFileSync(file).includes(Buffer.from("erasedsentinel"))).toBe(false);
  },
);
it("hashes the entire stream including bytes beyond the legacy sample", async () => {
  const bytes = new Uint8Array(8 * 1024 * 1024 + 57);
  bytes[bytes.length - 1] = 42;
  expect(await stableIdentity(new Blob([bytes]))).toBe(
    "sha256:" + createHash("sha256").update(bytes).digest("hex") + ":" + bytes.length,
  );
});
it("imports each golden partition once, preserving chapters, bookmarks, settings, marks and memos", async () => {
  const chapter = {
    id: "ch",
    title: "Title",
    paragraphs: ["paragraph"],
    footnotes: [{ runs: [{ text: "note" }] }],
  };
  const original = {
    id: "p",
    sourceKind: "local",
    format: "TXT",
    title: "Book",
    author: "A",
    stableIdentity: "legacy",
    lastOpenedAt: 50,
    chapters: [chapter],
    progressLabel: "label",
  } as const;
  const snapshot = {
    revision: 3,
    storageBackend: "browser-localstorage",
    books: [original, { ...original, id: "a", sourceKind: "reading_book" }],
    prefs: { fontKey: "serif" },
    memos: { a: "own" },
    progress: {
      p: { bookId: "p", chapterIndex: 0, bookmarkedChapters: [0], progressPct: 55, updatedAt: 50 },
    },
    marks: [
      {
        id: "m",
        bookId: "p",
        chapterIndex: 0,
        paragraphIndex: 1,
        startUtf16: 0,
        endUtf16: 1,
        quote: "q",
        note: "own",
        color: "red",
        style: "line",
        createdAt: 1,
      },
    ],
  } as const;
  const write = vi
    .fn<(scope: string, path: string, bytes: Uint8Array) => Promise<void>>()
    .mockResolvedValue(undefined);
  const fail = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(Error("file failure"));
  await expect(
    importFromGoldenSnapshot(
      store,
      "guest",
      {
        ...snapshot,
        books: [{ ...original, id: "failed", chapters: [chapter, chapter] }, ...snapshot.books],
      },
      fail,
    ),
  ).rejects.toThrow("file failure");
  expect(await store.personal.list("local_books")).toEqual([]);
  const check = new DatabaseSync(join(dir, "personal_failed"));
  try {
    expect(check.prepare("SELECT name FROM sqlite_schema WHERE name='fts'").all()).toEqual([]);
  } finally {
    check.close();
  }
  await importFromGoldenSnapshot(store, "guest", snapshot, write);
  await importFromGoldenSnapshot(store, "guest", snapshot, write);
  expect(write).toHaveBeenCalledTimes(2);
  expect(JSON.parse(new TextDecoder().decode(write.mock.calls[0]?.[2]))).toEqual(chapter);
  expect(await store.personal.list("local_books")).toMatchObject([
    { id: "p", scope_key: "device" },
  ]);
  expect(await db.list("local_books")).toMatchObject([{ id: "a", scope_key: "acct:guest" }]);
  expect(await db.list("marks")).toMatchObject([{ kind: "book_note", note: "own" }]);
  expect(await store.personal.list("marks")).toHaveLength(2);
  expect(await store.personal.search("p", "paragraph")).toEqual([1]);
  expect(JSON.stringify(await store.personal.list("preferences"))).toContain("serif");
  expect(JSON.stringify(await store.personal.list("reading_progress"))).toContain("55");
});
it("refuses a real WAL reader lock and retries after the reader closes", async () => {
  await seed();
  const reader = new DatabaseSync(join(dir, "account_guest"));
  try {
    reader.exec("BEGIN");
    reader.prepare("SELECT * FROM local_books").all();
    await expect(purgeWorkRef(db, "work:w1")).rejects.toThrow(/busy/i);
    await expect(db.search("a", "retainedsentinel")).rejects.toThrow(/pending/i);
  } finally {
    reader.close();
  }
  await resumePendingPurgeJobs(db);
  expect(await db.search("a", "retainedsentinel")).toEqual([2]);
});
it("preserves a durable fence even if immediate revocation throws", async () => {
  await seed();
  revoke.mockImplementationOnce(() => {
    throw Error("session");
  });
  await expect(purgeBook(db, "a")).rejects.toThrow("session");
  await store.close();
  store = await open();
  db = await store.account("guest");
  expect(await db.list("local_books")).toEqual([]);
});
it("removes dependent conflicts, stale manifests and build jobs while preserving unrelated queues", async () => {
  await seed();
  await db.put("assets", {
    id: "manifest",
    book_id: "a",
    kind: "manifest",
    relative_path: "manifest.json",
    size: 12,
    digest: "d",
    mime: "application/json",
    state: "ready",
  });
  for (const ref of ["work:w1", "work:w10"]) {
    const entity = "comment:" + ref;
    await db.put("remote_cache", {
      remote_ref: entity,
      root_ref: ref,
      kind: "comment",
      payload_json: "{}",
    });
    await db.put("sync_outbox", {
      operation_id: entity,
      entity_ref: entity,
      root_ref: ref,
      channel: "powlshaw",
      op: "edit",
      payload_json: "{}",
      state: "pending",
    });
    await db.put("sync_conflicts", {
      id: entity,
      entity_ref: entity,
      local_version_json: "{}",
      remote_version_json: "{}",
      state: "open",
      created_at: 1,
    });
    await db.put("jobs", {
      id: entity,
      kind: "build_fts",
      root_ref: ref,
      generation: 1,
      phase: "pending",
    });
  }
  await purgeWorkRef(db, "work:w1");
  expect(await db.list("sync_conflicts")).toMatchObject([{ id: "comment:work:w10" }]);
  expect(await db.list("jobs", { kind: "build_fts" })).toMatchObject([{ root_ref: "work:w10" }]);
  expect(await db.list("assets")).toMatchObject([{ id: "a_2" }]);
  expect(await db.list("local_books")).toMatchObject([{ content_revision: 2 }]);
});
it("accepts one stable row per chapter and keeps other rows on incremental replacement", async () => {
  await seed();
  await chapter("a", "w1", 1);
  expect(await db.search("a", "erasedsentinel")).toEqual([1]);
  expect(await db.search("a", "retainedsentinel")).toEqual([2]);
  await expect(
    db.put("spine_items", {
      id: "dupe",
      book_id: "a",
      ordinal: 9,
      kind: "chapter",
      href: "x",
      fts_rowid: 1,
    }),
  ).rejects.toThrow();
  await expect(
    db.put("sync_outbox", {
      operation_id: "op",
      entity_ref: "secret",
      root_ref: "a",
      channel: "byos",
      op: "edit",
      payload_json: "{}",
      state: "pending",
    }),
  ).rejects.toThrow();
});
it.each([0, 55, 56, 64, 131072])(
  "matches full-file SHA-256 at padding boundary %i",
  async (size) => {
    const bytes = new Uint8Array(size).fill(0xf0);
    expect(await stableIdentity(new Blob([bytes]))).toBe(
      "sha256:" + createHash("sha256").update(bytes).digest("hex") + ":" + size,
    );
  },
);

it("keeps reads blocked when a second queued purge fails after the first succeeds (P0 race)", async () => {
  await seed();
  await db.put("remote_cache", {
    kind: "overview",
    remote_ref: "work:w1",
    root_ref: "work:w1",
    payload_json: '{"secret":"restricted"}',
  });
  let callCount = 0;
  const originalQuarantine = hooks.quarantineDelete;
  hooks.quarantineDelete = async (plan) => {
    callCount += 1;
    if (callCount === 2) throw new Error("simulated-io-failure");
    return originalQuarantine(plan);
  };
  try {
    const first = purgeWorkRef(db, "work:w2");
    const second = purgeWorkRef(db, "work:w1");
    await expect(first).resolves.toBeUndefined();
    await expect(second).rejects.toThrow("simulated-io-failure");
    await expect(db.list("remote_cache")).rejects.toThrow("Purge pending");
  } finally {
    hooks.quarantineDelete = originalQuarantine;
  }
});

function goldenBook(id: string): StoredBook {
  return {
    id,
    stableIdentity: "reading:" + id,
    sourceKind: "reading_book",
    format: "共读",
    title: id,
    author: "author",
    progressPct: 0,
    progressLabel: "",
    chapterTitle: "",
    lastOpenedAt: 1,
    chapters: [],
  };
}
function goldenMark(id: string, bookId: string): StoredMark {
  return {
    id,
    bookId,
    chapterIndex: 0,
    paragraphIndex: 0,
    startUtf16: 0,
    endUtf16: 4,
    quote: "text",
    note: "mine",
    color: "red",
    style: "fill",
    createdAt: 10,
  };
}
function golden(...books: StoredBook[]): GoldenStateSnapshot {
  return {
    accountScope: "guest",
    storageBackend: "sqlite-native",
    revision: 1,
    books,
    marks: [],
    memos: {},
    progress: {},
    readingDays: {},
    prefs: DEFAULT_READER_PREFS,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock("../apps/mobile/src/native");
  vi.doUnmock("../apps/mobile/src/storage/repository");
  vi.doUnmock("../apps/mobile/src/formats/importer");
  vi.doUnmock("../apps/mobile/src/byos");
  vi.doUnmock("../apps/mobile/src/legacy/migration");
  vi.doUnmock("../apps/mobile/node_modules/@aparajita/capacitor-secure-storage/dist/esm/index.js");
  vi.resetModules();
});

// Keep the production schema, transactions, purge and reconciliation. Substitute only
// the native transport and the device-local KV connection.
const secure = {
  get: vi.fn(async (key: string) => (key.startsWith("device_token_") ? "token" : null)),
  set: vi.fn(),
  remove: vi.fn(),
};
async function nativeGolden() {
  vi.resetModules();
  vi.doMock(
    "../apps/mobile/node_modules/@aparajita/capacitor-secure-storage/dist/esm/index.js",
    () => ({ SecureStorage: secure }),
  );
  const files = new Map<string, string>();
  const kv = new Map<string, string>();
  vi.doMock("../apps/mobile/src/native", () => ({
    ...nativeModule,
    hasNativeSqlite: () => true,
    PowlShawSqlite: {
      openPartition: async () => ({ handle: "device" }),
      execute: async ({ params }: { params?: string[] }) => {
        if (params) kv.set(params[0]!, params[1]!);
      },
      query: async ({ params }: { params?: string[] }) => ({
        rows: params
          ? kv.has(params[0]!)
            ? [{ value_json: kv.get(params[0]!) }]
            : []
          : [{ name: "revision" }],
      }),
      writePartitionFile: async ({ path, text }: { path: string; text: string }) => {
        files.set(path, text);
      },
      readPartitionFile: async ({ path }: { path: string }) => ({ text: files.get(path) }),
      deletePartitionFile: async ({ path }: { path: string }) => {
        files.delete(path);
      },
    },
  }));
  vi.doMock("../apps/mobile/src/storage/repository", () => ({
    ...storageRepository,
    openDualPartitionStore: async () => store,
  }));
  const api = await import("../apps/mobile/src/storage/golden-store");
  api.beginAccountSession("guest");
  return api;
}

it("commits account deletions with bookmarks and memos, keeping detached notes until explicit deletion", async () => {
  const initial = golden(goldenBook("a"));
  await mirrorAccountPartition(db, {
    ...initial,
    marks: [goldenMark("m", "a")],
    memos: { a: "memo" },
    progress: {
      a: { bookId: "a", chapterIndex: 0, progressPct: 0, bookmarkedChapters: [1], updatedAt: 1 },
    },
  });
  expect((await db.list("marks")).map((m) => m.id).sort()).toEqual(["bookmark:a:1", "m", "memo:a"]);
  await db.put("marks", {
    id: "detached",
    kind: "note",
    anchor_state: "detached",
    note: "keep",
    updated_at: 3,
  });
  const api = await nativeGolden();
  expect(await api.saveGoldenState(initial)).toEqual({ ok: true });
  const loaded = await api.loadAccountPartitionState("guest");
  expect(loaded.marks.map((m) => m.id)).toEqual(["detached"]);
  expect(loaded.memos).toEqual({});
  expect(loaded.progress.a?.bookmarkedChapters).toEqual([]);
  expect((await db.list("marks")).map((m) => m.id)).toEqual(["detached"]);
  await mirrorAccountPartition(db, { ...initial, deletedAccountMarkIds: ["detached"] });
  expect(await db.list("marks")).toEqual([]);
  vi.spyOn(store, "account").mockRejectedValueOnce(Error("disk full"));
  expect(await api.saveGoldenState(initial)).toEqual({ ok: false, error: "disk full" });
  expect(api.lastAccountPersistenceError).toBe("disk full");
});

it("checks active first and purges only confirmed withdrawals, with detached authored data surviving reload", async () => {
  const api = await nativeGolden();
  const state = {
    ...golden(goldenBook("a"), goldenBook("b")),
    marks: [goldenMark("m", "b"), { ...goldenMark("h", "b"), note: "" }],
    memos: { b: "memo" },
  };
  await api.mirrorAccountPartition(db, state);
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { bookSlug } = JSON.parse(String(init.body));
    calls.push(bookSlug);
    if (bookSlug === "a") throw Error("offline");
    return Response.json({ error: "taken_down" }, { status: 410 });
  });
  const result = await api.revalidateAccountBooksOnStartup({
    accountScope: "guest",
    bearer: "token",
    activeBookId: "b",
    state,
  });
  expect(calls).toEqual(["b", "a"]);
  expect(result).toMatchObject({ activeBookRevoked: true, revokedBookIds: ["b"] });
  expect(result.nextState.marks).toMatchObject([{ id: "m", anchorState: "detached", quote: "" }]);
  expect(quarantine).toHaveBeenCalled();
  await api.mirrorAccountPartition(db, state);
  expect((await db.list("local_books")).map((b) => b.id)).toEqual(["a"]);
  const rows = await db.list("marks");
  expect(rows.map((m) => m.id).sort()).toEqual(["m", "memo:b"]);
  for (const m of rows)
    expect(m).toMatchObject({ book_id: null, quote: null, anchor_state: "detached" });
});

it("reconciles new enrollments while validating every downloaded book", async () => {
  const api = await nativeGolden();
  const state = golden(goldenBook("a"));
  await api.mirrorAccountPartition(db, state);
  await db.put("local_books", { ...book("cached", "reading_book"), remote_ref: "reading:cached" });
  const checks: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { bookSlug, chapterIndex } = JSON.parse(String(init.body));
    if (!bookSlug) return Response.json({ books: [{ id: "b", slug: "b" }] });
    if (url.endsWith("/sync")) {
      checks.push(bookSlug);
      if (bookSlug === "cached") return Response.json({ error: "not_found" }, { status: 404 });
      return Response.json({
        epoch: 1,
        cursor: 1,
        reset: true,
        changes: [],
        hasMore: false,
        contentRevision: 1,
      });
    }
    if (bookSlug === "cached") return Response.json({ error: "not_found" }, { status: 404 });
    return Response.json(
      chapterIndex
        ? { version: 1, html: "<p>text</p>" }
        : { title: bookSlug, chapters: [{ ref: "1", title: "chapter", version: 1 }] },
    );
  });
  const outcome = await api.syncAccountCoReadingBooks(state, "guest", "token");
  expect(checks).toEqual(["a", "cached", "b"]);
  expect(outcome.hydratedBooks?.map((b) => b.id).sort()).toEqual(["a", "b", "cached"]);
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

it("invalidates a late account revalidation even after switching back to the original account", async () => {
  const api = await nativeGolden();
  const late = deferred<Response>();
  vi.stubGlobal("fetch", () => late.promise);
  const pending = api.revalidateAccountBooksOnStartup({
    accountScope: "guest",
    bearer: "token",
    state: golden(goldenBook("a")),
  });
  api.beginAccountSession("other");
  api.beginAccountSession("guest");
  late.resolve(Response.json({ error: "taken_down" }, { status: 410 }));
  await expect(pending).rejects.toThrow("Account session changed");
  expect(quarantine).not.toHaveBeenCalled();
});

it("round trips raw TXT bytes and maps a rebound mark to a trimmed chapter-local offset", async () => {
  const text = Array.from({ length: 81 }, (_, i) => "line " + i).join("\n") + "\n\n   the target";
  const book = await importLocalBookFile(new File([text], "test.txt"));
  const raw = await loadAsset({
    partition: "personal",
    bookId: book.id,
    path: "source-raw.bin",
    mimeType: "application/octet-stream",
  });
  expect(new TextDecoder().decode(raw)).toBe(text);
  const result = await redecodeTxtBookFromStoredBytes(
    JSON.parse(JSON.stringify(book)),
    "utf-8",
    { partition: "personal" },
    [
      {
        ...goldenMark("m", book.id),
        chapterIndex: 1,
        paragraphIndex: 1,
        quote: "target",
        startUtf16: 4,
        endUtf16: 10,
      },
    ],
  );
  expect(result.book.chapters[1]?.paragraphs[1]).toBe("the target");
  expect(result.marks[0]).toMatchObject({
    chapterIndex: 1,
    paragraphIndex: 1,
    startUtf16: 4,
    endUtf16: 10,
    anchorState: "anchored",
  });
});

it("persists comic page bytes and keeps object URLs live until disposal", async () => {
  const close = vi.fn();
  vi.doMock("../apps/mobile/src/formats/importer", () => ({
    importBook: async () => ({
      format: "cbz",
      stableIdentity: "sha256:comic",
      pages: [{}, {}],
      close,
      autoScroll: false,
      page: async (i: number) => ({
        blob: new Blob(["page" + i], { type: "image/png" }),
        width: 10,
        height: 20,
        sourceOrdinal: i,
      }),
    }),
  }));
  const api = await import("../apps/mobile/src/storage/golden-store");
  const book = JSON.parse(
    JSON.stringify(await api.importLocalBookFile(new File(["comic"], "comic.zip"))),
  );
  expect(close).toHaveBeenCalledOnce();
  expect(book.comicPages[1]).toMatchObject({
    src: "comic-p1.png",
    assetPath: "comic-p1.png",
    mimeType: "image/png",
  });
  const view = await api.resolveComicPageUrls(book);
  expect(await (await fetch(view.pages[1]!.src)).text()).toBe("page1");
  view.dispose();
  await expect(fetch(view.pages[0]!.src)).rejects.toThrow();
  const again = await api.resolveComicPageUrls(book);
  expect(await (await fetch(again.pages[0]!.src)).text()).toBe("page0");
  again.dispose();
});

it("retains sanitized fixed-layout markup, footnotes and images after closing the EPUB", async () => {
  const url = URL.createObjectURL(new Blob(["image"], { type: "image/png" }));
  let src = url;
  const img = {
    getAttribute: () => src,
    setAttribute: (_: string, value: string) => {
      src = value;
    },
  };
  const doc = {
    querySelector: () => ({ textContent: "title" }),
    querySelectorAll: (q: string) => (q === "img[src]" ? [img] : []),
    body: {
      get innerHTML() {
        return '<h1>title</h1><pre>verse</pre><img src="' + src + '">';
      },
    },
  };
  vi.doMock("../apps/mobile/src/formats/importer", () => ({
    importBook: async () => ({
      format: "epub",
      stableIdentity: "sha256:epub",
      book: {
        sections: [{}],
        destroy: vi.fn(),
        chapter: async () => ({
          doc,
          fixed: true,
          notes: new Map([["n", []]]),
          dispose: () => URL.revokeObjectURL(url),
        }),
      },
    }),
  }));
  const api = await import("../apps/mobile/src/storage/golden-store");
  const assets = await import("../apps/mobile/src/storage/asset-store");
  const book = await api.importLocalBookFile(new File(["epub"], "book.epub"));
  const chapter = book.chapters[0]!;
  const preview = await api.resolveEpubChapterHtml(book, chapter);
  expect(preview.sanitizedHtml).toContain('src="blob:');
  preview.dispose();
  expect(chapter).toMatchObject({
    isFixedLayout: true,
    footnotes: [{ id: "n" }],
    sanitizedHtml: '<h1>title</h1><pre>verse</pre><img src="epub-0-0.png">',
  });
  expect(
    new TextDecoder().decode(
      await assets.loadAsset({
        partition: "personal",
        bookId: book.id,
        path: "epub-0-0.png",
        mimeType: "image/png",
      }),
    ),
  ).toBe("image");
});

it.each(["keep_both", "keep_cloud", "keep_local"] as const)(
  "reloads complete authoritative BYOS mark rows after %s",
  async (resolution) => {
    const api = await nativeGolden();
    const personal = store.personal;
    await personal.put("local_books", book("private", "local"));
    await personal.put("marks", {
      id: "mark",
      kind: "note",
      book_id: "private",
      note: "mine",
      updated_at: 2,
    });
    const [local] = await personal.list("marks");
    const remote = {
      ...local,
      note: "cloud",
      quote: "remote",
      style: "line",
      locator_json: JSON.stringify({
        chapterIndex: 3,
        paragraphIndex: 5,
        startUtf16: 2,
        endUtf16: 8,
      }),
    };
    const conflictId = "byos:powlshaw-personal:branch";
    await personal.put("sync_conflicts", {
      id: conflictId,
      entity_ref: '["marks",{"id":"mark"}]',
      local_version_json: JSON.stringify(local),
      remote_version_json: JSON.stringify(remote),
      state: "open",
      created_at: 10,
    });
    const { mergedState } = await api.resolveByosConflict({
      conflictId,
      entityKind: "mark",
      entityRef: "mark",
      remoteText: "cloud",
      resolution,
      currentState: golden(),
    });
    expect(mergedState?.marks).toHaveLength(resolution === "keep_both" ? 2 : 1);
    if (resolution !== "keep_local")
      expect(mergedState?.marks.find((m) => m.note === "cloud")).toMatchObject({
        quote: "remote",
        style: "line",
        chapterIndex: 3,
        paragraphIndex: 5,
        startUtf16: 2,
        endUtf16: 8,
      });
    if (resolution !== "keep_cloud")
      expect(mergedState?.marks.some((m) => m.note === "mine")).toBe(true);
  },
);

function mockByos(refresh: () => Promise<{ access_token: string; refresh_token?: string }>) {
  const objects = new Map<string, Uint8Array>();
  const begin = vi.fn(async (path: string, size: number) => {
    const bytes = new Uint8Array(size);
    return {
      send: async (offset: number, part: Uint8Array) => {
        bytes.set(part, offset);
        objects.set(path, bytes);
        return offset + part.length;
      },
      status: async () => 0,
    };
  });
  vi.doMock("../apps/mobile/src/byos", async (importActual) => {
    const actual = await importActual<typeof import("../apps/mobile/src/byos")>();
    return {
      ...actual,
      oauth: () => ({ ok: true, refresh }),
      OneDriveClient: class {
        begin = begin;
        async list() {
          return [];
        }
        async read(path: string, start?: number, end?: number) {
          const bytes = objects.get(path);
          return bytes ? { bytes: bytes.slice(start, end), etag: "ok" } : null;
        }
        async write(path: string, bytes: Uint8Array) {
          objects.set(path, bytes);
        }
      },
    };
  });
  return { objects, begin };
}
it("uploads original bytes, downloads by hash, skips released content and publishes subsequent prefs", async () => {
  const { begin, objects } = mockByos(async () => ({ access_token: "access" }));
  const api = await nativeGolden();
  const file = await api.importLocalBookFile(new File(["first line"], "book.txt"));
  api.connectByos("onedrive");
  const first = await api.runByosSync("onedrive", "refresh", golden(file));
  expect(begin).toHaveBeenCalledOnce();
  const downloaded = await api.downloadByosBookContent(file.id);
  expect(downloaded?.chapters[0]?.paragraphs).toEqual(["first line"]);
  await api.runByosSync("onedrive", "refresh", {
    ...first.mergedState,
    prefs: { ...DEFAULT_READER_PREFS, baseFontSize: 23 },
  });
  expect(begin).toHaveBeenCalledOnce();
  const journals = [...objects.values()].map((bytes) => new TextDecoder().decode(bytes));
  expect(journals.some((text) => text.includes('baseFontSize\\"' + ":23"))).toBe(true);
  const [row] = await store.personal.list("local_books");
  await store.personal.put("local_books", { ...row!, local_file_released: 1 });
  expect(await api.downloadByosBookContent(file.id)).toBeNull();
});

it("rejects a late OAuth refresh across disconnect and reconnect", async () => {
  const late = deferred<{ access_token: string; refresh_token: string }>();
  const started = deferred<void>();
  mockByos(() => {
    started.resolve();
    return late.promise;
  });
  const api = await nativeGolden();
  api.connectByos("onedrive");
  const pending = api.runByosSync("onedrive", "secret", golden());
  await started.promise;
  const disconnect = api.disconnectByos();
  api.connectByos("onedrive");
  late.resolve({ access_token: "old", refresh_token: "rotated" });
  await expect(pending).rejects.toThrow("BYOS connection changed");
  await disconnect;
  expect(secure.remove).toHaveBeenCalledWith("byos_refresh_onedrive");
  expect(secure.set).not.toHaveBeenCalled();
  expect(await store.personal.list("sync_outbox")).toHaveLength(0);
});

it("keeps retries and rejected Salon drafts visible, and batches time independently of progress", async () => {
  const api = await nativeGolden();
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(init.body)) });
    if (url.endsWith("/notes"))
      return Response.json({}, { status: requests.length === 1 ? 503 : 422 });
    return Response.json({ ok: true });
  });
  for (const bodyMarkdown of ["retry", "review"])
    await api.enqueueDurableSalonNote("guest", { bodyMarkdown, visibility: "public" }, "token");
  expect((await api.loadAccountSalonOutbox("guest")).map((d) => d.state).sort()).toEqual([
    "needs_user_action",
    "retrying",
  ]);
  const session = { accountScope: "guest", bearer: "token", bookSlug: "abc" };
  await api.syncCoReadingTime({
    ...session,
    intervals: Array.from({ length: 25 }, (_, i) => ({ startEpochSec: i, endEpochSec: i + 1 })),
  });
  await api.syncCoReadingProgress({
    ...session,
    lastChapterIndex: 1,
    lastScrollParagraph: 2,
    completedChapterIndices: [],
  });
  expect(
    requests.filter((r) => r.url.endsWith("/reading/time")).map((r) => r.body.readingIntervals),
  ).toMatchObject([expect.any(Array), [{ startEpochSec: 24, endEpochSec: 25 }]]);
  expect(requests.at(-1)?.url).toContain("/reading/sync");
});

it("coalesces native upgrade runs and skips a completed legacy checkpoint", async () => {
  const migrateOnDevice = vi.fn(async (scope: string) => {
    for (const source of ["native", "local", "remote"])
      await db.put("jobs", {
        id: "v0.2.12:acct:" + scope + ":" + source,
        kind: "migrate",
        root_ref: source,
        generation: 1,
        phase: "done",
        checkpoint_json: '"done"',
      });
  });
  vi.doMock("../apps/mobile/src/legacy/migration", () => ({
    migrateOnDevice,
    exportLegacyPage: vi.fn(),
    LEGACY_REMOTE: "https://powlshaw.com/mobile-migrate",
  }));
  const api = await nativeGolden();
  const start = () => api.runPendingLegacyMigrationOnStartup("guest");
  expect(await Promise.all([start(), start()])).toEqual([true, true]);
  expect(await start()).toBe(true);
  expect(migrateOnDevice).toHaveBeenCalledOnce();
  expect(secure.get).toHaveBeenCalledWith("device_token_guest");
});

it("uses the native reader for images and private partition files for raw bytes", async () => {
  const reader = {
    stageAsset: vi.fn(async () => ({ bytes: 3, urlPath: "page.jpg" })),
    readAssetDataUrl: vi.fn(async () => ({ dataUrl: "data:image/jpeg;base64,AID/" })),
  };
  vi.doMock("../apps/mobile/src/native", async () => {
    const files = new Map<string, string>();
    return {
      ...nativeModule,
      hasNativeSqlite: () => true,
      PowlShawReaderHost: reader,
      PowlShawSqlite: {
        writePartitionFile: async ({ path, text }: { path: string; text: string }) => {
          files.set(path, text);
        },
        readPartitionFile: async ({ path }: { path: string }) => ({ text: files.get(path) }),
      },
    };
  });
  vi.resetModules();
  const assets = await import("../apps/mobile/src/storage/asset-store");
  const image = {
    partition: "personal" as const,
    bookId: "id",
    path: "page.jpg",
    mimeType: "image/jpeg",
  };
  const bytes = new Uint8Array([0, 128, 255]);
  await assets.storeAsset(image, bytes);
  expect(reader.stageAsset).toHaveBeenCalledWith({ ...image, base64: "AID/" });
  expect(await assets.loadAsset(image)).toEqual(bytes);
  const source = { ...image, path: "source-raw.bin", mimeType: "application/octet-stream" };
  await assets.storeAsset(source, bytes);
  expect(await assets.loadAsset(source)).toEqual(bytes);
  expect(reader.stageAsset).toHaveBeenCalledOnce();
});

it("re-decodes the original byte sequence instead of re-encoding displayed TXT", async () => {
  const encoded = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
  const book = await importLocalBookFile(new File([encoded], "gb.txt"));
  const changed = {
    ...book,
    chapters: book.chapters.map((c) => ({ ...c, paragraphs: ["wrong"] })),
  };
  const result = await redecodeTxtBookFromStoredBytes(changed, "gb18030", {
    partition: "personal",
  });
  expect(result.book.chapters[0]?.paragraphs).toEqual(["中文"]);
});

it("stores >256 KiB sources using bounded <=256 KiB staging reads (P0-1)", async () => {
  const { storeBookSource, storedBookSource } =
    await import("../apps/mobile/src/storage/asset-store");
  const totalSize = 600 * 1024;
  const payload = new Uint8Array(totalSize);
  for (let i = 0; i < totalSize; i++) payload[i] = i % 251;
  let maxRequestedLength = 0;
  await storeBookSource(
    {
      size: totalSize,
      async read(offset, length) {
        maxRequestedLength = Math.max(maxRequestedLength, length);
        if (length > 256 * 1024) throw new Error("Staging chunk limit exceeded");
        return payload.slice(offset, offset + length);
      },
    },
    "large_book_256k",
  );
  expect(maxRequestedLength).toBeLessThanOrEqual(256 * 1024);
  const restored = await storedBookSource("large_book_256k", totalSize).read(0, totalSize);
  expect(restored).toEqual(payload);
});

it("scopes BYOS uploaded book markers per destination provider vault (P1-9)", async () => {
  const uploadsByVault: string[] = [];
  const objects = new Map<string, Uint8Array>();
  vi.doMock("../apps/mobile/src/byos", async (importActual) => {
    const actual = await importActual<typeof import("../apps/mobile/src/byos")>();
    const makeClient = (tag: string) => ({
      begin: async (path: string, size: number) => {
        uploadsByVault.push(`${tag}:${path}`);
        const bytes = new Uint8Array(size);
        return {
          send: async (offset: number, part: Uint8Array) => {
            bytes.set(part, offset);
            objects.set(`${tag}:${path}`, bytes);
            return offset + part.length;
          },
          status: async () => 0,
        };
      },
      list: async () => [],
      read: async (path: string, start?: number, end?: number) => {
        const bytes = objects.get(`${tag}:${path}`);
        return bytes ? { bytes: bytes.slice(start, end), etag: "ok" } : null;
      },
      write: async (path: string, bytes: Uint8Array) => {
        objects.set(`${tag}:${path}`, bytes);
      },
    });
    return {
      ...actual,
      oauth: () => ({ ok: true, refresh: async () => ({ access_token: "tok" }) }),
      GoogleDriveClient: class {
        private readonly inner = makeClient("gdrive");
        begin = this.inner.begin;
        list = this.inner.list;
        read = this.inner.read;
        write = this.inner.write;
      },
      OneDriveClient: class {
        private readonly inner = makeClient("onedrive");
        begin = this.inner.begin;
        list = this.inner.list;
        read = this.inner.read;
        write = this.inner.write;
      },
    };
  });
  const api = await nativeGolden();
  const file = await api.importLocalBookFile(new File(["cross-vault content"], "vault.txt"));
  api.connectByos("gdrive");
  const afterGdrive = await api.runByosSync("gdrive", "refresh-g", golden(file));
  expect(uploadsByVault.filter((u) => u.startsWith("gdrive:"))).toHaveLength(1);
  // Switching to an empty OneDrive vault must upload the book to OneDrive too!
  api.connectByos("onedrive");
  await api.runByosSync("onedrive", "refresh-o", afterGdrive.mergedState);
  expect(uploadsByVault.filter((u) => u.startsWith("onedrive:"))).toHaveLength(1);
});
