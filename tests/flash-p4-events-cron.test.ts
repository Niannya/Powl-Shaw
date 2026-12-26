import { describe, expect, it } from "vitest";

import {
  CRON_NOTIFIED_REVIEW_REMINDER,
  CRON_NOTIFIED_WRITING_REMINDER,
  runEventsTick,
} from "../apps/web/src/server/events/cron.js";
import {
  createP2Database,
  seedAuthor,
  seedJudge,
  seedUser,
  seedReview,
  seedWorkAuthor,
} from "./helpers/p2-db.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const PAST = "2026-11-01T00:00:00.000Z";
const FUTURE = "2027-01-01T00:00:00.000Z";

type Db = import("../packages/db/src/client").LibsqlClient;

async function fresh(): Promise<Db> {
  const { client } = await createP2Database();
  return client;
}

async function seedEvent(
  db: Db,
  input: {
    id?: string;
    slug: string;
    status: string;
    writingDeadlineAt?: string | null;
    reviewDeadlineAt?: string | null;
    blindReleaseMode?: "immediate" | "at_deadline";
    flags?: number;
  },
): Promise<void> {
  await db.execute({
    sql: `INSERT INTO events (id, slug, title, category, status, writing_deadline_at,
            review_deadline_at, blind_release_mode, cron_notified_flags, created_at)
          VALUES (?, ?, ?, 'powlshaw_main', ?, ?, ?, ?, ?, ?)`,
    args: [
      input.id ?? `evt-${input.slug}`,
      input.slug,
      input.slug,
      input.status,
      input.writingDeadlineAt ?? null,
      input.reviewDeadlineAt ?? null,
      input.blindReleaseMode ?? "immediate",
      input.flags ?? 0,
      NOW_ISO,
    ],
  });
}

async function seedWork(
  db: Db,
  input: {
    id: string;
    slug: string;
    visibility?: string;
    needsReindex?: 0 | 1;
    contentHtml?: string;
  },
): Promise<void> {
  await db.execute({
    sql: `INSERT INTO works (id, slug, title, subtitle_hook, structure_mode, content_html,
            word_count, layout_preset, visibility, allow_robots_index, needs_search_reindex,
            initial_published_at, content_updated_at, created_at)
          VALUES (?, ?, '测试作品', '副题', 'single', ?, 2, 'classic_book', ?, 0, ?, ?, ?, ?)`,
    args: [
      input.id,
      input.slug,
      input.contentHtml ?? "<p>正文内容甲</p>",
      input.visibility ?? "published",
      input.needsReindex ?? 1,
      NOW_ISO,
      NOW_ISO,
      NOW_ISO,
    ],
  });
}

