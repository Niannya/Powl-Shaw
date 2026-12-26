/**
 * P6 — MT-P6-03 D22 0 秒下架级联 for the salon surface.
 *
 * The cascade is owned by the works layer, so this suite pins the contract the
 * salon read models and inbox rely on: public citing posts narrow in the same
 * transaction as the work, the backlink echoes disappear for guests, members
 * keep reading the degraded posts, and nothing leaks into the eight D73
 * dormant tables. `salon_replies` must stay a flat table (no parent/floor
 * columns) — nested threads are the V6.1 roadmap.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cacheTag, DORMANT_TABLE_NAMES, isCacheTag } from "@powlshaw/contracts";

import type { DatabaseHandle } from "../packages/db/src/client";
import type { SessionActor } from "../apps/web/src/server/auth/session";
import {
  loadSalonNotesView,
  loadSalonThreadDetailView,
  loadSalonThreadsView,
} from "../apps/web/src/server/queries/salon";
import { insertSalonReplyNotification } from "../apps/web/src/server/salon/notify";
import { computeBacklinks } from "../apps/web/src/server/works/backlinks";
import { loadWorkBySlug } from "../apps/web/src/server/works/adjacent";
import { takeDownWork, type TakeDownWorkSuccess } from "../apps/web/src/server/works/takedown";
import {
  countRows,
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedChapter,
  seedSalonPost,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

const WORK_SLUG = "d22-cascade-work";
const NOW = new Date(P2_NOW);

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
});

afterEach(() => {
  handle.client.close();
});

interface Scenario {
  readonly adminId: string;
  readonly posterId: string;
  readonly authorId: string;
  readonly memberId: string;
  readonly workId: string;
  readonly sourcePostId: string;
  readonly referencePostId: string;
  readonly alreadyMembersPostId: string;
  readonly controlPostId: string;
}

/**
 * Seeds a published work with four notes:
 * - `sourcePost` cites it through `source_work_id`;
 * - `referencePost` cites it only through `referenced_work_ids_json`;
 * - `alreadyMembersPost` was already members-only (must not be re-counted);
 * - `controlPost` references another work and stays public for guests.
 */
async function seedScenario(): Promise<Scenario> {
  const adminId = await seedUser(handle.client, { username: "d22-admin", role: "admin" });
  const posterId = await seedUser(handle.client, { username: "d22-poster" });
  const memberId = await seedUser(handle.client, { username: "d22-member" });
  const authorId = await seedAuthor(handle.client, {
    slug: "d22-poster",
    displayName: "帖主笔名",
    claimedByUserId: posterId,
  });
  const workId = await seedWork(handle.client, { slug: WORK_SLUG, title: "被下架的作品" });
  await seedWorkAuthor(handle.client, { workId, authorId });
  await seedChapter(handle.client, { workId, title: "第一章" });

  const sourcePostId = await seedSalonPost(handle.client, {
    userId: posterId,
    authorId,
    channel: "notes",
    title: "引用摘记",
    bodyHtml: "<p>摘录一段</p>",
    referencedWorkIds: [workId],
  });
  await handle.client.execute({
    sql: "UPDATE salon_posts SET source_work_id = ?, source_ref_json = ? WHERE id = ?",
    args: [workId, JSON.stringify({ kind: "work" }), sourcePostId],
  });
  const referencePostId = await seedSalonPost(handle.client, {
    userId: posterId,
    authorId,
    channel: "threads",
    title: "讨论帖",
    bodyHtml: "<p>提到这部作品</p>",
    referencedWorkIds: [workId],
  });
  const alreadyMembersPostId = await seedSalonPost(handle.client, {
    userId: posterId,
    channel: "threads",
    title: "成员帖",
    referencedWorkIds: [workId],
    visibility: "members_only",
  });
  const controlPostId = await seedSalonPost(handle.client, {
    userId: posterId,
    channel: "notes",
    title: "无关摘记",
    referencedWorkIds: ["some-other-work"],
  });

  return {
    adminId,
    posterId,
    authorId,
    memberId,
    workId,
    sourcePostId,
    referencePostId,
    alreadyMembersPostId,
    controlPostId,
  };
}

