import type { EventNavigation } from "@/app/(editorial)/_lib/events-data";
import Link from "next/link";
import { boxHref } from "@/components/askbox/box-route";
import type { HomePageViewDto, LiteraryClockQuoteDto, SiteCopyCatalog } from "@powlshaw/contracts";
import { ArictiaButton } from "@/components/primitives/ArictiaButton";
import { EmptyState } from "@/components/primitives/EmptyState";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { Stamp } from "@/components/primitives/Stamp";
import { BulletinDetailRenderer } from "@/components/editorial/BulletinDetailRenderer";
import { extractBulletinHeaderMeta, formatShanghaiDate } from "@/lib/ui/bulletin-changelog";
import { PRIMARY_TOWER_PLATE } from "@/components/editorial/HomeVisualCatalog";
import { HomeEditionNumeral } from "@/components/editorial/HomeEditionNumeral";
import { HomeRecentCommentsList } from "@/components/editorial/HomeRecentCommentsList";
import { LiteraryClockWidget } from "@/components/editorial/LiteraryClockWidget";
import { P3_UI_COPY, SITE_COPY } from "@/config/site-copy";
import type { EXTENDED_COPY_SOURCES } from "@/config/copy-atlas";

interface ChronicleLink {
  readonly slug: string;
  readonly label: string;
  readonly href: string;
}

export interface MainChronicleYearRow {
  readonly year: number;
  readonly editions: readonly ChronicleLink[];
}

export interface SpecialActivityYearRow {
  readonly year: number;
  readonly activities: readonly ChronicleLink[];
}

export interface HomeEditorialExperienceProps {
  readonly data: HomePageViewDto;
  readonly navigation?: EventNavigation;
  readonly mainChronicleRows: readonly MainChronicleYearRow[];
  readonly specialActivityRows: readonly SpecialActivityYearRow[];
  readonly initialClockQuote: LiteraryClockQuoteDto | null;
  readonly siteCopy?: SiteCopyCatalog;
  readonly p3Copy?: (typeof EXTENDED_COPY_SOURCES)["p3"];
}

function formatBylineText(work: HomePageViewDto["recentWorks"][number]): string {
  if (work.bylines.kind === "anonymous") {
    return work.bylines.stageAliasCode;
  }
  return work.bylines.authors.map((a) => a.displayName).join("、");
}

function ChronicleRow({
  year,
  entries,
  tone = "core",
}: Readonly<{ year: number; entries: readonly ChronicleLink[]; tone?: "core" | "indigo" }>) {
  return (
    <li
      className={`relative grid grid-cols-[4.75rem_minmax(0,1fr)] items-baseline gap-x-3 border-b border-[var(--border-hair)] px-4 py-3 transition-colors last:border-b-0 sm:grid-cols-[4.75rem_minmax(0,1fr)_4.75rem] ${entries.length ? "ps-work-row hover:bg-[var(--bg-whisper)] focus-within:bg-[var(--bg-whisper)]" : ""}`}
    >
      <span className="w-[4.75rem] font-[family-name:var(--font-edition-numeral)] text-[1rem] text-[var(--ink-primary)] tabular-nums">
        {year}
      </span>
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 sm:justify-center sm:text-center">
        {entries.map((entry) => (
          <Link
            key={entry.slug}
            href={entry.href}
            data-tone={tone}
            className="ps-sweep-link font-[family-name:var(--font-body-serif)] text-[0.94rem] text-[var(--ink-primary)] no-underline"
          >
            {entry.label}
          </Link>
        ))}
      </div>
    </li>
  );
}

/*
 * Refactoring UI Workflow B Constraint Brief (Final Locked V6 `/home` + User Alignment):
 * - Exclusive Cover: H-02 custom hero slot if configured, defaulting to locked 3D Inverted Tokyo Tower
 *   (`α` Coaxial Vermilion + `L2` Viewport-Right Bleed + Extended Left Base Leg).
 * - Editable cover eyebrow (`copy.pages.home.mainEventEyebrow`, default `Fly Me to Moon`),
 *   Georgia 400 (`<= 9rem`) giant numeral with conditional `>= 1024px` `<ViewTransition>`,
 *   enhanced primary `ArictiaButton` (`阅读当期作品`) + two spine-underline actions (`评议区` / `提问箱`).
 * - Pure-whitespace Literary Clock (`LiteraryClockWidget`: site works only, ±15m match + random in-site fallback).
 * - Recent Works: 12 real DB published works, pure typography rows (zero track icons) + `motif_tag`, empty `暂无`.
 * - Separate main-edition and special-activity chronicles grouped by year.
 * - Native `<details>` accordion Bulletins (`暂无` empty state).
 */
