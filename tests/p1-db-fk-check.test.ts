import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Blocker 6 regression: the Windows teardown warning must be gone, the temp
 * directory must actually be deleted before exit, and the FK / integrity
 * assertions must still run instead of being skipped.
 */

const REPO_ROOT = process.cwd();
const SCRIPT_ARGV = ["--import", "./scripts/ts-run.mjs", "packages/db/src/scripts/db-fk-check.ts"];
const SCRIPT_TIMEOUT_MS = 120_000;

interface ScriptResult {
  status: number;
  stdout: string;
  stderr: string;
}

const cleanupDirs: string[] = [];

afterAll(() => {
  for (const dir of cleanupDirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function runFkCheck(extraArgs: string[] = []): ScriptResult {
  try {
    const stdout = execFileSync(process.execPath, [...SCRIPT_ARGV, ...extraArgs], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: SCRIPT_TIMEOUT_MS,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as { status?: number | null; stdout?: string; stderr?: string };
    return {
      status: typeof failure.status === "number" ? failure.status : -1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

/** Parses the test-only --print-temp-dir line out of the script output. */
function reportedTempDir(stdout: string): string {
  const match = /^db:fk-check — temp dir (.+)$/m.exec(stdout);
  const tempDir = match?.[1];
  if (tempDir === undefined) {
    throw new Error("db:fk-check did not report its temp dir: " + stdout);
  }
  return tempDir.trim();
}

/** The script prints native paths; libSQL URLs use forward slashes. */
function toFileUrl(path: string): string {
  return "file:" + path.replaceAll("\\", "/");
}

describe("db:fk-check teardown", () => {
  it(
    "applies migrations, reports a clean database, and deletes its temp dir",
    () => {
      const result = runFkCheck(["--print-temp-dir"]);

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("db:fk-check — applied 16 migration file(s)");
      expect(result.stdout).toContain(
        "db:fk-check — 63 tables, FTS5 ok, 0 FK violation(s), integrity ok",
      );
      expect(result.stdout + result.stderr).not.toContain("could not remove temp dir");

      const tempDir = reportedTempDir(result.stdout);
      expect(existsSync(tempDir)).toBe(false);
    },
    SCRIPT_TIMEOUT_MS,
  );

  it(
    "keeps the default output identical when --print-temp-dir is absent",
    () => {
      const result = runFkCheck();

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        "db:fk-check — applied 16 migration file(s)\n" +
          "db:fk-check — 63 tables, FTS5 ok, 0 FK violation(s), integrity ok\n",
      );
    },
    SCRIPT_TIMEOUT_MS,
  );

  it(
    "--keep preserves the database instead of deleting it",
    () => {
      const result = runFkCheck(["--keep", "--print-temp-dir"]);

      expect(result.status).toBe(0);
      const tempDir = reportedTempDir(result.stdout);
      cleanupDirs.push(tempDir);
      const databasePath = join(tempDir, "check.db");

      expect(existsSync(databasePath)).toBe(true);
      expect(result.stdout).toContain("db:fk-check — kept database at " + toFileUrl(databasePath));
    },
    SCRIPT_TIMEOUT_MS,
  );

  it(
    "reports a foreign key violation and exits non-zero for --url",
    () => {
      const migrated = runFkCheck(["--keep", "--print-temp-dir"]);
      expect(migrated.status).toBe(0);
      const tempDir = reportedTempDir(migrated.stdout);
      cleanupDirs.push(tempDir);
      const databasePath = join(tempDir, "check.db");

      // Write the violating row outside libSQL with foreign_keys OFF, exactly
      // the drift --url mode must catch.
      const raw = new DatabaseSync(databasePath, { enableForeignKeyConstraints: false });
      try {
        raw.exec(
          "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) " +
            "VALUES ('broken-session', 'missing-user', 'hash', '2030-01-01T00:00:00.000Z', " +
            "'2030-01-01T00:00:00.000Z')",
        );
      } finally {
        raw.close();
      }

      const result = runFkCheck(["--url", toFileUrl(databasePath)]);

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("PRAGMA foreign_key_check returned 1 row(s)");
      expect(result.stdout).not.toContain("63 tables");
    },
    SCRIPT_TIMEOUT_MS,
  );
});
