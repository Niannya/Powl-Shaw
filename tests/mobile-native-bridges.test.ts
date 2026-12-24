import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import type { SqlitePlugin } from "../apps/mobile/src/native/sqlite";
import { decodeText } from "../apps/mobile/src/formats/txt-stream";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createNativeMobileTransport,
  bindBackStack,
  reduceBack,
  shortcutTitle,
  snapshotBack,
  type BackStack,
  type BackState,
} from "../apps/mobile/src/native/device-bridge";
import {
  commitChecked,
  MAX_IMPORT_BYTES,
  MAX_RANGE_BYTES,
  readStagingRange,
  stagingByteSource,
} from "../apps/mobile/src/native/inbound-import";
import {
  chunkRecords,
  exchangeSession,
  exportLegacyPage,
  exportNativeLibrary,
  FONT_LIMITS,
  LEGACY_LOCAL,
  LEGACY_REMOTE,
  migrateLegacy,
  MIGRATION_CHUNK_BYTES,
  recoverFontSize,
  sqliteMigrationSink,
  type Checkpoint,
  type MigrationChunk,
  type MigrationPorts,
} from "../apps/mobile/src/legacy/migration";

const read = (path: string) =>
  readFileSync(resolve(import.meta.dirname, "../apps/mobile", path), "utf8");
const android = "android/app/src/main/";
const java = android + "java/com/powlshaw/app/";
const ios = "ios/App/App/";
const plugins = [
  "PowlShawInboundImportPlugin",
  "PowlShawDeviceBridgePlugin",
  "PowlShawReaderHostPlugin",
];

describe("native reader contracts", () => {
  it("preserves the exact stack on preview/cancel and removes one layer per acknowledged commit", async () => {
    let stack: BackStack = { surface: "Reader", layers: ["HUD", "Sheet", "Lightbox"] };
    for (const phase of ["start", "progress", "cancel"] as const)
      expect(reduceBack(stack, phase)).toBe(stack);
    const sent: BackState[] = [];
    let receive!: (snapshot: BackState) => void;
    await bindBackStack(
      () => stack,
      (next) => {
        stack = next;
      },
      {
        addListener: async (_, listener) => {
          receive = listener as (event: BackState) => void;
          return { remove: async () => {} };
        },
        setBackState: async (state) => {
          sent.push(state);
        },
      },
    );
    const top = snapshotBack(stack);
    await receive(top);
    await receive(top);
    expect(stack.layers).toEqual(["HUD", "Sheet"]);
    expect(sent.at(-1)).toEqual({ ActiveSurface: "Reader", TopLayer: "Sheet" });
    for (const surface of ["Community", "Reader"] as const)
      expect(reduceBack({ surface, layers: [] }, "commit")).toEqual({
        surface: "Shell",
        layers: [],
      });
    expect(reduceBack({ surface: "Shell", layers: [] }, "commit")).toBeNull();
    expect(reduceBack({ surface: "Shell", layers: ["SearchPreview"] }, "commit")?.layers).toEqual(
      [],
    );
  });
  it("redacts every title, including empty and whitespace cases", () => {
    expect(shortcutTitle("秘密", false)).toBe("继续阅读《秘密》");
    expect(shortcutTitle("秘密", true)).toBe("继续阅读");
    expect(shortcutTitle("  ", false)).toBe("继续阅读");
  });
  it("feeds the real text decoder across bounded native reads and split UTF-8", async () => {
    const original = "a".repeat(MAX_RANGE_BYTES - 1) + "破晓";
    const bytes = new TextEncoder().encode(original);
    const read = vi.fn(async ({ offset, length }: { offset: number; length: number }) => ({
      bytes: Array.from(bytes.slice(offset, offset + length)),
    }));
    const source = stagingByteSource(
      { stagingId: "one", bytes: bytes.length },
      { readStagingRange: read },
    );
    let decoded = "";
    for await (const chunk of decodeText(source, "utf-8", 2 * MAX_RANGE_BYTES)) decoded += chunk;
    expect(decoded).toEqual(original);
    expect(read.mock.calls.map(([range]) => range.length)).toEqual([MAX_RANGE_BYTES, 5]);
    await expect(source.read(bytes.length, 1)).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("checks the real staged header and archive expansion before committing", async () => {
    const { zipSync } = createRequire(resolve(import.meta.dirname, "../apps/web/package.json"))(
      "fflate",
    ) as typeof import("../apps/web/node_modules/fflate");
    const utf = (s: string) => new TextEncoder().encode(s);
    const commit = vi.fn(async () => {});
    async function attempt(file: Uint8Array, ext: "epub" | "txt" | "zip" | "cbz") {
      await commitChecked(
        { bookId: "book", stagingId: "one", ext },
        {
          async readStagingRange({ offset, length }) {
            return {
              bytes: Array.from(file.slice(offset, offset + length)),
              totalBytes: file.length,
            };
          },
          commitStagingToPersonal: commit,
        },
      );
    }
    await expect(attempt(utf("%PDF-1.7"), "txt")).rejects.toThrow("Invalid text");
    await expect(attempt(utf("no zip"), "epub")).rejects.toThrow("signature");
    await expect(attempt(zipSync({ data: new Uint8Array(1024 * 1024) }), "zip")).rejects.toThrow(
      "Expansion limit",
    );
    await expect(attempt(zipSync({ text: utf("not an image") }), "cbz")).rejects.toThrow(
      "No comic pages",
    );
    expect(commit).not.toHaveBeenCalled();
    await attempt(
      zipSync({
        mimetype: utf("application/epub+zip"),
        "META-INF/container.xml": utf("<container/>"),
      }),
      "epub",
    );
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      bookId: "book",
      stagingId: "one",
      ext: "epub",
    });
  });
  it("rejects invalid ranges before the bridge and detects truncated responses", async () => {
    const native = { readStagingRange: vi.fn(async () => ({ bytes: [0, 128, 255] })) };
    const range = { stagingId: "staged", offset: MAX_IMPORT_BYTES - 3, length: 3 };
    for (const bad of [
      { length: -1 },
      { length: MAX_RANGE_BYTES + 1 },
      { offset: -1 },
      { offset: 1.5 },
      { offset: MAX_IMPORT_BYTES },
    ])
      await expect(readStagingRange({ ...range, ...bad }, native)).rejects.toThrow(RangeError);
    expect(native.readStagingRange).not.toHaveBeenCalled();
    expect(await readStagingRange(range, native)).toEqual(new Uint8Array([0, 128, 255]));
    await expect(readStagingRange({ ...range, length: 2 }, native)).rejects.toThrow(RangeError);
  });
});

