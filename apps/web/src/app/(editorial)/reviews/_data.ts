import "server-only";
import { canPlanEvents } from "@/server/auth/management";

import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";
import { CACHE_TAGS, type ReviewEventViewDto, type ReviewWorkGroupDto } from "@powlshaw/contracts";
import {
  loadEventPublicAskbox,
  type EventPublicAskboxEntry,
} from "@/app/(editorial)/_lib/events-data";
import { getDatabase } from "@/server/db";
import {
  getReviewEventView,
  getReviewsIndexView,
  type ReviewsIndexView,
} from "@/server/reviews/queries";

export const REVIEWS_PAGE_BATCH_SIZE = 30;

/**
 * Round 6 data migration moved three archived fifth-edition friendship works into
 * the main edition's `友谊赛` track. Their old review bookmarks still arrive with
 * `legacy-5-friendship`, so only these exact works are re-pointed; every other
 * archived bookmark keeps its own event (the star-girl work still lives there).
 */
export const LEGACY_FRIENDSHIP_REVIEW_ALIAS = {
  eventSlug: "legacy-5-friendship",
  archivedTrackSlug: "legacy-5-friendship-special",
  targetEventSlug: "legacy-5",
  targetTrackSlug: "legacy-5-friendship",
  workSlugs: ["legacy-5-79c23dff", "legacy-5-b6e0d944", "legacy-5-33132594"],
} as const;

export interface ReviewDeepLinkAlias {
  readonly eventSlug: string;
  readonly trackSlug: string;
  readonly workSlug: string;
}

/** Pure matcher; the caller still has to confirm the target in the public projection. */
export function resolveLegacyFriendshipAlias(input: {
  readonly eventSlug: string;
  readonly workSlug?: string | null | undefined;
  readonly trackSlug?: string | null | undefined;
}): ReviewDeepLinkAlias | null {
  if (input.eventSlug !== LEGACY_FRIENDSHIP_REVIEW_ALIAS.eventSlug) return null;
  const workSlug = input.workSlug ?? "";
  if (!LEGACY_FRIENDSHIP_REVIEW_ALIAS.workSlugs.some((slug) => slug === workSlug)) return null;
  const trackSlug = input.trackSlug ?? null;
  if (
    trackSlug !== null &&
    trackSlug.length > 0 &&
    trackSlug !== LEGACY_FRIENDSHIP_REVIEW_ALIAS.archivedTrackSlug
  ) {
    return null;
  }
  return {
    eventSlug: LEGACY_FRIENDSHIP_REVIEW_ALIAS.targetEventSlug,
    trackSlug: LEGACY_FRIENDSHIP_REVIEW_ALIAS.targetTrackSlug,
    workSlug,
  };
}

export function reviewWorkspaceKey(input: {
  readonly eventSlug: string;
  readonly trackSlug: string;
  readonly workSlug?: string | undefined;
}): string {
  return [input.eventSlug, input.trackSlug, input.workSlug ?? ""].join(":");
}

export interface ReviewEventPageBundle {
  readonly view: ReviewEventViewDto;
  readonly totalWorksInTrack: number;
  readonly hasMoreGroups: boolean;
  /**
   * The deep-linked target when it sits past the continuous first batch. It is
   * deliberately kept out of `view.workGroups`: the client derives its next
   * `offset` from the rendered batch, so an injected group would shift the cursor.
   */
  readonly pinnedGroup: ReviewWorkGroupDto | null;
  readonly canPlanEvents: boolean;
  readonly viewerOwnAuthors: readonly {
    readonly slug: string;
    readonly displayName: string;
  }[];
  readonly viewerReviewedWorkSlugs: readonly string[];
  readonly askboxItems: readonly EventPublicAskboxEntry[];
}

async function getReviewsIndexCached(): Promise<ReviewsIndexView> {
  "use cache";
  cacheLife("minutes");
  cacheTag(CACHE_TAGS.reviewsIndex(), CACHE_TAGS.publicProfiles());
  const handle = await getDatabase();
  return getReviewsIndexView(handle.client);
}

export async function loadReviewsOverviewData(): Promise<ReviewsIndexView> {
  await connection();
  return getReviewsIndexCached();
}

