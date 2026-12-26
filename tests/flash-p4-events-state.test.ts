import { describe, expect, it } from "vitest";

import type { UpsertEventInput } from "@powlshaw/contracts";

import {
  advanceEvent,
  appendEventErratum,
  createEvent,
  normalizeUtcMilliseconds,
  updateEvent,
} from "../apps/web/src/server/events/state.js";
import { getEventVolumeView, loadEventCountsById } from "../apps/web/src/server/events/queries";
import {
  createP2Database,
  seedAuthor,
  seedJudge,
  seedUser,
  seedTrack,
  seedSubmission,
  seedWork,
  seedWorkAuthor,
  seedReview,
} from "./helpers/p2-db.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const PAST = "2026-11-01T00:00:00.000Z";
const FUTURE = "2027-01-01T00:00:00.000Z";
const NOW_ISO = NOW.toISOString();

function eventInput(overrides: Partial<UpsertEventInput> = {}): UpsertEventInput {
  return {
    parentEventSlug: null,
    slug: "p4-event",
    title: "P4 赛事",
    category: "powlshaw_main",
    editionNumber: 10,
    roundCode: "R1",
    blindReleaseMode: "immediate",
    requireSubmissionAudit: false,
    enablePassTicket: false,
    capabilities: { visibilityMode: "public_signed" } as UpsertEventInput["capabilities"],
    manifestoMarkdown: "",
    writingDeadlineAt: PAST,
    reviewDeadlineAt: FUTURE,
    emblemAssetKey: "vermilion",
    coverNumeral: "十",
    ...overrides,
  };
}

async function prepEvent(): Promise<{
  db: import("../packages/db/src/client").LibsqlClient;
  userId: string;
  eventId: string;
  version: number;
}> {
  const { client: db } = await createP2Database();
  const userId = await seedUser(db, { role: "admin" });
  const created = await createEvent(
    db,
    userId,
    eventInput({
      capabilities: {
        visibilityMode: "public_signed",
      } as UpsertEventInput["capabilities"],
    }),
    NOW,
  );
  if (!created.ok) throw new Error("seed failed");
  return { db, userId, eventId: created.eventId, version: created.version };
}

it("uses publication order, signed results and the keyword setting for legacy events", async () => {
  const { db, eventId, userId } = await prepEvent();
  try {
    const trackId = await seedTrack(db, { eventId });
    const authorId = await seedAuthor(db, { claimedByUserId: userId, displayName: "作者甲" });
    const setKeywords = (enabled: boolean) =>
      db.execute({
        sql: "UPDATE events SET blind_release_mode='at_deadline', capabilities_config_json=? WHERE id=?",
        args: [
          JSON.stringify({
            visibilityMode: "stage_anonymous",
            allowOfflineKeywordsDisplay: enabled,
          }),
          eventId,
        ],
      });
    await setKeywords(true);
    for (const [index, visibility] of (
      ["published", "published", "members_only", "submitted_sealed"] as const
    ).entries()) {
      const workId = await seedWork(db, {
        slug: "story-" + index,
        visibility,
        initialPublishedAt: "2026-0" + (index + 1) + "-01T00:00:00.000Z",
      });
      await seedWorkAuthor(db, { workId, authorId, isRevealed: 0 });
      const submissionId = await seedSubmission(db, {
        eventId,
        trackId,
        workId,
        advancementStatus: "finalist",
      });
      await db.execute({
        sql: "UPDATE event_submissions SET manual_result_label='入围', selected_keywords_json=? WHERE id=?",
        args: [JSON.stringify(["词" + index]), submissionId],
      });
      await seedReview(db, { eventId, trackId, submissionId });
    }
    const view = (audience: "guest" | "member") =>
      getEventVolumeView(db, { eventSlug: "p4-event", audience });
    const guest = await view("guest");
    expect(guest?.reviewCount).toBe(2);
    expect((await loadEventCountsById(db, [eventId])).get(eventId)).toMatchObject({
      workCount: 3,
      reviewCount: 2,
    });
    expect(guest?.sections[0]?.entries).toMatchObject([
      {
        slug: "story-0",
        publishedDateLabel: "2026-01",
        advancementStatus: "finalist",
        manualResultLabel: "入围",
        isFinalist: true,
        bylines: { kind: "signed", authors: [{ displayName: "作者甲" }] },
      },
      { slug: "story-1", publishedDateLabel: "2026-02" },
      { kind: "internal_collection" },
    ]);
    expect(guest?.keywords).toEqual(["词0", "词1"]);
    expect((await view("member"))?.keywords).toEqual(["词0", "词1", "词2"]);
    await setKeywords(false);
    expect((await view("member"))?.keywords).toEqual([]);
    await db.execute({
      sql: "UPDATE events SET taken_down_at=? WHERE id=?",
      args: [NOW_ISO, eventId],
    });
    expect(await view("member")).toBeNull();
  } finally {
    db.close();
  }
});

