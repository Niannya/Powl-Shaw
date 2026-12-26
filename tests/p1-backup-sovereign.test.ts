import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TABLE_NAMES } from "@powlshaw/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemoryDatabase, migrate, type DatabaseHandle } from "../packages/db/src/index.js";
import {
  SOVEREIGN_FORMAT,
  SOVEREIGN_FORMAT_VERSION,
  dumpDatabase,
  sanitizeSovereignDump,
  writeSovereignArchive,
  type DatabaseDump,
} from "../apps/web/src/server/backup/bundle";

import { seedWork } from "./helpers/p2-db";

const now = "2026-01-01T00:00:00.000Z";

describe("sovereign cultural archive (01 §4 R8)", () => {
  it("strips identity columns, sessions and private drawers from a dump", () => {
    const dump: DatabaseDump = {
      formatVersion: 1,
      capturedAt: now,
      tables: [
        {
          name: "users",
          rows: [
            {
              id: "u1",
              username: "one",
              password_hash: "secret-hash",
              profile_nickname: "公开昵称",
              public_profile_slug: "pub-u1",
              profile_hidden_author_ids_json: '["a-hidden"]',
              profile_hidden_work_ids_json: '["w-hidden"]',
              profile_merged_slugs_json: '["old-slug"]',
            },
          ],
        },
        { name: "sessions", rows: [{ id: "s1", user_id: "u1", token_hash: "token" }] },
        { name: "reading_enrollments", rows: [{ id: "re1", book_id: "b1", user_id: "u1" }] },
        {
          name: "authors",
          rows: [{ id: "a1", display_name: "A", claimed_by_user_id: "u1" }],
        },
        {
          name: "reviews",
          rows: [
            {
              id: "r1",
              judge_display_name: "守夜人",
              reviewer_user_id: "u1",
              body_markdown: "评议",
            },
          ],
        },
        {
          name: "event_match_votes",
          rows: [{ id: "v1", voter_user_id: "u1", choice: "a" }],
        },
        {
          name: "media_assets",
          rows: [
            { id: "m1", owner_type: "work", file_name: "a.webp" },
            { id: "m2", owner_type: "private_drawer", file_name: "draft.webp" },
          ],
        },
      ],
    };

    const archive = sanitizeSovereignDump(dump, "20261205");
    expect(archive.format).toBe(SOVEREIGN_FORMAT);
    expect(archive.formatVersion).toBe(SOVEREIGN_FORMAT_VERSION);
    expect(archive.dateKey).toBe("20261205");
    expect(archive.capturedAt).toBe(now);

    const tables = new Map(archive.tables.map((table) => [table.name, table.rows]));
    expect(tables.has("sessions")).toBe(false);
    expect(tables.has("reading_enrollments")).toBe(false);
    expect(tables.get("users")).toEqual([
      { id: "u1", profile_nickname: "公开昵称", public_profile_slug: "pub-u1" },
    ]);
    expect(tables.get("authors")).toEqual([{ id: "a1", display_name: "A" }]);
    expect(tables.get("reviews")).toEqual([
      { id: "r1", judge_display_name: "守夜人", body_markdown: "评议" },
    ]);
    expect(tables.get("event_match_votes")).toEqual([{ id: "v1", choice: "a" }]);
    expect(tables.get("media_assets")).toEqual([
      { id: "m1", owner_type: "work", file_name: "a.webp" },
    ]);
  });

  it("keeps operational grant and intake records only in the full backup", () => {
    const dump: DatabaseDump = {
      formatVersion: 1,
      capturedAt: now,
      tables: [
        {
          name: "users",
          rows: [{ id: "u", role: "member", management_grants_json: "private-grants" }],
        },
        { name: "events", rows: [{ slug: "edition", management_members_json: "private-editors" }] },
        {
          name: "event_submissions",
          rows: [
            {
              work_id: "w",
              intake_operator_user_id: "operator",
              intake_idempotency_key: "mail-batch",
              intake_content_hash: "mail-digest",
            },
          ],
        },
      ],
    };
    const archive = sanitizeSovereignDump(dump, "20261212");
    expect(archive.tables.map((table) => table.rows)).toEqual([
      [{ id: "u", role: "member" }],
      [{ slug: "edition" }],
      [{ work_id: "w" }],
    ]);
    expect(dump.tables[2]?.rows[0]?.["intake_operator_user_id"]).toBe("operator");
  });

  it("keeps drafts, private snapshots, claim evidence and hidden identities in disaster recovery only", () => {
    const open = {
      visibility: "published",
      typography_config_json: '{"shareCustomCssSource":true}',
    };
    const dump: DatabaseDump = {
      formatVersion: 1,
      capturedAt: now,
      tables: [
        {
          name: "work_chapters",
          rows: [
            { work_id: "d", visibility: "published", content_html: "secret parent" },
            { work_id: "o", visibility: "published", content_html: "secret dormant" },
            { work_id: "p", visibility: "draft", content_html: "secret chapter" },
            { work_id: "p", visibility: "published", content_html: "chapter" },
          ],
        },
        {
          name: "works",
          rows: [
            { id: "d", visibility: "draft", content_html: "secret draft" },
            { id: "p", visibility: "published", raw_custom_css: "secret css" },
            { id: "b", ...open, raw_custom_css: "shared legacy css" },
            { id: "o", structure_mode: "single", ...open, raw_custom_css: "shared" },
          ],
        },
        {
          name: "work_authors",
          rows: [
            { work_id: "d", is_revealed: 1, coauthor_postscript_md: "secret draft postscript" },
            { work_id: "b", is_revealed: 0, author_id: "secret identity" },
            {
              work_id: "b",
              is_revealed: 0,
              stage_alias_code: "secret alias",
              author_id: "claimed",
            },
          ],
        },
        {
          name: "authors",
          rows: [
            { id: "claimed", claimed_by_user_id: "secret user", display_name: "公开笔名" },
            { id: "secret identity", claimed_by_user_id: null, display_name: "secret pen" },
          ],
        },
        {
          name: "work_revisions",
          rows: [
            { work_id: "p", snapshot_html: "secret old draft", editor_user_id: "secret editor" },
            { work_id: "d", snapshot_raw_custom_css: "secret snapshot" },
          ],
        },
        { name: "review_postscripts", rows: [{ review_id: "r", user_id: "secret user" }] },
        { name: "pen_name_claims", rows: [{ proof_note: "secret proof" }] },
        {
          name: "media_assets",
          rows: [
            { owner_type: "work", owner_id: "d", scope: "draft_only", file_name: "secret image" },
          ],
        },
      ],
    };
    const original = structuredClone(dump);
    const result = sanitizeSovereignDump(dump, "20261220");
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(JSON.stringify(result)).toContain("shared legacy css");
    expect(result.tables[2]?.rows).toEqual([{ work_id: "b", author_id: "claimed" }]);
    expect(result.tables[0]?.rows).toEqual([
      { work_id: "p", visibility: "published", content_html: "chapter" },
    ]);
    expect(result.tables[1]?.rows).toHaveLength(3);
    expect(dump).toEqual(original);
  });

  it("filters out non-public, soft-deleted, and taken-down target rows from public archive", () => {
    const dump: DatabaseDump = {
      formatVersion: 1,
      capturedAt: now,
      tables: [
        {
          name: "works",
          rows: [
            { id: "w-pub", visibility: "published" },
            { id: "w-mem", visibility: "members_only" },
          ],
        },
        {
          name: "reading_books",
          rows: [
            { id: "b-live", status: "active", taken_down_at: null, deleted_at: null },
            { id: "b-down", status: "taken_down", taken_down_at: now, deleted_at: null },
            { id: "b-flagged", status: "active", taken_down_at: now, deleted_at: null },
          ],
        },
        {
          name: "reading_chapters",
          rows: [
            { id: "rc-live", book_id: "b-live" },
            { id: "rc-down", book_id: "b-down" },
            { id: "rc-flagged", book_id: "b-flagged" },
          ],
        },
        {
          name: "reading_essays",
          rows: [
            { id: "e-pub", book_id: "b-live", visibility: "public" },
            { id: "e-mem", book_id: "b-live", visibility: "members_only" },
            { id: "e-down", book_id: "b-down", visibility: "public" },
          ],
        },
        {
          name: "salon_posts",
          rows: [
            { id: "sp-pub", visibility: "public", deleted_at: null },
            { id: "sp-mem", visibility: "members_only", deleted_at: null },
            { id: "sp-del", visibility: "public", deleted_at: now },
          ],
        },
        {
          name: "salon_replies",
          rows: [
            { id: "sr-pub", post_id: "sp-pub" },
            { id: "sr-mem", post_id: "sp-mem" },
          ],
        },
        {
          name: "events",
          rows: [
            { id: "ev-live", slug: "live-ev", taken_down_at: null },
            { id: "ev-down", slug: "down-ev", taken_down_at: now },
          ],
        },
        {
          name: "event_tracks",
          rows: [
            { id: "tr-live", event_id: "ev-live" },
            { id: "tr-down", event_id: "ev-down" },
          ],
        },
        {
          name: "event_submissions",
          rows: [
            { id: "sub-live", event_id: "ev-live", work_id: "w-pub" },
            { id: "sub-private", event_id: "ev-live", work_id: "w-mem" },
            { id: "sub-down", event_id: "ev-down" },
          ],
        },
        {
          name: "reviews",
          rows: [
            { id: "r-live", event_id: "ev-live", deleted_at: null },
            { id: "r-private", event_id: "ev-live", submission_id: "sub-private" },
            { id: "r-del", event_id: "ev-live", deleted_at: now },
            { id: "r-down", event_id: "ev-down", deleted_at: null },
          ],
        },
        {
          name: "review_postscripts",
          rows: [
            { id: "rp-live", review_id: "r-live", content_text: "公开附言" },
            { id: "rp-private", review_id: "r-private", content_text: "private" },
            { id: "rp-del", review_id: "r-del", content_text: "已删评议附言" },
          ],
        },
        {
          name: "review_seconds",
          rows: [
            { review_id: "r-live", judge_id: "j1" },
            { review_id: "r-del", judge_id: "j1" },
          ],
        },
        {
          name: "review_citations",
          rows: [
            { id: "rcit-ok", from_review_id: "r-live", to_review_id: "r-live" },
            { id: "rcit-del", from_review_id: "r-live", to_review_id: "r-del" },
          ],
        },
        {
          name: "comments",
          rows: [
            {
              id: "c-anon",
              work_id: "w-pub",
              user_id: "u1",
              author_id: "a1",
              is_work_author_anon: 1,
              deleted_at: null,
            },
            {
              id: "c-mem",
              work_id: "w-mem",
              user_id: "u1",
              is_work_author_anon: 0,
              deleted_at: null,
            },
            {
              id: "c-del",
              work_id: "w-pub",
              user_id: "u1",
              is_work_author_anon: 0,
              deleted_at: now,
            },
          ],
        },
        {
          name: "margin_bubbles",
          rows: [
            {
              id: "mb-ok",
              target_type: "book_chapter",
              target_id: "rc-live",
              visibility: "co_reading_shared",
            },
            {
              id: "mb-down",
              target_type: "book_chapter",
              target_id: "rc-down",
              visibility: "co_reading_shared",
            },
            {
              id: "mb-mem",
              target_type: "work",
              target_id: "w-mem",
              visibility: "co_reading_shared",
            },
            { id: "mb-priv", target_type: "work", target_id: "w-pub", visibility: "private_self" },
          ],
        },
        {
          name: "margin_bubble_replies",
          rows: [
            { id: "mbr-ok", bubble_id: "mb-ok" },
            { id: "mbr-down", bubble_id: "mb-down" },
          ],
        },
      ],
    };

    const archive = sanitizeSovereignDump(dump, "20261220");
    const byName = new Map(archive.tables.map((t) => [t.name, t.rows]));
    expect(byName.get("reading_books")).toEqual([
      { id: "b-live", status: "active", taken_down_at: null, deleted_at: null },
    ]);
    expect(byName.get("reading_chapters")).toEqual([{ id: "rc-live", book_id: "b-live" }]);
    expect(byName.get("reading_essays")).toEqual([
      { id: "e-pub", book_id: "b-live", visibility: "public" },
    ]);
    expect(byName.get("salon_posts")).toEqual([
      { id: "sp-pub", visibility: "public", deleted_at: null },
    ]);
    expect(byName.get("salon_replies")).toEqual([{ id: "sr-pub", post_id: "sp-pub" }]);
    expect(byName.get("events")).toEqual([{ id: "ev-live", slug: "live-ev", taken_down_at: null }]);
    expect(byName.get("event_tracks")).toEqual([{ id: "tr-live", event_id: "ev-live" }]);
    expect(byName.get("event_submissions")).toEqual([
      { id: "sub-live", event_id: "ev-live", work_id: "w-pub" },
    ]);
    expect(byName.get("reviews")).toEqual([
      { id: "r-live", event_id: "ev-live", deleted_at: null },
    ]);
    expect(byName.get("review_postscripts")).toEqual([
      { id: "rp-live", review_id: "r-live", content_text: "公开附言" },
    ]);
    expect(byName.get("review_seconds")).toEqual([{ review_id: "r-live", judge_id: "j1" }]);
    expect(byName.get("review_citations")).toEqual([
      { id: "rcit-ok", from_review_id: "r-live", to_review_id: "r-live" },
    ]);
    expect(byName.get("comments")).toEqual([
      {
        id: "c-anon",
        work_id: "w-pub",
        user_id: null,
        display_name: "匿名作者",
        author_id: null,
        is_work_author_anon: 1,
        deleted_at: null,
      },
    ]);
    expect(byName.get("margin_bubbles")).toEqual([
      {
        id: "mb-ok",
        target_type: "book_chapter",
        target_id: "rc-live",
        visibility: "co_reading_shared",
      },
    ]);
    expect(byName.get("margin_bubble_replies")).toEqual([{ id: "mbr-ok", bubble_id: "mb-ok" }]);
  });

  describe("against a migrated database", () => {
    let handle: DatabaseHandle;
    let root: string;

    beforeAll(async () => {
      handle = await createMemoryDatabase();
      await migrate(handle.client);
      root = await mkdtemp(join(tmpdir(), "powlshaw-sovereign-"));
      await handle.client.execute({
        sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES ('u1','one','hash','member','active', ?)",
        args: [now],
      });
      await handle.client.execute({
        sql: "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ('s1','u1','token','2099-01-01T00:00:00.000Z', ?)",
        args: [now],
      });
      await handle.client.execute({
        sql: "INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at) VALUES ('a1','a-one','A One','u1', ?)",
        args: [now],
      });
      await seedWork(handle.client, { id: "w1", slug: "public-media" });
      await handle.client.execute({
        sql: "INSERT INTO media_assets (id, owner_type, owner_id, file_name, storage_key, mime_type, byte_size, sha256, scope, chapter_index, status, created_at, updated_at) VALUES ('m1','work','w1','a.webp','cas/a.webp','image/webp',10,'sha','published',NULL,'active', ?, ?), ('m2','private_drawer','u1','d.webp','cas/d.webp','image/webp',10,'sha','published',NULL,'active', ?, ?)",
        args: [now, now, now, now],
      });
    });

    afterAll(async () => {
      handle.client.close();
      await rm(root, { recursive: true, force: true });
    });

    it("excludes mobile, session and personal data from the 65-table dump", async () => {
      const dump = await dumpDatabase(handle.client);
      const archive = sanitizeSovereignDump(dump, "20261205");
      const names = archive.tables.map((table) => table.name);
      expect(dump.tables).toHaveLength(65);
      const stripped = new Set([
        "sessions",
        "mobile_session_codes",
        "mobile_mutation_receipts",
        "mobile_streams",
        "mobile_changes",
        "mobile_circle_feed",
        "circle_book_lists",
        "circle_book_list_items",
        "local_reading_shares",
        "local_reading_excerpts",
        "local_excerpt_replies",
        "local_excerpt_reactions",
        "reading_time_days",
        "user_grants",
        "admin_audit_logs",
        "reading_bookmarks",
        "reading_enrollments",
        "work_drafts",
        "auth_rate_limits",
        "action_rate_limits",
        "invite_codes",
        "notifications",
      ]);
      expect(names).toHaveLength(TABLE_NAMES.length - stripped.size);
      for (const dropped of stripped) {
        expect(names).not.toContain(dropped);
      }
      expect(new Set(names)).toEqual(new Set(TABLE_NAMES.filter((name) => !stripped.has(name))));

      const users = archive.tables.find((table) => table.name === "users")?.rows ?? [];
      expect(users).toHaveLength(1);
      expect(users[0]).not.toHaveProperty("username");
      expect(users[0]).not.toHaveProperty("password_hash");
      expect(users[0]).not.toHaveProperty("reset_token_hash");
      expect(users[0]).not.toHaveProperty("reset_expires_at");
      expect(users[0]).not.toHaveProperty("inbox_rss_token_hash");
      expect(users[0]).not.toHaveProperty("profile_hidden_author_ids_json");
      expect(users[0]).not.toHaveProperty("profile_hidden_work_ids_json");
      expect(users[0]).not.toHaveProperty("profile_merged_slugs_json");
      const authors = archive.tables.find((table) => table.name === "authors")?.rows ?? [];
      expect(authors[0]).not.toHaveProperty("claimed_by_user_id");
      expect(authors[0]).not.toHaveProperty("inbox_rss_token_hash");
      const media = archive.tables.find((table) => table.name === "media_assets")?.rows ?? [];
      expect(media).toHaveLength(1);
      expect(media[0]?.["owner_type"]).toBe("work");
    });

    it("writes a JSON archive whose sha256 matches the bytes", async () => {
      const dump = await dumpDatabase(handle.client);
      const archive = sanitizeSovereignDump(dump, "20261205");
      const written = await writeSovereignArchive(archive, root);
      expect(written.path.endsWith("sovereign-20261205.json")).toBe(true);
      const bytes = await readFile(written.path);
      expect(bytes.byteLength).toBe(written.bytes);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(written.sha256);
      expect(JSON.parse(bytes.toString("utf8"))).toMatchObject({
        format: SOVEREIGN_FORMAT,
        dateKey: "20261205",
      });
    });
  });
});

it.each(["published", "draft", "members_only", "missing"])(
  "checks current chapter visibility in Salon archive (%s)",
  (visibility) => {
    const archive = sanitizeSovereignDump(
      {
        formatVersion: 1,
        capturedAt: now,
        tables: [
          {
            name: "works",
            rows: [{ id: "w", structure_mode: "multi_chapter", visibility: "published" }],
          },
          {
            name: "work_chapters",
            rows:
              visibility === "missing" ? [] : [{ id: "c", work_id: "w", slug: "ch", visibility }],
          },
          {
            name: "salon_posts",
            rows: [
              {
                id: "s",
                visibility: "public",
                source_work_id: "w",
                source_ref_json: JSON.stringify({ targetType: "work_chapter", chapterSlug: "ch" }),
              },
            ],
          },
          { name: "salon_replies", rows: [{ id: "r", post_id: "s" }] },
        ],
      },
      "20261220",
    );
    for (const name of ["salon_posts", "salon_replies"])
      expect(archive.tables.find((t) => t.name === name)?.rows).toHaveLength(
        visibility === "published" ? 1 : 0,
      );
  },
);
