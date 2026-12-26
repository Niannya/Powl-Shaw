import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cacheTag } from "@powlshaw/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HubState, HibernatingSocket } from "../apps/revocation-hub/src/cloudflare-types";
import { RevocationHub } from "../apps/revocation-hub/src/hub";
import { GET as circleFeed } from "../apps/web/src/app/api/mobile/circle/feed/route";
import { GET as inboxSummary } from "../apps/web/src/app/api/mobile/inbox/summary/route";
import { GET as bulletins } from "../apps/web/src/app/api/mobile/powlshaw/bulletins/route";
import { GET as catalog } from "../apps/web/src/app/api/mobile/powlshaw/library/catalog/route";
import { POST as publishV3 } from "../apps/web/src/app/api/mobile/powlshaw/salon/notes/route";
import { POST as replyV3 } from "../apps/web/src/app/api/mobile/powlshaw/salon/reply/route";
import { GET as lobby } from "../apps/web/src/app/api/mobile/reading/lobby/route";
import { GET as media } from "../apps/web/src/app/api/mobile/reading/media/route";
import { POST as publishLegacy } from "../apps/web/src/app/api/mobile/salon/notes/route";
import { POST as markWork } from "../apps/web/src/app/api/works/[slug]/mark/route";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import * as backup from "../apps/web/src/server/backup/bundle";
import { runCleanupExpired } from "../apps/web/src/server/backup/cleanup";
import type { StorageProvider } from "../apps/web/src/server/storage/types";
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  dumpDatabase,
  restoreDisasterBundle,
} from "../apps/web/src/server/backup/bundle";
import * as drain from "../apps/web/src/server/cache/drain";
import { loadPendingTags } from "../apps/web/src/server/cache/pending-tags";
import { pruneExpiredMobileReceipts, pruneMobileChanges } from "../apps/web/src/server/mobile/sync";
import { loadWanderFragments } from "../apps/web/src/server/queries/wander";
import { createMarginBubble } from "../apps/web/src/server/reading/bubbles";
import { enrollReadingBook, syncReadingProgress } from "../apps/web/src/server/reading/enroll";
import { upsertReadingEssay } from "../apps/web/src/server/reading/essays";
import { sweepPendingRevocations } from "../apps/web/src/server/reading/revocation-push";
import { searchReadingBook } from "../apps/web/src/server/reading/search";
import { loadReadingWorkbench } from "../apps/web/src/server/reading/workbench";
import { rebuildEssaySearchDocument } from "../apps/web/src/server/search/documents";
import { loadSalonFeed } from "../apps/web/src/server/seo/feed";
import { upsertWorkMark } from "../apps/web/src/server/works/marks";
import * as workCache from "../apps/web/src/server/works/write-cache";
import {
  createP2Database,
  jsonRequest,
  P2_NOW,
  seedAuthor,
  seedReadingBook,
  seedReadingEssay,
  seedSalonPost,
  seedSession,
  seedUser,
  seedWork,
} from "./helpers/p2-db";

vi.mock("server-only", () => ({}));
vi.mock("../apps/web/src/server/db", async (original) => ({
  ...(await original<typeof import("../apps/web/src/server/db")>()),
  getDatabase: async () => ({ client: db }),
}));

let db: Awaited<ReturnType<typeof createP2Database>>["client"];
let user: string;
const now = new Date("2026-12-03T12:00:00Z");

