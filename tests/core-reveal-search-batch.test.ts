/** Compare batched indexing against the canonical writer for existing and new review documents. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import {
  rebuildWorkReviewDocuments,
  releaseEventSealsInTransaction,
  revealEventCreditsInTransaction,
} from "../apps/web/src/server/events/reveal";
import { rebuildReviewSearchDocument } from "../apps/web/src/server/search/documents";
import {
  P2_NOW,
  createP2Database,
  seedAuthor,
  seedEvent,
  seedReview,
  seedSubmission,
  seedTrack,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

type Executor = Pick<LibsqlClient, "execute">;

const NOW = P2_NOW;

interface CountingExecutor {
  readonly executor: Executor;
  readonly count: () => number;
}

function countingExecutor(target: Executor): CountingExecutor {
  let count = 0;
  const executor = new Proxy(target, {
    get(object, property, receiver) {
      if (property === "execute") {
        return (...args: unknown[]) => {
          count += 1;
          return (object.execute as unknown as (...inner: unknown[]) => Promise<unknown>)(...args);
        };
      }
      return Reflect.get(object, property, receiver);
    },
  }) as Executor;
  return { executor, count: () => count };
}

interface RevealFixture {
  readonly eventId: string;
  readonly workIds: readonly string[];
  readonly reviewIds: readonly string[];
  readonly deletedReviewId: string;
  readonly outsideReviewId: string;
}

/** Deterministic IDs allow comparison across two independent databases. */
async function createFixture(
  client: LibsqlClient,
  key: string,
  perWork: number,
): Promise<RevealFixture> {
  const eventId = `evt-${key}`;
  const trackId = `trk-${key}`;
  const authorId = `author-${key}`;
  await seedEvent(client, { id: eventId, slug: `evt-slug-${key}`, title: "揭面赛" });
  await seedTrack(client, { id: trackId, eventId });
  await seedAuthor(client, { id: authorId, slug: `author-${key}` });

  const workIds: string[] = [];
  const reviewIds: string[] = [];
  for (const index of [0, 1]) {
    const workId = `wrk-${key}-${index}`;
    await seedWork(client, {
      id: workId,
      slug: `wrk-slug-${key}-${index}`,
      title: `原始作品 ${index}`,
      visibility: "published",
    });
    await seedWorkAuthor(client, { workId, authorId });
    const submissionId = `sub-${key}-${index}`;
    await seedSubmission(client, { id: submissionId, eventId, trackId, workId });
    for (let offset = 0; offset < perWork; offset += 1) {
      const reviewId = `rev-${key}-${index}-${offset}`;
      await seedReview(client, {
        id: reviewId,
        eventId,
        trackId,
        submissionId,
        judgeDisplayName: `评委${offset}`,
        bodyMarkdown: `评议正文 ${index}-${offset}。`,
        bodyHtml: "<p>评议正文</p>",
      });
      reviewIds.push(reviewId);
    }
    workIds.push(workId);
  }

  // Seed existing documents for one work and leave the second unindexed.
  for (const reviewId of reviewIds.slice(0, perWork)) {
    await rebuildReviewSearchDocument(client, reviewId, NOW);
  }
  await client.execute({
    sql: "UPDATE works SET title = ? WHERE id = ?",
    args: ["修订作品", workIds[0]!],
  });
  const deletedReviewId = `rev-${key}-deleted`;
  await seedReview(client, {
    id: deletedReviewId,
    eventId,
    trackId,
    submissionId: `sub-${key}-0`,
    judgeDisplayName: "删除的评委",
    bodyMarkdown: "删除的评议",
    deletedAt: NOW,
  });

  // A published work from another event: its review document must not move.
  const outsideEventId = `evt-out-${key}`;
  const outsideTrackId = `trk-out-${key}`;
  await seedEvent(client, {
    id: outsideEventId,
    slug: `evt-out-slug-${key}`,
    title: "另一届",
  });
  await seedTrack(client, { id: outsideTrackId, eventId: outsideEventId });
  const outsideWorkId = `wrk-out-${key}`;
  await seedWork(client, {
    id: outsideWorkId,
    slug: `wrk-out-slug-${key}`,
    title: "已公开作品",
    visibility: "published",
  });
  await seedSubmission(client, {
    id: `sub-out-${key}`,
    eventId: outsideEventId,
    trackId: outsideTrackId,
    workId: outsideWorkId,
  });
  const outsideReviewId = `rev-out-${key}`;
  await seedReview(client, {
    id: outsideReviewId,
    eventId: outsideEventId,
    trackId: outsideTrackId,
    submissionId: `sub-out-${key}`,
    judgeDisplayName: "外部评委",
    bodyMarkdown: "外部评议正文。",
    bodyHtml: "<p>外部评议正文</p>",
  });
  await rebuildReviewSearchDocument(client, outsideReviewId, NOW);

  return { eventId, workIds, reviewIds, deletedReviewId, outsideReviewId };
}

