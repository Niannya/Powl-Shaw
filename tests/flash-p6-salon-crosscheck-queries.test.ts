/**
 * P6 · MT-P6-14 — independent red-team crosscheck of the salon read models.
 *
 * This file is deliberately independent from `flash-p6-salon-queries.test.ts`:
 * it re-derives the `08 §3` / `08 §4` / MT-P6-06 contract from the spec and
 * attacks the projections at their edges (LIMIT-before-projection, keyset ties,
 * triple visibility layers, D22 degradation, detail floor windows, cache shells).
 *
 * Only read-only imports: `queries/salon.ts` is never modified here. The two
 * cases that exposed real defects here (LIMIT-before-projection in the portal
 * cabins, projected-tail keyset cursors in the streams) now pin the fixed
 * behaviour as regular `it(...)` regressions; any new contradiction is encoded
 * as `it.fails(...)` while it stays reproducible and reported to the captain
 * with the `queries/salon.ts` line reference.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { cacheTag } from "@powlshaw/contracts";
import { describe, expect, it, vi } from "vitest";

import type { SessionActor } from "../apps/web/src/server/auth/session";
import {
  loadSalonNotesView,
  loadSalonPortalView,
  loadSalonThreadDetailView,
  loadSalonThreadsView,
} from "../apps/web/src/server/queries/salon";
import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import {
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedSalonPost,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

const MINUTE = 60_000;
const NOW = new Date(P2_NOW);

/** Canonical ULID-looking slug: never safe for the public DTO. */
const UNSAFE_ULID_SLUG = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

type Channel = "notes" | "threads";

interface Actors {
  readonly owner: string;
  readonly other: string;
  readonly admin: string;
  readonly ownerActor: SessionActor;
  readonly otherActor: SessionActor;
  readonly adminActor: SessionActor;
}

let defaultUserId = "";

async function setup(): Promise<{ handle: DatabaseHandle; actors: Actors }> {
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
  defaultUserId = owner;
  return {
    handle,
    actors: {
      owner,
      other,
      admin,
      ownerActor: actor(owner, "owner", "member"),
      otherActor: actor(other, "other", "member"),
      adminActor: actor(admin, "admin", "admin"),
    },
  };
}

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

async function setWorkVisibility(
  client: LibsqlClient,
  workId: string,
  visibility: "published" | "members_only",
): Promise<void> {
  await client.execute({
    sql: "UPDATE works SET visibility = ? WHERE id = ?",
    args: [visibility, workId],
  });
}

interface SeedPostInput {
  readonly id: string;
  readonly userId?: string;
  readonly createdAt?: string;
  readonly lastActivityAt?: string;
  readonly visibility?: "public" | "members_only";
  readonly pinned?: boolean;
  readonly deletedAt?: string | null;
  readonly title?: string;
  readonly bodyHtml?: string;
  readonly referencedWorkIds?: readonly string[];
  readonly prefixTag?: "漫谈" | "手账" | "摘句" | "提案";
  readonly sourceWorkId?: string;
}

async function seedPost(
  client: LibsqlClient,
  channel: Channel,
  input: SeedPostInput,
): Promise<string> {
  await seedSalonPost(client, {
    id: input.id,
    userId: input.userId ?? defaultUserId,
    channel,
    title: input.title ?? input.id,
    bodyMarkdown: input.title ?? input.id,
    bodyHtml: input.bodyHtml ?? `<p>${input.title ?? input.id}</p>`,
    visibility: input.visibility ?? "public",
    createdAt: input.createdAt ?? P2_NOW,
    lastActivityAt: input.lastActivityAt ?? input.createdAt ?? P2_NOW,
    deletedAt: input.deletedAt ?? null,
    referencedWorkIds: [...(input.referencedWorkIds ?? [])],
  });
  const overrides: Record<string, string | number | null> = {};
  if (input.pinned === true) overrides["is_pinned"] = 1;
  if (input.prefixTag !== undefined) overrides["prefix_tag"] = input.prefixTag;
  if (input.sourceWorkId !== undefined) {
    overrides["source_work_id"] = input.sourceWorkId;
    overrides["source_ref_json"] = JSON.stringify({
      targetType: "work",
      workId: input.sourceWorkId,
      slug: "quoted-work",
      chapterIndex: null,
      quoteText: "被引用的句子",
    });
  }
  if (Object.keys(overrides).length > 0) await setPost(client, input.id, overrides);
  return input.id;
}

/** Mirrors `write.ts` soft delete: placeholder keeps the row, content is gone. */
async function softDeletePost(client: LibsqlClient, postId: string, at: string): Promise<void> {
  await setPost(client, postId, {
    deleted_at: at,
    is_collapsed: 1,
    collapsed_reason: "deleted",
    title: null,
    body_html: "",
    body_markdown: "",
    source_work_id: null,
    source_ref_json: null,
    referenced_work_ids_json: "[]",
  });
}

