import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { CACHE_TAGS, isCacheTag, type WorkReadingViewDto } from "@powlshaw/contracts";
import { getDatabase } from "@/server/db";
import { getSessionActor, opaqueAccountScope, SESSION_COOKIE } from "@/server/auth/session";
import { tryDecodeURIComponent } from "@/server/http/percent-decode";
import { canEditManuscript } from "@/server/works/manuscript-access";
import { loadWorkReadingView } from "@/server/works/reading";

async function loadCachedPublicWorkView(
  slug: string,
  chapterSlug?: string,
): Promise<WorkReadingViewDto | null> {
  "use cache";
  cacheLife("hours");
  try {
    // Sol Ticket #9: also depend on `salon` tag so D22 multi-work salon narrowing invalidates backlinks
    cacheTag(CACHE_TAGS.work(slug), CACHE_TAGS.salon(), CACHE_TAGS.publicProfiles());
  } catch {
    return null;
  }
  const handle = await getDatabase();
  return loadWorkReadingView(handle.client, {
    slug,
    viewer: null,
    ...(chapterSlug ? { chapterSlug } : {}),
  });
}

async function resolveCachedPublicWorkViewSafe(
  slug: string,
  chapterSlug?: string,
): Promise<WorkReadingViewDto | null> {
  if (!isCacheTag(`work:${slug}`)) {
    return null;
  }
  return loadCachedPublicWorkView(slug, chapterSlug);
}

/**
 * Resolves the work reading view for `/works/[slug]` & `/works/[slug]/[chapterSlug]` (`04 §6`).
 * - Anonymous guests hit the pure stateless `'use cache'` path keyed by `cacheTag('work:' + slug)`.
 * - Signed-in sessions resolve via DB-verified `getSessionActor` so `members_only` works,
 *   member-visible salon echoes, and opted-in author `rawCustomCssSource` render accurately.
 */
export interface WorkReadingPageBundle {
  readonly view: WorkReadingViewDto;
  /**
   * True strictly for publicly visible, fully revealed original works (and published chapters).
   * Strictly false for `members_only`, blind/unrevealed works, or co-reading books (`08 §3.2`, `D75`).
   */
  readonly canQuoteToPublicNotes: boolean;
  /** Non-null only for signed-in authors or staff (`moderation`/event planner) permitted to edit this work. */
  readonly editWorkHref: string | null;
  /** True when the rendered work or active chapter is not publicly readable (`P1-08`). */
  readonly isMemberRestrictedWork: boolean;
  /** Stable opaque per-account client scope when signed in (`null` for guests). */
  readonly viewerAccountScope: string | null;
}

async function resolveWorkMetaForViewer(
  slug: string,
  chapterSlug?: string,
): Promise<{
  readonly workId: string | null;
  readonly publicAndRevealed: boolean;
  readonly isPublicReadable: boolean;
}> {
  const handle = await getDatabase();
  const workRes = await handle.client.execute({
    sql: `SELECT w.id, w.visibility,
                 CASE WHEN EXISTS (
                   SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id AND wa.is_revealed <> 1
                 ) THEN 0 ELSE 1 END AS all_revealed
            FROM works w
           WHERE w.slug = ?
           LIMIT 1`,
    args: [slug],
  });
  const row = workRes.rows[0];
  if (!row) return { workId: null, publicAndRevealed: false, isPublicReadable: false };
  const workId = String(row["id"] ?? "");
  const workIsPublished = String(row["visibility"] ?? "") === "published";
  const allRevealed = Number(row["all_revealed"] ?? 0) === 1;
  if (!chapterSlug) {
    return {
      workId: workId || null,
      publicAndRevealed: workIsPublished && allRevealed,
      isPublicReadable: workIsPublished,
    };
  }

  const chRes = await handle.client.execute({
    sql: `SELECT visibility FROM work_chapters WHERE work_id = ? AND slug = ? LIMIT 1`,
    args: [workId, chapterSlug],
  });
  const chRow = chRes.rows[0];
  const chapterIsPublished = Boolean(chRow && String(chRow["visibility"] ?? "") === "published");
  return {
    workId: workId || null,
    publicAndRevealed: workIsPublished && allRevealed && chapterIsPublished,
    isPublicReadable: workIsPublished && chapterIsPublished,
  };
}

export async function resolveWorkReadingPageBundle(
  routeSlug: string,
  routeChapterSlug?: string,
): Promise<WorkReadingPageBundle | null> {
  // App Router may pass percent-encoded segments to the page. Cache and
  // database lookups both use the original, unescaped permanent address.
  const slug = tryDecodeURIComponent(routeSlug);
  const chapterSlug =
    routeChapterSlug === undefined ? undefined : tryDecodeURIComponent(routeChapterSlug);
  if (slug === null || chapterSlug === null) return null;
  await connection();
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value ?? null;
  if (!token) {
    const view = await resolveCachedPublicWorkViewSafe(slug, chapterSlug);
    if (!view) return null;
    return {
      view,
      canQuoteToPublicNotes: view.bylines.kind === "signed",
      editWorkHref: null,
      isMemberRestrictedWork: false,
      viewerAccountScope: null,
    };
  }
  const handle = await getDatabase();
  const actor = await getSessionActor(handle.client, token);
  if (!actor) {
    const view = await resolveCachedPublicWorkViewSafe(slug, chapterSlug);
    if (!view) return null;
    return {
      view,
      canQuoteToPublicNotes: view.bylines.kind === "signed",
      editWorkHref: null,
      isMemberRestrictedWork: false,
      viewerAccountScope: null,
    };
  }
  const view = await loadWorkReadingView(handle.client, {
    slug,
    viewer: { id: actor.id, status: actor.status },
    ...(chapterSlug ? { chapterSlug } : {}),
  });
  if (!view) return null;
  const effectiveChapterSlug = chapterSlug ?? view.currentChapter?.slug;
  const meta = await resolveWorkMetaForViewer(slug, effectiveChapterSlug);
  const canEdit = meta.workId
    ? await canEditManuscript(handle.client, meta.workId, actor.id)
    : false;
  return {
    view,
    canQuoteToPublicNotes: meta.publicAndRevealed && view.bylines.kind === "signed",
    editWorkHref: canEdit && meta.workId ? `/desk/editor/${encodeURIComponent(meta.workId)}` : null,
    isMemberRestrictedWork: !meta.isPublicReadable,
    viewerAccountScope: opaqueAccountScope(actor.id),
  };
}

export async function resolveWorkReadingPageView(
  slug: string,
  chapterSlug?: string,
): Promise<WorkReadingViewDto | null> {
  const bundle = await resolveWorkReadingPageBundle(slug, chapterSlug);
  return bundle?.view ?? null;
}

export async function resolveCachedPublicWorkMetadata(routeSlug: string): Promise<{
  readonly title: string;
  readonly description: string;
  readonly allowRobotsIndex: boolean;
} | null> {
  const slug = tryDecodeURIComponent(routeSlug);
  if (slug === null) return null;
  const view = await resolveCachedPublicWorkViewSafe(slug);
  if (!view) return null;
  return {
    title: view.work.title,
    description: view.work.subtitleHook || view.work.title,
    allowRobotsIndex: view.work.allowRobotsIndex,
  };
}
