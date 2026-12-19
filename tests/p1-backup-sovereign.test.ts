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

const now = "2026-01-01T00:00:00.000Z";

describe("sovereign cultural archive (01 §4 R8)", () => {
  it("strips identity columns, sessions and private drawers from a dump", () => {
    const dump: DatabaseDump = {
      formatVersion: 1,
      capturedAt: now,
      tables: [
        { name: "users", rows: [{ id: "u1", username: "one", password_hash: "secret-hash" }] },
        { name: "sessions", rows: [{ id: "s1", user_id: "u1", token_hash: "token" }] },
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
    expect(tables.get("users")).toEqual([{ id: "u1", username: "one" }]);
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
            { id: "b", ...open, raw_custom_css: "secret blind" },
            { id: "o", structure_mode: "single", ...open, raw_custom_css: "shared" },
          ],
        },
        {
          name: "work_authors",
          rows: [
            { work_id: "d", is_revealed: 1, coauthor_postscript_md: "secret draft postscript" },
            { work_id: "b", is_revealed: 0, author_id: "secret identity" },
            { work_id: "o", is_revealed: 1 },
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
    expect(JSON.stringify(result)).toContain("shared");
    expect(result.tables[0]?.rows).toEqual([
      { work_id: "p", visibility: "published", content_html: "chapter" },
    ]);
    expect(result.tables[1]?.rows).toHaveLength(3);
    expect(dump).toEqual(original);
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
      await handle.client.execute({
        sql: "INSERT INTO media_assets (id, owner_type, owner_id, file_name, storage_key, mime_type, byte_size, sha256, scope, chapter_index, status, created_at, updated_at) VALUES ('m1','work','w1','a.webp','cas/a.webp','image/webp',10,'sha','published',NULL,'active', ?, ?), ('m2','private_drawer','u1','d.webp','cas/d.webp','image/webp',10,'sha','published',NULL,'active', ?, ?)",
        args: [now, now, now, now],
      });
    });

    afterAll(async () => {
      handle.client.close();
      await rm(root, { recursive: true, force: true });
    });

    it("drops sessions and private-drawer rows but keeps every other table", async () => {
      const dump = await dumpDatabase(handle.client);
      const archive = sanitizeSovereignDump(dump, "20261205");
      const names = archive.tables.map((table) => table.name);
      const stripped = new Set([
        "sessions",
        "user_grants",
        "admin_audit_logs",
        "reading_bookmarks",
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
      expect(users[0]).not.toHaveProperty("password_hash");
      expect(users[0]).not.toHaveProperty("reset_token_hash");
      expect(users[0]).not.toHaveProperty("reset_expires_at");
      expect(users[0]).not.toHaveProperty("inbox_rss_token_hash");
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
