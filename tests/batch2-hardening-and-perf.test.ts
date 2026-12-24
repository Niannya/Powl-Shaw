import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createLibsqlClient } from "../packages/db/src/client";
import { migrate } from "../packages/db/src/migrate";
import {
  dumpDatabase,
  restoreDisasterBundle,
  sanitizeSovereignDump,
  writeDisasterBundle,
} from "../apps/web/src/server/backup/bundle";
import { opaqueAccountScope } from "../apps/web/src/server/auth/session";
import { createSalonReply, createSalonPost } from "../apps/web/src/server/salon/write";
import { loadSalonNotesView } from "../apps/web/src/server/queries/salon";
import { loadInboxPage, loadInboxSummary } from "../apps/web/src/server/notifications/inbox";
import { enrollReadingBook, syncReadingProgress } from "../apps/web/src/server/reading/enroll";
import {
  addMarginBubbleReply,
  createMarginBubble,
  toggleMarginBubbleReaction,
} from "../apps/web/src/server/reading/bubbles";
import { listMarginBubbles } from "../apps/web/src/server/reading/bubble-queries";
import { loadReadingProgressMatrix } from "../apps/web/src/server/reading/queries";
import { mutateAdminReadingChapter } from "../apps/web/src/server/reading/admin";
import { searchPublicGroups } from "../apps/web/src/server/queries/search";
import { searchDirectoryWorks } from "../apps/web/src/server/queries/search-directory";
import {
  rebuildEssaySearchDocument,
  rebuildSalonPostSearchDocument,
} from "../apps/web/src/server/search/documents";
import { upsertReview } from "../apps/web/src/server/reviews/write";
import { buildReviewDraftKey } from "../apps/web/src/lib/ui/review-draft-idb";
import {
  clearPendingReadingProgress,
  enqueuePendingProgress,
  flushPendingReadingProgress,
} from "../apps/web/src/lib/ui/reading-progress-beacon";

const NOW = "2026-12-20T00:00:00.000Z";

async function createTestDb() {
  const client = createLibsqlClient({ url: ":memory:" });
  await migrate(client);
  return client;
}

