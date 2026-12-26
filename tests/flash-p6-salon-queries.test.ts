/**
 * P6 · MT-P6-06 — salon read models (`/salon` portal, notes, threads, thread detail).
 *
 * Every case opens a fresh migrated `:memory:` database. The loaders receive the
 * real libSQL client and the real reference/micro-card/quote helpers, so the
 * assertions cover the composed projection rather than a mocked shape.
 */
import { describe, expect, it } from "vitest";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import {
  getSalonNotesView,
  getSalonPortalView,
  getSalonThreadsView,
  loadSalonNotesView,
  loadSalonPortalView,
  loadSalonThreadDetailView,
  loadSalonThreadsView,
} from "../apps/web/src/server/queries/salon";
import type { SessionActor } from "../apps/web/src/server/auth/session";
import {
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedChapter,
  seedSalonPost,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedWorkMark,
} from "./helpers/p2-db";

const MINUTE = 60_000;
const NOW = new Date(P2_NOW);

type Database = DatabaseHandle;

interface ActorIds {
  readonly owner: string;
  readonly other: string;
  readonly admin: string;
  readonly ownerActor: SessionActor;
  readonly otherActor: SessionActor;
  readonly adminActor: SessionActor;
}

async function setup(): Promise<{ handle: Database; ids: ActorIds }> {
  const handle = await createP2Database();
  const owner = await seedUser(handle.client, { username: "owner" });
  const other = await seedUser(handle.client, { username: "other" });
  const admin = await seedUser(handle.client, { username: "admin", role: "admin" });
  const actor = (id: string, username: string, role: SessionActor["role"]): SessionActor => ({
    id,
    username,
    role,
    status: "active",
  });
  return {
    handle,
    ids: {
      owner,
      other,
      admin,
      ownerActor: actor(owner, "owner", "member"),
      otherActor: actor(other, "other", "member"),
      adminActor: actor(admin, "admin", "admin"),
    },
  };
}

/** Update storage-only columns the shared salad seed helper does not expose. */
async function setPost(
  client: LibsqlClient,
  postId: string,
  fields: Readonly<Record<string, string | number | null>>,
): Promise<void> {
  const entries = Object.entries(fields);
  await client.execute({
    sql: `UPDATE salon_posts SET ${entries.map(([key]) => `${key} = ?`).join(", ")} WHERE id = ?`,
    args: [...entries.map(([, value]) => value), postId],
  });
}

interface QuotePostInput {
  readonly id: string;
  readonly userId: string;
  readonly channel?: "notes" | "threads";
  readonly title?: string;
  readonly bodyHtml?: string;
  readonly visibility?: "public" | "members_only";
  readonly createdAt?: string;
  readonly lastActivityAt?: string;
  readonly workId: string;
  readonly quoteText?: string;
}

async function seedQuotePost(client: LibsqlClient, input: QuotePostInput): Promise<string> {
  await seedSalonPost(client, {
    id: input.id,
    userId: input.userId,
    channel: input.channel ?? "threads",
    title: input.title ?? "摘句",
    bodyHtml: input.bodyHtml ?? "<p>正文</p>",
    visibility: input.visibility ?? "public",
    createdAt: input.createdAt ?? P2_NOW,
    lastActivityAt: input.lastActivityAt ?? input.createdAt ?? P2_NOW,
  });
  await setPost(client, input.id, {
    source_work_id: input.workId,
    source_ref_json: JSON.stringify({
      targetType: "work",
      workId: input.workId,
      slug: "quoted-work",
      chapterIndex: null,
      quoteText: input.quoteText ?? "被引用的句子",
    }),
  });
  return input.id;
}

async function seedWorkWithAuthor(
  client: LibsqlClient,
  input: {
    id?: string;
    slug?: string;
    title?: string;
    visibility?: "draft" | "pending_review" | "submitted_sealed" | "published" | "members_only";
    authorDisplayName?: string;
    isRevealed?: 0 | 1;
  } = {},
): Promise<{ workId: string; authorId: string }> {
  const ownerId = await seedUser(client);
  const authorId = await seedAuthor(client, {
    displayName: input.authorDisplayName ?? "作者甲",
    claimedByUserId: ownerId,
  });
  const workId = await seedWork(client, {
    ...(input.id === undefined ? {} : { id: input.id }),
    slug: input.slug ?? `work-${Math.random().toString(36).slice(2, 10)}`,
    title: input.title ?? "被引用的作品",
    visibility: input.visibility ?? "published",
  });
  await seedWorkAuthor(client, {
    workId,
    authorId,
    isRevealed: input.isRevealed ?? 1,
  });
  return { workId, authorId };
}

async function seedNote(
  client: LibsqlClient,
  ids: ActorIds,
  input: {
    id: string;
    title?: string;
    createdAt?: string;
    lastActivityAt?: string;
    visibility?: "public" | "members_only";
    isPinned?: 0 | 1;
    deletedAt?: string | null;
    referencedWorkIds?: string[];
    userId?: string;
  },
): Promise<string> {
  await seedSalonPost(client, {
    id: input.id,
    userId: input.userId ?? ids.owner,
    channel: "notes",
    title: input.title ?? input.id,
    bodyHtml: `<p>${input.title ?? input.id}</p>`,
    visibility: input.visibility ?? "public",
    createdAt: input.createdAt ?? P2_NOW,
    lastActivityAt: input.lastActivityAt ?? input.createdAt ?? P2_NOW,
    deletedAt: input.deletedAt ?? null,
    referencedWorkIds: input.referencedWorkIds ?? [],
  });
  if (input.isPinned === 1) {
    await setPost(client, input.id, { is_pinned: 1 });
  }
  return input.id;
}

