import { createHash } from "node:crypto";

import type {
  SubmitAskboxQuestionInput,
  UpsertEventInput,
  UpsertReviewInput,
} from "@powlshaw/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { strFromU8, unzipSync } from "../../apps/web/node_modules/fflate/esm/index.mjs";
import {
  APPENDIX_SEPARATOR,
  buildReviewWorkbook,
  parseReviewWorkbook,
  type ReviewWorkbookRecord,
} from "../../apps/web/src/lib/server/xlsx-bridge";
import { getAskboxInbox, getAskboxRssItems } from "../../apps/web/src/server/askbox/queries";
import { answerAskboxItem, submitAskboxQuestion } from "../../apps/web/src/server/askbox/write";
import { loadAuthorProfile } from "../../apps/web/src/server/auth/author-profile";
import { runEventsTick } from "../../apps/web/src/server/events/cron";
import { getEventVolumeView } from "../../apps/web/src/server/events/queries";
import { advanceEvent, createEvent } from "../../apps/web/src/server/events/state";
import { setWorkDisclosure } from "../../apps/web/src/server/works/disclosure";
import { evaluateGate } from "../../apps/web/src/server/proxy/gate";
import { getReviewEventView } from "../../apps/web/src/server/reviews/queries";
import { upsertReview } from "../../apps/web/src/server/reviews/write";
import { publishWork, type PublishWorkPayload } from "../../apps/web/src/server/works/publish";
import type { LibsqlClient } from "../../packages/db/src/client";
import fixture from "../fixtures/sol-redteam-p4.json";
import {
  createP2Database,
  seedAuthor,
  seedEvent,
  seedJudge,
  seedReview,
  seedSession,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "../helpers/p2-db";

const { afterResponse } = vi.hoisted(() => ({
  afterResponse: vi.fn<(callback: () => void | Promise<void>) => void>(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  after: afterResponse,
}));

const NOW = new Date(fixture.clock);
const LATER = "2027-01-11T12:00:00.125Z";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
let db: LibsqlClient;

beforeEach(async () => {
  ({ client: db } = await createP2Database());
});

afterEach(() => {
  db.close();
  afterResponse.mockReset();
});

function ok<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) throw new Error("Fixture action did not succeed");
  return result as Extract<T, { ok: true }>;
}

async function event(
  status = "review",
  options: { anonymous?: boolean; sealed?: boolean; reviewDeadline?: string } = {},
) {
  const eventId = await seedEvent(db, {
    id: "sol-event",
    slug: fixture.eventSlug,
    status,
    blindReleaseMode: options.sealed ? "at_deadline" : "immediate",
    reviewDeadlineAt: options.reviewDeadline ?? LATER,
  });
  await db.execute({
    sql: "UPDATE events SET writing_deadline_at = ?, capabilities_config_json = ? WHERE id = ?",
    args: [
      fixture.clock,
      JSON.stringify({ visibilityMode: options.anonymous ? "stage_anonymous" : "public_signed" }),
      eventId,
    ],
  });
  const trackId = await seedTrack(db, { eventId, slug: fixture.trackSlug });
  return { eventId, trackId };
}

type EventFixture = Awaited<ReturnType<typeof event>>;

async function author(slug: string, userId?: string, isolated = false) {
  const owner = userId ?? (await seedUser(db));
  const id = await seedAuthor(db, {
    slug,
    claimedByUserId: owner,
    linkVisibility: isolated ? "strictly_isolated" : "public_grouped",
  });
  return { userId: owner, id, slug };
}

async function entry(
  f: EventFixture,
  options: {
    slug?: string;
    visibility?: "published" | "submitted_sealed";
    anonymous?: boolean;
    order?: number;
  } = {},
) {
  const slug = options.slug ?? "sol-work";
  const workId = await seedWork(db, {
    id: `internal-${slug}`,
    slug,
    title: `作品-${slug}`,
    visibility: options.visibility ?? "published",
    initialPublishedAt: fixture.clock,
    createdAt: fixture.clock,
  });
  const owner = await author(`pen-${slug}`);
  await seedWorkAuthor(db, {
    workId,
    authorId: owner.id,
    stageAliasCode: options.anonymous ? "Q7WR" : null,
    isRevealed: options.anonymous ? 0 : 1,
  });
  const submissionId = await seedSubmission(db, {
    ...f,
    workId,
    initialSubmittedAt: fixture.clock,
    sortOrder: options.order ?? 0,
  });
  return { workId, slug, owner, submissionId };
}

