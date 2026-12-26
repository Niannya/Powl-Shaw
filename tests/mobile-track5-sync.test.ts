import { context } from "../apps/mobile/src/storage/repository";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  openDualPartitionStore,
  createSyncExecutor,
  type DualPartitionStore,
  type StoragePartition,
} from "../apps/mobile/src/storage";
import {
  createMobileClient,
  syncReadingBook,
  syncReadingProgress,
  syncReadingTime,
  packAnthology,
  validateAnthology,
  cacheCircleFeed,
  fetchCirclePage,
  readCircleCache,
  validateCircleCache,
  type BookFiles,
  type AnthologyItem,
} from "../apps/mobile/src/co-reading";
import {
  migrateLegacy,
  deviceTokenKey,
  LEGACY_REMOTE,
  type Checkpoint,
} from "../apps/mobile/src/legacy/migration";
import {
  queueSalonNote,
  flushSalonOutbox,
  listRecoverableSalonDrafts,
  queueAndFlushSalonNote,
  retrySalonDraft,
  updateSalonDraft,
  deleteSalonDraft,
} from "../apps/mobile/src/salon-outbox";
import {
  COMMUNITY_USER_AGENT,
  exchangeSessionCode,
  isCommunityUrl,
  emptyRoomUrl,
  reviewUrl,
} from "../apps/mobile/src/community";

