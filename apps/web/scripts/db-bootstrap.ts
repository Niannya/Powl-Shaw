#!/usr/bin/env node
/**
 * db-bootstrap — launch gate and first-run provisioning for a real libSQL/Turso database.
 *
 * Usage (repository root):
 *   node --import ./scripts/ts-run.mjs apps/web/scripts/db-bootstrap.ts [--json]
 *   node --import ./scripts/ts-run.mjs apps/web/scripts/db-bootstrap.ts --apply
 *
 * Connection resolution matches the runtime: TURSO_DATABASE_URL, then
 * POWLSHAW_DB_URL, then the local `.local-data/local.db`. `--url` overrides the
 * target and deliberately ignores TURSO_AUTH_TOKEN (use the env variables for a
 * remote database so the token cannot be sent to an unrelated host).
 *
 * Default mode is a read-only gate: it reports pending migrations, whether an
 * active admin exists, and any `seed-local` demo row. It exits non-zero while a
 * blocker remains.
 *
 * `--apply` migrates the database and, only when no active admin exists, creates
 * the first one from POWLSHAW_ADMIN_USERNAME / POWLSHAW_ADMIN_PASSWORD. Existing
 * rows are never overwritten. Writing to a non-`file:` database also requires
 * POWLSHAW_BOOTSTRAP_CONFIRM=1.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDatabase,
  createLibsqlClient,
  resolveDatabaseConfig,
  type LibsqlClient,
} from "../../../packages/db/src/client.ts";
import {
  DEFAULT_MIGRATIONS_DIR,
  MIGRATIONS_LEDGER,
  migrate,
} from "../../../packages/db/src/migrate.ts";
import {
  hashPassword,
  isAcceptablePassword,
  PASSWORD_MAX_LENGTH,
} from "../src/server/auth/password.ts";
import { DEMO_ROW_IDS, isLocalDatabaseUrl } from "./seed-local.ts";

/** A production admin may not reuse the local fixture's short demo password. */
export const ADMIN_PASSWORD_MIN_LENGTH = 12;
const ADMIN_USERNAME_MIN_LENGTH = 2;
const ADMIN_USERNAME_MAX_LENGTH = 64;
const ACTIVE_ADMIN_SQL = "role = 'admin' AND status = 'active' AND is_active = 1";

export type BootstrapBlocker =
  "schema_missing" | "pending_migrations" | "no_active_admin" | "demo_rows";

export interface BootstrapReport {
  readonly schemaReady: boolean;
  readonly pendingMigrations: readonly string[];
  readonly activeAdmins: number;
  readonly demoRows: number;
  readonly demoRowsByTable: Readonly<Record<string, number>>;
  readonly blockers: readonly BootstrapBlocker[];
  readonly ok: boolean;
}

export interface BootstrapTarget {
  readonly url: string;
  readonly authToken?: string;
}

export interface AppliedBootstrap {
  readonly applied: readonly string[];
  readonly adminCreated: boolean;
  readonly adminUsername: string | null;
}

function migrationFiles(migrationsDir: string): string[] {
  return readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

async function hasTable(client: LibsqlClient, name: string): Promise<boolean> {
  const result = await client.execute({
    sql: "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
    args: [name],
  });
  return result.rows.length > 0;
}

async function pendingMigrations(client: LibsqlClient, migrationsDir: string): Promise<string[]> {
  if (!(await hasTable(client, MIGRATIONS_LEDGER))) return migrationFiles(migrationsDir);
  const result = await client.execute(`SELECT filename FROM ${MIGRATIONS_LEDGER}`);
  const applied = new Set(result.rows.map((row) => String(row["filename"])));
  return migrationFiles(migrationsDir).filter((name) => !applied.has(name));
}

export async function countActiveAdmins(client: LibsqlClient): Promise<number> {
  const result = await client.execute({
    sql: `SELECT COUNT(*) AS count FROM users WHERE ${ACTIVE_ADMIN_SQL}`,
    args: [],
  });
  return Number(result.rows[0]?.["count"] ?? 0);
}

/**
 * Counts rows whose id belongs to the `seed-local` fixture. Table names come
 * from sqlite_master (trusted catalog metadata), never from user input.
 */
export async function countDemoRows(client: LibsqlClient): Promise<Record<string, number>> {
  const tables = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts_%' ORDER BY name",
  );
  const placeholders = DEMO_ROW_IDS.map(() => "?").join(", ");
  const counts: Record<string, number> = {};
  for (const row of tables.rows) {
    const table = String(row["name"]);
    const columns = await client.execute(`PRAGMA table_info("${table}")`);
    if (!columns.rows.some((column) => column["name"] === "id")) continue;
    const result = await client.execute({
      sql: `SELECT COUNT(*) AS count FROM "${table}" WHERE id IN (${placeholders})`,
      args: [...DEMO_ROW_IDS],
    });
    const count = Number(result.rows[0]?.["count"] ?? 0);
    if (count > 0) counts[table] = count;
  }
  return counts;
}

