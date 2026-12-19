/**
 * P6 · 08 — MT-P6-05 salon write paths (create / update / delete posts and replies).
 *
 * Each test opens a fresh `:memory:` database migrated with the real schema, then
 * drives the public server functions exactly like a route handler would. The
 * assertions read the persisted rows, not the return DTOs, so a passing test
 * proves what would actually be stored.
 */
import { describe, expect, it } from "vitest";

import type { SessionActor } from "../apps/web/src/server/auth/session.js";
import {
  SALON_EDIT_WINDOW_MS,
  SALON_REPLY_MAX_LENGTH,
  createSalonPost,
  createSalonReply,
  deleteSalonPost,
  deleteSalonReply,
  updateSalonPost,
} from "../apps/web/src/server/salon/write.js";
import {
  createP2Database,
  seedAuthor,
  seedSalonPost,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db.js";

type Db = import("../packages/db/src/client").LibsqlClient;

const NOW = new Date("2026-12-01T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();

const MINUTE = 60 * 1000;

interface Fixture {
  readonly db: Db;
  readonly owner: SessionActor;
  readonly other: SessionActor;
  readonly admin: SessionActor;
  readonly ownerAuthorId: string;
  readonly ownerAuthorSlug: string;
  readonly foreignAuthorSlug: string;
  readonly openWorkId: string;
  readonly openWorkSlug: string;
  readonly secondWorkId: string;
  readonly secondWorkSlug: string;
  readonly secondWorkTitle: string;
  readonly blindWorkId: string;
  readonly blindWorkSlug: string;
}

function actor(
  id: string,
  username: string,
  role: SessionActor["role"] = "member",
  status: SessionActor["status"] = "active",
): SessionActor {
  return { id, username, role, status };
}

async function setup(): Promise<Fixture> {
  const { client: db } = await createP2Database();
  const ownerId = await seedUser(db, { username: "沙龙主笔", profileNickname: "沙龙主笔" });
  const otherId = await seedUser(db, { username: "路人甲", profileNickname: "路人甲" });
  const adminId = await seedUser(db, { username: "站长", profileNickname: "站长", role: "admin" });

  const ownerAuthorId = await seedAuthor(db, {
    slug: "pen-owner",
    displayName: "认领笔名",
    claimedByUserId: ownerId,
  });
  await seedAuthor(db, {
    slug: "pen-foreign",
    displayName: "他人笔名",
    claimedByUserId: otherId,
  });

  const openWorkId = await seedWork(db, {
    slug: "w-open",
    title: "公开之章",
    visibility: "published",
  });
  await seedWorkAuthor(db, { workId: openWorkId, authorId: ownerAuthorId, isRevealed: 1 });

  const secondWorkId = await seedWork(db, {
    slug: "w-second",
    title: "第二篇",
    visibility: "published",
  });
  await seedWorkAuthor(db, { workId: secondWorkId, authorId: ownerAuthorId, isRevealed: 1 });

  const blindWorkId = await seedWork(db, {
    slug: "w-blind",
    title: "未揭面之章",
    visibility: "published",
  });
  await seedWorkAuthor(db, {
    workId: blindWorkId,
    authorId: ownerAuthorId,
    isRevealed: 0,
    stageAliasCode: "夜航",
  });

  return {
    db,
    owner: actor(ownerId, "沙龙主笔", "member"),
    other: actor(otherId, "路人甲", "member"),
    admin: actor(adminId, "站长", "admin"),
    ownerAuthorId,
    ownerAuthorSlug: "pen-owner",
    foreignAuthorSlug: "pen-foreign",
    openWorkId,
    openWorkSlug: "w-open",
    secondWorkId,
    secondWorkSlug: "w-second",
    secondWorkTitle: "第二篇",
    blindWorkId,
    blindWorkSlug: "w-blind",
  };
}

function postInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    channel: "notes",
    authorSlug: null,
    prefixTag: null,
    title: null,
    bodyMarkdown: "一则手记",
    visibility: "public",
    quoteSource: null,
    ...overrides,
  };
}

async function readPost(db: Db, id: string): Promise<Record<string, unknown> | null> {
  const result = await db.execute({
    sql: "SELECT * FROM salon_posts WHERE id = ? LIMIT 1",
    args: [id],
  });
  return result.rows[0] ?? null;
}

async function readReply(db: Db, id: string): Promise<Record<string, unknown> | null> {
  const result = await db.execute({
    sql: "SELECT * FROM salon_replies WHERE id = ? LIMIT 1",
    args: [id],
  });
  return result.rows[0] ?? null;
}

async function countRows(
  db: Db,
  table: string,
  where = "1 = 1",
  args: string[] = [],
): Promise<number> {
  const result = await db.execute({
    sql: `SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`,
    args,
  });
  return Number(result.rows[0]?.["n"] ?? 0);
}

function parsedRefs(raw: unknown): string[] {
  return JSON.parse(String(raw ?? "[]")) as string[];
}

