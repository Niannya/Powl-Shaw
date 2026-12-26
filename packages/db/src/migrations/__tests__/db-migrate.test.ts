import { copyFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DEFAULT_MIGRATIONS_DIR, migrate } from "../../migrate";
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
 * leave the 65-table schema (including FTS5) behind on an empty database.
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
      "0006_track_history.sql",
      "0007_remove_review_classification.sql",
      "0008_askbox.sql",
      "0009_nested_replies.sql",
      "0010_reading_bookmarks.sql",
      "0011_admin_audit_logs.sql",
      "0012_performance_indexes.sql",
      "0013_salon_pinning_collections_reading_resume.sql",
      "0014_turso_indexes_and_reading_time.sql",
      "0015_mobile_reading_and_sync.sql",
      "0016_mobile_native_v3.sql",
      "0017_mobile_read_paths.sql",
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
      const businessTables = names.filter(
        (name) =>
          name !== "__powlshaw_migrations" &&
          !name.startsWith("sqlite_") &&
          !name.startsWith("search_documents_fts_"),
      );
      expect(businessTables.length).toBe(65);
      expect(
        (await client.execute("PRAGMA table_info(reviews)")).rows.map((row) => row.name),
      ).not.toContain("is_long_review");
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

it("upgrades a populated 0004 database once without disclosing an old manuscript or altering its URL", async () => {
  const old = await mkdtemp(join(tmpdir(), "powlshaw-v6-upgrade-"));
  tempDirs.push(old);
  for (const name of await readdir(DEFAULT_MIGRATIONS_DIR)) {
    if (/^000[0-4]_.*\.sql$/.test(name))
      await copyFile(join(DEFAULT_MIGRATIONS_DIR, name), join(old, name));
  }
  const client = createLibsqlClient({ url: await tempDatabaseUrl() });
  try {
    expect(await migrate(client, old)).toHaveLength(5);
    await client.execute(
      "INSERT INTO users(id,username,password_hash,role,created_at) VALUES ('u1','legacy-editor','fixture','curator','2025-01-01'),('u2','legacy-member','fixture','member','2025-01-02')",
    );
    await client.execute(
      "INSERT INTO authors(id,slug,display_name,claimed_by_user_id,created_at) VALUES ('a1','old-pen','青江','u2','2025-01-02')",
    );
    await client.execute(
      "INSERT INTO works(id,slug,title,visibility,created_at) VALUES ('w1','old-address','旧信','submitted_sealed','2025-01-02')",
    );
    await client.execute(
      "INSERT INTO events(id,slug,title,status,category,created_at) VALUES ('e1','old-festival','春','writing','special_event','2025-01-02')",
    );
    await client.execute("UPDATE authors SET askbox_allow_anonymous=0 WHERE id='a1'");
    await client.execute(
      "INSERT INTO askbox_mutes(author_id,muted_user_id,created_at) VALUES('a1','u1','2025-01-03')",
    );
    await client.execute(
      "INSERT INTO askbox_items(id,scope_type,target_author_id,sender_user_id,question_text,created_at) VALUES('prior','author_room','a1','u1','你好','2025-01-03')",
    );
    await client.executeMultiple(`
      INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) VALUES ('web','u1','token','later','now');
      INSERT INTO reading_books(id,slug,title,book_author,copyright_basis,uploaded_by_id,created_at)
        VALUES ('b','book','Book','Author','licensed','u1','now');
      INSERT INTO reading_chapters(id,book_id,chapter_index,title,sanitized_html)
        VALUES ('c','b',1,'Chapter','text');
      INSERT INTO margin_bubbles(id,target_type,target_id,user_id,display_name,quote_exact,visibility,created_at,updated_at)
        VALUES ('one','book_chapter','c','u1','Reader','text','co_reading_shared','now','now'),
               ('two','book_chapter','c','u1','Reader','text','private_self','now','now');
    `);
    expect(await migrate(client)).toEqual([
      "0005_admin_rewrite.sql",
      "0006_track_history.sql",
      "0007_remove_review_classification.sql",
      "0008_askbox.sql",
      "0009_nested_replies.sql",
      "0010_reading_bookmarks.sql",
      "0011_admin_audit_logs.sql",
      "0012_performance_indexes.sql",
      "0013_salon_pinning_collections_reading_resume.sql",
      "0014_turso_indexes_and_reading_time.sql",
      "0015_mobile_reading_and_sync.sql",
      "0016_mobile_native_v3.sql",
      "0017_mobile_read_paths.sql",
    ]);
    expect(
      (await client.execute("SELECT session_kind,parent_session_id FROM sessions WHERE id='web'"))
        .rows[0],
    ).toEqual({ session_kind: "web", parent_session_id: null });
    expect(
      (await client.execute("SELECT shared_bubble_count FROM reading_chapters WHERE id='c'"))
        .rows[0]?.shared_bubble_count,
    ).toBe(1);
    expect(
      (await client.execute("PRAGMA table_info(works)")).rows.map((row) => row.name),
    ).toContain("folio_pinned");
    expect(
      (await client.execute("PRAGMA table_info(salon_posts)")).rows.map((row) => row.name),
    ).toContain("collection_notes_json");
    expect(
      (await client.execute("PRAGMA table_info(reading_enrollments)")).rows.map((row) => row.name),
    ).toEqual(
      expect.arrayContaining([
        "current_chapter_index",
        "current_scroll_paragraph",
        "current_scroll_ratio",
        "last_read_at",
        "reading_seconds",
        "reading_time_through",
      ]),
    );
    expect(
      (await client.execute("SELECT slug,visibility,folio_listed FROM works")).rows[0],
    ).toMatchObject({ slug: "old-address", visibility: "submitted_sealed", folio_listed: 0 });
    expect(
      (await client.execute("SELECT profile_nickname,public_profile_slug FROM users WHERE id='u2'"))
        .rows[0],
    ).toMatchObject({
      profile_nickname: "青江",
      public_profile_slug: expect.stringMatching(/^[a-f0-9]{8}$/),
    });
    expect(
      (
        await client.execute(
          "SELECT recipient_user_id,group_ref,is_listed FROM askbox_items WHERE id='prior'",
        )
      ).rows[0],
    ).toMatchObject({ recipient_user_id: "u2", group_ref: null, is_listed: 0 });
    expect(
      (await client.execute("SELECT askbox_anonymous FROM users WHERE id='u2'")).rows[0]?.[
        "askbox_anonymous"
      ],
    ).toBe(0);
    expect(
      (await client.execute("SELECT owner_user_id FROM askbox_mutes")).rows[0]?.["owner_user_id"],
    ).toBe("u2");
    expect((await client.execute("SELECT intake_open FROM events")).rows[0]?.["intake_open"]).toBe(
      1,
    );
    expect(
      (await client.execute("SELECT grant_key FROM user_grants ORDER BY grant_key")).rows.map(
        (row) => row["grant_key"],
      ),
    ).toEqual(["content", "events"]);
    await client.execute("DELETE FROM user_grants WHERE grant_key='events'");
    expect(await migrate(client)).toEqual([]);
    expect((await client.execute("SELECT grant_key FROM user_grants")).rows).toHaveLength(1);
    expect((await client.execute("PRAGMA foreign_key_check")).rows).toHaveLength(0);
  } finally {
    client.close();
  }
});
