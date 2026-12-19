/**
 * P2 — works write chain (04 §3.2 / §4 R2/R4/§6, 05 R1/R2/R4, D22/D48/I-05).
 *
 * Domain cases run against a migrated `:memory:` database and call the server
 * modules directly; route cases point the mocked `getDatabase()` at the same
 * handle and exercise the HTTP contract (auth, private no-store, error codes).
 */
import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cacheTag, isCacheTag } from "@powlshaw/contracts";
import {
  loadOverflowPendingTags,
  loadPendingTags,
} from "../apps/web/src/server/cache/pending-tags";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { randomUrlSafeToken } from "../apps/web/src/server/auth/tokens";
import { getDatabase } from "../apps/web/src/server/db";
import { saveWorkDraft } from "../apps/web/src/server/works/drafts";
import { publishWork, type PublishWorkPayload } from "../apps/web/src/server/works/publish";
import { takeDownWork } from "../apps/web/src/server/works/takedown";
import { withdrawWork } from "../apps/web/src/server/works/withdraw";
import { POST as draftRoute } from "../apps/web/src/app/api/desk/works/[id]/draft/route";
import { POST as publishRoute } from "../apps/web/src/app/api/desk/works/[id]/publish/route";
import { POST as withdrawRoute } from "../apps/web/src/app/api/desk/works/[id]/withdraw/route";
import { POST as takeDownRoute } from "../apps/web/src/app/api/admin/works/[slug]/take-down/route";
import {
  countRows,
  createP2Database,
  isoAt,
  jsonRequest,
  P2_NOW,
  readSiteSetting,
  seedAskboxItem,
  seedAuthor,
  seedChapter,
  seedComment,
  seedEvent,
  seedReview,
  seedSalonPost,
  seedSession,
  seedSiteSetting,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const BASE = "http://localhost";
const NOW = new Date(P2_NOW);
const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
  vi.mocked(getDatabase).mockResolvedValue(handle);
});

afterEach(async () => {
  await handle.client.close();
  vi.clearAllMocks();
});

function typography(): PublishWorkPayload["typographyConfig"] {
  return {
    displayFont: "genryumin",
    bodyFont: "source_han_serif",
    measureWidth: "standard_40",
    indentMode: "cjk_indent",
    fleuronStyle: "ivy",
    shareCustomCssSource: false,
  };
}

function publishPayload(
  authorSlugs: readonly string[],
  overrides: Partial<PublishWorkPayload> = {},
): PublishWorkPayload {
  const base: PublishWorkPayload = {
    title: "测试作品",
    subtitleHook: "",
    motifTag: "",
    structureMode: "single",
    contentDocJson: null,
    contentHtml: "<p>正文</p>",
    rawCustomCss: "",
    layoutPreset: "classic_book",
    typographyConfig: typography(),
    colorSchemePolicy: "follow_site",
    visibility: "published",
    allowRobotsIndex: false,
    authorSlugs,
    isMilestone: false,
    changeNote: "",
  };
  return { ...base, ...overrides };
}

interface Owner {
  readonly userId: string;
  readonly authorId: string;
  readonly slug: string;
}

async function seedOwner(role: "member" | "curator" | "admin" = "member"): Promise<Owner> {
  const userId = await seedUser(handle.client, { role });
  const slug = `pen-${randomUUID().slice(0, 8)}`;
  const authorId = await seedAuthor(handle.client, { slug, claimedByUserId: userId });
  return { userId, authorId, slug };
}

async function coffeeHeaders(userId: string): Promise<Record<string, string>> {
  const token = randomUrlSafeToken(32);
  await seedSession(handle.client, {
    userId,
    tokenHash: hashSessionToken(token),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    createdAt: P2_NOW,
  });
  return { cookie: `ps_session=${token}` };
}

async function workRow(workId: string): Promise<Record<string, unknown>> {
  const result = await handle.client.execute({
    sql: "SELECT * FROM works WHERE id = ? LIMIT 1",
    args: [workId],
  });
  const row = result.rows[0];
  if (!row) throw new Error(`missing works row ${workId}`);
  return row;
}

async function single(client: LibsqlClient, sql: string, args: (string | number | null)[] = []) {
  const result = await client.execute({ sql, args });
  return result.rows[0] as Record<string, unknown> | undefined;
}

async function insertSearchDoc(
  docType: string,
  entityId: string,
  relatedWorkId: string | null,
): Promise<void> {
  await handle.client.execute({
    sql: `INSERT INTO search_documents
            (doc_type, entity_id, related_work_id, visibility_scope, is_spoiler_zone,
             plain_excerpt_text, updated_at)
          VALUES (?, ?, ?, 'public', 0, '', ?)`,
    args: [docType, entityId, relatedWorkId, P2_NOW],
  });
}

function routeContext<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

