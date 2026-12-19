/**
 * P6 · MT-P6-13 — 独立交叉核验 salon 写入口（`apps/web/src/server/salon/write.ts`）。
 *
 * 本文件由下游查询模块负责人（salon-queries）独立编写，**不复用 MT-P6-05 的实现状态**：
 * 只依赖迁移后的真实 SQLite 结构、冻结契约（`packages/contracts`）与公共写入口，
 * 逐条对照 `docs/handoff/tasks-flash-p6.md §MT-P6-05` 与
 * `docs/superpowers/specs/v6/08-salon-lore.md §4 R1` 从攻击者一侧验证：
 *
 *  A 30 分钟编辑窗口（created_at 权威、29:59.999 / 30:00.000 / 30:00.001、updated_at 诱饵）
 *  B 身份解析（他人笔名、admin、盲引署名与编辑回落 —— F1 已由 MT-P6-16 修复）
 *  C 引用与引文（保序去重、清空、members_only→public 降级、盲引门禁重跑、book_chapter）
 *  D 限流（四条 policy、31 次 update/reply、20 次 delete、跨动作跨用户隔离）
 *  E 删除与计数（软删占位、计数优先、事务内复查、last_activity、通知清理 F2/F3 已由 MT-P6-16 修复）
 *  F 事务性（幽灵用户 FK 失败整体回滚、suspended 收件人不产生通知但回复成功）
 */
import { describe, expect, it } from "vitest";

import type { SessionActor } from "../apps/web/src/server/auth/session.js";
import { ACTION_POLICIES } from "../apps/web/src/server/auth/rate-limit.js";
import type { LibsqlClient } from "../packages/db/src/client.js";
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