describe("normalizeUtcMilliseconds", () => {
  it.each([
    ["2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"],
    ["2026-01-02T03:04:05.006Z", "2026-01-02T03:04:05.006Z"],
  ])("accepts %s", (input, expected) => {
    expect(normalizeUtcMilliseconds(input)).toBe(expected);
  });

  it.each([
    "2026-12-01T00:00:00Z",
    "2026-12-01T00:00:00.000+08:00",
    "2026-12-01 00:00:00.000Z",
    "2026-02-30T00:00:00.000Z",
    "not-a-date",
  ])("rejects %s", (input) => {
    expect(normalizeUtcMilliseconds(input)).toBeNull();
  });

  it("returns null for absent values", () => {
    expect(normalizeUtcMilliseconds(null)).toBeNull();
    expect(normalizeUtcMilliseconds(undefined)).toBeNull();
  });
});

describe("createEvent", () => {
  it("rejects a member actor", async () => {
    const { client: db } = await createP2Database();
    const member = await seedUser(db, { role: "member" });
    const result = await createEvent(db, member, eventInput(), NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("forbidden");
  });

  it("creates a prep event with cache tags", async () => {
    const { db, userId } = await prepEvent();
    const result = await createEvent(
      db,
      userId,
      eventInput({
        slug: "second",
        category: "special_event",
        editionNumber: null,
        roundCode: null,
      }),
      NOW,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.status).toBe("prep");
      expect(result.version).toBe(1);
      expect(result.cacheTags).toContain("events-index");
      expect(result.cacheTags).toContain("event:second");
    }
  });

  it("rejects a duplicate slug and a missing parent", async () => {
    const { db, userId } = await prepEvent();
    const duplicate = await createEvent(db, userId, eventInput(), NOW);
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.code).toBe("slug_taken");
    const orphan = await createEvent(
      db,
      userId,
      eventInput({ slug: "orphan", parentEventSlug: "ghost" }),
      NOW,
    );
    expect(orphan.ok).toBe(false);
    if (!orphan.ok) expect(orphan.code).toBe("parent_not_found");
  });

  it("accepts the optional talkSummaryThreadId capability", async () => {
    const { db, userId } = await prepEvent();
    const result = await createEvent(
      db,
      userId,
      eventInput({
        slug: "talky",
        category: "special_event",
        editionNumber: null,
        roundCode: null,
        capabilities: {
          visibilityMode: "public_signed",
          talkSummaryThreadId: "thread_08",
        } as UpsertEventInput["capabilities"],
      }),
      NOW,
    );
    expect(result.ok).toBe(true);
  });

  it.each([
    [{ visibilityMode: "public_signed", pairingMode: "bracket" }],
    [{ visibilityMode: "public_signed", credentialMode: "pass" }],
    [{ visibilityMode: "public_signed", interactionMode: "vote" }],
    [{ visibilityMode: "public_signed", readingMode: "lore" }],
    [{ visibilityMode: "public_signed", ruleSnapshotKind: "rules" }],
    [{ visibilityMode: "public_signed", loreMode: "open" }],
  ])("rejects deferred capability %j", async (capabilities) => {
    const { db, userId } = await prepEvent();
    const result = await createEvent(
      db,
      userId,
      eventInput({
        slug: `deferred-${Math.random().toString(36).slice(2, 8)}`,
        capabilities: capabilities as UpsertEventInput["capabilities"],
      }),
      NOW,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(400);
  });

  it("rejects a malformed writing deadline", async () => {
    const { db, userId } = await prepEvent();
    const result = await createEvent(
      db,
      userId,
      eventInput({ slug: "bad-date", writingDeadlineAt: "2026-12-01T00:00:00Z" }),
      NOW,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("invalid_input");
  });
});

describe("advanceEvent", () => {
  it("moves prep to writing for a signed stage", async () => {
    const { db, userId, version } = await prepEvent();
    const result = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "writing",
      expectedVersion: version,
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.status).toBe("writing");
  });

  it("allows signed prep→writing even when the acting staffer participates", async () => {
    const { db, userId, eventId, version } = await prepEvent();
    await seedJudge(db, { eventId, userId });
    const result = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "writing",
      expectedVersion: version,
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.status).toBe("writing");
  });

  it("allows signed prep→writing with an independent curator", async () => {
    const { db, userId, eventId, version } = await prepEvent();
    await seedJudge(db, { eventId, userId });
    await seedUser(db, { role: "curator" });
    const result = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "writing",
      expectedVersion: version,
      now: NOW,
    });
    expect(result.ok).toBe(true);
  });

  it("rejects unknown events and stale versions but permits a direct archive", async () => {
    const { db, userId, version } = await prepEvent();
    const missing = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "ghost",
      targetStatus: "writing",
      expectedVersion: 1,
      now: NOW,
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("not_found");

    const stale = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "writing",
      expectedVersion: version + 10,
      now: NOW,
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe("version_conflict");

    const archive = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "archived",
      expectedVersion: version,
      now: NOW,
    });
    expect(archive).toMatchObject({ ok: true, status: "archived" });
  });

  it("advances writing→review without waiting for the writing deadline", async () => {
    const { db, userId, version } = await prepEvent();
    await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "writing",
      expectedVersion: version,
      now: NOW,
    });
    await db.execute({
      sql: "UPDATE events SET writing_deadline_at = ? WHERE slug = ?",
      args: [FUTURE, "p4-event"],
    });
    const open = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "review",
      expectedVersion: version + 1,
      now: NOW,
    });
    expect(open.ok).toBe(true);
    if (open.ok) expect(open.status).toBe("review");
  });

  it("permits writing→prep when a submission exists", async () => {
    const { db, userId, eventId, version } = await prepEvent();
    await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "writing",
      expectedVersion: version,
      now: NOW,
    });
    await db.execute({
      sql: `INSERT INTO works (id, slug, title, structure_mode, content_html, word_count,
              layout_preset, visibility, allow_robots_index, initial_published_at,
              content_updated_at, created_at) VALUES ('work-p4', 'w-p4', '作品', 'single',
              '<p>x</p>', 1, 'classic_book', 'published', 0, ?, ?, ?)`,
      args: [NOW.toISOString(), NOW.toISOString(), NOW.toISOString()],
    });
    await db.execute({
      sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, sort_order)
             VALUES ('track-p4', ?, 'literary', '文学', 'literary', 0)`,
      args: [eventId],
    });
    await db.execute({
      sql: `INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at)
             VALUES ('sub-p4', ?, 'track-p4', 'work-p4', ?)`,
      args: [eventId, PAST],
    });
    const result = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "prep",
      expectedVersion: version + 1,
      now: NOW,
    });
    expect(result).toMatchObject({ ok: true, status: "prep" });
  });

  it("reopens writing without requiring a deadline change", async () => {
    const { client: db } = await createP2Database();
    const userId = await seedUser(db, { role: "admin" });
    await db.execute({
      sql: `INSERT INTO events (id, slug, title, category, status, review_deadline_at, created_at)
             VALUES ('evt-review', 'p4-event', 'P4', 'powlshaw_main', 'review', ?, ?)`,
      args: [PAST, NOW_ISO],
    });
    const denied = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "writing",
      expectedVersion: 1,
      now: NOW,
    });
    expect(denied).toMatchObject({ ok: true, status: "writing" });
  });

  it("moves review→talk without releasing sealed works or revealing credits", async () => {
    const { client: db } = await createP2Database();
    const userId = await seedUser(db, { role: "admin" });
    await db.execute({
      sql: `INSERT INTO events (id, slug, title, category, status, review_deadline_at, writing_deadline_at, created_at)
             VALUES ('evt-talk', 'p4-event', 'P4', 'powlshaw_main', 'review', ?, ?, ?)`,
      args: [PAST, PAST, NOW_ISO],
    });
    await db.execute({
      sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, sort_order)
             VALUES ('track-talk', 'evt-talk', 'literary', '文学', 'literary', 0)`,
    });
    await db.execute({
      sql: `INSERT INTO authors (id, slug, display_name, is_claimable, link_visibility, created_at)
             VALUES ('author-p4', 'a-p4', '作者甲', 0, 'strictly_isolated', ?)`,
      args: [NOW.toISOString()],
    });
    await db.execute({
      sql: `INSERT INTO works (id, slug, title, structure_mode, content_html, word_count,
              layout_preset, visibility, allow_robots_index, initial_published_at,
              content_updated_at, created_at) VALUES ('work-talk', 'w-talk', '作品', 'single',
              '<p>x</p>', 1, 'classic_book', 'submitted_sealed', 0, ?, ?, ?)`,
      args: [NOW.toISOString(), NOW.toISOString(), NOW.toISOString()],
    });
    await db.execute({
      sql: `INSERT INTO work_authors (id, work_id, author_id, sort_order, role, is_revealed)
             VALUES ('wa-talk', 'work-talk', 'author-p4', 0, 'owner', 0)`,
    });
    await db.execute({
      sql: `INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at)
             VALUES ('sub-talk', 'evt-talk', 'track-talk', 'work-talk', ?)`,
      args: [PAST],
    });
    const result = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "talk",
      expectedVersion: 1,
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.status).toBe("talk");
      expect(result.releasedWorks).toBe(0);
      expect(result.revealedWorks).toBe(0);
    }
    const work = await db.execute({ sql: "SELECT visibility FROM works WHERE id = 'work-talk'" });
    expect(work.rows[0]?.visibility).toBe("submitted_sealed");
    const credit = await db.execute({
      sql: "SELECT is_revealed FROM work_authors WHERE id = 'wa-talk'",
    });
    expect(Number(credit.rows[0]?.is_revealed)).toBe(0);
  });

  it("advances review→talk without waiting for the review deadline", async () => {
    const { client: db } = await createP2Database();
    const userId = await seedUser(db, { role: "admin" });
    await db.execute({
      sql: `INSERT INTO events (id, slug, title, category, status, review_deadline_at, created_at)
             VALUES ('evt-early', 'p4-event', 'P4', 'powlshaw_main', 'review', ?, ?)`,
      args: [FUTURE, NOW_ISO],
    });
    const result = await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "talk",
      expectedVersion: 1,
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.status).toBe("talk");
  });
});

