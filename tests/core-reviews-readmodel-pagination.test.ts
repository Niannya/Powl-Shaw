/**
 * Core regression: `/reviews/[eventSlug]` read-model truncation (round 7) and
 * the submitted-less ("tea room") anti-conformity fold.
 *
 * `getReviewEventView` used to return only the first 30 work groups and the
 * first 30 submission-less reviews. On the real corpus that hid
 * legacy-7-winter-2024 works 31..39 and 98 of legacy-6's 128 free reviews in a
 * track. These fixtures reproduce the loss deterministically and then prove the
 * full traversal is complete, duplicate-free and still gated.
 *
 * The second block covers 06 §3.1 / D71: before the review deadline a member who
 * has not written a review sees peer bodies folded, including submission-less
 * entries that have no work scope. Guests stay unfolded by spec.
 */
import { describe, expect, it } from "vitest";

import { getReviewEventView } from "../apps/web/src/server/reviews/queries.js";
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

const NOW = new Date("2026-12-01T00:00:00.000Z");
const EVENT_DEADLINE = "2027-01-01T00:00:00.000Z";
const AFTER_DEADLINE = new Date("2027-02-01T00:00:00.000Z");

const WORK_COUNT = 36;
const REVIEWED_WORK_COUNT = 35;
const FREE_REVIEW_COUNT = 35;
const OTHER_TRACK_FREE_COUNT = 5;

const TEA_BODIES = [
  "茶室散评甲，截稿前不该被未评成员读到。",
  "茶室散评乙，截稿前不该被未评成员读到。",
  "茶室散评丙，截稿前不该被未评成员读到。",
] as const;

interface Fixture {
  readonly db: Awaited<ReturnType<typeof createP2Database>>["client"];
  readonly eventId: string;
  readonly trackId: string;
  readonly otherTrackId: string;
  readonly rootTrackId: string;
  readonly memberId: string;
  readonly membersOnlySlug: string;
}

async function fixture(): Promise<Fixture> {
  const { client: db } = await createP2Database();
  const member = await seedUser(db, { id: "user-member", username: "member" });
  const owner = await seedAuthor(db, {
    id: "author-owner",
    slug: "owner",
    displayName: "原作者",
  });
  const event = await seedEvent(db, {
    id: "event-pagination",
    slug: "pagination-event",
    title: "分页回归赛",
    status: "archived",
  });
  const track = await seedTrack(db, {
    id: "track-main",
    eventId: event,
    slug: "main",
    name: "正赛",
  });
  const otherTrack = await seedTrack(db, {
    id: "track-other",
    eventId: event,
    slug: "other",
    name: "另一赛道",
  });
  // A theme root track sorts before the round tracks and holds no submissions;
  // every track shares the default `literary` variant on purpose, so a per-variant
  // count would report the active track's works for this empty root too.
  const rootTrack = await seedTrack(db, {
    id: "track-root",
    eventId: event,
    slug: "root",
    name: "题材根轨",
    sortOrder: -1,
  });

  for (let index = 1; index <= WORK_COUNT; index += 1) {
    const id = `work-${index}`;
    const work = await seedWork(db, {
      id,
      slug: id,
      title: `作品${index}`,
      visibility: "published",
      wordCount: 1000,
      initialPublishedAt: isoAt(index * 1000),
    });
    await seedWorkAuthor(db, { workId: work, authorId: owner, isRevealed: 1 });
    const submission = await seedSubmission(db, {
      id: `submission-${index}`,
      eventId: event,
      trackId: track,
      workId: work,
      sortOrder: index,
    });
    // The last work deliberately has no review: a work group must be reachable
    // even when it carries zero reviews.
    if (index <= REVIEWED_WORK_COUNT) {
      await seedReview(db, {
        id: `review-work-${index}`,
        eventId: event,
        trackId: track,
        submissionId: submission,
        judgeDisplayName: `评者${index}`,
        bodyMarkdown: `对作品${index}的评议。`,
        bodyHtml: `<p>对作品${index}的评议。</p>`,
        createdAt: isoAt(index * 1000),
      });
    }
  }

  for (let index = 1; index <= FREE_REVIEW_COUNT; index += 1) {
    await seedReview(db, {
      id: `free-${index}`,
      eventId: event,
      trackId: track,
      submissionId: null,
      judgeDisplayName: `散评者${index}`,
      bodyMarkdown: `无投稿自由评议${index}。`,
      bodyHtml: `<p>无投稿自由评议${index}。</p>`,
      createdAt: isoAt(100_000 + index * 1000),
    });
  }
  for (let index = 1; index <= OTHER_TRACK_FREE_COUNT; index += 1) {
    await seedReview(db, {
      id: `other-free-${index}`,
      eventId: event,
      trackId: otherTrack,
      submissionId: null,
      judgeDisplayName: `他赛道散评者${index}`,
      bodyMarkdown: `他赛道散评${index}。`,
      bodyHtml: `<p>他赛道散评${index}。</p>`,
      createdAt: isoAt(200_000 + index * 1000),
    });
  }

  const membersOnly = await seedWork(db, {
    id: "work-members-only",
    slug: "work-members-only",
    title: "会员限定作品",
    visibility: "members_only",
  });
  await seedWorkAuthor(db, { workId: membersOnly, authorId: owner, isRevealed: 1 });
  const membersOnlySubmission = await seedSubmission(db, {
    id: "submission-members-only",
    eventId: event,
    trackId: track,
    workId: membersOnly,
    sortOrder: 999,
  });
  await seedReview(db, {
    id: "review-members-only",
    eventId: event,
    trackId: track,
    submissionId: membersOnlySubmission,
    judgeDisplayName: "会员限定评议",
    bodyMarkdown: "会员限定评议正文。",
    bodyHtml: "<p>会员限定评议正文。</p>",
    createdAt: isoAt(300_000),
  });

  return {
    db,
    eventId: event,
    trackId: track,
    otherTrackId: otherTrack,
    rootTrackId: rootTrack,
    memberId: member,
    membersOnlySlug: "work-members-only",
  };
}

