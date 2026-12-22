import type { DatabaseHandle } from "../packages/db/src/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setGrant } from "../apps/web/src/server/auth/management";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { getEventVolumeView, selectEditionEntry } from "../apps/web/src/server/events/queries";
import { evaluateGate } from "../apps/web/src/server/proxy/gate";
import { resolveV6StaticRedirect } from "../apps/web/src/server/proxy/v6-redirects";
import { getReviewEventView } from "../apps/web/src/server/reviews/queries";
import {
  createP2Database,
  P2_NOW,
  seedAuthor,
  seedEvent,
  seedReview,
  seedSession,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

const NOW_SECONDS = Math.floor(Date.parse(P2_NOW) / 1000);
let db: DatabaseHandle;

beforeEach(async () => {
  db = await createP2Database();
});
afterEach(() => db.client.close());

async function setEdition(eventId: string, edition: number): Promise<void> {
  await db.client.execute({
    sql: "UPDATE events SET edition_number = ? WHERE id = ?",
    args: [edition, eventId],
  });
}

async function gate(pathname: string, sessionToken: string | null = null) {
  return evaluateGate({
    client: db.client,
    pathname,
    search: "",
    sessionToken,
    nowSeconds: NOW_SECONDS,
  });
}

describe("Wave 1 · first-byte routing", () => {
  it("maps only canonical legacy event slugs to their edition route", () => {
    expect(resolveV6StaticRedirect("/events/legacy-1", "?from=old")).toBe("/powlshaw/1?from=old");
    expect(resolveV6StaticRedirect("/events/legacy-4-winter-2021", "")).toBeNull();
  });

  it("keeps an exact current round's permalink and hides withdrawn public routes", async () => {
    const id = await seedEvent(db.client, {
      slug: "paper-second-round",
      title: "第二轮",
      category: "powlshaw_main",
      status: "writing",
    });
    await setEdition(id, 28);
    await expect(gate("/events/paper-second-round")).resolves.toMatchObject({
      kind: "redirect",
      location: "/powlshaw/current?e=paper-second-round",
    });
    await db.client.execute({
      sql: "UPDATE events SET taken_down_at = ? WHERE id = ?",
      args: [P2_NOW, id],
    });
    for (const path of [
      "/events/paper-second-round",
      "/powlshaw/paper-second-round",
      "/powlshaw/28",
      "/reviews/paper-second-round",
    ]) {
      await expect(gate(path)).resolves.toMatchObject({ kind: "deny", status: 404 });
    }
  });

  it("redirects main events and returns real 404 decisions for unknown content", async () => {
    const main = await seedEvent(db.client, {
      slug: "legacy-1",
      title: "第一届破晓",
      category: "powlshaw_main",
      status: "archived",
    });
    await setEdition(main, 1);
    const fourth = await seedEvent(db.client, {
      slug: "legacy-4",
      title: "第四届破晓",
      category: "powlshaw_main",
      status: "archived",
    });
    await setEdition(fourth, 4);
    const sub = await seedEvent(db.client, {
      slug: "legacy-4-winter-2021",
      title: "第4届破晓 · 2021年冬季活动",
      category: "special_event",
      status: "archived",
    });
    await setEdition(sub, 4);

    await expect(gate("/events/legacy-1")).resolves.toMatchObject({
      kind: "redirect",
      location: "/powlshaw/1",
    });
    await expect(gate("/events/legacy-4-winter-2021")).resolves.toMatchObject({ kind: "pass" });
    await expect(gate("/events/nonexistent")).resolves.toMatchObject({
      kind: "deny",
      status: 404,
    });
    await expect(gate("/powlshaw/4")).resolves.toMatchObject({ kind: "pass" });
    await expect(gate("/powlshaw/nonexistent")).resolves.toMatchObject({
      kind: "deny",
      status: 404,
    });
    await expect(gate("/reviews/legacy-4")).resolves.toMatchObject({ kind: "pass" });
    await expect(gate("/reviews/nonexistent")).resolves.toMatchObject({
      kind: "deny",
      status: 404,
    });
    await expect(gate("/salon/threads/nonexistent")).resolves.toMatchObject({
      kind: "deny",
      status: 404,
    });
    await expect(gate("/reading/nonexistent")).resolves.toMatchObject({
      kind: "deny",
      status: 404,
    });
  });

  it("lets curators open copy and bulletins while admin reading stays admin-only", async () => {
    const curator = await seedUser(db.client, { username: "curator", role: "curator" });
    const token = "curator-session-token";
    await seedSession(db.client, { userId: curator, tokenHash: hashSessionToken(token) });

    await expect(gate("/desk/admin/copy", token)).resolves.toMatchObject({ kind: "pass" });
    await expect(gate("/desk/admin/bulletins", token)).resolves.toMatchObject({ kind: "pass" });
    await expect(gate("/desk/admin", token)).resolves.toMatchObject({
      kind: "rewrite",
      status: 403,
    });
    await expect(gate("/desk/admin/reading", token)).resolves.toMatchObject({
      kind: "rewrite",
      status: 403,
    });
  });

  it("opens only the management panels to explicit grants, never the rest of /desk/admin", async () => {
    const founder = await seedUser(db.client, { username: "gate-founder", role: "admin" });
    const planner = await seedUser(db.client, { username: "gate-planner", role: "member" });
    const token = "planner-session-token";
    await seedSession(db.client, { userId: planner, tokenHash: hashSessionToken(token) });

    await expect(gate("/desk/admin/reading", token)).resolves.toMatchObject({
      kind: "rewrite",
      status: 403,
    });
    await expect(gate("/desk/curator", token)).resolves.toMatchObject({
      kind: "rewrite",
      status: 403,
    });
    expect(
      await setGrant(db.client, founder, { key: "reading", userId: planner, enabled: true }),
    ).toBe(true);
    await expect(gate("/desk/admin/reading", token)).resolves.toMatchObject({ kind: "pass" });
    // The personal desk entry is never taken away by an unrelated grant.
    await expect(gate("/desk", token)).resolves.toMatchObject({ kind: "pass" });
    await expect(gate("/desk/admin", token)).resolves.toMatchObject({
      kind: "rewrite",
      status: 403,
    });
    expect(
      await setGrant(db.client, founder, { key: "events", userId: planner, enabled: true }),
    ).toBe(true);
    await expect(gate("/desk/curator", token)).resolves.toMatchObject({ kind: "pass" });
    await expect(gate("/desk/admin/reading/extra", token)).resolves.toMatchObject({
      kind: "pass",
    });
  });
});

describe("Wave 1 · edition aggregation", () => {
  it("aggregates works and reviews across one edition while sub-activities stay scoped", async () => {
    const owner = await seedUser(db.client, { username: "owner" });
    const author = await seedAuthor(db.client, {
      slug: "edition-author",
      displayName: "届次作者",
      claimedByUserId: owner,
    });

    const main = await seedEvent(db.client, {
      slug: "legacy-4",
      title: "第四届破晓",
      category: "powlshaw_main",
      status: "archived",
    });
    await setEdition(main, 4);
    const winter = await seedEvent(db.client, {
      slug: "legacy-4-winter-2021",
      title: "第4届破晓 · 2021年冬季活动",
      category: "special_event",
      status: "archived",
    });
    await setEdition(winter, 4);
    const summer = await seedEvent(db.client, {
      slug: "legacy-4-summer-2021",
      title: "第4届破晓 · 2021年夏季活动",
      category: "special_event",
      status: "archived",
    });
    await setEdition(summer, 4);
    // The edition volume is the main round plus its companions: a friendship round
    // is read as part of the volume, while a summer/winter special is not, even
    // though it reuses `edition_number`.
    const friendship = await seedEvent(db.client, {
      slug: "legacy-4-friendship",
      title: "第4届友谊赛",
      category: "special_event",
      status: "archived",
    });
    await setEdition(friendship, 4);

    const fictionMain = await seedTrack(db.client, {
      eventId: main,
      slug: "fiction",
      name: "虚构",
      trackVariant: "fantasy",
      sortOrder: 0,
    });
    const fictionWinter = await seedTrack(db.client, {
      eventId: winter,
      slug: "fiction",
      name: "虚构",
      trackVariant: "fantasy",
      sortOrder: 0,
    });
    const poetrySummer = await seedTrack(db.client, {
      eventId: summer,
      slug: "poetry",
      name: "诗歌",
      trackVariant: "special",
      sortOrder: 1,
    });
    const fictionFriendship = await seedTrack(db.client, {
      eventId: friendship,
      slug: "fiction",
      name: "虚构",
      trackVariant: "fantasy",
      sortOrder: 0,
    });

    const work = async (slug: string) => {
      const id = await seedWork(db.client, { slug, title: slug, visibility: "published" });
      await seedWorkAuthor(db.client, { workId: id, authorId: author });
      return id;
    };
    const mainWork = await work("main-work");
    const winterWork = await work("winter-work");
    const sharedWork = await work("shared-work");
    const summerWork = await work("summer-work");
    const friendshipWork = await work("friendship-work");
    await seedSubmission(db.client, { eventId: main, trackId: fictionMain, workId: mainWork });
    await seedSubmission(db.client, {
      eventId: winter,
      trackId: fictionWinter,
      workId: winterWork,
    });
    await seedSubmission(db.client, { eventId: main, trackId: fictionMain, workId: sharedWork });
    await seedSubmission(db.client, {
      eventId: winter,
      trackId: fictionWinter,
      workId: sharedWork,
    });
    await seedSubmission(db.client, { eventId: summer, trackId: poetrySummer, workId: summerWork });
    await seedSubmission(db.client, {
      eventId: friendship,
      trackId: fictionFriendship,
      workId: friendshipWork,
    });

    await seedReview(db.client, {
      id: "review-main",
      eventId: main,
      trackId: fictionMain,
      judgeDisplayName: "主评议",
    });
    await seedReview(db.client, {
      id: "review-winter",
      eventId: winter,
      trackId: fictionWinter,
      judgeDisplayName: "冬评议",
    });
    await seedReview(db.client, {
      id: "review-summer",
      eventId: summer,
      trackId: poetrySummer,
      judgeDisplayName: "夏评议",
    });
    await seedReview(db.client, {
      id: "review-friendship",
      eventId: friendship,
      trackId: fictionFriendship,
      judgeDisplayName: "友谊评议",
    });

    const edition = await getEventVolumeView(db.client, {
      eventSlug: "legacy-4",
      audience: "guest",
    });
    expect(edition).not.toBeNull();
    if (!edition) return;
    const slugs = edition.sections.flatMap((section) =>
      section.entries.flatMap((entry) => ("slug" in entry ? [entry.slug] : [])),
    );
    expect(slugs.sort()).toEqual(["friendship-work", "main-work", "shared-work"]);
    expect(edition.sections.map((section) => section.sectionKey).sort()).toEqual(["fiction"]);
    expect(edition.sections.every((section) => section.roundCode === null)).toBe(true);
    expect(edition.reviewCount).toBe(2);

    const winterOnly = await getEventVolumeView(db.client, {
      eventSlug: "legacy-4-winter-2021",
      audience: "guest",
    });
    expect(winterOnly).not.toBeNull();
    if (!winterOnly) return;
    const winterSlugs = winterOnly.sections.flatMap((section) =>
      section.entries.flatMap((entry) => ("slug" in entry ? [entry.slug] : [])),
    );
    expect(winterSlugs.sort()).toEqual(["shared-work", "winter-work"]);
    expect(winterOnly.reviewCount).toBe(1);

    const reviewMain = await getReviewEventView(db.client, {
      eventSlug: "legacy-4",
      trackSlug: "fiction",
      now: new Date(P2_NOW),
    });
    expect(reviewMain).not.toBeNull();
    if (!reviewMain) return;
    expect(reviewMain.teaRoomReviews.map((entry) => entry.reviewRef).sort()).toEqual([
      "review-friendship",
      "review-main",
    ]);

    const reviewWinter = await getReviewEventView(db.client, {
      eventSlug: "legacy-4-winter-2021",
      trackSlug: "fiction",
      now: new Date(P2_NOW),
    });
    expect(reviewWinter).not.toBeNull();
    if (!reviewWinter) return;
    expect(reviewWinter.teaRoomReviews.map((entry) => entry.reviewRef)).toEqual(["review-winter"]);
  });

  it("selects one deterministic edition entry even when visible work counts tie", () => {
    const rows = [
      {
        id: "canon",
        slug: "legacy-3",
        editionNumber: 3,
        workCount: 1,
        createdAt: "2025-01-01T00:00:00.000Z",
      },
      {
        id: "spring",
        slug: "legacy-3-spring",
        editionNumber: 3,
        workCount: 5,
        createdAt: "2025-01-01T00:00:00.000Z",
      },
      {
        id: "summer",
        slug: "legacy-3-summer",
        editionNumber: 3,
        workCount: 5,
        createdAt: "2025-01-01T00:00:00.000Z",
      },
    ];

    expect(selectEditionEntry(rows, 3)?.slug).toBe("legacy-3");
    const tied = rows.slice(1);
    expect(selectEditionEntry(tied, 3)?.slug).toBe("legacy-3-spring");
    expect(selectEditionEntry([...tied].reverse(), 3)?.slug).toBe("legacy-3-spring");
    expect(selectEditionEntry(rows, 99)).toBeUndefined();
  });

  it("keeps an active round separate and displays its published dates during review", async () => {
    const owner = await seedUser(db.client, { username: "volume-owner" });
    const author = await seedAuthor(db.client, {
      slug: "volume-author",
      claimedByUserId: owner,
    });
    const main = await seedEvent(db.client, {
      slug: "legacy-4",
      title: "第四届破晓",
      category: "powlshaw_main",
      status: "archived",
    });
    await setEdition(main, 4);
    const activeSub = await seedEvent(db.client, {
      slug: "legacy-4-friendship",
      title: "第4届友谊赛",
      category: "special_event",
      status: "review",
    });
    await setEdition(activeSub, 4);
    const mainTrack = await seedTrack(db.client, { eventId: main, slug: "fiction" });
    const activeTrack = await seedTrack(db.client, { eventId: activeSub, slug: "poetry" });

    const mainWork = await seedWork(db.client, {
      slug: "main-work",
      title: "主活动作品",
      initialPublishedAt: "2024-01-15T00:00:00.000Z",
    });
    const activeWork = await seedWork(db.client, {
      slug: "active-work",
      title: "评议期作品",
      initialPublishedAt: "2024-02-15T00:00:00.000Z",
    });
    await seedWorkAuthor(db.client, { workId: mainWork, authorId: author });
    await seedWorkAuthor(db.client, { workId: activeWork, authorId: author });
    const mainSubmission = await seedSubmission(db.client, {
      eventId: main,
      trackId: mainTrack,
      workId: mainWork,
    });
    const activeSubmission = await seedSubmission(db.client, {
      eventId: activeSub,
      trackId: activeTrack,
      workId: activeWork,
    });
    await seedReview(db.client, {
      eventId: main,
      trackId: mainTrack,
      submissionId: mainSubmission,
    });
    await seedReview(db.client, {
      eventId: activeSub,
      trackId: activeTrack,
      submissionId: activeSubmission,
    });

    const volume = await getEventVolumeView(db.client, { eventSlug: "legacy-4" });
    expect(volume).not.toBeNull();
    if (!volume) return;
    const entries = new Map(
      volume.sections
        .flatMap((section) => section.entries)
        .flatMap((entry) => ("slug" in entry ? [[entry.slug, entry] as const] : [])),
    );
    expect(entries.get("main-work")?.publishedDateLabel).toBe("2024-01");
    expect(entries.has("active-work")).toBe(false);
    expect(volume.reviewCount).toBe(1);
    const current = await getEventVolumeView(db.client, { eventSlug: "legacy-4-friendship" });
    const activeEntry = current?.sections
      .flatMap((section) => section.entries)
      .find((entry) => "slug" in entry && entry.slug === "active-work");
    expect(activeEntry).toMatchObject({ publishedDateLabel: "2024-02" });
    expect(current?.reviewCount).toBe(1);
  });

  it("excludes member-only works from public review counts across archived events", async () => {
    const owner = await seedUser(db.client, { username: "count-owner" });
    const author = await seedAuthor(db.client, {
      slug: "count-author",
      claimedByUserId: owner,
    });
    const main = await seedEvent(db.client, {
      slug: "legacy-5",
      title: "第五届破晓",
      category: "powlshaw_main",
      status: "archived",
    });
    await setEdition(main, 5);
    const hidden = await seedEvent(db.client, {
      slug: "legacy-5-hidden",
      title: "第五届隐藏活动",
      category: "special_event",
      status: "archived",
    });
    await setEdition(hidden, 5);
    await db.client.execute({
      sql: "UPDATE events SET capabilities_config_json = ? WHERE id = ?",
      args: [JSON.stringify({ visibilityMode: "stage_anonymous" }), hidden],
    });
    const mainTrack = await seedTrack(db.client, { eventId: main, slug: "fiction" });
    const hiddenTrack = await seedTrack(db.client, { eventId: hidden, slug: "poetry" });

    const mainWork = await seedWork(db.client, { slug: "count-main-work" });
    const hiddenWork = await seedWork(db.client, {
      slug: "count-hidden-work",
      visibility: "members_only",
    });
    await seedWorkAuthor(db.client, { workId: mainWork, authorId: author });
    await seedWorkAuthor(db.client, {
      workId: hiddenWork,
      authorId: author,
      isRevealed: 0,
      stageAliasCode: "HIDE",
    });
    const mainSubmission = await seedSubmission(db.client, {
      eventId: main,
      trackId: mainTrack,
      workId: mainWork,
    });
    const hiddenSubmission = await seedSubmission(db.client, {
      eventId: hidden,
      trackId: hiddenTrack,
      workId: hiddenWork,
    });
    await seedReview(db.client, {
      eventId: main,
      trackId: mainTrack,
      submissionId: mainSubmission,
    });
    await seedReview(db.client, {
      eventId: hidden,
      trackId: hiddenTrack,
      submissionId: hiddenSubmission,
    });

    const volume = await getEventVolumeView(db.client, { eventSlug: "legacy-5" });
    expect(volume).not.toBeNull();
    if (!volume) return;
    expect(volume.reviewCount).toBe(1);
  });
});
