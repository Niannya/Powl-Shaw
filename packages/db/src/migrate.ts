import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Client } from "@libsql/client";

const BREAKPOINT = "--> statement-breakpoint";
export const MIGRATIONS_LEDGER = "__powlshaw_migrations";

// Resolve through dirname so Turbopack does not statically trace the migrations folder.
export const DEFAULT_MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

/**
 * A table rebuild (DROP + RENAME) needs `PRAGMA foreign_keys = OFF` outside the
 * transaction, otherwise SQLite runs an implicit DELETE that fires ON DELETE
 * actions. `client.migrate()` is the libSQL primitive that performs exactly
 * that sequence — FK off, single deferred transaction, every statement, COMMIT,
 * rollback and FK restore on failure — on every transport (file, HTTP, WS).
 *
 * The guard below turns any surviving FK violation into a failed statement, so
 * the transaction rolls back instead of committing a broken schema. A TEMP
 * table with a CHECK constraint is the only portable pre-commit assertion,
 * because `PRAGMA foreign_key_check` itself never raises.
 */
const FK_GUARD = [
  `CREATE TEMP TABLE IF NOT EXISTS __powlshaw_fk_guard (violations INTEGER NOT NULL CHECK (violations = 0))`,
  `DELETE FROM __powlshaw_fk_guard`,
  `INSERT INTO __powlshaw_fk_guard SELECT COUNT(*) FROM pragma_foreign_key_check`,
  `DROP TABLE __powlshaw_fk_guard`,
];

export function splitMigrationStatements(sql: string): string[] {
  return sql
    .split(BREAKPOINT)
    .map((chunk) =>
      chunk
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((chunk) => chunk.length > 0);
}

async function ensureLedger(client: Client): Promise<void> {
  await client.execute(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_LEDGER} (filename TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL)`,
  );
}

async function appliedMigrations(client: Client): Promise<Set<string>> {
  const rows = await client.execute(`SELECT filename FROM ${MIGRATIONS_LEDGER}`);
  return new Set(rows.rows.map((row) => String(row["filename"])));
}

/** Applies every sorted .sql migration once, atomically, in __powlshaw_migrations. */
export async function migrate(client: Client, dir = DEFAULT_MIGRATIONS_DIR): Promise<string[]> {
  await ensureLedger(client);
  const done = await appliedMigrations(client);
  // turbopackIgnore: the migrations directory is a runtime asset, never bundled.
  const files = readdirSync(/* turbopackIgnore: true */ dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = readFileSync(join(dir, file), "utf8");
    const statements = splitMigrationStatements(sql);
    const markApplied = {
      sql: `INSERT INTO ${MIGRATIONS_LEDGER} (filename, applied_at) VALUES (?, ?)`,
      args: [file, new Date().toISOString()],
    };
    // The ledger insert is the last statement of the same transaction: a
    // migration either commits with its row or leaves the database untouched.
    await client.migrate([...statements, ...FK_GUARD, markApplied]);
    applied.push(file);
  }
  // Migrations may toggle foreign_keys; always restore the production invariant.
  await client.execute("PRAGMA foreign_keys = ON");
  return applied;
}
