/**
 * Round-9: an edition volume is resolved from the event's own category and
 * archival status — never from the `legacy-<n>` slug shape.
 *
 * - A current (non-archived) main round is read per event, so an unfinished
 *   sibling round of the same edition stays out of the page.
 * - An archived main round (including a direct child-round deep link) reads the
 *   whole edition closure: every archived competitive round plus the archived
 *   friendship (友谊赛) companion.
 * - Independent special events (winter/summer, off-site idle titles, …) reuse
 *   `edition_number` but are separate volumes and must never be folded in.
 */
import { describe, expect, it } from "vitest";

import {
  isEditionCompanionEvent,
  loadEditionEventIds,
} from "../apps/web/src/server/events/queries.js";
import { getReviewEventView } from "../apps/web/src/server/reviews/queries.js";
import { createP2Database, isoAt, seedEvent, seedReview, seedTrack } from "./helpers/p2-db.js";

type Db = Awaited<ReturnType<typeof createP2Database>>["client"];

interface SeededRound {
  readonly eventId: string;
  readonly reviewId: string;
}

interface RoundInput {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly category: "powlshaw_main" | "special_event";
  readonly status: "prep" | "writing" | "review" | "talk" | "archived";
  readonly edition: number;
  readonly reviewIndex: number;
}

async function seedRound(db: Db, input: RoundInput): Promise<SeededRound> {
  const eventId = await seedEvent(db, {
    id: input.id,
    slug: input.slug,
    title: input.title,
    category: input.category,
    status: input.status,
  });
  await db.execute({
    sql: "UPDATE events SET edition_number = ? WHERE id = ?",
    args: [input.edition, eventId],
  });
  const trackId = await seedTrack(db, {
    id: `track-${input.id}`,
    eventId,
    slug: "fiction",
    name: "虚构",
    trackVariant: "fantasy",
    sortOrder: 0,
  });
  // A submission-less (tea-room) review is enough to observe which events the
  // projection actually reads.
  const reviewId = await seedReview(db, {
    id: `review-${input.id}`,
    eventId,
    trackId,
    judgeDisplayName: `评者-${input.id}`,
    bodyMarkdown: `对 ${input.title} 的评议。`,
    bodyHtml: `<p>对 ${input.title} 的评议。</p>`,
    createdAt: isoAt(input.reviewIndex * 1000),
  });
  return { eventId, reviewId };
}

describe("isEditionCompanionEvent", () => {
  it("accepts archived main rounds and the friendship round", () => {
    expect(
      isEditionCompanionEvent({
        slug: "legacy-5",
        category: "powlshaw_main",
        status: "archived",
        edition_number: 5,
      }),
    ).toBe(true);
    expect(
      isEditionCompanionEvent({
        slug: "open-2025-final",
        category: "powlshaw_main",
        status: "archived",
        edition_number: 11,
      }),
    ).toBe(true);
    expect(
      isEditionCompanionEvent({
        slug: "legacy-5-friendship",
        category: "special_event",
        status: "archived",
        edition_number: 5,
      }),
    ).toBe(true);
  });

  it("never folds an independent special event because of its title", () => {
    expect(
      isEditionCompanionEvent({
        slug: "legacy-5-winter-2021",
        category: "special_event",
        status: "archived",
        edition_number: 5,
      }),
    ).toBe(false);
    expect(
      isEditionCompanionEvent({
        slug: "legacy-5-crisis",
        category: "special_event",
        status: "archived",
        edition_number: 5,
      }),
    ).toBe(false);
    // 外场 is a track inside the volume; a new special event that merely mentions
    // it in the title is an independent volume.
    expect(
      isEditionCompanionEvent({
        slug: "spring-2026-offsite",
        category: "special_event",
        status: "archived",
        edition_number: 5,
      }),
    ).toBe(false);
    expect(
      isEditionCompanionEvent({
        slug: "legacy-5-side",
        category: "special_event",
        status: "archived",
        edition_number: 5,
      }),
    ).toBe(false);
  });
});