async function linkSubmission(db: Db, eventId: string, workId: string): Promise<void> {
  await db.execute({
    sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, sort_order)
          VALUES (?, ?, 'literary', '文学', 'literary', 0)`,
    args: [`track-${eventId}`, eventId],
  });
  await db.execute({
    sql: `INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at)
          VALUES (?, ?, ?, ?, ?)`,
    args: [`sub-${workId}`, eventId, `track-${eventId}`, workId, PAST],
  });
}

function scalar(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

describe("runEventsTick", () => {
  it("records a writing reminder once", async () => {
    const db = await fresh();
    await seedEvent(db, {
      slug: "writing",
      status: "writing",
      writingDeadlineAt: PAST,
    });
    const first = await runEventsTick(db, { now: NOW });
    expect(first.writingReminders).toBe(1);
    const row = await db.execute({
      sql: "SELECT cron_notified_flags FROM events WHERE slug = 'writing'",
    });
    expect(scalar(row.rows[0]?.cron_notified_flags) & CRON_NOTIFIED_WRITING_REMINDER).toBe(1);

    const second = await runEventsTick(db, { now: NOW });
    expect(second.writingReminders).toBe(0);
  });

  it("does not remind before the writing deadline", async () => {
    const db = await fresh();
    await seedEvent(db, {
      slug: "early",
      status: "writing",
      writingDeadlineAt: FUTURE,
    });
    const result = await runEventsTick(db, { now: NOW });
    expect(result.writingReminders).toBe(0);
  });

  it("reminds once after the review deadline and never releases sealed works", async () => {
    const db = await fresh();
    await seedEvent(db, {
      slug: "review",
      status: "review",
      reviewDeadlineAt: PAST,
      blindReleaseMode: "at_deadline",
    });
    await seedWork(db, { id: "sealed", slug: "sealed", visibility: "submitted_sealed" });
    await linkSubmission(db, "evt-review", "sealed");

    const first = await runEventsTick(db, { now: NOW });
    expect(first.reviewReminders).toBe(1);
    expect(first.releasedSealedWorks).toBe(0);
    const work = await db.execute({
      sql: "SELECT visibility, needs_search_reindex FROM works WHERE id = 'sealed'",
    });
    expect(work.rows[0]?.visibility).toBe("submitted_sealed");
    expect(scalar(work.rows[0]?.needs_search_reindex)).toBe(0);

    const second = await runEventsTick(db, { now: NOW });
    expect(second.reviewReminders).toBe(0);
    expect(second.releasedSealedWorks).toBe(0);
  });

  it("leaves every event's sealed works untouched even when overdue", async () => {
    const db = await fresh();
    await seedEvent(db, {
      slug: "overdue",
      status: "review",
      reviewDeadlineAt: PAST,
      blindReleaseMode: "at_deadline",
    });
    await seedEvent(db, {
      slug: "future",
      id: "evt-future",
      status: "review",
      reviewDeadlineAt: FUTURE,
      blindReleaseMode: "at_deadline",
    });
    await seedWork(db, { id: "mine", slug: "mine", visibility: "submitted_sealed" });
    await seedWork(db, { id: "other", slug: "other", visibility: "submitted_sealed" });
    await linkSubmission(db, "evt-overdue", "mine");
    await linkSubmission(db, "evt-future", "other");

    const result = await runEventsTick(db, { now: NOW });
    expect(result.releasedSealedWorks).toBe(0);
    const mine = await db.execute({
      sql: "SELECT visibility FROM works WHERE id = 'mine'",
    });
    expect(mine.rows[0]?.visibility).toBe("submitted_sealed");
    const other = await db.execute({
      sql: "SELECT visibility FROM works WHERE id = 'other'",
    });
    expect(other.rows[0]?.visibility).toBe("submitted_sealed");
  });

  it("never advances an event status by itself", async () => {
    const db = await fresh();
    await seedEvent(db, {
      slug: "review",
      status: "review",
      reviewDeadlineAt: PAST,
    });
    await runEventsTick(db, { now: NOW });
    const row = await db.execute({ sql: "SELECT status FROM events WHERE slug = 'review'" });
    expect(row.rows[0]?.status).toBe("review");
  });

  it("rebuilds the search projection for a stale published work", async () => {
    const db = await fresh();
    await seedWork(db, {
      id: "w1",
      slug: "w1",
      needsReindex: 1,
      contentHtml: "<p>月落乌啼霜满天</p>",
    });
    const result = await runEventsTick(db, { now: NOW });
    expect(result.reindexedWorks).toBe(1);
    const doc = await db.execute({
      sql: "SELECT visibility_scope, plain_excerpt_text, rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = 'w1'",
    });
    expect(doc.rows[0]?.visibility_scope).toBe("public");
    expect(String(doc.rows[0]?.plain_excerpt_text)).toContain("月落乌啼");
    const rowid = scalar(doc.rows[0]?.rowid);
    const fts = await db.execute({
      sql: "SELECT rowid FROM search_documents_fts WHERE rowid = ?",
      args: [rowid],
    });
    expect(fts.rows.length).toBe(1);
    const work = await db.execute({
      sql: "SELECT needs_search_reindex FROM works WHERE id = 'w1'",
    });
    expect(scalar(work.rows[0]?.needs_search_reindex)).toBe(0);

    const again = await runEventsTick(db, { now: NOW });
    expect(again.reindexedWorks).toBe(0);
  });

  it("indexes members_only works with the members scope", async () => {
    const db = await fresh();
    await seedWork(db, { id: "w2", slug: "w2", visibility: "members_only", needsReindex: 1 });
    await runEventsTick(db, { now: NOW });
    const doc = await db.execute({
      sql: "SELECT visibility_scope FROM search_documents WHERE entity_id = 'w2'",
    });
    expect(doc.rows[0]?.visibility_scope).toBe("members_only");
  });

  it("removes the projection for an unreadable stale work", async () => {
    const db = await fresh();
    await seedWork(db, { id: "w3", slug: "w3", visibility: "submitted_sealed", needsReindex: 1 });
    await db.execute({
      sql: `INSERT INTO search_documents (doc_type, entity_id, visibility_scope, plain_excerpt_text, updated_at)
            VALUES ('work', 'w3', 'public', '旧投影', ?)`,
      args: [NOW_ISO],
    });
    const row = await db.execute({
      sql: "SELECT rowid FROM search_documents WHERE entity_id = 'w3'",
    });
    const rowid = scalar(row.rows[0]?.rowid);
    await db.execute({
      sql: `INSERT INTO search_documents_fts (rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens)
            VALUES (?, '', '', '', '')`,
      args: [rowid],
    });
    const result = await runEventsTick(db, { now: NOW });
    expect(result.reindexedWorks).toBe(1);
    const left = await db.execute({
      sql: "SELECT rowid FROM search_documents WHERE entity_id = 'w3'",
    });
    expect(left.rows.length).toBe(0);
    const fts = await db.execute({
      sql: "SELECT rowid FROM search_documents_fts WHERE rowid = ?",
      args: [rowid],
    });
    expect(fts.rows.length).toBe(0);
  });

  it("bounds the reindex batch", async () => {
    const db = await fresh();
    for (let i = 0; i < 3; i += 1) {
      await seedWork(db, { id: `b${i}`, slug: `b${i}`, needsReindex: 1 });
    }
    const result = await runEventsTick(db, { now: NOW, reindexLimit: 1 });
    expect(result.reindexedWorks).toBe(1);
    const left = await db.execute({
      sql: "SELECT COUNT(*) AS n FROM works WHERE needs_search_reindex = 1",
    });
    expect(scalar(left.rows[0]?.n)).toBe(2);
  });

  it("collects event and index cache tags", async () => {
    const db = await fresh();
    await seedEvent(db, { slug: "writing", status: "writing", writingDeadlineAt: PAST });
    await seedWork(db, { id: "w9", slug: "w9" });
    const result = await runEventsTick(db, { now: NOW });
    expect(result.cacheTags).toContain("event:writing");
    expect(result.cacheTags).toContain("work:w9");
    expect(result.cacheTags).toContain("search-facets");
    expect(result.cacheTags).toContain("home");
  });

  it("keeps flags already set without duplicate reminders", async () => {
    const db = await fresh();
    await seedEvent(db, {
      slug: "flagged",
      status: "review",
      reviewDeadlineAt: PAST,
      flags: CRON_NOTIFIED_REVIEW_REMINDER,
    });
    const result = await runEventsTick(db, { now: NOW });
    expect(result.reviewReminders).toBe(0);
  });

  it("skips events without deadlines", async () => {
    const db = await fresh();
    await seedEvent(db, { slug: "nodl", status: "review" });
    const result = await runEventsTick(db, { now: NOW });
    expect(result.reviewReminders).toBe(0);
    expect(result.releasedSealedWorks).toBe(0);
  });
});

it("sends one private message per active recipient and deadline regardless of overlapping roles or phase", async () => {
  const db = await fresh();
  await seedEvent(db, {
    slug: "both",
    status: "talk",
    writingDeadlineAt: PAST,
    reviewDeadlineAt: PAST,
  });
  await seedEvent(db, { slug: "deleted", status: "writing", writingDeadlineAt: PAST });
  await db.execute("UPDATE events SET taken_down_at=created_at WHERE slug='deleted'");
  for (const id of ["writer", "reviewer", "judge", "reader", "sentinel", "removed"])
    await seedUser(db, { id });
  await seedUser(db, { id: "admin", role: "admin" });
  await seedUser(db, { id: "planner", role: "curator" });
  await seedUser(db, { id: "suspended", role: "admin", status: "suspended" });
  const eventId = "evt-both";
  await seedWork(db, { id: "work", slug: "work" });
  await linkSubmission(db, eventId, "work");
  const authorId = await seedAuthor(db, { claimedByUserId: "writer" });
  await seedWorkAuthor(db, { workId: "work", authorId });
  await seedJudge(db, { eventId, userId: "sentinel", alias: "" });
  for (const userId of ["judge", "admin"]) await seedJudge(db, { eventId, userId });
  for (const reviewerUserId of ["reviewer", "judge", "removed"])
    await seedReview(db, {
      eventId,
      trackId: "track-" + eventId,
      reviewerUserId,
      deletedAt: reviewerUserId === "removed" ? NOW_ISO : null,
    });
  await runEventsTick(db, { now: NOW });
  await runEventsTick(db, { now: NOW });
  const notes = (
    await db.execute(
      "SELECT recipient_user_id, target_url FROM notifications WHERE type='event_deadline_reminder' ORDER BY recipient_user_id",
    )
  ).rows;
  const users = (url: string) =>
    notes.filter((n) => n["target_url"] === url).map((n) => n["recipient_user_id"]);
  expect(notes).toHaveLength(7);
  expect(users("/events/both")).toEqual(["admin", "planner", "writer"]);
  expect(users("/reviews/both")).toEqual(["admin", "judge", "planner", "reviewer"]);
});
