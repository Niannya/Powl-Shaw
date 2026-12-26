import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runImportWorks } from "../apps/web/scripts/import-bundle.ts";
import { runVerifyMigration } from "../apps/web/scripts/verify-migration.ts";
import { searchPublicGroups } from "../apps/web/src/server/queries/search.ts";
import { LocalStorageProvider } from "../apps/web/src/server/storage/index.ts";
import {
  SENTENCE_SENTINEL,
  buildSegmentedColumns,
} from "../apps/web/src/lib/server/search-segmenter.ts";
import { createP2Database, P2_NOW } from "./helpers/p2-db.ts";
import type { BundleManifest } from "../tools/legacy-migration/src/types.ts";

const ID = {
  event: "0evtlegacyeditionten00001",
  literaryTrack: "0trklegacyliterary0000001",
  fantasyTrack: "0trklegacyfantasy00000001",
  authorOwner: "0autlegacyowner0000000001",
  authorEditor: "0autlegacyeditor000000001",
  workOne: "0wrklegacyworkone000000001",
  workTwo: "0wrklegacyworktwo000000002",
  workThree: "0wrklegacyworkthree000000003",
  workAuthorOne: "0wallegacyworkauthor00001",
  workAuthorTwo: "0wallegacyworkauthor00002",
  submission: "0sbmlegacysubmission000001",
  comment: "0cmtlegacycomment0000000001",
  salonPost: "0slplegacysalonpost00000001",
  media: "0medlegacymedia00000000001",
  systemUser: "legacy_site_archive_user",
} as const;

const MEDIA_BYTES = Buffer.from("89504e470d0a1a0a-powlshaw-legacy-media", "utf8");
const MEDIA_SHA = createHash("sha256").update(MEDIA_BYTES).digest("hex");

function buildManifest(): BundleManifest {
  return {
    version: 1,
    generatedAt: P2_NOW,
    sourceRootHash: "fixture-source-root-hash",
    inventory: [
      {
        sourceId: "10.第十届破晓/第十届破晓新月一轮正赛/正赛作品.docx",
        edition: 10,
        roundCode: "第一轮",
        trackHint: "正赛",
        extension: ".docx",
        byteSize: 1024,
        sha256: "a".repeat(64),
        skipReason: null,
      },
    ],
    events: [
      {
        id: ID.event,
        legacySourceId: "10.第十届破晓",
        slug: "legacy-10",
        title: "第十届破晓",
        category: "powlshaw_main",
        editionNumber: 10,
        roundCode: "第一轮",
        parentEventId: null,
        status: "archived",
        sortOrder: 10,
        manifestoMarkdown: "",
        tracks: [
          {
            id: ID.literaryTrack,
            slug: "literary",
            name: "文学组",
            trackVariant: "literary",
            isOutOfCompBucket: false,
            isTeaRoom: false,
            sortOrder: 0,
          },
          {
            id: ID.fantasyTrack,
            slug: "fantasy",
            name: "奇幻组",
            trackVariant: "fantasy",
            isOutOfCompBucket: false,
            isTeaRoom: false,
            sortOrder: 1,
          },
        ],
      },
    ],
    authors: [
      {
        id: ID.authorOwner,
        legacySourceId: "authors/佚名",
        slug: "legacy-a-owner",
        displayName: "佚名",
        isClaimable: false,
        linkVisibility: "strictly_isolated",
      },
      {
        id: ID.authorEditor,
        legacySourceId: "authors/破晓编辑室",
        slug: "legacy-a-editor",
        displayName: "破晓编辑室",
        isClaimable: false,
        linkVisibility: "strictly_isolated",
      },
    ],
    works: [
      {
        id: ID.workOne,
        legacySourceId: "10.第十届破晓/正赛/第一篇.docx",
        eventId: ID.event,
        trackId: ID.literaryTrack,
        slug: "legacy-10-work-one",
        title: "第一篇",
        subtitleHook: "风从海上吹来",
        contentHtmlPath: `html/${ID.workOne}.html`,
        plainText: "第一篇 正文",
        wordCount: 1200,
        layoutPreset: "classic_book",
        structureMode: "single",
        visibility: "published",
        allowRobotsIndex: 0,
        motifTag: "",
        publishedYearMonth: "2020-07",
        mediaSourceIds: [ID.media],
      },
      {
        id: ID.workTwo,
        legacySourceId: "10.第十届破晓/正赛/第二篇.docx",
        eventId: ID.event,
        trackId: ID.fantasyTrack,
        slug: "legacy-10-work-two",
        title: "第二篇",
        subtitleHook: "",
        contentHtmlPath: `html/${ID.workTwo}.html`,
        plainText: "",
        wordCount: 800,
        layoutPreset: "pdf_spread",
        structureMode: "single",
        visibility: "published",
        allowRobotsIndex: 0,
        motifTag: "",
        publishedYearMonth: "2020-08",
        mediaSourceIds: [],
      },
    ],
    workAuthors: [
      {
        id: ID.workAuthorOne,
        workId: ID.workOne,
        authorId: ID.authorOwner,
        sortOrder: 0,
        role: "owner",
        isRevealed: true,
      },
      {
        id: ID.workAuthorTwo,
        workId: ID.workTwo,
        authorId: ID.authorOwner,
        sortOrder: 0,
        role: "owner",
        isRevealed: true,
      },
    ],
    submissions: [
      {
        id: ID.submission,
        eventId: ID.event,
        trackId: ID.literaryTrack,
        workId: ID.workOne,
        initialSubmittedAt: "2020-07-01T00:00:00.000Z",
        advancementStatus: "finalist",
        sortOrder: 0,
      },
    ],
    comments: [
      {
        id: ID.comment,
        legacySourceId: "comments/1",
        workId: ID.workOne,
        displayName: "旧读者",
        contentHtml: "<p>好故事。</p>",
        createdAt: "2020-08-01T00:00:00.000Z",
      },
    ],
    salonPosts: [
      {
        id: ID.salonPost,
        legacySourceId: "articles/9",
        channel: "threads",
        title: "旧站公告",
        bodyMarkdown: "旧站公告正文",
        bodyHtml: `<p>旧站公告正文</p><script>alert("xss")</script>`,
        displayName: "破晓编辑室",
        referencedWorkIdsJson: "[]",
        visibility: "public",
        createdAt: "2020-09-01T00:00:00.000Z",
        publishedAt: "2020-09-01T00:00:00.000Z",
      },
    ],
    redirects: [{ oldPath: "/?p=12", newPath: "/salon/threads/legacy-9", statusCode: 301 }],
    media: [
      {
        id: ID.media,
        legacySourceId: "10.第十届破晓/图.png",
        ownerType: "work",
        ownerId: ID.workOne,
        fileName: "0b3d9f0e-1d3a-4c6b-9f2e-1a2b3c4d5e6f.png",
        storageKey: "cas/work/1/0b3d9f0e-1d3a-4c6b-9f2e-1a2b3c4d5e6f.png",
        mimeType: "image/png",
        byteSize: MEDIA_BYTES.byteLength,
        sha256: MEDIA_SHA,
        scope: "published",
        isBright: false,
        bundlePath: `media/${MEDIA_SHA}.png`,
      },
    ],
    literaryClock: [
      {
        workId: ID.workOne,
        workSlug: "legacy-10-work-one",
        workTitle: "第一篇",
        authorDisplayText: "佚名",
        quoteBefore: "他说",
        matchedTimePhrase: "九点一刻",
        quoteAfter: "才回家",
        time: "09:15",
      },
    ],
    pii: { highRiskFindings: 0, lowRiskMasked: 0, findings: [] },
    skipped: [
      { sourceId: "9.第九届破晓/怪胎.xlsx", reason: "word_frequency_sheet" },
      { sourceId: "10.第十届破晓/~$锁文件.xlsx", reason: "lock_file" },
    ],
  };
}

