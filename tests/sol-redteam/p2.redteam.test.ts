import { cacheTag } from "@powlshaw/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getPreview } from "../../apps/web/src/app/api/works/[slug]/preview/route";
import { sanitizeWorkHtml, scopeWorkskinCss } from "../../apps/web/src/lib/server/workskin-sandbox";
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
import { withdrawWork } from "../../apps/web/src/server/works/withdraw";
import type { DatabaseHandle } from "../../packages/db/src/client";
import {
  createP2Database,
  isoAt,
  P2_NOW,
  seedAskboxItem,
  seedAuthor,
  seedChapter,
  seedEvent,
  seedInviteCode,
  seedJudge,
  seedReview,
  seedSalonPost,
  seedSiteSetting,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedWorkMark,
} from "../helpers/p2-db";

// Reload route dependencies before registering this suite's mocks in shared workers.
vi.hoisted(() => {
  vi.resetModules();
});

vi.mock("../../apps/web/src/server/db", async (original) => ({
  ...(await original<typeof import("../../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const NOW = new Date(P2_NOW);
const CSS_OPTIONS = {
  workId: "sol-volume-id",
  workSlug: "sol-volume",
  colorSchemePolicy: "custom_only",
} as const;

let db: DatabaseHandle;
beforeEach(async () => {
  db = await createP2Database();
  vi.mocked(getDatabase).mockResolvedValue(db);
});
afterEach(() => db.client.close());

async function ownedWork(slug: string, version = 1) {
  const userId = await seedUser(db.client);
  const authorSlug = `${slug}-pen`;
  const authorId = await seedAuthor(db.client, { slug: authorSlug, claimedByUserId: userId });
  const workId = await seedWork(db.client, { slug, visibility: "published", version });
  await seedWorkAuthor(db.client, { workId, authorId, role: "owner" });
  return { workId, userId, authorId, authorSlug };
}

function reading(slug: string, viewer: { id: string; status: "active" } | null = null) {
  return loadWorkReadingView(db.client, { slug, viewer });
}

function preview(slug: string) {
  return getPreview(new Request(`https://powlshaw.invalid/api/works/${slug}/preview`), {
    params: Promise.resolve({ slug }),
  });
}

async function eventTrack(slug: string, status: string) {
  const eventId = await seedEvent(db.client, { slug, status });
  return { eventId, trackId: await seedTrack(db.client, { eventId }) };
}

async function workForNavigation(slug: string) {
  const work = await loadWorkBySlug(db.client, slug);
  if (!work) throw new Error(`Missing fixture: ${slug}`);
  return work;
}

describe("P2 Sol — authored content boundaries", () => {
  it("scopes ordinary nested utility classes or drops the nested rule, never emitting unnamespaced classes", () => {
    const { css } = scopeWorkskinCss(
      ".chapter { margin: 1em; & .tile { padding: 1em } }",
      CSS_OPTIONS,
    );
    expect(css).toContain(".ws-chapter");
    expect(css).toContain("margin: 1em");
    expect(css).not.toMatch(/(?:^|[^\w-])\.tile\b/u);
  });

  it("allows local decoration and namespaces HTML without retaining disallowed CSS or HTML", () => {
    const { css, warnings } = scopeWorkskinCss(
      '@FoNt-FaCe { font-family: sample; src: local("Sample") } ' +
        '.plate { margin: 1em; z-index: 99999; background-image: url("https://example.invalid/plate.png"); }',
      CSS_OPTIONS,
    );
    expect(css).toContain(".ws-plate");
    expect(css).toMatch(/z-index:\s*20\b/u);
    expect(css).not.toMatch(/font-face|example\.invalid|99999/iu);
    expect(warnings.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["css_at_rule_blocked", "css_external_url"]),
    );

    const result = sanitizeWorkHtml(
      '<div class="fixed inset-0 z-50" data-paperize="1" data-layout="editor" onfocus="noop">folio</div>',
      CSS_OPTIONS.workSlug,
    );
    expect(result.html).toContain('class="ws-fixed ws-inset-0 ws-z-50"');
    expect(result.html).toContain('data-paperize="1"');
    expect(result.html).not.toMatch(/data-layout=|onfocus=/u);
    expect(result.html).toContain("folio");
  });
});

describe("P2 Sol — identity and reading audiences", () => {
  it("aggregates works, relations and public marks under one account while keeping each work's signed pen name", async () => {
    const user = await seedUser(db.client);
    const visible = await seedAuthor(db.client, { slug: "ink-main", claimedByUserId: user });
    const persona = await seedAuthor(db.client, {
      slug: "ink-separated",
      displayName: "Separate Ink",
      claimedByUserId: user,
      linkVisibility: "strictly_isolated",
      inboxRssTokenHash: "fixture-private-rss-41",
    });
    const mainWork = await seedWork(db.client, { slug: "main-folio" });
    const innerWork = await seedWork(db.client, { slug: "separate-folio" });
    await seedWorkAuthor(db.client, { workId: mainWork, authorId: visible });
    await seedWorkAuthor(db.client, { workId: innerWork, authorId: persona });
    await seedWorkMark(db.client, {
      userId: user,
      authorId: persona,
      targetId: mainWork,
      readStatus: "done",
      isPublic: 1,
      shortMemo: "isolated memo 41",
    });
    const [outer, inner, book] = await Promise.all([
      loadAuthorProfile(db.client, "ink-main"),
      loadAuthorProfile(db.client, "ink-separated"),
      reading("main-folio"),
    ]);
    const workSlugs = (profile: typeof outer) => profile?.works.map(({ slug }) => slug).sort();
    expect(workSlugs(outer)).toEqual(["main-folio", "separate-folio"]);
    expect(workSlugs(inner)).toEqual(["main-folio", "separate-folio"]);
    expect(outer?.readingMarks.map(({ shortMemo }) => shortMemo)).toEqual(["isolated memo 41"]);
    expect(inner?.readingMarks.map(({ shortMemo }) => shortMemo)).toEqual(["isolated memo 41"]);
    expect(outer?.relatedAuthors.map(({ slug }) => slug).sort()).toEqual([
      "ink-main",
      "ink-separated",
    ]);
    expect(inner?.relatedAuthors.map(({ slug }) => slug).sort()).toEqual([
      "ink-main",
      "ink-separated",
    ]);
    // Each work keeps the playful signature it was published under.
    expect(outer?.works.find(({ slug }) => slug === "main-folio")?.bylines).toMatchObject({
      kind: "signed",
      authors: [{ slug: "ink-main" }],
    });
    expect(outer?.works.find(({ slug }) => slug === "separate-folio")?.bylines).toMatchObject({
      kind: "signed",
      authors: [{ slug: "ink-separated" }],
    });
    // A public mark is still attributed only to the persona chosen when it was written.
    expect(book?.markSummary?.recentMemos).toMatchObject([
      { author: { slug: "ink-separated" }, mark: { shortMemo: "isolated memo 41" } },
    ]);
    const wire = JSON.stringify([outer, inner, book]);
    for (const privateValue of [user, persona, "fixture-private-rss-41"]) {
      expect(wire).not.toContain(privateValue);
    }
  });

  it("exposes a judge-bound review but never a free review by the same underlying account", async () => {
    const { workId } = await ownedWork("review-subject");
    const reviewer = await seedUser(db.client);
    const authorId = await seedAuthor(db.client, {
      slug: "judging-persona",
      claimedByUserId: reviewer,
      linkVisibility: "strictly_isolated",
    });
    const event = await eventTrack("finished-volume", "concluded");
    const submissionId = await seedSubmission(db.client, { ...event, workId });
    const judgeId = await seedJudge(db.client, {
      eventId: event.eventId,
      userId: reviewer,
      authorId,
    });
    await seedReview(db.client, {
      ...event,
      submissionId,
      judgeId,
      judgeDisplayName: "Public Judge",
      bodyHtml: "<p>Bound assessment</p>",
    });
    await seedReview(db.client, {
      ...event,
      submissionId,
      reviewerUserId: reviewer,
      judgeDisplayName: "Independent Voice",
      bodyHtml: "<p>Free assessment</p>",
    });
    const profile = await loadAuthorProfile(db.client, "judging-persona");
    expect(profile?.reviews.map(({ judgeDisplayName }) => judgeDisplayName)).toEqual([
      "Public Judge",
    ]);
    expect(JSON.stringify(profile)).not.toContain(reviewer);
  });

  it("filters member-only echoes before both counts and slicing and uses the claimed byline", async () => {
    const { workId, userId, authorId, authorSlug } = await ownedWork("catalog-echo");
    await db.client.execute({
      sql: "UPDATE work_authors SET is_revealed = 0, stage_alias_code = ? WHERE work_id = ?",
      args: ["STAGE-41", workId],
    });
    await seedSalonPost(db.client, {
      userId,
      referencedWorkIds: [workId],
      title: "Public mention",
    });
    for (let i = 0; i < 7; i += 1) {
      await seedSalonPost(db.client, {
        userId,
        authorId,
        displayName: authorSlug,
        title: "Member commentary",
        referencedWorkIds: [workId],
        visibility: "members_only",
        lastActivityAt: isoAt(1000 + i),
      });
    }
    const view = await reading("catalog-echo");
    expect(view?.backlinks).toMatchObject({
      totalSalonEchoCount: 1,
      salonEchoes: [expect.objectContaining({ title: "Public mention" })],
    });
    const wire = JSON.stringify(view);
    expect(wire).not.toContain("STAGE-41");
    expect(wire).toContain(authorSlug);
    expect(wire).not.toContain("Member commentary");
  });

  it("requires publication and boolean CSS opt-in", async () => {
    const { workId, userId } = await ownedWork("bound-volume");
    const rawCss = "/* private note 41 */ .paper { margin: 1em }";
    const viewer = { id: userId, status: "active" } as const;
    for (const value of [undefined, false, "true", 1, true]) {
      await db.client.execute({
        sql: "UPDATE works SET typography_config_json = ?, raw_custom_css = ? WHERE id = ?",
        args: [JSON.stringify({ shareCustomCssSource: value }), rawCss, workId],
      });
      const view = await reading("bound-volume", viewer);
      expect(view?.rawCustomCssSource).toBe(value === true ? rawCss : null);
    }
    await db.client.execute({
      sql: "UPDATE works SET visibility = 'members_only' WHERE id = ?",
      args: [workId],
    });
    expect((await reading("bound-volume", viewer))?.rawCustomCssSource).toBeNull();
    await db.client.execute({
      sql: "UPDATE works SET visibility = 'published' WHERE id = ?",
      args: [workId],
    });
    await db.client.execute({
      sql: "UPDATE work_authors SET is_revealed = 0, stage_alias_code = 'STAGE-42' WHERE work_id = ?",
      args: [workId],
    });
    expect((await reading("bound-volume", viewer))?.rawCustomCssSource).toBe(rawCss);
  });

  it("makes a guest's denied previews indistinguishable from a missing work", async () => {
    const ulid = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    await seedWork(db.client, { slug: ulid });
    const denied = [ulid];
    for (const visibility of ["members_only", "submitted_sealed", "draft"] as const) {
      const slug = `catalog-${visibility.replaceAll("_", "-")}`;
      await seedWork(db.client, { slug, visibility });
      denied.push(slug);
    }
    const absent = await preview("catalog-missing");
    expect(absent.status).toBe(404);
    const absence = await absent.text();
    for (const slug of denied) {
      const response = await preview(slug);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(absence);
      expect(response.headers.get("cache-control")).toMatch(/private.*no-store/u);
      expect(response.headers.get("vary")).toContain("Cookie");
    }
  });

  it("returns claimed bylines and plain text without private identifiers in previews", async () => {
    const { workId, authorId, authorSlug, userId } = await ownedWork("masked-volume");
    await db.client.execute({
      sql: "UPDATE works SET content_html = ?, raw_custom_css = ?, motif_tag = ? WHERE id = ?",
      args: ["<p>Visible <em>folio</em></p>", "/* private-source-41 */", "copper", workId],
    });
    await db.client.execute({
      sql: "UPDATE work_authors SET is_revealed = 0, stage_alias_code = ? WHERE work_id = ?",
      args: ["STAGE-43", workId],
    });
    const response = await preview("masked-volume");
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toEqual({
      preview: {
        slug: "masked-volume",
        title: "masked-volume",
        motifTag: "copper",
        wordCount: 2,
        excerpt: "Visible folio",
        isRevealed: true,
        bylines: { kind: "signed", authors: [expect.objectContaining({ slug: authorSlug })] },
      },
    });
    for (const privateValue of [authorId, "STAGE-43", userId, workId, "private-source-41"]) {
      expect(JSON.stringify(body)).not.toContain(privateValue);
    }
  });

  it("keeps neighbours in slug order after reversing submission chronology", async () => {
    const event = await eventTrack("blind-order", "review");
    const entries = [];
    for (const slug of ["blind-oak", "blind-ash", "blind-yew"]) {
      const work = await ownedWork(slug);
      await db.client.execute({
        sql: "UPDATE work_authors SET is_revealed = 0, stage_alias_code = ? WHERE work_id = ?",
        args: [`STAGE-${slug}`, work.workId],
      });
      await seedSubmission(db.client, { ...event, workId: work.workId });
      entries.push({
        slug,
        id: work.workId,
      });
    }
    entries.sort((left, right) => left.slug.localeCompare(right.slug));
    const [prev, mid, next] = entries;
    if (!prev || !mid || !next) throw new Error("Missing blind order fixtures");
    const work = await workForNavigation(mid.slug);
    for (const direction of [1, -1]) {
      for (const [index, entry] of entries.entries()) {
        const stamp = isoAt(direction * (index + 1) * 10_000);
        await db.client.execute({
          sql: "UPDATE event_submissions SET initial_submitted_at = ? WHERE work_id = ?",
          args: [stamp, entry.id],
        });
        await db.client.execute({
          sql: "UPDATE works SET created_at = ? WHERE id = ?",
          args: [stamp, entry.id],
        });
      }
      expect(
        await computeAdjacentNavigation(db.client, { work, viewerMember: null, now: P2_NOW }),
      ).toMatchObject({
        prevWork: { slug: prev.slug, bylineLabel: `${prev.slug}-pen` },
        nextWork: { slug: next.slug, bylineLabel: `${next.slug}-pen` },
      });
    }
  });

  it("offers all published works and excludes members-only works from guest random navigation", async () => {
    await ownedWork("random-origin");
    const partial = await ownedWork("random-partial");
    const unnamed = await seedAuthor(db.client, { slug: "secondary-pen" });
    await seedWorkAuthor(db.client, {
      workId: partial.workId,
      authorId: unnamed,
      isRevealed: 0,
      role: "coauthor",
      sortOrder: 1,
    });
    await seedWork(db.client, { slug: "random-restricted", visibility: "members_only" });
    const work = await workForNavigation("random-origin");
    const randomHref = async () =>
      (await computeAdjacentNavigation(db.client, { work, viewerMember: null })).randomWorkHref;
    expect(await randomHref()).toBe("/works/random-partial");
    await ownedWork("random-signed");
    expect(["/works/random-partial", "/works/random-signed"]).toContain(await randomHref());
  });
});

describe("P2 Sol — rate limits, concurrent writes, and takedown", () => {
  it("bounds seeded login lockouts to the originating source, not the administrator's username", async () => {
    const username = "test-admin";
    await seedUser(db.client, { username, role: "admin" });
    for (const scope of [
      "user_ip:test-admin:fixture-a",
      "user_ip:test-admin:fixture-b",
      "ip:fixture-a",
    ]) {
      await db.client.execute({
        sql: "INSERT INTO auth_rate_limits (scope_key, failure_count, window_started_at, locked_until, updated_at) VALUES (?, 20, ?, ?, ?)",
        args: [scope, P2_NOW, isoAt(60_000), P2_NOW],
      });
    }
    expect(
      await checkAuthRateLimit(db.client, { username, ipHash: "fixture-a", now: NOW }),
    ).toMatchObject({ allowed: false, retryAfterSeconds: 60 });
    expect(
      await checkAuthRateLimit(db.client, { username, ipHash: "fixture-c", now: NOW }),
    ).toEqual({ allowed: true, retryAfterSeconds: 0, lockedScopes: [] });
  });

  it("atomically redeems a single-use fixture invite for exactly one of twenty different test accounts", async () => {
    const inviteCode = "PS-SOL-ONLY-ONCE";
    const admin = await seedUser(db.client, { role: "admin" });
    await seedInviteCode(db.client, { code: inviteCode, createdById: admin, maxUses: 1 });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        registerWithInvite(
          db.client,
          {
            inviteCode,
            username: `member-${index}`,
            initialAuthorSlug: `folio-${index}`,
            initialDisplayName: `Reader ${index}`,
            password: "FixturePass-Only-41!",
          },
          { ipHash: `fixture-${index}`, now: NOW },
        ),
      ),
    );
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(
      results.filter((result) => !result.ok).every((result) => result.code === "invite_invalid"),
    ).toBe(true);
    const result = await db.client.execute(
      "SELECT (SELECT used_count FROM invite_codes) AS uses, (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM authors) AS authors, (SELECT count(*) FROM sessions) AS sessions",
    );
    expect(result.rows[0]).toMatchObject({ uses: 1, users: 2, authors: 1, sessions: 1 });
  });

  it("accepts one concurrent version writer, leaves one revision, and returns the new version to the loser", async () => {
    const { workId, userId, authorSlug } = await ownedWork("one-version", 7);
    const base: PublishWorkPayload = {
      expectedVersion: 7,
      title: "Folio",
      subtitleHook: "",
      motifTag: "paper",
      structureMode: "single",
      contentDocJson: null,
      contentHtml: "<p>Folio</p>",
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
    // Both requests finish their preflight before either writer enters the real SQLite write
    // transaction. Serialize transaction acquisition, as the fixture has one connection.
    const latch = () => {
      let release: () => void = () => undefined;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { ready, release };
    };
    const contenderArrived = latch();
    const winnerFinished = latch();
    const realTransaction = db.client.transaction.bind(db.client);
    const acquire = vi
      .spyOn(db.client, "transaction")
      .mockImplementationOnce(async () => {
        await contenderArrived.ready;
        return realTransaction("write");
      })
      .mockImplementationOnce(async () => {
        contenderArrived.release();
        await winnerFinished.ready;
        return realTransaction("write");
      });
    const publish = (title: string) =>
      publishWork(db.client, {
        actorId: userId,
        existingWorkId: workId,
        payload: { ...base, title },
        now: NOW,
      });
    const [winner, loser] = await Promise.all([
      publish("Folio A").finally(() => winnerFinished.release()),
      publish("Folio B"),
    ]).finally(() => acquire.mockRestore());
    expect(winner.ok).toBe(true);
    expect(loser).toMatchObject({ code: "version_conflict", status: 409, currentVersion: 8 });
    expect(await workForNavigation("one-version")).toMatchObject({ version: 8, title: "Folio A" });
    const revisions = await db.client.execute({
      sql: "SELECT count(*) AS total FROM work_revisions WHERE work_id = ?",
      args: [workId],
    });
    expect(revisions.rows[0]?.["total"]).toBe(1);
  });

  it("rejects a 16-minute withdrawal and a recent work with reader interaction without state changes", async () => {
    const old = await ownedWork("late-withdraw", 4);
    const engaged = await ownedWork("marked-withdraw", 4);
    await seedWorkMark(db.client, {
      userId: await seedUser(db.client),
      targetId: engaged.workId,
      liked: 1,
    });
    for (const [target, elapsed] of [
      [old, 16],
      [engaged, 1],
    ] as const) {
      expect(
        await withdrawWork(db.client, {
          actorId: target.userId,
          workId: target.workId,
          now: new Date(isoAt(elapsed * 60_000)),
        }),
      ).toMatchObject({ ok: false, status: 409, code: "withdraw_blocked" });
    }
    for (const slug of ["late-withdraw", "marked-withdraw"]) {
      expect(await workForNavigation(slug)).toMatchObject({ visibility: "published", version: 4 });
    }
  });

  it("atomically persists immediate D22 restrictions with their durable invalidation intent", async () => {
    const { workId, userId, authorSlug } = await ownedWork("retract-volume", 5);
    const admin = await seedUser(db.client, { role: "admin" });
    const chapter = await seedChapter(db.client, { workId, visibility: "published" });
    const event = await eventTrack("retract-event", "concluded");
    const submissionId = await seedSubmission(db.client, { ...event, workId });
    const review = await seedReview(db.client, { ...event, submissionId });
    const post = await seedSalonPost(db.client, {
      userId,
      referencedWorkIds: [workId],
      visibility: "public",
    });
    const ask = await seedAskboxItem(db.client, {
      senderUserId: userId,
      targetWorkId: workId,
      status: "answered_public",
    });
    for (const [type, id] of [
      ["work", workId],
      ["work_chapter", chapter],
      ["review", review],
      ["salon", post],
    ] as const) {
      await db.client.execute({
        sql: "INSERT INTO search_documents (doc_type, entity_id, related_work_id, visibility_scope, is_spoiler_zone, plain_excerpt_text, updated_at) VALUES (?, ?, ?, 'public', 0, 'fixture', ?)",
        args: [type, id, workId, P2_NOW],
      });
    }
    await seedSiteSetting(db.client, "clock.excluded_work_ids", ["prior-fixture"]);
    await seedSiteSetting(db.client, "cache.pending_tags", [cacheTag.work("prior-fixture")]);
    expect((await preview("retract-volume")).status).toBe(200);
    expect(
      await takeDownWork(db.client, { actorId: admin, workSlug: "retract-volume", now: NOW }),
    ).toMatchObject({ ok: true, version: 6 });
    expect((await preview("retract-volume")).status).toBe(404);
    await expect(reading("retract-volume")).resolves.toBeNull();
    const state = await db.client.execute({
      sql: `SELECT (SELECT visibility FROM work_chapters WHERE id = ?) AS chapter,
                   (SELECT visibility FROM salon_posts WHERE id = ?) AS post,
                   (SELECT status FROM askbox_items WHERE id = ?) AS ask,
                   (SELECT count(*) FROM search_documents WHERE related_work_id = ? AND visibility_scope <> 'members_only') AS public_docs,
                   (SELECT value_json FROM site_settings WHERE key = 'clock.excluded_work_ids') AS clock`,
      args: [chapter, post, ask, workId],
    });
    expect(state.rows[0]).toMatchObject({
      chapter: "members_only",
      post: "members_only",
      ask: "answered_held",
      public_docs: 0,
      clock: JSON.stringify(["prior-fixture", workId]),
    });
    expect(await loadPendingTags(db.client)).toEqual(
      expect.arrayContaining([
        cacheTag.work("prior-fixture"),
        cacheTag.work("retract-volume"),
        cacheTag.author(authorSlug),
        cacheTag.event("retract-event"),
        cacheTag.reviews(event.eventId),
        cacheTag.salon(),
        cacheTag.searchFacets(),
        cacheTag.feed(),
      ]),
    );
  });

  it("does not acknowledge D22 success when the transaction cannot persist its invalidation intent", async () => {
    const { workId } = await ownedWork("cache-fault", 11);
    const admin = await seedUser(db.client, { role: "admin" });
    await db.client.execute(`CREATE TRIGGER fixture_pending_io_error BEFORE INSERT ON site_settings
      WHEN NEW.key = 'cache.pending_tags' BEGIN SELECT RAISE(ABORT, 'fixture pending tag write failure'); END`);
    const outcome = await Promise.resolve()
      .then(() => takeDownWork(db.client, { actorId: admin, workSlug: "cache-fault", now: NOW }))
      .catch(() => ({ ok: false }));
    expect(outcome.ok).toBe(false);
    expect(await workForNavigation("cache-fault")).toMatchObject({
      visibility: "published",
      version: 11,
    });
    expect(
      (
        await db.client.execute({
          sql: "SELECT key FROM site_settings WHERE value_json LIKE ?",
          args: [`%${workId}%`],
        })
      ).rows,
    ).toHaveLength(0);
  });
});
