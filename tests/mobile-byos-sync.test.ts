import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import {
  createSyncExecutor,
  openDualPartitionStore,
  type DualPartitionStore,
} from "../apps/mobile/src/storage/repository";
import {
  ByosEngine,
  CloudConflict,
  CHUNK,
  sha256,
  oauth,
  challenge,
  type CloudTransport,
  type Operation,
  segments,
  GoogleDriveClient,
  OneDriveClient,
} from "../apps/mobile/src/byos";
import { exportBackup, importBackup } from "../apps/mobile/src/backup";

class MockCloudTransport implements CloudTransport {
  files = new Map<string, { bytes: Uint8Array; etag: string }>();
  writes: string[] = [];
  interruptions = 0;
  reads = 0;
  async list(prefix: string) {
    return [...this.files.keys()].filter((p) => p.startsWith(prefix)).reverse();
  }
  async read(path: string, start?: number, end?: number) {
    const file = this.files.get(path);
    if (!file) return null;
    this.reads++;
    return { ...file, bytes: file.bytes.slice(start, end) };
  }
  async write(path: string, bytes: Uint8Array, match?: string) {
    if (this.files.get(path)?.etag !== match) throw new CloudConflict();
    this.writes.push(path);
    this.files.set(path, { bytes: bytes.slice(), etag: '"' + this.writes.length + '"' });
  }
  async begin(path: string, size: number) {
    const bytes = new Uint8Array(size);
    let offset = 0;
    return {
      status: async () => offset,
      send: async (start: number, data: Uint8Array) => {
        expect(start).toBe(offset);
        expect(data.length).toBeLessThanOrEqual(CHUNK);
        if (this.interruptions < 20 && data.length > 1) {
          const n = 1 + Math.floor(Math.random() * Math.min(data.length - 1, CHUNK / 10));
          bytes.set(data.subarray(0, n), offset);
          offset += n;
          this.interruptions++;
          throw new TypeError("disconnected");
        }
        bytes.set(data, offset);
        offset += data.length;
        if (offset === size) await this.write(path, bytes);
        return offset;
      },
    };
  }
}
const stores = new Map<DualPartitionStore, string>();
afterEach(async () => {
  for (const [store, dir] of stores) {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
  stores.clear();
});
async function device(id = "a", cloud = new MockCloudTransport()) {
  const dir = mkdtempSync(join(tmpdir(), "byos-"));
  const store = await openDualPartitionStore(
    createSyncExecutor(
      ({ partition, scope }) => new DatabaseSync(join(dir, partition + (scope ?? ""))),
    ),
  );
  stores.set(store, dir);
  const db = store.personal;
  return { store, db, cloud, engine: new ByosEngine(db, cloud, "v", id) };
}
const book = {
  id: "b",
  title: "纸",
  format: "epub",
  created_at: 1,
  stable_identity: "isbn",
  source_kind: "local",
} as const;
const note = { id: "n", kind: "book_note", note: "备忘", updated_at: 1 } as const;
function permutations<T>(items: T[]): T[][] {
  return items.length
    ? items.flatMap((v, i) =>
        permutations(items.filter((_, j) => i !== j)).map((rest) => [v, ...rest]),
      )
    : [[]];
}
it("never resurrects in 5! orders, including replay after a second deletion", async () => {
  const { engine, db } = await device();
  await db.put("marks", note);
  const [row] = await db.list("marks");
  const orders = permutations([1, 2, 3, 4, 5]);
  expect(orders).toHaveLength(120);
  for (const [i, order] of orders.entries()) {
    const id = "n" + i;
    const ops: Operation[] = order.map((j) => ({
      operation_id: id + "-" + j,
      vault_id: "v",
      scope_key: "device",
      table: "marks",
      base_revision: 1,
      ...(j >= 4
        ? { op: "delete", generation: j - 2, row: { id } }
        : { op: "put", generation: 1, row: { ...row!, id, note: String(j), revision: j } }),
    }));
    for (const op of ops) await engine.apply([op]);
    await engine.apply(ops);
    expect(await db.list("marks", { id })).toHaveLength(0);
  }
  expect(await db.list("byos_tombstones", { generation: 3 })).toHaveLength(120);
}, 15000);
it("resumes 20 partial 5 MiB writes and keeps local release private through updates", async () => {
  const { cloud, engine, db } = await device();
  const data = Uint8Array.from({ length: CHUNK * 2 + 13 }, (_, i) => i % 251);
  await engine.save("local_books", book);
  const hash = await engine.uploadBook("b", data);
  expect(hash).toBe(await sha256(data));
  expect(cloud.interruptions).toBe(20);
  expect(await sha256((await engine.downloadBook("b", hash, data.length))!)).toBe(hash);
  await engine.deleteBook("b", "仅删除本地文件");
  await engine.save("local_books", { ...book, title: "new", local_file_released: 0 });
  const reads = cloud.reads;
  expect(await engine.downloadBook("b", hash, data.length)).toBeNull();
  expect(cloud.reads).toBe(reads);
  expect((await db.list("local_books"))[0]?.local_file_released).toBe(1);
  await engine.deleteBook("b", "彻底删除");
  await engine.push();
  expect(await db.list("local_books")).toEqual([]);
  expect(await db.list("byos_tombstones")).toHaveLength(1);
}, 15000);
it("denies account partitions, foreign scope and site sources", async () => {
  const { engine, store, cloud } = await device();
  const account = await store.account("alice");
  expect(() => new ByosEngine(account, cloud, "v", "a")).toThrow();
  await expect(exportBackup(account, "json")).rejects.toThrow();
  await expect(engine.save("marks", { ...note, scope_key: "acct:alice" })).rejects.toThrow();
  await expect(
    engine.save("local_books", { ...book, source_kind: "reading_book" }),
  ).rejects.toThrow();
  expect(cloud.files.size).toBe(0);
});
it.each(["keep_both", "keep_local", "keep_cloud"] as const)(
  "merges concurrent edits via %s and publishes resolution",
  async (choice) => {
    const a = await device(),
      b = await device("b", a.cloud);
    await a.engine.save("marks", note);
    await a.engine.push();
    await b.engine.pull();
    for (const [side, text] of [
      [a, "local"],
      [b, "cloud"],
    ] as const)
      await side.engine.save("marks", { ...note, note: text, revision: 2, updated_at: 2 });
    await Promise.all([a.engine.push(), b.engine.push()]);
    await a.engine.pull();
    const [c] = await a.db.list("sync_conflicts");
    expect(c?.base_revision).toBe(1);
    await a.engine.resolve(c!.id, choice);
    const expected = choice === "keep_both" ? ["cloud", "local"] : [choice.slice(5)];
    expect((await a.db.list("marks")).map((m) => m.note).sort()).toEqual(expected);
    await a.engine.push();
    await b.engine.pull();
    expect((await b.db.list("marks")).map((m) => m.note).sort()).toEqual(expected);
    expect(await b.db.list("sync_conflicts", { state: "open" })).toEqual([]);
  },
);
it("publishes immutable segments before heads and recovers a cloned writer", async () => {
  const { engine, cloud, db } = await device();
  for (let i = 0; i < 101; i++) await engine.save("marks", { ...note, id: "n" + i });
  await engine.push();
  expect(cloud.writes.at(-1)).toBe("vault/writers/a/1/head.json");
  expect(cloud.writes.slice(0, -1)).toHaveLength(2);
  expect(cloud.writes[0]).toMatch(/^vault\/journals\/a\/1-1-[a-f0-9]{64}\.ndjson$/);
  const clone = await device("a", cloud);
  await clone.engine.save("marks", note);
  await clone.engine.push();
  expect(cloud.writes.at(-1)).toBe("vault/writers/a/2/head.json");
  await engine.pull();
  expect(await db.list("marks")).toHaveLength(102);
  const reader = await device("r", cloud);
  await reader.engine.pull();
  await reader.engine.pull();
  expect(await reader.db.list("marks")).toHaveLength(102);
  await expect(cloud.write(cloud.writes[0]!, new Uint8Array())).rejects.toThrow(CloudConflict);
  await engine.snapshot("s1");
  expect(cloud.files.has("vault/snapshots/s1.json")).toBe(true);
});
it("bounds segments by encoded bytes", async () => {
  const { db } = await device();
  await db.put("marks", { ...note, note: "字".repeat(30000) });
  const [row] = await db.list("marks");
  const batches = segments(
    Array.from({ length: 5 }, (_, i) => ({
      operation_id: String(i),
      vault_id: "v",
      scope_key: "device",
      table: "marks",
      op: "put",
      generation: 1,
      base_revision: 0,
      row: row!,
    })),
  );
  expect(batches.length).toBeGreaterThan(1);
});
it.each(["gdrive", "onedrive"] as const)(
  "guards missing %s configuration and exchanges PKCE tokens",
  async (provider) => {
    const envKey = provider === "gdrive" ? "VITE_GDRIVE_CLIENT_ID" : "VITE_ONEDRIVE_CLIENT_ID";
    expect(oauth(provider, {})).toEqual({ ok: false, code: "OAUTH_NOT_CONFIGURED", envKey });
    const http = vi.fn(async () => Response.json({ access_token: "a" }));
    const auth = oauth(provider, { [envKey]: "test" }, http);
    if (!auth.ok) throw Error();
    const flow = await auth.authorize("app://callback");
    const params = new URL(flow.url).searchParams;
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toBe(await challenge(flow.verifier));
    expect(params.get("scope")).toContain(
      provider === "gdrive" ? "drive.file" : "Files.ReadWrite.AppFolder",
    );
    await expect(auth.exchange(flow, "code", "wrong")).rejects.toThrow();
    await auth.exchange(flow, "code", flow.state);
    await auth.refresh("r");
    expect(http).toHaveBeenCalledTimes(2);
  },
);
it("matches the RFC 7636 S256 vector", async () => {
  expect(await challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
});
it.each(["json", "md", "zip"] as const)(
  "round trips %s with D93 and protects newer memos",
  async (format) => {
    const { db } = await device(),
      other = await device();
    await db.put("local_books", book);
    await db.put("marks", { ...note, book_id: "b" });
    await db.setHideSharedBubbles("b", true);
    await db.put("shelves", { id: "s", name: "test", sort_order: 1, created_at: 1 });
    await db.put("shelf_books", { shelf_id: "s", book_id: "b", sort_order: 2 });
    await db.put("reading_progress", { book_id: "b", updated_at: 1 });
    await db.put("reading_sessions", {
      id: "r",
      book_id: "b",
      started_at: 0,
      ended_at: 1,
      active_spans_json: "[]",
      credited_seconds: 1,
      sync_state: "local",
    });
    const bytes = await exportBackup(db, format);
    if (format === "md") expect(new TextDecoder().decode(bytes)).toContain("## 纸");
    await importBackup(other.db, format, bytes);
    expect(await other.db.hideSharedBubbles("b")).toBe(true);
    for (const table of [
      "local_books",
      "marks",
      "preferences",
      "shelves",
      "shelf_books",
      "reading_progress",
      "reading_sessions",
    ] as const)
      expect(await other.db.list(table)).toEqual(await db.list(table));
    await other.db.put("marks", { ...note, book_id: "b", revision: 3, note: "new" });
    expect((await importBackup(other.db, format, bytes)).conflicts).toHaveLength(1);
    expect((await other.db.list("marks"))[0]?.note).toBe("new");
  },
);
it("rejects malformed, traversal and account backups", async () => {
  const { db } = await device();
  await db.put("local_books", book);
  const json = new TextDecoder().decode(await exportBackup(db, "json"));
  for (const data of [
    "{}",
    json.replace('"b"', '"../b"'),
    json.replace('"device"', '"acct:other"'),
  ])
    await expect(importBackup(db, "json", new TextEncoder().encode(data))).rejects.toThrow();
});
it("persists a pre-generated Drive ID before initiating upload and probes 308 offsets", async () => {
  const { db } = await device();
  const path = "vault/objects/" + "a".repeat(64);
  let generated = 0;
  const http: typeof fetch = async (url, init) => {
    if (String(url).includes("generateIds")) return Response.json({ ids: ["id" + ++generated] });
    if (String(url).includes("uploadType")) {
      const meta = JSON.parse(String(init?.body));
      expect(meta.id).toBe("id1");
      expect(await db.list("jobs", { kind: "byos_transfer" })).toHaveLength(1);
      return new Response(null, { headers: { Location: "https://www.googleapis.com/session" } });
    }
    if (String(url).endsWith("/session"))
      return new Response(null, { status: 308, headers: { Range: "bytes=0-1048575" } });
    return Response.json({
      files: ["vault", "objects"].map((name) => ({
        name,
        id: name,
        mimeType: "application/vnd.google-apps.folder",
      })),
    });
  };
  for (let i = 0; i < 2; i++) {
    const drive = new GoogleDriveClient(async () => "token", db, "v", http);
    const session = await drive.begin(path, CHUNK);
    expect(await session.status()).toBe(1048576);
  }
  expect(generated).toBe(1);
});
it("uses OneDrive conflict-fail sessions without forwarding bearer tokens to upload URLs", async () => {
  const http: typeof fetch = async (url, init) => {
    const target = String(url);
    if (target.endsWith("approot")) return Response.json({ id: "root" });
    if (target.endsWith("/children"))
      return Response.json({
        value: ["vault", "objects"].map((name) => ({ name, id: name, folder: {} })),
      });
    if (target.endsWith("createUploadSession")) {
      expect(JSON.parse(String(init?.body)).item["@microsoft.graph.conflictBehavior"]).toBe("fail");
      return Response.json({ uploadUrl: "https://upload.example/session" });
    }
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
    return Response.json({ nextExpectedRanges: ["5242880-"] }, { status: 202 });
  };
  const drive = new OneDriveClient(async () => "token", http);
  const session = await drive.begin("vault/objects/" + "b".repeat(64), CHUNK * 2);
  expect(await session.send(0, new Uint8Array(CHUNK))).toBe(CHUNK);
});

it("retries a lost head without rewriting the segment and rejects corrupt chains atomically", async () => {
  const { cloud, engine, db } = await device();
  await engine.save("marks", note);
  const original = cloud.write.bind(cloud);
  cloud.write = async (p, b, e) => {
    if (p.endsWith("head.json")) throw new TypeError("lost");
    await original(p, b, e);
  };
  await expect(engine.push()).rejects.toThrow("lost");
  expect(await db.list("sync_outbox")).toHaveLength(1);
  const other = await device("b", cloud);
  await other.engine.pull();
  expect(await other.db.list("marks")).toEqual([]);
  cloud.write = original;
  await engine.push();
  expect(cloud.writes).toHaveLength(2);
  const file = cloud.files.get(cloud.writes[0]!)!;
  file.bytes[0] = 0;
  await expect(other.engine.pull()).rejects.toThrow("integrity");
  expect(await other.db.list("sync_cursors")).toEqual([]);
  expect(await other.db.list("marks")).toEqual([]);
});
it("takes over an ETag race, advances after restore and never clears a released flag on pull", async () => {
  const { cloud, engine, db } = await device();
  await engine.save("local_books", book);
  await engine.push();
  const replica = await device("b", cloud);
  await replica.engine.pull();
  await replica.engine.deleteBook("b", "仅删除本地文件");
  const original = cloud.write.bind(cloud);
  let intercepted = false;
  cloud.write = async (p, b, etag) => {
    if (p.endsWith("head.json") && etag && !intercepted) {
      intercepted = true;
      await original(p, cloud.files.get(p)!.bytes, etag);
    }
    return original(p, b, etag);
  };
  await engine.save("local_books", { ...book, title: "remote", content_revision: 2 });
  await engine.push();
  expect(intercepted).toBe(true);
  expect(cloud.writes.at(-1)).toBe("vault/writers/a/2/head.json");
  await replica.engine.pull();
  expect(await replica.db.list("local_books")).toMatchObject([
    { title: "remote", local_file_released: 1 },
  ]);
  await engine.snapshot("before");
  await engine.deleteBook("b", "彻底删除");
  await engine.push();
  await engine.restore("before");
  expect(await db.list("local_books")).toEqual([]);
  expect((await db.list("byos_devices"))[0]?.writer_epoch).toBe(3);
});
it("falls back to immutable OneDrive .part files when sessions are restricted", async () => {
  const parts = new Map<string, Uint8Array>();
  const http: typeof fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("approot")) return Response.json({ id: "root" });
    if (path.endsWith("/children"))
      return Response.json({
        value: [
          ...["vault", "objects"].map((name) => ({ id: name, name, folder: {} })),
          ...[...parts.keys()].map((name) => ({ id: name, name, eTag: "etag" })),
        ],
      });
    if (path.endsWith("createUploadSession")) return new Response(null, { status: 403 });
    if (init?.method === "PUT") {
      const name = path.split(":/").at(-2)!;
      expect(path).toContain("conflictBehavior=fail");
      expect(new Headers(init.headers).get("if-none-match")).toBe("*");
      parts.set(name, init.body as Uint8Array);
      return Response.json({});
    }
    return new Response(parts.get(path.split("/").at(-2)!)!.slice());
  };
  const drive = new OneDriveClient(async () => "token", http);
  const path = "vault/objects/" + "a".repeat(64);
  const session = await drive.begin(path, CHUNK + 1);
  await session.send(0, new Uint8Array(CHUNK));
  await session.send(CHUNK, new Uint8Array([12]));
  expect([...parts.keys()].every((k) => k.endsWith(".part"))).toBe(true);
  expect((await drive.read(path, CHUNK, CHUNK + 1))?.bytes).toEqual(new Uint8Array([12]));
});
it("rejects traversal even in the unused notes member of a ZIP", async () => {
  const { db } = await device();
  const data = await exportBackup(db, "zip");
  const bad = Buffer.from(data);
  const pos = bad.lastIndexOf("notes.md");
  expect(pos).toBeGreaterThan(0);
  bad.write("../a.txt", pos);
  await expect(importBackup(db, "zip", bad)).rejects.toThrow();
});
it("preserves a concurrent branch even when the first writer edited twice", async () => {
  const a = await device(),
    b = await device("b", a.cloud);
  await a.engine.save("marks", note);
  await a.engine.push();
  await b.engine.pull();
  await a.engine.save("marks", { ...note, note: "2" });
  await a.engine.save("marks", { ...note, note: "3" });
  await b.engine.save("marks", { ...note, note: "other" });
  await b.engine.push();
  await a.engine.pull();
  expect(await a.db.list("sync_conflicts", { state: "open" })).toHaveLength(1);
});
it("passes the book object reference to another device and checks the hash", async () => {
  const a = await device(),
    b = await device("b", a.cloud);
  await a.engine.save("local_books", book);
  const bytes = new Uint8Array([1, 2, 3]);
  const digest = await a.engine.uploadBook("b", bytes);
  await a.engine.push();
  await b.engine.pull();
  expect(await b.engine.downloadBook("b")).toEqual(bytes);
  a.cloud.files.get("vault/objects/" + digest)!.bytes[0] = 10;
  await expect(b.engine.downloadBook("b")).rejects.toThrow("integrity");
});