let dir: string, store: DualPartitionStore, db: StoragePartition;
const disk = new Map<string, string>();
const files: BookFiles = {
  async write(path, html) {
    disk.set(path, html);
  },
  async read(path) {
    return disk.get(path)!;
  },
  async remove(path) {
    disk.delete(path);
  },
};
const revoke = vi.fn();
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ps-sync-"));
  disk.clear();
  revoke.mockClear();
  store = await openDualPartitionStore(
    createSyncExecutor(
      ({ partition, scope, bookId }) =>
        new DatabaseSync(join(dir, [partition, scope, bookId].join("_"))),
    ),
    {
      revoke,
      async quarantineDelete(plan) {
        for (const b of plan.affectedBooks) for (const p of b.paths) disk.delete(p);
      },
    },
  );
  db = await store.account("test");
});
afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});
interface RequestBody {
  phase?: string;
  cursor?: unknown;
  items: (AnthologyItem & { offset?: number })[];
  refs: unknown[];
  epoch?: number;
}
function client(handle: (path: string, body: RequestBody) => Response) {
  return createMobileClient("device", async (url, init) => {
    expect(init?.credentials).toBe("omit");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer device");
    return handle(new URL(String(url)).pathname, JSON.parse(String(init?.body)));
  });
}
const json = (body: unknown, status = 200) => Response.json(body, { status });
const reading = { bookId: "book", bookSlug: "dawn" };
it("reconciles reset and incremental chapter changes, keeps stable FTS rows and detaches notes on takedown", async () => {
  await store.personal.put("local_books", {
    id: "book",
    source_kind: "local",
    title: "local",
    stable_identity: "mine",
    format: "txt",
    created_at: 0,
  });
  let version = 1;
  const chapter = vi.fn(async (ref: string) => ({ html: "paragraph" + ref + version }));
  const source = {
    async manifest() {
      return {
        title: "Book",
        chapters: [
          { ref: "a", title: "A", version },
          { ref: "b", title: "B", version: 1 },
        ],
      };
    },
    chapter,
  };
  const api = client((path, b) => {
    expect(path).toBe("/api/mobile/reading/sync");
    expect(b.cursor).toBe(version - 1);
    return json({
      epoch: version === 3 ? 2 : 1,
      cursor: version,
      reset: version === 1,
      contentRevision: version,
      changes:
        version === 1
          ? []
          : [{ op: version === 3 ? "reset" : "upsert", entityKind: "chapter", entityRef: "a" }],
      hasMore: false,
    });
  });
  await syncReadingBook(db, api, files, reading, source);
  expect(await db.search("book", "paragrapha1")).toEqual([1]);
  version++;
  await syncReadingBook(db, api, files, reading, source);
  expect(chapter).toHaveBeenCalledTimes(4);
  expect(await db.search("book", "paragrapha2")).toEqual([1]);
  version++;
  await syncReadingBook(db, api, files, reading, source);
  expect(await db.list("sync_cursors")).toMatchObject([{ epoch: 2, seq: 3 }]);
  expect(await db.list("assets")).toHaveLength(2);
  await db.put("marks", {
    id: "note",
    kind: "note",
    book_id: "book",
    quote: "restricted",
    note: "mine",
    locator_json: "{}",
    updated_at: 1,
  });
  await syncReadingBook(
    db,
    client(() => json({ error: "taken_down" }, 410)),
    files,
    reading,
    source,
  );
  expect(revoke).toHaveBeenCalledWith(expect.objectContaining({ reason: "taken_down" }));
  expect(await db.list("marks")).toMatchObject([
    { note: "mine", quote: null, book_id: null, anchor_state: "detached" },
  ]);
  expect(await db.list("assets")).toHaveLength(0);
  expect(disk.size).toBe(0);
  expect(await store.personal.list("local_books")).toHaveLength(1);
  await expect(syncReadingBook(store.personal, api, files, reading, source)).rejects.toThrow(
    /account/i,
  );
});
const volume = { bookId: "vol", source: { kind: "event", slug: "event" } } as const;
function anthology(version: number, batches: number[], fail = false) {
  return client((path, b) => {
    if (b.phase === "manifest")
      return json({
        title: "Volume",
        works: Array.from({ length: b.cursor ? 2 : 8 }, (_, i) => ({
          workSlug: "w" + (i + (b.cursor ? 9 : 1)),
          roundEventSlug: "round",
          trackSlug: "track",
          title: "title",
          version,
          visibility: "published",
          chapters: [],
        })),
        nextCursor: b.cursor ? null : { round: 0, after: "w8" },
      });
    if (path.endsWith("/validate"))
      return json({
        sourceAvailable: true,
        instructions: b.items.map((_, index) => ({ index, action: "keep" })),
      });
    expect(b.phase).toBe("content");
    batches.push(b.items.length);
    if (fail && batches.length === 2) return json({}, 500);
    return json({
      items: b.items.map(({ workSlug, version }, index) => ({
        index,
        workSlug,
        chapterSlug: null,
        version,
        contentHtml: "text" + workSlug + version,
        nextOffset: null,
      })),
    });
  });
}
it("paginates, validates and swaps a complete anthology only after successful bounded batches", async () => {
  const progress = vi.fn(),
    batches: number[] = [];
  await packAnthology(db, anthology(1, batches), files, volume, progress);
  expect(batches).toEqual([8, 2]);
  expect(progress).toHaveBeenCalledWith(
    expect.objectContaining({
      phase: "content",
      loaded: 10,
      total: 10,
      message: expect.any(String),
    }),
  );
  const before = await db.list("remote_cache", { kind: "manifest" });
  expect(before).toHaveLength(1);
  await expect(packAnthology(db, anthology(2, [], true), files, volume)).rejects.toThrow();
  expect(await db.list("remote_cache", { kind: "manifest" })).toEqual(before);
  expect(await db.search("vol", "textw11")).toEqual([1]);
  expect(disk.size).toBe(10);
  await packAnthology(db, anthology(1, batches), files, volume);
  expect(batches).toEqual([8, 2]);
});
it("scopes D79 to the withdrawn volume, D22 to exact work across books, and removes inaccessible sources", async () => {
  await packAnthology(db, anthology(1, []), files, volume);
  await packAnthology(db, anthology(1, []), files, {
    ...volume,
    bookId: "second",
    source: { kind: "collection", postId: "123" },
  });
  await db.put("marks", {
    id: "m",
    kind: "note",
    book_id: "vol",
    canonical_work_slug: "w1",
    note: "keep",
    updated_at: 1,
  });
  await validateAnthology(
    db,
    client((path, b) => {
      expect(path).toBe("/api/mobile/anthology/validate");
      return json({
        sourceAvailable: true,
        instructions: b.items.map(({ workSlug }, index) => ({
          index,
          action:
            workSlug === "w1" ? "remove_relation" : workSlug === "w2" ? "purge_work_ref" : "keep",
          rootRef: "work:" + workSlug,
        })),
      });
    }),
    volume,
  );
  expect(await db.list("spine_items", { canonical_work_slug: "w1" })).toMatchObject([
    { book_id: "second" },
  ]);
  expect(await db.list("marks")).toMatchObject([{ anchor_state: "anchored" }]);
  expect(await db.list("spine_items", { canonical_work_slug: "w2" })).toHaveLength(0);
  expect(await db.list("spine_items", { canonical_work_slug: "w10" })).toHaveLength(2);
  expect(await db.search("vol", "textw11")).toEqual([]);
  await validateAnthology(
    db,
    client((_, b) =>
      json({
        sourceAvailable: false,
        instructions: b.items.map((_, index) => ({ index, action: "remove_source" })),
      }),
    ),
    volume,
  );
  expect(await db.list("spine_items", { book_id: "vol" })).toHaveLength(0);
  expect(await db.list("spine_items", { book_id: "second" })).toHaveLength(9);
});
it("retains the newest 100 circle refs, scrubs withdrawn refs and never renews the 24h TTL on validation", async () => {
  await cacheCircleFeed(
    db,
    Array.from({ length: 105 }, (_, seq) => ({
      seq: seq + 1,
      kind: "bubble" as const,
      entityRef: String(seq),
      rootRef: null,
      createdAt: "today",
    })),
    1000,
  );
  expect(await readCircleCache(db, 1001)).toHaveLength(100);
  await validateCircleCache(
    db,
    client((path, { refs }) => {
      expect(path).toBe("/api/mobile/circle/validate");
      expect(refs).toHaveLength(100);
      return json({ valid: [{ kind: "bubble", entityRef: "104" }] });
    }),
    2000,
  );
  expect(await readCircleCache(db, 2001)).toMatchObject([{ entityRef: "104" }]);
  expect(await readCircleCache(db, 86401000)).toEqual([]);
  expect(await db.list("remote_cache")).toEqual([]);
});
const draft = { authorSlug: "my-pen", bodyMarkdown: "  原文🌄  ", visibility: "public" as const };
it.each([403, 409])(
  "keeps original draft and pen name on %i and rejects reading book excerpts",
  async (status) => {
    await expect(queueSalonNote(db, { ...draft, sourceKind: "reading_book" })).rejects.toThrow();
    expect(await db.list("drafts")).toHaveLength(0);
    await queueSalonNote(db, draft);
    const [original] = await db.list("drafts");
    expect(JSON.parse(original!.body_json)).toMatchObject(draft);
    await flushSalonOutbox(
      db,
      client(() => json({ error: "quote_mismatch" }, status)),
    );
    expect(await db.list("drafts")).toEqual([original]);
    expect(await db.list("sync_outbox")).toMatchObject([{ state: "needs_user_action" }]);
  },
);
it("backs off transport and server failures with identical operation and digest until sent", async () => {
  const id = await queueSalonNote(db, draft);
  const payloads: string[] = [];
  const api = client((path, body) => {
    expect(path).toBe("/api/mobile/salon/notes");
    payloads.push(JSON.stringify(body));
    if (payloads.length === 1) throw Error("offline");
    return payloads.length === 2 ? json({}, 503) : json({ ok: true, postId: "post" }, 201);
  });
  await flushSalonOutbox(db, api, 100);
  await flushSalonOutbox(db, api, 101);
  expect(payloads).toHaveLength(1);
  const [item] = await db.list("sync_outbox");
  await flushSalonOutbox(db, api, item!.retry_at!);
  const [retry] = await db.list("sync_outbox");
  expect(retry!.retry_at!).toBeGreaterThan(item!.retry_at!);
  await flushSalonOutbox(db, api, retry!.retry_at!);
  expect(new Set(payloads).size).toBe(1);
  expect(await db.list("sync_outbox")).toEqual([]);
  expect(await db.list("applied_operations")).toMatchObject([
    {
      operation_id: id,
      digest: createHash("sha256")
        .update("salon.notes:" + payloads[0])
        .digest("hex"),
    },
  ]);
  expect(JSON.parse((await db.list("drafts"))[0]!.body_json).state).toBe("sent");
});
it("hands off exact public references only and confines navigation to the community origin", () => {
  expect(COMMUNITY_USER_AGENT).toBe("PowlShawCommunity/2");
  const ref = {
    workSlug: "破晓",
    chapterSlug: "a",
    paragraphIndex: 0,
    offsetStart: 1,
    offsetEnd: 3,
    contentRevision: 9,
    textVersion: 1 as const,
  };
  const url = new URL(emptyRoomUrl(ref));
  expect(isCommunityUrl(url.href)).toBe(true);
  expect(
    JSON.parse(Buffer.from(url.hash.slice(6), "base64url").toString()).blocks[0],
  ).toMatchObject({ ...ref, kind: "quote_ref" });
  expect(reviewUrl({ roundEventSlug: "round", trackSlug: "track", workSlug: "work" })).toBe(
    "https://powlshaw.com/reviews/round?track=track&work=work",
  );
  for (const u of [
    "javascript:alert(1)",
    "https://powlshaw.com.evil",
    "https://powlshaw.com@evil.test",
    "https://x@powlshaw.com",
    "http://powlshaw.com",
    "blob:https://powlshaw.com/x",
    "//evil",
  ])
    expect(isCommunityUrl(u)).toBe(false);
});
it("consumes a challenge once within 30s and exposes no device token to the caller", async () => {
  const save = vi.fn(),
    send = vi.fn(async () =>
      json({
        tokenType: "Bearer",
        token: "secret",
        accountScope: "abc",
        expiresAt: new Date(90000).toISOString(),
      }),
    );
  const exchange = (seconds: number) =>
    exchangeSessionCode(
      { code: "challenge", expiresAt: new Date(seconds * 1000).toISOString() },
      { save },
      send,
      0,
    );
  await expect(exchange(0)).rejects.toThrow();
  await expect(exchange(31)).rejects.toThrow();
  expect(await exchange(30)).toEqual({
    accountScope: "abc",
    expiresAt: new Date(90000).toISOString(),
    ownedAuthorSlugs: [],
  });
  await expect(exchange(30)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(
    "https://powlshaw.com/api/mobile/session/exchange",
    expect.objectContaining({ credentials: "omit", body: '{"code":"challenge"}' }),
  );
  expect(save).toHaveBeenCalledWith("abc", "secret");
});

it("commits paged changes only after disk verification and replays a failed reset without losing stable rows", async () => {
  let revision = 1;
  const response = client((_, body) => {
    if (revision === 1)
      return json({
        epoch: 1,
        cursor: 1,
        reset: true,
        changes: [],
        contentRevision: 1,
        hasMore: false,
      });
    expect(body.epoch).toBe(1);
    if (body.cursor === 1)
      return json({
        epoch: 1,
        cursor: 2,
        reset: false,
        changes: [{ op: "reset" }],
        contentRevision: 2,
        hasMore: true,
      });
    expect(body.cursor).toBe(2);
    return json({
      epoch: 1,
      cursor: 3,
      reset: false,
      changes: [{ op: "delete", entityKind: "chapter", entityRef: "a" }],
      contentRevision: 2,
      hasMore: false,
    });
  });
  const source = {
    async manifest() {
      return {
        title: "Book",
        chapters: (revision === 1 ? ["a", "b"] : ["b", "c"]).map((ref) => ({
          ref,
          title: ref,
          version: 1,
        })),
      };
    },
    async chapter(ref: string) {
      return { html: "<p>chapter" + ref + revision + "</p>" };
    },
  };
  await syncReadingBook(db, response, files, reading, source);
  const before = new Map(disk);
  revision = 2;
  const faulty = {
    ...files,
    async write(path: string, html: string) {
      disk.set(path, html.includes("chapterc") ? "truncated" : html);
    },
  };
  await expect(syncReadingBook(db, response, faulty, reading, source)).rejects.toThrow(
    "Incomplete chapter write",
  );
  expect(disk).toEqual(before);
  expect(await db.list("sync_cursors")).toMatchObject([{ seq: 1 }]);
  expect(await db.search("book", "chapterb1")).toEqual([2]);
  await syncReadingBook(db, response, files, reading, source);
  expect(await db.search("book", "chaptera1")).toEqual([]);
  expect(await db.search("book", "chapterb2")).toEqual([2]);
  expect(await db.search("book", "chapterc2")).toEqual([3]);
  expect(disk.size).toBe(2);
  expect(await db.list("sync_cursors")).toMatchObject([{ seq: 3 }]);
  await syncReadingBook(
    db,
    client(() => json({ error: "not_found" }, 404)),
    files,
    reading,
    source,
  );
  expect(await db.list("sync_cursors")).toEqual([]);
  expect(disk.size).toBe(0);
});

it("applies every rights change before advancing the reading cursor and rejects stalled pagination", async () => {
  await packAnthology(db, anthology(1, []), files, volume);
  const page = { epoch: 1, cursor: 2, reset: false, contentRevision: 1, hasMore: false };
  const source = {
    async manifest() {
      return { title: "book", chapters: [{ ref: "a", title: "A", version: 1 }] };
    },
    async chapter() {
      return { html: "fulltext" };
    },
  };
  await syncReadingBook(
    db,
    client(() =>
      json({
        ...page,
        changes: [
          { op: "delete", reason: "D79", rootRef: "work:w1", bookId: volume.bookId },
          { op: "delete", reason: "D22", rootRef: "work:w2" },
        ],
      }),
    ),
    files,
    reading,
    source,
  );
  expect(revoke.mock.calls.map(([target]) => target.reason)).toEqual(["D79", "D22"]);
  expect(await db.list("sync_cursors")).toMatchObject([{ seq: 2 }]);
  expect(await db.list("spine_items", { book_id: "vol" })).toHaveLength(8);
  await expect(
    syncReadingBook(
      db,
      client(() => json({ ...page, changes: [], hasMore: true })),
      files,
      reading,
      source,
    ),
  ).rejects.toThrow(/cursor/);
  await syncReadingBook(
    db,
    client(() => json({ ...page, changes: [{ op: "taken_down" }] })),
    files,
    reading,
    source,
  );
  expect(await db.list("local_books")).toMatchObject([{ id: "vol" }]);
});

const serial = {
  workSlug: "novel",
  roundEventSlug: "one",
  trackSlug: "track",
  title: "Novel",
  structureMode: "multi_chapter",
  version: 5,
  visibility: "members_only",
  chapters: ["a", "b"].map((chapterSlug) => ({
    chapterSlug,
    title: chapterSlug,
    version: 2,
    visibility: "published",
  })),
};
function serialClient() {
  return client((path, b) => {
    expect(path).toBe("/api/mobile/anthology/pack");
    if (b.phase === "manifest") {
      if (!b.cursor)
        return json({
          title: "Title",
          works: [serial],
          nextCursor: {
            round: 0,
            after: "",
            chapter: { workSlug: "novel", slug: "b", order: 2, id: "b" },
          },
        });
      return json({
        title: "Title",
        works: [
          { ...serial, chapters: [] },
          { ...serial, roundEventSlug: "two" },
        ],
        nextCursor: null,
      });
    }
    expect(b.items).toHaveLength(b.items[0]?.offset ? 1 : 2);
    return json({
      items: b.items
        .map(({ workSlug, chapterSlug, version, offset, workVersion, workVisibility }, index) => {
          expect([workVersion, workVisibility]).toEqual([5, "members_only"]);
          if (chapterSlug === "a" && !offset)
            return { index, workSlug, chapterSlug, version, contentHtml: "𠮷前", nextOffset: 2 };
          if (chapterSlug === "a") expect(offset).toBe(2);
          return {
            index,
            workSlug,
            chapterSlug,
            version,
            contentHtml: "part" + chapterSlug,
            nextOffset: null,
          };
        })
        .reverse(),
    });
  });
}

it("joins scalar-offset chunks, keeps a surviving round and purges just a denied chapter across volumes", async () => {
  await packAnthology(db, serialClient(), files, volume);
  await packAnthology(db, serialClient(), files, {
    bookId: "other",
    source: { kind: "collection", postId: "p" },
  });
  expect([...disk.values()]).toContain("𠮷前parta");
  expect(await db.list("spine_items")).toHaveLength(4);
  const result = await validateAnthology(
    db,
    client((_, b) => {
      expect(b.items).toHaveLength(4);
      return json({
        sourceAvailable: true,
        instructions: b.items.map(({ roundEventSlug, chapterSlug }, index) => ({
          index,
          action:
            roundEventSlug === "one" ? "remove_relation" : chapterSlug === "a" ? "update" : "keep",
        })),
      });
    }),
    volume,
  );
  expect(result.updates).toEqual(["work:novel#ch:a"]);
  expect(await db.list("spine_items", { book_id: "vol", round_event_slug: "two" })).toHaveLength(2);
  expect(revoke).not.toHaveBeenCalled();
  await validateAnthology(
    db,
    client((_, b) =>
      json({
        sourceAvailable: true,
        instructions: b.items.map(({ chapterSlug }, index) => ({
          index,
          action: chapterSlug === "b" ? "purge_work_ref" : "keep",
          rootRef: "work:novel#ch:b",
        })),
      }),
    ),
    volume,
  );
  expect(await db.list("spine_items", { canonical_chapter_slug: "a" })).toHaveLength(2);
  expect(await db.list("spine_items", { canonical_chapter_slug: "b" })).toEqual([]);
  expect(await db.search("other", "partb")).toEqual([]);
  expect(disk.size).toBe(2);
});

it("rejects a mismatched content reply and honors rights loss in a 409 before discarding staged chapters", async () => {
  await packAnthology(db, anthology(1, []), files, volume);
  const existing = await db.list("remote_cache", { kind: "manifest" });
  const refresh = (denied: boolean) =>
    client((path, b) => {
      if (path.endsWith("validate"))
        return json({
          sourceAvailable: true,
          instructions: b.items.map((_, index) => ({ index, action: "keep" })),
        });
      if (b.phase === "manifest")
        return json({
          title: "Title",
          works: [{ ...serial, structureMode: "single", workSlug: "w1", chapters: [] }],
          nextCursor: null,
        });
      if (denied)
        return json(
          { instructions: [{ index: 0, action: "purge_work_ref", rootRef: "work:w1" }] },
          409,
        );
      return json({
        items: [
          {
            index: 0,
            workSlug: "other",
            version: 5,
            chapterSlug: null,
            contentHtml: "wrong",
            nextOffset: null,
          },
        ],
      });
    });
  await expect(packAnthology(db, refresh(false), files, volume)).rejects.toThrow(/Mismatched/);
  expect(await db.list("remote_cache", { kind: "manifest" })).toEqual(existing);
  await expect(packAnthology(db, refresh(true), files, volume)).rejects.toThrow(/changed/);
  expect(await db.search("vol", "textw11")).toEqual([]);
  expect(await db.search("vol", "textw101")).toEqual([10]);
  expect(disk.size).toBe(9);
});

it("rolls back the live spine and FTS together if a staged file changes during installation", async () => {
  await packAnthology(db, anthology(1, []), files, volume);
  const original = new Map(disk);
  const before = await db.list("remote_cache", { kind: "manifest" });
  const verified = new Set<string>();
  const damaged = {
    ...files,
    async read(path: string) {
      if (verified.has(path) && disk.get(path) === "textw22") return "corrupt";
      verified.add(path);
      return files.read(path);
    },
  };
  await expect(packAnthology(db, anthology(2, []), damaged, volume)).rejects.toThrow(
    "Chapter changed before commit",
  );
  expect(await db.list("remote_cache", { kind: "manifest" })).toEqual(before);
  expect(await db.search("vol", "textw11")).toEqual([1]);
  expect(await db.search("vol", "textw12")).toEqual([]);
  expect(disk).toEqual(original);
});

it("does not resurrect a book when a takedown completes during a chapter download", async () => {
  const api = client(() =>
    json({ epoch: 1, reset: true, cursor: 1, contentRevision: 1, changes: [], hasMore: false }),
  );
  const source = {
    async manifest() {
      return { title: "Title", chapters: [{ ref: "a", title: "A", version: 1 }] };
    },
    async chapter() {
      return { html: "original" };
    },
  };
  await syncReadingBook(db, api, files, reading, source);
  await expect(
    syncReadingBook(db, api, files, reading, {
      ...source,
      async chapter() {
        await syncReadingBook(
          db,
          client(() => json({ error: "taken_down" }, 410)),
          files,
          reading,
          source,
        );
        return { html: "stale" };
      },
    }),
  ).rejects.toThrow("Book changed during sync");
  expect(await db.list("local_books")).toEqual([]);
  expect(await db.list("sync_cursors")).toEqual([]);
  expect(disk.size).toBe(0);
});

it("uses the server circle cursor even on a filtered page and ignores stale validation for a refreshed ref", async () => {
  const item = {
    kind: "excerpt" as const,
    entityRef: "one",
    seq: 1,
    rootRef: null,
    createdAt: "today",
  };
  await cacheCircleFeed(db, [item]);
  const send = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.credentials).toBe("omit");
    if (init.method === "GET") {
      expect(url).toBe("https://powlshaw.com/api/mobile/circle/feed?cursor=10");
      return json({ items: [], cursor: 5, hasMore: true });
    }
    await cacheCircleFeed(db, [{ ...item, seq: 2 }]);
    return json({ valid: [] });
  });
  const api = createMobileClient("device", send);
  expect(await fetchCirclePage(db, api, 10)).toEqual({ items: [], cursor: 5, hasMore: true });
  expect(send).toHaveBeenCalledTimes(1);
  expect(await validateCircleCache(db, api)).toEqual([{ ...item, seq: 2 }]);
});
it("requires a publication receipt before marking a draft as sent", async () => {
  const id = await queueSalonNote(db, draft);
  await flushSalonOutbox(
    db,
    client(() => json({})),
    100,
  );
  expect(await db.list("sync_outbox")).toMatchObject([
    { operation_id: id, state: "pending", retry_at: 1100 },
  ]);
  expect(await db.list("applied_operations")).toEqual([]);
});

