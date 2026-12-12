import { createHash } from "node:crypto";
import { cacheTag } from "@powlshaw/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getPreview } from "../../apps/web/src/app/api/works/[slug]/preview/route";
import { sanitizeWorkHtml } from "../../apps/web/src/lib/server/html-sanitizer";
import {
  sanitizeCompiledCss,
  scopeWorkskinCss,
} from "../../apps/web/src/lib/server/workskin-sandbox";
import { loadAuthorProfile } from "../../apps/web/src/server/auth/author-profile";
import { registerWithInvite } from "../../apps/web/src/server/auth/identity";
import { checkAuthRateLimit } from "../../apps/web/src/server/auth/rate-limit";
import { loadPendingTags } from "../../apps/web/src/server/cache/pending-tags";
import { getDatabase } from "../../apps/web/src/server/db";
import {
  computeAdjacentNavigation,
  loadWorkBySlug,
} from "../../apps/web/src/server/works/adjacent";
import { publishWork, type PublishWorkPayload } from "../../apps/web/src/server/works/publish";
import { loadWorkReadingView } from "../../apps/web/src/server/works/reading";
import { takeDownWork } from "../../apps/web/src/server/works/takedown";
import { canSelfWithdrawWork, withdrawWork } from "../../apps/web/src/server/works/withdraw";
import type { DatabaseHandle } from "../../packages/db/src/client";
import {
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedChapter,
  seedEvent,
  seedInviteCode,
  seedJudge,
  seedReview,
  seedSalonPost,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedWorkMark,
  type SeedWorkInput,
} from "../helpers/p2-db";

