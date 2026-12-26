/**
 * 01 §5.5 / §4 R7 — `rebuildReviewSearchDocument` joins the V6 submission row.
 *
 * Regression: the rebuild SQL used to `LEFT JOIN submissions`, a V5 table name
 * that does not exist in the V6 schema (the 50-table set has
 * `event_submissions`, and `reviews.submission_id` references it). SQLite
 * fails the whole rebuild with `no such table: submissions`, so every review of
 * a submitted work lost its search document while no test noticed — the join
 * path was never exercised.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { rebuildReviewSearchDocument } from "../apps/web/src/server/search/documents";
import { P2_NOW, createP2Database } from "./helpers/p2-db";

const EVENT_ID = "event-review-doc";
const TRACK_ID = "track-review-doc";
const JUDGE_ID = "judge-review-doc";
const WORK_ID = "work-review-doc";
const SUBMISSION_ID = "submission-review-doc";
const REVIEW_ID = "review-review-doc";

let handle: DatabaseHandle;
let client: LibsqlClient;

beforeEach(async () => {
  handle = await createP2Database();
  client = handle.client;
});

async function seedReviewWorld(workVisibility = "published"): Promise<void> {
  await client.execute({
    sql: `INSERT INTO events (id, slug, title, category, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
    args: [EVENT_ID, "event-review-doc", "评审之赛", "contest", "prep", P2_NOW],
  });
  await client.execute({
    sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant)
          VALUES (?, ?, ?, ?, ?)`,
    args: [TRACK_ID, EVENT_ID, "main", "正赛", "special"],
  });
  await client.execute({
    sql: `INSERT INTO event_judges (id, event_id, judge_persona_alias, created_at)
          VALUES (?, ?, ?, ?)`,
    args: [JUDGE_ID, EVENT_ID, "评审甲", P2_NOW],
  });
  await client.execute({
    sql: `INSERT INTO works (id, slug, title, visibility, created_at)
          VALUES (?, ?, ?, ?, ?)`,
    args: [WORK_ID, "work-review-doc", "被评审的作品", workVisibility, P2_NOW],
  });
  await client.execute({
    sql: `INSERT INTO event_submissions
            (id, event_id, track_id, work_id, initial_submitted_at)
          VALUES (?, ?, ?, ?, ?)`,
    args: [SUBMISSION_ID, EVENT_ID, TRACK_ID, WORK_ID, P2_NOW],
  });
  await client.execute({
    sql: `INSERT INTO reviews
            (id, event_id, track_id, submission_id, judge_id, judge_display_name,
             body_markdown, body_html, updated_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      REVIEW_ID,
      EVENT_ID,
      TRACK_ID,
      SUBMISSION_ID,
      JUDGE_ID,
      "评审甲",
      "这是一篇评审正文。",
      "<p>这是一篇评审正文。</p>",
      P2_NOW,
      P2_NOW,
    ],
  });
}

describe("rebuildReviewSearchDocument submission join", () => {
  it("只存在 event_submissions 时仍能生成 review 搜索文档", async () => {
    await seedReviewWorld();
    const tables = await client.execute({
      sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'submissions'",
      args: [],
    });
    expect(tables.rows).toEqual([]);

    await rebuildReviewSearchDocument(client, REVIEW_ID, P2_NOW);

    const document = await client.execute({
      sql: `SELECT doc_type, entity_id, related_work_id, visibility_scope
              FROM search_documents
             WHERE doc_type = 'review' AND entity_id = ?`,
      args: [REVIEW_ID],
    });
    expect(document.rows[0]).toMatchObject({
      doc_type: "review",
      entity_id: REVIEW_ID,
      related_work_id: WORK_ID,
      visibility_scope: "public",
    });
    const fts = await client.execute({
      sql: "SELECT rowid FROM search_documents_fts WHERE rowid = (SELECT rowid FROM search_documents WHERE doc_type = 'review' AND entity_id = ?)",
      args: [REVIEW_ID],
    });
    expect(fts.rows).toHaveLength(1);
  });

  it("作品不可检索时删除 review 文档（joined event_submissions 为空也不抛错）", async () => {
    await seedReviewWorld("draft");
    await rebuildReviewSearchDocument(client, REVIEW_ID, P2_NOW);
    const document = await client.execute({
      sql: "SELECT rowid FROM search_documents WHERE doc_type = 'review' AND entity_id = ?",
      args: [REVIEW_ID],
    });
    expect(document.rows).toEqual([]);
  });
});
