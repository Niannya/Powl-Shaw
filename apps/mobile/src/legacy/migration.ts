import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { PowlShawSqlite, type SqlitePlugin, type SqlValue } from "../native/sqlite";

export const MIGRATION_CHUNK_BYTES = 128 * 1024;
export const LEGACY_LOCAL = "legacy-export.html";
export const LEGACY_REMOTE = "https://powlshaw.com/mobile-migrate";
export const FONT_LIMITS = { local: 30 * 1024 * 1024, remote: 150 * 1024 * 1024 };
const SESSION = new URL("/api/mobile/session/", LEGACY_REMOTE).href;
const PRESETS = { compact: 16, standard: 18, loose: 20 };
type Preset = keyof typeof PRESETS;
type Source = "native" | "local" | "remote";
type Kind = "json" | "font" | "preference";

/** Preserve exact sizes (including 15.5px) even between V2 presets. */
export function recoverFontSize(px?: number, presetKey?: string) {
  const explicit =
    presetKey && Object.hasOwn(PRESETS, presetKey) ? (presetKey as Preset) : undefined;
  const fontSizePx = px && Number.isFinite(px) && px > 0 ? px : PRESETS[explicit ?? "standard"];
  return {
    fontSizePx,
    presetKey: explicit ?? (fontSizePx < 17 ? "compact" : fontSizePx > 19 ? "loose" : "standard"),
  };
}

export interface MigrationChunk {
  key: string;
  kind: Kind;
  offset: number;
  total: number;
  bytes: Uint8Array;
}
export interface Cursor {
  key: string;
  kind: Kind;
  total: number;
  offset: number;
  fontBytes: number;
}
export type Checkpoint = Cursor | "done" | undefined;
export interface MigrationSink {
  /** Per-account durable checkpoint. Never put credentials into migration data. */
  checkpoint(source: Source): Promise<Checkpoint>;
  /** In one transaction upsert by (source, key, offset) and advance the checkpoint.
   * Publish a record only once its last byte has arrived. */
  commit(source: Source, next: Cursor | "done", chunk?: MigrationChunk): Promise<void>;
}
export interface MigrationTransaction {
  execute(sql: string, params?: readonly SqlValue[]): Promise<void>;
  query(sql: string, params?: readonly SqlValue[]): Promise<Record<string, SqlValue>[]>;
}

type WriteLegacyChunk = (
  tx: MigrationTransaction,
  source: Source,
  chunk: MigrationChunk,
) => Promise<void>;

/** Use a dedicated V2 account connection with the §4.1 jobs table initialized.
 * The storage layer maps records to V2 tables through tx. File writes must be
 * idempotent at chunk.offset so a crash before COMMIT can safely replay them. */