it("continues bounded D22 reconciliation across all pages after the volume source disappears", async () => {
  await packAnthology(db, anthology(1, []), files, volume);
  await packAnthology(db, anthology(1, []), files, {
    bookId: "other",
    source: { kind: "collection", postId: "p" },
  });
  const sizes: number[] = [];
  const result = await validateAnthology(
    db,
    client((_, { items }) => {
      sizes.push(items.length);
      return json({
        sourceAvailable: false,
        instructions: items.map(({ workSlug }, index) =>
          workSlug === "w1" || workSlug === "w10"
            ? { index, action: "purge_work_ref", rootRef: "work:" + workSlug }
            : { index, action: "remove_source" },
        ),
      });
    }),
    volume,
  );
  expect(sizes).toEqual([8, 2]);
  expect(result.sourceAvailable).toBe(false);
  expect(revoke.mock.calls[0]?.[0]).toMatchObject({ reason: "D22", rootRef: "work:w1" });
  expect(await db.list("local_books")).toMatchObject([{ id: "other" }]);
  expect(await db.list("spine_items", { book_id: "other" })).toHaveLength(8);
  expect(await db.search("other", "textw101")).toEqual([]);
  expect(disk.size).toBe(8);
});

it.each(["rollback", "crash", "committed", "deferred"])(
  "recovers cross-database installs after %s",
  async (mode) => {
    let revision = 1;
    const api = client(() =>
      json({
        epoch: 1,
        cursor: revision,
        reset: true,
        contentRevision: revision,
        changes: [],
        hasMore: false,
      }),
    );
    const source = {
      async manifest() {
        return { title: "book", chapters: [{ ref: "a", title: "A", version: revision }] };
      },
      async chapter() {
        return { html: "chapter" + revision };
      },
    };
    await syncReadingBook(db, api, files, reading, source);
    const before = new Map(disk);
    const adapter = context(db).db.adapter;
    const execute = adapter.execute.bind(adapter);
    let staged = false;
    const fault = vi.spyOn(adapter, "execute").mockImplementation(async (input) => {
      if (mode !== "committed" && input.sql === "COMMIT" && input.handle.endsWith("account.sqlite"))
        throw Error("account commit failed");
      if (
        mode !== "rollback" &&
        input.sql === "BEGIN IMMEDIATE" &&
        input.handle.endsWith(".fts.sqlite") &&
        staged
      )
        throw Error("crash before replay");
      await execute(input);
      if (input.sql === "COMMIT" && input.handle.endsWith(".fts.sqlite")) staged = true;
    });
    revision = 2;
    const guarded = {
      ...files,
      async write(path: string, html: string) {
        const [job] = await db.list("jobs", { id: "install:book" });
        expect(JSON.parse(job!.checkpoint_json!)).toEqual({
          staged: [path],
          obsolete: [...before.keys()],
          ftsRowIds: [1],
        });
        await files.write(path, html);
      },
    };
    await expect(syncReadingBook(db, api, guarded, reading, source)).rejects.toThrow(
      mode === "rollback" ? "account commit failed" : "crash before replay",
    );
    fault.mockRestore();
    if (mode !== "rollback") {
      expect(await db.list("jobs", { id: "install:book" })).toHaveLength(1);
      await store.close();
      store = await openDualPartitionStore(
        createSyncExecutor(
          ({ partition, scope, bookId }) =>
            new DatabaseSync(join(dir, [partition, scope, bookId].join("_"))),
        ),
        undefined,
        mode === "deferred" ? undefined : (_, path) => files.remove(path),
      );
      db = await store.account("test");
      if (mode === "deferred") {
        // Outstanding file cleanup must block normal reads until recovery finishes deleting files.
        await expect(db.search("book", "chapter2")).rejects.toThrow("Purge pending");
        await expect(
          syncReadingBook(
            db,
            client(() => {
              throw Error("offline");
            }),
            files,
            reading,
            source,
          ),
        ).rejects.toThrow("offline");
      }
    }
    expect(await db.list("jobs", { id: "install:book" })).toEqual([]);
    expect(await db.search("book", "chapter1")).toEqual(mode === "committed" ? [] : [1]);
    expect(await db.search("book", "chapter2")).toEqual(mode === "committed" ? [1] : []);
    if (mode !== "committed") expect(disk).toEqual(before);
    expect([...disk.keys()]).toEqual((await db.list("assets")).map((a) => a.relative_path));
    await syncReadingBook(db, api, files, reading, source);
    expect(await db.search("book", "chapter2")).toEqual([1]);
    expect(disk.size).toBe(1);
  },
);

