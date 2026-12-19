/**
 * P6 · MT-P6-20 — 对 t13（MT-P6-16）在 `apps/web/src/server/salon/write.ts` 落地的三项修复做
 * 独立对抗复核。本文件只新增测试，不改业务源码，也不复用 t13 自己的回归断言：
 *
 *  F1 盲引署名：无新身份信息的编辑必须冻结原 `display_name` / `author_id`；显式笔名与显式
 *     撤销引用必须生效；members_only→public 未重传引用必须重跑 §1.4 并整行零变化；成功翻转
 *     不得残留匿名；修复不得放宽非作者/非管理员的 ACL。
 *  F2 通知清理：同一 actor 同毫秒双回复产生同键通知时，删除必须因歧义跳过（两条都保留，
 *     多删 0 行）；时间戳不同则精确清理一条；不同 actor 互不误删；清理条件必须参数绑定。
 *  F3 硬删悬空：hard delete 同事务清除该帖 `salon_replied` 通知；soft delete 保留通知且
 *     `target_url` 仍指向占位帖子。
 */
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it } from "vitest";

import type { SessionActor } from "../apps/web/src/server/auth/session.js";
import {
  createSalonPost,
  createSalonReply,
  deleteSalonPost,
  deleteSalonReply,
  updateSalonPost,
} from "../apps/web/src/server/salon/write.js";
import type { LibsqlClient } from "../packages/db/src/client.js";
import {
  createP2Database,
  seedAuthor,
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
  readonly third: SessionActor;
  readonly ownerAuthorId: string;
  readonly ownerAuthorSlug: string;
  readonly secondAuthorId: string;
  readonly secondAuthorSlug: string;
  readonly openWorkId: string;
  readonly openWorkSlug: string;
  readonly blindWorkId: string;
  readonly blindWorkSlug: string;
  readonly secondWorkId: string;
  readonly secondWorkSlug: string;
}

