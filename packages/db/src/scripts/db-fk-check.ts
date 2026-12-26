/**
 * db-fk-check — rebuilds a throwaway database from migrations/*.sql and asserts
 * the schema invariants (65 tables, FTS5, WITHOUT ROWID layouts, FK integrity).
 * Run with: node scripts/db-fk-check.mjs [--url <libsql-url>] [--keep] [--print-temp-dir]
 */
import { createClient, type Client } from "@libsql/client";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import v8 from "node:v8";
import vm from "node:vm";
import { migrate } from "../migrate.ts";

export const EXPECTED_TABLES = [
  "action_rate_limits",
  "admin_audit_logs",
  "askbox_items",
  "askbox_mutes",
  "auth_rate_limits",
  "authors",
  "bulletins",
  "circle_book_list_items",
  "circle_book_lists",
  "comments",
  "event_judges",
  "event_match_groups",
  "event_match_votes",
  "event_participations",
  "event_submissions",
  "event_tracks",
  "events",
  "invite_codes",
  "legacy_redirects",
  "local_excerpt_reactions",
  "local_excerpt_replies",
  "local_reading_excerpts",
  "local_reading_shares",
  "lore_entries",
  "lore_revisions",
  "lore_universes",
  "margin_bubble_reactions",
  "margin_bubble_replies",
  "margin_bubbles",
  "media_assets",
  "mobile_changes",
  "mobile_circle_feed",
  "mobile_mutation_receipts",
  "mobile_session_codes",
  "mobile_streams",
  "notifications",
  "pen_name_claims",
  "reading_books",
  "reading_bookmarks",
  "reading_chapters",
  "reading_enrollments",
  "reading_essays",
  "reading_time_days",
  "review_citations",
  "review_postscripts",
  "review_seconds",
  "reviews",
  "rule_snapshots",
  "salon_posts",
  "salon_replies",
  "search_documents",
  "search_documents_fts",
  "sessions",
  "site_settings",
  "upload_jobs",
  "user_grants",
  "users",
  "work_authors",
  "work_chapters",
  "work_drafts",
  "work_lore_links",
  "work_marks",
  "work_relations",
  "work_revisions",
  "works",
] as const;

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const EXPECTED_WITHOUT_ROWID_COUNT = 5;
const CREATE_TABLE_NAME = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:main\s*\.\s*)?(\w+)/i;
const FTS5_TABLE = /^CREATE\s+VIRTUAL\s+TABLE\s+search_documents_fts\s+USING\s+fts5\s*\(/i;

// SQLite preserves comments and identifier quoting in sqlite_master. Keep simple
// quoted names, but ignore comments and punctuation inside literals before splitting DDL.
function normalizeSchemaSql(sql: string): string {
  return sql.replace(
    /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]/g,
    (token) => {
      if (token.startsWith("--") || token.startsWith("/*")) return " ";
      const name = token.slice(1, -1);
      return /^\w+$/.test(name) ? name : " ";
    },
  );
}

// Use the canonical DDL even when checking a separate database via --url.
// Pin the count independently so dropping a clause from a migration also fails CI.
function expectedWithoutRowidTables(): Set<string> {
  const names = new Set<string>();
  for (const file of readdirSync(MIGRATIONS_DIR)) {
    if (!file.endsWith(".sql")) continue;
    const sql = normalizeSchemaSql(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    for (const statement of sql.split(";")) {
      if (!/\)\s*(?:STRICT\s*,\s*)?WITHOUT\s+ROWID\b/i.test(statement)) continue;
      const name = CREATE_TABLE_NAME.exec(statement)?.[1];
      if (name && (EXPECTED_TABLES as readonly string[]).includes(name)) names.add(name);
    }
  }
  if (names.size !== EXPECTED_WITHOUT_ROWID_COUNT) {
    throw new Error(
      `expected ${EXPECTED_WITHOUT_ROWID_COUNT} WITHOUT ROWID tables, migrations list ${names.size}`,
    );
  }
  return names;
}