it("keeps reads blocked when file deletion fails mid-recovery until cleanup succeeds", async () => {
  let revision = 1;
  const api = client(() =>
    json({
      epoch: 1,
      cursor: revision,
      reset: true,
      contentRevision: revision,
      changes: [],
      hasMore: false,
    }),
  );
  const source = {
    async manifest() {
      return { title: "book", chapters: [{ ref: "a", title: "A", version: revision }] };
    },
    async chapter() {
      return { html: "chapter" + revision };
    },
  };
  await syncReadingBook(db, api, files, reading, source);
  const adapter = context(db).db.adapter;
  const execute = adapter.execute.bind(adapter);
  let staged = false;
  const fault = vi.spyOn(adapter, "execute").mockImplementation(async (input) => {
    if (input.sql === "BEGIN IMMEDIATE" && input.handle.endsWith(".fts.sqlite") && staged) {
      throw Error("crash before replay");
    }
    await execute(input);
    if (input.sql === "COMMIT" && input.handle.endsWith(".fts.sqlite")) staged = true;
  });
  revision = 2;
  await expect(syncReadingBook(db, api, files, reading, source)).rejects.toThrow(
    "crash before replay",
  );
  fault.mockRestore();
  await store.close();
  store = await openDualPartitionStore(
    createSyncExecutor(
      ({ partition, scope, bookId }) =>
        new DatabaseSync(join(dir, [partition, scope, bookId].join("_"))),
    ),
  );
  db = await store.account("test");
  const failingFiles: BookFiles = {
    ...files,
    async remove() {
      throw Error("EACCES disk busy");
    },
  };
  await expect(syncReadingBook(db, api, failingFiles, reading, source)).rejects.toThrow(
    "EACCES disk busy",
  );
  // Reads MUST remain blocked after a failed live file removal!
  await expect(db.search("book", "chapter2")).rejects.toThrow("Purge pending");
  // Once removal succeeds, recovery completes and reads are unblocked.
  await syncReadingBook(db, api, files, reading, source);
  expect(await db.search("book", "chapter2")).toEqual([1]);
});