async function loadPublicReviewEventViewCached(
  eventSlug: string,
  trackSlug?: string,
): Promise<ReviewEventViewDto | null> {
  "use cache";
  cacheLife("minutes");
  try {
    cacheTag(CACHE_TAGS.event(eventSlug), CACHE_TAGS.reviewsIndex(), CACHE_TAGS.publicProfiles());
  } catch {
    cacheTag(CACHE_TAGS.reviewsIndex(), CACHE_TAGS.publicProfiles());
  }
  const handle = await getDatabase();
  const idRes = await handle.client.execute({
    sql: "SELECT id FROM events WHERE slug = ? LIMIT 1",
    args: [eventSlug],
  });
  const eventId = idRes.rows[0]?.["id"];
  if (typeof eventId === "string" && eventId.length > 0) {
    try {
      cacheTag(CACHE_TAGS.reviews(eventId));
    } catch {
      // Ignore invalid legacy id formats
    }
  }
  return getReviewEventView(handle.client, {
    eventSlug,
    ...(trackSlug ? { trackSlug } : {}),
  });
}

export async function loadPaginatedReviewWorkGroups(options: {
  readonly eventSlug: string;
  readonly trackSlug: string;
  readonly offset: number;
  readonly limit?: number;
  readonly actorId?: string | undefined;
  /** Trusted Core view already proved an active viewer; otherwise the same row is re-checked. */
  readonly viewerIsActive?: boolean | undefined;
  /** Locate this work inside the already-published, already-ordered track set. */
  readonly targetWorkSlug?: string | undefined;
  /** Fetch only the located target; the continuous batch stays empty. */
  readonly targetOnly?: boolean | undefined;
}): Promise<{
  readonly groups: readonly ReviewWorkGroupDto[];
  readonly totalWorks: number;
  readonly hasMore: boolean;
  readonly targetGroup: ReviewWorkGroupDto | null;
}> {
  const handle = await getDatabase();
  const client = handle.client;
  // Core owns visibility, identity and ordering, including all continuation pages.
  const view = await getReviewEventView(client, {
    eventSlug: options.eventSlug,
    trackSlug: options.trackSlug,
    ...(options.actorId ? { actorId: options.actorId } : {}),
  });
  const all = view?.activeTrackSlug === options.trackSlug ? view.workGroups : [];
  const limit = Math.max(1, Math.min(options.limit ?? REVIEWS_PAGE_BATCH_SIZE, 60));
  const groups = options.targetOnly ? [] : all.slice(options.offset, options.offset + limit);
  const target = all.find(
    (g) => g.work.kind === "work" && g.work.workSlug === options.targetWorkSlug,
  );
  return {
    groups,
    totalWorks: all.length,
    hasMore: !options.targetOnly && options.offset + groups.length < all.length,
    targetGroup: target && !groups.includes(target) ? target : null,
  };
}

/**
 * Confirms an aliased deep link through the very same public projection used to
 * render the receiving page: same event, same track, not withdrawn, published,
 * every credit revealed, judged with the caller's actual viewer context. A link
 * parameter never upgrades into a read grant.
 */
export async function confirmReviewDeepLinkTarget(input: {
  readonly eventSlug: string;
  readonly trackSlug: string;
  readonly workSlug: string;
  readonly actorId?: string | undefined;
}): Promise<boolean> {
  const handle = await getDatabase();
  const view = await getReviewEventView(handle.client, {
    eventSlug: input.eventSlug,
    trackSlug: input.trackSlug,
    ...(input.actorId === undefined ? {} : { actorId: input.actorId }),
  });
  if (view === null) return false;
  // Presence in the already-qualified public projection is the whole check: no body,
  // no `reveal` parameter and no wider read is needed to decide the destination.
  return view.workGroups.some(
    (group) => group.work.kind === "work" && group.work.workSlug === input.workSlug,
  );
}

