import { afterEach, describe, expect, it } from "vitest";
import { closeDatabase, type DatabaseHandle } from "../packages/db/src/client";
import { createP2Database, P2_NOW, seedEvent, seedTrack, seedUser } from "./helpers/p2-db";
import {
  approvePenNameClaim,
  listClaimableWorks,
  submitPenNameClaim,
} from "../apps/web/src/server/auth/claims";
import {
  createMailIntakeBatch,
  listClaimableIntakeWorks,
  loadIntakeClaimTarget,
  loadMailIntakeConsole,
  prepareMailIntakeRows,
} from "../apps/web/src/server/works/intake";

const NOW = new Date(P2_NOW);
const EVENT_SLUG = "mail-intake-event";

let handle: DatabaseHandle | null = null;

async function setup() {
  const database = await createP2Database();
  handle = database;
  const eventId = await seedEvent(database.client, {
    slug: EVENT_SLUG,
    title: "代收测试场",
    status: "writing",
  });
  const trackId = await seedTrack(database.client, {
    eventId,
    slug: "literary",
    name: "文学",
  });
  const operator = await seedUser(database.client, { username: "intake-op", role: "admin" });
  return { database, eventId, trackId, operator };
}

afterEach(async () => {
  if (handle) await closeDatabase(handle);
  handle = null;
});