it("matches database chapter IDs and refetches unchanged versions on replacement or epoch changes", async () => {
  let cursor = 1;
  const api = client(() =>
    json({
      epoch: cursor < 4 ? 1 : 2,
      cursor,
      reset: false,
      contentRevision: cursor < 3 ? 1 : 2,
      changes: cursor === 2 ? [{ entityKind: "chapter", entityRef: "db2", op: "upsert" }] : [],
      hasMore: false,
    }),
  );
  const source = {
    async manifest() {
      return {
        title: "Test",
        chapters: ["1", "2"].map((ref) => ({ ref, chapterId: "db" + ref, title: ref, version: 1 })),
      };
    },
    chapter: vi.fn(async (ref: string) => ({
      html: "<p>reading" + ref + cursor + "</p><img src='img" + cursor + "'>",
    })),
  };
  const sync = () => syncReadingBook(db, api, files, reading, source);
  await sync();
  cursor++;
  await sync();
  expect(source.chapter.mock.calls.flat()).toEqual(["1", "2", "2"]);
  cursor++;
  source.chapter.mockRejectedValueOnce(Error("offline"));
  await expect(sync()).rejects.toThrow("offline");
  expect(await db.list("sync_cursors")).toMatchObject([{ seq: 2 }]);
  await sync();
  expect(await db.search("book", "reading11")).toEqual([]);
  expect(await db.search("book", "reading13")).toEqual([1]);
  expect([...disk.values()].every((html) => html.includes("img3"))).toBe(true);
  cursor++;
  await sync();
  expect([...disk.values()].every((html) => html.includes("img4"))).toBe(true);
});

