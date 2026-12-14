import { createHash, randomUUID } from "node:crypto";

import { cacheTag } from "@powlshaw/contracts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as markPOST } from "../apps/web/src/app/api/works/[slug]/mark/route";
import { POST as commentsPOST } from "../apps/web/src/app/api/works/[slug]/comments/route";
import { DELETE as commentDELETE } from "../apps/web/src/app/api/works/[slug]/comments/[commentId]/route";
import type { SessionActor } from "../apps/web/src/server/auth/session";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import {
  loadPendingTags,
  mergePendingTags,
  PENDING_TAGS_HARD_LIMIT,
} from "../apps/web/src/server/cache/pending-tags.ts";
import { getDatabase } from "../apps/web/src/server/db";
import { sanitizeCommentHtml } from "../apps/web/src/server/works/comment-html";
import { createWorkComment, deleteWorkComment } from "../apps/web/src/server/works/comments";
import { getMyWorkMark, upsertWorkMark } from "../apps/web/src/server/works/marks";
import {
  countRows,
  createP2Database,
  isoAt,
  jsonRequest,
  P2_NOW,
  seedAuthor,
  seedComment,
  seedReadingBook,
  seedSession,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../apps/web/src/server/db")>();
  return { ...actual, getDatabase: vi.fn() };
});

const cacheMocks = vi.hoisted(() => ({ revalidateTag: vi.fn() }));

vi.mock("../apps/web/node_modules/next/cache.js", () => ({
  revalidateTag: cacheMocks.revalidateTag,
}));

type Database = Awaited<ReturnType<typeof createP2Database>>;
type MarkResult = Awaited<ReturnType<typeof upsertWorkMark>>;
type CommentResult = Awaited<ReturnType<typeof createWorkComment>>;
type DeleteResult = Awaited<ReturnType<typeof deleteWorkComment>>;

const ULID_LIKE = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const FAR_FUTURE = "2099-01-01T00:00:00.000Z";

let db: Database;

beforeEach(async () => {
  db = await createP2Database();
  cacheMocks.revalidateTag.mockClear();
});

afterEach(async () => {
  vi.mocked(getDatabase).mockReset();
  await db.client.close();
});

function actorFor(
  id: string,
  username: string,
  role: SessionActor["role"] = "member",
): SessionActor {
  return { id, username, role, status: "active" };
}

async function sessionCookie(userId: string): Promise<string> {
  const token = `p2-marks-session-${randomUUID()}`;
  await seedSession(db.client, {
    userId,
    tokenHash: hashSessionToken(token),
    createdAt: P2_NOW,
    expiresAt: "2027-12-01T00:00:00.000Z",
  });
  return `ps_session=${token}`;
}

function markBody(
  targetSlug: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    targetType: "work",
    targetSlug,
    authorSlug: null,
    liked: false,
    readStatus: null,
    tags: [],
    shortMemo: "",
    isPublic: false,
    ...overrides,
  };
}

function commentBody(
  workSlug: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    workSlug,
    parentCommentRef: null,
    authorSlug: null,
    asAnonymousWorkAuthor: false,
    contentMarkdown: "第一条评论",
    ...overrides,
  };
}

/** Must stay identical to `commentRef` in the reading loader and comments.ts. */
function publicRef(commentId: string): string {
  return `c-${createHash("sha256").update(`comment:${commentId}`).digest("hex").slice(0, 16)}`;
}

/** Pre-fill the queue to its hard ceiling so the next registration must fail. */
async function fillPendingTagQueue(prefix: string): Promise<string[]> {
  const bulk = Array.from({ length: PENDING_TAGS_HARD_LIMIT }, (_, index) =>
    cacheTag.work(`${prefix}-${index}`),
  );
  await mergePendingTags(db.client, bulk);
  return bulk;
}

function expectMarkFailure(result: MarkResult): Extract<MarkResult, { ok: false }> {
  if (result.ok) throw new Error("expected a mark failure");
  return result;
}

function expectCommentFailure(result: CommentResult): Extract<CommentResult, { ok: false }> {
  if (result.ok) throw new Error("expected a comment failure");
  return result;
}

function expectDeleteFailure(result: DeleteResult): Extract<DeleteResult, { ok: false }> {
  if (result.ok) throw new Error("expected a delete failure");
  return result;
}

