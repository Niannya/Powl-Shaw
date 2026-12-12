import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "../packages/db/src/client";
import { evaluateGate } from "../apps/web/src/server/proxy/gate";
import { saveWorkDraft } from "../apps/web/src/server/works/drafts";
import {
  createP2Database,
  seedAuthor,
  seedChapter,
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

async function manuscript(
  category: string,
  visibility: "published" | "submitted_sealed" = "published",
) {
  const eventId = await seedEvent(db.client, { category, status: "archived" });
  const workId = await seedWork(db.client, { visibility });
  const authorId = await seedAuthor(db.client);
  await seedWorkAuthor(db.client, {
    authorId,
    workId,
    isRevealed: visibility === "submitted_sealed" ? 0 : 1,
  });
  await seedSubmission(db.client, {
    eventId,
    workId,
    trackId: await seedTrack(db.client, { eventId }),
  });
  return { workId, authorId };
}

function save(workId: string, actorId: string, baseVersion = 1) {
  return saveWorkDraft(db.client, {
    workId,
    actorId,
    baseVersion,
    chapterId: null,
    draftTitle: "校样",
    draftDocJson: null,
    draftRawCss: "",
    draftSidenotesJson: "[]",
  });
}

describe("event manuscript editing", () => {
  it("gates encoded work and chapter paths against their actual Unicode slugs", async () => {
    const slug = "夜航船-台风";
    const chapter = "第三章";
    const sealedSlug = "逢春-封存";
    const workId = await seedWork(db.client, { slug, visibility: "published" });
    await seedChapter(db.client, { workId, slug: chapter, visibility: "draft" });
    await seedWork(db.client, { slug: sealedSlug, visibility: "submitted_sealed" });
    const gate = (pathname: string) =>
      evaluateGate({ client: db.client, pathname, sessionToken: null, nowSeconds: 0 });
    const publicUrl = "/works/" + encodeURIComponent(slug);
    expect(await gate(publicUrl)).toMatchObject({ kind: "pass", reason: "work_public" });
    expect(await gate(publicUrl + "/" + encodeURIComponent(chapter))).toMatchObject({
      kind: "rewrite",
      status: 403,
      reason: "chapter_unpublished",
    });
    expect(await gate("/works/" + encodeURIComponent(sealedSlug))).toMatchObject({
      kind: "rewrite",
      status: 403,
      reason: "work_sealed_guest",
    });
  });
  it.each(["powlshaw_main", "special_event"])(
    "allows an administrator to edit a %s archive without taking its byline",
    async (category) => {
      const admin = await seedUser(db.client, { role: "admin" });
      const { workId, authorId } = await manuscript(category);
      expect(await save(workId, admin)).toMatchObject({ ok: true });
      const draft = await db.client.execute({
        sql: "SELECT editor_user_id FROM work_drafts WHERE work_id = ?",
        args: [workId],
      });
      expect(draft.rows[0]?.["editor_user_id"]).toBe(admin);
      const author = await db.client.execute({
        sql: "SELECT claimed_by_user_id FROM authors WHERE id = ?",
        args: [authorId],
      });
      expect(author.rows[0]?.["claimed_by_user_id"]).toBeNull();
      expect(await save(workId, admin, 99)).toMatchObject({ ok: false, code: "version_conflict" });
    },
  );
  it("does not widen access to an unrelated draft, a sealed work, or a member", async () => {
    const admin = await seedUser(db.client, { role: "admin" });
    const member = await seedUser(db.client);
    const own = await seedWork(db.client, { visibility: "draft" });
    await seedWorkAuthor(db.client, {
      workId: own,
      authorId: await seedAuthor(db.client, { claimedByUserId: member }),
    });
    const { workId } = await manuscript("special_event");
    expect(await save(own, member)).toMatchObject({ ok: true });
    expect(await save(own, admin)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await save(workId, member)).toMatchObject({ ok: false, code: "forbidden" });
    expect(
      await save((await manuscript("powlshaw_main", "submitted_sealed")).workId, admin),
    ).toMatchObject({ ok: false, code: "forbidden" });
    await db.client.execute({ sql: "UPDATE users SET role='member' WHERE id=?", args: [admin] });
    expect(await save(workId, admin)).toMatchObject({ ok: false, code: "forbidden" });
  });
  it("does not enroll previously published manuscripts in the gallery", async () => {
    const { workId } = await manuscript("powlshaw_main");
    const row = await db.client.execute({
      sql: "SELECT folio_listed, folio_status FROM works WHERE id=?",
      args: [workId],
    });
    expect(row.rows[0]).toMatchObject({ folio_listed: 0, folio_status: "completed" });
  });
});