describe("loadEditionEventIds", () => {
  it("merges every archived round of an edition and drops unfinished or independent events", async () => {
    const { client: db } = await createP2Database();
    const main = await seedRound(db, {
      id: "e-main-5",
      slug: "legacy-5",
      title: "第五届破晓",
      category: "powlshaw_main",
      status: "archived",
      edition: 5,
      reviewIndex: 1,
    });
    const child = await seedRound(db, {
      id: "e-round-2-5",
      slug: "legacy-5-round-2",
      title: "第五届 · 第二轮",
      category: "powlshaw_main",
      status: "archived",
      edition: 5,
      reviewIndex: 2,
    });
    const friendship = await seedRound(db, {
      id: "e-friendship-5",
      slug: "legacy-5-friendship",
      title: "第5届友谊赛",
      category: "special_event",
      status: "archived",
      edition: 5,
      reviewIndex: 3,
    });
    const winter = await seedRound(db, {
      id: "e-winter-5",
      slug: "legacy-5-winter-2021",
      title: "第5届破晓 · 2021年冬季活动",
      category: "special_event",
      status: "archived",
      edition: 5,
      reviewIndex: 4,
    });
    // Same edition, still in progress: must not leak into the archived volume.
    const unfinished = await seedRound(db, {
      id: "e-round-3-5",
      slug: "legacy-5-round-3",
      title: "第五届 · 第三轮",
      category: "powlshaw_main",
      status: "writing",
      edition: 5,
      reviewIndex: 5,
    });
    // A newly created special event whose title mentions 外场 is independent.
    const offsite = await seedRound(db, {
      id: "e-offsite-5",
      slug: "spring-2026-offsite",
      title: "第五届破晓 · 外场",
      category: "special_event",
      status: "archived",
      edition: 5,
      reviewIndex: 6,
    });

    const ids = await loadEditionEventIds(db, {
      id: main.eventId,
      slug: "legacy-5",
      category: "powlshaw_main",
      status: "archived",
      edition_number: 5,
    });

    expect(ids.sort()).toEqual([child.eventId, friendship.eventId, main.eventId].sort());
    for (const excluded of [winter, unfinished, offsite]) {
      expect(ids).not.toContain(excluded.eventId);
    }
  });

  it("resolves a non-legacy archived main round by edition instead of by slug", async () => {
    const { client: db } = await createP2Database();
    const first = await seedRound(db, {
      id: "e-open-2025",
      slug: "open-2025",
      title: "2025 公开赛",
      category: "powlshaw_main",
      status: "archived",
      edition: 11,
      reviewIndex: 1,
    });
    const final = await seedRound(db, {
      id: "e-open-2025-final",
      slug: "open-2025-final",
      title: "2025 公开赛 · 决赛",
      category: "powlshaw_main",
      status: "archived",
      edition: 11,
      reviewIndex: 2,
    });
    const friendship = await seedRound(db, {
      id: "e-open-2025-friendship",
      slug: "open-2025-friendship",
      title: "2025 友谊赛",
      category: "special_event",
      status: "archived",
      edition: 11,
      reviewIndex: 3,
    });

    const ids = await loadEditionEventIds(db, {
      id: final.eventId,
      slug: "open-2025-final",
      category: "powlshaw_main",
      status: "archived",
      edition_number: 11,
    });

    expect(ids.sort()).toEqual([final.eventId, first.eventId, friendship.eventId].sort());
  });

  it("reads a current main round per event even when its slug looks canonical", async () => {
    const { client: db } = await createP2Database();
    const current = await seedRound(db, {
      id: "e-current-11",
      slug: "legacy-11",
      title: "第十一届破晓",
      category: "powlshaw_main",
      status: "writing",
      edition: 11,
      reviewIndex: 1,
    });
    const archived = await seedRound(db, {
      id: "e-archived-11",
      slug: "legacy-11-round-1",
      title: "第十一届 · 第一轮",
      category: "powlshaw_main",
      status: "archived",
      edition: 11,
      reviewIndex: 2,
    });
    const friendship = await seedRound(db, {
      id: "e-friendship-11",
      slug: "legacy-11-friendship",
      title: "第11届友谊赛",
      category: "special_event",
      status: "writing",
      edition: 11,
      reviewIndex: 3,
    });

    const ids = await loadEditionEventIds(db, {
      id: current.eventId,
      slug: "legacy-11",
      category: "powlshaw_main",
      status: "writing",
      edition_number: 11,
    });

    expect(ids).toEqual([current.eventId]);
    expect(ids).not.toContain(archived.eventId);
    expect(ids).not.toContain(friendship.eventId);
  });

  it("aggregates the whole edition from a direct archived child-round link", async () => {
    const { client: db } = await createP2Database();
    const main = await seedRound(db, {
      id: "e-main-5",
      slug: "legacy-5",
      title: "第五届破晓",
      category: "powlshaw_main",
      status: "archived",
      edition: 5,
      reviewIndex: 1,
    });
    const child = await seedRound(db, {
      id: "e-round-2-5",
      slug: "legacy-5-round-2",
      title: "第五届 · 第二轮",
      category: "powlshaw_main",
      status: "archived",
      edition: 5,
      reviewIndex: 2,
    });
    const friendship = await seedRound(db, {
      id: "e-friendship-5",
      slug: "legacy-5-friendship",
      title: "第5届友谊赛",
      category: "special_event",
      status: "archived",
      edition: 5,
      reviewIndex: 3,
    });

    const ids = await loadEditionEventIds(db, {
      id: child.eventId,
      slug: "legacy-5-round-2",
      category: "powlshaw_main",
      status: "archived",
      edition_number: 5,
    });

    expect(ids.sort()).toEqual([child.eventId, friendship.eventId, main.eventId].sort());
  });

  it("keeps a standalone friendship page on the friendship event itself", async () => {
    const { client: db } = await createP2Database();
    const main = await seedRound(db, {
      id: "e-main-5",
      slug: "legacy-5",
      title: "第五届破晓",
      category: "powlshaw_main",
      status: "archived",
      edition: 5,
      reviewIndex: 1,
    });
    const friendship = await seedRound(db, {
      id: "e-friendship-5",
      slug: "legacy-5-friendship",
      title: "第5届友谊赛",
      category: "special_event",
      status: "archived",
      edition: 5,
      reviewIndex: 2,
    });

    const ids = await loadEditionEventIds(db, {
      id: friendship.eventId,
      slug: "legacy-5-friendship",
      category: "special_event",
      status: "archived",
      edition_number: 5,
    });

    expect(ids).toEqual([friendship.eventId]);
    expect(ids).not.toContain(main.eventId);
  });
});