it("syncs a lexically smaller shelf rename across restarts and opposite writer order", async () => {
  const a = await device(),
    b = await device("b", a.cloud);
  const shelf = { id: "s", name: "Z", sort_order: 1, created_at: 1 };
  await a.engine.save("shelves", shelf);
  await a.engine.push();
  await b.engine.pull();
  await new ByosEngine(b.db, a.cloud, "v", "b").save("shelves", { ...shelf, name: "A" });
  await b.engine.push();
  await a.engine.pull();
  const c = await device("c", a.cloud);
  await c.engine.pull();
  for (const side of [a, b, c]) expect((await side.db.list("shelves"))[0]?.name).toBe("A");
});
it("rejects mixed personal and account operations without partial writes", async () => {
  const { engine, db } = await device();
  await db.put("marks", note);
  const [row] = await db.list("marks");
  const op: Operation = {
    operation_id: "valid",
    vault_id: "v",
    scope_key: "device",
    table: "marks",
    base_revision: 0,
    generation: 1,
    op: "put",
    row: { ...row!, id: "valid" },
  };
  await expect(
    engine.apply([
      op,
      { ...op, operation_id: "foreign", row: { ...row!, scope_key: "acct:alice" } },
    ]),
  ).rejects.toThrow();
  expect(await db.list("applied_operations")).toEqual([]);
  expect(await db.list("marks")).toHaveLength(1);
});

