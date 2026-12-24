import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/libsql";
import { migrate as drizzleMigrate } from "drizzle-orm/libsql/migrator";
import { afterAll, describe, expect, it } from "vitest";
import { createLibsqlClient } from "../../client";

const migrationsFolder = fileURLToPath(new URL("..", import.meta.url));
const tempDirs: string[] = [];

async function tempDatabaseUrl(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "powlshaw-drizzle-"));
  tempDirs.push(dir);
  return `file:${join(dir, "drizzle.db").replace(/\\/g, "/")}`;
}

afterAll(async () => {
  await Promise.all(
    tempDirs.map(async (dir) => {
      try {
        await rm(dir, { recursive: true, force: true });
      } catch {
        // The libsql migrator may release its native handle after the suite
        // finishes; a locked temp directory must not fail the test run.
      }
    }),
  );
});

/**
 * Regression (P1-11): drizzle-kit / drizzle's migrator apply only journal
 * entries. With the journal stuck at 0000 this replay produced an empty
 * schema even though five SQL files were on disk.
 */
describe("drizzle journal replay", () => {
  it("applies all migrations from the journal", async () => {
    const url = await tempDatabaseUrl();
    const client = createLibsqlClient({ url });
    try {
      await drizzleMigrate(drizzle(client), { migrationsFolder });

      const applied = await client.execute("SELECT id FROM __drizzle_migrations ORDER BY id");
      expect(applied.rows.length).toBe(16);

      const tables = await client.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      );
      const names = tables.rows.map((row) => String(row["name"]));
      expect(names).toContain("search_documents_fts");
      expect(names).toContain("reviews");
      expect(names).toContain("salon_posts");
      expect(
        names.filter(
          (name) =>
            !name.startsWith("search_documents_fts_") &&
            !name.startsWith("sqlite_") &&
            name !== "__drizzle_migrations",
        ),
      ).toHaveLength(63);

      const fk = await client.execute("PRAGMA foreign_key_check");
      expect(fk.rows.length).toBe(0);
    } finally {
      client.close();
    }
  }, 60_000);
});
