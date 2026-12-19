import { describe, expect, it } from "vitest";

import type { UpsertReviewInput } from "@powlshaw/contracts";

import {
  createReviewPostscript,
  toggleReviewSecond,
  upsertReview,
} from "../apps/web/src/server/reviews/write.js";
import { getReviewEventView } from "../apps/web/src/server/reviews/queries.js";
import {
  createP2Database,
  seedAuthor,
  seedEvent,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");

type Db = import("../packages/db/src/client").LibsqlClient;

interface Fixture {
  db: Db;
  eventId: string;
  trackId: string;
  workSlug: string;
  workId: string;
  actor: string;
  other: string;
  authorId: string;
}

async function setup(): Promise<Fixture> {
  const { client: db } = await createP2Database();
  const actor = await seedUser(db, { role: "member" });
  const other = await seedUser(db, { role: "member", username: "other-p4" });
  const eventId = await seedEvent(db, {
    slug: "p4-review",
    status: "review",
    reviewDeadlineAt: "2027-01-01T00:00:00.000Z",
  });
  await db.execute({ sql: "UPDATE events SET enable_pass_ticket=1 WHERE id=?", args: [eventId] });
  const trackId = await seedTrack(db, { eventId, slug: "literary", name: "文学" });
  const authorId = await seedAuthor(db, {
    slug: "author-p4",
    displayName: "作者甲",
    claimedByUserId: other,
  });
  const workId = await seedWork(db, {
    id: "work-review",
    slug: "w-review",
    title: "被评作品",
    visibility: "published",
  });
  await seedWorkAuthor(db, { workId, authorId });
  await seedSubmission(db, {
    eventId,
    trackId,
    workId,
    initialSubmittedAt: "2026-11-01T00:00:00.000Z",
  });
  return { db, eventId, trackId, workSlug: "w-review", workId, actor, other, authorId };
}

function input(overrides: Partial<UpsertReviewInput> = {}): UpsertReviewInput {
  return {
    eventSlug: "p4-review",
    trackSlug: "literary",
    workSlug: "w-review",
    judgeDisplayName: "自由署名人",
    bindPublicJudgeProfile: false,
    bodyMarkdown: "这是一段足够长的评议正文，用来验证自由署名与摘要逻辑。",
    passVote: null,
    citations: [],
    ...overrides,
  };
}

async function count(db: Db, sql: string, args: unknown[] = []): Promise<number> {
  const result = await db.execute({ sql, args: args as never });
  const row = result.rows[0];
  return Number(row?.n ?? row?.count ?? row?.["COUNT(*)"] ?? 0);
}

describe("upsertReview — free signature", () => {
  it("rejects a new vote when disabled, and keeps the original vote on later edits", async () => {
    const f = await setup();
    await f.db.execute("UPDATE events SET enable_pass_ticket=0");
    expect(await upsertReview(f.db, f.actor, input({ passVote: "pass" }), NOW)).toMatchObject({
      ok: false,
      code: "invalid_input",
    });
    expect(await count(f.db, "SELECT COUNT(*) FROM reviews")).toBe(0);
    await f.db.execute("UPDATE events SET enable_pass_ticket=1");
    const first = await upsertReview(f.db, f.actor, input({ passVote: "fail" }), NOW);
    if (!first.ok) throw Error(first.code);
    await f.db.execute("UPDATE events SET enable_pass_ticket=0");
    expect(
      await upsertReview(
        f.db,
        f.actor,
        input({ reviewRef: first.reviewId, expectedVersion: 1, passVote: "fail" }),
        NOW,
      ),
    ).toMatchObject({ ok: true });
    expect((await f.db.execute("SELECT pass_vote FROM reviews")).rows[0]?.["pass_vote"]).toBe(
      "fail",
    );
  });
  it("stores a free alias without judge_id but with the silent reviewer key", async () => {
    const f = await setup();
    const result = await upsertReview(f.db, f.actor, input(), NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.version).toBe(1);
    expect(result.excerpt.length).toBeGreaterThan(0);
    expect(result.cacheTags).toContain("reviews-index");
    const row = await f.db.execute({
      sql: "SELECT judge_id, reviewer_user_id, judge_display_name, body_html FROM reviews WHERE id = ?",
      args: [result.reviewId],
    });
    expect(row.rows[0]?.judge_id).toBeNull();
    expect(row.rows[0]?.reviewer_user_id).toBe(f.actor);
    expect(row.rows[0]?.judge_display_name).toBe("自由署名人");
    expect(String(row.rows[0]?.body_html)).toContain("<p>");
    // 01 §5.5 — the write path converges the search document in the same transaction.
    const doc = await f.db.execute({
      sql: "SELECT doc_type, related_work_id, visibility_scope FROM search_documents WHERE doc_type = 'review' AND entity_id = ?",
      args: [result.reviewId],
    });
    expect(doc.rows).toHaveLength(1);
    expect(doc.rows[0]?.visibility_scope).toBe("public");
  });

  it("escapes raw HTML in the rendered body", async () => {
    const f = await setup();
    const result = await upsertReview(
      f.db,
      f.actor,
      input({ bodyMarkdown: "<script>alert(1)</script>\n\n第二段" }),
      NOW,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const row = await f.db.execute({
        sql: "SELECT body_html FROM reviews WHERE id = ?",
        args: [result.reviewId],
      });
      expect(String(row.rows[0]?.body_html)).toContain("&lt;script&gt;");
      expect(String(row.rows[0]?.body_html)).not.toContain("<script>");
    }
  });

  it("rejects an empty body and inactive actors", async () => {
    const f = await setup();
    const empty = await upsertReview(f.db, f.actor, input({ bodyMarkdown: " \n " }), NOW);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe("invalid_input");

    const suspended = await seedUser(f.db, {
      username: "suspended-p4",
      status: "suspended",
      isActive: 0,
    });
    const denied = await upsertReview(f.db, suspended, input(), NOW);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe("forbidden");
  });

  it("rejects ordinary reviews after archive", async () => {
    const f = await setup();
    await f.db.execute({
      sql: "UPDATE events SET status = 'archived' WHERE id = ?",
      args: [f.eventId],
    });
    const result = await upsertReview(f.db, f.actor, input(), NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("event_closed");
  });

  it("rejects unknown events, tracks and works", async () => {
    const f = await setup();
    const event = await upsertReview(f.db, f.actor, input({ eventSlug: "ghost" }), NOW);
    expect(event.ok).toBe(false);
    const track = await upsertReview(f.db, f.actor, input({ trackSlug: "ghost" }), NOW);
    expect(track.ok).toBe(false);
    const work = await upsertReview(f.db, f.actor, input({ workSlug: "ghost" }), NOW);
    expect(work.ok).toBe(false);
    if (!work.ok) expect(work.code).toBe("not_found");
  });

  it("enforces one review per reviewer/submission even across alias renames", async () => {
    const f = await setup();
    const first = await upsertReview(f.db, f.actor, input(), NOW);
    expect(first.ok).toBe(true);
    const renamed = await upsertReview(
      f.db,
      f.actor,
      input({ judgeDisplayName: "另一个笔名" }),
      NOW,
    );
    expect(renamed.ok).toBe(false);
    if (!renamed.ok) expect(renamed.code).toBe("review_exists");
  });

  it("enforces one vote per reviewer/submission even across alias renames", async () => {
    const f = await setup();
    const first = await upsertReview(
      f.db,
      f.actor,
      input({ judgeDisplayName: "笔名甲", passVote: "pass" }),
      NOW,
    );
    expect(first.ok).toBe(true);
    const again = await upsertReview(
      f.db,
      f.actor,
      input({ judgeDisplayName: "笔名乙", passVote: "fail" }),
      NOW,
    );
    expect(again.ok).toBe(false);
    if (!again.ok) expect(["review_exists", "vote_already_cast"]).toContain(again.code);
  });

  it("blocks voting on a work the actor authors", async () => {
    const f = await setup();
    const result = await upsertReview(
      f.db,
      f.other,
      input({ judgeDisplayName: "作者自投", passVote: "pass" }),
      NOW,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("self_vote");
  });

  it("allows a non-author member to vote", async () => {
    const f = await setup();
    const result = await upsertReview(f.db, f.actor, input({ passVote: "fail" }), NOW);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const row = await f.db.execute({
        sql: "SELECT pass_vote FROM reviews WHERE id = ?",
        args: [result.reviewId],
      });
      expect(row.rows[0]?.pass_vote).toBe("fail");
    }
  });

  it("counts 240 words without classifying the review", async () => {
    const f = await setup();
    const result = await upsertReview(
      f.db,
      f.actor,
      input({ bodyMarkdown: "字".repeat(240) }),
      NOW,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.netWordCount).toBe(240);
  });

  it("counts shorter reviews in the same format", async () => {
    const f = await setup();
    const result = await upsertReview(
      f.db,
      f.actor,
      input({ bodyMarkdown: "短".repeat(120) }),
      NOW,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.netWordCount).toBe(120);
  });

  it("rejects a citation that belongs to another event and writes nothing", async () => {
    const f = await setup();
    const foreignEvent = await seedEvent(f.db, { slug: "p4-foreign", status: "review" });
    const foreignTrack = await seedTrack(f.db, { eventId: foreignEvent, slug: "literary" });
    const foreignWork = await seedWork(f.db, { id: "foreign-work", slug: "foreign-work" });
    await seedSubmission(f.db, {
      eventId: foreignEvent,
      trackId: foreignTrack,
      workId: foreignWork,
    });
    const foreign = await upsertReview(
      f.db,
      f.other,
      {
        ...input(),
        eventSlug: "p4-foreign",
        workSlug: "foreign-work",
        bodyMarkdown: "另一场比赛的评议正文。",
      },
      NOW,
    );
    expect(foreign.ok).toBe(true);
    if (!foreign.ok) return;

    const result = await upsertReview(
      f.db,
      f.actor,
      input({
        citations: [
          {
            toReviewRef: foreign.reviewId,
            quotedExcerpt: "另一场比赛的评议正文。",
            quotePrefix: "",
            quoteSuffix: "",
            targetParagraphIndex: 0,
          },
        ],
      }),
      NOW,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("invalid_input");
    expect(
      await count(f.db, "SELECT COUNT(*) AS n FROM reviews WHERE reviewer_user_id = ?", [f.actor]),
    ).toBe(0);
  });
});

describe("upsertReview — citations, updates and binding", () => {
  it("preserves same-event citations during editorial updates", async () => {
    const f = await setup();
    const otherWork = await seedWork(f.db, { id: "work-cited", slug: "w-cited" });
    await seedSubmission(f.db, {
      eventId: f.eventId,
      trackId: f.trackId,
      workId: otherWork,
    });
    const second = await upsertReview(
      f.db,
      f.other,
      input({ workSlug: "w-cited", bodyMarkdown: "被引用的评议正文段落。" }),
      NOW,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    const first = await upsertReview(
      f.db,
      f.actor,
      input({
        citations: [
          {
            toReviewRef: second.reviewId,
            quotedExcerpt: "被引用的评议正文段落。",
            quotePrefix: "前",
            quoteSuffix: "后",
            targetParagraphIndex: 2,
          },
        ],
      }),
      NOW,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(
      await count(f.db, "SELECT COUNT(*) AS n FROM review_citations WHERE from_review_id = ?", [
        first.reviewId,
      ]),
    ).toBe(1);

    const updated = await upsertReview(
      f.db,
      f.actor,
      input({
        reviewRef: first.reviewId,
        expectedVersion: 1,
        bodyMarkdown: "更新后的评议正文。",
        citations: [],
      }),
      NOW,
    );
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.version).toBe(2);
      expect(
        await count(f.db, "SELECT COUNT(*) AS n FROM review_citations WHERE from_review_id = ?", [
          first.reviewId,
        ]),
      ).toBe(1);
    }
  });

  it("rejects stale versions and edits by another user", async () => {
    const f = await setup();
    const first = await upsertReview(f.db, f.actor, input(), NOW);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const stale = await upsertReview(
      f.db,
      f.actor,
      input({ reviewRef: first.reviewId, expectedVersion: 9 }),
      NOW,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe("version_conflict");

    const foreign = await upsertReview(
      f.db,
      f.other,
      input({ reviewRef: first.reviewId, expectedVersion: 1 }),
      NOW,
    );
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.code).toBe("forbidden");
  });

  it("binds a public judge profile only for a claimed author", async () => {
    const f = await setup();
    const unclaimed = await upsertReview(
      f.db,
      f.actor,
      input({
        bindPublicJudgeProfile: true,
        bindAuthorSlug: "author-p4",
        judgeDisplayName: "绑定名",
      }),
      NOW,
    );
    expect(unclaimed.ok).toBe(false);
    if (!unclaimed.ok) expect(unclaimed.code).toBe("author_not_claimed");

    const bound = await upsertReview(
      f.db,
      f.other,
      input({
        bindPublicJudgeProfile: true,
        bindAuthorSlug: "author-p4",
        judgeDisplayName: "绑定名",
      }),
      NOW,
    );
    expect(bound.ok).toBe(true);
    if (bound.ok) {
      const row = await f.db.execute({
        sql: "SELECT judge_id FROM reviews WHERE id = ?",
        args: [bound.reviewId],
      });
      expect(row.rows[0]?.judge_id).not.toBeNull();
      expect(
        await count(
          f.db,
          "SELECT COUNT(*) AS n FROM event_judges WHERE event_id = ? AND user_id = ?",
          [f.eventId, f.other],
        ),
      ).toBe(1);
    }
  });

  it("records a time-on-task alias row only for the reviewer", async () => {
    const f = await setup();
    const result = await upsertReview(f.db, f.actor, input(), NOW, { seconds: 321 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      await count(f.db, "SELECT COUNT(*) AS n FROM review_seconds WHERE review_id = ?", [
        result.reviewId,
      ]),
    ).toBe(1);
  });
});

describe("toggleReviewSecond", () => {
  it("adds and removes a second without exposing identity", async () => {
    const f = await setup();
    const review = await upsertReview(f.db, f.actor, input(), NOW);
    expect(review.ok).toBe(true);
    if (!review.ok) return;

    const added = await toggleReviewSecond(
      f.db,
      f.other,
      { reviewRef: review.reviewId, action: "add" },
      NOW,
    );
    expect(added.ok).toBe(true);
    if (added.ok) expect(added.secondCount).toBe(1);

    const removed = await toggleReviewSecond(
      f.db,
      f.other,
      { reviewRef: review.reviewId, action: "remove" },
      NOW,
    );
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.secondCount).toBe(0);
  });

  it("blocks seconding your own review or a tea-room note", async () => {
    const f = await setup();
    const review = await upsertReview(f.db, f.actor, input(), NOW);
    expect(review.ok).toBe(true);
    if (!review.ok) return;
    const self = await toggleReviewSecond(
      f.db,
      f.actor,
      { reviewRef: review.reviewId, action: "add" },
      NOW,
    );
    expect(self.ok).toBe(false);

    await f.db.execute({
      sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, is_tea_room, sort_order)
            VALUES ('tea-p4', ?, 'tea', '茶室', 'special', 1, 1)`,
      args: [f.eventId],
    });
    const tea = await upsertReview(
      f.db,
      f.actor,
      input({ trackSlug: "tea", workSlug: null, bodyMarkdown: "茶室随笔评论。" }),
      NOW,
    );
    expect(tea.ok).toBe(true);
    if (!tea.ok) return;
    const seconded = await toggleReviewSecond(
      f.db,
      f.other,
      { reviewRef: tea.reviewId, action: "add" },
      NOW,
    );
    expect(seconded.ok).toBe(false);
    if (!seconded.ok) expect(seconded.code).toBe("not_work_review");
  });
});

describe("createReviewPostscript", () => {
  it("allows multiple and nested postscripts by a work author and original reviewer", async () => {
    const f = await setup();
    const review = await upsertReview(f.db, f.actor, input(), NOW);
    expect(review.ok).toBe(true);
    if (!review.ok) return;

    const first = await createReviewPostscript(
      f.db,
      f.other,
      {
        reviewRef: review.reviewId,
        authorSlug: "author-p4",
        asAnonymousWorkAuthor: false,
        contentText: "感谢评议。",
      },
      NOW,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const replyByReviewer = await createReviewPostscript(
      f.db,
      f.actor,
      {
        reviewRef: review.reviewId,
        parentPostscriptRef: first.postscriptId,
        authorSlug: null,
        asAnonymousWorkAuthor: false,
        contentText: "不客气，第三段很精彩。",
      },
      NOW,
    );
    expect(replyByReviewer.ok).toBe(true);
    if (!replyByReviewer.ok) return;

    const again = await createReviewPostscript(
      f.db,
      f.other,
      {
        reviewRef: review.reviewId,
        parentPostscriptRef: replyByReviewer.postscriptId,
        authorSlug: "author-p4",
        asAnonymousWorkAuthor: false,
        contentText: "再补一句。",
      },
      NOW,
    );
    expect(again.ok).toBe(true);
  });

  it("hides the author name when the anonymous option is chosen", async () => {
    const f = await setup();
    const review = await upsertReview(f.db, f.actor, input(), NOW);
    expect(review.ok).toBe(true);
    if (!review.ok) return;
    const result = await createReviewPostscript(
      f.db,
      f.other,
      {
        reviewRef: review.reviewId,
        authorSlug: "author-p4",
        asAnonymousWorkAuthor: true,
        contentText: "匿名附言。",
      },
      NOW,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const row = await f.db.execute({
        sql: "SELECT display_alias, is_work_author FROM review_postscripts WHERE id = ?",
        args: [result.postscriptId],
      });
      expect(row.rows[0]?.display_alias).toBe("匿名作者");
      expect(Number(row.rows[0]?.is_work_author)).toBe(1);
    }
  });

  it("denies unrelated members and allows staff", async () => {
    const f = await setup();
    const review = await upsertReview(f.db, f.actor, input(), NOW);
    expect(review.ok).toBe(true);
    if (!review.ok) return;
    const member = await seedUser(f.db, { username: "stranger-p4" });
    const denied = await createReviewPostscript(
      f.db,
      member,
      {
        reviewRef: review.reviewId,
        authorSlug: null,
        asAnonymousWorkAuthor: false,
        contentText: "路过。",
      },
      NOW,
    );
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe("forbidden");

    const staff = await seedUser(f.db, { username: "curator-p4", role: "curator" });
    const allowed = await createReviewPostscript(
      f.db,
      staff,
      {
        reviewRef: review.reviewId,
        authorSlug: null,
        asAnonymousWorkAuthor: false,
        contentText: "编辑附言。",
      },
      NOW,
    );
    expect(allowed.ok).toBe(true);
  });
});

describe("r2 auth hardening — review write limits and judge sentinel", () => {
  it("keeps the time-on-task sentinel from granting judge status", async () => {
    const f = await setup();
    const result = await upsertReview(f.db, f.actor, input(), NOW, { seconds: 321 });
    expect(result.ok).toBe(true);
    const view = await getReviewEventView(f.db, {
      eventSlug: "p4-review",
      actorId: f.actor,
      now: NOW,
    });
    expect(view).not.toBeNull();
    const cells = Object.values(view?.matrixRows[0]?.cellsByReviewerKey ?? {});
    expect(cells).toHaveLength(1);
    expect(cells[0]?.reviewRef).toBeTruthy();
    expect(
      (await f.db.execute("SELECT 1 FROM event_judges WHERE COALESCE(judge_persona_alias,'')<>''"))
        .rows,
    ).toHaveLength(0);
  });

  it("keeps a member's second from granting judge status", async () => {
    const f = await setup();
    const review = await upsertReview(f.db, f.actor, input(), NOW);
    expect(review.ok).toBe(true);
    if (!review.ok) return;
    const stranger = await seedUser(f.db, { username: "stranger-r2" });
    const added = await toggleReviewSecond(
      f.db,
      stranger,
      { reviewRef: review.reviewId, action: "add" },
      NOW,
    );
    expect(added.ok).toBe(true);
    const view = await getReviewEventView(f.db, {
      eventSlug: "p4-review",
      actorId: stranger,
      now: NOW,
    });
    const cells = Object.values(view?.matrixRows[0]?.cellsByReviewerKey ?? {});
    expect(cells[0]?.reviewRef).toBeTruthy();
    expect(
      (await f.db.execute("SELECT 1 FROM event_judges WHERE COALESCE(judge_persona_alias,'')<>''"))
        .rows,
    ).toHaveLength(0);
  });

  it("still unfolds for an alias-bearing judge", async () => {
    const f = await setup();
    const review = await upsertReview(f.db, f.actor, input(), NOW);
    expect(review.ok).toBe(true);
    const judgeUser = await seedUser(f.db, { username: "judge-r2" });
    await f.db.execute({
      sql: `INSERT INTO event_judges (id, event_id, user_id, judge_persona_alias, created_at)
            VALUES ('ej-r2', ?, ?, '评委甲', ?)`,
      args: [f.eventId, judgeUser, NOW.toISOString()],
    });
    const view = await getReviewEventView(f.db, {
      eventSlug: "p4-review",
      actorId: judgeUser,
      now: NOW,
    });
    const cells = Object.values(view?.matrixRows[0]?.cellsByReviewerKey ?? {});
    expect(cells[0]?.reviewRef).toBeTruthy();
  });

  async function fillWindow(
    db: Db,
    scopeKey: string,
    actionType: string,
    limit: number,
    now: Date,
  ): Promise<void> {
    const stamp = now.toISOString();
    const expires = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
    await db.execute({
      sql: `INSERT INTO action_rate_limits
              (scope_key, action_type, hit_count, window_started_at, expires_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [scopeKey, actionType, limit, stamp, expires, stamp],
    });
  }

  it("rate-limits review writes with 429 and a retry hint", async () => {
    const f = await setup();
    await fillWindow(f.db, `review_write:${f.actor}`, "review_write", 20, NOW);
    const result = await upsertReview(f.db, f.actor, input(), NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(429);
    expect(result.code).toBe("rate_limited");
    expect(result.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("rate-limits second toggles in their own namespace", async () => {
    const f = await setup();
    const review = await upsertReview(f.db, f.actor, input(), NOW);
    expect(review.ok).toBe(true);
    if (!review.ok) return;
    await fillWindow(f.db, `review_second:${f.other}`, "review_second", 60, NOW);
    const result = await toggleReviewSecond(
      f.db,
      f.other,
      { reviewRef: review.reviewId, action: "add" },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(429);
      expect(result.code).toBe("rate_limited");
    }
  });

  it("rate-limits postscripts and tags the event, not the review", async () => {
    const f = await setup();
    const review = await upsertReview(f.db, f.actor, input(), NOW);
    expect(review.ok).toBe(true);
    if (!review.ok) return;
    expect(review.cacheTags).toContain(`reviews:${f.eventId}`);
    expect(review.cacheTags).not.toContain(`reviews:${review.reviewId}`);

    await fillWindow(f.db, `postscript_create:${f.other}`, "postscript_create", 20, NOW);
    const limited = await createReviewPostscript(
      f.db,
      f.other,
      {
        reviewRef: review.reviewId,
        authorSlug: "author-p4",
        asAnonymousWorkAuthor: false,
        contentText: "作者附言。",
      },
      NOW,
    );
    expect(limited.ok).toBe(false);
    if (!limited.ok) expect(limited.status).toBe(429);
  });

  it("tags a successful postscript with the event cache tag", async () => {
    const f = await setup();
    const review = await upsertReview(f.db, f.actor, input(), NOW);
    expect(review.ok).toBe(true);
    if (!review.ok) return;
    const postscript = await createReviewPostscript(
      f.db,
      f.other,
      {
        reviewRef: review.reviewId,
        authorSlug: "author-p4",
        asAnonymousWorkAuthor: false,
        contentText: "作者附言。",
      },
      NOW,
    );
    expect(postscript.ok).toBe(true);
    if (postscript.ok) {
      expect(postscript.cacheTags).toContain(`reviews:${f.eventId}`);
      expect(postscript.cacheTags).not.toContain(`reviews:${review.reviewId}`);
    }
  });
});

it("preserves self-signed reviewer, vote and history when editing in archive, checks revocation and version", async () => {
  const { deleteReview } = await import("../apps/web/src/server/reviews/write.ts");
  const f = await setup();
  const first = await upsertReview(f.db, f.actor, input({ asSelf: true, passVote: "pass" }), NOW);
  if (!first.ok) throw Error(first.code);
  await f.db.execute("UPDATE events SET status='archived'");
  await f.db.execute({ sql: "UPDATE users SET role='curator' WHERE id=?", args: [f.other] });
  await f.db.execute({
    sql: "INSERT OR IGNORE INTO user_grants(user_id,grant_key,created_at) VALUES(?,'events',?)",
    args: [f.other, NOW.toISOString()],
  });
  const modified = await upsertReview(
    f.db,
    f.other,
    input({
      reviewRef: first.reviewId,
      expectedVersion: 1,
      judgeDisplayName: "不可覆盖",
      bodyMarkdown: "校正版",
      passVote: "fail",
    }),
    NOW,
  );
  expect(modified).toMatchObject({ ok: true, version: 2 });
  const record = (await f.db.execute("SELECT * FROM reviews")).rows[0]!;
  expect(record).toMatchObject({
    reviewer_user_id: f.actor,
    pass_vote: "pass",
    as_self: 1,
    last_editor_id: f.other,
    body_markdown: "校正版",
  });
  expect(JSON.parse(String(record["edit_history_json"]))[0].body).toBe(input().bodyMarkdown);
  expect(await deleteReview(f.db, f.other, first.reviewId, 1, NOW)).toMatchObject({
    code: "version_conflict",
  });
  await f.db.execute("DELETE FROM user_grants");
  expect(await deleteReview(f.db, f.other, first.reviewId, 2, NOW)).toMatchObject({
    code: "forbidden",
  });
  const admin = await seedUser(f.db, { role: "admin", username: "review-admin" });
  expect(await deleteReview(f.db, admin, first.reviewId, 2, NOW)).toMatchObject({ ok: true });
  expect(
    (await f.db.execute("SELECT * FROM search_documents WHERE doc_type='review'")).rows,
  ).toHaveLength(0);
});