/** Read-only: never migrates, never inserts. */
export async function inspectBootstrapState(
  client: LibsqlClient,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): Promise<BootstrapReport> {
  const schemaReady = await hasTable(client, "users");
  const pending = schemaReady
    ? await pendingMigrations(client, migrationsDir)
    : migrationFiles(migrationsDir);
  const activeAdmins = schemaReady ? await countActiveAdmins(client) : 0;
  const demo = schemaReady ? await countDemoRows(client) : {};
  const demoRows = Object.values(demo).reduce((sum, count) => sum + count, 0);

  const blockers: BootstrapBlocker[] = [];
  if (!schemaReady) blockers.push("schema_missing");
  else if (pending.length > 0) blockers.push("pending_migrations");
  if (schemaReady && activeAdmins === 0) blockers.push("no_active_admin");
  if (demoRows > 0) blockers.push("demo_rows");

  return {
    schemaReady,
    pendingMigrations: pending,
    activeAdmins,
    demoRows,
    demoRowsByTable: demo,
    blockers,
    ok: blockers.length === 0,
  };
}

export function normalizeAdminUsername(value: unknown): string {
  return typeof value === "string" ? value.trim().normalize("NFKC").toLowerCase() : "";
}

export function assertAdminCredentials(
  username: unknown,
  password: unknown,
): { username: string; password: string } {
  const normalized = normalizeAdminUsername(username);
  if (
    normalized.length < ADMIN_USERNAME_MIN_LENGTH ||
    normalized.length > ADMIN_USERNAME_MAX_LENGTH ||
    /\s/.test(normalized)
  ) {
    throw new Error(
      `db-bootstrap: POWLSHAW_ADMIN_USERNAME must be ${ADMIN_USERNAME_MIN_LENGTH}-${ADMIN_USERNAME_MAX_LENGTH} characters without whitespace.`,
    );
  }
  if (
    !isAcceptablePassword(password) ||
    password.length < ADMIN_PASSWORD_MIN_LENGTH ||
    password.length > PASSWORD_MAX_LENGTH
  ) {
    throw new Error(
      `db-bootstrap: POWLSHAW_ADMIN_PASSWORD must be ${ADMIN_PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} characters.`,
    );
  }
  return { username: normalized, password };
}

/**
 * Creates the first admin only when none is active. The guard is part of the
 * INSERT so two concurrent runs cannot both claim the empty slot.
 */
