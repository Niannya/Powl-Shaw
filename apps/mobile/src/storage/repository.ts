import {
  PowlShawSqlite,
  type Partition,
  type SqlitePlugin,
  type SqlValue,
  type DatabaseHandle,
} from "../native/sqlite";
import {
  columns,
  keys,
  schemaStatements,
  type Table,
  type Rows,
  type Input,
  type ScopeKey,
} from "./schema";
import { recoverInstallations } from "./install-recovery";
import { resumePendingPurgeJobs, type PurgeHooks } from "./purge";

export type SqlExecutor = Pick<
  SqlitePlugin,
  "openPartition" | "closePartition" | "execute" | "query" | "checkpointTruncate"
>;

interface SyncDatabase {
  prepare(sql: string): {
    run(...values: SqlValue[]): unknown;
    all(...values: SqlValue[]): Record<string, unknown>[];
  };
  close(): void;
}
type Location = {
  partition: "account" | "personal";
  scope?: string;
  bookId?: string;
  path: string;
};
// Inject node:sqlite or a synchronous browser SQLite binding without bundling Node in the app.
export function createSyncExecutor(open: (location: Location) => SyncDatabase): SqlExecutor {
  const handles = new Map<string, SyncDatabase>();
  function connection(handle: string) {
    const db = handles.get(handle);
    if (!db) throw Error("Closed database");
    return db;
  }
  return {
    async openPartition(options) {
      const dir = options.partition === "personal" ? "personal" : "accounts/" + options.scope;
      const path =
        dir +
        "/" +
        (options.bookId
          ? "indexes/" + options.bookId + ".fts.sqlite"
          : options.partition === "personal"
            ? "library.sqlite"
            : "account.sqlite");
      if (handles.has(path)) throw Error("Duplicate database handle");
      handles.set(path, open({ ...options, path }));
      return { handle: path };
    },
    async execute({ handle, sql, params = [] }) {
      connection(handle)
        .prepare(sql)
        .run(...params);
    },
    async query({ handle, sql, params = [] }) {
      return {
        rows: connection(handle)
          .prepare(sql)
          .all(...params) as Record<string, SqlValue>[],
      };
    },
    async closePartition({ handle }) {
      connection(handle).close();
      handles.delete(handle);
    },
    async checkpointTruncate({ handle }) {
      const row = connection(handle).prepare("PRAGMA wal_checkpoint(TRUNCATE)").all()[0];
      if (!row) throw Error("Missing checkpoint result");
      return {
        busy: Number(row.busy),
        log: Number(row.log),
        checkpointed: Number(row.checkpointed),
      };
    },
  };
}

export class Connection {
  constructor(
    readonly adapter: SqlExecutor,
    readonly handle: DatabaseHandle,
  ) {}
  exec(sql: string, ...params: SqlValue[]) {
    return this.adapter.execute({ ...this.handle, sql, params });
  }
  async query<T = Record<string, SqlValue>>(sql: string, ...params: SqlValue[]): Promise<T[]> {
    return (await this.adapter.query({ ...this.handle, sql, params })).rows as T[];
  }
  close() {
    return this.adapter.closePartition(this.handle);
  }
  async truncate() {
    if ((await this.adapter.checkpointTruncate(this.handle)).busy !== 0)
      throw Error("WAL checkpoint busy");
  }
  async transaction<T>(fn: () => Promise<T>) {
    await this.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn();
      await this.exec("COMMIT");
      return result;
    } catch (e) {
      await this.exec("ROLLBACK");
      throw e;
    }
  }
}

async function connect(adapter: SqlExecutor, options: Partition & { bookId?: string }) {
  const db = new Connection(adapter, await adapter.openPartition(options));
  try {
    await db.exec("PRAGMA foreign_keys = ON");
    await db.exec("PRAGMA secure_delete = ON");
    await db.exec("PRAGMA journal_mode = WAL");
    const [config] = await db.query(
      "SELECT foreign_keys,secure_delete,journal_mode FROM pragma_foreign_keys,pragma_secure_delete,pragma_journal_mode",
    );
    if (config?.foreign_keys !== 1 || config.secure_delete !== 1 || config.journal_mode !== "wal")
      throw Error("Unsafe SQLite configuration");
    if (options.bookId) {
      await db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(body)");
      await db.exec("INSERT INTO fts(fts, rank) VALUES('secure-delete', 1)");
    }
    return db;
  } catch (e) {
    await db.close();
    throw e;
  }
}

function identifier(value: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw Error("Invalid partition identifier");
  return value;
}