describe("renewal mail intake", () => {
  it("publishes each piece with its own pen, keeps FOLIOS at 0 and records only the operator", async () => {
    const { database, eventId, operator } = await setup();
    const outcome = await createMailIntakeBatch(
      database.client,
      { operatorId: operator, eventSlug: EVENT_SLUG, now: NOW },
      [
        {
          idempotencyKey: "mail-001",
          title: "同名之篇",
          byline: "甲",
          contentText: "第一段。\n\n第二段。",
        },
        { idempotencyKey: "mail-002", title: "同名之篇", contentText: "另一篇正文。" },
      ],
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.createdCount).toBe(2);
    expect(outcome.result.failedCount).toBe(0);
    expect(outcome.result.cacheTags.length).toBeGreaterThan(0);

    const rows = await database.client.execute({
      sql: `SELECT w.id, w.slug, w.visibility, w.folio_listed, w.content_html, w.word_count,
                   wa.author_id, a.display_name, a.claimed_by_user_id, a.is_claimable,
                   es.track_id, es.intake_operator_user_id, es.intake_idempotency_key,
                   es.intake_content_hash
              FROM event_submissions es
              JOIN works w ON w.id = es.work_id
              JOIN work_authors wa ON wa.work_id = w.id
              JOIN authors a ON a.id = wa.author_id
             WHERE es.event_id = ?
             ORDER BY es.sort_order ASC`,
      args: [eventId],
    });
    expect(rows.rows).toHaveLength(2);
    const first = rows.rows[0]!;
    const second = rows.rows[1]!;
    for (const row of [first, second]) {
      expect(row["visibility"]).toBe("published");
      expect(Number(row["folio_listed"])).toBe(0);
      expect(Number(row["word_count"])).toBeGreaterThan(0);
      expect(String(row["content_html"])).toContain("<p>");
      expect(row["intake_operator_user_id"]).toBe(operator);
      expect(row["intake_idempotency_key"]).not.toBeNull();
      expect(row["intake_content_hash"]).not.toBeNull();
    }
    expect(first["author_id"]).not.toBe(second["author_id"]);
    expect(first["display_name"]).toBe("甲");
    expect(second["display_name"]).toBe("佚名");
    expect(first["claimed_by_user_id"]).toBeNull();
    expect(Number(first["is_claimable"])).toBe(1);

    const revisions = await database.client.execute({
      sql: "SELECT COUNT(*) AS n FROM work_revisions WHERE change_note LIKE '邮件代收%'",
    });
    expect(Number(revisions.rows[0]?.["n"])).toBe(2);

    const searchable = await listClaimableWorks(database.client, "同名");
    expect(searchable.map((work) => work.workId).sort()).toEqual(
      [first["id"], second["id"]].map(String).sort(),
    );
    const unsigned = await listClaimableWorks(database.client, "佚名");
    expect(unsigned.map((work) => work.workId)).toEqual([second["id"]]);

    const claimant = await seedUser(database.client);
    for (const [id, ids] of [
      ["invalid", "{"],
      ["object", JSON.stringify({ work: first["id"] })],
    ] as const) {
      await database.client.execute({
        sql: `INSERT INTO pen_name_claims
          (id,user_id,author_id,requested_link_visibility,proof_note,status,created_at,target_work_ids_json)
          VALUES (?,?,?,'public_grouped','','pending',?,?)`,
        args: [
          id,
          claimant,
          String(id === "invalid" ? first["author_id"] : second["author_id"]),
          P2_NOW,
          ids,
        ],
      });
      expect(await loadIntakeClaimTarget(database.client, id, EVENT_SLUG)).toBeNull();
    }
    const available = await listClaimableIntakeWorks(database.client, claimant);
    expect(available).toHaveLength(2);
    expect(
      available.every((row) => row.ownPendingClaimId === null && row.otherPendingClaimCount === 0),
    ).toBe(true);
    const consoleData = await loadMailIntakeConsole(database.client, EVENT_SLUG);
    expect(consoleData?.rows).toHaveLength(2);
    expect(consoleData?.rows.every((row) => row.claimStatus === "unclaimed")).toBe(true);
    expect(consoleData?.event.intakeOpen).toBe(true);
  });

  it("returns duplicate for the same key and body, and refuses a reused key with a new body", async () => {
    const { database, eventId, operator } = await setup();
    const body = [
      { idempotencyKey: "mail-010", title: "幂等篇", byline: "甲", contentText: "正文。" },
    ];
    const first = await createMailIntakeBatch(
      database.client,
      { operatorId: operator, eventSlug: EVENT_SLUG, now: NOW },
      body,
    );
    expect(first.ok).toBe(true);

    const second = await createMailIntakeBatch(
      database.client,
      { operatorId: operator, eventSlug: EVENT_SLUG, now: NOW },
      body,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.result.duplicateCount).toBe(1);
    expect(second.result.createdCount).toBe(0);

    const conflict = await createMailIntakeBatch(
      database.client,
      { operatorId: operator, eventSlug: EVENT_SLUG, now: NOW },
      [{ idempotencyKey: "mail-010", title: "幂等篇", contentText: "换过的正文。" }],
    );
    expect(conflict.ok).toBe(true);
    if (!conflict.ok) return;
    expect(conflict.result.rows[0]).toMatchObject({
      status: "failed",
      code: "idempotency_conflict",
    });

    const works = await database.client.execute({
      sql: "SELECT COUNT(*) AS n FROM event_submissions WHERE event_id = ?",
      args: [eventId],
    });
    expect(Number(works.rows[0]?.["n"])).toBe(1);
  });

  it("keeps a failed row from blocking or orphaning valid rows", async () => {
    const { database, eventId, operator } = await setup();
    const outcome = await createMailIntakeBatch(
      database.client,
      { operatorId: operator, eventSlug: EVENT_SLUG, now: NOW },
      [
        { idempotencyKey: "mail-020", title: "有效篇", contentText: "有效正文。" },
        { idempotencyKey: "mail-021", title: "空篇", contentText: "   " },
        { idempotencyKey: "mail-022", title: "错赛道", contentText: "正文。", trackSlug: "nope" },
      ],
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.createdCount).toBe(1);
    expect(outcome.result.failedCount).toBe(2);
    expect(outcome.result.rows.map((row) => row.status)).toEqual(["created", "failed", "failed"]);

    const works = await database.client.execute({
      sql: "SELECT COUNT(*) AS n FROM event_submissions WHERE event_id = ?",
      args: [eventId],
    });
    expect(Number(works.rows[0]?.["n"])).toBe(1);
    const authors = await database.client.execute({
      sql: "SELECT COUNT(*) AS n FROM authors WHERE display_name = '佚名'",
    });
    expect(Number(authors.rows[0]?.["n"])).toBe(1);
  });

  it("permits an event planner to collect when closed, but excludes deleted events and ordinary members", async () => {
    const { database, eventId, operator } = await setup();
    await database.client.execute({
      sql: "UPDATE events SET intake_open = 0 WHERE id = ?",
      args: [eventId],
    });
    const outcome = await createMailIntakeBatch(
      database.client,
      { operatorId: operator, eventSlug: EVENT_SLUG, now: NOW },
      [{ idempotencyKey: "mail-030", title: "迟到篇", contentText: "正文。" }],
    );
    expect(outcome).toMatchObject({ ok: true, result: { createdCount: 1 } });
    const rows = [{ idempotencyKey: "retry", title: "试验", contentText: "内容" }];
    const member = await seedUser(database.client);
    expect(
      await createMailIntakeBatch(
        database.client,
        { operatorId: member, eventSlug: EVENT_SLUG },
        rows,
      ),
    ).toMatchObject({ code: "forbidden" });
    await database.client.execute({
      sql: "UPDATE events SET taken_down_at=? WHERE id=?",
      args: [P2_NOW, eventId],
    });
    expect(
      await createMailIntakeBatch(
        database.client,
        { operatorId: operator, eventSlug: EVENT_SLUG },
        rows,
      ),
    ).toMatchObject({ code: "intake_closed" });
  });

  it("requires a track when the event has more than one", async () => {
    const { database, eventId, operator } = await setup();
    await seedTrack(database.client, {
      eventId,
      slug: "essay",
      name: "随笔",
    });
    const outcome = await createMailIntakeBatch(
      database.client,
      { operatorId: operator, eventSlug: EVENT_SLUG, now: NOW },
      [{ idempotencyKey: "mail-040", title: "无赛道", contentText: "正文。" }],
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.rows[0]).toMatchObject({ status: "failed", code: "track_required" });
  });

  it("reuses the existing per-work claim: one pending application per piece, then approval transfers only that credit", async () => {
    const { database, eventId, operator } = await setup();
    const outcome = await createMailIntakeBatch(
      database.client,
      { operatorId: operator, eventSlug: EVENT_SLUG, now: NOW },
      [
        { idempotencyKey: "mail-050", title: "同名之篇", byline: "原署名", contentText: "甲文。" },
        { idempotencyKey: "mail-051", title: "同名之篇", byline: "原署名", contentText: "乙文。" },
      ],
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const created = outcome.result.rows.filter((row) => row.status === "created");
    expect(created).toHaveLength(2);
    const first = created[0];
    const second = created[1];
    if (!first || !second || first.status !== "created" || second.status !== "created") return;

    const claimant = await seedUser(database.client, { username: "claimant" });
    const other = await seedUser(database.client, { username: "other" });

    const claim = await submitPenNameClaim(database.client, {
      userId: claimant,
      rawInput: {
        targetWorkSlugs: [first.workSlug],
        preferredPenName: "认领笔名",
        proofNote: "我是这篇的作者",
      },
      now: NOW,
    });
    expect(claim.ok).toBe(true);
    if (!claim.ok) return;

    const duplicate = await submitPenNameClaim(database.client, {
      userId: other,
      rawInput: { targetWorkSlugs: [first.workSlug], proofNote: "我也想认领" },
      now: NOW,
    });
    expect(duplicate.ok).toBe(false);
    if (duplicate.ok) return;
    expect(duplicate.code).toBe("claim_exists");

    const together = await submitPenNameClaim(database.client, {
      userId: other,
      rawInput: {
        targetWorkSlugs: [first.workSlug, second.workSlug],
        proofNote: "两篇一起认领",
      },
      now: NOW,
    });
    expect(together.ok).toBe(false);
    if (together.ok) return;
    expect(together.code).toBe("invalid_target");

    const claimable = await listClaimableIntakeWorks(database.client, other);
    expect(claimable.find((work) => work.workId === first.workId)?.otherPendingClaimCount).toBe(1);
    expect(claimable.find((work) => work.workId === second.workId)?.otherPendingClaimCount).toBe(0);

    const target = await loadIntakeClaimTarget(database.client, claim.claimId, EVENT_SLUG);
    expect(target?.workId).toBe(first.workId);
    expect(target?.preferredPenName).toBe("认领笔名");

    const approved = await approvePenNameClaim(database.client, {
      claimId: claim.claimId,
      reviewerId: operator,
      now: NOW,
    });
    expect(approved.ok).toBe(true);

    const credits = await database.client.execute({
      sql: `SELECT w.id AS work_id, w.visibility, w.folio_listed,
                   a.display_name, a.claimed_by_user_id
              FROM works w
              JOIN work_authors wa ON wa.work_id = w.id
              JOIN authors a ON a.id = wa.author_id
             WHERE w.id IN (?, ?)
             ORDER BY w.id ASC`,
      args: [first.workId, second.workId],
    });
    const claimedWork = credits.rows.find((row) => row["work_id"] === first.workId);
    const untouchedWork = credits.rows.find((row) => row["work_id"] === second.workId);
    expect(claimedWork?.["display_name"]).toBe("认领笔名");
    expect(claimedWork?.["claimed_by_user_id"]).toBe(claimant);
    expect(Number(claimedWork?.["folio_listed"])).toBe(0);
    expect(claimedWork?.["visibility"]).toBe("published");
    expect(untouchedWork?.["display_name"]).toBe("原署名");
    expect(untouchedWork?.["claimed_by_user_id"]).toBeNull();

    const submissions = await database.client.execute({
      sql: "SELECT COUNT(*) AS n FROM event_submissions WHERE event_id = ?",
      args: [eventId],
    });
    expect(Number(submissions.rows[0]?.["n"])).toBe(2);

    const consoleAfter = await loadMailIntakeConsole(database.client, EVENT_SLUG);
    expect(consoleAfter?.rows.find((row) => row.workId === first.workId)?.claimStatus).toBe(
      "claimed",
    );
    expect(consoleAfter?.rows.find((row) => row.workId === second.workId)?.claimStatus).toBe(
      "unclaimed",
    );
  });

  it("groups named pens only within a batch, isolates blanks and sanitizes per-row layouts", async () => {
    const { database, operator } = await setup();
    const options = { operatorId: operator, eventSlug: EVENT_SLUG, batchId: "batch" };
    const rows = ["同名", "同名", null, null].map((penName, index) => ({
      penName,
      title: "试验",
      idempotencyKey: String(index),
      trackSlug: "literary",
      layoutPreset: index === 0 ? "quiet_poetry" : "classic_book",
      contentHtml: "<p>正文</p><script>evil()</script>",
    }));
    expect(await createMailIntakeBatch(database.client, options, rows)).toMatchObject({
      ok: true,
      result: { createdCount: 4 },
    });
    expect(await createMailIntakeBatch(database.client, options, rows)).toMatchObject({
      ok: true,
      result: { duplicateCount: 4 },
    });
    expect(
      await createMailIntakeBatch(database.client, { ...options, batchId: "other" }, [
        { ...rows[0], idempotencyKey: "5" },
      ]),
    ).toMatchObject({ ok: true, result: { createdCount: 1 } });
    const credits = (
      await database.client.execute(
        "SELECT wa.author_id,w.layout_preset,w.content_html FROM event_submissions es JOIN work_authors wa ON wa.work_id=es.work_id JOIN works w ON w.id=wa.work_id ORDER BY es.sort_order",
      )
    ).rows;
    expect(credits[0]?.["author_id"]).toBe(credits[1]?.["author_id"]);
    expect(new Set(credits.map((c) => c["author_id"])).size).toBe(4);
    expect(credits[0]?.["content_html"]).not.toContain("<script");
    expect(credits[0]?.["layout_preset"]).toBe("quiet_poetry");
  });

  it("rejects malformed batch shapes and enforces the per-row text ceiling", () => {
    expect(prepareMailIntakeRows([]).ok).toBe(false);
    expect(prepareMailIntakeRows(Array.from({ length: 21 }, () => ({}))).ok).toBe(false);
    const tooLong = prepareMailIntakeRows([
      { idempotencyKey: "k", title: "标题", contentText: "x".repeat(100_001) },
    ]);
    expect(tooLong.ok).toBe(true);
    if (!tooLong.ok) return;
    expect(tooLong.failures[0]).toMatchObject({ status: "failed", code: "content_too_large" });
  });
});