async function seedThread(
  client: LibsqlClient,
  ids: ActorIds,
  input: {
    id: string;
    title?: string;
    createdAt?: string;
    lastActivityAt?: string;
    visibility?: "public" | "members_only";
    isPinned?: 0 | 1;
    deletedAt?: string | null;
    referencedWorkIds?: string[];
    userId?: string;
  },
): Promise<string> {
  await seedSalonPost(client, {
    id: input.id,
    userId: input.userId ?? ids.owner,
    channel: "threads",
    title: input.title ?? input.id,
    bodyHtml: `<p>${input.title ?? input.id}</p>`,
    visibility: input.visibility ?? "public",
    createdAt: input.createdAt ?? P2_NOW,
    lastActivityAt: input.lastActivityAt ?? input.createdAt ?? P2_NOW,
    deletedAt: input.deletedAt ?? null,
    referencedWorkIds: input.referencedWorkIds ?? [],
  });
  if (input.isPinned === 1) {
    await setPost(client, input.id, { is_pinned: 1 });
  }
  return input.id;
}

async function seedReply(
  client: LibsqlClient,
  input: {
    id: string;
    postId: string;
    userId: string;
    displayName?: string;
    contentHtml?: string;
    createdAt?: string;
  },
): Promise<string> {
  await client.execute({
    sql: `INSERT INTO salon_replies
            (id, post_id, user_id, author_id, display_name, content_html, created_at)
          VALUES (?, ?, ?, NULL, ?, ?, ?)`,
    args: [
      input.id,
      input.postId,
      input.userId,
      input.displayName ?? "回复者",
      input.contentHtml ?? `<p>${input.id}</p>`,
      input.createdAt ?? P2_NOW,
    ],
  });
  return input.id;
}

function jsonOf(view: unknown): string {
  return JSON.stringify(view);
}

