import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAuthorOwnership, loadAuthorProfile } from "../apps/web/src/server/auth/author-profile";
import {
  approvePenNameClaim,
  listClaimableAuthors,
  listOwnClaims,
  rejectPenNameClaim,
  submitPenNameClaim,
} from "../apps/web/src/server/auth/claims";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { getDatabase } from "../apps/web/src/server/db";
import { POST as adminClaimPOST } from "../apps/web/src/app/api/admin/claims/[id]/route";
import {
  GET as deskClaimsGET,
  POST as deskClaimsPOST,
} from "../apps/web/src/app/api/desk/claims/route";
import { GET as ownershipGET } from "../apps/web/src/app/api/private/author-ownership/[slug]/route";
import { takeDownWork } from "../apps/web/src/server/works/takedown";
import {
  countRows,
  createP2Database,
  jsonRequest,
  P2_NOW,
  seedAskboxItem,
  seedAuthor,
  seedClaim,
  seedEvent,
  seedJudge,
  seedReadingBook,
  seedReadingEssay,
  seedReview,
  seedSession,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedWorkMark,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../apps/web/src/server/db")>();
  return { ...actual, getDatabase: vi.fn() };
});

type Database = Awaited<ReturnType<typeof createP2Database>>;

let db: Database;

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(async () => {
  vi.mocked(getDatabase).mockReset();
  await db.client.close();
});

async function sessionCookie(userId: string): Promise<string> {
  const token = `p2-session-${userId}`;
  await seedSession(db.client, {
    userId,
    tokenHash: hashSessionToken(token),
    createdAt: P2_NOW,
    expiresAt: "2027-12-01T00:00:00.000Z",
  });
  return `ps_session=${token}`;
}

function profileRequest(url: string, cookie?: string, body?: unknown): Request {
  if (body === undefined) {
    return new Request(url, { headers: cookie === undefined ? {} : { cookie } });
  }
  return jsonRequest(url, body, cookie === undefined ? {} : { headers: { cookie } });
}

async function seedReviewFixture(
  options: {
    workVisibility?: "draft" | "pending_review" | "submitted_sealed" | "published" | "members_only";
    deleted?: boolean;
  } = {},
) {
  const authorUserId = await seedUser(db.client, { username: "author-account" });
  const author = await seedAuthor(db.client, {
    slug: "review-author",
    displayName: "评议作者",
    claimedByUserId: authorUserId,
  });
  const event = await seedEvent(db.client, { slug: "event-r", title: "第十届" });
  const track = await seedTrack(db.client, { eventId: event, trackVariant: "fantasy" });
  const work = await seedWork(db.client, {
    slug: "review-work",
    title: "评议作品",
    visibility: options.workVisibility ?? "published",
  });
  await seedWorkAuthor(db.client, { workId: work, authorId: author });
  const submission = await seedSubmission(db.client, {
    eventId: event,
    trackId: track,
    workId: work,
  });
  const judge = await seedJudge(db.client, { eventId: event, authorId: author, alias: "评委甲" });
  await seedReview(db.client, {
    eventId: event,
    trackId: track,
    submissionId: submission,
    judgeId: null,
    reviewerUserId: authorUserId,
    judgeDisplayName: "自由署名",
    bodyHtml: "<p>未绑定评议</p>",
    createdAt: "2026-12-05T00:00:00.000Z",
  });
  await seedReview(db.client, {
    eventId: event,
    trackId: track,
    submissionId: submission,
    judgeId: judge,
    judgeDisplayName: "评委甲",
    bodyHtml: "<p>绑定评议 <strong>正文</strong></p>",
    createdAt: "2026-12-04T00:00:00.000Z",
    deletedAt: options.deleted ? "2026-12-04T00:00:00.000Z" : null,
  });
  return { author, authorUserId, event, track, work, submission, judge };
}