const size = MIGRATION_CHUNK_BYTES;
async function* records(total: number, kind: MigrationChunk["kind"] = "json") {
  yield {
    key: "record",
    kind,
    total,
    async read(offset: number, length: number) {
      return new Uint8Array(length).fill(offset / size);
    },
  };
}
function fixture() {
  const checkpoints = new Map<string, Checkpoint>();
  const writes: string[] = [];
  let token = "";
  const ports: MigrationPorts = {
    native: (cursor) => chunkRecords(records(size + 1), cursor),
    exportPage: (page, cursor) =>
      chunkRecords(records(page === LEGACY_LOCAL ? size * 2 + 7 : size, "font"), cursor),
    sink: {
      checkpoint: async (source) => checkpoints.get(source),
      commit: async (source, next, chunk) => {
        if (chunk) writes.push(source + "/" + chunk.offset);
        checkpoints.set(source, next);
      },
    },
    remotePost: vi.fn(async () => Response.json({ code: "one-time" })),
    exchangePost: vi.fn(async () => Response.json({ token: "device", tokenType: "Bearer" })),
    saveBearer: vi.fn(async (value) => {
      token = value;
    }),
    hasBearer: async () => !!token,
  };
  return { ports, checkpoints, writes };
}

it.each(["failure", "close", "revoke", "timeout"] as const)(
  "renews the current reader at 60%% TTL and handles %s",
  async (ending) => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal("window", { removeEventListener: vi.fn() });
    const key = { sessionKey: "abc", generation: 3 };
    const listeners = new Map<string, (event: unknown) => void>();
    const renewed = { ...key, ttlMs: 300000 };
    const plugin = {
      addListener: async (name: string, listener: (event: unknown) => void) => {
        listeners.set(name, listener);
        return {
          remove: async () => {
            listeners.delete(name);
          },
        };
      },
      openSession: async () => {
        listeners.get("readerEvent")?.({
          protocol: 1,
          sessionId: key.sessionKey,
          generation: key.generation,
          seq: 1,
          ackSeq: 0,
          appearanceRevision: 0,
          payload: { type: "ready" },
        });
        return { ...renewed, plan: "A-prime" };
      },
      closeSession: vi.fn(async () => undefined),
      renewSession: vi.fn(async () => renewed),
    };
    vi.doMock("../apps/mobile/node_modules/@capacitor/core", async (original) => ({
      ...(await original<Record<string, unknown>>()),
      registerPlugin: () => plugin,
    }));
    try {
      const { openNativeReader } = await import("../apps/mobile/src/native/reader-host");
      const event = vi.fn();
      const reader = await openNativeReader(
        { partition: "personal", bookId: "book", plan: "A-prime" },
        null,
        event,
      );
      expect(event).toHaveBeenCalledWith({ type: "ready" });
      event.mockClear();
      listeners.get("sessionClosed")?.({ ...key, generation: 2, expired: true });
      await vi.advanceTimersByTimeAsync(179999);
      expect(plugin.renewSession).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(plugin.renewSession).toHaveBeenCalledWith(key);
      expect(plugin.renewSession).toHaveBeenCalledOnce();
      if (ending === "failure" || ending === "close") {
        let rejectRenewal!: (reason: Error) => void;
        const pending = new Promise<typeof renewed>((_, reject) => {
          rejectRenewal = reject;
        });
        plugin.renewSession.mockReturnValueOnce(pending);
        await vi.advanceTimersByTimeAsync(180000);
        expect(plugin.renewSession).toHaveBeenCalledTimes(2);
        if (ending === "close") reader.close();
        rejectRenewal(new Error("Inactive reader"));
      } else {
        listeners.get("sessionClosed")?.({ ...key, expired: ending === "timeout" });
      }
      await vi.advanceTimersByTimeAsync(600000);
      if (ending === "timeout" || ending === "failure") {
        expect(event).toHaveBeenCalledExactlyOnceWith({ type: "error", code: "SESSION_EXPIRED" });
      } else expect(event).not.toHaveBeenCalled();
      expect(plugin.renewSession).toHaveBeenCalledTimes(
        ending === "revoke" || ending === "timeout" ? 1 : 2,
      );
      expect(plugin.closeSession).toHaveBeenCalledExactlyOnceWith(key);
      expect(listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.doUnmock("../apps/mobile/node_modules/@capacitor/core");
      vi.resetModules();
    }
  },
);