export async function loadReviewEventPageBundle(options: {
  readonly eventSlug: string;
  readonly trackSlug?: string | undefined;
  /** Deep-linked work from `?work=`; only fetched when it sits past the first batch. */
  readonly initialWorkSlug?: string | undefined;
  readonly actor: { readonly id: string; readonly role: "member" | "curator" | "admin" } | null;
}): Promise<ReviewEventPageBundle | null> {
  await connection();
  const handle = await getDatabase();
  const client = handle.client;

  const view = options.actor
    ? await getReviewEventView(client, {
        eventSlug: options.eventSlug,
        actorId: options.actor.id,
        ...(options.trackSlug ? { trackSlug: options.trackSlug } : {}),
      })
    : await loadPublicReviewEventViewCached(options.eventSlug, options.trackSlug);

  if (!view) return null;

  const activeTrackSlug = view.activeTrackSlug;

  // Count total eligible works in the active track & fetch viewer auxiliary metadata
  const [trackTotalRes, askboxItems, viewerAux] = await Promise.all([
    activeTrackSlug
      ? client.execute({
          sql: `SELECT COUNT(*) AS n
                  FROM event_submissions es
                  JOIN events e ON e.id = es.event_id
                  JOIN event_tracks et ON et.id = es.track_id
                  JOIN works w ON w.id = es.work_id
                 WHERE e.slug = ? AND et.slug = ?
                   AND es.advancement_status <> 'withdrawn'
                   AND w.visibility = 'published'
                   AND NOT EXISTS (
                     SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id AND wa.is_revealed <> 1
                   )`,
          args: [options.eventSlug, activeTrackSlug],
        })
      : Promise.resolve({ rows: [{ n: view.workGroups.length }] }),
    loadEventPublicAskbox(client, options.eventSlug, options.actor ? "member" : "guest"),
    options.actor
      ? Promise.all([
          client.execute({
            sql: "SELECT slug, display_name FROM authors WHERE claimed_by_user_id = ? ORDER BY created_at ASC",
            args: [options.actor.id],
          }),
          client.execute({
            sql: `SELECT DISTINCT w.slug
                    FROM reviews r
                    JOIN events e ON e.id = r.event_id
                    JOIN event_submissions es ON es.id = r.submission_id AND es.event_id=r.event_id AND es.track_id=r.track_id
                    JOIN event_tracks t ON t.id=es.track_id
                    JOIN works w ON w.id = es.work_id
                   WHERE e.slug = ? AND t.slug=? AND r.reviewer_user_id = ? AND r.deleted_at IS NULL`,
            args: [options.eventSlug, activeTrackSlug, options.actor.id],
          }),
        ])
      : Promise.resolve(null),
  ]);

  const totalWorksInTrack = Math.max(
    view.workGroups.length,
    Number(trackTotalRes.rows[0]?.["n"] ?? view.workGroups.length),
  );

  const viewerOwnAuthors = viewerAux
    ? viewerAux[0].rows.map((r) => ({
        slug: String(r["slug"] ?? ""),
        displayName: String(r["display_name"] ?? ""),
      }))
    : [];

  const viewerReviewedWorkSlugs = viewerAux
    ? viewerAux[1].rows.map((r) => String(r["slug"] ?? "")).filter(Boolean)
    : [];

  // Deep link beyond the continuous first batch: fetch that single eligible target
  // only. Ordinary visits and in-batch targets cost no extra query.
  const initialWorkSlug = options.initialWorkSlug;
  const needsPinnedTarget =
    initialWorkSlug !== undefined &&
    initialWorkSlug.length > 0 &&
    activeTrackSlug !== undefined &&
    !view.workGroups.some(
      (group) => group.work.kind === "work" && group.work.workSlug === initialWorkSlug,
    );
  const pinnedGroup = needsPinnedTarget
    ? (
        await loadPaginatedReviewWorkGroups({
          eventSlug: options.eventSlug,
          trackSlug: activeTrackSlug,
          offset: 0,
          targetWorkSlug: initialWorkSlug,
          targetOnly: true,
          viewerIsActive: view.viewerState !== null,
          ...(options.actor ? { actorId: options.actor.id } : {}),
        })
      ).targetGroup
    : null;

  return {
    view,
    totalWorksInTrack,
    hasMoreGroups: totalWorksInTrack > view.workGroups.length,
    pinnedGroup,
    canPlanEvents: options.actor ? await canPlanEvents(client, options.actor.id) : false,
    viewerOwnAuthors,
    viewerReviewedWorkSlugs,
    askboxItems,
  };
}