const NOW = new Date("2026-12-01T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const MINUTE = 60_000;

function actor(
  id: string,
  username: string,
  role: SessionActor["role"] = "member",
  status: SessionActor["status"] = "active",
): SessionActor {
  return { id, username, role, status };
}

interface Fixture {
  readonly db: LibsqlClient;
  readonly owner: SessionActor;
  readonly other: SessionActor;
  readonly admin: SessionActor;
  readonly ownerId: string;
  readonly ownerAuthorSlug: string;
  readonly foreignAuthorSlug: string;
  readonly openWorkId: string;
  readonly openWorkSlug: string;
  readonly secondWorkId: string;
  readonly secondWorkTitle: string;
  readonly blindWorkId: string;
  readonly blindWorkSlug: string;
  readonly membersWorkId: string;
  readonly membersWorkSlug: string;
}

async function setup(): Promise<Fixture> {
  const { client: db } = await createP2Database();
  const ownerId = await seedUser(db, { username: "沙龙主笔", profileNickname: "沙龙主笔" });
  const otherId = await seedUser(db, { username: "路人甲", profileNickname: "路人甲" });
  const adminId = await seedUser(db, { username: "站长", profileNickname: "站长", role: "admin" });

  await seedAuthor(db, {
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
    slug: "x-open",
    title: "公开一",
    visibility: "published",
  });
  const openAuthorId = await seedAuthor(db, { slug: "open-author" });
  await seedWorkAuthor(db, { workId: openWorkId, authorId: openAuthorId, isRevealed: 1 });

  const secondWorkId = await seedWork(db, {
    slug: "x-second",
    title: "公开二",
    visibility: "published",
  });
  const secondAuthorId = await seedAuthor(db, { slug: "second-author" });
  await seedWorkAuthor(db, { workId: secondWorkId, authorId: secondAuthorId, isRevealed: 1 });

  const blindWorkId = await seedWork(db, {
    slug: "x-blind",
    title: "未揭面之章",
    visibility: "published",
  });
  const ownerAuthorId = await seedAuthor(db, {
    slug: "blind-pen",
    displayName: "盲笔名",
    claimedByUserId: ownerId,
  });
  await seedWorkAuthor(db, {
    workId: blindWorkId,
    authorId: ownerAuthorId,
    isRevealed: 0,
    stageAliasCode: "夜航",
  });

  const membersWorkId = await seedWork(db, {
    slug: "x-members",
    title: "成员限定",
    visibility: "members_only",
  });
  const membersAuthorId = await seedAuthor(db, { slug: "members-pen" });
  await seedWorkAuthor(db, {
    workId: membersWorkId,
    authorId: membersAuthorId,
    isRevealed: 1,
  });

  return {
    db,
    owner: actor(ownerId, "沙龙主笔"),
    other: actor(otherId, "路人甲"),
    admin: actor(adminId, "站长", "admin"),
    ownerId,
    ownerAuthorSlug: "pen-owner",
    foreignAuthorSlug: "pen-foreign",
    openWorkId,
    openWorkSlug: "x-open",
    secondWorkId,
    secondWorkTitle: "公开二",
    blindWorkId,
    blindWorkSlug: "x-blind",
    membersWorkId,
    membersWorkSlug: "x-members",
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

/** Same payload but with `quoteSource` omitted (undefined), so an update keeps the stored snapshot. */
function postInputPreservingQuote(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const input = postInput(overrides);
  delete input.quoteSource;
  return input;
}

async function readPost(db: LibsqlClient, id: string): Promise<Record<string, unknown> | null> {
  const result = await db.execute({
    sql: "SELECT * FROM salon_posts WHERE id = ? LIMIT 1",
    args: [id],
  });
  return result.rows[0] ?? null;
}

async function count(
  db: LibsqlClient,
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

interface RawPostOverrides {
  id?: string;
  userId: string;
  displayName?: string;
  title?: string | null;
  bodyMarkdown?: string;
  bodyHtml?: string;
  visibility?: "public" | "members_only";
  referencedWorkIds?: string[];
  sourceWorkId?: string | null;
  sourceRefJson?: string | null;
  repliesCount?: number;
  createdAt?: string;
  updatedAt?: string | null;
  lastActivityAt?: string;
  deletedAt?: string | null;
  isCollapsed?: 0 | 1;
}

/** Inserts a post straight into the real table so hostile timestamps/counters are reachable. */
async function seedRawPost(db: LibsqlClient, input: RawPostOverrides): Promise<string> {
  const id = input.id ?? `raw-post-${Math.random().toString(36).slice(2, 10)}`;
  const createdAt = input.createdAt ?? NOW_ISO;
  await db.execute({
    sql: `INSERT INTO salon_posts
            (id, user_id, author_id, display_name, prefix_tag, channel,
             referenced_work_ids_json, proposal_status, title, body_markdown, body_html,
             source_work_id, source_ref_json, visibility, is_pinned, is_collapsed,
             collapsed_reason, replies_count, deleted_at, updated_at, last_activity_at, created_at)
          VALUES (?, ?, NULL, ?, NULL, 'notes', ?, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?,
                  ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.userId,
      input.displayName ?? "读者",
      JSON.stringify(input.referencedWorkIds ?? []),
      input.title === undefined ? "原题" : input.title,
      input.bodyMarkdown ?? "原文",
      input.bodyHtml ?? "<p>原文</p>",
      input.sourceWorkId ?? null,
      input.sourceRefJson ?? null,
      input.visibility ?? "public",
      input.isCollapsed ?? 0,
      input.isCollapsed === 1 ? "deleted" : null,
      input.repliesCount ?? 0,
      input.deletedAt ?? null,
      input.updatedAt === undefined ? null : input.updatedAt,
      input.lastActivityAt ?? createdAt,
      createdAt,
    ],
  });
  return id;
}

async function seedRawReply(
  db: LibsqlClient,
  postId: string,
  userId: string,
  createdAt: string,
  id = `raw-reply-${Math.random().toString(36).slice(2, 10)}`,
): Promise<string> {
  await db.execute({
    sql: `INSERT INTO salon_replies (id, post_id, user_id, author_id, display_name, content_html, created_at)
          VALUES (?, ?, ?, NULL, ?, ?, ?)`,
    args: [id, postId, userId, "读者", "<p>回复</p>", createdAt],
  });
  return id;
}

// ---------------------------------------------------------------------------
// A · 30 分钟编辑窗口
// ---------------------------------------------------------------------------

describe("A 编辑窗口（08 §4 R1：主帖 30 分钟限时编辑）", () => {
  it("29:59.999 可编辑，updated_at 写入 now", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput(),
      now: new Date(NOW.getTime() - (SALON_EDIT_WINDOW_MS - 1)),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const edited = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInput({ bodyMarkdown: "窗口内改稿" }),
      now: NOW,
    });
    expect(edited.ok).toBe(true);
    const row = await readPost(f.db, created.postId);
    expect(row?.["body_markdown"]).toBe("窗口内改稿");
    expect(row?.["updated_at"]).toBe(NOW_ISO);
  });

  it("恰好 30:00.000 仍可编辑（闭区间）", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput(),
      now: new Date(NOW.getTime() - SALON_EDIT_WINDOW_MS),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const edited = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInput({ bodyMarkdown: "边界内" }),
      now: NOW,
    });
    expect(edited.ok).toBe(true);
  });

  it("30:00.001 返回 403 edit_window_expired 且不落库", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput(),
      now: new Date(NOW.getTime() - SALON_EDIT_WINDOW_MS - 1),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const edited = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInput({ bodyMarkdown: "越界改稿" }),
      now: NOW,
    });
    expect(edited.ok).toBe(false);
    if (edited.ok) return;
    expect(edited.status).toBe(403);
    expect(edited.code).toBe("edit_window_expired");

    const row = await readPost(f.db, created.postId);
    expect(row?.["body_markdown"]).toBe("一则手记");
    expect(row?.["updated_at"]).toBeNull();
  });

  it("窗口基准是 created_at：刷新过的 updated_at 不能续命", async () => {
    const f = await setup();
    const postId = await seedRawPost(f.db, {
      userId: f.ownerId,
      createdAt: new Date(NOW.getTime() - 31 * MINUTE).toISOString(),
      updatedAt: new Date(NOW.getTime() - MINUTE).toISOString(),
    });
    const edited = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({ bodyMarkdown: "试图续命" }),
      now: NOW,
    });
    expect(edited.ok).toBe(false);
    if (edited.ok) return;
    expect(edited.code).toBe("edit_window_expired");
    const row = await readPost(f.db, postId);
    expect(row?.["body_markdown"]).toBe("原文");
  });

  it("非本人编辑返回 403 forbidden，admin 在窗口内也不能编辑他人帖子", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput(),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    for (const intruder of [f.other, f.admin]) {
      const edited = await updateSalonPost(f.db, {
        actor: intruder,
        postId: created.postId,
        rawInput: postInput({ bodyMarkdown: "越权改稿" }),
        now: NOW,
      });
      expect(edited.ok).toBe(false);
      if (edited.ok) return;
      expect(edited.status).toBe(403);
      expect(edited.code).toBe("forbidden");
    }
    const row = await readPost(f.db, created.postId);
    expect(row?.["body_markdown"]).toBe("一则手记");
  });
});

// ---------------------------------------------------------------------------
// B · 身份解析与盲引署名
// ---------------------------------------------------------------------------

describe("B 身份解析（authorSlug 所有权 / 隔离马甲）", () => {
  it("编辑时冒用他人笔名返回 403 author_not_owned 且 author_id 不被改写", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput(),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const edited = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInput({ authorSlug: f.foreignAuthorSlug, bodyMarkdown: "冒名" }),
      now: NOW,
    });
    expect(edited.ok).toBe(false);
    if (edited.ok) return;
    expect(edited.status).toBe(403);
    expect(edited.code).toBe("author_not_owned");

    const row = await readPost(f.db, created.postId);
    expect(row?.["author_id"]).toBeNull();
    expect(row?.["display_name"]).toBe("沙龙主笔");
  });

  it("members_only 盲引 + 本人笔名：显示名取阶段代称而非真实笔名", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        visibility: "members_only",
        authorSlug: "blind-pen",
        bodyMarkdown: "盲引",
        quoteSource: { targetType: "work", slug: f.blindWorkSlug, quoteText: "夜色" },
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const row = await readPost(f.db, created.postId);
    expect(row?.["display_name"]).toBe("夜航");
    expect(row?.["display_name"]).not.toBe("认领笔名");
  });

  // F1 回归（MT-P6-16 已修复）：无新署名信息时沿用原 display_name，不回退登录名。
  it("F1 回归：盲引 members_only 帖编辑正文后 display_name 保持阶段代称", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        visibility: "members_only",
        bodyMarkdown: "盲引",
        quoteSource: { targetType: "work", slug: f.blindWorkSlug, quoteText: "夜色" },
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const before = await readPost(f.db, created.postId);
    expect(before?.["display_name"]).toBe("夜航");

    // 真实编辑请求不带 quoteSource 键（缺失 = 沿用原引用，不是 null 撤销）。
    const editInput = postInput({ visibility: "members_only", bodyMarkdown: "改后的正文" });
    delete editInput["quoteSource"];
    const edited = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: editInput,
      now: NOW,
    });
    expect(edited.ok).toBe(true);
    const after = await readPost(f.db, created.postId);
    // 修复前此处为登录用户名「沙龙主笔」。
    expect(after?.["display_name"]).toBe("夜航");
  });
});

it("members_only 的活跃身份门禁覆盖发帖、编辑转型升级与回复三处", async () => {
  const f = await setup();
  const frozenId = await seedUser(f.db, {
    username: "休眠会员",
    status: "suspended",
    isActive: 0,
  });
  const frozen = actor(frozenId, "休眠会员", "member", "suspended");

  const createMembers = await createSalonPost(f.db, {
    actor: frozen,
    rawInput: postInput({ visibility: "members_only" }),
    now: NOW,
  });
  expect(createMembers.ok).toBe(false);
  if (createMembers.ok) return;
  expect(createMembers.status).toBe(403);
  expect(createMembers.code).toBe("forbidden");

  const publicPost = await createSalonPost(f.db, {
    actor: frozen,
    rawInput: postInput({ visibility: "public" }),
    now: NOW,
  });
  expect(publicPost.ok).toBe(true);
  if (!publicPost.ok) return;
  const upgrade = await updateSalonPost(f.db, {
    actor: frozen,
    postId: publicPost.postId,
    rawInput: postInput({ visibility: "members_only" }),
    now: NOW,
  });
  expect(upgrade.ok).toBe(false);
  if (upgrade.ok) return;
  expect(upgrade.status).toBe(403);
  expect((await readPost(f.db, publicPost.postId))?.["visibility"]).toBe("public");

  const membersPostId = await seedRawPost(f.db, {
    userId: f.ownerId,
    visibility: "members_only",
  });
  const reply = await createSalonReply(f.db, {
    actor: frozen,
    postId: membersPostId,
    rawInput: { contentMarkdown: "休眠会员尝试回复" },
    now: NOW,
  });
  expect(reply.ok).toBe(false);
  if (reply.ok) return;
  expect(reply.status).toBe(403);
  expect(await count(f.db, "salon_replies", "post_id = ?", [membersPostId])).toBe(0);
});

// ---------------------------------------------------------------------------
// C · 引用与引文
// ---------------------------------------------------------------------------

describe("C 引用与引文快照（08 §4 R1 / D22 / D75）", () => {
  it("编辑按首次出现顺序去重重写 referenced_work_ids_json，并支持清空", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        bodyMarkdown: `先 @${f.openWorkSlug} 再 [[${f.secondWorkTitle}]]`,
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    let row = await readPost(f.db, created.postId);
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([
      f.openWorkId,
      f.secondWorkId,
    ]);

    const reordered = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInput({
        bodyMarkdown: `[[${f.secondWorkTitle}]] 之后 @${f.openWorkSlug}，再 @${f.openWorkSlug}`,
      }),
      now: NOW,
    });
    expect(reordered.ok).toBe(true);
    row = await readPost(f.db, created.postId);
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([
      f.secondWorkId,
      f.openWorkId,
    ]);

    const cleared = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInput({ bodyMarkdown: "不再提及任何作品" }),
      now: NOW,
    });
    expect(cleared.ok).toBe(true);
    row = await readPost(f.db, created.postId);
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([]);
  });

  it("members_only 帖转 public 时，members_only 作品引用被丢弃而公开引用保留", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        visibility: "members_only",
        bodyMarkdown: `@${f.membersWorkSlug} 与 @${f.openWorkSlug}`,
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    let row = await readPost(f.db, created.postId);
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([
      f.membersWorkId,
      f.openWorkId,
    ]);

    const published = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInput({
        visibility: "public",
        bodyMarkdown: `@${f.membersWorkSlug} 与 @${f.openWorkSlug}`,
      }),
      now: NOW,
    });
    expect(published.ok).toBe(true);
    row = await readPost(f.db, created.postId);
    expect(row?.["visibility"]).toBe("public");
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([f.openWorkId]);
  });

  it("多条引用 + 单条引文：source_work_id 只记被摘句的那一篇", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        bodyMarkdown: `@${f.openWorkSlug} 与 [[${f.secondWorkTitle}]]`,
        quoteSource: { targetType: "work", slug: "x-second", quoteText: "摘句" },
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const row = await readPost(f.db, created.postId);
    expect(row?.["source_work_id"]).toBe(f.secondWorkId);
    expect(parsedRefs(row?.["referenced_work_ids_json"])).toStrictEqual([
      f.openWorkId,
      f.secondWorkId,
    ]);
  });

  it("members_only 盲引帖转 public 且未重传 quoteSource：门禁重跑 403 且整行未变", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        visibility: "members_only",
        bodyMarkdown: "盲引原稿",
        quoteSource: { targetType: "work", slug: f.blindWorkSlug, quoteText: "夜色" },
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const published = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInputPreservingQuote({ visibility: "public", bodyMarkdown: "试图公开" }),
      now: NOW,
    });
    expect(published.ok).toBe(false);
    if (published.ok) return;
    expect(published.status).toBe(403);
    expect(published.code).toBe("blind_work_public_quote_blocked");

    const row = await readPost(f.db, created.postId);
    expect(row?.["visibility"]).toBe("members_only");
    expect(row?.["body_markdown"]).toBe("盲引原稿");
    expect(row?.["source_work_id"]).toBe(f.blindWorkId);
    expect(row?.["updated_at"]).toBeNull();
  });

  it("显式 quoteSource:null 撤销引文后即可转 public，source_* 清零", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        visibility: "members_only",
        bodyMarkdown: "盲引待撤销",
        quoteSource: { targetType: "work", slug: f.blindWorkSlug, quoteText: "夜色" },
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const published = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInput({ visibility: "public", bodyMarkdown: "已无引文", quoteSource: null }),
      now: NOW,
    });
    expect(published.ok).toBe(true);
    const row = await readPost(f.db, created.postId);
    expect(row?.["visibility"]).toBe("public");
    expect(row?.["source_work_id"]).toBeNull();
    expect(row?.["source_ref_json"]).toBeNull();
  });

  it("public + book_chapter 在入参校验层即被拒绝，帖子不落库", async () => {
    const f = await setup();
    const before = await count(f.db, "salon_posts");
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        visibility: "public",
        bodyMarkdown: "书章摘句",
        quoteSource: {
          targetType: "book_chapter",
          slug: "some-book",
          chapterIndex: 1,
          quoteText: "书页",
        },
      }),
      now: NOW,
    });
    expect(created.ok).toBe(false);
    if (created.ok) return;
    // 冻结 schema 的 superRefine 先于 resolver 拦截，故返回 400 而非 403。
    expect(created.status).toBe(400);
    expect(created.code).toBe("invalid_input");
    expect(await count(f.db, "salon_posts")).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// D · 限流（01 action_rate_limits）
// ---------------------------------------------------------------------------

describe("D 命名动作限流（01 §4 / MT-P6-05 规则 6）", () => {
  it("四条 salon policy 键与配额确实登记", () => {
    expect(ACTION_POLICIES["salon_post"]).toStrictEqual({ limit: 10, windowMs: 10 * MINUTE });
    expect(ACTION_POLICIES["salon_post_update"]).toStrictEqual({
      limit: 30,
      windowMs: 10 * MINUTE,
    });
    expect(ACTION_POLICIES["salon_reply"]).toStrictEqual({ limit: 30, windowMs: 10 * MINUTE });
    expect(ACTION_POLICIES["salon_delete"]).toStrictEqual({ limit: 20, windowMs: 10 * MINUTE });
  });

  it("salon_post 配额按用户隔离：A 耗尽后 B 仍可发布", async () => {
    const f = await setup();
    for (let index = 0; index < 10; index += 1) {
      const created = await createSalonPost(f.db, {
        actor: f.owner,
        rawInput: postInput({ bodyMarkdown: `限流前 ${index}` }),
        now: NOW,
      });
      expect(created.ok).toBe(true);
    }
    const eleventh = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({ bodyMarkdown: "第十一条" }),
      now: NOW,
    });
    expect(eleventh.ok).toBe(false);
    if (eleventh.ok) return;
    expect(eleventh.status).toBe(429);
    expect(eleventh.code).toBe("rate_limited");
    expect(eleventh.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(eleventh.retryAfterSeconds).toBeLessThanOrEqual(10 * 60);

    const otherPost = await createSalonPost(f.db, {
      actor: f.other,
      rawInput: postInput({ bodyMarkdown: "他人不受影响" }),
      now: NOW,
    });
    expect(otherPost.ok).toBe(true);
  });

  it("salon_post_update 第 31 次返回 429，retryAfterSeconds 落在窗口内", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput(),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    for (let index = 0; index < 30; index += 1) {
      const edited = await updateSalonPost(f.db, {
        actor: f.owner,
        postId: created.postId,
        rawInput: postInput({ bodyMarkdown: `第 ${index} 次改稿` }),
        now: new Date(NOW.getTime() + index * 1000),
      });
      expect(edited.ok).toBe(true);
    }
    const blocked = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInput({ bodyMarkdown: "第 31 次改稿" }),
      now: new Date(NOW.getTime() + 30_000),
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.status).toBe(429);
    expect(blocked.code).toBe("rate_limited");
    expect(blocked.retryAfterSeconds).not.toBeNull();
    expect(blocked.retryAfterSeconds as number).toBeGreaterThanOrEqual(1);
    expect(blocked.retryAfterSeconds as number).toBeLessThanOrEqual(10 * 60);
    const row = await readPost(f.db, created.postId);
    expect(row?.["body_markdown"]).toBe("第 29 次改稿");
  });

  it("salon_reply 第 31 次返回 429", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.ownerId,
      createdAt: NOW_ISO,
      lastActivityAt: NOW_ISO,
    });
    for (let index = 0; index < 30; index += 1) {
      const replied = await createSalonReply(f.db, {
        actor: f.other,
        postId,
        rawInput: { contentMarkdown: `第 ${index} 楼` },
        now: new Date(NOW.getTime() + index * 1000),
      });
      expect(replied.ok).toBe(true);
    }
    const blocked = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "第 31 楼" },
      now: new Date(NOW.getTime() + 30_000),
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.status).toBe(429);
    expect(blocked.code).toBe("rate_limited");
    expect(blocked.retryAfterSeconds as number).toBeGreaterThanOrEqual(1);
    expect(blocked.retryAfterSeconds as number).toBeLessThanOrEqual(10 * 60);
    expect(await count(f.db, "salon_replies", "post_id = ?", [postId])).toBe(30);
    const row = await readPost(f.db, postId);
    expect(row?.["replies_count"]).toBe(30);
  });

  it("salon_replies 表包含 parent_reply_id 列：支持多级回复（SQLite 结构事实）", async () => {
    const f = await setup();
    const info = await f.db.execute("PRAGMA table_info(salon_replies)");
    const columns = info.rows.map((row) => String(row["name"]));
    expect(columns).toContain("post_id");
    expect(columns).toContain("parent_reply_id");
    expect(columns).not.toContain("quote_reply_id");
  });

  it("salon_delete 20/10m 同时覆盖删帖与删楼，第 21 次 429", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.ownerId,
      createdAt: NOW_ISO,
      lastActivityAt: NOW_ISO,
    });
    const replyIds: string[] = [];
    for (let index = 0; index < 21; index += 1) {
      const replied = await createSalonReply(f.db, {
        actor: f.owner,
        postId,
        rawInput: { contentMarkdown: `自留楼 ${index}` },
        now: new Date(NOW.getTime() + index * 1000),
      });
      expect(replied.ok).toBe(true);
      if (replied.ok) replyIds.push(replied.replyId);
    }
    for (let index = 0; index < 20; index += 1) {
      const deleted = await deleteSalonReply(f.db, {
        actor: f.owner,
        postId,
        replyId: replyIds[index] as string,
        now: new Date(NOW.getTime() + 60_000 + index * 1000),
      });
      expect(deleted.ok).toBe(true);
    }
    const blocked = await deleteSalonReply(f.db, {
      actor: f.owner,
      postId,
      replyId: replyIds[20] as string,
      now: new Date(NOW.getTime() + 120_000),
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.status).toBe(429);
    expect(blocked.code).toBe("rate_limited");
    expect(blocked.retryAfterSeconds as number).toBeGreaterThanOrEqual(1);
    expect(blocked.retryAfterSeconds as number).toBeLessThanOrEqual(10 * 60);
    expect(await count(f.db, "salon_replies", "post_id = ?", [postId])).toBe(1);
  });

  it("salon_post 与 salon_reply/update 配额互不挤占", async () => {
    const f = await setup();
    for (let index = 0; index < 10; index += 1) {
      await createSalonPost(f.db, {
        actor: f.owner,
        rawInput: postInput({ bodyMarkdown: `配额 ${index}` }),
        now: NOW,
      });
    }
    const blocked = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput(),
      now: NOW,
    });
    expect(blocked.ok).toBe(false);

    const created = await createSalonPost(f.db, {
      actor: f.other,
      rawInput: postInput(),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const reply = await createSalonReply(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: { contentMarkdown: "回复不受 salon_post 配额影响" },
      now: NOW,
    });
    expect(reply.ok).toBe(true);
    const edited = await updateSalonPost(f.db, {
      actor: f.other,
      postId: created.postId,
      rawInput: postInput({ bodyMarkdown: "编辑用独立配额" }),
      now: NOW,
    });
    expect(edited.ok).toBe(true);
  });

  it("回复长度上界：4000 通过、4001 拒绝（400 invalid_input）", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.ownerId,
      createdAt: NOW_ISO,
      lastActivityAt: NOW_ISO,
    });
    const atLimit = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "字".repeat(SALON_REPLY_MAX_LENGTH) },
      now: NOW,
    });
    expect(atLimit.ok).toBe(true);
    const overLimit = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "字".repeat(SALON_REPLY_MAX_LENGTH + 1) },
      now: NOW,
    });
    expect(overLimit.ok).toBe(false);
    if (overLimit.ok) return;
    expect(overLimit.status).toBe(400);
    expect(overLimit.code).toBe("invalid_input");
  });
});

// ---------------------------------------------------------------------------
// E · 删除、计数与通知
// ---------------------------------------------------------------------------

describe("E 删除与计数（08 §4 R1 软删占位）", () => {
  it("计数 > 0 但实际零回复时按软删处理并保留计数", async () => {
    const f = await setup();
    const postId = await seedRawPost(f.db, { userId: f.ownerId, repliesCount: 2 });
    const deleted = await deleteSalonPost(f.db, { actor: f.owner, postId, now: NOW });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.mode).toBe("soft");

    const row = await readPost(f.db, postId);
    expect(row?.["deleted_at"]).toBe(NOW_ISO);
    expect(row?.["is_collapsed"]).toBe(1);
    expect(row?.["collapsed_reason"]).toBe("deleted");
    expect(row?.["title"]).toBeNull();
    expect(row?.["body_markdown"]).toBe("");
    expect(row?.["source_work_id"]).toBeNull();
    expect(row?.["referenced_work_ids_json"]).toBe("[]");
    expect(row?.["replies_count"]).toBe(2);
  });

  it("计数 = 0 但实际存在回复时，事务内复查转软删，回复不被孤儿化", async () => {
    const f = await setup();
    const postId = await seedRawPost(f.db, { userId: f.ownerId, repliesCount: 0 });
    await seedRawReply(f.db, postId, f.ownerId, NOW_ISO);
    const deleted = await deleteSalonPost(f.db, { actor: f.owner, postId, now: NOW });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.mode).toBe("soft");
    expect(await count(f.db, "salon_replies", "post_id = ?", [postId])).toBe(1);
  });

  it("无回复时硬删：帖子行物理消失且计数不再回退", async () => {
    const f = await setup();
    const postId = await seedRawPost(f.db, { userId: f.ownerId });
    const deleted = await deleteSalonPost(f.db, { actor: f.owner, postId, now: NOW });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.mode).toBe("hard");
    expect(await readPost(f.db, postId)).toBeNull();
  });

  it("删除较早回复保留最新楼层时间；删除最新回复回退到次新", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.ownerId,
      createdAt: NOW_ISO,
      lastActivityAt: NOW_ISO,
    });
    const t1 = new Date(NOW.getTime() + MINUTE).toISOString();
    const t2 = new Date(NOW.getTime() + 2 * MINUTE).toISOString();
    const t3 = new Date(NOW.getTime() + 3 * MINUTE).toISOString();
    const first = await seedRawReply(f.db, postId, f.other.id, t1);
    const second = await seedRawReply(f.db, postId, f.other.id, t2);
    const third = await seedRawReply(f.db, postId, f.other.id, t3);
    await f.db.execute({
      sql: "UPDATE salon_posts SET replies_count = 3, last_activity_at = ? WHERE id = ?",
      args: [t3, postId],
    });

    const dropMiddle = await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: second,
      now: NOW,
    });
    expect(dropMiddle.ok).toBe(true);
    let row = await readPost(f.db, postId);
    expect(row?.["replies_count"]).toBe(2);
    expect(row?.["last_activity_at"]).toBe(t3);

    const dropLatest = await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: third,
      now: NOW,
    });
    expect(dropLatest.ok).toBe(true);
    row = await readPost(f.db, postId);
    expect(row?.["replies_count"]).toBe(1);
    expect(row?.["last_activity_at"]).toBe(t1);
    expect(await count(f.db, "salon_replies", "post_id = ?", [postId])).toBe(1);
    expect(await count(f.db, "salon_replies", "id = ?", [first])).toBe(1);
  });

  it("replies_count 触底不为负：计数为 0 时删回复仍保持 0", async () => {
    const f = await setup();
    const postId = await seedRawPost(f.db, { userId: f.ownerId, repliesCount: 0 });
    const replyId = await seedRawReply(f.db, postId, f.ownerId, NOW_ISO);
    const deleted = await deleteSalonReply(f.db, { actor: f.owner, postId, replyId, now: NOW });
    expect(deleted.ok).toBe(true);
    const row = await readPost(f.db, postId);
    expect(row?.["replies_count"]).toBe(0);
  });

  it("回复通知落点正确：收件人是帖主、actor_display 为回复者、target_url 指向帖子", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.ownerId,
      createdAt: NOW_ISO,
      lastActivityAt: NOW_ISO,
    });
    const replied = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "回复摘要" },
      now: NOW,
    });
    expect(replied.ok).toBe(true);
    const rows = await f.db.execute({
      sql: "SELECT * FROM notifications WHERE target_id = ?",
      args: [postId],
    });
    expect(rows.rows).toHaveLength(1);
    const notification = rows.rows[0] as Record<string, unknown>;
    expect(notification["recipient_user_id"]).toBe(f.ownerId);
    expect(notification["type"]).toBe("salon_replied");
    expect(notification["actor_display"]).toBe("路人甲");
    expect(notification["target_url"]).toBe(`/salon/threads/${postId}`);
    expect(String(notification["excerpt"])).toBe("回复摘要");
    expect(String(notification["excerpt"]).length).toBeLessThanOrEqual(100);
  });

  // F2 回归（MT-P6-16 已修复）：删除回复时同事务精确清理其 salon_replied 通知。
  it("F2 回归：删除回复后其 salon_replied 通知不残留", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.ownerId,
      createdAt: NOW_ISO,
      lastActivityAt: NOW_ISO,
    });
    const replied = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "即将被删除的回复" },
      now: NOW,
    });
    expect(replied.ok).toBe(true);
    if (!replied.ok) return;
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(1);

    const deleted = await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: replied.replyId,
      now: NOW,
    });
    expect(deleted.ok).toBe(true);
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(0);
  });

  // F3 回归（MT-P6-16 已修复）：硬删帖子时同事务清理该帖全部通知；软删保留占位与通知。
  it("F3 回归：硬删帖子后其通知不悬空指向不存在的帖子", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.ownerId,
      createdAt: NOW_ISO,
      lastActivityAt: NOW_ISO,
    });
    const replied = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "先留一楼再删楼" },
      now: NOW,
    });
    expect(replied.ok).toBe(true);
    if (!replied.ok) return;
    await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: replied.replyId,
      now: NOW,
    });
    const deleted = await deleteSalonPost(f.db, { actor: f.owner, postId, now: NOW });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.mode).toBe("hard");
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// F · 事务性与半写状态
// ---------------------------------------------------------------------------

describe("F 事务性（08 §4 R1：回复、计数与通知同事务）", () => {
  it("幽灵用户发帖：FK 失败整体回滚，posts 零行、限流计数不产生业务行", async () => {
    const f = await setup();
    const ghost = actor("ghost-user-not-in-db", "幽灵");
    const before = await count(f.db, "salon_posts");
    await expect(
      createSalonPost(f.db, {
        actor: ghost,
        rawInput: postInput({ bodyMarkdown: "不应存在的帖子" }),
        now: NOW,
      }),
    ).rejects.toThrow();
    expect(await count(f.db, "salon_posts")).toBe(before);
  });

  it("幽灵用户回复：事务回滚，回复零行且 replies_count 不变、无通知", async () => {
    const f = await setup();
    const postId = await seedSalonPost(f.db, {
      userId: f.ownerId,
      createdAt: NOW_ISO,
      lastActivityAt: NOW_ISO,
    });
    const ghost = actor("ghost-user-not-in-db", "幽灵");
    await expect(
      createSalonReply(f.db, {
        actor: ghost,
        postId,
        rawInput: { contentMarkdown: "不应存在的回复" },
        now: NOW,
      }),
    ).rejects.toThrow();
    expect(await count(f.db, "salon_replies", "post_id = ?", [postId])).toBe(0);
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(0);
    const row = await readPost(f.db, postId);
    expect(row?.["replies_count"]).toBe(0);
    expect(row?.["last_activity_at"]).toBe(NOW_ISO);
  });

  it("收件人 suspended：回复与计数照常提交，但通知不产生（不因通知失败回滚回复）", async () => {
    const f = await setup();
    const suspendedOwnerId = await seedUser(f.db, {
      username: "被禁言帖主",
      status: "suspended",
      isActive: 0,
    });
    const postId = await seedSalonPost(f.db, {
      userId: suspendedOwnerId,
      createdAt: NOW_ISO,
      lastActivityAt: NOW_ISO,
    });
    const replied = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "给禁言帖主的回复" },
      now: NOW,
    });
    expect(replied.ok).toBe(true);
    expect(await count(f.db, "salon_replies", "post_id = ?", [postId])).toBe(1);
    const row = await readPost(f.db, postId);
    expect(row?.["replies_count"]).toBe(1);
    expect(row?.["last_activity_at"]).toBe(NOW_ISO);
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(0);
  });

  it("已软删帖子不可再回复，也不可再编辑（404 post_not_found）", async () => {
    const f = await setup();
    const postId = await seedRawPost(f.db, {
      userId: f.ownerId,
      deletedAt: NOW_ISO,
      isCollapsed: 1,
      title: null,
      bodyMarkdown: "",
    });
    const replied = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "给占位帖的回复" },
      now: NOW,
    });
    expect(replied.ok).toBe(false);
    if (replied.ok) return;
    expect(replied.status).toBe(404);
    expect(replied.code).toBe("post_not_found");

    const edited = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({ bodyMarkdown: "复活尝试" }),
      now: NOW,
    });
    expect(edited.ok).toBe(false);
    if (edited.ok) return;
    expect(edited.status).toBe(404);
  });

  it("编辑失败（越权笔名/越界窗口）均不产生半写：标题、正文、引用保持原值", async () => {
    const f = await setup();
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      rawInput: postInput({
        bodyMarkdown: `原文 @${f.openWorkSlug}`,
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const before = await readPost(f.db, created.postId);

    for (const attempt of [
      { actor: f.owner, authorSlug: f.foreignAuthorSlug, now: NOW },
      {
        actor: f.owner,
        authorSlug: f.ownerAuthorSlug,
        now: new Date(NOW.getTime() + 31 * MINUTE - 1000),
      },
    ]) {
      const edited = await updateSalonPost(f.db, {
        actor: attempt.actor,
        postId: created.postId,
        rawInput: postInput({
          authorSlug: attempt.authorSlug,
          title: "被拒绝的标题",
          bodyMarkdown: "被拒绝的正文",
        }),
        now: attempt.now,
      });
      expect(edited.ok).toBe(false);
    }

    const after = await readPost(f.db, created.postId);
    expect(after?.["title"]).toBe(before?.["title"]);
    expect(after?.["body_markdown"]).toBe(before?.["body_markdown"]);
    expect(after?.["referenced_work_ids_json"]).toBe(before?.["referenced_work_ids_json"]);
    expect(after?.["updated_at"]).toBeNull();
  });
});