describe("works drafts", () => {
  it("anchors even a leftover private row to the live version", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { version: 1 });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const save = (baseVersion: number) =>
      saveWorkDraft(handle.client, {
        actorId: owner.userId,
        workId,
        baseVersion,
        chapterId: null,
        draftTitle: "稿" + baseVersion,
        draftDocJson: null,
        draftSidenotesJson: "[]",
        draftRawCss: "",
      });
    expect((await save(1)).ok).toBe(true);
    await handle.client.execute("UPDATE works SET version=2");
    expect(await save(1)).toMatchObject({ ok: false, currentVersion: 2 });
    expect(await save(2)).toMatchObject({ ok: true, baseVersion: 2 });
  });

  it("projects one public opening and purges chapter FTS when switching to single", async () => {
    const { rebuildWorkChapterSearchDocument } =
      await import("../apps/web/src/server/search/documents");
    const { reindexPendingWorks } = await import("../apps/web/src/server/events/cron");
    const { searchPublicGroups } = await import("../apps/web/src/server/queries/search");
    const owner = await seedOwner();
    const chapters = (["members_only", "published", "draft"] as const).map((visibility, i) => ({
      visibility,
      title: "章" + i,
      contentHtml: "<p>独章标记" + i + "</p>",
      contentDocJson: JSON.stringify({ i }),
    }));
    const created = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], {
        structureMode: "multi_chapter",
        chapters,
        contentDocJson: "private",
      }),
    });
    if (!created.ok) throw Error(created.code);
    const { workId } = created;
    expect.soft(await workRow(workId)).toMatchObject({
      content_html: chapters[1]!.contentHtml,
      content_doc_json: chapters[1]!.contentDocJson,
    });
    const id = created.result.chapters![1]!.id;
    const rebuild = () => rebuildWorkChapterSearchDocument(handle.client, id, P2_NOW);
    await rebuild();
    const docs = () =>
      single(
        handle.client,
        "SELECT rowid FROM search_documents WHERE doc_type='work_chapter' AND entity_id=?",
        [id],
      );
    const doc = await docs();
    expect(doc).toBeTruthy();
    await handle.client.execute("UPDATE works SET structure_mode='single'");
    expect
      .soft((await searchPublicGroups(handle.client, null, "独章标记", 8)).works)
      .toHaveLength(0);
    await handle.client.execute("UPDATE works SET structure_mode='multi_chapter'");
    expect(
      (
        await publishWork(handle.client, {
          actorId: owner.userId,
          existingWorkId: workId,
          payload: publishPayload([owner.slug], { expectedVersion: 1 }),
        })
      ).ok,
    ).toBe(true);
    expect.soft(await docs()).toBeUndefined();
    expect
      .soft(
        await single(handle.client, "SELECT rowid FROM search_documents_fts WHERE rowid=?", [
          Number(doc?.["rowid"]),
        ]),
      )
      .toBeUndefined();
    await rebuild();
    expect.soft(await docs()).toBeUndefined();
    await reindexPendingWorks(handle.client);
    expect(await docs()).toBeUndefined();
    expect(await countRows(handle.client, "work_chapters", "work_id=?", [workId])).toBe(3);
  });
  it("rejects every ordinary submission mutation by an authorized non-owner", async () => {
    const owner = await seedOwner();
    const actorId = await seedUser(handle.client, { role: "admin" });
    const workId = await seedWork(handle.client, { visibility: "published" });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const eventId = await seedEvent(handle.client, { slug: "ordinary" });
    await seedTrack(handle.client, { eventId, slug: "one" });
    for (const change of [
      { eventSlug: "ordinary", trackSlug: "one" },
      { submissions: [{ eventSlug: "ordinary", trackSlug: "one" }] },
      { withdrawEventSlugs: ["ordinary"] },
    ]) {
      expect
        .soft(
          await publishWork(handle.client, {
            actorId,
            existingWorkId: workId,
            payload: publishPayload([owner.slug], change),
          }),
        )
        .toMatchObject({ ok: false, code: "forbidden" });
    }
    expect(await countRows(handle.client, "event_submissions")).toBe(0);
  });
  it("persists notes, music and the complete private first save with permanent chapter ids", async () => {
    const { draftDocument, readChapterDraft } =
      await import("../apps/web/src/components/studio/draft-document");
    const { publishWorkInputSchema } = await import("@powlshaw/contracts");
    const owner = await seedOwner();
    const bgm = { title: "曲", artist: "歌手", lyricQuote: "歌词" };
    const sidenotes = [{ id: "n", label: "注", index: 1, contentHtml: "原注" }];
    const singleBody = { contentHtml: "单篇", contentDocJson: null, sidenotes };
    const chapter = {
      id: "local-ch-1",
      slug: "one",
      title: "一",
      sortOrder: 0,
      visibility: "draft" as const,
      contentHtml: "第一章",
      contentDocJson: null,
      sidenotes,
    };
    const privateDraftDocJson = draftDocument(
      [chapter],
      chapter.id,
      chapter.contentHtml,
      null,
      "multi_chapter",
      singleBody,
      sidenotes,
      bgm,
    );
    const payload = publishWorkInputSchema.parse({
      ...publishPayload([], {
        structureMode: "multi_chapter",
        visibility: "draft",
        chapters: [{ ...chapter, sidenotesJson: JSON.stringify(sidenotes) }],
      }),
      privateDraftDocJson,
      bgm,
    });
    const created = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload,
    });
    if (!created.ok) throw Error(created.code);
    const id = created.result.chapters![0]!.id;
    const privateRow = await single(
      handle.client,
      "SELECT draft_doc_json FROM work_drafts WHERE work_id=?",
      [created.workId],
    );
    expect.soft(readChapterDraft(String(privateRow?.["draft_doc_json"]))).toMatchObject({
      single: singleBody,
      bgm,
      activeChapterId: id,
      chapters: [{ id, sidenotes }],
    });
    const next = publishWorkInputSchema.parse({
      ...publishPayload([owner.slug], { expectedVersion: 1 }),
      sidenotesJson: JSON.stringify(sidenotes),
      bgm,
    });
    expect(
      (
        await publishWork(handle.client, {
          actorId: owner.userId,
          existingWorkId: created.workId,
          payload: next,
        })
      ).ok,
    ).toBe(true);
    const row = await workRow(created.workId);
    expect.soft(JSON.parse(String(row["sidenotes_json"]))).toEqual(sidenotes);
    expect(JSON.parse(String(row["bgm_meta_json"]))).toEqual(bgm);
  });

  it("creates a whole-work draft anchored to works.version", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "draft", version: 4 });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const updatedAt = isoAt(60_000);

    const outcome = await saveWorkDraft(
      handle.client,
      {
        actorId: owner.userId,
        workId,
        chapterId: null,
        baseVersion: 4,
        draftTitle: "草稿一",
        draftDocJson: null,
        draftRawCss: ".x{color:red}",
        draftSidenotesJson: "[]",
      },
      new Date(updatedAt),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.baseVersion).toBe(4);
    expect(outcome.updatedAt).toBe(updatedAt);
    const row = await single(handle.client, "SELECT * FROM work_drafts WHERE work_id = ?", [
      workId,
    ]);
    expect(row?.["draft_title"]).toBe("草稿一");
    expect(row?.["base_version"]).toBe(4);
    expect(row?.["chapter_id"]).toBeNull();
  });

  it("updates the existing draft instead of inserting a duplicate", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "draft" });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const input = {
      actorId: owner.userId,
      workId,
      chapterId: null,
      baseVersion: 1,
      draftTitle: "初稿",
      draftDocJson: null,
      draftRawCss: "",
      draftSidenotesJson: "[]",
    } as const;

    const first = await saveWorkDraft(handle.client, input, NOW);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = await saveWorkDraft(handle.client, { ...input, draftTitle: "二稿" }, NOW);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.draftId).toBe(first.draftId);
    expect(await countRows(handle.client, "work_drafts", "work_id = ?", [workId])).toBe(1);
    const row = await single(handle.client, "SELECT * FROM work_drafts WHERE id = ?", [
      first.draftId,
    ]);
    expect(row?.["draft_title"]).toBe("二稿");
  });

  it("serializes two concurrent saves on the same draft snapshot with one 409", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "draft" });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const input = {
      actorId: owner.userId,
      workId,
      chapterId: null,
      baseVersion: 1,
      draftTitle: "初稿",
      draftDocJson: null,
      draftRawCss: "",
      draftSidenotesJson: "[]",
    } as const;
    const first = await saveWorkDraft(handle.client, input, NOW);
    expect(first.ok).toBe(true);

    const [left, right] = await Promise.all([
      saveWorkDraft(handle.client, { ...input, draftTitle: "并发甲" }, NOW),
      saveWorkDraft(handle.client, { ...input, draftTitle: "并发乙" }, NOW),
    ]);
    expect([left.ok, right.ok].filter(Boolean)).toHaveLength(1);
    const failure = left.ok ? right : left;
    expect(failure).toMatchObject({ ok: false, code: "version_conflict", status: 409 });
    expect(await countRows(handle.client, "work_drafts", "work_id = ?", [workId])).toBe(1);
  });

  it("rejects a stale baseVersion with 409 and the current version", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "draft", version: 2 });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });

    const outcome = await saveWorkDraft(handle.client, {
      actorId: owner.userId,
      workId,
      chapterId: null,
      baseVersion: 9,
      draftTitle: "落后",
      draftDocJson: null,
      draftRawCss: "",
      draftSidenotesJson: "[]",
    });

    expect(outcome).toMatchObject({ ok: false, code: "version_conflict", status: 409 });
    if (outcome.ok) return;
    expect(outcome.currentVersion).toBe(2);
  });

  it("accepts an owned chapter and rejects a chapter from another work", async () => {
    const owner = await seedOwner();
    const workA = await seedWork(handle.client, { visibility: "draft" });
    const workB = await seedWork(handle.client, { visibility: "draft" });
    await seedWorkAuthor(handle.client, { workId: workA, authorId: owner.authorId, role: "owner" });
    const foreignChapter = await seedChapter(handle.client, { workId: workB });

    const rejected = await saveWorkDraft(handle.client, {
      actorId: owner.userId,
      workId: workA,
      chapterId: foreignChapter,
      baseVersion: 1,
      draftTitle: "越界",
      draftDocJson: null,
      draftRawCss: "",
      draftSidenotesJson: "[]",
    });
    expect(rejected).toMatchObject({ ok: false, code: "chapter_not_found", status: 404 });

    const ownChapter = await seedChapter(handle.client, { workId: workA });
    const accepted = await saveWorkDraft(handle.client, {
      actorId: owner.userId,
      workId: workA,
      chapterId: ownChapter,
      baseVersion: 1,
      draftTitle: "本章草稿",
      draftDocJson: null,
      draftRawCss: "",
      draftSidenotesJson: "[]",
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(await countRows(handle.client, "work_drafts", "chapter_id = ?", [ownChapter])).toBe(1);
  });

  it("rejects a non-owner", async () => {
    const outsider = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "draft" });
    const outcome = await saveWorkDraft(handle.client, {
      actorId: outsider.userId,
      workId,
      chapterId: null,
      baseVersion: 1,
      draftTitle: "偷写",
      draftDocJson: null,
      draftRawCss: "",
      draftSidenotesJson: "[]",
    });
    expect(outcome).toMatchObject({ ok: false, code: "forbidden", status: 403 });
  });

  it("rejects drafts once the work is sealed", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, {
      visibility: "submitted_sealed",
      initialPublishedAt: P2_NOW,
    });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const outcome = await saveWorkDraft(handle.client, {
      actorId: owner.userId,
      workId,
      chapterId: null,
      baseVersion: 1,
      draftTitle: "封存后",
      draftDocJson: null,
      draftRawCss: "",
      draftSidenotesJson: "[]",
    });
    expect(outcome).toMatchObject({ ok: false, code: "forbidden", status: 403 });
  });
});

