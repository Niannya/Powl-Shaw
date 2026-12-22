import { describe, expect, it } from "vitest";
import { createMailIntakeBatch } from "../apps/web/src/server/works/intake.ts";
import { getReviewEventView } from "../apps/web/src/server/reviews/queries.ts";
import { getEventVolumeView } from "../apps/web/src/server/events/queries.ts";
import { loadHomePageData } from "../apps/web/src/server/queries/home.ts";
import { loadSalonFoliosPreview } from "../apps/web/src/server/salon/folios.ts";

import {
  advanceEvent,
  archiveEvent,
  createEvent,
  restoreEvent,
  setEventIntake,
  setEventReview,
  takeDownEvent,
  updateEvent,
} from "../apps/web/src/server/events/state.ts";
import {
  eventAllowsIntake,
  eventAllowsReview,
  readEventLifecycle,
} from "../apps/web/src/server/events/lifecycle.ts";
import { setGrant, canManageEvent } from "../apps/web/src/server/auth/management.ts";
import {
  P2_NOW,
  createP2Database,
  seedAuthor,
  seedEvent,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db.ts";

type Db = Awaited<ReturnType<typeof createP2Database>>;

async function fixture(): Promise<Db> {
  return createP2Database();
}

async function updateRow(
  database: Db,
  eventId: string,
  sql: string,
  args: readonly (string | number | null)[] = [],
): Promise<void> {
  await database.client.execute({
    sql: `UPDATE events SET ${sql} WHERE id = ?`,
    args: [...args, eventId],
  });
}

async function readRow(database: Db, eventId: string): Promise<Record<string, unknown>> {
  const result = await database.client.execute({
    sql: `SELECT status, intake_open, review_open, taken_down_at, taken_down_reason,
                 writing_deadline_at, version
            FROM events WHERE id = ?`,
    args: [eventId],
  });
  return result.rows[0] as unknown as Record<string, unknown>;
}

function inputFor(slug: string, overrides: Record<string, unknown> = {}) {
  return {
    expectedVersion: 1,
    parentEventSlug: null,
    slug,
    title: slug,
    category: "powlshaw_main" as const,
    editionNumber: null,
    roundCode: null,
    blindReleaseMode: "immediate" as const,
    requireSubmissionAudit: false,
    enablePassTicket: false,
    capabilities: { visibilityMode: "public_signed" as const },
    manifestoMarkdown: "",
    writingDeadlineAt: "2026-10-01T00:00:00.000Z",
    reviewDeadlineAt: null,
    emblemAssetKey: null,
    coverNumeral: null,
    ...overrides,
  } as never;
}

describe("event lifecycle compatibility reads", () => {
  it("keeps legacy NULL rows on the status-derived meaning", async () => {
    const database = await fixture();
    const writing = await seedEvent(database.client, { slug: "legacy-writing", status: "writing" });
    const review = await seedEvent(database.client, { slug: "legacy-review", status: "review" });

    const writingRow = await readRow(database, writing);
    expect(writingRow["intake_open"]).toBeNull();
    expect(readEventLifecycle(writingRow as never)).toMatchObject({
      intakeOpen: true,
      reviewOpen: true,
    });

    const reviewRow = await readRow(database, review);
    expect(readEventLifecycle(reviewRow as never)).toMatchObject({
      intakeOpen: true,
      reviewOpen: true,
    });
  });

  it("lets an explicit switch override the status fallback", async () => {
    const database = await fixture();
    const eventId = await seedEvent(database.client, { slug: "closed-intake", status: "writing" });
    await updateRow(database, eventId, "intake_open = 0, review_open = 1");
    const stored = await readRow(database, eventId);
    expect(readEventLifecycle(stored as never)).toMatchObject({
      intakeOpen: false,
      reviewOpen: true,
    });
  });

  it("closes both switches while an event is taken down", () => {
    expect(
      readEventLifecycle({
        status: "review",
        intake_open: 1,
        review_open: 1,
        taken_down_at: P2_NOW,
        taken_down_reason: "复核中",
      }),
    ).toMatchObject({ intakeOpen: false, reviewOpen: false, takenDownReason: "复核中" });
  });

  it("treats status fallbacks as open/closed consistently", () => {
    expect(eventAllowsIntake({ status: "writing" })).toBe(true);
    expect(eventAllowsIntake({ status: "prep" })).toBe(false);
    expect(eventAllowsReview({ status: "review" })).toBe(true);
    expect(eventAllowsReview({ status: "writing", review_open: 0 })).toBe(false);
    expect(eventAllowsReview({ status: "archived", review_open: 1 })).toBe(true);
  });
});

describe("updateEvent legacy config compatibility", () => {
  it("saves a legacy writing row with an empty config and the default explicit name", async () => {
    const database = await fixture();
    const admin = await seedUser(database.client, { role: "admin" });
    const eventId = await seedEvent(database.client, {
      slug: "legacy-save",
      status: "writing",
      blindReleaseMode: "immediate",
    });
    await updateRow(database, eventId, "writing_deadline_at = ?", ["2026-10-01T00:00:00.000Z"]);

    const result = await updateEvent(
      database.client,
      admin,
      inputFor("legacy-save", {
        eventId,
        blindReleaseMode: undefined,
        capabilities: { visibilityMode: "public_signed" },
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.version).toBe(2);
  });

  it("normalizes legacy stage_anonymous input to public_signed after blind review removal", async () => {
    const database = await fixture();
    const admin = await seedUser(database.client, { role: "admin" });
    const eventId = await seedEvent(database.client, { slug: "vis", status: "writing" });
    await updateRow(database, eventId, "writing_deadline_at = ?", ["2026-10-01T00:00:00.000Z"]);

    const result = await updateEvent(
      database.client,
      admin,
      inputFor("vis", {
        eventId,
        enablePassTicket: true,
        capabilities: { visibilityMode: "stage_anonymous" },
      }),
    );
    expect(result.ok).toBe(true);
    const stored = await database.client.execute({
      sql: "SELECT capabilities_config_json FROM events WHERE id = ?",
      args: [eventId],
    });
    expect(
      JSON.parse(String(stored.rows[0]?.["capabilities_config_json"] ?? "{}")).visibilityMode,
    ).toBe("public_signed");
  });

  it("allows a normal save to shorten a started writing cutoff", async () => {
    const database = await fixture();
    const admin = await seedUser(database.client, { role: "admin" });
    const eventSlug = "shorten";
    const eventId = await seedEvent(database.client, { slug: eventSlug, status: "writing" });
    await updateRow(database, eventId, "writing_deadline_at = ?", ["2026-10-01T00:00:00.000Z"]);

    const result = await updateEvent(
      database.client,
      admin,
      inputFor(eventSlug, { eventId, writingDeadlineAt: "2026-09-01T00:00:00.000Z" }),
    );
    expect(result.ok).toBe(true);
    expect((await readRow(database, eventId))["writing_deadline_at"]).toBe(
      "2026-09-01T00:00:00.000Z",
    );
  });
});

describe("explicit lifecycle writes", () => {
  it("closes intake while keeping review mappable", async () => {
    const database = await fixture();
    const admin = await seedUser(database.client, { role: "admin" });
    const eventId = await seedEvent(database.client, { slug: "flag", status: "writing" });

    const closed = await setEventIntake(database.client, {
      actorId: admin,
      eventSlug: "flag",
      enabled: false,
      expectedVersion: 1,
    });
    expect(closed.ok).toBe(true);
    const stored = await readRow(database, eventId);
    expect(stored["intake_open"]).toBe(0);
    expect(stored["review_open"]).toBeNull();
  });

  it("takes down and restores reversibly without changing status", async () => {
    const database = await fixture();
    const admin = await seedUser(database.client, { role: "admin" });
    const eventId = await seedEvent(database.client, { slug: "gone", status: "review" });

    const down = await takeDownEvent(database.client, {
      actorId: admin,
      eventSlug: "gone",
      reason: "复核",
      expectedVersion: 1,
    });
    expect(down.ok).toBe(true);
    const downRow = await readRow(database, eventId);
    expect(downRow["status"]).toBe("review");
    expect(String(downRow["taken_down_at"])).toContain("T");
    expect(readEventLifecycle(downRow as never).intakeOpen).toBe(false);

    const up = await restoreEvent(database.client, {
      actorId: admin,
      eventSlug: "gone",
      expectedVersion: 2,
    });
    expect(up.ok).toBe(true);
    const upRow = await readRow(database, eventId);
    expect(upRow["taken_down_at"]).toBeNull();
    expect(readEventLifecycle(upRow as never).reviewOpen).toBe(true);
  });

  it("advances writing to review without closing intake or releasing sealed works", async () => {
    const database = await fixture();
    const admin = await seedUser(database.client, { role: "admin" });
    const eventId = await seedEvent(database.client, { slug: "advance", status: "writing" });
    await updateRow(database, eventId, "writing_deadline_at = ?", ["2026-09-01T00:00:00.000Z"]);

    const advanced = await advanceEvent(database.client, {
      actorId: admin,
      eventSlug: "advance",
      targetStatus: "review",
      expectedVersion: 1,
    });
    expect(advanced.ok).toBe(true);
    if (advanced.ok) {
      expect(advanced.releasedWorks).toBe(0);
      expect(advanced.revealedWorks).toBe(0);
    }
    const stored = await readRow(database, eventId);
    expect(stored["status"]).toBe("review");
    expect(readEventLifecycle(stored as never).intakeOpen).toBe(true);
    expect(stored["review_open"]).toBe(1);
  });

  it("archives explicitly without revealing or unsealing", async () => {
    const database = await fixture();
    const admin = await seedUser(database.client, { role: "admin" });
    const eventId = await seedEvent(database.client, { slug: "archive-me", status: "review" });

    const archived = await archiveEvent(database.client, {
      actorId: admin,
      eventSlug: "archive-me",
      expectedVersion: 1,
    });
    expect(archived.ok).toBe(true);
    const stored = await readRow(database, eventId);
    expect(stored["status"]).toBe("archived");
    expect(stored["intake_open"]).toBe(1);
    expect(stored["review_open"]).toBe(1);
  });

  it("rejects a stale version", async () => {
    const database = await fixture();
    const admin = await seedUser(database.client, { role: "admin" });
    await seedEvent(database.client, { slug: "stale", status: "writing" });
    const stale = await setEventIntake(database.client, {
      actorId: admin,
      eventSlug: "stale",
      enabled: false,
      expectedVersion: 9,
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe("version_conflict");
  });
});

describe("D76 and D78 event administration", () => {
  it("supports all 25 transitions with intake and both dates unchanged", async () => {
    const database = await fixture();
    const actorId = await seedUser(database.client, { role: "admin" });
    const stages = ["prep", "writing", "review", "talk", "archived"] as const;
    for (const status of stages) {
      const eventSlug = "open-" + status;
      const eventId = await seedEvent(database.client, { slug: eventSlug, status });
      for (const [i, targetStatus] of stages.entries()) {
        await updateRow(
          database,
          eventId,
          "status=?, intake_open=?, writing_deadline_at=?, review_deadline_at=?",
          [status, i % 2, P2_NOW, P2_NOW],
        );
        const result = await advanceEvent(database.client, {
          actorId,
          eventSlug,
          targetStatus,
          expectedVersion: i + 1,
        });
        expect(result).toMatchObject({ ok: true, status: targetStatus, version: i + 2 });
        expect(await readRow(database, eventId)).toMatchObject({
          status: targetStatus,
          intake_open: i % 2,
          writing_deadline_at: P2_NOW,
        });
      }
    }
  });
  it("grants all events, immediately revokes, and denies unrelated users", async () => {
    const { client } = await fixture();
    const admin = await seedUser(client, { role: "admin" });
    const actorId = await seedUser(client);
    const other = await seedEvent(client, { slug: "other" });
    expect(await canManageEvent(client, actorId, other)).toBe(false);
    expect(await setGrant(client, admin, { userId: actorId, key: "events", enabled: true })).toBe(
      true,
    );
    expect(await canManageEvent(client, actorId, other)).toBe(true);
    const created = await createEvent(
      client,
      actorId,
      inputFor("mine", { status: "talk", acceptingSubmissions: true }),
    );
    expect(created).toMatchObject({ ok: true, status: "talk" });
    expect(await setGrant(client, admin, { userId: actorId, key: "events", enabled: false })).toBe(
      true,
    );
    for (const eventSlug of ["mine", "other"]) {
      expect(
        await setEventIntake(client, { eventSlug, actorId, enabled: false, expectedVersion: 1 }),
      ).toMatchObject({ ok: false, code: "forbidden" });
    }
  });
  it("creates and reorders a roster, rejects invalid removals atomically and preserves published links", async () => {
    const { client } = await fixture();
    const actorId = await seedUser(client, { role: "admin" });
    const userId = await seedUser(client);
    const created = await createEvent(
      client,
      actorId,
      inputFor("original", {
        status: "archived",
        acceptingSubmissions: true,
        tracks: [
          { slug: "a", name: "甲" },
          { slug: "b", name: "乙" },
        ],
        judges: [{ judgePersonaAlias: "初评", userId }, { judgePersonaAlias: "复评" }],
      }),
    );
    if (!created.ok) throw Error(created.code);
    const eventId = created.eventId;
    const [a, b] = (
      await client.execute("SELECT id FROM event_tracks ORDER BY sort_order")
    ).rows.map((r) => String(r["id"]));
    const [judge] = (
      await client.execute("SELECT id FROM event_judges ORDER BY sort_order")
    ).rows.map((r) => String(r["id"]));
    const workId = await seedWork(client, { slug: "permalink" });
    await seedSubmission(client, { eventId, trackId: a!, workId });
    const invalid = await updateEvent(
      client,
      actorId,
      inputFor("renamed", { eventId, tracks: [], judges: [] }),
    );
    expect(invalid).toMatchObject({ ok: false, code: "track_in_use" });
    expect((await client.execute("SELECT slug,version FROM events")).rows[0]).toMatchObject({
      slug: "original",
      version: 1,
    });
    const saved = await updateEvent(
      client,
      actorId,
      inputFor("renamed", {
        eventId,
        status: "prep",
        category: "special_event",
        editionNumber: 21,
        roundCode: "R2",
        tracks: [
          { id: b, slug: "a", name: "新乙" },
          { id: a, slug: "b", name: "新甲" },
        ],
        judges: [{ judgePersonaAlias: "新评" }, { id: judge, userId, judgePersonaAlias: "改名" }],
      }),
    );
    expect(saved).toMatchObject({ ok: true, eventSlug: "renamed", version: 2 });
    if (saved.ok)
      expect(saved.cacheTags).toEqual(
        expect.arrayContaining(["event:original", "event:renamed", "work:permalink"]),
      );
    expect(
      (await client.execute("SELECT slug,intake_open,status FROM events")).rows[0],
    ).toMatchObject({ slug: "renamed", status: "prep", intake_open: 1 });
    expect(
      (await client.execute("SELECT id,name FROM event_tracks ORDER BY sort_order")).rows,
    ).toMatchObject([
      { id: b, name: "新乙" },
      { id: a, name: "新甲" },
    ]);
    expect(
      (await client.execute("SELECT id,judge_persona_alias FROM event_judges ORDER BY sort_order"))
        .rows,
    ).toMatchObject([{ judge_persona_alias: "新评" }, { id: judge, judge_persona_alias: "改名" }]);
  });
  it("keeps normal saves and early review from revealing names or unsealing works", async () => {
    const database = await fixture();
    const eventId = await seedEvent(database.client, { slug: "no-reveal", status: "writing" });
    await updateRow(database, eventId, "writing_deadline_at = ?", ["2025-01-01T00:00:00.000Z"]);
    const authorUser = await seedUser(database.client, { role: "member" });
    const authorId = await seedAuthor(database.client, { claimedByUserId: authorUser });
    const workId = await seedWork(database.client, {
      slug: "sealed-work",
      visibility: "submitted_sealed",
    });
    await seedWorkAuthor(database.client, { workId, authorId, isRevealed: 0 });
    const trackId = await seedTrack(database.client, { eventId, slug: "main" });
    await seedSubmission(database.client, { eventId, trackId, workId });
    const admin = await seedUser(database.client, { role: "admin" });

    const saved = await updateEvent(
      database.client,
      admin,
      inputFor("no-reveal", {
        expectedVersion: 1,
        title: "普通保存",
        writingDeadlineAt: "2025-01-01T00:00:00.000Z",
      }),
    );
    expect(saved.ok).toBe(true);
    const afterSave = await database.client.execute({
      sql: `SELECT w.visibility, wa.is_revealed FROM works w
              JOIN work_authors wa ON wa.work_id = w.id WHERE w.id = ?`,
      args: [workId],
    });
    expect(afterSave.rows[0]).toMatchObject({ visibility: "submitted_sealed", is_revealed: 0 });

    const advanced = await advanceEvent(database.client, {
      actorId: admin,
      eventSlug: "no-reveal",
      targetStatus: "review",
      expectedVersion: 2,
    });
    expect(advanced.ok).toBe(true);
    const afterReview = await database.client.execute({
      sql: `SELECT w.visibility, wa.is_revealed FROM works w
              JOIN work_authors wa ON wa.work_id = w.id WHERE w.id = ?`,
      args: [workId],
    });
    expect(afterReview.rows[0]).toMatchObject({ visibility: "submitted_sealed", is_revealed: 0 });
  });
});

it("keeps mailed works and review matrix in sync across archive, removal and restore", async () => {
  const { client } = await fixture();
  try {
    const actorId = await seedUser(client, { role: "admin" });
    const eventSlug = "river-mail";
    const eventId = await seedEvent(client, { slug: eventSlug, status: "review" });
    await seedTrack(client, { eventId, slug: "prose" });
    const required = [
      "events-index",
      "event:" + eventSlug,
      "home",
      "reviews-index",
      "reviews:" + eventId,
      "salon:folios",
      "public-profiles",
    ];
    const intake = await createMailIntakeBatch(
      client,
      { operatorId: actorId, eventSlug, now: new Date(P2_NOW) },
      [
        {
          idempotencyKey: "mail-life",
          title: "河灯",
          byline: "灯船",
          contentText: "岁末顺流而下。",
        },
      ],
    );
    expect(intake.ok).toBe(true);
    if (!intake.ok) return;
    expect(intake.result.createdCount).toBe(1);
    expect(intake.result.cacheTags).toEqual(expect.arrayContaining(required));
    const row = intake.result.rows[0];
    if (row?.status !== "created") throw Error("Expected one mailed title");
    const { workSlug } = row;
    const check = async (hidden: boolean) => {
      const [volume, view, home, folios] = await Promise.all([
        getEventVolumeView(client, { eventSlug }),
        getReviewEventView(client, { eventSlug }),
        loadHomePageData(client),
        loadSalonFoliosPreview(client, null),
      ]);
      expect(home.recentWorks[0]?.slug).toBe(workSlug);
      expect(folios.entries).toEqual([]);
      if (hidden) {
        expect(volume).toBeNull();
        expect(view).toBeNull();
        expect(home.recentWorks[0]?.eventBadge).toBeNull();
      } else {
        expect(JSON.stringify(volume?.sections)).toContain(workSlug);
        expect(view?.matrixRows[0]?.entry).toMatchObject({ kind: "work", workSlug });
        expect(home.recentWorks[0]?.eventBadge?.slug).toBe(eventSlug);
      }
    };
    await check(false);
    const options = { actorId, eventSlug };
    const archived = await archiveEvent(client, { ...options, expectedVersion: 1 });
    expect(archived).toMatchObject({ ok: true, cacheTags: expect.arrayContaining(required) });
    await check(false);
    const removed = await takeDownEvent(client, { ...options, expectedVersion: 2, reason: "复核" });
    expect(removed).toMatchObject({ ok: true, cacheTags: expect.arrayContaining(required) });
    await check(true);
    const restored = await restoreEvent(client, { ...options, expectedVersion: 3 });
    expect(restored).toMatchObject({ ok: true, cacheTags: expect.arrayContaining(required) });
    await check(false);
  } finally {
    client.close();
  }
});

it("keeps a whole edition together through overlapping rounds, closure and reopening", async () => {
  const { client } = await fixture();
  try {
    const actorId = await seedUser(client, { role: "admin" });
    const plan = {
      editionNumber: 10,
      roundCode: "一轮",
      title: "第10届破晓",
      additionalRounds: ["二轮", "决赛"],
      status: "archived",
      reviewOpen: true,
      tracks: [{ slug: "a", name: "新月", trackVariant: "custom:documentary" as const }],
    };
    const created = await createEvent(client, actorId, inputFor("legacy-10", plan));
    if (!created.ok) throw Error(created.code);
    expect(await createEvent(client, actorId, inputFor("repeat", plan))).toMatchObject({
      ok: false,
      code: "edition_exists",
    });
    const rounds = (await client.execute("SELECT * FROM events ORDER BY sort_order")).rows;
    expect(
      (await client.execute("SELECT track_variant FROM event_tracks")).rows.map(
        (r) => r["track_variant"],
      ),
    ).toEqual(Array(3).fill("custom:documentary"));
    expect(rounds.map((r) => r["round_code"])).toEqual(["一轮", "二轮", "决赛"]);
    expect(rounds.map((r) => r["review_open"])).toEqual([1, 0, 0]);
    expect((await client.execute("SELECT * FROM event_tracks")).rows).toHaveLength(3);
    expect((await getEventVolumeView(client, { eventSlug: "legacy-10" }))?.event.title).toBe(
      "第10届破晓·一轮",
    );
    expect((await loadHomePageData(client)).chronicleEditions).toHaveLength(0);
    expect(
      await createEvent(client, actorId, inputFor("next-main", { ...plan, editionNumber: 11 })),
    ).toMatchObject({ ok: false, code: "active_edition" });
    expect(
      await updateEvent(
        client,
        actorId,
        inputFor("legacy-10", { ...plan, eventId: created.eventId, additionalRounds: ["二轮"] }),
      ),
    ).toMatchObject({ ok: false, code: "duplicate_round" });
    for (const r of rounds.slice(1))
      expect(
        await advanceEvent(client, {
          actorId,
          eventSlug: String(r["slug"]),
          targetStatus: "writing",
          expectedVersion: 1,
        }),
      ).toMatchObject({ ok: true });
    expect(
      await setEventReview(client, {
        actorId,
        eventSlug: "legacy-10",
        enabled: false,
        expectedVersion: 1,
      }),
    ).toMatchObject({ ok: true, status: "archived", reviewOpen: false });
    for (const r of rounds.slice(1))
      expect(
        await archiveEvent(client, { actorId, eventSlug: String(r["slug"]), expectedVersion: 2 }),
      ).toMatchObject({ ok: true });
    expect((await loadHomePageData(client)).chronicleEditions).toHaveLength(1);
    expect((await getEventVolumeView(client, { eventSlug: "legacy-10" }))?.event.title).toBe(
      "第10届破晓",
    );
    expect(
      await updateEvent(
        client,
        actorId,
        inputFor("legacy-10", {
          ...plan,
          eventId: created.eventId,
          expectedVersion: 2,
          tracks: undefined,
          roundCode: "初赛",
          additionalRounds: ["加赛"],
        }),
      ),
    ).toMatchObject({ ok: true });
    expect((await loadHomePageData(client)).chronicleEditions).toHaveLength(0);
    expect(
      (await client.execute("SELECT round_code FROM events ORDER BY sort_order")).rows.map(
        (row) => row["round_code"],
      ),
    ).toEqual(["初赛", "二轮", "决赛", "加赛"]);
  } finally {
    client.close();
  }
});
