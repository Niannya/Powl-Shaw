/**
 * Wave 2 hardening regression tests:
 *  - Co-reading book `taken_down` & spoiler-gate live enforcement on Salon reads (step-5 P0-2)
 *  - `onlyOp` SQL-side filtering preserving authentic floor numbers
 *  - Anthology bundle excluding non-published works from `hasAnthologyBundle` & `anthologyWorks`
 *  - `reviews/queries.ts` citation/postscript visibility parity (`ELIGIBLE_REVIEW_PREDICATE_SQL`)
 *  - `createSalonReply` & `deleteSalonReply` transactional race / double-delete guards
 */
import { describe, expect, it } from "vitest";

import type { SessionActor } from "../apps/web/src/server/auth/session";
import { getReviewEventView } from "../apps/web/src/server/reviews/queries";
import {
  createSalonReply,
  deleteSalonPost,
  deleteSalonReply,
  insertSalonReplyNotification,
  loadSalonNotesView,
  loadSalonPortalView,
  loadSalonThreadDetailView,
  loadSalonThreadsView,
} from "../apps/web/src/server/salon";
import {
  countRows,
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedReadingBook,
  seedSalonPost,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

function makeActor(
  id: string,
  username: string,
  role: SessionActor["role"] = "member",
): SessionActor {
  return { id, username, role, status: "active" };
}

describe("Wave 2 Core hardening regressions", () => {
  it("hides historical co-reading book quotes on read when book is taken_down or spoiler-locked", async () => {
    const db = await createP2Database();
    try {
      const uploaderId = await seedUser(db.client, { username: "uploader", role: "curator" });
      const readerDoneId = await seedUser(db.client, { username: "reader-done" });
      const readerBehindId = await seedUser(db.client, { username: "reader-behind" });
      const readerDone = makeActor(readerDoneId, "reader-done");
      const readerBehind = makeActor(readerBehindId, "reader-behind");

      const bookId = await seedReadingBook(db.client, {
        slug: "dune-club",
        title: "沙丘共读",
        status: "active",
        accessMode: "enrolled_only",
        uploadedById: uploaderId,
      });
      await db.client.execute({
        sql: `INSERT INTO reading_chapters
                (id, book_id, chapter_index, title, sanitized_html, word_count)
              VALUES ('rc-1', ?, 1, '第一章', '<p>一</p>', 10),
                     ('rc-2', ?, 2, '第二章', '<p>二</p>', 10)`,
        args: [bookId, bookId],
      });
      await db.client.execute({
        sql: `INSERT INTO reading_enrollments
                (id, book_id, user_id, last_chapter_index, completed_chapters_json,
                 spoiler_lock_enabled, enrolled_at, updated_at)
              VALUES ('re-1', ?, ?, 2, '[1,2]', 1, ?, ?),
                     ('re-2', ?, ?, 1, '[1]', 1, ?, ?)`,
        args: [bookId, readerDoneId, P2_NOW, P2_NOW, bookId, readerBehindId, P2_NOW, P2_NOW],
      });

      const postId = await seedSalonPost(db.client, {
        id: "post-book-quote",
        userId: readerDoneId,
        channel: "threads",
        title: "关于第二章转折",
        bodyHtml: "<p>这里伏笔回收很妙。</p>",
        visibility: "members_only",
      });
      await db.client.execute({
        sql: "UPDATE salon_posts SET source_ref_json = ? WHERE id = ?",
        args: [
          JSON.stringify({
            targetType: "book_chapter",
            bookId,
            bookSlug: "dune-club",
            chapterIndex: 2,
            quoteText: "第二章关键句",
          }),
          postId,
        ],
      });

      const portalDone = await loadSalonPortalView(db.client, readerDone);
      expect(portalDone.latestThreads.map((t) => t.postRef)).toContain(postId);
      const threadsDone = await loadSalonThreadsView(db.client, readerDone, {
        smartFilter: "all",
        sort: "activity",
      });
      expect(threadsDone.items.map((t) => t.postRef)).toContain(postId);
      const detailDone = await loadSalonThreadDetailView(db.client, readerDone, postId);
      expect(detailDone?.item.postRef).toBe(postId);

      // Reader still on chapter 1 is spoiler-gated from seeing chapter 2 quotes
      const portalBehind = await loadSalonPortalView(db.client, readerBehind);
      expect(portalBehind.latestThreads.map((t) => t.postRef)).not.toContain(postId);
      const threadsBehind = await loadSalonThreadsView(db.client, readerBehind, {
        smartFilter: "all",
        sort: "activity",
      });
      expect(threadsBehind.items.map((t) => t.postRef)).not.toContain(postId);
      const detailBehind = await loadSalonThreadDetailView(db.client, readerBehind, postId);
      expect(detailBehind).toBeNull();

      // After book is taken_down, even readerDone loses read access everywhere
      await db.client.execute({
        sql: "UPDATE reading_books SET status = 'taken_down', taken_down_at = ? WHERE id = ?",
        args: [P2_NOW, bookId],
      });
      const portalAfter = await loadSalonPortalView(db.client, readerDone);
      expect(portalAfter.latestThreads.map((t) => t.postRef)).not.toContain(postId);
      const notesAfter = await loadSalonNotesView(db.client, readerDone, { month: null });
      expect(notesAfter.items.map((n) => n.postRef)).not.toContain(postId);
      const detailAfter = await loadSalonThreadDetailView(db.client, readerDone, postId);
      expect(detailAfter).toBeNull();
    } finally {
      db.client.close();
    }
  });

  it("applies onlyOp in SQL before LIMIT while preserving authentic floor numbers", async () => {
    const db = await createP2Database();
    try {
      const opId = await seedUser(db.client, { username: "op" });
      const otherId = await seedUser(db.client, { username: "other" });
      const postId = await seedSalonPost(db.client, {
        id: "post-only-op",
        userId: opId,
        channel: "threads",
        title: "长讨论",
        visibility: "public",
      });

      const replies = [
        { id: "r1", userId: otherId, name: "other", offset: 1000 },
        { id: "r2", userId: opId, name: "op", offset: 2000 },
        { id: "r3", userId: otherId, name: "other", offset: 3000 },
        { id: "r4", userId: opId, name: "op", offset: 4000 },
      ];
      for (const r of replies) {
        await db.client.execute({
          sql: `INSERT INTO salon_replies (id, post_id, user_id, display_name, content_html, created_at)
                VALUES (?, ?, ?, ?, '<p>回复</p>', ?)`,
          args: [r.id, postId, r.userId, r.name, isoAt(r.offset)],
        });
      }

      const full = await loadSalonThreadDetailView(db.client, null, postId, { onlyOp: false });
      expect(full?.item.replies.map((r) => [r.replyRef, r.floorNumber])).toEqual([
        ["r1", 1],
        ["r2", 2],
        ["r3", 3],
        ["r4", 4],
      ]);

      const opOnly = await loadSalonThreadDetailView(db.client, null, postId, { onlyOp: true });
      expect(opOnly?.item.replies.map((r) => [r.replyRef, r.floorNumber])).toEqual([
        ["r2", 2],
        ["r4", 4],
      ]);
    } finally {
      db.client.close();
    }
  });

  it("excludes non-published works from anthology bundle and hasAnthologyBundle", async () => {
    const db = await createP2Database();
    try {
      const memberId = await seedUser(db.client, { username: "member" });
      const member = makeActor(memberId, "member");
      const authorId = await seedAuthor(db.client, { slug: "a1", displayName: "作者甲" });
      const w1 = await seedWork(db.client, {
        slug: "pub-1",
        title: "已发布一",
        visibility: "published",
      });
      const w2 = await seedWork(db.client, {
        slug: "pub-2",
        title: "已发布二",
        visibility: "published",
      });
      const w3 = await seedWork(db.client, {
        slug: "mem-3",
        title: "仅成员三",
        visibility: "members_only",
      });
      await seedWorkAuthor(db.client, { workId: w1, authorId });
      await seedWorkAuthor(db.client, { workId: w2, authorId });
      await seedWorkAuthor(db.client, { workId: w3, authorId });

      const postId = await seedSalonPost(db.client, {
        id: "post-anthology-mix",
        userId: memberId,
        channel: "threads",
        title: "三篇清单",
        visibility: "members_only",
        referencedWorkIds: [w1, w2, w3],
      });

      const detail = await loadSalonThreadDetailView(db.client, member, postId);
      expect(detail).not.toBeNull();
      expect(detail?.anthologyWorks).toEqual([]);
    } finally {
      db.client.close();
    }
  });

  it("prevents double-decrement on concurrent deleteSalonReply and skips notifications on deleted posts", async () => {
    const db = await createP2Database();
    try {
      const opId = await seedUser(db.client, { username: "op" });
      const replierId = await seedUser(db.client, { username: "replier" });
      const op = makeActor(opId, "op");
      const replier = makeActor(replierId, "replier");
      const postId = await seedSalonPost(db.client, {
        id: "post-race",
        userId: opId,
        channel: "threads",
        title: "并发测试",
        visibility: "public",
      });

      const r1 = await createSalonReply(db.client, {
        actor: replier,
        postId,
        rawInput: { contentMarkdown: "第一条回复" },
        now: new Date(isoAt(1000)),
      });
      expect(r1.ok).toBe(true);
      const r2 = await createSalonReply(db.client, {
        actor: replier,
        postId,
        rawInput: { contentMarkdown: "第二条回复" },
        now: new Date(isoAt(2000)),
      });
      expect(r2.ok).toBe(true);
      if (!r1.ok) return;

      const del1 = await deleteSalonReply(db.client, {
        actor: replier,
        postId,
        replyId: r1.replyId,
        now: new Date(isoAt(3000)),
      });
      expect(del1.ok).toBe(true);

      const del2 = await deleteSalonReply(db.client, {
        actor: replier,
        postId,
        replyId: r1.replyId,
        now: new Date(isoAt(4000)),
      });
      expect(del2.ok).toBe(false);

      const countRow = await db.client.execute({
        sql: "SELECT replies_count FROM salon_posts WHERE id = ?",
        args: [postId],
      });
      expect(Number(countRow.rows[0]?.["replies_count"])).toBe(1);

      const delPost = await deleteSalonPost(db.client, {
        actor: op,
        postId,
        now: new Date(isoAt(5000)),
      });
      expect(delPost).toEqual({ ok: true, mode: "soft" });

      const notifBefore = await countRows(db.client, "notifications");
      const lateNotif = await insertSalonReplyNotification(db.client, {
        postId,
        replyUserId: replierId,
        replyDisplayName: "replier",
        replyHtml: "<p>迟到的通知</p>",
        now: new Date(isoAt(6000)),
      });
      expect(lateNotif).toBe(false);
      expect(await countRows(db.client, "notifications")).toBe(notifBefore);
    } finally {
      db.client.close();
    }
  });

  it("keeps withdrawn entries readable but excludes unpublished reviews and their citations", async () => {
    const db = await createP2Database();
    try {
      await db.client.execute({
        sql: `INSERT INTO events
                (id, slug, title, category, edition_number, round_code, manifesto_markdown,
                 status, blind_release_mode, enable_pass_ticket, capabilities_config_json,
                 errata_log_json, sort_order, created_at)
              VALUES ('ev-w2', 'ev-w2', '测试届', 'main_contest', 99, NULL, '', 'archived',
                      'at_deadline', 1, '{}', '[]', 1, ?)`,
        args: [P2_NOW],
      });
      await db.client.execute({
        sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, is_tea_room, sort_order)
              VALUES ('tr-w2', 'ev-w2', 'scifi', '科幻', 'scifi', 0, 1)`,
      });

      const authorId = await seedAuthor(db.client, { slug: "w2-auth", displayName: "作者" });
      const workPub = await seedWork(db.client, {
        slug: "w-pub",
        title: "正常稿",
        visibility: "published",
      });
      const workWithdrawn = await seedWork(db.client, {
        slug: "w-wd",
        title: "退赛稿",
        visibility: "published",
      });
      await seedWorkAuthor(db.client, { workId: workPub, authorId });
      await seedWorkAuthor(db.client, { workId: workWithdrawn, authorId });
      await db.client.execute({
        sql: `INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at, advancement_status)
              VALUES ('sub-pub', 'ev-w2', 'tr-w2', ?, ?, 'none'),
                     ('sub-wd', 'ev-w2', 'tr-w2', ?, ?, 'withdrawn')`,
        args: [workPub, P2_NOW, workWithdrawn, P2_NOW],
      });
      await db.client.execute({
        sql: `INSERT INTO reviews
                (id, event_id, track_id, submission_id, judge_id, judge_display_name,
                 reviewer_user_id, body_markdown, body_html, is_long_review, pass_vote,
                 created_at, updated_at)
              VALUES ('rev-pub', 'ev-w2', 'tr-w2', 'sub-pub', NULL, '甲评', NULL,
                      '评语正文超过二十字以保证正常展示效果。', '<p>评语正文</p>', 0, 'yes', ?, ?),
                     ('rev-wd', 'ev-w2', 'tr-w2', 'sub-wd', NULL, '乙评', NULL,
                      '退赛稿的评语不应被引用。', '<p>退赛稿评语</p>', 0, NULL, ?, ?)`,
        args: [P2_NOW, P2_NOW, P2_NOW, P2_NOW],
      });
      await db.client.execute({
        sql: `INSERT INTO review_citations
                (id, from_review_id, to_review_id, quoted_excerpt,
                 quote_prefix, quote_suffix, target_paragraph_index, created_at)
              VALUES ('cit-bad-target', 'rev-pub', 'rev-wd', '不应泄露的引文', '', '', 0, ?),
                     ('cit-bad-source', 'rev-wd', 'rev-pub', '来自退赛稿的引文', '', '', 0, ?)`,
        args: [P2_NOW, P2_NOW],
      });

      const archived = await getReviewEventView(db.client, { eventSlug: "ev-w2" });
      expect(archived?.workGroups).toHaveLength(2);
      expect(
        archived?.workGroups.find((g) => g.work.kind === "work" && g.work.withdrawn)?.reviews[0]
          ?.reviewRef,
      ).toBe("rev-wd");
      await db.client.execute({
        sql: "UPDATE works SET visibility='draft' WHERE id=?",
        args: [workWithdrawn],
      });
      const view = await getReviewEventView(db.client, { eventSlug: "ev-w2" });
      expect(view).not.toBeNull();
      expect(view?.workGroups).toHaveLength(1);
      const rev = view?.workGroups[0]?.reviews[0];
      expect(rev?.reviewRef).toBe("rev-pub");
      expect(rev?.outgoingCitations).toHaveLength(0);
      expect(rev?.incomingCitations).toHaveLength(0);
    } finally {
      db.client.close();
    }
  });
});