/** A minimal but real salon row with a book-chapter quote snapshot. */
async function seedPostWithBookQuote(db: Db, userId: string, createdAt: string): Promise<string> {
  const id = "post-book-quote";
  await db.execute({
    sql: `INSERT INTO salon_posts
            (id, user_id, author_id, display_name, prefix_tag, channel,
             referenced_work_ids_json, proposal_status, title, body_markdown, body_html,
             source_work_id, source_ref_json, visibility, is_pinned, is_collapsed,
             collapsed_reason, replies_count, deleted_at, updated_at, last_activity_at, created_at)
          VALUES (?, ?, NULL, ?, NULL, 'threads', '[]', NULL, ?, ?, ?, NULL, ?, 'members_only',
                  0, 0, NULL, 0, NULL, NULL, ?, ?)`,
    args: [
      id,
      userId,
      "读书人",
      "共读摘句",
      "共读摘句",
      "<p>共读摘句</p>",
      JSON.stringify({
        targetType: "book_chapter",
        bookId: "book-1",
        bookSlug: "book-1",
        chapterIndex: 2,
        quoteText: "共读引文",
      }),
      createdAt,
      createdAt,
    ],
  });
  return id;
}

describe("salon write constants", () => {
  it("编辑窗口固定为 30 分钟、回复上限 4000 字", () => {
    expect(SALON_EDIT_WINDOW_MS).toBe(30 * 60 * 1000);
    expect(SALON_REPLY_MAX_LENGTH).toBe(4000);
  });
});