export function sqliteMigrationSink(
  db: Pick<SqlitePlugin, "execute" | "query">,
  handle: string,
  scope: string,
  write: WriteLegacyChunk,
): MigrationSink {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(scope)) throw new Error("Invalid migration scope");
  const scopeKey = "acct:" + scope;
  const tx: MigrationTransaction = {
    execute: (sql, params = []) => db.execute({ handle, sql, params }),
    query: async (sql, params = []) => (await db.query({ handle, sql, params })).rows,
  };
  const id = (source: Source) => "v0.2.12:" + scopeKey + ":" + source;
  const expected = new Map<Source, string | undefined>();
  async function stored(source: Source) {
    const [job] = await tx.query(
      "SELECT checkpoint_json FROM jobs WHERE id = ? AND scope_key = ? AND kind = 'migrate'",
      [id(source), scopeKey],
    );
    if (!job) return undefined;
    if (typeof job.checkpoint_json !== "string") throw new Error("Invalid migration job");
    return job.checkpoint_json;
  }
  return {
    async checkpoint(source) {
      const json = await stored(source);
      const saved: Checkpoint = json === undefined ? undefined : JSON.parse(json);
      if (
        saved !== undefined &&
        saved !== "done" &&
        (!saved ||
          typeof saved.key !== "string" ||
          !saved.key ||
          !["font", "json", "preference"].includes(saved.kind) ||
          !Number.isSafeInteger(saved.total) ||
          !Number.isSafeInteger(saved.offset) ||
          saved.offset < 0 ||
          saved.offset > saved.total ||
          !Number.isSafeInteger(saved.fontBytes) ||
          saved.fontBytes < 0 ||
          saved.fontBytes > (source === "native" ? 0 : FONT_LIMITS[source]))
      )
        throw new Error("Invalid migration checkpoint");
      expected.set(source, json);
      return saved;
    },
    async commit(source, next, chunk) {
      const json = JSON.stringify(next);
      await tx.execute("BEGIN IMMEDIATE");
      try {
        // Reject stale writers after a second scene/process resumed the same job.
        if (!expected.has(source) || expected.get(source) !== (await stored(source)))
          throw new Error("Migration checkpoint changed");
        if (chunk) await write(tx, source, chunk);
        await tx.execute(
          "INSERT INTO jobs (id, scope_key, kind, root_ref, generation, phase, checkpoint_json) " +
            "VALUES (?, ?, 'migrate', ?, 1, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET phase=excluded.phase, checkpoint_json=excluded.checkpoint_json",
          [id(source), scopeKey, source, next === "done" ? "done" : "copying", json],
        );
        await tx.execute("COMMIT");
        expected.set(source, json);
      } catch (error) {
        await tx.execute("ROLLBACK");
        throw error;
      }
    },
  };
}

