import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createP2Database,
  seedUser,
  seedAuthor,
  seedWork,
  seedWorkAuthor,
  seedWorkMark,
} from "./helpers/p2-db";
import {
  getProfileSettings,
  updateOwnerAccountProfile,
} from "../apps/web/src/server/auth/account-profile";
import { loadAuthorProfile } from "../apps/web/src/server/auth/author-profile";
import { loadPublicBadgesForRows } from "../apps/web/src/server/auth/public-badges";
import { listPenNames, editPenNames } from "../apps/web/src/server/works/pen-names";
import { submitAskboxQuestion } from "../apps/web/src/server/askbox/write";
import { upsertWorkMark } from "../apps/web/src/server/works/marks";
let db: Awaited<ReturnType<typeof createP2Database>>;
beforeEach(async () => {
  db = await createP2Database();
});
afterEach(() => db.client.close());
describe("D80 account and owned bylines", () => {
  it("has a public wall without a pen and never changes a private mark on unrelated edits", async () => {
    const { client } = db;
    const id = await seedUser(client);
    await client.execute({
      sql: "UPDATE users SET public_profile_slug=username WHERE id=?",
      args: [id],
    });
    const saved = await updateOwnerAccountProfile(client, id, {
      nickname: "山月",
      signature: "一朵",
      bio: "独坐",
      expectedVersion: 0,
      defaultMarkPublic: true,
    });
    expect(saved.ok).toBe(true);
    const work = await seedWork(client, { slug: "reader-mark" });
    const actor = { id, username: "secret", role: "member", status: "active" } as const;
    const rawInput = {
      authorSlug: null,
      targetType: "work",
      targetSlug: "reader-mark",
      liked: false,
      readStatus: "wish",
      tags: [],
      shortMemo: "读",
    };
    expect(await upsertWorkMark(client, { actor, rawInput })).toMatchObject({
      ok: true,
      privateMark: { isPublic: true },
    });
    await client.execute({
      sql: "UPDATE work_marks SET liked=1 WHERE user_id=? AND target_id=?",
      args: [id, work],
    });
    expect(
      await upsertWorkMark(client, {
        actor,
        rawInput: { ...rawInput, memoOnly: true, shortMemo: "手记", readStatus: "done" },
      }),
    ).toMatchObject({
      ok: true,
      privateMark: { isPublic: true, shortMemo: "手记", liked: true, readStatus: "wish" },
    });
    const targetId = await seedWork(client, { slug: "secret-mark" });
    await seedWorkMark(client, { targetId, userId: id, readStatus: "done", isPublic: 0 });
    expect(
      await upsertWorkMark(client, { actor, rawInput: { ...rawInput, targetSlug: "secret-mark" } }),
    ).toMatchObject({ ok: true, privateMark: { isPublic: false } });
    if (!saved.ok) throw Error("missing profile");
    const home = await loadAuthorProfile(client, saved.profile.slug);
    expect(home?.readingMarks.map((m) => m.slug)).toEqual(["reader-mark"]);
    expect(home?.author).toMatchObject({ displayName: "山月", bioMarkdown: "独坐" });
    expect(JSON.stringify(home)).not.toContain(id);

    const other = await seedUser(client);
    expect(
      await updateOwnerAccountProfile(client, other, {
        nickname: "不同",
        signature: "",
        ...{ slug: "sun" },
        expectedVersion: 0,
      }),
    ).toMatchObject({ code: "invalid_input" });
  });
  it("edits only owned credits, respects hidden lists and preserves the old pen address after a merge", async () => {
    const { client } = db;
    const owner = await seedUser(client),
      other = await seedUser(client);
    const old = await seedAuthor(client, {
      slug: "old-pen",
      displayName: "甲",
      claimedByUserId: owner,
      linkVisibility: "strictly_isolated",
    });
    const foreign = await seedAuthor(client, {
      slug: "foreign",
      displayName: "乙",
      claimedByUserId: other,
    });
    const workId = await seedWork(client, { slug: "joint" });
    await seedWorkAuthor(client, { workId, authorId: old });
    await seedWorkAuthor(client, { workId, authorId: foreign, role: "coauthor", sortOrder: 1 });
    const write = (op: Record<string, unknown>) => editPenNames(client, owner, op);
    expect(await write({ action: "create", name: "乙", version: 0 })).toMatchObject({ ok: true });
    const snapshot = await listPenNames(client, owner);
    const target = snapshot!.pens.find((p) => p.name === "乙")!.slug;
    expect(
      await write({
        action: "replace",
        pen: "old-pen",
        work: "joint",
        target: "foreign",
        version: 1,
      }),
    ).toMatchObject({ ok: false });
    expect(
      await write({ action: "replace", pen: "old-pen", work: "joint", target, version: 1 }),
    ).toMatchObject({ ok: true });
    expect(
      await write({ action: "folio", pen: target, work: "joint", shown: true, version: 2 }),
    ).toMatchObject({ ok: true });
    expect((await loadAuthorProfile(client, target))?.folios).toHaveLength(1);
    expect(await write({ action: "showPen", pen: target, shown: false, version: 3 })).toMatchObject(
      { ok: true },
    );
    expect((await loadAuthorProfile(client, target))?.works).toHaveLength(0);
    const badge = await loadPublicBadgesForRows(client, [
      { key: "pen", userId: null, authorId: old },
    ]);
    expect(badge.get("pen")?.slug).toBe((await getProfileSettings(client, owner))?.profile.slug);
    expect(
      await write({ action: "merge", pen: target, target: "old-pen", version: 4 }),
    ).toMatchObject({ ok: true });
    const home = await loadAuthorProfile(client, target);
    expect(home?.redirectTo).toBe(`/authors/${home?.author.slug}`);
    expect(home?.works[0]?.bylines).toMatchObject({
      kind: "signed",
      authors: [{ slug: "old-pen" }, { slug: "foreign" }],
    });
    expect(await write({ action: "rename", pen: "old-pen", name: "月", version: 5 })).toMatchObject(
      { ok: true },
    );
    expect(
      await write({ action: "showWork", pen: "old-pen", work: "joint", shown: false, version: 6 }),
    ).toMatchObject({ ok: true });
    expect((await loadAuthorProfile(client, target))?.folios).toHaveLength(0);
    expect((await listPenNames(client, owner))?.pens[0]?.works[0]?.folio).toBe(true);
  });
  it("routes to the selected pen, keeps signed snapshots and omits all anonymous identity", async () => {
    const { client } = db;
    const id = await seedUser(client);
    await client.execute({
      sql: "UPDATE users SET public_profile_slug=username WHERE id=?",
      args: [id],
    });
    await client.execute({
      sql: "UPDATE users SET public_profile_slug='receiver' WHERE id=?",
      args: [id],
    });
    await seedAuthor(client, { slug: "first", claimedByUserId: id });
    const second = await seedAuthor(client, { slug: "second", claimedByUserId: id });
    const sender = await seedUser(client);
    await seedAuthor(client, {
      slug: "secret-sender",
      displayName: "当年",
      claimedByUserId: sender,
    });
    await updateOwnerAccountProfile(client, id, {
      nickname: "收信",
      signature: "",
      expectedVersion: 0,
      askbox: { penSlug: "second", enabled: true, allowAnonymous: true },
    });
    for (const [i, signed] of [true, false, false].entries()) {
      const result = await submitAskboxQuestion(client, sender, {
        scopeType: "author_room",
        targetAuthorSlug: "receiver",
        targetWorkSlug: null,
        targetEventSlug: null,
        senderAuthorSlug: signed ? "secret-sender" : null,
        isAnonymous: i === 2,
        questionText: "问题" + i,
      });
      expect(result.ok).toBe(true);
    }
    await updateOwnerAccountProfile(client, sender, {
      nickname: "新名",
      signature: "",
      expectedVersion: 0,
    });
    await client.execute({
      sql: "UPDATE askbox_items SET status='answered_public',answer_html='<p>答</p>' WHERE target_author_id=?",
      args: [second],
    });
    const home = await loadAuthorProfile(client, "receiver");
    expect(home?.askboxItems.find((a) => a.questionText === "问题0")).toMatchObject({
      senderDisplayName: "当年",
      publicProfile: { nickname: "新名" },
    });
    expect(home?.askboxItems.find((a) => a.questionText === "问题1")?.senderDisplayName).toBe(
      "新名",
    );
    const anonymous = home?.askboxItems.find((a) => a.questionText === "问题2");
    expect(anonymous?.senderDisplayName).toBe("匿名读者");
    expect(anonymous?.publicProfile).toBeUndefined();
  });

  it("deletes unused pen names without polluting merged slugs and blocks deleting pens in use", async () => {
    const { client } = db;
    const owner = await seedUser(client);
    const other = await seedUser(client);
    await client.execute({
      sql: "UPDATE users SET public_profile_slug='owner-home' WHERE id=?",
      args: [owner],
    });
    const mainPen = await seedAuthor(client, {
      slug: "main-pen",
      displayName: "主笔名",
      claimedByUserId: owner,
      isClaimable: 0,
    });
    const unusedPen = await seedAuthor(client, {
      slug: "unused-pen",
      displayName: "误建笔名",
      claimedByUserId: owner,
      isClaimable: 0,
    });
    const workId = await seedWork(client, { slug: "owned-piece" });
    await seedWorkAuthor(client, { workId, authorId: mainPen });
    await client.execute({
      sql: "UPDATE users SET askbox_author_id=?, profile_hidden_author_ids_json=? WHERE id=?",
      args: [unusedPen, JSON.stringify([unusedPen]), owner],
    });
    await client.execute({
      sql: "INSERT INTO askbox_mutes(owner_user_id, author_id, muted_user_id, created_at) VALUES (?, ?, ?, ?)",
      args: [owner, unusedPen, other, "2026-12-14T00:00:00.000Z"],
    });

    const before = await listPenNames(client, owner);
    expect(before?.pens.find((p) => p.slug === "main-pen")?.canDelete).toBe(false);
    expect(before?.pens.find((p) => p.slug === "unused-pen")?.canDelete).toBe(true);

    expect(
      await editPenNames(client, owner, {
        action: "delete",
        pen: "main-pen",
        version: before!.version,
      }),
    ).toMatchObject({ ok: false, error: "in_use", status: 409 });

    const deleted = await editPenNames(client, owner, {
      action: "delete",
      pen: "unused-pen",
      version: before!.version,
    });
    expect(deleted).toMatchObject({ ok: true });
    if (!deleted.ok) return;
    expect(deleted.list?.pens.map((p) => p.slug)).toEqual(["main-pen"]);

    const userRow = (
      await client.execute({
        sql: "SELECT askbox_author_id, profile_hidden_author_ids_json, profile_merged_slugs_json FROM users WHERE id=?",
        args: [owner],
      })
    ).rows[0];
    expect(userRow?.["askbox_author_id"]).toBe(mainPen);
    expect(JSON.parse(String(userRow?.["profile_hidden_author_ids_json"]))).toEqual([]);
    expect(JSON.parse(String(userRow?.["profile_merged_slugs_json"]))).toEqual([]);

    const preservedMute = await client.execute({
      sql: "SELECT author_id, owner_user_id, muted_user_id FROM askbox_mutes WHERE owner_user_id=? AND muted_user_id=?",
      args: [owner, other],
    });
    expect(preservedMute.rows).toHaveLength(1);
    expect(preservedMute.rows[0]?.["author_id"]).toBeNull();

    // Deleting a user's only unused pen clears askbox_author_id to null cleanly.
    const solo = await seedUser(client);
    const soloPen = await seedAuthor(client, {
      slug: "solo-pen",
      displayName: "唯一空笔名",
      claimedByUserId: solo,
      isClaimable: 0,
    });
    await client.execute({
      sql: "UPDATE users SET public_profile_slug='solo-home', askbox_author_id=? WHERE id=?",
      args: [soloPen, solo],
    });
    const soloDeleted = await editPenNames(client, solo, {
      action: "delete",
      pen: "solo-pen",
      version: 0,
    });
    expect(soloDeleted).toMatchObject({ ok: true });
    if (soloDeleted.ok) expect(soloDeleted.list?.pens).toEqual([]);
    const soloRow = (
      await client.execute({
        sql: "SELECT askbox_author_id FROM users WHERE id=?",
        args: [solo],
      })
    ).rows[0];
    expect(soloRow?.["askbox_author_id"]).toBeNull();
  });
});