describe("createSalonPost", () => {
  it("THREADS 缺标题返回 400 invalid_input", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({ channel: "threads", title: null }),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(400);
    expect(result.code).toBe("invalid_input");
    expect(result.retryAfterSeconds).toBeNull();
    expect(await countRows(f.db, "salon_posts")).toBe(0);
  });

  it("THREADS 纯空白标题返回 400 invalid_input", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({ channel: "threads", title: "   " }),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(400);
    expect(result.code).toBe("invalid_input");
  });

  it("NOTES 无标题可发布，写入计数与活跃时间初值", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({ channel: "notes", title: null, bodyMarkdown: "今天读到一段好句子。" }),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.postRef).toBe(result.postId);

    const row = await readPost(f.db, result.postId);
    expect(row).not.toBeNull();
    expect(row?.["channel"]).toBe("notes");
    expect(row?.["title"]).toBeNull();
    expect(row?.["display_name"]).toBe("沙龙主笔");
    expect(row?.["author_id"]).toBeNull();
    expect(row?.["visibility"]).toBe("public");
    expect(Number(row?.["replies_count"])).toBe(0);
    expect(row?.["updated_at"]).toBeNull();
    expect(row?.["deleted_at"]).toBeNull();
    expect(row?.["created_at"]).toBe(NOW_ISO);
    expect(row?.["last_activity_at"]).toBe(NOW_ISO);
    expect(row?.["body_markdown"]).toBe("今天读到一段好句子。");
    expect(String(row?.["body_html"]).length).toBeGreaterThan(0);
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([]);
  });

  it("三种引用语法按首次出现顺序去重落库", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        bodyMarkdown: `谈谈 @${f.openWorkSlug}，再看 [[${f.secondWorkTitle}]]，还有 /works/${f.blindWorkSlug}。重复 @${f.openWorkSlug} 不算新条目。`,
      }),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const row = await readPost(f.db, result.postId);
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([
      f.openWorkId,
      f.secondWorkId,
      f.blindWorkId,
    ]);
  });

  it("单引文写入 source_work_id 与 §1.3 source_ref_json 形状", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        bodyMarkdown: "月光落在窗沿。",
        quoteSource: {
          targetType: "work",
          slug: f.openWorkSlug,
          quoteText: "月光落在窗沿。",
        },
      }),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const row = await readPost(f.db, result.postId);
    expect(row?.["source_work_id"]).toBe(f.openWorkId);
    const source = JSON.parse(String(row?.["source_ref_json"])) as Record<string, unknown>;
    expect(source["targetType"]).toBe("work");
    expect(source["workId"]).toBe(f.openWorkId);
    expect(source["slug"]).toBe(f.openWorkSlug);
    expect(source["chapterIndex"]).toBeNull();
    expect(source["quoteText"]).toBe("月光落在窗沿。");
  });

  it("正文引用两篇但只有一条引文时，referenced 保留两篇、source_work_id 只写引文那篇", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        bodyMarkdown: `@${f.openWorkSlug} 与 [[${f.secondWorkTitle}]]`,
        quoteSource: {
          targetType: "work",
          slug: f.secondWorkSlug,
          quoteText: "第二篇里的一句话",
        },
      }),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const row = await readPost(f.db, result.postId);
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([
      f.openWorkId,
      f.secondWorkId,
    ]);
    expect(row?.["source_work_id"]).toBe(f.secondWorkId);
    const source = JSON.parse(String(row?.["source_ref_json"])) as Record<string, unknown>;
    expect(source["workId"]).toBe(f.secondWorkId);
  });

  it("public 帖引用未揭面作品引文返回 403 且不落库", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        visibility: "public",
        bodyMarkdown: "这段还没揭面。",
        quoteSource: {
          targetType: "work",
          slug: f.blindWorkSlug,
          quoteText: "被藏起的句子",
        },
      }),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("blind_work_public_quote_blocked");
    expect(await countRows(f.db, "salon_posts")).toBe(0);
  });

  it("members_only 帖引用未揭面作品成功且不泄漏真实署名", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        visibility: "members_only",
        bodyMarkdown: "这段只在室内说。",
        quoteSource: {
          targetType: "work",
          slug: f.blindWorkSlug,
          quoteText: "被藏起的句子",
        },
      }),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const row = await readPost(f.db, result.postId);
    expect(row?.["visibility"]).toBe("members_only");
    expect(row?.["source_work_id"]).toBe(f.blindWorkId);
    const source = JSON.parse(String(row?.["source_ref_json"])) as Record<string, unknown>;
    expect(source["targetType"]).toBe("work");
    expect(source["workId"]).toBe(f.blindWorkId);
    expect(source["quoteText"]).toBe("被藏起的句子");

    // 匿名称谓：任何落库快照都不得出现未揭面笔名的真实 display_name。
    const snapshot = JSON.stringify(source);
    expect(snapshot).not.toContain("认领笔名");
    const storedDisplay =
      source["displayName"] ?? source["displayNameOverride"] ?? source["authorDisplayName"];
    if (storedDisplay !== undefined && storedDisplay !== null) {
      expect(["夜航", "匿名"]).toContain(String(storedDisplay));
    }
  });

  it("members_only 帖不泄漏未揭面真名（无自有未揭面 credit 时为匿名）", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.other,
      rawInput: postInput({
        visibility: "members_only",
        bodyMarkdown: "我在别处看来的句子。",
        quoteSource: {
          targetType: "work",
          slug: f.blindWorkSlug,
          quoteText: "被藏起的句子",
        },
      }),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const row = await readPost(f.db, result.postId);
    const snapshot = String(row?.["source_ref_json"]);
    expect(snapshot).not.toContain("认领笔名");
    expect(snapshot).not.toContain("夜航");
  });

  it("非本人认领的 authorSlug 返回 403 author_not_owned", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({ authorSlug: f.foreignAuthorSlug }),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("author_not_owned");
    expect(await countRows(f.db, "salon_posts")).toBe(0);
  });

  it("本人认领的 authorSlug 以笔名署名并写 author_id", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        authorSlug: f.ownerAuthorSlug,
        bodyMarkdown: `谈谈 @${f.openWorkSlug} 的句式。`,
      }),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const row = await readPost(f.db, result.postId);
    expect(row?.["author_id"]).toBe(f.ownerAuthorId);
    expect(row?.["display_name"]).toBe("认领笔名");
  });

  it("认领的笔名未被本帖引用任何作品 → 403 author_not_owned 且不落库", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        authorSlug: f.ownerAuthorSlug,
        bodyMarkdown: "没有引用任何作品的一段话。",
      }),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("author_not_owned");
    expect(await countRows(f.db, "salon_posts")).toBe(0);
  });

  it("同一用户第 11 次发帖返回 429 与 retryAfterSeconds", async () => {
    const f = await setup();
    for (let i = 0; i < 10; i += 1) {
      const result = await createSalonPost(f.db, {
        actor: f.owner,
        rawInput: postInput({ bodyMarkdown: `第 ${i + 1} 帖` }),
        now: NOW,
      });
      expect(result.ok).toBe(true);
    }
    const blocked = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({ bodyMarkdown: "第 11 帖" }),
      now: NOW,
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.status).toBe(429);
    expect(blocked.code).toBe("rate_limited");
    expect(blocked.retryAfterSeconds).not.toBeNull();
    expect(blocked.retryAfterSeconds ?? 0).toBeGreaterThan(0);
    expect(await countRows(f.db, "salon_posts")).toBe(10);
  });

  it("suspended 用户不能发 members_only 帖（403 forbidden）", async () => {
    const f = await setup();
    const suspended = actor(f.owner.id, f.owner.username, "member", "suspended");
    const result = await createSalonPost(f.db, {
      actor: suspended,
      rawInput: postInput({ visibility: "members_only" }),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("forbidden");
  });

  it("XSS 被清洗且 %%黑幕%% 保留", async () => {
    const f = await setup();
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        bodyMarkdown:
          '<script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">点我</a>%%藏起来的话%%',
      }),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const row = await readPost(f.db, result.postId);
    const html = String(row?.["body_html"]);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("ps-block-heimu");
    expect(html).toContain("藏起来的话");
  });
});

