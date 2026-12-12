import type { Metadata } from "next";
import Link from "next/link";
import { loadReviewsOverviewData } from "@/app/(editorial)/reviews/_data";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { EmptyState, RouteHeadingFocus } from "@/components/primitives";
import { CURRENT_PERIOD_NOTICE, formatSiteCopy, P4_UI_COPY } from "@/config/site-copy";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { ReviewsIndexItem } from "@/server/reviews/queries";

export const instant = false;

const EDITION_NUMERALS = ["壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖", "拾"] as const;

/** Does the title already name the edition carried by the badge (Arabic or Chinese numeral)? */
function titleNamesEdition(title: string, displayCode: string): boolean {
  const match = /^第(.+?)届/.exec(displayCode);
  if (!match) return false;
  const chinese = match[1] ?? "";
  const index = EDITION_NUMERALS.indexOf(chinese as (typeof EDITION_NUMERALS)[number]);
  const arabic = index >= 0 ? index + 1 : Number(chinese);
  if (!Number.isFinite(arabic)) return false;
  return (
    title.includes(`第${arabic}届`) || (chinese.length > 0 && title.includes(`第${chinese}届`))
  );
}

export async function generateMetadata(): Promise<Metadata> {
  const copy = (await getResolvedSiteCopyCached()).pages.reviews;
  return {
    title: copy.overviewTitle,
    description: copy.overviewLead,
    robots: { index: false, follow: false },
  };
}

function ReviewsCatalogList({ items }: Readonly<{ items: readonly ReviewsIndexItem[] }>) {
  return (
    <ol className="m-0 flex list-none flex-col divide-y divide-[var(--border-hair)] p-0">
      {items.map((item) => (
        <li key={item.eventSlug}>
          <Link
            href={item.href}
            className="ps-work-row group relative flex min-h-[56px] flex-col justify-between gap-2 px-4 py-3 text-[var(--ink-primary)] no-underline transition-colors duration-[120ms] hover:bg-[var(--bg-whisper)] sm:flex-row sm:items-baseline sm:gap-4"
          >
            <div className="flex min-w-0 flex-wrap items-baseline gap-2.5">
              {item.displayCode && !titleNamesEdition(item.eventTitle, item.displayCode) ? (
                <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                  {item.displayCode}
                </span>
              ) : null}
              <span className="ps-work-row-title font-[family-name:var(--font-display-serif)] text-[1.06rem] tracking-[0.02em] text-[var(--ink-primary)]">
                {item.eventTitle}
              </span>
            </div>

            <div className="flex shrink-0 flex-wrap items-baseline gap-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
              <span>
                {formatSiteCopy(P4_UI_COPY.reviews.overviewMetaTemplate, {
                  works: item.workCount,
                  reviews: item.reviewCount,
                })}
              </span>
              <span aria-hidden="true" className="text-[var(--border-control)]">
                →
              </span>
            </div>
          </Link>
        </li>
      ))}
    </ol>
  );
}

function ArchiveGroup({
  title,
  items,
}: Readonly<{ title: string; items: readonly ReviewsIndexItem[] }>) {
  if (items.length === 0) return null;
  return (
    <section className="min-w-0">
      <div className="border-b border-[var(--border-hair)] pb-2">
        <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[22px] font-normal tracking-[0.06em] text-[var(--ink-primary)]">
          {title}
        </h2>
      </div>
      <ReviewsCatalogList items={items} />
    </section>
  );
}

/**
 * Independent reviews overview (`/reviews`, `06 §3.1`, `06 §6`, `D74`).
 * Strictly `noindex, nofollow`; anchors for the header hover menu (`当期评议` / `往届评议`).
 */
export default async function ReviewsOverviewPage() {
  const [siteCopy, overview] = await Promise.all([
    getResolvedSiteCopyCached(),
    loadReviewsOverviewData(),
  ]);
  const copy = siteCopy.pages.reviews;

  // Live windows are the current period; archived runs are the past. The two
  // groups are decided by `status`, never by "first row", because a quiet current
  // period must not borrow an archived edition just to fill the featured slot.
  const currentMain = overview.mainEvents.filter((item) => item.status !== "archived").reverse();
  const currentSpecial = overview.specialEvents
    .filter((item) => item.status !== "archived")
    .reverse();
  const pastMain = overview.mainEvents.filter((item) => item.status === "archived").reverse();
  const pastSpecial = overview.specialEvents.filter((item) => item.status === "archived").reverse();

  const hasCurrent = currentMain.length > 0 || currentSpecial.length > 0;
  const hasPast = pastMain.length > 0 || pastSpecial.length > 0;
  const isEmpty = !hasCurrent && !hasPast;

  return (
    <div data-zone="core" className="flex w-full flex-col gap-6">
      <RouteHeadingFocus targetId="reviews-overview-heading" />

      <BreadcrumbBar items={[{ label: "首页", href: "/home" }, { label: "评议" }]} />

      <header className="border-b border-[var(--border-hair)] pb-6">
        <p className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.14em] text-[var(--accent-vermilion-ink)]">
          {copy.eyebrow}
        </p>
        <h1
          id="reviews-overview-heading"
          tabIndex={-1}
          className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.7rem,3vw,2.25rem)] leading-[1.28] font-normal tracking-[0.04em] text-[var(--ink-primary)] outline-none"
        >
          {copy.overviewTitle}
        </h1>
        <p className="mt-3 mb-0 max-w-[42rem] font-[family-name:var(--font-marginalia)] text-[0.95rem] leading-[1.84] text-[var(--ink-secondary)]">
          {copy.overviewLead}
        </p>
      </header>

      {isEmpty ? (
        <EmptyState message={siteCopy.empty.reviewsOverview} />
      ) : (
        <div className="flex flex-col gap-10">
          <section
            id="current-reviews"
            aria-label={P4_UI_COPY.reviews.currentReviewsLabel}
            className="flex scroll-mt-[calc(var(--shell-total-h)+1.5rem)] flex-col gap-4"
          >
            {hasCurrent ? (
              <ArchiveGroup
                title={P4_UI_COPY.reviews.currentReviewsLabel}
                items={[...currentMain, ...currentSpecial]}
              />
            ) : (
              <EmptyState message={CURRENT_PERIOD_NOTICE} />
            )}
          </section>

          {hasPast ? (
            <section
              id="past-reviews"
              aria-label={P4_UI_COPY.reviews.pastReviewsLabel}
              className="flex scroll-mt-[calc(var(--shell-total-h)+1.5rem)] flex-col gap-4"
            >
              <div className="border-b border-[var(--border-hair)] pb-2">
                <h2 className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
                  {P4_UI_COPY.reviews.pastReviewsLabel}
                </h2>
              </div>

              <ArchiveGroup title={copy.groupMainEvents} items={pastMain} />
              <ArchiveGroup title={copy.groupSpecialEvents} items={pastSpecial} />
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
