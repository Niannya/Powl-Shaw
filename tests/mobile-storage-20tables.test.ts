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