describe("Batch 2 hardening, cross-account isolation & perf regressions", () => {
  it("sovereign dump strips users.askbox_author_id, private work_marks, anon comment user_id, private bubble children, and upload_jobs", async () => {
    const client = await createTestDb();
    await client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, profile_nickname, created_at)
            VALUES ('u1', 'login_secret_1', 'hash', 'member', '公开昵称一', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at)
            VALUES ('a1', 'pen-one', '笔名一', 'u1', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `UPDATE users SET askbox_author_id = 'a1' WHERE id = 'u1'`,
      args: [],
    });
    await client.execute({
      sql: `INSERT INTO works (id, slug, title, structure_mode, visibility, content_html, word_count, version, created_at)
            VALUES ('w1', 'work-one', '公开作品', 'single', 'published', '<p>正文</p>', 10, 1, ?),
                   ('w2', 'work-two', '公开作品二', 'single', 'published', '<p>正文二</p>', 10, 1, ?)`,
      args: [NOW, NOW],
    });
    await client.execute({
      sql: `INSERT INTO work_authors (id, work_id, author_id, sort_order, is_revealed)
            VALUES ('wa1', 'w1', 'a1', 1, 1), ('wa2', 'w2', 'a1', 1, 1)`,
      args: [],
    });
    await client.execute({
      sql: `INSERT INTO work_marks (id, user_id, target_type, target_id, read_status, tags_json, short_memo, is_public, updated_at)
            VALUES ('m-priv', 'u1', 'work', 'w1', 'want', '[]', '私密备注', 0, ?),
                   ('m-pub', 'u1', 'work', 'w2', 'done', '[]', '公开短评', 1, ?)`,
      args: [NOW, NOW],
    });
    await client.execute({
      sql: `INSERT INTO comments (id, work_id, user_id, author_id, display_name, is_work_author_anon, content_html, created_at)
            VALUES ('c-anon', 'w1', 'u1', NULL, '作者', 1, '<p>匿名回复</p>', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO margin_bubbles (id, target_type, target_id, user_id, author_id, display_name, visibility, paragraph_index, char_offset_start, char_offset_end, quote_exact, quote_prefix, quote_suffix, note_text, created_at, updated_at)
            VALUES ('b-priv', 'work', 'w1', 'u1', 'a1', '笔名一', 'private_self', 0, 0, 2, '正文', '', '', '私密笔记', ?, ?)`,
      args: [NOW, NOW],
    });
    await client.execute({
      sql: `INSERT INTO margin_bubble_replies (id, bubble_id, user_id, display_name, content_text, created_at)
            VALUES ('br-priv', 'b-priv', 'u1', '笔名一', '私密追记', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO margin_bubble_reactions (id, bubble_id, user_id, display_name, kind, created_at)
            VALUES ('brx-priv', 'b-priv', 'u1', '笔名一', 'clever', ?)`,
      args: [NOW],
    });

    const dump = await dumpDatabase(client, new Date(NOW));
    const archive = sanitizeSovereignDump(dump, "20261220");
    const tableMap = new Map(archive.tables.map((t) => [t.name, t.rows]));

    expect(tableMap.get("users")?.[0]).not.toHaveProperty("askbox_author_id");
    expect(tableMap.get("work_marks")).toHaveLength(1);
    expect(tableMap.get("work_marks")?.[0]?.["id"]).toBe("m-pub");
    expect(tableMap.get("comments")?.[0]?.["user_id"]).toBeNull();
    expect(tableMap.get("margin_bubbles")).toHaveLength(0);
    expect(tableMap.get("margin_bubble_replies")).toHaveLength(0);
    expect(tableMap.get("margin_bubble_reactions")).toHaveLength(0);
    expect(tableMap.get("upload_jobs")).toHaveLength(0);
    expect(tableMap.get("search_documents_fts")).toHaveLength(0);
  });

  it("blocks adding or changing passVote when editing an existing review while pass ticket is disabled", async () => {
    const client = await createTestDb();
    await client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, profile_nickname, created_at)
            VALUES ('u-author', 'author_login', 'hash', 'member', '作者甲', ?),
                   ('u-judge', 'judge_login', 'hash', 'member', '评委乙', ?)`,
      args: [NOW, NOW],
    });
    await client.execute({
      sql: `INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at)
            VALUES ('a-author', 'author-a', '作者甲', 'u-author', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO events (id, slug, title, category, status, intake_open, review_open, enable_pass_ticket, created_at)
            VALUES ('ev1', 'ev-no-ticket', '关票活动', 'special_event', 'review', 1, 1, 0, ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, sort_order)
            VALUES ('tr1', 'ev1', 'main', '常规组', 'literary', 1)`,
      args: [],
    });
    await client.execute({
      sql: `INSERT INTO works (id, slug, title, structure_mode, visibility, content_html, word_count, version, created_at)
            VALUES ('w1', 'work-a', '参赛作品', 'single', 'published', '<p>正文</p>', 10, 1, ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO work_authors (id, work_id, author_id, sort_order, is_revealed)
            VALUES ('wa1', 'w1', 'a-author', 1, 1)`,
      args: [],
    });
    await client.execute({
      sql: `INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at, advancement_status)
            VALUES ('sub1', 'ev1', 'tr1', 'w1', ?, 'submitted')`,
      args: [NOW],
    });

    const created = await upsertReview(client, "u-judge", {
      eventSlug: "ev-no-ticket",
      trackSlug: "main",
      workSlug: "work-a",
      judgeDisplayName: "临时评委",
      bodyMarkdown: "这是一篇至少十个字的认真评议正文内容。",
      passVote: null,
      asSelf: false,
      citations: [],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const editTryVote = await upsertReview(client, "u-judge", {
      reviewRef: created.reviewId,
      expectedVersion: created.version,
      eventSlug: "ev-no-ticket",
      trackSlug: "main",
      workSlug: "work-a",
      judgeDisplayName: "临时评委",
      bodyMarkdown: "这是一篇至少十个字的认真评议修订正文内容。",
      passVote: "pass",
      asSelf: false,
      citations: [],
    });
    expect(editTryVote.ok).toBe(false);
    if (!editTryVote.ok) expect(editTryVote.code).toBe("invalid_input");
  });

  it("never leaks users.username in salon replies/notifications or bubble reactions/replies", async () => {
    const client = await createTestDb();
    await client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, profile_nickname, public_profile_slug, created_at)
            VALUES ('u1', 'secret_login_alpha', 'hash', 'member', '公开林晓', 'lin-xiao', ?),
                   ('u2', 'secret_login_beta', 'hash', 'member', '公开周默', 'zhou-mo', ?)`,
      args: [NOW, NOW],
    });
    await client.execute({
      sql: `INSERT INTO reading_books (id, slug, title, book_author, status, copyright_basis, total_chapters, uploaded_by_id, created_at)
            VALUES ('b1', 'book-priv', '共读书', '作者', 'active', 'public_domain', 2, 'u1', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
            VALUES ('ch1', 'b1', 1, '第一章', '<p>第一段内容</p>', 50)`,
      args: [],
    });
    await enrollReadingBook(client, "u1", {
      bookSlug: "book-priv",
      authorSlug: null,
      spoilerLockEnabled: true,
    });
    await enrollReadingBook(client, "u2", {
      bookSlug: "book-priv",
      authorSlug: null,
      spoilerLockEnabled: true,
    });

    const bubble = await createMarginBubble(client, "u1", {
      targetType: "book_chapter",
      targetRef: "ch1",
      visibility: "co_reading_shared",
      paragraphIndex: 0,
      charOffsetStart: 0,
      charOffsetEnd: 2,
      quoteExact: "第一",
      quotePrefix: "",
      quoteSuffix: "段内容",
      noteText: "首章笔记",
      authorSlug: null,
    });
    expect(bubble.ok).toBe(true);
    if (!bubble.ok) return;

    await toggleMarginBubbleReaction(client, "u2", {
      bubbleRef: bubble.bubbleRef,
      kind: "clever",
      action: "add",
    });
    const replied = await addMarginBubbleReply(client, "u2", bubble.bubbleRef, "我也觉得这里很妙");
    expect(replied.ok).toBe(true);

    const listed = await listMarginBubbles(client, "u1", {
      bookSlug: "book-priv",
      chapterIndex: 1,
    });
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.bubbles[0]?.reactions.cleverNames).toEqual(["公开周默"]);
      expect(listed.bubbles[0]?.replies[0]?.displayName).toBe("公开周默");
    }

    const post = await createSalonPost(client, {
      actor: { id: "u1", username: "secret_login_alpha", role: "member", status: "active" },
      rawInput: {
        channel: "notes",
        prefixTag: null,
        title: null,
        bodyMarkdown: "公开随记正文",
        visibility: "public",
        authorSlug: null,
        referencedWorkIds: [],
      },
    });
    expect(post.ok).toBe(true);
    if (post.ok) {
      const replyRes = await createSalonReply(client, {
        actor: { id: "u2", username: "secret_login_beta", role: "member", status: "active" },
        postId: post.postId,
        rawInput: { contentMarkdown: "展厅回复测试", parentReplyId: null },
      });
      expect(replyRes.ok).toBe(true);
    }

    const inbox = await loadInboxPage(client, "u1", { filter: "all" });
    expect(inbox.ok).toBe(true);
    if (inbox.ok) {
      const actors = inbox.items.map((item) => item.actorDisplay);
      expect(actors.every((name) => !name.includes("secret_login"))).toBe(true);
      expect(actors).toContain("公开周默");
    }

    // Taking down the book hides the bubble reply notification from inbox & summary (`P1-10`)
    await client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down' WHERE id = 'b1'",
      args: [],
    });
    const afterInbox = await loadInboxPage(client, "u1", { filter: "all" });
    const afterSummary = await loadInboxSummary(client, "u1");
    expect(afterInbox.ok).toBe(true);
    if (afterInbox.ok) {
      expect(afterInbox.items.some((item) => item.targetType === "bubble")).toBe(false);
      expect(afterSummary.unreadCount).toBe(afterInbox.items.filter((i) => !i.isRead).length);
    }
  });

  it("prevents stale replaceCompleted matrix saves from rewinding newer progress and exposes isSelf on matrix rows", async () => {
    const client = await createTestDb();
    await client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, profile_nickname, created_at)
            VALUES ('u1', 'login_u1', 'hash', 'member', '昵称不同一', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO reading_books (id, slug, title, book_author, status, copyright_basis, total_chapters, uploaded_by_id, created_at)
            VALUES ('b1', 'book-matrix', '矩阵测试书', '作者', 'active', 'public_domain', 10, 'u1', ?)`,
      args: [NOW],
    });
    await enrollReadingBook(
      client,
      "u1",
      { bookSlug: "book-matrix", authorSlug: null, spoilerLockEnabled: true },
      new Date("2026-12-20T01:00:00.000Z"),
    );

    const advance = await syncReadingProgress(
      client,
      "u1",
      {
        bookSlug: "book-matrix",
        lastChapterIndex: 8,
        lastScrollParagraph: 5,
        completedChapterIndices: [1, 2, 3, 4, 5, 6, 7],
        clientRecordedAt: "2026-12-20T02:00:00.000Z",
      },
      new Date("2026-12-20T02:00:00.000Z"),
    );
    expect(advance.ok).toBe(true);

    const staleMatrix = await syncReadingProgress(
      client,
      "u1",
      {
        bookSlug: "book-matrix",
        lastChapterIndex: 4,
        lastScrollParagraph: 0,
        completedChapterIndices: [1, 4],
        replaceCompleted: true,
        clientRecordedAt: "2026-12-20T01:30:00.000Z",
      },
      new Date("2026-12-20T02:05:00.000Z"),
    );
    expect(staleMatrix.ok).toBe(true);
    if (staleMatrix.ok) {
      expect(staleMatrix.lastChapterIndex).toBe(8);
      expect(staleMatrix.completedChapterIndices).toEqual([1, 2, 3, 4, 5, 6, 7]);
    }

    const matrixRes = await loadReadingProgressMatrix(client, "u1", "book-matrix");
    expect(matrixRes).not.toBeNull();
    if (matrixRes) {
      expect(matrixRes.memberProgressRows[0]?.isSelf).toBe(true);
      expect(matrixRes.memberProgressRows[0]?.displayName).toBe("昵称不同一");
    }
  });

  it("keeps salon quotes member-only, shows essay excerpts across chapters and filters retired work chapters", async () => {
    const client = await createTestDb();
    await client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, profile_nickname, created_at)
            VALUES ('u1', 'u1_login', 'hash', 'member', '成员一', ?),
                   ('u2', 'u2_login', 'hash', 'member', '成员二', ?)`,
      args: [NOW, NOW],
    });
    await client.execute({
      sql: `INSERT INTO reading_books (id, slug, title, book_author, status, copyright_basis, total_chapters, uploaded_by_id, created_at)
            VALUES ('b1', 'bk-spoiler', '悬疑共读', '作者', 'active', 'public_domain', 10, 'u1', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO reading_enrollments (id, book_id, user_id, last_chapter_index, last_scroll_paragraph, completed_chapters_json, spoiler_lock_enabled, enrolled_at, updated_at)
            VALUES ('e1', 'b1', 'u1', 10, 0, '[1,2,3,4,5,6,7,8,9,10]', 1, ?, ?),
                   ('e2', 'b1', 'u2', 2, 0, '[1,2]', 1, ?, ?)`,
      args: [NOW, NOW, NOW, NOW],
    });
    await client.execute({
      sql: `INSERT INTO salon_posts (id, user_id, author_id, display_name, channel, prefix_tag, title, body_markdown, body_html, source_ref_json, visibility, replies_count, last_activity_at, created_at, updated_at)
            VALUES ('sp1', 'u1', NULL, '成员一', 'notes', '摘句', '终章揭秘讨论', '秘密真凶关键词XYZ', '<p>秘密真凶关键词XYZ</p>', ?, 'members_only', 0, ?, ?, ?)`,
      args: [
        JSON.stringify({
          targetType: "book_chapter",
          bookId: "b1",
          bookSlug: "bk-spoiler",
          chapterIndex: 9,
          quoteText: "终章摘句",
        }),
        NOW,
        NOW,
        NOW,
      ],
    });
    await rebuildSalonPostSearchDocument(client, "sp1", NOW);

    await client.execute({
      sql: `INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at)
            VALUES ('a-es1', 'pen-es1', '书评笔名', 'u1', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO reading_essays (id, book_id, author_id, title, content_doc_json, content_html, has_spoiler_warning, max_spoiler_chapter_index, visibility, created_at, updated_at)
            VALUES ('es1', 'b1', 'a-es1', '深析终章结构', '{}', '<p>第十章剧透密码QRS</p>', 0, 10, 'public', ?, ?)`,
      args: [NOW, NOW],
    });
    await rebuildEssaySearchDocument(client, "es1", NOW);

    const u2Actor = {
      id: "u2",
      username: "u2_login",
      role: "member" as const,
      status: "active" as const,
    };
    const u1Actor = {
      id: "u1",
      username: "u1_login",
      role: "member" as const,
      status: "active" as const,
    };

    expect((await searchPublicGroups(client, null, "秘密真凶关键词XYZ", 10)).salon).toEqual([]);
    const u2Salon = await searchPublicGroups(client, u2Actor, "秘密真凶关键词XYZ", 10);
    const u1Salon = await searchPublicGroups(client, u1Actor, "秘密真凶关键词XYZ", 10);
    expect(u2Salon.salon).toHaveLength(1);
    expect(u1Salon.salon).toHaveLength(1);

    // A legacy chapter marker never suppresses the excerpt.
    const u2Essay = await searchPublicGroups(client, u2Actor, "第十章剧透密码QRS", 10);
    expect(u2Essay.essays).toHaveLength(1);
    expect(u2Essay.essays[0]?.isSpoilerZone).toBe(false);
    expect(u2Essay.essays[0]?.excerptSegments.length).toBeGreaterThan(0);
    const u1Essay = await searchPublicGroups(client, u1Actor, "第十章剧透密码QRS", 10);
    expect(u1Essay.essays).toHaveLength(1);
    expect(u1Essay.essays[0]?.isSpoilerZone).toBe(false);
    expect(u1Essay.essays[0]?.excerptSegments.length).toBeGreaterThan(0);
    expect(u2Essay.essays).toEqual(u1Essay.essays);

    // P1-04: single-mode work with retired chapter row cannot match stale chapter title in searchDirectoryWorks.
    await client.execute({
      sql: `INSERT INTO works (id, slug, title, structure_mode, visibility, content_html, word_count, version, created_at)
            VALUES ('w-single', 'work-single', '单篇新题', 'single', 'published', '<p>单篇正文</p>', 20, 2, ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO work_chapters (id, work_id, slug, title, sort_order, content_html, content_doc_json, sidenotes_json, word_count, version, visibility, created_at, updated_at)
            VALUES ('wc-old', 'w-single', 'ch-1', '已退役旧章节密语ZZZ', 1, '<p>旧章正文</p>', NULL, '[]', 10, 1, 'published', ?, ?)`,
      args: [NOW, NOW],
    });
    const dirRes = await searchDirectoryWorks(client, {
      query: "已退役旧章节密语ZZZ",
      page: 1,
      sort: "published_desc",
      view: "table",
      includeTracks: [],
      excludeTracks: [],
      includeAuthorSlugs: [],
      excludeAuthorSlugs: [],
      includeTags: [],
      excludeTags: [],
      includeMotifTags: [],
      excludeMotifTags: [],
      editions: [],
      eventCategories: [],
      minWords: null,
      maxWords: null,
    });
    expect(dirRes.totalCount).toBe(0);

    // Batch salon notes gate works identically to per-row checks without N+1.
    const notesU2 = await loadSalonNotesView(client, u2Actor, { limit: 10 });
    const notesU1 = await loadSalonNotesView(client, u1Actor, { limit: 10 });
    expect(notesU2.items).toHaveLength(1);
    expect(notesU1.items).toHaveLength(1);
    await client.execute("UPDATE reading_books SET deleted_at = '2026-12-24' WHERE id = 'b1'");
    expect((await searchPublicGroups(client, u1Actor, "秘密真凶关键词XYZ", 10)).salon).toEqual([]);
    expect((await searchPublicGroups(client, u1Actor, "第十章剧透密码QRS", 10)).essays).toEqual([]);
    // D94: soft-deleted co-reading books remain accessible to enrolled members in authenticated Salon views,
    // while copyright takedown immediately blocks the post for everyone.
    expect((await loadSalonNotesView(client, u1Actor, { limit: 10 })).items).toHaveLength(1);
    await client.execute(
      "UPDATE reading_books SET status = 'taken_down', taken_down_at = '2026-12-24' WHERE id = 'b1'",
    );
    expect((await loadSalonNotesView(client, u1Actor, { limit: 10 })).items).toEqual([]);
  });

  it("performs O(1) adjacent chapter swap, preserves retired empty chapter count, and updates bubble notification URLs", async () => {
    const client = await createTestDb();
    await client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, profile_nickname, created_at)
            VALUES ('u-admin', 'admin_l', 'hash', 'admin', '超管', ?),
                   ('u-reader', 'reader_l', 'hash', 'member', '读者', ?)`,
      args: [NOW, NOW],
    });
    await client.execute({
      sql: `INSERT INTO reading_books (id, slug, title, book_author, status, copyright_basis, total_chapters, uploaded_by_id, created_at)
            VALUES ('b1', 'swap-book', '调序书', '作者', 'active', 'public_domain', 2, 'u-admin', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
            VALUES ('ch1', 'b1', 1, '第一章', '<p>一</p>', 10),
                   ('ch2', 'b1', 2, '第二章', '<p>二</p>', 10),
                   ('ch3-retired', 'b1', 3, '旧第三章', '', 0)`,
      args: [],
    });
    await client.execute({
      sql: `INSERT INTO margin_bubbles (id, target_type, target_id, user_id, author_id, display_name, visibility, paragraph_index, char_offset_start, char_offset_end, quote_exact, quote_prefix, quote_suffix, note_text, created_at, updated_at)
            VALUES ('mb1', 'book_chapter', 'ch1', 'u-reader', NULL, '读者', 'co_reading_shared', 0, 0, 1, '一', '', '', '批注', ?, ?)`,
      args: [NOW, NOW],
    });
    await client.execute({
      sql: `INSERT INTO notifications (id, recipient_user_id, type, actor_display, target_type, target_id, target_url, excerpt, created_at)
            VALUES ('n1', 'u-reader', 'bubble_replied', '超管', 'bubble', 'mb1', '/reading/swap-book/1', '回复', ?)`,
      args: [NOW],
    });

    await client.execute({
      sql: `INSERT INTO salon_posts (id, user_id, author_id, display_name, channel, prefix_tag, title, body_markdown, body_html, source_ref_json, visibility, replies_count, last_activity_at, created_at, updated_at)
            VALUES ('sp-swap', 'u-reader', NULL, '读者', 'notes', '摘句', '首章摘句', '内容', '<p>内容</p>', ?, 'members_only', 0, ?, ?, ?)`,
      args: [
        JSON.stringify({
          targetType: "book_chapter",
          bookId: "b1",
          bookSlug: "swap-book",
          chapterIndex: 1,
          quoteText: "一",
        }),
        NOW,
        NOW,
        NOW,
      ],
    });
    const moved = await mutateAdminReadingChapter(client, "u-admin", "swap-book", {
      action: "move",
      chapterId: "ch1",
      direction: "down",
    });
    expect(moved.ok).toBe(true);
    if (moved.ok) {
      // Retired empty ch3-retired must not inflate total_chapters back to 3 (`P2-04`)
      expect(moved.totalChapters).toBe(2);
    }
    const notif = await client.execute({
      sql: "SELECT target_url FROM notifications WHERE id = 'n1'",
      args: [],
    });
    expect(notif.rows[0]?.["target_url"]).toBe("/reading/swap-book/2");
    const quoteSnap = await client.execute({
      sql: "SELECT source_ref_json FROM salon_posts WHERE id = 'sp-swap'",
      args: [],
    });
    expect(JSON.parse(String(quoteSnap.rows[0]?.["source_ref_json"]))["chapterIndex"]).toBe(2);
  });

  it("isolates review draft keys and pending reading progress queue strictly per opaque account scope", async () => {
    const scopeA = opaqueAccountScope("user-a");
    const scopeB = opaqueAccountScope("user-b");
    expect(scopeA).not.toBe(scopeB);
    expect(scopeA).toMatch(/^[a-f0-9]{16}$/);
    expect(buildReviewDraftKey("ev1", "main", "w1", scopeA)).not.toBe(
      buildReviewDraftKey("ev1", "main", "w1", scopeB),
    );

    const store = new Map<string, string>();
    const storageMock = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    const origWindow = globalThis.window;
    const origFetch = globalThis.fetch;
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            lastChapterIndex: 1,
            lastScrollParagraph: 0,
            completedChapterIndices: [],
            spoilerLockEnabled: true,
          }),
          { status: 200 },
        ),
    );
    try {
      (globalThis as unknown as { window: unknown }).window = { localStorage: storageMock };
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      enqueuePendingProgress({
        bookSlug: "book-iso",
        lastChapterIndex: 8,
        lastScrollParagraph: 11,
        completedChapterIndices: [1, 2, 3],
        clientRecordedAt: NOW,
        accountScope: scopeA,
      });

      // Flushing under account B must NEVER replay account A's queued progress (`P1-06`).
      await flushPendingReadingProgress(scopeB);
      expect(fetchMock).not.toHaveBeenCalled();

      // Flushing under account A replays cleanly and clears queue.
      await flushPendingReadingProgress(scopeA);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      clearPendingReadingProgress();
      expect(store.size).toBe(0);
    } finally {
      (globalThis as unknown as { window: unknown }).window = origWindow;
      globalThis.fetch = origFetch;
    }
  });

  it("blocks invalid book_chapter quote refs in salon, remaps merge_prev quote chapterIndex, and avoids inbox cross-account misattribution", async () => {
    const client = await createTestDb();
    await client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, profile_nickname, created_at)
            VALUES ('u-admin', 'admin_login', 'hash', 'admin', '管理员甲', ?),
                   ('u-reader', 'reader_login', 'hash', 'member', '读者乙', ?),
                   ('u-victim', 'pen_clash', 'hash', 'member', '不应泄露的真实昵称', ?)`,
      args: [NOW, NOW, NOW],
    });
    await client.execute({
      sql: `INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at)
            VALUES ('a-pen', 'pen-clash', 'pen_clash', 'u-reader', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO reading_books (id, slug, title, book_author, status, copyright_basis, total_chapters, uploaded_by_id, created_at)
            VALUES ('b-merge', 'merge-book', '合并测试书', '作者', 'active', 'public_domain', 2, 'u-admin', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
            VALUES ('m-ch1', 'b-merge', 1, '第一章', '<p>甲段</p>', 10),
                   ('m-ch2', 'b-merge', 2, '第二章', '<p>乙段</p>', 10)`,
      args: [],
    });
    await enrollReadingBook(client, "u-reader", {
      bookSlug: "merge-book",
      authorSlug: null,
      spoilerLockEnabled: true,
    });
    await syncReadingProgress(client, "u-reader", {
      bookSlug: "merge-book",
      lastChapterIndex: 2,
      lastScrollParagraph: 0,
      completedChapterIndices: [1, 2],
      clientRecordedAt: NOW,
    });

    // 1. Invalid book_chapter quote (chapterIndex: 0) must be blocked in loadSalonNotesView (`P1-3`)
    await client.execute({
      sql: `INSERT INTO salon_posts (id, channel, user_id, author_id, display_name, prefix_tag, title, body_markdown, body_html, visibility, source_ref_json, created_at, last_activity_at)
            VALUES ('sp-invalid', 'notes', 'u-reader', NULL, 'reader_login', '摘句', NULL, '失效摘句', '<p>失效摘句</p>', 'members_only', ?, ?, ?),
                   ('sp-ch2', 'notes', 'u-reader', NULL, 'reader_login', '摘句', NULL, '二章摘句', '<p>二章摘句</p>', 'members_only', ?, ?, ?)`,
      args: [
        JSON.stringify({
          targetType: "book_chapter",
          bookId: "b-merge",
          bookSlug: "merge-book",
          chapterIndex: 0,
          quoteText: "失效引文",
        }),
        NOW,
        NOW,
        JSON.stringify({
          targetType: "book_chapter",
          bookId: "b-merge",
          bookSlug: "merge-book",
          chapterIndex: 2,
          quoteText: "乙段",
        }),
        NOW,
        NOW,
      ],
    });
    const notesBefore = await loadSalonNotesView(
      client,
      { id: "u-reader", username: "reader_login", role: "member", status: "active" },
      {},
    );
    expect(notesBefore.items.map((i) => i.postRef)).toContain("sp-ch2");
    expect(notesBefore.items.map((i) => i.postRef)).not.toContain("sp-invalid");

    // 2. merge_prev remaps chapter 2 salon quote to chapter 1 (not 0) (`P1-3`)
    const merged = await mutateAdminReadingChapter(client, "u-admin", "merge-book", {
      action: "merge_prev",
      chapterId: "m-ch2",
    });
    expect(merged.ok).toBe(true);
    const quoteAfter = await client.execute({
      sql: "SELECT source_ref_json FROM salon_posts WHERE id = 'sp-ch2'",
      args: [],
    });
    expect(JSON.parse(String(quoteAfter.rows[0]?.["source_ref_json"]))["chapterIndex"]).toBe(1);

    // 3. Salon search uses profile_nickname for legacy book quote (not raw username), while keeping blind stage alias (`P1-4`)
    await rebuildSalonPostSearchDocument(client, "sp-ch2", NOW);
    const readerActor = {
      id: "u-reader",
      username: "reader_login",
      role: "member" as const,
      status: "active" as const,
    };
    const salonHits = await searchPublicGroups(client, readerActor, "二章摘句", 10);
    const ch2Hit = salonHits.salon.find((hit) => hit.href.includes("sp-ch2"));
    expect(ch2Hit?.subtitleMeta).toBe("读者乙");

    await client.execute({
      sql: `INSERT INTO works (id, slug, title, structure_mode, visibility, content_html, word_count, version, created_at)
            VALUES ('w-blind', 'blind-work-q', '盲审作品', 'single', 'published', '<p>密文</p>', 10, 1, ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO work_authors (id, work_id, author_id, sort_order, is_revealed, stage_alias_code)
            VALUES ('wa-blind', 'w-blind', 'a-pen', 1, 0, '夜航代号')`,
      args: [],
    });
    await client.execute({
      sql: `INSERT INTO salon_posts (id, channel, user_id, author_id, display_name, prefix_tag, title, body_markdown, body_html, visibility, source_work_id, source_ref_json, created_at, last_activity_at)
            VALUES ('sp-blind', 'notes', 'u-reader', NULL, '夜航代号', '摘句', NULL, '盲审摘句正文', '<p>盲审摘句正文</p>', 'members_only', 'w-blind', ?, ?, ?)`,
      args: [
        JSON.stringify({
          targetType: "work",
          workId: "w-blind",
          slug: "blind-work-q",
          quoteText: "密文",
        }),
        NOW,
        NOW,
      ],
    });
    await rebuildSalonPostSearchDocument(client, "sp-blind", NOW);
    const blindHits = await searchPublicGroups(client, readerActor, "盲审摘句正文", 10);
    const blindHit = blindHits.salon.find((hit) => hit.href.includes("sp-blind"));
    expect(blindHit?.subtitleMeta).toBe("读者乙");

    // 4. Inbox notifications sanitize legacy username to generic '成员' even when colliding with another user's pen name,
    //    while preserving a verified explicit-pen-name comment whose author_id backs that exact target (`P1-2`)
    await client.execute({
      sql: `INSERT INTO comments (id, work_id, user_id, author_id, display_name, is_work_author_anon, content_html, created_at)
            VALUES ('c-verified-pen', 'w-blind', 'u-reader', 'a-pen', 'pen_clash', 0, '<p>正式笔名评论</p>', ?)`,
      args: [NOW],
    });
    await client.execute({
      sql: `INSERT INTO notifications (id, recipient_user_id, type, actor_display, target_type, target_id, target_url, excerpt, created_at)
            VALUES ('n-legacy-user', 'u-reader', 'comment', 'admin_login', 'event', 'ev-x', '/events', '历史登录名通知', ?),
                   ('n-unverified-clash', 'u-reader', 'salon_replied', 'pen_clash', 'salon_post', 'sp-ch2', '/salon/notes', '未验证撞名登录名通知', ?),
                   ('n-verified-pen', 'u-reader', 'comment', 'pen_clash', 'comment', 'c-verified-pen', '/works/blind-work-q', '已验证笔名评论通知', ?)`,
      args: [NOW, NOW, NOW],
    });
    const inbox = await loadInboxPage(client, "u-reader", { filter: "all" });
    expect(inbox.ok).toBe(true);
    if (inbox.ok) {
      const legacyItem = inbox.items.find((i) => i.notificationRef === "n-legacy-user");
      const unverifiedClash = inbox.items.find((i) => i.notificationRef === "n-unverified-clash");
      const verifiedPen = inbox.items.find((i) => i.notificationRef === "n-verified-pen");
      expect(legacyItem?.actorDisplay).toBe("成员");
      expect(unverifiedClash?.actorDisplay).toBe("成员");
      expect(verifiedPen?.actorDisplay).toBe("pen_clash");
    }
  });

  it("refuses to restore a disaster bundle into a non-empty target database", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "ps-restore-guard-"));
    try {
      const sourcePath = join(workDir, "source.db");
      const targetPath = join(workDir, "target.db");
      const bundleDir = join(workDir, "bundle");
      const mediaDir = join(workDir, "media");
      const restoreMediaDir = join(workDir, "restore-media");

      const sourceClient = createLibsqlClient({ url: "file:" + sourcePath.replaceAll("\\", "/") });
      await migrate(sourceClient);
      await sourceClient.execute({
        sql: `INSERT INTO users (id, username, password_hash, role, profile_nickname, created_at)
              VALUES ('u-src', 'src_user', 'hash', 'member', '源用户', ?)`,
        args: [NOW],
      });
      await writeDisasterBundle({
        client: sourceClient,
        bundleDir,
        mediaDir,
        now: new Date(NOW),
      });
      sourceClient.close();

      const targetClient = createLibsqlClient({ url: "file:" + targetPath.replaceAll("\\", "/") });
      await migrate(targetClient);
      await targetClient.execute({
        sql: `INSERT INTO users (id, username, password_hash, role, profile_nickname, created_at)
              VALUES ('u-live', 'live_user', 'hash', 'member', '线上已有用户', ?)`,
        args: [NOW],
      });
      targetClient.close();

      await mkdir(restoreMediaDir, { recursive: true });
      const sentinelPath = join(restoreMediaDir, "existing-live-media.txt");
      await writeFile(sentinelPath, "keep-me", "utf8");

      const report = await restoreDisasterBundle({
        bundleDir,
        databaseUrl: "file:" + targetPath.replaceAll("\\", "/"),
        mediaDir: restoreMediaDir,
        cleanMediaDir: true,
      });
      expect(report.ok).toBe(false);
      expect(report.errors[0]).toContain("non-empty target database");

      // Confirm neither target DB nor target media dir was wiped (`P1-3`).
      expect(await readFile(sentinelPath, "utf8")).toBe("keep-me");
      const verifyClient = createLibsqlClient({ url: "file:" + targetPath.replaceAll("\\", "/") });
      const rows = await verifyClient.execute("SELECT id FROM users");
      verifyClient.close();
      expect(rows.rows.map((r) => String(r["id"]))).toEqual(["u-live"]);
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
