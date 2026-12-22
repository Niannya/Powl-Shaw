import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "../packages/db/src/client";
import {
  approvePenNameClaim,
  cancelOwnPenNameClaim,
  listOwnClaims,
  rollbackClaimedWork,
  submitPenNameClaim,
} from "../apps/web/src/server/auth/claims";
import {
  adminAssignWorkAuthor,
  adminRenameUnclaimedAuthor,
  adminUnbindWorkAuthor,
} from "../apps/web/src/server/works/admin-works";
import { manuscriptAccess } from "../apps/web/src/server/works/manuscript-access";
import {
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

let db: DatabaseHandle;
const NOW = new Date("2026-12-14T12:00:00.000Z");

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(() => {
  db.client.close();
});

it("skips older isolated pens when choosing a recipient's default byline", async () => {
  const { client } = db;
  const actorId = await seedUser(client, { role: "admin" });
  const targetUserId = await seedUser(client);
  await seedAuthor(client, {
    displayName: "Private",
    claimedByUserId: targetUserId,
    linkVisibility: "strictly_isolated",
    createdAt: "2020-01-01T00:00:00Z",
  });
  const publicId = await seedAuthor(client, {
    displayName: "Public",
    claimedByUserId: targetUserId,
  });
  const workSlug = "assign-default";
  const workId = await seedWork(client, { slug: workSlug, visibility: "published" });
  const creditId = await seedWorkAuthor(client, { workId, authorId: await seedAuthor(client) });
  expect(
    await adminAssignWorkAuthor(client, { actorId, workSlug, creditId, targetUserId, now: NOW }),
  ).toMatchObject({ ok: true, displayName: "Public" });
  const credit = await client.execute({
    sql: "SELECT author_id FROM work_authors WHERE id=?",
    args: [creditId],
  });
  expect(credit.rows[0]?.["author_id"]).toBe(publicId);
});

describe("claim self-rollback, admin work-author management, and site-wide editorial access", () => {
  it("allows claimant to cancel a pending claim and roll back a misclaimed work individually", async () => {
    const adminId = await seedUser(db.client, { username: "chief", role: "admin" });
    const memberId = await seedUser(db.client, { username: "writer1", role: "member" });
    const otherId = await seedUser(db.client, { username: "stranger", role: "member" });

    const sourceAuthor = await seedAuthor(db.client, {
      slug: "old-pen",
      displayName: "旧署名",
      claimedByUserId: null,
      isClaimable: 1,
    });
    const workA = await seedWork(db.client, {
      slug: "work-a",
      title: "作品甲",
      visibility: "published",
    });
    const workB = await seedWork(db.client, {
      slug: "work-b",
      title: "作品乙",
      visibility: "published",
    });
    await seedWorkAuthor(db.client, {
      workId: workA,
      authorId: sourceAuthor,
      role: "owner",
      isRevealed: 1,
    });
    await seedWorkAuthor(db.client, {
      workId: workB,
      authorId: sourceAuthor,
      role: "owner",
      isRevealed: 0,
    });

    // Submit & cancel a pending claim first
    const pendingClaim = await submitPenNameClaim(db.client, {
      userId: memberId,
      rawInput: { targetWorkSlugs: ["work-a"], preferredPenName: "新笔名", proofNote: "测试" },
      now: NOW,
    });
    expect(pendingClaim.ok).toBe(true);
    if (!pendingClaim.ok) return;

    const deniedCancel = await cancelOwnPenNameClaim(db.client, {
      claimId: pendingClaim.claimId,
      userId: otherId,
    });
    expect(deniedCancel).toMatchObject({ ok: false, code: "forbidden", status: 403 });

    const cancelled = await cancelOwnPenNameClaim(db.client, {
      claimId: pendingClaim.claimId,
      userId: memberId,
    });
    expect(cancelled).toMatchObject({ ok: true });

    // Re-submit for both works & approve
    const submitted = await submitPenNameClaim(db.client, {
      userId: memberId,
      rawInput: {
        targetWorkSlugs: ["work-a", "work-b"],
        preferredPenName: "新笔名",
        proofNote: "两篇",
      },
      now: NOW,
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;

    const approved = await approvePenNameClaim(db.client, {
      claimId: submitted.claimId,
      reviewerId: adminId,
      now: NOW,
    });
    expect(approved.ok).toBe(true);

    // Confirm both works are active in own claims
    const beforeRollback = await listOwnClaims(db.client, memberId);
    expect(beforeRollback[0]?.activeWorkIds).toEqual([workA, workB]);

    // Roll back only workB (workA remains with memberId)
    const rolledBack = await rollbackClaimedWork(db.client, {
      claimId: submitted.claimId,
      workId: workB,
      actorId: memberId,
      now: NOW,
    });
    expect(rolledBack.ok).toBe(true);

    const afterRollback = await listOwnClaims(db.client, memberId);
    expect(afterRollback[0]?.activeWorkIds).toEqual([workA]);

    // workB should now be unclaimed & claimable again under the restored historical source author
    const workBCredit = await db.client.execute({
      sql: `SELECT a.id, a.display_name, a.claimed_by_user_id, a.is_claimable
              FROM work_authors wa JOIN authors a ON a.id = wa.author_id
             WHERE wa.work_id = ?`,
      args: [workB],
    });
    expect(workBCredit.rows[0]).toMatchObject({
      id: sourceAuthor,
      display_name: "旧署名",
      claimed_by_user_id: null,
      is_claimable: 1,
    });

    // Double rollback returns already_reverted
    const secondTry = await rollbackClaimedWork(db.client, {
      claimId: submitted.claimId,
      workId: workB,
      actorId: memberId,
      now: NOW,
    });
    expect(secondTry).toMatchObject({ ok: false, code: "already_reverted", status: 409 });
  });

  it("lets moderation staff unbind, rename unclaimed without cross-mutating siblings, and assign accounts", async () => {
    const adminId = await seedUser(db.client, { username: "chief2", role: "admin" });
    const memberA = await seedUser(db.client, { username: "alice", role: "member" });
    const memberB = await seedUser(db.client, { username: "bob", role: "member" });

    const sharedUnclaimed = await seedAuthor(db.client, {
      slug: "anon-shared",
      displayName: "佚名",
      claimedByUserId: null,
      isClaimable: 1,
    });
    const work1 = await seedWork(db.client, {
      slug: "solo-1",
      title: "独立甲",
      visibility: "published",
    });
    const work2 = await seedWork(db.client, {
      slug: "solo-2",
      title: "独立乙",
      visibility: "published",
    });
    const credit1 = await seedWorkAuthor(db.client, {
      workId: work1,
      authorId: sharedUnclaimed,
      role: "owner",
      isRevealed: 1,
    });
    await seedWorkAuthor(db.client, {
      workId: work2,
      authorId: sharedUnclaimed,
      role: "owner",
      isRevealed: 1,
    });

    // Non-admin member cannot mutate work authors
    expect(
      await adminRenameUnclaimedAuthor(db.client, {
        actorId: memberA,
        workSlug: "solo-1",
        creditId: credit1,
        displayName: "非法修改",
        now: NOW,
      }),
    ).toMatchObject({ ok: false, code: "forbidden", status: 403 });

    // Rename unclaimed on solo-1 detaches from shared author so solo-2 stays "佚名"
    const renamed = await adminRenameUnclaimedAuthor(db.client, {
      actorId: adminId,
      workSlug: "solo-1",
      creditId: credit1,
      displayName: "林间客",
      now: NOW,
    });
    expect(renamed).toMatchObject({ ok: true, displayName: "林间客", claimedByUserId: null });

    const work2Author = await db.client.execute({
      sql: "SELECT a.display_name FROM work_authors wa JOIN authors a ON a.id = wa.author_id WHERE wa.work_id = ?",
      args: [work2],
    });
    expect(work2Author.rows[0]?.["display_name"]).toBe("佚名");

    // Assign solo-1 directly to memberA under pen "青鸟"
    const assigned = await adminAssignWorkAuthor(db.client, {
      actorId: adminId,
      workSlug: "solo-1",
      creditId: credit1,
      targetUserId: memberA,
      penName: "青鸟",
      now: NOW,
    });
    expect(assigned).toMatchObject({ ok: true, displayName: "青鸟", claimedByUserId: memberA });

    // Reassign to memberB then unbind back to unclaimed
    const reassigned = await adminAssignWorkAuthor(db.client, {
      actorId: adminId,
      workSlug: "solo-1",
      creditId: credit1,
      targetUserId: memberB,
      penName: "北风",
      now: NOW,
    });
    expect(reassigned).toMatchObject({ ok: true, displayName: "北风", claimedByUserId: memberB });

    const unbound = await adminUnbindWorkAuthor(db.client, {
      actorId: adminId,
      workSlug: "solo-1",
      creditId: credit1,
      displayName: "历史原名",
      now: NOW,
    });
    expect(unbound).toMatchObject({ ok: true, displayName: "历史原名", claimedByUserId: null });
  });

  it("grants moderation staff edit access to standalone published works while keeping drafts and sealed works protected", async () => {
    const adminId = await seedUser(db.client, { username: "mod-admin", role: "admin" });
    const modMember = await seedUser(db.client, { username: "mod-helper", role: "member" });
    const plainMember = await seedUser(db.client, { username: "reader", role: "member" });
    await db.client.execute({
      sql: "INSERT INTO user_grants (user_id, grant_key, granted_by_id, created_at) VALUES (?, 'moderation', ?, ?)",
      args: [modMember, adminId, P2_NOW],
    });

    const authorId = await seedAuthor(db.client, { claimedByUserId: plainMember });
    const standalone = await seedWork(db.client, {
      slug: "standalone-pub",
      visibility: "published",
    });
    const draft = await seedWork(db.client, { slug: "private-draft", visibility: "draft" });
    const sealed = await seedWork(db.client, {
      slug: "blind-sealed",
      visibility: "submitted_sealed",
    });
    await seedWorkAuthor(db.client, { workId: standalone, authorId, isRevealed: 1 });
    await seedWorkAuthor(db.client, { workId: draft, authorId, isRevealed: 1 });
    await seedWorkAuthor(db.client, { workId: sealed, authorId, isRevealed: 0 });

    expect(await manuscriptAccess(db.client, standalone, adminId)).toBe("editor");
    expect(await manuscriptAccess(db.client, standalone, modMember)).toBe("editor");
    expect(await manuscriptAccess(db.client, standalone, plainMember)).toBe("owner");
    expect(await manuscriptAccess(db.client, draft, adminId)).toBeNull();
    expect(await manuscriptAccess(db.client, sealed, adminId)).toBeNull();
  });
});