describe("getReviewEventView completeness", () => {
  it("returns every visible work group, including #31..N and zero-review works", async () => {
    const f = await fixture();
    const view = await getReviewEventView(f.db, { eventSlug: "pagination-event", now: NOW });
    expect(view).not.toBeNull();

    const slugs = view!.workGroups.map((group) =>
      group.work.kind === "work" ? group.work.workSlug : `placeholder:${group.groupKey}`,
    );
    // Red on the truncated read model: it stopped at 30.
    expect(slugs).toHaveLength(WORK_COUNT);
    expect(new Set(slugs).size).toBe(WORK_COUNT);
    expect(slugs.slice(0, 3)).toEqual(["work-1", "work-2", "work-3"]);
    expect(slugs).toContain("work-31");
    expect(slugs).toContain(`work-${WORK_COUNT}`);

    const tail = view!.workGroups.find(
      (group) => group.work.kind === "work" && group.work.workSlug === `work-${WORK_COUNT}`,
    );
    expect(tail).toBeDefined();
    expect(tail!.work.kind === "work" ? tail!.work.indexLabel : "").toBe(String(WORK_COUNT));
    expect(tail!.reviews).toHaveLength(0);

    const matrixSlugs = view!.matrixRows.map((row) =>
      row.entry.kind === "work" ? row.entry.workSlug : "",
    );
    expect(matrixSlugs).toHaveLength(WORK_COUNT);
    expect(matrixSlugs).toContain(`work-${WORK_COUNT}`);

    const mainTrack = view!.tracks.find((track) => track.slug === "main");
    expect(mainTrack!.workCount).toBe(WORK_COUNT);
    expect(mainTrack!.reviewCount).toBe(REVIEWED_WORK_COUNT);
  });

  it("filters empty theme roots, opens the first track with works, and counts per track id", async () => {
    const f = await fixture();
    const view = await getReviewEventView(f.db, { eventSlug: "pagination-event", now: NOW });
    // `root` sorts first but has no submissions and no free reviews: it is not
    // offered. `other` has free reviews, so it stays. `other` shares the same
    // variant as `main`; the old per-variant count reported `main`'s works for it.
    expect(view!.activeTrackSlug).toBe("main");
    expect(view!.workGroups).toHaveLength(WORK_COUNT);
    const bySlug = new Map(view!.tracks.map((track) => [track.slug, track]));
    expect(bySlug.has("root")).toBe(false);
    expect(bySlug.get("other")!.workCount).toBe(0);
    expect(bySlug.get("main")!.workCount).toBe(WORK_COUNT);
    expect(view!.tracks.map((track) => track.slug)).toEqual(["main", "other"]);

    // An explicit empty track falls back to the default instead of showing an
    // empty tab that is no longer offered.
    const explicit = await getReviewEventView(f.db, {
      eventSlug: "pagination-event",
      trackSlug: "root",
      now: NOW,
    });
    expect(explicit!.activeTrackSlug).toBe("main");
    expect(explicit!.workGroups).toHaveLength(WORK_COUNT);
  });

  it("returns every submission-less review of the active track, including #31..N", async () => {
    const f = await fixture();
    const view = await getReviewEventView(f.db, { eventSlug: "pagination-event", now: NOW });
    const refs = view!.teaRoomReviews.map((entry) => entry.reviewRef);
    expect(refs).toHaveLength(FREE_REVIEW_COUNT);
    expect(new Set(refs).size).toBe(FREE_REVIEW_COUNT);
    expect(refs).toContain("free-31");
    expect(refs).toContain(`free-${FREE_REVIEW_COUNT}`);
    // Other tracks stay out of the active-track tea room.
    expect(refs.some((ref) => ref.startsWith("other-free-"))).toBe(false);
    expect(view!.activeTrackSlug).toBe("main");
  });

  it("traverses the whole read model without duplicate groups or entries", async () => {
    const f = await fixture();
    const view = await getReviewEventView(f.db, { eventSlug: "pagination-event", now: NOW });
    const groupKeys = view!.workGroups.map((group) => group.groupKey);
    expect(new Set(groupKeys).size).toBe(groupKeys.length);

    const reviewRefs = [
      ...view!.workGroups.flatMap((group) => group.reviews.map((entry) => entry.reviewRef)),
      ...view!.teaRoomReviews.map((entry) => entry.reviewRef),
    ];
    expect(reviewRefs).toHaveLength(REVIEWED_WORK_COUNT + FREE_REVIEW_COUNT);
    expect(new Set(reviewRefs).size).toBe(reviewRefs.length);

    const trackKeys = view!.workGroups.map((group) => group.groupKey);
    expect(trackKeys).toEqual(view!.matrixRows.map((row) => row.rowKey));
  });

  it("keeps a members-only work and its reviews masked for a guest", async () => {
    const f = await fixture();
    const view = await getReviewEventView(f.db, { eventSlug: "pagination-event", now: NOW });
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(f.membersOnlySlug);
    expect(serialized).not.toContain("review-members-only");
    expect(serialized).not.toContain("会员限定评议正文");
    expect(
      view!.workGroups.some(
        (group) => group.work.kind === "work" && group.work.workSlug === f.membersOnlySlug,
      ),
    ).toBe(false);
    expect(view!.tracks.find((track) => track.slug === "main")!.workCount).toBe(WORK_COUNT);
  });
});