describe("updateSalonPost", () => {
  async function createThread(f: Fixture): Promise<string> {
    const result = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        channel: "threads",
        title: "旧标题",
        bodyMarkdown: `关联 @${f.openWorkSlug}`,
      }),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`create failed: ${result.code}`);
    return result.postId;
  }

  it("29 分钟内作者可编辑，引用重新解析、updated_at 写入", async () => {
    const f = await setup();
    const postId = await createThread(f);
    const editedAt = new Date(NOW.getTime() + 29 * MINUTE);
    const result = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({
        channel: "threads",
        title: "新标题",
        bodyMarkdown: `改引 [[${f.secondWorkTitle}]]`,
      }),
      now: editedAt,
    });
    expect(result).toStrictEqual({ ok: true, postId });

    const row = await readPost(f.db, postId);
    expect(row?.["title"]).toBe("新标题");
    expect(row?.["body_markdown"]).toBe(`改引 [[${f.secondWorkTitle}]]`);
    expect(row?.["updated_at"]).toBe(editedAt.toISOString());
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([f.secondWorkId]);
    expect(row?.["created_at"]).toBe(NOW_ISO);
  });

  it("恰好 30 分钟仍可编辑", async () => {
    const f = await setup();
    const postId = await createThread(f);
    const result = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({ channel: "threads", title: "卡点标题" }),
      now: new Date(NOW.getTime() + SALON_EDIT_WINDOW_MS),
    });
    expect(result.ok).toBe(true);
  });

  it("30 分钟 + 1ms 返回 403 edit_window_expired", async () => {
    const f = await setup();
    const postId = await createThread(f);
    const result = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({ channel: "threads", title: "太晚" }),
      now: new Date(NOW.getTime() + SALON_EDIT_WINDOW_MS + 1),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("edit_window_expired");
  });

  it("31 分钟返回 403 edit_window_expired", async () => {
    const f = await setup();
    const postId = await createThread(f);
    const result = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({ channel: "threads", title: "更晚" }),
      now: new Date(NOW.getTime() + 31 * MINUTE),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("edit_window_expired");
  });

  it("他人编辑返回 403 forbidden", async () => {
    const f = await setup();
    const postId = await createThread(f);
    const result = await updateSalonPost(f.db, {
      actor: f.other,
      postId,
      rawInput: postInput({ channel: "threads", title: "越权" }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("forbidden");
  });

  it("admin 也不能编辑他人帖子", async () => {
    const f = await setup();
    const postId = await createThread(f);
    const result = await updateSalonPost(f.db, {
      actor: f.admin,
      postId,
      rawInput: postInput({ channel: "threads", title: "管理编辑" }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("forbidden");
  });

  it("channel 不可变，改动返回 400 invalid_input", async () => {
    const f = await setup();
    const postId = await createThread(f);
    const result = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({ channel: "notes", title: "换频道" }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(400);
    expect(result.code).toBe("invalid_input");
  });

  it("members_only 共读引文帖子改为 public 返回 403 reading_book_public_quote_blocked", async () => {
    const f = await setup();
    const postId = await seedPostWithBookQuote(f.db, f.owner.id, NOW_ISO);
    const result = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({ channel: "threads", title: "共读摘句", visibility: "public" }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("reading_book_public_quote_blocked");
    const row = await readPost(f.db, postId);
    expect(row?.["visibility"]).toBe("members_only");
  });

  it("members_only 盲引文帖改为 public 且未重发 quoteSource 仍 403", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        visibility: "members_only",
        bodyMarkdown: "室内说的话。",
        quoteSource: {
          targetType: "work",
          slug: f.blindWorkSlug,
          quoteText: "被藏起的句子",
        },
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const rawInput = postInput({ visibility: "public" });
    delete rawInput["quoteSource"];
    const result = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput,
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(result.code).toBe("blind_work_public_quote_blocked");

    const row = await readPost(f.db, created.postId);
    expect(row?.["visibility"]).toBe("members_only");
  });

  it("members_only 盲引文帖显式撤销引文后可改为 public", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        visibility: "members_only",
        bodyMarkdown: "先室内，后公开。",
        quoteSource: {
          targetType: "work",
          slug: f.blindWorkSlug,
          quoteText: "被藏起的句子",
        },
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const result = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInput({
        visibility: "public",
        bodyMarkdown: "先室内，后公开。",
        quoteSource: null,
      }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(result).toStrictEqual({ ok: true, postId: created.postId });

    const row = await readPost(f.db, created.postId);
    expect(row?.["visibility"]).toBe("public");
    expect(row?.["source_work_id"]).toBeNull();
    expect(row?.["source_ref_json"]).toBeNull();
  });

  it("已删除帖子编辑返回 404 post_not_found", async () => {
    const f = await setup();
    const postId = await createThread(f);
    const deleted = await deleteSalonPost(f.db, { actor: f.owner, postId, now: NOW });
    expect(deleted.ok).toBe(true);
    const result = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({ channel: "threads", title: "回魂" }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(404);
    expect(result.code).toBe("post_not_found");
  });
});

it("F1 回归：盲引帖仅改正文时保留阶段代称与 author_id", async () => {
  const f = await setup();
  const created = await createSalonPost(f.db, {
    actor: f.owner,
    rawInput: postInput({
      visibility: "members_only",
      authorSlug: f.ownerAuthorSlug,
      bodyMarkdown: "先引一句。",
      quoteSource: {
        targetType: "work",
        slug: f.blindWorkSlug,
        quoteText: "被藏起的句子",
      },
    }),
    now: NOW,
  });
  expect(created.ok).toBe(true);
  if (!created.ok) return;

  const before = await readPost(f.db, created.postId);
  expect(before?.["display_name"]).toBe("夜航");
  expect(before?.["author_id"]).toBe(f.ownerAuthorId);

  const editInput = postInput({
    visibility: "members_only",
    authorSlug: null,
    bodyMarkdown: "改后的正文，仍只谈室内。",
  });
  delete editInput["quoteSource"];
  const edited = await updateSalonPost(f.db, {
    actor: f.owner,
    postId: created.postId,
    rawInput: editInput,
    now: new Date(NOW.getTime() + MINUTE),
  });
  expect(edited.ok).toBe(true);

  const after = await readPost(f.db, created.postId);
  expect(after?.["display_name"]).toBe("夜航");
  expect(after?.["author_id"]).toBe(f.ownerAuthorId);
  expect(after?.["source_work_id"]).toBe(f.blindWorkId);
  expect(after?.["source_ref_json"]).not.toBeNull();
});

it("F1 回归：显式撤销引文后署名回退登录用户名", async () => {
  const f = await setup();
  const created = await createSalonPost(f.db, {
    actor: f.owner,
    rawInput: postInput({
      visibility: "members_only",
      bodyMarkdown: "先室内，后公开。",
      quoteSource: {
        targetType: "work",
        slug: f.blindWorkSlug,
        quoteText: "被藏起的句子",
      },
    }),
    now: NOW,
  });
  expect(created.ok).toBe(true);
  if (!created.ok) return;
  expect((await readPost(f.db, created.postId))?.["display_name"]).toBe("夜航");

  const edited = await updateSalonPost(f.db, {
    actor: f.owner,
    postId: created.postId,
    rawInput: postInput({
      visibility: "members_only",
      bodyMarkdown: "只留自己的话。",
      quoteSource: null,
    }),
    now: new Date(NOW.getTime() + MINUTE),
  });
  expect(edited.ok).toBe(true);

  const after = await readPost(f.db, created.postId);
  expect(after?.["display_name"]).toBe("沙龙主笔");
  expect(after?.["author_id"]).toBeNull();
  expect(after?.["source_work_id"]).toBeNull();
  expect(after?.["source_ref_json"]).toBeNull();
});

it("F1 回归：编辑时显式 authorSlug 覆盖盲引阶段代称", async () => {
  const f = await setup();
  const created = await createSalonPost(f.db, {
    actor: f.owner,
    rawInput: postInput({
      visibility: "members_only",
      bodyMarkdown: "先匿名，后认领。",
      quoteSource: {
        targetType: "work",
        slug: f.blindWorkSlug,
        quoteText: "被藏起的句子",
      },
    }),
    now: NOW,
  });
  expect(created.ok).toBe(true);
  if (!created.ok) return;

  const editInput = postInput({
    visibility: "members_only",
    authorSlug: f.ownerAuthorSlug,
    bodyMarkdown: "认领后再改。",
  });
  delete editInput["quoteSource"];
  const edited = await updateSalonPost(f.db, {
    actor: f.owner,
    postId: created.postId,
    rawInput: editInput,
    now: new Date(NOW.getTime() + MINUTE),
  });
  expect(edited.ok).toBe(true);

  const after = await readPost(f.db, created.postId);
  expect(after?.["display_name"]).toBe("认领笔名");
  expect(after?.["author_id"]).toBe(f.ownerAuthorId);
  expect(after?.["source_work_id"]).toBe(f.blindWorkId);
});

describe("deleteSalonPost", () => {
  it("无回复硬删，行被物理移除", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, { userId: f.owner.id, createdAt: NOW_ISO });
    const result = await deleteSalonPost(f.db, { actor: f.owner, postId, now: NOW });
    expect(result).toStrictEqual({ ok: true, mode: "hard" });
    expect(await readPost(f.db, postId)).toBeNull();
  });

  it("有回复软删占位：保留计数、清空标题正文与引文", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.owner.id,
      channel: "threads",
      title: "会被折叠",
      bodyHtml: "<p>正文</p>",
      referencedWorkIds: [f.openWorkId],
      createdAt: NOW_ISO,
    });
    await f.db.execute({
      sql: "UPDATE salon_posts SET replies_count = 1, source_work_id = ?, source_ref_json = ? WHERE id = ?",
      args: [f.openWorkId, JSON.stringify({ targetType: "work" }), postId],
    });
    const deleteAt = new Date(NOW.getTime() + 5 * MINUTE);
    const result = await deleteSalonPost(f.db, { actor: f.owner, postId, now: deleteAt });
    expect(result).toStrictEqual({ ok: true, mode: "soft" });

    const row = await readPost(f.db, postId);
    expect(row?.["deleted_at"]).toBe(deleteAt.toISOString());
    expect(Number(row?.["is_collapsed"])).toBe(1);
    expect(row?.["collapsed_reason"]).toBe("deleted");
    expect(row?.["title"]).toBeNull();
    expect(row?.["body_markdown"]).toBe("");
    expect(row?.["body_html"]).toBe("");
    expect(row?.["source_work_id"]).toBeNull();
    expect(row?.["source_ref_json"]).toBeNull();
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([]);
    expect(Number(row?.["replies_count"])).toBe(1);
  });

  it("重复软删幂等返回 mode:soft", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.owner.id,
      lastActivityAt: NOW_ISO,
      createdAt: NOW_ISO,
    });
    await f.db.execute({
      sql: "UPDATE salon_posts SET replies_count = 1 WHERE id = ?",
      args: [postId],
    });
    const first = await deleteSalonPost(f.db, { actor: f.owner, postId, now: NOW });
    const second = await deleteSalonPost(f.db, {
      actor: f.owner,
      postId,
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(first).toStrictEqual({ ok: true, mode: "soft" });
    expect(second).toStrictEqual({ ok: true, mode: "soft" });
  });

  it("admin 可删除他人帖子；普通他人 403 forbidden", async () => {
    const f = await setup();
    const first = await seedSalonPost(f.db, { userId: f.owner.id, createdAt: NOW_ISO });
    const second = await seedSalonPost(f.db, { userId: f.owner.id, createdAt: NOW_ISO });

    const forbidden = await deleteSalonPost(f.db, { actor: f.other, postId: first, now: NOW });
    expect(forbidden.ok).toBe(false);
    if (forbidden.ok) return;
    expect(forbidden.status).toBe(403);
    expect(forbidden.code).toBe("forbidden");

    const ok = await deleteSalonPost(f.db, { actor: f.admin, postId: first, now: NOW });
    expect(ok).toStrictEqual({ ok: true, mode: "hard" });
    expect(await readPost(f.db, first)).toBeNull();
    expect(await readPost(f.db, second)).not.toBeNull();
  });

  it("不存在的帖子返回 404 post_not_found", async () => {
    const f = await setup();
    const result = await deleteSalonPost(f.db, { actor: f.owner, postId: "missing", now: NOW });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(404);
    expect(result.code).toBe("post_not_found");
  });
});