async function revealByFormerPerReviewLoop(
  handle: DatabaseHandle,
  fixture: RevealFixture,
): Promise<number> {
  const tx = await handle.client.transaction("write");
  const counter = countingExecutor(tx as unknown as Executor);
  try {
    const placeholders = fixture.workIds.map(() => "?").join(", ");
    const reviews = await counter.executor.execute({
      sql: `SELECT r.id
              FROM reviews r
              JOIN event_submissions es ON es.id = r.submission_id
             WHERE es.work_id IN (${placeholders}) AND r.deleted_at IS NULL`,
      args: [...fixture.workIds],
    });
    for (const row of reviews.rows) {
      await rebuildReviewSearchDocument(counter.executor, String(row["id"]), NOW);
    }
    await tx.commit();
    return counter.count();
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
}

async function revealBySetBasedHelper(
  handle: DatabaseHandle,
  fixture: RevealFixture,
): Promise<number> {
  const tx = await handle.client.transaction("write");
  const counter = countingExecutor(tx as unknown as Executor);
  try {
    await rebuildWorkReviewDocuments(counter.executor, fixture.workIds, NOW);
    await tx.commit();
    return counter.count();
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
}

interface ReviewProjection {
  readonly digest: string;
  readonly documents: number;
  readonly ftsRows: number;
  readonly orphanFtsRows: number;
}

/** sha256 over every review document joined to its FTS row, rowid included. */
async function reviewProjection(client: LibsqlClient): Promise<ReviewProjection> {
  const rows = await client.execute(
    `SELECT sd.rowid, sd.doc_type, sd.entity_id, sd.related_work_id, sd.visibility_scope,
            sd.is_spoiler_zone, sd.plain_excerpt_text, sd.updated_at,
            f.title_seg_tokens, f.title_bigram_tokens, f.body_seg_tokens, f.body_bigram_tokens
       FROM search_documents sd
       LEFT JOIN search_documents_fts f ON f.rowid = sd.rowid
      WHERE sd.doc_type = 'review'
      ORDER BY sd.rowid`,
  );
  const hash = createHash("sha256");
  for (const row of rows.rows) hash.update(JSON.stringify(row)).update("\n");
  const counts = await client.execute(
    `SELECT (SELECT COUNT(*) FROM search_documents WHERE doc_type = 'review') AS documents,
            (SELECT COUNT(*) FROM search_documents_fts f
               JOIN search_documents sd ON sd.rowid = f.rowid
              WHERE sd.doc_type = 'review') AS fts_rows,
            (SELECT COUNT(*) FROM search_documents_fts f
              WHERE NOT EXISTS (SELECT 1 FROM search_documents d WHERE d.rowid = f.rowid)) AS orphan_fts_rows`,
  );
  const row = counts.rows[0] as Record<string, unknown> | undefined;
  return {
    digest: hash.digest("hex"),
    documents: Number(row?.["documents"] ?? 0),
    ftsRows: Number(row?.["fts_rows"] ?? 0),
    orphanFtsRows: Number(row?.["orphan_fts_rows"] ?? 0),
  };
}

async function readDocument(client: LibsqlClient, reviewId: string) {
  const result = await client.execute({
    sql: `SELECT sd.rowid, sd.plain_excerpt_text, sd.related_work_id,
                 f.title_seg_tokens, f.body_seg_tokens
            FROM search_documents sd
            LEFT JOIN search_documents_fts f ON f.rowid = sd.rowid
           WHERE sd.doc_type = 'review' AND sd.entity_id = ?`,
    args: [reviewId],
  });
  return result.rows[0] ?? null;
}

describe("reveal review-document rebuild", () => {
  it("matches the former per-review output byte-for-byte with a bounded statement count", async () => {
    const perWork = 105;
    const reference = await createP2Database();
    const rewritten = await createP2Database();
    const referenceFixture = await createFixture(reference.client, "ref", perWork);
    const rewrittenFixture = await createFixture(rewritten.client, "ref", perWork);

    const existing = await readDocument(rewritten.client, rewrittenFixture.reviewIds[0] ?? "");
    expect(existing?.["plain_excerpt_text"]).toBe("评议正文 0-0。");
    expect(String(existing?.["title_seg_tokens"])).toContain("原始");

    const before = await reviewProjection(rewritten.client);
    const outsideBefore = await readDocument(rewritten.client, rewrittenFixture.outsideReviewId);
    const referenceStatements = await revealByFormerPerReviewLoop(reference, referenceFixture);
    const rewrittenStatements = await revealBySetBasedHelper(rewritten, rewrittenFixture);

    const referenceProjection = await reviewProjection(reference.client);
    const rewrittenProjection = await reviewProjection(rewritten.client);
    expect(rewrittenProjection.digest).toBe(referenceProjection.digest);
    expect(rewrittenProjection.documents).toBe(2 * perWork + 1);
    expect(rewrittenProjection.ftsRows).toBe(rewrittenProjection.documents);
    expect(rewrittenProjection.orphanFtsRows).toBe(0);

    // Bounded: one event reveal is a handful of statements, not one block per review.
    expect(rewrittenStatements).toBeLessThanOrEqual(10);
    expect(rewrittenStatements * 20).toBeLessThan(referenceStatements);

    const revealed = await readDocument(rewritten.client, rewrittenFixture.reviewIds[0] ?? "");
    expect(revealed?.["plain_excerpt_text"]).toBe("评议正文 0-0。");
    expect(String(revealed?.["title_seg_tokens"] ?? "")).toContain("修订");
    expect(String(revealed?.["body_seg_tokens"] ?? "").length).toBeGreaterThan(0);
    expect(String(revealed?.["rowid"])).toBe(String(existing?.["rowid"]));

    // A review that was already soft-deleted must not gain a document.
    expect(await readDocument(rewritten.client, rewrittenFixture.deletedReviewId)).toBeNull();

    const outsideAfter = await readDocument(rewritten.client, rewrittenFixture.outsideReviewId);
    expect(outsideAfter).toEqual(outsideBefore);

    await revealBySetBasedHelper(rewritten, rewrittenFixture);
    expect((await reviewProjection(rewritten.client)).digest).toBe(rewrittenProjection.digest);
    expect((await reviewProjection(rewritten.client)).documents).toBe(before.documents + perWork);
  });

  it("keeps the statement count independent of the review count", async () => {
    const small = await createP2Database();
    const large = await createP2Database();
    const smallFixture = await createFixture(small.client, "small", 30);
    const largeFixture = await createFixture(large.client, "large", 350);

    const smallStatements = await revealBySetBasedHelper(small, smallFixture);
    const largeStatements = await revealBySetBasedHelper(large, largeFixture);

    expect(largeStatements).toBe(smallStatements);
    expect(largeStatements).toBeLessThanOrEqual(10);
    expect((await reviewProjection(large.client)).documents).toBe(701);
    expect((await reviewProjection(small.client)).documents).toBe(61);
  });

  it("also bounds the credits-reveal path that shares the helper", async () => {
    const handle = await createP2Database();
    const fixture = await createFixture(handle.client, "credits", 105);

    const tx = await handle.client.transaction("write");
    const counter = countingExecutor(tx as unknown as Executor);
    try {
      const outcome = await revealEventCreditsInTransaction(counter.executor, fixture.eventId);
      expect(outcome.revealedWorks).toBe(2);
      await tx.commit();
      expect(counter.count()).toBeLessThanOrEqual(12);
    } catch (error) {
      await tx.rollback().catch(() => undefined);
      throw error;
    }
  });
  it("leaves restricted works untouched even when the legacy release entry point is called", async () => {
    const { client } = await createP2Database();
    const fixture = await createFixture(client, "legacy", 1);
    await client.execute({
      sql: "UPDATE works SET visibility='submitted_sealed' WHERE id=?",
      args: [fixture.workIds[0]!],
    });
    const counter = countingExecutor(client);
    expect(await releaseEventSealsInTransaction(counter.executor, fixture.eventId, NOW)).toEqual(
      [],
    );
    expect(counter.count()).toBe(0);
    expect(
      (
        await client.execute({
          sql: "SELECT visibility FROM works WHERE id=?",
          args: [fixture.workIds[0]!],
        })
      ).rows[0]?.["visibility"],
    ).toBe("submitted_sealed");
    client.close();
  });
});
