import { readFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { splitMigrationStatements, DEFAULT_MIGRATIONS_DIR } from "../packages/db/src/migrate";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createLibsqlClient, migrate, type LibsqlClient } from "../packages/db/src";
import {
  dumpDatabase,
  restoreDisasterBundle,
  sanitizeSovereignDump,
  writeDisasterBundle,
} from "../apps/web/src/server/backup/bundle";

let db: LibsqlClient;
let applied: string[];

beforeEach(async () => {
  db = createLibsqlClient({ url: ":memory:" });
  applied = await migrate(db);
});
afterEach(() => db.close());

async function seed() {
  await db.executeMultiple(`
    INSERT INTO users(id,username,password_hash,created_at) VALUES ('u','reader','hash','now');
    INSERT INTO reading_books(id,slug,title,book_author,copyright_basis,uploaded_by_id,created_at)
      VALUES ('b','book','Book','Author','licensed','u','now');
    INSERT INTO reading_chapters(id,book_id,chapter_index,title,sanitized_html)
      VALUES ('c','b',1,'Chapter','text');
    INSERT INTO reading_enrollments(id,user_id,book_id,enrolled_at,updated_at)
      VALUES ('e','u','b','now','now');
    INSERT INTO mobile_streams(id,kind,scope_ref) VALUES ('s','book','b'), ('p','user','u');
  `);
}

function insertBubble(visibility: "private_self" | "co_reading_shared" = "co_reading_shared") {
  return `INSERT INTO margin_bubbles(id,target_type,target_id,user_id,display_name,quote_exact,visibility,created_at,updated_at)
      VALUES ('n','book_chapter','c','u','Reader','text','${visibility}','now','now')`;
}
const share = `INSERT INTO local_reading_shares(id,user_id,book_identity,updated_at)
      VALUES ('l','u','identity','now')`;

it("replays 0000–0017 once with 65 application tables and five WITHOUT ROWID tables", async () => {
  expect(applied).toHaveLength(18);
  expect(applied.at(-1)).toBe("0017_mobile_read_paths.sql");
  expect(await migrate(db)).toEqual([]);
  const { rows } = await db.execute(`SELECT name,sql FROM sqlite_master WHERE type='table'
    AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'search_documents_fts_*'
    AND name != '__powlshaw_migrations' ORDER BY name`);
  expect(rows).toHaveLength(65);
  expect(rows.filter((r) => /WITHOUT ROWID/i.test(String(r.sql))).map((r) => r.name)).toEqual([
    "circle_book_list_items",
    "local_excerpt_reactions",
    "mobile_changes",
    "mobile_mutation_receipts",
    "reading_time_days",
  ]);
  await seed();
  expect(
    (await db.execute("SELECT content_revision FROM reading_books")).rows[0]?.content_revision,
  ).toBe(1);
  expect(
    (await db.execute("SELECT shared_bubble_count FROM reading_chapters")).rows[0]
      ?.shared_bubble_count,
  ).toBe(0);
});

it("defaults legacy sessions to web and cascades device revocation only to its children", async () => {
  await db.execute(
    "INSERT INTO users(id,username,password_hash,created_at) VALUES ('u','reader','hash','now')",
  );
  const insert = "INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at";
  await db.execute(insert + ") VALUES ('w','u','w','later','now')");
  await expect(
    db.execute(insert + ",session_kind) VALUES ('x','u','x','later','now','api')"),
  ).rejects.toThrow(/CHECK/i);
  await db.execute(insert + ",session_kind) VALUES ('d','u','d','later','now','device')");
  await db.execute(insert + ",parent_session_id) VALUES ('child','u','c','later','now','d')");
  await db.execute("DELETE FROM sessions WHERE id='d'");
  expect((await db.execute("SELECT id,session_kind FROM sessions")).rows).toEqual([
    { id: "w", session_kind: "web" },
  ]);
});

it("requires the matching bit for each disclosed field, including on revocation", async () => {
  await seed();
  await db.execute(share);
  for (const mask of [-1, 128, 1.5]) {
    await expect(db.execute("UPDATE local_reading_shares SET policy_mask=" + mask)).rejects.toThrow(
      /CHECK/i,
    );
  }
  for (const [i, column] of [
    "title",
    "author",
    "publisher",
    "isbn",
    "progress",
    "reading_seconds",
    "finished_at",
  ].entries()) {
    const bit = 1 << i;
    await expect(
      db.execute(`UPDATE local_reading_shares SET policy_mask=${127 - bit}, ${column}=1`),
    ).rejects.toThrow(/CHECK/i);
    await db.execute(`UPDATE local_reading_shares SET policy_mask=${bit}, ${column}=1`);
    await expect(db.execute("UPDATE local_reading_shares SET policy_mask=0")).rejects.toThrow(
      /CHECK/i,
    );
    await db.execute(`UPDATE local_reading_shares SET policy_mask=0, ${column}=NULL`);
  }
  await db.execute("UPDATE local_reading_shares SET policy_mask=127");
  await db.execute({
    sql: "INSERT INTO local_reading_excerpts(id,user_id,share_id,quote_text,note_text,visibility,created_at,updated_at) VALUES ('x','u','l',?,?,'public','now','now')",
    args: ["𠮷".repeat(300), "a".repeat(1000)],
  });
  for (const col of ["quote_text", "note_text"]) {
    await expect(
      db.execute(`UPDATE local_reading_excerpts SET ${col}=${col}||'x'`),
    ).rejects.toThrow(/CHECK/i);
  }
});

