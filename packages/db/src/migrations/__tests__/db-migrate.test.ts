import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runDbMigrateCli } from "../../../../../apps/web/scripts/db-migrate";
import { createLibsqlClient } from "../../client";

const tempDirs: string[] = [];

async function tempDatabaseUrl(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "powlshaw-migrate-"));
  tempDirs.push(dir);
  const path = join(dir, "migrate.db").replace(/\\/g, "/");
  return `file:${path}`;
}

afterAll(async () => {
  // libsql's native addon can release the Windows file handle a tick after close().
  await new Promise((resolve) => setTimeout(resolve, 100));
  await Promise.all(
    tempDirs.map((dir) =>
      rm(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }).catch(() => {
        // Temp-directory cleanup is best effort; a locked handle must not fail the suite.
      }),
    ),
  );
});

/**
 * Regression (P2-12): the repo exposed no migration command outside the
 * build-time auto-migrate path. This CLI must apply every SQL file once and
 * leave the 51-table + FTS5 schema behind on an empty database.
 */
describe("db-migrate CLI", () => {
  it("applies all migrations to an empty database and is idempotent", async () => {
    const url = await tempDatabaseUrl();

    const first = await runDbMigrateCli([], { NODE_ENV: "test", POWLSHAW_DB_URL: url });
    expect(first.url).toBe(url);
    expect(first.applied).toEqual([
      "0000_wandering_human_fly.sql",
      "0001_search_documents_fts.sql",
      "0002_preserve_fts_sentence_token.sql",
      "0003_v6_delta.sql",
      "0004_retire_book_originals.sql",
      "0005_admin_rewrite.sql",
    ]);

    const second = await runDbMigrateCli([], { NODE_ENV: "test", POWLSHAW_DB_URL: url });
    expect(second.applied).toEqual([]);

    const client = createLibsqlClient({ url });
    try {
      const ledger = await client.execute(
        "SELECT filename FROM __powlshaw_migrations ORDER BY filename",
      );
      expect(ledger.rows.map((row) => String(row["filename"]))).toEqual(first.applied);

      const tables = await client.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      );
      const names = tables.rows.map((row) => String(row["name"]));
      // 51 business/platform/FTS tables + the app ledger; FTS shadow tables excluded.
      const businessTables = names.filter(
        (name) => name !== "__powlshaw_migrations" && !name.startsWith("search_documents_fts_"),
      );
      expect(businessTables.length).toBe(51);
      expect(names).toContain("search_documents_fts");
      expect(names).toContain("reviews");
      expect(names).toContain("salon_posts");

      const fk = await client.execute("PRAGMA foreign_key_check");
      expect(fk.rows.length).toBe(0);
    } finally {
      client.close();
    }
  }, 60_000);
});
