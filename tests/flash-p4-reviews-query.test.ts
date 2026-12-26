import { describe, expect, it } from "vitest";

import { getReviewEventView, getReviewsIndexView } from "../apps/web/src/server/reviews/queries.js";
import {
  createP2Database,
  seedAuthor,
  seedEvent,
  seedJudge,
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

interface Fixture {
  readonly db: Awaited<ReturnType<typeof createP2Database>>["client"];
  readonly eventId: string;
  readonly trackId: string;
  readonly teaTrackId: string;
  readonly workSlug: string;
  readonly memberId: string;
  readonly readerId: string;
  readonly boundReviewId: string;
  readonly freeReviewId: string;
}

async function fixture(): Promise<Fixture> {
  const { client: db } = await createP2Database();
  const member = await seedUser(db, { id: "user-member", username: "member" });
  const reader = await seedUser(db, { id: "user-reader", username: "reader" });
  const judgeUser = await seedUser(db, { id: "user-judge", username: "judge" });
  const owner = await seedAuthor(db, {
    id: "author-owner",
    slug: "owner",
    displayName: "原作者",
    claimedByUserId: member,
  });
  const judgeAuthor = await seedAuthor(db, {
    id: "author-judge",
    slug: "judge-author",
    displayName: "评委",
    claimedByUserId: judgeUser,
  });
  const event = await seedEvent(db, {
    id: "event-1",
    slug: "review-event",
    title: "评议事件",
    status: "review",
    reviewDeadlineAt: EVENT_DEADLINE,
  });
  const track = await seedTrack(db, {
    id: "track-main",
    eventId: event,
    slug: "main",
    name: "正赛",
  });
  const teaTrack = await seedTrack(db, {
    id: "track-tea",
    eventId: event,
    slug: "tea",
    name: "茶室",
  });
  await db.execute({
    sql: "UPDATE event_tracks SET is_tea_room = 1 WHERE id = ?",
    args: [teaTrack],
  });
  const work = await seedWork(db, {
    id: "work-1",
    slug: "work-visible",
    title: "可见作品",
    visibility: "published",
    wordCount: 1200,
  });
  await seedWorkAuthor(db, {
    workId: work,
    authorId: owner,
    isRevealed: 1,
    postscript: "作者附言",
  });
  const sealed = await seedWork(db, {
    id: "work-sealed",
    slug: "work-sealed",
    title: "封存作品",
    visibility: "submitted_sealed",
  });
  await seedWorkAuthor(db, { workId: sealed, authorId: owner, isRevealed: 1 });
  const membersOnly = await seedWork(db, {
    id: "work-members",
    slug: "work-members",
    title: "会员作品",
    visibility: "members_only",
  });
  await seedWorkAuthor(db, { workId: membersOnly, authorId: owner, isRevealed: 1 });

  await seedSubmission(db, {
    id: "submission-main",
    eventId: event,
    trackId: track,
    workId: work,
    sortOrder: 1,
  });
  await seedSubmission(db, {
    id: "submission-sealed",
    eventId: event,
    trackId: track,
    workId: sealed,
    sortOrder: 2,
  });
  await seedSubmission(db, {
    id: "submission-members",
    eventId: event,
    trackId: track,
    workId: membersOnly,
    sortOrder: 3,
  });

  const judge = await seedJudge(db, {
    eventId: event,
    userId: judgeUser,
    authorId: judgeAuthor,
    alias: "绑定评委",
  });
  const bound = await seedReview(db, {
    id: "review-bound",
    eventId: event,
    trackId: track,
    submissionId: "submission-main",
    judgeId: judge,
    judgeDisplayName: "绑定评委",
    reviewerUserId: judgeUser,
    bodyMarkdown: "绑定评委的长评。",
    bodyHtml: "<p>绑定评委的长评。</p>",
    passVote: "pass",
  });
  const free = await seedReview(db, {
    id: "review-free",
    eventId: event,
    trackId: track,
    submissionId: "submission-main",
    judgeDisplayName: "夜航船",
    reviewerUserId: member,
    bodyMarkdown: "自由署名短评。",
    bodyHtml: "<p>自由署名短评。</p>",
    passVote: "fail",
  });
  await seedReview(db, {
    id: "review-free-2",
    eventId: event,
    trackId: track,
    submissionId: "submission-main",
    judgeDisplayName: "夜航船",
    reviewerUserId: judgeUser,
    bodyMarkdown: "同笔名另一则。",
    bodyHtml: "<p>同笔名另一则。</p>",
  });
  await seedReview(db, {
    id: "review-tea",
    eventId: event,
    trackId: teaTrack,
    submissionId: null,
    judgeDisplayName: "茶室客人",
    bodyMarkdown: "茶室散评。",
    bodyHtml: "<p>茶室散评。</p>",
  });
  await db.execute({
    sql: `INSERT INTO review_citations
            (id, from_review_id, to_review_id, quoted_excerpt, quote_prefix, quote_suffix, target_paragraph_index, created_at)
          VALUES (?, ?, ?, ?, '', '', ?, ?)`,
    args: ["citation-1", "review-tea", "review-free", "被引段落", 4, NOW.toISOString()],
  });
  await db.execute({
    sql: `INSERT INTO review_postscripts
            (id, review_id, user_id, author_id, display_alias, is_work_author, content_text, created_at)
          VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    args: ["postscript-1", "review-free", member, owner, "作者甲", "感谢评议。", NOW.toISOString()],
  });

  return {
    db,
    eventId: event,
    trackId: track,
    teaTrackId: teaTrack,
    workSlug: "work-visible",
    memberId: member,
    readerId: reader,
    boundReviewId: bound,
    freeReviewId: free,
  };
}

describe("getReviewsIndexView", () => {
  it("groups events and counts works and reviews", async () => {
    const f = await fixture();
    const view = await getReviewsIndexView(f.db);
    const items = [...view.mainEvents, ...view.specialEvents];
    const item = items.find((entry) => entry.eventSlug === "review-event");
    expect(item).toBeDefined();
    expect(item!.workCount).toBe(2); // D77 excludes the sealed work from public totals.
    expect(item!.reviewCount).toBe(4);
    expect(item).not.toHaveProperty("longReviewCount");
    expect(item!.href).toBe("/reviews/review-event");
  });
});

describe("getReviewEventView", () => {
  it("returns null for an unknown event", async () => {
    const f = await fixture();
    expect(await getReviewEventView(f.db, { eventSlug: "nope" })).toBeNull();
  });

  it("hides sealed and members-only works from guests", async () => {
    const f = await fixture();
    const view = await getReviewEventView(f.db, { eventSlug: "review-event", now: NOW });
    expect(view).not.toBeNull();
    expect(view!.matrixRows).toHaveLength(1);
    expect(view!.matrixRows[0]!.entry.kind).toBe("work");
    if (view!.matrixRows[0]!.entry.kind === "work") {
      expect(view!.matrixRows[0]!.entry.workSlug).toBe("work-visible");
    }
    expect(view!.viewerState).toBeNull();
    expect(view!.tracks.find((track) => track.slug === "main")!.workCount).toBe(1);
  });

  it("projects both directions of tea-room citations, postscripts and seconds", async () => {
    const f = await fixture();
    await f.db.execute("UPDATE review_postscripts SET review_id='review-tea'");
    await f.db.execute(
      "INSERT INTO review_seconds SELECT 'review-tea',id,created_at FROM event_judges",
    );
    await f.db.execute(
      "INSERT INTO review_citations SELECT 'reverse','review-free','review-tea','反向引用','','',0,created_at FROM reviews WHERE id='review-free'",
    );
    const view = await getReviewEventView(f.db, { eventSlug: "review-event", trackSlug: "tea" });
    expect(view?.teaRoomReviews[0]).toMatchObject({
      outgoingCitations: [
        {
          targetJudgeDisplayName: "夜航船",
          targetWorkSlug: "work-visible",
          targetWorkTitle: "可见作品",
        },
      ],
      incomingCitations: [{ fromReviewRef: "review-free" }],
      postscripts: [{ postscript: { contentText: "感谢评议。" } }],
      seconds: [{ judgeDisplayName: "绑定评委" }],
    });
  });
  it("uses the target review signature and work when citing across works", async () => {
    const f = await fixture();
    const workId = await seedWork(f.db, { slug: "source", title: "来源", visibility: "published" });
    await seedWorkAuthor(f.db, { workId, authorId: "author-owner" });
    const submissionId = await seedSubmission(f.db, {
      eventId: f.eventId,
      trackId: f.trackId,
      workId,
    });
    const source = await seedReview(f.db, { eventId: f.eventId, trackId: f.trackId, submissionId });
    await f.db.execute({ sql: "UPDATE review_citations SET from_review_id=?", args: [source] });
    const view = await getReviewEventView(f.db, { eventSlug: "review-event", trackSlug: "main" });
    const quote = view?.workGroups.flatMap((g) => g.reviews).find((r) => r.reviewRef === source)
      ?.outgoingCitations[0];
    expect(quote).toMatchObject({
      targetReviewRef: "review-free",
      targetJudgeDisplayName: "夜航船",
      targetWorkSlug: "work-visible",
      targetWorkTitle: "可见作品",
    });
  });
  it("keeps tea-room reviews out of the work groups", async () => {
    const f = await fixture();
    const view = await getReviewEventView(f.db, {
      eventSlug: "review-event",
      now: NOW,
      trackSlug: "tea",
    });
    expect(view!.teaRoomReviews).toHaveLength(1);
    expect(view!.teaRoomReviews[0]!.reviewRef).toBe("review-tea");
    expect(
      view!.workGroups.every(
        (group) => !group.reviews.some((entry) => entry.reviewRef === "review-tea"),
      ),
    ).toBe(true);
  });

  it("shows peer reviews before the deadline with or without a legacy reveal parameter", async () => {
    const f = await fixture();
    const folded = await getReviewEventView(f.db, {
      eventSlug: "review-event",
      actorId: f.readerId,
      now: NOW,
    });
    expect(folded!.isBeforeReviewDeadline).toBe(true);
    expect(folded!.workGroups[0]!.reviews.length).toBeGreaterThan(0);
    expect(folded!.matrixRows[0]!.cellsByReviewerKey).toBeDefined();
    for (const cell of Object.values(folded!.matrixRows[0]!.cellsByReviewerKey)) {
      expect(cell).not.toHaveProperty("density");
      expect(cell.excerpt85).not.toBe("");
    }
    const unfolded = await getReviewEventView(f.db, {
      eventSlug: "review-event",
      actorId: f.readerId,
      now: NOW,
      revealFolded: true,
    });
    expect(unfolded!.workGroups[0]!.reviews.length).toBeGreaterThan(0);
  });

  it("does not fold after the deadline", async () => {
    const f = await fixture();
    const view = await getReviewEventView(f.db, {
      eventSlug: "review-event",
      actorId: f.readerId,
      now: AFTER_DEADLINE,
    });
    expect(view!.isBeforeReviewDeadline).toBe(false);
    expect(view!.workGroups[0]!.reviews.length).toBeGreaterThan(0);
  });

  it("unfolds once the viewer has submitted the work", async () => {
    const f = await fixture();
    const extra = await seedAuthor(f.db, {
      id: "author-second",
      slug: "second",
      displayName: "第二作者",
      claimedByUserId: f.memberId,
    });
    await seedWorkAuthor(f.db, { workId: "work-1", authorId: extra, isRevealed: 1 });
    const view = await getReviewEventView(f.db, {
      eventSlug: "review-event",
      actorId: f.memberId,
      now: NOW,
    });
    expect(view!.viewerState!.submittedWorkSlugs).toContain("work-visible");
    expect(view!.workGroups[0]!.reviews.length).toBeGreaterThan(0);
  });

  it("aggregates citations, postscripts and pass votes", async () => {
    const f = await fixture();
    const view = await getReviewEventView(f.db, { eventSlug: "review-event", now: NOW });
    const group = view!.workGroups[0]!;
    expect(group.hotCitedParagraphs[0]).toMatchObject({
      paragraphIndex: 4,
      citationCount: 1,
      sampleExcerpt: "被引段落",
    });
    const free = group.reviews.find((entry) => entry.reviewRef === "review-free");
    expect(free).toBeDefined();
    expect(free!.passVote).toBe("fail");
    expect(free!.postscripts[0]!.postscript.contentText).toBe("感谢评议。");
    expect(free!.incomingCitations[0]!.fromReviewRef).toBe("review-tea");
    expect(view!.matrixRows[0]!.voteSummary).toEqual({
      passCount: 1,
      failCount: 1,
      abstainCount: 0,
    });
  });

  it("gives each free alias its own trail while a bound judge stays stable", async () => {
    const f = await fixture();
    const view = await getReviewEventView(f.db, { eventSlug: "review-event", now: NOW });
    expect(view!.reviewerTrails.length).toBe(3);
    const freeTrails = view!.reviewerTrails.filter((trail) => trail.judgeDisplayName === "夜航船");
    expect(freeTrails).toHaveLength(2);
    expect(freeTrails[0]!.reviewerTrailKey).not.toBe(freeTrails[1]!.reviewerTrailKey);
    expect(new Set(view!.reviewerTrails.map((trail) => trail.reviewerTrailKey)).size).toBe(3);
    expect(JSON.stringify(view)).not.toContain("user-member");
  });

  it("returns the full read model and reports no next page", async () => {
    const f = await fixture();
    for (let index = 0; index < 125; index += 1) {
      await seedReview(f.db, {
        id: `filler-${index}`,
        eventId: f.eventId,
        trackId: f.trackId,
        submissionId: "submission-main",
        judgeDisplayName: `评议人${index}`,
        bodyMarkdown: "填充短评。",
        bodyHtml: "<p>填充短评。</p>",
      });
    }
    const view = await getReviewEventView(f.db, { eventSlug: "review-event", now: NOW });
    expect(view!.nextCursor).toBeNull();
    expect(view!.workGroups).toHaveLength(1);
    expect(view!.workGroups[0]!.reviews).toHaveLength(128);
    expect(view!.teaRoomReviews).toHaveLength(0);
    expect(view!.matrixRows[0]!.cellsByReviewerKey).toBeDefined();
  });
});