it("emits one change per action, skips parent counters and bulk rows, and isolates private notes", async () => {
  await seed();
  await db.execute(insertBubble());
  await db.executeMultiple(`
    UPDATE margin_bubbles SET replies_count=1,updated_at='later';
    INSERT INTO margin_bubble_replies(id,bubble_id,user_id,display_name,content_text,created_at)
      VALUES ('r','n','u','Reader','reply','now');
    UPDATE margin_bubbles SET note_text='edit';
    UPDATE mobile_streams SET bulk=1 WHERE id='s';
    UPDATE margin_bubbles SET note_text='bulk';
    DELETE FROM margin_bubble_replies;
    UPDATE mobile_streams SET bulk=0 WHERE id='s';
    UPDATE margin_bubbles SET visibility='private_self';
    DELETE FROM margin_bubbles;
  `);
  expect(
    (
      await db.execute(
        "SELECT stream_id,seq,entity_ref,op FROM mobile_changes ORDER BY stream_id DESC,seq",
      )
    ).rows.map((r) => [r.stream_id, r.seq, r.entity_ref, r.op]),
  ).toEqual([
    ["s", 1, "n", "upsert"],
    ["s", 2, "r", "upsert"],
    ["s", 3, "n", "upsert"],
    ["s", 4, "n", "delete"],
    ["p", 1, "n", "upsert"],
    ["p", 2, "n", "delete"],
  ]);
  expect(
    (await db.execute("SELECT shared_bubble_count FROM reading_chapters")).rows[0]
      ?.shared_bubble_count,
  ).toBe(0);
});

it("lets the caller replace a bulk edit with one reset while other streams keep advancing", async () => {
  await seed();
  await db.executeMultiple(`
    UPDATE mobile_streams SET bulk=1 WHERE id='s';
    UPDATE reading_books SET content_revision=content_revision+1;
    UPDATE reading_chapters SET title='Changed';
    ${insertBubble()};
    DELETE FROM margin_bubbles;
    ${share};
    UPDATE mobile_streams SET epoch=epoch+1 WHERE id='s';
    INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,op,created_at)
      SELECT id,head_seq+1,kind,scope_ref,'reset','now' FROM mobile_streams WHERE id='s';
    UPDATE mobile_streams SET bulk=0 WHERE id='s';
    UPDATE reading_chapters SET title='Final';
  `);
  expect(
    (await db.execute("SELECT stream_id,seq,op FROM mobile_changes ORDER BY stream_id,seq")).rows,
  ).toEqual([
    { stream_id: "p", seq: 1, op: "upsert" },
    { stream_id: "s", seq: 1, op: "reset" },
    { stream_id: "s", seq: 2, op: "upsert" },
  ]);
  expect(
    (await db.execute("SELECT epoch,head_seq FROM mobile_streams WHERE id='s'")).rows[0],
  ).toEqual({ epoch: 2, head_seq: 2 });
  expect((await db.execute("SELECT * FROM mobile_circle_feed")).rows).toHaveLength(0);
});

it("bounds the feed and excludes private notes", async () => {
  await seed();
  await db.execute(insertBubble("private_self"));
  expect((await db.execute("SELECT * FROM mobile_circle_feed")).rows).toHaveLength(0);
  await db.execute(`WITH RECURSIVE entries(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM entries WHERE i<8194)
    INSERT INTO mobile_circle_feed(kind,entity_ref,created_at) SELECT 'excerpt',i,'now' FROM entries`);
  expect(
    (
      await db.execute(
        "SELECT count(*) AS n,min(seq) AS first,max(seq) AS last FROM mobile_circle_feed",
      )
    ).rows[0],
  ).toEqual({ n: 8192, first: 3, last: 8194 });
});

it("rejects cross-account excerpts and marks withdrawn replies deleted in the owner's stream", async () => {
  await seed();
  await db.execute(share);
  await db.execute(
    "INSERT INTO users(id,username,password_hash,created_at) VALUES ('v','other','hash','now')",
  );
  const insert =
    "INSERT INTO local_reading_excerpts(id,user_id,share_id,quote_text,visibility,created_at,updated_at) VALUES ('x',?,'l','quote','public','now','now')";
  await expect(db.execute({ sql: insert, args: ["v"] })).rejects.toThrow(/FOREIGN KEY/i);
  await db.execute({ sql: insert, args: ["u"] });
  await db.executeMultiple(`
    INSERT INTO local_excerpt_replies VALUES ('r','x','v','body','now',NULL);
    UPDATE local_excerpt_replies SET deleted_at='later';
  `);
  expect(
    (
      await db.execute(
        "SELECT stream_id,op,root_ref FROM mobile_changes WHERE entity_ref='r' ORDER BY seq",
      )
    ).rows,
  ).toEqual([
    { stream_id: "p", op: "upsert", root_ref: "x" },
    { stream_id: "p", op: "delete", root_ref: "x" },
  ]);
});

