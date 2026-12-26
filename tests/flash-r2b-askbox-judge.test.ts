import { describe, expect, it } from "vitest";

import { answerAskboxItem } from "../apps/web/src/server/askbox/write.js";
import { createP2Database, seedEvent, seedUser } from "./helpers/p2-db.js";

const NOW = new Date("2026-12-09T03:00:00.000Z");

type Db = import("../packages/db/src/client").LibsqlClient;

interface Fixture {
  db: Db;
  asker: string;
  eventId: string;
  itemRef: string;
}

/**
 * A member first proves time-on-task/review-seconding, which makes
 * `loadBoundJudgeId` insert an alias-less `event_judges` row as the
 * `review_seconds` FK sentinel. That row must not grant judge-only access.
 */
async function setup(): Promise<Fixture> {
  const { client: db } = await createP2Database();
  const asker = await seedUser(db, { username: "asker-r2b", role: "member" });
  const eventId = await seedEvent(db, { slug: "r2b-askbox", status: "review" });
  const itemRef = "r2b-item-1";
  await db.execute({
    sql: `INSERT INTO askbox_items
            (id, scope_type, target_event_id, target_author_id, target_work_id,
             sender_user_id, sender_display_name, is_anonymous, question_text,
             answer_markdown, answer_html, answered_by_id, version, status,
             answered_at, created_at)
          VALUES (?, 'event_talk', ?, NULL, NULL, ?, '提问者', 0, '评委席有何标准？',
                  NULL, NULL, NULL, 1, 'pending_private', NULL, ?)`,
    args: [itemRef, eventId, asker, NOW.toISOString()],
  });
  return { db, asker, eventId, itemRef };
}

async function seedJudgeRow(
  db: Db,
  values: {
    id: string;
    eventId: string;
    userId: string;
    alias: string;
    authorId?: string | null;
  },
): Promise<void> {
  await db.execute({
    sql: `INSERT INTO event_judges
            (id, event_id, user_id, author_id, judge_persona_alias, sort_order, created_at)
          VALUES (?, ?, ?, ?, ?, 0, ?)`,
    args: [
      values.id,
      values.eventId,
      values.userId,
      values.authorId ?? null,
      values.alias,
      NOW.toISOString(),
    ],
  });
}

async function itemState(
  db: Db,
  itemRef: string,
): Promise<{ status: string; version: number; answer: string | null; answeredBy: string | null }> {
  const result = await db.execute({
    sql: "SELECT status, version, answer_markdown, answered_by_id FROM askbox_items WHERE id = ?",
    args: [itemRef],
  });
  const row = result.rows[0];
  return {
    status: String(row?.["status"] ?? ""),
    version: Number(row?.["version"] ?? 0),
    answer: row?.["answer_markdown"] === null ? null : String(row?.["answer_markdown"] ?? ""),
    answeredBy: row?.["answered_by_id"] === null ? null : String(row?.["answered_by_id"] ?? ""),
  };
}

function answerInput(itemRef: string) {
  return {
    itemRef,
    expectedVersion: 1,
    answerMarkdown: "标准见评审细则。",
  } as const;
}

describe("askbox judge authorization ignores the review_seconds sentinel", () => {
  it("rejects a member whose only event_judges row is the empty-alias sentinel", async () => {
    const f = await setup();
    const member = await seedUser(f.db, { username: "member-r2b", role: "member" });
    await seedJudgeRow(f.db, {
      id: "sentinel-1",
      eventId: f.eventId,
      userId: member,
      alias: "",
    });

    const result = await answerAskboxItem(f.db, member, answerInput(f.itemRef), NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("sentinel row must not answer");
    expect(result.code).toBe("forbidden");
    expect(result.status).toBe(403);
    expect(await itemState(f.db, f.itemRef)).toEqual({
      status: "pending_private",
      version: 1,
      answer: null,
      answeredBy: null,
    });
  });

  it("rejects a member with no judge row at all", async () => {
    const f = await setup();
    const member = await seedUser(f.db, { username: "member-plain-r2b", role: "member" });

    const result = await answerAskboxItem(f.db, member, answerInput(f.itemRef), NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("plain member must not answer");
    expect(result.status).toBe(403);
  });

  it("allows a judge whose row carries a public persona alias", async () => {
    const f = await setup();
    const judge = await seedUser(f.db, { username: "judge-r2b", role: "member" });
    await seedJudgeRow(f.db, {
      id: "judge-1",
      eventId: f.eventId,
      userId: judge,
      alias: "青梧",
    });

    const result = await answerAskboxItem(f.db, judge, answerInput(f.itemRef), NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`expected answer, got ${result.code}`);
    expect(result.status).toBe("answered_public");
    expect(await itemState(f.db, f.itemRef)).toEqual({
      status: "answered_public",
      version: 2,
      answer: "标准见评审细则。",
      answeredBy: judge,
    });
  });

  it("keeps the staff bypass for curators and admins", async () => {
    const f = await setup();
    const curator = await seedUser(f.db, { username: "curator-r2b", role: "curator" });

    const result = await answerAskboxItem(f.db, curator, answerInput(f.itemRef), NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`expected staff answer, got ${result.code}`);
  });
});
