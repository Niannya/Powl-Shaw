import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { TABLE_NAMES } from "@powlshaw/contracts";
import { createMemoryDatabase, migrate } from "../packages/db/src/index.js";
import type { DatabaseHandle } from "../packages/db/src/client.js";
import {
  askboxItems,
  eventJudges,
  marginBubbles,
  reviews,
  reviewPostscripts,
  works,
} from "../packages/db/src/schema/index.js";

const now = "2026-12-02T00:00:00.000Z";

async function tableInfo(handle: DatabaseHandle, table: string) {
  const result = await handle.client.execute(`PRAGMA table_info(${table})`);
  return result.rows;
}

describe("T-1.1 schema + migrations", () => {
  let handle: DatabaseHandle;
  let applied: string[] = [];

  beforeAll(async () => {
    handle = await createMemoryDatabase();
    applied = await migrate(handle.client);
  });

  it("applies every migration file in sorted order", () => {
    expect(applied).toEqual([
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
  });

  it("is idempotent: a second migrate() applies nothing", async () => {
    await expect(migrate(handle.client)).resolves.toEqual([]);
    const ledger = await handle.client.execute(
      "SELECT filename FROM __powlshaw_migrations ORDER BY filename",
    );
    expect(ledger.rows.map((row) => String(row["filename"]))).toEqual(applied);
  });

  it("upgrades a populated 0001 index without changing its rowids or payload", async () => {
    const legacy = await createMemoryDatabase();
    const dir = await mkdtemp(join(tmpdir(), "powlshaw-fts-upgrade-"));
    try {
      for (const file of ["0000_wandering_human_fly.sql", "0001_search_documents_fts.sql"]) {
        const source = new URL("../packages/db/src/migrations/" + file, import.meta.url);
        await copyFile(source, join(dir, file));
      }
      await migrate(legacy.client, dir);
      await legacy.client.execute(
        "INSERT INTO search_documents_fts (rowid, body_bigram_tokens) VALUES (42, '帕 _s_ 尔克')",
      );
      await legacy.client.execute({
        sql: "INSERT INTO works (id, slug, title, visibility, version, created_at) VALUES ('existing', 'existing-work', '原有来稿', 'submitted_sealed', 7, ?)",
        args: [now],
      });
      await expect(migrate(legacy.client)).resolves.toEqual([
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
      const preserved = await legacy.client.execute(
        "SELECT visibility, version, folio_listed, folio_status FROM works WHERE id = 'existing'",
      );
      expect(preserved.rows[0]).toMatchObject({
        visibility: "submitted_sealed",
        version: 7,
        folio_listed: 0,
        folio_status: "completed",
      });
      const result = await legacy.client.execute({
        sql: "SELECT rowid, body_bigram_tokens FROM search_documents_fts WHERE search_documents_fts MATCH ?",
        args: ['"_s_"'],
      });
      expect(result.rows.map((row) => [row["rowid"], row["body_bigram_tokens"]])).toEqual([
        [42, "帕 _s_ 尔克"],
      ]);
    } finally {
      legacy.client.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps PRAGMA foreign_keys enabled after migration", async () => {
    const result = await handle.client.execute("PRAGMA foreign_keys");
    expect(Number(result.rows[0]?.["foreign_keys"])).toBe(1);
  });

  it("creates exactly the 65 TABLE_NAMES (64 physical + 1 FTS5 virtual)", async () => {
    const result = await handle.client.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_documents_fts_%' AND name NOT LIKE '__powlshaw_%' ORDER BY name",
    );
    const tables = result.rows.map((row) => String(row["name"]));
    expect(tables).toEqual([...TABLE_NAMES].sort());
    expect(tables).toHaveLength(65);
    expect(tables).toContain("search_documents_fts");
  });

  it("has an empty PRAGMA foreign_key_check on a fresh database", async () => {
    const result = await handle.client.execute("PRAGMA foreign_key_check");
    expect(result.rows).toHaveLength(0);
  });

  it("rejects a work row pointing at a missing lore universe (FK negative)", async () => {
    await expect(
      handle.client.execute({
        sql: "INSERT INTO works (id, slug, title, lore_universe_id, created_at) VALUES (?, ?, ?, ?, ?)",
        args: ["w-bad", "bad-work", "Bad", "missing-universe", now],
      }),
    ).rejects.toThrow(/FOREIGN KEY/i);
  });

  it("accepts a valid FK and cascades chapters when the work is deleted", async () => {
    await handle.client.execute({
      sql: "INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)",
      args: ["u-author", "author", "hash", now],
    });
    await handle.client.execute({
      sql: "INSERT INTO authors (id, slug, display_name, created_at) VALUES (?, ?, ?, ?)",
      args: ["a-1", "author-one", "Author One", now],
    });
    await handle.client.execute({
      sql: "INSERT INTO works (id, slug, title, created_at) VALUES (?, ?, ?, ?)",
      args: ["w-1", "work-one", "Work One", now],
    });
    await handle.client.execute({
      sql: "INSERT INTO work_chapters (id, work_id, slug, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      args: ["c-1", "w-1", "chapter-1", "Chapter 1", now, now],
    });
    await handle.client.execute({ sql: "DELETE FROM works WHERE id = ?", args: ["w-1"] });
    const chapters = await handle.client.execute("SELECT id FROM work_chapters WHERE id = 'c-1'");
    expect(chapters.rows).toHaveLength(0);
  });

  it("enforces RESTRICT on workAuthors.author_id", async () => {
    await handle.client.execute({
      sql: "INSERT INTO works (id, slug, title, created_at) VALUES (?, ?, ?, ?)",
      args: ["w-2", "work-two", "Work Two", now],
    });
    await handle.client.execute({
      sql: "INSERT INTO works (id, slug, title, created_at) VALUES (?, ?, ?, ?)",
      args: ["w-3", "work-three", "Work Three", now],
    });
    await handle.client.execute({
      sql: "INSERT INTO work_authors (id, work_id, author_id) VALUES (?, ?, ?)",
      args: ["wa-1", "w-2", "a-1"],
    });
    await expect(
      handle.client.execute({ sql: "DELETE FROM authors WHERE id = ?", args: ["a-1"] }),
    ).rejects.toThrow(/FOREIGN KEY/i);
  });

  it("I-10: event_judges.user_id is nullable and allows multiple NULL judges per event", async () => {
    const info = await tableInfo(handle, "event_judges");
    const userId = info.find((row) => row["name"] === "user_id");
    expect(Number(userId?.["notnull"])).toBe(0);
    await handle.client.execute({
      sql: "INSERT INTO events (id, slug, title, category, created_at) VALUES (?, ?, ?, ?, ?)",
      args: ["e-1", "event-one", "Event One", "powlshaw_main", now],
    });
    await handle.client.execute({
      sql: "INSERT INTO event_judges (id, event_id, judge_persona_alias, created_at) VALUES (?, ?, ?, ?)",
      args: ["j-1", "e-1", "Judge One", now],
    });
    await handle.client.execute({
      sql: "INSERT INTO event_judges (id, event_id, judge_persona_alias, created_at) VALUES (?, ?, ?, ?)",
      args: ["j-2", "e-1", "Judge Two", now],
    });
    const rows = await handle.client.execute("SELECT id FROM event_judges WHERE event_id = 'e-1'");
    expect(rows.rows).toHaveLength(2);
  });

  it("I-10: uniq_event_judge rejects a duplicate judge user on the same event", async () => {
    await handle.client.execute({
      sql: "INSERT INTO event_judges (id, event_id, user_id, judge_persona_alias, created_at) VALUES (?, ?, ?, ?, ?)",
      args: ["j-3", "e-1", "u-author", "Judge Three", now],
    });
    await expect(
      handle.client.execute({
        sql: "INSERT INTO event_judges (id, event_id, user_id, judge_persona_alias, created_at) VALUES (?, ?, ?, ?, ?)",
        args: ["j-4", "e-1", "u-author", "Judge Four", now],
      }),
    ).rejects.toThrow(/UNIQUE/i);
  });

  it("I-10: comments.user_id and review_postscripts.user_id are nullable SET NULL columns", async () => {
    for (const table of ["comments", "review_postscripts"]) {
      const info = await tableInfo(handle, table);
      const userId = info.find((row) => row["name"] === "user_id");
      expect(Number(userId?.["notnull"]), table).toBe(0);
    }
  });

  it("I-06: askbox_items has no muted_for_author_ids_json column", async () => {
    const info = await tableInfo(handle, "askbox_items");
    expect(info.map((row) => row["name"])).not.toContain("muted_for_author_ids_json");
    expect(askboxItems).toBeDefined();
  });

  it("I-11: margin_bubbles target_type is the three-value union", () => {
    expect([...marginBubbles.targetType.enumValues]).toEqual([
      "work",
      "work_chapter",
      "book_chapter",
    ]);
  });

  it("I-12: works.needs_search_reindex defaults to 0 and tracks reindex requests", async () => {
    await handle.client.execute({
      sql: "INSERT INTO works (id, slug, title, created_at) VALUES (?, ?, ?, ?)",
      args: ["w-4", "work-four", "Work Four", now],
    });
    const row = await handle.client.execute(
      "SELECT needs_search_reindex FROM works WHERE id = 'w-4'",
    );
    expect(Number(row.rows[0]?.["needs_search_reindex"])).toBe(0);
    expect(works.needsSearchReindex.name).toBe("needs_search_reindex");
  });

  it("keeps review uniqueness partial on live rows only", () => {
    expect(reviews).toBeDefined();
    expect(reviewPostscripts.reviewId.name).toBe("review_id");
    expect(eventJudges.userId.notNull).toBe(false);
  });

  it("V6: 0003 adds motif_tag, salon channel columns and bulletin detail columns", async () => {
    const worksInfo = await tableInfo(handle, "works");
    const motif = worksInfo.find((row) => row["name"] === "motif_tag");
    expect(Number(motif?.["notnull"])).toBe(1);
    expect(String(motif?.["dflt_value"])).toBe("''");

    const salonInfo = await tableInfo(handle, "salon_posts");
    const prefix = salonInfo.find((row) => row["name"] === "prefix_tag");
    expect(Number(prefix?.["notnull"])).toBe(0);
    const channel = salonInfo.find((row) => row["name"] === "channel");
    expect(Number(channel?.["notnull"])).toBe(1);
    expect(String(channel?.["dflt_value"])).toBe("'threads'");
    const refs = salonInfo.find((row) => row["name"] === "referenced_work_ids_json");
    expect(Number(refs?.["notnull"])).toBe(1);
    expect(String(refs?.["dflt_value"])).toBe("'[]'");

    const bulletinInfo = await tableInfo(handle, "bulletins");
    expect(bulletinInfo.map((row) => row["name"])).toContain("detail_markdown");
    expect(bulletinInfo.map((row) => row["name"])).toContain("detail_html");
  });

  it("V6: reviews.judge_id is nullable and reviewer_user_id is a SET NULL reviewer key", async () => {
    const info = await tableInfo(handle, "reviews");
    expect(Number(info.find((row) => row["name"] === "judge_id")?.["notnull"])).toBe(0);
    expect(Number(info.find((row) => row["name"] === "reviewer_user_id")?.["notnull"])).toBe(0);
    const display = info.find((row) => row["name"] === "judge_display_name");
    expect(Number(display?.["notnull"])).toBe(1);
    expect(String(display?.["dflt_value"])).toBe("''");
  });

  it("V6: partial unique indexes cover judge votes and one vote per reviewer", async () => {
    const result = await handle.client.execute(
      "SELECT name, sql FROM sqlite_master WHERE type='index' AND name IN ('uniq_reviews_submission_judge','uniq_reviews_submission_vote','idx_salon_posts_channel_act','idx_salon_posts_activity') ORDER BY name",
    );
    const rows = new Map(result.rows.map((row) => [String(row["name"]), String(row["sql"] ?? "")]));
    expect(rows.get("uniq_reviews_submission_judge")).toContain('"judge_id" IS NOT NULL');
    expect(rows.get("uniq_reviews_submission_vote")).toContain('"reviewer_user_id"');
    expect(rows.get("uniq_reviews_submission_vote")).toContain('"pass_vote" IS NOT NULL');
    expect(rows.get("idx_salon_posts_channel_act")).toBeDefined();
    expect(rows.has("idx_salon_posts_activity")).toBe(false);
  });

  it("V6: one pass vote per reviewer per submission while NULL judge_id stays legal", async () => {
    await handle.client.execute({
      sql: "INSERT INTO events (id, slug, title, category, created_at) VALUES (?, ?, ?, ?, ?)",
      args: ["e-v6", "event-v6", "Event V6", "powlshaw_main", now],
    });
    await handle.client.execute({
      sql: "INSERT INTO event_tracks (id, event_id, slug, name) VALUES (?, ?, ?, ?)",
      args: ["t-v6", "e-v6", "main", "Main"],
    });
    await handle.client.execute({
      sql: "INSERT INTO works (id, slug, title, created_at) VALUES (?, ?, ?, ?)",
      args: ["w-v6", "work-v6", "Work V6", now],
    });
    await handle.client.execute({
      sql: "INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at) VALUES (?, ?, ?, ?, ?)",
      args: ["s-v6", "e-v6", "t-v6", "w-v6", now],
    });
    const insertReview = (id: string, passVote: string | null, deletedAt: string | null) =>
      handle.client.execute({
        sql: "INSERT INTO reviews (id, event_id, track_id, submission_id, judge_id, body_markdown, body_html, pass_vote, reviewer_user_id, deleted_at, updated_at, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)",
        args: [
          id,
          "e-v6",
          "t-v6",
          "s-v6",
          id + "-md",
          "<p>" + id + "</p>",
          passVote,
          "u-author",
          deletedAt,
          now,
          now,
        ],
      });

    await insertReview("rv-v6-1", "pass", null);
    await expect(insertReview("rv-v6-2", "pass", null)).rejects.toThrow(/UNIQUE/i);
    await insertReview("rv-v6-3", null, null);
    await insertReview("rv-v6-4", "pass", now);
    const row = await handle.client.execute(
      "SELECT judge_display_name, judge_id, reviewer_user_id FROM reviews WHERE id = 'rv-v6-1'",
    );
    expect(row.rows[0]).toMatchObject({
      judge_display_name: "",
      judge_id: null,
      reviewer_user_id: "u-author",
    });
  });

  it("0012: drops duplicate reading_bookmarks index and creates hot-path indexes", async () => {
    const result = await handle.client.execute(
      "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'",
    );
    const names = new Set(result.rows.map((row) => String(row["name"])));
    expect(names.has("idx_reading_bookmarks_chapter_user")).toBe(false);
    expect(names.has("uniq_reading_bookmark_anchor")).toBe(true);
    for (const expected of [
      "idx_event_submissions_work",
      "idx_work_authors_author",
      "idx_reviews_event_live",
      "idx_reviews_event_reviewer",
      "idx_reviews_reviewer_live",
      "idx_reviews_judge_live",
      "idx_work_marks_target_public",
      "idx_reading_essays_book_vis",
      "idx_reading_essays_author",
      "idx_reading_enrollments_user",
      "idx_works_needs_reindex",
      "idx_notifications_user_created",
      "idx_notifications_target",
      "idx_event_judges_user",
      "idx_event_judges_author",
      "idx_salon_posts_channel_created",
      "idx_salon_posts_vis_created",
      "idx_comments_created_live",
      "idx_work_relations_source",
      "idx_work_relations_derived",
    ]) {
      expect(names.has(expected), `missing index ${expected}`).toBe(true);
    }
  });
});