async function seedReply(
  client: LibsqlClient,
  input: {
    readonly id: string;
    readonly postId: string;
    readonly userId: string;
    readonly displayName?: string;
    readonly createdAt?: string;
  },
): Promise<void> {
  await client.execute({
    sql: `INSERT INTO salon_replies
            (id, post_id, user_id, author_id, display_name, content_html, created_at)
          VALUES (?, ?, ?, NULL, ?, ?, ?)`,
    args: [
      input.id,
      input.postId,
      input.userId,
      input.displayName ?? "回复者",
      `<p>${input.id}</p>`,
      input.createdAt ?? P2_NOW,
    ],
  });
}

async function seedWorkWithAuthor(
  client: LibsqlClient,
  input: {
    readonly slug?: string;
    readonly title?: string;
    readonly visibility?: "published" | "members_only" | "draft";
    readonly isRevealed?: 0 | 1;
  } = {},
): Promise<string> {
  const authorId = await seedAuthor(client, { displayName: "作者甲" });
  const workId = await seedWork(client, {
    slug: input.slug ?? `work-${Math.random().toString(36).slice(2, 10)}`,
    title: input.title ?? "被引用的作品",
    visibility: input.visibility ?? "published",
  });
  await seedWorkAuthor(client, { workId, authorId, isRevealed: input.isRevealed ?? 1 });
  return workId;
}

function postRefs(items: readonly { postRef: string }[]): string[] {
  return items.map((item) => item.postRef);
}

// ---------------------------------------------------------------------------
// 1. Portal: 5 + 7, pinned ordering, audience filter, D22 projection drops
// ---------------------------------------------------------------------------

describe("crosscheck · portal cabins", () => {
  it("returns exactly 5 public notes and 7 public threads, excluding deleted rows", async () => {
    const { handle, actors } = await setup();
    for (let index = 0; index < 8; index += 1) {
      await seedPost(handle.client, "notes", {
        id: `note-public-${index}`,
        createdAt: isoAt(-index * MINUTE),
      });
    }
    await seedPost(handle.client, "notes", {
      id: "note-members-newest",
      visibility: "members_only",
      createdAt: isoAt(1 * MINUTE),
    });
    for (let index = 0; index < 10; index += 1) {
      await seedPost(handle.client, "threads", {
        id: `thread-public-${index}`,
        createdAt: isoAt(-index * MINUTE),
      });
    }
    await seedPost(handle.client, "threads", {
      id: "thread-members-newest",
      visibility: "members_only",
      createdAt: isoAt(2 * MINUTE),
    });
    await seedPost(handle.client, "threads", {
      id: "thread-deleted-newest",
      createdAt: isoAt(3 * MINUTE),
      deletedAt: isoAt(3 * MINUTE),
    });

    const guest = await loadSalonPortalView(handle.client, null, NOW);
    expect(postRefs(guest.latestNotes)).toEqual(
      Array.from({ length: 5 }, (_, index) => `note-public-${index}`),
    );
    expect(postRefs(guest.latestThreads)).toEqual(
      Array.from({ length: 7 }, (_, index) => `thread-public-${index}`),
    );

    const member = await loadSalonPortalView(handle.client, actors.ownerActor, NOW);
    expect(postRefs(member.latestNotes)).toEqual([
      "note-members-newest",
      ...Array.from({ length: 4 }, (_, index) => `note-public-${index}`),
    ]);
    expect(postRefs(member.latestThreads)).toEqual([
      "thread-members-newest",
      ...Array.from({ length: 6 }, (_, index) => `thread-public-${index}`),
    ]);
  });

  it("puts pinned rows first (last_activity desc, id asc) in both cabins", async () => {
    const { handle } = await setup();
    await seedPost(handle.client, "notes", {
      id: "note-pin-a",
      pinned: true,
      createdAt: isoAt(-100 * MINUTE),
      lastActivityAt: isoAt(-100 * MINUTE),
    });
    await seedPost(handle.client, "notes", {
      id: "note-pin-b",
      pinned: true,
      createdAt: isoAt(-90 * MINUTE),
      lastActivityAt: isoAt(-100 * MINUTE),
    });
    await seedPost(handle.client, "notes", {
      id: "note-fresh",
      createdAt: isoAt(-1 * MINUTE),
      lastActivityAt: isoAt(-1 * MINUTE),
    });
    await seedPost(handle.client, "notes", {
      id: "note-pin-deleted",
      pinned: true,
      createdAt: isoAt(5 * MINUTE),
      deletedAt: isoAt(5 * MINUTE),
    });
    await seedPost(handle.client, "threads", {
      id: "thread-pin",
      pinned: true,
      createdAt: isoAt(-200 * MINUTE),
      lastActivityAt: isoAt(-200 * MINUTE),
    });
    await seedPost(handle.client, "threads", {
      id: "thread-fresh",
      createdAt: isoAt(-1 * MINUTE),
      lastActivityAt: isoAt(-1 * MINUTE),
    });

    const portal = await loadSalonPortalView(handle.client, null, NOW);
    expect(postRefs(portal.latestNotes)).toEqual(["note-pin-a", "note-pin-b", "note-fresh"]);
    expect(postRefs(portal.latestThreads)).toEqual(["thread-pin", "thread-fresh"]);
    expect(portal.latestNotes[0]?.post.isPinned).toBe(true);
  });

  it("backfills readable notes when the newest 5 public notes are D22-hidden quote posts", async () => {
    const { handle, actors } = await setup();
    const deadWork = await seedWorkWithAuthor(handle.client, {
      slug: "taken-down-work",
      visibility: "members_only",
    });
    for (let index = 0; index < 5; index += 1) {
      await seedPost(handle.client, "notes", {
        id: `note-dead-quote-${index}`,
        userId: actors.owner,
        createdAt: isoAt(-index * MINUTE),
        prefixTag: "摘句",
        sourceWorkId: deadWork,
      });
    }
    for (let index = 0; index < 3; index += 1) {
      await seedPost(handle.client, "notes", {
        id: `note-readable-${index}`,
        createdAt: isoAt(-(10 + index) * MINUTE),
      });
    }
    const portal = await loadSalonPortalView(handle.client, null, NOW);
    expect(postRefs(portal.latestNotes)).toEqual([
      "note-readable-0",
      "note-readable-1",
      "note-readable-2",
    ]);
  });
});