function publishInput(
  authorSlugs: string[],
  overrides: Partial<PublishWorkPayload> = {},
): PublishWorkPayload {
  return {
    title: "冬日手稿",
    subtitleHook: "",
    motifTag: "",
    structureMode: "single",
    contentDocJson: null,
    contentHtml: "<p>向晚读书。</p>",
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
    authorSlugs,
    eventSlug: fixture.eventSlug,
    trackSlug: fixture.trackSlug,
    isMilestone: false,
    changeNote: "",
    ...overrides,
  };
}

function eventInput(capabilities: unknown): UpsertEventInput {
  return {
    parentEventSlug: null,
    slug: fixture.eventSlug,
    title: "冬日正赛",
    category: "powlshaw_main",
    editionNumber: 10,
    roundCode: "R1",
    writingDeadlineAt: fixture.clock,
    reviewDeadlineAt: LATER,
    emblemAssetKey: null,
    coverNumeral: "十",
    capabilities: capabilities as UpsertEventInput["capabilities"],
  };
}

function reviewInput(
  workSlug: string,
  overrides: Partial<UpsertReviewInput> = {},
): UpsertReviewInput {
  return {
    eventSlug: fixture.eventSlug,
    trackSlug: fixture.trackSlug,
    workSlug,
    judgeDisplayName: fixture.reviewAlias,
    bodyMarkdown: "读后记：纸上风声。",
    passVote: "pass",
    ...overrides,
  };
}

function question(overrides: Partial<SubmitAskboxQuestionInput> = {}): SubmitAskboxQuestionInput {
  return {
    scopeType: "event_talk",
    targetAuthorSlug: null,
    targetEventSlug: fixture.eventSlug,
    targetWorkSlug: "sol-work",
    senderAuthorSlug: null,
    questionText: "冬日的意象如何取舍？",
    isAnonymous: true,
    ...overrides,
  };
}

async function setMute(authorId: string, mutedUserId: string, muted: boolean) {
  await db.execute({
    sql: muted
      ? "INSERT INTO askbox_mutes (author_id, muted_user_id, created_at) VALUES (?, ?, ?)"
      : "DELETE FROM askbox_mutes WHERE author_id = ? AND muted_user_id = ?",
    args: muted ? [authorId, mutedUserId, fixture.clock] : [authorId, mutedUserId],
  });
}

