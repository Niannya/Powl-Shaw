/**
 * Renewal — owner/admin publication boundary, free pen names, event locking,
 * byline rotation and FOLIOS defaults. All fixtures are isolated in-memory DBs.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { upsertReview } from "../apps/web/src/server/reviews/write";
import { loadEventCountsById } from "../apps/web/src/server/events/queries";
import { getReviewEventView } from "../apps/web/src/server/reviews/queries";
import type { DatabaseHandle } from "../packages/db/src/client";
import { historicalPenMatches } from "../apps/web/src/server/works/bylines";
import { publishWork, type PublishWorkPayload } from "../apps/web/src/server/works/publish";
import {
  P2_NOW,
  countRows,
  createP2Database,
  readSiteSetting,
  seedAuthor,
  seedEvent,
  seedReview,
  seedSiteSetting,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

const NOW = new Date(P2_NOW);

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
});

afterEach(async () => {
  await handle.client.close();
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

function payload(
  authorSlugs: readonly string[],
  overrides: Partial<PublishWorkPayload> = {},
): PublishWorkPayload {
  return {
    title: "新作",
    subtitleHook: "",
    motifTag: "",
    structureMode: "single",
    contentDocJson: null,
    contentHtml: "<p>雪落在窗台上。</p>",
    rawCustomCss: "",
    layoutPreset: "classic_book",
    typographyConfig: typography(),
    colorSchemePolicy: "follow_site",
    visibility: "published",
    allowRobotsIndex: false,
    authorSlugs,
    isMilestone: false,
    changeNote: "",
    ...overrides,
  };
}

async function seedOwner(role: "member" | "admin" = "member") {
  const userId = await seedUser(handle.client, { role });
  const authorId = await seedAuthor(handle.client, {
    claimedByUserId: userId,
    displayName: "旧笔名",
  });
  const row = (
    await handle.client.execute({ sql: "SELECT slug FROM authors WHERE id = ?", args: [authorId] })
  ).rows[0];
  return { userId, authorId, slug: String(row?.["slug"]) };
}

async function creditIds(workId: string): Promise<string[]> {
  const result = await handle.client.execute({
    sql: "SELECT author_id FROM work_authors WHERE work_id = ? ORDER BY sort_order ASC, id ASC",
    args: [workId],
  });
  return result.rows.map((row) => String(row["author_id"]));
}

async function authorCount(displayName: string): Promise<number> {
  const result = await handle.client.execute({
    sql: "SELECT COUNT(*) AS n FROM authors WHERE display_name = ?",
    args: [displayName],
  });
  return Number(result.rows[0]?.["n"]);
}

async function workRow(workId: string): Promise<Record<string, unknown> | undefined> {
  return (await handle.client.execute({ sql: "SELECT * FROM works WHERE id = ?", args: [workId] }))
    .rows[0];
}

describe("free pen names", () => {
  it("creates an independent same-name pen and never touches another user's pen", async () => {
    const owner = await seedOwner();
    const stranger = await seedUser(handle.client);
    const strangerAuthor = await seedAuthor(handle.client, {
      claimedByUserId: stranger,
      displayName: "山间",
    });

    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: payload([], { newPenName: "  山间  ", title: "同名自由笔名" }),
      now: NOW,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    const ids = await creditIds(outcome.workId);
    expect(ids).toHaveLength(1);
    const created = (
      await handle.client.execute({
        sql: "SELECT id, slug, display_name, claimed_by_user_id FROM authors WHERE id = ?",
        args: [ids[0] ?? ""],
      })
    ).rows[0];
    expect(created?.["display_name"]).toBe("山间");
    expect(created?.["claimed_by_user_id"]).toBe(owner.userId);
    expect(created?.["slug"]).not.toBe(
      (
        await handle.client.execute({
          sql: "SELECT slug FROM authors WHERE id = ?",
          args: [strangerAuthor],
        })
      ).rows[0]?.["slug"],
    );
    expect(
      (
        await handle.client.execute({
          sql: "SELECT claimed_by_user_id FROM authors WHERE id = ?",
          args: [strangerAuthor],
        })
      ).rows[0]?.["claimed_by_user_id"],
    ).toBe(stranger);
    expect(outcome.cacheTags.map(String)).toContain(`author:${String(created?.["slug"])}`);
  });

  it("reuses the actor's matching pen on later works instead of creating duplicates", async () => {
    const owner = await seedOwner();
    const first = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: payload([], { newPenName: "山间", title: "第一篇" }),
      now: NOW,
    });
    expect(first.ok).toBe(true);
    const firstIds = first.ok ? await creditIds(first.workId) : [];

    const second = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: payload([], { newPenName: "山间", title: "第二篇" }),
      now: NOW,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(await creditIds(second.workId)).toEqual(firstIds);
    expect(await authorCount("山间")).toBe(1);
  });

  it("rolls the new pen back with the failed publish", async () => {
    const owner = await seedOwner();
    const bulk = Array.from({ length: 2_000 }, (_, index) => `work:bulk-${index}`);
    await seedSiteSetting(handle.client, "cache.pending_tags", bulk);

    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: payload([owner.slug], { newPenName: "会被回滚的笔名", title: "失败" }),
      now: NOW,
    });

    expect(outcome).toMatchObject({ ok: false, code: "pending_tags_capacity", status: 503 });
    expect(await authorCount("会被回滚的笔名")).toBe(0);
    expect(await countRows(handle.client, "works", "title = ?", ["失败"])).toBe(0);
    expect(await readSiteSetting(handle.client, "cache.pending_tags")).toEqual(bulk);
  });

  it("enforces the twelve-credit limit for a free pen name", async () => {
    const owner = await seedOwner();
    const slugs: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const authorId = await seedAuthor(handle.client, {
        claimedByUserId: owner.userId,
        displayName: `笔名${index}`,
      });
      const row = (
        await handle.client.execute({
          sql: "SELECT slug FROM authors WHERE id = ?",
          args: [authorId],
        })
      ).rows[0];
      slugs.push(String(row?.["slug"]));
    }

    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: payload(slugs, { newPenName: "第十三个", title: "超限" }),
      now: NOW,
    });

    expect(outcome).toMatchObject({ ok: false, code: "invalid_input", status: 400 });
    expect(await authorCount("第十三个")).toBe(0);
    expect(await countRows(handle.client, "works", "title = ?", ["超限"])).toBe(0);
  });
});

describe("byline rotation", () => {
  it("swaps only the owner byline and preserves coauthors, aliases and order", async () => {
    const owner = await seedOwner();
    const coauthorUser = await seedUser(handle.client);
    const coauthor = await seedAuthor(handle.client, {
      claimedByUserId: coauthorUser,
      displayName: "合写",
    });
    const hiddenUser = await seedUser(handle.client);
    const hidden = await seedAuthor(handle.client, {
      claimedByUserId: hiddenUser,
      displayName: "匿名合写",
    });
    const secondPen = await seedAuthor(handle.client, {
      claimedByUserId: owner.userId,
      displayName: "新署名",
    });
    const secondPenSlug = String(
      (
        await handle.client.execute({
          sql: "SELECT slug FROM authors WHERE id = ?",
          args: [secondPen],
        })
      ).rows[0]?.["slug"],
    );

    const slugOf = async (authorId: string): Promise<string> =>
      String(
        (
          await handle.client.execute({
            sql: "SELECT slug FROM authors WHERE id = ?",
            args: [authorId],
          })
        ).rows[0]?.["slug"],
      );
    const coauthorSlug = await slugOf(coauthor);
    const hiddenSlug = await slugOf(hidden);

    const workId = await seedWork(handle.client, {
      slug: "rotate-byline",
      visibility: "published",
      version: 3,
      initialPublishedAt: P2_NOW,
    });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId: owner.authorId,
      sortOrder: 0,
      role: "owner",
      postscript: "主笔",
    });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId: coauthor,
      sortOrder: 1,
      role: "coauthor",
      postscript: "合写后记",
    });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId: hidden,
      sortOrder: 2,
      role: "coauthor",
      stageAliasCode: "H4H4",
      isRevealed: 0,
    });

    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: payload([secondPenSlug, coauthorSlug, hiddenSlug], {
        title: "换署名",
        expectedVersion: 3,
      }),
      now: NOW,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.cacheTags.map(String)).toContain(`author:${owner.slug}`);
    expect(outcome.cacheTags.map(String)).toContain(`author:${secondPenSlug}`);

    const credits = (
      await handle.client.execute({
        sql: `SELECT author_id, sort_order, role, coauthor_postscript_md, stage_alias_code, is_revealed
                FROM work_authors WHERE work_id = ? ORDER BY sort_order ASC, id ASC`,
        args: [workId],
      })
    ).rows;
    expect(credits.map((row) => String(row["author_id"]))).toEqual([secondPen, coauthor, hidden]);
    expect(credits[0]?.["role"]).toBe("owner");
    expect(credits[0]?.["coauthor_postscript_md"]).toBe("");
    expect(credits[1]?.["coauthor_postscript_md"]).toBe("合写后记");
    expect(credits[2]?.["stage_alias_code"]).toBe("H4H4");
    expect(Number(credits[2]?.["is_revealed"])).toBe(0);
  });
});

describe("independent event submissions", () => {
  async function seedBoundWork() {
    const owner = await seedOwner();
    const eventId = await seedEvent(handle.client, { slug: "winter", status: "review" });
    const trackId = await seedTrack(handle.client, { eventId, slug: "literary" });
    const otherEventId = await seedEvent(handle.client, { slug: "spring", status: "writing" });
    await seedTrack(handle.client, { eventId: otherEventId, slug: "other" });
    const workId = await seedWork(handle.client, {
      slug: "bound-entry",
      visibility: "published",
      version: 2,
      initialPublishedAt: P2_NOW,
    });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const submissionId = await seedSubmission(handle.client, {
      eventId,
      trackId,
      workId,
      initialSubmittedAt: P2_NOW,
    });
    await handle.client.execute({
      sql: "UPDATE events SET writing_deadline_at = ? WHERE id = ?",
      args: ["2026-11-30T00:00:00.000Z", eventId],
    });
    return { owner, workId, eventId, trackId, submissionId };
  }

  it("keeps confirmed event and track and allows a post-deadline revision", async () => {
    const { owner, workId, submissionId } = await seedBoundWork();
    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: payload([owner.slug], {
        title: "赛后修订",
        expectedVersion: 2,
        eventSlug: "winter",
        trackSlug: "literary",
      }),
      now: new Date("2026-12-15T00:00:00.000Z"),
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.isFirstEventSubmission).toBe(false);
    const rows = (
      await handle.client.execute({
        sql: "SELECT id, track_id, initial_submitted_at FROM event_submissions WHERE work_id = ?",
        args: [workId],
      })
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["id"]).toBe(submissionId);
    expect(rows[0]?.["initial_submitted_at"]).toBe(P2_NOW);
  });

  it("appends another event, withdraws one and reuses the original row on return", async () => {
    const { owner, workId, submissionId, eventId, trackId } = await seedBoundWork();
    const reviewId = await seedReview(handle.client, {
      eventId,
      trackId,
      submissionId,
      bodyMarkdown: "原评议",
    });
    const revise = (expectedVersion: number, changes: Partial<PublishWorkPayload>) =>
      publishWork(handle.client, {
        actorId: owner.userId,
        existingWorkId: workId,
        payload: payload([owner.slug], { expectedVersion, ...changes }),
        now: NOW,
      });
    const appended = await revise(2, {
      submissions: [{ eventSlug: "spring", trackSlug: "other" }],
    });
    expect(appended).toMatchObject({ ok: true });
    if (!appended.ok) return;
    expect(appended.cacheTags).toEqual(expect.arrayContaining(["event:winter", "event:spring"]));
    expect(
      await countRows(
        handle.client,
        "event_submissions",
        "work_id=? AND advancement_status='none'",
        [workId],
      ),
    ).toBe(2);
    expect(await revise(3, { withdrawEventSlugs: ["winter"] })).toMatchObject({ ok: true });
    expect(
      await countRows(
        handle.client,
        "event_submissions",
        "id=? AND advancement_status='withdrawn'",
        [submissionId],
      ),
    ).toBe(1);
    expect(
      await countRows(
        handle.client,
        "event_submissions",
        "work_id=? AND advancement_status='none'",
        [workId],
      ),
    ).toBe(1);
    expect((await workRow(workId))?.["visibility"]).toBe("published");
    expect(
      await countRows(handle.client, "reviews", "id=? AND submission_id=? AND body_markdown=?", [
        reviewId,
        submissionId,
        "原评议",
      ]),
    ).toBe(1);
    expect(await revise(4, { eventSlug: "winter" })).toMatchObject({ ok: true });
    expect(
      await countRows(
        handle.client,
        "event_submissions",
        "id=? AND advancement_status='none' AND initial_submitted_at=?",
        [submissionId, P2_NOW],
      ),
    ).toBe(1);
    expect(await countRows(handle.client, "event_submissions", "work_id=?", [workId])).toBe(2);
  });

  it("keeps withdrawn A readable, accepts independent votes on B and restores A", async () => {
    const { client } = handle;
    const { owner, workId, eventId, trackId, submissionId } = await seedBoundWork();
    await client.execute({
      sql: "UPDATE events SET enable_pass_ticket=1 WHERE id=?",
      args: [eventId],
    });
    const second = await seedTrack(client, { eventId, slug: "prose" });
    const reviewerUserId = await seedUser(client, {});
    const firstReview = await seedReview(client, {
      eventId,
      trackId,
      submissionId,
      reviewerUserId,
      passVote: "pass",
    });
    const revise = (expectedVersion: number, trackSlug?: string) =>
      publishWork(client, {
        actorId: owner.userId,
        existingWorkId: workId,
        now: NOW,
        payload: payload([owner.slug], {
          expectedVersion,
          ...(trackSlug
            ? { submissions: [{ eventSlug: "winter", trackSlug }] }
            : { withdrawEventSlugs: ["winter"] }),
        }),
      });
    const read = (trackSlug: string) =>
      getReviewEventView(client, {
        eventSlug: "winter",
        trackSlug,
        actorId: reviewerUserId,
        now: NOW,
      });
    expect(await revise(2)).toMatchObject({ ok: true });
    const history = await read("literary");
    const review = (trackSlug: string) =>
      upsertReview(
        client,
        reviewerUserId,
        {
          eventSlug: "winter",
          workSlug: "bound-entry",
          trackSlug,
          judgeDisplayName: "新评",
          bodyMarkdown: "第二赛道的评议",
          passVote: "fail",
          bindPublicJudgeProfile: false,
          citations: [],
        },
        NOW,
      );
    expect((await loadEventCountsById(client)).get(eventId)).toMatchObject({
      workCount: 0,
      reviewCount: 0,
      hasHistory: true,
    });
    expect((await review("literary")).ok).toBe(false);
    expect(history?.workGroups[0]).toMatchObject({
      work: { withdrawn: true },
      reviews: [{ reviewRef: firstReview, isEditableByViewer: false }],
    });
    expect(history?.matrixRows[0]?.voteSummary.passCount).toBe(1);
    expect(await revise(3, "prose")).toMatchObject({ ok: true });
    expect((await read("prose"))?.workGroups[0]?.reviews).toEqual([]);
    const newId = String(
      (
        await client.execute({
          sql: "SELECT id FROM event_submissions WHERE track_id=?",
          args: [second],
        })
      ).rows[0]?.["id"],
    );
    expect(newId).not.toBe(submissionId);
    expect(await review("prose")).toMatchObject({ ok: true });
    expect((await review("prose")).ok).toBe(false);
    expect((await loadEventCountsById(client)).get(eventId)).toMatchObject({
      workCount: 1,
      reviewCount: 1,
      hasHistory: true,
    });
    await expect(
      seedReview(client, {
        eventId,
        trackId: second,
        submissionId: newId,
        reviewerUserId,
        passVote: "pass",
      }),
    ).rejects.toThrow(/unique/i);
    expect((await read("prose"))?.matrixRows[0]?.voteSummary).toMatchObject({
      passCount: 0,
      failCount: 1,
    });
    expect(await revise(4, "literary")).toMatchObject({ ok: false });
    expect(await revise(4)).toMatchObject({ ok: true });
    expect(await revise(5, "literary")).toMatchObject({ ok: true });
    expect((await read("literary"))?.workGroups[0]).toMatchObject({
      work: { reviewCount: 1 },
      reviews: [{ reviewRef: firstReview, passVote: "pass" }],
    });
    expect((await read("prose"))?.workGroups[0]).toMatchObject({
      work: { withdrawn: true },
      reviews: [{ passVote: "fail" }],
    });
    expect(
      await countRows(
        client,
        "event_submissions",
        "work_id=? AND advancement_status<>'withdrawn'",
        [workId],
      ),
    ).toBe(1);
    expect(
      await countRows(
        client,
        "event_submissions",
        "id=? AND json_array_length(status_history_json)=2",
        [submissionId],
      ),
    ).toBe(1);
  });

  it("refuses a closed withdrawal atomically even when the second event is open", async () => {
    const { owner, workId, eventId } = await seedBoundWork();
    await handle.client.execute({
      sql: "UPDATE events SET intake_open=0 WHERE id=?",
      args: [eventId],
    });
    const result = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: payload([], {
        expectedVersion: 2,
        bylines: [{ penName: "不应落库" }],
        withdrawEventSlugs: ["winter"],
        submissions: [{ eventSlug: "spring", trackSlug: "other" }],
      }),
    });
    expect(result).toMatchObject({ code: "event_closed" });
    expect(await authorCount("不应落库")).toBe(0);
    expect((await workRow(workId))?.["version"]).toBe(2);
    expect(
      await countRows(
        handle.client,
        "event_submissions",
        "work_id=? AND advancement_status='none'",
        [workId],
      ),
    ).toBe(1);
  });

  it("still reports a real version conflict before validating event changes", async () => {
    const { owner, workId } = await seedBoundWork();
    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: workId,
      payload: payload([owner.slug], { title: "旧版本", expectedVersion: 1 }),
      now: NOW,
    });
    expect(outcome).toMatchObject({ ok: false, code: "version_conflict", status: 409 });
  });

  it("does not auto-submit a new work into a closed event", async () => {
    const owner = await seedOwner();
    const eventId = await seedEvent(handle.client, { slug: "closed", status: "writing" });
    await seedTrack(handle.client, { eventId, slug: "literary" });
    await handle.client.execute({
      sql: "UPDATE events SET intake_open = 0, writing_deadline_at = ? WHERE id = ?",
      args: ["2026-11-01T00:00:00.000Z", eventId],
    });
    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: payload([owner.slug], {
        title: "迟到投稿",
        eventSlug: "closed",
        trackSlug: "literary",
      }),
      now: NOW,
    });
    expect(outcome).toMatchObject({ ok: false, code: "event_closed", status: 409 });
    expect(await countRows(handle.client, "event_submissions", "work_id IS NOT NULL")).toBe(0);
  });
});

describe("administrator manuscript boundary", () => {
  async function seedAdminBound() {
    const owner = await seedOwner();
    const adminId = await seedUser(handle.client, { role: "admin" });
    const eventId = await seedEvent(handle.client, { slug: "admin-event", status: "writing" });
    const trackId = await seedTrack(handle.client, { eventId, slug: "track" });
    const workId = await seedWork(handle.client, {
      slug: "admin-bound",
      visibility: "published",
      version: 4,
      initialPublishedAt: P2_NOW,
    });
    await seedWorkAuthor(handle.client, { workId, authorId: owner.authorId, role: "owner" });
    const submissionId = await seedSubmission(handle.client, { eventId, trackId, workId });
    return { owner, adminId, workId, eventId, submissionId };
  }

  it("allows an admin to revise a linked unsealed event manuscript without taking it over", async () => {
    const { owner, adminId, workId, submissionId } = await seedAdminBound();
    await handle.client.execute({
      sql: "UPDATE works SET folio_listed = 0, folio_status = 'wip' WHERE id = ?",
      args: [workId],
    });

    const outcome = await publishWork(handle.client, {
      actorId: adminId,
      existingWorkId: workId,
      payload: payload([owner.slug], {
        title: "管理员校订",
        expectedVersion: 4,
        folioListed: true,
        folioStatus: "completed",
      }),
      now: NOW,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(await creditIds(workId)).toEqual([owner.authorId]);
    const work = await workRow(workId);
    expect(work?.["folio_listed"]).toBe(0);
    expect(work?.["folio_status"]).toBe("wip");
    expect(
      await countRows(handle.client, "event_submissions", "id = ? AND work_id = ?", [
        submissionId,
        workId,
      ]),
    ).toBe(1);
  });

  it("allows delegated editors at any stage, preserves author drafts, then stops on revocation", async () => {
    const { owner, adminId, workId, eventId } = await seedAdminBound();
    const actorId = await seedUser(handle.client);
    await handle.client.execute({
      sql: "INSERT INTO user_grants(user_id,grant_key,granted_by_id,created_at) VALUES (?,'events',?,?)",
      args: [actorId, adminId, P2_NOW],
    });
    await handle.client.execute({
      sql: "UPDATE events SET status='archived',intake_open=0 WHERE id=?",
      args: [eventId],
    });
    await handle.client.execute({
      sql: "UPDATE works SET raw_custom_css='private-css' WHERE id=?",
      args: [workId],
    });
    await handle.client.execute({
      sql: `INSERT INTO work_drafts(id,work_id,editor_user_id,draft_title,draft_raw_css,draft_sidenotes_json,base_version,updated_at)
     VALUES('personal',?,?,'旧稿','','[]',4,?)`,
      args: [workId, owner.userId, P2_NOW],
    });
    const publish = (version: number) =>
      publishWork(handle.client, {
        actorId,
        existingWorkId: workId,
        payload: payload([owner.slug], {
          expectedVersion: version,
          layoutPreset: "quiet_poetry",
          title: "校样",
          rawCustomCss: "malformed",
        }),
      });
    expect(await publish(4)).toMatchObject({ ok: true });
    expect(await workRow(workId)).toMatchObject({
      layout_preset: "quiet_poetry",
      raw_custom_css: "private-css",
      title: "校样",
    });
    expect(await creditIds(workId)).toEqual([owner.authorId]);
    expect(await countRows(handle.client, "work_drafts", "editor_user_id=?", [owner.userId])).toBe(
      1,
    );
    expect(
      await countRows(handle.client, "work_revisions", "work_id=? AND editor_user_id=?", [
        workId,
        actorId,
      ]),
    ).toBe(1);
    await handle.client.execute({
      sql: "DELETE FROM user_grants WHERE user_id=?",
      args: [actorId],
    });
    expect(await publish(5)).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("refuses a non-event work and a byline takeover by an admin", async () => {
    const owned = await seedOwner();
    const adminId = await seedUser(handle.client, { role: "admin" });
    const privateWork = await seedWork(handle.client, {
      slug: "admin-private",
      visibility: "draft",
    });
    await seedWorkAuthor(handle.client, {
      workId: privateWork,
      authorId: owned.authorId,
      role: "owner",
    });

    const denied = await publishWork(handle.client, {
      actorId: adminId,
      existingWorkId: privateWork,
      payload: payload([owned.slug], { title: "越权" }),
      now: NOW,
    });
    expect(denied).toMatchObject({ ok: false, code: "forbidden", status: 403 });

    const { workId } = await seedAdminBound();
    const takeover = await publishWork(handle.client, {
      actorId: adminId,
      existingWorkId: workId,
      payload: payload([], { title: "换作者", newPenName: "管理员笔名" }),
      now: NOW,
    });
    expect(takeover).toMatchObject({ ok: false, code: "forbidden", status: 403 });
    expect((await workRow(workId))?.["title"]).toBe("admin-bound");
  });

  it("refuses an admin save when the work hides its byline", async () => {
    const { owner, adminId, workId } = await seedAdminBound();
    const hidden = await seedAuthor(handle.client, { displayName: "隐藏作者" });
    await handle.client.execute({
      sql: "DELETE FROM work_authors WHERE work_id = ?",
      args: [workId],
    });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId: owner.authorId,
      role: "owner",
      stageAliasCode: "ZZZZ",
      isRevealed: 0,
    });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId: hidden,
      sortOrder: 1,
      role: "coauthor",
      stageAliasCode: "ZZZZ",
      isRevealed: 0,
    });

    const outcome = await publishWork(handle.client, {
      actorId: adminId,
      existingWorkId: workId,
      payload: payload([owner.slug, hidden], { title: "匿名校订" }),
      now: NOW,
    });
    expect(outcome).toMatchObject({ ok: false, code: "forbidden", status: 403 });
    expect((await workRow(workId))?.["title"]).toBe("admin-bound");
  });
});

describe("FOLIOS publication choice", () => {
  it("defaults a new owner work to listed and completed", async () => {
    const owner = await seedOwner();
    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: payload([owner.slug], { title: "默认立传" }),
      now: NOW,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const work = await workRow(outcome.workId);
    expect(work?.["folio_listed"]).toBe(1);
    expect(work?.["folio_status"]).toBe("completed");
  });

  it("honours an explicit exhibition choice and preserves it when omitted", async () => {
    const owner = await seedOwner();
    const created = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: payload([owner.slug], {
        title: "连载中以不被立传",
        folioListed: false,
        folioStatus: "serializing",
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const updated = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: created.workId,
      payload: payload([owner.slug], { title: "连载中以不被立传 v2", expectedVersion: 1 }),
      now: NOW,
    });
    expect(updated.ok).toBe(true);
    const work = await workRow(created.workId);
    expect(work?.["folio_listed"]).toBe(0);
    expect(work?.["folio_status"]).toBe("serializing");
  });

  it("lists new works by default including first event submissions", async () => {
    const owner = await seedOwner();
    const eventId = await seedEvent(handle.client, { slug: "folio-event", status: "writing" });
    await seedTrack(handle.client, { eventId, slug: "track" });
    const outcome = await publishWork(handle.client, {
      actorId: owner.userId,
      existingWorkId: null,
      payload: payload([owner.slug], {
        title: "参赛稿",
        eventSlug: "folio-event",
      }),
      now: NOW,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const work = await workRow(outcome.workId);
    expect(work?.["folio_listed"]).toBe(1);
    expect(work?.["folio_status"]).toBe("completed");
  });
});

describe("D77–D79 free publishing", () => {
  it("keeps an unsigned draft private without submitting or minting a byline", async () => {
    const actorId = await seedUser(handle.client);
    const draft = await publishWork(handle.client, {
      actorId,
      existingWorkId: null,
      payload: payload([], {
        visibility: "draft",
        submissions: [{ eventSlug: "missing", trackSlug: null }],
      }),
    });
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    expect(await creditIds(draft.workId)).toEqual([]);
    expect((await workRow(draft.workId))?.["draft_owner_user_id"]).toBe(actorId);
    expect(await countRows(handle.client, "event_submissions", "work_id=?", [draft.workId])).toBe(
      0,
    );
    const submit = {
      existingWorkId: draft.workId,
      payload: payload([], {
        expectedVersion: 1,
        bylines: [{ penName: "冬日" }, { penName: "归鸿" }],
      }),
    };
    expect(
      await publishWork(handle.client, {
        ...submit,
        actorId: await seedUser(handle.client, { role: "admin" }),
      }),
    ).toMatchObject({ code: "forbidden" });
    expect(await publishWork(handle.client, { ...submit, actorId })).toMatchObject({ ok: true });
    expect(await creditIds(draft.workId)).toHaveLength(2);
    expect((await workRow(draft.workId))?.["draft_owner_user_id"]).toBeNull();
  });
  it("does not claim a namesake and limits collision hints to published historical pens", async () => {
    const actorId = await seedUser(handle.client);
    for (const [displayName, hidden] of [
      ["同名", false],
      ["隐藏", true],
    ] as const) {
      const authorId = await seedAuthor(handle.client, { displayName });
      const workId = await seedWork(handle.client, {
        visibility: "published",
        slug: hidden ? "zzz" : "aaa",
      });
      await seedWorkAuthor(handle.client, { authorId, workId, isRevealed: hidden ? 0 : 1 });
    }
    // The catalog index can return equal-date works in reverse slug order.
    expect(await historicalPenMatches(handle.client, ["隐藏", "未匹配", "同名", "隐藏"])).toEqual([
      "隐藏",
      "同名",
    ]);
    const result = await publishWork(handle.client, {
      actorId,
      existingWorkId: null,
      payload: payload([], { bylines: [{ penName: "同名" }, { penName: "隐藏" }] }),
    });
    expect(result).toMatchObject({ ok: true, result: { historicalNameMatches: ["同名", "隐藏"] } });
    expect(await countRows(handle.client, "authors", "claimed_by_user_id IS NULL")).toBe(2);
  });

  it("ignores past deadlines and legacy blind mode, accepts multiple open events in any phase", async () => {
    const actorId = await seedUser(handle.client);
    for (const status of ["prep", "archived"] as const) {
      const eventId = await seedEvent(handle.client, {
        slug: status,
        status,
        blindReleaseMode: "at_deadline",
      });
      await seedTrack(handle.client, { eventId, slug: "here" });
      await handle.client.execute({
        sql: "UPDATE events SET intake_open=1,writing_deadline_at='2020-01-01' WHERE id=?",
        args: [eventId],
      });
    }
    const result = await publishWork(handle.client, {
      actorId,
      existingWorkId: null,
      payload: payload([], {
        bylines: [{ penName: "鱼" }],
        submissions: ["prep", "archived"].map((eventSlug) => ({ eventSlug, trackSlug: "here" })),
      }),
    });
    expect(result).toMatchObject({
      ok: true,
      result: { visibility: "published", assignedOutOfComp: false },
    });
    if (result.ok)
      expect(
        await countRows(handle.client, "event_submissions", "work_id=?", [result.workId]),
      ).toBe(2);
  });
});