it("posts both foreground time formats and position updates verbatim", async () => {
  const requests: unknown[] = [];
  const api = createMobileClient("device", async (url, init) => {
    requests.push([new URL(url).pathname, init.method, JSON.parse(String(init.body))]);
    return json({ ok: true });
  });
  const base = { bookSlug: "dawn", operationId: "op" };
  const spans = { ...base, spans: [{ startSec: 10, endSec: 20 }] };
  const intervals = {
    ...base,
    timeOnly: true as const,
    readingIntervals: [{ startEpochSec: 1, endEpochSec: 8 }],
  };
  const progress = {
    ...base,
    lastChapterIndex: 3,
    lastScrollParagraph: 1,
    completedChapterIndices: [1],
    currentScrollRatio: 0.5,
  };
  await syncReadingTime(api, spans);
  await syncReadingTime(api, intervals);
  await syncReadingProgress(api, progress);
  expect(requests).toEqual([
    ["/api/mobile/reading/time", "POST", spans],
    ["/api/mobile/reading/time", "POST", intervals],
    ["/api/mobile/reading/sync", "POST", progress],
  ]);
});

it("recovers rejected and pending salon drafts, retries, edits and deletes them", async () => {
  const send = vi.fn(() => json({}, 422));
  const api = client(send);
  const id = await queueAndFlushSalonNote(db, api, draft, true);
  const offline = await queueAndFlushSalonNote(db, api, draft, false);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await listRecoverableSalonDrafts(db)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operationId: id,
        state: "needs_user_action",
        attempts: 1,
        lastStatus: 422,
        draft,
      }),
      expect.objectContaining({
        operationId: offline,
        state: "pending",
        attempts: 0,
        retryAt: null,
      }),
    ]),
  );
  await deleteSalonDraft(db, offline);
  expect(await db.list("drafts", { id: offline })).toEqual([]);
  await retrySalonDraft(db, id);
  await flushSalonOutbox(
    db,
    client(() => json({}, 503)),
    1,
  );
  expect(await listRecoverableSalonDrafts(db)).toMatchObject([
    { attempts: 2, retryAt: 2001, lastStatus: 503 },
  ]);
  const edited = { ...draft, title: " revised ", bodyMarkdown: "corrected" };
  await updateSalonDraft(db, id, edited);
  expect(await listRecoverableSalonDrafts(db)).toMatchObject([
    { operationId: id, draft: edited, retryAt: null, state: "pending", attempts: 0 },
  ]);
  expect(await db.list("drafts")).toMatchObject([{ title: "revised" }]);
  const sent: unknown[] = [];
  await flushSalonOutbox(
    db,
    client((_, body) => {
      sent.push(body);
      return json({ ok: true, postId: "p" });
    }),
  );
  expect(sent).toMatchObject([{ operationId: id, title: "revised", bodyMarkdown: "corrected" }]);
  expect(await listRecoverableSalonDrafts(db)).toEqual([]);
});