it("F3 回归：硬删帖子清理其全部通知，不触碰其他帖子", async () => {
  const f = await setup();
  const first = await seedSalonPost(f.db, { userId: f.owner.id, createdAt: NOW_ISO });
  const second = await seedSalonPost(f.db, { userId: f.owner.id, createdAt: NOW_ISO });
  for (const postId of [first, second]) {
    await f.db.execute({
      sql: `INSERT INTO notifications
                (id, recipient_user_id, type, actor_display, target_type, target_id, target_url, excerpt, created_at)
              VALUES (?, ?, 'salon_replied', '路人甲', 'salon_post', ?, ?, '摘要', ?)`,
      args: [`notif-${postId}`, f.owner.id, postId, `/salon/threads/${postId}`, NOW_ISO],
    });
  }
  expect(await countRows(f.db, "notifications", "target_id = ?", [first])).toBe(1);
  expect(await countRows(f.db, "notifications", "target_id = ?", [second])).toBe(1);

  const deleted = await deleteSalonPost(f.db, { actor: f.owner, postId: first, now: NOW });
  expect(deleted).toStrictEqual({ ok: true, mode: "hard" });
  expect(await countRows(f.db, "notifications", "target_id = ?", [first])).toBe(0);
  expect(await countRows(f.db, "notifications", "target_id = ?", [second])).toBe(1);
});

