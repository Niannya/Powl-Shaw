import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runImportReviews, runImportWorks } from "../apps/web/scripts/import-bundle.ts";
import { runVerifyMigration } from "../apps/web/scripts/verify-migration.ts";
import { LocalStorageProvider } from "../apps/web/src/server/storage/index.ts";
import { createP2Database, P2_NOW } from "./helpers/p2-db.ts";
import type { BundleManifest } from "../tools/legacy-migration/src/types.ts";

const ID = {
  event: "0evtlegacygate000000000001",
  otherEvent: "0evtlegacygateother000001",
  literaryTrack: "0trklegacyliterarygate0001",
  fantasyTrack: "0trklegacyfantasygate00001",
  author: "0autlegacygateauthor000001",
  work: "0wrklegacygatework00000001",
  workAuthor: "0wallegacygateworkauthor01",
  submission: "0sbmlegacygatesubmission01",
  judge: "0jdglegacygatejudge0000001",
  review: "0rvwlegacygatereview000001",
  postscript: "0pstlegacygatepostscript01",
  media: "0medlegacygatemedia00000001",
  comment: "0cmtlegacygatecomment000001",
  systemUser: "legacy_site_archive_user",
} as const;

const MEDIA_BYTES = Buffer.from("89504e470d0a1a0a-powlshaw-verify-gate", "utf8");
const MEDIA_SHA256 = createHash("sha256").update(MEDIA_BYTES).digest("hex");
const MEDIA_FILE_NAME = `${MEDIA_SHA256}.png`;
const MEDIA_STORAGE_KEY = `cas/work/${ID.work}/${MEDIA_FILE_NAME}`;
const cleanup: string[] = [];

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function buildManifest(): BundleManifest {
  const track = {
    id: ID.literaryTrack,
    slug: "literary",
    name: "文学组",
    trackVariant: "literary",
    isOutOfCompBucket: false,
    isTeaRoom: false,
    sortOrder: 0,
  } as const;
  const otherTrack = {
    ...track,
    id: ID.fantasyTrack,
    slug: "fantasy",
    name: "幻想组",
    trackVariant: "fantasy",
    sortOrder: 1,
  } as const;

  return {
    version: 1,
    generatedAt: "2026-01-01T00:00:00.000Z",
    sourceRootHash: "a".repeat(64),
    inventory: [],
    events: [
      {
        id: ID.event,
        legacySourceId: "1.第一届破晓",
        slug: "legacy-1",
        title: "第一届破晓",
        category: "powlshaw_main",
        editionNumber: 1,
        roundCode: "main",
        parentEventId: null,
        status: "archived",
        sortOrder: 1,
        manifestoMarkdown: "",
        tracks: [track, otherTrack],
      },
      {
        id: ID.otherEvent,
        legacySourceId: "2.第二届破晓",
        slug: "legacy-2",
        title: "第二届破晓",
        category: "powlshaw_main",
        editionNumber: 2,
        roundCode: "main",
        parentEventId: null,
        status: "archived",
        sortOrder: 2,
        manifestoMarkdown: "",
        tracks: [{ ...track, id: ID.fantasyTrack, slug: "fantasy-2" }],
      },
    ],
    authors: [
      {
        id: ID.author,
        legacySourceId: "authors/张三",
        slug: "legacy-author-zhang",
        displayName: "张三",
        isClaimable: false,
        linkVisibility: "strictly_isolated",
      },
    ],
    works: [
      {
        id: ID.work,
        legacySourceId: "1.第一届破晓/作品.docx",
        eventId: ID.event,
        trackId: ID.literaryTrack,
        slug: "legacy-1-work",
        title: "迁移验收作品",
        subtitleHook: "副题",
        contentHtmlPath: "html/work.html",
        plainText: "迁移验收作品 副题 正文。",
        wordCount: 1200,
        layoutPreset: "classic_book",
        structureMode: "single",
        visibility: "published",
        allowRobotsIndex: 0,
        motifTag: "",
        publishedYearMonth: "2020-07",
        mediaSourceIds: ["1.第一届破晓/图.png"],
      },
    ],
    workAuthors: [
      {
        id: ID.workAuthor,
        workId: ID.work,
        authorId: ID.author,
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
        workId: ID.work,
        initialSubmittedAt: "2020-07-01T00:00:00.000Z",
        advancementStatus: "finalist",
        sortOrder: 0,
      },
    ],
    reviews: [
      {
        id: ID.review,
        legacySourceId: "reviews/1",
        eventId: ID.event,
        trackId: ID.literaryTrack,
        submissionId: ID.submission,
        judgeId: ID.judge,
        judgeDisplayName: "匿名评议人",
        bodyMarkdown: "结构完整，语言准确，予以通过。",
        passVote: "pass",
        importDedupHash: "b".repeat(64),
        reviewerUserId: null,
        publishedDateLabel: "2020-08",
        secondsCount: 0,
      },
    ],
    eventJudges: [
      {
        id: ID.judge,
        eventId: ID.event,
        legacySourceId: "legacy-1:anon_judge:0",
        judgePersonaAlias: "匿名评议人",
        legacyReviewerLabel: "旧站评议人",
        sortOrder: 0,
      },
    ],
    reviewPostscripts: [
      {
        id: ID.postscript,
        reviewId: ID.review,
        legacySourceId: "reviews/1/postscript",
        displayAlias: "匿名评议人",
        contentText: "补充说明。",
        isWorkAuthor: 0,
        createdAt: "2020-08-02T00:00:00.000Z",
      },
    ],
    comments: [],
    salonPosts: [],
    redirects: [],
    media: [
      {
        id: ID.media,
        legacySourceId: "1.第一届破晓/图.png",
        ownerType: "work",
        ownerId: ID.work,
        fileName: MEDIA_FILE_NAME,
        storageKey: MEDIA_STORAGE_KEY,
        mimeType: "image/png",
        byteSize: MEDIA_BYTES.byteLength,
        sha256: MEDIA_SHA256,
        scope: "published",
        isBright: false,
        bundlePath: `media/${MEDIA_FILE_NAME}`,
      },
    ],
    literaryClock: [],
    pii: { highRiskFindings: 0, lowRiskMasked: 0, findings: [] },
    skipped: [],
  };
}