it("rebases the unrelated third branch after both local and replicated resolutions", async () => {
  const a = await device(),
    b = await device("b", a.cloud),
    c = await device("c", a.cloud);
  await a.engine.save("marks", note);
  await a.engine.push();
  await b.engine.pull();
  await c.engine.pull();
  for (const [side, text] of [
    [a, "A"],
    [b, "B"],
    [c, "C"],
  ] as const) {
    await side.engine.save("marks", { ...note, note: text, updated_at: 2 });
    await side.engine.push();
  }
  await a.engine.pull();
  await b.engine.pull();
  const open = (side: typeof a) => side.db.list("sync_conflicts", { state: "open" });
  const conflicts = await open(a);
  expect(conflicts).toHaveLength(2);
  await a.engine.resolve(
    conflicts.find((x) => JSON.parse(x.remote_version_json).note === "B")!.id,
    "keep_cloud",
  );
  await a.engine.push();
  await b.engine.pull();
  for (const side of [a, b]) {
    const remaining = await open(side);
    expect(remaining).toHaveLength(1);
    expect(JSON.parse(remaining[0]!.local_version_json)).toMatchObject({ note: "B", revision: 3 });
    expect(JSON.parse(remaining[0]!.remote_version_json).note).toBe("C");
  }
  await a.engine.resolve((await open(a))[0]!.id, "keep_both");
  await a.engine.push();
  await b.engine.pull();
  for (const side of [a, b]) {
    expect(await open(side)).toEqual([]);
    expect((await side.db.list("marks")).map((x) => x.note).sort()).toEqual(["B", "C"]);
  }
});