describe("author profile · 评议专栏 (D71)", () => {
  it("keeps free-signature reviews out even when reviewer_user_id is the author's account", async () => {
    const fixture = await seedReviewFixture();
    const profile = await loadAuthorProfile(db.client, "review-author");
    expect(profile).not.toBeNull();
    if (!profile) return;
    expect(profile.reviews).toHaveLength(1);
    const review = profile.reviews[0];
    expect(review).toBeDefined();
    if (!review) return;
    expect(review.judgeDisplayName).toBe("评委甲");
    expect(review.excerptText).toBe("绑定评议 正文");
    expect(review.eventSlug).toBe("event-r");
    expect(review.eventTitle).toBe("第十届");
    expect(review.trackVariant).toBe("fantasy");
    expect(review.workSlug).toBe("review-work");
    expect(review.workTitle).toBe("评议作品");
    expect(review.publishedYear).toBe("2026");
    expect(fixture.authorUserId.length).toBeGreaterThan(0);
  });

  it("projects only an explicitly self-signed review with the current profile name and excludes removed events", async () => {
    const fixture = await seedReviewFixture();
    await db.client.execute({
      sql: "UPDATE users SET profile_nickname='书信' WHERE id=?",
      args: [fixture.authorUserId],
    });
    await db.client.execute({
      sql: "UPDATE reviews SET as_self=1 WHERE event_id=? AND judge_id IS NULL",
      args: [fixture.event],
    });
    const profile = await loadAuthorProfile(db.client, "review-author");
    expect(profile?.reviews.map((r) => r.judgeDisplayName)).toEqual(["书信", "评委甲"]);
    expect(JSON.stringify(profile)).not.toContain(fixture.authorUserId);
    await db.client.execute({
      sql: "UPDATE events SET taken_down_at=? WHERE id=?",
      args: [P2_NOW, fixture.event],
    });
    expect((await loadAuthorProfile(db.client, "review-author"))?.reviews).toHaveLength(0);
  });
  it("drops deleted reviews and hides unpublished work titles", async () => {
    const fixture = await seedReviewFixture({ deleted: true });
    expect(fixture.author).toBeTruthy();
    const profile = await loadAuthorProfile(db.client, "review-author");
    expect(profile?.reviews).toHaveLength(0);
  });

  it("never exposes the work of a sealed submission in reviews", async () => {
    const fixture = await seedReviewFixture({ workVisibility: "submitted_sealed" });
    expect(fixture.judge).toBeTruthy();
    const profile = await loadAuthorProfile(db.client, "review-author");
    expect(profile).not.toBeNull();
    if (!profile) return;
    expect(profile.reviews).toEqual([]);
  });
});

describe("author profile · one account homepage", () => {
  it("links formerly isolated pens without exposing account identifiers", async () => {
    const userId = "user-isolated-0001";
    await seedUser(db.client, { id: userId, username: "isolated" });
    await seedAuthor(db.client, {
      slug: "isolated-author",
      displayName: "孤名",
      claimedByUserId: userId,
      linkVisibility: "strictly_isolated",
    });
    await seedAuthor(db.client, {
      slug: "isolated-sibling",
      displayName: "同号",
      claimedByUserId: userId,
      linkVisibility: "public_grouped",
    });
    const profile = await loadAuthorProfile(db.client, "isolated-author");
    expect(profile).not.toBeNull();
    if (!profile) return;
    expect(profile.relatedAuthors.map((p) => p.slug).sort()).toEqual([
      "isolated-author",
      "isolated-sibling",
    ]);
    expect(profile.redirectTo).toBe(`/authors/${profile.author.slug}`);
    const serialized = JSON.stringify(profile);
    expect(serialized).not.toContain(userId);
    expect(serialized).not.toContain("claimed_by_user_id");
    expect(serialized).not.toContain("data-user-id");
  });

  it("links every same-account pen and excludes strangers", async () => {
    const owner = await seedUser(db.client, { username: "owner" });
    const stranger = await seedUser(db.client, { username: "stranger" });
    await seedAuthor(db.client, {
      slug: "main",
      displayName: "主名",
      claimedByUserId: owner,
      linkVisibility: "public_grouped",
    });
    await seedAuthor(db.client, {
      slug: "sibling",
      displayName: "别名",
      claimedByUserId: owner,
      linkVisibility: "public_grouped",
    });
    await seedAuthor(db.client, {
      slug: "isolated-sibling",
      displayName: "隔离别名",
      claimedByUserId: owner,
      linkVisibility: "strictly_isolated",
    });
    await seedAuthor(db.client, {
      slug: "stranger-author",
      displayName: "外人",
      claimedByUserId: stranger,
      linkVisibility: "public_grouped",
    });
    const profile = await loadAuthorProfile(db.client, "main");
    expect(profile).not.toBeNull();
    if (!profile) return;
    expect(profile.relatedAuthors.map(({ slug }) => slug).sort()).toEqual([
      "isolated-sibling",
      "main",
      "sibling",
    ]);
    expect(JSON.stringify(profile)).not.toContain(owner);
  });
});

