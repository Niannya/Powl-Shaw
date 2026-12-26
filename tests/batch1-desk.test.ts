import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { ensureFtsTable } from "../packages/db/src/fts";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import {
  createP2Database,
  seedAuthor,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedChapter,
  seedEvent,
  seedJudge,
  seedSession,
  seedTrack,
  seedSubmission,
  seedComment,
} from "./helpers/p2-db";
// App Router modules use web-only aliases. Exercise the real loaders in Vitest.
const { loadStudioInitialData, loadDeskOverviewData } = await vi.importActual<{
  loadStudioInitialData(
    actor: Awaited<ReturnType<typeof staff>>,
    id: string,
  ): Promise<{ existingWork: { chapters: { id: string }[] } } | null>;
  loadDeskOverviewData(
    actor: Awaited<ReturnType<typeof staff>>,
  ): Promise<{ works: { canSelfWithdraw: boolean }[] }>;
}>("../apps/web/src/app/(editorial)/desk/_data");
const { loadCuratorEventDetailData } = await vi.importActual<{
  loadCuratorEventDetailData(
    actor: Awaited<ReturnType<typeof staff>>,
    slug: string,
  ): Promise<{ submissions: { workId: string; canEdit: boolean }[] } | null>;
}>("../apps/web/src/app/(editorial)/desk/curator/_data");
vi.mock("server-only", () => ({}));
vi.mock("../apps/web/node_modules/next/headers.js", () => ({
  cookies: async () => ({ get: () => ({ value: "workbook-session" }) }),
}));
vi.mock("next/navigation", () => ({}));
vi.mock("@/server/db", () => ({ getDatabase: async () => db }));
vi.mock("@/app/(editorial)/desk/_data", () => ({}));
vi.mock("@/server/auth/management", () => import("../apps/web/src/server/auth/management"));
vi.mock("@/server/events/lifecycle", () => import("../apps/web/src/server/events/lifecycle"));
vi.mock("@/server/events/conflicts", () => import("../apps/web/src/server/events/conflicts"));
vi.mock("@/config/event-copy", () => import("../apps/web/src/config/event-copy"));
vi.mock("@/lib/ui/site-copy-server", () => ({
  getResolvedSiteCopyCached: async () => ({ errors: {} }),
}));
vi.mock(
  "@/lib/server/review-body-html",
  () => import("../apps/web/src/lib/server/review-body-html"),
);
vi.mock("@/lib/server/xlsx-bridge", () => ({}));
vi.mock("@/server/uploads/validation", () => ({}));
vi.mock("@/server/auth/identity", () => import("../apps/web/src/server/auth/identity"));
vi.mock("@/server/search/documents", () => import("../apps/web/src/server/search/documents"));
vi.mock("@/server/cache/pending-tags", () => import("../apps/web/src/server/cache/pending-tags"));
vi.mock("@/server/events/state", () => ({}));
vi.mock(
  "@/server/works/manuscript-access",
  () => import("../apps/web/src/server/works/manuscript-access"),
);
vi.mock("@/server/auth/session", () => import("../apps/web/src/server/auth/session"));
vi.mock("@/server/auth/admin", () => import("../apps/web/src/server/auth/admin"));
vi.mock("@/server/auth/claims", () => import("../apps/web/src/server/auth/claims"));
vi.mock("@/server/works/withdraw", () => import("../apps/web/src/server/works/withdraw"));
let db: Awaited<ReturnType<typeof createP2Database>>;
beforeEach(async () => {
  db = await createP2Database();
});
afterEach(() => db.client.close());
async function staff() {
  const username = "staff";
  return {
    id: await seedUser(db.client, { username, role: "admin" }),
    username,
    role: "admin" as const,
    status: "active" as const,
  };
}
it("limits non-owner book data to editable chapters, including member chapters", async () => {
  const actor = await staff();
  const workId = await seedWork(db.client, {
    structureMode: "multi_chapter",
    visibility: "members_only",
    contentHtml: "private",
  });
  await db.client.execute("UPDATE works SET content_doc_json='private'");
  const id = await seedChapter(db.client, { workId, visibility: "members_only" });
  await seedChapter(db.client, {
    workId,
    slug: "secret",
    visibility: "draft",
    contentHtml: "private",
  });
  const work = (await loadStudioInitialData(actor, workId))?.existingWork;
  expect.soft(JSON.stringify(work)).not.toContain("private");
  expect(work?.chapters.map((ch) => ch.id)).toEqual([id]);
});
it("keeps overview eligibility queries bounded across fresh works and matches interaction gates", async () => {
  const actor = await staff();
  const authorId = await seedAuthor(db.client, { slug: "writer", claimedByUserId: actor.id });
  for (let i = 0; i < 12; i++) {
    const workId = await seedWork(db.client, {
      initialPublishedAt: new Date().toISOString(),
      visibility: "published",
    });
    await seedWorkAuthor(db.client, { authorId, workId, role: "owner" });
    if (!i) await seedComment(db.client, { workId, userId: actor.id });
  }
  const spy = vi.spyOn(db.client, "execute");
  const data = await loadDeskOverviewData(actor);
  expect(data.works.filter((w) => w.canSelfWithdraw)).toHaveLength(11);
  expect(spy.mock.calls.length).toBeLessThanOrEqual(6);
});
it("loads all 100 editable published manuscripts within budget and excludes sealed submissions", async () => {
  const actor = await staff();
  const eventId = await seedEvent(db.client, { slug: "edition" });
  const trackId = await seedTrack(db.client, { eventId });
  const authorId = await seedAuthor(db.client, { slug: "writer" });
  for (let i = 0; i < 100; i++) {
    const workId = await seedWork(db.client, { visibility: "published" });
    await seedWorkAuthor(db.client, { workId, authorId, isRevealed: i === 0 ? 0 : 1 });
    await seedSubmission(db.client, { eventId, trackId, workId });
  }
  const other = await seedEvent(db.client, { slug: "other-event" });
  const otherTrack = await seedTrack(db.client, { eventId: other });
  await seedJudge(db.client, { eventId: other, userId: actor.id });
  const hidden = await seedWork(db.client, { visibility: "submitted_sealed" });
  await seedWorkAuthor(db.client, { authorId, workId: hidden, isRevealed: 0 });
  await seedSubmission(db.client, { eventId, trackId, workId: hidden });
  await seedSubmission(db.client, { eventId: other, trackId: otherTrack, workId: hidden });
  const spy = vi.spyOn(db.client, "execute");
  const data = await loadCuratorEventDetailData(actor, "edition");
  expect(data?.submissions).toHaveLength(100);
  expect(data?.submissions.map((row) => row.workId)).not.toContain(hidden);
  expect(data?.submissions.filter((w) => w.canEdit)).toHaveLength(100);
  expect(spy.mock.calls.length).toBeLessThanOrEqual(25);
});

