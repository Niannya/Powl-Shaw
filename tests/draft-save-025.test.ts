import { expect, it, vi } from "vitest";
import {
  canPublishChapters,
  newestStudioDraft,
  DraftSaveQueue,
  draftDocument,
  readChapterDraft,
} from "../apps/web/src/components/studio/draft-document";
import { saveWorkDraft } from "../apps/web/src/server/works/drafts";
import {
  createP2Database,
  seedAuthor,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedChapter,
} from "./helpers/p2-db";

it("saves new chapters privately, restores ordering, new and existing prose without publishing", async () => {
  const db = await createP2Database();
  try {
    const actorId = await seedUser(db.client, {});
    const authorId = await seedAuthor(db.client, {
      claimedByUserId: actorId,
      slug: "chapter-author",
    });
    const workId = await seedWork(db.client, { visibility: "published", version: 2 });
    await seedWorkAuthor(db.client, { workId, authorId, role: "owner" });
    const id = await seedChapter(db.client, { workId, contentHtml: "<p>Original</p>" });
    const first = {
      id,
      title: "One",
      slug: "one",
      sortOrder: 1,
      contentHtml: "<p>Edited</p>",
      contentDocJson: null,
      visibility: "published",
      sidenotes: [],
    };
    const next = {
      ...first,
      id: "local-ch-new",
      slug: "two",
      sortOrder: 0,
      title: "Two",
      visibility: "draft",
    };
    const single = { contentHtml: "<p>Before</p>", contentDocJson: null };
    const document = draftDocument(
      [next, first],
      next.id,
      "<p>Private</p>",
      '{"type":"doc"}',
      "multi_chapter",
      single,
    );
    const result = await saveWorkDraft(db.client, {
      actorId,
      workId,
      chapterId: null,
      baseVersion: 2,
      draftDocJson: document,
      draftTitle: "Example",
      draftRawCss: "",
      draftSidenotesJson: "[]",
    });
    expect(result.ok).toBe(true);
    const drafts = (
      await db.client.execute("SELECT chapter_id,draft_doc_json,editor_user_id FROM work_drafts")
    ).rows;
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.["chapter_id"]).toBeNull();
    expect(drafts[0]?.["editor_user_id"]).toBe(actorId);
    expect(readChapterDraft(String(drafts[0]?.["draft_doc_json"]))).toMatchObject({
      structureMode: "multi_chapter",
      single,
      activeChapterId: next.id,
      chapters: [
        { ...next, contentHtml: "<p>Private</p>", contentDocJson: '{"type":"doc"}' },
        first,
      ],
    });
    const published = (await db.client.execute("SELECT content_html FROM work_chapters")).rows;
    expect(published.map((row) => row["content_html"])).toEqual(["<p>Original</p>"]);
  } finally {
    await db.client.close();
  }
});

it("restores the single-mode body without replacing an existing chapter when switching modes", async () => {
  const db = await createP2Database();
  try {
    const actorId = await seedUser(db.client, {});
    const authorId = await seedAuthor(db.client, { claimedByUserId: actorId, slug: "mode-switch" });
    const workId = await seedWork(db.client, { visibility: "published", version: 2 });
    await seedWorkAuthor(db.client, { workId, authorId, role: "owner" });
    await db.client.execute({
      sql: "UPDATE works SET structure_mode='multi_chapter' WHERE id=?",
      args: [workId],
    });
    const id = await seedChapter(db.client, { workId, contentHtml: "<p>Published</p>" });
    const chapter = {
      id,
      title: "One",
      slug: "one",
      sortOrder: 0,
      contentHtml: "<p>Edited</p>",
      contentDocJson: null,
      visibility: "published",
      sidenotes: [],
    };
    const next = {
      ...chapter,
      id: "local-ch-new",
      slug: "two",
      sortOrder: 1,
      title: "Two",
      visibility: "draft",
    };
    const multi = draftDocument([chapter, next], next.id, "<p>Latest chapter</p>", null);
    const saved = readChapterDraft(multi)!;
    const single = { contentHtml: "<p>Standalone</p>", contentDocJson: '{"type":"doc"}' };
    const snapshot = draftDocument(
      saved.chapters,
      saved.activeChapterId,
      single.contentHtml,
      single.contentDocJson,
      "single",
    );
    for (const draftDocJson of [multi, snapshot]) {
      const result = await saveWorkDraft(db.client, {
        actorId,
        workId,
        chapterId: null,
        baseVersion: 2,
        draftDocJson,
        draftTitle: "Example",
        draftRawCss: "",
        draftSidenotesJson: "[]",
      });
      expect(result.ok).toBe(true);
    }
    const row = (await db.client.execute("SELECT draft_doc_json FROM work_drafts")).rows[0]!;
    for (const source of [snapshot, String(row["draft_doc_json"])]) {
      const restored = readChapterDraft(source)!;
      expect(restored).toMatchObject({
        structureMode: "single",
        active: single,
        activeChapterId: next.id,
        chapters: [chapter, { ...next, contentHtml: "<p>Latest chapter</p>" }],
      });
    }
    expect(
      (await db.client.execute("SELECT content_html FROM work_chapters")).rows[0]?.["content_html"],
    ).toBe("<p>Published</p>");
  } finally {
    await db.client.close();
  }
});