/** A three-work bundle so deleting the highest-rowid document makes the next insert
 *  reuse that freed rowid — the exact condition where a stale FTS row could be adopted. */
function withThirdWork(manifest: BundleManifest): BundleManifest {
  const template = manifest.works[1];
  if (template === undefined) throw new Error("fixture_missing_second_work");
  return {
    ...manifest,
    works: [
      ...manifest.works,
      {
        ...template,
        id: ID.workThree,
        legacySourceId: "10.第十届破晓/正赛/第三篇.docx",
        slug: "legacy-10-work-three",
        title: "第三篇",
        contentHtmlPath: `html/${ID.workThree}.html`,
        plainText: "第三篇 正文",
        publishedYearMonth: "2020-09",
        mediaSourceIds: [],
      },
    ],
  };
}

interface Fixture {
  readonly root: string;
  readonly bundleDir: string;
  readonly storageRoot: string;
  readonly storage: LocalStorageProvider;
}

async function createFixture(manifest: BundleManifest): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "powlshaw-p3-import-"));
  const bundleDir = join(root, "bundle");
  const storageRoot = join(root, "storage");
  await mkdir(join(bundleDir, "html"), { recursive: true });
  await mkdir(join(bundleDir, "media"), { recursive: true });
  await mkdir(storageRoot, { recursive: true });
  await writeFile(join(bundleDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  for (const work of manifest.works) {
    const body =
      work.id === ID.workOne
        ? `<p>${work.title} 正文</p><script>alert("xss")</script><img src=x onerror=alert(1)>`
        : `<p>${work.title} 正文</p>`;
    await writeFile(join(bundleDir, work.contentHtmlPath), body, "utf8");
  }
  for (const media of manifest.media) {
    await writeFile(join(bundleDir, media.bundlePath), MEDIA_BYTES);
  }
  return {
    root,
    bundleDir,
    storageRoot,
    storage: new LocalStorageProvider(storageRoot, "test-storage-secret"),
  };
}

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("P3 import-bundle --phase=works", () => {
  it("imports every manifest row and is idempotent across two runs", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();

    const first = await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });
    expect(first.inserted["works"]).toBe(2);
    expect(first.inserted["events"]).toBe(1);
    expect(first.inserted["event_tracks"]).toBe(2);
    expect(first.inserted["media_assets"]).toBe(1);
    expect(first.inserted["salon_posts"]).toBe(1);

    const storedWork = await client.execute({
      sql: "SELECT content_html, attachment_keys_json FROM works WHERE id = ?",
      args: [ID.workOne],
    });
    const workHtml = String(storedWork.rows[0]?.content_html ?? "");
    expect(workHtml).toContain("正文");
    expect(workHtml).not.toContain("<script");
    expect(workHtml).not.toContain("onerror");
    expect(JSON.parse(String(storedWork.rows[0]?.attachment_keys_json ?? "[]"))).toEqual([
      "0b3d9f0e-1d3a-4c6b-9f2e-1a2b3c4d5e6f.png",
    ]);
    const storedSalon = await client.execute({
      sql: "SELECT body_html FROM salon_posts LIMIT 1",
      args: [],
    });
    const salonHtml = String(storedSalon.rows[0]?.body_html ?? "");
    expect(salonHtml).toContain("旧站公告正文");
    expect(salonHtml).not.toContain("<script");
    const indexed = await client.execute({
      sql: "SELECT COUNT(*) AS count FROM search_documents WHERE doc_type = 'work' AND visibility_scope = 'public'",
      args: [],
    });
    expect(Number(indexed.rows[0]?.count ?? 0)).toBe(2);

    const searchResult = await searchPublicGroups(client, null, "第一篇");
    expect(searchResult.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-one");

    await client.execute({
      sql: "UPDATE search_documents SET visibility_scope = 'published' WHERE entity_id = ?",
      args: [ID.workOne],
    });
    const invalidScopeVerify = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    expect(invalidScopeVerify.checks.find(({ name }) => name === "search_index_complete")?.ok).toBe(
      false,
    );

    await client.execute({
      sql: "UPDATE works SET attachment_keys_json = ? WHERE id = ?",
      args: [JSON.stringify(["operator-managed.pdf"]), ID.workOne],
    });
    const second = await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });
    expect(second.inserted["works"]).toBe(0);
    expect(second.inserted["events"]).toBe(0);
    expect(second.inserted["media_assets"]).toBe(0);
    expect(second.skipped["works"]).toBe(2);
    const repairedScope = await client.execute({
      sql: "SELECT visibility_scope FROM search_documents WHERE entity_id = ?",
      args: [ID.workOne],
    });
    expect(repairedScope.rows[0]?.visibility_scope).toBe("public");
    const operatorAttachment = await client.execute({
      sql: "SELECT attachment_keys_json FROM works WHERE id = ?",
      args: [ID.workOne],
    });
    expect(JSON.parse(String(operatorAttachment.rows[0]?.attachment_keys_json ?? "[]"))).toEqual([
      "operator-managed.pdf",
    ]);

    const verify = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    const failed = verify.checks.filter((check) => !check.ok);
    expect(failed).toEqual([]);
    expect(verify.ok).toBe(true);

    // A manifest slug already owned by an operator row must skip only that one work: the
    // loop used to `return`, silently dropping every later manifest work. The first work
    // below collides (the row is skipped by `INSERT OR IGNORE`), the second is normal and
    // must still import, index and stay searchable.
    const laterId = "0wrklegacyworklater00000004";
    const baseManifest = buildManifest();
    const [baseOne, baseTwo] = baseManifest.works;
    if (baseOne === undefined || baseTwo === undefined) throw new Error("fixture_missing_work");
    const collisionManifest: BundleManifest = {
      ...baseManifest,
      works: [
        {
          ...baseTwo,
          id: ID.workThree,
          slug: "legacy-10-work-two",
          title: "冲突作品",
          contentHtmlPath: `html/${ID.workThree}.html`,
          plainText: "冲突作品 正文",
          mediaSourceIds: [],
        },
        {
          ...baseOne,
          id: laterId,
          slug: "legacy-10-work-later",
          title: "后续作品",
          contentHtmlPath: `html/${laterId}.html`,
          plainText: "后续作品 正文",
          mediaSourceIds: [],
        },
      ],
      workAuthors: [],
      submissions: [],
      comments: [],
      media: [],
      literaryClock: [],
    };
    const collisionFixture = await createFixture(collisionManifest);
    cleanup.push(collisionFixture.root);
    const collisionDb = await createP2Database();
    await collisionDb.client.execute({
      sql: `INSERT INTO works
              (id, slug, title, subtitle_hook, structure_mode, content_html, word_count,
               layout_preset, visibility, allow_robots_index, motif_tag,
               initial_published_at, content_updated_at, created_at)
            VALUES (?, ?, ?, '', 'single', ?, 10, 'classic_book', 'published', 0, '',
                    ?, ?, ?)`,
      args: [
        "0wrkoperatorownslugu0001",
        "legacy-10-work-two",
        "运营自建作品",
        "<p>运营自建作品正文</p>",
        P2_NOW,
        P2_NOW,
        P2_NOW,
      ],
    });
    const collision = await runImportWorks({
      client: collisionDb.client,
      storage: collisionFixture.storage,
      bundleDir: collisionFixture.bundleDir,
      nowIso: P2_NOW,
    });
    expect(collision.skipped["works"]).toBe(1);
    expect(collision.inserted["works"]).toBe(1);
    const laterIndex = await collisionDb.client.execute({
      sql: `SELECT sd.visibility_scope, f.title_seg_tokens
              FROM works w
              JOIN search_documents sd ON sd.doc_type = 'work' AND sd.entity_id = w.id
              JOIN search_documents_fts f ON f.rowid = sd.rowid
             WHERE w.id = ?`,
      args: [laterId],
    });
    expect(laterIndex.rows).toHaveLength(1);
    expect(laterIndex.rows[0]?.visibility_scope).toBe("public");
    expect(String(laterIndex.rows[0]?.title_seg_tokens ?? "").length).toBeGreaterThan(0);
    const laterHits = await searchPublicGroups(collisionDb.client, null, "后续作品");
    expect(laterHits.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-later");
    const operatorRow = await collisionDb.client.execute({
      sql: "SELECT title FROM works WHERE slug = ?",
      args: ["legacy-10-work-two"],
    });
    expect(operatorRow.rows[0]?.title).toBe("运营自建作品");
  });

  it("backfills search documents and FTS rows for a legacy database that imported works without an index", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();

    await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });
    // The pre-fix importer wrote `works` but skipped the search index entirely.
    await client.execute("DELETE FROM search_documents_fts");
    await client.execute("DELETE FROM search_documents");

    const before = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    expect(before.checks.find(({ name }) => name === "search_index_complete")?.ok).toBe(false);

    const rerun = await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });
    expect(rerun.inserted["works"]).toBe(0);
    expect(rerun.skipped["works"]).toBe(manifest.works.length);

    const documents = await client.execute({
      sql: `SELECT rowid, entity_id, related_work_id, visibility_scope, is_spoiler_zone
              FROM search_documents WHERE doc_type = 'work' ORDER BY entity_id ASC`,
      args: [],
    });
    expect(documents.rows).toHaveLength(manifest.works.length);
    for (const row of documents.rows) {
      expect(row.related_work_id).toBeNull();
      expect(row.visibility_scope).toBe("public");
      expect(Number(row.is_spoiler_zone)).toBe(0);
      expect(Number(row.rowid)).toBeGreaterThan(0);
    }

    const indexed = await client.execute({
      sql: `SELECT sd.rowid AS doc_rowid, f.rowid AS fts_rowid,
                   f.title_seg_tokens, f.title_bigram_tokens,
                   f.body_seg_tokens, f.body_bigram_tokens
              FROM search_documents sd
              JOIN search_documents_fts f ON f.rowid = sd.rowid
             WHERE sd.doc_type = 'work'
             ORDER BY sd.entity_id ASC`,
      args: [],
    });
    expect(indexed.rows).toHaveLength(manifest.works.length);
    for (const row of indexed.rows) {
      expect(Number(row.fts_rowid)).toBe(Number(row.doc_rowid));
      const tokens = [
        row.title_seg_tokens,
        row.title_bigram_tokens,
        row.body_seg_tokens,
        row.body_bigram_tokens,
      ].map((value) => String(value ?? ""));
      expect(tokens.some((value) => value.length > 0)).toBe(true);
    }

    const titleHits = await searchPublicGroups(client, null, "第一篇");
    expect(titleHits.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-one");
    const bodyHits = await searchPublicGroups(client, null, "正文");
    expect(bodyHits.works.map((hit) => hit.href).sort()).toEqual([
      "/works/legacy-10-work-one",
      "/works/legacy-10-work-two",
    ]);

    const after = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    expect(after.checks.find(({ name }) => name === "search_index_complete")?.ok).toBe(true);
    expect(after.checks.filter((check) => !check.ok)).toEqual([]);
    expect(after.ok).toBe(true);
  });

  it("counts only indexable work visibilities when gating search documents", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();

    await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });

    // t4 semantics: narrowing a work to draft deletes its document and FTS rows.
    await client.execute({
      sql: "UPDATE works SET visibility = 'draft' WHERE id = ?",
      args: [ID.workOne],
    });
    await client.execute({
      sql: `DELETE FROM search_documents_fts
             WHERE rowid IN (SELECT rowid FROM search_documents
                              WHERE doc_type = 'work' AND entity_id = ?)`,
      args: [ID.workOne],
    });
    await client.execute({
      sql: "DELETE FROM search_documents WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workOne],
    });

    const drafted = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    const draftedCheck = drafted.checks.find(({ name }) => name === "search_index_complete");
    expect(draftedCheck?.ok).toBe(true);
    expect(draftedCheck?.detail).toContain("1/1 indexable work documents");

    // Re-publishing without rebuilding the index must still fail the gate.
    await client.execute({
      sql: "UPDATE works SET visibility = 'published' WHERE id = ?",
      args: [ID.workOne],
    });
    const republished = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    const republishedCheck = republished.checks.find(
      ({ name }) => name === "search_index_complete",
    );
    expect(republishedCheck?.ok).toBe(false);
    expect(republishedCheck?.detail).toContain("indexable_works=2");
  });

  it("validates search document scope against each work and rejects residual drafts", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();

    const importOptions = {
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    };
    const verifyOptions = { client, storage: fixture.storage, bundleDir: fixture.bundleDir };
    await runImportWorks(importOptions);

    const searchCheck = async () => {
      const verification = await runVerifyMigration(verifyOptions);
      return {
        verifyOk: verification.ok,
        check: verification.checks.find(({ name }) => name === "search_index_complete"),
      };
    };

    // Two healthy published works stay green.
    const healthy = await searchCheck();
    expect(healthy.check?.ok).toBe(true);
    expect(healthy.verifyOk).toBe(true);

    // A published work whose document is mislabelled members_only must fail.
    await client.execute({
      sql: "UPDATE search_documents SET visibility_scope = 'members_only' WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workTwo],
    });
    const misScoped = await searchCheck();
    expect(misScoped.check?.ok).toBe(false);
    expect(misScoped.verifyOk).toBe(false);
    expect(misScoped.check?.detail).toContain("mis_scope=1");

    await client.execute({
      sql: "UPDATE search_documents SET visibility_scope = 'public' WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workTwo],
    });

    // A published work missing its document must fail even when the other is healthy.
    await client.execute({
      sql: `DELETE FROM search_documents_fts
             WHERE rowid IN (SELECT rowid FROM search_documents
                              WHERE doc_type = 'work' AND entity_id = ?)`,
      args: [ID.workOne],
    });
    await client.execute({
      sql: "DELETE FROM search_documents WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workOne],
    });
    const missing = await searchCheck();
    expect(missing.check?.ok).toBe(false);
    expect(missing.verifyOk).toBe(false);
    expect(missing.check?.detail).toContain("missing_scope=1");

    // Re-import repairs the missing document and the gate returns green.
    await runImportWorks(importOptions);
    const repaired = await searchCheck();
    expect(repaired.check?.ok).toBe(true);

    // A narrowed draft that keeps its old work document must fail as residual.
    await client.execute({
      sql: "UPDATE works SET visibility = 'draft' WHERE id = ?",
      args: [ID.workTwo],
    });
    const residual = await searchCheck();
    expect(residual.check?.ok).toBe(false);
    expect(residual.verifyOk).toBe(false);
    expect(residual.check?.detail).toContain("residual_scope=1");

    // A work legitimately narrowed to members_only, with its document carrying the
    // same scope, is covered — the per-work gate must not over-block operator scopes.
    await client.execute({
      sql: "UPDATE works SET visibility = 'members_only' WHERE id = ?",
      args: [ID.workTwo],
    });
    await client.execute({
      sql: "UPDATE search_documents SET visibility_scope = 'members_only' WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workTwo],
    });
    const membersCovered = await searchCheck();
    expect(membersCovered.check?.ok).toBe(true);
  });

  it("preserves canonical rows and operator scopes while backfilling only missing index rows", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });

    const docOne = await client.execute({
      sql: `SELECT rowid, updated_at FROM search_documents WHERE doc_type = 'work' AND entity_id = ?`,
      args: [ID.workOne],
    });
    const oneRowid = Number(docOne.rows[0]?.rowid);
    const oneUpdatedAt = String(docOne.rows[0]?.updated_at);
    const ftsOne = await client.execute({
      sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts WHERE rowid = ?`,
      args: [oneRowid],
    });
    expect(ftsOne.rows).toHaveLength(1);

    // Operator narrows work two to members_only; its FTS row is lost separately.
    await client.execute({
      sql: `UPDATE search_documents SET visibility_scope = 'members_only', updated_at = ?
             WHERE doc_type = 'work' AND entity_id = ?`,
      args: ["2026-12-02T00:00:00.000Z", ID.workTwo],
    });
    const docTwo = await client.execute({
      sql: `SELECT rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = ?`,
      args: [ID.workTwo],
    });
    const twoRowid = Number(docTwo.rows[0]?.rowid);
    await client.execute({
      sql: "DELETE FROM search_documents_fts WHERE rowid = ?",
      args: [twoRowid],
    });

    await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });

    // The valid public row and its FTS row survive untouched (same rowid/updated_at/tokens).
    const afterOne = await client.execute({
      sql: `SELECT rowid, updated_at, visibility_scope FROM search_documents WHERE entity_id = ?`,
      args: [ID.workOne],
    });
    expect(afterOne.rows).toHaveLength(1);
    expect(Number(afterOne.rows[0]?.rowid)).toBe(oneRowid);
    expect(afterOne.rows[0]?.updated_at).toBe(oneUpdatedAt);
    expect(afterOne.rows[0]?.visibility_scope).toBe("public");
    const afterFtsOne = await client.execute({
      sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts WHERE rowid = ?`,
      args: [oneRowid],
    });
    expect(afterFtsOne.rows).toHaveLength(1);
    expect(afterFtsOne.rows[0]).toEqual(ftsOne.rows[0]);

    // The operator's non-canonical scope is never silently rewritten.
    const afterTwo = await client.execute({
      sql: `SELECT rowid, updated_at, visibility_scope FROM search_documents WHERE entity_id = ?`,
      args: [ID.workTwo],
    });
    expect(afterTwo.rows).toHaveLength(1);
    expect(Number(afterTwo.rows[0]?.rowid)).toBe(twoRowid);
    expect(afterTwo.rows[0]?.visibility_scope).toBe("members_only");
    expect(afterTwo.rows[0]?.updated_at).toBe("2026-12-02T00:00:00.000Z");

    // Only the missing FTS row is filled in, still aligned to the same rowid.
    const afterFtsTwo = await client.execute({
      sql: `SELECT rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts WHERE rowid = ?`,
      args: [twoRowid],
    });
    expect(afterFtsTwo.rows).toHaveLength(1);
    const tokens = [
      afterFtsTwo.rows[0]?.title_seg_tokens,
      afterFtsTwo.rows[0]?.title_bigram_tokens,
      afterFtsTwo.rows[0]?.body_seg_tokens,
      afterFtsTwo.rows[0]?.body_bigram_tokens,
    ].map((value) => String(value ?? ""));
    expect(tokens.some((value) => value.length > 0)).toBe(true);

    const counts = await client.execute({
      sql: `SELECT COUNT(*) AS docs,
                   (SELECT COUNT(*) FROM search_documents_fts) AS fts
              FROM search_documents`,
      args: [],
    });
    expect(Number(counts.rows[0]?.docs)).toBe(manifest.works.length);
    expect(Number(counts.rows[0]?.fts)).toBe(manifest.works.length);

    // The operator's out-of-band scope edit is preserved verbatim by the importer,
    // but the verification gate must flag it: a published work whose document is
    // not public is exactly the T8-01 blind spot that an aggregate count missed.
    const verification = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    const indexCheck = verification.checks.find(({ name }) => name === "search_index_complete");
    expect(indexCheck?.ok).toBe(false);
    expect(indexCheck?.detail).toContain("mis_scope=1");
    expect(verification.ok).toBe(false);
  });

  it("indexes the real legacy manifest shape that omits plainText by falling back to sanitized html", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    // The real p3-migration bundle predates `plainText`: strip it from the manifest JSON
    // so the importer must derive searchable text from the sanitized content HTML.
    const manifestPath = join(fixture.bundleDir, "manifest.json");
    const legacy = JSON.parse(await readFile(manifestPath, "utf8")) as {
      works: Array<Record<string, unknown>>;
    };
    for (const work of legacy.works) delete work["plainText"];
    await writeFile(manifestPath, JSON.stringify(legacy), "utf8");

    const { client } = await createP2Database();
    await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });

    const documents = await client.execute({
      sql: `SELECT COUNT(*) AS count FROM search_documents WHERE doc_type = 'work'`,
      args: [],
    });
    expect(Number(documents.rows[0]?.count)).toBe(manifest.works.length);
    const hits = await searchPublicGroups(client, null, "第二篇");
    expect(hits.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-two");
  });

  it("rebuilds FTS tokens when a new document inherits a deleted document's rowid", async () => {
    const manifest = withThirdWork(buildManifest());
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    const importOnce = () =>
      runImportWorks({
        client,
        storage: fixture.storage,
        bundleDir: fixture.bundleDir,
        nowIso: P2_NOW,
      });
    await importOnce();

    // Delete the first and last documents while leaving their FTS rows behind: the
    // rerun re-inserts work one into the freed max rowid (3), where work three's stale
    // tokens still live. A non-empty token check alone would keep the wrong payload.
    await client.execute({
      sql: "DELETE FROM search_documents WHERE doc_type = 'work' AND entity_id IN (?, ?)",
      args: [ID.workOne, ID.workThree],
    });
    const surviving = await client.execute({
      sql: "SELECT rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workTwo],
    });
    expect(Number(surviving.rows[0]?.rowid)).toBe(2);
    const orphansBefore = await client.execute({
      sql: `SELECT COUNT(*) AS count FROM search_documents_fts f
             LEFT JOIN search_documents sd ON sd.rowid = f.rowid
            WHERE sd.rowid IS NULL`,
      args: [],
    });
    expect(Number(orphansBefore.rows[0]?.count)).toBe(2);

    await importOnce();

    // No dangling FTS row may survive the backfill.
    const orphansAfter = await client.execute({
      sql: `SELECT COUNT(*) AS count FROM search_documents_fts f
             LEFT JOIN search_documents sd ON sd.rowid = f.rowid
            WHERE sd.rowid IS NULL`,
      args: [],
    });
    expect(Number(orphansAfter.rows[0]?.count)).toBe(0);

    // Work one must be searchable by its own title again, and the stale work-three
    // tokens it inherited must not make it a hit for "第三篇".
    const firstHits = await searchPublicGroups(client, null, "第一篇");
    expect(firstHits.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-one");
    const thirdHits = await searchPublicGroups(client, null, "第三篇");
    expect(thirdHits.works.map((hit) => hit.href)).toEqual(["/works/legacy-10-work-three"]);

    const aligned = await client.execute({
      sql: `SELECT sd.entity_id AS entity_id, sd.rowid AS doc_rowid, f.rowid AS fts_rowid,
                   f.title_seg_tokens, f.body_seg_tokens
              FROM search_documents sd
              JOIN search_documents_fts f ON f.rowid = sd.rowid
             WHERE sd.doc_type = 'work'`,
      args: [],
    });
    expect(aligned.rows).toHaveLength(3);
    for (const row of aligned.rows) {
      expect(Number(row.fts_rowid)).toBe(Number(row.doc_rowid));
    }
  });

  it("rebuilds a present but tokenless FTS row for an existing work", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    const deps = {
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    } as const;
    await runImportWorks(deps);
    const doc = await client.execute({
      sql: "SELECT rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workOne],
    });
    const rowid = Number(doc.rows[0]?.rowid);
    await client.execute({
      sql: `UPDATE search_documents_fts
               SET title_seg_tokens = '', title_bigram_tokens = '',
                   body_seg_tokens = '', body_bigram_tokens = ''
             WHERE rowid = ?`,
      args: [rowid],
    });

    await runImportWorks(deps);

    const rebuilt = await client.execute({
      sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts WHERE rowid = ?`,
      args: [rowid],
    });
    const tokens = [
      rebuilt.rows[0]?.title_seg_tokens,
      rebuilt.rows[0]?.title_bigram_tokens,
      rebuilt.rows[0]?.body_seg_tokens,
      rebuilt.rows[0]?.body_bigram_tokens,
    ].map((value) => String(value ?? ""));
    expect(tokens.some((value) => value.length > 0)).toBe(true);
    const hits = await searchPublicGroups(client, null, "第一篇");
    expect(hits.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-one");
  });

  it("verify rejects orphan work documents that mask a missing index row", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });
    // Drop work two's whole index, then add an orphan document so the raw canonical
    // count still equals the number of works: only a works JOIN exposes the gap.
    const doc = await client.execute({
      sql: "SELECT rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workTwo],
    });
    const rowid = Number(doc.rows[0]?.rowid);
    await client.execute({
      sql: "DELETE FROM search_documents_fts WHERE rowid = ?",
      args: [rowid],
    });
    await client.execute({ sql: "DELETE FROM search_documents WHERE rowid = ?", args: [rowid] });
    await client.execute({
      sql: `INSERT INTO search_documents
              (doc_type, entity_id, related_work_id, visibility_scope, is_spoiler_zone,
               plain_excerpt_text, updated_at)
            VALUES ('work', '0wrklegacyghost000000001', NULL, 'public', 0, 'ghost', ?)`,
      args: [P2_NOW],
    });
    const ghost = await client.execute({
      sql: "SELECT rowid FROM search_documents WHERE entity_id = '0wrklegacyghost000000001'",
      args: [],
    });
    await client.execute({
      sql: `INSERT INTO search_documents_fts
              (rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens)
            VALUES (?, 'ghost', 'ghost', 'ghost', 'ghost')`,
      args: [Number(ghost.rows[0]?.rowid)],
    });

    const verification = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    const searchCheck = verification.checks.find(({ name }) => name === "search_index_complete");
    expect(searchCheck?.ok).toBe(false);
    expect(searchCheck?.detail).toContain("orphan_work_docs=1");
  });

  it("reindexes the database's current work content instead of the stale bundle html", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    const deps = {
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    } as const;
    await runImportWorks(deps);
    // The operator edited the archived work after import; the reimport must index the
    // database's current content (bundle HTML is only a fallback when it is empty).
    await client.execute({
      sql: "UPDATE works SET content_html = ? WHERE id = ?",
      args: ["<p>灯塔 新词</p>", ID.workOne],
    });
    const doc = await client.execute({
      sql: "SELECT rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workOne],
    });
    const rowid = Number(doc.rows[0]?.rowid);
    await client.execute({
      sql: "DELETE FROM search_documents_fts WHERE rowid = ?",
      args: [rowid],
    });
    await client.execute({ sql: "DELETE FROM search_documents WHERE rowid = ?", args: [rowid] });

    await runImportWorks(deps);

    const freshWord = await searchPublicGroups(client, null, "灯塔");
    expect(freshWord.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-one");
    const staleWord = await searchPublicGroups(client, null, "正文");
    expect(staleWord.works.map((hit) => hit.href)).not.toContain("/works/legacy-10-work-one");
  });

  it("converges the index onto the database's current title after an operator rename", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    const deps = {
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    } as const;
    await runImportWorks(deps);

    // The operator renames the archived work after import (the bundle still carries the
    // legacy title), and the edited body no longer repeats the old title either.
    await client.execute({
      sql: "UPDATE works SET title = ?, content_html = ? WHERE id = ?",
      args: ["灯塔远航", "<p>灯塔远航 新章</p>", ID.workOne],
    });
    const staleTitleHits = await searchPublicGroups(client, null, "第一篇");
    expect(staleTitleHits.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-one");

    const before = await client.execute({
      sql: `SELECT sd.rowid AS doc_rowid, f.title_seg_tokens, f.title_bigram_tokens
              FROM search_documents sd
              JOIN search_documents_fts f ON f.rowid = sd.rowid
             WHERE sd.entity_id = ?`,
      args: [ID.workOne],
    });
    expect(before.rows).toHaveLength(1);
    const docRowid = Number(before.rows[0]?.doc_rowid);
    expect(String(before.rows[0]?.title_bigram_tokens ?? "")).toContain("第一");

    const rerun = await runImportWorks(deps);
    expect(rerun.inserted["works"]).toBe(0);
    expect(rerun.skipped["works"]).toBe(manifest.works.length);

    // The current title is searchable and the stale legacy title is gone with it.
    const currentTitleHits = await searchPublicGroups(client, null, "灯塔远航");
    expect(currentTitleHits.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-one");
    const legacyTitleHits = await searchPublicGroups(client, null, "第一篇");
    expect(legacyTitleHits.works.map((hit) => hit.href)).not.toContain("/works/legacy-10-work-one");

    const after = await client.execute({
      sql: `SELECT sd.rowid AS doc_rowid, f.title_seg_tokens, f.title_bigram_tokens,
                   f.body_seg_tokens, f.body_bigram_tokens
              FROM search_documents sd
              JOIN search_documents_fts f ON f.rowid = sd.rowid
             WHERE sd.entity_id = ?`,
      args: [ID.workOne],
    });
    expect(after.rows).toHaveLength(1);
    expect(Number(after.rows[0]?.doc_rowid)).toBe(docRowid);
    expect(String(after.rows[0]?.title_bigram_tokens ?? "")).toContain("灯塔");
    expect(String(after.rows[0]?.title_bigram_tokens ?? "")).not.toContain("第一");
    expect(String(after.rows[0]?.body_bigram_tokens ?? "")).toContain("新章");

    // A third run has nothing left to converge: the rebuilt row stays byte-identical.
    const stable = await client.execute({
      sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts WHERE rowid = ?`,
      args: [docRowid],
    });
    await runImportWorks(deps);
    const afterThird = await client.execute({
      sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts WHERE rowid = ?`,
      args: [docRowid],
    });
    expect(afterThird.rows[0]).toEqual(stable.rows[0]);

    const verification = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    expect(verification.checks.find(({ name }) => name === "search_index_complete")?.ok).toBe(true);
    expect(verification.ok).toBe(true);
  });

  function combinedTitleAndBodyColumns(
    title: string,
    body: string,
  ): { readonly seg: string; readonly bigram: string } {
    const titleColumns = buildSegmentedColumns(title);
    const bodyColumns = buildSegmentedColumns(body);
    const separator = ` ${SENTENCE_SENTINEL} `;
    return {
      seg: `${titleColumns.segTokens}${separator}${bodyColumns.segTokens}`,
      bigram: `${titleColumns.bigramTokens}${separator}${bodyColumns.bigramTokens}`,
    };
  }
  it("keeps a healthy legacy combined title+body FTS row byte-identical on reimport", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    const deps = {
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    } as const;
    await runImportWorks(deps);
    await client.execute({
      sql: "UPDATE works SET title = ?, content_html = ? WHERE id = ?",
      args: ["灯塔远航", "<p>灯塔远航 新章</p>", ID.workOne],
    });
    await runImportWorks(deps);

    // The original P3 importer wrote the combined title+body document into BOTH column
    // pairs. That legacy shape is healthy; converging it must not rewrite it on every run.
    const legacy = combinedTitleAndBodyColumns("灯塔远航", "灯塔远航 新章");
    const doc = await client.execute({
      sql: "SELECT rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workOne],
    });
    const docRowid = Number(doc.rows[0]?.rowid);
    await client.execute({
      sql: `UPDATE search_documents_fts
               SET title_seg_tokens = ?, title_bigram_tokens = ?,
                   body_seg_tokens = ?, body_bigram_tokens = ?
             WHERE rowid = ?`,
      args: [legacy.seg, legacy.bigram, legacy.seg, legacy.bigram, docRowid],
    });
    const before = await client.execute({
      sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts WHERE rowid = ?`,
      args: [docRowid],
    });

    const rerun = await runImportWorks(deps);
    expect(rerun.skipped["works"]).toBe(manifest.works.length);

    const after = await client.execute({
      sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts WHERE rowid = ?`,
      args: [docRowid],
    });
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it("rebuilds a legacy combined row when the current title is only punctuation", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    const deps = {
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    } as const;
    await runImportWorks(deps);

    // The old importer put the combined title+body document in both FTS column pairs.
    // After an operator renames the work to punctuation, that row still carries the old
    // title tokens even though the current body no longer contains them.
    await client.execute({
      sql: "UPDATE works SET title = ?, subtitle_hook = '', content_html = ? WHERE id = ?",
      args: ["!!!", "<p>新章 正文</p>", ID.workOne],
    });
    const legacy = combinedTitleAndBodyColumns("旧标题锚点", "新章 正文");
    const doc = await client.execute({
      sql: "SELECT rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workOne],
    });
    const docRowid = Number(doc.rows[0]?.rowid);
    await client.execute({
      sql: `UPDATE search_documents_fts
               SET title_seg_tokens = ?, title_bigram_tokens = ?,
                   body_seg_tokens = ?, body_bigram_tokens = ?
             WHERE rowid = ?`,
      args: [legacy.seg, legacy.bigram, legacy.seg, legacy.bigram, docRowid],
    });
    const staleBefore = await searchPublicGroups(client, null, "旧标题锚点");
    expect(staleBefore.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-one");

    await runImportWorks(deps);

    const rebuilt = await client.execute({
      sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts WHERE rowid = ?`,
      args: [docRowid],
    });
    expect(rebuilt.rows).toHaveLength(1);
    expect(rebuilt.rows[0]?.title_seg_tokens).toBe("");
    expect(rebuilt.rows[0]?.title_bigram_tokens).toBe("");
    expect(String(rebuilt.rows[0]?.body_bigram_tokens ?? "")).toContain("新章");
    const currentHits = await searchPublicGroups(client, null, "新章");
    expect(currentHits.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-one");
    const staleAfter = await searchPublicGroups(client, null, "旧标题锚点");
    expect(staleAfter.works.map((hit) => hit.href)).not.toContain("/works/legacy-10-work-one");

    // The punctuation title is now canonical and must not trigger another FTS rewrite.
    await runImportWorks(deps);
    const afterThird = await client.execute({
      sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts WHERE rowid = ?`,
      args: [docRowid],
    });
    expect(afterThird.rows[0]).toEqual(rebuilt.rows[0]);
  });

  it("rebuilds a shortened rename instead of accepting the stale longer title", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    const deps = {
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    } as const;
    await runImportWorks(deps);
    await client.execute({
      sql: "UPDATE works SET title = ?, content_html = ? WHERE id = ?",
      args: ["灯塔远航", "<p>灯塔远航 新章</p>", ID.workOne],
    });
    await runImportWorks(deps);

    // "远航" is a contiguous token run of the previous title "灯塔远航": a containment
    // check would keep the old tokens, so search would still surface the longer title.
    await client.execute({
      sql: "UPDATE works SET title = ?, content_html = ? WHERE id = ?",
      args: ["远航", "<p>新章</p>", ID.workOne],
    });
    await runImportWorks(deps);

    const staleTitleHits = await searchPublicGroups(client, null, "灯塔");
    expect(staleTitleHits.works.map((hit) => hit.href)).not.toContain("/works/legacy-10-work-one");
    const currentTitleHits = await searchPublicGroups(client, null, "远航");
    expect(currentTitleHits.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-one");
  });

  it("indexes a members-only work under its real scope instead of marking it public", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    const deps = {
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    } as const;
    await runImportWorks(deps);

    // The operator narrows work two after import, then its index rows are lost — the exact
    // pre-fix backfill case where a missing document was written as `'public'`.
    await client.execute({
      sql: "UPDATE works SET visibility = 'members_only' WHERE id = ?",
      args: [ID.workTwo],
    });
    const doc = await client.execute({
      sql: "SELECT rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.workTwo],
    });
    const rowid = Number(doc.rows[0]?.rowid);
    await client.execute({
      sql: "DELETE FROM search_documents_fts WHERE rowid = ?",
      args: [rowid],
    });
    await client.execute({ sql: "DELETE FROM search_documents WHERE rowid = ?", args: [rowid] });

    const rerun = await runImportWorks(deps);
    expect(rerun.inserted["works"]).toBe(0);
    expect(rerun.skipped["works"]).toBe(manifest.works.length);

    const scopeById = async (): Promise<Map<string, string>> => {
      const rows = await client.execute({
        sql: `SELECT entity_id, visibility_scope FROM search_documents
               WHERE doc_type = 'work' ORDER BY entity_id ASC`,
        args: [],
      });
      return new Map(rows.rows.map((row) => [String(row.entity_id), String(row.visibility_scope)]));
    };
    const scopes = await scopeById();
    expect(scopes.get(ID.workOne)).toBe("public");
    expect(scopes.get(ID.workTwo)).toBe("members_only");

    const member = {
      id: "member-reader",
      username: "member-reader",
      role: "member" as const,
      status: "active" as const,
    };
    const guestHits = await searchPublicGroups(client, null, "第二篇");
    expect(guestHits.works.map((hit) => hit.href)).not.toContain("/works/legacy-10-work-two");
    const memberHits = await searchPublicGroups(client, member, "第二篇");
    expect(memberHits.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-two");

    // A stale public document left behind by the pre-fix backfill is narrowed, not trusted.
    await client.execute({
      sql: `UPDATE search_documents SET visibility_scope = 'public'
             WHERE doc_type = 'work' AND entity_id = ?`,
      args: [ID.workTwo],
    });
    await runImportWorks(deps);
    expect((await scopeById()).get(ID.workTwo)).toBe("members_only");
    const guestAfter = await searchPublicGroups(client, null, "第二篇");
    expect(guestAfter.works.map((hit) => hit.href)).not.toContain("/works/legacy-10-work-two");
    const memberAfter = await searchPublicGroups(client, member, "第二篇");
    expect(memberAfter.works.map((hit) => hit.href)).toContain("/works/legacy-10-work-two");

    // Coverage still verifies: public + legitimately restricted documents cover every work.
    const verification = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    expect(verification.checks.find(({ name }) => name === "search_index_complete")?.ok).toBe(true);
  });

  it("resolves legacy track slugs in submissions to deterministic track ids", async () => {
    const manifest = buildManifest();
    const slugged: BundleManifest = {
      ...manifest,
      submissions: manifest.submissions.map((row) => ({
        ...row,
        trackId: "literary",
      })),
    };
    const fixture = await createFixture(slugged);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });

    const rows = await client.execute({
      sql: "SELECT track_id FROM event_submissions WHERE id = ?",
      args: [ID.submission],
    });
    expect(rows.rows[0]?.["track_id"]).toBe(ID.literaryTrack);
  });

  it("refuses to import a frozen phase before writing anything", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    await client.execute({
      sql: `INSERT INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)`,
      args: ["migration.frozen_phases", JSON.stringify(["works"]), P2_NOW],
    });

    await expect(
      runImportWorks({
        client,
        storage: fixture.storage,
        bundleDir: fixture.bundleDir,
        nowIso: P2_NOW,
      }),
    ).rejects.toThrow("migration_phase_frozen:works");

    const works = await client.execute("SELECT COUNT(*) AS count FROM works");
    expect(Number(works.rows[0]?.count ?? 0)).toBe(0);
  });

  it("fails closed when migration.frozen_phases is corrupt JSON", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    await client.execute({
      sql: `INSERT INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)`,
      args: ["migration.frozen_phases", "{not-json", P2_NOW],
    });

    await expect(
      runImportWorks({
        client,
        storage: fixture.storage,
        bundleDir: fixture.bundleDir,
        nowIso: P2_NOW,
      }),
    ).rejects.toThrow("migration_frozen_phases_invalid");

    const works = await client.execute("SELECT COUNT(*) AS count FROM works");
    expect(Number(works.rows[0]?.count ?? 0)).toBe(0);
  });

  it("rejects bundle paths that escape the bundle directory", async () => {
    const manifest = buildManifest();
    const escaping = {
      ...manifest,
      works: [{ ...manifest.works[0]!, contentHtmlPath: "../../etc/passwd" }],
    };
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    await writeFile(join(fixture.bundleDir, "manifest.json"), JSON.stringify(escaping));
    const { client } = await createP2Database();

    await expect(
      runImportWorks({
        client,
        storage: fixture.storage,
        bundleDir: fixture.bundleDir,
        nowIso: P2_NOW,
      }),
    ).rejects.toThrow("bundle_path_escape");
  });

  it("rejects media bytes whose digest does not match the manifest", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    await writeFile(join(fixture.bundleDir, manifest.media[0]!.bundlePath), "tampered");
    const { client } = await createP2Database();

    await expect(
      runImportWorks({
        client,
        storage: fixture.storage,
        bundleDir: fixture.bundleDir,
        nowIso: P2_NOW,
      }),
    ).rejects.toThrow("bundle_media_digest_mismatch");
  });

  it("verify detects missing rows, leaked word-frequency sheets and PII residue", async () => {
    const manifest = buildManifest();
    const fixture = await createFixture(manifest);
    cleanup.push(fixture.root);
    const { client } = await createP2Database();
    await runImportWorks({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
      nowIso: P2_NOW,
    });

    await client.execute({ sql: "DELETE FROM comments WHERE id = ?", args: [ID.comment] });
    await client.execute({
      sql: `INSERT INTO works (id, slug, title, content_html, visibility, created_at)
            VALUES (?, ?, ?, ?, 'published', ?)`,
      args: [
        "0wrklegacyleak000000000001",
        "legacy-leak",
        "怪胎",
        "<p>联系QQ 123456789 我</p>",
        P2_NOW,
      ],
    });

    // A bundle that turned the skipped word-frequency sheet itself into a work
    // must fail verification even though a real `怪胎.docx` work exists.
    const tampered = {
      ...manifest,
      works: [
        ...manifest.works,
        {
          ...manifest.works[0]!,
          id: "0wrklegacysheetleak00000001",
          slug: "legacy-sheet-leak",
          legacySourceId: "9.第九届破晓/怪胎.xlsx",
        },
      ],
    };
    await writeFile(join(fixture.bundleDir, "manifest.json"), JSON.stringify(tampered));

    const verify = await runVerifyMigration({
      client,
      storage: fixture.storage,
      bundleDir: fixture.bundleDir,
    });
    expect(verify.ok).toBe(false);
    const failedNames = verify.checks.filter((check) => !check.ok).map((check) => check.name);
    expect(failedNames).toContain("manifest_rows_present");
    expect(failedNames).toContain("word_frequency_sheets_skipped");
    expect(failedNames).toContain("high_risk_pii_zero");
  });
});
