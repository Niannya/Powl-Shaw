/**
 * Round-9: the `/reviews` catalogue is an edition catalogue.
 *
 * - Archived competitive rounds of one edition collapse into a single row, and
 *   that row counts the visible work/review set of the whole archived volume
 *   (distinct works, friendship included, unfinished rounds excluded).
 * - A current (non-archived) round stays a per-event row even when it has zero
 *   reviews, so the current page can link to it. Archived events still only
 *   appear when they have visible reviews.
 * - Friendship events stay reachable as standalone pages, but never become
 *   catalogue rows. Directory visibility never implies write permission.
 */
import { describe, expect, it, vi } from "vitest";

import { getReviewsIndexView, getReviewEventView } from "../apps/web/src/server/reviews/queries.js";
import {
  createP2Database,
  isoAt,
  seedAuthor,
  seedEvent,
  seedReview,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db.js";

type Db = Awaited<ReturnType<typeof createP2Database>>["client"];

interface CatalogEventInput {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly category: "powlshaw_main" | "special_event";
  readonly status: "prep" | "writing" | "review" | "talk" | "archived";
  readonly editionNumber: number;
  readonly createdIndex: number;
  readonly workId?: string;
  readonly reuseWork?: boolean;
  readonly withWork?: boolean;
  readonly withReview?: boolean;
  readonly workVisibility?: "draft" | "pending_review" | "submitted_sealed" | "published";
  readonly authorRevealed?: boolean;
  readonly trackSlug?: string;
}

interface SeededCatalogEvent {
  readonly eventId: string;
  readonly submissionId: string | null;
  readonly reviewId: string | null;
}

async function seedCatalogEvent(
  db: Db,
  authorId: string,
  input: CatalogEventInput,
): Promise<SeededCatalogEvent> {
  const eventId = await seedEvent(db, {
    id: input.id,
    slug: input.slug,
    title: input.title,
    category: input.category,
    status: input.status,
    createdAt: isoAt(input.createdIndex * 10_000),
  });
  await db.execute({
    sql: "UPDATE events SET edition_number = ? WHERE id = ?",
    args: [input.editionNumber, eventId],
  });
  const trackId = await seedTrack(db, {
    id: `track-${input.id}`,
    eventId,
    slug: input.trackSlug ?? `track-${input.id}`,
    name: "正赛",
    sortOrder: 1,
  });
  if (input.withWork === false) {
    return { eventId, submissionId: null, reviewId: null };
  }

  const workId = input.workId ?? `work-${input.id}`;
  if (input.reuseWork !== true) {
    await seedWork(db, {
      id: workId,
      slug: `work-${input.id}`,
      title: `作品-${input.id}`,
      visibility: input.workVisibility ?? "published",
      initialPublishedAt: isoAt(input.createdIndex * 10_000),
    });
    await seedWorkAuthor(db, {
      workId,
      authorId,
      isRevealed: input.authorRevealed === false ? 0 : 1,
    });
  }
  const submissionId = await seedSubmission(db, {
    id: `submission-${input.id}`,
    eventId,
    trackId,
    workId,
    sortOrder: 1,
  });
  if (input.withReview === false) {
    return { eventId, submissionId, reviewId: null };
  }
  const reviewId = await seedReview(db, {
    id: `review-${input.id}`,
    eventId,
    trackId,
    submissionId,
    judgeDisplayName: `评者-${input.id}`,
    bodyMarkdown: `对 ${input.title} 的评议。`,
    bodyHtml: `<p>对 ${input.title} 的评议。</p>`,
    createdAt: isoAt(input.createdIndex * 10_000 + 500),
  });
  return { eventId, submissionId, reviewId };
}

function findBySlug<T extends { readonly eventSlug: string }>(
  items: readonly T[],
  slug: string,
): T | undefined {
  return items.find((item) => item.eventSlug === slug);
}

describe("getReviewsIndexView catalogue grouping", () => {
  it("counts distinct works for several volumes without a query per edition", async () => {
    const { client: db } = await createP2Database();
    const authorId = await seedAuthor(db, { id: "author-batch", slug: "author-batch" });
    for (const edition of [1, 2, 3]) {
      for (const round of [1, 2]) {
        const slug = "legacy-" + edition + (round === 1 ? "" : "-round-2");
        await seedCatalogEvent(db, authorId, {
          id: slug,
          slug,
          title: slug,
          category: "powlshaw_main",
          status: "archived",
          editionNumber: edition,
          createdIndex: edition * 10 + round,
          workId: "work-" + edition,
          reuseWork: round === 2,
        });
      }
    }

    const queries = vi.spyOn(db, "execute");
    try {
      const view = await getReviewsIndexView(db);
      expect(view.mainEvents).toHaveLength(3);
      for (const item of view.mainEvents) {
        expect(item.workCount).toBe(1);
        expect(item.reviewCount).toBe(2);
      }
      expect(queries.mock.calls.length).toBeLessThanOrEqual(3);
    } finally {
      queries.mockRestore();
    }
  });
  it("excludes archived friendship events and exposes the numeric edition", async () => {
    const { client: db } = await createP2Database();
    const authorId = await seedAuthor(db, {
      id: "author-index",
      slug: "index-author",
      displayName: "索引作者",
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-main",
      slug: "legacy-1",
      title: "第1届破晓",
      category: "powlshaw_main",
      status: "archived",
      editionNumber: 1,
      createdIndex: 1,
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-summer",
      slug: "legacy-2-writing-group-summer",
      title: "2019夏活",
      category: "special_event",
      status: "archived",
      editionNumber: 2,
      createdIndex: 2,
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-friendship",
      slug: "legacy-5-friendship",
      title: "第5届友谊赛",
      category: "special_event",
      status: "archived",
      editionNumber: 5,
      createdIndex: 3,
    });
    // A friendship-style companion outside the legacy slug window still belongs
    // to its volume, not to the catalogue.
    await seedCatalogEvent(db, authorId, {
      id: "event-friendship-open",
      slug: "open-2025-friendship",
      title: "2025 友谊赛",
      category: "special_event",
      status: "archived",
      editionNumber: 11,
      createdIndex: 4,
    });

    const view = await getReviewsIndexView(db);
    expect(view.mainEvents.map((item) => item.eventSlug)).toEqual(["legacy-1"]);
    expect(view.specialEvents.map((item) => item.eventSlug)).toEqual([
      "legacy-2-writing-group-summer",
    ]);
    expect(view.mainEvents[0]?.editionNumber).toBe(1);
    expect(view.specialEvents[0]?.editionNumber).toBe(2);
    expect(view.specialEvents[0]?.displayCode).toBe("第贰届");
  });

  it("merges archived rounds by edition with distinct works and visible reviews", async () => {
    const { client: db } = await createP2Database();
    const authorId = await seedAuthor(db, {
      id: "author-merge",
      slug: "merge-author",
      displayName: "合并作者",
    });

    // The same work advances through two archived rounds: the volume must count
    // it once (a naive sum would report three works including the friendship
    // round's own work), while both reviews remain distinct.
    await seedWork(db, {
      id: "work-shared",
      slug: "work-shared",
      title: "晋级作品",
      visibility: "published",
      initialPublishedAt: isoAt(1_000),
    });
    await seedWorkAuthor(db, { workId: "work-shared", authorId, isRevealed: 1 });

    await seedCatalogEvent(db, authorId, {
      id: "event-main-9",
      slug: "legacy-9",
      title: "第九届破晓",
      category: "powlshaw_main",
      status: "archived",
      editionNumber: 9,
      createdIndex: 1,
      workId: "work-shared",
      reuseWork: true,
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-round-2-9",
      slug: "legacy-9-round-2",
      title: "第九届 · 第二轮",
      category: "powlshaw_main",
      status: "archived",
      editionNumber: 9,
      createdIndex: 2,
      workId: "work-shared",
      reuseWork: true,
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-friendship-9",
      slug: "legacy-9-friendship",
      title: "第9届友谊赛",
      category: "special_event",
      status: "archived",
      editionNumber: 9,
      createdIndex: 3,
    });
    // Independent special events reuse the edition but keep their own row.
    await seedCatalogEvent(db, authorId, {
      id: "event-winter-9",
      slug: "legacy-9-winter-2026",
      title: "第9届破晓 · 2026年冬季活动",
      category: "special_event",
      status: "archived",
      editionNumber: 9,
      createdIndex: 4,
    });

    const view = await getReviewsIndexView(db);

    const merged = findBySlug(view.mainEvents, "legacy-9");
    expect(merged).toBeDefined();
    expect(view.mainEvents.map((item) => item.eventSlug)).not.toContain("legacy-9-round-2");
    expect(view.mainEvents.map((item) => item.eventSlug)).not.toContain("legacy-9-friendship");
    expect(merged!.workCount).toBe(2);
    expect(merged!.reviewCount).toBe(3);
    expect(merged!.editionNumber).toBe(9);
    expect(merged!.displayCode).toBe("第玖届");
    expect(findBySlug(view.specialEvents, "legacy-9-winter-2026")).toBeDefined();
  });

  it("counts the current zero-review row but keeps archived zero-review rows out", async () => {
    const { client: db } = await createP2Database();
    const authorId = await seedAuthor(db, {
      id: "author-current",
      slug: "current-author",
      displayName: "当期作者",
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-current-10",
      slug: "legacy-10",
      title: "第十届破晓",
      category: "powlshaw_main",
      status: "writing",
      editionNumber: 10,
      createdIndex: 1,
      withWork: false,
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-archived-8",
      slug: "legacy-8",
      title: "第八届破晓",
      category: "powlshaw_main",
      status: "archived",
      editionNumber: 8,
      createdIndex: 2,
      withWork: false,
    });

    const view = await getReviewsIndexView(db);
    const current = findBySlug(view.mainEvents, "legacy-10");
    expect(current).toBeDefined();
    expect(current!.reviewCount).toBe(0);
    expect(findBySlug(view.mainEvents, "legacy-8")).toBeUndefined();
  });

  it("keeps an archived edition volume reachable while the next round is still running", async () => {
    const { client: db } = await createP2Database();
    const authorId = await seedAuthor(db, {
      id: "author-running",
      slug: "running-author",
      displayName: "在办作者",
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-current-11",
      slug: "legacy-11",
      title: "第十一届破晓",
      category: "powlshaw_main",
      status: "writing",
      editionNumber: 11,
      createdIndex: 1,
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-archived-round-11",
      slug: "legacy-11-round-1",
      title: "第十一届 · 第一轮",
      category: "powlshaw_main",
      status: "archived",
      editionNumber: 11,
      createdIndex: 2,
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-friendship-11",
      slug: "legacy-11-friendship",
      title: "第11届友谊赛",
      category: "special_event",
      status: "archived",
      editionNumber: 11,
      createdIndex: 3,
    });

    const view = await getReviewsIndexView(db);
    const editionRows = view.mainEvents.filter((item) => item.editionNumber === 11);
    // The running round stays its own per-event row, and the archived half of
    // the same edition stays findable as one volume instead of disappearing.
    expect(editionRows.map((item) => item.eventSlug)).toEqual(["legacy-11", "legacy-11-round-1"]);
    const volume = findBySlug(editionRows, "legacy-11-round-1");
    expect(volume?.workCount).toBe(2);
    expect(volume?.reviewCount).toBe(2);
  });

  it("filters archived volume counts by source-event and unrevealed state", async () => {
    const { client: db } = await createP2Database();
    const authorId = await seedAuthor(db, {
      id: "author-hidden",
      slug: "hidden-author",
      displayName: "未揭面作者",
    });
    await seedCatalogEvent(db, authorId, {
      id: "event-visible-7",
      slug: "legacy-7",
      title: "第七届破晓",
      category: "powlshaw_main",
      status: "archived",
      editionNumber: 7,
      createdIndex: 1,
    });
    // Published work whose author is still unrevealed: its review must not be
    // counted into the archived catalogue row.
    await seedCatalogEvent(db, authorId, {
      id: "event-blind-7",
      slug: "legacy-7-round-2",
      title: "第七届 · 第二轮",
      category: "powlshaw_main",
      status: "archived",
      editionNumber: 7,
      createdIndex: 2,
      authorRevealed: false,
    });
    // A sealed work is not readable at all, so its review is invisible too.
    await seedCatalogEvent(db, authorId, {
      id: "event-sealed-7",
      slug: "legacy-7-round-3",
      title: "第七届 · 第三轮",
      category: "powlshaw_main",
      status: "archived",
      editionNumber: 7,
      createdIndex: 3,
      workVisibility: "submitted_sealed",
    });

    const view = await getReviewsIndexView(db);
    const merged = findBySlug(view.mainEvents, "legacy-7");
    expect(merged).toBeDefined();
    expect(merged!.reviewCount).toBe(1);
  });

  it("lists a current zero-review round without granting review write permission", async () => {
    const { client: db } = await createP2Database();
    const authorId = await seedAuthor(db, {
      id: "author-write",
      slug: "write-author",
      displayName: "作者",
    });
    const memberId = await seedUser(db, { id: "member-write", username: "member-write" });
    await seedCatalogEvent(db, authorId, {
      id: "event-prep-12",
      slug: "legacy-12",
      title: "第十二届破晓",
      category: "powlshaw_main",
      status: "prep",
      editionNumber: 12,
      createdIndex: 1,
      withWork: false,
    });

    const index = await getReviewsIndexView(db);
    expect(findBySlug(index.mainEvents, "legacy-12")).toBeDefined();

    const detail = await getReviewEventView(db, {
      eventSlug: "legacy-12",
      actorId: memberId,
      now: new Date(isoAt(10_000)),
    });
    expect(detail).not.toBeNull();
    expect(detail!.viewerState).not.toBeNull();
    expect(detail!.viewerState!.canWriteReview).toBe(false);
  });
});