it("migrates native files without an available web export and resumes the remote source later", async () => {
  expect(deviceTokenKey("abc")).toBe("device_token_abc");
  const saved = new Map<string, Checkpoint>();
  const writes: string[] = [];
  const remotePost = vi.fn(async () => json({ code: "challenge" }));
  const ports = {
    sink: {
      checkpoint: async (source: string) => saved.get(source),
      commit: async (source: string, next: Checkpoint) => {
        saved.set(source, next);
        if (next !== "done") writes.push(source);
      },
    },
    native: async function* () {
      yield {
        key: "offline-library/index.json",
        kind: "json" as const,
        total: 2,
        offset: 0,
        bytes: Uint8Array.of(123, 125),
      };
    },
    remotePost,
    hasBearer: async () => false,
    saveBearer: vi.fn(async () => {}),
    exchangePost: async () => json({ token: "abc" }),
  };
  await migrateLegacy({ ...ports, sources: ["native"] });
  await migrateLegacy({
    ...ports,
    exportPage(page) {
      if (page === LEGACY_REMOTE) throw Error("offline");
      return undefined;
    },
  });
  expect(writes).toEqual(["native"]);
  expect(saved.get("native")).toBe("done");
  expect(saved.has("remote")).toBe(false);
  expect(remotePost).not.toHaveBeenCalled();
  await migrateLegacy({ ...ports, exportPage: () => ports.native() });
  expect(writes).toEqual(["native", "local", "remote"]);
  expect(ports.saveBearer).toHaveBeenCalledWith("abc");
});