describe("loadSalonPortalView", () => {
  it("returns 5 notes and 7 threads for a guest, newest activity first", async () => {
    const { handle, ids } = await setup();
    for (let index = 0; index < 7; index += 1) {
      await seedNote(handle.client, ids, {
        id: `note-${index}`,
        createdAt: isoAt(index * MINUTE),
        lastActivityAt: isoAt(index * MINUTE),
      });
    }
    for (let index = 0; index < 9; index += 1) {
      await seedThread(handle.client, ids, {
        id: `thread-${index}`,
        createdAt: isoAt(index * MINUTE),
        lastActivityAt: isoAt(index * MINUTE),
      });
    }

    const view = await loadSalonPortalView(handle.client, null, NOW);

    expect(view.latestNotes).toHaveLength(5);
    expect(view.latestThreads).toHaveLength(7);
    expect(view.latestNotes.map((item) => item.postRef)).toEqual([
      "note-6",
      "note-5",
      "note-4",
      "note-3",
      "note-2",
    ]);
    expect(view.latestThreads.map((item) => item.postRef)).toEqual([
      "thread-8",
      "thread-7",
      "thread-6",
      "thread-5",
      "thread-4",
      "thread-3",
      "thread-2",
    ]);
    expect(view.latestNotes.every((item) => item.post.channel === "notes")).toBe(true);
    expect(view.latestThreads.every((item) => item.post.channel === "threads")).toBe(true);
  });

  it("puts pinned posts before newer activity in both cabins", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, { id: "note-old-pinned", isPinned: 1 });
    await seedNote(handle.client, ids, {
      id: "note-new",
      createdAt: isoAt(10 * MINUTE),
      lastActivityAt: isoAt(10 * MINUTE),
    });
    await seedThread(handle.client, ids, { id: "thread-old-pinned", isPinned: 1 });
    await seedThread(handle.client, ids, {
      id: "thread-new",
      createdAt: isoAt(10 * MINUTE),
      lastActivityAt: isoAt(10 * MINUTE),
    });

    const view = await loadSalonPortalView(handle.client, null, NOW);

    expect(view.latestNotes[0]?.postRef).toBe("note-old-pinned");
    expect(view.latestThreads[0]?.postRef).toBe("thread-old-pinned");
  });

  it("never leaks members_only notes or threads to a guest", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, {
      id: "note-public",
      title: "公开动态",
    });
    await seedNote(handle.client, ids, {
      id: "note-members",
      title: "会员密语不可见",
      visibility: "members_only",
    });
    await seedThread(handle.client, ids, {
      id: "thread-public",
      title: "公开长谈",
    });
    await seedThread(handle.client, ids, {
      id: "thread-members",
      title: "会员长谈不可见",
      visibility: "members_only",
    });

    const guestView = await loadSalonPortalView(handle.client, null, NOW);
    const memberView = await loadSalonPortalView(handle.client, ids.ownerActor, NOW);

    expect(guestView.latestNotes.map((item) => item.postRef)).toEqual(["note-public"]);
    expect(guestView.latestThreads.map((item) => item.postRef)).toEqual(["thread-public"]);
    expect(jsonOf(guestView)).not.toContain("会员密语不可见");
    expect(jsonOf(guestView)).not.toContain("会员长谈不可见");
    expect(memberView.latestNotes.map((item) => item.postRef)).toEqual([
      "note-members",
      "note-public",
    ]);
    expect(memberView.latestThreads.map((item) => item.postRef)).toEqual([
      "thread-members",
      "thread-public",
    ]);
  });

  it("excludes soft-deleted posts from the portal", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, { id: "note-live" });
    await seedNote(handle.client, ids, {
      id: "note-deleted",
      deletedAt: isoAt(MINUTE),
    });
    await seedThread(handle.client, ids, { id: "thread-live" });
    await seedThread(handle.client, ids, {
      id: "thread-deleted",
      deletedAt: isoAt(MINUTE),
    });

    const view = await loadSalonPortalView(handle.client, null, NOW);

    expect(view.latestNotes.map((item) => item.postRef)).toEqual(["note-live"]);
    expect(view.latestThreads.map((item) => item.postRef)).toEqual(["thread-live"]);
  });

  it("projects a verified quote source for guests and degrades instead of vanishing for members", async () => {
    const { handle, ids } = await setup();
    const { workId } = await seedWorkWithAuthor(handle.client, {
      slug: "quiet-ember",
      title: "静火",
    });
    await seedQuotePost(handle.client, {
      id: "thread-quote",
      userId: ids.owner,
      workId,
      title: "关于静火",
    });

    const before = await loadSalonPortalView(handle.client, null, NOW);
    expect(before.latestThreads[0]?.post.quote?.title).toBe("静火");
    expect(before.latestThreads[0]?.post.quote?.quoteText).toBe("被引用的句子");
    expect(before.latestThreads[0]?.post.bodyHtml).toBe("<p>正文</p>");

    // D22-style takedown: the work is no longer publicly displayable.
    await handle.client.execute({
      sql: "UPDATE works SET visibility = 'members_only' WHERE id = ?",
      args: [workId],
    });
    await setPost(handle.client, "thread-quote", { visibility: "members_only" });

    const guestAfter = await loadSalonPortalView(handle.client, null, NOW);
    const memberAfter = await loadSalonPortalView(handle.client, ids.ownerActor, NOW);

    expect(guestAfter.latestThreads).toHaveLength(0);
    const degraded = memberAfter.latestThreads.find((item) => item.postRef === "thread-quote");
    expect(degraded).toBeDefined();
    expect(degraded?.post.quote).toBeNull();
    expect(degraded?.post.title).toBe("关于静火");
  });

  it("merges the per-post chapter index from the stored quote snapshot", async () => {
    const { handle, ids } = await setup();
    const { workId } = await seedWorkWithAuthor(handle.client, {
      slug: "chaptered-ember",
      title: "有章之书",
    });
    await seedChapter(handle.client, {
      id: "chapter-2",
      slug: "chapter-2",
      workId,
      title: "第二章",
      sortOrder: 2,
      visibility: "published",
    });
    await seedSalonPost(handle.client, {
      id: "thread-chapter-quote",
      userId: ids.owner,
      channel: "threads",
      title: "第二章",
      createdAt: P2_NOW,
      lastActivityAt: P2_NOW,
    });
    await setPost(handle.client, "thread-chapter-quote", {
      source_work_id: workId,
      source_ref_json: JSON.stringify({
        targetType: "work_chapter",
        workId,
        slug: "chaptered-ember",
        chapterSlug: "chapter-2",
        chapterIndex: 2,
        quoteText: "第二章的一句",
      }),
    });

    const view = await loadSalonPortalView(handle.client, null, NOW);
    const quote = view.latestThreads[0]?.post.quote;

    expect(quote?.quoteText).toBe("第二章的一句");
    expect(quote?.chapterIndex).toBe(2);
  });

  it("drops a public quote post for guests when its source cannot be verified", async () => {
    const { handle, ids } = await setup();
    const { workId } = await seedWorkWithAuthor(handle.client, {
      slug: "unlisted-ember",
      visibility: "draft",
    });
    await seedQuotePost(handle.client, {
      id: "thread-orphan",
      userId: ids.owner,
      workId,
    });

    const guestView = await loadSalonPortalView(handle.client, null, NOW);
    const memberView = await loadSalonPortalView(handle.client, ids.ownerActor, NOW);

    expect(guestView.latestThreads).toHaveLength(0);
    expect(memberView.latestThreads[0]?.post.quote).toBeNull();
  });

  it("surfaces owner edit/delete affordances and admin delete rights", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, { id: "note-by-owner" });

    const ownerView = await loadSalonPortalView(handle.client, ids.ownerActor, NOW);
    const otherView = await loadSalonPortalView(handle.client, ids.otherActor, NOW);
    const adminView = await loadSalonPortalView(handle.client, ids.adminActor, NOW);

    const ownerItem = ownerView.latestNotes.find((item) => item.postRef === "note-by-owner");
    const otherItem = otherView.latestNotes.find((item) => item.postRef === "note-by-owner");
    const adminItem = adminView.latestNotes.find((item) => item.postRef === "note-by-owner");

    expect(ownerItem?.canEdit).toBe(true);
    expect(ownerItem?.canDelete).toBe(true);
    expect(otherItem?.canEdit).toBe(false);
    expect(otherItem?.canDelete).toBe(false);
    expect(adminItem?.canEdit).toBe(false);
    expect(adminItem?.canDelete).toBe(true);
  });

  it("keeps the DTO postedOn to the calendar day", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, {
      id: "note-day",
      createdAt: "2026-11-30T23:59:59.000Z",
    });

    const view = await loadSalonPortalView(handle.client, null, NOW);
    expect(view.latestNotes[0]?.post.postedOn).toBe("2026-11-30");
    expect(view.latestNotes[0]?.replies).toEqual([]);
  });
  it("backfills the threads cabin when the newest 7 threads are D22-hidden quote posts", async () => {
    const { handle, ids } = await setup();
    const deadWork = await seedWorkWithAuthor(handle.client, {
      slug: "portal-ghost-work",
      visibility: "members_only",
    });
    for (let index = 0; index < 7; index += 1) {
      await seedQuotePost(handle.client, {
        id: `thread-ghost-${index}`,
        userId: ids.owner,
        channel: "threads",
        createdAt: isoAt(-(index + 1) * MINUTE),
        workId: deadWork.workId,
      });
    }
    await seedThread(handle.client, ids, {
      id: "thread-readable-a",
      createdAt: isoAt(-10 * MINUTE),
    });
    await seedThread(handle.client, ids, {
      id: "thread-readable-b",
      createdAt: isoAt(-11 * MINUTE),
    });

    const guest = await loadSalonPortalView(handle.client, null, NOW);
    expect(guest.latestThreads.map((item) => item.postRef)).toEqual([
      "thread-readable-a",
      "thread-readable-b",
    ]);
    expect(guest.latestThreads[0]?.post.quote).toBeNull();
  });
});
describe("loadSalonNotesView", () => {
  it("counts every visible month descending and defaults the active month to the newest", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, {
      id: "note-oct",
      createdAt: "2026-10-01T00:00:00.000Z",
    });
    await seedNote(handle.client, ids, {
      id: "note-nov-a",
      createdAt: "2026-11-02T00:00:00.000Z",
    });
    await seedNote(handle.client, ids, {
      id: "note-nov-b",
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    await seedNote(handle.client, ids, {
      id: "note-dec",
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    await seedNote(handle.client, ids, {
      id: "note-members",
      createdAt: "2026-11-20T00:00:00.000Z",
      visibility: "members_only",
    });

    const guestView = await loadSalonNotesView(handle.client, null, {}, NOW);
    const memberView = await loadSalonNotesView(handle.client, ids.ownerActor, {}, NOW);

    expect(guestView.monthlyCounts).toEqual([
      { yearMonth: "2026-12", count: 1 },
      { yearMonth: "2026-11", count: 2 },
      { yearMonth: "2026-10", count: 1 },
    ]);
    expect(guestView.activeMonth).toBe("2026-12");
    expect(guestView.items.map((item) => item.postRef)).toEqual(["note-dec"]);

    expect(memberView.monthlyCounts).toEqual([
      { yearMonth: "2026-12", count: 1 },
      { yearMonth: "2026-11", count: 3 },
      { yearMonth: "2026-10", count: 1 },
    ]);
    expect(memberView.activeMonth).toBe("2026-12");
  });

  it("honours an explicit month and returns an empty rail page for a month with no posts", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, {
      id: "note-nov",
      createdAt: "2026-11-05T00:00:00.000Z",
    });

    const november = await loadSalonNotesView(handle.client, null, { month: "2026-11" }, NOW);
    const empty = await loadSalonNotesView(handle.client, null, { month: "2025-01" }, NOW);

    expect(november.activeMonth).toBe("2026-11");
    expect(november.items.map((item) => item.postRef)).toEqual(["note-nov"]);
    expect(empty.activeMonth).toBe("2025-01");
    expect(empty.items).toEqual([]);
    expect(empty.nextCursor).toBeNull();
  });

  it("paginates one month with a keyset cursor without duplicates", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, {
      id: "note-c",
      createdAt: "2026-12-03T00:00:00.000Z",
    });
    await seedNote(handle.client, ids, {
      id: "note-b",
      createdAt: "2026-12-02T00:00:00.000Z",
    });
    await seedNote(handle.client, ids, {
      id: "note-a",
      createdAt: "2026-12-01T00:00:00.000Z",
    });

    const first = await loadSalonNotesView(handle.client, null, { limit: 2 }, NOW);
    expect(first.items.map((item) => item.postRef)).toEqual(["note-c", "note-b"]);
    expect(first.nextCursor).not.toBeNull();

    const second = await loadSalonNotesView(
      handle.client,
      null,
      { limit: 2, cursor: first.nextCursor },
      NOW,
    );
    expect(second.items.map((item) => item.postRef)).toEqual(["note-a"]);
    expect(second.nextCursor).toBeNull();

    const refs = [...first.items, ...second.items].map((item) => item.postRef);
    expect(new Set(refs).size).toBe(refs.length);
  });

  it("breaks equal created_at ties by id ascending", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, { id: "note-a" });
    await seedNote(handle.client, ids, { id: "note-b" });
    await seedNote(handle.client, ids, { id: "note-c" });

    const view = await loadSalonNotesView(handle.client, null, { limit: 2 }, NOW);

    expect(view.items.map((item) => item.postRef)).toEqual(["note-a", "note-b"]);
  });

  it("treats a forged cursor as the first page", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, {
      id: "note-a",
      createdAt: "2026-12-02T00:00:00.000Z",
    });
    await seedNote(handle.client, ids, {
      id: "note-b",
      createdAt: "2026-12-01T00:00:00.000Z",
    });

    for (const cursor of ["not-base64!!", "", "Zm9v", Buffer.from("x|y").toString("base64url")]) {
      const view = await loadSalonNotesView(handle.client, null, { cursor }, NOW);
      expect(view.items.map((item) => item.postRef)).toEqual(["note-a", "note-b"]);
    }
  });

  it("defaults to 20 items and caps an oversized limit at 50", async () => {
    const { handle, ids } = await setup();
    for (let index = 0; index < 55; index += 1) {
      await seedNote(handle.client, ids, {
        id: `note-${String(index).padStart(3, "0")}`,
        createdAt: isoAt(index * MINUTE),
      });
    }

    const defaulted = await loadSalonNotesView(handle.client, null, {}, NOW);
    const capped = await loadSalonNotesView(handle.client, null, { limit: 999 }, NOW);

    expect(defaulted.items).toHaveLength(20);
    expect(defaulted.nextCursor).not.toBeNull();
    expect(capped.items).toHaveLength(50);
    expect(capped.nextCursor).not.toBeNull();
  });

  it("never returns members_only notes to a guest through the rail", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, {
      id: "note-public",
      title: "公开标题",
    });
    await seedNote(handle.client, ids, {
      id: "note-members",
      title: "会员标题",
      visibility: "members_only",
    });

    const guestView = await loadSalonNotesView(handle.client, null, {}, NOW);

    expect(guestView.monthlyCounts).toEqual([{ yearMonth: "2026-12", count: 1 }]);
    expect(guestView.items.map((item) => item.postRef)).toEqual(["note-public"]);
    expect(jsonOf(guestView)).not.toContain("会员标题");
  });
  it("keeps paging past an all-hidden page to the readable note behind it", async () => {
    const { handle, ids } = await setup();
    const deadWork = await seedWorkWithAuthor(handle.client, {
      slug: "notes-ghost-work",
      visibility: "members_only",
    });
    // Same month on purpose: `activeMonth` is explicit ?? newest month, so a
    // page that crosses a month boundary proves nothing about keyset paging.
    for (let index = 0; index < 20; index += 1) {
      await seedQuotePost(handle.client, {
        id: `note-ghost-${index}`,
        userId: ids.owner,
        channel: "notes",
        createdAt: isoAt((30 + index) * MINUTE),
        workId: deadWork.workId,
      });
    }
    await seedNote(handle.client, ids, {
      id: "note-visible-old",
      createdAt: isoAt(20 * MINUTE),
    });

    const page = await loadSalonNotesView(handle.client, null, { limit: 20 }, NOW);
    expect(page.items.map((item) => item.postRef)).toEqual(["note-visible-old"]);
    expect(page.nextCursor).toBeNull();
  });

  it("stops at the page cap with a cursor and returns the readable note on the next request", async () => {
    const { handle, ids } = await setup();
    const deadWork = await seedWorkWithAuthor(handle.client, {
      slug: "notes-cap-work",
      visibility: "members_only",
    });
    for (let index = 0; index < 45; index += 1) {
      await seedQuotePost(handle.client, {
        id: `note-cap-ghost-${index}`,
        userId: ids.owner,
        channel: "notes",
        createdAt: isoAt((60 + index) * MINUTE),
        workId: deadWork.workId,
      });
    }
    await seedNote(handle.client, ids, {
      id: "note-cap-visible",
      createdAt: isoAt(30 * MINUTE),
    });

    const first = await loadSalonNotesView(handle.client, null, { limit: 5 }, NOW);
    expect(first.items).toEqual([]);
    expect(first.nextCursor).not.toBeNull();

    const second = await loadSalonNotesView(
      handle.client,
      null,
      { limit: 5, cursor: first.nextCursor },
      NOW,
    );
    expect(second.items.map((item) => item.postRef)).toEqual(["note-cap-visible"]);
    expect(second.nextCursor).toBeNull();
  });
});
describe("loadSalonThreadsView", () => {
  it("splits threads into all / single_work / anthology / free by reference count", async () => {
    const { handle, ids } = await setup();
    await seedThread(handle.client, ids, { id: "thread-free", referencedWorkIds: [] });
    await seedThread(handle.client, ids, { id: "thread-single", referencedWorkIds: ["work-1"] });
    await seedThread(handle.client, ids, {
      id: "thread-pair",
      referencedWorkIds: ["work-1", "work-2"],
    });
    await seedThread(handle.client, ids, {
      id: "thread-trio",
      referencedWorkIds: ["work-1", "work-2", "work-3"],
    });

    const all = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "created" },
      NOW,
    );
    const single = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "single_work", sort: "created" },
      NOW,
    );
    const anthology = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "anthology", sort: "created" },
      NOW,
    );
    const free = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "free", sort: "created" },
      NOW,
    );

    expect(all.items).toHaveLength(4);
    expect(single.items.map((item) => item.postRef)).toEqual(["thread-single"]);
    expect(anthology.items.map((item) => item.postRef)).toEqual(["thread-trio"]);
    expect(free.items.map((item) => item.postRef)).toEqual(["thread-free"]);
    expect(single.smartFilter).toBe("single_work");
  });

  it("orders by pinned + activity, and by creation time without pinned priority", async () => {
    const { handle, ids } = await setup();
    await seedThread(handle.client, ids, {
      id: "thread-pinned",
      isPinned: 1,
      createdAt: isoAt(-10 * MINUTE),
      lastActivityAt: isoAt(-10 * MINUTE),
    });
    await seedThread(handle.client, ids, {
      id: "thread-active",
      createdAt: isoAt(-20 * MINUTE),
      lastActivityAt: isoAt(5 * MINUTE),
    });
    await seedThread(handle.client, ids, {
      id: "thread-newest",
      createdAt: isoAt(MINUTE),
      lastActivityAt: isoAt(MINUTE),
    });

    const byActivity = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity" },
      NOW,
    );
    const byCreated = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "created" },
      NOW,
    );

    expect(byActivity.items.map((item) => item.postRef)).toEqual([
      "thread-pinned",
      "thread-active",
      "thread-newest",
    ]);
    expect(byCreated.items.map((item) => item.postRef)).toEqual([
      "thread-newest",
      "thread-pinned",
      "thread-active",
    ]);
  });

  it("paginates the activity sort with a keyset cursor", async () => {
    const { handle, ids } = await setup();
    for (let index = 0; index < 5; index += 1) {
      await seedThread(handle.client, ids, {
        id: `thread-${index}`,
        createdAt: isoAt(-index * MINUTE),
        lastActivityAt: isoAt(-index * MINUTE),
      });
    }

    const first = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity", limit: 2 },
      NOW,
    );
    expect(first.items.map((item) => item.postRef)).toEqual(["thread-0", "thread-1"]);

    const second = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity", limit: 2, cursor: first.nextCursor },
      NOW,
    );
    expect(second.items.map((item) => item.postRef)).toEqual(["thread-2", "thread-3"]);

    const third = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity", limit: 2, cursor: second.nextCursor },
      NOW,
    );
    expect(third.items.map((item) => item.postRef)).toEqual(["thread-4"]);
    expect(third.nextCursor).toBeNull();
  });

  it("paginates the created sort with a keyset cursor", async () => {
    const { handle, ids } = await setup();
    for (let index = 0; index < 3; index += 1) {
      await seedThread(handle.client, ids, {
        id: `thread-${index}`,
        createdAt: isoAt(index * MINUTE),
      });
    }

    const first = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "created", limit: 2 },
      NOW,
    );
    const second = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "created", limit: 2, cursor: first.nextCursor },
      NOW,
    );

    expect(first.items.map((item) => item.postRef)).toEqual(["thread-2", "thread-1"]);
    expect(second.items.map((item) => item.postRef)).toEqual(["thread-0"]);
    expect(second.nextCursor).toBeNull();
  });

  it("treats an invalid activity cursor as the first page", async () => {
    const { handle, ids } = await setup();
    await seedThread(handle.client, ids, { id: "thread-a" });
    await seedThread(handle.client, ids, {
      id: "thread-b",
      createdAt: isoAt(MINUTE),
      lastActivityAt: isoAt(MINUTE),
    });

    const view = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity", cursor: "garbage" },
      NOW,
    );

    expect(view.items.map((item) => item.postRef)).toEqual(["thread-b", "thread-a"]);
  });

  it("hides members_only and soft-deleted threads from guests", async () => {
    const { handle, ids } = await setup();
    await seedThread(handle.client, ids, { id: "thread-public" });
    await seedThread(handle.client, ids, {
      id: "thread-members",
      visibility: "members_only",
      title: "会员长谈",
    });
    await seedThread(handle.client, ids, {
      id: "thread-deleted",
      deletedAt: isoAt(MINUTE),
    });

    const guest = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "created" },
      NOW,
    );
    const member = await loadSalonThreadsView(
      handle.client,
      ids.ownerActor,
      { smartFilter: "all", sort: "created" },
      NOW,
    );

    expect(guest.items.map((item) => item.postRef)).toEqual(["thread-public"]);
    expect(jsonOf(guest)).not.toContain("会员长谈");
    expect(member.items.map((item) => item.postRef)).toEqual(["thread-members", "thread-public"]);
  });

  it("rejects a notes post from leaking into the thread catalogue", async () => {
    const { handle, ids } = await setup();
    await seedNote(handle.client, ids, { id: "note-only" });
    await seedThread(handle.client, ids, { id: "thread-only" });

    const view = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "created" },
      NOW,
    );

    expect(view.items.map((item) => item.postRef)).toEqual(["thread-only"]);
  });
  it("keeps paging to the readable thread in both sorts when a page is D22-hidden", async () => {
    const { handle, ids } = await setup();
    const deadWork = await seedWorkWithAuthor(handle.client, {
      slug: "threads-ghost-work",
      visibility: "members_only",
    });
    for (let index = 0; index < 20; index += 1) {
      await seedQuotePost(handle.client, {
        id: `thread-ghost-${index}`,
        userId: ids.owner,
        channel: "threads",
        createdAt: isoAt(-(index + 1) * MINUTE),
        lastActivityAt: isoAt(-(index + 1) * MINUTE),
        workId: deadWork.workId,
      });
    }
    await seedThread(handle.client, ids, {
      id: "thread-visible-old",
      createdAt: isoAt(-30 * MINUTE),
      lastActivityAt: isoAt(-30 * MINUTE),
    });

    const byActivity = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity", limit: 20 },
      NOW,
    );
    expect(byActivity.items.map((item) => item.postRef)).toEqual(["thread-visible-old"]);
    expect(byActivity.nextCursor).toBeNull();

    const byCreated = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "created", limit: 20 },
      NOW,
    );
    expect(byCreated.items.map((item) => item.postRef)).toEqual(["thread-visible-old"]);
    expect(byCreated.nextCursor).toBeNull();
  });
});
describe("loadSalonThreadDetailView", () => {
  it("returns null for a guest reading a members_only thread", async () => {
    const { handle, ids } = await setup();
    await seedThread(handle.client, ids, {
      id: "thread-members",
      visibility: "members_only",
    });

    const guest = await loadSalonThreadDetailView(handle.client, null, "thread-members");
    const member = await loadSalonThreadDetailView(handle.client, ids.ownerActor, "thread-members");

    expect(guest).toBeNull();
    expect(member?.item.postRef).toBe("thread-members");
    expect(member?.item.visibility).toBe("members_only");
  });

  it("returns a soft-deleted placeholder instead of disappearing", async () => {
    const { handle, ids } = await setup();
    await seedThread(handle.client, ids, { id: "thread-deleted" });
    await setPost(handle.client, "thread-deleted", {
      deleted_at: isoAt(MINUTE),
      is_collapsed: 1,
      collapsed_reason: "deleted",
      title: null,
      body_html: "",
      referenced_work_ids_json: "[]",
    });
    await seedReply(handle.client, {
      id: "reply-hidden",
      postId: "thread-deleted",
      userId: ids.other,
    });

    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-deleted");

    expect(detail).not.toBeNull();
    expect(detail?.item.post.isDeleted).toBe(true);
    expect(detail?.item.post.title).toBeNull();
    expect(detail?.item.post.bodyHtml).toBeNull();
    expect(detail?.item.post.repliesCount).toBe(0);
    expect(detail?.item.replies).toEqual([]);
    expect(detail?.item.collapsedReason).toBe("deleted");
  });

  it("derives #01/#02 floor numbers and OP flags in chronological order", async () => {
    const { handle, ids } = await setup();
    await seedThread(handle.client, ids, { id: "thread-floors", title: "楼层" });
    await seedReply(handle.client, {
      id: "reply-third",
      postId: "thread-floors",
      userId: ids.other,
      displayName: "乙",
      createdAt: isoAt(3 * MINUTE),
    });
    await seedReply(handle.client, {
      id: "reply-first",
      postId: "thread-floors",
      userId: ids.owner,
      displayName: "甲",
      createdAt: isoAt(1 * MINUTE),
    });
    await seedReply(handle.client, {
      id: "reply-second",
      postId: "thread-floors",
      userId: ids.other,
      displayName: "丙",
      createdAt: isoAt(2 * MINUTE),
    });

    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-floors");
    const replies = detail?.item.replies ?? [];

    expect(replies.map((reply) => reply.floorNumber)).toEqual([1, 2, 3]);
    expect(replies.map((reply) => reply.replyRef)).toEqual([
      "reply-first",
      "reply-second",
      "reply-third",
    ]);
    expect(replies.map((reply) => reply.isOriginalPoster)).toEqual([true, false, false]);
    expect(replies[0]?.reply.displayName).toBe(
      (
        await handle.client.execute({
          sql: "SELECT profile_nickname FROM users WHERE id=?",
          args: [ids.owner],
        })
      ).rows[0]?.["profile_nickname"],
    );
    expect(replies[0]?.postedOn).toBe("2026-12-01");
    expect(replies[0]?.canDelete).toBe(false);
  });

  it("filters onlyOp while preserving the original floor numbers", async () => {
    const { handle, ids } = await setup();
    await seedThread(handle.client, ids, { id: "thread-op" });
    await seedReply(handle.client, {
      id: "reply-op-1",
      postId: "thread-op",
      userId: ids.owner,
      createdAt: isoAt(1 * MINUTE),
    });
    await seedReply(handle.client, {
      id: "reply-other",
      postId: "thread-op",
      userId: ids.other,
      createdAt: isoAt(2 * MINUTE),
    });
    await seedReply(handle.client, {
      id: "reply-op-2",
      postId: "thread-op",
      userId: ids.owner,
      createdAt: isoAt(3 * MINUTE),
    });

    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-op", {
      onlyOp: true,
    });

    expect(detail?.item.replies.map((reply) => reply.replyRef)).toEqual([
      "reply-op-1",
      "reply-op-2",
    ]);
    expect(detail?.item.replies.map((reply) => reply.floorNumber)).toEqual([1, 3]);
  });

  it("exposes a single referenced work as the micro-card with public mark counts", async () => {
    const { handle, ids } = await setup();
    const { workId } = await seedWorkWithAuthor(handle.client, {
      slug: "single-ember",
      title: "单篇",
      authorDisplayName: "作者甲",
    });
    await seedWorkMark(handle.client, {
      userId: ids.other,
      targetId: workId,
      readStatus: "done",
      isPublic: 1,
    });
    await seedWorkMark(handle.client, {
      userId: ids.admin,
      targetId: workId,
      readStatus: "wish",
      isPublic: 1,
    });
    await seedWorkMark(handle.client, {
      userId: ids.owner,
      targetId: workId,
      shortMemo: "短评一则",
      isPublic: 1,
    });
    const privateReader = await seedUser(handle.client, { username: "private-reader" });
    await seedWorkMark(handle.client, {
      userId: privateReader,
      targetId: workId,
      readStatus: "done",
      isPublic: 0,
    });
    await seedThread(handle.client, ids, {
      id: "thread-single",
      referencedWorkIds: [workId],
    });

    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-single");

    expect(detail?.singleWorkCard).toEqual({
      slug: "single-ember",
      title: "单篇",
      bylineText: "作者甲",
      doneCount: 1,
      wishCount: 1,
      memoCount: 1,
    });
    expect(detail?.anthologyWorks).toEqual([]);
    expect(detail?.item.hasAnthologyBundle).toBe(false);
    expect(detail?.item.post.referencedWorks.map((card) => card.slug)).toEqual(["single-ember"]);
  });

  it("exposes three or more referenced works as an anthology bundle", async () => {
    const { handle, ids } = await setup();
    const workIds: string[] = [];
    for (const [index, title] of ["一", "二", "三"].entries()) {
      const { workId } = await seedWorkWithAuthor(handle.client, {
        slug: `anthology-${index + 1}`,
        title: `合订${title}`,
      });
      workIds.push(workId);
    }
    await seedThread(handle.client, ids, {
      id: "thread-anthology",
      referencedWorkIds: workIds,
    });

    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-anthology");

    expect(detail?.item.hasAnthologyBundle).toBe(true);
    expect(detail?.anthologyWorks.map((card) => card.title)).toEqual([
      "合订一",
      "合订二",
      "合订三",
    ]);
    expect(detail?.singleWorkCard).toBeNull();
  });

  it("does not activate the anthology bundle for exactly two works", async () => {
    const { handle, ids } = await setup();
    const first = await seedWorkWithAuthor(handle.client, { slug: "pair-1" });
    const second = await seedWorkWithAuthor(handle.client, { slug: "pair-2" });
    await seedThread(handle.client, ids, {
      id: "thread-pair",
      referencedWorkIds: [first.workId, second.workId],
    });

    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-pair");

    expect(detail?.item.hasAnthologyBundle).toBe(false);
    expect(detail?.anthologyWorks).toEqual([]);
    expect(detail?.singleWorkCard).toBeNull();
    expect(detail?.item.post.referencedWorks).toHaveLength(2);
  });

  it("uses the 30-minute edit window boundary exactly", async () => {
    const { handle, ids } = await setup();
    await seedThread(handle.client, ids, {
      id: "thread-boundary",
      createdAt: isoAt(-30 * MINUTE),
    });

    // The detail loader has no `now` parameter; the `now`-aware portal projection
    // carries the same `canEdit` rule and is the public contract for it.
    const atBoundary = await loadSalonPortalView(handle.client, ids.ownerActor, NOW);
    const afterBoundary = await loadSalonPortalView(
      handle.client,
      ids.ownerActor,
      new Date(Date.parse(P2_NOW) + 30 * MINUTE + 1),
    );

    expect(atBoundary.latestThreads[0]?.canEdit).toBe(true);
    expect(afterBoundary.latestThreads[0]?.canEdit).toBe(false);
  });

  it("caps the detail reply stream at 500 floors", async () => {
    const { handle, ids } = await setup();
    await seedThread(handle.client, ids, { id: "thread-many" });
    for (let index = 0; index < 505; index += 1) {
      await seedReply(handle.client, {
        id: `reply-${String(index).padStart(3, "0")}`,
        postId: "thread-many",
        userId: ids.other,
        createdAt: isoAt(index * MINUTE),
      });
    }

    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-many");

    expect(detail?.item.replies).toHaveLength(500);
    expect(detail?.item.replies.at(-1)?.floorNumber).toBe(500);
  });

  it("returns null for an unknown thread id", async () => {
    const { handle } = await setup();
    await expect(loadSalonThreadDetailView(handle.client, null, "missing")).resolves.toBeNull();
  });
});