it("drops previously queued orphan mark and memo puts after pulling a remote book deletion", async () => {
  const a = await device("a"),
    b = await device("b", a.cloud);
  await a.engine.save("local_books", book);
  await a.engine.push();
  await b.engine.pull();

  // Device A queues a mark, a book memo, and a book preference, but upload is interrupted before push.
  await a.engine.save("marks", {
    id: "m1",
    book_id: book.id,
    kind: "note",
    note: "批注",
    updated_at: 2,
  });
  await a.engine.save("marks", {
    id: `memo:${book.id}`,
    book_id: book.id,
    kind: "book_note",
    note: "书目备忘",
    updated_at: 2,
  });
  await a.engine.save("preferences", {
    target_kind: "book",
    target_id: book.id,
    key: "hide_shared_bubbles",
    value_json: "true",
  });
  expect(await a.db.list("sync_outbox", { channel: "byos", state: "pending" })).toHaveLength(3);

  // Device B deletes the book remotely and publishes the tombstone.
  await b.engine.deleteBook(book.id, "彻底删除");
  await b.engine.push();

  const writesBeforePull = a.cloud.writes.length;
  await a.engine.pull();
  // Pulling the remote book tombstone immediately prunes queued orphan puts; push publishes nothing.
  expect(await a.db.list("sync_outbox", { channel: "byos", state: "pending" })).toEqual([]);
  await a.engine.push();
  expect(a.cloud.writes.length).toBe(writesBeforePull);
});