// One queue per physical connection. Never interleave application reads with a transaction.
export class PartitionContext {
  private indexes = new Map<string, Connection>();
  private tail = Promise.resolve();
  blocked = false;
  deferredInstallCleanup = false;
  pendingPurges = 0;
  closed = false;
  constructor(
    readonly db: Connection,
    readonly location: Partition,
    readonly scope: ScopeKey,
    readonly hooks?: PurgeHooks,
  ) {}
  run<T>(fn: (ctx: PartitionContext) => Promise<T>, maintenance = false) {
    const operation = this.tail.then(async () => {
      if (this.closed) throw Error("Partition closed");
      if (!maintenance && (this.blocked || this.pendingPurges > 0 || this.deferredInstallCleanup))
        throw Error("Purge pending");
      const value = await fn(this);
      if (!maintenance && (this.blocked || this.pendingPurges > 0 || this.deferredInstallCleanup))
        throw Error("Purge pending");
      return value;
    });
    this.tail = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }
  async index(bookId: string) {
    let index = this.indexes.get(bookId);
    if (!index) {
      // A full-library checkpoint must not keep every native file descriptor open.
      const oldest = this.indexes.keys().next().value;
      if (oldest && this.indexes.size >= 4) await this.closeIndex(oldest);
      index = await connect(this.db.adapter, { ...this.location, bookId: identifier(bookId) });
      this.indexes.set(bookId, index);
    }
    return index;
  }
  async closeIndex(id: string) {
    await this.indexes.get(id)?.close();
    this.indexes.delete(id);
  }
  async close() {
    for (const id of this.indexes.keys()) await this.closeIndex(id);
    await this.db.close();
    this.closed = true;
  }
  async put<K extends Table>(table: K, row: Input<K>, insertOnly = false) {
    if (!Object.hasOwn(columns, table)) throw Error("Unknown table");
    const data = { ...row } as Record<string, SqlValue>;
    if ("scope_key" in columns[table]) {
      if (data.scope_key !== undefined && data.scope_key !== this.scope) throw Error("Wrong scope");
      data.scope_key = this.scope;
    }
    if (this.scope !== "device" && table.startsWith("byos_"))
      throw Error("Personal partition required");
    const fields = Object.keys(data);
    if (fields.some((name) => !Object.hasOwn(columns[table], name))) throw Error("Unknown column");
    const pk: string[] = keys[table];
    const updates = fields
      .filter((name) => !pk.includes(name))
      .map((name) => name + "=excluded." + name);
    const conflict = insertOnly
      ? ""
      : ` ON CONFLICT(${pk.join(",")}) DO ${updates.length ? "UPDATE SET " + updates.join(",") : "NOTHING"}`;
    await this.db.exec(
      `INSERT INTO ${table} (${fields.join(",")}) VALUES (${fields.map(() => "?").join(",")})${conflict}`,
      ...Object.values(data),
    );
  }
}

const contexts = new WeakMap<StoragePartition, PartitionContext>();
export function context(store: StoragePartition) {
  const ctx = contexts.get(store);
  if (!ctx) throw Error("Invalid partition");
  return ctx;
}