function buildFreeAliasManifest(): BundleManifest {
  const manifest = buildManifest();
  return {
    ...manifest,
    reviews: (manifest.reviews ?? []).map((review) => ({ ...review, judgeId: null })),
    eventJudges: [],
  };
}

function buildAuthorPostscriptManifest(): BundleManifest {
  const manifest = buildManifest();
  return {
    ...manifest,
    reviewPostscripts: (manifest.reviewPostscripts ?? []).map((postscript) => ({
      ...postscript,
      isWorkAuthor: true,
    })),
  } as unknown as BundleManifest;
}

async function createFixture(manifest: BundleManifest) {
  const root = await mkdtemp(join(tmpdir(), "powlshaw-verify-gates-"));
  cleanup.push(root);
  const bundleDir = join(root, "bundle");
  const storageRoot = join(root, "storage");
  await mkdir(join(bundleDir, "html"), { recursive: true });
  await mkdir(join(bundleDir, "media"), { recursive: true });
  await mkdir(storageRoot, { recursive: true });
  await writeFile(join(bundleDir, "manifest.json"), JSON.stringify(manifest), "utf8");
  await writeFile(
    join(bundleDir, manifest.works[0]!.contentHtmlPath),
    `<p id="paragraph-1">迁移验收作品正文。</p><img data-media-id="${ID.media}" alt="插图">`,
    "utf8",
  );
  await writeFile(join(bundleDir, manifest.media[0]!.bundlePath), MEDIA_BYTES);
  return {
    bundleDir,
    storage: new LocalStorageProvider(storageRoot, "test-storage-secret"),
  };
}

async function setup(manifest = buildManifest()) {
  const fixture = await createFixture(manifest);
  const { client } = await createP2Database();
  const deps = {
    client,
    storage: fixture.storage,
    bundleDir: fixture.bundleDir,
    nowIso: P2_NOW,
  } as const;
  await runImportWorks(deps);
  await client.execute({
    sql: "UPDATE authors SET is_claimable = 1 WHERE id = ?",
    args: [ID.author],
  });
  await runImportReviews(deps);
  return { client, manifest, fixture, deps };
}

async function verify(context: Awaited<ReturnType<typeof setup>>) {
  return runVerifyMigration({
    client: context.client,
    storage: context.fixture.storage,
    bundleDir: context.fixture.bundleDir,
  });
}

function check(result: Awaited<ReturnType<typeof runVerifyMigration>>, name: string) {
  const found = result.checks.find((entry) => entry.name === name);
  expect(found, `missing verification check: ${name}`).toBeDefined();
  return found!;
}

