/**
 * Task-17 — public `commentRef` replies.
 *
 * The reading view deliberately exposes an opaque `c-<hash>` ref, while the
 * comment store keeps the raw UUID as `comments.id`. A browser can only send
 * the public ref, so `createWorkComment` must resolve it back to a live
 * top-level comment on the same work without ever echoing the raw id.
 */
import { createHash } from "node:crypto";

import { cacheTag } from "@powlshaw/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "../packages/db/src/client";
import type { SessionActor } from "../apps/web/src/server/auth/session";
import {
  loadPendingTags,
  mergePendingTags,
  PENDING_TAGS_HARD_LIMIT,
} from "../apps/web/src/server/cache/pending-tags.ts";
import { createWorkComment, deleteWorkComment } from "../apps/web/src/server/works/comments";
import { upsertWorkMark } from "../apps/web/src/server/works/marks";
import {
  countRows,
  createP2Database,
  isoAt,
  P2_NOW,
  seedComment,
  seedUser,
  seedWork,
} from "./helpers/p2-db";
import {
  createRenewalPreviewFixture,
  DUAL_PEN_NAMES,
  DUAL_PEN_USERNAME,
  PLAIN_MEMBER_USERNAME,
  SAME_NAME_PENS,
} from "./helpers/renewal-preview";

const NOW = new Date(P2_NOW);

function publicRef(commentId: string): string {
  return `c-${createHash("sha256").update(`comment:${commentId}`).digest("hex").slice(0, 16)}`;
}

function actorFor(userId: string, username: string): SessionActor {
  return { id: userId, username, role: "member", status: "active" };
}