async function setup(): Promise<Fixture> {
  const { client: db } = await createP2Database();
  const ownerId = await seedUser(db, { username: "沙龙主笔", profileNickname: "沙龙主笔" });
  const otherId = await seedUser(db, { username: "路人甲", profileNickname: "路人甲" });
  const thirdId = await seedUser(db, { username: "第三位", profileNickname: "第三位" });

  const ownerAuthorId = await seedAuthor(db, {
    slug: "pen-owner",
    displayName: "认领笔名",
    claimedByUserId: ownerId,
  });
  const secondAuthorId = await seedAuthor(db, {
    slug: "pen-second",
    displayName: "第二笔名",
    claimedByUserId: ownerId,
  });

  const openWorkId = await seedWork(db, {
    slug: "open-work",
    title: "公开作品",
    visibility: "published",
  });
  const openAuthorId = await seedAuthor(db, { slug: "open-author" });
  await seedWorkAuthor(db, { workId: openWorkId, authorId: openAuthorId, isRevealed: 1 });

  const blindWorkId = await seedWork(db, {
    slug: "blind-work",
    title: "未揭面作品",
    visibility: "published",
  });
  const secondWorkId = await seedWork(db, {
    slug: "second-work",
    title: "第二笔名之章",
    visibility: "published",
  });
  await seedWorkAuthor(db, { workId: secondWorkId, authorId: secondAuthorId, isRevealed: 1 });

  await seedWorkAuthor(db, {
    workId: blindWorkId,
    authorId: ownerAuthorId,
    isRevealed: 0,
    stageAliasCode: "夜航",
  });

  return {
    db,
    owner: actor(ownerId, "沙龙主笔"),
    other: actor(otherId, "路人甲"),
    third: actor(thirdId, "第三位"),
    ownerAuthorId,
    ownerAuthorSlug: "pen-owner",
    secondAuthorId,
    secondAuthorSlug: "pen-second",
    openWorkId,
    openWorkSlug: "open-work",
    blindWorkId,
    blindWorkSlug: "blind-work",
    secondWorkId,
    secondWorkSlug: "second-work",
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

/** 省略 `quoteSource` 键 = 沿用已存引用快照（与显式 `null` 撤销语义不同）。 */
function postInputKeepingQuote(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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

interface NotificationSeed {
  readonly recipientUserId: string;
  readonly targetId: string;
  readonly actorDisplay?: string;
  readonly targetUrl?: string;
  readonly createdAt?: string;
}

async function seedNotification(db: LibsqlClient, input: NotificationSeed): Promise<string> {
  const id = `notif-${Math.random().toString(36).slice(2, 10)}`;
  await db.execute({
    sql: `INSERT INTO notifications
            (id, recipient_user_id, recipient_author_id, type, actor_display, target_type,
             target_id, target_url, excerpt, created_at, read_at)
          VALUES (?, ?, NULL, 'salon_replied', ?, 'salon_post', ?, ?, ?, ?, NULL)`,
    args: [
      id,
      input.recipientUserId,
      input.actorDisplay ?? "某人",
      input.targetId,
      input.targetUrl ?? `/salon/threads/${input.targetId}`,
      "摘录",
      input.createdAt ?? NOW_ISO,
    ],
  });
  return id;
}

/** 建一篇 members_only 盲引帖（未揭面作品 → 阶段代称「夜航」）。 */
async function createBlindMembersPost(f: Fixture): Promise<string> {
  const created = await createSalonPost(f.db, {
    actor: f.owner,
    now: NOW,
    rawInput: postInput({
      visibility: "members_only",
      quoteSource: { targetType: "work", slug: f.blindWorkSlug, quoteText: "夜色" },
    }),
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("fixture post creation failed");
  return created.postId;
}

let f: Fixture;

beforeEach(async () => {
  f = await setup();
});

// ---------------------------------------------------------------------------
// F1 · 盲引署名（write.ts:365-376 保留快照；:328-363 引用三态）
// ---------------------------------------------------------------------------

describe("F1 盲引署名：编辑三态与公开翻转", () => {
  it("F1-1 仅改正文（quoteSource 键缺失）：display_name 保持「夜航」，author_id 与引用快照不变", async () => {
    const postId = await createBlindMembersPost(f);
    const before = await readPost(f.db, postId);
    expect(before?.["display_name"]).toBe("夜航");
    expect(before?.["author_id"]).toBeNull();
    expect(before?.["source_work_id"]).toBe(f.blindWorkId);

    const updated = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInputKeepingQuote({
        bodyMarkdown: "改稿，夜色仍在",
        visibility: "members_only",
      }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(updated.ok).toBe(true);

    const after = await readPost(f.db, postId);
    expect(after?.["display_name"]).toBe("夜航");
    expect(after?.["author_id"]).toBeNull();
    expect(after?.["source_work_id"]).toBe(f.blindWorkId);
    expect(after?.["source_ref_json"]).toBe(before?.["source_ref_json"]);
    expect(after?.["body_markdown"]).toBe("改稿，夜色仍在");
  });

  it("F1-2 带自有笔名创建的盲引帖：无键编辑仍保留 author_id 与阶段代称", async () => {
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      now: NOW,
      rawInput: postInput({
        authorSlug: f.ownerAuthorSlug,
        visibility: "members_only",
        quoteSource: { targetType: "work", slug: f.blindWorkSlug, quoteText: "夜色" },
      }),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const before = await readPost(f.db, created.postId);
    expect(before?.["display_name"]).toBe("夜航");
    expect(before?.["author_id"]).toBe(f.ownerAuthorId);

    const updated = await updateSalonPost(f.db, {
      actor: f.owner,
      postId: created.postId,
      rawInput: postInputKeepingQuote({ bodyMarkdown: "第二稿", visibility: "members_only" }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(updated.ok).toBe(true);
    const after = await readPost(f.db, created.postId);
    expect(after?.["display_name"]).toBe("夜航");
    expect(after?.["author_id"]).toBe(f.ownerAuthorId);
  });

  it("F1-3 显式 authorSlug 的编辑改用该笔名（覆盖冻结的阶段代称）", async () => {
    const postId = await createBlindMembersPost(f);
    const updated = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInputKeepingQuote({
        authorSlug: f.secondAuthorSlug,
        bodyMarkdown: `署名第二笔名，谈 @${f.secondWorkSlug}。`,
        visibility: "members_only",
      }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(updated.ok).toBe(true);
    const after = await readPost(f.db, postId);
    expect(after?.["display_name"]).toBe("第二笔名");
    expect(after?.["author_id"]).toBe(f.secondAuthorId);
  });

  it("F1-4 quoteSource:null 撤销引用回退 username；随后转 public 成功且不残留匿名", async () => {
    const postId = await createBlindMembersPost(f);
    const revoked = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({
        authorSlug: null,
        bodyMarkdown: "引用已撤",
        visibility: "members_only",
        quoteSource: null,
      }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(revoked.ok).toBe(true);
    const afterRevoke = await readPost(f.db, postId);
    expect(afterRevoke?.["display_name"]).toBe("沙龙主笔");
    expect(afterRevoke?.["author_id"]).toBeNull();
    expect(afterRevoke?.["source_work_id"]).toBeNull();
    expect(afterRevoke?.["source_ref_json"]).toBeNull();

    const published = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInputKeepingQuote({ bodyMarkdown: "公开版", visibility: "public" }),
      now: new Date(NOW.getTime() + 2 * MINUTE),
    });
    expect(published.ok).toBe(true);
    const afterPublish = await readPost(f.db, postId);
    expect(afterPublish?.["visibility"]).toBe("public");
    expect(afterPublish?.["display_name"]).toBe("沙龙主笔");
    expect(afterPublish?.["display_name"]).not.toBe("夜航");
    expect(afterPublish?.["display_name"]).not.toBe("匿名");
  });

  it("F1-5 members_only→public 未重传引用：§1.4 重跑返 403，整行零变化", async () => {
    const postId = await createBlindMembersPost(f);
    const before = await readPost(f.db, postId);

    const published = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInputKeepingQuote({ bodyMarkdown: "想公开的改稿", visibility: "public" }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(published.ok).toBe(false);
    if (published.ok) return;
    expect(published.code).toBe("blind_work_public_quote_blocked");
    expect(published.status).toBe(403);

    const after = await readPost(f.db, postId);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    expect(after?.["visibility"]).toBe("members_only");
    expect(after?.["display_name"]).toBe("夜航");
    expect(after?.["body_markdown"]).toBe(before?.["body_markdown"]);
    expect(after?.["updated_at"]).toBeNull();
  });

  it("F1-6 显式改引公开作品并转 public：display_name 为 username，不残留匿名/阶段代称", async () => {
    const postId = await createBlindMembersPost(f);
    const published = await updateSalonPost(f.db, {
      actor: f.owner,
      postId,
      rawInput: postInput({
        authorSlug: null,
        bodyMarkdown: "改引公开作品",
        visibility: "public",
        quoteSource: { targetType: "work", slug: f.openWorkSlug, quoteText: "日光" },
      }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(published.ok).toBe(true);
    const after = await readPost(f.db, postId);
    expect(after?.["visibility"]).toBe("public");
    expect(after?.["display_name"]).toBe("沙龙主笔");
    expect(after?.["display_name"]).not.toBe("夜航");
    expect(after?.["display_name"]).not.toBe("匿名");
    expect(after?.["source_work_id"]).toBe(f.openWorkId);
  });

  it("F1-7 修复未放宽 ACL：非作者更新/删除一律 403 且帖子零变化", async () => {
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      now: NOW,
      rawInput: postInput({ bodyMarkdown: "原作者手记" }),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const before = await readPost(f.db, created.postId);

    const hijack = await updateSalonPost(f.db, {
      actor: f.other,
      postId: created.postId,
      rawInput: postInput({ bodyMarkdown: "路人篡改", authorSlug: f.ownerAuthorSlug }),
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(hijack.ok).toBe(false);
    if (!hijack.ok) expect(hijack.code).toBe("forbidden");

    const removal = await deleteSalonPost(f.db, {
      actor: f.other,
      postId: created.postId,
      now: new Date(NOW.getTime() + 2 * MINUTE),
    });
    expect(removal.ok).toBe(false);
    if (!removal.ok) expect(removal.code).toBe("forbidden");

    const after = await readPost(f.db, created.postId);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
  });
});

// ---------------------------------------------------------------------------
// F2 · 通知清理（write.ts:600-621：LIMIT 2 歧义跳过 + 参数绑定）
// ---------------------------------------------------------------------------

describe("F2 回复删除的通知清理：歧义跳过、精确匹配、无注入面", () => {
  it("F2-1 同一 actor 同毫秒双回复：同键通知歧义跳过，两条都保留且多删 0 行", async () => {
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      now: NOW,
      rawInput: postInput({ bodyMarkdown: "等待回复" }),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const postId = created.postId;

    const sameNow = new Date(NOW.getTime() + MINUTE);
    const first = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "同刻第一声" },
      now: sameNow,
    });
    const second = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "同刻第二声" },
      now: sameNow,
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    const unrelatedId = await seedNotification(f.db, {
      recipientUserId: f.owner.id,
      targetId: "unrelated-post",
      actorDisplay: "第三方通知",
    });
    const before = await f.db.execute({
      sql: "SELECT id FROM notifications WHERE target_id = ? ORDER BY id",
      args: [postId],
    });
    expect(before.rows).toHaveLength(2);
    const totalBefore = await count(f.db, "notifications");

    const removedFirst = await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: first.replyId,
      now: new Date(NOW.getTime() + 3 * MINUTE),
    });
    expect(removedFirst.ok).toBe(true);
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(2);
    expect(await count(f.db, "notifications")).toBe(totalBefore);

    const removedSecond = await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: second.replyId,
      now: new Date(NOW.getTime() + 4 * MINUTE),
    });
    expect(removedSecond.ok).toBe(true);
    // 同键无法唯一识别，宁可多留也不误删：两条通知仍在，且他人通知未受影响。
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(2);
    expect(await count(f.db, "notifications", "target_id = ?", ["unrelated-post"])).toBe(1);
    expect(await count(f.db, "notifications", "id = ?", [unrelatedId])).toBe(1);
    expect(await count(f.db, "notifications")).toBe(totalBefore);
  });

  it("F2-2 同一 actor 不同毫秒：删除一条精确清理该条通知，另一条保留", async () => {
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      now: NOW,
      rawInput: postInput({ bodyMarkdown: "等待两次回复" }),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const postId = created.postId;

    const firstAt = new Date(NOW.getTime() + MINUTE);
    const secondAt = new Date(NOW.getTime() + 2 * MINUTE);
    const first = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "先到" },
      now: firstAt,
    });
    const second = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "后到" },
      now: secondAt,
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(2);

    const removed = await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: first.replyId,
      now: new Date(NOW.getTime() + 3 * MINUTE),
    });
    expect(removed.ok).toBe(true);
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(1);
    const remaining = await f.db.execute({
      sql: "SELECT actor_display, created_at FROM notifications WHERE target_id = ?",
      args: [postId],
    });
    expect(remaining.rows[0]?.["created_at"]).toBe(secondAt.toISOString());
    expect(remaining.rows[0]?.["actor_display"]).toBe(f.other.username);
  });

  it("F2-3 不同 actor 同毫秒：删 A 只清 A 的通知，B 的通知保留", async () => {
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      now: NOW,
      rawInput: postInput({ bodyMarkdown: "等待不同读者" }),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const postId = created.postId;

    const sameNow = new Date(NOW.getTime() + MINUTE);
    const a = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "甲读者" },
      now: sameNow,
    });
    const b = await createSalonReply(f.db, {
      actor: f.third,
      postId,
      rawInput: { contentMarkdown: "乙读者" },
      now: sameNow,
    });
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(2);

    const removed = await deleteSalonReply(f.db, {
      actor: f.other,
      postId,
      replyId: a.replyId,
      now: new Date(NOW.getTime() + 2 * MINUTE),
    });
    expect(removed.ok).toBe(true);
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(1);
    expect(
      await count(f.db, "notifications", "target_id = ? AND actor_display = ?", [
        postId,
        f.other.username,
      ]),
    ).toBe(0);
    expect(
      await count(f.db, "notifications", "target_id = ? AND actor_display = ?", [
        postId,
        f.third.username,
      ]),
    ).toBe(1);
  });

  it("F2-4 清理条件全部参数绑定：恶意 actor_display 不扩大删除面", async () => {
    const hostileId = await seedUser(f.db, {
      username: "x' OR 1=1 --",
      profileNickname: "x' OR 1=1 --",
    });
    const hostile = actor(hostileId, "x' OR 1=1 --");

    const created = await createSalonPost(f.db, {
      actor: f.owner,
      now: NOW,
      rawInput: postInput({ bodyMarkdown: "等待可疑回复" }),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const postId = created.postId;

    const reply = await createSalonReply(f.db, {
      actor: hostile,
      postId,
      rawInput: { contentMarkdown: "正常内容" },
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    const bystanderId = await seedNotification(f.db, {
      recipientUserId: f.owner.id,
      targetId: "bystander-post",
      actorDisplay: "旁观通知",
    });
    expect(await count(f.db, "notifications")).toBe(2);

    const removed = await deleteSalonReply(f.db, {
      actor: hostile,
      postId,
      replyId: reply.replyId,
      now: new Date(NOW.getTime() + 2 * MINUTE),
    });
    expect(removed.ok).toBe(true);
    expect(
      await count(f.db, "notifications", "target_id = ? AND actor_display = ?", [
        postId,
        hostile.username,
      ]),
    ).toBe(0);
    expect(await count(f.db, "notifications", "id = ?", [bystanderId])).toBe(1);
    expect(await count(f.db, "notifications")).toBe(1);

    const source = readFileSync(
      new URL("../apps/web/src/server/salon/write.ts", import.meta.url),
      "utf8",
    );
    const deleteLines = source
      .split("\n")
      .filter((line) => line.includes("DELETE FROM notifications"));
    expect(deleteLines.length).toBeGreaterThan(0);
    for (const line of deleteLines) {
      expect(line).toContain("?");
      expect(line).not.toContain("${");
    }
    expect(source).toContain("DELETE FROM notifications WHERE id = ?");
    expect(source).toContain("AND target_id = ? AND recipient_user_id = ?");
    expect(source).toContain("AND actor_display = ? AND created_at = ?");
    expect(source).toContain("LIMIT 2");
  });
});

// ---------------------------------------------------------------------------
// F3 · 硬删悬空（write.ts:446-467）
// ---------------------------------------------------------------------------

describe("F3 硬删/软删与通知悬空", () => {
  it("F3-1 hard delete：同事务清除该 target_id 的 salon_replied 通知，其他通知保留", async () => {
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      now: NOW,
      rawInput: postInput({ bodyMarkdown: "将被硬删" }),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const postId = created.postId;

    const danglingId = await seedNotification(f.db, {
      recipientUserId: f.owner.id,
      targetId: postId,
      actorDisplay: "旧通知",
    });
    const bystanderId = await seedNotification(f.db, {
      recipientUserId: f.owner.id,
      targetId: "other-target",
      actorDisplay: "旁观通知",
    });

    const deleted = await deleteSalonPost(f.db, {
      actor: f.owner,
      postId,
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.mode).toBe("hard");
    expect(await readPost(f.db, postId)).toBeNull();
    expect(await count(f.db, "notifications", "id = ?", [danglingId])).toBe(0);
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(0);
    expect(await count(f.db, "notifications", "id = ?", [bystanderId])).toBe(1);
  });

  it("F3-2 soft delete：通知保留，target_url 仍指向占位帖子", async () => {
    const created = await createSalonPost(f.db, {
      actor: f.owner,
      now: NOW,
      rawInput: postInput({ bodyMarkdown: "有回复只能软删" }),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const postId = created.postId;

    const reply = await createSalonReply(f.db, {
      actor: f.other,
      postId,
      rawInput: { contentMarkdown: "留下回复" },
      now: new Date(NOW.getTime() + MINUTE),
    });
    expect(reply.ok).toBe(true);
    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(1);

    const deleted = await deleteSalonPost(f.db, {
      actor: f.owner,
      postId,
      now: new Date(NOW.getTime() + 2 * MINUTE),
    });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.mode).toBe("soft");

    const placeholder = await readPost(f.db, postId);
    expect(placeholder).not.toBeNull();
    expect(placeholder?.["deleted_at"]).not.toBeNull();
    expect(placeholder?.["is_collapsed"]).toBe(1);
    expect(placeholder?.["collapsed_reason"]).toBe("deleted");
    expect(placeholder?.["body_markdown"]).toBe("");

    expect(await count(f.db, "notifications", "target_id = ?", [postId])).toBe(1);
    const notification = await f.db.execute({
      sql: "SELECT target_url FROM notifications WHERE target_id = ?",
      args: [postId],
    });
    expect(notification.rows[0]?.["target_url"]).toBe(`/salon/threads/${postId}`);
  });
});