async function takeDown(actorId: string, workSlug = WORK_SLUG): Promise<TakeDownWorkSuccess> {
  const outcome = await takeDownWork(handle.client, { actorId, workSlug, now: NOW });
  if (!outcome.ok) {
    throw new Error(`takeDownWork failed: ${outcome.code} ${outcome.status}`);
  }
  return outcome;
}

async function postVisibility(postId: string): Promise<string> {
  const result = await handle.client.execute({
    sql: "SELECT visibility FROM salon_posts WHERE id = ? LIMIT 1",
    args: [postId],
  });
  return String(result.rows[0]?.["visibility"]);
}

/**
 * The documented MT-P6-06 visibility predicate every salon read model applies:
 * a guest sees `public`, a signed-in member sees `public` + `members_only`.
 */
async function visibleSalonPostIds(viewerMember: boolean): Promise<string[]> {
  const result = await handle.client.execute({
    sql: `SELECT id FROM salon_posts
           WHERE deleted_at IS NULL
             AND (visibility = 'public' OR (? = 1 AND visibility = 'members_only'))
           ORDER BY id`,
    args: [viewerMember ? 1 : 0],
  });
  return result.rows.map((row) => String(row["id"]));
}

async function guestCanOpenPost(postId: string): Promise<number> {
  return countRows(
    handle.client,
    "salon_posts",
    "id = ? AND deleted_at IS NULL AND visibility = 'public'",
    [postId],
  );
}

async function memberCanOpenPost(postId: string): Promise<number> {
  return countRows(
    handle.client,
    "salon_posts",
    "id = ? AND deleted_at IS NULL AND visibility IN ('public', 'members_only')",
    [postId],
  );
}

