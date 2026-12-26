/**
 * P6 — MT-P6-03 `salon_replied` notification.
 *
 * The recipient is chosen inside the same `INSERT … SELECT` that writes the
 * row, so these cases assert the SQL gate itself: self-reply, suspended and
 * deactivated owners must all produce zero rows without throwing.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "../packages/db/src/client";
import { withWriteTransaction } from "../apps/web/src/server/auth/identity";
import {
  insertSalonReplyNotification,
  SALON_NOTIFICATION_EXCERPT_MAX,
} from "../apps/web/src/server/salon/notify";
import {
  countRows,
  createP2Database,
  isoAt,
  seedAuthor,
  seedSalonPost,
  seedUser,
} from "./helpers/p2-db";

const NOW = new Date("2026-12-09T01:00:00.000Z");
const NOW_ISO = NOW.toISOString();

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
});

afterEach(() => {
  handle.client.close();
});

interface NotificationRow {
  readonly id: string;
  readonly recipient_user_id: string;
  readonly recipient_author_id: string | null;
  readonly type: string;
  readonly actor_display: string;
  readonly target_type: string;
  readonly target_id: string;
  readonly target_url: string;
  readonly excerpt: string;
  readonly created_at: string;
  readonly read_at: string | null;
}

async function loadNotifications(): Promise<NotificationRow[]> {
  const result = await handle.client.execute(
    "SELECT * FROM notifications ORDER BY created_at ASC, id ASC",
  );
  return result.rows as unknown as NotificationRow[];
}

describe("insertSalonReplyNotification", () => {
  it("inserts a salon_replied notification for the other active post owner", async () => {
    const owner = await seedUser(handle.client, { username: "owner" });
    const author = await seedAuthor(handle.client, { slug: "poster", claimedByUserId: owner });
    const postId = await seedSalonPost(handle.client, {
      userId: owner,
      authorId: author,
      displayName: "帖主",
    });
    const replier = await seedUser(handle.client, { username: "replier" });

    await expect(
      insertSalonReplyNotification(handle.client, {
        postId,
        replyUserId: replier,
        replyDisplayName: "回帖者",
        replyHtml: "<p>写得真好</p>",
        now: NOW,
      }),
    ).resolves.toBe(true);

    const rows = await loadNotifications();
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    expect(row.recipient_user_id).toBe(owner);
    expect(row.recipient_author_id).toBe(author);
    expect(row.type).toBe("salon_replied");
    expect(row.actor_display).toBe("回帖者");
    expect(row.target_type).toBe("salon_post");
    expect(row.target_id).toBe(postId);
    expect(row.target_url).toBe(`/salon/threads/${postId}`);
    expect(row.excerpt).toBe("写得真好");
    expect(row.created_at).toBe(NOW_ISO);
    expect(row.read_at).toBeNull();
  });

  it("leaves recipient_author_id null when the post has no bound pen name", async () => {
    const owner = await seedUser(handle.client);
    const postId = await seedSalonPost(handle.client, { userId: owner });
    const replier = await seedUser(handle.client);

    await expect(
      insertSalonReplyNotification(handle.client, {
        postId,
        replyUserId: replier,
        replyDisplayName: "路人",
        replyHtml: "<p>浏览</p>",
        now: NOW,
      }),
    ).resolves.toBe(true);

    expect((await loadNotifications())[0]?.recipient_author_id).toBeNull();
  });

  it("does not notify a post owner about their own reply", async () => {
    const owner = await seedUser(handle.client);
    const postId = await seedSalonPost(handle.client, { userId: owner });

    await expect(
      insertSalonReplyNotification(handle.client, {
        postId,
        replyUserId: owner,
        replyDisplayName: "帖主",
        replyHtml: "<p>补充一点</p>",
        now: NOW,
      }),
    ).resolves.toBe(false);

    expect(await countRows(handle.client, "notifications")).toBe(0);
  });

  it("does not notify a suspended owner", async () => {
    const owner = await seedUser(handle.client, { status: "suspended" });
    const postId = await seedSalonPost(handle.client, { userId: owner });
    const replier = await seedUser(handle.client);

    await expect(
      insertSalonReplyNotification(handle.client, {
        postId,
        replyUserId: replier,
        replyDisplayName: "回帖者",
        replyHtml: "<p>你好</p>",
        now: NOW,
      }),
    ).resolves.toBe(false);

    expect(await countRows(handle.client, "notifications")).toBe(0);
  });

  it("does not notify a deactivated or disabled owner", async () => {
    const deactivated = await seedUser(handle.client, { status: "deactivated" });
    const deactivatedPost = await seedSalonPost(handle.client, { userId: deactivated });
    const disabled = await seedUser(handle.client, { isActive: 0 });
    const disabledPost = await seedSalonPost(handle.client, { userId: disabled });
    const replier = await seedUser(handle.client);

    await expect(
      insertSalonReplyNotification(handle.client, {
        postId: deactivatedPost,
        replyUserId: replier,
        replyDisplayName: "回帖者",
        replyHtml: "<p>你好</p>",
        now: NOW,
      }),
    ).resolves.toBe(false);
    await expect(
      insertSalonReplyNotification(handle.client, {
        postId: disabledPost,
        replyUserId: replier,
        replyDisplayName: "回帖者",
        replyHtml: "<p>你好</p>",
        now: NOW,
      }),
    ).resolves.toBe(false);

    expect(await countRows(handle.client, "notifications")).toBe(0);
  });

  it("returns false when the post does not exist", async () => {
    const owner = await seedUser(handle.client);
    const replier = await seedUser(handle.client);
    await seedSalonPost(handle.client, { userId: owner });

    await expect(
      insertSalonReplyNotification(handle.client, {
        postId: "missing-post",
        replyUserId: replier,
        replyDisplayName: "回帖者",
        replyHtml: "<p>你好</p>",
        now: NOW,
      }),
    ).resolves.toBe(false);

    expect(await countRows(handle.client, "notifications")).toBe(0);
  });

  it("strips markup and decodes entities into a single-line excerpt", async () => {
    const owner = await seedUser(handle.client);
    const postId = await seedSalonPost(handle.client, { userId: owner });
    const replier = await seedUser(handle.client);

    await insertSalonReplyNotification(handle.client, {
      postId,
      replyUserId: replier,
      replyDisplayName: "回帖者",
      replyHtml: "<p>引用《风》&amp;<br>接着说&nbsp;&quot;好&quot;</p>",
      now: NOW,
    });

    const row = (await loadNotifications())[0]!;
    expect(row.excerpt).toBe('引用《风》& 接着说 "好"');
    expect(row.excerpt).not.toContain("<");
  });

  it("clamps the excerpt to exactly 100 characters and keeps shorter text intact", async () => {
    const owner = await seedUser(handle.client);
    const postId = await seedSalonPost(handle.client, { userId: owner });
    const replier = await seedUser(handle.client);

    await insertSalonReplyNotification(handle.client, {
      postId,
      replyUserId: replier,
      replyDisplayName: "回帖者",
      replyHtml: `<p>${"短".repeat(SALON_NOTIFICATION_EXCERPT_MAX)}</p>`,
      now: NOW,
    });
    expect((await loadNotifications())[0]?.excerpt).toBe("短".repeat(100));

    await handle.client.execute("DELETE FROM notifications");
    await insertSalonReplyNotification(handle.client, {
      postId,
      replyUserId: replier,
      replyDisplayName: "回帖者",
      replyHtml: `<p>${"长".repeat(140)}</p>`,
      now: NOW,
    });
    expect((await loadNotifications())[0]?.excerpt).toBe("长".repeat(100));
  });

  it("truncates by code point so astral characters are never split", async () => {
    const owner = await seedUser(handle.client);
    const postId = await seedSalonPost(handle.client, { userId: owner });
    const replier = await seedUser(handle.client);

    await insertSalonReplyNotification(handle.client, {
      postId,
      replyUserId: replier,
      replyDisplayName: "回帖者",
      replyHtml: `<p>${"🙂".repeat(120)}</p>`,
      now: NOW,
    });

    const excerpt = (await loadNotifications())[0]?.excerpt ?? "";
    expect(Array.from(excerpt)).toHaveLength(SALON_NOTIFICATION_EXCERPT_MAX);
    expect(excerpt).toBe("🙂".repeat(100));
  });

  it("composes inside a write transaction and rolls back with it", async () => {
    const owner = await seedUser(handle.client);
    const postId = await seedSalonPost(handle.client, { userId: owner });
    const replier = await seedUser(handle.client);

    await expect(
      withWriteTransaction(handle.client, async (tx) => {
        const inserted = await insertSalonReplyNotification(tx as never, {
          postId,
          replyUserId: replier,
          replyDisplayName: "回帖者",
          replyHtml: "<p>事务内</p>",
          now: NOW,
        });
        expect(inserted).toBe(true);
        throw new Error("force rollback");
      }),
    ).rejects.toThrow("force rollback");

    expect(await countRows(handle.client, "notifications")).toBe(0);

    await withWriteTransaction(handle.client, async (tx) => {
      await insertSalonReplyNotification(tx as never, {
        postId,
        replyUserId: replier,
        replyDisplayName: "回帖者",
        replyHtml: "<p>提交</p>",
        now: NOW,
      });
    });
    expect(await countRows(handle.client, "notifications")).toBe(1);
  });

  it("keeps the notification timestamp tied to the supplied clock", async () => {
    const owner = await seedUser(handle.client);
    const postId = await seedSalonPost(handle.client, { userId: owner });
    const replier = await seedUser(handle.client);

    await insertSalonReplyNotification(handle.client, {
      postId,
      replyUserId: replier,
      replyDisplayName: "回帖者",
      replyHtml: "<p>稍后</p>",
      now: new Date(isoAt(3_600_000)),
    });

    expect((await loadNotifications())[0]?.created_at).toBe(isoAt(3_600_000));
  });
});