/** Backoff between removal attempts while Windows still holds the database file open. */
const REMOVAL_RETRY_DELAYS_MS = [25, 50, 100, 200, 400, 800, 1200, 1600] as const;

interface CheckReport {
  tables: string[];
  foreignKeyViolations: number;
  integrity: string;
}

/**
 * libSQL keeps the local database's native connection — and therefore the
 * Windows file handle — alive until the JS wrapper is garbage collected, even
 * after `client.close()`. Registering every client lets teardown release them
 * all before the temp directory is removed, including clients whose own caller
 * threw before reaching its `finally`.
 */
const openClients = new Set<Client>();

function openClient(url: string): Client {
  const client = createClient({ url });
  openClients.add(client);
  return client;
}

function closeClient(client: Client): void {
  openClients.delete(client);
  client.close();
}

function closeOpenClients(): void {
  for (const client of [...openClients]) {
    closeClient(client);
  }
}

export async function applyMigrations(url: string, dir = MIGRATIONS_DIR): Promise<string[]> {
  const client = openClient(url);
  try {
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".sql"))
      .sort();
    // Atomic, FK-safe and ledger-tracked — identical to production migrate().
    await migrate(client, dir);
    return files;
  } finally {
    closeClient(client);
  }
}

export async function checkDatabase(url: string): Promise<CheckReport> {
  const client = openClient(url);
  try {
    const fk = await client.execute("PRAGMA foreign_keys");
    if (Number(fk.rows[0]?.["foreign_keys"]) !== 1) {
      throw new Error("PRAGMA foreign_keys is not enabled");
    }
    const tablesResult = await client.execute(
      `SELECT m.name, m.sql, p.wr
       FROM sqlite_master AS m
       LEFT JOIN pragma_table_list AS p ON p.schema = 'main' AND p.name = m.name
       WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'
         AND m.name NOT LIKE 'search_documents_fts_%' AND m.name NOT LIKE '__powlshaw_%'
       ORDER BY m.name`,
    );
    const tables = tablesResult.rows.map((row) => String(row["name"]));
    const missing = EXPECTED_TABLES.filter((name) => !tables.includes(name));
    const extra = tables.filter((name) => !(EXPECTED_TABLES as readonly string[]).includes(name));
    if (missing.length > 0 || extra.length > 0) {
      throw new Error(`table mismatch missing=[${missing.join(",")}] extra=[${extra.join(",")}]`);
    }
    const fts = tablesResult.rows.find((row) => row["name"] === "search_documents_fts");
    if (!FTS5_TABLE.test(normalizeSchemaSql(String(fts?.["sql"] ?? "")))) {
      throw new Error("search_documents_fts must be a VIRTUAL TABLE USING fts5");
    }
    const withoutRowid = new Set<string>();
    for (const row of tablesResult.rows) {
      if (Number(row["wr"]) === 1) withoutRowid.add(String(row["name"]));
    }
    for (const name of expectedWithoutRowidTables()) {
      if (!withoutRowid.has(name)) {
        throw new Error(`${name} must be created WITHOUT ROWID`);
      }
    }
    const violations = await client.execute("PRAGMA foreign_key_check");
    const integrity = await client.execute("PRAGMA integrity_check");
    const integrityValue = String(integrity.rows[0]?.["integrity_check"] ?? "");
    if (violations.rows.length > 0) {
      throw new Error(`PRAGMA foreign_key_check returned ${violations.rows.length} row(s)`);
    }
    if (integrityValue !== "ok") {
      throw new Error(`PRAGMA integrity_check returned ${integrityValue}`);
    }
    return { tables, foreignKeyViolations: violations.rows.length, integrity: integrityValue };
  } finally {
    closeClient(client);
  }
}

/**
 * Windows reports the temp directory as locked until the native database object
 * is finalized, so ask V8 to collect now instead of waiting for an idle GC. The
 * CLI runs without `--expose-gc`, hence the throwaway VM context; when code
 * generation from strings is unavailable the bounded retry below still covers a
 * late release.
 */