it("keeps single-document drafts compatible and rejects broken chapter snapshots", () => {
  const doc = '{"type":"doc"}';
  const chapter = {
    id: "legacy",
    title: "One",
    slug: "one",
    sortOrder: 0,
    contentHtml: "<p>One</p>",
    contentDocJson: null,
    visibility: "published",
    sidenotes: [],
  };
  expect(
    readChapterDraft(
      JSON.stringify({ kind: "ps-chapters-v1", chapters: [chapter], activeChapterId: chapter.id }),
    ),
  ).toMatchObject({ structureMode: "multi_chapter", active: chapter });
  expect(readChapterDraft(doc, [chapter])).toMatchObject({
    structureMode: "single",
    active: { contentDocJson: doc },
    chapters: [chapter],
  });
  expect(readChapterDraft(draftDocument([], null, "<p>One</p>", doc))).toMatchObject({
    structureMode: "single",
    active: { contentDocJson: doc, contentHtml: "<p>One</p>" },
  });

  for (const input of [null, "{", '{"kind":"ps-chapters-v1","chapters":[null]}'])
    expect(readChapterDraft(input)).toBeNull();
});

it("serializes saves and rejects completion of old requests after another edit", async () => {
  const queue = new DraftSaveQueue();
  let finish!: () => void;
  const deferred = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const saved = vi.fn();
  queue.edit();
  const old = queue.save(() => deferred, saved);
  await Promise.resolve();
  queue.edit();
  const send = vi.fn(async () => "latest");
  const current = queue.save(send, saved);
  expect(send).not.toHaveBeenCalled();
  finish();
  await old;
  expect(queue.dirty).toBe(true);
  await current;
  expect(saved).toHaveBeenCalledTimes(1);
  expect(saved).toHaveBeenCalledWith("latest");
  expect(queue.dirty).toBe(false);
});
it("failed saves remain dirty and can be retried", async () => {
  const queue = new DraftSaveQueue();
  queue.edit();
  await expect(
    queue.save(async () => {
      throw new Error("failure");
    }, vi.fn()),
  ).rejects.toThrow("failure");
  expect(queue.dirty).toBe(true);
  await queue.save(async () => true, vi.fn());
  expect(queue.dirty).toBe(false);
});
it("blocks all-draft and member-only public openings without promoting a chapter", () => {
  const chapters = [{ visibility: "draft" }];
  expect(canPublishChapters(chapters, "published")).toBe(false);
  expect(canPublishChapters(chapters, "draft")).toBe(true);
  expect(chapters[0]?.visibility).toBe("draft");
  expect(canPublishChapters([{ visibility: "members_only" }], "published")).toBe(false);
  expect(canPublishChapters([{ visibility: "members_only" }], "members_only")).toBe(true);
  expect(canPublishChapters([], "published")).toBe(false);
});
it("chooses the newest applicable chapter or whole draft on the same baseline", () => {
  const old = { updatedAt: "2026-01-01", chapterId: null, baseVersion: 2 };
  const chapter = { updatedAt: "2026-02-01", chapterId: "second", baseVersion: 2 };
  const drafts = [old, chapter, { ...old, updatedAt: "2026-03-01", baseVersion: 1 }];
  expect(newestStudioDraft(drafts, 2, ["first", "second"])).toEqual(chapter);
  expect(newestStudioDraft(drafts, 2, ["first"])).toEqual(old);
  expect(
    newestStudioDraft([...drafts, { ...old, updatedAt: "2026-04-01" }], 2, ["second"])?.chapterId,
  ).toBeNull();
});
it("does not offer the same newly saved chapter as a newer offline recovery", () => {
  const body = { contentHtml: "正文", contentDocJson: null };
  const header = { id: "saved", slug: "one", title: "章", sortOrder: 0 };
  const visibility = "draft";
  const fromServer = { ...header, sidenotes: [], ...body, visibility };
  const fromBrowser = { ...header, ...body, sidenotes: [], visibility };
  expect(draftDocument([fromServer], header.id, body.contentHtml, null)).toEqual(
    draftDocument([fromBrowser], header.id, body.contentHtml, null),
  );
});