describe("P4 defensive invariants · events", () => {
  it("keeps new entries signed and their public slugs immutable even on a legacy blind event", async () => {
    await event("writing", { anonymous: true, sealed: true });
    const owner = await author("named-owner");
    const coauthor = await author("named-coauthor", owner.userId);
    const payload = publishInput([owner.slug, coauthor.slug], { slug: "named-manuscript" });
    const submission = ok(
      await publishWork(db, { actorId: owner.userId, existingWorkId: null, payload, now: NOW }),
    );
    const stored = await db.execute({
      sql: "SELECT visibility FROM works WHERE id = ?",
      args: [submission.workId],
    });
    expect(stored.rows[0]?.["visibility"]).toBe("published");
    expect(submission.workSlug).toBe("named-manuscript");
    const credits = await db.execute({
      sql: "SELECT stage_alias_code, is_revealed FROM work_authors WHERE work_id = ?",
      args: [submission.workId],
    });
    expect(credits.rows).toHaveLength(2);
    for (const credit of credits.rows) {
      expect(credit).toMatchObject({ stage_alias_code: null, is_revealed: 1 });
    }
    expect(
      await publishWork(db, {
        actorId: owner.userId,
        existingWorkId: submission.workId,
        payload: { ...payload, slug: "renamed-manuscript", expectedVersion: 1 },
        now: NOW,
      }),
    ).toMatchObject({ ok: false, code: "slug_immutable" });
  });

  it("orders anonymous volume entries by the stable event hash and omits author and time metadata", async () => {
    const f = await event("review", { anonymous: true });
    const slugs = ["first-work", "second-work", "third-work"];
    const order = slugs.toSorted((left, right) =>
      sha256(`${f.eventId}:internal-${left}`).localeCompare(
        sha256(`${f.eventId}:internal-${right}`),
      ),
    );
    for (const [index, slug] of order.toReversed().entries()) {
      await entry(f, { slug, anonymous: true, order: index });
    }
    const volume = await getEventVolumeView(db, { eventSlug: fixture.eventSlug });
    const entries = volume?.sections.flatMap((section) => section.entries) ?? [];
    expect(entries.map((item) => ("slug" in item ? item.slug : null))).toEqual(order);
    for (const row of entries) {
      expect(row).toMatchObject({
        bylines: { kind: "anonymous" },
        publishedDateLabel: null,
        stampBadge: null,
      });
    }
    expect(JSON.stringify(entries)).not.toMatch(
      /pen-|internal-|user_id|createdAt|created_at|initialSubmittedAt|initial_submitted_at/,
    );
    expect(JSON.stringify(entries)).not.toContain(fixture.clock);
  });

  it("blocks competing staff from sealed work and allows neutral staff", async () => {
    const f = await event("review", { anonymous: true, sealed: true });
    const work = await entry(f, { visibility: "submitted_sealed", anonymous: true });
    const competing = await seedUser(db, { role: "admin" });
    const neutral = await seedUser(db, { role: "admin" });
    await seedJudge(db, { eventId: f.eventId, userId: competing });
    const check = async (userId: string, token: string) => {
      await seedSession(db, {
        userId,
        tokenHash: sha256(token),
        expiresAt: LATER,
        createdAt: fixture.clock,
      });
      return evaluateGate({
        client: db,
        pathname: `/works/${work.slug}`,
        sessionToken: token,
        nowSeconds: Math.floor(NOW.getTime() / 1000),
      });
    };
    expect(await check(competing, "fixture-competing-staff-session")).toMatchObject({
      kind: "rewrite",
      status: 403,
    });
    expect(await check(neutral, "fixture-neutral-staff-session")).toMatchObject({
      kind: "pass",
      reason: "work_sealed_neutral_admin",
    });
  });

  it("allows a participating admin to advance the lifecycle without revealing a sibling submission", async () => {
    const f = await event("prep", { anonymous: true, reviewDeadline: fixture.clock });
    const parent = await seedEvent(db, { slug: "sol-parent", status: "talk" });
    const trackId = await seedTrack(db, { eventId: parent });
    const competing = await seedUser(db, { role: "admin" });
    const competitorPen = await author("parent-only-pen", competing, true);
    const parentWork = await seedWork(db, { slug: "parent-entry" });
    await seedWorkAuthor(db, { workId: parentWork, authorId: competitorPen.id });
    await seedSubmission(db, { eventId: parent, trackId, workId: parentWork });
    await db.execute({
      sql: "UPDATE events SET parent_event_id = ? WHERE id = ?",
      args: [parent, f.eventId],
    });
    expect(
      await advanceEvent(db, {
        actorId: competing,
        eventSlug: fixture.eventSlug,
        targetStatus: "writing",
        expectedVersion: 1,
        now: NOW,
      }),
    ).toMatchObject({ ok: true, status: "writing" });
    await db.execute({
      sql: "UPDATE events SET status = 'review' WHERE id = ?",
      args: [f.eventId],
    });
    const work = await entry(f, { anonymous: true });
    expect(
      await advanceEvent(db, {
        actorId: competing,
        eventSlug: fixture.eventSlug,
        targetStatus: "talk",
        expectedVersion: 2,
        now: NOW,
      }),
    ).toMatchObject({ ok: true, status: "talk" });
    expect(
      (
        await db.execute({
          sql: "SELECT status, version FROM events WHERE id = ?",
          args: [f.eventId],
        })
      ).rows[0],
    ).toMatchObject({ status: "talk", version: 3 });
    expect(
      (
        await db.execute({
          sql: "SELECT is_revealed FROM work_authors WHERE work_id = ?",
          args: [work.workId],
        })
      ).rows[0]?.["is_revealed"],
    ).toBe(0);
    expect(afterResponse).not.toHaveBeenCalled();
  });

  it("does not release seals or reveal author credits at the cutoff", async () => {
    const f = await event("writing", { anonymous: true, sealed: true });
    const work = await entry(f, { anonymous: true, visibility: "submitted_sealed" });
    expect(
      (await runEventsTick(db, { now: new Date(NOW.getTime() - 1) })).releasedSealedWorks,
    ).toBe(0);
    expect((await runEventsTick(db, { now: NOW })).releasedSealedWorks).toBe(0);
    expect((await runEventsTick(db, { now: NOW })).releasedSealedWorks).toBe(0);
    expect(
      (
        await db.execute({
          sql: "SELECT w.visibility, wa.is_revealed FROM works w JOIN work_authors wa ON wa.work_id = w.id WHERE w.id = ?",
          args: [work.workId],
        })
      ).rows[0],
    ).toMatchObject({ visibility: "submitted_sealed", is_revealed: 0 });
  });

  it("refuses each deferred capability at the persistence boundary and leaves dormant tables untouched", async () => {
    const admin = await seedUser(db, { role: "admin" });
    for (const [key, value] of Object.entries(fixture.deferredCapabilities)) {
      expect(
        await createEvent(
          db,
          admin,
          eventInput({ visibilityMode: "public_signed", [key]: value }),
          NOW,
        ),
      ).toMatchObject({ ok: false, status: 400 });
    }
    expect((await db.execute("SELECT id FROM events")).rows).toHaveLength(0);
    for (const table of fixture.dormantTables) {
      expect((await db.execute(`SELECT count(*) AS total FROM ${table}`)).rows[0]?.["total"]).toBe(
        0,
      );
    }
  });

  it("persists a valid talk thread ID and refuses a value that is not a thread ID", async () => {
    const admin = await seedUser(db, { role: "admin" });
    const capabilities = {
      visibilityMode: "public_signed",
      allowOfflineKeywordsDisplay: true,
      talkSummaryThreadId: "winter_summary-10",
    };
    expect(
      await createEvent(
        db,
        admin,
        eventInput({ ...capabilities, talkSummaryThreadId: "/not-a-thread" }),
        NOW,
      ),
    ).toMatchObject({ ok: false, status: 400 });
    const created = ok(await createEvent(db, admin, eventInput(capabilities), NOW));
    const rows = await db.execute({
      sql: "SELECT capabilities_config_json FROM events WHERE id = ?",
      args: [created.eventId],
    });
    expect(JSON.parse(String(rows.rows[0]?.["capabilities_config_json"]))).toMatchObject(
      capabilities,
    );
  });

  it("schedules FTS after committed reveal and preserves the durable fallback when scheduling is unavailable", async () => {
    const f = await event("review", { anonymous: true, reviewDeadline: fixture.clock });
    const admin = await seedUser(db, { role: "admin" });
    const first = await entry(f, { slug: "first-reveal", anonymous: true });
    const second = await entry(f, { slug: "second-reveal", anonymous: true });
    afterResponse.mockImplementationOnce(() => {
      throw new Error("No response scope");
    });
    for (const work of [first, second]) {
      ok(
        await setWorkDisclosure(db, {
          actorId: admin,
          workSlug: work.slug,
          action: "reveal_bylines",
          expectedVersion: 1,
          now: NOW,
        }),
      );
    }
    expect(afterResponse).toHaveBeenCalled();
    const pending = await db.execute(
      "SELECT count(*) AS total FROM works WHERE needs_search_reindex = 1",
    );
    expect(pending.rows[0]?.["total"]).toBe(2);
    expect(
      (await db.execute("SELECT count(*) AS total FROM search_documents")).rows[0]?.["total"],
    ).toBe(0);
    expect((await runEventsTick(db, { now: NOW, reindexLimit: 1 })).reindexedWorks).toBe(1);
    expect((await runEventsTick(db, { now: NOW })).reindexedWorks).toBe(1);
    expect((await runEventsTick(db, { now: NOW })).reindexedWorks).toBe(0);
    for (const work of [first, second]) {
      const docs = await db.execute({
        sql: `SELECT sd.visibility_scope FROM search_documents sd
        JOIN search_documents_fts fts ON fts.rowid = sd.rowid WHERE sd.entity_id = ?`,
        args: [work.workId],
      });
      expect(docs.rows).toMatchObject([{ visibility_scope: "public" }]);
    }
  });

  it("keeps both on-time and late submissions in the selected track", async () => {
    const f = await event("writing");
    await seedTrack(db, {
      eventId: f.eventId,
      slug: "outside",
      trackVariant: "out_of_comp",
      isOutOfCompBucket: 1,
    });
    const owner = await author("clock-author");
    const onTime = publishInput([owner.slug], { slug: "cutoff-entry" });
    const atCutoff = ok(
      await publishWork(db, {
        actorId: owner.userId,
        existingWorkId: null,
        payload: onTime,
        now: NOW,
      }),
    );
    const later = new Date(NOW.getTime() + 1);
    const afterCutoff = ok(
      await publishWork(db, {
        actorId: owner.userId,
        existingWorkId: null,
        payload: publishInput([owner.slug], { slug: "late-entry" }),
        now: later,
      }),
    );
    ok(
      await publishWork(db, {
        actorId: owner.userId,
        existingWorkId: atCutoff.workId,
        payload: { ...onTime, title: "冬日手稿修订" },
        now: later,
      }),
    );
    const rows = await db.execute({
      sql: "SELECT work_id, track_id, initial_submitted_at FROM event_submissions WHERE event_id = ? ORDER BY initial_submitted_at",
      args: [f.eventId],
    });
    expect(rows.rows).toMatchObject([
      { work_id: atCutoff.workId, track_id: f.trackId, initial_submitted_at: fixture.clock },
      {
        work_id: afterCutoff.workId,
        track_id: f.trackId,
        initial_submitted_at: later.toISOString(),
      },
    ]);
  });
});

