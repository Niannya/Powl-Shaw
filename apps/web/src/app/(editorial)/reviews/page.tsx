import type { Metadata } from "next";
import Link from "next/link";
import { loadReviewsOverviewData } from "@/app/(editorial)/reviews/_data";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { ReviewJump } from "@/components/reviews/ReviewJump";
import { ReviewIcon } from "@/components/reviews/ReviewIcons";
import { RouteHeadingFocus } from "@/components/primitives";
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

const labels = P4_UI_COPY.reviews;

function edition(item: ReviewsIndexItem) {
  return item.displayCode && !titleNamesEdition(item.eventTitle, item.displayCode)
    ? item.displayCode
    : "";
}

function Counts({ item }: { item: ReviewsIndexItem }) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
      {formatSiteCopy(labels.overviewMetaTemplate, {
        works: item.workCount,
        reviews: item.reviewCount,
      })}
      {item.longReviewCount > 0 && (
        <span className="text-[var(--accent-vermilion-ink)]">
          {formatSiteCopy(labels.overviewLongTemplate, { count: item.longReviewCount })}
        </span>
      )}
    </span>
  );
}

function ArchiveGroup({ title, items }: { title: string; items: readonly ReviewsIndexItem[] }) {
  if (!items.length) return null;
  return (
    <section className="min-w-0 border-t border-[var(--border-control)] bg-[var(--bg-sheet)] px-5 sm:px-6">
      <h3 className="m-0 border-b border-[var(--border-hair)] py-4 font-[family-name:var(--font-display-serif)] text-[1.06rem] font-normal tracking-wider">
        {title}
      </h3>
      <ol className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
        {items.map((item) => (
          <li key={item.eventSlug}>
            <Link
              href={item.href}
              className="ps-work-row group relative flex min-h-[56px] flex-wrap items-center justify-between gap-x-5 gap-y-1 py-4 text-[var(--ink-primary)] no-underline hover:text-[var(--accent-vermilion-ink)]"
            >
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                {edition(item) && (
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {edition(item)}
                  </span>
                )}
                <span className="font-[family-name:var(--font-display-serif)] [overflow-wrap:anywhere]">
                  {item.eventTitle}
                </span>
              </span>
              <Counts item={item} />
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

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

  const current = [...currentMain, ...currentSpecial];
  const groups = [
    { label: labels.currentReviewsLabel, items: current },
    { label: copy.groupMainEvents, items: pastMain },
    { label: copy.groupSpecialEvents, items: pastSpecial },
  ];
  const hasPast = pastMain.length + pastSpecial.length > 0;
  const sectionClass = "scroll-mt-[calc(var(--shell-total-h)+1.5rem)]";
  const headingClass =
    "m-0 mb-3 font-[family-name:var(--font-display-serif)] text-[1.18rem] font-normal tracking-[0.06em]";

  return (
    <div data-zone="core" className="flex w-full flex-col gap-6">
      <RouteHeadingFocus targetId="reviews-overview-heading" />
      <BreadcrumbBar items={[{ label: "首页", href: "/home" }, { label: copy.overviewTitle }]} />
      <header className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <p className="m-0 mb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.14em] text-[var(--accent-vermilion-ink)]">
            {copy.eyebrow}
          </p>
          <h1
            id="reviews-overview-heading"
            tabIndex={-1}
            className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.7rem,3vw,2.25rem)] leading-[1.28] font-normal tracking-[0.04em] outline-none"
          >
            {copy.overviewTitle}
          </h1>
          <p className="mt-2 mb-0 font-[family-name:var(--font-marginalia)] text-[0.95rem] text-[var(--ink-secondary)]">
            {copy.overviewLead}
          </p>
        </div>
        {(current.length > 0 || hasPast) && (
          <ReviewJump>
            {groups.map(
              ({ label, items }) =>
                items.length > 0 && (
                  <optgroup key={label} label={label}>
                    {items.map((item) => (
                      <option key={item.eventSlug} value={item.eventSlug}>
                        {[edition(item), item.eventTitle].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                  </optgroup>
                ),
            )}
          </ReviewJump>
        )}
      </header>
      <section
        id="current-reviews"
        tabIndex={-1}
        aria-labelledby="review-current-title"
        className={sectionClass}
      >
        <div className="flex items-baseline justify-between">
          <h2 id="review-current-title" className={headingClass}>
            {labels.currentReviewsLabel}
          </h2>
          <a
            href="#past-reviews"
            className="ps-tap-44 inline-flex items-center font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)] no-underline hover:underline"
          >
            {labels.pastReviewsLabel} ↓
          </a>
        </div>
        {current.length ? (
          <ol className="relative m-0 grid list-none border border-t-2 border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-5 py-1 outline outline-offset-4 outline-[var(--border-hair)] sm:px-7 lg:grid-cols-2 lg:gap-x-10">
            {current.map((item) => (
              <li
                key={item.eventSlug}
                className="min-w-0 border-[var(--border-hair)] not-first:border-t lg:even:border-l lg:even:pl-7 lg:[&:nth-child(2)]:border-t-0 lg:last:odd:col-span-2"
              >
                <Link
                  href={item.href}
                  className="group flex items-center justify-between gap-4 py-4 text-[var(--ink-primary)] no-underline sm:py-5"
                >
                  <span className="flex min-w-0 flex-col gap-2">
                    <span className="flex items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                      <ReviewIcon name="work-feather" size={20} />
                      {item.category === "powlshaw_main"
                        ? copy.groupMainEvents
                        : copy.groupSpecialEvents}
                      {edition(item) && (
                        <span className="text-[var(--ink-secondary)]">{edition(item)}</span>
                      )}
                    </span>
                    <span className="font-[family-name:var(--font-display-serif)] text-[1.35rem] leading-snug tracking-[0.04em] [overflow-wrap:anywhere] group-hover:text-[var(--accent-vermilion-ink)] sm:text-[1.55rem]">
                      {item.eventTitle}
                    </span>
                    <Counts item={item} />
                  </span>
                  <span
                    aria-hidden="true"
                    className="text-[var(--accent-vermilion-ink)] motion-safe:transition-transform motion-safe:group-hover:translate-x-1"
                  >
                    →
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        ) : (
          <p className="m-0 border border-dashed border-[var(--border-control)] p-6 text-center text-[var(--ink-secondary)]">
            {hasPast ? CURRENT_PERIOD_NOTICE : siteCopy.empty.reviewsOverview}
          </p>
        )}
      </section>
      <section
        id="past-reviews"
        tabIndex={-1}
        aria-labelledby="review-past-title"
        className={sectionClass}
      >
        <h2 id="review-past-title" className={headingClass}>
          {labels.pastReviewsLabel}
        </h2>
        {hasPast ? (
          <div
            className={
              "grid items-start gap-6 " +
              (pastMain.length && pastSpecial.length ? "lg:grid-cols-2" : "")
            }
          >
            <ArchiveGroup title={copy.groupMainEvents} items={pastMain} />
            <ArchiveGroup title={copy.groupSpecialEvents} items={pastSpecial} />
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-y border-[var(--border-hair)] py-5 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]">
            <span className="mr-auto">{labels.pastEmpty}</span>
            <Link className="ps-tap-44 inline-flex items-center" href="/powlshaw">
              {siteCopy.pages.powlshaw.title} ↗
            </Link>
            <Link className="ps-tap-44 inline-flex items-center" href="/events">
              {siteCopy.pages.events.title} ↗
            </Link>
          </div>
        )}
      </section>
    </div>
  );
}
