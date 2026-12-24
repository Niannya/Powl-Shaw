/**
 * P5.3/P5.4 — reading essays, private drawer, inbox and isolated notification RSS.
 *
 * Domain cases use the real migrated in-memory database; route cases share the
 * same handle through the mocked getDatabase() seam, matching the P2 setup.
 */
import { createHash, randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { countNetWords } from "@powlshaw/contracts";
import type { UpsertReadingEssayInput } from "@powlshaw/contracts";

import type { DatabaseHandle } from "../packages/db/src/client";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { randomUrlSafeToken } from "../apps/web/src/server/auth/tokens";
import { getDatabase } from "../apps/web/src/server/db";
import { listPublicReadingEssays, upsertReadingEssay } from "../apps/web/src/server/reading/essays";
import { loadPrivateDrawer } from "../apps/web/src/server/reading/drawer";
import {
  loadInboxPage,
  loadInboxSummary,
  markInboxRead,
  setInboxRssToken,
} from "../apps/web/src/server/notifications/inbox";
import { renderInboxRss } from "../apps/web/src/server/notifications/rss";
import { POST as essayRoute } from "../apps/web/src/app/api/reading/[slug]/essays/route";
import { GET as drawerRoute } from "../apps/web/src/app/api/private/drawer/route";
import { GET as inboxRoute } from "../apps/web/src/app/api/private/inbox/route";
import { POST as readRoute } from "../apps/web/src/app/api/private/inbox/read/route";
import { POST as tokenRoute } from "../apps/web/src/app/api/private/inbox/rss-token/route";
import { GET as rssRoute } from "../apps/web/src/app/api/inbox/rss/[token]/route";
import {
  countRows,
  createP2Database,
  isoAt,
  jsonRequest,
  P2_NOW,
  seedAuthor,
  seedAskboxItem,
  seedEvent,
  seedReadingBook,
  seedReview,
  seedSession,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const BASE = "http://localhost";
const BOOK_SLUG = "reading-book";
const AUTHOR_SLUG = "author-one";
const OTHER_AUTHOR_SLUG = "author-two";
const WITHDRAWN = "[批注已撤回]";
let handle: DatabaseHandle;
let actorId: string;
let otherUserId: string;
let authorId: string;
let otherAuthorId: string;
let bookId: string;
let sessionToken: string;

beforeEach(async () => {
  handle = await createP2Database();
  vi.mocked(getDatabase).mockResolvedValue(handle);
  actorId = await seedUser(handle.client, { username: "inbox-actor" });
  otherUserId = await seedUser(handle.client, { username: "inbox-other" });
  authorId = await seedAuthor(handle.client, {
    slug: AUTHOR_SLUG,
    displayName: "笔名一",
    claimedByUserId: actorId,
  });
  otherAuthorId = await seedAuthor(handle.client, {
    slug: OTHER_AUTHOR_SLUG,
    displayName: "笔名二",
    claimedByUserId: otherUserId,
  });
  bookId = await seedReadingBook(handle.client, {
    slug: BOOK_SLUG,
    uploadedById: actorId,
  });
  await handle.client.execute({
    sql: "UPDATE reading_books SET total_chapters = 12, access_mode = 'enrolled_only' WHERE id = ?",
    args: [bookId],
  });
  sessionToken = randomUrlSafeToken(32);
  await seedSession(handle.client, { userId: actorId, tokenHash: hashSessionToken(sessionToken) });
});

afterEach(async () => {
  await handle.client.close();
  vi.clearAllMocks();
});

function essayInput(overrides: Partial<UpsertReadingEssayInput> = {}): UpsertReadingEssayInput {
  return {
    bookSlug: BOOK_SLUG,
    authorSlug: AUTHOR_SLUG,
    title: "读书札记",
    contentDocJson: JSON.stringify({ type: "doc", content: [] }),
    contentHtml: "<p>我的读后感。</p>",
    quotedOriginalWordsCount: 0,
    hasSpoilerWarning: false,
    maxSpoilerChapterIndex: null,
    visibility: "public",
    ...overrides,
  };
}

function quotedHtml(words: number): string {
  return `<blockquote>${"字".repeat(words)}</blockquote>`;
}

async function seedChapter(index: number): Promise<string> {
  const existing = await handle.client.execute({
    sql: "SELECT id FROM reading_chapters WHERE book_id = ? AND chapter_index = ? LIMIT 1",
    args: [bookId, index],
  });
  if (typeof existing.rows[0]?.["id"] === "string") return existing.rows[0]["id"];
  const id = randomUUID();
  await handle.client.execute({
    sql: `INSERT INTO reading_chapters (id, book_id, chapter_index, title, sanitized_html, word_count)
          VALUES (?, ?, ?, ?, '<p>章节</p>', 2)`,
    args: [id, bookId, index, `第${index}章`],
  });
  return id;
}

async function seedBubble(
  userId: string,
  overrides: {
    targetType?: "work" | "work_chapter" | "book_chapter";
    targetId?: string;
    visibility?: "co_reading_shared" | "private_self";
    noteText?: string;
    createdAt?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  await handle.client.execute({
    sql: `INSERT INTO margin_bubbles
            (id, target_type, target_id, user_id, display_name, quote_exact, paragraph_index,
             char_offset_start, char_offset_end, note_text, visibility, replies_count, created_at, updated_at)
          VALUES (?, ?, ?, ?, '读者', '引文', 0, 0, 2, ?, ?, 0, ?, ?)`,
    args: [
      id,
      overrides.targetType ?? "book_chapter",
      overrides.targetId ?? (await seedChapter(1)),
      userId,
      overrides.noteText ?? "私下批注",
      overrides.visibility ?? "private_self",
      overrides.createdAt ?? P2_NOW,
      overrides.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

async function seedNotification(
  recipientUserId: string,
  overrides: {
    recipientAuthorId?: string | null;
    targetType?:
      "work" | "review" | "askbox" | "bubble" | "comment" | "claim" | "salon_post" | "event";
    targetId?: string;
    targetUrl?: string;
    excerpt?: string;
    readAt?: string | null;
    createdAt?: string;
    actorDisplay?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  await handle.client.execute({
    sql: `INSERT INTO notifications
            (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
             target_id, target_url, excerpt, created_at, read_at)
          VALUES (?, ?, ?, 'bubble_replied', ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      recipientUserId,
      overrides.recipientAuthorId ?? null,
      overrides.actorDisplay ?? "另一位读者",
      overrides.targetType ?? "work",
      overrides.targetId ?? "target",
      overrides.targetUrl ?? "/works/public-work",
      overrides.excerpt ?? "通知摘要",
      overrides.createdAt ?? P2_NOW,
      overrides.readAt ?? null,
    ],
  });
  return id;
}

async function publicWork(visibility: "published" | "members_only" = "published") {
  const id = await seedWork(handle.client, { slug: `work-${randomUUID()}`, visibility });
  await seedWorkAuthor(handle.client, { workId: id, authorId, isRevealed: 1 });
  return id;
}

function sessionRequest(url: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("cookie", `ps_session=${sessionToken}`);
  return new Request(url, { ...init, headers });
}

function essayContext() {
  return { params: Promise.resolve({ slug: BOOK_SLUG }) };
}

describe("P5.3 reading essay writes", () => {
  it("accepts exactly 1000 computed quote words for a public essay", async () => {
    const html = quotedHtml(1000);
    expect(countNetWords(html)).toBe(1000);
    const result = await upsertReadingEssay(
      handle.client,
      actorId,
      essayInput({ contentHtml: html }),
    );
    expect(result).toMatchObject({ ok: true, created: true });
    expect(await countRows(handle.client, "reading_essays")).toBe(1);
    // 01 §5.5 — the upsert converges the essay document (scope follows visibility).
    const doc = await handle.client.execute(
      "SELECT doc_type, visibility_scope, is_spoiler_zone FROM search_documents WHERE doc_type = 'essay'",
    );
    expect(doc.rows).toHaveLength(1);
    expect(doc.rows[0]).toMatchObject({ visibility_scope: "public", is_spoiler_zone: 0 });
  });

  it("rejects 1001 computed quote words for a public essay", async () => {
    const result = await upsertReadingEssay(
      handle.client,
      actorId,
      essayInput({ contentHtml: quotedHtml(1001) }),
    );
    expect(result).toEqual({ ok: false, code: "quote_limit_exceeded", status: 400 });
    expect(await countRows(handle.client, "reading_essays")).toBe(0);
  });

  it("accepts 1001 quote words for a members-only essay", async () => {
    const result = await upsertReadingEssay(
      handle.client,
      actorId,
      essayInput({ contentHtml: quotedHtml(1001), visibility: "members_only" }),
    );
    expect(result).toMatchObject({ ok: true, created: true });
  });

  it("does not trust a lying zero count when blockquotes exceed the limit", async () => {
    const result = await upsertReadingEssay(
      handle.client,
      actorId,
      essayInput({ contentHtml: quotedHtml(1001), quotedOriginalWordsCount: 0 }),
    );
    expect(result).toEqual({ ok: false, code: "quote_limit_exceeded", status: 400 });
  });

  it("keeps the larger declared count even when HTML contains fewer words", async () => {
    const result = await upsertReadingEssay(
      handle.client,
      actorId,
      essayInput({ contentHtml: "<blockquote>字</blockquote>", quotedOriginalWordsCount: 1001 }),
    );
    expect(result).toEqual({ ok: false, code: "quote_limit_exceeded", status: 400 });
  });

  it("upserts the existing (book, author) row instead of creating a version row", async () => {
    const first = await upsertReadingEssay(handle.client, actorId, essayInput());
    expect(first.ok).toBe(true);
    const second = await upsertReadingEssay(
      handle.client,
      actorId,
      essayInput({
        title: "修订标题",
        contentHtml: "<p>修订正文</p>",
        hasSpoilerWarning: true,
        maxSpoilerChapterIndex: 12,
        visibility: "members_only",
      }),
      new Date(isoAt(60000)),
    );
    expect(second).toMatchObject({ ok: true, created: false });
    expect(await countRows(handle.client, "reading_essays")).toBe(1);
    const converged = await handle.client.execute(
      "SELECT visibility_scope, is_spoiler_zone FROM search_documents WHERE doc_type = 'essay'",
    );
    expect(converged.rows).toHaveLength(1);
    expect(converged.rows[0]).toMatchObject({
      visibility_scope: "members_only",
      is_spoiler_zone: 1,
    });
    const result = await handle.client.execute("SELECT * FROM reading_essays");
    expect(result.rows[0]).toMatchObject({
      title: "修订标题",
      content_html: "<p>修订正文</p>",
      has_spoiler_warning: 1,
      max_spoiler_chapter_index: 12,
      visibility: "members_only",
      updated_at: isoAt(60000),
    });
    expect(second.ok && second.essayRef).toBe(first.ok && first.essayRef);
  });

  it("rejects an essay for a taken-down book", async () => {
    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down', taken_down_at = ? WHERE id = ?",
      args: [P2_NOW, bookId],
    });
    const result = await upsertReadingEssay(handle.client, actorId, essayInput());
    expect(result).toEqual({ ok: false, code: "book_unavailable", status: 404 });
  });

  it("rejects a missing book and an author not claimed by the actor", async () => {
    expect(
      await upsertReadingEssay(handle.client, actorId, essayInput({ bookSlug: "missing-book" })),
    ).toEqual({ ok: false, code: "book_unavailable", status: 404 });
    expect(
      await upsertReadingEssay(
        handle.client,
        actorId,
        essayInput({ authorSlug: OTHER_AUTHOR_SLUG }),
      ),
    ).toEqual({ ok: false, code: "author_invalid", status: 403 });
  });

  it("rejects a spoiler chapter beyond the book chapter count", async () => {
    const result = await upsertReadingEssay(
      handle.client,
      actorId,
      essayInput({ maxSpoilerChapterIndex: 13 }),
    );
    expect(result).toEqual({ ok: false, code: "invalid_chapter", status: 400 });
  });

  it("shows public essays with warnings and excludes members-only or taken-down essays", async () => {
    await handle.client.execute({
      sql: `INSERT INTO reading_essays
              (id, book_id, author_id, title, content_html, content_doc_json, has_spoiler_warning,
               max_spoiler_chapter_index, likes_count, visibility, created_at, updated_at)
            VALUES (?, ?, ?, '公开无剧透', '<p>安全正文</p>', '{}', 0, NULL, 3, 'public', ?, ?)`,
      args: [randomUUID(), bookId, authorId, P2_NOW, P2_NOW],
    });
    await handle.client.execute({
      sql: `INSERT INTO reading_essays
              (id, book_id, author_id, title, content_html, content_doc_json, has_spoiler_warning,
               max_spoiler_chapter_index, likes_count, visibility, created_at, updated_at)
            VALUES (?, ?, ?, '公开剧透', '<p>剧透正文</p>', '{}', 1, 4, 0, 'public', ?, ?)`,
      args: [randomUUID(), bookId, otherAuthorId, P2_NOW, P2_NOW],
    });
    await handle.client.execute({
      sql: `INSERT INTO reading_essays
              (id, book_id, author_id, title, content_html, content_doc_json, has_spoiler_warning,
               max_spoiler_chapter_index, likes_count, visibility, created_at, updated_at)
            VALUES (?, ?, ?, '成员草稿', '<p>私密正文</p>', '{}', 0, NULL, 0, 'members_only', ?, ?)`,
      args: [randomUUID(), bookId, authorId, P2_NOW, P2_NOW],
    });
    const essays = await listPublicReadingEssays(handle.client, BOOK_SLUG);
    expect(essays).toHaveLength(2);
    expect(essays.find((essay) => essay.title === "公开无剧透")).toMatchObject({
      contentHtml: "<p>安全正文</p>",
      likesCount: 3,
    });
    expect(essays.find((essay) => essay.title === "公开剧透")).toMatchObject({
      contentHtml: "<p>剧透正文</p>",
      hasSpoilerWarning: true,
      maxSpoilerChapterIndex: 4,
    });
    expect(JSON.stringify(essays)).not.toContain("私密正文");
    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down' WHERE id = ?",
      args: [bookId],
    });
    expect(await listPublicReadingEssays(handle.client, BOOK_SLUG)).toEqual([]);
  });
});

describe("P5.3 reading essay write rate limit", () => {
  async function saturateEssayLimit(now: Date): Promise<void> {
    const expires = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
    await handle.client.execute({
      sql: `INSERT INTO action_rate_limits
              (scope_key, action_type, hit_count, window_started_at, expires_at, updated_at)
            VALUES (?, 'reading_essay', 30, ?, ?, ?)`,
      args: [`reading_essay:${actorId}`, now.toISOString(), expires, now.toISOString()],
    });
  }

  it("rejects the write once the per-account window is exhausted", async () => {
    const now = new Date();
    await saturateEssayLimit(now);
    const result = await upsertReadingEssay(handle.client, actorId, essayInput(), now);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("rate_limited");
    expect(result.status).toBe(429);
    expect(result.retryAfterSeconds).toBeGreaterThan(0);
    expect(await countRows(handle.client, "reading_essays")).toBe(0);
  });

  it("surfaces the rate limit as a 429 with Retry-After from the route", async () => {
    await saturateEssayLimit(new Date());
    const response = await essayRoute(
      sessionRequest(`${BASE}/api/reading/${BOOK_SLUG}/essays`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(essayInput()),
      }),
      essayContext(),
    );
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toMatchObject({ error: "rate_limited" });
    expect(await countRows(handle.client, "reading_essays")).toBe(0);
  });
});

describe("P5.4 private drawer", () => {
  it("returns only the actor's private bubbles and never serializes user_id", async () => {
    const own = await seedBubble(actorId);
    await seedBubble(otherUserId);
    const drawer = await loadPrivateDrawer(handle.client, actorId);
    expect(drawer.myBubbles).toHaveLength(1);
    expect(drawer.myBubbles[0]).toMatchObject({
      bubbleRef: own,
      targetType: "book_chapter",
      noteText: "私下批注",
      isWithdrawnPlaceholder: false,
      bookSlug: BOOK_SLUG,
      chapterIndex: 1,
    });
    expect(JSON.stringify(drawer)).not.toContain("user_id");
    expect(JSON.stringify(drawer)).not.toContain(actorId);
  });

  it("returns claimed authors' members-only drafts but not public or other users' drafts", async () => {
    await upsertReadingEssay(handle.client, actorId, essayInput({ title: "公开札记" }));
    await upsertReadingEssay(
      handle.client,
      actorId,
      essayInput({ title: "未发布札记", visibility: "members_only" }),
    );
    await handle.client.execute({
      sql: `INSERT INTO reading_essays
              (id, book_id, author_id, title, content_html, content_doc_json, has_spoiler_warning,
               max_spoiler_chapter_index, likes_count, visibility, created_at, updated_at)
            VALUES (?, ?, ?, '他人草稿', '<p>他人私密</p>', '{}', 0, NULL, 0, 'members_only', ?, ?)`,
      args: [randomUUID(), bookId, otherAuthorId, P2_NOW, P2_NOW],
    });
    const drawer = await loadPrivateDrawer(handle.client, actorId);
    expect(drawer.drafts).toHaveLength(1);
    expect(drawer.drafts[0]).toMatchObject({
      bookSlug: BOOK_SLUG,
      title: "未发布札记",
      contentHtml: "<p>我的读后感。</p>",
    });
    expect(JSON.stringify(drawer)).not.toContain("他人私密");
    expect(JSON.stringify(drawer)).not.toContain("user_id");
  });

  it("counts only unmuted pending askbox questions addressed to the actor's authors", async () => {
    await seedAskboxItem(handle.client, {
      targetAuthorId: authorId,
      senderUserId: otherUserId,
      status: "pending_private",
    });
    await seedAskboxItem(handle.client, {
      targetAuthorId: authorId,
      senderUserId: otherUserId,
      status: "answered_held",
    });
    await seedAskboxItem(handle.client, {
      targetAuthorId: otherAuthorId,
      senderUserId: otherUserId,
      status: "pending_private",
    });
    await handle.client.execute({
      sql: "INSERT INTO askbox_mutes (author_id, muted_user_id, created_at) VALUES (?, ?, ?)",
      args: [authorId, otherUserId, P2_NOW],
    });
    expect((await loadPrivateDrawer(handle.client, actorId)).pendingAskboxCount).toBe(0);
  });

  it("marks withdrawn bubbles as placeholders without exposing their old note", async () => {
    await seedBubble(actorId, { noteText: WITHDRAWN });
    const drawer = await loadPrivateDrawer(handle.client, actorId);
    expect(drawer.myBubbles[0]).toMatchObject({
      noteText: WITHDRAWN,
      isWithdrawnPlaceholder: true,
    });
  });
});

describe("P5.4 private inbox", () => {
  it("counts only the actor's unread notifications", async () => {
    await seedNotification(actorId);
    await seedNotification(actorId, { readAt: P2_NOW });
    await seedNotification(otherUserId);
    expect(await loadInboxSummary(handle.client, actorId)).toEqual({ unreadCount: 1 });
  });

  it("combines the unread filter with an owned author filter and truncates excerpts", async () => {
    const match = await seedNotification(actorId, {
      recipientAuthorId: authorId,
      excerpt: "甲".repeat(70),
    });
    await seedNotification(actorId, { recipientAuthorId: authorId, readAt: P2_NOW });
    await seedNotification(actorId, { recipientAuthorId: otherAuthorId });
    const page = await loadInboxPage(handle.client, actorId, {
      filter: "unread",
      authorSlug: AUTHOR_SLUG,
    });
    expect(page.ok).toBe(true);
    if (!page.ok) throw new Error("expected inbox page");
    expect(page.filter).toBe("unread");
    expect(page.selectedAuthorSlug).toBe(AUTHOR_SLUG);
    expect(page.ownAuthors).toEqual([{ slug: AUTHOR_SLUG, displayName: "笔名一" }]);
    expect(page.unreadCount).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      notificationRef: match,
      excerpt50: "甲".repeat(50),
      recipientAuthor: { slug: AUTHOR_SLUG, displayName: "笔名一" },
      isRead: false,
    });
    expect(JSON.stringify(page)).not.toContain("user_id");
    expect(JSON.stringify(page)).not.toContain(actorId);
  });

  it("rejects an author filter the actor does not own", async () => {
    expect(
      await loadInboxPage(handle.client, actorId, {
        filter: "all",
        authorSlug: OTHER_AUTHOR_SLUG,
      }),
    ).toEqual({ ok: false, code: "author_invalid", status: 403 });
  });

  it("marks all or selected unread rows read without touching another user's rows", async () => {
    const first = await seedNotification(actorId);
    const second = await seedNotification(actorId);
    const foreign = await seedNotification(otherUserId);
    await markInboxRead(handle.client, actorId, [first, foreign]);
    expect(await loadInboxSummary(handle.client, actorId)).toEqual({ unreadCount: 1 });
    await markInboxRead(handle.client, actorId);
    expect(await loadInboxSummary(handle.client, actorId)).toEqual({ unreadCount: 0 });
    const row = await handle.client.execute({
      sql: "SELECT read_at FROM notifications WHERE id = ?",
      args: [second],
    });
    expect(row.rows[0]?.["read_at"]).not.toBeNull();
    const foreignRow = await handle.client.execute({
      sql: "SELECT read_at FROM notifications WHERE id = ?",
      args: [foreign],
    });
    expect(foreignRow.rows[0]?.["read_at"]).toBeNull();
  });

  it("stores only the SHA-256 hash of a new account or author RSS token", async () => {
    const account = await setInboxRssToken(handle.client, actorId, null);
    expect(account.ok).toBe(true);
    if (!account.ok) return;
    expect(account.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const user = await handle.client.execute({
      sql: "SELECT inbox_rss_token_hash FROM users WHERE id = ?",
      args: [actorId],
    });
    expect(user.rows[0]?.["inbox_rss_token_hash"]).toBe(
      createHash("sha256").update(account.token).digest("hex"),
    );
    const author = await setInboxRssToken(handle.client, actorId, AUTHOR_SLUG);
    expect(author.ok).toBe(true);
    if (!author.ok) return;
    const stored = await handle.client.execute({
      sql: "SELECT inbox_rss_token_hash FROM authors WHERE id = ?",
      args: [authorId],
    });
    expect(stored.rows[0]?.["inbox_rss_token_hash"]).toBe(
      createHash("sha256").update(author.token).digest("hex"),
    );
    expect(await setInboxRssToken(handle.client, actorId, OTHER_AUTHOR_SLUG)).toEqual({
      ok: false,
      code: "author_invalid",
      status: 403,
    });
  });

  it("reports whether an account RSS token exists", async () => {
    const before = await loadInboxPage(handle.client, actorId, { filter: "all" });
    if (!before.ok) throw new Error("expected inbox page");
    expect(before.hasAccountRssToken).toBe(false);
    await setInboxRssToken(handle.client, actorId, null);
    const after = await loadInboxPage(handle.client, actorId, { filter: "all" });
    if (!after.ok) throw new Error("expected inbox page");
    expect(after.hasAccountRssToken).toBe(true);
  });
});

describe("P5.4 public notification RSS", () => {
  it("returns null for an unknown token", async () => {
    expect(await renderInboxRss(handle.client, "unknown-token")).toBeNull();
  });

  it("returns account notifications but isolates author tokens to one author", async () => {
    const workId = await publicWork();
    await seedNotification(actorId, {
      recipientAuthorId: authorId,
      targetId: workId,
      excerpt: "笔名一通知",
    });
    await seedNotification(actorId, {
      recipientAuthorId: otherAuthorId,
      targetId: workId,
      excerpt: "笔名二通知",
    });
    const account = await setInboxRssToken(handle.client, actorId, null);
    const author = await setInboxRssToken(handle.client, actorId, AUTHOR_SLUG);
    expect(account.ok && author.ok).toBe(true);
    if (!account.ok || !author.ok) return;
    const accountXml = await renderInboxRss(handle.client, account.token);
    expect(accountXml).toContain("笔名一通知");
    expect(accountXml).toContain("笔名二通知");
    const authorXml = await renderInboxRss(handle.client, author.token);
    expect(authorXml).toContain("笔名一通知");
    expect(authorXml).not.toContain("笔名二通知");
    expect(authorXml).not.toContain("user_id");
  });

  it("XML-escapes every interpolated title and description", async () => {
    const workId = await publicWork();
    await seedNotification(actorId, {
      targetId: workId,
      targetUrl: '/works/public-work?x=<script>&y="quoted"',
      excerpt: "<script>alert('x')</script> & more",
      actorDisplay: "A <B> & C",
    });
    const token = await setInboxRssToken(handle.client, actorId, null);
    expect(token.ok).toBe(true);
    if (!token.ok) return;
    const xml = await renderInboxRss(handle.client, token.token);
    if (xml === null) throw new Error("expected rss xml");
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain("<title>A &lt;B&gt; &amp; C</title>");
    expect(xml).toContain("&lt;script&gt;alert(&apos;x&apos;)&lt;/script&gt; &amp; more");
    expect(xml).toContain("x=&lt;script&gt;&amp;y=&quot;quoted&quot;");
    expect(xml).not.toContain("<script>");
  });

  it("drops review notifications whose work is members-only or missing", async () => {
    const eventId = await seedEvent(handle.client);
    const trackId = await seedTrack(handle.client, { eventId });
    const privateWork = await seedWork(handle.client, { visibility: "members_only" });
    const submissionId = await seedSubmission(handle.client, {
      eventId,
      trackId,
      workId: privateWork,
    });
    const reviewId = await seedReview(handle.client, { eventId, trackId, submissionId });
    await seedNotification(actorId, { targetType: "review", targetId: reviewId });
    await seedNotification(actorId, { targetType: "review", targetId: "missing-review" });
    const token = await setInboxRssToken(handle.client, actorId, null);
    expect(token.ok).toBe(true);
    if (!token.ok) return;
    const xml = await renderInboxRss(handle.client, token.token);
    expect(xml).not.toContain("<item>");
  });

  it("drops bubbles on taken-down books and withdrawn bubbles", async () => {
    const chapterId = await seedChapter(2);
    const bubbleId = await seedBubble(actorId, {
      targetType: "book_chapter",
      targetId: chapterId,
      visibility: "co_reading_shared",
    });
    await seedNotification(actorId, {
      targetType: "bubble",
      targetId: bubbleId,
      excerpt: "普通气泡",
    });
    const withdrawnId = await seedBubble(actorId, {
      visibility: "co_reading_shared",
      noteText: WITHDRAWN,
    });
    await seedNotification(actorId, {
      targetType: "bubble",
      targetId: withdrawnId,
      excerpt: "撤回气泡",
    });
    const token = await setInboxRssToken(handle.client, actorId, null);
    expect(token.ok).toBe(true);
    if (!token.ok) return;
    expect(await renderInboxRss(handle.client, token.token)).toContain("普通气泡");
    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down' WHERE id = ?",
      args: [bookId],
    });
    const xml = await renderInboxRss(handle.client, token.token);
    expect(xml).not.toContain("普通气泡");
    expect(xml).not.toContain("撤回气泡");
  });

  it("drops held, hidden and reported askbox notifications", async () => {
    for (const status of ["pending_private", "answered_held", "archived_hidden", "reported"]) {
      const id = await seedAskboxItem(handle.client, {
        targetAuthorId: authorId,
        senderUserId: otherUserId,
        status,
      });
      await seedNotification(actorId, { targetType: "askbox", targetId: id, excerpt: status });
    }
    const token = await setInboxRssToken(handle.client, actorId, null);
    expect(token.ok).toBe(true);
    if (!token.ok) return;
    const xml = await renderInboxRss(handle.client, token.token);
    expect(xml).not.toContain("pending_private");
    expect(xml).not.toContain("answered_held");
    expect(xml).not.toContain("archived_hidden");
    expect(xml).not.toContain("reported");
  });

  it("drops work notifications for members-only works", async () => {
    const workId = await publicWork("members_only");
    await seedNotification(actorId, { targetType: "work", targetId: workId });
    const token = await setInboxRssToken(handle.client, actorId, null);
    expect(token.ok).toBe(true);
    if (!token.ok) return;
    expect(await renderInboxRss(handle.client, token.token)).not.toContain("<item>");
  });
});

describe("P5.3/P5.4 route contracts", () => {
  it("requires authentication for essay, drawer, inbox and token writes", async () => {
    const requests = [
      essayRoute(
        jsonRequest(`${BASE}/api/reading/${BOOK_SLUG}/essays`, essayInput()),
        essayContext(),
      ),
      drawerRoute(new Request(`${BASE}/api/private/drawer`)),
      inboxRoute(new Request(`${BASE}/api/private/inbox`)),
      readRoute(jsonRequest(`${BASE}/api/private/inbox/read`, {})),
      tokenRoute(new Request(`${BASE}/api/private/inbox/rss-token`, { method: "POST" })),
    ];
    for (const response of await Promise.all(requests)) {
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toContain("private");
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
  });

  it("validates essay input and returns private no-store JSON", async () => {
    const invalid = await essayRoute(
      sessionRequest(`${BASE}/api/reading/${BOOK_SLUG}/essays`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "缺少字段" }),
      }),
      essayContext(),
    );
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("cache-control")).toContain("no-store");
    const valid = await essayRoute(
      sessionRequest(`${BASE}/api/reading/${BOOK_SLUG}/essays`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(essayInput()),
      }),
      essayContext(),
    );
    expect(valid.status).toBe(200);
    expect(valid.headers.get("content-type")).toContain("application/json");
    expect(await valid.json()).toMatchObject({ ok: true, created: true });
  });

  it("serves the private drawer and filtered inbox with no-store headers", async () => {
    const drawer = await drawerRoute(sessionRequest(`${BASE}/api/private/drawer`));
    expect(drawer.status).toBe(200);
    expect(drawer.headers.get("cache-control")).toContain("private");
    const inbox = await inboxRoute(
      sessionRequest(`${BASE}/api/private/inbox?filter=unread&author=${AUTHOR_SLUG}`),
    );
    expect(inbox.status).toBe(200);
    expect(await inbox.json()).toMatchObject({ filter: "unread", selectedAuthorSlug: AUTHOR_SLUG });
    expect(inbox.headers.get("cache-control")).toContain("no-store");
  });

  it("serves RSS as XML with no-store and answers unknown tokens with private 404", async () => {
    const context = { params: Promise.resolve({ token: "unknown" }) };
    const missing = await rssRoute(new Request(`${BASE}/api/inbox/rss/unknown`), context);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("text/plain");
    expect(missing.headers.get("cache-control")).toContain("no-store");
    const token = await setInboxRssToken(handle.client, actorId, null);
    expect(token.ok).toBe(true);
    if (!token.ok) return;
    const response = await rssRoute(new Request(`${BASE}/api/inbox/rss/${token.token}`), {
      params: Promise.resolve({ token: token.token }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.text()).toContain('<rss version="2.0"');
  });

  it("mints tokens through the authenticated POST route", async () => {
    const response = await tokenRoute(
      sessionRequest(`${BASE}/api/private/inbox/rss-token`, { method: "POST" }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = (await response.json()) as { token?: string };
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