describe("v0.2.12 migration", () => {
  it("commits SQLite rows with the cursor, rolls back interruption and detects stale writers", async () => {
    const sqlite = new DatabaseSync(":memory:");
    try {
      sqlite.exec(`CREATE TABLE jobs(
        id TEXT PRIMARY KEY, scope_key TEXT NOT NULL, kind TEXT NOT NULL, root_ref TEXT NOT NULL,
        generation INTEGER NOT NULL, phase TEXT NOT NULL, checkpoint_json TEXT, retry_at INTEGER);
        CREATE TABLE chunks(offset INTEGER PRIMARY KEY, bytes INTEGER NOT NULL);`);
      const db: Pick<SqlitePlugin, "execute" | "query"> = {
        async execute({ sql, params = [] }) {
          sqlite.prepare(sql).run(...params);
        },
        async query({ sql, params = [] }) {
          return { rows: sqlite.prepare(sql).all(...params) as Record<string, string>[] };
        },
      };
      let interrupt = true;
      const makeSink = (scope = "user_1") =>
        sqliteMigrationSink(db, "dedicated", scope, async (tx, source, chunk) => {
          if (source !== "native") return;
          await tx.execute("INSERT INTO chunks VALUES (?,?)", [chunk.offset, chunk.bytes.length]);
          if (chunk.offset === size && interrupt) throw new Error("interrupted");
        });
      const { ports } = fixture();
      const stale = makeSink();
      expect(await stale.checkpoint("native")).toBeUndefined();
      await expect(migrateLegacy({ ...ports, sink: makeSink() })).rejects.toThrow("interrupted");
      expect(sqlite.prepare("SELECT * FROM chunks").all()).toEqual([{ offset: 0, bytes: size }]);
      expect(await makeSink().checkpoint("native")).toMatchObject({
        offset: size,
        total: size + 1,
      });
      expect(await makeSink("user_2").checkpoint("native")).toBeUndefined();
      await expect(stale.commit("native", "done")).rejects.toThrow("checkpoint changed");
      interrupt = false;
      await migrateLegacy({ ...ports, sink: makeSink() });
      await migrateLegacy({ ...ports, sink: makeSink() });
      expect(sqlite.prepare("SELECT * FROM chunks ORDER BY offset").all()).toEqual([
        { offset: 0, bytes: size },
        { offset: size, bytes: 1 },
      ]);
      expect(sqlite.prepare("SELECT count(*) AS n FROM jobs WHERE phase='done'").get()).toEqual({
        n: 3,
      });
    } finally {
      sqlite.close();
    }
  });
  it("restores precise pixels and preset keys independently of V1 slider positions", () => {
    expect(recoverFontSize(15.5)).toEqual({ fontSizePx: 15.5, presetKey: "compact" });
    expect(recoverFontSize(undefined, "loose")).toEqual({ fontSizePx: 20, presetKey: "loose" });
    expect(recoverFontSize(19, "standard")).toEqual({ fontSizePx: 19, presetKey: "standard" });
    expect(recoverFontSize(NaN, "__proto__")).toEqual({ fontSizePx: 18, presetKey: "standard" });
  });
  it.each([LEGACY_LOCAL, LEGACY_REMOTE] as const)(
    "exports real legacy preferences and splits font bytes on %s",
    async (page) => {
      const local = page === LEGACY_LOCAL;
      const prefs = new Map([
        local ? ["ps-mobile-offline-font", "15.5"] : ["ps-book-font-step", "1"],
        local ? ["ps-mobile-offline-scroll:book", "312"] : ["ps:reading:resume:v1:account", "312"],
        ["ps_session", "secret"],
      ]);
      const dbName = local ? "powlshaw-offline-fonts" : "powlshaw-reader-fonts";
      const storeName = local ? "custom" : "blobs";
      const data = new Uint8Array(size + 3);
      data[size + 2] = 255;
      let reads = 0;
      function request(result: unknown) {
        const req = { result, onsuccess: () => {} };
        queueMicrotask(() => req.onsuccess());
        return req;
      }
      vi.stubGlobal("location", new URL(local ? "https://localhost/" + page : page));
      vi.stubGlobal("localStorage", {
        length: prefs.size,
        key: (i: number) => [...prefs.keys()][i],
        getItem: (key: string) => prefs.get(key) ?? null,
      });
      vi.stubGlobal("IDBKeyRange", {
        lowerBound: (key: string, exclusive: boolean) => {
          expect(exclusive).toBe(true);
          return key;
        },
      });
      vi.stubGlobal("indexedDB", {
        open: (name: string) =>
          request({
            name,
            version: local ? 1 : 2,
            close: () => {},
            objectStoreNames: {
              contains: (store: string) => name === dbName && store === storeName,
            },
            transaction: () => ({
              objectStore: () => ({
                openCursor: (after?: string) => {
                  reads++;
                  return request(
                    after
                      ? null
                      : {
                          primaryKey: "font",
                          value: { id: "font", label: "字体", data: data.buffer },
                        },
                  );
                },
              }),
            }),
          }),
      });
      try {
        const exported: MigrationChunk[] = [];
        for await (const part of exportLegacyPage(page)) exported.push(part);
        expect(reads).toBe(2);
        const font = exported.filter((item) => item.kind === "font");
        expect(font.map((item) => item.bytes.length)).toEqual([size, 3]);
        expect(font[1]?.bytes[2]).toBe(255);
        const decoder = new TextDecoder();
        expect(
          JSON.parse(decoder.decode(exported.find((item) => item.key === "fontSize")?.bytes)),
        ).toEqual({ fontSizePx: 15.5, presetKey: "compact" });
        expect(exported.some((item) => item.key.includes(local ? "scroll" : "resume"))).toBe(true);
        expect(exported.some((item) => item.key === "ps_session")).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("reads DATA items directly and continues at the saved byte without an unbounded read", async () => {
    const calls: number[] = [];
    const files: NonNullable<Parameters<typeof exportNativeLibrary>[1]> = {
      async readdir({ path, directory }) {
        expect(directory).toBe("DATA");
        const folder = path === "offline-library";
        return {
          files: [
            {
              type: folder ? "directory" : "file",
              size: folder ? 0 : size + 2,
              name: folder ? "items" : "book.json",
              uri: "",
              mtime: 1,
            },
          ],
        };
      },
      async readFile({ path, offset, length }) {
        expect(path).toBe("offline-library/items/book.json");
        expect(length).toBe(2);
        calls.push(offset!);
        return { data: "AP8=" };
      },
    };
    const cursor = {
      key: "offline-library/items/book.json",
      kind: "json" as const,
      offset: size,
      total: size + 2,
      fontBytes: 0,
    };
    const results = [];
    for await (const chunk of exportNativeLibrary(cursor, files)) results.push([...chunk.bytes]);
    expect(calls).toEqual([size]);
    expect(results).toEqual([[0, 255]]);
  });

  it("keeps 128 KiB boundaries and stops at the exact end", async () => {
    expect(size).toBe(131072);
    const sizes = [];
    for await (const chunk of chunkRecords(records(2 * size + 5)))
      sizes.push([chunk.offset, chunk.bytes.length, chunk.bytes[0]]);
    expect(sizes).toEqual([
      [0, size, 0],
      [size, size, 1],
      [size * 2, 5, 2],
    ]);
  });
  it("resumes mid-font, skips completed sources and exchanges a code exactly once", async () => {
    const { ports, checkpoints, writes } = fixture();
    const commit = ports.sink.commit;
    let fail = true;
    ports.sink.commit = async (source, next, chunk) => {
      if (source === "local" && chunk?.offset === size && fail) {
        fail = false;
        throw new Error("storage interrupted");
      }
      await commit(source, next, chunk);
    };
    await expect(migrateLegacy(ports)).rejects.toThrow("storage interrupted");
    expect(checkpoints.get("local")).toMatchObject({ offset: size, fontBytes: size });
    expect(ports.remotePost).not.toHaveBeenCalled();
    await migrateLegacy(ports);
    await migrateLegacy(ports);
    expect(writes).toEqual([
      "native/0",
      "native/" + size,
      "local/0",
      "local/" + size,
      "local/" + size * 2,
      "remote/0",
    ]);
    expect(ports.remotePost).toHaveBeenCalledTimes(1);
    expect(ports.remotePost).toHaveBeenCalledWith(
      "https://powlshaw.com/api/mobile/session/code",
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
    expect(ports.exchangePost).toHaveBeenCalledWith(
      "https://powlshaw.com/api/mobile/session/exchange",
      expect.objectContaining({ credentials: "omit", body: JSON.stringify({ code: "one-time" }) }),
    );
    expect(ports.saveBearer).toHaveBeenCalledWith("device");
  });
  it.each([LEGACY_LOCAL, LEGACY_REMOTE])("refuses an over-budget font at %s", async (page) => {
    const { ports } = fixture();
    const limit = page === LEGACY_LOCAL ? FONT_LIMITS.local : FONT_LIMITS.remote;
    ports.exportPage = (p) => chunkRecords(records(p === page ? limit + 1 : 1, "font"));
    await expect(migrateLegacy(ports)).rejects.toThrow("font limit");
    expect(ports.saveBearer).not.toHaveBeenCalled();
  });
  it("enforces cumulative font budgets after resume and refuses a changed source", async () => {
    const { ports, checkpoints } = fixture();
    checkpoints.set("local", {
      key: "record",
      kind: "font",
      offset: size,
      total: 2 * size + 7,
      fontBytes: FONT_LIMITS.local,
    });
    await expect(migrateLegacy(ports)).rejects.toThrow("font limit");
    checkpoints.set("local", {
      key: "record",
      kind: "font",
      offset: size,
      total: 2 * size,
      fontBytes: size,
    });
    await expect(migrateLegacy(ports)).rejects.toThrow("record changed");
  });
  it("never marks a truncated or oversized stream complete", async () => {
    for (const length of [1, size + 1]) {
      const { ports, checkpoints } = fixture();
      ports.native = async function* () {
        yield {
          key: "bad",
          kind: "json",
          offset: 0,
          total: size + 1,
          bytes: new Uint8Array(length),
        };
      };
      await expect(migrateLegacy(ports)).rejects.toThrow();
      expect(checkpoints.get("native")).not.toBe("done");
    }
  });
  it("expires the one-time challenge before exchange at exactly 30s", async () => {
    const { ports } = fixture();
    vi.useFakeTimers();
    try {
      ports.remotePost = async () => {
        vi.advanceTimersByTime(30_000);
        return Response.json({ code: "expired" });
      };
      await expect(exchangeSession(ports)).rejects.toThrow("expired");
      expect(ports.exchangePost).not.toHaveBeenCalled();
      expect(ports.saveBearer).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("uses actual V1 databases, keyset cursors and bounded native reads", () => {
    const migration = read("src/legacy/migration.ts");
    for (const token of [
      "Directory.Data",
      "offline-library",
      "powlshaw-offline-fonts",
      "powlshaw-offline-reading-v1",
      "powlshaw-reader-fonts",
      "powlshaw-studio-drafts",
      "powlshaw-review-drafts-v1",
      "openCursor",
      "IDBKeyRange.lowerBound",
    ])
      expect(migration).toContain(token);
    expect(migration).not.toMatch(/\.getAll\s*\(/);
  });
});

describe("native source audit", () => {
  const activity = read(java + "MainActivity.java");
  const manifest = read(android + "AndroidManifest.xml");
  const inbound = read(java + "nativeio/PowlShawInboundImportPlugin.java");
  const device = read(java + "nativeio/PowlShawDeviceBridgePlugin.java");
  const scene = read(ios + "SceneDelegate.swift");
  const swift = read(ios + "NativeIO/PowlShawInboundImportPlugin.swift");
  const iosDevice = read(ios + "NativeIO/PowlShawDeviceBridgePlugin.swift");

  it("routes cold and warm callbacks before file dispatch and plugin initialization guards", () => {
    expect(activity).toMatch(
      /boolean callback = isCallback\(launch\);\s+if \(!callback\) setIntent/,
    );
    expect(activity).toContain(
      "if (!callback && savedInstanceState == null) dispatch(launch, true)",
    );
    expect(activity).toMatch(
      /if \(isCallback\(intent\)\) \{\s+super.onNewIntent\(intent\);\s+return;\s+}\s+if \(inbound == null\)/,
    );
    expect(activity).toMatch(
      /super.onNewIntent\(new Intent\(Intent.ACTION_MAIN\)\);\s+dispatch\(intent, false\)/,
    );
  });

  it("exposes reader and device methods on both platforms and the TypeScript bridges", () => {
    const reader = read(java + "nativeio/PowlShawReaderHostPlugin.java");
    const iosReader = read(ios + "NativeIO/PowlShawReaderHostPlugin.swift");
    for (const [androidSrc, iosSrc, ts, methods] of [
      [
        reader,
        iosReader,
        read("src/native/reader-host.ts"),
        ["stageAsset", "readAssetDataUrl", "setViewportInsets", "renewSession"],
      ],
      [
        device,
        iosDevice,
        read("src/native/device-bridge.ts"),
        ["openCommunityView", "closeCommunityView", "exportFile"],
      ],
    ] as const) {
      for (const method of methods) {
        expect(androidSrc).toContain("@PluginMethod public void " + method + "(");
        expect(iosSrc).toContain("@objc func " + method + "(");
        expect(iosSrc).toContain('"' + method + '"');
        expect(ts).toContain(method + "(");
      }
    }
    for (const src of [iosReader, read(java + "nativeio/ReaderSession.java")]) {
      for (const token of [
        "image/svg+xml",
        "text/css",
        "nosniff",
        "script-src 'none'",
        "assetMime",
      ])
        expect(src).toContain(token);
    }
    for (const src of [device, iosDevice]) {
      for (const token of [
        "PowlShawCommunity/2",
        "communityDeepLink",
        "communityClosed",
        '"saved"',
        '"cancelled"',
      ])
        expect(src).toContain(token);
    }
    expect(device).toContain("Intent.ACTION_CREATE_DOCUMENT");
    expect(device).toContain("@ActivityCallback private void exportSelected");
    expect(device).toContain("setAllowFileAccess(false)");
    expect(iosDevice).toContain("completionWithItemsHandler");
    expect(iosReader).toContain("safeAreaLayoutGuide");
    expect(iosReader).not.toContain("frame: shell.frame");
  });

  it("registers only scoped mobile requests without cookies or redirect following", () => {
    for (const src of [device, iosDevice]) {
      expect(src).toContain("mobileApiRequest");
      expect(src).toContain("https://powlshaw.com/api/mobile/");
    }
    expect(device).toContain("setInstanceFollowRedirects(false)");
    expect(device).toContain("CookieHandler");
    expect(iosDevice).toContain("httpShouldSetCookies = false");
    expect(iosDevice).toContain("completionHandler(nil)");
  });
  it("uses a single verified provider descriptor and untrusted names only for display", () => {
    expect(inbound.match(/\.openFileDescriptor\(/g)).toHaveLength(1);
    for (const token of [
      'openFileDescriptor(uri, "r"',
      "Os.fstat(pfd.getFileDescriptor())",
      "Process.myUid()",
      "st_dev",
      "st_ino",
      "S_ISFIFO",
      "getDataDir()",
      "getCacheDir()",
      "getFilesDir()",
      "getNoBackupFilesDir()",
      "getCodeCacheDir()",
      "AutoCloseInputStream(pfd)",
      "checkContentUriPermission",
      "USE_OPEN_DOCUMENT",
      "getSelector()",
      "getItemCount()",
      "ACTION_OPEN_DOCUMENT",
      "536870912",
      "READ_TIMEOUT",
      "SHA-256",
      ".fileprovider",
      "64 * 1024",
    ])
      expect(inbound).toContain(token);
    expect(activity).toMatch(/getInitialCaller\(\).*getCurrentCaller\(\)/);
    expect(inbound + activity).not.toMatch(
      /getCallingPackage|openInputStream|Base64|new File\([^\n]*, (displayName|name)\s*\+ /,
    );
    for (const method of [
      "readStagingRange",
      "commitStagingToPersonal",
      "discardStaging",
      "importProgress",
      "importReady",
    ]) {
      expect(inbound).toContain(method);
      expect(swift).toContain(method);
    }
  });
  it("keeps the local shell, one predictive callback, and no static shortcuts", () => {
    expect(activity.match(/new OnBackPressedCallback\(/g)).toHaveLength(1);
    for (const method of ["Started", "Progressed", "Cancelled", "Pressed"])
      expect(activity).toContain("handleOnBack" + method);
    expect(activity).toContain("disableBackButtonHandler");
    expect(activity + scene).not.toMatch(/powlshaw\.com|custom_mirror_host|getServerUrl\(/);
    expect(manifest).toContain('enableOnBackInvokedCallback="true"');
    expect(manifest).not.toMatch(/application\/pdf|@xml\/shortcuts/);
    expect(read(android + "res/xml/shortcuts.xml")).not.toMatch(/<shortcut\s/);
    for (const action of ["VIEW", "SEND"])
      expect(manifest).toContain("android.intent.action." + action);
    expect(device + activity + manifest).not.toContain("FLAG_SECURE");
    for (const token of [
      "ACTION_PROCESS_TEXT",
      "setRecentsScreenshotEnabled(!enabled)",
      "getMaxShortcutCountPerActivity",
      "backCommit",
    ])
      expect(device).toContain(token);
    for (const code of [device, iosDevice]) expect(code).toContain('"继续阅读"');
  });
  it("registers document types, coordinated security scopes and scene privacy", () => {
    const plist = read(ios + "Info.plist");
    for (const token of [
      "CFBundleDocumentTypes",
      "epub-container",
      "public.plain-text",
      "markdown",
      "cbz",
      "public.zip-archive",
    ])
      expect(plist).toContain(token);
    expect(plist).not.toMatch(/pdf/i);
    for (const token of [
      "UIDocumentPickerViewController",
      "asCopy: false",
      "startAccessingSecurityScopedResource",
      "stopAccessingSecurityScopedResource",
      "NSFileCoordinator",
      "SHA256",
      "536_870_912",
      "64 * 1024",
    ])
      expect(swift).toContain(token);
    expect(swift).not.toMatch(/base64|Data\(contentsOf:/i);
    expect(scene).toContain("sceneWillResignActive");
    expect(scene).toContain("sceneDidBecomeActive");
    expect(read(ios + "NativeIO/PrivacyVeilManager.swift")).toContain("SplashMark");
    expect(iosDevice).toContain("UIReferenceLibraryViewController");
  });
  it("connects distinct 24-hex file and build references to the NativeIO group and Sources", () => {
    const pbx = read("ios/App/App.xcodeproj/project.pbxproj");
    const defs = [
      ...pbx.matchAll(
        /^\s*([A-F0-9]{24}) (?:\/\*.*?\*\/ )?= \{isa = PBX(?:FileReference|BuildFile);/gm,
      ),
    ].map((m) => m[1]);
    expect(new Set(defs).size).toBe(defs.length);
    for (const plugin of plugins) {
      expect(activity).toContain("registerPlugin(" + plugin + ".class)");
      expect(scene).toContain(plugin + "()");
      // Without the result type, Swift infers [CAPPluginMethod?] from the ObjC initializer.
      expect(read(ios + "NativeIO/" + plugin + ".swift")).toMatch(
        /pluginMethods:\s*\[CAPPluginMethod\]/,
      );
      const lines = pbx.split("\n").filter((l) => l.includes(plugin + ".swift"));
      expect(lines).toHaveLength(4);
      const ref = lines
        .find((l) => l.includes("isa = PBXFileReference"))
        ?.trim()
        .split(" ")[0];
      const build = lines
        .find((l) => l.includes("isa = PBXBuildFile"))
        ?.trim()
        .split(" ")[0];
      for (const id of [ref, build]) expect(id).toMatch(/^[A-F0-9]{24}$/);
      expect(lines.find((l) => l.includes("isa = PBXBuildFile"))).toContain("fileRef = " + ref);
      expect(pbx.split("/* NativeIO */ = {")[1]?.split(");")[0]).toContain(ref);
      expect(pbx.split("isa = PBXSourcesBuildPhase;")[1]?.split(");")[0]).toContain(build);
    }
  });
});

it("passes only JSON and bearer credentials, preserving HTTP errors and rejecting unsafe targets", async () => {
  const mobileApiRequest = vi.fn(async () => ({
    status: 401,
    body: '{"error":"device_required"}',
    contentType: "application/json",
  }));
  const send = createNativeMobileTransport({ mobileApiRequest });
  const root = "https://powlshaw.com/api/mobile/";
  const url = root + "salon/notes";
  const response = await send(url, {
    method: "POST",
    headers: { Authorization: "Bearer abc", Other: "ignored" },
    body: "{}",
  });
  expect(mobileApiRequest).toHaveBeenCalledWith({
    url,
    method: "POST",
    body: "{}",
    authorization: "Bearer abc",
  });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: "device_required" });
  for (const target of [
    root + "../admin",
    root + "%2e%2e/admin",
    root + "a\\b",
    url.replace(".com", ".com.evil"),
    url.replace("https", "http"),
    url.replace("powlshaw", "u@powlshaw"),
    url.replace("mobile", "other"),
  ]) {
    await expect(send(target, {})).rejects.toThrow();
  }
  await expect(send(url, { method: "DELETE" })).rejects.toThrow();
  await expect(send(url, { headers: { cookie: "ps_session=web" } })).rejects.toThrow();
  expect(mobileApiRequest).toHaveBeenCalledTimes(1);
  mobileApiRequest.mockResolvedValueOnce({ status: 302, body: "", contentType: "" });
  await expect(send(root + "circle/feed?cursor=1", {})).rejects.toThrow(/redirect/);
});

it("defaults to the device plugin for session exchange and authenticated requests on native", async () => {
  const mobileApiRequest = vi.fn(async () => ({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      tokenType: "Bearer",
      token: "secret",
      accountScope: "reader",
      expiresAt: "2099-01-01T00:00:00Z",
    }),
  }));
  const native = vi.fn(() => true);
  vi.resetModules();
  vi.doMock("../apps/mobile/node_modules/@capacitor/core", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    Capacitor: { isNativePlatform: native },
    registerPlugin: () => ({ mobileApiRequest }),
  }));
  try {
    const { createMobileClient } = await import("../apps/mobile/src/co-reading/client");
    const { exchangeSessionCode } = await import("../apps/mobile/src/community/bridge");
    const save = vi.fn();
    await exchangeSessionCode(
      { code: "one", expiresAt: new Date(20000).toISOString() },
      { save },
      undefined,
      0,
    );
    expect(save).toHaveBeenCalledWith("reader", "secret");
    expect(mobileApiRequest).toHaveBeenCalledWith({
      url: "https://powlshaw.com/api/mobile/session/exchange",
      method: "POST",
      body: '{"code":"one"}',
    });
    await createMobileClient("secret").feed(5);
    expect(mobileApiRequest).toHaveBeenCalledWith({
      url: "https://powlshaw.com/api/mobile/circle/feed?cursor=5",
      method: "GET",
      authorization: "Bearer secret",
    });
    const send = vi.fn(async () => new Response());
    await createMobileClient("secret", send).feed();
    expect(send).toHaveBeenCalledOnce();
    native.mockReturnValue(false);
    expect((await import("../apps/mobile/src/native/device-bridge")).defaultMobileTransport()).toBe(
      fetch,
    );
  } finally {
    vi.doUnmock("../apps/mobile/node_modules/@capacitor/core");
    vi.resetModules();
  }
});
