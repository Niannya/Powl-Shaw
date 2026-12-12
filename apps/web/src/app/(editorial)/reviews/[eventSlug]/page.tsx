import { Suspense } from "react";
import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CACHE_TAGS, isCacheTag, type EventDto } from "@powlshaw/contracts";
import { getOptionalServerActor } from "@/app/(editorial)/desk/_data";
import {
  confirmReviewDeepLinkTarget,
  loadReviewEventPageBundle,
  resolveLegacyFriendshipAlias,
  reviewWorkspaceKey,
} from "@/app/(editorial)/reviews/_data";
import { DelayedLoadingText, RouteHeadingFocus } from "@/components/primitives";
import { ReviewWorkspaceClient } from "@/components/reviews/ReviewWorkspaceClient";
import { P4_UI_COPY } from "@/config/site-copy";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { getDatabase } from "@/server/db";
import { getEventDto } from "@/server/events/queries";

export const instant = false;

async function getEventHeaderCached(eventSlug: string): Promise<EventDto | null> {
  "use cache";
  cacheLife("hours");
  try {
    cacheTag(CACHE_TAGS.event(eventSlug), CACHE_TAGS.eventsIndex());
  } catch {
    return null;
  }
  const handle = await getDatabase();
  return getEventDto(handle.client, eventSlug);
}

async function resolveEventHeaderSafe(eventSlug: string): Promise<EventDto | null> {
  if (!isCacheTag(`event:${eventSlug}`)) {
    return null;
  }
  return getEventHeaderCached(eventSlug);
}

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ eventSlug: string }> }>): Promise<Metadata> {
  const { eventSlug } = await params;
  const [siteCopy, event] = await Promise.all([
    getResolvedSiteCopyCached(),
    resolveEventHeaderSafe(eventSlug),
  ]);
  const title = event
    ? `${event.title} · ${siteCopy.pages.reviews.titleSuffix}`
    : siteCopy.pages.reviews.overviewTitle;
  return {
    title,
    description: siteCopy.pages.reviews.overviewLead,
    robots: { index: false, follow: false },
  };
}

/**
 * Equal-height fallback preserving layout height during `<Suspense>` stream so CLS <= 0.01 (`06 §6`).
 * Strictly zero spinner; pure typographic `正在取卷……` appears only after `400ms`.
 */
function ReviewWorkspaceSkeleton() {
  return (
    <div
      aria-busy="true"
      className="min-h-[68vh] border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-6 py-10"
    >
      <div className="mb-6 flex items-center justify-between border-b border-[var(--border-hair)] pb-4">
        <div className="h-6 w-52 bg-[var(--bg-whisper)]" />
        <div className="h-6 w-28 bg-[var(--bg-whisper)]" />
      </div>
      <div className="py-12 text-center">
        <DelayedLoadingText delayMs={400} />
      </div>
    </div>
  );
}

async function ReviewEventServerBody({
  eventSlug,
  searchParamsPromise,
}: Readonly<{
  eventSlug: string;
  searchParamsPromise: Promise<{ track?: string; work?: string; reveal?: string }>;
}>) {
  const [query, siteCopy, actor] = await Promise.all([
    searchParamsPromise,
    getResolvedSiteCopyCached(),
    getOptionalServerActor(),
  ]);
  const trackSlug = typeof query.track === "string" ? query.track : undefined;
  const initialWorkSlug = typeof query.work === "string" ? query.work : undefined;

  // Two archived fifth-edition friendship works moved to the main edition. Their
  // old bookmarks keep the archived URL, so confirm the target through the same
  // public projection first and only then hand the reader to the new address.
  const alias = resolveLegacyFriendshipAlias({ eventSlug, workSlug: initialWorkSlug, trackSlug });
  if (alias !== null) {
    const confirmed = await confirmReviewDeepLinkTarget({
      eventSlug: alias.eventSlug,
      trackSlug: alias.trackSlug,
      workSlug: alias.workSlug,
      ...(actor ? { actorId: actor.id } : {}),
    });
    if (confirmed) {
      redirect(
        `/reviews/${encodeURIComponent(alias.eventSlug)}?track=${encodeURIComponent(alias.trackSlug)}&work=${encodeURIComponent(alias.workSlug)}`,
      );
    }
  }

  const bundle = await loadReviewEventPageBundle({
    eventSlug,
    trackSlug,
    ...(initialWorkSlug ? { initialWorkSlug } : {}),
    actor: actor ? { id: actor.id, role: actor.role } : null,
  });

  if (!bundle) {
    notFound();
  }

  return (
    <ReviewWorkspaceClient
      key={reviewWorkspaceKey({
        eventSlug: bundle.view.event.slug,
        trackSlug: bundle.view.activeTrackSlug,
        workSlug: initialWorkSlug,
      })}
      initialBundle={bundle}
      initialWorkSlug={initialWorkSlug}
      pinnedGroup={bundle.pinnedGroup}
      siteCopy={siteCopy}
    />
  );
}

