import { it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createP2Database,
  seedAuthor,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedChapter,
  seedEvent,
  seedJudge,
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
  ): Promise<{ submissions: { canEdit: boolean }[] } | null>;
}>("../apps/web/src/app/(editorial)/desk/curator/_data");
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({}));
vi.mock("next/navigation", () => ({}));
vi.mock("@/server/db", () => ({ getDatabase: async () => db }));
vi.mock("@/app/(editorial)/desk/_data", () => ({}));
vi.mock("@/server/auth/management", () => import("../apps/web/src/server/auth/management"));
vi.mock("@/server/events/lifecycle", () => import("../apps/web/src/server/events/lifecycle"));
vi.mock("@/server/events/conflicts", () => import("../apps/web/src/server/events/conflicts"));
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
it("loads 100 manuscripts with a fixed query budget and checks hidden conflicts", async () => {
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
  expect(data?.submissions.filter((w) => w.canEdit)).toHaveLength(99);
  expect(spy.mock.calls.length).toBeLessThanOrEqual(25);
});