function markBody(targetSlug: string, overrides: Record<string, unknown> = {}) {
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

/** Fills the durable queue to its hard ceiling so the next registration fails. */
async function fillPendingTagQueue(client: DatabaseHandle["client"], prefix: string) {
  const bulk = Array.from({ length: PENDING_TAGS_HARD_LIMIT }, (_, index) =>
    cacheTag.work(`${prefix}-${index}`),
  );
  await mergePendingTags(client, bulk);
  return bulk;
}

function commentBody(workSlug: string, parentCommentRef: string | null, contentMarkdown: string) {
  return {
    workSlug,
    parentCommentRef,
    authorSlug: null,
    asAnonymousWorkAuthor: false,
    contentMarkdown,
  };
}

let db: DatabaseHandle;

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(async () => {
  await db.client.close();
});

describe("public commentRef replies", () => {
  it("resolves the opaque c- ref to a live top-level parent on the same work", async () => {
    const userId = await seedUser(db.client, { username: "public-ref-replier" });
    const workId = await seedWork(db.client, {
      slug: "public-ref-reply",
      visibility: "published",
    });
    const parentId = await seedComment(db.client, {
      workId,
      userId,
      displayName: "顶层",
    });

    const result = await createWorkComment(db.client, {
      actor: actorFor(userId, "public-ref-replier"),
      rawInput: commentBody("public-ref-reply", publicRef(parentId), "公开引用回复"),
      now: NOW,
    });
    if (!result.ok) throw new Error(`unexpected failure: ${result.code}`);

    const stored = await db.client.execute({
      sql: "SELECT parent_comment_id FROM comments WHERE content_html = ? LIMIT 1",
      args: ["公开引用回复"],
    });
    expect(stored.rows[0]?.["parent_comment_id"]).toBe(parentId);
    expect(JSON.stringify(result)).not.toContain(parentId);
  });

  it("allows public refs for nested replies and rejects deleted, foreign or unknown comments", async () => {
    const userId = await seedUser(db.client, { username: "public-ref-reject" });
    const workId = await seedWork(db.client, {
      slug: "public-ref-reject",
      visibility: "published",
    });
    const otherWorkId = await seedWork(db.client, {
      slug: "public-ref-reject-other",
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
    const foreignId = await seedComment(db.client, {
      workId: otherWorkId,
      userId,
      displayName: "别处",
    });

    const nested = await createWorkComment(db.client, {
      actor: actorFor(userId, "public-ref-reject"),
      rawInput: commentBody("public-ref-reject", publicRef(replyId), "嵌套公开引用回复"),
      now: NOW,
    });
    expect(nested.ok).toBe(true);

    for (const ref of [
      publicRef(deletedId),
      publicRef(foreignId),
      "c-0000000000000000",
      "c-not-a-ref",
    ]) {
      const result = await createWorkComment(db.client, {
        actor: actorFor(userId, "public-ref-reject"),
        rawInput: commentBody("public-ref-reject", ref, `不应写入-${ref}`),
        now: NOW,
      });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.status).toBe(400);
      expect(result.code).toBe("invalid_parent");
    }
    expect(await countRows(db.client, "comments", "work_id = ?", [workId])).toBe(4);
  });
});

describe("public commentRef deletes", () => {
  it("deletes the row behind the c- ref, keeps retries idempotent and stays in its work", async () => {
    const userId = await seedUser(db.client, { username: "public-ref-deleter" });
    const workId = await seedWork(db.client, {
      slug: "public-ref-delete",
      visibility: "published",
    });
    const otherWorkId = await seedWork(db.client, {
      slug: "public-ref-delete-other",
      visibility: "published",
    });
    const actor = actorFor(userId, "public-ref-deleter");
    const leafId = await seedComment(db.client, { workId, userId, displayName: "叶子" });
    const foreignId = await seedComment(db.client, {
      workId: otherWorkId,
      userId,
      displayName: "别处",
    });

    const foreign = await deleteWorkComment(db.client, {
      actor,
      workSlug: "public-ref-delete",
      commentId: publicRef(foreignId),
      now: NOW,
    });
    expect(foreign.ok).toBe(false);
    if (foreign.ok) return;
    expect(foreign.status).toBe(404);
    expect(await countRows(db.client, "comments", "id = ?", [foreignId])).toBe(1);

    const removed = await deleteWorkComment(db.client, {
      actor,
      workSlug: "public-ref-delete",
      commentId: publicRef(leafId),
      now: NOW,
    });
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.mode).toBe("hard");
    expect(await countRows(db.client, "comments", "id = ?", [leafId])).toBe(0);

    // The same ref must not resurrect or mis-target anything after the delete.
    const again = await deleteWorkComment(db.client, {
      actor,
      workSlug: "public-ref-delete",
      commentId: publicRef(leafId),
      now: NOW,
    });
    expect(again.ok).toBe(false);
  });
});

describe("renewal preview fixture identities", () => {
  it("creates a fresh run marker with the pen-name states the journey needs", async () => {
    const fixture = await createRenewalPreviewFixture();
    const client = fixture.handle.client;
    try {
      expect(fixture.marker).toMatch(/^[0-9a-f]{8}$/u);
      expect(fixture.workSlugs.probe).toBe(`renewal-probe-${fixture.marker}`);
      expect(fixture.routes.fixtureProbe).toBe(`/works/renewal-probe-${fixture.marker}`);

      const probe = await client.execute({
        sql: "SELECT title, visibility, folio_listed FROM works WHERE slug = ?",
        args: [fixture.workSlugs.probe],
      });
      expect(probe.rows[0]?.["title"]).toBe(`夹具探针 ${fixture.marker}`);
      expect(probe.rows[0]?.["visibility"]).toBe("published");
      expect(Number(probe.rows[0]?.["folio_listed"] ?? 1)).toBe(0);

      const plain = await client.execute({
        sql: `SELECT (SELECT COUNT(*) FROM authors a WHERE a.claimed_by_user_id = u.id) AS pens
                FROM users u WHERE u.username = ?`,
        args: [fixture.identities.plainMember.username],
      });
      expect(plain.rows).toHaveLength(1);
      expect(Number(plain.rows[0]?.["pens"] ?? 1)).toBe(0);

      const dual = await client.execute({
        sql: `SELECT a.slug AS slug,
                     (SELECT COUNT(*) FROM work_authors wa WHERE wa.author_id = a.id) AS credits
                FROM authors a
                JOIN users u ON u.id = a.claimed_by_user_id
               WHERE u.username = ?
               ORDER BY a.created_at ASC, a.id ASC`,
        args: [fixture.identities.dualPen.username],
      });
      expect(dual.rows.map((row) => row["slug"])).toEqual(
        fixture.identities.dualPen.penNames.map((pen) => pen.slug),
      );
      for (const row of dual.rows) {
        expect(Number(row["credits"] ?? 0)).toBeGreaterThan(0);
      }

      const [sameNameA, sameNameB] = fixture.identities.sameName;
      expect(sameNameA).toBeDefined();
      expect(sameNameB).toBeDefined();
      const same = await client.execute({
        sql: `SELECT a.slug AS slug, a.display_name AS display_name, a.claimed_by_user_id AS owner
                FROM authors a WHERE a.slug IN (?, ?)`,
        args: [sameNameA?.penSlug ?? "", sameNameB?.penSlug ?? ""],
      });
      expect(same.rows).toHaveLength(2);
      expect(new Set(same.rows.map((row) => row["display_name"])).size).toBe(1);
      expect(new Set(same.rows.map((row) => row["owner"])).size).toBe(2);
    } finally {
      await fixture.cleanup();
    }
  }, 30_000);

  it("keeps the member identities aligned with their executable fixture", async () => {
    const fixture = await createRenewalPreviewFixture();
    try {
      const expected = [
        PLAIN_MEMBER_USERNAME,
        DUAL_PEN_USERNAME,
        ...SAME_NAME_PENS.map((p) => p.username),
      ];
      const rows = await fixture.handle.client.execute({
        sql: "SELECT username,public_profile_slug FROM users WHERE username IN (SELECT value FROM json_each(?))",
        args: [JSON.stringify(expected)],
      });
      expect(rows.rows.map((r) => r["username"]).sort()).toEqual(expected.sort());
      expect(new Set(rows.rows.map((r) => r["public_profile_slug"])).size).toBe(expected.length);
      for (const pen of [...DUAL_PEN_NAMES, ...SAME_NAME_PENS]) {
        const slug = "penSlug" in pen ? pen.penSlug : pen.slug;
        const credits = await fixture.handle.client.execute({
          sql: "SELECT a.display_name FROM authors a JOIN work_authors wa ON wa.author_id=a.id JOIN works w ON wa.work_id=w.id WHERE a.slug=? AND w.slug=?",
          args: [slug, pen.workSlug],
        });
        expect(credits.rows[0]?.["display_name"]).toBe(pen.displayName);
      }
    } finally {
      await fixture.cleanup();
    }
  }, 30000);
});

describe("pending-tag queue failures", () => {
  it("rejects a comment with 503 pending_tags_capacity and writes no row", async () => {
    const userId = await seedUser(db.client, { username: "capacity-commenter" });
    await seedWork(db.client, { slug: "capacity-comment", visibility: "published" });
    const bulk = await fillPendingTagQueue(db.client, "capacity-comment-bulk");
    const before = await countRows(db.client, "comments", "user_id = ?", [userId]);

    const result = await createWorkComment(db.client, {
      actor: actorFor(userId, "capacity-commenter"),
      rawInput: commentBody("capacity-comment", null, "容量上限测试"),
      now: NOW,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected the queue ceiling to reject the comment");
    expect(result.status).toBe(503);
    expect(result.code).toBe("pending_tags_capacity");
    expect(await countRows(db.client, "comments", "user_id = ?", [userId])).toBe(before);
    // The transaction rolled back together with the queue registration.
    const pending = await loadPendingTags(db.client);
    expect(pending).toHaveLength(PENDING_TAGS_HARD_LIMIT);
    expect(pending).toEqual(bulk);
    expect(pending).not.toContain(cacheTag.work("capacity-comment"));
    expect(pending).not.toContain(cacheTag.salon("folios"));
  });

  it("rejects a work mark with 503 pending_tags_capacity and writes no row", async () => {
    const userId = await seedUser(db.client, { username: "capacity-marker" });
    await seedWork(db.client, { slug: "capacity-mark", visibility: "published" });
    const bulk = await fillPendingTagQueue(db.client, "capacity-mark-bulk");
    const before = await countRows(db.client, "work_marks", "user_id = ?", [userId]);

    const result = await upsertWorkMark(db.client, {
      actor: actorFor(userId, "capacity-marker"),
      rawInput: markBody("capacity-mark", { liked: true, readStatus: "reading" }),
      now: NOW,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected the queue ceiling to reject the mark");
    expect(result.status).toBe(503);
    expect(result.code).toBe("pending_tags_capacity");
    expect(await countRows(db.client, "work_marks", "user_id = ?", [userId])).toBe(before);
    const pending = await loadPendingTags(db.client);
    expect(pending).toEqual(bulk);
  });

  it("turns a queue write failure into 503 pending_tags_unavailable and rolls back", async () => {
    const userId = await seedUser(db.client, { username: "queue-failure-commenter" });
    await seedWork(db.client, { slug: "queue-failure-comment", visibility: "published" });
    await db.client.execute(
      `CREATE TRIGGER fixture_pending_tags_abort
       BEFORE INSERT ON site_settings
       WHEN NEW.key = 'cache.pending_tags'
       BEGIN SELECT RAISE(ABORT, 'fixture pending tag write failure'); END`,
    );

    const result = await createWorkComment(db.client, {
      actor: actorFor(userId, "queue-failure-commenter"),
      rawInput: commentBody("queue-failure-comment", null, "队列写入失败测试"),
      now: NOW,
    }).finally(async () => {
      await db.client.execute("DROP TRIGGER fixture_pending_tags_abort");
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected the aborted queue write to reject the comment");
    // Non-capacity queue failures are retryable too, and the INSERT went with them.
    expect(result.status).toBe(503);
    expect(result.code).toBe("pending_tags_unavailable");
    expect(await countRows(db.client, "comments", "user_id = ?", [userId])).toBe(0);
  });
});