/**
 * Per-Event Independent Review System (`/reviews/[eventSlug]`, `06 §3.1, §6`, `D71`, `D74`, `D75`).
 * - Cached static shell header + equal-height `<Suspense>` dynamic stream for zero CLS.
 * - Strictly `noindex, nofollow`.
 */
export default async function ReviewEventPage({
  params,
  searchParams,
}: Readonly<{
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ track?: string; work?: string; reveal?: string }>;
}>) {
  const { eventSlug } = await params;
  const [siteCopy, eventHeader] = await Promise.all([
    getResolvedSiteCopyCached(),
    resolveEventHeaderSafe(eventSlug),
  ]);

  if (!eventHeader) {
    notFound();
  }

  const volumeHref =
    eventHeader.status !== "archived"
      ? (eventHeader.category === "powlshaw_main" ? "/powlshaw/current?e=" : "/events/current?e=") +
        encodeURIComponent(eventHeader.slug)
      : eventHeader.category === "powlshaw_main" && eventHeader.editionNumber !== null
        ? `/powlshaw/${eventHeader.editionNumber}`
        : `/events/${encodeURIComponent(eventHeader.slug)}`;

  return (
    <div data-zone="core" className="flex flex-col gap-6">
      <RouteHeadingFocus targetId="review-event-heading" />

      {/* Cached Static Shell Header (renders immediately, prevents layout jump) */}
      <header className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[var(--border-hair)] pb-4">
        <div className="min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            <Link
              href="/reviews"
              className="ps-tap-44 inline-flex items-center text-[var(--ink-secondary)] no-underline hover:text-[var(--accent-vermilion-ink)] hover:underline"
            >
              {siteCopy.pages.reviews.overviewTitle}
            </Link>
            <span aria-hidden="true">/</span>
            <Link
              href={volumeHref}
              className="ps-tap-44 inline-flex items-center text-[var(--ink-secondary)] no-underline hover:text-[var(--accent-vermilion-ink)] hover:underline"
            >
              {eventHeader.title}
            </Link>
          </div>
          <h1
            id="review-event-heading"
            tabIndex={-1}
            className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.55rem,2.8vw,2.1rem)] leading-[1.3] font-normal tracking-[0.03em] text-[var(--ink-primary)] outline-none"
          >
            {eventHeader.title} · {siteCopy.pages.reviews.titleSuffix}
          </h1>
        </div>

        <Link
          href={volumeHref}
          className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--accent-vermilion-ink)] hover:underline"
        >
          {P4_UI_COPY.reviews.backToVolumeLink}
        </Link>
      </header>

      {/* Equal-Height Suspense Dynamic Stream (`searchParams` awaited strictly inside dynamic boundary) */}
      <Suspense fallback={<ReviewWorkspaceSkeleton />}>
        <ReviewEventServerBody eventSlug={eventSlug} searchParamsPromise={searchParams} />
      </Suspense>
    </div>
  );
}