it("imports reviews by active event, track and work visibility regardless of old credit flags", async () => {
  const { commitEditorialWorkbookImportAction } = await vi.importActual<{
    commitEditorialWorkbookImportAction(input: {
      eventSlug: string;
      rows: readonly Record<string, unknown>[];
    }): Promise<unknown>;
  }>("../apps/web/src/app/(editorial)/desk/curator/actions");
  const actor = await staff();
  await ensureFtsTable(db.db);
  await seedSession(db.client, {
    userId: actor.id,
    tokenHash: hashSessionToken("workbook-session"),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const eventSlug = "import-edition";
  const eventId = await seedEvent(db.client, { slug: eventSlug });
  const trackId = await seedTrack(db.client, { eventId, slug: "fiction" });
  const otherTrack = await seedTrack(db.client, { eventId, slug: "poetry" });
  const otherEvent = await seedEvent(db.client, { slug: "other-edition" });
  const otherEventTrack = await seedTrack(db.client, { eventId: otherEvent, slug: "fiction" });
  const authorId = await seedAuthor(db.client, { slug: "import-writer" });
  const works = [
    ["public-work", "published"],
    ["member-work", "members_only"],
    ["legacy-work", "submitted_sealed"],
    ["draft-work", "draft"],
    ["pending-work", "pending_review"],
    ["withdrawn-work", "published", { advancementStatus: "withdrawn" }],
    ["other-track", "published", { trackId: otherTrack }],
    ["other-event", "published", { eventId: otherEvent, trackId: otherEventTrack }],
  ] as const;
  for (const [slug, visibility, overrides] of works) {
    const workId = await seedWork(db.client, { slug, visibility });
    await seedWorkAuthor(db.client, {
      workId,
      authorId,
      isRevealed: visibility === "submitted_sealed" ? 1 : 0,
    });
    await seedSubmission(db.client, { eventId, trackId, workId, ...overrides });
  }
  const rows = works.map(([workSlug], index) => ({
    status: "create",
    reviewRef: "ref-" + index,
    workSlug,
    trackSlug: "fiction",
    judgeDisplayName: "评委甲",
    newBodyMarkdown: "评议正文",
    passVote: null,
    version: 1,
  }));
  expect(await commitEditorialWorkbookImportAction({ eventSlug, rows })).toEqual({
    ok: true,
    data: { created: 2, updated: 0, skipped: works.length - 2 },
  });
  const reviewed = await db.client.execute(
    "SELECT w.slug,r.id FROM reviews r JOIN event_submissions s ON s.id=r.submission_id JOIN works w ON w.id=s.work_id ORDER BY w.slug",
  );
  expect(reviewed.rows.map((row) => row["slug"])).toEqual(["member-work", "public-work"]);
  const update = {
    ...rows[0],
    status: "update",
    reviewRef: reviewed.rows[1]!["id"],
    newBodyMarkdown: "修改评议",
  };
  const mismatches = [
    { ...update, workSlug: "member-work" },
    { ...update, workSlug: "other-track", trackSlug: "poetry" },
    { ...update, workSlug: null, workTitle: "" },
  ];
  expect(await commitEditorialWorkbookImportAction({ eventSlug, rows: mismatches })).toEqual({
    ok: true,
    data: { created: 0, updated: 0, skipped: mismatches.length },
  });
  expect(await commitEditorialWorkbookImportAction({ eventSlug, rows: [update] })).toEqual({
    ok: true,
    data: { created: 0, updated: 1, skipped: 0 },
  });
  const legacy = await db.client.execute("SELECT visibility FROM works WHERE slug='legacy-work'");
  expect(legacy.rows[0]?.["visibility"]).toBe("submitted_sealed");
  await db.client.execute({
    sql: "UPDATE events SET taken_down_at = ? WHERE id = ?",
    args: [new Date().toISOString(), eventId],
  });
  expect(await commitEditorialWorkbookImportAction({ eventSlug, rows })).toMatchObject({
    ok: false,
    error: { code: "not_found" },
  });
});