type RecordSource = (cursor?: Cursor) => AsyncIterable<MigrationChunk>;
interface LegacyRecord {
  key: string;
  kind: Kind;
  total: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export async function* chunkRecords(records: AsyncIterable<LegacyRecord>, cursor?: Cursor) {
  if (
    cursor &&
    (!Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > cursor.total)
  )
    throw new Error("Invalid legacy cursor");
  let resume = cursor;
  for await (const record of records) {
    if (!Number.isSafeInteger(record.total) || record.total < 0)
      throw new Error("Invalid legacy length");
    let offset = 0;
    if (resume) {
      if (record.key !== resume.key) continue;
      if (record.total !== resume.total || record.kind !== resume.kind)
        throw new Error("Legacy record changed");
      offset = resume.offset;
      resume = undefined;
      if (offset === record.total) continue;
    }
    do {
      const length = Math.min(MIGRATION_CHUNK_BYTES, record.total - offset);
      const bytes = await record.read(offset, length);
      if (bytes.length !== length) throw new Error("Incomplete legacy read");
      yield { key: record.key, kind: record.kind, offset, total: record.total, bytes };
      offset += length;
    } while (offset < record.total);
  }
  if (resume) throw new Error("Legacy cursor missing");
}

type LegacyFilesystem = Pick<typeof Filesystem, "readdir" | "readFile">;
async function* nativeFiles(
  fs: LegacyFilesystem,
  path = "offline-library",
): AsyncGenerator<LegacyRecord> {
  let listing;
  try {
    listing = await fs.readdir({ path, directory: Directory.Data });
  } catch (error) {
    if (path === "offline-library" && (error as { code?: string }).code === "OS-PLUG-FILE-0008")
      return;
    throw error;
  }
  for (const entry of listing.files.sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    if (!/^[\w.-]+$/.test(entry.name) || entry.name === "." || entry.name === "..")
      throw new Error("Unsafe legacy name");
    const key = path + "/" + entry.name;
    if (entry.type === "directory") {
      if (key === "offline-library/items") yield* nativeFiles(fs, key);
      continue;
    }
    // session.json only describes V1 account scope. It must never authenticate V2.
    if (!key.endsWith(".json")) continue;
    yield {
      key,
      kind: "json",
      total: entry.size,
      async read(offset, length) {
        if (!length) return new Uint8Array();
        const { data } = await fs.readFile({
          path: key,
          directory: Directory.Data,
          offset,
          length,
        });
        if (typeof data !== "string") throw new Error("Unexpected file type");
        return Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
      },
    };
  }
}
export function exportNativeLibrary(cursor?: Cursor, fs: LegacyFilesystem = Filesystem) {
  return chunkRecords(nativeFiles(fs), cursor);
}

function openExisting(name: string) {
  return new Promise<IDBDatabase | undefined>((resolve, reject) => {
    const request = indexedDB.open(name);
    let absent = false;
    request.onupgradeneeded = () => {
      // Never create, upgrade or clear a legacy database on a fresh install.
      absent = true;
      request.transaction?.abort();
    };
    request.onerror = () => (absent ? resolve(undefined) : reject(request.error));
    request.onsuccess = () => resolve(request.result);
  });
}

async function* rows(db: IDBDatabase, store: string) {
  let after: IDBValidKey | undefined;
  // The native receiver may take arbitrarily long to acknowledge a chunk.
  // Reopen the read transaction at the next key after each acknowledgement.
  for (;;) {
    const row: IDBCursorWithValue | null = await new Promise<IDBCursorWithValue | null>(
      (resolve, reject) => {
        const tx = db.transaction(store, "readonly");
        const query = tx
          .objectStore(store)
          .openCursor(after === undefined ? undefined : IDBKeyRange.lowerBound(after, true));
        query.onsuccess = () => resolve(query.result);
        query.onerror = () => reject(query.error);
        tx.onabort = () => reject(tx.error);
      },
    );
    if (!row) break;
    after = row.primaryKey;
    yield { key: JSON.stringify([db.name, store, after]), value: row.value };
  }
}

function jsonRecord(key: string, value: unknown, kind: Kind = "json"): LegacyRecord {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return {
    key,
    kind,
    total: bytes.length,
    async read(offset, length) {
      return bytes.slice(offset, offset + length);
    },
  };
}

async function* webRecords(source: "local" | "remote"): AsyncGenerator<LegacyRecord> {
  let fontBytes = 0;
  const databases =
    source === "local"
      ? ([["powlshaw-offline-fonts", ["custom"]]] as const)
      : ([
          ["powlshaw-offline-reading-v1", ["entries"]],
          ["powlshaw-reader-fonts", ["meta", "blobs", "fonts"]],
          ["powlshaw-studio-drafts", ["drafts"]],
          ["powlshaw-review-drafts-v1", ["drafts"]],
        ] as const);
  for (const [name, stores] of databases) {
    const db = await openExisting(name);
    if (!db) continue;
    try {
      if (name === "powlshaw-reader-fonts" && db.version > 2)
        throw new Error("Unknown font schema");
      for (const store of stores) {
        if (!db.objectStoreNames.contains(store)) continue;
        for await (const { key, value } of rows(db, store)) {
          if (store === "custom" || store === "blobs" || store === "fonts") {
            const { data, ...meta } = value;
            if (!(data instanceof ArrayBuffer || data instanceof Blob))
              throw new Error("Invalid legacy font");
            const total = data instanceof Blob ? data.size : data.byteLength;
            fontBytes += total;
            if (fontBytes > FONT_LIMITS[source]) throw new Error("Legacy font limit exceeded");
            yield jsonRecord(key, meta);
            yield {
              key: key + "/data",
              kind: "font",
              total,
              async read(offset, length) {
                const slice = data.slice(offset, offset + length);
                return new Uint8Array(slice instanceof Blob ? await slice.arrayBuffer() : slice);
              },
            };
          } else yield jsonRecord(key, value);
        }
      }
    } finally {
      db.close();
    }
  }
  const allowed =
    source === "local"
      ? /^(ps-mobile-offline-|ps-reading-|ps-offline-custom-font-active|ps-appearance-updated-at|ps-paper$)/
      : /^(ps:studio:draft:|ps:reading:(essay-draft:|pending-progress|resume:|time:)|ps:reader:|ps-reading-|ps-book-font-step$)/;
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
    .filter((key): key is string => !!key && allowed.test(key))
    .sort();
  for (const key of keys) {
    const value = localStorage.getItem(key);
    if (value === null) throw new Error("Legacy preference changed");
    if (key === "ps-mobile-offline-font" || key === "ps-book-font-step") {
      // Decode the frozen V1 web scale at the source. Never write its index to V2.
      const px =
        key === "ps-mobile-offline-font" ? Number(value) : [14, 15.5, 17, 19, 21][Number(value)];
      yield jsonRecord(
        "fontSize",
        recoverFontSize(px, localStorage.getItem("ps-reading-preset") ?? undefined),
        "preference",
      );
    } else yield jsonRecord(key, value, "preference");
  }
}

/** Called in each legacy origin, with its own IndexedDB and storage namespace. */
export function exportLegacyPage(
  page: typeof LEGACY_LOCAL | typeof LEGACY_REMOTE,
  cursor?: Cursor,
) {
  if (page !== LEGACY_LOCAL && page !== LEGACY_REMOTE) throw new Error("Invalid migration page");
  if (
    page === LEGACY_REMOTE
      ? location.origin !== new URL(LEGACY_REMOTE).origin
      : !["https://localhost", "capacitor://localhost"].includes(
          location.protocol + "//" + location.host,
        )
  )
    throw new Error("Invalid legacy origin");
  return chunkRecords(webRecords(page === LEGACY_LOCAL ? "local" : "remote"), cursor);
}

export interface MigrationPorts {
  sink: MigrationSink;
  native?: RecordSource;
  sources?: readonly Source[];
  /** Run exportLegacyPage inside this exact origin and transfer each chunk with backpressure. */
  exportPage?(
    page: typeof LEGACY_LOCAL | typeof LEGACY_REMOTE,
    cursor?: Cursor,
  ): AsyncIterable<MigrationChunk> | undefined;
  /** Requests must run with the remote WebView's cookie jar, never in the reader. */
  remotePost?: typeof fetch;
  exchangePost?: typeof fetch;
  /** Keychain or Keystore. Return only after durable replacement. */
  saveBearer(token: string): Promise<void>;
  hasBearer(): Promise<boolean>;
}

export async function exchangeSession(
  ports: Pick<MigrationPorts, "remotePost" | "exchangePost" | "saveBearer">,
) {
  const controller = new AbortController();
  const deadline = Date.now() + 30_000;
  const timer = setTimeout(() => controller.abort(), 30_000);
  const checkTime = () => {
    if (controller.signal.aborted || Date.now() >= deadline)
      throw new Error("Session challenge expired");
  };
  try {
    const options = {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
    } as const;
    if (!ports.remotePost) throw Error("Legacy session unavailable");
    const challenge = await ports.remotePost(SESSION + "code", {
      ...options,
      credentials: "include",
      body: "{}",
    });
    if (!challenge.ok) throw new Error("Session challenge failed (" + challenge.status + ")");
    const { code } = await challenge.json();
    checkTime();
    if (typeof code !== "string" || !code) throw new Error("Invalid challenge");
    // No retries of a consumed code, including on a lost exchange response.
    const response = await (ports.exchangePost ?? fetch)(SESSION + "exchange", {
      ...options,
      credentials: "omit",
      body: JSON.stringify({ code }),
    });
    if (!response.ok) throw new Error("Session exchange failed");
    const { token, tokenType } = await response.json();
    checkTime();
    if (
      typeof token !== "string" ||
      !token ||
      /\s/.test(token) ||
      (tokenType && tokenType !== "Bearer")
    )
      throw new Error("Invalid device session");
    await ports.saveBearer(token);
  } finally {
    clearTimeout(timer);
  }
}

function unavailable(error: unknown) {
  return (
    (error instanceof Response && [404, 410, 502, 503, 504].includes(error.status)) ||
    (error instanceof Error &&
      (error.name === "NetworkError" ||
        error.name === "AbortError" ||
        /offline|unavailable|failed to fetch|fetch failed|network|load failed|not found|\b(404|410|502|503|504)\b/i.test(
          error.message,
        )))
  );
}

export async function migrateLegacy(ports: MigrationPorts) {
  const sources = ports.sources ?? ["native", "local", "remote"];
  for (const source of ["native", "local", "remote"] as const) {
    if (!sources.includes(source)) continue;
    let last = await ports.sink.checkpoint(source);
    if (last === "done") continue;
    const cursor = last;
    let skipped = false;
    // Catch transport failures only at the source, never around validation or SQLite writes.
    async function* readSource() {
      if (source === "native") {
        yield* (ports.native ?? exportNativeLibrary)(cursor);
        return;
      }
      try {
        const stream = ports.exportPage?.(
          source === "local" ? LEGACY_LOCAL : LEGACY_REMOTE,
          cursor,
        );
        if (stream) yield* stream;
        else skipped = true;
      } catch (error) {
        if (source !== "remote" || !unavailable(error)) throw error;
        skipped = true;
      }
    }
    for await (const chunk of readSource()) {
      const { key, kind, offset, total, bytes } = chunk;
      const continuing = last && last.offset < last.total;
      if (
        typeof key !== "string" ||
        !key ||
        (kind !== "font" && kind !== "json" && kind !== "preference") ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(total) ||
        total < 0 ||
        !(bytes instanceof Uint8Array) ||
        bytes.byteLength > MIGRATION_CHUNK_BYTES ||
        (total > 0 && !bytes.length) ||
        offset + bytes.length > total ||
        (continuing
          ? last?.key !== key ||
            last.total !== total ||
            last.kind !== kind ||
            offset !== last.offset
          : offset !== 0 || last?.key === key)
      )
        throw new Error("Invalid migration chunk");
      const previousBytes: number = last?.fontBytes ?? 0;
      if (
        kind === "font" &&
        (source === "native" || previousBytes + total - offset > FONT_LIMITS[source])
      )
        throw new Error("Legacy font limit exceeded");
      last = {
        key,
        kind,
        total,
        offset: offset + bytes.length,
        fontBytes: previousBytes + (kind === "font" ? bytes.length : 0),
      };
      await ports.sink.commit(source, last, chunk);
    }
    if (skipped) {
      if (source === "remote") return;
      continue;
    }
    if (last && last.offset !== last.total) throw new Error("Incomplete migration record");
    await ports.sink.commit(source, "done");
  }
  if (sources.includes("remote") && ports.remotePost && !(await ports.hasBearer())) {
    let saving = false;
    try {
      await exchangeSession({
        ...ports,
        saveBearer(token) {
          saving = true;
          return ports.saveBearer(token);
        },
      });
    } catch (error) {
      if (saving || !unavailable(error)) throw error;
    }
  }
}
export const deviceTokenKey = (scope: string) => "device_token_" + scope;

/** Device entry point. The authenticated legacy page and record mapping are
 * supplied by the shell. Neither the page nor the migration job sees the token. */
export async function migrateOnDevice(
  scope: string,
  write: WriteLegacyChunk,
  pages: Pick<MigrationPorts, "sources" | "exportPage" | "remotePost" | "exchangePost"> = {},
) {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable("SecureStorage"))
    throw new Error("Native credential storage required");
  const { SecureStorage, KeychainAccess } = await import("@aparajita/capacitor-secure-storage");
  const key = deviceTokenKey(scope);
  const connection = await PowlShawSqlite.openPartition({ partition: "account", scope });
  try {
    await migrateLegacy({
      ...pages,
      sink: sqliteMigrationSink(PowlShawSqlite, connection.handle, scope, write),
      async hasBearer() {
        const token = await SecureStorage.get(key, false, false);
        return typeof token === "string" && !!token;
      },
      async saveBearer(token) {
        await SecureStorage.set(
          key,
          token,
          false,
          false,
          KeychainAccess.whenUnlockedThisDeviceOnly,
        );
      },
    });
  } finally {
    await PowlShawSqlite.closePartition(connection);
  }
}
