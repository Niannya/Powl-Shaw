import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { filterBookshelfItems, loadBookshelf } from "../apps/web/src/server/works/bookshelf";
import {
  createP2Database,
  isoAt,
  seedAuthor,
  seedReadingBook,
  seedUser,
  seedWork,
  seedWorkMark,
} from "./helpers/p2-db";

type Database = Awaited<ReturnType<typeof createP2Database>>;

let db: Database;

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(async () => {
  await db.client.close();
});

describe("private per-account bookshelf", () => {
  it("collects only the acting account's work and reading-book marks", async () => {
    const owner = await seedUser(db.client, { username: "shelf-owner", role: "member" });
    const other = await seedUser(db.client, { username: "shelf-other", role: "member" });
    const author = await seedAuthor(db.client, {
      slug: "shelf-pen",
      displayName: "书架笔名",
      claimedByUserId: owner,
    });
    const workId = await seedWork(db.client, { slug: "shelf-work", title: "甲作品" });
    const bookId = await seedReadingBook(db.client, {
      slug: "shelf-book",
      title: "共读书",
      uploadedById: owner,
    });

    await seedWorkMark(db.client, {
      userId: owner,
      authorId: author,
      targetId: workId,
      liked: 1,
      readStatus: "reading",
      tags: ["科幻"],
      shortMemo: "自己的备忘",
      isPublic: 0,
      updatedAt: isoAt(1_000),
    });
    await seedWorkMark(db.client, {
      userId: owner,
      targetType: "reading_book",
      targetId: bookId,
      readStatus: "done",
      updatedAt: isoAt(2_000),
    });
    await seedWorkMark(db.client, {
      userId: other,
      authorId: author,
      targetId: workId,
      readStatus: "done",
      shortMemo: "别人的备忘",
      updatedAt: isoAt(3_000),
    });

    const view = await loadBookshelf(db.client, { id: owner, status: "active" });

    expect(view.items).toHaveLength(2);
    expect(view.items.map((item) => item.title)).toEqual(["共读书", "甲作品"]);
    expect(view.items.map((item) => item.shortMemo)).not.toContain("别人的备忘");
    expect(view.items[1]).toMatchObject({
      targetType: "work",
      slug: "shelf-work",
      readStatus: "reading",
      liked: true,
      tags: ["科幻"],
      shortMemo: "自己的备忘",
    });
    expect(view.counts).toEqual({ all: 2, wish: 0, reading: 1, done: 1, liked: 1 });
  });

  it("hides deleted reading books and restores their existing marks", async () => {
    const id = await seedUser(db.client);
    const book = await seedReadingBook(db.client, { uploadedById: id });
    await seedWorkMark(db.client, {
      userId: id,
      targetType: "reading_book",
      targetId: book,
      readStatus: "reading",
    });
    for (const deletedAt of [isoAt(0), null]) {
      await db.client.execute({
        sql: "UPDATE reading_books SET deleted_at=? WHERE id=?",
        args: [deletedAt, book],
      });
      const view = await loadBookshelf(db.client, { id, status: "active" });
      expect(view.counts.reading).toBe(deletedAt ? 0 : 1);
    }
  });

  it("keeps read status and likes independent, and filters without re-querying", async () => {
    const owner = await seedUser(db.client, { username: "shelf-filter" });
    const workIds = [
      await seedWork(db.client, { slug: "filter-wish", title: "想读" }),
      await seedWork(db.client, { slug: "filter-reading", title: "在读" }),
      await seedWork(db.client, { slug: "filter-done", title: "已读" }),
      await seedWork(db.client, { slug: "filter-liked", title: "只喜欢" }),
    ];

    await seedWorkMark(db.client, {
      userId: owner,
      targetId: workIds[0]!,
      readStatus: "wish",
      liked: 1,
      updatedAt: isoAt(1_000),
    });
    await seedWorkMark(db.client, {
      userId: owner,
      targetId: workIds[1]!,
      readStatus: "reading",
      updatedAt: isoAt(2_000),
    });
    await seedWorkMark(db.client, {
      userId: owner,
      targetId: workIds[2]!,
      readStatus: "done",
      updatedAt: isoAt(3_000),
    });
    await seedWorkMark(db.client, {
      userId: owner,
      targetId: workIds[3]!,
      readStatus: null,
      liked: 1,
      updatedAt: isoAt(4_000),
    });

    const view = await loadBookshelf(db.client, { id: owner, status: "active" });

    expect(view.counts).toEqual({ all: 4, wish: 1, reading: 1, done: 1, liked: 2 });
    expect(filterBookshelfItems(view.items, "all")).toHaveLength(4);
    expect(filterBookshelfItems(view.items, "liked").map((item) => item.title)).toEqual([
      "只喜欢",
      "想读",
    ]);
    expect(filterBookshelfItems(view.items, "wish").map((item) => item.title)).toEqual(["想读"]);
  });

  it("applies the existing work audience policy: members_only needs an active account", async () => {
    const owner = await seedUser(db.client, { username: "shelf-suspended", status: "suspended" });
    const published = await seedWork(db.client, { slug: "vis-published", title: "公开" });
    const membersOnly = await seedWork(db.client, {
      slug: "vis-members",
      title: "成员",
      visibility: "members_only",
    });
    const draft = await seedWork(db.client, {
      slug: "vis-draft",
      title: "草稿",
      visibility: "draft",
    });
    const sealed = await seedWork(db.client, {
      slug: "vis-sealed",
      title: "封存",
      visibility: "submitted_sealed",
    });
    const pending = await seedWork(db.client, {
      slug: "vis-pending",
      title: "待审",
      visibility: "pending_review",
    });

    for (const [index, id] of [published, membersOnly, draft, sealed, pending].entries()) {
      await seedWorkMark(db.client, {
        userId: owner,
        targetId: id,
        readStatus: "wish",
        updatedAt: isoAt(index * 1_000),
      });
    }

    const suspendedView = await loadBookshelf(db.client, { id: owner, status: "suspended" });
    expect(suspendedView.items.map((item) => item.title)).toEqual(["公开"]);

    await db.client.execute({
      sql: "UPDATE users SET status = 'active' WHERE id = ?",
      args: [owner],
    });
    const activeView = await loadBookshelf(db.client, { id: owner, status: "active" });
    expect(activeView.items.map((item) => item.title).sort()).toEqual(["公开", "成员"]);
  });

  it("hides taken-down reading books but keeps the other co-reading states", async () => {
    const owner = await seedUser(db.client, { username: "shelf-reading" });
    const active = await seedReadingBook(db.client, {
      slug: "book-active",
      title: "在读共读",
      status: "active",
      uploadedById: owner,
    });
    const concluded = await seedReadingBook(db.client, {
      slug: "book-concluded",
      title: "已完结共读",
      status: "concluded",
      uploadedById: owner,
    });
    const takenDown = await seedReadingBook(db.client, {
      slug: "book-taken-down",
      title: "版权撤下",
      status: "taken_down",
      uploadedById: owner,
    });

    for (const [index, id] of [active, concluded, takenDown].entries()) {
      await seedWorkMark(db.client, {
        userId: owner,
        targetType: "reading_book",
        targetId: id,
        readStatus: "done",
        updatedAt: isoAt(index * 1_000),
      });
    }
    await seedWorkMark(db.client, {
      userId: owner,
      targetType: "reading_book",
      targetId: "missing-book",
      readStatus: "done",
      updatedAt: isoAt(9_000),
    });

    const view = await loadBookshelf(db.client, { id: owner, status: "active" });
    expect(view.items.map((item) => item.title).sort()).toEqual(["在读共读", "已完结共读"]);
  });

  it("keeps shelf ownership on user_id, independent of author_id and is_public", async () => {
    const reader = await seedUser(db.client, { username: "shelf-reader" });
    const penOwner = await seedUser(db.client, { username: "shelf-pen-owner" });
    const pen = await seedAuthor(db.client, {
      slug: "foreign-pen",
      displayName: "他人的笔名",
      claimedByUserId: penOwner,
    });
    const workId = await seedWork(db.client, { slug: "ownership-work", title: "归属作品" });

    await seedWorkMark(db.client, {
      userId: reader,
      authorId: null,
      targetId: workId,
      readStatus: "done",
      isPublic: 0,
      updatedAt: isoAt(1_000),
    });
    await seedWorkMark(db.client, {
      userId: penOwner,
      authorId: pen,
      targetId: workId,
      readStatus: "wish",
      updatedAt: isoAt(2_000),
    });

    const readerView = await loadBookshelf(db.client, { id: reader, status: "active" });
    expect(readerView.items).toHaveLength(1);
    expect(readerView.items[0]?.title).toBe("归属作品");

    const penOwnerView = await loadBookshelf(db.client, { id: penOwner, status: "active" });
    expect(penOwnerView.items).toHaveLength(1);
    expect(penOwnerView.items[0]?.readStatus).toBe("wish");

    const anonymousView = await loadBookshelf(db.client, { id: "no-such-user", status: "active" });
    expect(anonymousView.items).toEqual([]);
  });

  it("lets every role load its own shelf, including staff without a pen name", async () => {
    const member = await seedUser(db.client, { username: "shelf-member", role: "member" });
    const curator = await seedUser(db.client, { username: "shelf-curator", role: "curator" });
    const admin = await seedUser(db.client, { username: "shelf-admin", role: "admin" });
    const workId = await seedWork(db.client, { slug: "roles-work", title: "各角色" });

    for (const [index, userId] of [member, curator, admin].entries()) {
      await seedWorkMark(db.client, {
        userId,
        targetId: workId,
        readStatus: "wish",
        updatedAt: isoAt(index * 1_000),
      });
    }

    for (const [userId, status] of [
      [member, "active"],
      [curator, "active"],
      [admin, "active"],
    ] as const) {
      const view = await loadBookshelf(db.client, { id: userId, status });
      expect(view.items).toHaveLength(1);
      expect(view.counts.all).toBe(1);
    }
  });

  it("normalizes stored tags and memo without trusting mark input", async () => {
    const owner = await seedUser(db.client, { username: "shelf-normalize" });
    const workId = await seedWork(db.client, { slug: "normalize-work", title: "规范化" });

    await seedWorkMark(db.client, {
      userId: owner,
      targetId: workId,
      readStatus: "reading",
      tags: [" 科幻 ", "", "x".repeat(25), "a", "b", "c", "d", "e"],
      shortMemo: "m".repeat(200),
      updatedAt: isoAt(1_000),
    });

    const view = await loadBookshelf(db.client, { id: owner, status: "active" });
    expect(view.items[0]?.tags).toEqual(["科幻", "a", "b", "c", "d"]);
    expect(view.items[0]?.shortMemo).toHaveLength(140);
  });

  it("returns an empty shelf and zero counts for an account with no marks", async () => {
    const owner = await seedUser(db.client, { username: "shelf-empty" });
    const view = await loadBookshelf(db.client, { id: owner, status: "active" });
    expect(view.items).toEqual([]);
    expect(view.counts).toEqual({ all: 0, wish: 0, reading: 0, done: 0, liked: 0 });
  });
});