it("F3 回归：软删帖子保留占位与通知", async () => {
  const f = await setup();
  const postId = await seedSalonPost(f.db, {
    userId: f.owner.id,
    channel: "threads",
    title: "软删讨论帖",
    createdAt: NOW_ISO,
  });
  const replied = await createSalonReply(f.db, {
    actor: f.other,
    postId,
    rawInput: { contentMarkdown: "留一楼再删帖。" },
    now: new Date(NOW.getTime() + MINUTE),
  });
  expect(replied.ok).toBe(true);
  expect(await countRows(f.db, "notifications", "target_id = ?", [postId])).toBe(1);

  const deleted = await deleteSalonPost(f.db, {
    actor: f.owner,
    postId,
    now: new Date(NOW.getTime() + 2 * MINUTE),
  });
  expect(deleted).toStrictEqual({ ok: true, mode: "soft" });
  const row = await readPost(f.db, postId);
  expect(row?.["deleted_at"]).not.toBeNull();
  expect(await countRows(f.db, "notifications", "target_id = ?", [postId])).toBe(1);
});

describe("createSalonReply", () => {
  async function seedThread(f: Fixture): Promise<string> {
    return seedSalonPost(f.db, {
      userId: f.owner.id,
      channel: "threads",
      title: "讨论帖",
      createdAt: NOW_ISO,
    });
  }

  it("回复写入内容、计数 +1 与 last_activity_at 更新", async () => {
    const f = await setup();
    const postId = await seedThread(f);
    const replyAt = new Date(NOW.getTime() + 60 * MINUTE);
    const result = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "我也这么觉得。" },
      now: replyAt,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const reply = await readReply(f.db, result.replyId);
    expect(reply?.["post_id"]).toBe(postId);
    expect(reply?.["user_id"]).toBe(f.other.id);
    expect(reply?.["display_name"]).toBe("路人甲");
    expect(reply?.["content_html"]).toContain("我也这么觉得");
    expect(reply?.["created_at"]).toBe(replyAt.toISOString());

    const post = await readPost(f.db, postId);
    expect(Number(post?.["replies_count"])).toBe(1);
    expect(post?.["last_activity_at"]).toBe(replyAt.toISOString());
  });

  it("自回复不产生通知", async () => {
    const f = await setup();
    const postId = await seedThread(f);
    const result = await createSalonReply(f.db, {
      actor: f.owner,
      postId,
      rawInput: { contentMarkdown: "补充一句。" },
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(result.ok).toBe(true);
    expect(await countRows(f.db, "notifications", "type = 'salon_replied'")).toBe(0);
  });

  it("他回复在事务内产生通知，target_url 指向帖子", async () => {
    const f = await setup();
    const postId = await seedThread(f);
    const result = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "多谢这篇手记，我也有同感。" },
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const notifications = await f.db.execute({
      sql: "SELECT * FROM notifications WHERE type = 'salon_replied'",
      args: [],
    });
    expect(notifications.rows.length).toBe(1);
    const row = notifications.rows[0] as Record<string, unknown> | undefined;
    expect(row).toBeDefined();
    if (!row) return;
    expect(row["recipient_user_id"]).toBe(f.owner.id);
    expect(row["target_type"]).toBe("salon_post");
    expect(row["target_id"]).toBe(postId);
    expect(row["target_url"]).toBe(`/salon/threads/${postId}`);
    expect(String(row["excerpt"]).length).toBeLessThanOrEqual(100);
    expect(String(row["excerpt"])).toContain("多谢这篇手记");
  });

  it(`回复超过 ${SALON_REPLY_MAX_LENGTH} 字返回 400 invalid_input`, async () => {
    const f = await setup();
    const postId = await seedThread(f);
    const result = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "啊".repeat(SALON_REPLY_MAX_LENGTH + 1) },
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(400);
    expect(result.code).toBe("invalid_input");
    expect(await countRows(f.db, "salon_replies")).toBe(0);
  });

  it("回复恰好 4000 字通过", async () => {
    const f = await setup();
    const postId = await seedThread(f);
    const result = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "啊".repeat(SALON_REPLY_MAX_LENGTH) },
      now: NOW,
    });
    expect(result.ok).toBe(true);
  });

  it("空回复返回 400 invalid_input", async () => {
    const f = await setup();
    const postId = await seedThread(f);
    const result = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "" },
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(400);
    expect(result.code).toBe("invalid_input");
  });

  it("已软删帖子不可回复（404 post_not_found）", async () => {
    const f = await setup();
    const postId = await seedThread(f);
    await f.db.execute({
      sql: "UPDATE salon_posts SET replies_count = 1 WHERE id = ?",
      args: [postId],
    });
    const deleted = await deleteSalonPost(f.db, { actor: f.owner, postId, now: NOW });
    expect(deleted.ok).toBe(true);
    const result = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "还能说话吗？" },
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(404);
    expect(result.code).toBe("post_not_found");
  });

  it("XSS 回复被清洗", async () => {
    const f = await setup();
    const postId = await seedThread(f);
    const result = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: {
        contentMarkdown: '<iframe src="https://evil.test"></iframe><b onmouseover="x()">粗</b>',
      },
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const reply = await readReply(f.db, result.replyId);
    const html = String(reply?.["content_html"]);
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("onmouseover");
  });
});