describe("P4 defensive invariants · reviews", () => {
  it("keeps a free-alias review out of the signer's profile and strips identity from viewer projections", async () => {
    const f = await event();
    const work = await entry(f);
    const actor = await seedUser(db, { id: fixture.privateReviewerId });
    const pen = await author("reviewers-private-pen", actor, true);
    const written = ok(await upsertReview(db, actor, reviewInput(work.slug), NOW));
    const row = await db.execute({
      sql: "SELECT reviewer_user_id, judge_id FROM reviews WHERE id = ?",
      args: [written.reviewId],
    });
    expect(row.rows[0]).toMatchObject({ reviewer_user_id: actor, judge_id: null });
    for (const viewer of [{}, { actorId: actor }]) {
      const view = await getReviewEventView(db, {
        eventSlug: fixture.eventSlug,
        now: new Date(LATER),
        ...viewer,
      });
      const serialized = JSON.stringify(view);
      expect(serialized).toContain(fixture.reviewAlias);
      expect(serialized).not.toMatch(/reviewer_user_id|reviewerUserId/);
      expect(serialized).not.toContain(actor);
      expect(serialized).not.toContain(pen.slug);
    }
    expect(JSON.stringify(written)).not.toContain(actor);
    expect((await loadAuthorProfile(db, pen.slug))?.reviews).toEqual([]);
  });

  it("keeps one counted vote per account and never changes advancement automatically", async () => {
    const f = await event();
    const work = await entry(f);
    const voter = await seedUser(db);
    ok(await upsertReview(db, voter, reviewInput(work.slug), NOW));
    expect(
      await upsertReview(db, voter, reviewInput(work.slug, { judgeDisplayName: "另一署名" }), NOW),
    ).toMatchObject({ ok: false, status: 409 });
    const votes = await db.execute({
      sql: "SELECT pass_vote FROM reviews WHERE submission_id = ? AND deleted_at IS NULL",
      args: [work.submissionId],
    });
    expect(votes.rows).toMatchObject([{ pass_vote: "pass" }]);
    expect(
      (
        await db.execute({
          sql: "SELECT advancement_status FROM event_submissions WHERE id = ?",
          args: [work.submissionId],
        })
      ).rows[0]?.["advancement_status"],
    ).toBe("none");
  });

  it("denies a self-vote without returning the isolated credit or account identity", async () => {
    const f = await event();
    const work = await entry(f);
    const isolated = await author("secondary-isolated-credit", work.owner.userId, true);
    await db.execute({
      sql: "UPDATE work_authors SET author_id = ? WHERE work_id = ?",
      args: [isolated.id, work.workId],
    });
    const denied = await upsertReview(db, work.owner.userId, reviewInput(work.slug), NOW);
    expect(denied).toMatchObject({ ok: false, status: 403 });
    expect(JSON.stringify(denied)).not.toContain(isolated.slug);
    expect(JSON.stringify(denied)).not.toContain(work.owner.userId);
    expect((await db.execute("SELECT id FROM reviews")).rows).toHaveLength(0);
  });

  it("keeps a deleted review out of the public list and matrix DTO", async () => {
    const f = await event();
    const work = await entry(f);
    for (const [judgeDisplayName, deletedAt] of [
      ["可见短评", null],
      ["已删除评议", fixture.clock],
    ] as const) {
      await seedReview(db, { ...f, submissionId: work.submissionId, judgeDisplayName, deletedAt });
    }
    const serialized = JSON.stringify(
      await getReviewEventView(db, { eventSlug: fixture.eventSlug, now: new Date(LATER) }),
    );
    expect(serialized).toContain("可见短评");
    expect(serialized).not.toContain("已删除评议");
  });

  it("marks exact 240 and the top quartile and provides a bounded excerpt", async () => {
    const f = await event();
    const work = await entry(f);
    for (const length of [96, 100, 110, 180]) {
      const actor = await seedUser(db);
      ok(
        await upsertReview(
          db,
          actor,
          reviewInput(work.slug, {
            judgeDisplayName: `读者${length}`,
            bodyMarkdown: "书".repeat(length),
          }),
          NOW,
        ),
      );
    }
    expect(
      (await db.execute("SELECT is_long_review FROM reviews WHERE judge_display_name = '读者180'"))
        .rows[0]?.["is_long_review"],
    ).toBe(1);
    const actor = await seedUser(db);
    const absolute = await entry(f, { slug: "absolute-length" });
    ok(
      await upsertReview(
        db,
        actor,
        reviewInput(absolute.slug, { judgeDisplayName: "读者240", bodyMarkdown: "书".repeat(240) }),
        NOW,
      ),
    );
    expect(
      (await db.execute("SELECT is_long_review FROM reviews WHERE judge_display_name = '读者240'"))
        .rows[0]?.["is_long_review"],
    ).toBe(1);
    const serialized = JSON.stringify(
      await getReviewEventView(db, { eventSlug: fixture.eventSlug, now: new Date(LATER) }),
    );
    expect(serialized).toContain(`"excerpt60To85":"${"书".repeat(75)}……"`);
  });

  it("round-trips literal text, a tea-room row and one appendix through three ExcelJS cycles", async () => {
    const base = {
      reviewRef: "review-sol-xlsx",
      eventSlug: fixture.eventSlug,
      eventTitle: "冬日正赛",
      trackSlug: fixture.trackSlug,
      trackName: "文学",
      workSlug: "sol-work",
      workTitle: "冬日手稿",
      judgeDisplayName: fixture.xlsx.displayAlias,
      publishedDateLabel: "2027-01-10",
      passVote: "pass",
      isLongReview: true,
      version: 2,
      bodyMarkdown: fixture.xlsx.body,
      citations: [fixture.xlsx.citation],
      postscripts: [fixture.xlsx.postscript],
      secondsCount: 0,
    } satisfies ReviewWorkbookRecord;
    const tea = {
      ...base,
      reviewRef: "review-sol-tea",
      workSlug: null,
      workTitle: "",
      trackSlug: "tea-room",
      trackName: "茶水间",
      bodyMarkdown: fixture.xlsx.teaRoomBody,
      citations: [],
      postscripts: [],
    };
    let records: readonly ReviewWorkbookRecord[] = [base, tea].map((record) => ({
      ...record,
      user_id: fixture.privateReviewerId,
      reviewer_user_id: fixture.privateReviewerId,
    }));
    const expected = [base, tea].map((record) => ({ ...record, eventTitle: "" }));
    for (let round = 0; round < 3; round += 1) {
      const bytes = await buildReviewWorkbook(records, {
        mode: "editorial",
        eventTitle: base.eventTitle,
        exportedAt: fixture.clock,
      });
      const archive = unzipSync(bytes);
      const xml = Object.values(archive)
        .map((file) => strFromU8(file))
        .join("\n");
      expect(strFromU8(archive["xl/workbook.xml"]!)).toContain("_ps_meta");
      expect(xml).not.toMatch(/<f(?:[\s>])|reviewer_user_id|user_id/);
      expect(xml).not.toContain(fixture.privateReviewerId);
      expect(xml.split(APPENDIX_SEPARATOR)).toHaveLength(2);
      const parsed = await parseReviewWorkbook(bytes);
      expect(parsed.errors).toEqual([]);
      expect(parsed.records).toEqual(expected);
      records = parsed.records;
    }
  });
});