describe("verify-migration historical gates", () => {
  it("keeps already-indexed review documents byte-identical on a re-run", async () => {
    const context = await setup();
    const before = await context.client.execute(
      "SELECT entity_id, updated_at FROM search_documents WHERE doc_type = 'review' ORDER BY entity_id",
    );
    expect(before.rows.length).toBeGreaterThan(0);

    await runImportReviews(context.deps);
    const after = await context.client.execute(
      "SELECT entity_id, updated_at FROM search_documents WHERE doc_type = 'review' ORDER BY entity_id",
    );
    expect(after.rows.map((row) => String(row.updated_at))).toEqual(
      before.rows.map((row) => String(row.updated_at)),
    );
  });

  it("accepts consistent submission, review identity, media, search and claimable rows", async () => {
    const context = await setup();
    const result = await verify(context);

    expect(check(result, "review_submission_event_mapping_consistent").ok).toBe(true);
    expect(check(result, "reviews_free_alias_invariants").ok).toBe(true);
    expect(check(result, "review_identity_links_consistent").ok).toBe(true);
    expect(check(result, "media_expected_set_consistent").ok).toBe(true);
    expect(check(result, "media_html_references_consistent").ok).toBe(true);
    const search = check(result, "search_encoding_canonical");
    expect(search.ok, search.detail).toBe(true);
    expect(check(result, "historical_authorship_claim_direction").ok).toBe(true);
    expect(check(result, "high_risk_pii_zero").ok).toBe(true);
  });

  it("rejects a review whose submission was silently dropped", async () => {
    const context = await setup();
    await context.client.execute({
      sql: "UPDATE reviews SET submission_id = NULL WHERE id = ?",
      args: [ID.review],
    });

    const result = await verify(context);
    expect(check(result, "review_submission_event_mapping_consistent").ok).toBe(false);
  });

  it("rejects review event or track links that disagree with the submission", async () => {
    const context = await setup();
    await context.client.execute({
      sql: "UPDATE reviews SET event_id = ?, track_id = ? WHERE id = ?",
      args: [ID.otherEvent, ID.fantasyTrack, ID.review],
    });

    const result = await verify(context);
    expect(check(result, "review_submission_event_mapping_consistent").ok).toBe(false);

    const mismatchedSubmission = await setup();
    await mismatchedSubmission.client.execute({
      sql: "UPDATE event_submissions SET track_id = ? WHERE id = ?",
      args: [ID.fantasyTrack, ID.submission],
    });
    expect(
      check(await verify(mismatchedSubmission), "review_submission_event_mapping_consistent").ok,
    ).toBe(false);
  });

  it("accepts a free-alias historical review without a judge binding", async () => {
    const context = await setup(buildFreeAliasManifest());
    const result = await verify(context);

    expect(check(result, "reviews_free_alias_invariants").ok).toBe(true);
    expect(check(result, "review_identity_links_consistent").ok).toBe(true);
  });

  it("rejects account-bound reviews and judges from another event", async () => {
    const accountBound = await setup();
    await accountBound.client.execute({
      sql: "UPDATE reviews SET reviewer_user_id = ? WHERE id = ?",
      args: [ID.systemUser, ID.review],
    });
    expect(check(await verify(accountBound), "reviews_free_alias_invariants").ok).toBe(false);

    const crossEventJudge = await setup();
    await crossEventJudge.client.execute({
      sql: "UPDATE event_judges SET event_id = ? WHERE id = ?",
      args: [ID.otherEvent, ID.judge],
    });
    expect(check(await verify(crossEventJudge), "reviews_free_alias_invariants").ok).toBe(false);
  });

  it("accepts author postscripts while rejecting account-bound postscripts", async () => {
    const authorPostscript = await setup(buildAuthorPostscriptManifest());
    expect(check(await verify(authorPostscript), "review_identity_links_consistent").ok).toBe(true);

    const boundPostscript = await setup();
    await boundPostscript.client.execute({
      sql: "UPDATE review_postscripts SET user_id = ? WHERE id = ?",
      args: [ID.systemUser, ID.postscript],
    });
    expect(check(await verify(boundPostscript), "review_identity_links_consistent").ok).toBe(false);
  });

  it("rejects media rows outside the manifest expected set", async () => {
    const context = await setup();
    await writeFile(
      join(context.fixture.bundleDir, "manifest.json"),
      JSON.stringify({
        ...context.manifest,
        media: [],
      }),
      "utf8",
    );

    const result = await verify(context);
    expect(check(result, "media_expected_set_consistent").ok).toBe(false);
  });

  it("rejects inline data media and unregistered media URLs", async () => {
    const dataUri = await setup();
    await dataUri.client.execute({
      sql: "UPDATE works SET content_html = ? WHERE id = ?",
      args: [`<p id="paragraph-1">正文</p><img src="data:image/png;base64,AAAA">`, ID.work],
    });
    expect(check(await verify(dataUri), "media_html_references_consistent").ok).toBe(false);

    const unknownUrl = await setup();
    await unknownUrl.client.execute({
      sql: "UPDATE works SET content_html = ? WHERE id = ?",
      args: [
        `<p id="paragraph-1">正文</p><img src="/api/media/works/${ID.work}/missing.png">`,
        ID.work,
      ],
    });
    expect(check(await verify(unknownUrl), "media_html_references_consistent").ok).toBe(false);
  });

  it("rejects corrupted FTS token encoding even when row counts match", async () => {
    const context = await setup();
    await context.client.execute({
      sql: `UPDATE search_documents_fts SET body_seg_tokens = 'corrupted'
            WHERE rowid = (SELECT rowid FROM search_documents WHERE entity_id = ?)`,
      args: [ID.work],
    });

    const result = await verify(context);
    expect(check(result, "search_encoding_canonical").ok).toBe(false);
  });

  it("enforces V6 claimable direction and forbids prebound account claims", async () => {
    const unclaimable = await setup();
    await unclaimable.client.execute({
      sql: "UPDATE authors SET is_claimable = 0 WHERE id = ?",
      args: [ID.author],
    });
    expect(check(await verify(unclaimable), "historical_authorship_claim_direction").ok).toBe(
      false,
    );

    const prebound = await setup();
    await prebound.client.execute({
      sql: "UPDATE authors SET claimed_by_user_id = ? WHERE id = ?",
      args: [ID.systemUser, ID.author],
    });
    expect(check(await verify(prebound), "historical_authorship_claim_direction").ok).toBe(false);
  });

  it("does not promote collection-sheet digit noise into review PII failures", async () => {
    const context = await setup();
    await context.client.execute({
      sql: `INSERT INTO comments (id, work_id, display_name, content_html, created_at)
            VALUES (?, ?, ?, ?, ?)`,
      args: [ID.comment, ID.work, "读者", "<p>评分 9 字数 12345678</p>", P2_NOW],
    });

    const result = await verify(context);
    const pii = check(result, "high_risk_pii_zero");
    expect(pii.ok).toBe(true);
    expect(pii.detail).toContain("informational");
  });

  it("still blocks real QQ residue in imported review content", async () => {
    const context = await setup();
    await context.client.execute({
      sql: "UPDATE reviews SET body_markdown = ? WHERE id = ?",
      args: ["联系QQ 123456789 我", ID.review],
    });

    const result = await verify(context);
    expect(check(result, "high_risk_pii_zero").ok).toBe(false);
  });

  it("flags an imported review whose search document is missing", async () => {
    const context = await setup();
    await context.client.execute({
      sql: `DELETE FROM search_documents_fts
             WHERE rowid IN (SELECT rowid FROM search_documents WHERE doc_type = 'review')`,
    });
    await context.client.execute({
      sql: "DELETE FROM search_documents WHERE doc_type = 'review'",
    });

    const result = await verify(context);
    const search = check(result, "search_index_complete");
    expect(search.ok).toBe(false);
    expect(search.detail).toContain("missing_review_docs=1");
  });

  it("rejects a review document whose excerpt drifted from the canonical body", async () => {
    const context = await setup();
    await context.client.execute({
      sql: "UPDATE search_documents SET plain_excerpt_text = '漂移摘要' WHERE doc_type = 'review'",
    });

    const result = await verify(context);
    const projection = check(result, "search_projection_canonical");
    expect(projection.ok).toBe(false);
    expect(projection.detail).toContain("excerpt");
  });

  it("rejects a residual review document after the review is soft-deleted", async () => {
    const context = await setup();
    await context.client.execute({
      sql: "UPDATE reviews SET deleted_at = ? WHERE id = ?",
      args: [P2_NOW, ID.review],
    });

    const result = await verify(context);
    const projection = check(result, "search_projection_canonical");
    expect(projection.ok).toBe(false);
    expect(projection.detail).toContain("residual");
  });

  it("rejects sealed work and review documents that still expose the real title or body", async () => {
    const context = await setup();
    await context.client.execute({
      sql: "UPDATE works SET visibility = 'submitted_sealed' WHERE id = ?",
      args: [ID.work],
    });

    const result = await verify(context);
    const projection = check(result, "search_projection_canonical");
    expect(projection.ok).toBe(false);
    expect(projection.detail.match(/title_encoding/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(projection.detail.match(/body_encoding/g)?.length ?? 0).toBeGreaterThanOrEqual(1);
  });

  it("flags a sealed work with a stage alias but no canonical document", async () => {
    const context = await setup();
    await context.client.execute({
      sql: "UPDATE works SET visibility = 'submitted_sealed' WHERE id = ?",
      args: [ID.work],
    });
    await context.client.execute({
      sql: "UPDATE work_authors SET stage_alias_code = '青梧', is_revealed = 0 WHERE work_id = ?",
      args: [ID.work],
    });
    await context.client.execute({
      sql: "DELETE FROM search_documents_fts WHERE rowid IN (SELECT rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = ?)",
      args: [ID.work],
    });
    await context.client.execute({
      sql: "DELETE FROM search_documents WHERE doc_type = 'work' AND entity_id = ?",
      args: [ID.work],
    });

    const result = await verify(context);
    const search = check(result, "search_index_complete");
    expect(search.ok).toBe(false);
    expect(search.detail).toContain("missing_sealed_docs=1");
  });
});
