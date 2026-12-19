import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import {
  createP2Database,
  seedEvent,
  seedTrack,
  seedReview,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedAuthor,
  seedSubmission,
} from "./helpers/p2-db";
import type { ReviewEventViewDto } from "@powlshaw/contracts";
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/cache", () => ({ cacheLife: vi.fn(), cacheTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => new Map() }));
vi.mock("@/server/db", () => ({ getDatabase: async () => db }));
vi.mock("@/app/(editorial)/_lib/events-data", () => ({ loadEventPublicAskbox: async () => [] }));
vi.mock("@/lib/ui/site-copy-server", () => ({
  getResolvedSiteCopyCached: async () => ({ errors: {} }),
}));
vi.mock("@/lib/ui/rate-limit-notice", () => ({}));
vi.mock("@/app/(editorial)/reviews/_data", () => ({}));
vi.mock("@/server/reviews/write", () => ({}));
vi.mock("@/server/reviews/queries", () => import("../apps/web/src/server/reviews/queries"));
vi.mock("@/server/events/queries", () => import("../apps/web/src/server/events/queries"));
vi.mock("@/server/auth/session", () => import("../apps/web/src/server/auth/session"));
vi.mock("@/server/auth/management", () => import("../apps/web/src/server/auth/management"));
vi.mock("@/lib/server/xlsx-bridge", () => import("../apps/web/src/lib/server/xlsx-bridge"));
const webRequire = createRequire(new URL("../apps/web/package.json", import.meta.url));
vi.doMock(webRequire.resolve("next/headers"), () => ({ cookies: async () => new Map() }));
vi.doMock(webRequire.resolve("next/cache"), () => ({ cacheLife: vi.fn(), cacheTag: vi.fn() }));
const { exportReaderWorkbookAction } = await vi.importActual<{
  exportReaderWorkbookAction(
    slug: string,
    track: string,
  ): Promise<{ ok: boolean; data: { base64: string } }>;
}>("../apps/web/src/app/(editorial)/reviews/[eventSlug]/actions");
const { loadReviewEventPageBundle } = await vi.importActual<{
  loadReviewEventPageBundle(options: {
    eventSlug: string;
    initialWorkSlug: string;
    actor: null | { id: string; role: string };
    trackSlug?: string;
  }): Promise<{
    view: ReviewEventViewDto;
    pinnedGroup: unknown;
    viewerReviewedWorkSlugs: string[];
  }>;
}>("../apps/web/src/app/(editorial)/reviews/_data");
let db: Awaited<ReturnType<typeof createP2Database>>;
beforeEach(async () => {
  db = await createP2Database();
  const userId = await seedUser(db.client, {});
  for (const slug of ["parent", "child", "other"]) {
    const eventId = await seedEvent(db.client, {
      id: slug,
      slug,
      category: "special_event",
      status: "archived",
    });
    const trackId = await seedTrack(db.client, { eventId, slug: "tea" });
    await seedReview(db.client, {
      id: "review-" + slug,
      eventId,
      trackId,
      bodyMarkdown: "正文" + slug,
      judgeDisplayName: "署名" + slug,
      submissionId: null,
    });
  }
  await db.client.execute("UPDATE events SET parent_event_id='parent' WHERE id='child'");
  await db.client.execute(
    "INSERT INTO review_citations VALUES ('c','review-child','review-child','引用片段','','',0,'2026-01-01')",
  );
  await db.client.execute({
    sql: "INSERT INTO review_postscripts(id,review_id,user_id,display_alias,is_work_author,content_text,created_at) VALUES('p','review-child',?,'附言人',0,'附言正文','2026-01-01')",
    args: [userId],
  });
});
afterEach(() => db.client.close());
it("exports the closed volume with its child appendices and without sibling series", async () => {
  const result = await exportReaderWorkbookAction("parent", "tea");
  expect(result.ok).toBe(true);
  const ExcelJS = webRequire("exceljs");

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(result.data.base64, "base64"));
  const cells = JSON.stringify(workbook.worksheets[0].getSheetValues());
  for (const text of ["正文parent", "正文child", "引用片段", "附言正文"])
    expect(cells).toContain(text);
  expect(cells).not.toContain("正文other");
});
it("keeps late-round reviews and their appendices beyond the old 2500-row cutoff", async () => {
  await db.client.execute(`WITH RECURSIVE earlier(n) AS (
    SELECT 1 UNION ALL SELECT n+1 FROM earlier WHERE n < 2500
  ) INSERT INTO reviews
    (id, event_id, track_id, judge_display_name, body_markdown, body_html, version, updated_at, created_at)
    SELECT 'early-'||n, event_id, track_id, '评委', '先评'||n, '<p>先评</p>', 1, '2020-01-01', '2020-01-01'
      FROM earlier CROSS JOIN reviews WHERE id = 'review-parent'`);
  const result = await exportReaderWorkbookAction("parent", "tea");
  expect(result.ok).toBe(true);
  const workbook = new (webRequire("exceljs").Workbook)();
  await workbook.xlsx.load(Buffer.from(result.data.base64, "base64"));
  const cells = JSON.stringify(workbook.worksheets[0].getSheetValues());
  expect(cells.includes("正文child")).toBe(true);
  expect(cells.includes("引用片段")).toBe(true);
  expect(cells.includes("附言正文")).toBe(true);
});
it("uses the resolved edition once on an unknown deep link", async () => {
  const spy = vi.spyOn(db.client, "execute");
  const page = await loadReviewEventPageBundle({
    eventSlug: "parent",
    initialWorkSlug: "missing",
    actor: null,
  });
  expect(page.view.teaRoomReviews).toHaveLength(2);
  expect(page.pinnedGroup).toBeNull();
  expect(
    spy.mock.calls.filter((call) => JSON.stringify(call).includes("r.body_markdown, r.body_html")),
  ).toHaveLength(1);
});
it("derives the viewer’s reviewed works from visible child-round entries", async () => {
  const actorId = await seedUser(db.client, { username: "volume-reader" });
  const authorId = await seedAuthor(db.client, { slug: "writer" });
  const eventId = "child";
  const trackId = await seedTrack(db.client, { eventId, slug: "main" });
  const workId = await seedWork(db.client, { slug: "child-work", visibility: "published" });
  await seedWorkAuthor(db.client, { workId, authorId });
  const submissionId = await seedSubmission(db.client, { workId, eventId, trackId });
  await seedReview(db.client, { submissionId, eventId, trackId, reviewerUserId: actorId });
  const page = await loadReviewEventPageBundle({
    eventSlug: "parent",
    trackSlug: "main",
    initialWorkSlug: "child-work",
    actor: { id: actorId, role: "member" },
  });
  expect(page.viewerReviewedWorkSlugs).toEqual(["child-work"]);
});