describe("salon read-model batching and cache shells", () => {
  it("keeps the notes query count flat as the page grows (no N+1)", async () => {
    const { handle, ids } = await setup();
    for (let index = 0; index < 12; index += 1) {
      await seedNote(handle.client, ids, {
        id: `note-${String(index).padStart(2, "0")}`,
        createdAt: isoAt(-index * MINUTE),
      });
    }
    const original = handle.client;
    const countQueries = () => {
      const counter = { value: 0 };
      const proxied = new Proxy(original, {
        get(target, property, receiver) {
          if (property === "execute") {
            return (...args: Parameters<LibsqlClient["execute"]>) => {
              counter.value += 1;
              return target.execute(...args);
            };
          }
          const value = Reflect.get(target, property, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as LibsqlClient;
      return { proxied, counter };
    };

    const small = countQueries();
    await loadSalonNotesView(small.proxied, null, { limit: 3 }, NOW);
    const large = countQueries();
    await loadSalonNotesView(large.proxied, null, { limit: 10 }, NOW);

    expect(small.counter.value).toBeGreaterThan(0);
    expect(large.counter.value).toBe(small.counter.value);
  });

  it("exports guest cache shells that accept serializable parameters", () => {
    expect(typeof getSalonPortalView).toBe("function");
    expect(typeof getSalonNotesView).toBe("function");
    expect(typeof getSalonThreadsView).toBe("function");
    expect(getSalonPortalView.length).toBe(1);
    expect(getSalonNotesView.length).toBe(1);
    expect(getSalonThreadsView.length).toBe(2);
  });
});
