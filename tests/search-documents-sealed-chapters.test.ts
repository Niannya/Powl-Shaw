/**
 * 01 §R7 / t23 — sealed works index only `stage_alias_code`, chapters follow
 * their parent through the real cron drain, and withdraw deletes both docs in
 * the same transaction. These tests drive production entry points
 * (`reindexPendingWorks`, `withdrawWork`, `runEventsTick`, `advanceEvent`)
 * instead of calling the producers directly where a real path exists.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { buildSegmentedColumns } from "../apps/web/src/lib/server/search-segmenter";
import { rebuildReviewSearchDocument } from "../apps/web/src/server/search/documents";
import { reindexPendingWorks, runEventsTick } from "../apps/web/src/server/events/cron";
import { withdrawWork } from "../apps/web/src/server/works/withdraw";
import { setWorkDisclosure } from "../apps/web/src/server/works/disclosure";
import {
  P2_NOW,
  createP2Database,
  seedAuthor,
  seedChapter,
  seedEvent,
  seedJudge,
  seedReview,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

let handle: DatabaseHandle;
let client: LibsqlClient;

beforeEach(async () => {
  handle = await createP2Database();
  client = handle.client;
});

async function readDocument(docType: string, entityId: string) {
  const result = await client.execute({
    sql: `SELECT sd.rowid, sd.related_work_id, sd.visibility_scope, sd.plain_excerpt_text,
                 f.title_seg_tokens, f.body_seg_tokens
            FROM search_documents sd
            LEFT JOIN search_documents_fts f ON f.rowid = sd.rowid
           WHERE sd.doc_type = ? AND sd.entity_id = ?`,
    args: [docType, entityId],
  });
  return result.rows[0];
}

async function countDocuments(docType: string, entityId: string): Promise<number> {
  const result = await client.execute({
    sql: "SELECT COUNT(*) AS count FROM search_documents WHERE doc_type = ? AND entity_id = ?",
    args: [docType, entityId],
  });
  return Number(result.rows[0]?.["count"] ?? 0);
}

async function seedOwner(): Promise<{ userId: string; authorId: string }> {
  const userId = await seedUser(client);
  const authorId = await seedAuthor(client, {
    slug: `pen-${randomUUID().slice(0, 8)}`,
    claimedByUserId: userId,
  });
  return { userId, authorId };
}

describe("sealed work search projection", () => {
  it("indexes a sealed work and its chapters by stage alias only through the cron drain", async () => {
    const authorId = await seedAuthor(client, { slug: "pen-alias" });
    const workId = await seedWork(client, {
      structureMode: "multi_chapter",
      title: "真实标题",
      contentHtml: "<p>绝密正文甲</p>",
      visibility: "submitted_sealed",
      needsSearchReindex: 1,
    });
    await seedWorkAuthor(client, { workId, authorId, stageAliasCode: "青梧", isRevealed: 0 });
    const chapterId = await seedChapter(client, {
      workId,
      title: "绝密章名",
      contentHtml: "<p>绝密章正文</p>",
      visibility: "published",
    });

    await reindexPendingWorks(client, { now: new Date(P2_NOW) });

    const aliasTokens = buildSegmentedColumns("青梧");
    const work = await readDocument("work", workId);
    expect(work).toMatchObject({
      related_work_id: null,
      visibility_scope: "public",
      plain_excerpt_text: "",
      title_seg_tokens: aliasTokens.segTokens,
      body_seg_tokens: "",
    });
    const chapter = await readDocument("work_chapter", chapterId);
    expect(chapter).toMatchObject({
      related_work_id: workId,
      visibility_scope: "public",
      plain_excerpt_text: "",
      title_seg_tokens: aliasTokens.segTokens,
      body_seg_tokens: "",
    });
    expect(String(work?.["title_seg_tokens"])).not.toContain("真实");
    expect(String(chapter?.["body_seg_tokens"])).not.toContain("绝密");
  });

  it("deletes a sealed work's document when no stage alias exists (nothing indexable)", async () => {
    const workId = await seedWork(client, {
      visibility: "submitted_sealed",
      needsSearchReindex: 1,
    });
    await reindexPendingWorks(client, { now: new Date(P2_NOW) });
    expect(await countDocuments("work", workId)).toBe(0);
  });
});

describe("work chapter documents through the real cron drain", () => {
  it("rebuilds chapter docs with work + chapter title once the work is published", async () => {
    const workId = await seedWork(client, {
      structureMode: "multi_chapter",
      title: "海上",
      contentHtml: "<p>题为作品</p>",
      visibility: "published",
      needsSearchReindex: 1,
    });
    const chapterId = await seedChapter(client, {
      workId,
      title: "潮汐",
      contentHtml: "<p>章正文</p>",
      visibility: "published",
    });

    await reindexPendingWorks(client, { now: new Date(P2_NOW) });

    const chapter = await readDocument("work_chapter", chapterId);
    const expected = buildSegmentedColumns("海上 潮汐");
    expect(chapter).toMatchObject({
      related_work_id: workId,
      visibility_scope: "public",
      title_seg_tokens: expected.segTokens,
    });
    expect(String(chapter?.["body_seg_tokens"]).length).toBeGreaterThan(0);
  });

  it("narrows chapter docs to members_only with the chapter visibility", async () => {
    const workId = await seedWork(client, {
      structureMode: "multi_chapter",
      visibility: "members_only",
      needsSearchReindex: 1,
    });
    const chapterId = await seedChapter(client, { workId, visibility: "members_only" });
    await reindexPendingWorks(client, { now: new Date(P2_NOW) });
    expect((await readDocument("work_chapter", chapterId))?.["visibility_scope"]).toBe(
      "members_only",
    );
  });
});

describe("withdraw removes work and chapter documents in the transaction", () => {
  it("deletes both docs instead of waiting for the cron drain", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(client, {
      structureMode: "multi_chapter",
      visibility: "published",
      initialPublishedAt: P2_NOW,
      needsSearchReindex: 1,
    });
    await seedWorkAuthor(client, { workId, authorId: owner.authorId, role: "owner" });
    const chapterId = await seedChapter(client, { workId, visibility: "published" });
    // Seed both rows through the production drain first, so the delete below is
    // exercised against documents that really exist.
    await reindexPendingWorks(client, { now: new Date(P2_NOW) });
    expect(await countDocuments("work", workId)).toBe(1);
    expect(await countDocuments("work_chapter", chapterId)).toBe(1);

    const outcome = await withdrawWork(client, {
      actorId: owner.userId,
      workId,
      now: new Date(Date.parse(P2_NOW) + 14 * 60_000),
    });
    expect(outcome.ok).toBe(true);
    expect(await countDocuments("work", workId)).toBe(0);
    expect(await countDocuments("work_chapter", chapterId)).toBe(0);
  });
});

describe("sealed reviews become real-title reviews at reveal", () => {
  async function seedSealedEvent() {
    const eventId = await seedEvent(client, {
      status: "review",
      blindReleaseMode: "at_deadline",
      reviewDeadlineAt: "2026-11-01T00:00:00.000Z",
    });
    const trackId = await seedTrack(client, { eventId });
    const authorId = await seedAuthor(client, { slug: "pen-review" });
    const workId = await seedWork(client, {
      slug: "sealed-work",
      title: "封存作品",
      visibility: "submitted_sealed",
    });
    await seedWorkAuthor(client, {
      workId,
      authorId,
      stageAliasCode: "青梧",
      isRevealed: 0,
    });
    const submissionId = await seedSubmission(client, { eventId, trackId, workId });
    const judgeId = await seedJudge(client, { eventId, alias: "评委甲" });
    const reviewId = await seedReview(client, {
      eventId,
      trackId,
      submissionId,
      judgeId,
      judgeDisplayName: "评委甲",
      bodyMarkdown: "评议正文",
    });
    return { eventId, workId, reviewId, slug: "sealed-work" };
  }

  it("keeps the stage alias while sealed, then rebuilds the real title on release", async () => {
    const { workId, reviewId, slug } = await seedSealedEvent();
    await rebuildReviewSearchDocument(client, reviewId, P2_NOW);

    const sealed = await readDocument("review", reviewId);
    expect(sealed).toMatchObject({
      related_work_id: workId,
      visibility_scope: "public",
      title_seg_tokens: buildSegmentedColumns("青梧").segTokens,
    });

    const tick = await runEventsTick(client, { now: new Date(P2_NOW) });
    expect(tick.releasedSealedWorks).toBe(0);
    const admin = await seedUser(client, { role: "admin" });
    expect(
      await setWorkDisclosure(client, {
        actorId: admin,
        workSlug: slug,
        action: "release_body",
        expectedVersion: 1,
        now: new Date(P2_NOW),
      }),
    ).toMatchObject({ ok: true });
    await reindexPendingWorks(client, { now: new Date(P2_NOW) });

    const revealed = await readDocument("review", reviewId);
    expect(revealed).toMatchObject({
      visibility_scope: "public",
      title_seg_tokens: buildSegmentedColumns("封存作品 评委甲").segTokens,
    });
    expect(String(revealed?.["body_seg_tokens"]).length).toBeGreaterThan(0);
    const work = await readDocument("work", workId);
    expect(work?.["visibility_scope"]).toBe("public");
    expect(String(work?.["body_seg_tokens"]).length).toBeGreaterThan(0);
  });

  it("rebuilds review docs again when the owner reveals the bylines", async () => {
    const { eventId, reviewId, slug } = await seedSealedEvent();
    const admin = await seedUser(client, { role: "admin" });
    expect(
      await setWorkDisclosure(client, {
        actorId: admin,
        workSlug: slug,
        action: "release_body",
        expectedVersion: 1,
        now: new Date(P2_NOW),
      }),
    ).toMatchObject({ ok: true });
    await reindexPendingWorks(client, { now: new Date(P2_NOW) });

    // Simulate a document that drifted after the work became public.
    await client.execute({
      sql: "UPDATE search_documents SET plain_excerpt_text = '漂移摘要' WHERE doc_type = 'review' AND entity_id = ?",
      args: [reviewId],
    });
    expect(
      await setWorkDisclosure(client, {
        actorId: admin,
        workSlug: slug,
        action: "reveal_bylines",
        expectedVersion: 2,
        now: new Date(P2_NOW),
      }),
    ).toMatchObject({ ok: true, action: "reveal_bylines" });

    const after = await readDocument("review", reviewId);
    expect(after?.["plain_excerpt_text"]).not.toBe("漂移摘要");
    const credits = await client.execute({
      sql: "SELECT is_revealed FROM work_authors WHERE work_id = (SELECT work_id FROM event_submissions WHERE event_id = ? LIMIT 1)",
      args: [eventId],
    });
    expect(Number(credits.rows[0]?.["is_revealed"])).toBe(1);
  });
});