async function workState(slug: string): Promise<{ visibility: string; version: number }> {
  const result = await handle.client.execute({
    sql: "SELECT visibility, version FROM works WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  return { visibility: String(row?.["visibility"]), version: Number(row?.["version"]) };
}

describe("D22 takeDownWork — salon cascade", () => {
  it("narrows both citing posts in the same transaction and reports the correct counters", async () => {
    const seed = await seedScenario();

    const outcome = await takeDown(seed.adminId);

    expect(outcome.excluded).toBe(true);
    expect(outcome.version).toBe(2);
    expect(outcome.affected.salonPosts).toBe(2);
    expect(await workState(WORK_SLUG)).toEqual({ visibility: "members_only", version: 2 });

    expect(await postVisibility(seed.sourcePostId)).toBe("members_only");
    expect(await postVisibility(seed.referencePostId)).toBe("members_only");
    // An already members-only post stays as-is (the UPDATE only narrows `public`).
    expect(await postVisibility(seed.alreadyMembersPostId)).toBe("members_only");
    expect(await postVisibility(seed.controlPostId)).toBe("public");

    const tags = outcome.cacheTags.map(String);
    expect(tags).toContain(cacheTag.work(WORK_SLUG));
    expect(tags).toContain("salon");
    expect(tags).toContain("salon:notes");
    expect(tags).toContain("salon:threads");
    expect(outcome.cacheTags.every(isCacheTag)).toBe(true);
  });

  it("makes every guest surface disappear while members keep reading the degraded posts", async () => {
    const seed = await seedScenario();
    const before = await computeBacklinks(handle.client, {
      work: (await loadWorkBySlug(handle.client, WORK_SLUG))!,
      viewerMember: null,
    });
    expect(before.totalSalonEchoCount).toBe(2);

    await takeDown(seed.adminId);

    const work = await loadWorkBySlug(handle.client, WORK_SLUG);
    expect(work).not.toBeNull();

    // 04 backlink echoes — the actual loadSalonEchoes surface.
    const guestEchoes = await computeBacklinks(handle.client, { work: work!, viewerMember: null });
    expect(guestEchoes.salonEchoes).toEqual([]);
    expect(guestEchoes.totalSalonEchoCount).toBe(0);

    const memberEchoes = await computeBacklinks(handle.client, {
      work: work!,
      viewerMember: { id: seed.memberId, status: "active" },
    });
    expect(memberEchoes.totalSalonEchoCount).toBe(3);
    expect(memberEchoes.salonEchoes.map((echo) => echo.href).sort()).toEqual(
      [
        `/salon/notes#note-${seed.sourcePostId}`,
        `/salon/threads/${seed.referencePostId}`,
        `/salon/threads/${seed.alreadyMembersPostId}`,
      ].sort(),
    );
    // The quote source survived the narrowing, so the member echo is not blank.
    expect(memberEchoes.salonEchoes.every((echo) => echo.excerpt.length > 0)).toBe(true);

    // List + detail gates used by the salon read models.
    expect(await visibleSalonPostIds(false)).toEqual([seed.controlPostId]);
    expect(await visibleSalonPostIds(true)).toHaveLength(4);
    expect(await guestCanOpenPost(seed.sourcePostId)).toBe(0);
    expect(await guestCanOpenPost(seed.referencePostId)).toBe(0);
    expect(await memberCanOpenPost(seed.sourcePostId)).toBe(1);
    expect(await memberCanOpenPost(seed.referencePostId)).toBe(1);

    // The real MT-P6-06 read models: a guest never receives either citing post;
    // a member keeps them as members-only and the unreadable quote degrades to null.
    const memberActor: SessionActor = {
      id: seed.memberId,
      username: "d22-member",
      role: "member",
      status: "active",
    };
    const guestNotes = await loadSalonNotesView(handle.client, null, {}, NOW);
    expect(guestNotes.items.map((item) => item.post.title)).toEqual(["无关摘记"]);
    const memberNotes = await loadSalonNotesView(handle.client, memberActor, {}, NOW);
    const degradedQuote = memberNotes.items.find((item) => item.post.title === "引用摘记");
    expect(degradedQuote?.visibility).toBe("members_only");
    expect(degradedQuote?.post.quote).toBeNull();

    const guestThreads = await loadSalonThreadsView(
      handle.client,
      null,
      { smartFilter: "all", sort: "activity" },
      NOW,
    );
    expect(guestThreads.items.map((item) => item.post.title)).toEqual([]);
    const memberThreads = await loadSalonThreadsView(
      handle.client,
      memberActor,
      { smartFilter: "all", sort: "activity" },
      NOW,
    );
    expect(memberThreads.items.map((item) => item.post.title).sort()).toEqual(
      ["讨论帖", "成员帖"].sort(),
    );

    expect(await loadSalonThreadDetailView(handle.client, null, seed.referencePostId)).toBeNull();
    expect(await loadSalonThreadDetailView(handle.client, null, seed.sourcePostId)).toBeNull();
    const memberDetail = await loadSalonThreadDetailView(
      handle.client,
      memberActor,
      seed.referencePostId,
    );
    expect(memberDetail?.item.visibility).toBe("members_only");
    const memberQuoteDetail = await loadSalonThreadDetailView(
      handle.client,
      memberActor,
      seed.sourcePostId,
    );
    expect(memberQuoteDetail?.item.post.quote).toBeNull();
  });

  it("is idempotent: the second call reports zero newly narrowed posts and relabels nothing public", async () => {
    const seed = await seedScenario();
    await takeDown(seed.adminId);

    const second = await takeDown(seed.adminId);

    expect(second.version).toBe(3);
    expect(second.affected.salonPosts).toBe(0);
    expect(await workState(WORK_SLUG)).toEqual({ visibility: "members_only", version: 3 });
    expect(await postVisibility(seed.sourcePostId)).toBe("members_only");
    expect(await postVisibility(seed.referencePostId)).toBe("members_only");
    expect(await postVisibility(seed.controlPostId)).toBe("public");
    expect(await visibleSalonPostIds(false)).toEqual([seed.controlPostId]);
  });

  it("rejects non-admin and unpublished targets without touching any public post", async () => {
    const seed = await seedScenario();

    const forbidden = await takeDownWork(handle.client, {
      actorId: seed.posterId,
      workSlug: WORK_SLUG,
      now: NOW,
    });
    expect(forbidden).toMatchObject({ ok: false, code: "forbidden", status: 403 });
    expect(await postVisibility(seed.sourcePostId)).toBe("public");
    expect(await postVisibility(seed.referencePostId)).toBe("public");

    const draftWorkId = await seedWork(handle.client, { slug: "d22-draft", visibility: "draft" });
    expect(draftWorkId).not.toBe(seed.workId);
    const draftPostId = await seedSalonPost(handle.client, {
      userId: seed.posterId,
      referencedWorkIds: [draftWorkId],
    });
    const draftOutcome = await takeDownWork(handle.client, {
      actorId: seed.adminId,
      workSlug: "d22-draft",
      now: NOW,
    });
    expect(draftOutcome).toMatchObject({ ok: false, code: "not_found", status: 404 });
    expect(await postVisibility(draftPostId)).toBe("public");
    expect(await workState("d22-draft")).toEqual({ visibility: "draft", version: 1 });
  });

  it("rolls the work back when the salon downgrade aborts inside the transaction", async () => {
    const seed = await seedScenario();
    await handle.client.execute({
      sql: `CREATE TRIGGER d22_abort_salon_cascade
            BEFORE UPDATE OF visibility ON salon_posts
            BEGIN
              SELECT RAISE(ABORT, 'd22 cascade abort');
            END`,
    });

    await expect(takeDown(seed.adminId)).rejects.toThrow(/d22 cascade abort/u);

    // Nothing from the aborted transaction survived: the work is still public
    // and the salon posts never changed, so no guest surface was half-hidden.
    expect(await workState(WORK_SLUG)).toEqual({ visibility: "published", version: 1 });
    expect(await postVisibility(seed.sourcePostId)).toBe("public");
    expect(await postVisibility(seed.referencePostId)).toBe("public");
    expect(await visibleSalonPostIds(false)).toHaveLength(3);
  });
});

describe("D73 dormant tables and the frozen salon shape", () => {
  it("keeps all eight dormant tables empty after seed + posts + reply + queries + takedown", async () => {
    const seed = await seedScenario();
    const replierId = await seedUser(handle.client, { username: "d22-replier" });

    expect(
      await insertSalonReplyNotification(handle.client, {
        postId: seed.referencePostId,
        replyUserId: replierId,
        replyDisplayName: "回帖者",
        replyHtml: "<p>同感</p>",
        now: NOW,
      }),
    ).toBe(true);
    await computeBacklinks(handle.client, {
      work: (await loadWorkBySlug(handle.client, WORK_SLUG))!,
      viewerMember: null,
    });
    await takeDown(seed.adminId);

    expect(await countRows(handle.client, "salon_posts")).toBe(4);
    expect(await countRows(handle.client, "notifications")).toBe(1);
    for (const table of DORMANT_TABLE_NAMES) {
      expect(await countRows(handle.client, table), `${table} must stay dormant`).toBe(0);
    }
  });

  it("keeps salon_replies a flat table: no parent / reply_to / floor columns", async () => {
    const result = await handle.client.execute("PRAGMA table_info(salon_replies)");
    const columns = result.rows.map((row) => String(row["name"]));

    expect(columns.sort()).toEqual(
      [
        "id",
        "post_id",
        "parent_reply_id",
        "user_id",
        "author_id",
        "display_name",
        "content_html",
        "created_at",
      ].sort(),
    );
    for (const forbidden of [
      "parent_id",
      "reply_to",
      "reply_to_id",
      "floor",
      "floor_number",
      "root_id",
      "depth",
    ]) {
      expect(columns, `salon_replies must not grow ${forbidden}`).not.toContain(forbidden);
    }

    // Replies are flat rows anchored to the post itself.
    const posterId = await seedUser(handle.client, { username: "flat-poster" });
    const postId = await seedSalonPost(handle.client, { userId: posterId, channel: "threads" });
    const replicantId = await seedUser(handle.client, { username: "flat-replier" });
    const replyId = "d22-flat-reply";
    await handle.client.execute({
      sql: `INSERT INTO salon_replies (id, post_id, user_id, author_id, display_name, content_html, created_at)
            VALUES (?, ?, ?, NULL, ?, ?, ?)`,
      args: [replyId, postId, replicantId, "回帖", "<p>平铺</p>", P2_NOW],
    });
    const row = await handle.client.execute({
      sql: "SELECT * FROM salon_replies WHERE id = ? LIMIT 1",
      args: [replyId],
    });
    expect(row.rows[0]?.["post_id"]).toBe(postId);
    expect(row.rows[0]?.["parent_id"]).toBeUndefined();
  });
});