it("round-trips all 65 tables, preserves FTS rowids, then resets each cursor once and resumes tracking", async () => {
  await seed();
  await db.execute(insertBubble());
  await db.execute(share);
  await db.executeMultiple(`
    INSERT INTO local_reading_excerpts(id,user_id,share_id,quote_text,note_text,visibility,created_at,updated_at)
      VALUES ('x','u','l','quote','note','public','now','now');
    INSERT INTO local_excerpt_reactions VALUES ('x','u','agree','now');
    INSERT INTO local_excerpt_replies VALUES ('reply','x','u','body','now',NULL);
    INSERT INTO mobile_mutation_receipts VALUES ('u','op','hash','{}','now');
    INSERT INTO mobile_session_codes VALUES ('code','u','phone','later',NULL,'now');
    INSERT INTO reading_time_days VALUES ('e',1,'[[0,10]]',10);
    INSERT INTO search_documents(rowid,doc_type,entity_id,visibility_scope,updated_at)
      VALUES (77,'work','w','public','now');
    INSERT INTO search_documents_fts(rowid,title_seg_tokens) VALUES (77,'verification');
    UPDATE mobile_streams SET epoch=7,bulk=1 WHERE id='p';
  `);
  const original = await dumpDatabase(db);
  expect(original.tables).toHaveLength(65);
  const archive = sanitizeSovereignDump(original, "2026-12-24");
  expect(JSON.stringify(archive)).not.toContain("mobile_session_codes");
  const dir = await mkdtemp(join(tmpdir(), "mobile-0015-"));
  const bundleDir = join(dir, "bundle");
  const mediaDir = join(dir, "media");
  const databaseUrl = "file:" + join(dir, "restored.db").replaceAll("\\", "/");
  try {
    await mkdir(mediaDir);
    const { manifest } = await writeDisasterBundle({ client: db, bundleDir, mediaDir });
    expect(manifest.tables).toHaveLength(65);
    const report = await restoreDisasterBundle({
      bundleDir,
      databaseUrl,
      mediaDir: join(dir, "out"),
    });
    expect(report.errors).toEqual([]);
    expect(report).toMatchObject({
      ok: true,
      expectedTables: 65,
      fkViolations: 0,
      ftsAvailable: true,
    });
    const target = createLibsqlClient({ url: databaseUrl });
    try {
      const restored = await dumpDatabase(target);
      for (const table of original.tables) {
        const rows = restored.tables.find((t) => t.name === table.name)?.rows;
        if (table.name === "mobile_streams") {
          for (const row of table.rows)
            expect(rows).toContainEqual({
              ...row,
              epoch: Number(row.epoch) + 1,
              bulk: 0,
              head_seq: Number(row.head_seq) + 1,
              floor_seq: Number(row.head_seq) + 1,
            });
        } else if (table.name === "mobile_changes") {
          expect(rows).toHaveLength(table.rows.length + 2);
          expect(rows).toEqual(expect.arrayContaining(table.rows));
          expect(
            rows
              ?.filter((r) => r.op === "reset")
              .map((r) => r.stream_id)
              .sort(),
          ).toEqual(["p", "s"]);
        } else expect(rows, table.name).toEqual(table.rows);
      }
      await target.execute("UPDATE margin_bubbles SET note_text='restored'");
      expect(
        (
          await target.execute(
            "SELECT op FROM mobile_changes WHERE stream_id='s' ORDER BY seq DESC LIMIT 1",
          )
        ).rows[0]?.op,
      ).toBe("upsert");
    } finally {
      target.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined);
  }
});

it("counts only live shared notes through withdrawal, restoration, insertion and removal", async () => {
  await seed();
  const count = async () =>
    (await db.execute("SELECT shared_bubble_count FROM reading_chapters")).rows[0]
      ?.shared_bubble_count;
  await db.execute(insertBubble());
  expect(await count()).toBe(1);
  await db.execute("UPDATE margin_bubbles SET note_text='[批注已撤回]'");
  expect(await count()).toBe(0);
  const migration = await readFile(
    join(DEFAULT_MIGRATIONS_DIR, "0015_mobile_reading_and_sync.sql"),
    "utf8",
  );
  const backfill = splitMigrationStatements(migration).find((sql) =>
    sql.startsWith("UPDATE reading_chapters SET shared_bubble_count"),
  );
  await db.execute("UPDATE reading_chapters SET shared_bubble_count=42");
  await db.execute(backfill!);
  expect(await count()).toBe(0);
  await db.execute("UPDATE margin_bubbles SET note_text='restored'");
  expect(await count()).toBe(1);
  await db.execute("DELETE FROM margin_bubbles");
  await db.execute(
    insertBubble()
      .replace("quote_exact,", "quote_exact,note_text,")
      .replace("'text',", "'text','[批注已撤回]',"),
  );
  expect(await count()).toBe(0);
  await db.execute("DELETE FROM margin_bubbles");
  expect(await count()).toBe(0);
});
