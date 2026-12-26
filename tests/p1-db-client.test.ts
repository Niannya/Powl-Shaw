import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  applyPragmas,
  createDatabase,
  createLibsqlClient,
  type LibsqlClient,
} from "../packages/db/src/client";

const localOnlyPragmas = new Set([
  "PRAGMA journal_mode = WAL",
  "PRAGMA synchronous = NORMAL",
  "PRAGMA busy_timeout = 5000",
  "PRAGMA temp_store = MEMORY",
]);

function stubRemoteExecution(url: string, foreignKeys = true) {
  const remote = createLibsqlClient({ url });
  const local = createLibsqlClient({ url: ":memory:" });
  const prototype = Object.getPrototypeOf(remote) as Pick<LibsqlClient, "execute">;
  const execute = vi.spyOn(prototype, "execute").mockImplementation(async (statement) => {
    if (typeof statement === "string" && localOnlyPragmas.has(statement)) {
      throw new Error(`SQL_PARSE_ERROR: SQL not allowed statement: ${statement}`);
    }
    if (!foreignKeys && statement === "PRAGMA foreign_keys = ON") {
      return local.execute("PRAGMA foreign_keys = OFF");
    }
    return local.execute(statement);
  });
  return {
    execute,
    restore() {
      execute.mockRestore();
      remote.close();
      local.close();
    },
  };
}

describe("database connection PRAGMAs", () => {
  it.each(["libsql://drill.example.invalid", "https://drill.example.invalid"])(
    "initializes %s with only the supported foreign-key PRAGMAs",
    async (url) => {
      const stub = stubRemoteExecution(url);
      try {
        const { client } = await createDatabase({ url });
        try {
          expect(stub.execute.mock.calls.map(([statement]) => statement)).toEqual([
            "PRAGMA foreign_keys = ON",
            "PRAGMA foreign_keys",
          ]);
        } finally {
          client.close();
        }
      } finally {
        stub.restore();
      }
    },
  );

  it("rejects a remote database when its foreign keys are disabled", async () => {
    const url = "libsql://drill.example.invalid";
    const stub = stubRemoteExecution(url, false);
    try {
      await expect(createDatabase({ url })).rejects.toThrow(
        "PRAGMA foreign_keys could not be enabled",
      );
    } finally {
      stub.restore();
    }
  });

  it("still enables WAL and foreign keys on a real local SQLite file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "powlshaw-client-"));
    try {
      // Release libSQL's native file lock before removing the temp dir on Windows.
      const output = execFileSync(
        process.execPath,
        [
          "--import",
          "./scripts/ts-run.mjs",
          "--input-type=module",
          "-e",
          `import { createDatabase } from "./packages/db/src/client.ts";
           const { client } = await createDatabase({ url: process.argv[1] });
           try {
             const journal = await client.execute("PRAGMA journal_mode");
             const fk = await client.execute("PRAGMA foreign_keys");
             console.log(JSON.stringify([journal.rows[0]?.journal_mode, fk.rows[0]?.foreign_keys]));
           } finally {
             client.close();
           }`,
          `file:${join(dir, "local.db").replaceAll("\\", "/")}`,
        ],
        { encoding: "utf8", timeout: 10_000 },
      );
      expect(JSON.parse(output)).toEqual(["wal", 1]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

it("retries a transient local WAL lock before busy_timeout is active", async () => {
  const client = createLibsqlClient({ url: ":memory:" });
  try {
    const spy = vi
      .spyOn(client, "execute")
      .mockRejectedValueOnce(Object.assign(new Error("recovery"), { code: "SQLITE_BUSY" }));
    await applyPragmas(client);
    expect(spy.mock.calls.slice(0, 2).map(([sql]) => sql)).toEqual([
      "PRAGMA journal_mode = WAL",
      "PRAGMA journal_mode = WAL",
    ]);
  } finally {
    client.close();
  }
});
