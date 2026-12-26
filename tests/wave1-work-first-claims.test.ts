import type { DatabaseHandle } from "../packages/db/src/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadAuthorProfile } from "../apps/web/src/server/auth/author-profile";
import {
  rollbackClaimedWork,
  approvePenNameClaim,
  formatClaimProofNote,
  listClaimableWorks,
  listOwnClaims,
  listOwnPenNames,
  parseClaimMode,
  parseClaimProofMeta,
  submitPenNameClaim,
} from "../apps/web/src/server/auth/claims";
import { listPenNames } from "../apps/web/src/server/works/pen-names";
import {
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedEvent,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

let db: DatabaseHandle;

beforeEach(async () => {
  db = await createP2Database();
});
afterEach(() => db.client.close());

async function credited(
  slug: string,
  title: string,
  authorId: string,
  visibility: "draft" | "published" | "members_only" = "published",
): Promise<string> {
  const workId = await seedWork(db.client, { slug, title, visibility });
  await seedWorkAuthor(db.client, { workId, authorId });
  return workId;
}

describe("work-first claims · proof metadata", () => {
  it("round-trips the preferred pen name without touching the note", () => {
    expect(parseClaimProofMeta(formatClaimProofNote("星野", "两篇旧稿都是我的"))).toEqual({
      penName: "星野",
      note: "两篇旧稿都是我的",
    });
    expect(parseClaimProofMeta("plain proof")).toEqual({ penName: null, note: "plain proof" });
    const forged = "[PEN_NAME:伪装]\n旧稿证明";
    expect(parseClaimProofMeta(forged)).toEqual({ penName: null, note: forged });
    expect(parseClaimProofMeta(formatClaimProofNote(null, forged))).toEqual({
      penName: null,
      note: forged,
    });
    expect(parseClaimMode(formatClaimProofNote(null, "旧稿证明", "legacy"))).toBe("legacy");
  });
});

describe("work-first claims · discovery", () => {
  it("finds unclaimed published and members-only works without requiring a slug", async () => {
    const claimant = await seedUser(db.client, { username: "claimant" });
    const unclaimedA = await seedAuthor(db.client, {
      slug: "old-a",
      displayName: "旧笔名甲",
      claimedByUserId: null,
    });
    const unclaimedB = await seedAuthor(db.client, {
      slug: "old-b",
      displayName: "旧笔名乙",
      claimedByUserId: null,
    });
    const owned = await seedAuthor(db.client, {
      slug: "owned",
      displayName: "已认领",
      claimedByUserId: claimant,
    });
    const closed = await seedAuthor(db.client, {
      slug: "closed",
      displayName: "关闭认领",
      isClaimable: 0,
    });
    const hidden = await seedAuthor(db.client, { slug: "hidden", displayName: "未揭面" });
    const eventId = await seedEvent(db.client, { slug: "ed-10", title: "第十届夏赛" });
    const trackId = await seedTrack(db.client, { eventId });

    const tide = await credited("tide", "潮汐", unclaimedA);
    const lighthouse = await credited("lighthouse", "灯塔", unclaimedB, "members_only");
    await credited("owned-work", "有主之书", owned);
    await credited("draft-work", "草稿", unclaimedA, "draft");
    await credited("closed-work", "关闭之书", closed);
    const hiddenWork = await seedWork(db.client, { slug: "hidden-work", title: "未揭面之书" });
    await seedWorkAuthor(db.client, { workId: hiddenWork, authorId: hidden, isRevealed: 0 });
    await seedSubmission(db.client, { eventId, trackId, workId: tide });
    await seedSubmission(db.client, { eventId, trackId, workId: lighthouse });

    const all = await listClaimableWorks(db.client, "");
    expect(all).toEqual([]);

    const byTitle = await listClaimableWorks(db.client, "灯塔");
    expect(byTitle).toHaveLength(1);
    expect(byTitle[0]).toMatchObject({
      workTitle: "灯塔",
      eventTitle: "第十届夏赛",
      sourceAuthorSlug: "old-b",
    });

    expect(
      (await listClaimableWorks(db.client, "旧笔名甲")).map(({ workSlug }) => workSlug),
    ).toEqual(["tide"]);
    expect(
      (await listClaimableWorks(db.client, "第十届")).map(({ workSlug }) => workSlug).sort(),
    ).toEqual(["lighthouse", "tide"]);
    expect(await listClaimableWorks(db.client, "第10届")).toEqual(
      await listClaimableWorks(db.client, "第十届"),
    );
    expect(await listClaimableWorks(db.client, "关闭之书")).toEqual([]);
    expect(await listClaimableWorks(db.client, "未揭面之书")).toMatchObject([
      { workSlug: "hidden-work" },
    ]);
  });
});

describe("work-first claims · submission and approval", () => {
  it("resolves unclaimed works across different historical authors and creates the chosen pen name", async () => {
    const claimant = await seedUser(db.client, { username: "claimant" });
    const reviewer = await seedUser(db.client, { username: "reviewer", role: "admin" });
    const oldA = await seedAuthor(db.client, { slug: "old-a", displayName: "旧笔名甲" });
    const oldB = await seedAuthor(db.client, { slug: "old-b", displayName: "旧笔名乙" });
    const alpha = await credited("alpha", "甲篇", oldA);
    const beta = await credited("beta", "乙篇", oldB);

    const submitted = await submitPenNameClaim(db.client, {
      userId: claimant,
      rawInput: {
        targetWorkSlugs: ["alpha", "beta"],
        preferredPenName: "星野",
        proofNote: "两篇旧稿都是我的",
      },
      now: new Date(P2_NOW),
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    expect(submitted.preferredPenName).toBe("星野");

    const stored = await db.client.execute({
      sql: "SELECT author_id, target_work_ids_json, requested_link_visibility, proof_note FROM pen_name_claims WHERE id = ?",
      args: [submitted.claimId],
    });
    expect(JSON.parse(String(stored.rows[0]?.["target_work_ids_json"]))).toEqual([alpha, beta]);
    expect(stored.rows[0]?.["author_id"]).toBe(oldA);
    expect(stored.rows[0]?.["requested_link_visibility"]).toBe("public_grouped");
    expect(parseClaimProofMeta(String(stored.rows[0]?.["proof_note"]))).toEqual({
      penName: "星野",
      note: "两篇旧稿都是我的",
    });

    const approved = await approvePenNameClaim(db.client, {
      claimId: submitted.claimId,
      reviewerId: reviewer,
      now: new Date(P2_NOW),
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;

    const newAuthor = await db.client.execute({
      sql: "SELECT id, display_name, claimed_by_user_id, link_visibility FROM authors WHERE slug = ?",
      args: [approved.authorSlug],
    });
    expect(newAuthor.rows[0]).toMatchObject({
      display_name: "星野",
      claimed_by_user_id: claimant,
      link_visibility: "public_grouped",
    });
    const targetAuthorId = String(newAuthor.rows[0]?.["id"]);

    const credits = await db.client.execute({
      sql: `SELECT wa.author_id FROM work_authors wa
              JOIN works w ON w.id = wa.work_id
             WHERE w.slug IN ('alpha', 'beta')`,
      args: [],
    });
    expect(credits.rows.map((row) => row["author_id"])).toEqual([targetAuthorId, targetAuthorId]);

    const oldRows = await db.client.execute({
      sql: "SELECT slug, claimed_by_user_id, is_claimable FROM authors WHERE slug IN ('old-a', 'old-b')",
      args: [],
    });
    for (const row of oldRows.rows) {
      expect(row["claimed_by_user_id"]).toBeNull();
      expect(Number(row["is_claimable"])).toBe(0);
    }

    const reindex = await db.client.execute({
      sql: "SELECT needs_search_reindex FROM works WHERE id IN (?, ?) ORDER BY id",
      args: [alpha, beta],
    });
    expect(reindex.rows.map((row) => row["needs_search_reindex"])).toEqual([1, 1]);
    expect(approved.cacheTags).toEqual(
      expect.arrayContaining([`author:${approved.authorSlug}`, "work:alpha", "work:beta", "home"]),
    );
  });

  it.each([true, false])(
    "rolls back the exact second historical credit or refuses ambiguous old evidence (mapped=%s)",
    async (mapped) => {
      const actorId = await seedUser(db.client, { username: "writer" });
      const reviewerId = await seedUser(db.client, { username: "staff", role: "admin" });
      const a = await seedAuthor(db.client, { slug: "old-a", displayName: "甲" });
      const b = await seedAuthor(db.client, { slug: "old-b", displayName: "乙" });
      await credited("first", "一", a);
      const workId = await credited("second", "二", b);
      const now = new Date(P2_NOW);
      const claim = await submitPenNameClaim(db.client, {
        userId: actorId,
        now,
        rawInput: {
          targetWorkSlugs: ["first", "second"],
          preferredPenName: "新名",
          proofNote: "两篇旧稿都是我的",
        },
      });
      if (!claim.ok) throw Error(claim.code);
      const { claimId } = claim;
      expect(await approvePenNameClaim(db.client, { claimId, reviewerId, now })).toMatchObject({
        ok: true,
      });
      expect((await listOwnClaims(db.client, actorId))[0]?.proofNote).toBe("两篇旧稿都是我的");
      const other = await seedAuthor(db.client, {
        slug: "another",
        displayName: "另",
        claimedByUserId: actorId,
      });
      await seedWorkAuthor(db.client, { workId, authorId: other, sortOrder: 2 });
      if (!mapped)
        await db.client.execute({
          sql: "UPDATE pen_name_claims SET proof_note=? WHERE id=?",
          args: [formatClaimProofNote("新名", "旧记录"), claimId],
        });
      const rollback = () => rollbackClaimedWork(db.client, { claimId, workId, actorId, now });
      expect(await rollback()).toMatchObject(
        mapped
          ? { ok: true, restoredAuthorSlug: "old-b" }
          : { ok: false, code: "ambiguous_credit" },
      );
      if (mapped) expect(await rollback()).toMatchObject({ ok: false, code: "already_reverted" });
      const ids = (
        await db.client.execute({
          sql: "SELECT author_id FROM work_authors WHERE work_id=?",
          args: [workId],
        })
      ).rows.map((r) => r["author_id"]);
      expect(ids).toContain(other);
      expect(ids.includes(b)).toBe(mapped);
      expect(ids).not.toContain(a);
    },
  );

  it("reuses an existing pen name owned by the same account", async () => {
    const claimant = await seedUser(db.client, { username: "claimant" });
    const reviewer = await seedUser(db.client, { username: "reviewer", role: "admin" });
    const existing = await seedAuthor(db.client, {
      slug: "existing-pen",
      displayName: "旧笔名",
      claimedByUserId: claimant,
      createdAt: isoAt(-1000),
    });
    const oldA = await seedAuthor(db.client, { slug: "old-a", displayName: "历史作者" });
    await credited("alpha", "甲篇", oldA);

    const submitted = await submitPenNameClaim(db.client, {
      userId: claimant,
      rawInput: { targetWorkSlugs: ["alpha"], preferredPenName: "旧笔名" },
      now: new Date(P2_NOW),
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;

    const approved = await approvePenNameClaim(db.client, {
      claimId: submitted.claimId,
      reviewerId: reviewer,
      now: new Date(P2_NOW),
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.authorSlug).toBe("existing-pen");

    const count = await db.client.execute({
      sql: "SELECT COUNT(*) AS n FROM authors WHERE claimed_by_user_id = ? AND display_name = '旧笔名'",
      args: [claimant],
    });
    expect(Number(count.rows[0]?.["n"])).toBe(1);
    const credit = await db.client.execute({
      sql: `SELECT wa.author_id FROM work_authors wa JOIN works w ON w.id = wa.work_id
             WHERE w.slug = 'alpha'`,
      args: [],
    });
    expect(credit.rows[0]?.["author_id"]).toBe(existing);
  });

  it("creates a fresh claimant-owned pen without absorbing the historical author", async () => {
    const claimant = await seedUser(db.client, { username: "fresh-claimant" });
    await db.client.execute({
      sql: "UPDATE users SET profile_nickname = ? WHERE id = ?",
      args: ["新认领笔名", claimant],
    });
    const reviewer = await seedUser(db.client, { username: "reviewer", role: "admin" });
    const oldA = await seedAuthor(db.client, { slug: "old-a", displayName: "历史作者" });
    await credited("alpha", "甲篇", oldA);
    await credited("beta", "乙篇", oldA);

    const submitted = await submitPenNameClaim(db.client, {
      userId: claimant,
      rawInput: { targetWorkSlugs: ["alpha"] },
      now: new Date(P2_NOW),
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    const approved = await approvePenNameClaim(db.client, {
      claimId: submitted.claimId,
      reviewerId: reviewer,
      now: new Date(P2_NOW),
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.authorSlug).not.toBe("fresh-claimant");

    const pen = await db.client.execute({
      sql: "SELECT id, display_name, claimed_by_user_id FROM authors WHERE slug = ?",
      args: [approved.authorSlug],
    });
    expect(pen.rows[0]).toMatchObject({
      display_name: "新认领笔名",
      claimed_by_user_id: claimant,
    });
    const newPenId = String(pen.rows[0]?.["id"]);

    const selected = await db.client.execute({
      sql: `SELECT wa.author_id FROM work_authors wa JOIN works w ON w.id = wa.work_id
             WHERE w.slug = 'alpha'`,
      args: [],
    });
    expect(selected.rows[0]?.["author_id"]).toBe(newPenId);
    const unselected = await db.client.execute({
      sql: `SELECT wa.author_id FROM work_authors wa JOIN works w ON w.id = wa.work_id
             WHERE w.slug = 'beta'`,
      args: [],
    });
    expect(unselected.rows[0]?.["author_id"]).toBe(oldA);

    const sourceAuthor = await db.client.execute({
      sql: "SELECT claimed_by_user_id FROM authors WHERE id = ?",
      args: [oldA],
    });
    expect(sourceAuthor.rows[0]?.["claimed_by_user_id"]).toBeNull();
  });

  it("transfers only the selected credit on a coauthored work", async () => {
    const claimant = await seedUser(db.client, { username: "coauthor-claimant" });
    const reviewer = await seedUser(db.client, { username: "reviewer", role: "admin" });
    const oldA = await seedAuthor(db.client, { slug: "old-a", displayName: "旧甲" });
    const oldB = await seedAuthor(db.client, { slug: "old-b", displayName: "旧乙" });
    const shared = await seedWork(db.client, { slug: "shared", title: "合作篇" });
    await seedWorkAuthor(db.client, { workId: shared, authorId: oldA, sortOrder: 0 });
    await seedWorkAuthor(db.client, { workId: shared, authorId: oldB, sortOrder: 1 });

    const submitted = await submitPenNameClaim(db.client, {
      userId: claimant,
      rawInput: { targetWorkSlugs: ["shared"] },
      now: new Date(P2_NOW),
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    const approved = await approvePenNameClaim(db.client, {
      claimId: submitted.claimId,
      reviewerId: reviewer,
      now: new Date(P2_NOW),
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;

    const pen = await db.client.execute({
      sql: "SELECT id FROM authors WHERE slug = ?",
      args: [approved.authorSlug],
    });
    const newPenId = String(pen.rows[0]?.["id"]);
    const credits = await db.client.execute({
      sql: `SELECT author_id FROM work_authors WHERE work_id = ? ORDER BY sort_order ASC, id ASC`,
      args: [shared],
    });
    expect(credits.rows.map((row) => row["author_id"])).toEqual([newPenId, oldB]);
  });

  it("aborts atomically when another target was claimed after submission", async () => {
    const claimant = await seedUser(db.client, { username: "late-claimant" });
    const other = await seedUser(db.client, { username: "other" });
    const reviewer = await seedUser(db.client, { username: "reviewer", role: "admin" });
    const oldA = await seedAuthor(db.client, { slug: "old-a", displayName: "旧甲" });
    const oldB = await seedAuthor(db.client, { slug: "old-b", displayName: "旧乙" });
    await credited("alpha", "甲篇", oldA);
    await credited("beta", "乙篇", oldB);

    const submitted = await submitPenNameClaim(db.client, {
      userId: claimant,
      rawInput: { targetWorkSlugs: ["alpha", "beta"], preferredPenName: "星野" },
      now: new Date(P2_NOW),
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    await db.client.execute({
      sql: "UPDATE authors SET claimed_by_user_id = ? WHERE id = ?",
      args: [other, oldB],
    });

    await expect(
      approvePenNameClaim(db.client, {
        claimId: submitted.claimId,
        reviewerId: reviewer,
        now: new Date(P2_NOW),
      }),
    ).resolves.toMatchObject({ ok: false, code: "author_already_claimed", status: 409 });

    const status = await db.client.execute({
      sql: "SELECT status FROM pen_name_claims WHERE id = ?",
      args: [submitted.claimId],
    });
    expect(status.rows[0]?.["status"]).toBe("pending");
    const alpha = await db.client.execute({
      sql: `SELECT wa.author_id FROM work_authors wa JOIN works w ON w.id = wa.work_id
             WHERE w.slug = 'alpha'`,
      args: [],
    });
    expect(alpha.rows[0]?.["author_id"]).toBe(oldA);
    const created = await db.client.execute({
      sql: "SELECT COUNT(*) AS n FROM authors WHERE display_name = '星野'",
      args: [],
    });
    expect(Number(created.rows[0]?.["n"])).toBe(0);
  });

  it("aborts atomically when a target credit disappears", async () => {
    const claimant = await seedUser(db.client, { username: "vanishing-claimant" });
    const reviewer = await seedUser(db.client, { username: "reviewer", role: "admin" });
    const oldA = await seedAuthor(db.client, { slug: "old-a", displayName: "旧甲" });
    const oldB = await seedAuthor(db.client, { slug: "old-b", displayName: "旧乙" });
    const alpha = await credited("alpha", "甲篇", oldA);
    await credited("beta", "乙篇", oldB);

    const submitted = await submitPenNameClaim(db.client, {
      userId: claimant,
      rawInput: { targetWorkSlugs: ["alpha", "beta"], preferredPenName: "星野" },
      now: new Date(P2_NOW),
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    await db.client.execute({
      sql: "DELETE FROM work_authors WHERE work_id = ?",
      args: [alpha],
    });

    await expect(
      approvePenNameClaim(db.client, {
        claimId: submitted.claimId,
        reviewerId: reviewer,
        now: new Date(P2_NOW),
      }),
    ).resolves.toMatchObject({ ok: false, code: "invalid_target", status: 400 });

    const beta = await db.client.execute({
      sql: `SELECT wa.author_id FROM work_authors wa JOIN works w ON w.id = wa.work_id
             WHERE w.slug = 'beta'`,
      args: [],
    });
    expect(beta.rows[0]?.["author_id"]).toBe(oldB);
  });

  it("keeps legacy authorSlug claims on the historical pen with supporting works", async () => {
    const claimant = await seedUser(db.client, { username: "legacy-claimant" });
    const reviewer = await seedUser(db.client, { username: "reviewer", role: "admin" });
    await seedAuthor(db.client, {
      slug: "existing-pen",
      displayName: "已有笔名",
      claimedByUserId: claimant,
      createdAt: isoAt(-1000),
    });
    const oldA = await seedAuthor(db.client, { slug: "old-a", displayName: "历史作者" });
    await credited("alpha", "甲篇", oldA);
    await credited("beta", "乙篇", oldA);

    const submitted = await submitPenNameClaim(db.client, {
      userId: claimant,
      rawInput: {
        authorSlug: "old-a",
        targetWorkSlugs: ["alpha"],
        requestedLinkVisibility: "strictly_isolated",
      },
      now: new Date(P2_NOW),
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    const approved = await approvePenNameClaim(db.client, {
      claimId: submitted.claimId,
      reviewerId: reviewer,
      now: new Date(P2_NOW),
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.authorSlug).toBe("old-a");

    const author = await db.client.execute({
      sql: "SELECT claimed_by_user_id, link_visibility FROM authors WHERE id = ?",
      args: [oldA],
    });
    expect(author.rows[0]).toMatchObject({
      claimed_by_user_id: claimant,
      link_visibility: "strictly_isolated",
    });
    const credits = await db.client.execute({
      sql: `SELECT w.slug, wa.author_id FROM work_authors wa JOIN works w ON w.id = wa.work_id
             WHERE w.slug IN ('alpha', 'beta') ORDER BY w.slug ASC`,
      args: [],
    });
    expect(credits.rows.map((row) => row["author_id"])).toEqual([oldA, oldA]);
  });

  it.each(["draft", "pending_review", "submitted_sealed"] as const)(
    "rejects %s work targets with or without an explicit pen",
    async (visibility) => {
      const claimant = await seedUser(db.client, { username: "claimant" });
      const authorId = await seedAuthor(db.client, { slug: "historical" });
      const workId = await seedWork(db.client, { slug: "restricted", visibility });
      await seedWorkAuthor(db.client, { workId, authorId, isRevealed: 0 });
      for (const rawInput of [
        { targetWorkSlugs: ["restricted"] },
        { authorSlug: "historical", targetWorkSlugs: ["restricted"] },
      ]) {
        await expect(
          submitPenNameClaim(db.client, { userId: claimant, rawInput, now: new Date(P2_NOW) }),
        ).resolves.toMatchObject({ ok: false, code: "invalid_target" });
      }
    },
  );

  it("rejects targets that are not unclaimed visible works", async () => {
    const claimant = await seedUser(db.client, { username: "claimant" });
    const owned = await seedAuthor(db.client, {
      slug: "owned",
      displayName: "已认领",
      claimedByUserId: claimant,
    });
    await credited("owned-work", "有主之书", owned);

    await expect(
      submitPenNameClaim(db.client, {
        userId: claimant,
        rawInput: { targetWorkSlugs: ["owned-work"] },
        now: new Date(P2_NOW),
      }),
    ).resolves.toMatchObject({ ok: false, code: "invalid_target", status: 400 });
  });

  it("never attaches emptied 佚名 source authors on work-first claims and exposes clean claim history", async () => {
    const claimant = await seedUser(db.client, { username: "fixture-claimant" });
    const reviewer = await seedUser(db.client, { username: "admin-reviewer", role: "admin" });
    const existingPen = await seedAuthor(db.client, {
      slug: "fixture-pen-a",
      displayName: "合成笔名甲",
      claimedByUserId: claimant,
      isClaimable: 0,
      createdAt: isoAt(-2000),
    });
    const anon1 = await seedAuthor(db.client, { slug: "legacy-a-001", displayName: "佚名" });
    const anon2 = await seedAuthor(db.client, { slug: "legacy-a-002", displayName: "佚名" });
    const anon3 = await seedAuthor(db.client, { slug: "legacy-a-003", displayName: "佚名" });
    await credited("work-1", "石油", anon1);
    await credited("work-2", "电车梦的幻想", anon2);
    await credited("work-3", "摆动", anon3);

    const c1 = await submitPenNameClaim(db.client, {
      userId: claimant,
      rawInput: { targetWorkSlugs: ["work-1"], preferredPenName: "合成笔名甲", proofNote: "" },
      now: new Date(P2_NOW),
    });
    const c2 = await submitPenNameClaim(db.client, {
      userId: claimant,
      rawInput: { targetWorkSlugs: ["work-2"], preferredPenName: "合成笔名甲", proofNote: "" },
      now: new Date(P2_NOW),
    });
    const c3 = await submitPenNameClaim(db.client, {
      userId: claimant,
      rawInput: {
        targetWorkSlugs: ["work-3"],
        preferredPenName: "合成笔名甲",
        proofNote: "我爱摆动",
      },
      now: new Date(P2_NOW),
    });
    expect(c1.ok && c2.ok && c3.ok).toBe(true);
    if (!c1.ok || !c2.ok || !c3.ok) return;

    for (const claimId of [c1.claimId, c2.claimId, c3.claimId]) {
      const approved = await approvePenNameClaim(db.client, {
        claimId,
        reviewerId: reviewer,
        now: new Date(P2_NOW),
      });
      expect(approved.ok).toBe(true);
    }

    const ownPens = await listOwnPenNames(db.client, claimant);
    expect(ownPens).toEqual([{ slug: "fixture-pen-a", displayName: "合成笔名甲" }]);
    const managed = await listPenNames(db.client, claimant);
    expect(managed?.pens.map((p) => p.name)).toEqual(["合成笔名甲"]);
    expect(managed?.pens[0]?.works.map((w) => w.slug).sort()).toEqual([
      "work-1",
      "work-2",
      "work-3",
    ]);

    const anonRows = await db.client.execute({
      sql: "SELECT slug, claimed_by_user_id, is_claimable FROM authors WHERE slug IN ('legacy-a-001', 'legacy-a-002', 'legacy-a-003')",
      args: [],
    });
    expect(anonRows.rows).toHaveLength(3);
    for (const row of anonRows.rows) {
      expect(row["claimed_by_user_id"]).toBeNull();
      expect(Number(row["is_claimable"])).toBe(0);
    }

    const credits = await db.client.execute({
      sql: "SELECT author_id FROM work_authors ORDER BY id",
      args: [],
    });
    expect(credits.rows.every((r) => r["author_id"] === existingPen)).toBe(true);

    const history = await listOwnClaims(db.client, claimant);
    expect(history).toHaveLength(3);
    for (const item of history) {
      expect(item.preferredPenName).toBe("合成笔名甲");
      expect(item.proofNote).not.toContain("PS_CLAIM_V1");
    }
    expect(history.map((item) => item.proofNote).sort()).toEqual(["", "", "我爱摆动"]);
  });
});

describe("author profile · full reveal guard", () => {
  it("lists published works while omitting unclaimed coauthor names", async () => {
    const owner = await seedUser(db.client, { username: "profile-owner" });
    const author = await seedAuthor(db.client, {
      slug: "profile-author",
      displayName: "具名作者",
      claimedByUserId: owner,
    });
    const coauthor = await seedAuthor(db.client, { slug: "profile-coauthor" });

    const visible = await seedWork(db.client, { slug: "visible-work" });
    await seedWorkAuthor(db.client, { workId: visible, authorId: author });

    const mixed = await seedWork(db.client, { slug: "mixed-work" });
    await seedWorkAuthor(db.client, { workId: mixed, authorId: author, sortOrder: 0 });
    await seedWorkAuthor(db.client, {
      workId: mixed,
      authorId: coauthor,
      sortOrder: 1,
      isRevealed: 0,
      stageAliasCode: "MIX1",
    });

    const anonymous = await seedWork(db.client, { slug: "anonymous-work" });
    await seedWorkAuthor(db.client, {
      workId: anonymous,
      authorId: author,
      stageAliasCode: "ANON",
      isRevealed: 0,
    });
    await seedWorkAuthor(db.client, {
      workId: anonymous,
      authorId: coauthor,
      stageAliasCode: "ANON",
      isRevealed: 0,
    });

    const profile = await loadAuthorProfile(db.client, "profile-author");
    expect(profile?.works.map((work) => work.slug).sort()).toEqual([
      "anonymous-work",
      "mixed-work",
      "visible-work",
    ]);
    for (const work of profile!.works)
      expect(work.bylines).toMatchObject({
        kind: "signed",
        authors: [{ displayName: "具名作者" }],
      });
  });
});

describe("work-first claims · own pen names", () => {
  it("lists the account's pen names in creation order", async () => {
    const claimant = await seedUser(db.client, { username: "claimant" });
    await seedAuthor(db.client, {
      slug: "second",
      displayName: "第二个",
      claimedByUserId: claimant,
      createdAt: P2_NOW,
    });
    await seedAuthor(db.client, {
      slug: "first",
      displayName: "第一个",
      claimedByUserId: claimant,
      createdAt: isoAt(-5000),
    });
    await seedAuthor(db.client, { slug: "other", displayName: "别人" });

    await expect(listOwnPenNames(db.client, claimant)).resolves.toEqual([
      { slug: "first", displayName: "第一个" },
      { slug: "second", displayName: "第二个" },
    ]);
  });
});