export async function provisionFirstAdmin(
  client: LibsqlClient,
  credentials: { username: unknown; password: unknown },
  now: string = new Date().toISOString(),
): Promise<{ created: boolean; username: string }> {
  const admin = assertAdminCredentials(credentials.username, credentials.password);
  const passwordHash = await hashPassword(admin.password);
  const userId = randomUUID();
  try {
    const result = await client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, status, is_active, created_at)
            SELECT ?, ?, ?, 'admin', 'active', 1, ?
            WHERE NOT EXISTS (SELECT 1 FROM users WHERE ${ACTIVE_ADMIN_SQL})`,
      args: [userId, admin.username, passwordHash, now],
    });
    return { created: result.rowsAffected === 1, username: admin.username };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("UNIQUE constraint failed")) {
      throw new Error(
        `db-bootstrap: username "${admin.username}" already exists; choose another POWLSHAW_ADMIN_USERNAME.`,
      );
    }
    throw error;
  }
}

export async function applyBootstrap(
  client: LibsqlClient,
  options: {
    readonly username?: unknown;
    readonly password?: unknown;
    readonly migrationsDir?: string;
    readonly now?: string;
  } = {},
): Promise<AppliedBootstrap> {
  const applied = await migrate(client, options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR);
  if ((await countActiveAdmins(client)) > 0) {
    return { applied, adminCreated: false, adminUsername: null };
  }
  const admin = await provisionFirstAdmin(
    client,
    { username: options.username, password: options.password },
    options.now,
  );
  return { applied, adminCreated: admin.created, adminUsername: admin.username };
}

/** The guards below only look keys up; they never mutate the environment. */
type EnvLike = Readonly<Record<string, string | undefined>>;

/** A non-local target needs an explicit confirmation: this command writes. */
export function assertBootstrapWriteAllowed(url: string, env: EnvLike): void {
  if (isLocalDatabaseUrl(url)) return;
  if (env["POWLSHAW_BOOTSTRAP_CONFIRM"] === "1") return;
  throw new Error(
    "db-bootstrap: refusing to write to a non-local database without POWLSHAW_BOOTSTRAP_CONFIRM=1.",
  );
}

/** Mirrors db-migrate: production must never silently migrate a throwaway file. */
export function assertMigrateTargetAllowed(url: string, env: EnvLike): void {
  if (env["NODE_ENV"] === "production" && isLocalDatabaseUrl(url)) {
    throw new Error("db-bootstrap: refusing to migrate a file: database with NODE_ENV=production.");
  }
}

export function resolveBootstrapTarget(
  explicitUrl: string | undefined,
  env: EnvLike,
): BootstrapTarget {
  if (explicitUrl !== undefined) return { url: explicitUrl };
  const config = resolveDatabaseConfig(env as NodeJS.ProcessEnv);
  const url = config.url;
  if (url === undefined || url.trim() === "") {
    throw new Error("db-bootstrap: no database URL (set TURSO_DATABASE_URL or pass --url).");
  }
  return config.authToken === undefined ? { url } : { url, authToken: config.authToken };
}

export interface BootstrapCliOptions {
  readonly apply: boolean;
  readonly json: boolean;
  readonly help: boolean;
  readonly url?: string;
}

export function parseBootstrapArgs(argv: readonly string[]): BootstrapCliOptions {
  let apply = false;
  let json = false;
  let help = false;
  let url: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--apply") {
      apply = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--url") {
      const value = argv[index + 1];
      if (value === undefined || value.trim() === "" || value.startsWith("--")) {
        throw new Error("db-bootstrap: --url requires a value.");
      }
      url = value;
      index += 1;
    } else if (arg.startsWith("--url=")) {
      const value = arg.slice("--url=".length);
      if (value.trim() === "") throw new Error("db-bootstrap: --url requires a value.");
      url = value;
    } else {
      throw new Error(`db-bootstrap: unknown argument ${JSON.stringify(arg)} (try --help).`);
    }
  }
  return { apply, json, help, ...(url === undefined ? {} : { url }) };
}

/** Hides credentials when a remote URL is echoed. */
export function redactDatabaseUrl(url: string): string {
  const redacted = url.replace(/([?&](?:authToken|auth_token|token)=)[^&]*/gi, "$1***");
  try {
    const parsed = new URL(redacted);
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return redacted;
  }
}

function printUsage(): void {
  console.log(
    [
      "db-bootstrap — 真实云数据库上线门禁与首次开通",
      "",
      "用法:",
      "  node --import ./scripts/ts-run.mjs apps/web/scripts/db-bootstrap.ts [options]",
      "",
      "选项:",
      "  --apply         执行迁移；仅在没有任何在用管理员时创建首个管理员",
      "  --url <url>     指定 libSQL URL（不回退 TURSO_AUTH_TOKEN）",
      "  --json          输出机器可读的 JSON",
      "  --help          显示本帮助",
      "",
      "环境变量:",
      "  TURSO_DATABASE_URL / TURSO_AUTH_TOKEN   远程数据库连接",
      "  POWLSHAW_ADMIN_USERNAME                 首个管理员用户名（仅 --apply 且无管理员时读取）",
      "  POWLSHAW_ADMIN_PASSWORD                 首个管理员口令（至少 12 位）",
      "  POWLSHAW_BOOTSTRAP_CONFIRM=1            允许对非本地数据库执行 --apply",
    ].join("\n"),
  );
}

function printReport(report: BootstrapReport, url: string, applied: readonly string[]): void {
  console.log("db-bootstrap — check");
  console.log(`  database         ${redactDatabaseUrl(url)}`);
  console.log(`  schema           ${report.schemaReady ? "ready" : "missing"}`);
  console.log(
    `  pending          ${report.pendingMigrations.length === 0 ? "none" : report.pendingMigrations.join(", ")}`,
  );
  console.log(`  active admins    ${report.activeAdmins}`);
  console.log(`  demo rows        ${report.demoRows}`);
  if (applied.length > 0) console.log(`  applied          ${applied.join(", ")}`);
  console.log(`  status           ${report.ok ? "ok" : `blocked (${report.blockers.join(", ")})`}`);
}

async function main(argv: readonly string[]): Promise<void> {
  const options = parseBootstrapArgs(argv);
  if (options.help) {
    printUsage();
    return;
  }

  const target = resolveBootstrapTarget(options.url, process.env);
  if (options.apply) {
    assertMigrateTargetAllowed(target.url, process.env);
    assertBootstrapWriteAllowed(target.url, process.env);
  }

  const client = options.apply
    ? (await createDatabase(target)).client
    : createLibsqlClient(
        target.authToken ? { url: target.url, authToken: target.authToken } : { url: target.url },
      );
  try {
    let applied: readonly string[] = [];
    if (options.apply) {
      const result = await applyBootstrap(client, {
        username: process.env["POWLSHAW_ADMIN_USERNAME"],
        password: process.env["POWLSHAW_ADMIN_PASSWORD"],
      });
      applied = result.applied;
    }
    const report = await inspectBootstrapState(client);
    if (options.json) {
      console.log(
        JSON.stringify({
          status: report.ok ? "ok" : "blocked",
          database: redactDatabaseUrl(target.url),
          applied,
          ...report,
        }),
      );
    } else {
      printReport(report, target.url, applied);
    }
    if (!report.ok) process.exitCode = 1;
  } finally {
    client.close();
  }
}

function isMainEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(entry));
  } catch {
    return resolve(fileURLToPath(import.meta.url)) === resolve(entry);
  }
}

if (isMainEntryPoint()) {
  await main(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`db-bootstrap — failed: ${message}\n`);
    process.exitCode = 1;
  });
}
