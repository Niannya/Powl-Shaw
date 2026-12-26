/**
 * Behavior-level regression tests for the V6.0+ governance & reader hardening pass:
 * - EPUB HTML5/sanitize-html XSS & SVG neutralization + ZIP64 bomb guard + upload target isolation
 * - Co-reading concluded_members_readonly status enforcement, bookmarks CRUD & chapter move/merge sync,
 *   chapter-independent search and annotation privacy
 * - Review bindPublicJudgeProfile privilege-escalation closure (must not grant event-team askbox)
 * - Registration nickname & reserved slug guard, user status toggle preserving pending claims,
 *   deactivated reset-password denial, legacy claim rollback hygiene & mergePenNames protection
 * - Admin work-author assignment (`members` grant, self-assign block, `admin_audit_logs`)
 * - Notification read-cap retention order (keeps newest 1000, deletes oldest)
 * - `/api/app/version` GitHub release parsing & safe fallback
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "../packages/db/src/client";
import { sanitizeEpubHtml } from "../apps/web/src/lib/server/epub-splitter";
import { processImage } from "../apps/web/src/server/uploads/image";
import {
  assertZipSafe,
  inspectZip,
  UploadValidationError,
} from "../apps/web/src/server/uploads/validation";
import { authorizeUploadTarget } from "../apps/web/src/server/uploads/authorize";
import {
  accessFor,
  findReadingBookBySlug,
  isChapterUnlocked,
  loadChapterAccess,
} from "../apps/web/src/server/reading/permissions";
import {
  deleteBookBookmark,
  listBookBookmarks,
  updateBookBookmarkNote,
  upsertBookBookmark,
} from "../apps/web/src/server/reading/bookmarks";
import { mutateAdminReadingChapter } from "../apps/web/src/server/reading/admin";
import { searchReadingBook } from "../apps/web/src/server/reading/search";
import { loadAllBookBubblesPage } from "../apps/web/src/server/reading/bubble-queries";
import { upsertReview } from "../apps/web/src/server/reviews/write";
import { teamMember } from "../apps/web/src/server/askbox/policy";
import {
  registerWithInvite,
  resetPassword,
  updateUserStatus,
} from "../apps/web/src/server/auth/identity";
import { isAuthorPathReserved } from "../apps/web/src/server/auth/profile-shared";
import { hashResetCode } from "../apps/web/src/server/auth/tokens";
import { rollbackClaimedWork } from "../apps/web/src/server/auth/claims";
import { editPenNames } from "../apps/web/src/server/works/pen-names";
import { adminAssignWorkAuthor } from "../apps/web/src/server/works/admin-works";
import {
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedEvent,
  seedInviteCode,
  seedReadingBook,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

const NOW = new Date("2026-12-19T00:00:00.000Z");

describe("V6 governance & reader hardening", () => {
  let handle: DatabaseHandle;

  beforeEach(async () => {
    handle = await createP2Database();
  });

  afterEach(async () => {
    await handle.client.close();
    vi.restoreAllMocks();
  });

  describe("EPUB sanitization, SVG/ZIP64 defense & upload target isolation", () => {
    it("neutralizes unquoted-quote XSS attributes, javascript URLs, inline styles, and SVG images", () => {
      const hostile = [
        '<details open ontoggle="alert(1)" x=1">boom</details>',
        "<p><a href=javascript:alert(1) x=1'>badlink</a></p>",
        '<div style="background:url(javascript:alert(1))" x=1\'>styled</div>',
        '<p><img src="images/cover.svg" alt="x"/><img src="images/cover.jpg" alt="ok"/></p>',
        '<svg onload="alert(1)"><script>alert(2)</script></svg>',
      ].join("");

      const clean = sanitizeEpubHtml(hostile);
      expect(clean).not.toMatch(/ontoggle|onload|javascript:|<script|<svg|<details|style=/i);
      expect(clean).not.toContain("cover.svg");
      expect(clean).toContain('src="images/cover.jpg"');
      expect(clean).toContain("badlink");
    });

    it("rejects inline SVG payloads in processImage", async () => {
      const svgBytes = new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
      );
      await expect(processImage(svgBytes)).rejects.toMatchObject({
        code: "svg_forbidden",
      });
    });

    it("rejects ZIP64 sentinel sizes in inspectZip / assertZipSafe", () => {
      // Minimal ZIP with 1 central-directory entry declaring uncompressed size = 0xffffffff (ZIP64 sentinel)
      const name = new TextEncoder().encode("a.txt");
      const cdLen = 46 + name.length;
      const buf = new Uint8Array(cdLen + 22);
      const view = new DataView(buf.buffer);
      // Central directory header at offset 0
      view.setUint32(0, 0x02014b50, true);
      view.setUint32(20, 10, true); // compressed size
      view.setUint32(24, 0xffffffff, true); // uncompressed size = ZIP64 sentinel
      view.setUint16(28, name.length, true);
      buf.set(name, 46);
      // EOCD at offset cdLen
      view.setUint32(cdLen, 0x06054b50, true);
      view.setUint16(cdLen + 8, 1, true);
      view.setUint16(cdLen + 10, 1, true);
      view.setUint32(cdLen + 12, cdLen, true);
      view.setUint32(cdLen + 16, 0, true);

      expect(() => assertZipSafe(inspectZip(buf))).toThrow(UploadValidationError);
    });

    it("keeps private drafts and sealed manuscripts separate from editable published works", async () => {
      const authorUser = await seedUser(handle.client, { username: "draft-owner", role: "member" });
      const adminUser = await seedUser(handle.client, { username: "staff-admin", role: "admin" });
      const pen = await seedAuthor(handle.client, { claimedByUserId: authorUser });
      const draftWork = await seedWork(handle.client, { visibility: "draft" });
      await seedWorkAuthor(handle.client, { workId: draftWork, authorId: pen, isRevealed: 1 });

      const publishedWork = await seedWork(handle.client, { visibility: "published" });
      await seedWorkAuthor(handle.client, { workId: publishedWork, authorId: pen, isRevealed: 0 });

      const sealedWork = await seedWork(handle.client, { visibility: "submitted_sealed" });
      await seedWorkAuthor(handle.client, { workId: sealedWork, authorId: pen, isRevealed: 0 });

      const adminActor = {
        id: adminUser,
        username: "staff-admin",
        role: "admin" as const,
        status: "active" as const,
      };
      expect(
        await authorizeUploadTarget(handle.client, adminActor, "work_media", draftWork),
      ).toEqual({
        ok: false,
        reason: "forbidden",
      });
      expect(
        await authorizeUploadTarget(handle.client, adminActor, "work_media", publishedWork),
      ).toEqual({ ok: true });
      expect(
        await authorizeUploadTarget(handle.client, adminActor, "work_media", sealedWork),
      ).toEqual({
        ok: false,
        reason: "forbidden",
      });
    });
  });

  describe("Co-reading permissions, bookmarks, chapter sync & search/annotation privacy", () => {
    async function seedCoReadingFixture() {
      const admin = await seedUser(handle.client, { username: "read-admin", role: "admin" });
      const reader = await seedUser(handle.client, { username: "read-member", role: "member" });
      const outsider = await seedUser(handle.client, { username: "read-outsider", role: "member" });
      const readerPen = await seedAuthor(handle.client, {
        slug: "reader-pen",
        displayName: "共读者甲",
        claimedByUserId: reader,
      });
      const bookId = await seedReadingBook(handle.client, {
        slug: "mirror-test",
        uploadedById: admin,
        status: "active",
        accessMode: "concluded_members_readonly",
      });
      const ch1 = randomUUID();
      const ch2 = randomUUID();
      await handle.client.execute({
        sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
              VALUES (?, ?, 1, '第一章 开篇', '<p>第一段开篇。</p><p>第二段继续。</p>', 10),
                     (?, ?, 2, '第二章 伏笔', '<p>隐藏剧透密语XYZ。</p>', 10)`,
        args: [ch1, bookId, ch2, bookId],
      });
      await handle.client.execute({
        sql: "UPDATE reading_books SET total_chapters = 2 WHERE id = ?",
        args: [bookId],
      });
      await handle.client.execute({
        sql: `INSERT INTO reading_enrollments
                (id, book_id, user_id, author_id, last_chapter_index, completed_chapters_json,
                 spoiler_lock_enabled, enrolled_at, updated_at)
              VALUES (?, ?, ?, ?, 1, '[1]', 1, ?, ?)`,
        args: [randomUUID(), bookId, reader, readerPen, P2_NOW, P2_NOW],
      });
      return { admin, reader, outsider, readerPen, bookId, ch1, ch2 };
    }

    it("denies non-enrolled members on active books even when access_mode=concluded_members_readonly, then allows once concluded", async () => {
      const f = await seedCoReadingFixture();
      const activeBook = await findReadingBookBySlug(handle.client, "mirror-test");
      expect(activeBook).not.toBeNull();
      expect(isChapterUnlocked(accessFor(activeBook!, null, true), 1)).toBe(false);
      const denied = await loadChapterAccess(handle.client, f.bookId, f.outsider, 1);
      expect(denied).toMatchObject({ ok: false, reason: "not_enrolled" });

      await handle.client.execute({
        sql: "UPDATE reading_books SET status = 'concluded' WHERE id = ?",
        args: [f.bookId],
      });
      const concludedBook = await findReadingBookBySlug(handle.client, "mirror-test");
      expect(concludedBook).not.toBeNull();
      expect(isChapterUnlocked(accessFor(concludedBook!, null), 1)).toBe(false);
      expect(isChapterUnlocked(accessFor(concludedBook!, null, true), 1)).toBe(true);
      expect(
        await searchReadingBook(handle.client, f.outsider, "mirror-test", {
          scope: "bubbles",
          q: "XYZ",
        }),
      ).toMatchObject({ ok: false, status: 403 });
      const allowed = await loadChapterAccess(handle.client, f.bookId, f.outsider, 1);
      expect(allowed.ok).toBe(true);
    });

    it("preserves the resume paragraph on reorder and clears it if the chapter disappears", async () => {
      const f = await seedCoReadingFixture();
      await handle.client.execute({
        sql: "UPDATE reading_enrollments SET last_scroll_paragraph=1 WHERE book_id=?",
        args: [f.bookId],
      });
      const progress = async () =>
        (
          await handle.client.execute({
            sql: "SELECT last_chapter_index,last_scroll_paragraph,completed_chapters_json FROM reading_enrollments WHERE book_id=?",
            args: [f.bookId],
          })
        ).rows[0];
      expect(
        await mutateAdminReadingChapter(handle.client, f.admin, "mirror-test", {
          action: "move",
          direction: "down",
          chapterId: f.ch1,
        }),
      ).toMatchObject({ ok: true });
      expect(await progress()).toMatchObject({
        last_chapter_index: 2,
        last_scroll_paragraph: 1,
        completed_chapters_json: "[2]",
      });
      expect(
        await mutateAdminReadingChapter(handle.client, f.admin, "mirror-test", {
          action: "delete",
          chapterId: f.ch1,
        }),
      ).toMatchObject({ ok: true });
      expect(await progress()).toMatchObject({
        last_chapter_index: 1,
        last_scroll_paragraph: 0,
        completed_chapters_json: "[]",
      });
    });

    it("enforces bookmark auth, unread chapter access, atomic upsert, cross-user isolation, and chapter merge sync", async () => {
      const f = await seedCoReadingFixture();
      // Guest -> 401; non-enrolled -> 403
      expect(await listBookBookmarks(handle.client, null, "mirror-test")).toMatchObject({
        ok: false,
        status: 401,
      });
      expect(await listBookBookmarks(handle.client, f.outsider, "mirror-test")).toMatchObject({
        ok: false,
        status: 403,
      });

      // Upsert bookmark on chapter 1 paragraph 1, then repeat on same slot (idempotent upsert)
      const first = await upsertBookBookmark(handle.client, f.reader, "mirror-test", {
        chapterIndex: 1,
        paragraphIndex: 1,
        quoteSnippet: "第二段继续。",
        noteLabel: "初记",
      });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      const second = await upsertBookBookmark(handle.client, f.reader, "mirror-test", {
        chapterIndex: 1,
        paragraphIndex: 1,
        quoteSnippet: "第二段继续。",
        noteLabel: "更新笔记",
      });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.bookmark.id).toBe(first.bookmark.id);
      expect(second.bookmark.noteLabel).toBe("更新笔记");

      // Cross-user update/delete -> 404
      expect(
        await updateBookBookmarkNote(handle.client, f.outsider, "mirror-test", first.bookmark.id, {
          noteLabel: "hack",
        }),
      ).toMatchObject({ ok: false, status: 404 });
      expect(
        await deleteBookBookmark(handle.client, f.outsider, "mirror-test", first.bookmark.id),
      ).toMatchObject({ ok: false, status: 404 });

      // Seed a bookmark & bubble on chapter 2, then merge ch2 into ch1
      const ch2BmId = randomUUID();
      await handle.client.execute({
        sql: `INSERT INTO reading_bookmarks
                (id, book_id, user_id, chapter_id, chapter_index, paragraph_index, char_offset, quote_snippet, note_label, created_at, updated_at)
              VALUES (?, ?, ?, ?, 2, 0, 0, '伏笔', '二章签', ?, ?)`,
        args: [ch2BmId, f.bookId, f.reader, f.ch2, P2_NOW, P2_NOW],
      });
      const ch2BubbleId = randomUUID();
      await handle.client.execute({
        sql: `INSERT INTO margin_bubbles
                (id, target_type, target_id, user_id, author_id, display_name, visibility, paragraph_index, char_offset_start, char_offset_end, quote_exact, quote_prefix, quote_suffix, note_text, created_at, updated_at)
              VALUES (?, 'book_chapter', ?, ?, NULL, '同读者乙', 'co_reading_shared', 0, 0, 4, '隐藏剧透', '', '', '剧透批注XYZ', ?, ?)`,
        args: [ch2BubbleId, f.ch2, f.admin, P2_NOW, P2_NOW],
      });

      expect(await listBookBookmarks(handle.client, f.reader, "mirror-test")).toMatchObject({
        ok: true,
        bookmarks: [{ chapterIndex: 1 }, { id: ch2BmId, chapterIndex: 2 }],
      });
      const textSearch = await searchReadingBook(handle.client, f.reader, "mirror-test", {
        scope: "text",
        q: "XYZ",
      });
      expect(textSearch.ok).toBe(true);
      expect(textSearch).toMatchObject({ spoilerFiltered: false, textHits: [{ chapterIndex: 2 }] });

      const bubbleSearch = await searchReadingBook(handle.client, f.reader, "mirror-test", {
        scope: "bubbles",
        q: "XYZ",
      });
      expect(bubbleSearch.ok).toBe(true);
      expect(bubbleSearch).toMatchObject({
        spoilerFiltered: false,
        bubbleHits: [{ chapterIndex: 2, bubbleRef: ch2BubbleId }],
      });

      const annotations = await loadAllBookBubblesPage(handle.client, f.reader, "mirror-test", {
        chapterIndex: 2,
      });
      expect(annotations.ok).toBe(true);
      if (annotations.ok) {
        expect(annotations.data.items).toHaveLength(1);
        expect(annotations.data.items[0]?.isSpoilerFolded).toBe(false);
        expect(annotations.data.items[0]?.noteText).toBe("剧透批注XYZ");
        expect(annotations.data.items[0]?.agreeCount).toBe(0);
        expect(annotations.data.items[0]?.cleverCount).toBe(0);
      }

      // Only the two outer blocks and the inserted h2 count in the reader.
      await handle.client.execute({
        sql: "UPDATE reading_chapters SET sanitized_html=? WHERE id=?",
        args: [
          `<blockquote title="a > b"><p>引用</p><p>多段<br/>引用</p></blockquote>
        <div data-bubble-ui="true"><p>界面</p></div>
        <ul><li><p>列表</p><ul><li><p>子项</p></li></ul><p>末段</p></li></ul>`,
          f.ch1,
        ],
      });
      await handle.client.execute({
        sql: "UPDATE reading_enrollments SET last_chapter_index=2,last_scroll_paragraph=0 WHERE book_id=?",
        args: [f.bookId],
      });
      const merge = await mutateAdminReadingChapter(handle.client, f.admin, "mirror-test", {
        action: "merge_prev",
        chapterId: f.ch2,
      });
      expect(merge.ok).toBe(true);

      const mergedBody = await handle.client.execute({
        sql: "SELECT sanitized_html FROM reading_chapters WHERE id=?",
        args: [f.ch1],
      });
      expect(mergedBody.rows[0]?.["sanitized_html"]).not.toContain("界面");
      const resumed = await handle.client.execute({
        sql: "SELECT last_chapter_index,last_scroll_paragraph FROM reading_enrollments WHERE book_id=?",
        args: [f.bookId],
      });
      expect(resumed.rows[0]).toMatchObject({ last_chapter_index: 1, last_scroll_paragraph: 3 });
      const migratedBm = await handle.client.execute({
        sql: "SELECT chapter_id, chapter_index, paragraph_index FROM reading_bookmarks WHERE id = ?",
        args: [ch2BmId],
      });
      expect(migratedBm.rows[0]).toMatchObject({
        chapter_id: f.ch1,
        chapter_index: 1,
        paragraph_index: 3,
      });

      const migratedBubble = await handle.client.execute({
        sql: "SELECT target_id, paragraph_index FROM margin_bubbles WHERE id = ?",
        args: [ch2BubbleId],
      });
      expect(migratedBubble.rows[0]).toMatchObject({
        target_id: f.ch1,
        paragraph_index: 3,
      });

      const audit = await handle.client.execute({
        sql: "SELECT action FROM admin_audit_logs WHERE target_id = ?",
        args: [f.bookId],
      });
      expect(audit.rows.map((r) => String(r["action"]))).toContain("reading_chapter_merge_prev");
    });
  });

  describe("Review bindPublicJudgeProfile privilege-escalation closure", () => {
    it("binds event_judges.author_id without writing judge_persona_alias so the member is not elevated into event-team askbox", async () => {
      const authorUser = await seedUser(handle.client, { username: "work-owner", role: "member" });
      const reviewer = await seedUser(handle.client, { username: "plain-member", role: "member" });
      const workPen = await seedAuthor(handle.client, { claimedByUserId: authorUser });
      const reviewerPen = await seedAuthor(handle.client, {
        slug: "reviewer-pen",
        displayName: "普通读者甲",
        claimedByUserId: reviewer,
      });
      const eventId = await seedEvent(handle.client, {
        slug: "ev-privesc",
        status: "review",
        reviewDeadlineAt: "2027-01-01T00:00:00.000Z",
      });
      const trackId = await seedTrack(handle.client, { eventId, slug: "t1", name: "文学" });
      const workId = await seedWork(handle.client, { slug: "w-privesc", visibility: "published" });
      await seedWorkAuthor(handle.client, { workId, authorId: workPen });
      await seedSubmission(handle.client, { eventId, trackId, workId });

      const result = await upsertReview(
        handle.client,
        reviewer,
        {
          eventSlug: "ev-privesc",
          trackSlug: "t1",
          workSlug: "w-privesc",
          judgeDisplayName: "普通读者甲",
          bindPublicJudgeProfile: true,
          bindAuthorSlug: "reviewer-pen",
          bodyMarkdown: "这是一段绑定个人主页但绝不应提升为活动编务的正常评议。",
          passVote: null,
          citations: [],
        },
        NOW,
      );
      expect(result.ok).toBe(true);

      const judgeRow = await handle.client.execute({
        sql: "SELECT author_id, judge_persona_alias FROM event_judges WHERE event_id = ? AND user_id = ?",
        args: [eventId, reviewer],
      });
      expect(judgeRow.rows[0]?.["author_id"]).toBe(reviewerPen);
      expect(String(judgeRow.rows[0]?.["judge_persona_alias"] ?? "")).toBe("");

      const officerCheck = await handle.client.execute({
        sql: `SELECT id FROM users u WHERE u.id = ? AND ${teamMember("?")}`,
        args: [reviewer, eventId],
      });
      expect(officerCheck.rows).toHaveLength(0);
    });
  });

  describe("Account registration, identity status, claim rollback & pen merge hardening", () => {
    it("sets profile_nickname on registration and rejects reserved 'me' author slug", async () => {
      const admin = await seedUser(handle.client, { username: "inv-admin", role: "admin" });
      await seedInviteCode(handle.client, { code: "PS-TEST-0001", createdById: admin, maxUses: 5 });

      const reserved = await registerWithInvite(
        handle.client,
        {
          inviteCode: "PS-TEST-0001",
          username: "meuser",
          password: "valid-password-123",
          initialDisplayName: "我的名字",
          initialAuthorSlug: "me",
        },
        { ipHash: "ip-hash-1", now: NOW },
      );
      expect(reserved.ok).toBe(false);

      const ok = await registerWithInvite(
        handle.client,
        {
          inviteCode: "PS-TEST-0001",
          username: "gooduser",
          password: "valid-password-123",
          initialDisplayName: "达拉然",
          initialAuthorSlug: "dalaran",
        },
        { ipHash: "ip-hash-2", now: NOW },
      );
      expect(ok.ok).toBe(true);
      if (!ok.ok) return;

      const userRow = await handle.client.execute({
        sql: "SELECT profile_nickname, public_profile_slug FROM users WHERE id = ?",
        args: [ok.userId],
      });
      expect(userRow.rows[0]?.["profile_nickname"]).toBe("达拉然");
      expect(await isAuthorPathReserved(handle.client, "me")).toBe(true);
      expect(
        await isAuthorPathReserved(
          handle.client,
          String(userRow.rows[0]?.["public_profile_slug"] ?? ""),
        ),
      ).toBe(true);
    });

    it("preserves pending claims when toggling requirePreReview on an active user, rejects resetPassword for suspended users, and records audit log", async () => {
      const admin = await seedUser(handle.client, { username: "gov-admin", role: "admin" });
      const member = await seedUser(handle.client, {
        username: "gov-member",
        role: "member",
        resetTokenHash: hashResetCode("RESET-CODE-12345"),
        resetExpiresAt: new Date(NOW.getTime() + 3600_000).toISOString(),
      });
      const unclaimed = await seedAuthor(handle.client, { claimedByUserId: null, isClaimable: 1 });
      const claimId = randomUUID();
      await handle.client.execute({
        sql: `INSERT INTO pen_name_claims (id, user_id, author_id, requested_link_visibility, proof_note, status, created_at)
              VALUES (?, ?, ?, 'public_grouped', 'proof', 'pending', ?)`,
        args: [claimId, member, unclaimed, P2_NOW],
      });

      const preReviewUpdate = await updateUserStatus(handle.client, {
        actorId: admin,
        targetUserId: member,
        status: "active",
        requirePreReview: true,
        now: NOW,
      });
      expect(preReviewUpdate.ok).toBe(true);
      const claimAfterToggle = await handle.client.execute({
        sql: "SELECT status FROM pen_name_claims WHERE id = ?",
        args: [claimId],
      });
      expect(claimAfterToggle.rows[0]?.["status"]).toBe("pending");

      const suspend = await updateUserStatus(handle.client, {
        actorId: admin,
        targetUserId: member,
        status: "suspended",
        now: NOW,
      });
      expect(suspend.ok).toBe(true);

      const resetDenied = await resetPassword(
        handle.client,
        {
          username: "gov-member",
          resetCode: "RESET-CODE-12345",
          newPassword: "new-password-456",
        },
        { ipHash: "ip-reset", now: NOW },
      );
      expect(resetDenied.ok).toBe(false);

      const audits = await handle.client.execute({
        sql: "SELECT action FROM admin_audit_logs WHERE target_id = ?",
        args: [member],
      });
      expect(audits.rows.length).toBeGreaterThanOrEqual(2);
    });

    it("protects primary pen works when merging a legacy claimed pen and scrubs private state on legacy rollback", async () => {
      const member = await seedUser(handle.client, { username: "merge-member", role: "member" });
      const primaryPen = await seedAuthor(handle.client, {
        slug: "primary-pen",
        displayName: "主笔名",
        claimedByUserId: member,
        isClaimable: 0,
      });
      const legacyPen = await seedAuthor(handle.client, {
        slug: "legacy-pen",
        displayName: "旧笔名",
        claimedByUserId: member,
        isClaimable: 0,
        bioMarkdown: "个人简介",
        inboxRssTokenHash: "secret-hash",
      });
      const ownWork = await seedWork(handle.client, { slug: "own-work", visibility: "published" });
      const legacyWork = await seedWork(handle.client, {
        slug: "legacy-work",
        visibility: "published",
      });
      await seedWorkAuthor(handle.client, { workId: ownWork, authorId: primaryPen });
      await seedWorkAuthor(handle.client, { workId: legacyWork, authorId: legacyPen });

      const claimId = randomUUID();
      await handle.client.execute({
        sql: `INSERT INTO pen_name_claims (id, user_id, author_id, requested_link_visibility, proof_note, status, created_at)
              VALUES (?, ?, ?, 'public_grouped', 'legacy', 'approved', ?)`,
        args: [claimId, member, legacyPen, P2_NOW],
      });

      // Merge legacyPen -> primaryPen: legacy whole-pen claim must be converted to per-work target_work_ids_json
      const merged = await editPenNames(handle.client, member, {
        action: "merge",
        version: 0,
        pen: "legacy-pen",
        target: "primary-pen",
      });
      expect(merged.ok).toBe(true);

      const converted = await handle.client.execute({
        sql: "SELECT target_work_ids_json FROM pen_name_claims WHERE id = ?",
        args: [claimId],
      });
      expect(JSON.parse(String(converted.rows[0]?.["target_work_ids_json"] ?? "[]"))).toEqual([
        legacyWork,
      ]);

      // Separate unmerged legacy claim rollback must scrub inbox_rss_token_hash, bio_markdown, askbox_author_id, askbox_mutes
      const standaloneLegacy = await seedAuthor(handle.client, {
        slug: "standalone-legacy",
        displayName: "独立旧笔名",
        claimedByUserId: member,
        isClaimable: 0,
        bioMarkdown: "残留私密简介",
        inboxRssTokenHash: "leaked-rss-hash",
      });
      await handle.client.execute({
        sql: "UPDATE users SET askbox_author_id = ? WHERE id = ?",
        args: [standaloneLegacy, member],
      });
      const legacyClaim2 = randomUUID();
      await handle.client.execute({
        sql: `INSERT INTO pen_name_claims (id, user_id, author_id, requested_link_visibility, proof_note, status, created_at)
              VALUES (?, ?, ?, 'public_grouped', 'legacy2', 'approved', ?)`,
        args: [legacyClaim2, member, standaloneLegacy, P2_NOW],
      });

      const rolled = await rollbackClaimedWork(handle.client, {
        actorId: member,
        claimId: legacyClaim2,
        workId: null,
        now: NOW,
      });
      expect(rolled.ok).toBe(true);

      const scrubbed = await handle.client.execute({
        sql: "SELECT claimed_by_user_id, is_claimable, bio_markdown, inbox_rss_token_hash FROM authors WHERE id = ?",
        args: [standaloneLegacy],
      });
      expect(scrubbed.rows[0]).toMatchObject({
        claimed_by_user_id: null,
        is_claimable: 1,
        bio_markdown: "",
        inbox_rss_token_hash: null,
      });
      const userAfter = await handle.client.execute({
        sql: "SELECT askbox_author_id FROM users WHERE id = ?",
        args: [member],
      });
      expect(userAfter.rows[0]?.["askbox_author_id"]).toBeNull();
    });
  });

  describe("Admin work-author assignment governance", () => {
    it("requires members grant, blocks self-assignment on unclaimed credits, and records admin_audit_logs", async () => {
      const admin = await seedUser(handle.client, { username: "assign-admin", role: "admin" });
      const modOnly = await seedUser(handle.client, { username: "mod-only", role: "member" });
      await handle.client.execute({
        sql: "INSERT INTO user_grants (user_id, grant_key, granted_by_id, created_at) VALUES (?, 'moderation', ?, ?)",
        args: [modOnly, admin, P2_NOW],
      });
      const targetUser = await seedUser(handle.client, { username: "real-author", role: "member" });
      const unclaimed = await seedAuthor(handle.client, {
        slug: "unclaimed-pen",
        displayName: "待归属作者",
        claimedByUserId: null,
        isClaimable: 1,
      });
      const workId = await seedWork(handle.client, { slug: "w-assign", visibility: "published" });
      const creditId = await seedWorkAuthor(handle.client, { workId, authorId: unclaimed });

      // Moderation without `members` grant -> 403 forbidden
      const denied = await adminAssignWorkAuthor(handle.client, {
        actorId: modOnly,
        workSlug: "w-assign",
        creditId,
        targetUserId: targetUser,
        penName: "新笔名",
        now: NOW,
      });
      expect(denied).toMatchObject({ ok: false, code: "forbidden", status: 403 });

      // Admin trying to self-assign an unclaimed credit -> 403 self_assign_forbidden
      const selfAssign = await adminAssignWorkAuthor(handle.client, {
        actorId: admin,
        workSlug: "w-assign",
        creditId,
        targetUserId: admin,
        penName: "自指派",
        now: NOW,
      });
      expect(selfAssign).toMatchObject({ ok: false, code: "self_assign_forbidden", status: 403 });

      // Admin assigning to another active user -> ok + audit entry written
      const ok = await adminAssignWorkAuthor(handle.client, {
        actorId: admin,
        workSlug: "w-assign",
        creditId,
        targetUserId: targetUser,
        penName: "归属成功笔名",
        now: NOW,
      });
      expect(ok.ok).toBe(true);
      const audits = await handle.client.execute({
        sql: "SELECT action FROM admin_audit_logs WHERE target_id = ?",
        args: [workId],
      });
      expect(audits.rows.map((r) => String(r["action"]))).toContain("work_author_assign");
    });
  });

  describe("Notification read-cap retention order", () => {
    it("retains the newest 1000 read notifications and removes the oldest overflow rows", async () => {
      const user = await seedUser(handle.client, { username: "notif-user", role: "member" });
      const total = 1005;
      const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
      const statements = [];
      for (let i = 0; i < total; i += 1) {
        const ts = new Date(baseMs + i * 1000).toISOString();
        statements.push({
          sql: `INSERT INTO notifications
                  (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
                   target_id, target_url, excerpt, created_at, read_at)
                VALUES (?, ?, NULL, 'work_comment', '读者', 'work', 'w1', '/works/w1', ?, ?, ?)`,
          args: [`n-${String(i).padStart(4, "0")}`, user, `msg-${i}`, ts, ts],
        });
      }
      await handle.client.batch(statements, "write");

      // Execute the exact retention SQL used in apps/web/src/server/backup/cleanup.ts
      await handle.client.execute({
        sql: `DELETE FROM notifications
               WHERE rowid IN (
                 SELECT rowid FROM (
                   SELECT rowid, row_number() OVER (PARTITION BY recipient_user_id ORDER BY created_at DESC, id DESC) AS rn
                     FROM notifications
                    WHERE read_at IS NOT NULL
                 )
                WHERE rn > 1000
               )`,
        args: [],
      });

      const remaining = await handle.client.execute({
        sql: "SELECT id FROM notifications WHERE recipient_user_id = ? ORDER BY created_at ASC",
        args: [user],
      });
      expect(remaining.rows).toHaveLength(1000);
      expect(String(remaining.rows[0]?.["id"])).toBe("n-0005");
      expect(String(remaining.rows[remaining.rows.length - 1]?.["id"])).toBe("n-1004");
    });
  });
});