async function rateLimitAtLimit(
  scopeKey: string,
  actionType: string,
  hitCount: number,
): Promise<void> {
  await db.client.execute({
    sql: `
      INSERT INTO action_rate_limits
        (scope_key, action_type, hit_count, window_started_at, expires_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
    args: [scopeKey, actionType, hitCount, P2_NOW, FAR_FUTURE, P2_NOW],
  });
}

describe("work marks", () => {
  it("creates one row and updates it in place on the unique key", async () => {
    const userId = await seedUser(db.client, { username: "mark-reader" });
    const actor = actorFor(userId, "mark-reader");
    const workId = await seedWork(db.client, { slug: "mark-update", visibility: "published" });

    const created = await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("mark-update", {
        liked: true,
        readStatus: "reading",
        tags: ["慢读", " 科幻 ", "慢读"],
        shortMemo: "  第一条  ",
      }),
      now: new Date(P2_NOW),
    });
    if (!created.ok) throw new Error(`unexpected failure: ${created.code}`);
    expect(created.isPublicMark).toBe(false);
    expect(created.privateMark).toEqual({
      liked: true,
      readStatus: "reading",
      tags: ["慢读", "科幻"],
      shortMemo: "第一条",
      isPublic: false,
      updatedAt: P2_NOW,
    });
    expect(
      await countRows(db.client, "work_marks", "user_id = ? AND target_id = ?", [userId, workId]),
    ).toBe(1);

    const updated = await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("mark-update", { liked: false, readStatus: "done", shortMemo: "改" }),
      now: new Date(isoAt(60_000)),
    });
    if (!updated.ok) throw new Error(`unexpected failure: ${updated.code}`);
    expect(updated.privateMark.liked).toBe(false);
    expect(updated.privateMark.readStatus).toBe("done");
    expect(updated.privateMark.updatedAt).toBe(isoAt(60_000));
    expect(
      await countRows(db.client, "work_marks", "user_id = ? AND target_id = ?", [userId, workId]),
    ).toBe(1);

    const stored = await db.client.execute({
      sql: "SELECT * FROM work_marks WHERE user_id = ? AND target_id = ? LIMIT 1",
      args: [userId, workId],
    });
    expect(stored.rows[0]?.["author_id"]).toBeNull();
    expect(stored.rows[0]?.["liked"]).toBe(0);
    expect(stored.rows[0]?.["short_memo"]).toBe("改");
    expect(stored.rows[0]?.["updated_at"]).toBe(isoAt(60_000));
  });

  it("refuses a pen name the actor has not claimed", async () => {
    const userId = await seedUser(db.client, { username: "reader" });
    const otherId = await seedUser(db.client, { username: "owner" });
    const authorId = await seedAuthor(db.client, {
      slug: "foreign-pen",
      displayName: "他人笔名",
      claimedByUserId: otherId,
    });
    await seedWork(db.client, { slug: "mark-author", visibility: "published" });

    const result = await upsertWorkMark(db.client, {
      actor: actorFor(userId, "reader"),
      rawInput: markBody("mark-author", { authorSlug: "foreign-pen" }),
      now: new Date(P2_NOW),
    });
    const failure = expectMarkFailure(result);
    expect(failure.status).toBe(403);
    expect(failure.code).toBe("author_not_owned");
    expect(await countRows(db.client, "work_marks", "user_id = ?", [userId])).toBe(0);
    expect(authorId.length).toBeGreaterThan(0);
  });

  it("hides unknown, ULID-shaped, and unpublished work targets", async () => {
    const userId = await seedUser(db.client, { username: "reader" });
    const actor = actorFor(userId, "reader");

    const hidden = ["draft", "pending_review", "submitted_sealed"] as const;
    for (const visibility of hidden) {
      const slug = `hidden-${visibility}`;
      await seedWork(db.client, { slug, visibility });
      const failure = expectMarkFailure(
        await upsertWorkMark(db.client, {
          actor,
          rawInput: markBody(slug),
          now: new Date(P2_NOW),
        }),
      );
      expect(failure.status).toBe(404);
      expect(failure.code).toBe("target_not_found");
    }

    for (const slug of ["no-such-work", ULID_LIKE]) {
      const failure = expectMarkFailure(
        await upsertWorkMark(db.client, {
          actor,
          rawInput: markBody(slug),
          now: new Date(P2_NOW),
        }),
      );
      expect(failure.status).toBe(404);
      expect(failure.code).toBe("target_not_found");
    }
    expect(await countRows(db.client, "work_marks", "user_id = ?", [userId])).toBe(0);
  });

  it("stores marks on members-only works but never emits a public DTO", async () => {
    const userId = await seedUser(db.client, { username: "member-reader" });
    const authorId = await seedAuthor(db.client, {
      slug: "insider-pen",
      displayName: "内页笔名",
      claimedByUserId: userId,
    });
    const workId = await seedWork(db.client, { slug: "members-work", visibility: "members_only" });
    await seedWorkAuthor(db.client, {
      workId,
      authorId,
      stageAliasCode: "阶段01",
      isRevealed: 1,
    });

    const result = await upsertWorkMark(db.client, {
      actor: actorFor(userId, "member-reader"),
      rawInput: markBody("members-work", {
        authorSlug: "insider-pen",
        liked: true,
        isPublic: true,
      }),
      now: new Date(P2_NOW),
    });
    if (!result.ok) throw new Error(`unexpected failure: ${result.code}`);
    expect(result.isPublicMark).toBe(false);
    expect(result.privateMark.isPublic).toBe(true);
    expect(await countRows(db.client, "work_marks", "user_id = ?", [userId])).toBe(1);
  });

  it("marks reading books but rejects taken-down books", async () => {
    const userId = await seedUser(db.client, { username: "book-reader" });
    const actor = actorFor(userId, "book-reader");
    const activeId = await seedReadingBook(db.client, {
      slug: "book-active",
      status: "active",
      uploadedById: userId,
    });
    await seedReadingBook(db.client, {
      slug: "book-gone",
      status: "taken_down",
      uploadedById: userId,
    });

    const created = await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("book-active", {
        targetType: "reading_book",
        liked: true,
        readStatus: "wish",
      }),
      now: new Date(P2_NOW),
    });
    if (!created.ok) throw new Error(`unexpected failure: ${created.code}`);
    expect(created.isPublicMark).toBe(false);
    expect(created.privateMark.readStatus).toBe("wish");

    const gone = expectMarkFailure(
      await upsertWorkMark(db.client, {
        actor,
        rawInput: markBody("book-gone", { targetType: "reading_book" }),
        now: new Date(P2_NOW),
      }),
    );
    expect(gone.status).toBe(404);
    expect(gone.code).toBe("target_not_found");

    const stored = await db.client.execute({
      sql: "SELECT * FROM work_marks WHERE user_id = ? LIMIT 1",
      args: [userId],
    });
    expect(stored.rows[0]?.["target_id"]).toBe(activeId);
    expect(stored.rows[0]?.["target_type"]).toBe("reading_book");
  });

  it("trims and dedupes tags/memo while enforcing the contract caps", async () => {
    const userId = await seedUser(db.client, { username: "tagger" });
    const actor = actorFor(userId, "tagger");
    await seedWork(db.client, { slug: "mark-tags", visibility: "published" });

    const created = await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("mark-tags", {
        tags: ["科幻", " 科幻 ", "SciFi", "scifi", " 慢读 "],
        shortMemo: "  摘录  ",
      }),
      now: new Date(P2_NOW),
    });
    if (!created.ok) throw new Error(`unexpected failure: ${created.code}`);
    expect(created.privateMark.tags).toEqual(["科幻", "SciFi", "scifi", "慢读"]);
    expect(created.privateMark.shortMemo).toBe("摘录");

    const invalidBodies = [
      markBody("mark-tags", { tags: ["1", "2", "3", "4", "5", "6"] }),
      markBody("mark-tags", { tags: ["x".repeat(25)] }),
      markBody("mark-tags", { shortMemo: "m".repeat(141) }),
    ];
    for (const rawInput of invalidBodies) {
      const failure = expectMarkFailure(
        await upsertWorkMark(db.client, { actor, rawInput, now: new Date(P2_NOW) }),
      );
      expect(failure.status).toBe(400);
      expect(failure.code).toBe("invalid_input");
    }
  });

  it("returns toPublicWorkMarkDto only for a public mark with revealed credits", async () => {
    const userId = await seedUser(db.client, { username: "public-reader" });
    const authorId = await seedAuthor(db.client, {
      slug: "public-pen",
      displayName: "公开笔名",
      claimedByUserId: userId,
    });
    const workId = await seedWork(db.client, { slug: "public-work", visibility: "published" });
    await seedWorkAuthor(db.client, {
      workId,
      authorId,
      stageAliasCode: "阶段02",
      isRevealed: 1,
    });

    const result = await upsertWorkMark(db.client, {
      actor: actorFor(userId, "public-reader"),
      rawInput: markBody("public-work", {
        authorSlug: "public-pen",
        liked: true,
        readStatus: "done",
        tags: ["完读"],
        shortMemo: "好看",
        isPublic: true,
      }),
      now: new Date(P2_NOW),
    });
    if (!result.ok) throw new Error(`unexpected failure: ${result.code}`);
    expect(result.isPublicMark).toBe(true);
    if (!result.isPublicMark) throw new Error("expected a public mark");
    expect(result.mark).toEqual({ readStatus: "done", tags: ["完读"], shortMemo: "好看" });
  });

  it("withholds the public DTO while credits stay unrevealed or the mark is private", async () => {
    const userId = await seedUser(db.client, { username: "hidden-reader" });
    const authorId = await seedAuthor(db.client, {
      slug: "hidden-pen",
      displayName: "未揭面笔名",
      claimedByUserId: userId,
    });
    const workId = await seedWork(db.client, { slug: "unrevealed-work", visibility: "published" });
    await seedWorkAuthor(db.client, {
      workId,
      authorId,
      stageAliasCode: "阶段03",
      isRevealed: 0,
    });
    const actor = actorFor(userId, "hidden-reader");

    const unrevealed = await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("unrevealed-work", {
        authorSlug: "hidden-pen",
        readStatus: "reading",
        isPublic: true,
      }),
      now: new Date(P2_NOW),
    });
    if (!unrevealed.ok) throw new Error(`unexpected failure: ${unrevealed.code}`);
    expect(unrevealed.isPublicMark).toBe(false);

    const privateMark = await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("unrevealed-work", { authorSlug: "hidden-pen", isPublic: false }),
      now: new Date(isoAt(1_000)),
    });
    if (!privateMark.ok) throw new Error(`unexpected failure: ${privateMark.code}`);
    expect(privateMark.isPublicMark).toBe(false);
    expect(privateMark.privateMark.isPublic).toBe(false);
  });

  it("rate-limits mark writes with retryAfterSeconds", async () => {
    const userId = await seedUser(db.client, { username: "spammer" });
    await seedWork(db.client, { slug: "mark-limited", visibility: "published" });
    await rateLimitAtLimit(`work_mark:${userId}`, "work_mark", 60);

    const failure = expectMarkFailure(
      await upsertWorkMark(db.client, {
        actor: actorFor(userId, "spammer"),
        rawInput: markBody("mark-limited"),
        now: new Date(P2_NOW),
      }),
    );
    expect(failure.status).toBe(429);
    expect(failure.code).toBe("rate_limited");
    expect(failure.retryAfterSeconds).toBeGreaterThan(0);
    expect(await countRows(db.client, "work_marks", "user_id = ?", [userId])).toBe(0);
  });

  it("reads back the actor's private mark or null", async () => {
    const userId = await seedUser(db.client, { username: "desk-reader" });
    const actor = actorFor(userId, "desk-reader");
    const workId = await seedWork(db.client, { slug: "desk-work", visibility: "published" });

    expect(
      await getMyWorkMark(db.client, { actor, targetType: "work", targetSlug: "desk-work" }),
    ).toBeNull();

    await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("desk-work", { liked: true, readStatus: "reading", tags: ["在读"] }),
      now: new Date(P2_NOW),
    });
    const mark = await getMyWorkMark(db.client, {
      actor,
      targetType: "work",
      targetSlug: "desk-work",
    });
    expect(mark).toEqual({
      liked: true,
      readStatus: "reading",
      tags: ["在读"],
      shortMemo: "",
      isPublic: false,
      updatedAt: P2_NOW,
    });
    expect(
      await getMyWorkMark(db.client, { actor, targetType: "work", targetSlug: "missing-work" }),
    ).toBeNull();
    expect(
      await getMyWorkMark(db.client, { actor, targetType: "work", targetSlug: ULID_LIKE }),
    ).toBeNull();
    expect(workId.length).toBeGreaterThan(0);
  });
});

describe("mark route", () => {
  it("returns 401 for anonymous callers on every write route", async () => {
    vi.mocked(getDatabase).mockResolvedValue(db);
    const markResponse = await markPOST(
      jsonRequest("https://example.test/api/works/any-work/mark", markBody("any-work")),
      { params: Promise.resolve({ slug: "any-work" }) },
    );
    const commentResponse = await commentsPOST(
      jsonRequest("https://example.test/api/works/any-work/comments", commentBody("any-work")),
      { params: Promise.resolve({ slug: "any-work" }) },
    );
    const deleteResponse = await commentDELETE(
      new Request("https://example.test/api/works/any-work/comments/comment-1", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ slug: "any-work", commentId: "comment-1" }) },
    );

    for (const response of [markResponse, commentResponse, deleteResponse]) {
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toContain("private");
      expect(response.headers.get("vary")?.toLowerCase()).toContain("cookie");
      expect(await response.json()).toEqual({ error: "unauthorized" });
    }
  });

  it("uses the path slug and returns private no-store headers", async () => {
    const userId = await seedUser(db.client, { username: "route-writer" });
    const workId = await seedWork(db.client, { slug: "route-mark", visibility: "published" });
    const cookie = await sessionCookie(userId);
    vi.mocked(getDatabase).mockResolvedValue(db);

    const response = await markPOST(
      jsonRequest(
        "https://example.test/api/works/route-mark/mark",
        markBody("stale-slug", { liked: true, tags: ["完读"], shortMemo: "收工" }),
        { headers: { cookie } },
      ),
      { params: Promise.resolve({ slug: "route-mark" }) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")?.toLowerCase()).toContain("cookie");

    const body = (await response.json()) as Record<string, unknown>;
    expect(body["ok"]).toBe(true);
    expect(body["isPublicMark"]).toBe(false);
    const privateMark = body["privateMark"] as Record<string, unknown>;
    expect(privateMark["liked"]).toBe(true);
    expect(privateMark["tags"]).toEqual(["完读"]);

    const stored = await db.client.execute({
      sql: "SELECT target_id FROM work_marks WHERE user_id = ? LIMIT 1",
      args: [userId],
    });
    expect(stored.rows[0]?.["target_id"]).toBe(workId);
  });

  it("maps the mark rate limit to 429 with Retry-After", async () => {
    const userId = await seedUser(db.client, { username: "route-spammer" });
    await seedWork(db.client, { slug: "route-limited", visibility: "published" });
    await rateLimitAtLimit(`work_mark:${userId}`, "work_mark", 60);
    const cookie = await sessionCookie(userId);
    vi.mocked(getDatabase).mockResolvedValue(db);

    const response = await markPOST(
      jsonRequest("https://example.test/api/works/route-limited/mark", markBody("route-limited"), {
        headers: { cookie },
      }),
      { params: Promise.resolve({ slug: "route-limited" }) },
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBeTruthy();
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["error"]).toBe("rate_limited");
  });
});

describe("comment html", () => {
  it("wraps %%spoilers%% and derives the heimu flag from the raw body", () => {
    const marked = sanitizeCommentHtml("开场 %%他死了%% 结束");
    expect(marked.hasHeimuSpoiler).toBe(true);
    expect(marked.html).toContain('<span class="ps-block-heimu">他死了</span>');

    const unmatched = sanitizeCommentHtml("只有 %% 未闭合");
    expect(unmatched.hasHeimuSpoiler).toBe(false);
    expect(unmatched.html).toContain("%%");

    const span = sanitizeCommentHtml('<span class="ps-block-heimu other">秘</span>');
    expect(span.hasHeimuSpoiler).toBe(true);
    expect(span.html).toBe('<span class="ps-block-heimu">秘</span>');
  });

  it("escapes disallowed tags and keeps only safe links with a forced rel", () => {
    const escaped = sanitizeCommentHtml("<b>粗</b><strong>强</strong><script>alert(1)</script>");
    expect(escaped.html).toContain("&lt;b&gt;粗&lt;/b&gt;");
    expect(escaped.html).toContain("<strong>强</strong>");
    expect(escaped.html).not.toContain("<script");
    expect(escaped.html).toContain("&lt;script&gt;");

    const links = sanitizeCommentHtml(
      '<a href="https://example.com" target="_blank" rel="opener">站</a>' +
        '<a href="mailto:a@b.c">邮</a><a href="ftp://x">f</a>' +
        '<a href="javascript:alert(1)">j</a>',
    );
    expect(links.html).toContain(
      '<a href="https://example.com" rel="noopener noreferrer nofollow">',
    );
    expect(links.html).toContain('<a href="mailto:a@b.c" rel="noopener noreferrer nofollow">');
    expect(links.html).not.toContain("ftp://");
    expect(links.html).not.toContain("javascript:");
    expect(links.html).not.toContain("target=");
  });

  it("caps the stored html at 8000 characters", () => {
    const capped = sanitizeCommentHtml("字".repeat(12_000));
    expect(capped.html).toHaveLength(8000);
    expect(capped.hasHeimuSpoiler).toBe(false);
  });
});

describe("work comments", () => {
  it("creates a top-level comment with the public nickname", async () => {
    const userId = await seedUser(db.client, { username: "plain-reader" });
    const workId = await seedWork(db.client, { slug: "comment-top", visibility: "published" });

    const result = await createWorkComment(db.client, {
      actor: actorFor(userId, "plain-reader"),
      rawInput: commentBody("comment-top", { contentMarkdown: "第一条评论" }),
      now: new Date(P2_NOW),
    });
    if (!result.ok) throw new Error(`unexpected failure: ${result.code}`);
    expect(result.comment.displayName).toMatch(/^破晓读者·[a-f0-9]{4}$/u);
    expect(result.comment.isWorkAuthor).toBe(false);
    expect(result.comment.hasHeimuSpoiler).toBe(false);
    expect(result.comment.contentHtml).toBe("第一条评论");

    const stored = await db.client.execute({
      sql: "SELECT * FROM comments WHERE work_id = ? LIMIT 1",
      args: [workId],
    });
    expect(stored.rows[0]?.["user_id"]).toBe(userId);
    expect(stored.rows[0]?.["author_id"]).toBeNull();
    expect(stored.rows[0]?.["is_work_author_anon"]).toBe(0);
    expect(stored.rows[0]?.["parent_comment_id"]).toBeNull();
    expect(stored.rows[0]?.["created_at"]).toBe(P2_NOW);
  });

  it("lights the author badge only when the pen name is credited and revealed", async () => {
    const userId = await seedUser(db.client, { username: "pen-owner" });
    const authorId = await seedAuthor(db.client, {
      slug: "claimed-pen",
      displayName: "笔名甲",
      claimedByUserId: userId,
    });
    const workId = await seedWork(db.client, { slug: "comment-pen", visibility: "published" });
    await seedWorkAuthor(db.client, {
      workId,
      authorId,
      stageAliasCode: "阶段04",
      isRevealed: 1,
    });

    const revealed = await createWorkComment(db.client, {
      actor: actorFor(userId, "pen-owner"),
      rawInput: commentBody("comment-pen", { authorSlug: "claimed-pen" }),
      now: new Date(P2_NOW),
    });
    if (!revealed.ok) throw new Error(`unexpected failure: ${revealed.code}`);
    expect(revealed.comment.displayName).toBe("笔名甲");
    expect(revealed.comment.isWorkAuthor).toBe(true);

    const hiddenWorkId = await seedWork(db.client, {
      slug: "comment-unrevealed",
      visibility: "published",
    });
    await seedWorkAuthor(db.client, {
      workId: hiddenWorkId,
      authorId,
      stageAliasCode: "阶段05",
      isRevealed: 0,
    });
    const signed = await createWorkComment(db.client, {
      actor: actorFor(userId, "pen-owner"),
      rawInput: commentBody("comment-unrevealed", { authorSlug: "claimed-pen" }),
      now: new Date(P2_NOW),
    });
    if (!signed.ok) throw new Error(`unexpected failure: ${signed.code}`);
    expect(signed.comment.displayName).toBe("笔名甲");
    expect(signed.comment.isWorkAuthor).toBe(false);
  });

  it("lets an unrevealed author speak through the stage alias", async () => {
    const userId = await seedUser(db.client, { username: "sealed-author" });
    const authorId = await seedAuthor(db.client, {
      slug: "sealed-pen",
      displayName: "真名",
      claimedByUserId: userId,
    });
    const workId = await seedWork(db.client, { slug: "comment-alias", visibility: "published" });
    await seedWorkAuthor(db.client, {
      workId,
      authorId,
      stageAliasCode: "阶段07",
      isRevealed: 0,
    });

    const result = await createWorkComment(db.client, {
      actor: actorFor(userId, "sealed-author"),
      rawInput: commentBody("comment-alias", {
        asAnonymousWorkAuthor: true,
        contentMarkdown: "匿名作者留言",
      }),
      now: new Date(P2_NOW),
    });
    if (!result.ok) throw new Error(`unexpected failure: ${result.code}`);
    expect(result.comment.displayName).toBe("阶段07");
    expect(result.comment.isWorkAuthor).toBe(true);

    const stored = await db.client.execute({
      sql: "SELECT * FROM comments WHERE work_id = ? LIMIT 1",
      args: [workId],
    });
    expect(stored.rows[0]?.["author_id"]).toBeNull();
    expect(stored.rows[0]?.["display_name"]).toBe("阶段07");
    expect(stored.rows[0]?.["is_work_author_anon"]).toBe(1);
  });

  it("refuses an anonymous identity without an unrevealed credit", async () => {
    const userId = await seedUser(db.client, { username: "revealed-author" });
    const authorId = await seedAuthor(db.client, {
      slug: "revealed-pen",
      displayName: "已揭面",
      claimedByUserId: userId,
    });
    const workId = await seedWork(db.client, {
      slug: "comment-anon-deny",
      visibility: "published",
    });
    await seedWorkAuthor(db.client, { workId, authorId, isRevealed: 1 });

    const revealed = expectCommentFailure(
      await createWorkComment(db.client, {
        actor: actorFor(userId, "revealed-author"),
        rawInput: commentBody("comment-anon-deny", { asAnonymousWorkAuthor: true }),
        now: new Date(P2_NOW),
      }),
    );
    expect(revealed.status).toBe(403);
    expect(revealed.code).toBe("author_not_owned");

    const outsiderId = await seedUser(db.client, { username: "outsider" });
    const outsider = expectCommentFailure(
      await createWorkComment(db.client, {
        actor: actorFor(outsiderId, "outsider"),
        rawInput: commentBody("comment-anon-deny", { asAnonymousWorkAuthor: true }),
        now: new Date(P2_NOW),
      }),
    );
    expect(outsider.status).toBe(403);
    expect(outsider.code).toBe("author_not_owned");
    expect(await countRows(db.client, "comments", "work_id = ?", [workId])).toBe(0);
  });

  it("refuses foreign or uncredited pen names", async () => {
    const userId = await seedUser(db.client, { username: "user-a" });
    const otherId = await seedUser(db.client, { username: "user-b" });
    await seedAuthor(db.client, {
      slug: "foreign-claimed",
      displayName: "他人",
      claimedByUserId: otherId,
    });
    const ownAuthorId = await seedAuthor(db.client, {
      slug: "own-uncredited",
      displayName: "未署名",
      claimedByUserId: userId,
    });
    const workId = await seedWork(db.client, {
      slug: "comment-author-deny",
      visibility: "published",
    });

    for (const authorSlug of ["foreign-claimed", "own-uncredited"]) {
      const failure = expectCommentFailure(
        await createWorkComment(db.client, {
          actor: actorFor(userId, "user-a"),
          rawInput: commentBody("comment-author-deny", { authorSlug }),
          now: new Date(P2_NOW),
        }),
      );
      expect(failure.status).toBe(403);
      expect(failure.code).toBe("author_not_owned");
    }
    expect(await countRows(db.client, "comments", "work_id = ?", [workId])).toBe(0);
    expect(ownAuthorId.length).toBeGreaterThan(0);
  });

  it("creates a one-layer reply under a live top-level comment", async () => {
    const userId = await seedUser(db.client, { username: "replier" });
    const workId = await seedWork(db.client, { slug: "comment-reply", visibility: "published" });
    const parentId = await seedComment(db.client, {
      workId,
      userId,
      displayName: "读者",
    });

    const result = await createWorkComment(db.client, {
      actor: actorFor(userId, "replier"),
      rawInput: commentBody("comment-reply", {
        parentCommentRef: parentId,
        contentMarkdown: "回复正文",
      }),
      now: new Date(P2_NOW),
    });
    if (!result.ok) throw new Error(`unexpected failure: ${result.code}`);
    expect(result.comment.contentHtml).toBe("回复正文");

    const stored = await db.client.execute({
      sql: "SELECT parent_comment_id FROM comments WHERE content_html = ? LIMIT 1",
      args: ["回复正文"],
    });
    expect(stored.rows[0]?.["parent_comment_id"]).toBe(parentId);
  });

  it("allows reply-to-reply while rejecting unknown, deleted, and cross-work parents", async () => {
    const userId = await seedUser(db.client, { username: "deep-replier" });
    const workId = await seedWork(db.client, { slug: "comment-parent", visibility: "published" });
    const otherWorkId = await seedWork(db.client, {
      slug: "comment-parent-other",
      visibility: "published",
    });
    const parentId = await seedComment(db.client, { workId, userId, displayName: "顶层" });
    const replyId = await seedComment(db.client, {
      workId,
      userId,
      displayName: "回复",
      parentCommentId: parentId,
    });
    const deletedId = await seedComment(db.client, {
      workId,
      userId,
      displayName: "已删",
      deletedAt: isoAt(1_000),
    });
    const foreignParentId = await seedComment(db.client, {
      workId: otherWorkId,
      userId,
      displayName: "别处",
    });

    const nested = await createWorkComment(db.client, {
      actor: actorFor(userId, "deep-replier"),
      rawInput: commentBody("comment-parent", {
        parentCommentRef: replyId,
        contentMarkdown: "二级嵌套回复",
      }),
      now: new Date(P2_NOW),
    });
    expect(nested.ok).toBe(true);

    const cases = [randomUUID(), deletedId, foreignParentId];
    for (const parentCommentRef of cases) {
      const failure = expectCommentFailure(
        await createWorkComment(db.client, {
          actor: actorFor(userId, "deep-replier"),
          rawInput: commentBody("comment-parent", { parentCommentRef }),
          now: new Date(P2_NOW),
        }),
      );
      expect(failure.status).toBe(400);
      expect(failure.code).toBe("invalid_parent");
    }
    expect(await countRows(db.client, "comments", "work_id = ?", [workId])).toBe(4);
  });

  it("derives the heimu flag and stores the spoiler span", async () => {
    const userId = await seedUser(db.client, { username: "spoiler-reader" });
    const workId = await seedWork(db.client, { slug: "comment-heimu", visibility: "published" });

    const result = await createWorkComment(db.client, {
      actor: actorFor(userId, "spoiler-reader"),
      rawInput: commentBody("comment-heimu", { contentMarkdown: "开场 %%他死了%% 结束" }),
      now: new Date(P2_NOW),
    });
    if (!result.ok) throw new Error(`unexpected failure: ${result.code}`);
    expect(result.comment.hasHeimuSpoiler).toBe(true);
    expect(result.comment.contentHtml).toContain('<span class="ps-block-heimu">他死了</span>');

    const stored = await db.client.execute({
      sql: "SELECT has_heimu_spoiler FROM comments WHERE work_id = ? LIMIT 1",
      args: [workId],
    });
    expect(stored.rows[0]?.["has_heimu_spoiler"]).toBe(1);
  });

  it("rejects bodies above the 4000-character contract limit", async () => {
    const userId = await seedUser(db.client, { username: "verbose" });
    await seedWork(db.client, { slug: "comment-long", visibility: "published" });

    const failure = expectCommentFailure(
      await createWorkComment(db.client, {
        actor: actorFor(userId, "verbose"),
        rawInput: commentBody("comment-long", { contentMarkdown: "x".repeat(4001) }),
        now: new Date(P2_NOW),
      }),
    );
    expect(failure.status).toBe(400);
    expect(failure.code).toBe("invalid_input");
  });

  it("projects members-only comments safely and hides unpublished works", async () => {
    const userId = await seedUser(db.client, { username: "inner-reader" });
    const actor = actorFor(userId, "inner-reader");
    await seedWork(db.client, { slug: "comment-members", visibility: "members_only" });

    const membersOnly = await createWorkComment(db.client, {
      actor,
      rawInput: commentBody("comment-members", { contentMarkdown: "会员评论" }),
      now: new Date(P2_NOW),
    });
    if (!membersOnly.ok) throw new Error(`unexpected failure: ${membersOnly.code}`);
    expect(membersOnly.comment.kind).toBe("comment");
    expect(membersOnly.comment.displayName).toMatch(/^破晓读者·[a-f0-9]{4}$/u);
    expect(membersOnly.comment.isWorkAuthor).toBe(false);

    for (const visibility of ["draft", "submitted_sealed"] as const) {
      const slug = `comment-hidden-${visibility}`;
      await seedWork(db.client, { slug, visibility });
      const failure = expectCommentFailure(
        await createWorkComment(db.client, {
          actor,
          rawInput: commentBody(slug),
          now: new Date(P2_NOW),
        }),
      );
      expect(failure.status).toBe(404);
      expect(failure.code).toBe("target_not_found");
    }
  });

  it("rate-limits comment writes with retryAfterSeconds", async () => {
    const userId = await seedUser(db.client, { username: "comment-spammer" });
    await seedWork(db.client, { slug: "comment-limited", visibility: "published" });
    await rateLimitAtLimit(`work_comment:${userId}`, "work_comment", 30);

    const failure = expectCommentFailure(
      await createWorkComment(db.client, {
        actor: actorFor(userId, "comment-spammer"),
        rawInput: commentBody("comment-limited"),
        now: new Date(P2_NOW),
      }),
    );
    expect(failure.status).toBe(429);
    expect(failure.code).toBe("rate_limited");
    expect(failure.retryAfterSeconds).toBeGreaterThan(0);
    expect(await countRows(db.client, "comments", "work_id IS NOT NULL")).toBe(0);
  });
});

describe("comment deletion", () => {
  it("hard-deletes a leaf, soft-deletes a parent, and stays idempotent", async () => {
    const userId = await seedUser(db.client, { username: "deleter" });
    const workId = await seedWork(db.client, { slug: "delete-work", visibility: "published" });
    const actor = actorFor(userId, "deleter");
    const leafId = await seedComment(db.client, { workId, userId, displayName: "叶子" });

    const hard = await deleteWorkComment(db.client, {
      actor,
      workSlug: "delete-work",
      commentId: leafId,
      now: new Date(P2_NOW),
    });
    expect(hard.ok).toBe(true);
    if (!hard.ok) throw new Error("expected a hard delete");
    expect(hard.mode).toBe("hard");
    expect(await countRows(db.client, "comments", "id = ?", [leafId])).toBe(0);

    const parentId = await seedComment(db.client, { workId, userId, displayName: "父层" });
    const replyId = await seedComment(db.client, {
      workId,
      userId,
      displayName: "子层",
      parentCommentId: parentId,
    });
    const soft = await deleteWorkComment(db.client, {
      actor,
      workSlug: "delete-work",
      commentId: parentId,
      now: new Date(P2_NOW),
    });
    expect(soft.ok).toBe(true);
    if (!soft.ok) throw new Error("expected a soft delete");
    expect(soft.mode).toBe("soft");

    const storedParent = await db.client.execute({
      sql: "SELECT * FROM comments WHERE id = ? LIMIT 1",
      args: [parentId],
    });
    expect(storedParent.rows[0]?.["deleted_at"]).toBe(P2_NOW);
    expect(storedParent.rows[0]?.["content_html"]).toBe("");
    expect(await countRows(db.client, "comments", "id = ?", [replyId])).toBe(1);

    const again = await deleteWorkComment(db.client, {
      actor,
      workSlug: "delete-work",
      commentId: parentId,
      now: new Date(isoAt(5_000)),
    });
    expect(again.ok).toBe(true);
    if (!again.ok) throw new Error("expected idempotent soft delete");
    expect(again.mode).toBe("soft");
  });

  it("refuses other users, allows admins, and 404s unknown ids", async () => {
    const authorUserId = await seedUser(db.client, { username: "author" });
    const otherUserId = await seedUser(db.client, { username: "stranger" });
    const adminId = await seedUser(db.client, { username: "moderator", role: "admin" });
    const workId = await seedWork(db.client, { slug: "delete-guard", visibility: "published" });
    const commentId = await seedComment(db.client, {
      workId,
      userId: authorUserId,
      displayName: "作者",
    });

    const denied = expectDeleteFailure(
      await deleteWorkComment(db.client, {
        actor: actorFor(otherUserId, "stranger"),
        workSlug: "delete-guard",
        commentId,
        now: new Date(P2_NOW),
      }),
    );
    expect(denied.status).toBe(403);
    expect(denied.code).toBe("forbidden");

    const moderated = await deleteWorkComment(db.client, {
      actor: actorFor(adminId, "moderator", "admin"),
      workSlug: "delete-guard",
      commentId,
      now: new Date(P2_NOW),
    });
    expect(moderated.ok).toBe(true);
    if (!moderated.ok) throw new Error("expected an admin delete");
    expect(moderated.mode).toBe("hard");

    const missing = expectDeleteFailure(
      await deleteWorkComment(db.client, {
        actor: actorFor(adminId, "moderator", "admin"),
        workSlug: "delete-guard",
        commentId: randomUUID(),
        now: new Date(P2_NOW),
      }),
    );
    expect(missing.status).toBe(404);
    expect(missing.code).toBe("comment_not_found");
  });
  it("refuses to delete a comment through another work's slug", async () => {
    const userId = await seedUser(db.client, { username: "slug-binder" });
    const workId = await seedWork(db.client, { slug: "slug-owner", visibility: "published" });
    await seedWork(db.client, { slug: "slug-other", visibility: "published" });
    const commentId = await seedComment(db.client, { workId, userId, displayName: "绑定" });

    const failure = expectDeleteFailure(
      await deleteWorkComment(db.client, {
        actor: actorFor(userId, "slug-binder"),
        workSlug: "slug-other",
        commentId,
        now: new Date(P2_NOW),
      }),
    );
    expect(failure.status).toBe(404);
    expect(failure.code).toBe("comment_not_found");
    expect(await countRows(db.client, "comments", "id = ?", [commentId])).toBe(1);
  });
});

describe("comment routes", () => {
  it("uses the path slug and returns private no-store headers", async () => {
    const userId = await seedUser(db.client, { username: "route-commenter" });
    const workId = await seedWork(db.client, { slug: "route-comment", visibility: "published" });
    const cookie = await sessionCookie(userId);
    vi.mocked(getDatabase).mockResolvedValue(db);

    const response = await commentsPOST(
      jsonRequest(
        "https://example.test/api/works/route-comment/comments",
        commentBody("stale-slug", { contentMarkdown: "路由评论" }),
        { headers: { cookie } },
      ),
      { params: Promise.resolve({ slug: "route-comment" }) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")?.toLowerCase()).toContain("cookie");

    const body = (await response.json()) as Record<string, unknown>;
    expect(body["ok"]).toBe(true);
    const comment = body["comment"] as Record<string, unknown>;
    expect(comment["kind"]).toBe("comment");
    expect(comment["displayName"]).toMatch(/^破晓读者·[a-f0-9]{4}$/u);
    expect(comment["contentHtml"]).toBe("路由评论");

    const stored = await db.client.execute({
      sql: "SELECT work_id FROM comments LIMIT 1",
    });
    expect(stored.rows[0]?.["work_id"]).toBe(workId);
  });

  it("replies to a public commentRef through the route and refreshes work + FOLIOS", async () => {
    const userId = await seedUser(db.client, { username: "route-replier" });
    const workId = await seedWork(db.client, { slug: "route-reply", visibility: "published" });
    const parentId = await seedComment(db.client, { workId, userId, displayName: "顶层" });
    const cookie = await sessionCookie(userId);
    vi.mocked(getDatabase).mockResolvedValue(db);

    const response = await commentsPOST(
      jsonRequest(
        "https://example.test/api/works/route-reply/comments",
        commentBody("stale-slug", {
          parentCommentRef: publicRef(parentId),
          contentMarkdown: "路由回复",
        }),
        { headers: { cookie } },
      ),
      { params: Promise.resolve({ slug: "route-reply" }) },
    );
    expect(response.status).toBe(200);

    const stored = await db.client.execute({
      sql: "SELECT parent_comment_id FROM comments WHERE content_html = ? LIMIT 1",
      args: ["路由回复"],
    });
    expect(stored.rows[0]?.["parent_comment_id"]).toBe(parentId);
    expect(cacheMocks.revalidateTag).toHaveBeenCalledWith("work:route-reply", { expire: 0 });
    expect(cacheMocks.revalidateTag).toHaveBeenCalledWith("salon:folios", { expire: 0 });
    expect(cacheMocks.revalidateTag).toHaveBeenCalledTimes(2);

    // An opaque ref to a live child reply is accepted; a deleted comment ref must not write.
    cacheMocks.revalidateTag.mockClear();
    const replyId = await seedComment(db.client, {
      workId,
      userId,
      displayName: "子层",
      parentCommentId: parentId,
    });
    const nested = await commentsPOST(
      jsonRequest(
        "https://example.test/api/works/route-reply/comments",
        commentBody("stale-slug", {
          parentCommentRef: publicRef(replyId),
          contentMarkdown: "二级回复",
        }),
        { headers: { cookie } },
      ),
      { params: Promise.resolve({ slug: "route-reply" }) },
    );
    expect(nested.status).toBe(200);
    expect(await countRows(db.client, "comments", "parent_comment_id = ?", [replyId])).toBe(1);

    cacheMocks.revalidateTag.mockClear();
    const deletedId = await seedComment(db.client, {
      workId,
      userId,
      displayName: "已删层",
      deletedAt: isoAt(1_000),
    });
    const refused = await commentsPOST(
      jsonRequest(
        "https://example.test/api/works/route-reply/comments",
        commentBody("stale-slug", {
          parentCommentRef: publicRef(deletedId),
          contentMarkdown: "已删回复",
        }),
        { headers: { cookie } },
      ),
      { params: Promise.resolve({ slug: "route-reply" }) },
    );
    expect(refused.status).toBe(400);
    expect(await countRows(db.client, "comments", "content_html = ?", ["已删回复"])).toBe(0);
    expect(cacheMocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("maps the comment rate limit to 429 with Retry-After", async () => {
    const userId = await seedUser(db.client, { username: "route-comment-spammer" });
    await seedWork(db.client, { slug: "route-comment-limited", visibility: "published" });
    await rateLimitAtLimit(`work_comment:${userId}`, "work_comment", 30);
    const cookie = await sessionCookie(userId);
    vi.mocked(getDatabase).mockResolvedValue(db);

    const response = await commentsPOST(
      jsonRequest(
        "https://example.test/api/works/route-comment-limited/comments",
        commentBody("route-comment-limited"),
        { headers: { cookie } },
      ),
      { params: Promise.resolve({ slug: "route-comment-limited" }) },
    );
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["error"]).toBe("rate_limited");
  });
});

describe("guest FOLIOS refresh", () => {
  it("refreshes salon:folios after a successful mark, not after a failed one", async () => {
    const userId = await seedUser(db.client, { username: "echo-marker" });
    await seedWork(db.client, { slug: "echo-mark", visibility: "published" });
    const cookie = await sessionCookie(userId);
    vi.mocked(getDatabase).mockResolvedValue(db);

    const ok = await markPOST(
      jsonRequest("https://example.test/api/works/echo-mark/mark", markBody("echo-mark"), {
        headers: { cookie },
      }),
      { params: Promise.resolve({ slug: "echo-mark" }) },
    );
    expect(ok.status).toBe(200);
    expect(cacheMocks.revalidateTag).toHaveBeenCalledWith("work:echo-mark", { expire: 0 });
    expect(cacheMocks.revalidateTag).toHaveBeenCalledTimes(2);
    expect(cacheMocks.revalidateTag).toHaveBeenCalledWith("salon:folios", { expire: 0 });

    cacheMocks.revalidateTag.mockClear();
    const missing = await markPOST(
      jsonRequest("https://example.test/api/works/no-such/mark", markBody("no-such"), {
        headers: { cookie },
      }),
      { params: Promise.resolve({ slug: "no-such" }) },
    );
    expect(missing.status).toBe(404);
    expect(cacheMocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("refreshes salon:folios after comment create and delete, never on failure paths", async () => {
    const userId = await seedUser(db.client, { username: "echo-commenter" });
    const otherId = await seedUser(db.client, { username: "echo-other" });
    const workId = await seedWork(db.client, { slug: "echo-comment", visibility: "published" });
    const cookie = await sessionCookie(userId);
    vi.mocked(getDatabase).mockResolvedValue(db);

    const created = await commentsPOST(
      jsonRequest(
        "https://example.test/api/works/echo-comment/comments",
        commentBody("echo-comment", { contentMarkdown: "回声" }),
        { headers: { cookie } },
      ),
      { params: Promise.resolve({ slug: "echo-comment" }) },
    );
    expect(created.status).toBe(200);
    expect(cacheMocks.revalidateTag).toHaveBeenCalledWith("work:echo-comment", { expire: 0 });
    expect(cacheMocks.revalidateTag).toHaveBeenCalledWith("salon:folios", { expire: 0 });
    expect(cacheMocks.revalidateTag).toHaveBeenCalledTimes(2);

    cacheMocks.revalidateTag.mockClear();
    const commentId = await seedComment(db.client, { workId, userId, displayName: "回声" });
    // The reading view only ever exposes the opaque ref; deleting with it must
    // reach the same row and refresh the same two tags.
    const deleted = await commentDELETE(
      new Request(`https://example.test/api/works/echo-comment/comments/${publicRef(commentId)}`, {
        method: "DELETE",
        headers: { cookie },
      }),
      { params: Promise.resolve({ slug: "echo-comment", commentId: publicRef(commentId) }) },
    );
    expect(deleted.status).toBe(200);
    expect(cacheMocks.revalidateTag).toHaveBeenCalledWith("work:echo-comment", { expire: 0 });
    expect(cacheMocks.revalidateTag).toHaveBeenCalledWith("salon:folios", { expire: 0 });
    expect(cacheMocks.revalidateTag).toHaveBeenCalledTimes(2);
    const gone = await db.client.execute({
      sql: "SELECT COUNT(*) AS count FROM comments WHERE id = ?",
      args: [commentId],
    });
    expect(Number(gone.rows[0]?.["count"] ?? 0)).toBe(0);

    cacheMocks.revalidateTag.mockClear();
    const otherCookie = await sessionCookie(otherId);
    // Another user's comment reached through its real public ref: the ref
    // resolves, ownership refuses, and neither tag may be invalidated.
    const foreignId = await seedComment(db.client, { workId, userId, displayName: "回声" });
    const foreignRef = publicRef(foreignId);
    const forbidden = await commentDELETE(
      new Request(`https://example.test/api/works/echo-comment/comments/${foreignRef}`, {
        method: "DELETE",
        headers: { cookie: otherCookie },
      }),
      { params: Promise.resolve({ slug: "echo-comment", commentId: foreignRef }) },
    );
    expect(forbidden.status).toBe(403);
    expect(cacheMocks.revalidateTag).not.toHaveBeenCalled();
    const survived = await db.client.execute({
      sql: "SELECT COUNT(*) AS count FROM comments WHERE id = ?",
      args: [foreignId],
    });
    expect(Number(survived.rows[0]?.["count"] ?? 0)).toBe(1);
  });
});

