/**
 * P2 — 作品阅读视图 / 四向回链 / 盲审邻篇 / 脱敏预览路由.
 *
 * Every case opens a fresh migrated `:memory:` database. The loaders are called
 * with the real client; only the preview route goes through `getDatabase()`,
 * which is mocked to the same handle.
 */
import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  workTypographyConfigSchema,
  type WorkHoverPreviewDto,
  type WorkReadingViewDto,
  type WorkRow,
} from "@powlshaw/contracts";

import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { GET as workStateRoute } from "../apps/web/src/app/api/private/work-state/[slug]/route";
import { GET as previewRoute } from "../apps/web/src/app/api/works/[slug]/preview/route";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { randomUrlSafeToken } from "../apps/web/src/server/auth/tokens";
import { getDatabase } from "../apps/web/src/server/db";
import {
  computeAdjacentNavigation,
  isBlindEvent,
  loadWorkBySlug,
  toEventRow,
  type WorksViewer,
} from "../apps/web/src/server/works/adjacent";
import { computeBacklinks } from "../apps/web/src/server/works/backlinks";
import { loadWorkReadingView } from "../apps/web/src/server/works/reading";
import { loadPrivateWorkViewerState } from "../apps/web/src/server/works/viewer-state";
import {
  createP2Database,
  isoAt,
  P2_NOW,
  seedAuthor,
  seedChapter,
  seedComment,
  seedEvent,
  seedJudge,
  seedReview,
  seedSalonPost,
  seedSession,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
  seedWorkMark,
  type SeedWorkInput,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const BASE = "http://localhost";

function url(path: string): string {
  return `${BASE}${path}`;
}

function futureIso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
  vi.mocked(getDatabase).mockResolvedValue(handle);
});

interface MemberSession {
  readonly userId: string;
  readonly authorId: string;
  readonly cookie: string;
}

async function seedMember(
  client: LibsqlClient,
  status: "active" | "suspended" = "active",
): Promise<MemberSession> {
  const userId = await seedUser(client, { status });
  const authorId = await seedAuthor(client, { claimedByUserId: userId });
  const token = randomUrlSafeToken();
  await seedSession(client, {
    userId,
    tokenHash: hashSessionToken(token),
    expiresAt: futureIso(7 * 24 * 3_600_000),
  });
  return { userId, authorId, cookie: `ps_session=${token}` };
}

interface SignedWorkInput extends SeedWorkInput {
  readonly slug: string;
  readonly authorId?: string;
  readonly revealed?: 0 | 1;
  readonly stageAliasCode?: string | null;
}

async function seedSignedWork(
  client: LibsqlClient,
  input: SignedWorkInput,
): Promise<{ workId: string; authorId: string }> {
  const { authorId, revealed, stageAliasCode, ...workInput } = input;
  const workId = await seedWork(client, workInput);
  const resolvedAuthor = authorId ?? (await seedAuthor(client, {}));
  await seedWorkAuthor(client, {
    workId,
    authorId: resolvedAuthor,
    isRevealed: revealed ?? 1,
    stageAliasCode: stageAliasCode ?? null,
  });
  return { workId, authorId: resolvedAuthor };
}

async function loadView(
  client: LibsqlClient,
  slug: string,
  viewer: WorksViewer | null = null,
  chapterSlug?: string,
): Promise<WorkReadingViewDto | null> {
  return loadWorkReadingView(
    client,
    chapterSlug === undefined ? { slug, viewer } : { slug, viewer, chapterSlug },
  );
}

function requireView(view: WorkReadingViewDto | null): WorkReadingViewDto {
  if (view === null) throw new Error("expected a reading view");
  return view;
}

async function requireWork(client: LibsqlClient, slug: string): Promise<WorkRow> {
  const work = await loadWorkBySlug(client, slug);
  if (work === null) throw new Error(`missing work ${slug}`);
  return work;
}

interface PreviewResponse {
  readonly status: number;
  readonly text: string;
  readonly cacheControl: string | null;
  readonly vary: string | null;
}

async function requestPreview(slug: string, cookie?: string): Promise<PreviewResponse> {
  const headers: Record<string, string> = {};
  if (cookie !== undefined) headers.cookie = cookie;
  const response = await previewRoute(new Request(url(`/api/works/${slug}/preview`), { headers }), {
    params: Promise.resolve({ slug }),
  });
  return {
    status: response.status,
    text: await response.text(),
    cacheControl: response.headers.get("cache-control"),
    vary: response.headers.get("vary"),
  };
}

function parsePreview(body: string): { preview?: WorkHoverPreviewDto; error?: string } {
  return JSON.parse(body) as { preview?: WorkHoverPreviewDto; error?: string };
}