function collectGarbage(): void {
  try {
    v8.setFlagsFromString("--expose-gc");
    const gc = vm.runInNewContext("gc") as () => void;
    gc();
  } catch {
    // Best effort only: the retry loop treats a missing collector as slowness.
  }
}

function isTransientRemovalCode(code: string | undefined): boolean {
  return code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Removes the throwaway database directory, retrying transient Windows locks. */
async function removeTempDir(dir: string): Promise<void> {
  collectGarbage();
  // Let napi finalizers run before the first attempt; otherwise every attempt
  // can fail even though the handle is already unreachable.
  await sleep(0);
  for (let attempt = 0; ; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const delay = REMOVAL_RETRY_DELAYS_MS[attempt];
      const code = (error as NodeJS.ErrnoException).code;
      if (delay === undefined || !isTransientRemovalCode(code)) {
        throw error;
      }
      await sleep(delay);
    }
  }
}

/**
 * SQLite creates a database file but not its directory. An explicit local URL
 * used as a pre-build gate (CI, clean environment) has to be able to point at a
 * path that does not exist yet, so create the parent first.
 */
function ensureLocalFileParent(url: string): void {
  const raw = url.slice("file:".length);
  const path = raw.split("?")[0] ?? "";
  if (path === "" || path.startsWith(":memory:")) return;
  mkdirSync(dirname(path), { recursive: true });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const urlIndex = args.indexOf("--url");
  const explicitUrl = urlIndex >= 0 ? args[urlIndex + 1] : undefined;
  const keep = args.includes("--keep");
  const printTempDir = args.includes("--print-temp-dir");

  let tempDir: string | undefined;
  let url: string;
  if (explicitUrl === undefined) {
    tempDir = mkdtempSync(join(tmpdir(), "powlshaw-fk-"));
    url = `file:${join(tempDir, "check.db").replace(/\\/g, "/")}`;
    // Test-only hook: --keep prints the database URL, never the directory.
    if (printTempDir) {
      console.log(`db:fk-check — temp dir ${tempDir}`);
    }
  } else {
    url = explicitUrl;
  }
  const isExplicitLocalFileUrl = tempDir === undefined && url.startsWith("file:");
  if (isExplicitLocalFileUrl) {
    ensureLocalFileParent(url);
  }

  let checkError: unknown;
  let checkFailed = false;
  try {
    if (tempDir !== undefined) {
      const files = await applyMigrations(url);
      console.log(`db:fk-check — applied ${files.length} migration file(s)`);
    } else if (isExplicitLocalFileUrl) {
      // `pnpm build` prerenders queries over `works`/`salon_posts`; a gate that
      // runs before it must leave a real schema behind. `migrate()` is ledger
      // tracked, so pointing at an existing local database is idempotent. Remote
      // URLs stay check-only: this script never migrates a deployment.
      const files = await applyMigrations(url);
      console.log(`db:fk-check — prepared schema at ${url} with ${files.length} migration file(s)`);
    }
    const report = await checkDatabase(url);
    console.log(
      `db:fk-check — ${report.tables.length} tables, FTS5 ok, ${report.foreignKeyViolations} FK violation(s), integrity ${report.integrity}`,
    );
  } catch (error) {
    checkError = error;
    checkFailed = true;
  }

  // Release every libSQL handle before deleting the directory, even when a step
  // above threw before its own finally block could run.
  closeOpenClients();

  if (tempDir !== undefined && !keep) {
    try {
      await removeTempDir(tempDir);
    } catch (error) {
      if (!checkFailed) {
        // A failed check stays the primary error; a teardown failure alone must
        // still fail the run instead of being warned away.
        throw error;
      }
      console.warn(`db:fk-check — could not remove temp dir ${tempDir}: ${describeError(error)}`);
    }
  }
  if (keep) {
    console.log(`db:fk-check — kept database at ${url}`);
  }
  if (checkFailed) {
    throw checkError;
  }
}

await main();
