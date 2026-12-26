import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type LibsqlClient } from "../packages/db/src/client";
import { migrate } from "../packages/db/src/migrate";
import { verifyPassword } from "../apps/web/src/server/auth/password";
import { scopeWorkskinCss } from "../apps/web/src/lib/server/workskin-sandbox";
import {
  assertResetAllowed,
  assertSeedAllowed,
  SEED_DEMO_PASSWORD,
  seedLocalDatabase,
  type SeedLocalSummary,
} from "../apps/web/scripts/seed-local";

/**
 * P2 seed-local acceptance tests. The fixture must be complete enough for the
 * P2 queries (works, blind reviews, reading, salon) and strictly idempotent.
 */

const FIXED_NOW = new Date("2026-05-01T12:00:00.000Z");

const EXPECTED_COUNTS: Readonly<Record<string, number>> = {
  users: 5,
  invite_codes: 2,
  authors: 5,
  works: 6,
  work_chapters: 3,
  work_authors: 9,
  work_revisions: 3,
  work_marks: 4,
  comments: 3,
  work_drafts: 1,
  events: 2,
  event_tracks: 2,
  event_judges: 2,
  event_submissions: 2,
  reviews: 2,
  askbox_items: 2,
  reading_books: 2,
  reading_chapters: 3,
  reading_enrollments: 1,
  reading_essays: 2,
  salon_posts: 2,
  salon_replies: 1,
  site_settings: 5,
};

const SEEDED_TABLES = Object.keys(EXPECTED_COUNTS);

const ULID_LIKE = /^[0-9A-HJKMNP-TV-Z]{26}$/i;

let tempDir: string;
let client: LibsqlClient;
let firstSummary: SeedLocalSummary;

async function query(
  sql: string,
  args: ReadonlyArray<string | number | null> = [],
): Promise<Array<Record<string, unknown>>> {
  const result = await client.execute({ sql, args: [...args] });
  return result.rows.map((row) => ({ ...row }));
}

async function countAll(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of SEEDED_TABLES) {
    const rows = await query(`SELECT COUNT(*) AS count FROM ${table}`);
    counts[table] = Number(rows[0]?.["count"]);
  }
  return counts;
}

async function scalar(
  sql: string,
  args: ReadonlyArray<string | number | null> = [],
): Promise<unknown> {
  const rows = await query(sql, args);
  return rows[0]?.["value"];
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "powlshaw-p2-seed-"));
  const dbPath = join(tempDir, "seed.db").replaceAll("\\", "/");
  const handle = await createDatabase({ url: `file:${dbPath}` });
  client = handle.client;
  await migrate(client);
  firstSummary = await seedLocalDatabase(client, { now: FIXED_NOW });
});

/**
 * libSQL's native sqlite handle on Windows is released only when the process
 * exits, so an immediate recursive delete fails with EPERM. Hand the directory
 * to a detached helper that retries after this worker is gone.
 */
function removeTempDirWhenProcessExits(directory: string): void {
  try {
    rmSync(directory, { recursive: true, force: true });
    return;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
    if (code !== "EPERM") throw error;
  }

  const cleanupScript = [
    'const { rmSync } = require("node:fs");',
    "let attempts = 0;",
    "const timer = setInterval(() => {",
    "  try {",
    "    rmSync(process.argv[1], { recursive: true, force: true });",
    "    clearInterval(timer);",
    "  } catch {",
    "    if (++attempts >= 40) clearInterval(timer);",
    "  }",
    "}, 250);",
  ].join("\n");

  spawn(process.execPath, ["-e", cleanupScript, directory], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  }).unref();
}

afterAll(() => {
  client.close();
  removeTempDirWhenProcessExits(tempDir);
});

