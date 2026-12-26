import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type Client } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import * as schema from "./schema/index";

const ENABLE_FOREIGN_KEYS = "PRAGMA foreign_keys = ON";

/** 01 §4 R3 — exact PRAGMA order for local SQLite connections. */
export const SQLITE_PRAGMAS = [
  "PRAGMA journal_mode = WAL",
  "PRAGMA synchronous = NORMAL",
  "PRAGMA busy_timeout = 5000",
  ENABLE_FOREIGN_KEYS,
  "PRAGMA temp_store = MEMORY",
] as const;

export type PowlshawDatabase = LibSQLDatabase<typeof schema>;

/** Re-exported so app code never needs a direct @libsql/client dependency. */
export type LibsqlClient = Client;
export { createClient as createLibsqlClient } from "@libsql/client";

export interface DatabaseHandle {
  client: Client;
  db: PowlshawDatabase;
  url: string;
}

export interface DatabaseConfig {
  url?: string;
  authToken?: string;
}

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export function localDatabaseUrl(root = REPO_ROOT): string {
  const dir = process.env["POWLSHAW_LOCAL_DATA_DIR"] ?? resolve(root, ".local-data");
  return `file:${resolve(dir, "local.db").replace(/\\/g, "/")}`;
}

export function resolveDatabaseConfig(env: NodeJS.ProcessEnv = process.env): DatabaseConfig {
  const url = env["TURSO_DATABASE_URL"] ?? env["POWLSHAW_DB_URL"] ?? localDatabaseUrl();
  const authToken = env["TURSO_AUTH_TOKEN"];
  return authToken ? { url, authToken } : { url };
}

export async function applyPragmas(client: Client): Promise<void> {
  // Turso rejects the local SQLite tuning PRAGMAs. Keep the FK enablement and check.
  const statements = client.protocol === "file" ? SQLITE_PRAGMAS : [ENABLE_FOREIGN_KEYS];
  for (const statement of statements) {
    // Parallel prerender workers can meet WAL recovery before busy_timeout is set.
    for (let attempt = 0; ; attempt++) {
      try {
        await client.execute(statement);
        break;
      } catch (error) {
        if (
          statement !== SQLITE_PRAGMAS[0] ||
          attempt >= 5 ||
          !(error instanceof Error && "code" in error && error.code === "SQLITE_BUSY")
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt));
      }
    }
  }
  // WAL is unavailable for :memory: databases; the remaining pragmas must still hold.
  const fk = await client.execute("PRAGMA foreign_keys");
  const value = Number(fk.rows[0]?.["foreign_keys"] ?? 0);
  if (value !== 1) {
    throw new Error("PRAGMA foreign_keys could not be enabled");
  }
}

export async function createDatabase(
  config: DatabaseConfig = resolveDatabaseConfig(),
): Promise<DatabaseHandle> {
  const url = config.url ?? localDatabaseUrl();
  if (url.startsWith("file:")) {
    const filePath = url.slice("file:".length);
    if (filePath !== ":memory:") {
      mkdirSync(dirname(filePath), { recursive: true });
    }
  }
  const client = config.authToken
    ? createClient({ url, authToken: config.authToken })
    : createClient({ url });
  await applyPragmas(client);
  const db = drizzle(client, { schema });
  return { client, db, url };
}

export async function createMemoryDatabase(): Promise<DatabaseHandle> {
  const client = createClient({ url: ":memory:" });
  await applyPragmas(client);
  const db = drizzle(client, { schema });
  return { client, db, url: ":memory:" };
}

let shared: Promise<DatabaseHandle> | undefined;

/** Process-wide lazily opened handle used by Route Handlers and Server Actions. */
export function getDatabase(): Promise<DatabaseHandle> {
  if (!shared) {
    const pending = createDatabase().catch((error) => {
      if (shared === pending) {
        shared = undefined;
      }
      throw error;
    });
    shared = pending;
  }
  return shared;
}

export async function closeDatabase(handle: DatabaseHandle): Promise<void> {
  handle.client.close();
  if (shared && (await shared) === handle) {
    shared = undefined;
  }
}
