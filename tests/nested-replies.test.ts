import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { buildReplyTree } from "../apps/web/src/lib/ui/reply-tree.js";
import { loadSalonThreadDetailView } from "../apps/web/src/server/queries/salon.js";
import { listMarginBubbles } from "../apps/web/src/server/reading/bubble-queries.js";
import {
  addMarginBubbleReply,
  createMarginBubble,
} from "../apps/web/src/server/reading/bubbles.js";
import { getReviewEventView } from "../apps/web/src/server/reviews/queries.js";
import { createReviewPostscript, upsertReview } from "../apps/web/src/server/reviews/write.js";
import {
  createSalonPost,
  createSalonReply,
  deleteSalonReply,
} from "../apps/web/src/server/salon/write.js";
import { createWorkComment, deleteWorkComment } from "../apps/web/src/server/works/comments.js";
import { loadWorkReadingView } from "../apps/web/src/server/works/reading.js";
import type { SessionActor } from "../apps/web/src/server/auth/session.js";
import {
  createP2Database,
  seedAuthor,
  seedEvent,
  seedReadingBook,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db.js";

const BASE_TIME = Date.parse("2026-12-14T08:00:00.000Z");
const at = (secondsOffset: number) => new Date(BASE_TIME + secondsOffset * 1000);

function actorFor(
  id: string,
  username: string,
  role: SessionActor["role"] = "member",
): SessionActor {
  return {
    id,
    username,
    role,
    status: "active",
  };
}

describe("multi-level nested replies across all four surfaces", () => {
  it("supports arbitrary-depth work comments with public c- refs and soft-delete subtree preservation", async () => {
    const db = await createP2Database();
    try {
      const u1 = await seedUser(db.client, { username: "alice-work" });
      const u2 = await seedUser(db.client, { username: "bob-work" });
      const u3 = await seedUser(db.client, { username: "carol-work" });
      await seedWork(db.client, {
        slug: "nested-work-comments",
        title: "多层评论测试",
        visibility: "published",
      });

      const root = await createWorkComment(db.client, {
        actor: actorFor(u1, "alice-work"),
        rawInput: {
          workSlug: "nested-work-comments",
          parentCommentRef: null,
          authorSlug: null,
          asAnonymousWorkAuthor: false,
          contentMarkdown: "一层主楼",
        },
        now: at(0),
      });
      if (!root.ok) throw new Error(root.code);

      const level1 = await createWorkComment(db.client, {
        actor: actorFor(u2, "bob-work"),
        rawInput: {
          workSlug: "nested-work-comments",
          parentCommentRef: root.commentRef,
          authorSlug: null,
          asAnonymousWorkAuthor: false,
          contentMarkdown: "二层回复",
        },
        now: at(10),
      });
      if (!level1.ok) throw new Error(level1.code);

      const level2 = await createWorkComment(db.client, {
        actor: actorFor(u3, "carol-work"),
        rawInput: {
          workSlug: "nested-work-comments",
          parentCommentRef: level1.commentRef,
          authorSlug: null,
          asAnonymousWorkAuthor: false,
          contentMarkdown: "三层回复",
        },
        now: at(20),
      });
      if (!level2.ok) throw new Error(level2.code);

      const level3 = await createWorkComment(db.client, {
        actor: actorFor(u1, "alice-work"),
        rawInput: {
          workSlug: "nested-work-comments",
          parentCommentRef: level2.commentRef,
          authorSlug: null,
          asAnonymousWorkAuthor: false,
          contentMarkdown: "四层回复",
        },
        now: at(30),
      });
      if (!level3.ok) throw new Error(level3.code);

      const view = await loadWorkReadingView(db.client, {
        slug: "nested-work-comments",
        viewer: null,
      });
      expect(view).not.toBeNull();
      const thread = view!.comments[0]!;
      expect(thread.replies).toHaveLength(1);
      const r1 = thread.replies[0]!;
      expect(r1.commentRef).toBe(level1.commentRef);
      expect(r1.entry.kind).toBe("comment");
      expect(r1.replies).toHaveLength(1);
      const r2 = r1.replies![0]!;
      expect(r2.commentRef).toBe(level2.commentRef);
      expect(r2.entry.kind).toBe("comment");
      expect(r2.replyToDisplayName).toBe(r1.entry.kind === "comment" ? r1.entry.displayName : "");
      expect(r2.replies).toHaveLength(1);
      expect(r2.replies![0]!.commentRef).toBe(level3.commentRef);
      expect(r2.replies![0]!.replyToDisplayName).toBe(
        r2.entry.kind === "comment" ? r2.entry.displayName : "",
      );

      // Soft-deleting an intermediate reply preserves its descendants under a removed placeholder.
      const deletedMid = await deleteWorkComment(db.client, {
        actor: actorFor(u2, "bob-work"),
        workSlug: "nested-work-comments",
        commentId: level1.commentRef,
        now: at(40),
      });
      expect(deletedMid).toEqual({ ok: true, mode: "soft" });

      const afterSoftDelete = await loadWorkReadingView(db.client, {
        slug: "nested-work-comments",
        viewer: null,
      });
      const softR1 = afterSoftDelete!.comments[0]!.replies[0]!;
      expect(softR1.entry.kind).toBe("removed");
      expect(softR1.replies![0]!.commentRef).toBe(level2.commentRef);
      expect(softR1.replies![0]!.replies![0]!.commentRef).toBe(level3.commentRef);

      // Replying to a soft-deleted reply is still rejected.
      const toDeleted = await createWorkComment(db.client, {
        actor: actorFor(u3, "carol-work"),
        rawInput: {
          workSlug: "nested-work-comments",
          parentCommentRef: level1.commentRef,
          authorSlug: null,
          asAnonymousWorkAuthor: false,
          contentMarkdown: "不能回复已删",
        },
        now: at(50),
      });
      expect(toDeleted.ok).toBe(false);
      if (!toDeleted.ok) expect(toDeleted.code).toBe("invalid_parent");
    } finally {
      db.client.close();
    }
  });

  it("supports multi-level margin bubble replies with parent notifications and same-bubble guard", async () => {
    const db = await createP2Database();
    try {
      const ownerId = await seedUser(db.client, { username: "bubble-owner" });
      const readerA = await seedUser(db.client, { username: "bubble-reader-a" });
      const readerB = await seedUser(db.client, { username: "bubble-reader-b" });
      const bookId = await seedReadingBook(db.client, {
        slug: "nested-bubble-book",
        status: "active",
        uploadedById: ownerId,
      });
      const chapterId = "ch-nested-bubble-1";
      await db.client.execute({
        sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
              VALUES (?, ?, 1, '第一章', '<p>一段可供批注的正文。</p>', 10)`,
        args: [chapterId, bookId],
      });
      for (const uid of [ownerId, readerA, readerB]) {
        await db.client.execute({
          sql: `INSERT INTO reading_enrollments (id, book_id, user_id, last_chapter_index, completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
                VALUES (?, ?, ?, 1, '[]', 0, ?, ?)`,
          args: [randomUUID(), bookId, uid, at(0).toISOString(), at(0).toISOString()],
        });
      }

      const b1 = await createMarginBubble(
        db.client,
        ownerId,
        {
          targetType: "book_chapter",
          targetRef: chapterId,
          authorSlug: null,
          quoteExact: "一段可供批注的正文",
          quotePrefix: "",
          quoteSuffix: "。",
          paragraphIndex: 0,
          charOffsetStart: 0,
          charOffsetEnd: 9,
          noteText: "主批注",
          visibility: "co_reading_shared",
        },
        at(5),
      );
      if (!b1.ok) throw new Error(b1.code);

      const b2 = await createMarginBubble(
        db.client,
        ownerId,
        {
          targetType: "book_chapter",
          targetRef: chapterId,
          authorSlug: null,
          quoteExact: "一段可供批注的正文",
          quotePrefix: "",
          quoteSuffix: "。",
          paragraphIndex: 0,
          charOffsetStart: 0,
          charOffsetEnd: 9,
          noteText: "另一条批注",
          visibility: "co_reading_shared",
        },
        at(6),
      );
      if (!b2.ok) throw new Error(b2.code);

      const r1 = await addMarginBubbleReply(db.client, readerA, b1.bubbleRef, "一层回应", at(10));
      if (!r1.ok) throw new Error(r1.code);

      const r2 = await addMarginBubbleReply(
        db.client,
        readerB,
        b1.bubbleRef,
        "二层回应",
        at(20),
        r1.replyRef,
      );
      if (!r2.ok) throw new Error(r2.code);

      const r3 = await addMarginBubbleReply(
        db.client,
        ownerId,
        b1.bubbleRef,
        "三层回应",
        at(30),
        r2.replyRef,
      );
      if (!r3.ok) throw new Error(r3.code);

      // Foreign bubble parent is rejected.
      const cross = await addMarginBubbleReply(
        db.client,
        readerB,
        b2.bubbleRef,
        "跨气泡非法回复",
        at(35),
        r1.replyRef,
      );
      expect(cross.ok).toBe(false);
      if (!cross.ok) expect(cross.code).toBe("invalid_parent");

      const listed = await listMarginBubbles(db.client, ownerId, {
        bookSlug: "nested-bubble-book",
        chapterIndex: 1,
      });
      if (!listed.ok) throw new Error(listed.code);
      const bubble = listed.bubbles.find((item) => item.bubbleRef === b1.bubbleRef)!;
      expect(bubble.replies).toHaveLength(3);
      expect(bubble.replies[0]!.parentReplyRef).toBeNull();
      expect(bubble.replies[1]!.parentReplyRef).toBe(r1.replyRef);
      expect(bubble.replies[1]!.replyToDisplayName).toBe(bubble.replies[0]!.displayName);
      expect(bubble.replies[2]!.parentReplyRef).toBe(r2.replyRef);
      expect(bubble.replies[2]!.replyToDisplayName).toBe(bubble.replies[1]!.displayName);

      // Both bubble owner and parent reply author received notifications on r2, and r3 notified readerB.
      const notifs = await db.client.execute(
        "SELECT recipient_user_id, excerpt FROM notifications WHERE type = 'bubble_replied' ORDER BY created_at ASC",
      );
      expect(
        notifs.rows.some(
          (row) => row["recipient_user_id"] === readerA && row["excerpt"] === "二层回应",
        ),
      ).toBe(true);
      expect(
        notifs.rows.some(
          (row) => row["recipient_user_id"] === ownerId && row["excerpt"] === "二层回应",
        ),
      ).toBe(true);
      expect(
        notifs.rows.some(
          (row) => row["recipient_user_id"] === readerB && row["excerpt"] === "三层回应",
        ),
      ).toBe(true);
    } finally {
      db.client.close();
    }
  });

  it("supports multi-level salon replies with accurate parent metadata in full and onlyOp views", async () => {
    const db = await createP2Database();
    try {
      const opId = await seedUser(db.client, { username: "salon-op" });
      const guestA = await seedUser(db.client, { username: "salon-a" });
      const guestB = await seedUser(db.client, { username: "salon-b" });

      const post = await createSalonPost(db.client, {
        actor: actorFor(opId, "salon-op"),
        rawInput: {
          channel: "threads",
          title: "多级讨论帖",
          bodyMarkdown: "主帖正文",
          visibility: "public",
          authorSlug: null,
          quoteSource: null,
        },
        now: at(0),
      });
      if (!post.ok) throw new Error(post.code);

      const f1 = await createSalonReply(db.client, {
        actor: actorFor(guestA, "salon-a"),
        postId: post.postId,
        rawInput: { contentMarkdown: "一楼看法" },
        now: at(10),
      });
      if (!f1.ok) throw new Error(f1.code);

      const f2 = await createSalonReply(db.client, {
        actor: actorFor(guestB, "salon-b"),
        postId: post.postId,
        rawInput: { contentMarkdown: "回复一楼", parentReplyId: f1.replyId },
        now: at(20),
      });
      if (!f2.ok) throw new Error(f2.code);

      const f3 = await createSalonReply(db.client, {
        actor: actorFor(opId, "salon-op"),
        postId: post.postId,
        rawInput: { contentMarkdown: "楼主回复二楼", parentReplyId: f2.replyId },
        now: at(30),
      });
      if (!f3.ok) throw new Error(f3.code);

      const full = await loadSalonThreadDetailView(db.client, null, post.postId);
      expect(full).not.toBeNull();
      expect(full!.item.replies).toHaveLength(3);
      expect(full!.item.replies[1]!.parentReplyRef).toBe(f1.replyId);
      expect(full!.item.replies[1]!.parentFloorNumber).toBe(1);
      expect(full!.item.replies[1]!.replyToDisplayName).toBe(
        full!.item.replies[0]!.reply.displayName,
      );
      expect(full!.item.replies[2]!.parentReplyRef).toBe(f2.replyId);
      expect(full!.item.replies[2]!.parentFloorNumber).toBe(2);
      expect(full!.item.replies[2]!.replyToDisplayName).toBe(
        full!.item.replies[1]!.reply.displayName,
      );

      // In onlyOp mode, OP's floor still preserves the parent floor number and author name.
      const onlyOp = await loadSalonThreadDetailView(db.client, null, post.postId, {
        onlyOp: true,
      });
      expect(onlyOp!.item.replies).toHaveLength(1);
      expect(onlyOp!.item.replies[0]!.floorNumber).toBe(3);
      expect(onlyOp!.item.replies[0]!.parentFloorNumber).toBe(2);
      expect(onlyOp!.item.replies[0]!.replyToDisplayName).toBe(
        full!.item.replies[1]!.reply.displayName,
      );

      // Deleting a parent reply keeps FK integrity intact via ON DELETE SET NULL.
      const deleted = await deleteSalonReply(db.client, {
        actor: actorFor(guestB, "salon-b"),
        postId: post.postId,
        replyId: f2.replyId,
        now: at(40),
      });
      expect(deleted).toEqual({ ok: true });
      const fk = await db.client.execute("PRAGMA foreign_key_check");
      expect(fk.rows).toHaveLength(0);
    } finally {
      db.client.close();
    }
  });

  it("supports multi-level review postscripts without leaking reviewer_user_id", async () => {
    const db = await createP2Database();
    try {
      const reviewerId = await seedUser(db.client, { username: "secret-reviewer-id" });
      const authorUserId = await seedUser(db.client, { username: "work-author-u" });
      const staffId = await seedUser(db.client, { username: "planner-u", role: "curator" });
      const strangerId = await seedUser(db.client, { username: "stranger-u" });

      const eventId = await seedEvent(db.client, {
        slug: "nested-postscript-event",
        status: "review",
        reviewDeadlineAt: "2027-01-01T00:00:00.000Z",
      });
      const trackId = await seedTrack(db.client, { eventId, slug: "literary", name: "文学" });
      const authorId = await seedAuthor(db.client, {
        slug: "author-nested-ps",
        displayName: "原著作者",
        claimedByUserId: authorUserId,
      });
      const workId = await seedWork(db.client, {
        slug: "nested-ps-work",
        title: "附言测试稿",
        visibility: "published",
      });
      await seedWorkAuthor(db.client, { workId, authorId });
      await seedSubmission(db.client, {
        eventId,
        trackId,
        workId,
        initialSubmittedAt: "2026-11-01T00:00:00.000Z",
      });

      const rev = await upsertReview(
        db.client,
        reviewerId,
        {
          eventSlug: "nested-postscript-event",
          trackSlug: "literary",
          workSlug: "nested-ps-work",
          judgeDisplayName: "匿名游侠",
          bindPublicJudgeProfile: false,
          bodyMarkdown: "这是一篇认真写的长评。",
          passVote: null,
          citations: [],
        },
        at(0),
      );
      if (!rev.ok) throw new Error(rev.code);

      const ps1 = await createReviewPostscript(
        db.client,
        authorUserId,
        {
          reviewRef: rev.reviewId,
          authorSlug: "author-nested-ps",
          asAnonymousWorkAuthor: false,
          contentText: "谢谢评议！",
        },
        at(10),
      );
      if (!ps1.ok) throw new Error(ps1.code);

      const ps2 = await createReviewPostscript(
        db.client,
        reviewerId,
        {
          reviewRef: rev.reviewId,
          parentPostscriptRef: ps1.postscriptId,
          authorSlug: null,
          asAnonymousWorkAuthor: false,
          contentText: "期待后续修订。",
        },
        at(20),
      );
      if (!ps2.ok) throw new Error(ps2.code);

      const ps3 = await createReviewPostscript(
        db.client,
        staffId,
        {
          reviewRef: rev.reviewId,
          parentPostscriptRef: ps2.postscriptId,
          authorSlug: null,
          asAnonymousWorkAuthor: false,
          contentText: "编务已记录。",
        },
        at(30),
      );
      if (!ps3.ok) throw new Error(ps3.code);

      // Invalid parent postscript returns 400 invalid_parent.
      const badParent = await createReviewPostscript(
        db.client,
        authorUserId,
        {
          reviewRef: rev.reviewId,
          parentPostscriptRef: "nonexistent-ps",
          authorSlug: "author-nested-ps",
          asAnonymousWorkAuthor: false,
          contentText: "非法父节点",
        },
        at(35),
      );
      expect(badParent.ok).toBe(false);
      if (!badParent.ok) {
        expect(badParent.status).toBe(400);
        expect(badParent.code).toBe("invalid_parent");
      }

      // Unrelated member is still forbidden.
      const denied = await createReviewPostscript(
        db.client,
        strangerId,
        {
          reviewRef: rev.reviewId,
          parentPostscriptRef: ps1.postscriptId,
          authorSlug: null,
          asAnonymousWorkAuthor: false,
          contentText: "路人插话",
        },
        at(40),
      );
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.code).toBe("forbidden");

      const view = await getReviewEventView(db.client, {
        eventSlug: "nested-postscript-event",
        actorId: reviewerId,
        now: at(50),
      });
      expect(view).not.toBeNull();
      expect(JSON.stringify(view)).not.toContain(reviewerId);
      expect(JSON.stringify(view)).not.toContain("secret-reviewer-id");
      expect(view!.viewerState?.myAuthoredReviewRefs).toContain(rev.reviewId);

      const entry = view!.workGroups[0]!.reviews[0]!;
      expect(entry.postscripts).toHaveLength(3);
      expect(entry.postscripts[0]!.parentPostscriptRef).toBeNull();
      expect(entry.postscripts[1]!.parentPostscriptRef).toBe(ps1.postscriptId);
      expect(entry.postscripts[1]!.replyToDisplayAlias).toBe("原著作者");
      expect(entry.postscripts[1]!.postscript.displayAlias).toBe("匿名游侠");
      expect(entry.postscripts[2]!.parentPostscriptRef).toBe(ps2.postscriptId);
      expect(entry.postscripts[2]!.replyToDisplayAlias).toBe("匿名游侠");
    } finally {
      db.client.close();
    }
  });

  it("buildReplyTree builds deep trees, promotes orphans, and breaks cycles safely", () => {
    const items = [
      { id: "a", parentId: null },
      { id: "b", parentId: "a" },
      { id: "c", parentId: "b" },
      { id: "orphan", parentId: "missing" },
      { id: "cycle1", parentId: "cycle2" },
      { id: "cycle2", parentId: "cycle1" },
    ];
    const forest = buildReplyTree(
      items,
      (x) => x.id,
      (x) => x.parentId,
    );
    expect(forest.map((n) => n.item.id)).toEqual(["a", "orphan", "cycle1"]);
    expect(forest[0]!.children[0]!.item.id).toBe("b");
    expect(forest[0]!.children[0]!.children[0]!.item.id).toBe("c");
    expect(forest[2]!.children[0]!.item.id).toBe("cycle2");
    expect(forest[2]!.children[0]!.children).toEqual([]);
  });
});