describe("updateEvent", () => {
  it("increments the version and keeps prep editable", async () => {
    const { db, userId, version } = await prepEvent();
    const result = await updateEvent(
      db,
      userId,
      { ...eventInput({ title: "改名" }), expectedVersion: version },
      NOW,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.version).toBe(2);
  });

  it("normalizes legacy visibility and rejects stale versions", async () => {
    const { db, userId, version } = await prepEvent();
    await advanceEvent(db, {
      actorId: userId,
      eventSlug: "p4-event",
      targetStatus: "writing",
      expectedVersion: version,
      now: NOW,
    });
    const changed = await updateEvent(
      db,
      userId,
      {
        ...eventInput({
          capabilities: {
            visibilityMode: "stage_anonymous",
          } as UpsertEventInput["capabilities"],
        }),
        expectedVersion: version + 1,
      },
      NOW,
    );
    expect(changed.ok).toBe(true);
    const saved = await db.execute(
      "SELECT capabilities_config_json FROM events WHERE slug='p4-event'",
    );
    expect(JSON.parse(String(saved.rows[0]?.["capabilities_config_json"]))).toMatchObject({
      visibilityMode: "public_signed",
    });

    const stale = await updateEvent(
      db,
      userId,
      { ...eventInput(), expectedVersion: version + 5 },
      NOW,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe("version_conflict");
  });
});

describe("appendEventErratum", () => {
  it("rejects a non-archived event", async () => {
    const { db, userId, version } = await prepEvent();
    const result = await appendEventErratum(
      db,
      userId,
      {
        eventSlug: "p4-event",
        expectedVersion: version,
        reason: "说明",
        changesSummary: "修正说明",
      },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("invalid_transition");
  });

  it("appends only for a non-participating admin on an archived event", async () => {
    const { client: db } = await createP2Database();
    const admin = await seedUser(db, { role: "admin" });
    await db.execute({
      sql: `INSERT INTO events (id, slug, title, category, status, created_at)
             VALUES ('evt-arch', 'p4-event', 'P4', 'powlshaw_main', 'archived', ?)`,
      args: [NOW_ISO],
    });
    const ok = await appendEventErratum(
      db,
      admin,
      { eventSlug: "p4-event", expectedVersion: 1, reason: "勘误", changesSummary: "补遗" },
      NOW,
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.errataCount).toBe(1);
  });

  it("allows a participating admin to append an erratum", async () => {
    const { client: db } = await createP2Database();
    const admin = await seedUser(db, { role: "admin" });
    await db.execute({
      sql: `INSERT INTO events (id, slug, title, category, status, created_at)
             VALUES ('evt-arch2', 'p4-event', 'P4', 'powlshaw_main', 'archived', ?)`,
      args: [NOW_ISO],
    });
    await seedJudge(db, { eventId: "evt-arch2", userId: admin });
    const denied = await appendEventErratum(
      db,
      admin,
      { eventSlug: "p4-event", expectedVersion: 1, reason: "勘误", changesSummary: "补遗" },
      NOW,
    );
    expect(denied.ok).toBe(true);
    if (denied.ok) expect(denied.errataCount).toBe(1);
  });
});