describe("works publish", () => {
  it("publishes a new work: strips scripts, compiles CSS, keeps authored CSS", async () => {
    const owner = await seedOwner();
    const rawCss = ".x{position:fixed;color:red}";
    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], {
        slug: "p2-first-work",
        title: "第一篇",
        contentHtml: "<p>正文</p><script>alert(1)</script>",
        rawCustomCss: rawCss,
      }),
      now: NOW,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.version).toBe(1);
    expect(outcome.result.workSlug).toBe("p2-first-work");
    expect(Array.isArray(outcome.result.cssWarnings)).toBe(true);

    const row = await workRow(outcome.workId);
    expect(String(row["content_html"])).not.toContain("<script");
    expect(String(row["content_html"])).toContain("正文");
    expect(String(row["compiled_scoped_css"])).toContain("sticky");
    expect(String(row["compiled_scoped_css"])).not.toContain("fixed");
    expect(row["raw_custom_css"]).toBe(rawCss);
    expect(row["version"]).toBe(1);
    expect(row["needs_search_reindex"]).toBe(1);
    expect(row["visibility"]).toBe("published");
    expect(row["initial_published_at"]).toBe(NOW.toISOString());
    expect(Number(row["word_count"])).toBeGreaterThan(0);

    const tags = outcome.cacheTags.map(String);
    expect(tags).toContain(cacheTag.work("p2-first-work"));
    expect(tags).toContain(cacheTag.author(owner.slug));
    for (const tag of ["home", "prologue", "search-facets", "wander", "feed", "reviews-index"]) {
      expect(tags).toContain(tag);
    }
    expect(outcome.cacheTags.every(isCacheTag)).toBe(true);

    // P1-1: the work commit and the cache intent are one transaction.
    const pending = await readSiteSetting(handle.client, "cache.pending_tags");
    expect(Array.isArray(pending)).toBe(true);
    if (Array.isArray(pending)) {
      expect(pending).toContain(cacheTag.work("p2-first-work"));
      expect(pending).toContain(cacheTag.author(owner.slug));
    }
  });

  it("rolls back the publish and returns 503 when the tag queue is full", async () => {
    const owner = await seedOwner();
    const bulk = Array.from({ length: 2_000 }, (_, index) => `work:bulk-${index}`);
    await seedSiteSetting(handle.client, "cache.pending_tags", bulk);

    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], { slug: "p2-full-queue", title: "队列满" }),
      now: NOW,
    });

    expect(outcome).toMatchObject({ ok: false, code: "pending_tags_capacity", status: 503 });
    expect(await countRows(handle.client, "works", "slug = ?", ["p2-full-queue"])).toBe(0);
    expect(await readSiteSetting(handle.client, "cache.pending_tags")).toEqual(bulk);
  });

  it("rolls back the publish and returns 503 when the tag queue write fails", async () => {
    const owner = await seedOwner();
    await handle.client.execute(
      `CREATE TRIGGER fixture_publish_pending_tags_abort
       BEFORE INSERT ON site_settings
       WHEN NEW.key = 'cache.pending_tags'
       BEGIN SELECT RAISE(ABORT, 'fixture pending tag write failure'); END`,
    );

    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], { slug: "p2-queue-write-fail", title: "队列写失败" }),
      now: NOW,
    });

    expect(outcome).toMatchObject({
      ok: false,
      code: "pending_tags_registration_failed",
      status: 503,
    });
    expect(await countRows(handle.client, "works", "slug = ?", ["p2-queue-write-fail"])).toBe(0);
  });

  it("rejects a stale expectedVersion with 409", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "published", version: 3 });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });

    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: publishPayload([owner.slug], { expectedVersion: 2 }),
      now: NOW,
    });
    expect(outcome).toMatchObject({ ok: false, code: "version_conflict", status: 409 });
    if (outcome.ok) return;
    expect(outcome.currentVersion).toBe(3);
  });

  it("rejects a pen name the caller does not own", async () => {
    const owner = await seedOwner();
    const stranger = await seedOwner();
    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([stranger.slug]),
      now: NOW,
    });
    expect(outcome).toMatchObject({ ok: false, code: "author_not_owned", status: 403 });
  });

  it("locks the slug after the first publication", async () => {
    const owner = await seedOwner();
    const first = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], { slug: "locked-slug" }),
      now: NOW,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: first.workId,
      payload: publishPayload([owner.slug], { slug: "changed-slug" }),
      now: NOW,
    });
    expect(second).toMatchObject({ ok: false, code: "slug_immutable", status: 409 });
    expect((await workRow(first.workId))["slug"]).toBe("locked-slug");
  });

  it("rejects a raw ULID as an explicit slug", async () => {
    const owner = await seedOwner();
    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], { slug: ULID }),
      now: NOW,
    });
    expect(outcome).toMatchObject({ ok: false, code: "invalid_input", status: 400 });
  });

  it("summarizes the complete ordered work when an editor submits only the middle chapter", async () => {
    const owner = await seedOwner();
    const editor = await seedUser(handle.client, { role: "admin", username: "staff-editor" });
    const chapter = (title: string, text: string) => ({
      title,
      contentHtml: "<p>" + text + "</p>",
      contentDocJson: null,
      visibility: "published" as const,
    });
    const created = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], {
        structureMode: "multi_chapter",
        chapters: [
          chapter("甲", "首篇"),
          chapter("乙", "旧文"),
          chapter("丙", "末篇段"),
          { ...chapter("丁", "未发表"), visibility: "draft" },
        ],
      }),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const original = created.result.chapters!;
    const edited = await publishWork(handle.client, {
      actorId: editor,
      existingWorkId: created.workId,
      payload: publishPayload([owner.slug], {
        structureMode: "multi_chapter",
        expectedVersion: created.result.version,
        chapters: [{ ...chapter("新版乙", "新的文稿"), id: original[1]!.id }],
      }),
    });
    expect(edited.ok).toBe(true);
    const work = (
      await handle.client.execute({
        sql: "SELECT word_count,toc_json,content_html FROM works WHERE id=?",
        args: [created.workId],
      })
    ).rows[0]!;
    expect(work["word_count"]).toBe(9);
    expect(work["content_html"]).toContain("首篇");
    expect(JSON.parse(String(work["toc_json"]))).toMatchObject([
      { title: "甲", chapterSlug: original[0]!.slug, wordCount: 2 },
      { title: "新版乙", chapterSlug: original[1]!.slug, wordCount: 4 },
      { title: "丙", chapterSlug: original[2]!.slug, wordCount: 3 },
    ]);
    const chapters = await handle.client.execute({
      sql: "SELECT id,slug,sort_order FROM work_chapters WHERE work_id=? ORDER BY sort_order",
      args: [created.workId],
    });
    expect(chapters.rows).toMatchObject(
      original.map(({ id, slug }, sort_order) => ({ id, slug, sort_order })),
    );
  });

  it("rejects duplicate chapter IDs before writing a mismatched TOC or word count", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, {
      visibility: "published",
      structureMode: "multi_chapter",
    });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const id = await seedChapter(handle.client, { workId, visibility: "published" });
    const chapter = {
      id,
      title: "甲",
      contentHtml: "<p>正文</p>",
      contentDocJson: null,
      visibility: "published" as const,
    };
    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: publishPayload([owner.slug], {
        structureMode: "multi_chapter",
        chapters: [chapter, chapter],
      }),
    });
    expect(outcome).toMatchObject({ ok: false, code: "invalid_input", status: 400 });
    const original = await handle.client.execute({
      sql: "SELECT version FROM works WHERE id=?",
      args: [workId],
    });
    expect(original.rows[0]?.["version"]).toBe(1);
  });

  it("requires a published chapter in multi_chapter mode (new and existing)", async () => {
    const owner = await seedOwner();
    const fresh = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], { structureMode: "multi_chapter" }),
      now: NOW,
    });
    expect(fresh).toMatchObject({ ok: false, code: "chapters_required", status: 400 });

    const workId = await seedWork(handle.client, {
      visibility: "draft",
      structureMode: "multi_chapter",
    });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const withoutChapter = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: publishPayload([owner.slug], { structureMode: "multi_chapter" }),
      now: NOW,
    });
    expect(withoutChapter).toMatchObject({ ok: false, code: "chapters_required", status: 400 });

    await seedChapter(handle.client, { workId, visibility: "published" });
    const withChapter = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: publishPayload([owner.slug], {
        structureMode: "multi_chapter",
        visibility: "published",
      }),
      now: NOW,
    });
    expect(withChapter.ok).toBe(true);
    if (!withChapter.ok) return;
    expect(withChapter.result.version).toBe(2);
    expect(withChapter.result.visibility).toBe("published");
  });

  it("records the first event submission only once", async () => {
    const owner = await seedOwner();
    const eventId = await seedEvent(handle.client, { slug: "first-event" });
    await seedTrack(handle.client, { eventId, slug: "main-track" });

    const first = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], { eventSlug: "first-event", trackSlug: "main-track" }),
      now: NOW,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.result.isFirstEventSubmission).toBe(true);
    expect(await countRows(handle.client, "event_submissions", "work_id = ?", [first.workId])).toBe(
      1,
    );

    const repeated = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: first.workId,
      payload: publishPayload([owner.slug], { eventSlug: "first-event" }),
      now: NOW,
    });
    expect(repeated.ok).toBe(true);
    if (!repeated.ok) return;
    expect(repeated.result.isFirstEventSubmission).toBe(false);
    expect(await countRows(handle.client, "event_submissions", "work_id = ?", [first.workId])).toBe(
      1,
    );
  });

  it("validates the event and its track", async () => {
    const owner = await seedOwner();
    const eventA = await seedEvent(handle.client, { slug: "event-a" });
    await seedTrack(handle.client, { eventId: eventA, slug: "track-a" });
    const eventB = await seedEvent(handle.client, { slug: "event-b" });
    const foreignTrack = await seedTrack(handle.client, { eventId: eventB, slug: "track-b" });

    const badTrack = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], { eventSlug: "event-a", trackSlug: "track-b" }),
      now: NOW,
    });
    expect(badTrack).toMatchObject({ ok: false, code: "track_not_found", status: 400 });
    expect(foreignTrack.length).toBeGreaterThan(0);

    const badEvent = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], { eventSlug: "missing-event" }),
      now: NOW,
    });
    expect(badEvent).toMatchObject({ ok: false, code: "event_not_found", status: 404 });
  });

  it("keeps 30 non-milestone revisions and every milestone", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "draft" });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });

    for (let index = 0; index < 35; index += 1) {
      const outcome = await publishWork(handle.client, {
        actorId: owner.userId,
        existingWorkId: workId,
        payload: publishPayload([owner.slug], { title: `第${index}版` }),
        now: new Date(Date.parse(P2_NOW) + index * 60_000),
      });
      expect(outcome.ok).toBe(true);
    }
    expect(
      await countRows(handle.client, "work_revisions", "work_id = ? AND is_milestone = 0", [
        workId,
      ]),
    ).toBe(30);

    const milestone = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: publishPayload([owner.slug], { title: "里程碑", isMilestone: true }),
      now: new Date(Date.parse(P2_NOW) + 36 * 60_000),
    });
    expect(milestone.ok).toBe(true);
    expect(
      await countRows(handle.client, "work_revisions", "work_id = ? AND is_milestone = 1", [
        workId,
      ]),
    ).toBe(1);
    expect(await countRows(handle.client, "work_revisions", "work_id = ?", [workId])).toBe(31);
  });

  it("deletes the merged whole-work draft", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "draft" });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const draft = await saveWorkDraft(handle.client, {
      actorId: owner.userId,
      workId,
      chapterId: null,
      baseVersion: 1,
      draftTitle: "待发布",
      draftDocJson: null,
      draftRawCss: "",
      draftSidenotesJson: "[]",
    });
    expect(draft.ok).toBe(true);

    const published = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: publishPayload([owner.slug]),
      now: NOW,
    });
    expect(published.ok).toBe(true);
    expect(await countRows(handle.client, "work_drafts", "work_id = ?", [workId])).toBe(0);
  });

  it("publishes new entries even when the legacy event retains a blind mode", async () => {
    const owner = await seedOwner();
    const eventId = await seedEvent(handle.client, {
      slug: "blind-event",
      status: "writing",
      blindReleaseMode: "at_deadline",
    });
    await seedTrack(handle.client, { eventId });

    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: publishPayload([owner.slug], { eventSlug: "blind-event" }),
      now: NOW,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.visibility).toBe("published");
    const row = await workRow(outcome.workId);
    expect(row["visibility"]).toBe("published");
    expect(row["initial_published_at"]).toBe(NOW.toISOString());
  });

  it("lets the owner republish external coauthors and preserves their blind metadata", async () => {
    const owner = await seedOwner();
    const coauthor = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "draft" });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId: owner.authorId,
      role: "owner",
      sortOrder: 0,
    });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId: coauthor.authorId,
      role: "coauthor",
      sortOrder: 1,
      postscript: "合著后记",
      stageAliasCode: "ALIAS-1",
      isRevealed: 0,
    });

    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: publishPayload([owner.slug, coauthor.slug]),
      now: NOW,
    });
    expect(outcome.ok).toBe(true);

    const credit = await single(
      handle.client,
      "SELECT * FROM work_authors WHERE work_id = ? AND author_id = ?",
      [workId, coauthor.authorId],
    );
    expect(credit?.["stage_alias_code"]).toBe("ALIAS-1");
    expect(credit?.["coauthor_postscript_md"]).toBe("合著后记");
    expect(credit?.["is_revealed"]).toBe(0);
    expect(credit?.["role"]).toBe("coauthor");

    const stranger = await seedOwner();
    const churn = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: publishPayload([owner.slug, coauthor.slug, stranger.slug]),
      now: NOW,
    });
    expect(churn).toMatchObject({ ok: false, code: "author_not_owned", status: 403 });
  });

  it("forbids authorship churn while the work is sealed", async () => {
    const owner = await seedOwner();
    const secondSlug = `second-${randomUUID().slice(0, 8)}`;
    await seedAuthor(handle.client, { slug: secondSlug, claimedByUserId: owner.userId });
    const workId = await seedWork(handle.client, {
      visibility: "submitted_sealed",
      initialPublishedAt: P2_NOW,
    });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });

    const churn = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: publishPayload([owner.slug, secondSlug]),
      now: NOW,
    });
    expect(churn).toMatchObject({ ok: false, code: "authors_immutable", status: 409 });

    const sameSet = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: publishPayload([owner.slug]),
      now: NOW,
    });
    expect(sameSet.ok).toBe(true);
    if (!sameSet.ok) return;
    expect(sameSet.result.visibility).toBe("submitted_sealed");
  });
});

