import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createLibsqlClient, migrate, type LibsqlClient } from "../packages/db/src";
import { DEFAULT_MIGRATIONS_DIR } from "../packages/db/src/migrate";
import {
  dumpDatabase,
  restoreDisasterBundle,
  sanitizeSovereignDump,
  writeDisasterBundle,
} from "../apps/web/src/server/backup/bundle";

let db: LibsqlClient;
let dir: string;
const users = `INSERT INTO users(id,username,password_hash,created_at)
 VALUES ('u','reader','hash','now'), ('v','other','hash','now')`;
const seed = `${users};
 INSERT INTO local_reading_shares(id,user_id,book_identity,updated_at)
 VALUES ('a','u','one','now'), ('b','v','two','now'), ('c','u','three','now');
 INSERT INTO circle_book_lists(id,user_id,title,created_at,updated_at)
 VALUES ('list','u','winter','now','now');`;
const insert =
  "INSERT INTO circle_book_list_items(list_id,share_id,user_id,sort_order,added_at) VALUES ('list',?,?,1,'now')";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mobile-0016-"));
  db = createLibsqlClient({ url: ":memory:" });
});
afterEach(async () => {
  db.close();
  // The native libSQL handle can outlive close() on Windows.
  await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(
    (error: NodeJS.ErrnoException) => {
      if (
        process.platform !== "win32" ||
        !["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code ?? "")
      )
        throw error;
    },
  );
});

it("upgrades a populated 0015 database once and keeps legacy sessions usable", async () => {
  const files = (await readdir(DEFAULT_MIGRATIONS_DIR))
    .filter((f) => f.endsWith(".sql") && f < "0016")
    .sort();
  for (const f of files) await copyFile(join(DEFAULT_MIGRATIONS_DIR, f), join(dir, f));
  expect(await migrate(db, dir)).toHaveLength(16);
  await db.execute(users);
  const legacy =
    "INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) VALUES (?,'u',?,'later','now')";
  await db.execute({ sql: legacy, args: ["old", "token"] });
  expect(await migrate(db)).toEqual(["0016_mobile_native_v3.sql", "0017_mobile_read_paths.sql"]);
  expect(await migrate(db)).toEqual([]);
  await db.execute({ sql: legacy, args: ["new", "another"] });
  const sessions = (await db.execute("SELECT * FROM sessions ORDER BY id DESC")).rows;
  expect(sessions).toHaveLength(2);
  expect(sessions[0]).toMatchObject({ id: "old", token_hash: "token", expires_at: "later" });
  for (const session of sessions)
    expect(session).toMatchObject({
      session_kind: "web",
      device_label: null,
      device_platform: null,
      app_version: null,
      last_seen_at: null,
    });
});

it("binds both foreign keys to one owner and enforces unique positions and cascades", async () => {
  await migrate(db);
  await db.executeMultiple(seed);
  for (const owner of ["u", "v"]) {
    await expect(db.execute({ sql: insert, args: ["b", owner] })).rejects.toThrow(/FOREIGN KEY/i);
  }
  await db.execute({ sql: insert, args: ["a", "u"] });
  await expect(db.execute({ sql: insert, args: ["c", "u"] })).rejects.toThrow(/UNIQUE/i);
  await db.execute("DELETE FROM local_reading_shares WHERE id='a'");
  expect((await db.execute("SELECT * FROM circle_book_list_items")).rows).toHaveLength(0);
  await db.execute({ sql: insert, args: ["c", "u"] });
  await db.execute("DELETE FROM circle_book_lists WHERE id='list'");
  expect((await db.execute("SELECT * FROM circle_book_list_items")).rows).toHaveLength(0);
});

it("round-trips 65 tables with five WITHOUT ROWID tables and strips both list tables from the archive", async () => {
  expect(await migrate(db)).toHaveLength(18);
  const schema = (
    await db.execute(`SELECT name,sql FROM sqlite_master WHERE type='table'
    AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'search_documents_fts_*'
    AND name != '__powlshaw_migrations'`)
  ).rows;
  expect(schema).toHaveLength(65);
  const composite = schema.filter((r) => /WITHOUT ROWID/i.test(String(r.sql))).map((r) => r.name);
  expect(composite).toHaveLength(5);
  expect(composite).toContain("circle_book_list_items");
  await db.executeMultiple(`${seed}
    INSERT INTO circle_book_list_items VALUES ('list','a','u',7,'read first','now');`);
  const dump = await dumpDatabase(db);
  const archive = sanitizeSovereignDump(dump, "2026-12-25");
  expect(archive.tables.filter((t) => t.name.startsWith("circle_book_list"))).toEqual([]);
  const mediaDir = join(dir, "media");
  await mkdir(mediaDir);
  const bundleDir = join(dir, "bundle");
  const databaseUrl = "file:" + join(dir, "restored.db").replaceAll("\\", "/");
  const { manifest } = await writeDisasterBundle({ client: db, bundleDir, mediaDir });
  expect(manifest.tables).toHaveLength(65);
  const report = await restoreDisasterBundle({
    bundleDir,
    databaseUrl,
    mediaDir: join(dir, "out"),
  });
  expect(report).toMatchObject({ ok: true, expectedTables: 65, fkViolations: 0, errors: [] });
  const restored = createLibsqlClient({ url: databaseUrl });
  try {
    expect((await restored.execute("SELECT * FROM circle_book_list_items")).rows).toEqual([
      {
        list_id: "list",
        user_id: "u",
        share_id: "a",
        sort_order: 7,
        recommendation: "read first",
        added_at: "now",
      },
    ]);
    expect((await restored.execute("SELECT * FROM circle_book_lists")).rows[0]).toMatchObject({
      id: "list",
      title: "winter",
      description: "",
      visibility: "public",
      revision: 1,
      deleted_at: null,
    });
    await expect(restored.execute({ sql: insert, args: ["b", "u"] })).rejects.toThrow(
      /FOREIGN KEY/i,
    );
  } finally {
    restored.close();
  }
});