vi.mock("../../apps/web/src/server/db", async (original) => ({
  ...(await original<typeof import("../../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const NOW = new Date(P2_NOW);
const NON_CANONICAL_SLUG = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const CSS_WORK = {
  workId: "folio-fixture",
  workSlug: "folio",
  colorSchemePolicy: "custom_only",
} as const;
let db: DatabaseHandle;

beforeEach(async () => {
  db = await createP2Database();
  vi.mocked(getDatabase).mockResolvedValue(db);
});
afterEach(() => db.client.close());

async function creditedWork(slug: string, input: SeedWorkInput = {}) {
  const ownerId = await seedUser(db.client);
  const authorSlug = `${slug}-pen`;
  const authorId = await seedAuthor(db.client, { slug: authorSlug, claimedByUserId: ownerId });
  const workId = await seedWork(db.client, { visibility: "published", ...input, slug });
  await seedWorkAuthor(db.client, { workId, authorId });
  return { workId, ownerId, authorSlug };
}

async function volume(status = "review") {
  const eventId = await seedEvent(db.client, { slug: "reader-volume", status });
  const trackId = await seedTrack(db.client, { eventId });
  return { eventId, trackId };
}

function view(slug: string, viewer: { id: string; status: "active" | "suspended" } | null = null) {
  return loadWorkReadingView(db.client, { slug, viewer });
}

function preview(slug: string) {
  return getPreview(new Request(`https://powlshaw.invalid/api/works/${slug}/preview`), {
    params: Promise.resolve({ slug }),
  });
}

async function navigation(slug: string) {
  const work = await loadWorkBySlug(db.client, slug);
  if (work === null) throw new Error(`Missing work fixture: ${slug}`);
  return computeAdjacentNavigation(db.client, { work, viewerMember: null, now: P2_NOW });
}

function revision(authorSlug: string): PublishWorkPayload {
  return {
    expectedVersion: 1,
    title: "第二校",
    subtitleHook: "",
    motifTag: "",
    structureMode: "single",
    contentDocJson: null,
    contentHtml: "<p>修订后的段落。</p>",
    rawCustomCss: "",
    layoutPreset: "classic_book",
    typographyConfig: {
      displayFont: "genryumin",
      bodyFont: "source_han_serif",
      measureWidth: "standard_40",
      indentMode: "cjk_indent",
      fleuronStyle: "ivy",
      shareCustomCssSource: false,
    },
    colorSchemePolicy: "follow_site",
    visibility: "published",
    allowRobotsIndex: false,
    authorSlugs: [authorSlug],
    isMilestone: false,
    changeNote: "",
  };
}

async function judgeProfile(eventId: string, slug: string) {
  const userId = await seedUser(db.client);
  const authorId = await seedAuthor(db.client, { slug, claimedByUserId: userId });
  const judgeId = await seedJudge(db.client, { eventId, userId, authorId });
  return { userId, judgeId };
}

describe("P2 defensive lock — public content and identity", () => {
  it("round-trips an allowed author rule but not the draft annotation", () => {
    const { css } = scopeWorkskinCss(
      "/* private draft annotation */ .ornament { COLOR: currentColor; letter-spacing: .02em; }",
      CSS_WORK,
    );
    expect(css).toContain(".work-skin-canvas");
    expect(css).toContain(".ws-ornament");
    expect(css).toMatch(/color:\s*currentColor/i);
    expect(css).not.toContain("private draft annotation");
    const rendered = sanitizeCompiledCss(css, CSS_WORK);
    expect(rendered).toContain(css.trim());
    expect(rendered).not.toContain("private draft annotation");
  });

  it("uses one namespace for author HTML and CSS while preserving language metadata", () => {
    const { html } = sanitizeWorkHtml(
      '<p id="section-title" class="grid" lang="en">Heading</p>',
      CSS_WORK.workSlug,
    );
    const { css } = scopeWorkskinCss("#section-title.grid { letter-spacing: .02em; }", CSS_WORK);
    expect(html).toMatch(/id="ws-id-section-title"/);
    expect(html).toMatch(/class="ws-grid"/);
    expect(html).toContain('lang="en"');
    expect(css).toContain("#ws-id-section-title.ws-grid");
  });

  it("aggregates every pen name under one account in both directions", async () => {
    const userId = await seedUser(db.client);
    for (const slug of ["grouped-a", "grouped-b", "isolated-pen"]) {
      await seedAuthor(db.client, {
        slug,
        claimedByUserId: userId,
        linkVisibility: slug === "isolated-pen" ? "strictly_isolated" : "public_grouped",
      });
    }
    const grouped = await loadAuthorProfile(db.client, "grouped-a");
    const isolated = await loadAuthorProfile(db.client, "isolated-pen");
    expect(grouped?.relatedAuthors.map(({ slug }) => slug).sort()).toEqual([
      "grouped-a",
      "grouped-b",
      "isolated-pen",
    ]);
    expect(isolated?.relatedAuthors.map(({ slug }) => slug).sort()).toEqual([
      "grouped-a",
      "grouped-b",
      "isolated-pen",
    ]);
    expect(JSON.stringify([grouped, isolated])).not.toContain(userId);
  });

  it("keeps a partially revealed work off named profiles until all credits are revealed", async () => {
    const { workId, authorSlug } = await creditedWork("joint-folio");
    const hiddenAuthor = await seedAuthor(db.client, { linkVisibility: "strictly_isolated" });
    const blindCredit = await seedWorkAuthor(db.client, {
      workId,
      authorId: hiddenAuthor,
      role: "coauthor",
      sortOrder: 1,
      stageAliasCode: "署名甲",
      isRevealed: 0,
    });
    await db.client.execute({
      sql: "UPDATE work_authors SET stage_alias_code = '署名甲' WHERE work_id = ?",
      args: [workId],
    });
    expect((await view("joint-folio"))?.bylines).toEqual({
      kind: "anonymous",
      stageAliasCode: "署名甲",
    });
    expect((await loadAuthorProfile(db.client, authorSlug))?.works).toEqual([]);
    await db.client.execute({
      sql: "UPDATE work_authors SET is_revealed = 1 WHERE id = ?",
      args: [blindCredit],
    });
    expect((await loadAuthorProfile(db.client, authorSlug))?.works).toMatchObject([
      {
        slug: "joint-folio",
        bylines: { kind: "signed", authors: [{ slug: authorSlug }] },
      },
    ]);
  });

  it("uses the explicit judge profile binding, not the backing account of a free signature", async () => {
    const event = await volume();
    const judge = await judgeProfile(event.eventId, "official-column");
    await seedReview(db.client, {
      ...event,
      judgeId: judge.judgeId,
      reviewerUserId: judge.userId,
      bodyHtml: "<p>评委专栏。</p>",
    });
    await seedReview(db.client, {
      ...event,
      reviewerUserId: judge.userId,
      judgeDisplayName: "自由署名",
      bodyHtml: "<p>自由文章。</p>",
    });
    expect((await loadAuthorProfile(db.client, "official-column"))?.reviews).toMatchObject([
      { excerptText: "评委专栏。" },
    ]);
  });

  it("keeps four-way discussion echoes and their counts the same for guests and suspended accounts", async () => {
    const { workId, ownerId } = await creditedWork("discussion-folio");
    const event = await volume();
    const submissionId = await seedSubmission(db.client, { ...event, workId });
    await seedReview(db.client, { ...event, submissionId });
    for (const visibility of ["public", "members_only"] as const) {
      await seedSalonPost(db.client, {
        userId: ownerId,
        channel: "threads",
        visibility,
        referencedWorkIds: [workId],
        title: visibility === "public" ? "公开创作谈" : "内部创作谈",
      });
    }
    const guest = (await view("discussion-folio"))?.backlinks;
    expect(guest).toMatchObject({
      volume: { slug: "reader-volume" },
      eventReviews: { count: 1 },
      totalSalonEchoCount: 1,
      salonEchoes: [{ title: "公开创作谈" }],
    });
    expect(
      (await view("discussion-folio", { id: ownerId, status: "suspended" }))?.backlinks,
    ).toEqual(guest);
    expect(
      (await view("discussion-folio", { id: ownerId, status: "active" }))?.backlinks
        .totalSalonEchoCount,
    ).toBe(2);
  });

  it("omits raw source for a sealed or blind work and for a signed work without opt-in", async () => {
    const rawCustomCss = "/* editorial note */ .ornament { letter-spacing: .02em; }";
    const compiledScopedCss = scopeWorkskinCss(rawCustomCss, CSS_WORK).css;
    const { workId, ownerId } = await creditedWork(CSS_WORK.workSlug, {
      id: CSS_WORK.workId,
      visibility: "submitted_sealed",
      rawCustomCss,
      compiledScopedCss,
      typographyConfigJson: '{"shareCustomCssSource":true}',
    });
    const reader = { id: ownerId, status: "active" } as const;
    expect(await view(CSS_WORK.workSlug, reader)).toBeNull();
    await db.client.execute({
      sql: "UPDATE works SET visibility = 'published' WHERE id = ?",
      args: [workId],
    });
    await db.client.execute({
      sql: "UPDATE work_authors SET is_revealed = 0, stage_alias_code = '署名甲' WHERE work_id = ?",
      args: [workId],
    });
    const blind = await view(CSS_WORK.workSlug, reader);
    expect(blind?.rawCustomCssSource).toBeNull();
    expect(blind?.compiledScopedCss).toContain(".ws-ornament");
    expect(blind?.compiledScopedCss).not.toContain("editorial note");
    await db.client.execute({
      sql: "UPDATE work_authors SET is_revealed = 1 WHERE work_id = ?",
      args: [workId],
    });
    await db.client.execute({
      sql: "UPDATE works SET typography_config_json = ? WHERE id = ?",
      args: ['{"shareCustomCssSource":false}', workId],
    });
    expect((await view(CSS_WORK.workSlug, reader))?.rawCustomCssSource).toBeNull();
  });

  it("renders only the preview DTO and treats an unrouteable identifier like a missing slug", async () => {
    const { workId } = await creditedWork("preview-folio", {
      contentHtml: "<p>一页 <em>纸本。</em></p>",
      typographyConfigJson: '{"shareCustomCssSource":true}',
    });
    await db.client.execute({
      sql: "UPDATE work_authors SET is_revealed = 0, stage_alias_code = '署名甲' WHERE work_id = ?",
      args: [workId],
    });
    const response = await preview("preview-folio");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const output: unknown = await response.json();
    expect(output).toEqual({
      preview: {
        slug: "preview-folio",
        title: "preview-folio",
        motifTag: "",
        bylines: { kind: "anonymous", stageAliasCode: "署名甲" },
        wordCount: 2,
        excerpt: "一页 纸本。",
        isRevealed: false,
      },
    });
    const missing = await preview("not-found-folio");
    const invalid = await preview(NON_CANONICAL_SLUG);
    expect([missing.status, invalid.status]).toEqual([404, 404]);
    expect(await invalid.text()).toBe(await missing.text());
  });

  it("orders visible blind neighbours by a digest even when submission chronology changes", async () => {
    const event = await volume();
    const books = [];
    for (const [index, slug] of ["north-folio", "east-folio", "west-folio"].entries()) {
      const { workId } = await creditedWork(slug);
      const submissionId = await seedSubmission(db.client, {
        ...event,
        workId,
        initialSubmittedAt: isoAt(index * 1000),
      });
      const digest = createHash("sha256").update(`${event.eventId}:${workId}`).digest("hex");
      books.push({ slug, submissionId, digest });
    }
    books.sort((a, b) => a.digest.localeCompare(b.digest));
    const [first, middle, last] = books;
    if (!first || !middle || !last) throw new Error("Missing volume work fixtures");
    const expected = { prevWork: { slug: first.slug }, nextWork: { slug: last.slug } };
    expect(await navigation(middle.slug)).toMatchObject(expected);
    await db.client.execute({
      sql: "UPDATE event_submissions SET initial_submitted_at = ? WHERE id = ?",
      args: [isoAt(30_000), first.submissionId],
    });
    expect(await navigation(middle.slug)).toMatchObject(expected);
  });

  it("only links to routable published slugs in the guest event volume", async () => {
    const event = await volume();
    const { workId } = await creditedWork("selected-folio");
    await seedSubmission(db.client, { ...event, workId });
    for (const [slug, visibility] of [
      [NON_CANONICAL_SLUG, "published"],
      ["internal-folio", "members_only"],
    ] as const) {
      const storedId = await seedWork(db.client, { slug, visibility });
      await seedSubmission(db.client, { ...event, workId: storedId });
    }
    expect(await navigation("selected-folio")).toEqual({
      prevWork: null,
      nextWork: null,
      randomWorkHref: null,
    });
  });
});

describe("P2 defensive lock — transactional boundaries", () => {
  it("treats an account-wide warning as advisory but still honors the original source lock", async () => {
    const username = "fixture-admin";
    await seedUser(db.client, { username, role: "admin" });
    for (const scope of [`user:${username}`, "ip:fixture-network"]) {
      await db.client.execute({
        sql: `INSERT INTO auth_rate_limits (scope_key, failure_count, window_started_at, locked_until, updated_at)
              VALUES (?, 20, ?, ?, ?)`,
        args: [scope, P2_NOW, isoAt(60_000), P2_NOW],
      });
    }
    expect(
      await checkAuthRateLimit(db.client, { username, ipHash: "fixture-network", now: NOW }),
    ).toMatchObject({ allowed: false, retryAfterSeconds: 60 });
    expect(
      await checkAuthRateLimit(db.client, { username, ipHash: "other-network", now: NOW }),
    ).toEqual({ allowed: true, retryAfterSeconds: 0, lockedScopes: [] });
  });

  it("creates exactly one account, pen name and session from concurrent single-use invite registration", async () => {
    const admin = await seedUser(db.client, { role: "admin" });
    const inviteCode = "FIXTURE-FOLIO-ONCE";
    await seedInviteCode(db.client, {
      code: inviteCode,
      createdById: admin,
      maxUses: 1,
      expiresAt: isoAt(60_000),
    });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        registerWithInvite(
          db.client,
          {
            inviteCode,
            username: `fixture-reader-${index}`,
            initialAuthorSlug: `reader-pen-${index}`,
            initialDisplayName: `Reader ${index}`,
            password: "LocalFixture-Only-2026!",
          },
          { now: NOW, ipHash: `fixture-reader-network-${index}` },
        ),
      ),
    );
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok).map(({ code }) => code)).toEqual(
      Array.from({ length: 19 }, () => "invite_invalid"),
    );
    const { rows } = await db.client.execute(`SELECT (SELECT used_count FROM invite_codes) AS uses,
      (SELECT count(*) FROM users WHERE role = 'member') AS members,
      (SELECT count(*) FROM authors) AS authors, (SELECT count(*) FROM sessions) AS sessions`);
    expect(rows[0]).toMatchObject({ uses: 1, members: 1, authors: 1, sessions: 1 });
  });

  it("rejects a previously opened editor version after audience narrowing without writing a revision", async () => {
    const { workId, ownerId, authorSlug } = await creditedWork("editor-folio");
    const admin = await seedUser(db.client, { role: "admin" });
    expect(
      await takeDownWork(db.client, { workSlug: "editor-folio", actorId: admin, now: NOW }),
    ).toMatchObject({ ok: true, version: 2 });
    expect(
      await publishWork(db.client, {
        actorId: ownerId,
        existingWorkId: workId,
        payload: revision(authorSlug),
        now: NOW,
      }),
    ).toMatchObject({ ok: false, status: 409, currentVersion: 2 });
    expect(await view("editor-folio")).toBeNull();
    expect(
      (
        await db.client.execute({
          sql: "SELECT count(*) AS count FROM work_revisions WHERE work_id = ?",
          args: [workId],
        })
      ).rows[0],
    ).toMatchObject({ count: 0 });
  });

  it("withdraws an untouched recent work but leaves a 16-minute work and its chapter published", async () => {
    const recent = await creditedWork("recent-folio", { initialPublishedAt: isoAt(-14 * 60_000) });
    const older = await creditedWork("older-folio", {
      structureMode: "multi_chapter",
      initialPublishedAt: isoAt(-16 * 60_000),
    });
    await seedChapter(db.client, { workId: older.workId });
    expect(await canSelfWithdrawWork(db.client, recent.workId, recent.ownerId, NOW)).toBe(true);
    expect(
      await withdrawWork(db.client, { workId: recent.workId, actorId: recent.ownerId, now: NOW }),
    ).toMatchObject({ ok: true, visibility: "draft" });
    expect(await canSelfWithdrawWork(db.client, older.workId, older.ownerId, NOW)).toBe(false);
    expect(
      await withdrawWork(db.client, { workId: older.workId, actorId: older.ownerId, now: NOW }),
    ).toMatchObject({ ok: false, status: 409, code: "withdraw_blocked" });
    expect(await view("older-folio")).toMatchObject({ toc: [{ chapterSlug: "chapter-1" }] });
  });

  it("drops the affected review from the public judge profile after D22 while retaining unrelated reviews", async () => {
    const event = await volume();
    const { workId } = await creditedWork("reviewed-folio");
    const judge = await judgeProfile(event.eventId, "reviewer-column");
    const submissionId = await seedSubmission(db.client, { ...event, workId });
    await seedReview(db.client, {
      ...event,
      judgeId: judge.judgeId,
      submissionId,
      bodyHtml: "<p>附篇正文摘录。</p>",
    });
    await seedReview(db.client, {
      ...event,
      judgeId: judge.judgeId,
      bodyHtml: "<p>活动总评。</p>",
    });
    expect((await loadAuthorProfile(db.client, "reviewer-column"))?.reviews).toHaveLength(2);
    const admin = await seedUser(db.client, { role: "admin" });
    expect(
      await takeDownWork(db.client, { workSlug: "reviewed-folio", actorId: admin, now: NOW }),
    ).toMatchObject({ ok: true });
    expect((await loadAuthorProfile(db.client, "reviewer-column"))?.reviews).toMatchObject([
      { excerptText: "活动总评。" },
    ]);
  });

  it("registers durable author-profile invalidation for both bound reviewers and public reading marks in D22", async () => {
    const event = await volume();
    const { workId, authorSlug } = await creditedWork("marked-folio");
    const judge = await judgeProfile(event.eventId, "linked-reviewer");
    const submissionId = await seedSubmission(db.client, { ...event, workId });
    await seedReview(db.client, {
      ...event,
      judgeId: judge.judgeId,
      submissionId,
      reviewerUserId: judge.userId,
    });
    const reader = await seedUser(db.client);
    const readerAuthor = await seedAuthor(db.client, {
      slug: "linked-reader",
      claimedByUserId: reader,
    });
    await seedWorkMark(db.client, {
      userId: reader,
      authorId: readerAuthor,
      targetId: workId,
      readStatus: "done",
    });
    expect((await loadAuthorProfile(db.client, "linked-reader"))?.readingMarks).toHaveLength(1);
    const admin = await seedUser(db.client, { role: "admin" });
    const authorTags = [
      cacheTag.author(authorSlug),
      cacheTag.author("linked-reviewer"),
      cacheTag.author("linked-reader"),
    ];
    expect(
      await takeDownWork(db.client, { workSlug: "marked-folio", actorId: admin, now: NOW }),
    ).toMatchObject({ ok: true, cacheTags: expect.arrayContaining(authorTags) });
    expect(await loadPendingTags(db.client)).toEqual(expect.arrayContaining(authorTags));
    expect((await loadAuthorProfile(db.client, "linked-reader"))?.readingMarks).toEqual([]);
  });
});