describe("edition closure review projection", () => {
  it("reads the archived volume from a child-round deep link", async () => {
    const { client: db } = await createP2Database();
    const main = await seedRound(db, {
      id: "e-main-5",
      slug: "legacy-5",
      title: "第五届破晓",
      category: "powlshaw_main",
      status: "archived",
      edition: 5,
      reviewIndex: 1,
    });
    const child = await seedRound(db, {
      id: "e-round-2-5",
      slug: "legacy-5-round-2",
      title: "第五届 · 第二轮",
      category: "powlshaw_main",
      status: "archived",
      edition: 5,
      reviewIndex: 2,
    });
    const friendship = await seedRound(db, {
      id: "e-friendship-5",
      slug: "legacy-5-friendship",
      title: "第5届友谊赛",
      category: "special_event",
      status: "archived",
      edition: 5,
      reviewIndex: 3,
    });
    const winter = await seedRound(db, {
      id: "e-winter-5",
      slug: "legacy-5-winter-2021",
      title: "第5届破晓 · 2021年冬季活动",
      category: "special_event",
      status: "archived",
      edition: 5,
      reviewIndex: 4,
    });
    const unfinished = await seedRound(db, {
      id: "e-round-3-5",
      slug: "legacy-5-round-3",
      title: "第五届 · 第三轮",
      category: "powlshaw_main",
      status: "writing",
      edition: 5,
      reviewIndex: 5,
    });
    const offsite = await seedRound(db, {
      id: "e-offsite-5",
      slug: "spring-2026-offsite",
      title: "第五届破晓 · 外场",
      category: "special_event",
      status: "archived",
      edition: 5,
      reviewIndex: 6,
    });

    const view = await getReviewEventView(db, {
      eventSlug: "legacy-5-round-2",
      trackSlug: "fiction",
      now: new Date(isoAt(20_000)),
    });
    expect(view).not.toBeNull();
    if (view === null) return;

    const refs = view.teaRoomReviews.map((entry) => entry.reviewRef).sort();
    expect(refs).toEqual([main.reviewId, child.reviewId, friendship.reviewId].sort());
    for (const excluded of [winter, unfinished, offsite]) {
      expect(refs).not.toContain(excluded.reviewId);
    }
    expect(view.tracks.map((track) => track.slug)).toEqual(["fiction"]);
  });

  it("keeps the current round's page to that round only", async () => {
    const { client: db } = await createP2Database();
    const current = await seedRound(db, {
      id: "e-current-11",
      slug: "legacy-11",
      title: "第十一届破晓",
      category: "powlshaw_main",
      status: "writing",
      edition: 11,
      reviewIndex: 1,
    });
    const archived = await seedRound(db, {
      id: "e-archived-11",
      slug: "legacy-11-round-1",
      title: "第十一届 · 第一轮",
      category: "powlshaw_main",
      status: "archived",
      edition: 11,
      reviewIndex: 2,
    });
    const friendship = await seedRound(db, {
      id: "e-friendship-11",
      slug: "legacy-11-friendship",
      title: "第11届友谊赛",
      category: "special_event",
      status: "writing",
      edition: 11,
      reviewIndex: 3,
    });

    const view = await getReviewEventView(db, {
      eventSlug: "legacy-11",
      trackSlug: "fiction",
      now: new Date(isoAt(20_000)),
    });
    expect(view).not.toBeNull();
    if (view === null) return;

    expect(view.teaRoomReviews.map((entry) => entry.reviewRef)).toEqual([current.reviewId]);
    expect(view.teaRoomReviews.map((entry) => entry.reviewRef)).not.toContain(archived.reviewId);
    expect(view.teaRoomReviews.map((entry) => entry.reviewRef)).not.toContain(friendship.reviewId);
  });
});