describe("seedLocalDatabase", () => {
  it("writes the deterministic fixture counts", async () => {
    expect(firstSummary.reset).toBe(false);
    expect(firstSummary.seededAt).toBe(FIXED_NOW.toISOString());
    expect(firstSummary.counts).toEqual(EXPECTED_COUNTS);
    expect(firstSummary.totalRows).toBe(69);
    expect(await countAll()).toEqual(EXPECTED_COUNTS);
  });

  it("seeds the five role/status users and hashes the demo password at runtime", async () => {
    const users = await query(
      "SELECT username, role, status, require_pre_review, is_active FROM users ORDER BY username",
    );
    expect(users.map((row) => row["username"])).toEqual([
      "admin",
      "curator",
      "lin",
      "muted",
      "shen",
    ]);
    expect(users.find((row) => row["username"] === "admin")?.["role"]).toBe("admin");
    expect(users.find((row) => row["username"] === "curator")?.["role"]).toBe("curator");
    expect(users.find((row) => row["username"] === "muted")).toMatchObject({
      role: "member",
      status: "deactivated",
      is_active: 0,
    });
    expect(users.every((row) => row["require_pre_review"] === 0)).toBe(true);

    const hash = await scalar("SELECT password_hash AS value FROM users WHERE username = ?", [
      "lin",
    ]);
    expect(typeof hash).toBe("string");
    expect(String(hash).startsWith("scrypt$")).toBe(true);
    expect(String(hash)).not.toContain(SEED_DEMO_PASSWORD);
    await expect(verifyPassword(String(hash), SEED_DEMO_PASSWORD)).resolves.toBe(true);
    await expect(verifyPassword(String(hash), "wrong-password")).resolves.toBe(false);
  });

  it("seeds five authors with claim and visibility variants", async () => {
    const authors = await query(
      "SELECT slug, claimed_by_user_id, is_claimable, link_visibility FROM authors ORDER BY slug",
    );
    expect(authors.map((row) => row["slug"])).toEqual([
      "guest-pen",
      "lin",
      "lin-alias",
      "old-pen",
      "shen",
    ]);
    expect(authors.find((row) => row["slug"] === "lin-alias")?.["link_visibility"]).toBe(
      "strictly_isolated",
    );
    expect(authors.find((row) => row["slug"] === "lin")?.["claimed_by_user_id"]).not.toBeNull();
    expect(authors.find((row) => row["slug"] === "guest-pen")).toMatchObject({
      claimed_by_user_id: null,
      is_claimable: 1,
    });
  });

  it("seeds open events with legacy sealed submissions, tracks, judges and submissions", async () => {
    const events = await query(
      "SELECT slug, status, category, blind_release_mode FROM events ORDER BY slug",
    );
    expect(events).toEqual([
      {
        slug: "spring-2026",
        status: "writing",
        category: "powlshaw_main",
        blind_release_mode: "immediate",
      },
      {
        slug: "winter-2025",
        status: "archived",
        category: "special_event",
        blind_release_mode: "immediate",
      },
    ]);
    expect((await query("SELECT id FROM event_tracks")).length).toBe(2);
    expect((await query("SELECT id FROM event_judges")).length).toBe(2);
    expect((await query("SELECT id FROM event_submissions")).length).toBe(2);
  });

  it("keeps the free-signature review anonymous while the bound review has a judge", async () => {
    const reviews = await query(
      "SELECT judge_id, judge_display_name, reviewer_user_id, pass_vote, submission_id FROM reviews",
    );
    const bound = reviews.find((row) => row["judge_id"] !== null);
    const free = reviews.find((row) => row["judge_id"] === null);

    expect(bound?.judge_display_name).toBe("青梧");
    expect(bound?.reviewer_user_id).not.toBeNull();
    expect(bound?.pass_vote).toBe("pass");

    expect(free?.judge_display_name).toBe("白露");
    expect(free?.reviewer_user_id).not.toBeNull();
    expect(free?.pass_vote).toBeNull();

    expect(free?.submission_id).toBe(bound?.submission_id);
    expect(free?.submission_id).not.toBeNull();
  });

  it("seeds six works covering every visibility state", async () => {
    const works = await query(
      "SELECT slug, visibility, structure_mode, initial_published_at FROM works ORDER BY slug",
    );
    expect(works).toHaveLength(6);
    expect(works.map((row) => row["visibility"]).sort()).toEqual([
      "draft",
      "members_only",
      "published",
      "published",
      "published",
      "submitted_sealed",
    ]);

    const multiChapter = works.find((row) => row["slug"] === "tide-ledger");
    expect(multiChapter?.structure_mode).toBe("multi_chapter");
    const chapters = await query(
      `SELECT visibility FROM work_chapters
       WHERE work_id = (SELECT id FROM works WHERE slug = 'tide-ledger')
       ORDER BY sort_order`,
    );
    expect(chapters.map((row) => row["visibility"])).toEqual([
      "published",
      "members_only",
      "draft",
    ]);

    const published = works.filter((row) => row["visibility"] === "published");
    expect(published.every((row) => typeof row["initial_published_at"] === "string")).toBe(true);
  });

  it("seeds a sealed work with an immutable slug and unrevealed stage aliases", async () => {
    const sealed = await query(
      "SELECT id, slug, visibility, initial_published_at FROM works WHERE visibility = 'submitted_sealed'",
    );
    expect(sealed).toHaveLength(1);
    const row = sealed[0];
    expect(row?.["slug"]).toBe("sealed-letter-07");
    expect(row?.["slug"]).not.toMatch(ULID_LIKE);
    expect(typeof row?.["initial_published_at"]).toBe("string");
    expect(row?.["initial_published_at"]).not.toBeNull();

    const aliases = await query(
      `SELECT stage_alias_code, is_revealed FROM work_authors
       WHERE work_id = (SELECT id FROM works WHERE slug = 'sealed-letter-07')`,
    );
    expect(aliases).toHaveLength(3);
    expect(aliases.every((alias) => alias["is_revealed"] === 0)).toBe(true);
    expect(aliases.map((alias) => alias["stage_alias_code"]).sort()).toEqual([
      "STAGE-11",
      "STAGE-12",
      "STAGE-13",
    ]);
  });

  it("compiles the authored skin through scopeWorkskinCss without fixed positioning", async () => {
    const works = await query(
      `SELECT id, slug, raw_custom_css, compiled_scoped_css, typography_config_json
       FROM works WHERE slug = 'lanterns-at-dawn'`,
    );
    const work = works[0];
    expect(work).toBeDefined();
    if (work === undefined) throw new Error("lanterns-at-dawn was not seeded");

    const typography = JSON.parse(String(work["typography_config_json"])) as {
      shareCustomCssSource?: boolean;
    };
    expect(typography.shareCustomCssSource).toBe(true);

    const compiled = scopeWorkskinCss(String(work["raw_custom_css"]), {
      workId: String(work["id"]),
      workSlug: String(work["slug"]),
    }).css;
    expect(compiled).toContain(".work-skin-canvas");
    // D48/D54: artist notes never ride along in the compiled artifact; the
    // opt-in raw source drawer keeps them for the author.
    expect(compiled).not.toContain("作者手记");
    expect(String(work["raw_custom_css"])).toContain("作者手记");
    expect(compiled).not.toMatch(/position\s*:\s*fixed/i);
    expect(compiled).toBe(String(work["compiled_scoped_css"]));
  });

  it("seeds comments including a reply and a soft-deleted row", async () => {
    const comments = await query(
      "SELECT parent_comment_id, deleted_at FROM comments ORDER BY created_at",
    );
    expect(comments).toHaveLength(3);
    expect(comments.filter((row) => row["parent_comment_id"] !== null)).toHaveLength(1);
    expect(comments.filter((row) => row["deleted_at"] !== null)).toHaveLength(1);
  });

  it("seeds public and members-only salon posts referencing works", async () => {
    const posts = await query(
      "SELECT visibility, referenced_work_ids_json FROM salon_posts ORDER BY visibility",
    );
    expect(posts.map((row) => row["visibility"])).toEqual(["members_only", "public"]);
    for (const post of posts) {
      const referenced = JSON.parse(String(post["referenced_work_ids_json"])) as unknown[];
      expect(referenced).toHaveLength(1);
    }
    expect(await scalar("SELECT COUNT(*) AS value FROM salon_replies")).toBe(1);
  });

  it("seeds reading books, a taken-down book and public/members-only essays", async () => {
    const books = await query("SELECT slug, status FROM reading_books ORDER BY slug");
    expect(books).toEqual([
      { slug: "shared-morning", status: "active" },
      { slug: "withdrawn-reader", status: "taken_down" },
    ]);
    expect(
      await scalar("SELECT COUNT(*) AS value FROM reading_chapters WHERE book_id = ?", [
        "b1b1b1b1-b1b1-4b1b-8b1b-000000000001",
      ]),
    ).toBe(2);

    const essays = await query("SELECT visibility FROM reading_essays ORDER BY visibility");
    expect(essays.map((row) => row["visibility"])).toEqual(["members_only", "public"]);
  });

  it("seeds askbox answers in public and held states", async () => {
    const items = await query("SELECT status, answer_markdown FROM askbox_items ORDER BY status");
    expect(items.map((row) => row["status"])).toEqual(["answered_held", "answered_public"]);
    expect(items.every((row) => typeof row["answer_markdown"] === "string")).toBe(true);
  });

  it("is idempotent: a second run keeps identical counts and no duplicate usernames", async () => {
    const before = await countAll();
    const second = await seedLocalDatabase(client, { now: FIXED_NOW });

    expect(second.counts).toEqual(EXPECTED_COUNTS);
    expect(second.totalRows).toBe(69);
    expect(await countAll()).toEqual(before);

    const duplicates = await query(
      "SELECT username, COUNT(*) AS count FROM users GROUP BY username HAVING COUNT(*) > 1",
    );
    expect(duplicates).toEqual([]);
    expect(await scalar("SELECT COUNT(DISTINCT username) AS value FROM users")).toBe(5);
  });

  it("does not clobber unrelated site_settings keys on a non-reset run", async () => {
    await client.execute({
      sql: "INSERT INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)",
      args: ["test.unrelated.key", '{"kept":true}', FIXED_NOW.toISOString()],
    });

    await seedLocalDatabase(client, { now: FIXED_NOW });
    expect(
      await scalar("SELECT value_json AS value FROM site_settings WHERE key = ?", [
        "test.unrelated.key",
      ]),
    ).toBe('{"kept":true}');

    await client.execute({
      sql: "DELETE FROM site_settings WHERE key = ?",
      args: ["test.unrelated.key"],
    });
    expect(await countAll()).toEqual(EXPECTED_COUNTS);
  });

  it("--reset empties the database and reseeds it without FK errors", async () => {
    await client.execute({
      sql: "INSERT INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)",
      args: ["test.reset.sentinel", "true", FIXED_NOW.toISOString()],
    });
    expect(
      await scalar("SELECT COUNT(*) AS value FROM site_settings WHERE key LIKE 'test.reset.%'"),
    ).toBe(1);

    const summary = await seedLocalDatabase(client, { reset: true, now: FIXED_NOW });
    expect(summary.reset).toBe(true);
    expect(summary.counts).toEqual(EXPECTED_COUNTS);
    expect(summary.totalRows).toBe(69);
    expect(await countAll()).toEqual(EXPECTED_COUNTS);
    expect(
      await scalar("SELECT COUNT(*) AS value FROM site_settings WHERE key LIKE 'test.reset.%'"),
    ).toBe(0);
    expect(await query("PRAGMA foreign_key_check")).toEqual([]);

    const integrity = await query("PRAGMA integrity_check");
    expect(integrity[0]?.["integrity_check"]).toBe("ok");
  });

  it("refuses --reset for every non-local database", () => {
    expect(() => assertResetAllowed("libsql://powlshaw.example.turso.io", true)).toThrow(/--reset/);
    expect(() => assertResetAllowed("https://powlshaw.example.turso.io", true)).toThrow();
    expect(() => assertResetAllowed("file:/tmp/powlshaw-local.db", true)).not.toThrow();
    expect(() => assertResetAllowed(":memory:", true)).not.toThrow();
    expect(() => assertResetAllowed("libsql://powlshaw.example.turso.io", false)).not.toThrow();
  });

  it("refuses production seeding even for a local file", () => {
    expect(() =>
      assertSeedAllowed("file:/tmp/powlshaw-local.db", {
        reset: false,
        allowRemote: false,
        nodeEnv: "production",
      }),
    ).toThrow(/production/);
    expect(() =>
      assertSeedAllowed("libsql://powlshaw.example.turso.io", {
        reset: false,
        allowRemote: false,
      }),
    ).toThrow(/--allow-remote/);
    expect(() =>
      assertSeedAllowed("libsql://powlshaw.example.turso.io", {
        reset: true,
        allowRemote: true,
      }),
    ).toThrow(/--reset/);
  });
});