// ---------------------------------------------------------------------------
// 2. NOTES: monthly rail, active month fallback, keyset paging, forged cursors
// ---------------------------------------------------------------------------

describe("crosscheck · notes stream and month rail", () => {
  it("counts only visible notes per month (guest public-only) descending, never deleted/threads", async () => {
    const { handle, actors } = await setup();
    await seedPost(handle.client, "notes", {
      id: "note-dec-a",
      createdAt: "2026-12-05T00:00:00.000Z",
    });
    await seedPost(handle.client, "notes", {
      id: "note-dec-b",
      createdAt: "2026-12-06T00:00:00.000Z",
    });
    await seedPost(handle.client, "notes", {
      id: "note-oct",
      createdAt: "2026-10-02T00:00:00.000Z",
    });
    await seedPost(handle.client, "notes", {
      id: "note-nov-members",
      visibility: "members_only",
      createdAt: "2026-11-11T00:00:00.000Z",
    });
    await seedPost(handle.client, "notes", {
      id: "note-dec-deleted",
      createdAt: "2026-12-07T00:00:00.000Z",
      deletedAt: "2026-12-08T00:00:00.000Z",
    });
    await seedPost(handle.client, "threads", {
      id: "thread-dec",
      createdAt: "2026-12-09T00:00:00.000Z",
    });

    const guest = await loadSalonNotesView(handle.client, null, {}, NOW);
    expect(guest.monthlyCounts).toEqual([
      { yearMonth: "2026-12", count: 2 },
      { yearMonth: "2026-10", count: 1 },
    ]);
    expect(guest.activeMonth).toBe("2026-12");
    expect(postRefs(guest.items)).toEqual(["note-dec-b", "note-dec-a"]);

    const member = await loadSalonNotesView(handle.client, actors.ownerActor, {}, NOW);
    expect(member.monthlyCounts).toEqual([
      { yearMonth: "2026-12", count: 2 },
      { yearMonth: "2026-11", count: 1 },
      { yearMonth: "2026-10", count: 1 },
    ]);
  });

  it("falls back to the newest visible month and refuses a non-YYYY-MM month", async () => {
    const { handle, actors } = await setup();
    await seedPost(handle.client, "notes", {
      id: "note-oct",
      createdAt: "2026-10-01T00:00:00.000Z",
    });
    await seedPost(handle.client, "notes", {
      id: "note-nov-members",
      visibility: "members_only",
      createdAt: "2026-11-01T00:00:00.000Z",
    });

    const guest = await loadSalonNotesView(handle.client, null, { month: null }, NOW);
    expect(guest.activeMonth).toBe("2026-10");
    expect(guest.monthlyCounts).toEqual([{ yearMonth: "2026-10", count: 1 }]);
    expect(postRefs(guest.items)).toEqual(["note-oct"]);

    const member = await loadSalonNotesView(handle.client, actors.ownerActor, { month: null }, NOW);
    expect(member.activeMonth).toBe("2026-11");

    const invalid = await loadSalonNotesView(handle.client, null, { month: "2026-13" }, NOW);
    expect(invalid.activeMonth).toBe("2026-10");

    const explicitEmpty = await loadSalonNotesView(handle.client, null, { month: "2026-09" }, NOW);
    expect(explicitEmpty.activeMonth).toBe("2026-09");
    expect(explicitEmpty.items).toEqual([]);
  });

  it("pages one month by keyset without duplicates or gaps across equal created_at", async () => {
    const { handle } = await setup();
    for (let index = 1; index <= 5; index += 1) {
      await seedPost(handle.client, "notes", {
        id: `note-tie-${index}`,
        createdAt: P2_NOW,
      });
    }
    const first = await loadSalonNotesView(handle.client, null, { limit: 2 }, NOW);
    expect(postRefs(first.items)).toEqual(["note-tie-1", "note-tie-2"]);
    expect(first.nextCursor).not.toBeNull();

    const second = await loadSalonNotesView(
      handle.client,
      null,
      { limit: 2, cursor: first.nextCursor },
      NOW,
    );
    expect(postRefs(second.items)).toEqual(["note-tie-3", "note-tie-4"]);

    const third = await loadSalonNotesView(
      handle.client,
      null,
      { limit: 2, cursor: second.nextCursor },
      NOW,
    );
    expect(postRefs(third.items)).toEqual(["note-tie-5"]);
    expect(third.nextCursor).toBeNull();
  });

  it("treats malformed or wrong-shape cursors as the first page", async () => {
    const { handle } = await setup();
    for (let index = 1; index <= 3; index += 1) {
      await seedPost(handle.client, "notes", {
        id: `note-cursor-${index}`,
        createdAt: isoAt(-index * MINUTE),
      });
    }
    const baseline = postRefs(
      (await loadSalonNotesView(handle.client, null, { limit: 2 }, NOW)).items,
    );
    const forged = [
      "!!!not-base64!!!",
      Buffer.from("only-one-part").toString("base64url"),
      Buffer.from("2026-12-01T00:00:00.000Z|id|extra").toString("base64url"),
      Buffer.from("not-an-iso|some-id").toString("base64url"),
      Buffer.from(`2026-12-01T00:00:00.000Z|${"x".repeat(400)}`).toString("base64url"),
    ];
    for (const cursor of forged) {
      const page = await loadSalonNotesView(handle.client, null, { limit: 2, cursor }, NOW);
      expect(postRefs(page.items)).toEqual(baseline);
    }
  });

  it("keeps paging to older readable notes when a whole page is D22-hidden", async () => {
    const { handle, actors } = await setup();
    const deadWork = await seedWorkWithAuthor(handle.client, {
      slug: "ghost-work",
      visibility: "members_only",
    });
    // `P2_NOW` is the first instant of 2026-12: keep the hidden page and the
    // readable note inside one month, otherwise `activeMonth` (explicit ??
    // newest month, per handoff §MT-P6-06 rule 3) picks the ghost month and the
    // test stops exercising keyset paging at all.
    for (let index = 0; index < 20; index += 1) {
      await seedPost(handle.client, "notes", {
        id: `note-ghost-${index}`,
        userId: actors.owner,
        createdAt: isoAt(-(index + 1) * MINUTE),
        prefixTag: "摘句",
        sourceWorkId: deadWork,
      });
    }
    await seedPost(handle.client, "notes", {
      id: "note-visible-old",
      createdAt: isoAt(-30 * MINUTE),
    });

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let pageIndex = 0; pageIndex < 3; pageIndex += 1) {
      const page = await loadSalonNotesView(handle.client, null, { limit: 20, cursor }, NOW);
      seen.push(...postRefs(page.items));
      cursor = page.nextCursor;
      if (cursor === null) break;
    }
    expect(seen).toContain("note-visible-old");
  });
});