describe("author profile · 作品陈列", () => {
  it("lists all published works regardless of legacy credit flags", async () => {
    const author = await seedAuthor(db.client, { slug: "works-author", displayName: "历史署名" });
    const coauthor = await seedAuthor(db.client, { slug: "works-coauthor" });
    const event = await seedEvent(db.client, { slug: "event-w", title: "冬季赛" });
    const track = await seedTrack(db.client, {
      eventId: event,
      trackVariant: "scifi",
      name: "科幻",
    });

    const visible = await seedWork(db.client, {
      slug: "visible-work",
      title: "可见篇",
      motifTag: "海",
      initialPublishedAt: "2026-03-01T00:00:00.000Z",
    });
    await seedWorkAuthor(db.client, { workId: visible, authorId: author });
    await seedSubmission(db.client, { eventId: event, trackId: track, workId: visible });

    const orphanAlias = await seedWork(db.client, {
      slug: "orphan-alias-work",
      initialPublishedAt: "2026-02-01T00:00:00.000Z",
    });
    await seedWorkAuthor(db.client, { workId: orphanAlias, authorId: author, stageAliasCode: "x" });
    await seedWorkAuthor(db.client, {
      workId: orphanAlias,
      authorId: coauthor,
      isRevealed: 0,
      stageAliasCode: null,
    });

    const anonymous = await seedWork(db.client, {
      slug: "anonymous-work",
      initialPublishedAt: "2026-01-01T00:00:00.000Z",
    });
    await seedWorkAuthor(db.client, {
      workId: anonymous,
      authorId: author,
      stageAliasCode: "st-x",
    });
    await seedWorkAuthor(db.client, {
      workId: anonymous,
      authorId: coauthor,
      isRevealed: 0,
      stageAliasCode: "st-x",
    });

    for (const slug of ["draft-work", "pending-work", "sealed-work", "members-work"]) {
      const hidden = await seedWork(db.client, {
        slug,
        visibility:
          slug === "draft-work"
            ? "draft"
            : slug === "pending-work"
              ? "pending_review"
              : slug === "sealed-work"
                ? "submitted_sealed"
                : "members_only",
      });
      await seedWorkAuthor(db.client, { workId: hidden, authorId: author });
    }

    const unrevealed = await seedWork(db.client, { slug: "unrevealed-work" });
    await seedWorkAuthor(db.client, { workId: unrevealed, authorId: author, isRevealed: 0 });

    const ulid = await seedWork(db.client, { slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV" });
    await seedWorkAuthor(db.client, { workId: ulid, authorId: author });

    const profile = await loadAuthorProfile(db.client, "works-author");
    expect(profile).not.toBeNull();
    if (!profile) return;
    expect(JSON.stringify(profile)).not.toContain("历史署名");
    expect(profile.works.map((work) => work.slug).sort()).toEqual([
      "anonymous-work",
      "orphan-alias-work",
      "unrevealed-work",
      "visible-work",
    ]);
    expect(
      profile.works.every((w) => w.bylines.kind === "signed" && !w.bylines.authors.length),
    ).toBe(true);
    expect(profile.works[0]?.motifTag).toBe("海");
    expect(profile.works[0]?.tags).toEqual(["海"]);
    expect(profile.works[0]?.eventBadge).toEqual({
      slug: "event-w",
      title: "冬季赛",
      editionNumber: null,
      roundCode: null,
    });
    expect(profile.works[0]?.trackVariant).toBe("scifi");
    expect(profile.works[0]?.trackName).toBe("科幻");
    expect(profile.works[0]?.reviewsHref).toBe("/reviews/event-w");
  });
});

describe("author profile · 点格子与读后感", () => {
  it("shows public marks only and caps tags and memo", async () => {
    const reader = await seedUser(db.client, { username: "reader" });
    const author = await seedAuthor(db.client, { slug: "mark-author", claimedByUserId: reader });
    const published = await seedWork(db.client, { slug: "marked-work", title: "被标记" });
    await seedWorkAuthor(db.client, { workId: published, authorId: author });
    const hidden = await seedWork(db.client, { slug: "private-mark-work" });
    await seedWorkAuthor(db.client, { workId: hidden, authorId: author });
    const draft = await seedWork(db.client, { slug: "draft-mark-work", visibility: "draft" });
    await seedWorkAuthor(db.client, { workId: draft, authorId: author });

    await seedWorkMark(db.client, {
      userId: reader,
      authorId: author,
      targetType: "work",
      targetId: published,
      readStatus: "done",
      tags: ["一", "二", "三", "四", "五", "超长标签超长标签超长标签超长标签超长标签"],
      shortMemo: "目".repeat(200),
      isPublic: 1,
      updatedAt: "2026-03-01T00:00:00.000Z",
    });
    await seedWorkMark(db.client, {
      userId: reader,
      authorId: author,
      targetType: "work",
      targetId: hidden,
      readStatus: "reading",
      isPublic: 0,
    });
    await seedWorkMark(db.client, {
      userId: reader,
      authorId: author,
      targetType: "work",
      targetId: draft,
      readStatus: "wish",
      isPublic: 1,
    });

    const profile = await loadAuthorProfile(db.client, "mark-author");
    expect(profile).not.toBeNull();
    if (!profile) return;
    expect(profile.readingMarks).toHaveLength(1);
    const mark = profile.readingMarks[0];
    expect(mark).toBeDefined();
    if (!mark) return;
    expect(mark.slug).toBe("marked-work");
    expect(mark.readStatus).toBe("done");
    expect(mark.tags).toHaveLength(5);
    expect(mark.shortMemo).toHaveLength(140);
    expect(mark.updatedDateLabel).toBe("2026-03-01");
  });

  it("hides marks on taken-down books and members-only essays outside public books", async () => {
    const reader = await seedUser(db.client, { username: "book-reader" });
    const author = await seedAuthor(db.client, { slug: "essay-author", claimedByUserId: reader });
    const activeBook = await seedReadingBook(db.client, {
      slug: "active-book",
      title: "在读",
      uploadedById: reader,
    });
    const takenDown = await seedReadingBook(db.client, {
      slug: "gone-book",
      title: "下架",
      status: "taken_down",
      uploadedById: reader,
    });
    await seedWorkMark(db.client, {
      userId: reader,
      authorId: author,
      targetType: "reading_book",
      targetId: activeBook,
      readStatus: "reading",
    });
    await seedWorkMark(db.client, {
      userId: reader,
      authorId: author,
      targetType: "reading_book",
      targetId: takenDown,
      readStatus: "reading",
    });
    await seedReadingEssay(db.client, {
      bookId: activeBook,
      authorId: author,
      title: "公开读后感",
      visibility: "public",
    });
    await seedReadingEssay(db.client, {
      bookId: activeBook,
      authorId: author,
      title: "会员读后感",
      visibility: "members_only",
    });
    await seedReadingEssay(db.client, {
      bookId: takenDown,
      authorId: author,
      title: "下架读后感",
      visibility: "public",
    });

    const profile = await loadAuthorProfile(db.client, "essay-author");
    expect(profile).not.toBeNull();
    if (!profile) return;
    expect(profile.readingMarks.map((mark) => mark.slug)).toEqual(["active-book"]);
    expect(profile.readingEssays.map((essay) => essay.title)).toEqual(["公开读后感"]);
  });
});

describe("author profile · 问讯处与公开字段", () => {
  it("shows only answered_public items and hides sealed work targets", async () => {
    const asker = await seedUser(db.client, { username: "asker" });
    const author = await seedAuthor(db.client, {
      slug: "ask-author",
      claimedByUserId: await seedUser(db.client, { username: "ask-author-owner" }),
    });
    const published = await seedWork(db.client, { slug: "ask-work" });
    await seedWorkAuthor(db.client, { workId: published, authorId: author });
    const sealed = await seedWork(db.client, {
      slug: "ask-sealed",
      visibility: "submitted_sealed",
    });
    await seedWorkAuthor(db.client, { workId: sealed, authorId: author });

    await seedAskboxItem(db.client, {
      scopeType: "author_room",
      targetAuthorId: author,
      senderUserId: asker,
      questionText: "公开问题",
      answerHtml: "<p>公开回答</p>",
      status: "answered_public",
      answeredAt: "2026-03-02T00:00:00.000Z",
    });
    await seedAskboxItem(db.client, {
      scopeType: "author_room",
      targetAuthorId: author,
      senderUserId: asker,
      questionText: "保留问题",
      answerHtml: "<p>保留回答</p>",
      status: "answered_held",
    });
    await seedAskboxItem(db.client, {
      scopeType: "author_room",
      targetAuthorId: author,
      senderUserId: asker,
      questionText: "待答问题",
      status: "pending_private",
    });
    await seedAskboxItem(db.client, {
      scopeType: "author_room",
      targetAuthorId: author,
      targetWorkId: published,
      senderUserId: asker,
      questionText: "作品问题",
      answerHtml: "<p>作品回答</p>",
      status: "answered_public",
      answeredAt: "2026-03-01T00:00:00.000Z",
    });
    await seedAskboxItem(db.client, {
      scopeType: "author_room",
      targetAuthorId: author,
      targetWorkId: sealed,
      senderUserId: asker,
      questionText: "封存问题",
      answerHtml: "<p>封存回答</p>",
      status: "answered_public",
    });

    const profile = await loadAuthorProfile(db.client, "ask-author");
    expect(profile).not.toBeNull();
    if (!profile) return;
    expect(profile.askboxItems.map((item) => item.questionText)).toEqual(["公开问题", "作品问题"]);
    expect(profile.askboxItems[0]?.answerHtml).toBe("<p>公开回答</p>");
  });

  it("hides a work-targeted answer once the target work is taken down", async () => {
    const admin = await seedUser(db.client, { username: "ask-takedown-admin", role: "admin" });
    const asker = await seedUser(db.client, { username: "ask-takedown-asker" });
    const author = await seedAuthor(db.client, {
      slug: "ask-takedown-author",
      claimedByUserId: await seedUser(db.client, { username: "ask-takedown-author-owner" }),
    });
    const work = await seedWork(db.client, {
      slug: "ask-takedown-work",
      visibility: "published",
    });
    await seedWorkAuthor(db.client, { workId: work, authorId: author });
    await seedAskboxItem(db.client, {
      scopeType: "author_room",
      targetAuthorId: author,
      targetWorkId: work,
      senderUserId: asker,
      questionText: "下架前可见",
      answerHtml: "<p>回答</p>",
      status: "answered_public",
      answeredAt: "2026-03-02T00:00:00.000Z",
    });

    const before = await loadAuthorProfile(db.client, "ask-takedown-author");
    expect(before?.askboxItems.map((item) => item.questionText)).toEqual(["下架前可见"]);

    const outcome = await takeDownWork(db.client, {
      actorId: admin,
      workSlug: "ask-takedown-work",
      now: new Date(P2_NOW),
    });
    expect(outcome.ok).toBe(true);

    const after = await loadAuthorProfile(db.client, "ask-takedown-author");
    expect(after).not.toBeNull();
    expect(after?.askboxItems).toEqual([]);
  });

  it("serializes only public author fields", async () => {
    const userId = await seedUser(db.client, { username: "private-owner" });
    await seedAuthor(db.client, {
      slug: "public-author",
      displayName: "公开名",
      bioMarkdown: "小传",
      claimedByUserId: userId,
      inboxRssTokenHash: "secret-rss-hash",
      linkVisibility: "strictly_isolated",
    });
    const profile = await loadAuthorProfile(db.client, "public-author");
    expect(profile).not.toBeNull();
    if (!profile) return;
    expect(profile.author).toMatchObject({
      slug: expect.stringMatching(/^[a-f0-9]{8}$/u),
      displayName: expect.stringMatching(/^破晓读者·/u),
      bioMarkdown: "",
      askboxEnabled: true,
      allowRobotsIndex: false,
    });
    const serialized = JSON.stringify(profile);
    expect(serialized).not.toContain(userId);
    expect(serialized).not.toContain("secret-rss-hash");
    expect(serialized).not.toContain("inbox_rss_token_hash");
    expect(serialized).not.toContain("claimed_by_user_id");
  });

  it("returns null for an unknown author slug", async () => {
    await expect(loadAuthorProfile(db.client, "missing-author")).resolves.toBeNull();
  });
});

describe("author ownership · domain + private route", () => {
  it("answers owner and non-owner without leaking other accounts", async () => {
    const owner = await seedUser(db.client, { username: "drawer-owner" });
    const other = await seedUser(db.client, { username: "drawer-other" });
    await seedAuthor(db.client, { slug: "drawer-author", claimedByUserId: owner });

    const asOwner = await loadAuthorOwnership(db.client, { id: owner }, "drawer-author");
    expect(asOwner).toEqual({
      isOwner: true,
      drawerHref: "/desk/drawer",
      authorSlug: "drawer-author",
    });
    const asOther = await loadAuthorOwnership(db.client, { id: other }, "drawer-author");
    expect(asOther).toEqual({
      isOwner: false,
      drawerHref: null,
      authorSlug: "drawer-author",
    });
    await expect(loadAuthorOwnership(db.client, { id: owner }, "no-author")).resolves.toBeNull();
  });

  it("returns 200 with private headers for the owner", async () => {
    const owner = await seedUser(db.client, { username: "route-owner" });
    await seedAuthor(db.client, { slug: "route-author", claimedByUserId: owner });
    const cookie = await sessionCookie(owner);
    vi.mocked(getDatabase).mockResolvedValue(db);

    const response = await ownershipGET(
      new Request("http://localhost/private", { headers: { cookie } }),
      {
        params: Promise.resolve({ slug: "route-author" }),
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      isOwner: true,
      drawerHref: "/desk/drawer",
      authorSlug: "route-author",
    });
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")?.toLowerCase()).toContain("cookie");
  });

  it("returns 401 anonymously and 404 for a missing author", async () => {
    vi.mocked(getDatabase).mockResolvedValue(db);
    const anonymous = await ownershipGET(new Request("http://localhost/private"), {
      params: Promise.resolve({ slug: "route-author" }),
    });
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual({ error: "unauthorized" });
    expect(anonymous.headers.get("cache-control")).toContain("private");

    const userId = await seedUser(db.client, { username: "404-user" });
    const cookie = await sessionCookie(userId);
    const missing = await ownershipGET(
      new Request("http://localhost/private", { headers: { cookie } }),
      {
        params: Promise.resolve({ slug: "missing-author" }),
      },
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toContain("no-store");
  });

  it("returns isOwner=false for a logged-in non-owner", async () => {
    const userId = await seedUser(db.client, { username: "non-owner" });
    await seedAuthor(db.client, { slug: "someone-else" });
    const cookie = await sessionCookie(userId);
    vi.mocked(getDatabase).mockResolvedValue(db);
    const response = await ownershipGET(
      new Request("http://localhost/private", { headers: { cookie } }),
      {
        params: Promise.resolve({ slug: "someone-else" }),
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      isOwner: false,
      drawerHref: null,
      authorSlug: "someone-else",
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});

describe("pen-name claims · submit", () => {
  it("resolves credited target works and records the requested visibility", async () => {
    const user = await seedUser(db.client, { username: "claimant" });
    const author = await seedAuthor(db.client, { slug: "claim-author" });
    const work = await seedWork(db.client, { slug: "claim-work" });
    await seedWorkAuthor(db.client, { workId: work, authorId: author });

    const result = await submitPenNameClaim(db.client, {
      userId: user,
      rawInput: {
        authorSlug: "claim-author",
        targetWorkSlugs: ["claim-work"],
        requestedLinkVisibility: "strictly_isolated",
        proofNote: "旧账号证明",
      },
      now: new Date(P2_NOW),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.authorSlug).toBe("claim-author");

    const row = await db.client.execute({
      sql: "SELECT target_work_ids_json, requested_link_visibility, status FROM pen_name_claims WHERE id = ?",
      args: [result.claimId],
    });
    expect(row.rows[0]?.["status"]).toBe("pending");
    expect(row.rows[0]?.["requested_link_visibility"]).toBe("strictly_isolated");
    expect(JSON.parse(String(row.rows[0]?.["target_work_ids_json"]))).toEqual([work]);
  });

  it("rejects duplicate pending claims but allows resubmission after rejection", async () => {
    const user = await seedUser(db.client, { username: "resubmitter" });
    await seedAuthor(db.client, { slug: "resubmit-author" });
    const input = {
      userId: user,
      rawInput: {
        authorSlug: "resubmit-author",
        targetWorkSlugs: [],
        requestedLinkVisibility: "public_grouped",
        proofNote: "证明",
      },
      now: new Date(P2_NOW),
    };
    const first = await submitPenNameClaim(db.client, input);
    expect(first.ok).toBe(true);
    const duplicate = await submitPenNameClaim(db.client, input);
    expect(duplicate).toMatchObject({ ok: false, code: "claim_exists", status: 409 });

    if (first.ok) {
      await db.client.execute({
        sql: "UPDATE pen_name_claims SET status = 'rejected' WHERE id = ?",
        args: [first.claimId],
      });
    }
    const resubmitted = await submitPenNameClaim(db.client, input);
    expect(resubmitted.ok).toBe(true);
  });

  it("rejects unusable pen names and fabricated target works", async () => {
    const user = await seedUser(db.client, { username: "guard-user" });
    await seedAuthor(db.client, { slug: "not-claimable", isClaimable: 0 });
    await seedAuthor(db.client, { slug: "already-claimed" });
    await db.client.execute({
      sql: "UPDATE authors SET claimed_by_user_id = ? WHERE slug = ?",
      args: [user, "already-claimed"],
    });
    await seedAuthor(db.client, { slug: "target-owner" });
    const stranger = await seedAuthor(db.client, { slug: "stranger-owner" });
    const someoneElseWork = await seedWork(db.client, { slug: "not-mine" });
    await seedWorkAuthor(db.client, { workId: someoneElseWork, authorId: stranger });

    const base = {
      userId: user,
      now: new Date(P2_NOW),
    };
    await expect(
      submitPenNameClaim(db.client, {
        ...base,
        rawInput: {
          authorSlug: "not-claimable",
          targetWorkSlugs: [],
          proofNote: "证明",
        },
      }),
    ).resolves.toMatchObject({ ok: false, code: "author_not_claimable", status: 409 });
    await expect(
      submitPenNameClaim(db.client, {
        ...base,
        rawInput: {
          authorSlug: "already-claimed",
          targetWorkSlugs: [],
          proofNote: "证明",
        },
      }),
    ).resolves.toMatchObject({ ok: false, code: "author_already_claimed", status: 409 });
    await expect(
      submitPenNameClaim(db.client, {
        ...base,
        rawInput: {
          authorSlug: "target-owner",
          targetWorkSlugs: ["not-mine"],
          proofNote: "证明",
        },
      }),
    ).resolves.toMatchObject({ ok: false, code: "invalid_target", status: 400 });
    await expect(
      submitPenNameClaim(db.client, {
        ...base,
        rawInput: { authorSlug: "", targetWorkSlugs: [], proofNote: "" },
      }),
    ).resolves.toMatchObject({ ok: false, code: "invalid_input", status: 400 });
    expect(await countRows(db.client, "pen_name_claims")).toBe(0);
  });

  it("charges the claim_submit rate limit", async () => {
    const user = await seedUser(db.client, { username: "spammer" });
    const now = new Date(P2_NOW);
    for (let index = 0; index < 6; index += 1) {
      await seedAuthor(db.client, { slug: `target-${index}` });
    }
    const results = [] as Awaited<ReturnType<typeof submitPenNameClaim>>[];
    for (let index = 0; index < 6; index += 1) {
      results.push(
        await submitPenNameClaim(db.client, {
          userId: user,
          rawInput: {
            authorSlug: `target-${index}`,
            targetWorkSlugs: [],
            proofNote: "证明",
          },
          now,
        }),
      );
    }
    expect(results.slice(0, 5).every((result) => result.ok)).toBe(true);
    expect(results[5]).toMatchObject({ ok: false, code: "rate_limited", status: 429 });
  });
});

describe("pen-name claims · approval and rejection", () => {
  it("approves atomically, auto-rejects siblings, notifies and returns 13-plane cache tags", async () => {
    const claimant = await seedUser(db.client, { username: "winner" });
    const loser = await seedUser(db.client, { username: "loser" });
    const reviewer = await seedUser(db.client, { username: "admin", role: "admin" });
    const author = await seedAuthor(db.client, { slug: "decision-author" });
    const otherAuthor = await seedAuthor(db.client, { slug: "other-author" });
    await seedAuthor(db.client, {
      slug: "winner-sibling",
      claimedByUserId: claimant,
      linkVisibility: "public_grouped",
    });
    await seedAuthor(db.client, {
      slug: "winner-isolated",
      claimedByUserId: claimant,
      linkVisibility: "strictly_isolated",
    });
    await seedAuthor(db.client, {
      slug: "reviewer-profile",
      claimedByUserId: reviewer,
      linkVisibility: "public_grouped",
    });
    const claim = await seedClaim(db.client, {
      userId: claimant,
      authorId: author,
      proofNote: "证明",
      status: "pending",
    });
    const rival = await seedClaim(db.client, {
      userId: loser,
      authorId: author,
      status: "pending",
    });
    const unrelated = await seedClaim(db.client, {
      userId: claimant,
      authorId: otherAuthor,
      status: "pending",
    });

    const result = await approvePenNameClaim(db.client, {
      claimId: claim,
      reviewerId: reviewer,
      now: new Date(P2_NOW),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.authorSlug).toBe("decision-author");
    expect(result.affectedUserIds).toEqual([claimant, loser]);
    expect(result.cacheTags).toEqual(
      expect.arrayContaining([
        "author:decision-author",
        "author:winner-sibling",
        "public-profiles",
      ]),
    );
    // The reviewer's own pen name is not part of the claimant's account.
    expect(result.cacheTags).not.toContain("author:reviewer-profile");
    expect(result.cacheTags).toContain("author:winner-isolated");

    const authorRow = await db.client.execute({
      sql: "SELECT claimed_by_user_id FROM authors WHERE slug = 'decision-author'",
      args: [],
    });
    expect(authorRow.rows[0]?.["claimed_by_user_id"]).toBe(claimant);
    const statuses = await db.client.execute({
      sql: "SELECT id, status FROM pen_name_claims ORDER BY id",
      args: [],
    });
    const byId = new Map(statuses.rows.map((row) => [String(row["id"]), String(row["status"])]));
    expect(byId.get(claim)).toBe("approved");
    expect(byId.get(rival)).toBe("rejected");
    expect(byId.get(unrelated)).toBe("pending");
    expect(await countRows(db.client, "notifications", "type = 'claim_decided'")).toBe(2);
  });

  it("refuses to overwrite an already claimed pen name", async () => {
    const claimant = await seedUser(db.client, { username: "late-claimant" });
    const incumbent = await seedUser(db.client, { username: "incumbent" });
    const reviewer = await seedUser(db.client, { username: "admin-2", role: "admin" });
    const author = await seedAuthor(db.client, { slug: "taken-author" });
    await db.client.execute({
      sql: "UPDATE authors SET claimed_by_user_id = ? WHERE slug = ?",
      args: [incumbent, "taken-author"],
    });
    const claim = await seedClaim(db.client, {
      userId: claimant,
      authorId: author,
      status: "pending",
    });

    const result = await approvePenNameClaim(db.client, {
      claimId: claim,
      reviewerId: reviewer,
      now: new Date(P2_NOW),
    });
    expect(result).toMatchObject({ ok: false, code: "author_already_claimed", status: 409 });
    const row = await db.client.execute({
      sql: "SELECT status FROM pen_name_claims WHERE id = ?",
      args: [claim],
    });
    expect(row.rows[0]?.["status"]).toBe("pending");
  });

  it("rejects non-pending and unknown claims, and notifies on rejection", async () => {
    const claimant = await seedUser(db.client, { username: "rejectee" });
    const reviewer = await seedUser(db.client, { username: "admin-3", role: "admin" });
    const author = await seedAuthor(db.client, { slug: "reject-author" });
    const claim = await seedClaim(db.client, {
      userId: claimant,
      authorId: author,
      status: "pending",
    });

    const rejected = await rejectPenNameClaim(db.client, {
      claimId: claim,
      reviewerId: reviewer,
      now: new Date(P2_NOW),
    });
    expect(rejected.ok).toBe(true);
    expect(await countRows(db.client, "notifications", "type = 'claim_decided'")).toBe(1);
    await expect(
      rejectPenNameClaim(db.client, {
        claimId: claim,
        reviewerId: reviewer,
        now: new Date(P2_NOW),
      }),
    ).resolves.toMatchObject({ ok: false, code: "claim_not_pending", status: 409 });
    await expect(
      rejectPenNameClaim(db.client, {
        claimId: "missing-claim",
        reviewerId: reviewer,
        now: new Date(P2_NOW),
      }),
    ).resolves.toMatchObject({ ok: false, code: "not_found", status: 404 });
  });

  it("lists only the caller's claims and escapes claimable-author search", async () => {
    const mine = await seedUser(db.client, { username: "lister" });
    const other = await seedUser(db.client, { username: "other-lister" });
    const myAuthor = await seedAuthor(db.client, { slug: "listed-author" });
    const otherAuthor = await seedAuthor(db.client, { slug: "foreign-author" });
    await seedClaim(db.client, { userId: mine, authorId: myAuthor });
    await seedClaim(db.client, { userId: other, authorId: otherAuthor });

    const own = await listOwnClaims(db.client, mine);
    expect(own.map((claim) => claim.authorSlug)).toEqual(["listed-author"]);
    expect(own[0]?.status).toBe("pending");

    await seedAuthor(db.client, { slug: "literal-percent", displayName: "100%_real" });
    await seedAuthor(db.client, { slug: "wildcard-decoy", displayName: "100Xreal" });
    const claimedAuthor = await seedAuthor(db.client, {
      slug: "claimed-search",
      displayName: "100%_claimed",
    });
    await db.client.execute({
      sql: "UPDATE authors SET claimed_by_user_id = ? WHERE id = ?",
      args: [mine, claimedAuthor],
    });
    const notClaimable = await seedAuthor(db.client, {
      slug: "closed-search",
      displayName: "100%_closed",
      isClaimable: 0,
    });
    expect(notClaimable.length).toBeGreaterThan(0);

    const escaped = await listClaimableAuthors(db.client, "100%_");
    expect(escaped.map((author) => author.slug)).toEqual(["literal-percent"]);
    const wildcard = await listClaimableAuthors(db.client, "%");
    expect(wildcard.map((author) => author.slug)).toEqual(["literal-percent"]);

    for (let index = 0; index < 21; index += 1) {
      await seedAuthor(db.client, { slug: `bulk-${index}`, displayName: `批量作者 ${index}` });
    }
    const capped = await listClaimableAuthors(db.client, "批量作者");
    expect(capped).toHaveLength(20);
  });
});

describe("claim routes", () => {
  it("requires a session for desk claims and returns private no-store", async () => {
    vi.mocked(getDatabase).mockResolvedValue(db);
    const anonymous = await deskClaimsGET(new Request("http://localhost/api/desk/claims"));
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("cache-control")).toContain("no-store");

    const user = await seedUser(db.client, { username: "desk-user" });
    const cookie = await sessionCookie(user);
    const authorized = await deskClaimsGET(
      new Request("http://localhost/api/desk/claims", { headers: { cookie } }),
    );
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toEqual({ claims: [] });
    expect(authorized.headers.get("cache-control")).toContain("private");
    expect(authorized.headers.get("vary")?.toLowerCase()).toContain("cookie");
  });

  it("submits via POST with 201, 409 and 400 statuses", async () => {
    const user = await seedUser(db.client, { username: "post-user" });
    await seedAuthor(db.client, { slug: "post-author" });
    const cookie = await sessionCookie(user);
    vi.mocked(getDatabase).mockResolvedValue(db);
    const body = {
      authorSlug: "post-author",
      targetWorkSlugs: [],
      requestedLinkVisibility: "public_grouped",
      proofNote: "证明",
    };

    const created = await deskClaimsPOST(
      profileRequest("http://localhost/api/desk/claims", cookie, body),
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toContain("no-store");
    expect(await created.json()).toMatchObject({ authorSlug: "post-author" });

    const duplicate = await deskClaimsPOST(
      profileRequest("http://localhost/api/desk/claims", cookie, body),
    );
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: "claim_exists" });

    const invalid = await deskClaimsPOST(
      profileRequest("http://localhost/api/desk/claims", cookie, { authorSlug: "" }),
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "invalid_input" });
  });

  it("requires a session for POST", async () => {
    vi.mocked(getDatabase).mockResolvedValue(db);
    const response = await deskClaimsPOST(
      profileRequest("http://localhost/api/desk/claims", undefined, { authorSlug: "x" }),
    );
    expect(response.status).toBe(401);
  });

  it("limits claim review to admins and applies the requested action", async () => {
    const member = await seedUser(db.client, { username: "curator", role: "curator" });
    const admin = await seedUser(db.client, { username: "root", role: "admin" });
    const claimant = await seedUser(db.client, { username: "admin-claimant" });
    const author = await seedAuthor(db.client, { slug: "admin-route-author" });
    await seedAuthor(db.client, {
      slug: "admin-claimant-sibling",
      claimedByUserId: claimant,
      linkVisibility: "public_grouped",
    });
    await seedAuthor(db.client, {
      slug: "admin-reviewer-profile",
      claimedByUserId: admin,
      linkVisibility: "public_grouped",
    });
    const claim = await seedClaim(db.client, { userId: claimant, authorId: author });
    vi.mocked(getDatabase).mockResolvedValue(db);

    const memberCookie = await sessionCookie(member);
    const forbidden = await adminClaimPOST(
      profileRequest(`http://localhost/api/admin/claims/${claim}`, memberCookie, {
        action: "approve",
      }),
      { params: Promise.resolve({ id: claim }) },
    );
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("cache-control")).toContain("private");

    const adminCookie = await sessionCookie(admin);
    const invalid = await adminClaimPOST(
      profileRequest(`http://localhost/api/admin/claims/${claim}`, adminCookie, { action: "no" }),
      { params: Promise.resolve({ id: claim }) },
    );
    expect(invalid.status).toBe(400);

    const approved = await adminClaimPOST(
      profileRequest(`http://localhost/api/admin/claims/${claim}`, adminCookie, {
        action: "approve",
      }),
      { params: Promise.resolve({ id: claim }) },
    );
    expect(approved.status).toBe(200);
    const approvedBody = (await approved.json()) as {
      authorSlug: string;
      cacheTags: string[];
    };
    expect(approvedBody.authorSlug).toBe("admin-route-author");
    expect(approvedBody.cacheTags).toEqual(
      expect.arrayContaining(["author:admin-route-author", "author:admin-claimant-sibling"]),
    );
    // The reviewer's own public profile is not part of the claimant's group.
    expect(approvedBody.cacheTags).not.toContain("author:admin-reviewer-profile");
  });
});