describe("P4 defensive invariants · askbox", () => {
  it("applies a mute to only the corresponding coauthor inbox and restores it live", async () => {
    const f = await event("talk");
    const work = await entry(f);
    const coauthor = await author("coauthor-inbox");
    await seedWorkAuthor(db, {
      workId: work.workId,
      authorId: coauthor.id,
      role: "coauthor",
      sortOrder: 1,
    });
    const sender = await seedUser(db);
    await setMute(work.owner.id, sender, true);
    const submitted = ok(await submitAskboxQuestion(db, sender, question(), NOW));
    expect(submitted.status).toBe("pending_private");
    const refs = async (pen: Awaited<ReturnType<typeof author>>) =>
      ok(await getAskboxInbox(db, { authorSlug: pen.slug, actorId: pen.userId })).view.items.map(
        (item) => item.itemRef,
      );
    expect(await refs(work.owner)).toEqual([]);
    expect(await refs(coauthor)).toEqual([submitted.itemRef]);
    await setMute(work.owner.id, sender, false);
    expect(await refs(work.owner)).toEqual([submitted.itemRef]);
    expect(await refs(coauthor)).toEqual([submitted.itemRef]);
  });

  it("allows the unmuted coauthor to answer and projects a shared response per recipient in RSS", async () => {
    const f = await event("talk");
    const work = await entry(f);
    const coauthor = await author("coauthor-rss");
    await seedWorkAuthor(db, {
      workId: work.workId,
      authorId: coauthor.id,
      role: "coauthor",
      sortOrder: 1,
    });
    const sender = await seedUser(db);
    const submitted = ok(await submitAskboxQuestion(db, sender, question(), NOW));
    await setMute(work.owner.id, sender, true);
    const result = await answerAskboxItem(
      db,
      coauthor.userId,
      { itemRef: submitted.itemRef, expectedVersion: 1, answerMarkdown: "在冬天写秋天。" },
      NOW,
    );
    expect(result).toMatchObject({ ok: true, status: "answered_public" });
    expect(await getAskboxRssItems(db, { authorSlug: work.owner.slug })).toEqual([]);
    expect(await getAskboxRssItems(db, { authorSlug: coauthor.slug })).toMatchObject([
      { itemRef: submitted.itemRef },
    ]);
    await setMute(work.owner.id, sender, false);
    expect(await getAskboxRssItems(db, { authorSlug: work.owner.slug })).toMatchObject([
      { itemRef: submitted.itemRef },
    ]);
  });

  it("limits the fourth same-day question per target without consuming another target's quota", async () => {
    const first = await author("quota-first");
    const second = await author("quota-second");
    const sender = await seedUser(db);
    const to = (targetAuthorSlug: string) =>
      question({
        scopeType: "author_room",
        targetAuthorSlug,
        targetEventSlug: null,
        targetWorkSlug: null,
      });
    for (let index = 0; index < 3; index += 1) {
      ok(
        await submitAskboxQuestion(
          db,
          sender,
          to(first.slug),
          new Date(NOW.getTime() + index * 60_000),
        ),
      );
    }
    const fourth = new Date(NOW.getTime() + 180_000);
    expect(await submitAskboxQuestion(db, sender, to(first.slug), fourth)).toMatchObject({
      ok: false,
      status: 429,
    });
    ok(await submitAskboxQuestion(db, sender, to(second.slug), fourth));
  });
});