it.each(["keep_cloud", "keep_both", "keep_local"] as const)(
  "persists the complete chosen mark and replays %s once",
  async (choice) => {
    const a = await device(),
      b = await device("b", a.cloud);
    const local = {
      id: "mark",
      kind: "highlight" as const,
      locator_json: '{"chapterIndex":1}',
      quote: "local",
      note: "first",
      color: "red",
      style: "fill",
      updated_at: 4,
    };
    const remote = {
      ...local,
      locator_json: '{"chapterIndex":3,"paragraphIndex":4}',
      quote: "cloud",
      note: "second",
      color: "green",
      style: "wavy",
      updated_at: 9,
    };
    await a.engine.save("marks", local);
    await b.engine.save("marks", remote);
    await b.engine.push();
    await a.engine.pull();
    const [conflict] = await a.db.list("sync_conflicts", { state: "open" });
    await a.engine.resolve(conflict!.id, choice);
    await a.engine.resolve(conflict!.id, choice);
    await a.engine.push();
    await b.engine.pull();
    await b.engine.pull();
    for (const side of [a, b]) {
      const rows = await side.db.list("marks");
      expect(rows).toHaveLength(choice === "keep_both" ? 2 : 1);
      expect(rows.find((row) => row.id === "mark")).toMatchObject(
        choice === "keep_cloud" ? remote : local,
      );
      if (choice === "keep_both")
        expect(rows.find((row) => row.id !== "mark")).toMatchObject({
          ...remote,
          id: expect.any(String),
        });
      expect(await side.db.list("sync_conflicts", { state: "open" })).toEqual([]);
    }
  },
);