describe("pending tag registration", () => {
  it("queues exactly the work page and FOLIOS tags for a work mark", async () => {
    const userId = await seedUser(db.client, { username: "pending-mark-reader" });
    await seedWork(db.client, { slug: "pending-mark", visibility: "published" });

    const result = await upsertWorkMark(db.client, {
      actor: actorFor(userId, "pending-mark-reader"),
      rawInput: markBody("pending-mark", { liked: true, readStatus: "reading" }),
      now: new Date(P2_NOW),
    });
    expect(result.ok).toBe(true);

    const pending = await loadPendingTags(db.client);
    expect(pending).toHaveLength(2);
    expect(pending).toContain(cacheTag.work("pending-mark"));
    expect(pending).toContain(cacheTag.salon("folios"));
    expect([...pending].sort()).toEqual(
      [cacheTag.salon("folios"), cacheTag.work("pending-mark")].sort(),
    );
  });

  it("leaves the pending queue untouched for a reading-book mark", async () => {
    const userId = await seedUser(db.client, { username: "pending-book-reader" });
    await seedReadingBook(db.client, {
      slug: "pending-book",
      status: "active",
      uploadedById: userId,
    });
    await mergePendingTags(db.client, [cacheTag.home()]);
    const before = await loadPendingTags(db.client);

    const result = await upsertWorkMark(db.client, {
      actor: actorFor(userId, "pending-book-reader"),
      rawInput: markBody("pending-book", {
        targetType: "reading_book",
        liked: true,
        readStatus: "wish",
      }),
      now: new Date(P2_NOW),
    });
    expect(result.ok).toBe(true);
    // A reading-book mark has no work page or FOLIOS echo: no tag is queued and
    // the existing queue is not rewritten.
    expect(await loadPendingTags(db.client)).toEqual(before);
    expect(await countRows(db.client, "work_marks", "user_id = ?", [userId])).toBe(1);
  });

  it("queues the work page and FOLIOS tags when a comment is created", async () => {
    const userId = await seedUser(db.client, { username: "pending-commenter" });
    await seedWork(db.client, { slug: "pending-comment", visibility: "published" });

    const result = await createWorkComment(db.client, {
      actor: actorFor(userId, "pending-commenter"),
      rawInput: {
        workSlug: "pending-comment",
        parentCommentRef: null,
        authorSlug: null,
        asAnonymousWorkAuthor: false,
        contentMarkdown: "记号与评论的失效登记",
      },
      now: new Date(P2_NOW),
    });
    expect(result.ok).toBe(true);

    const pending = await loadPendingTags(db.client);
    expect(pending).toHaveLength(2);
    expect(pending).toContain(cacheTag.work("pending-comment"));
    expect(pending).toContain(cacheTag.salon("folios"));
  });
});