describe("getReviewEventView access predicates under full pagination", () => {
  it("keeps peer bodies on visible works readable before the deadline", async () => {
    const { client: db } = await createP2Database();
    const member = await seedUser(db, { id: "blind-reader", username: "blind-reader" });
    const owner = await seedAuthor(db, {
      id: "blind-owner",
      slug: "blind-owner",
      displayName: "盲审作者",
    });
    const event = await seedEvent(db, {
      id: "event-blind",
      slug: "blind-event",
      title: "盲审赛",
      status: "review",
      reviewDeadlineAt: EVENT_DEADLINE,
    });
    const track = await seedTrack(db, {
      id: "track-blind",
      eventId: event,
      slug: "blind",
      name: "盲审正赛",
    });
    const work = await seedWork(db, {
      id: "work-blind",
      slug: "work-blind",
      title: "盲审作品",
      visibility: "published",
      initialPublishedAt: isoAt(1000),
    });
    await seedWorkAuthor(db, { workId: work, authorId: owner, isRevealed: 1 });
    const submission = await seedSubmission(db, {
      id: "submission-blind",
      eventId: event,
      trackId: track,
      workId: work,
      sortOrder: 1,
    });
    await seedReview(db, {
      id: "review-blind",
      eventId: event,
      trackId: track,
      submissionId: submission,
      judgeDisplayName: "盲审评委",
      bodyMarkdown: "这段评议在截稿前也能阅读。",
      bodyHtml: "<p>这段评议在截稿前也能阅读。</p>",
      createdAt: isoAt(2000),
    });

    const folded = await getReviewEventView(db, {
      eventSlug: "blind-event",
      actorId: member,
      now: NOW,
    });
    expect(folded!.isBeforeReviewDeadline).toBe(true);
    expect(folded!.workGroups).toHaveLength(1);
    expect(folded!.workGroups[0]!.reviews).toHaveLength(1);
    const cells = Object.values(folded!.matrixRows[0]!.cellsByReviewerKey);
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect(cell).not.toHaveProperty("density");
      expect(cell.excerpt85).not.toBe("");
    }
    expect(JSON.stringify(folded)).toContain("这段评议在截稿前也能阅读。");

    const unfolded = await getReviewEventView(db, {
      eventSlug: "blind-event",
      actorId: member,
      now: NOW,
      revealFolded: true,
    });
    expect(unfolded!.workGroups[0]!.reviews).toHaveLength(1);
    expect(unfolded!.workGroups[0]!.reviews[0]!.reviewRef).toBe("review-blind");
  });

  it("shows submission-less reviews before and after a member writes", async () => {
    const { client: db } = await createP2Database();
    const member = await seedUser(db, { id: "tea-reader", username: "tea-reader" });
    const otherMember = await seedUser(db, { id: "tea-other", username: "tea-other" });
    const owner = await seedAuthor(db, {
      id: "tea-owner",
      slug: "tea-owner",
      displayName: "茶室作者",
    });
    const event = await seedEvent(db, {
      id: "event-tea",
      slug: "tea-event",
      title: "茶室折叠赛",
      status: "review",
      reviewDeadlineAt: EVENT_DEADLINE,
    });
    const track = await seedTrack(db, {
      id: "track-tea",
      eventId: event,
      slug: "tea",
      name: "茶室",
    });
    const work = await seedWork(db, {
      id: "work-tea",
      slug: "work-tea",
      title: "茶室作品",
      visibility: "published",
      initialPublishedAt: isoAt(1000),
    });
    await seedWorkAuthor(db, { workId: work, authorId: owner, isRevealed: 1 });
    const submission = await seedSubmission(db, {
      id: "submission-tea",
      eventId: event,
      trackId: track,
      workId: work,
      sortOrder: 1,
    });
    for (const [index, body] of TEA_BODIES.entries()) {
      await seedReview(db, {
        id: `tea-free-${index + 1}`,
        eventId: event,
        trackId: track,
        submissionId: null,
        judgeDisplayName: `茶客${index + 1}`,
        bodyMarkdown: body,
        bodyHtml: `<p>${body}</p>`,
        createdAt: isoAt(10_000 + index * 1000),
      });
    }

    const guest = await getReviewEventView(db, { eventSlug: "tea-event", now: NOW });
    expect(guest!.viewerState).toBeNull();
    expect(guest!.teaRoomReviews).toHaveLength(TEA_BODIES.length);
    for (const body of TEA_BODIES) expect(JSON.stringify(guest)).toContain(body);

    const folded = await getReviewEventView(db, {
      eventSlug: "tea-event",
      actorId: member,
      now: NOW,
    });
    expect(folded!.isBeforeReviewDeadline).toBe(true);
    expect(folded!.teaRoomReviews).toHaveLength(TEA_BODIES.length);
    for (const body of TEA_BODIES) expect(JSON.stringify(folded)).toContain(body);

    const revealed = await getReviewEventView(db, {
      eventSlug: "tea-event",
      actorId: member,
      now: NOW,
      revealFolded: true,
    });
    expect(revealed!.teaRoomReviews).toHaveLength(TEA_BODIES.length);

    await seedReview(db, {
      id: "member-own-review",
      eventId: event,
      trackId: track,
      submissionId: submission,
      judgeDisplayName: "本成员的评议",
      reviewerUserId: member,
      bodyMarkdown: "本成员已经评议。",
      bodyHtml: "<p>本成员已经评议。</p>",
      createdAt: isoAt(20_000),
    });
    const afterReviewing = await getReviewEventView(db, {
      eventSlug: "tea-event",
      actorId: member,
      now: NOW,
    });
    expect(afterReviewing!.viewerState!.myEditableReviewRefs).toContain("member-own-review");
    expect(afterReviewing!.teaRoomReviews).toHaveLength(TEA_BODIES.length);

    // After the deadline the fold no longer applies to a non-reviewing member.
    const afterDeadline = await getReviewEventView(db, {
      eventSlug: "tea-event",
      actorId: otherMember,
      now: AFTER_DEADLINE,
    });
    expect(afterDeadline!.isBeforeReviewDeadline).toBe(false);
    expect(afterDeadline!.teaRoomReviews).toHaveLength(TEA_BODIES.length);
  });

  it("opens a submission-less track when the event has no works", async () => {
    const { client: db } = await createP2Database();
    const event = await seedEvent(db, {
      id: "event-free-only",
      slug: "free-only-event",
      title: "散评专场",
      status: "archived",
    });
    const track = await seedTrack(db, {
      id: "track-free-only",
      eventId: event,
      slug: "free-only",
      name: "散评",
      trackVariant: "special",
      sortOrder: 1,
    });
    for (let index = 1; index <= FREE_REVIEW_COUNT; index += 1) {
      await seedReview(db, {
        id: `free-only-${index}`,
        eventId: event,
        trackId: track,
        submissionId: null,
        judgeDisplayName: `散评者${index}`,
        bodyMarkdown: `无作品散评${index}。`,
        bodyHtml: `<p>无作品散评${index}。</p>`,
        createdAt: isoAt(100_000 + index * 1000),
      });
    }
    const view = await getReviewEventView(db, { eventSlug: "free-only-event", now: NOW });
    expect(view!.activeTrackSlug).toBe("free-only");
    expect(view!.workGroups).toHaveLength(0);
    expect(view!.teaRoomReviews).toHaveLength(FREE_REVIEW_COUNT);
  });
});
