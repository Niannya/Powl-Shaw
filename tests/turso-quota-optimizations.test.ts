import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { getReviewEventView, getReviewsIndexView } from "../apps/web/src/server/reviews/queries";
import { computeAdjacentNavigation, loadWorkBySlug } from "../apps/web/src/server/works/adjacent";
import {
  createP2Database,
  seedUser,
  seedAuthor,
  seedEvent,
  seedTrack,
  seedReview,
  seedSubmission,
  seedWork,
} from "./helpers/p2-db";
import { loadAllPublicBulletins, loadHomePageData } from "../apps/web/src/server/queries/home";
import { loadWorksFeed } from "../apps/web/src/server/seo/feed";
import { loadAuthorProfile } from "../apps/web/src/server/auth/author-profile";
import { searchPublicGroups } from "../apps/web/src/server/queries/search";

let client: Awaited<ReturnType<typeof createP2Database>>["client"];
beforeEach(async () => {
  client = (await createP2Database()).client;
});
afterEach(() => {
  vi.restoreAllMocks();
  client.close();
});
async function plan(sql: string) {
  return (
    await client.execute({
      sql: "EXPLAIN QUERY PLAN " + sql,
      args: Array(sql.match(/\?/g)?.length ?? 0).fill(null),
    })
  ).rows
    .map((row) => row["detail"])
    .join("\n");
}
function trace() {
  const spy = vi.spyOn(client, "execute");
  return (pattern: RegExp) =>
    spy.mock.calls
      .map(([q]: [string | { sql: string }, ...unknown[]]) => (typeof q === "string" ? q : q.sql))
      .filter((q) => !q.startsWith("EXPLAIN") && pattern.test(q));
}
it("streams home and RSS from the recent publication index and comments from the live date index", async () => {
  const queries = trace();
  await loadHomePageData(client);
  await loadWorksFeed(client, "https://example.com");
  const works = queries(/FROM works w.*\s+WHERE w.visibility = 'published'/);
  expect(works).toHaveLength(2);
  for (const sql of works) {
    const explain = await plan(sql);
    expect(explain).toContain("idx_works_recent_public");
    expect(explain).not.toContain("TEMP B-TREE");
  }
  const comments = await plan(queries(/FROM comments c\s/)[0]!);
  expect(comments).toMatch(
    /SCAN c USING INDEX idx_comments_created_live[\s\S]*SEARCH w USING INDEX/,
  );
});
it("uses indexed reviewer and historical judge branches for projection and invalidation", async () => {
  const id = await seedUser(client);
  await client.execute({
    sql: "UPDATE users SET public_profile_slug='profile' WHERE id=?",
    args: [id],
  });
  await seedAuthor(client, { claimedByUserId: id });
  const queries = trace();
  await loadAuthorProfile(client, "profile");
  const reviews = queries(/FROM reviews\s/);
  expect(reviews).toHaveLength(2);
  for (const sql of reviews) {
    const explain = await plan(sql);
    expect(sql).toContain("UNION ALL");
    expect(explain).toContain("idx_reviews_reviewer_live");
    expect(explain).toContain("idx_event_judges_author");
    expect(explain).toContain("idx_reviews_judge_live");
  }
});
it("materializes one event vote aggregation without correlated review counts", async () => {
  const source = readFileSync("apps/web/src/app/(editorial)/desk/curator/_data.ts", "utf8");
  const sql = source.match(/WITH vote_stats AS [^\x60]+/)?.[0];
  expect(sql).toBeDefined();
  const explain = await plan(sql!);
  expect(explain).toContain("MATERIALIZE vote_stats");
  expect(explain).toContain("idx_reviews_event_live");
  expect(explain).not.toContain("CORRELATED");
});
it("drives all four JSON lookups from the array into an indexed work probe", async () => {
  const sources = [
    "app/(editorial)/desk/_data.ts",
    "app/api/desk/claims/route.ts",
    "server/salon/collections.ts",
  ]
    .map((f) => readFileSync("apps/web/src/" + f, "utf8"))
    .join("\n");
  const joins =
    sources.match(/FROM json_each\([^)]+\) j CROSS JOIN works w ON w\.(?:slug|id)=j.value/g) ?? [];
  expect(joins).toHaveLength(4);
  for (const join of joins)
    expect(
      await plan(
        "SELECT w.title " +
          join.replace("c.target_work_ids_json", "?") +
          " WHERE w.visibility IN ('published','members_only') ORDER BY j.key",
      ),
    ).toMatch(/SCAN j VIRTUAL TABLE[\s\S]*SEARCH w USING INDEX/);
});
it("scans literal tokens once per request and skips unrelated groups for mentions", async () => {
  const queries = trace();
  await searchPublicGroups(client, null, "!");
  expect(queries(/FROM search_documents_fts/)).toHaveLength(1);
  const n = queries(/FROM search_documents /).length;
  await searchPublicGroups(client, null, "!", 5, "works");
  expect(queries(/FROM search_documents /)).toHaveLength(n + 1);
});
it("orders published bulletins with stable safe anchors, recognizes older version headings and omits private fields", async () => {
  const actor = await seedUser(client);
  for (const [id, pinned, date, detail] of [
    ["bulletin-site-changelog", 1, "2026-01-01", null],
    ["private-a", 0, "2026-02-01", null],
    ["private-b", 0, "2026-02-01", '<h3 class="v"> V2.0</h3>'],
    ["future", 1, "2027-01-01", null],
  ] as const) {
    await client.execute({
      sql: "INSERT INTO bulletins (id,body_md,body_html,detail_html,author_user_id,is_pinned,published_at,created_at) VALUES (?,'','text',?,?,?,?,?)",
      args: [id, detail, actor, pinned, date, date],
    });
  }
  const rows = await loadAllPublicBulletins(client, "2026-02-01");
  expect(rows.map((r) => r.anchorId)).toEqual([
    "site-changelog",
    ...["private-b", "private-a"].map(
      (id) => "b-" + createHash("sha256").update(id).digest("hex").slice(0, 10),
    ),
  ]);
  expect(rows.map((r) => r.isChangelog)).toEqual([true, true, false]);
  expect(rows[0]).toEqual({
    anchorId: "site-changelog",
    isPinned: true,
    isChangelog: true,
    bodyHtml: "text",
    detailHtml: null,
    publishedAt: "2026-01-01",
  });
  expect(JSON.stringify(rows)).not.toMatch(/private-|author_user_id/);
  expect(JSON.stringify(rows)).not.toContain(actor);
});
it("wraps standalone neighbors with bounded indexed slug probes", async () => {
  for (const slug of ["aa", "bb", "cc"]) await seedWork(client, { slug, visibility: "published" });
  const queries = trace();
  const nav = await computeAdjacentNavigation(client, {
    work: (await loadWorkBySlug(client, "aa"))!,
    viewerMember: null,
  });
  expect(nav.prevWork?.slug).toBe("cc");
  expect(nav.nextWork?.slug).toBe("bb");
  const probes = queries(/ORDER BY slug (DESC|ASC)/);
  expect(probes).toHaveLength(3);
  for (const probe of probes) {
    const explain = await plan(probe);
    expect(explain).toContain("SEARCH works USING INDEX works_slug_unique");
    expect(explain).not.toContain("TEMP B-TREE");
  }
});
it("materializes overview works once and fetches only page and target bodies with global numbering", async () => {
  const eventId = await seedEvent(client, { slug: "event", status: "review" });
  const trackId = await seedTrack(client, { eventId, slug: "track" });
  for (const slug of ["aa", "bb", "cc"]) {
    const workId = await seedWork(client, { id: slug, slug, visibility: "published" });
    const submissionId = await seedSubmission(client, { eventId, trackId, workId });
    await seedReview(client, { eventId, trackId, submissionId, bodyMarkdown: slug });
  }
  const queries = trace();
  await getReviewsIndexView(client);
  expect(await plan(queries(/WITH visible_works/)[0]!)).toContain("MATERIALIZE visible_works");
  const view = await getReviewEventView(client, {
    eventSlug: "event",
    trackSlug: "track",
    page: { offset: 1, limit: 1, target: "cc" },
  });
  expect(view?.totalWorksInTrack).toBe(3);
  expect(
    view?.workGroups.map((g) => [
      g.work.kind === "work" ? g.work.indexLabel : null,
      g.reviews.length,
    ]),
  ).toEqual([
    ["2", 1],
    ["3", 1],
  ]);
  expect(queries(/r.body_markdown/)[0]).toContain("r.submission_id IN");
});