beforeEach(async () => {
  db = (await createP2Database()).client;
  user = await seedUser(db, { username: "reader" });
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

async function enroll() {
  await seedReadingBook(db, { id: "b", slug: "book", uploadedById: user });
  expect(
    await enrollReadingBook(db, user, { bookSlug: "book", authorSlug: null }, new Date(P2_NOW)),
  ).toMatchObject({ ok: true });
}

it("edits only the highest id on a timestamp tie and reindexes only that essay", async () => {
  await enroll();
  const authorId = await seedAuthor(db, { slug: "pen", claimedByUserId: user });
  for (const id of ["z", "a"]) {
    await seedReadingEssay(db, { id, title: id, bookId: "b", authorId });
    await rebuildEssaySearchDocument(db, id, P2_NOW);
  }
  const input = {
    bookSlug: "book",
    authorSlug: "pen",
    title: "Edited",
    contentHtml: "<p>Replacement</p>",
    contentDocJson: "{}",
    hasSpoilerWarning: false,
    maxSpoilerChapterIndex: null,
    quotedOriginalWordsCount: 0,
    visibility: "members_only",
  } as const;
  expect(await upsertReadingEssay(db, user, input, now)).toEqual({
    ok: true,
    essayRef: "z",
    created: false,
  });
  expect(
    (
      await db.execute(`SELECT e.id, e.title, d.visibility_scope, d.updated_at
      FROM reading_essays e JOIN search_documents d ON d.entity_id=e.id AND d.doc_type='essay' ORDER BY e.id`)
    ).rows,
  ).toEqual([
    { id: "a", title: "a", visibility_scope: "public", updated_at: P2_NOW },
    { id: "z", title: "Edited", visibility_scope: "members_only", updated_at: now.toISOString() },
  ]);
  expect(await loadPendingTags(db)).toContain("user:" + user);
  await db.execute(
    "CREATE TRIGGER skip_essay BEFORE UPDATE ON reading_essays BEGIN SELECT RAISE(IGNORE); END",
  );
  await expect(upsertReadingEssay(db, user, { ...input, title: "Ignored" }, now)).rejects.toThrow(
    /one essay update/,
  );
});

it("rotates past corrupt entries, requires a boolean ACK and preserves concurrent restores", async () => {
  const pending = (bookRef: string, status = "taken_down", revision = 1) =>
    JSON.stringify({ bookRef, status, revision });
  for (const key of ["a", "b", "c", "d"]) {
    await db.execute({
      sql: "INSERT INTO site_settings(key,value_json,updated_at) VALUES(?,?,?)",
      args: ["mobile.revocation." + key, key === "a" ? "{" : pending(key), "2001-01-01"],
    });
  }
  const send = vi.fn(async (body: string) => {
    const { bookRef } = JSON.parse(body);
    if (bookRef === "b") return Response.json({ applied: "yes" });
    if (bookRef === "d") {
      await db.execute({
        sql: "UPDATE site_settings SET value_json=? WHERE key='mobile.revocation.d'",
        args: [pending("d", "restored", 2)],
      });
    }
    return Response.json({ applied: false });
  });
  expect(await sweepPendingRevocations(db, { limit: 2, send })).toMatchObject({
    scanned: 2,
    malformed: 1,
    failed: 1,
  });
  expect(await sweepPendingRevocations(db, { limit: 2, send })).toMatchObject({
    scanned: 2,
    acknowledged: 1,
    failed: 1,
  });
  expect(send).toHaveBeenCalledTimes(3);
  expect(
    (
      await db.execute(
        "SELECT value_json FROM site_settings WHERE key LIKE 'mobile.revocation.%' ORDER BY key",
      )
    ).rows.map((row) => row["value_json"]),
  ).toEqual(["{", pending("b"), pending("d", "restored", 2)]);
});

it("continues hub fan-out after throwing, invalid and unsendable sockets", async () => {
  const sqlDb = new DatabaseSync(":memory:");
  const event = { bookRef: "b", revision: 2, status: "taken_down" };
  const id = new Uint8Array(
    createHash("sha256").update(JSON.stringify("b")).digest().subarray(0, 16),
  );
  const fail = () => {
    throw new Error("stale socket");
  };
  const receive = vi.fn();
  const sockets = [
    { deserializeAttachment: fail, close: fail },
    { deserializeAttachment: () => id.subarray(0, 15), close: fail, send: fail },
    { deserializeAttachment: () => id, send: fail, close: fail },
    { deserializeAttachment: () => id, send: receive },
  ] as unknown as HibernatingSocket[];
  const state: HubState = {
    storage: {
      sql: {
        exec<T>(sql: string, ...args: (string | number)[]) {
          const rows = sqlDb.prepare(sql).all(...args) as T[];
          return { toArray: () => rows };
        },
      },
    },
    getWebSockets: (tag) => (tag === "batch" ? sockets : []),
    acceptWebSocket: vi.fn(),
  };
  try {
    const hub = new RevocationHub(state);
    const response = await hub.fetch(
      new Request("https://local.invalid/revoke", { method: "POST", body: JSON.stringify(event) }),
    );
    expect(await response.json()).toEqual({ applied: true });
    expect(receive).toHaveBeenCalledExactlyOnceWith(JSON.stringify(event));
  } finally {
    sqlDb.close();
  }
});

it("commits receipt batches independently, stops at either budget or a short page and reports backlog", async () => {
  const cutoff = new Date(now.getTime() - 30 * 86400000).toISOString();
  await db.execute({
    sql: `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1206)
      INSERT INTO mobile_mutation_receipts SELECT ?, 'op'||i,'digest','{}',
      CASE WHEN i=1206 THEN ? ELSE '2026-10-01T12:00:00.000Z' END FROM n`,
    args: [user, cutoff],
  });
  const budget = { maxBatches: 2, maxMs: 5000 };
  expect(await pruneExpiredMobileReceipts(db, now, { ...budget, maxMs: 0 })).toMatchObject({
    deleted: 0,
    batches: 0,
    hasBacklog: true,
  });
  expect(await pruneExpiredMobileReceipts(db, now, budget)).toEqual({
    deleted: 1000,
    batches: 2,
    hasBacklog: true,
    oldestAgeSeconds: 63 * 86400,
  });
  expect(await pruneExpiredMobileReceipts(db, now, budget)).toEqual({
    deleted: 205,
    batches: 1,
    hasBacklog: false,
    oldestAgeSeconds: null,
  });
  expect((await db.execute("SELECT created_at FROM mobile_mutation_receipts")).rows).toEqual([
    { created_at: cutoff },
  ]);
});

it("keeps a committed receipt batch when a subsequent batch fails", async () => {
  await db.execute({
    sql: `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<501)
      INSERT INTO mobile_mutation_receipts SELECT ?, 'op'||i,'digest','{}',
      CASE WHEN i=501 THEN '2002-01-01' ELSE '2001-01-01' END FROM n`,
    args: [user],
  });
  await db.execute(`CREATE TRIGGER fail_second BEFORE DELETE ON mobile_mutation_receipts
    WHEN OLD.operation_id='op501' BEGIN SELECT RAISE(ABORT,'second batch'); END`);
  await expect(pruneExpiredMobileReceipts(db, now, { maxBatches: 4, maxMs: 5000 })).rejects.toThrow(
    /second batch/,
  );
  expect((await db.execute("SELECT operation_id FROM mobile_mutation_receipts")).rows).toEqual([
    { operation_id: "op501" },
  ]);
});

it("counts reset batches, preserves unread notifications and stops on zero staging progress", async () => {
  vi.spyOn(backup, "verifyDailyBackup").mockResolvedValue({
    ok: true,
    reason: "verified",
    artifactKey: "local",
    manifestKey: "local",
    artifactSha256: null,
    manifest: null,
  });
  const deleteObject = vi.fn().mockRejectedValue(new Error("storage failure"));
  const provider = { mode: "local", deleteObject } as unknown as StorageProvider;
  await seedUser(db, { username: "another" });
  await db.execute("UPDATE users SET reset_expires_at='2001-01-01'");
  await db.execute({
    sql: `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1003)
          INSERT INTO notifications(id,recipient_user_id,type,actor_display,target_type,target_id,target_url,read_at,created_at)
          SELECT printf('n%04d',i),?,'work_reviewed','x','work','w','/works/w',
            CASE WHEN i<>1 THEN '2026-12-01' END,'2026-12-01' FROM n`,
    args: [user],
  });
  await db.execute(`INSERT INTO media_assets(id,owner_type,owner_id,file_name,storage_key,mime_type,byte_size,sha256,status,created_at,updated_at)
    VALUES('m','work','w','x.png','works/w/x.png','image/png',3,'sha','staged','2001-01-01','2001-01-01')`);
  const result = await runCleanupExpired({ client: db, provider, now, batchSize: 1 });
  expect(result).toMatchObject({
    ok: false,
    completedAt: null,
    deleted: { reset_tokens: 2, notifications_read_cap: 1, media_assets_staged: 0 },
  });
  expect(deleteObject).toHaveBeenCalledTimes(1);
  // Both rows outside the newest 1,000 read entries are eligible. After two
  // one-row runs the unread entry and the exact newest 1,000 must remain.
  expect(
    (await runCleanupExpired({ client: db, provider, now, batchSize: 1 })).deleted[
      "notifications_read_cap"
    ],
  ).toBe(1);
  expect(deleteObject).toHaveBeenCalledTimes(2);
  expect((await db.execute("SELECT id FROM notifications ORDER BY id LIMIT 2")).rows).toEqual([
    { id: "n0001" },
    { id: "n0004" },
  ]);
  expect((await db.execute("SELECT COUNT(*) AS count FROM notifications")).rows[0]?.["count"]).toBe(
    1001,
  );
  expect(
    (await db.execute("SELECT id FROM users WHERE reset_expires_at IS NOT NULL")).rows,
  ).toHaveLength(0);
});

it("advances floors only through the ordered prefix of each stream", async () => {
  await db.executeMultiple(`
    INSERT INTO mobile_streams(id,kind,scope_ref) VALUES ('z','user','two'), ('a','user','one');
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<2300)
    INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,op,created_at)
      SELECT s.id,n.i,'enrollment','e','upsert','now' FROM mobile_streams s,n;`);
  expect(await pruneMobileChanges(db, now)).toBe(500);
  expect(
    (
      await db.execute(`SELECT s.id,s.floor_seq,MIN(c.seq) AS first_seq
    FROM mobile_streams s JOIN mobile_changes c ON s.id=c.stream_id GROUP BY s.id ORDER BY s.id`)
    ).rows,
  ).toEqual([
    { id: "a", floor_seq: 300, first_seq: 301 },
    { id: "z", floor_seq: 200, first_seq: 201 },
  ]);
});

it("credits time and position with one enrollment change, with rollback on invalid position and idempotent replay", async () => {
  await enroll();
  await db.execute("UPDATE reading_books SET total_chapters=4 WHERE id='b'");
  await db.execute({
    sql: "INSERT INTO mobile_streams(id,kind,scope_ref) VALUES('s','user',?)",
    args: [user],
  });
  const end = now.getTime() / 1000;
  const payload = {
    bookSlug: "book",
    lastChapterIndex: 2,
    lastScrollParagraph: 6,
    updatePosition: true,
    completedChapterIndices: [1],
    readingIntervals: [{ startEpochSec: end - 60, endEpochSec: end }],
    operationId: "sync",
  };
  expect(
    await syncReadingProgress(db, user, { ...payload, lastChapterIndex: 5 }, now),
  ).toMatchObject({ ok: false, code: "invalid_input" });
  expect((await db.execute("SELECT * FROM reading_time_days")).rows).toHaveLength(0);
  const result = await syncReadingProgress(db, user, payload, now);
  expect(result).toMatchObject({
    ok: true,
    readingSeconds: 60,
    currentChapterIndex: 2,
    currentScrollParagraph: 6,
  });
  expect(await syncReadingProgress(db, user, payload, now)).toEqual(result);
  expect(
    (await db.execute("SELECT entity_kind FROM mobile_changes WHERE stream_id='s'")).rows,
  ).toEqual([{ entity_kind: "enrollment" }]);
  expect((await db.execute("SELECT reading_seconds FROM reading_enrollments")).rows).toEqual([
    { reading_seconds: 60 },
  ]);
  expect((await db.execute("SELECT covered_seconds FROM reading_time_days")).rows).toEqual([
    { covered_seconds: 60 },
  ]);
});

it("rejects duplicate/missing tables and invalid FTS rowids before creating a restore target", async () => {
  const dir = await mkdtemp(join(tmpdir(), "web-synergy-"));
  const target = join(dir, "target.db");
  const original = await dumpDatabase(db);
  const restore = async (dump: typeof original) => {
    const bytes = Buffer.from(JSON.stringify(dump));
    await writeFile(join(dir, "database.json"), bytes);
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({
        format: BACKUP_FORMAT,
        formatVersion: BACKUP_FORMAT_VERSION,
        databaseSha256: createHash("sha256").update(bytes).digest("hex"),
        databaseBytes: bytes.length,
        tables: original.tables.map((table) => ({ name: table.name, rows: table.rows.length })),
        media: [],
      }),
    );
    const result = await restoreDisasterBundle({
      bundleDir: dir,
      mediaDir: join(dir, "media"),
      databaseUrl: "file:" + target.replaceAll("\\", "/"),
    });
    expect(result.ok).toBe(false);
    expect(existsSync(target)).toBe(false);
    return result.errors.join(" ");
  };
  try {
    const damaged = structuredClone(original);
    damaged.tables[1] = damaged.tables[0]!;
    const errors = await restore(damaged);
    expect(errors).toMatch(/duplicate table/);
    expect(errors).toMatch(/missing table/);
    for (const id of [undefined, 0, -1, 1.25, Number.MAX_SAFE_INTEGER + 1, "1"]) {
      const bad = structuredClone(original);
      bad.tables
        .find((table) => table.name === "search_documents_fts")!
        .rows.push({ __rowid: id, title_seg_tokens: "test" });
      expect(await restore(bad)).toMatch(/rowid/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function deviceHeaders() {
  const id = await seedSession(db, {
    userId: user,
    tokenHash: hashSessionToken(user, "device"),
    expiresAt: "2099-01-01T00:00:00Z",
  });
  await db.execute({ sql: "UPDATE sessions SET session_kind='device' WHERE id=?", args: [id] });
  return { authorization: "Bearer " + user, "X-PowlShaw-Client-Api": "v3" };
}

it.each([
  { kind: "note", visibility: "public", publish: publishV3 },
  { kind: "thread", visibility: "public", publish: publishLegacy },
  { kind: "thread", visibility: "members_only", publish: publishV3 },
  { kind: "note", visibility: "members_only", publish: publishLegacy },
])(
  "publishes a $kind ($visibility) and drains only the affected Salon caches",
  async ({ kind, visibility, publish }) => {
    const schedule = vi.spyOn(drain, "schedulePendingTagDrain").mockImplementation(() => undefined);
    const headers = await deviceHeaders();
    const path = publish === publishV3 ? "powlshaw/salon/notes" : "salon/notes";
    const post = (title: string) =>
      publish(
        jsonRequest(
          "https://example.test/api/mobile/" + path,
          {
            kind,
            visibility,
            title,
            operationId: "post",
            bodyMarkdown: "Salon feed check",
          },
          { headers },
        ),
      );
    expect((await post("Publication")).status).toBe(200);
    expect(schedule).toHaveBeenCalledTimes(1);
    const expected = [
      cacheTag.salon(),
      cacheTag.salon(kind === "thread" ? "threads" : "notes"),
      ...(visibility === "public" ? [cacheTag.feed()] : []),
    ];
    expect(new Set(await loadPendingTags(db))).toEqual(new Set(expected));
    const feed = await loadSalonFeed(db, "https://example.test");
    expect(feed.includes("Publication")).toBe(visibility === "public");
    expect((await post("Conflicting retry")).status).toBe(409);
    expect(schedule).toHaveBeenCalledTimes(1);
  },
);

it.each(["public", "members_only"] as const)(
  "invalidates recent home comments only for public replies (%s)",
  async (visibility) => {
    const headers = await deviceHeaders();
    const postRef = await seedSalonPost(db, { userId: user, channel: "threads", visibility });
    const schedule = vi.spyOn(drain, "schedulePendingTagDrain").mockImplementation(() => undefined);
    const response = await replyV3(
      jsonRequest(
        "https://example.test/api/mobile/powlshaw/salon/reply",
        { operationId: "reply", postRef, bodyMarkdown: "A reply" },
        { headers },
      ),
    );
    expect(response.status).toBe(200);
    expect(new Set(await loadPendingTags(db))).toEqual(
      new Set([
        cacheTag.salon(),
        cacheTag.salon("threads"),
        ...(visibility === "public" ? [cacheTag.home()] : []),
      ]),
    );
    expect(schedule).toHaveBeenCalledTimes(1);
  },
);

it("keeps live mobile reads and unavailable covers out of shared caches", async () => {
  const headers = await deviceHeaders();
  for (const [path, read, status] of [
    ["circle/feed", circleFeed, 200],
    ["inbox/summary", inboxSummary, 200],
    ["powlshaw/bulletins", bulletins, 200],
    ["powlshaw/library/catalog", catalog, 200],
    ["reading/lobby", lobby, 200],
    ["reading/media?kind=cover&bookSlug=missing&mediaRef=pic.png", media, 404],
  ] as const) {
    const response = await read(
      new Request("https://example.test/api/mobile/" + path, { headers }),
    );
    expect(response.status, path).toBe(status);
    expect(response.headers.get("cache-control"), path).toBe("private, no-store");
  }
});

it("immediately revalidates the same public mark tags registered in the transaction", async () => {
  await seedWork(db, { slug: "marked", visibility: "published" });
  await seedSession(db, {
    userId: user,
    tokenHash: hashSessionToken(user),
    expiresAt: "2099-01-01T00:00:00Z",
  });
  const dispatch = vi
    .spyOn(workCache, "revalidateWorkTags")
    .mockResolvedValue({ revalidated: [], failed: [] });
  const response = await markWork(
    jsonRequest(
      "https://example.test/api/works/marked/mark",
      {
        targetType: "work",
        authorSlug: null,
        liked: true,
        readStatus: null,
        tags: ["x"],
        shortMemo: "",
        isPublic: true,
      },
      { headers: { cookie: "ps_session=" + user } },
    ),
    { params: Promise.resolve({ slug: "marked" }) },
  );
  expect(response.status).toBe(200);
  const tags = await loadPendingTags(db);
  expect(tags).toEqual(expect.arrayContaining([cacheTag.user(user), cacheTag.searchFacets()]));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(new Set(dispatch.mock.calls[0]![0])).toEqual(new Set(tags));
  expect(await response.json()).not.toHaveProperty("cacheTags");
});

it("registers profile and facet invalidations only for changes affecting public marks and tags", async () => {
  await seedWork(db, { slug: "marked" });
  const mark = (isPublic: boolean, tags: string[]) =>
    upsertWorkMark(db, {
      actor: { id: user, username: "reader", role: "member", status: "active" },
      rawInput: {
        targetType: "work",
        targetSlug: "marked",
        authorSlug: null,
        liked: true,
        readStatus: null,
        tags,
        shortMemo: "",
        isPublic,
      },
      now,
    });
  const owner = "user:" + user;
  const created = await mark(true, ["x", "y"]);
  expect(created).toMatchObject({
    ok: true,
    cacheTags: expect.arrayContaining([owner, "search-facets"]),
  });
  expect(await loadPendingTags(db)).toEqual(expect.arrayContaining([owner, "search-facets"]));
  const reorder = await mark(true, ["y", "x"]);
  expect(reorder).toMatchObject({
    ok: true,
    cacheTags: expect.not.arrayContaining(["search-facets"]),
  });
  expect(await mark(false, ["y", "x"])).toMatchObject({
    ok: true,
    cacheTags: expect.arrayContaining([owner, "search-facets"]),
  });
  const hidden = await mark(false, ["z"]);
  expect(hidden).toMatchObject({ ok: true });
  if (hidden.ok) {
    expect(hidden.cacheTags).not.toContain(owner);
    expect(hidden.cacheTags).not.toContain("search-facets");
  }
});

it("loads chapter HTML once, keeps private notes private and stops chapter search after the needed page", async () => {
  await enroll();
  await db.execute(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<48)
    INSERT INTO reading_chapters(id,book_id,chapter_index,title,sanitized_html,word_count)
    SELECT 'ch'||i,'b',i*2,'title',CASE WHEN i IN (17,40) THEN '<p>needle</p>' ELSE 'blank' END,1 FROM n`);
  await db.execute("DELETE FROM site_settings WHERE key LIKE 'cache.pending_tags%'");
  const note = {
    targetType: "book_chapter",
    targetRef: "ch1",
    authorSlug: null,
    quoteExact: "",
    quotePrefix: "",
    quoteSuffix: "",
    paragraphIndex: -1,
    charOffsetStart: 0,
    charOffsetEnd: 0,
    noteText: "only me",
    visibility: "private_self",
  } as const;
  expect(await createMarginBubble(db, user, note)).toMatchObject({ ok: true, cacheTags: [] });
  expect(await loadPendingTags(db)).not.toContain("reading:book");
  const spy = vi.spyOn(db, "execute");
  expect(await loadReadingWorkbench(db, user, "book", 2)).toMatchObject({
    ok: true,
    workbench: { bubbles: [{ noteText: "only me" }] },
  });
  const queries = () =>
    spy.mock.calls.map(([query]) =>
      typeof query === "string" ? query : (query as { sql: string }).sql,
    );
  expect(queries().filter((sql) => sql.includes("SELECT ch.* FROM reading_chapters"))).toHaveLength(
    1,
  );
  expect(
    await searchReadingBook(db, user, "book", { scope: "text", q: "needle", limit: 1 }),
  ).toMatchObject({ ok: true, textHits: [{ chapterIndex: 34 }] });
  expect(queries().filter((sql) => sql.includes("c.sanitized_html"))).toHaveLength(2);
});

it("seeks across tied publication dates and multiple all-null pages in the original order", async () => {
  await db.execute(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<365)
    INSERT INTO works(id,slug,title,content_html,visibility,initial_published_at,created_at)
    SELECT printf('w%03d',i),printf('w%03d',i),'work',
      CASE WHEN i IN (1,2,120,121,122,123,240,241,360,361,365)
        THEN '<p>Unique sentence number '||i||'.</p>' ELSE 'short' END,
      'published',CASE WHEN i=2 THEN '2026-02-01' WHEN i<=122 THEN '2026-01-01' ELSE NULL END,'now' FROM n`);
  const result = await loadWanderFragments(db);
  expect(result.fragments.map((row) => row.workSlug)).toEqual([
    "w002",
    "w001",
    "w120",
    "w121",
    "w122",
    "w123",
    "w240",
    "w241",
    "w360",
    "w361",
    "w365",
  ]);
});
