import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

interface Journal {
  version: string;
  dialect: string;
  entries: JournalEntry[];
}

const migrationsDir = fileURLToPath(new URL("..", import.meta.url));
const journalPath = join(migrationsDir, "meta", "_journal.json");
const journal = JSON.parse(readFileSync(journalPath, "utf8")) as Journal;

/**
 * Regression: drizzle-kit only applies migrations listed in _journal.json.
 * The journal previously stopped at 0000 while five SQL files existed on disk,
 * so `drizzle-kit migrate` produced an empty schema (P1-11).
 */
describe("drizzle migration journal", () => {
  const sqlFiles = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  it("uses the sqlite dialect and a journalled version", () => {
    expect(journal.dialect).toBe("sqlite");
    expect(journal.version).toBe("7");
  });

  it("lists every SQL migration exactly once and in filename order", () => {
    expect(sqlFiles.length).toBeGreaterThanOrEqual(5);
    expect(journal.entries.map((entry) => entry.tag)).toEqual(
      sqlFiles.map((name) => name.replace(/\.sql$/, "")),
    );
  });

  it("keeps idx sequential from zero and timestamps strictly ascending", () => {
    journal.entries.forEach((entry, index) => {
      expect(entry.idx).toBe(index);
      expect(entry.version).toBe("6");
      expect(entry.breakpoints).toBe(true);
      if (index > 0) {
        expect(entry.when).toBeGreaterThan(journal.entries[index - 1]!.when);
      }
    });
  });
});