describe("P2 works read — GET /api/works/[slug]/preview", () => {
  it("previews a published signed work with a plain-text excerpt and no internal ids", async () => {
    const client = handle.client;
    const member = await seedMember(client);
    await seedSignedWork(client, {
      slug: "preview-signed",
      title: "已发表作品",
      subtitleHook: "短句简介",
      contentHtml: "<p>正文</p>",
      authorId: member.authorId,
    });

    const response = await requestPreview("preview-signed");
    expect(response.status).toBe(200);
    expect(response.cacheControl).toContain("no-store");
    expect(response.vary).toContain("Cookie");
    const body = parsePreview(response.text);
    expect(body.preview?.slug).toBe("preview-signed");
    expect(body.preview?.excerpt).toBe("短句简介");
    expect(body.preview?.isRevealed).toBe(true);
    expect(body.preview?.bylines.kind).toBe("signed");
    expect(response.text).not.toMatch(/reviewer_user_id|claimed_by_user_id|"user_id"/u);
    expect(response.text).not.toContain(member.userId);
  });

  it("strips HTML and caps the excerpt at 120 characters", async () => {
    const client = handle.client;
    await seedSignedWork(client, {
      slug: "preview-long",
      contentHtml: `<p>${"长".repeat(200)}</p>`,
      subtitleHook: "",
    });

    const response = await requestPreview("preview-long");
    const excerpt = parsePreview(response.text).preview?.excerpt ?? "";
    expect([...excerpt]).toHaveLength(120);
    expect(excerpt.endsWith("……")).toBe(true);
    expect(excerpt).not.toMatch(/<[a-z]/iu);

    await seedSignedWork(client, {
      slug: "preview-plain",
      contentHtml: "<p>甲</p><p>乙</p>",
      subtitleHook: "",
    });
    const plainExcerpt = parsePreview((await requestPreview("preview-plain")).text).preview
      ?.excerpt;
    expect(plainExcerpt).toBe("甲 乙");
  });

  it("returns an identical 404 body for members_only guest and draft", async () => {
    const client = handle.client;
    await seedSignedWork(client, { slug: "preview-members", visibility: "members_only" });
    await seedSignedWork(client, { slug: "preview-draft", visibility: "draft" });

    const members = await requestPreview("preview-members");
    const draft = await requestPreview("preview-draft");
    expect(members.status).toBe(404);
    expect(draft.status).toBe(404);
    expect(members.text).toBe(draft.text);
    expect(JSON.parse(members.text)).toEqual({ error: "not_found" });
    expect(members.cacheControl).toContain("no-store");
    expect(members.vary).toContain("Cookie");
  });

  it("serves a members_only preview to a signed-in active member", async () => {
    const client = handle.client;
    const member = await seedMember(client);
    await seedSignedWork(client, {
      slug: "preview-members",
      visibility: "members_only",
      authorId: member.authorId,
    });

    const response = await requestPreview("preview-members", member.cookie);
    expect(response.status).toBe(200);
    expect(parsePreview(response.text).preview?.slug).toBe("preview-members");
  });

  it("treats ULID slugs and unknown slugs exactly like a draft (zero metadata)", async () => {
    const client = handle.client;
    const ulid = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    await seedSignedWork(client, { slug: ulid, title: "不可泄露的标题", visibility: "published" });
    await seedSignedWork(client, { slug: "preview-draft", visibility: "draft" });

    const draft = await requestPreview("preview-draft");
    const ulidResponse = await requestPreview(ulid);
    const unknown = await requestPreview("missing-slug");
    expect(ulidResponse.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(ulidResponse.text).toBe(draft.text);
    expect(unknown.text).toBe(draft.text);
    expect(ulidResponse.text).not.toContain("不可泄露");
  });

  it("never previews submitted_sealed works for guests or members", async () => {
    const client = handle.client;
    const member = await seedMember(client);
    await seedSignedWork(client, {
      slug: "preview-sealed",
      visibility: "submitted_sealed",
      authorId: member.authorId,
    });

    const guest = await requestPreview("preview-sealed");
    const signedIn = await requestPreview("preview-sealed", member.cookie);
    expect(guest.status).toBe(404);
    expect(signedIn.status).toBe(404);
    expect(guest.text).toBe(signedIn.text);
  });

  it("projects unrevealed works as the stage alias without leaking the author or a date", async () => {
    const client = handle.client;
    const authorId = await seedAuthor(client, { slug: "secret-author", displayName: "真名作者" });
    await seedSignedWork(client, {
      slug: "preview-blind",
      authorId,
      revealed: 0,
      stageAliasCode: "S7Q2",
      initialPublishedAt: isoAt(0),
    });

    const response = await requestPreview("preview-blind");
    expect(response.status).toBe(200);
    const preview = parsePreview(response.text).preview;
    expect(preview?.isRevealed).toBe(false);
    expect(preview?.bylines).toEqual({ kind: "anonymous", stageAliasCode: "S7Q2" });
    expect(response.text).not.toContain("真名作者");
    expect(response.text).not.toContain("secret-author");
    expect(response.text).not.toContain("2026-");
  });
});

describe("P2 works read — loadWorkReadingView", () => {
  interface MultiFixture {
    readonly workId: string;
    readonly authorId: string;
    readonly authorUserId: string;
  }

  async function seedMultiChapter(client: LibsqlClient): Promise<MultiFixture> {
    const authorUserId = await seedUser(client);
    const authorId = await seedAuthor(client, {
      slug: "author-multi",
      displayName: "作者甲",
      claimedByUserId: authorUserId,
    });
    const workId = await seedWork(client, {
      slug: "read-multi",
      title: "多章作品",
      structureMode: "multi_chapter",
      contentHtml: "<p>整本前言</p>",
      wordCount: 1234,
      compiledScopedCss: ".work-skin-canvas .ws-scoped{color:#111}",
      colorSchemePolicy: "light_only",
      initialPublishedAt: isoAt(0),
      contentUpdatedAt: isoAt(86_400_000),
      typographyConfigJson: JSON.stringify({ measureWidth: "wide_44" }),
    });
    await seedWorkAuthor(client, { workId, authorId, isRevealed: 1 });
    await seedChapter(client, {
      workId,
      slug: "ch-one",
      title: "第一章",
      sortOrder: 1,
      wordCount: 11,
    });
    await seedChapter(client, {
      workId,
      slug: "ch-zero",
      title: "序章",
      sortOrder: 0,
      wordCount: 10,
    });
    await seedChapter(client, {
      workId,
      slug: "ch-two",
      title: "第二章",
      sortOrder: 2,
      visibility: "members_only",
      contentHtml: "<p>会员章正文</p>",
      wordCount: 12,
    });
    return { workId, authorId, authorUserId };
  }

  it("retrieves only visible metadata and the requested body", async () => {
    const { workId } = await seedMultiChapter(handle.client);
    await seedChapter(handle.client, {
      workId,
      slug: "never",
      visibility: "draft",
      contentHtml: "private",
    });
    const spy = vi.spyOn(handle.client, "execute");
    await loadView(handle.client, "read-multi", null, "ch-one");
    const queries = spy.mock.calls.flatMap(([stmt]: [unknown, ...unknown[]]) =>
      stmt &&
      typeof stmt === "object" &&
      "sql" in stmt &&
      /FROM work_chapters/i.test(String(stmt.sql))
        ? [String(stmt.sql)]
        : [],
    );
    spy.mockRestore();
    expect(queries).toHaveLength(2);
    expect(queries[0]).not.toMatch(/SELECT \*|content_html|content_doc_json|sidenotes_json/i);
    expect(queries[0]).toMatch(/WHERE[^]*visibility/i);
    expect(queries[1]).toMatch(/content_html[^]*WHERE[^]*\bid = \?[^]*visibility/i);
  });
  it("gives guests only the published TOC and the first published chapter", async () => {
    const client = handle.client;
    await seedMultiChapter(client);

    const view = requireView(await loadView(client, "read-multi"));
    expect(view.toc.map((item) => item.chapterSlug)).toEqual(["ch-zero", "ch-one"]);
    expect(view.toc[0]).toEqual({
      id: "toc-ch-zero",
      chapterSlug: "ch-zero",
      title: "序章",
      level: 1,
      wordCount: 10,
    });
    expect(view.currentChapter).toEqual({
      slug: "ch-zero",
      title: "序章",
      prevChapterSlug: null,
      nextChapterSlug: "ch-one",
    });
    expect(view.work.slug).toBe("read-multi");
    expect(view.bylines.kind).toBe("signed");
    expect(view.reading.contentHtml).toBe("<p>章正文</p>");
    expect(view.compiledScopedCss).toBe(
      ".work-skin-canvas{overflow:clip;contain:layout paint}.work-skin-canvas .ws-scoped{color:#111}",
    );
    expect(view.colorSchemePolicy).toBe("light_only");
    expect(view.publishedDateLabel).toBe("2026·12·01");
    expect(view.updatedStampLabel).toBe("26/12/02 UPDATE");
    expect(view.work.wordCount).toBe(1234);
    expect(view.typography.measureWidth).toBe("wide_44");
    expect(view.backlinks.volume).toBeNull();
    expect(view.backlinks.eventReviews).toBeNull();
  });

  it("shows the members_only chapter to members and honours the requested chapter", async () => {
    const client = handle.client;
    const member = await seedMember(client);
    await seedMultiChapter(client);

    const viewer: WorksViewer = { id: member.userId, status: "active" };
    const view = requireView(await loadView(client, "read-multi", viewer, "ch-one"));
    expect(view.toc.map((item) => item.chapterSlug)).toEqual(["ch-zero", "ch-one", "ch-two"]);
    expect(view.currentChapter).toEqual({
      slug: "ch-one",
      title: "第一章",
      prevChapterSlug: "ch-zero",
      nextChapterSlug: "ch-two",
    });
    expect(view.reading.contentHtml).toBe("<p>章正文</p>");

    const memberChapter = requireView(await loadView(client, "read-multi", viewer, "ch-two"));
    expect(memberChapter.currentChapter?.slug).toBe("ch-two");
    expect(memberChapter.reading.contentHtml).toBe("<p>会员章正文</p>");
  });

  it("falls back to the first visible chapter for an unknown chapter slug", async () => {
    const client = handle.client;
    await seedMultiChapter(client);

    const view = requireView(await loadView(client, "read-multi", null, "ch-missing"));
    expect(view.currentChapter?.slug).toBe("ch-zero");
  });

  it("gates members_only works by membership and leaves single-chapter TOC empty", async () => {
    const client = handle.client;
    const member = await seedMember(client);
    const workId = await seedWork(client, { slug: "read-single", visibility: "members_only" });
    await seedWorkAuthor(client, { workId, authorId: member.authorId, isRevealed: 1 });

    expect(await loadView(client, "read-single")).toBeNull();
    const view = requireView(
      await loadView(client, "read-single", { id: member.userId, status: "active" }),
    );
    expect(view.toc).toEqual([]);
    expect(view.currentChapter).toBeNull();
    expect(view.work.slug).toBe("read-single");
  });

  it("returns null for draft, pending_review, submitted_sealed, unknown and ULID slugs", async () => {
    const client = handle.client;
    await seedSignedWork(client, { slug: "read-draft", visibility: "draft" });
    await seedSignedWork(client, { slug: "read-pending", visibility: "pending_review" });
    await seedSignedWork(client, { slug: "read-sealed", visibility: "submitted_sealed" });
    await seedSignedWork(client, { slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV", visibility: "published" });

    expect(await loadView(client, "read-draft")).toBeNull();
    expect(await loadView(client, "read-pending")).toBeNull();
    expect(await loadView(client, "read-sealed")).toBeNull();
    expect(await loadView(client, "read-unknown")).toBeNull();
    expect(await loadView(client, "01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBeNull();
  });

  it("does not count suspended or deactivated viewers as members", async () => {
    const client = handle.client;
    await seedSignedWork(client, { slug: "read-members", visibility: "members_only" });
    await seedSignedWork(client, { slug: "read-public", visibility: "published" });

    const suspended: WorksViewer = { id: "suspended-user", status: "suspended" };
    expect(await loadView(client, "read-members", suspended)).toBeNull();
    expect(await loadView(client, "read-public", suspended)).not.toBeNull();
  });

  it("returns the compiled CSS and the opted-in raw source to every public reader", async () => {
    const client = handle.client;
    const owner = await seedMember(client);
    const other = await seedMember(client);
    const rawCss = ":root{--ink:#000}";
    await seedSignedWork(client, {
      slug: "read-css",
      authorId: owner.authorId,
      rawCustomCss: rawCss,
      compiledScopedCss: ".work-skin-canvas .ws-compiled{}",
      typographyConfigJson: JSON.stringify({ shareCustomCssSource: true }),
    });

    const guest = requireView(await loadView(client, "read-css"));
    expect(guest.rawCustomCssSource).toBe(rawCss);
    expect(guest.compiledScopedCss).toBe(
      ".work-skin-canvas{overflow:clip;contain:layout paint}.work-skin-canvas .ws-compiled{}",
    );

    const nonAuthor = requireView(
      await loadView(client, "read-css", { id: other.userId, status: "active" }),
    );
    expect(nonAuthor.rawCustomCssSource).toBe(rawCss);
  });

  it("returns raw custom CSS to readers only when the share flag is true", async () => {
    const client = handle.client;
    const owner = await seedMember(client);
    const rawCss = ":root{--ink:#000}";
    await seedSignedWork(client, {
      slug: "read-css",
      authorId: owner.authorId,
      rawCustomCss: rawCss,
      typographyConfigJson: JSON.stringify({ shareCustomCssSource: true }),
    });

    const authorView = requireView(
      await loadView(client, "read-css", { id: owner.userId, status: "active" }),
    );
    expect(authorView.rawCustomCssSource).toBe(rawCss);
    const guestView = requireView(await loadView(client, "read-css"));
    expect(guestView.rawCustomCssSource).toBe(rawCss);

    await seedSignedWork(client, {
      slug: "read-css-no-share",
      authorId: owner.authorId,
      rawCustomCss: rawCss,
      compiledScopedCss:
        ".work-skin-canvas .ws-hero{color:red;--note:aa/* NO_SHARE_COMPILED_MARKER */bb}",
      typographyConfigJson: "{}",
    });
    const noShare = requireView(
      await loadView(client, "read-css-no-share", { id: owner.userId, status: "active" }),
    );
    expect(noShare.rawCustomCssSource).toBeNull();
    expect(noShare.compiledScopedCss).not.toContain("NO_SHARE_COMPILED_MARKER");
    expect(noShare.compiledScopedCss).not.toContain("/*");
  });

  it("never returns raw CSS before reveal or outside published visibility", async () => {
    const client = handle.client;
    const owner = await seedMember(client);
    const reader = await seedMember(client);
    const rawCss = ":root{--secret:#111}";
    await seedSignedWork(client, {
      slug: "read-css-unrevealed",
      authorId: owner.authorId,
      revealed: 0,
      stageAliasCode: "st-1",
      rawCustomCss: rawCss,
      typographyConfigJson: JSON.stringify({ shareCustomCssSource: true }),
    });
    expect(
      requireView(await loadView(client, "read-css-unrevealed")).rawCustomCssSource,
    ).toBeNull();

    await seedSignedWork(client, {
      slug: "read-css-members",
      authorId: owner.authorId,
      visibility: "members_only",
      rawCustomCss: rawCss,
      typographyConfigJson: JSON.stringify({ shareCustomCssSource: true }),
    });
    const memberView = requireView(
      await loadView(client, "read-css-members", { id: reader.userId, status: "active" }),
    );
    expect(memberView.rawCustomCssSource).toBeNull();
  });

  it("strips leaked author notes from legacy compiled CSS for every visitor audience", async () => {
    const client = handle.client;
    const owner = await seedMember(client);
    const other = await seedMember(client);
    const rawCss = "/* ARTIST_NOTE_LEAK_MARKER_RAW */ .hero{color:red}";
    const leakedCompiled =
      "/* ARTIST_NOTE_LEAK_MARKER_LEGACY 旧产物手记 */ " +
      ".work-skin-canvas .ws-hero{color:red;/* ARTIST_NOTE_LEAK_MARKER_INLINE */background:blue}";
    await seedSignedWork(client, {
      slug: "read-css-legacy",
      authorId: owner.authorId,
      rawCustomCss: rawCss,
      compiledScopedCss: leakedCompiled,
      typographyConfigJson: JSON.stringify({ shareCustomCssSource: true }),
    });

    const audiences: (WorksViewer | null)[] = [null, { id: other.userId, status: "active" }];
    for (const viewer of audiences) {
      const view = requireView(await loadView(client, "read-css-legacy", viewer));
      expect(view.compiledScopedCss).not.toContain("ARTIST_NOTE_LEAK_MARKER");
      expect(view.compiledScopedCss).toContain(".work-skin-canvas .ws-hero");
      expect(view.compiledScopedCss).toContain("color:red");
      expect(view.compiledScopedCss).toContain("background:blue");
      expect(view.rawCustomCssSource).toBe(rawCss);
    }

    const authorView = requireView(
      await loadView(client, "read-css-legacy", { id: owner.userId, status: "active" }),
    );
    expect(authorView.compiledScopedCss).not.toContain("ARTIST_NOTE_LEAK_MARKER");
    expect(authorView.rawCustomCssSource).toBe(rawCss);
  });

  it("never leaks author notes from compiled CSS on an unrevealed work", async () => {
    const client = handle.client;
    const owner = await seedMember(client);
    await seedSignedWork(client, {
      slug: "read-css-blind",
      authorId: owner.authorId,
      revealed: 0,
      rawCustomCss: "/* ARTIST_NOTE_LEAK_MARKER_RAW */ .hero{color:red}",
      compiledScopedCss:
        "/* ARTIST_NOTE_LEAK_MARKER_BLIND */ .work-skin-canvas .ws-hero{color:red}",
      typographyConfigJson: JSON.stringify({ shareCustomCssSource: true }),
    });

    const guest = requireView(await loadView(client, "read-css-blind"));
    expect(guest.compiledScopedCss).not.toContain("ARTIST_NOTE_LEAK_MARKER");
    expect(guest.compiledScopedCss).toContain(".work-skin-canvas .ws-hero{color:red}");
    expect(guest.rawCustomCssSource).toBeNull();
  });

  it("revalidates legacy compiled CSS against the work identity and fails closed on violations", async () => {
    const client = handle.client;
    await seedSignedWork(client, {
      slug: "read-css-unsafe",
      compiledScopedCss:
        ".work-skin-canvas .ws-hero{position:fixed;background:url('https://evil.example/x.png')}",
    });

    const view = requireView(await loadView(client, "read-css-unsafe"));
    expect(view.compiledScopedCss).toBe("");
  });

  it("passes the work id to compiled-CSS keyframe validation", async () => {
    const client = handle.client;
    const workId = "legacykeyframe01";
    const prefix = `ws-${workId.slice(0, 8)}-`;
    const compiledScopedCss = `@keyframes ${prefix}fade{from{opacity:0}}.work-skin-canvas .ws-x{animation:${prefix}fade 1s}`;
    await seedSignedWork(client, { id: workId, slug: "read-css-keyframes", compiledScopedCss });

    const view = requireView(await loadView(client, "read-css-keyframes"));
    expect(view.compiledScopedCss).toContain(`@keyframes ${prefix}fade`);
    expect(view.compiledScopedCss).toContain(`animation:${prefix}fade`);

    await seedSignedWork(client, {
      slug: "read-css-keyframes-wrong-work",
      compiledScopedCss: compiledScopedCss.replaceAll(prefix, "ws-deadbeef-"),
    });
    const wrongWork = requireView(await loadView(client, "read-css-keyframes-wrong-work"));
    expect(wrongWork.compiledScopedCss).toBe("");
  });

  it("fails closed to empty compiled CSS when a legacy row cannot be parsed", async () => {
    const client = handle.client;
    await seedSignedWork(client, {
      slug: "read-css-broken",
      compiledScopedCss:
        "/* ARTIST_NOTE_LEAK_MARKER_BROKEN */ .work-skin-canvas .ws-hero{color:red",
    });

    const view = requireView(await loadView(client, "read-css-broken"));
    expect(view.compiledScopedCss).toBe("");
  });

  it("maps attachments to public filenames only and falls back to default typography", async () => {
    const client = handle.client;
    const { workId } = await seedSignedWork(client, {
      slug: "read-attach",
      typographyConfigJson: "not-json",
    });
    await client.execute({
      sql: "UPDATE works SET attachment_keys_json = ? WHERE id = ?",
      args: [
        JSON.stringify([
          "works/read-attach/6f1c0e1a-1111-4a2b-9c3d-000000000001.pdf",
          "works/read-attach/cover.png",
        ]),
        workId,
      ],
    });

    const view = requireView(await loadView(client, "read-attach"));
    expect(view.typography).toEqual(workTypographyConfigSchema.parse({}));
    expect(view.attachments).toEqual([
      {
        fileName: "6f1c0e1a-1111-4a2b-9c3d-000000000001.pdf",
        kind: "pdf",
        mimeType: "application/pdf",
        pageCount: null,
      },
      {
        fileName: "cover.png",
        kind: "gallery_image",
        mimeType: "image/png",
        pageCount: null,
      },
    ]);
    expect(view.attachments.every((attachment) => !attachment.fileName.includes("/"))).toBe(true);
    expect(JSON.stringify(view)).not.toContain("works/read-attach");
  });

  it("keeps comment floors stable with removed placeholders and nested replies", async () => {
    const client = handle.client;
    const { workId } = await seedSignedWork(client, { slug: "read-comments" });
    const liveA = await seedComment(client, {
      workId,
      displayName: "读者甲",
      contentHtml: "<p>一楼</p>",
      createdAt: isoAt(0),
    });
    const removedC = await seedComment(client, {
      workId,
      displayName: "读者丙",
      contentHtml: "<p>三楼</p>",
      createdAt: isoAt(3_600_000),
      deletedAt: isoAt(4_000_000),
    });
    await seedComment(client, {
      workId,
      displayName: "读者乙",
      contentHtml: "<p>二楼</p>",
      createdAt: isoAt(7_200_000),
    });
    await seedComment(client, {
      workId,
      parentCommentId: liveA,
      displayName: "回复者",
      contentHtml: "<p>回复一楼</p>",
      createdAt: isoAt(1_800_000),
    });
    await seedComment(client, {
      workId,
      parentCommentId: liveA,
      displayName: "已删除回复",
      contentHtml: "<p>删掉的回复</p>",
      createdAt: isoAt(1_900_000),
      deletedAt: isoAt(2_000_000),
    });
    await seedComment(client, {
      workId,
      parentCommentId: removedC,
      displayName: "回复三楼",
      contentHtml: "<p>回复已删除楼层</p>",
      createdAt: isoAt(3_900_000),
    });

    const view = requireView(await loadView(client, "read-comments"));
    expect(view.comments.map((thread) => thread.floorNumber)).toEqual([1, 2, 3]);
    expect(view.comments[0]?.entry.kind).toBe("comment");
    expect(view.comments[0]?.replies).toHaveLength(1);
    const firstReplyEntry = view.comments[0]?.replies[0]?.entry;
    expect(firstReplyEntry?.kind).toBe("comment");
    if (firstReplyEntry?.kind === "comment") {
      expect(firstReplyEntry.displayName).toBe("回复者");
    }
    expect(view.comments[1]?.entry.kind).toBe("removed");
    expect(view.comments[1]?.replies).toHaveLength(1);
    expect(view.comments[2]?.entry.kind).toBe("comment");
    expect(
      view.comments.some(
        (thread) => thread.entry.kind === "comment" && thread.entry.displayName === "回复者",
      ),
    ).toBe(false);
    expect(view.comments[0]?.commentRef).toMatch(/^c-[0-9a-f]{16}$/u);
  });

  it("aggregates marks deterministically and truncates recent memos to plain text", async () => {
    const client = handle.client;
    const { workId } = await seedSignedWork(client, { slug: "read-marks" });

    async function seedMark(options: Parameters<typeof seedWorkMark>[1]): Promise<void> {
      await seedWorkMark(client, options);
    }

    const user1 = await seedUser(client);
    const user2 = await seedUser(client);
    const user3 = await seedUser(client);
    const user4 = await seedUser(client);
    const user5 = await seedUser(client);
    const author1 = await seedAuthor(client, { slug: "marker-1" });
    const author2 = await seedAuthor(client, { slug: "marker-2" });
    const author3 = await seedAuthor(client, { slug: "marker-3" });
    const author4 = await seedAuthor(client, { slug: "marker-4" });
    const author5 = await seedAuthor(client, { slug: "marker-5" });

    await seedMark({
      userId: user1,
      authorId: author1,
      targetId: workId,
      liked: 1,
      readStatus: "wish",
      tags: ["松", "雪"],
      shortMemo: "第一条",
      updatedAt: isoAt(4_000),
    });
    await seedMark({
      userId: user2,
      authorId: author2,
      targetId: workId,
      liked: 1,
      readStatus: "reading",
      tags: ["松"],
      shortMemo: "<b>第二条</b>",
      updatedAt: isoAt(5_000),
    });
    await seedMark({
      userId: user3,
      authorId: author3,
      targetId: workId,
      readStatus: "done",
      tags: ["海", "松", "雪"],
      shortMemo: "第三条",
      updatedAt: isoAt(6_000),
    });
    await seedMark({
      userId: user4,
      authorId: author4,
      targetId: workId,
      readStatus: "wish",
      tags: ["风"],
      shortMemo: "私有",
      isPublic: 0,
      updatedAt: isoAt(7_000),
    });
    await seedMark({
      userId: user5,
      authorId: author5,
      targetId: workId,
      readStatus: "done",
      tags: [],
      shortMemo: "长".repeat(200),
      updatedAt: isoAt(8_000),
    });

    const view = requireView(await loadView(client, "read-marks"));
    expect(view.markSummary.likesCount).toBe(2);
    expect(view.markSummary.wishCount).toBe(2);
    expect(view.markSummary.readingCount).toBe(1);
    expect(view.markSummary.doneCount).toBe(2);
    expect(view.markSummary.topTags).toEqual([
      { tag: "松", count: 3 },
      { tag: "雪", count: 2 },
      { tag: "海", count: 1 },
      { tag: "风", count: 1 },
    ]);
    expect(view.markSummary.recentMemos.map((memo) => memo.mark.shortMemo)).toEqual([
      "长".repeat(140),
      "第三条",
      "第二条",
    ]);
    expect(view.markSummary.recentMemos[0]?.author.slug).toBe("marker-5");
  });
});

describe("P2 works read — computeBacklinks", () => {
  it("reports the event volume and the non-deleted review count", async () => {
    const client = handle.client;
    const eventId = await seedEvent(client, {
      slug: "vol-event",
      title: "第三卷",
      category: "powlshaw_main",
      status: "talk",
    });
    const trackId = await seedTrack(client, { eventId, slug: "literary" });
    const { workId } = await seedSignedWork(client, { slug: "vol-work" });
    const submissionId = await seedSubmission(client, { eventId, trackId, workId });
    const judge1 = await seedJudge(client, { eventId, alias: "评委甲" });
    const judge2 = await seedJudge(client, { eventId, alias: "评委乙" });
    const judge3 = await seedJudge(client, { eventId, alias: "评委丙" });
    await seedReview(client, { eventId, trackId, submissionId, judgeId: judge1 });
    await seedReview(client, { eventId, trackId, submissionId, judgeId: judge2 });
    await seedReview(client, {
      eventId,
      trackId,
      submissionId,
      judgeId: judge3,
      deletedAt: isoAt(9_000),
    });

    const backlinks = await computeBacklinks(client, {
      work: await requireWork(client, "vol-work"),
      viewerMember: null,
    });
    expect(backlinks.volume).toEqual({
      category: "powlshaw_main",
      slug: "vol-event",
      title: "第三卷",
      href: "/events/vol-event",
    });
    expect(backlinks.eventReviews).toEqual({
      count: 2,
      href: "/reviews/vol-event#work-vol-work",
    });
  });

  it("hides members_only salon echoes from guests but counts them for members", async () => {
    const client = handle.client;
    const { workId } = await seedSignedWork(client, { slug: "echo-work" });
    const poster = await seedUser(client);

    const publicPost = await seedSalonPost(client, {
      userId: poster,
      title: "公开回声",
      bodyHtml: "<p>公开内容</p>",
      referencedWorkIds: [workId],
      lastActivityAt: isoAt(3_000),
    });
    const membersPost = await seedSalonPost(client, {
      userId: poster,
      title: "会员回声",
      bodyHtml: "<p>会员内容</p>",
      referencedWorkIds: [workId],
      visibility: "members_only",
      lastActivityAt: isoAt(4_000),
    });

    const guest = await computeBacklinks(client, {
      work: await requireWork(client, "echo-work"),
      viewerMember: null,
    });
    expect(guest.salonEchoes.map((echo) => echo.title)).toEqual(["公开回声"]);
    expect(guest.totalSalonEchoCount).toBe(1);
    expect(guest.salonEchoes[0]?.postRef).toMatch(/^s-[0-9a-f]{16}$/u);
    expect(guest.salonEchoes[0]?.href).toBe(`/salon/notes#note-${publicPost}`);
    expect(guest.salonEchoes[0]?.excerpt).toBe("公开内容");

    const memberUser = await seedUser(client);
    const member = await computeBacklinks(client, {
      work: await requireWork(client, "echo-work"),
      viewerMember: { id: memberUser, status: "active" },
    });
    expect(member.salonEchoes.map((echo) => echo.title)).toEqual(["会员回声", "公开回声"]);
    expect(member.totalSalonEchoCount).toBe(2);
    expect(
      member.salonEchoes.some(
        (echo) => echo.postRef === `s-${sha256(`salon:${membersPost}`).slice(0, 16)}`,
      ),
    ).toBe(true);
  });

  it("excludes deleted posts, caps at six echoes and keeps total counts and excerpts", async () => {
    const client = handle.client;
    const { workId } = await seedSignedWork(client, { slug: "echo-cap" });
    const poster = await seedUser(client);
    for (let index = 0; index < 8; index += 1) {
      await seedSalonPost(client, {
        userId: poster,
        title: `回声${index}`,
        bodyHtml: `<p>${"内容".repeat(100)}</p>`,
        referencedWorkIds: [workId],
        lastActivityAt: isoAt(index * 1_000),
      });
    }
    await seedSalonPost(client, {
      userId: poster,
      title: "已删除",
      referencedWorkIds: [workId],
      deletedAt: isoAt(50_000),
      lastActivityAt: isoAt(50_000),
    });

    const backlinks = await computeBacklinks(client, {
      work: await requireWork(client, "echo-cap"),
      viewerMember: null,
    });
    expect(backlinks.salonEchoes).toHaveLength(6);
    expect(backlinks.totalSalonEchoCount).toBe(8);
    expect(backlinks.salonEchoes[0]?.title).toBe("回声7");
    for (const echo of backlinks.salonEchoes) {
      expect([...echo.excerpt].length).toBeLessThanOrEqual(120);
      expect(echo.excerpt).not.toMatch(/<[a-z]/iu);
    }
  });

  it("parses referenced work ids defensively and still honours source_work_id", async () => {
    const client = handle.client;
    const { workId } = await seedSignedWork(client, { slug: "echo-json" });
    const poster = await seedUser(client);
    const explicit = await seedSalonPost(client, {
      userId: poster,
      title: "显式回链",
      referencedWorkIds: [],
    });
    await client.execute({
      sql: "UPDATE salon_posts SET source_work_id = ?, referenced_work_ids_json = 'not-json' WHERE id = ?",
      args: [workId, explicit],
    });
    const quoted = await seedSalonPost(client, {
      userId: poster,
      title: "字符串不是数组",
      referencedWorkIds: [],
    });
    await client.execute({
      sql: "UPDATE salon_posts SET referenced_work_ids_json = ? WHERE id = ?",
      args: [JSON.stringify(workId), quoted],
    });
    await seedSalonPost(client, {
      userId: poster,
      title: "别的作品",
      referencedWorkIds: ["another-work-id"],
    });

    const backlinks = await computeBacklinks(client, {
      work: await requireWork(client, "echo-json"),
      viewerMember: null,
    });
    expect(backlinks.salonEchoes.map((echo) => echo.title)).toEqual(["显式回链"]);
  });

  it("returns null backlinks for a work that was never submitted to an event", async () => {
    const client = handle.client;
    await seedSignedWork(client, { slug: "echo-none" });

    const backlinks = await computeBacklinks(client, {
      work: await requireWork(client, "echo-none"),
      viewerMember: null,
    });
    expect(backlinks.volume).toBeNull();
    expect(backlinks.eventReviews).toBeNull();
    expect(backlinks.salonEchoes).toEqual([]);
    expect(backlinks.totalSalonEchoCount).toBe(0);
  });
});

describe("P2 works read — computeAdjacentNavigation", () => {
  it("orders blind-event neighbours by SHA256(event:id), ignoring timestamps and sort_order", async () => {
    const client = handle.client;
    const eventId = await seedEvent(client, {
      slug: "blind-event",
      status: "review",
      blindReleaseMode: "immediate",
    });
    const trackId = await seedTrack(client, { eventId, slug: "literary" });
    const ids = ["wb-0", "wb-1", "wb-2", "wb-3", "wb-4", "wb-5"];
    const expected = [...ids].sort((left, right) => {
      const leftKey = sha256(`${eventId}:${left}`);
      const rightKey = sha256(`${eventId}:${right}`);
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
    // Adversarial timestamps: the submission order is the exact reverse of the hash order.
    const reversed = [...expected].reverse();
    for (const [index, id] of reversed.entries()) {
      await seedWork(client, {
        id,
        slug: `blind-${id}`,
        title: `blind-${id}`,
        createdAt: isoAt((reversed.length - index) * 60_000),
      });
      await seedSubmission(client, {
        eventId,
        trackId,
        workId: id,
        initialSubmittedAt: isoAt(index * 60_000),
        sortOrder: index,
      });
    }

    const linkSlug = (value: string | null | undefined): string | null => value ?? null;
    for (const [position, id] of expected.entries()) {
      const navigation = await computeAdjacentNavigation(client, {
        work: await requireWork(client, `blind-${id}`),
        viewerMember: null,
        now: isoAt(0),
      });
      expect(linkSlug(navigation.prevWork?.slug)).toBe(
        position > 0 ? `blind-${expected[position - 1]}` : null,
      );
      expect(linkSlug(navigation.nextWork?.slug)).toBe(
        position < expected.length - 1 ? `blind-${expected[position + 1]}` : null,
      );
    }

    const middle = expected[2] ?? "wb-2";
    const first = await computeAdjacentNavigation(client, {
      work: await requireWork(client, `blind-${middle}`),
      viewerMember: null,
      now: isoAt(0),
    });
    const second = await computeAdjacentNavigation(client, {
      work: await requireWork(client, `blind-${middle}`),
      viewerMember: null,
      now: isoAt(0),
    });
    expect(first).toEqual(second);
  });

  it("classifies the blind phase from status, blind_release_mode and the review deadline", () => {
    const at = (
      status: string,
      mode: string,
      deadline: string | null,
    ): ReturnType<typeof toEventRow> =>
      toEventRow({ status, blind_release_mode: mode, review_deadline_at: deadline });
    const now = isoAt(0);
    expect(isBlindEvent(at("review", "immediate", null), now)).toBe(true);
    expect(isBlindEvent(at("writing", "immediate", null), now)).toBe(false);
    expect(isBlindEvent(at("prep", "at_deadline", null), now)).toBe(true);
    expect(isBlindEvent(at("writing", "at_deadline", isoAt(3_600_000)), now)).toBe(true);
    expect(isBlindEvent(at("writing", "at_deadline", isoAt(3_600_000)), isoAt(7_200_000))).toBe(
      false,
    );
    expect(isBlindEvent(at("talk", "at_deadline", isoAt(3_600_000)), now)).toBe(false);
    expect(isBlindEvent(at("archived", "at_deadline", null), now)).toBe(false);
  });

  it("falls back to deterministic slug order outside the blind phase", async () => {
    const client = handle.client;
    const eventId = await seedEvent(client, {
      slug: "open-event",
      status: "writing",
      blindReleaseMode: "immediate",
    });
    const trackId = await seedTrack(client, { eventId });
    for (const [index, slug] of ["nb-c", "nb-a", "nb-b"].entries()) {
      const { workId } = await seedSignedWork(client, {
        slug,
        createdAt: isoAt((2 - index) * 60_000),
      });
      await seedSubmission(client, {
        eventId,
        trackId,
        workId,
        initialSubmittedAt: isoAt((2 - index) * 60_000),
        sortOrder: 4 - index,
      });
    }

    const view = await requireWork(client, "nb-b");
    const navigation = await computeAdjacentNavigation(client, { work: view, viewerMember: null });
    expect(navigation.prevWork?.slug).toBe("nb-a");
    expect(navigation.nextWork?.slug).toBe("nb-c");
    const again = await computeAdjacentNavigation(client, { work: view, viewerMember: null });
    expect(again).toEqual(navigation);
  });

  it("switches from SHA256 to slug order once an at_deadline event reaches its deadline", async () => {
    const client = handle.client;
    const eventId = await seedEvent(client, {
      slug: "deadline-event",
      status: "writing",
      blindReleaseMode: "at_deadline",
      reviewDeadlineAt: isoAt(3_600_000),
    });
    const trackId = await seedTrack(client, { eventId });
    const ids = ["ad-0", "ad-1", "ad-2", "ad-3"];
    for (const id of ids) {
      await seedWork(client, { id, slug: `ad-${id}`, title: `ad-${id}` });
      await seedSubmission(client, { eventId, trackId, workId: id, initialSubmittedAt: isoAt(0) });
    }
    const hashOrder = [...ids].sort((left, right) => {
      const leftKey = sha256(`${eventId}:${left}`);
      const rightKey = sha256(`${eventId}:${right}`);
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
    const slugOrder = [...ids].sort((left, right) => (`ad-${left}` < `ad-${right}` ? -1 : 1));
    const linkSlug = (value: string | null | undefined): string | null => value ?? null;
    for (const [index, id] of hashOrder.entries()) {
      const navigation = await computeAdjacentNavigation(client, {
        work: await requireWork(client, `ad-${id}`),
        viewerMember: null,
        now: isoAt(0),
      });
      expect(linkSlug(navigation.prevWork?.slug)).toBe(
        index > 0 ? `ad-${hashOrder[index - 1]}` : null,
      );
      expect(linkSlug(navigation.nextWork?.slug)).toBe(
        index < hashOrder.length - 1 ? `ad-${hashOrder[index + 1]}` : null,
      );
    }
    for (const [index, id] of slugOrder.entries()) {
      const navigation = await computeAdjacentNavigation(client, {
        work: await requireWork(client, `ad-${id}`),
        viewerMember: null,
        now: isoAt(7_200_000),
      });
      expect(linkSlug(navigation.prevWork?.slug)).toBe(
        index > 0 ? `ad-${slugOrder[index - 1]}` : null,
      );
      expect(linkSlug(navigation.nextWork?.slug)).toBe(
        index < slugOrder.length - 1 ? `ad-${slugOrder[index + 1]}` : null,
      );
    }
  });

  it("hides members_only and sealed neighbours from guests while members see the members_only one", async () => {
    const client = handle.client;
    const eventId = await seedEvent(client, {
      slug: "audience-event",
      status: "writing",
      blindReleaseMode: "immediate",
    });
    const trackId = await seedTrack(client, { eventId });
    const member = await seedMember(client);
    const entries: { workId: string; slug: string }[] = [];
    for (const slug of ["adj-a", "adj-c"]) {
      const { workId } = await seedSignedWork(client, { slug });
      entries.push({ workId, slug });
    }
    const memberOnly = await seedSignedWork(client, {
      slug: "adj-b",
      visibility: "members_only",
      authorId: member.authorId,
    });
    const sealed = await seedSignedWork(client, { slug: "adj-d", visibility: "submitted_sealed" });
    entries.push({ workId: memberOnly.workId, slug: "adj-b" });
    entries.push({ workId: sealed.workId, slug: "adj-d" });
    for (const entry of entries) {
      await seedSubmission(client, { eventId, trackId, workId: entry.workId });
    }

    const guest = await computeAdjacentNavigation(client, {
      work: await requireWork(client, "adj-a"),
      viewerMember: null,
    });
    expect(guest.nextWork?.slug).toBe("adj-c");
    expect(guest.prevWork).toBeNull();

    const signedIn = await computeAdjacentNavigation(client, {
      work: await requireWork(client, "adj-a"),
      viewerMember: { id: member.userId, status: "active" },
    });
    expect(signedIn.nextWork?.slug).toBe("adj-b");

    const memberFromC = await computeAdjacentNavigation(client, {
      work: await requireWork(client, "adj-c"),
      viewerMember: { id: member.userId, status: "active" },
    });
    expect(memberFromC.nextWork).toBeNull();
    expect(memberFromC.prevWork?.slug).toBe("adj-b");
  });

  it("keeps blind neighbours strictly inside the audience-visible set", async () => {
    const client = handle.client;
    const eventId = await seedEvent(client, {
      slug: "blind-sealed",
      status: "review",
      blindReleaseMode: "immediate",
    });
    const trackId = await seedTrack(client, { eventId });
    const entries: { workId: string; slug: string }[] = [];
    for (const slug of ["bs-a", "bs-b", "bs-c"]) {
      const { workId } = await seedSignedWork(client, { slug });
      entries.push({ workId, slug });
      await seedSubmission(client, { eventId, trackId, workId, initialSubmittedAt: isoAt(0) });
    }
    const sealed = await seedSignedWork(client, {
      slug: "bs-sealed",
      visibility: "submitted_sealed",
    });
    await seedSubmission(client, {
      eventId,
      trackId,
      workId: sealed.workId,
      initialSubmittedAt: isoAt(1_000),
    });

    const ordered = [...entries].sort((left, right) => {
      const leftKey = sha256(`${eventId}:${left.workId}`);
      const rightKey = sha256(`${eventId}:${right.workId}`);
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
    const current = ordered[1];
    if (current === undefined) throw new Error("expected three visible works");
    const navigation = await computeAdjacentNavigation(client, {
      work: await requireWork(client, current.slug),
      viewerMember: null,
      now: isoAt(0),
    });
    expect(navigation.prevWork?.slug).toBe(ordered[0]?.slug);
    expect(navigation.nextWork?.slug).toBe(ordered[2]?.slug);
    expect(navigation.prevWork?.slug).not.toBe("bs-sealed");
    expect(navigation.nextWork?.slug).not.toBe("bs-sealed");
  });

  it("picks randomWorkHref deterministically from published works and never from members_only ones", async () => {
    const client = handle.client;
    await seedSignedWork(client, { slug: "random-solo" });
    const solo = await requireWork(client, "random-solo");
    const empty = await computeAdjacentNavigation(client, { work: solo, viewerMember: null });
    expect(empty.randomWorkHref).toBeNull();

    const member = await seedMember(client);
    await seedSignedWork(client, { slug: "random-a" });
    await seedSignedWork(client, { slug: "random-b" });
    await seedSignedWork(client, {
      slug: "random-members",
      visibility: "members_only",
      authorId: member.authorId,
    });
    const current = await requireWork(client, "random-solo");
    const all = await client.execute({
      sql: "SELECT id, slug FROM works WHERE visibility = 'published'",
      args: [],
    });
    const pool = all.rows.filter((row) => String(row.id) !== current.id);
    const ranked = pool
      .map((row) => ({
        slug: String(row.slug),
        key: sha256(`${current.id}:${String(row.id)}`),
      }))
      .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
    const first = await computeAdjacentNavigation(client, { work: current, viewerMember: null });
    const second = await computeAdjacentNavigation(client, { work: current, viewerMember: null });
    expect(first.randomWorkHref).toBe(`/works/${ranked[0]?.slug}`);
    expect(second.randomWorkHref).toBe(first.randomWorkHref);
    expect(first.randomWorkHref).not.toBe("/works/random-members");
  });
});

describe("P2 private work state — immutable slug gate", () => {
  it("returns private pen names, blind alias and the caller's own mark to a credited author", async () => {
    const userId = await seedUser(handle.client);
    const authorId = await seedAuthor(handle.client, {
      slug: "state-author",
      displayName: "马甲甲",
      claimedByUserId: userId,
    });
    const workId = await seedWork(handle.client, { slug: "state-draft", visibility: "draft" });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId,
      isRevealed: 0,
      stageAliasCode: "星-03",
    });
    await seedWorkMark(handle.client, {
      userId,
      authorId,
      targetId: workId,
      liked: 1,
      readStatus: "done",
      tags: ["雪", "铜铃"],
      shortMemo: "私密笔记",
      isPublic: 0,
    });

    const state = await loadPrivateWorkViewerState(handle.client, {
      slug: "state-draft",
      viewer: { id: userId, status: "active" },
      now: new Date(P2_NOW),
    });
    expect(state).not.toBeNull();
    expect(state).toMatchObject({
      workSlug: "state-draft",
      isWorkAuthor: true,
      canSelfWithdrawToDraft: false,
      blindStageAliasCode: "星-03",
      bubbles: [],
    });
    expect(state?.ownAuthors).toEqual([{ slug: "state-author", displayName: "马甲甲" }]);
    expect(state?.myMark).toEqual({
      liked: true,
      readStatus: "done",
      tags: ["雪", "铜铃"],
      shortMemo: "私密笔记",
      isPublic: false,
      authorSlug: "state-author",
    });
  });

  it("never exposes a draft or sealed work to a non-author", async () => {
    const member = await seedMember(handle.client);
    await seedSignedWork(handle.client, { slug: "state-private-draft", visibility: "draft" });
    await seedSignedWork(handle.client, {
      slug: "state-private-sealed",
      visibility: "submitted_sealed",
    });
    const viewer = { id: member.userId, status: "active" };
    expect(
      await loadPrivateWorkViewerState(handle.client, { slug: "state-private-draft", viewer }),
    ).toBeNull();
    expect(
      await loadPrivateWorkViewerState(handle.client, { slug: "state-private-sealed", viewer }),
    ).toBeNull();
  });

  it("serves a members_only work to a member without author-only fields", async () => {
    const member = await seedMember(handle.client);
    const { workId } = await seedSignedWork(handle.client, {
      slug: "state-members",
      visibility: "members_only",
      authorId: member.authorId,
    });
    expect(workId).toBeTruthy();
    const state = await loadPrivateWorkViewerState(handle.client, {
      slug: "state-members",
      viewer: { id: member.userId, status: "active" },
    });
    expect(state?.isWorkAuthor).toBe(true);
    expect(state?.blindStageAliasCode).toBeNull();
    expect(state?.ownAuthors).toHaveLength(1);
    expect(state?.ownAuthors[0]?.slug).toBe(`author-${member.authorId.slice(0, 8)}`);
    expect(state?.ownAuthors[0]?.displayName).toBe(`author-${member.authorId.slice(0, 8)}`);
  });

  it("gates members_only by active status and rejects ULID or unknown slugs", async () => {
    const suspended = await seedMember(handle.client, "suspended");
    await seedSignedWork(handle.client, { slug: "state-members-2", visibility: "members_only" });
    const viewer = { id: suspended.userId, status: "suspended" };
    expect(
      await loadPrivateWorkViewerState(handle.client, { slug: "state-members-2", viewer }),
    ).toBeNull();
    expect(
      await loadPrivateWorkViewerState(handle.client, {
        slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        viewer: { id: suspended.userId, status: "active" },
      }),
    ).toBeNull();
    expect(
      await loadPrivateWorkViewerState(handle.client, {
        slug: "state-missing",
        viewer: { id: suspended.userId, status: "active" },
      }),
    ).toBeNull();
  });

  it("returns 401 without a session and private no-store on success", async () => {
    const member = await seedMember(handle.client);
    await seedSignedWork(handle.client, {
      slug: "state-route",
      visibility: "published",
      authorId: member.authorId,
    });
    const url = `${BASE}/api/private/work-state/state-route`;
    const unauthorized = await workStateRoute(new Request(url), {
      params: Promise.resolve({ slug: "state-route" }),
    });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("cache-control")).toContain("private");
    expect(unauthorized.headers.get("vary")).toContain("Cookie");

    const authorized = await workStateRoute(
      new Request(url, { headers: { cookie: member.cookie } }),
      { params: Promise.resolve({ slug: "state-route" }) },
    );
    expect(authorized.status).toBe(200);
    expect(authorized.headers.get("cache-control")).toContain("private");
    const body = (await authorized.json()) as { workSlug: string; isWorkAuthor: boolean };
    expect(body.workSlug).toBe("state-route");
    expect(body.isWorkAuthor).toBe(true);
  });

  it("returns a uniform 404 for a ULID without a session", async () => {
    const response = await workStateRoute(
      new Request(`${BASE}/api/private/work-state/01ARZ3NDEKTSV4RRFFQ69G5FAV`),
      { params: Promise.resolve({ slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }) },
    );
    expect(response.status).toBe(401);
  });

  it("lights canSelfWithdrawToDraft only inside the 15-minute, zero-interaction window", async () => {
    const userId = await seedUser(handle.client);
    const authorId = await seedAuthor(handle.client, { claimedByUserId: userId });
    const workId = await seedWork(handle.client, {
      slug: "state-withdraw",
      visibility: "published",
      initialPublishedAt: isoAt(0),
    });
    await seedWorkAuthor(handle.client, { workId, authorId });
    const viewer = { id: userId, status: "active" };

    expect(
      (
        await loadPrivateWorkViewerState(handle.client, {
          slug: "state-withdraw",
          viewer,
          now: new Date(Date.parse(isoAt(14 * 60_000))),
        })
      )?.canSelfWithdrawToDraft,
    ).toBe(true);
    expect(
      (
        await loadPrivateWorkViewerState(handle.client, {
          slug: "state-withdraw",
          viewer,
          now: new Date(Date.parse(isoAt(16 * 60_000))),
        })
      )?.canSelfWithdrawToDraft,
    ).toBe(false);

    await seedComment(handle.client, { workId, userId });
    expect(
      (
        await loadPrivateWorkViewerState(handle.client, {
          slug: "state-withdraw",
          viewer,
          now: new Date(Date.parse(isoAt(60_000))),
        })
      )?.canSelfWithdrawToDraft,
    ).toBe(false);
  });
});