describe("deleteSalonReply", () => {
  it("删除回复回退计数与 last_activity_at", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, { userId: f.owner.id, createdAt: NOW_ISO });
    const firstAt = new Date(NOW.getTime() + MINUTE);
    const secondAt = new Date(NOW.getTime() + 2 * MINUTE);

    const first = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "第一条" },
      now: firstAt,
    });
    const second = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "第二条" },
      now: secondAt,
    });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    const deleted = await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: second.replyId,
      now: new Date(NOW.getTime() + 3 * MINUTE),
    });
    expect(deleted).toStrictEqual({ ok: true });

    let post = await readPost(f.db, postId);
    expect(Number(post?.["replies_count"])).toBe(1);
    expect(post?.["last_activity_at"]).toBe(firstAt.toISOString());

    const last = await deleteSalonReply(f.db, {
      actor: f.admin,
      postId,
      replyId: first.replyId,
      now: new Date(NOW.getTime() + 4 * MINUTE),
    });
    expect(last).toStrictEqual({ ok: true });
    post = await readPost(f.db, postId);
    expect(Number(post?.["replies_count"])).toBe(0);
    expect(post?.["last_activity_at"]).toBe(NOW_ISO);
  });

  it("他人不可删除回复（403 forbidden），admin 可删", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, { userId: f.owner.id, createdAt: NOW_ISO });
    const created = await createSalonReply(f.db, {
      actor: f.owner,
      postId,
      rawInput: { contentMarkdown: "楼主自己的回复" },
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const forbidden = await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: created.replyId,
      now: new Date(NOW.getTime() + 2 * MINUTE),
    });
    expect(forbidden.ok).toBe(false);
    if (forbidden.ok) return;
    expect(forbidden.status).toBe(403);
    expect(forbidden.code).toBe("forbidden");

    const ok = await deleteSalonReply(f.db, {
      actor: f.admin,
      postId,
      replyId: created.replyId,
      now: new Date(NOW.getTime() + 3 * MINUTE),
    });
    expect(ok).toStrictEqual({ ok: true });
    expect(await readReply(f.db, created.replyId)).toBeNull();
  });

  it("回复不存在返回 404 post_not_found", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, { userId: f.owner.id, createdAt: NOW_ISO });
    const result = await deleteSalonReply(f.db, {
      actor: f.owner,
      postId,
      replyId: "missing-reply",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(404);
    expect(result.code).toBe("post_not_found");
  });

  it("帖子已不存在时删除回复返回 404 post_not_found", async () => {
    const f = await setup();
    const result = await deleteSalonReply(f.db, {
      actor: f.owner,
      postId: "missing-post",
      replyId: "missing-reply",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(404);
    expect(result.code).toBe("post_not_found");
  });

  it("F2 回归：删回复只清理该条通知，保留他人与他帖通知", async () => {
    const f = await setup();
    const postA = await seedSalonPost(f.db, {
      userId: f.owner.id,
      channel: "threads",
      title: "甲帖",
      createdAt: NOW_ISO,
    });
    const postB = await seedSalonPost(f.db, {
      userId: f.owner.id,
      channel: "threads",
      title: "乙帖",
      createdAt: NOW_ISO,
    });
    const first = await createSalonReply(f.db, {
      actor: f.other,
      postId: postA,
      rawInput: { contentMarkdown: "第一楼。" },
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = await createSalonReply(f.db, {
      actor: f.admin,
      postId: postA,
      rawInput: { contentMarkdown: "第二楼。" },
      now: new Date(NOW.getTime() + 2 * MINUTE),
    });
    expect(second.ok).toBe(true);
    const third = await createSalonReply(f.db, {
      actor: f.other,
      postId: postB,
      rawInput: { contentMarkdown: "另一帖的楼。" },
      now: new Date(NOW.getTime() + 3 * MINUTE),
    });
    expect(third.ok).toBe(true);

    expect(await countRows(f.db, "notifications", "target_id = ?", [postA])).toBe(2);
    expect(await countRows(f.db, "notifications", "target_id = ?", [postB])).toBe(1);

    const deleted = await deleteSalonReply(f.db, {
      actor: f.other,
      postId: postA,
      replyId: first.replyId,
      now: new Date(NOW.getTime() + 4 * MINUTE),
    });
    expect(deleted.ok).toBe(true);

    expect(await countRows(f.db, "notifications", "target_id = ?", [postA])).toBe(1);
    expect(await countRows(f.db, "notifications", "target_id = ?", [postB])).toBe(1);
    const remaining = await f.db.execute({
      sql: "SELECT actor_display FROM notifications WHERE target_id = ?",
      args: [postA],
    });
    expect(remaining.rows.map((row) => String(row["actor_display"]))).toStrictEqual(["站长"]);
  });

  it("F2 回归：同键通知不唯一时跳过清理，绝不多删", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.owner.id,
      channel: "threads",
      title: "重复通知",
      createdAt: NOW_ISO,
    });
    const replied = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "触发一条通知。" },
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(replied.ok).toBe(true);
    if (!replied.ok) return;
    await f.db.execute({
      sql: `INSERT INTO notifications
              (id, recipient_user_id, recipient_author_id, type, actor_display, target_type, target_id, target_url, excerpt, created_at, read_at)
            SELECT 'dup-notification', recipient_user_id, recipient_author_id, type, actor_display, target_type, target_id, target_url, excerpt, created_at, read_at
              FROM notifications WHERE target_id = ? LIMIT 1`,
      args: [postId],
    });
    expect(await countRows(f.db, "notifications", "target_id = ?", [postId])).toBe(2);

    const deleted = await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: replied.replyId,
      now: new Date(NOW.getTime() + 2 * MINUTE),
    });
    expect(deleted.ok).toBe(true);
    // 键不唯一：宁可留一条孤儿，也不能误删别人的通知。
    expect(await countRows(f.db, "notifications", "target_id = ?", [postId])).toBe(2);
  });

  it("F2 回归：admin 删除他人回复也清理该回复通知", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.owner.id,
      channel: "threads",
      title: "管理员删楼",
      createdAt: NOW_ISO,
    });
    const replied = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "违规回复。" },
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(replied.ok).toBe(true);
    if (!replied.ok) return;
    expect(await countRows(f.db, "notifications", "target_id = ?", [postId])).toBe(1);

    const deleted = await deleteSalonReply(f.db, {
      actor: f.admin,
      postId,
      replyId: replied.replyId,
      now: new Date(NOW.getTime() + 2 * MINUTE),
    });
    expect(deleted.ok).toBe(true);
    expect(await countRows(f.db, "notifications", "target_id = ?", [postId])).toBe(0);
  });
});