// ---------------------------------------------------------------------------
// 3. THREADS: smart filters, sorts, limits, cursors, audience
// ---------------------------------------------------------------------------

describe("crosscheck · threads catalogue", () => {
  it("keeps smart filters mutually exclusive with all as the superset (len=2 only in all)", async () => {
    const { handle } = await setup();
    await seedPost(handle.client, "threads", { id: "thread-free" });
    await seedPost(handle.client, "threads", { id: "thread-single", referencedWorkIds: ["w1"] });
    await seedPost(handle.client, "threads", {
      id: "thread-pair",
      referencedWorkIds: ["w1", "w2"],
    });
    await seedPost(handle.client, "threads", {
      id: "thread-three",
      referencedWorkIds: ["w1", "w2", "w3"],
    });
    await seedPost(handle.client, "threads", {
      id: "thread-four",
      referencedWorkIds: ["w1", "w2", "w3", "w4"],
    });

    const load = async (smartFilter: "all" | "single_work" | "anthology" | "free") =>
      postRefs(
        (await loadSalonThreadsView(handle.client, null, { smartFilter, sort: "activity" }, NOW))
          .items,
      ).sort();

    expect(await load("all")).toEqual([
      "thread-four",
      "thread-free",
      "thread-pair",
      "thread-single",
      "thread-three",
    ]);
    expect(await load("single_work")).toEqual(["thread-single"]);
    expect(await load("anthology")).toEqual(["thread-four", "thread-three"]);
    expect(await load("free")).toEqual(["thread-free"]);
    // Contract gap (handoff §MT-P6-06 rule 4): a 2-work thread is only in `all`.
    expect(await load("single_work")).not.toContain("thread-pair");
    expect(await load("anthology")).not.toContain("thread-pair");
    expect(await load("free")).not.toContain("thread-pair");
  });

  it("counts malformed referenced_work_ids_json as zero instead of failing the catalogue", async () => {
    const { handle } = await setup();
    await seedPost(handle.client, "threads", { id: "thread-bad-json" });
    await setPost(handle.client, "thread-bad-json", { referenced_work_ids_json: "not-json" });
    await seedPost(handle.client, "threads", { id: "thread-null-json" });
    await setPost(handle.client, "thread-null-json", { referenced_work_ids_json: "null" });

    const free = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "free", sort: "activity" },
      NOW,
    );
    expect(postRefs(free.items).sort()).toEqual(["thread-bad-json", "thread-null-json"]);
  });

  it("orders activity with pinned first but created without pinned priority", async () => {
    const { handle } = await setup();
    await seedPost(handle.client, "threads", {
      id: "thread-pin-old",
      pinned: true,
      createdAt: isoAt(-50 * MINUTE),
      lastActivityAt: isoAt(-50 * MINUTE),
    });
    await seedPost(handle.client, "threads", {
      id: "thread-new",
      createdAt: isoAt(-1 * MINUTE),
      lastActivityAt: isoAt(-1 * MINUTE),
    });
    await seedPost(handle.client, "threads", {
      id: "thread-mid",
      createdAt: isoAt(-2 * MINUTE),
      lastActivityAt: isoAt(-2 * MINUTE),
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
    expect(postRefs(byActivity.items)).toEqual(["thread-pin-old", "thread-new", "thread-mid"]);
    expect(postRefs(byCreated.items)).toEqual(["thread-new", "thread-mid", "thread-pin-old"]);
  });

  it("defaults to 20 items and caps an oversized limit at 50", async () => {
    const { handle } = await setup();
    for (let index = 0; index < 60; index += 1) {
      await seedPost(handle.client, "threads", {
        id: `thread-limit-${String(index).padStart(2, "0")}`,
        createdAt: isoAt(-index * MINUTE),
      });
    }
    const fallback = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity" },
      NOW,
    );
    const capped = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity", limit: 999 },
      NOW,
    );
    expect(fallback.items).toHaveLength(20);
    expect(capped.items).toHaveLength(50);
  });

  it("pages activity across the pinned boundary without duplicates or gaps", async () => {
    const { handle } = await setup();
    await seedPost(handle.client, "threads", {
      id: "thread-pin-a",
      pinned: true,
      lastActivityAt: isoAt(-9 * MINUTE),
    });
    await seedPost(handle.client, "threads", {
      id: "thread-pin-b",
      pinned: true,
      lastActivityAt: isoAt(-10 * MINUTE),
    });
    await seedPost(handle.client, "threads", {
      id: "thread-a",
      lastActivityAt: isoAt(-1 * MINUTE),
    });
    await seedPost(handle.client, "threads", {
      id: "thread-b",
      lastActivityAt: isoAt(-2 * MINUTE),
    });
    await seedPost(handle.client, "threads", {
      id: "thread-c",
      lastActivityAt: isoAt(-3 * MINUTE),
    });

    const page1 = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity", limit: 2 },
      NOW,
    );
    const page2 = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity", limit: 2, cursor: page1.nextCursor },
      NOW,
    );
    const page3 = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity", limit: 2, cursor: page2.nextCursor },
      NOW,
    );
    const seen = [...postRefs(page1.items), ...postRefs(page2.items), ...postRefs(page3.items)];
    expect(seen).toEqual(["thread-pin-a", "thread-pin-b", "thread-a", "thread-b", "thread-c"]);
    expect(new Set(seen).size).toBe(5);
    expect(page3.nextCursor).toBeNull();
  });

  it("treats invalid cursors as the first page for both sorts", async () => {
    const { handle } = await setup();
    for (let index = 1; index <= 3; index += 1) {
      await seedPost(handle.client, "threads", {
        id: `thread-cursor-${index}`,
        createdAt: isoAt(-index * MINUTE),
      });
    }
    const activityBaseline = postRefs(
      (
        await loadSalonThreadsView(
          handle.client,
          null,
          { smartFilter: "all", sort: "activity", limit: 2 },
          NOW,
        )
      ).items,
    );
    const createdBaseline = postRefs(
      (
        await loadSalonThreadsView(
          handle.client,
          null,
          { smartFilter: "all", sort: "created", limit: 2 },
          NOW,
        )
      ).items,
    );
    const twoParts = Buffer.from("2026-12-01T00:00:00.000Z|thread-x").toString("base64url");
    const threeParts = Buffer.from("1|2026-12-01T00:00:00.000Z|thread-x").toString("base64url");
    for (const cursor of ["%%%", twoParts, threeParts]) {
      const activity = await loadSalonThreadsView(
        handle.client,
        null,
        { smartFilter: "all", sort: "activity", limit: 2, cursor },
        NOW,
      );
      expect(postRefs(activity.items)).toEqual(activityBaseline);
    }
    const created = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "created", limit: 2, cursor: threeParts },
      NOW,
    );
    expect(postRefs(created.items)).toEqual(createdBaseline);
  });

  it("hides members_only and deleted threads from guests but keeps them for members", async () => {
    const { handle, actors } = await setup();
    for (let index = 1; index <= 5; index += 1) {
      await seedPost(handle.client, "threads", { id: `thread-pub-${index}` });
    }
    await seedPost(handle.client, "threads", {
      id: "thread-mem",
      visibility: "members_only",
    });
    await seedPost(handle.client, "threads", {
      id: "thread-del",
      deletedAt: isoAt(MINUTE),
    });

    const guest = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity" },
      NOW,
    );
    const member = await loadSalonThreadsView(
      handle.client,
      actors.ownerActor,
      { smartFilter: "all", sort: "activity" },
      NOW,
    );
    expect(postRefs(guest.items).sort()).toEqual([
      "thread-pub-1",
      "thread-pub-2",
      "thread-pub-3",
      "thread-pub-4",
      "thread-pub-5",
    ]);
    expect(postRefs(member.items)).toContain("thread-mem");
    expect(postRefs(member.items)).not.toContain("thread-del");
  });
});