export class StoragePartition {
  constructor(ctx: PartitionContext) {
    contexts.set(this, ctx);
  }
  get scope() {
    return context(this).scope;
  }
  list<K extends Table>(table: K, where: Partial<Rows[K]> = {}) {
    return context(this).run(({ db }) => {
      if (!Object.hasOwn(columns, table)) throw Error("Unknown table");
      const names = Object.keys(where);
      if (names.some((n) => !Object.hasOwn(columns[table], n))) throw Error("Unknown column");
      const filter = names.length ? " WHERE " + names.map((n) => n + " IS ?").join(" AND ") : "";
      return db.query<Rows[K]>(
        `SELECT * FROM ${table}${filter}`,
        ...(Object.values(where) as SqlValue[]),
      );
    });
  }
  put<K extends Table>(table: K, row: Input<K>) {
    return context(this).run((ctx) => {
      if (
        table === "jobs" &&
        (("kind" in row && String(row.kind).startsWith("purge_")) ||
          ("id" in row && String(row.id).startsWith("purge_")))
      )
        throw Error("Use purge API");
      return ctx.put(table, row);
    });
  }
  writeChapter(asset: Input<"assets">, item: Input<"spine_items">, body: string) {
    return context(this).run(async (ctx) => {
      if (
        asset.book_id !== item.book_id ||
        asset.id !== item.asset_id ||
        asset.canonical_work_slug !== item.canonical_work_slug ||
        asset.canonical_chapter_slug !== item.canonical_chapter_slug
      )
        throw Error("Chapter asset mismatch");
      await ctx.db.transaction(async () => {
        const [old] = await ctx.db.query<Rows["spine_items"]>(
          "SELECT * FROM spine_items WHERE id=?",
          item.id,
        );
        if (old && (old.book_id !== item.book_id || old.fts_rowid !== item.fts_rowid))
          throw Error("Unstable FTS row");
        await ctx.put("assets", asset);
        await ctx.put("spine_items", item);
      });
      const index = await ctx.index(item.book_id);
      await index.exec("INSERT OR REPLACE INTO fts(rowid,body) VALUES (?,?)", item.fts_rowid, body);
    });
  }
  search(bookId: string, query: string) {
    return context(this).run(async (ctx) => {
      if (!(await ctx.db.query("SELECT 1 FROM local_books WHERE id=?", bookId)).length) return [];
      const index = await ctx.index(bookId);
      const rows = await index.query<{ rowid: number }>(
        "SELECT rowid FROM fts WHERE fts MATCH ? ORDER BY rowid",
        query,
      );
      return rows.map((r) => r.rowid);
    });
  }
  upsertMark(mark: Input<"marks">) {
    return context(this).run(async (ctx) => {
      const slug = mark.canonical_work_slug ?? null;
      const [old] = await ctx.db.query<Rows["marks"]>(
        "SELECT * FROM marks WHERE scope_key=? AND canonical_work_slug IS ? AND id=?",
        ctx.scope,
        slug,
        mark.id,
      );
      if (old && !slug && old.book_id !== (mark.book_id ?? null))
        throw Error("Volume mark mismatch");
      await ctx.put("marks", old ? { ...mark, book_id: old.book_id } : mark, !old);
    });
  }
  marksFor(bookId: string, workSlug?: string) {
    return this.list(
      "marks",
      workSlug
        ? { scope_key: this.scope, canonical_work_slug: workSlug }
        : { book_id: bookId, canonical_work_slug: null },
    );
  }
  async hideSharedBubbles(bookId: string) {
    const [pref] = await this.list("preferences", {
      target_kind: "book",
      target_id: bookId,
      key: "hide_shared_bubbles",
    });
    return pref?.value_json === "true";
  }
  setHideSharedBubbles(bookId: string, hidden: boolean) {
    return context(this).run((ctx) =>
      ctx.db.exec(
        `INSERT INTO preferences(scope_key,target_kind,target_id,key,value_json)
VALUES (?,'book',?,'hide_shared_bubbles',?) ON CONFLICT(scope_key,target_kind,target_id,key)
DO UPDATE SET value_json=excluded.value_json,revision=preferences.revision+1`,
        ctx.scope,
        bookId,
        JSON.stringify(hidden),
      ),
    );
  }
}

export async function openDualPartitionStore(
  adapter: SqlExecutor = PowlShawSqlite,
  hooks?: PurgeHooks,
  removeInstallationFile?: (scope: ScopeKey, path: string) => Promise<void>,
) {
  const stores = new Map<ScopeKey, Promise<StoragePartition>>();
  let closed = false;
  async function init(location: Partition, scope: ScopeKey) {
    const db = await connect(adapter, location);
    const ctx = new PartitionContext(db, location, scope, hooks);
    try {
      await db.transaction(async () => {
        for (const sql of schemaStatements(scope)) await db.exec(sql);
      });
      const store = new StoragePartition(ctx);
      await recoverInstallations(
        ctx,
        removeInstallationFile ? (path) => removeInstallationFile(scope, path) : undefined,
      );
      await resumePendingPurgeJobs(store);
      return store;
    } catch (error) {
      await ctx.close();
      throw error;
    }
  }
  async function get(location: Partition) {
    if (closed) throw Error("Store closed");
    const scope: ScopeKey =
      location.partition === "personal" ? "device" : `acct:${identifier(location.scope)}`;
    let ready = stores.get(scope);
    if (!ready) {
      ready = init(location, scope).catch((e) => {
        stores.delete(scope);
        throw e;
      });
      stores.set(scope, ready);
    }
    return ready;
  }
  return {
    personal: await get({ partition: "personal" }),
    account: (scope: string) => get({ partition: "account", scope }),
    async close() {
      closed = true;
      for (const pending of stores.values()) {
        const ctx = context(await pending);
        await ctx.run((c) => c.close(), true);
      }
      stores.clear();
    },
  };
}
export type DualPartitionStore = Awaited<ReturnType<typeof openDualPartitionStore>>;