export function HomeEditorialExperience({
  data,
  navigation = { main: "/powlshaw", special: "/events" },
  mainChronicleRows,
  specialActivityRows,
  initialClockQuote,
  siteCopy = SITE_COPY,
  p3Copy = P3_UI_COPY,
}: Readonly<HomeEditorialExperienceProps>) {
  const homeCopy = siteCopy.pages.home;
  const emptyCopy = siteCopy.empty;
  const p3 = p3Copy.home;

  const { cover, recentWorks, recentComments = [], bulletins } = data;
  const sourceLabelMap = {
    work: p3.recentCommentsSourceWork,
    salon: p3.recentCommentsSourceSalon,
    review: p3.recentCommentsSourceReview,
  } as const;
  const coverEyebrow =
    cover.kind === "offseason_archive"
      ? homeCopy.offseasonEyebrow
      : cover.kind === "special_event"
        ? homeCopy.specialEventEyebrow
        : homeCopy.mainEventEyebrow;
  const coverNumeral = cover.kind === "main_event" ? cover.numeral : "10";
  const coverTitle = homeCopy.offseasonTitle;
  const renderedCoverTitle = coverTitle.startsWith("破晓·") ? (
    <>
      <span className="whitespace-nowrap">破晓·</span>
      {coverTitle.slice("破晓·".length)}
    </>
  ) : (
    coverTitle
  );
  const directoryHref = cover.kind === "special_event" ? navigation.special : navigation.main;
  const reviewsHref = cover.eventSlug
    ? `/reviews/${encodeURIComponent(cover.eventSlug)}`
    : "/reviews";
  const askboxHref = boxHref({ event: cover.eventSlug ?? undefined });

  return (
    <div className="ps-home-spire-scope relative -mt-[var(--spacing-1)] flex flex-col">
      <RouteHeadingFocus targetId="home-issue-title" />

      {/* ══════════════════════════════════════════════════════════════════════
          UPPER STAGE: Hero Cover (H-02 / Locked 3D Inverted Tokyo Tower) +
          Pure-Whitespace Literary Clock + Recent Works
          ══════════════════════════════════════════════════════════════════════ */}
      <div className="relative">
        {cover.heroImagePath ? (
          <figure
            aria-label={coverTitle}
            className="pointer-events-none absolute top-0 -right-[20px] z-[5] block w-[70.2vw] max-w-[339px] select-none sm:-right-[24px] sm:w-[60.2vw] sm:max-w-[552px]"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={cover.heroImagePath}
              alt={coverTitle}
              fetchPriority="high"
              decoding="async"
              className="block h-auto w-full object-contain"
            />
          </figure>
        ) : (
          <figure
            aria-label="倒悬东京塔视觉主图"
            className="pointer-events-none absolute top-0 -right-[20px] z-[5] block w-[70.2vw] max-w-[339px] select-none sm:-right-[24px] sm:w-[60.2vw] sm:max-w-[552px]"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={PRIMARY_TOWER_PLATE.daySrc}
              srcSet={`${PRIMARY_TOWER_PLATE.daySrc1x} 908w, ${PRIMARY_TOWER_PLATE.daySrc} 1816w, ${PRIMARY_TOWER_PLATE.daySrc3x} 2724w, ${PRIMARY_TOWER_PLATE.daySrc4x} 3632w`}
              sizes="(max-width: 639px) 70.2vw, (max-width: 1023px) 60.2vw, min(940px, 66vw)"
              width={PRIMARY_TOWER_PLATE.width}
              height={PRIMARY_TOWER_PLATE.height}
              alt="破晓倒悬东京塔"
              fetchPriority="high"
              decoding="async"
              className="ps-mode-day block h-auto w-full"
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={PRIMARY_TOWER_PLATE.nightSrc}
              srcSet={`${PRIMARY_TOWER_PLATE.nightSrc1x} 908w, ${PRIMARY_TOWER_PLATE.nightSrc} 1816w, ${PRIMARY_TOWER_PLATE.nightSrc3x} 2724w, ${PRIMARY_TOWER_PLATE.nightSrc4x} 3632w`}
              sizes="(max-width: 639px) 70.2vw, (max-width: 1023px) 60.2vw, min(940px, 66vw)"
              width={PRIMARY_TOWER_PLATE.width}
              height={PRIMARY_TOWER_PLATE.height}
              alt="破晓倒悬东京塔（夜间窑红版）"
              fetchPriority="low"
              decoding="async"
              className="ps-mode-night block h-auto w-full"
            />
          </figure>
        )}

        {/* 1. HERO · 本期排印封面 */}
        <section
          aria-labelledby="home-issue-title"
          className="relative z-[10] flex min-h-[clamp(260px,38vh,340px)] flex-col justify-between pt-[clamp(2.6rem,6vh,4.4rem)] pb-6 sm:min-h-[clamp(390px,52vh,520px)] sm:pb-7"
        >
          <div className="max-w-[68%] sm:max-w-[56%] lg:max-w-[52%]">
            {/* Editable Current Activity / Issue Eyebrow */}
            <p className="m-0 mb-2 flex flex-wrap items-center gap-2 font-[family-name:var(--font-body-serif)] text-[1.06rem] font-normal tracking-[0.12em] text-[var(--accent-vermilion-ink)] sm:text-[1.15rem]">
              <span className="text-balance">{coverEyebrow}</span>
            </p>

            {/* Giant Edition Numeral (`Georgia / Newsreader 400`, cap 9rem, conditional `>= 1024px` `<ViewTransition>`) */}
            <HomeEditionNumeral numeral={coverNumeral} />

            {/* Issue Main Title */}
            <div className="mt-4 max-w-[34rem]">
              <h1
                id="home-issue-title"
                tabIndex={-1}
                className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.65rem,2.8vw,2.25rem)] leading-[1.3] font-normal tracking-[0.03em] text-balance text-[var(--ink-primary)] outline-none"
              >
                {renderedCoverTitle}
              </h1>

              {/* Keywords (hidden cleanly when DB event has no keywords) */}
              {cover.keywords.length > 0 ? (
                <div className="mt-5 flex flex-wrap items-baseline gap-x-4 gap-y-1.5 border-t border-[var(--border-hair)] pt-3">
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
                    {homeCopy.keywordsLabel}
                  </span>
                  <span className="font-[family-name:var(--font-display-serif)] text-[0.94rem] tracking-[0.06em] text-[var(--ink-primary)]">
                    {cover.keywords.map((kw, idx) => (
                      <span key={kw}>
                        {idx > 0 ? (
                          <span aria-hidden="true" className="mx-1.5 text-[var(--ink-muted)]">
                            /
                          </span>
                        ) : null}
                        {p3.coverKeywordAliases[kw] ?? kw}
                      </span>
                    ))}
                  </span>
                </div>
              ) : null}

              {/* Enhanced Primary Ritual CTA + Two Spine-Underline Secondary Actions */}
              <div className="mt-7 flex flex-wrap items-center gap-x-7 gap-y-3 pl-[6px]">
                <ArictiaButton href={directoryHref} leadingGlyph="✥">
                  {homeCopy.enterDirectoryLink}
                </ArictiaButton>
                <div className="ml-4 flex flex-wrap items-center gap-x-7 gap-y-2 sm:ml-6">
                  <Link href={reviewsHref} className="ps-spine-action">
                    <span>{homeCopy.enterReviewsLink}</span>
                    <span aria-hidden="true" className="ps-spine-action__arrow">
                      →
                    </span>
                  </Link>
                  <Link href={askboxHref} className="ps-spine-action">
                    <span>{homeCopy.enterAskboxLink}</span>
                    <span aria-hidden="true" className="ps-spine-action__arrow">
                      →
                    </span>
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 2. LITERARY CLOCK · 纯净留白无标签文学时钟 */}
        <LiteraryClockWidget initialQuote={initialClockQuote} />

        {/* 3. RECENT WORKS · 近期新作 */}
        <section aria-labelledby="home-recent-heading" className="relative z-[10] pt-2">
          <div aria-hidden="true" className="ps-pierced-rule-2px w-full" />
          <div className="ps-home-track pt-[var(--spacing-h)]">
            <div className="flex items-baseline justify-between gap-4">
              <h2
                id="home-recent-heading"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] leading-none font-normal tracking-[0.12em] text-[var(--ink-primary)]"
              >
                {homeCopy.recentWorksEyebrow}
              </h2>
              <Link href="/search" className="ps-spine-action">
                <span>{homeCopy.viewAllWorksLink}</span>
                <span aria-hidden="true" className="ps-spine-action__arrow">
                  →
                </span>
              </Link>
            </div>

            {recentWorks.length === 0 ? (
              <div className="mt-4">
                <EmptyState message={emptyCopy.homeRecentWorks} />
              </div>
            ) : (
              <div className="mt-4 border border-[var(--border-hair)] bg-[var(--bg-sheet)] shadow-[var(--shadow-sheet-subtle)]">
                {recentWorks.map((work, idx) => {
                  const bylineText = formatBylineText(work);
                  const motifTag = work.motifTag.trim();
                  return (
                    <div
                      key={work.slug}
                      className={
                        idx < recentWorks.length - 1 ? "border-b border-[var(--row-rule-l3)]" : ""
                      }
                    >
                      <Link
                        href={`/works/${encodeURIComponent(work.slug)}`}
                        className="ps-work-row group relative grid min-h-[48px] grid-cols-[2.5rem_minmax(0,1fr)] content-center items-baseline gap-y-1 px-4 py-2.5 text-[var(--ink-primary)] no-underline transition-colors duration-[120ms] hover:bg-[var(--bg-whisper)] sm:grid-cols-[8.5rem_minmax(0,1fr)_8.5rem] sm:gap-x-4"
                      >
                        <span className="w-[2.5rem] font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums sm:col-start-1 sm:row-start-1">
                          {work.indexLabel}
                        </span>
                        <div className="flex min-w-0 items-baseline gap-3 sm:contents">
                          <span className="min-w-0 truncate font-[family-name:var(--font-display-serif)] text-[1rem] tracking-[0.02em] text-[var(--ink-primary)] sm:col-start-2 sm:row-start-1 sm:w-fit sm:justify-self-center sm:text-center">
                            <span className="ps-work-row-title">{work.title}</span>
                          </span>
                          {work.isFinalist ? (
                            <Stamp
                              variant="finalist"
                              className="shrink-0 whitespace-nowrap sm:col-start-1 sm:row-start-1 sm:ml-[2.5rem] sm:justify-self-start"
                            />
                          ) : null}
                        </div>

                        <div className="col-start-2 flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 [overflow-wrap:anywhere] sm:col-start-3 sm:row-start-1 sm:justify-end sm:text-right">
                          {motifTag.length > 0 && motifTag !== work.title ? (
                            <span className="font-[family-name:var(--font-marginalia)] text-[0.84rem] text-[var(--ink-muted)]">
                              {motifTag}
                            </span>
                          ) : null}
                          {bylineText ? (
                            <span className="ml-auto text-right font-[family-name:var(--font-body-serif)] text-[0.875rem] text-[var(--ink-secondary)] sm:ml-0">
                              {bylineText}
                            </span>
                          ) : null}
                          <span className="hidden shrink-0 items-baseline gap-0.5 text-[var(--ink-muted)] sm:inline-flex">
                            <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                              {work.wordCount.toLocaleString("en-US")}
                            </span>
                            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium">
                              字
                            </span>
                          </span>
                        </div>
                      </Link>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Lower Stage: natural DOM reading order (chronicles -> bulletins -> recent comments)
          keeps all three pure-white work archives contiguous on `< 1024px` and fixes desktop
          Tab order, while placing Recent Comments sticky in the right rail under the spire at `>= 1024px`. */}
      <div className="relative z-[10] mt-14 grid grid-cols-1 gap-y-12 lg:grid-cols-[minmax(0,1fr)_calc(var(--track-mr)-1.5rem)] lg:items-start lg:gap-x-6">
        <div className="min-w-0 space-y-14">
          <section aria-labelledby="home-chronicle-heading">
            <div className="border-t-2 border-[var(--ink-primary)] pt-[var(--spacing-h)]">
              <div className="flex min-h-[44px] flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <h2
                  id="home-chronicle-heading"
                  className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] leading-none font-normal tracking-[0.12em] text-[var(--ink-primary)]"
                >
                  {homeCopy.chronicleEyebrow}
                </h2>
                <Link href={navigation.main} className="ps-spine-action ps-tap-44">
                  <span>{p3.chronicleAllMainLink}</span>
                  <span aria-hidden="true" className="ps-spine-action__arrow">
                    →
                  </span>
                </Link>
              </div>

              <ul className="m-0 mt-4 list-none border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-0 shadow-[var(--shadow-sheet-subtle)]">
                {mainChronicleRows.map((row) => (
                  <ChronicleRow key={row.year} year={row.year} entries={row.editions} />
                ))}
              </ul>
            </div>
          </section>

          <section aria-labelledby="home-activities-heading">
            <div className="border-t-2 border-[var(--ink-primary)] pt-[var(--spacing-h)]">
              <div className="flex min-h-[44px] flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <h2
                  id="home-activities-heading"
                  className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] leading-none font-normal tracking-[0.12em] text-[var(--ink-primary)]"
                >
                  {homeCopy.chronicleSpecialLabel}
                </h2>
                <Link href={navigation.special} className="ps-spine-action ps-tap-44">
                  <span>{p3.chronicleAllEventsLink}</span>
                  <span aria-hidden="true" className="ps-spine-action__arrow">
                    →
                  </span>
                </Link>
              </div>

              <div className="mt-4 border border-[var(--border-hair)] bg-[var(--bg-sheet)] shadow-[var(--shadow-sheet-subtle)]">
                <ul className="m-0 list-none p-0">
                  {specialActivityRows.map((row) => (
                    <ChronicleRow key={row.year} year={row.year} entries={row.activities} />
                  ))}
                </ul>
              </div>
            </div>
          </section>

          {/* 5. BULLETINS · 公告（B2 + B2-H2 置顶独立首卡 + 其余简行 + 版本时间轴差分） */}
          <section aria-labelledby="home-bulletins-heading">
            <div className="border-t-2 border-[var(--ink-primary)] pt-[var(--spacing-h)]">
              <div className="flex min-h-[44px] flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <h2
                  id="home-bulletins-heading"
                  className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] leading-none font-normal tracking-[0.12em] text-[var(--ink-primary)]"
                >
                  {homeCopy.bulletinsEyebrow}
                </h2>
                <Link href="/bulletins" className="ps-spine-action ps-tap-44">
                  <span>{p3.bulletinsViewAllLink}</span>
                  <span aria-hidden="true" className="ps-spine-action__arrow">
                    →
                  </span>
                </Link>
              </div>

              {bulletins.length === 0 ? (
                <div className="mt-4">
                  <EmptyState message={emptyCopy.homeBulletins} />
                </div>
              ) : (
                (() => {
                  const pinnedBulletins = bulletins.filter((item) => item.isPinned);
                  const regularBulletins = bulletins.filter((item) => !item.isPinned);

                  return (
                    <div className="mt-4 space-y-3">
                      {pinnedBulletins.map((item, pIdx) => {
                        const dateLabel = formatShanghaiDate(item.publishedAt);
                        const itemKey = `pinned-${item.publishedAt}-${pIdx}`;
                        const { latestVersion, cleanSummaryHtml } = extractBulletinHeaderMeta(
                          item.bodyHtml,
                          item.detailHtml,
                        );

                        if (!item.detailHtml) {
                          return (
                            <div
                              key={itemKey}
                              className="ps-bulletin-card ps-bulletin-card--pinned flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-4 py-3"
                            >
                              <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                                <span className="shrink-0 border border-[var(--accent-vermilion)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium text-[var(--accent-vermilion-ink)]">
                                  {homeCopy.bulletinPinnedBadge}
                                </span>
                                <div
                                  className="font-[family-name:var(--font-display-serif)] text-[0.96rem] text-[var(--ink-primary)] [&_p]:m-0 [&_p]:inline"
                                  dangerouslySetInnerHTML={{ __html: cleanSummaryHtml }}
                                />
                              </div>
                              <div className="flex shrink-0 items-center gap-2 font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                                {latestVersion ? (
                                  <span className="font-semibold text-[var(--accent-vermilion-ink)]">
                                    {latestVersion}
                                  </span>
                                ) : null}
                                <span className="text-[var(--ink-muted)]">{dateLabel}</span>
                              </div>
                            </div>
                          );
                        }

                        return (
                          <div key={itemKey} className="ps-bulletin-card ps-bulletin-card--pinned">
                            <details className="ps-bulletin-item">
                              <summary className="ps-bulletin-summary">
                                <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                                  <span className="shrink-0 border border-[var(--accent-vermilion)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium text-[var(--accent-vermilion-ink)]">
                                    {homeCopy.bulletinPinnedBadge}
                                  </span>
                                  <span
                                    className="font-[family-name:var(--font-display-serif)] text-[0.96rem] text-[var(--ink-primary)] [&_p]:m-0 [&_p]:inline"
                                    dangerouslySetInnerHTML={{ __html: cleanSummaryHtml }}
                                  />
                                </div>
                                <div className="flex shrink-0 items-center gap-2.5">
                                  {latestVersion ? (
                                    <span className="font-[family-name:var(--font-mono)] text-[12px] font-semibold text-[var(--accent-vermilion-ink)] tabular-nums">
                                      {latestVersion}
                                    </span>
                                  ) : null}
                                  <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                                    {dateLabel}
                                  </span>
                                  <span className="ps-bulletin-chevron" aria-hidden="true" />
                                </div>
                              </summary>
                              <div className="border-t border-[var(--row-rule-l3)]">
                                <BulletinDetailRenderer
                                  detailHtml={item.detailHtml}
                                  latestBadge={p3.bulletinLatestBadge}
                                  maxInitialVersions={2}
                                  moreVersionsHref="/bulletins#site-changelog"
                                  moreVersionsLabel={p3.bulletinMoreVersionsLink}
                                />
                              </div>
                            </details>
                          </div>
                        );
                      })}

                      {regularBulletins.length > 0 ? (
                        <div className="ps-bulletin-card">
                          {regularBulletins.map((item, bIdx) => {
                            const dateLabel = formatShanghaiDate(item.publishedAt);
                            const itemKey = `regular-${item.publishedAt}-${bIdx}`;
                            const { latestVersion, cleanSummaryHtml } = extractBulletinHeaderMeta(
                              item.bodyHtml,
                              item.detailHtml,
                            );

                            if (!item.detailHtml) {
                              return (
                                <div
                                  key={itemKey}
                                  className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-[var(--row-rule-l3)] px-4 py-3 last:border-b-0"
                                >
                                  <div className="flex min-w-0 items-baseline gap-3">
                                    <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                                      {dateLabel}
                                    </span>
                                    <div
                                      className="font-[family-name:var(--font-body-serif)] text-[0.94rem] text-[var(--ink-primary)] [&_p]:m-0"
                                      dangerouslySetInnerHTML={{ __html: cleanSummaryHtml }}
                                    />
                                  </div>
                                  {latestVersion ? (
                                    <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-secondary)] tabular-nums">
                                      {latestVersion}
                                    </span>
                                  ) : null}
                                </div>
                              );
                            }

                            return (
                              <details key={itemKey} className="ps-bulletin-item">
                                <summary className="ps-bulletin-summary">
                                  <div className="flex min-w-0 items-baseline gap-3">
                                    <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                                      {dateLabel}
                                    </span>
                                    <span
                                      className="font-[family-name:var(--font-body-serif)] text-[0.94rem] text-[var(--ink-primary)] [&_p]:m-0 [&_p]:inline"
                                      dangerouslySetInnerHTML={{ __html: cleanSummaryHtml }}
                                    />
                                  </div>
                                  <div className="flex shrink-0 items-center gap-2.5">
                                    {latestVersion ? (
                                      <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-secondary)] tabular-nums">
                                        {latestVersion}
                                      </span>
                                    ) : null}
                                    <span className="ps-bulletin-chevron" aria-hidden="true" />
                                  </div>
                                </summary>
                                <div className="border-t border-[var(--row-rule-l3)]">
                                  <BulletinDetailRenderer
                                    detailHtml={item.detailHtml}
                                    latestBadge={p3.bulletinLatestBadge}
                                    maxInitialVersions={2}
                                    moreVersionsHref="/bulletins"
                                    moreVersionsLabel={p3.bulletinMoreVersionsLink}
                                  />
                                </div>
                              </details>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })()
              )}
            </div>
          </section>
        </div>

        <aside
          aria-labelledby="home-recent-comments-heading"
          className="min-w-0 lg:sticky lg:top-[calc(var(--shell-visible-h)+1.5rem)] lg:max-h-[calc(100dvh-var(--shell-visible-h)-2.5rem)] lg:overflow-y-auto lg:overscroll-contain lg:[scrollbar-width:thin]"
        >
          <div className="border-t-2 border-[var(--ink-primary)] pt-[var(--spacing-h)]">
            <div className="flex min-h-[44px] flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <h2
                id="home-recent-comments-heading"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] leading-none font-normal tracking-[0.12em] text-[var(--ink-primary)]"
              >
                {p3.recentCommentsEyebrow}
              </h2>
            </div>

            {recentComments.length === 0 ? (
              <div className="mt-4">
                <EmptyState message={p3.recentCommentsEmpty} />
              </div>
            ) : (
              <HomeRecentCommentsList
                items={recentComments}
                sourceLabels={sourceLabelMap}
                expandTemplate={p3.recentCommentsExpandTemplate}
                collapseLabel={p3.recentCommentsCollapseLabel}
              />
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