// ---------------------------------------------------------------------------
// 4. Thread detail: floors, OP filter, caps, edit window, placeholders
// ---------------------------------------------------------------------------

describe("crosscheck · thread detail floors and edit window", () => {
  it("numbers tied-timestamp floors contiguously from 1 with id as the tie-break", async () => {
    const { handle, actors } = await setup();
    await seedPost(handle.client, "threads", { id: "thread-ties" });
    for (const replyId of ["reply-b", "reply-a", "reply-c"]) {
      await seedReply(handle.client, {
        id: replyId,
        postId: "thread-ties",
        userId: actors.other,
        createdAt: P2_NOW,
      });
    }
    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-ties");
    expect(detail?.item.replies.map((reply) => reply.replyRef)).toEqual([
      "reply-a",
      "reply-b",
      "reply-c",
    ]);
    expect(detail?.item.replies.map((reply) => reply.floorNumber)).toEqual([1, 2, 3]);
  });

  it("caps the list preview at 20 floors while detail returns the full stream", async () => {
    const { handle, actors } = await setup();
    await seedPost(handle.client, "threads", { id: "thread-preview" });
    for (let index = 0; index < 25; index += 1) {
      await seedReply(handle.client, {
        id: `reply-${String(index).padStart(2, "0")}`,
        postId: "thread-preview",
        userId: actors.other,
        createdAt: isoAt(index * MINUTE),
      });
    }
    const list = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity" },
      NOW,
    );
    const preview = list.items.find((item) => item.postRef === "thread-preview");
    expect(preview?.replies).toHaveLength(20);
    expect(preview?.replies.at(-1)?.floorNumber).toBe(20);

    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-preview");
    expect(detail?.item.replies).toHaveLength(25);
    expect(detail?.item.replies.at(-1)?.floorNumber).toBe(25);
  });

  it("onlyOp keeps the original floor numbers and the OP flags", async () => {
    const { handle, actors } = await setup();
    await seedPost(handle.client, "threads", { id: "thread-only-op" });
    await setPost(handle.client, "thread-only-op", { replies_count: 3 });
    await seedReply(handle.client, {
      id: "reply-op-first",
      postId: "thread-only-op",
      userId: actors.owner,
      createdAt: isoAt(1 * MINUTE),
    });
    await seedReply(handle.client, {
      id: "reply-other",
      postId: "thread-only-op",
      userId: actors.other,
      createdAt: isoAt(2 * MINUTE),
    });
    await seedReply(handle.client, {
      id: "reply-op-last",
      postId: "thread-only-op",
      userId: actors.owner,
      createdAt: isoAt(3 * MINUTE),
    });

    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-only-op", {
      onlyOp: true,
    });
    expect(detail?.item.replies.map((reply) => reply.replyRef)).toEqual([
      "reply-op-first",
      "reply-op-last",
    ]);
    expect(detail?.item.replies.map((reply) => reply.floorNumber)).toEqual([1, 3]);
    expect(detail?.item.replies.map((reply) => reply.isOriginalPoster)).toEqual([true, true]);
    expect(detail?.item.post.repliesCount).toBe(3);
  });

  it("applies the 30-minute edit boundary to the owner only, never to admin or strangers", async () => {
    const { handle, actors } = await setup();
    await seedPost(handle.client, "threads", { id: "thread-window", userId: actors.owner });
    const createdMs = Date.parse(P2_NOW);
    const nowSpy = vi.spyOn(Date, "now");

    try {
      nowSpy.mockReturnValue(createdMs + 30 * MINUTE);
      const boundary = await loadSalonThreadDetailView(
        handle.client,
        actors.ownerActor,
        "thread-window",
      );
      expect(boundary?.item.canEdit).toBe(true);
      expect(boundary?.item.canDelete).toBe(true);

      nowSpy.mockReturnValue(createdMs + 30 * MINUTE + 1);
      const expired = await loadSalonThreadDetailView(
        handle.client,
        actors.ownerActor,
        "thread-window",
      );
      expect(expired?.item.canEdit).toBe(false);
      expect(expired?.item.canDelete).toBe(true);

      const admin = await loadSalonThreadDetailView(
        handle.client,
        actors.adminActor,
        "thread-window",
      );
      expect(admin?.item.canEdit).toBe(false);
      expect(admin?.item.canDelete).toBe(true);

      const stranger = await loadSalonThreadDetailView(
        handle.client,
        actors.otherActor,
        "thread-window",
      );
      expect(stranger?.item.canEdit).toBe(false);
      expect(stranger?.item.canDelete).toBe(false);

      const guest = await loadSalonThreadDetailView(handle.client, null, "thread-window");
      expect(guest?.item.canEdit).toBe(false);
      expect(guest?.item.canDelete).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("keeps the soft-deleted placeholder in detail but removes it from every list", async () => {
    const { handle, actors } = await setup();
    await seedPost(handle.client, "threads", {
      id: "thread-placeholder",
      title: "旧标题",
      userId: actors.owner,
    });
    await seedReply(handle.client, {
      id: "reply-into-placeholder",
      postId: "thread-placeholder",
      userId: actors.other,
    });
    await softDeletePost(handle.client, "thread-placeholder", isoAt(MINUTE));

    const detail = await loadSalonThreadDetailView(handle.client, null, "thread-placeholder");
    expect(detail?.item.post.isDeleted).toBe(true);
    expect(detail?.item.post.title).toBeNull();
    expect(detail?.item.post.bodyHtml).toBeNull();
    expect(detail?.item.post.quote).toBeNull();
    expect(detail?.item.replies).toEqual([]);
    expect(detail?.item.canEdit).toBe(false);
    expect(detail?.item.canDelete).toBe(false);
    expect(detail?.item.post.displayName).toBe("读者");

    const portal = await loadSalonPortalView(handle.client, null, NOW);
    const threads = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity" },
      NOW,
    );
    expect(postRefs(portal.latestThreads)).not.toContain("thread-placeholder");
    expect(postRefs(threads.items)).not.toContain("thread-placeholder");
  });

  it("keeps a members_only thread for members (owner can edit) and hides it from guests", async () => {
    const { handle, actors } = await setup();
    await seedPost(handle.client, "threads", {
      id: "thread-members",
      userId: actors.owner,
      visibility: "members_only",
    });
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.parse(P2_NOW) + MINUTE);
    try {
      const guest = await loadSalonThreadDetailView(handle.client, null, "thread-members");
      expect(guest).toBeNull();

      const owner = await loadSalonThreadDetailView(
        handle.client,
        actors.ownerActor,
        "thread-members",
      );
      expect(owner?.item.visibility).toBe("members_only");
      expect(owner?.item.canEdit).toBe(true);
      expect(owner?.item.canDelete).toBe(true);

      const stranger = await loadSalonThreadDetailView(
        handle.client,
        actors.otherActor,
        "thread-members",
      );
      expect(stranger?.item.canEdit).toBe(false);
      expect(stranger?.item.canDelete).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// 5. D22 quote degradation and referenced-work projection
// ---------------------------------------------------------------------------

describe("crosscheck · D22 quote degradation and referenced works", () => {
  it("drops a taken-down quote source for guests but keeps the member post with quote=null", async () => {
    const { handle, actors } = await setup();
    const workId = await seedWorkWithAuthor(handle.client, {
      slug: "quoted-work",
      title: "被引用的作品",
    });
    await seedPost(handle.client, "threads", {
      id: "thread-quote",
      userId: actors.owner,
      title: "摘句帖",
      prefixTag: "摘句",
      sourceWorkId: workId,
    });

    const before = await loadSalonThreadDetailView(handle.client, null, "thread-quote");
    expect(before?.item.post.quote?.slug).toBe("quoted-work");

    // D22 takedown: the work moves to members_only without touching the post row.
    await setWorkVisibility(handle.client, workId, "members_only");

    const guestDetail = await loadSalonThreadDetailView(handle.client, null, "thread-quote");
    const memberDetail = await loadSalonThreadDetailView(
      handle.client,
      actors.ownerActor,
      "thread-quote",
    );
    expect(guestDetail).toBeNull();
    expect(memberDetail).not.toBeNull();
    expect(memberDetail?.item.post.quote).toBeNull();
    expect(memberDetail?.item.post.prefixTag).toBeNull();
    expect(memberDetail?.item.post.bodyHtml).toBeNull();
    expect(memberDetail?.item.post.referencedWorks).toEqual([]);

    const portal = await loadSalonPortalView(handle.client, null, NOW);
    const threads = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity" },
      NOW,
    );
    expect(postRefs(portal.latestThreads)).not.toContain("thread-quote");
    expect(postRefs(threads.items)).not.toContain("thread-quote");
  });

  it("projects the same published source for guests and members", async () => {
    const { handle, actors } = await setup();
    const workId = await seedWorkWithAuthor(handle.client, {
      slug: "sealed-work",
      isRevealed: 0,
    });
    await seedPost(handle.client, "threads", {
      id: "thread-sealed-quote",
      prefixTag: "摘句",
      sourceWorkId: workId,
    });

    const guestDetail = await loadSalonThreadDetailView(handle.client, null, "thread-sealed-quote");
    const memberDetail = await loadSalonThreadDetailView(
      handle.client,
      actors.otherActor,
      "thread-sealed-quote",
    );
    expect(guestDetail?.item.post.quote).toMatchObject({ slug: "sealed-work" });
    expect(memberDetail).not.toBeNull();
    expect(memberDetail?.item.post.quote).toEqual(guestDetail?.item.post.quote);
  });

  it("projects referencedWorks by audience and safe slug only", async () => {
    const { handle, actors } = await setup();
    const published = await seedWorkWithAuthor(handle.client, {
      slug: "published-work",
      title: "公开",
    });
    const members = await seedWorkWithAuthor(handle.client, {
      slug: "members-work",
      title: "会员",
      visibility: "members_only",
    });
    const unsafe = await seedWorkWithAuthor(handle.client, {
      slug: UNSAFE_ULID_SLUG,
      title: "不可安全外链",
    });
    await seedPost(handle.client, "threads", {
      id: "thread-refs",
      referencedWorkIds: [published, members, unsafe],
    });

    const guest = await loadSalonThreadDetailView(handle.client, null, "thread-refs");
    expect(guest?.item.post.referencedWorks.map((card) => card.slug)).toEqual(["published-work"]);
    expect(guest?.anthologyWorks).toEqual([]);
    // cards.length === 1 even though three ids were referenced (handoff rule 5).
    expect(guest?.singleWorkCard?.slug).toBe("published-work");

    const member = await loadSalonThreadDetailView(handle.client, actors.otherActor, "thread-refs");
    expect(member?.item.post.referencedWorks.map((card) => card.slug)).toEqual([
      "published-work",
      "members-work",
    ]);
    expect(member?.item.post.referencedWorks.some((card) => card.slug === UNSAFE_ULID_SLUG)).toBe(
      false,
    );
    expect(member?.anthologyWorks).toEqual([]);
  });

  it("returns null for an unknown thread id", async () => {
    const { handle, actors } = await setup();
    await expect(loadSalonThreadDetailView(handle.client, null, "missing")).resolves.toBeNull();
    await expect(
      loadSalonThreadDetailView(handle.client, actors.ownerActor, "missing", { onlyOp: true }),
    ).resolves.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 6. Cache shells: salon tag family and viewer isolation
// ---------------------------------------------------------------------------

describe("crosscheck · guest cache shells", () => {
  it("registers the salon tag family used as the D22 invalidation dependency", () => {
    expect(cacheTag.salon()).toBe("salon");
    expect(cacheTag.salon("notes")).toBe("salon:notes");
    expect(cacheTag.salon("threads")).toBe("salon:threads");
    const salonTag = cacheTag.salon as (channel?: string) => string;
    expect(() => salonTag("lore")).toThrow(TypeError);
  });

  it("tags every cached shell with salon (+ its cabin) and never caches a viewer", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../apps/web/src/server/queries/salon.ts", import.meta.url)),
      "utf8",
    );
    const cachedBody = (name: string): string => {
      const start = source.indexOf(`async function ${name}(`);
      expect(start).toBeGreaterThan(-1);
      const end = source.indexOf("\nexport ", start);
      return source.slice(start, end);
    };

    const portal = cachedBody("getSalonPortalViewCached");
    expect(portal).toContain('"use cache"');
    expect(portal).toContain("salonCacheTag.salon()");
    expect(portal).toContain('salonCacheTag.salon("notes")');
    expect(portal).toContain('salonCacheTag.salon("threads")');
    expect(portal).not.toContain("viewer");
    expect(portal).toContain("loadSalonPortalView(handle.client, null, new Date())");

    const notes = cachedBody("getSalonNotesViewCached");
    expect(notes).toContain('"use cache"');
    expect(notes).toContain("salonCacheTag.salon()");
    expect(notes).toContain('salonCacheTag.salon("notes")');
    expect(notes).not.toContain("viewer");
    expect(notes).toContain("loadSalonNotesView(handle.client, null");

    const threads = cachedBody("getSalonThreadsViewCached");
    expect(threads).toContain('"use cache"');
    expect(threads).toContain("salonCacheTag.salon()");
    expect(threads).toContain('salonCacheTag.salon("threads")');
    expect(threads).not.toContain("viewer");
    expect(threads).toContain("loadSalonThreadsView(handle.client, null");

    const portalWrapper = cachedBody("getSalonPortalView");
    expect(portalWrapper).toContain("if (viewer !== null)");
    expect(portalWrapper).toContain("getSalonPortalViewCached()");

    const notesWrapper = cachedBody("getSalonNotesView");
    expect(notesWrapper).not.toContain("viewer");
    const threadsWrapper = cachedBody("getSalonThreadsView");
    expect(threadsWrapper).not.toContain("viewer");
  });
});