describe("works withdraw", () => {
  async function seedPublished(owner: Owner) {
    const workId = await seedWork(handle.client, {
      visibility: "published",
      initialPublishedAt: P2_NOW,
      version: 1,
    });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const chapterId = await seedChapter(handle.client, { workId, visibility: "published" });
    return { workId, chapterId };
  }

  it("withdraws within the 15-minute window", async () => {
    const owner = await seedOwner();
    const { workId, chapterId } = await seedPublished(owner);
    const withdrawAt = new Date(Date.parse(P2_NOW) + 14 * 60_000);

    const outcome = await withdrawWork(handle.client, {
      actorId: owner.userId,
      workId,
      now: withdrawAt,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.visibility).toBe("draft");
    const row = await workRow(workId);
    expect(row["visibility"]).toBe("draft");
    expect(row["version"]).toBe(2);
    expect(row["needs_search_reindex"]).toBe(1);
    expect(row["content_updated_at"]).toBe(withdrawAt.toISOString());
    expect(
      await single(handle.client, "SELECT visibility FROM work_chapters WHERE id = ?", [chapterId]),
    ).toMatchObject({ visibility: "draft" });
    expect(outcome.cacheTags).toContain(cacheTag.work(outcome.workSlug));
    expect(outcome.cacheTags).toContain(cacheTag.author(owner.slug));
  });

  it("rolls back the withdrawal and returns 503 when the tag queue is full", async () => {
    const owner = await seedOwner();
    const { workId, chapterId } = await seedPublished(owner);
    const bulk = Array.from({ length: 2_000 }, (_, index) => `work:bulk-${index}`);
    await seedSiteSetting(handle.client, "cache.pending_tags", bulk);

    const outcome = await withdrawWork(handle.client, {
      actorId: owner.userId,
      workId,
      now: new Date(Date.parse(P2_NOW) + 60_000),
    });

    expect(outcome).toMatchObject({ ok: false, code: "pending_tags_capacity", status: 503 });
    expect((await workRow(workId))["visibility"]).toBe("published");
    expect(
      await single(handle.client, "SELECT visibility FROM work_chapters WHERE id = ?", [chapterId]),
    ).toMatchObject({ visibility: "published" });
    expect(await readSiteSetting(handle.client, "cache.pending_tags")).toEqual(bulk);
  });

  it("rejects a withdrawal after the window", async () => {
    const owner = await seedOwner();
    const { workId } = await seedPublished(owner);
    const outcome = await withdrawWork(handle.client, {
      actorId: owner.userId,
      workId,
      now: new Date(Date.parse(P2_NOW) + 15 * 60_000 + 1),
    });
    expect(outcome).toMatchObject({ ok: false, code: "withdraw_blocked", status: 409 });
  });

  it("rejects a withdrawal once a comment exists", async () => {
    const owner = await seedOwner();
    const { workId } = await seedPublished(owner);
    await seedComment(handle.client, { workId });
    const outcome = await withdrawWork(handle.client, {
      actorId: owner.userId,
      workId,
      now: new Date(Date.parse(P2_NOW) + 60_000),
    });
    expect(outcome).toMatchObject({ ok: false, code: "withdraw_blocked", status: 409 });
  });

  it("rejects a withdrawal once an event submission exists", async () => {
    const owner = await seedOwner();
    const { workId } = await seedPublished(owner);
    const eventId = await seedEvent(handle.client, { slug: "withdraw-event" });
    const trackId = await seedTrack(handle.client, { eventId });
    await seedSubmission(handle.client, { eventId, trackId, workId });
    const outcome = await withdrawWork(handle.client, {
      actorId: owner.userId,
      workId,
      now: new Date(Date.parse(P2_NOW) + 60_000),
    });
    expect(outcome).toMatchObject({ ok: false, code: "withdraw_blocked", status: 409 });
  });

  it("rejects a non-owner", async () => {
    const owner = await seedOwner();
    const outsider = await seedOwner();
    const { workId } = await seedPublished(owner);
    const outcome = await withdrawWork(handle.client, {
      actorId: outsider.userId,
      workId,
      now: new Date(Date.parse(P2_NOW) + 60_000),
    });
    expect(outcome).toMatchObject({ ok: false, code: "forbidden", status: 403 });
  });
});

describe("D22 take-down cascade", () => {
  interface CascadeSeed {
    readonly adminId: string;
    readonly owner: Owner;
    readonly workId: string;
    readonly eventId: string;
    readonly reviewId: string;
  }

  async function seedCascade(): Promise<CascadeSeed> {
    const adminId = await seedUser(handle.client, { role: "admin" });
    const owner = await seedOwner();
    const readerId = await seedUser(handle.client);
    const workId = await seedWork(handle.client, { slug: "take-down-work", version: 1 });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const chapterA = await seedChapter(handle.client, { workId, sortOrder: 0 });
    await seedChapter(handle.client, { workId, sortOrder: 1 });

    const eventId = await seedEvent(handle.client, { slug: "takedown-event" });
    const trackId = await seedTrack(handle.client, { eventId });
    const submissionId = await seedSubmission(handle.client, { eventId, trackId, workId });
    const reviewId = await seedReview(handle.client, { eventId, trackId, submissionId });

    await insertSearchDoc("work", workId, workId);
    await insertSearchDoc("work_chapter", chapterA, workId);
    await insertSearchDoc("review", reviewId, workId);
    const salonId = await seedSalonPost(handle.client, {
      userId: readerId,
      referencedWorkIds: [workId],
    });
    await insertSearchDoc("salon", salonId, workId);
    await seedAskboxItem(handle.client, {
      senderUserId: readerId,
      targetWorkId: workId,
      status: "answered_public",
    });

    return { adminId, owner, workId, eventId, reviewId };
  }

  it("downgrades every surface in one transaction", async () => {
    const seed = await seedCascade();
    await seedSiteSetting(handle.client, "clock.excluded_work_ids", []);

    const outcome = await takeDownWork(handle.client, {
      actorId: seed.adminId,
      workSlug: "take-down-work",
      now: NOW,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.excluded).toBe(true);
    expect(outcome.affected).toEqual({
      chapters: 2,
      searchDocs: 4,
      salonPosts: 1,
      askboxItems: 1,
    });
    const row = await workRow(seed.workId);
    expect(row["visibility"]).toBe("members_only");
    expect(row["version"]).toBe(2);
    expect(
      await countRows(
        handle.client,
        "work_chapters",
        "work_id = ? AND visibility = 'members_only'",
        [seed.workId],
      ),
    ).toBe(2);
    expect(
      await countRows(handle.client, "search_documents", "visibility_scope = 'members_only'"),
    ).toBe(4);
    expect(await countRows(handle.client, "salon_posts", "visibility = 'members_only'")).toBe(1);
    expect(await countRows(handle.client, "askbox_items", "status = 'answered_held'")).toBe(1);
    expect(await readSiteSetting(handle.client, "clock.excluded_work_ids")).toEqual([seed.workId]);

    const tags = outcome.cacheTags.map(String);
    expect(tags).toContain(cacheTag.work("take-down-work"));
    expect(tags).toContain(cacheTag.author(seed.owner.slug));
    expect(tags).toContain("events-index");
    expect(tags).toContain("salon");
    expect(tags).toContain(cacheTag.event("takedown-event"));
    expect(tags).toContain(cacheTag.reviews(seed.eventId));
    expect(outcome.cacheTags.every(isCacheTag)).toBe(true);
    expect(
      await countRows(handle.client, "search_documents", "doc_type = 'review' AND entity_id = ?", [
        seed.reviewId,
      ]),
    ).toBe(1);
  });

  it("keeps the tag queue bounded for a work with 2,100 public readers", async () => {
    const adminId = await seedUser(handle.client, { role: "admin" });
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { slug: "popular-work", version: 1 });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });

    await handle.client.execute({
      sql: `INSERT INTO users (id, username, password_hash, role, status, is_active, created_at)
            SELECT 'bulk-reader-' || n, 'bulk-reader-' || n, 'x', 'member', 'active', 1, ?
              FROM (WITH RECURSIVE seq(n) AS (
                      SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 2100
                    ) SELECT n FROM seq)`,
      args: [NOW],
    });
    await handle.client.execute({
      sql: `INSERT INTO authors (id, slug, display_name, bio_markdown, is_claimable,
                                 link_visibility, allow_robots_index, askbox_enabled,
                                 askbox_allow_anonymous, created_at)
            SELECT 'bulk-author-' || n, 'bulk-author-' || n, 'bulk-author-' || n, '',
                   1, 'public_grouped', 0, 1, 1, ?
              FROM (WITH RECURSIVE seq(n) AS (
                      SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 2100
                    ) SELECT n FROM seq)`,
      args: [NOW],
    });
    await handle.client.execute({
      sql: `INSERT INTO work_marks (id, user_id, author_id, target_type, target_id,
                                    liked, read_status, tags_json, short_memo, is_public, updated_at)
            SELECT 'bulk-mark-' || n, 'bulk-reader-' || n, 'bulk-author-' || n,
                   'work', ?, 0, 'done', '[]', '', 1, ?
              FROM (WITH RECURSIVE seq(n) AS (
                      SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 2100
                    ) SELECT n FROM seq)`,
      args: [workId, NOW],
    });

    const outcome = await takeDownWork(handle.client, {
      actorId: adminId,
      workSlug: "popular-work",
      now: NOW,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const tags = outcome.cacheTags.map(String);
    expect(tags).toContain(cacheTag.work("popular-work"));
    expect(tags).toContain(cacheTag.author(owner.slug));
    const queued = await loadPendingTags(handle.client);
    const overflow = await loadOverflowPendingTags(handle.client);
    expect(queued.length).toBeLessThanOrEqual(2_000);
    expect(queued).toContain(cacheTag.work("popular-work"));
    expect(overflow.length).toBeGreaterThan(0);
    expect([...queued, ...overflow]).toContain(cacheTag.author("bulk-author-1"));
    expect(await countRows(handle.client, "work_marks", "target_id = ?", [workId])).toBe(2100);
  });

  it("is idempotent and never duplicates the clock exclusion", async () => {
    const seed = await seedCascade();
    await seedSiteSetting(handle.client, "clock.excluded_work_ids", ["legacy-work"]);

    const first = await takeDownWork(handle.client, {
      actorId: seed.adminId,
      workSlug: "take-down-work",
      now: NOW,
    });
    expect(first.ok).toBe(true);
    expect(await readSiteSetting(handle.client, "clock.excluded_work_ids")).toEqual([
      "legacy-work",
      seed.workId,
    ]);

    const second = await takeDownWork(handle.client, {
      actorId: seed.adminId,
      workSlug: "take-down-work",
      now: NOW,
    });
    expect(second.ok).toBe(true);
    expect(await readSiteSetting(handle.client, "clock.excluded_work_ids")).toEqual([
      "legacy-work",
      seed.workId,
    ]);
    expect((await workRow(seed.workId))["version"]).toBe(3);
  });

  it("rejects non-admins and raw ULIDs", async () => {
    const seed = await seedCascade();
    const nonAdmin = await takeDownWork(handle.client, {
      actorId: seed.owner.userId,
      workSlug: "take-down-work",
      now: NOW,
    });
    expect(nonAdmin).toMatchObject({ ok: false, code: "forbidden", status: 403 });

    const ulid = await takeDownWork(handle.client, {
      actorId: seed.adminId,
      workSlug: ULID,
      now: NOW,
    });
    expect(ulid).toMatchObject({ ok: false, code: "invalid_input", status: 400 });
  });

  it("merges the required cache tags into the pending queue", async () => {
    const seed = await seedCascade();
    const outcome = await takeDownWork(handle.client, {
      actorId: seed.adminId,
      workSlug: "take-down-work",
      now: NOW,
    });
    expect(outcome.ok).toBe(true);

    const pending = await readSiteSetting(handle.client, "cache.pending_tags");
    expect(Array.isArray(pending)).toBe(true);
    if (!Array.isArray(pending)) return;
    const tags = pending.map(String);
    for (const expected of [
      "work:take-down-work",
      "home",
      "prologue",
      "search-facets",
      "wander",
      "feed",
      "reviews-index",
      "events-index",
      "salon",
      "event:takedown-event",
      cacheTag.reviews(seed.eventId),
      cacheTag.author(seed.owner.slug),
    ]) {
      expect(tags).toContain(expected);
    }
    expect(pending.every((tag) => typeof tag === "string" && isCacheTag(tag))).toBe(true);
  });
});

describe("write routes", () => {
  async function draftBody(workId: string): Promise<Record<string, unknown>> {
    return {
      workId,
      chapterId: null,
      baseVersion: 1,
      draftTitle: "路由草稿",
      draftDocJson: null,
      draftRawCss: "",
      draftSidenotesJson: "[]",
    };
  }

  function publishBody(authorSlugs: readonly string[]): Record<string, unknown> {
    return {
      title: "路由发布",
      contentDocJson: null,
      contentHtml: "<p>路由正文</p>",
      typographyConfig: typography(),
      visibility: "published",
      authorSlugs: [...authorSlugs],
    };
  }

  it("rejects anonymous draft writes with 401 and private no-store", async () => {
    const response = await draftRoute(
      jsonRequest(`${BASE}/api/desk/works/whatever/draft`, {}),
      routeContext({ id: "whatever" }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("saves a draft for the authenticated owner", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "draft" });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const headers = await coffeeHeaders(owner.userId);

    const response = await draftRoute(
      jsonRequest(`${BASE}/api/desk/works/${workId}/draft`, await draftBody(workId), { headers }),
      routeContext({ id: workId }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["ok"]).toBe(true);
    expect(typeof body["draftId"]).toBe("string");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await countRows(handle.client, "work_drafts", "work_id = ?", [workId])).toBe(1);
  });

  it("publishes a new work through the 'new' path", async () => {
    const owner = await seedOwner();
    const headers = await coffeeHeaders(owner.userId);

    const response = await publishRoute(
      jsonRequest(`${BASE}/api/desk/works/new/publish`, publishBody([owner.slug]), { headers }),
      routeContext({ id: "new" }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["ok"]).toBe(true);
    expect(body["version"]).toBe(1);
    expect(body["visibility"]).toBe("published");
    expect(Array.isArray(body["cssWarnings"])).toBe(true);
    expect(Array.isArray(body["cacheTags"])).toBe(true);
    expect(await countRows(handle.client, "works", "id = ?", [String(body["workId"])])).toBe(1);
  });

  it("requires the editor version for existing-work publishes and keeps CAS", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, { visibility: "draft" });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const headers = await coffeeHeaders(owner.userId);
    const url = `${BASE}/api/desk/works/${workId}/publish`;

    const missing = await publishRoute(
      jsonRequest(url, publishBody([owner.slug]), { headers }),
      routeContext({ id: workId }),
    );
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: "expected_version_required" });
    expect((await workRow(workId))["visibility"]).toBe("draft");

    const ok = await publishRoute(
      jsonRequest(url, { ...publishBody([owner.slug]), expectedVersion: 1 }, { headers }),
      routeContext({ id: workId }),
    );
    expect(ok.status).toBe(200);
    expect((await ok.json())["version"]).toBe(2);

    const stale = await publishRoute(
      jsonRequest(url, { ...publishBody([owner.slug]), expectedVersion: 1 }, { headers }),
      routeContext({ id: workId }),
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "version_conflict", currentVersion: 2 });
  });

  it("rejects a publish route call with a foreign pen name", async () => {
    const owner = await seedOwner();
    const stranger = await seedOwner();
    const headers = await coffeeHeaders(owner.userId);
    const response = await publishRoute(
      jsonRequest(`${BASE}/api/desk/works/new/publish`, publishBody([stranger.slug]), { headers }),
      routeContext({ id: "new" }),
    );
    expect(response.status).toBe(403);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["error"]).toBe("author_not_owned");
  });

  it("returns a private no-store 503 when publish cannot queue its tags", async () => {
    const owner = await seedOwner();
    const headers = await coffeeHeaders(owner.userId);
    const bulk = Array.from({ length: 2_000 }, (_, index) => `work:bulk-${index}`);
    await seedSiteSetting(handle.client, "cache.pending_tags", bulk);

    const response = await publishRoute(
      jsonRequest(`${BASE}/api/desk/works/new/publish`, publishBody([owner.slug]), { headers }),
      routeContext({ id: "new" }),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toMatchObject({ error: "pending_tags_capacity" });
    expect(await countRows(handle.client, "works", "slug = ?", ["路由发布"])).toBe(0);
    expect(await readSiteSetting(handle.client, "cache.pending_tags")).toEqual(bulk);
  });

  it("withdraws a freshly published work through the route", async () => {
    const owner = await seedOwner();
    const workId = await seedWork(handle.client, {
      visibility: "published",
      initialPublishedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const headers = await coffeeHeaders(owner.userId);

    const response = await withdrawRoute(
      jsonRequest(`${BASE}/api/desk/works/${workId}/withdraw`, {}, { headers }),
      routeContext({ id: workId }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["visibility"]).toBe("draft");
    expect((await workRow(workId))["visibility"]).toBe("draft");
  });

  it("rejects a non-admin take-down route call", async () => {
    const member = await seedOwner();
    const workId = await seedWork(handle.client, { slug: "route-takedown" });
    const headers = await coffeeHeaders(member.userId);
    const response = await takeDownRoute(
      jsonRequest(`${BASE}/api/admin/works/${workId}/take-down`, {}, { headers }),
      routeContext({ slug: "route-takedown" }),
    );
    expect(response.status).toBe(403);
  });

  it("takes a work down for an admin and never crashes on cache invalidation", async () => {
    const admin = await seedOwner("admin");
    const workId = await seedWork(handle.client, { slug: "route-takedown" });
    const headers = await coffeeHeaders(admin.userId);

    const response = await takeDownRoute(
      jsonRequest(`${BASE}/api/admin/works/route-takedown/take-down`, {}, { headers }),
      routeContext({ slug: "route-takedown" }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["excluded"]).toBe(true);
    expect(typeof body["affected"]).toBe("object");
    expect(Array.isArray(body["cacheTags"])).toBe(true);
    expect((await workRow(workId))["visibility"]).toBe("members_only");
    expect(await readSiteSetting(handle.client, "clock.excluded_work_ids")).toEqual([workId]);
  });

  it("parks invalidation in overflow when the durable queue is already full", async () => {
    const admin = await seedOwner("admin");
    const workId = await seedWork(handle.client, { slug: "route-takedown" });
    const headers = await coffeeHeaders(admin.userId);
    const bulk = Array.from({ length: 2_000 }, (_, index) => `work:bulk-${index}`);
    await seedSiteSetting(handle.client, "cache.pending_tags", bulk);

    const response = await takeDownRoute(
      jsonRequest(`${BASE}/api/admin/works/route-takedown/take-down`, {}, { headers }),
      routeContext({ slug: "route-takedown" }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private");
    expect((await workRow(workId))["visibility"]).toBe("members_only");
    expect(await readSiteSetting(handle.client, "cache.pending_tags")).toEqual(bulk);
    expect(await loadOverflowPendingTags(handle.client)).toEqual(
      expect.arrayContaining([cacheTag.work("route-takedown")]),
    );
  });

  it("rejects a ULID slug on the take-down route", async () => {
    const admin = await seedOwner("admin");
    const headers = await coffeeHeaders(admin.userId);
    const response = await takeDownRoute(
      jsonRequest(`${BASE}/api/admin/works/${ULID}/take-down`, {}, { headers }),
      routeContext({ slug: ULID }),
    );
    expect(response.status).toBe(400);
  });
});