describe("route-level pending tag failures", () => {
  // t31-F1: the 503 paths are observable through the routes too — no cache tag
  // may be refreshed and no row may be written, not merely "the service returned 503".
  it("answers 503 pending_tags_capacity on the comment route with no refresh and no queue write", async () => {
    const userId = await seedUser(db.client, { username: "route-capacity-commenter" });
    await seedWork(db.client, { slug: "route-capacity-comment", visibility: "published" });
    const cookie = await sessionCookie(userId);
    vi.mocked(getDatabase).mockResolvedValue(db);
    const bulk = await fillPendingTagQueue("route-capacity-bulk");
    cacheMocks.revalidateTag.mockClear();

    const response = await commentsPOST(
      jsonRequest(
        "https://example.test/api/works/route-capacity-comment/comments",
        commentBody("route-capacity-comment", { contentMarkdown: "路由容量上限" }),
        { headers: { cookie } },
      ),
      { params: Promise.resolve({ slug: "route-capacity-comment" }) },
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "pending_tags_capacity" });
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await countRows(db.client, "comments", "content_html = ?", ["路由容量上限"])).toBe(0);
    expect(cacheMocks.revalidateTag).not.toHaveBeenCalled();

    const pending = await loadPendingTags(db.client);
    expect(pending).toEqual(bulk);
    expect(pending).not.toContain(cacheTag.work("route-capacity-comment"));
    expect(pending).not.toContain(cacheTag.salon("folios"));
  });

  it("answers 503 pending_tags_unavailable on the mark route and writes no row", async () => {
    const userId = await seedUser(db.client, { username: "route-unavailable-marker" });
    await seedWork(db.client, { slug: "route-unavailable-mark", visibility: "published" });
    const cookie = await sessionCookie(userId);
    vi.mocked(getDatabase).mockResolvedValue(db);
    await mergePendingTags(db.client, [cacheTag.home()]);
    const before = await loadPendingTags(db.client);
    cacheMocks.revalidateTag.mockClear();
    await db.client.execute(
      `CREATE TRIGGER fixture_route_pending_tags_abort
       BEFORE INSERT ON site_settings
       WHEN NEW.key = 'cache.pending_tags'
       BEGIN SELECT RAISE(ABORT, 'fixture pending tag write failure'); END`,
    );

    try {
      const response = await markPOST(
        jsonRequest(
          "https://example.test/api/works/route-unavailable-mark/mark",
          markBody("route-unavailable-mark", { liked: true, readStatus: "reading" }),
          { headers: { cookie } },
        ),
        { params: Promise.resolve({ slug: "route-unavailable-mark" }) },
      );

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: "pending_tags_unavailable" });
      expect(await countRows(db.client, "work_marks", "user_id = ?", [userId])).toBe(0);
      expect(cacheMocks.revalidateTag).not.toHaveBeenCalled();
    } finally {
      await db.client.execute("DROP TRIGGER fixture_route_pending_tags_abort");
    }
    // The aborted queue write left the previous queue as it was.
    expect(await loadPendingTags(db.client)).toEqual(before);
  });
});
