"use client";

/**
 * Refactoring UI Workflow B Constraint Brief (`05 §3.1`, `D69`, `D71`, `D73`, `D74`, `D75`, Phase B pure-typography lock):
 * - Primary content: Continuous single-event anthology, with stage headings and archival genre subheadings.
 * - Secondary content: Desktop `>= 1024px` sticky vertical 7-slot `CycleWheel` (zero header above wheel, `1px dashed` seam, `↑/↓` keyboard); `< 1024px` independent horizontal `EditionStrip` (`>= 44×44px` hit targets); volume quick actions (`当届评议 ↗` / `整卷加入订书机` / `当届创作谈提问箱`).
 * - Tertiary content: Generation evolution note, offline keywords, optional `talkSummaryThreadId` Creator Talk summary link, archived errata footer, inline `#askbox` `WashiAskbox`.
 * - Tokens: `--bg-page`, `--bg-sheet`, `--bg-whisper`, `--accent-vermilion`, `--accent-vermilion-ink`, `--border-hair`, `--border-control`.
 */

import { useState } from "react";
import Link from "next/link";
import type { EventCategory, EventStatus, SiteCopyCatalog } from "@powlshaw/contracts";
import { getOriginalWorkSlugs } from "@powlshaw/contracts";
import type { EventPublicAskboxEntry } from "@/app/(editorial)/_lib/events-data";
import { WashiAskbox, type WashiAskboxWorkOption } from "@/components/askbox/WashiAskbox";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { WorkIndexRow } from "@/components/editorial/WorkIndexRow";
import {
  ArictiaButton,
  CycleWheel,
  Stamp,
  EditionStrip,
  EmptyState,
  Icon,
  RouteHeadingFocus,
  SectionRule,
  StatusNotice,
  TowerPlate,
  type CycleWheelItem,
} from "@/components/primitives";
import { EVENT_COPY } from "@/config/event-copy";
import { formatSiteCopy, P4_UI_COPY, SITE_COPY } from "@/config/site-copy";
import { useBinderyBasket } from "@/lib/ui/bindery-basket";
import type { EventVolumeViewDto, WorkIndexListEntryDto } from "@powlshaw/contracts";

export interface EventVolumeClientProps {
  readonly category: EventCategory;
  readonly volume: EventVolumeViewDto;
  readonly wheelItems: readonly CycleWheelItem[];
  readonly activeWheelId: string;
  readonly anthologySlugs: readonly string[];
  readonly askboxItems: readonly EventPublicAskboxEntry[];
  readonly workOptions: readonly WashiAskboxWorkOption[];
  readonly isBlindImmediate: boolean;
  readonly focusViewTransitionName?: string | undefined;
  readonly siteCopy?: SiteCopyCatalog;
  /**
   * `"current"` renders `/events/current` and `/powlshaw/current`:
   * a single live event drops the archive switcher entirely, while multiple live
   * events keep the existing two responsive controls.
   */
  readonly periodScope?: "archive" | "current";
}

function statusBadgeLabel(
  status: EventStatus,
  eventsCopy: SiteCopyCatalog["pages"]["events"],
): string {
  switch (status) {
    case "prep":
      return eventsCopy.statusPrep;
    case "writing":
      return eventsCopy.statusWriting;
    case "review":
      return eventsCopy.statusReview;
    case "talk":
      return eventsCopy.statusTalk;
    case "archived":
      return eventsCopy.statusArchived;
  }
}

function mainEditionRuleNote(
  editionNumber: number | null,
  powlshawCopy: SiteCopyCatalog["pages"]["powlshaw"],
): string | null {
  if (editionNumber === null) return null;
  if (editionNumber <= 3) return powlshawCopy.ruleGen1To3;
  if (editionNumber === 4) return powlshawCopy.ruleGen4;
  if (editionNumber <= 9) return powlshawCopy.ruleGen5Plus;
  return powlshawCopy.ruleGen10Plus;
}

type Track = EventVolumeViewDto["sections"][number];

function activeCount(entries: readonly WorkIndexListEntryDto[]) {
  return entries.filter((entry) => !("withdrawn" in entry && entry.withdrawn)).length;
}
function groupStages(sections: readonly Track[], main: boolean, edition: number | null) {
  const groups = new Map<
    string,
    {
      title: string;
      tracks: { section: Track; subtitle: string | null }[];
      count: number;
      friendship: boolean;
    }
  >();
  for (const section of sections) {
    if (!section.entries.length) continue;
    const cut = main ? section.title.indexOf("·") : -1;
    const title = cut > 0 ? section.title.slice(0, cut).trim() : section.title;
    const friendship = main && title === P4_UI_COPY.events.friendship;
    const subtitle =
      cut > 0
        ? (edition === 1 && P4_UI_COPY.events.firstEditionRoundNotes[section.title]) ||
          section.title.slice(cut + 1).trim()
        : null;
    const key = cut > 0 ? `stage:${title}` : section.sectionKey;
    const group = groups.get(key) ?? {
      title: friendship && edition === 5 ? P4_UI_COPY.events.fifthFriendship : title,
      tracks: [],
      count: 0,
      friendship,
    };
    group.tracks.push({ section, subtitle });
    group.count += activeCount(section.entries);
    groups.set(key, group);
  }
  // Preserve the source order within each set; the friendship appendix alone moves.
  return [...groups.values()].sort((a, b) => Number(a.friendship) - Number(b.friendship));
}

function ActivityDirectory({
  label,
  items,
  activeId,
  mode = "activities",
}: {
  items: readonly CycleWheelItem[];
  activeId: string;
  label: string;
  mode?: "activities" | "editions";
}) {
  if (mode === "editions") {
    return (
      <details className="mt-3 pt-1">
        <summary className="w-fit cursor-pointer py-3 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)] [@media(pointer:coarse)]:min-h-[44px]">
          {label}
        </summary>
        <nav aria-label={label} className="flex flex-wrap items-baseline gap-x-5 gap-y-1 py-2">
          {items.map((item) => (
            <Link
              key={item.id}
              aria-current={item.id === activeId ? "page" : undefined}
              href={item.href}
              className={`inline-flex min-h-[44px] items-center font-[family-name:var(--font-edition-numeral)] text-[15px] tabular-nums no-underline underline-offset-4 ${
                item.id === activeId
                  ? "text-[var(--accent-vermilion-ink)] underline"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
              }`}
            >
              {item.label}
            </Link>
          ))}
        </nav>
      </details>
    );
  }
  const editions = new Map<number | undefined, CycleWheelItem[]>();
  for (const item of items) {
    const group = editions.get(item.editionNumber) ?? [];
    group.push(item);
    editions.set(item.editionNumber, group);
  }
  if (!editions.size) return null;
  return (
    <details className="mt-3 pt-1">
      <summary className="w-fit cursor-pointer py-3 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)] [@media(pointer:coarse)]:min-h-[44px]">
        {label}
      </summary>
      <nav aria-label={label} className="divide-y divide-[var(--border-hair)]">
        {[...editions].map(([edition, entries]) => (
          <div key={edition ?? "other"} className="grid gap-x-5 py-2 sm:grid-cols-[5rem_1fr]">
            <h3 className="m-0 py-2 font-[family-name:var(--font-display-serif)] text-[15px] font-normal">
              {edition === undefined
                ? P4_UI_COPY.events.unnumberedEdition
                : formatSiteCopy(P4_UI_COPY.events.editionBadge, { n: edition })}
            </h3>
            <ul className="m-0 flex list-none flex-wrap items-baseline gap-x-4 p-0">
              {entries.map((item) => (
                <li key={item.id}>
                  <Link
                    aria-current={item.id === activeId ? "page" : undefined}
                    href={item.href}
                    className="ps-tap-44 inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)] underline decoration-[var(--border-control)] underline-offset-4"
                  >
                    {item.title ?? item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
    </details>
  );
}

interface VolumeEntryGroup {
  readonly key: string;
  readonly label: string | null;
  readonly entries: readonly WorkIndexListEntryDto[];
  readonly startIndex: number;
  readonly renumber: boolean;
}

/**
 * Exchange-writing volumes keep one track but two lists: the handed-over
 * originals first (numbered continuously), then the activity drafts.
 */
function splitVolumeGroups(
  entries: readonly WorkIndexListEntryDto[],
  originalSlugs: ReadonlySet<string>,
  labels: { readonly originals: string; readonly drafts: string },
): readonly VolumeEntryGroup[] {
  if (originalSlugs.size === 0)
    return [{ key: "all", label: null, entries, startIndex: 0, renumber: false }];
  const originals = entries.filter((entry) => !("kind" in entry) && originalSlugs.has(entry.slug));
  const drafts = entries.filter((entry) => "kind" in entry || !originalSlugs.has(entry.slug));
  if (originals.length === 0 || drafts.length === 0) {
    return [{ key: "all", label: null, entries, startIndex: 0, renumber: false }];
  }
  return [
    {
      key: "originals",
      label: labels.originals,
      entries: originals,
      startIndex: 0,
      renumber: true,
    },
    {
      key: "drafts",
      label: labels.drafts,
      entries: drafts,
      startIndex: originals.length,
      renumber: true,
    },
  ];
}

function renderManifestoParagraphs(markdown: string): readonly string[] {
  return markdown
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function EventVolumeClient({
  category,
  volume,
  wheelItems,
  activeWheelId,
  anthologySlugs,
  askboxItems,
  workOptions,
  isBlindImmediate,
  focusViewTransitionName,
  siteCopy = SITE_COPY,
  periodScope = "archive",
}: Readonly<EventVolumeClientProps>) {
  const powlshawCopy = siteCopy.pages.powlshaw;
  const eventsCopy = siteCopy.pages.events;
  const workCopy = siteCopy.pages.work;
  const p4Copy = P4_UI_COPY.events;
  const basket = useBinderyBasket();
  const [basketNotice, setBasketNotice] = useState<{
    variant: "success" | "info";
    text: string;
  } | null>(null);

  const isMain = category === "powlshaw_main";
  const wheelMode = isMain ? "edition" : "season";
  const wheelAriaLabel = isMain ? powlshawCopy.wheelAriaLabel : eventsCopy.wheelAriaLabel;
  const isCurrentPeriod = periodScope === "current";
  // A single live event has nothing to switch between; multiple live events keep
  // the same desktop wheel + mobile strip pair as the archive.
  const showPeriodSwitcher = !isCurrentPeriod || wheelItems.length > 1;
  const switcherClass = "[&_a]:min-h-[44px] [&_a]:min-w-[44px] motion-reduce:[&_a]:transition-none";
  const activeWheelItem = wheelItems.find((item) => item.id === activeWheelId);
  const { event, sections, keywords, reviewsHref, reviewCount } = volume;

  const totalVisibleWorks = sections.reduce(
    (sum, sec) =>
      sum + sec.entries.filter((entry) => !("kind" in entry) && !entry.withdrawn).length,
    0,
  );
  const hasAnyEntries = sections.some((sec) => sec.entries.length > 0);
  const ruleNote = isMain ? mainEditionRuleNote(event.editionNumber, powlshawCopy) : null;
  const manifestoParagraphs = renderManifestoParagraphs(event.manifestoMarkdown);

  const handleAddWholeVolume = () => {
    if (anthologySlugs.length === 0) {
      setBasketNotice({ variant: "info", text: p4Copy.volumeBasketEmptyNotice });
      return;
    }
    const addedCount = basket.addMany(anthologySlugs);
    setBasketNotice({
      variant: "success",
      text: formatSiteCopy(p4Copy.volumeAddedToBasketTemplate, {
        count: addedCount > 0 ? addedCount : anthologySlugs.length,
      }),
    });
  };

  const stages = groupStages(sections, isMain, event.editionNumber);

  const originalSlugSet = new Set(getOriginalWorkSlugs(event.slug));
  const splitEntries = (entries: readonly WorkIndexListEntryDto[]) =>
    splitVolumeGroups(entries, originalSlugSet, {
      originals: p4Copy.groupOriginalsLabel,
      drafts: p4Copy.groupDraftsLabel,
    });

  return (
    <div data-zone="core" className="mx-auto flex w-full min-w-0 max-w-[1120px] flex-col gap-6">
      <RouteHeadingFocus targetId="event-volume-heading" />

      <BreadcrumbBar
        items={[
          { label: "首页", href: "/home" },
          {
            label: isCurrentPeriod
              ? isMain
                ? p4Copy.currentPeriodPowlshawTitle
                : p4Copy.currentPeriodEventsTitle
              : isMain
                ? powlshawCopy.title
                : eventsCopy.title,
            href: (isMain ? "/powlshaw" : "/events") + (isCurrentPeriod ? "/current" : ""),
          },
          { label: event.title },
        ]}
      />

      {/* `< 1024px` Independent Horizontal Scrollable EditionStrip (unmounts cleanly on desktop) */}
      {showPeriodSwitcher ? (
        <EditionStrip
          items={wheelItems}
          activeId={activeWheelId}
          mode={wheelMode}
          ariaLabel={wheelAriaLabel}
          className={switcherClass}
        />
      ) : null}

      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
        {/* `>= 1024px` Left 3 Cols Sticky Vertical 7-Slot CycleWheel (zero header above wheel) */}
        {showPeriodSwitcher ? (
          <div className="hidden lg:sticky lg:top-[calc(var(--shell-total-h)+2rem)] lg:col-span-3 lg:block lg:self-start">
            <CycleWheel
              items={wheelItems}
              activeId={activeWheelId}
              mode={wheelMode}
              ariaLabel={wheelAriaLabel}
              className={switcherClass}
              focusViewTransitionName={focusViewTransitionName}
            />
          </div>
        ) : activeWheelItem ? (
          <div
            aria-label={activeWheelItem.ariaLabel}
            className={`flex min-h-[44px] min-w-[44px] items-start text-[44px] font-semibold leading-[0.88] text-[var(--accent-vermilion)] lg:sticky lg:top-[calc(var(--shell-total-h)+2rem)] lg:col-span-3 lg:pt-8 lg:text-[108px] ${isMain ? "font-[family-name:var(--font-en)] tabular-nums" : "font-[family-name:var(--font-display-serif)]"}`}
          >
            {activeWheelItem.label}
            {activeWheelItem.sup ? (
              <sup className="relative top-0 ml-1 font-[family-name:var(--font-edition-numeral)] text-[14px] font-medium leading-none lg:text-[24px]">
                {activeWheelItem.sup}
              </sup>
            ) : null}
          </div>
        ) : null}

        {/* Right 9 Cols Elevated Pure-White Continuous Anthology Sheet (`2px` vermilion or special-event palette top rule) */}
        <article className="relative min-w-0 overflow-x-clip border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-5 py-7 sm:px-9 sm:py-10 lg:col-span-9">
          {/* Subtle Controlled 5-Tone Inverted Tokyo Tower Plate (optional visual emblem) */}
          {isCurrentPeriod ? (
            <TowerPlate
              tone={event.emblemAssetKey ?? "vermilion"}
              size="masthead"
              placement="overhang"
              className="opacity-20"
            />
          ) : null}

          {/* Volume Masthead */}
          <header
            className={`relative z-[2] border-b border-[var(--border-hair)] pb-6 ${
              isCurrentPeriod ? "pr-[7.25rem] sm:pr-[9rem] lg:pr-[10.5rem]" : ""
            }`.trim()}
          >
            <div className="mb-2 flex flex-wrap items-center gap-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
              <span className="tracking-[0.14em] text-[var(--accent-vermilion-ink)]">
                {isMain ? powlshawCopy.eyebrow : eventsCopy.eyebrow}
              </span>
              <span aria-hidden="true" className="text-[var(--ink-muted)]">
                ·
              </span>
              <Stamp variant={isCurrentPeriod ? "vermilion-ink" : "ink"}>
                {isCurrentPeriod ? EVENT_COPY.live : statusBadgeLabel(event.status, eventsCopy)}
              </Stamp>
              {event.roundCode ? (
                <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                  {event.roundCode}
                </span>
              ) : null}
            </div>

            <h1
              id="event-volume-heading"
              tabIndex={-1}
              className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.6rem,3vw,2.25rem)] leading-[1.28] font-normal tracking-[0.03em] text-[var(--ink-primary)] outline-none"
            >
              {event.title}
            </h1>

            {/* Always rendered so the vertical rhythm matches the main edition, whose
                rule note may be a zero-width space. */}
            <p
              aria-hidden={ruleNote ? undefined : true}
              className="mt-2.5 mb-0 font-[family-name:var(--font-marginalia)] text-[0.94rem] leading-[1.7] text-[var(--ink-secondary)]"
            >
              {ruleNote ?? "\u200B"}
            </p>

            <p className="mt-2 mb-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {formatSiteCopy(p4Copy.volumeMetaTemplate, {
                works: totalVisibleWorks,
                reviews: reviewCount,
              })}
            </p>

            {event.writingDeadlineAt || event.reviewDeadlineAt ? (
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                {(
                  [
                    [EVENT_COPY.writingDeadline, event.writingDeadlineAt],
                    [EVENT_COPY.reviewDeadline, event.reviewDeadlineAt],
                  ] as const
                ).map(([label, iso]) =>
                  iso && Number.isFinite(Date.parse(iso)) ? (
                    <span key={label}>
                      {label}{" "}
                      <time dateTime={iso}>
                        {new Intl.DateTimeFormat("zh-CN", {
                          timeZone: "Asia/Shanghai",
                          dateStyle: "medium",
                          timeStyle: "short",
                        }).format(new Date(iso))}
                      </time>
                    </span>
                  ) : null,
                )}
              </div>
            ) : null}

            {/* Offline Keywords & Plain-Text Manifesto (`D73` pure prose, zero structured rule cards) */}
            {keywords.length > 0 ? (
              <div className="mt-4 flex flex-wrap items-baseline gap-2 border-t border-[var(--border-hair)] pt-3">
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {p4Copy.keywordsPrefix}
                </span>
                <div className="flex flex-wrap gap-2">
                  {keywords.map((kw) => (
                    <span
                      key={kw}
                      className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-2 py-0.5 font-[family-name:var(--font-display-serif)] text-[0.88rem] text-[var(--ink-primary)]"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {manifestoParagraphs.length > 0 ? (
              <div className="mt-4 space-y-2.5 font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.86] text-[var(--ink-secondary)]">
                {manifestoParagraphs.map((para, idx) => (
                  <p key={idx} className="m-0 whitespace-pre-wrap">
                    {para}
                  </p>
                ))}
              </div>
            ) : null}

            {isBlindImmediate ? (
              <div className="mt-4">
                <StatusNotice variant="info">{eventsCopy.blindImmediateDisclaimer}</StatusNotice>
              </div>
            ) : null}

            {/* Primary & Secondary Volume Actions (1 primary ArictiaButton + quiet spine-underline actions) */}
            <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
              <ArictiaButton
                href={reviewsHref || `/reviews/${encodeURIComponent(event.slug)}`}
                leadingGlyph="✥"
              >
                {powlshawCopy.enterReviewsLink}
              </ArictiaButton>

              {anthologySlugs.length > 0 ? (
                <button
                  type="button"
                  onClick={handleAddWholeVolume}
                  className="ps-spine-action cursor-pointer border-0 bg-transparent"
                >
                  <Icon name="bookmark" size={14} />
                  <span>
                    {isMain ? powlshawCopy.addEditionToBasket : eventsCopy.addVolumeToBasket}
                  </span>
                </button>
              ) : null}

              <a href="#askbox" className="ps-spine-action">
                <span>{powlshawCopy.enterAskboxLink}</span>
                <span aria-hidden="true" className="ps-spine-action__arrow">
                  →
                </span>
              </a>
            </div>

            {basketNotice ? (
              <div className="mt-3">
                <StatusNotice variant={basketNotice.variant}>{basketNotice.text}</StatusNotice>
              </div>
            ) : null}
          </header>

          {showPeriodSwitcher ? (
            <ActivityDirectory
              label={eventsCopy.activitiesByEdition}
              items={wheelItems}
              activeId={activeWheelId}
              mode={isMain ? "editions" : "activities"}
            />
          ) : null}
          {/* Continuous anthology; no tabs or repeated stage headings. */}
          <div className="mt-3 flex flex-col gap-10">
            {!hasAnyEntries ? (
              <EmptyState message={siteCopy.empty.eventTrackSubmissions} />
            ) : (
              stages.map((stage) => {
                return (
                  <section
                    key={stage.tracks[0]!.section.sectionKey}
                    aria-label={stage.title}
                    className="min-w-0 border-t border-[var(--border-hair)] pt-4"
                  >
                    <header className="flex items-baseline justify-between gap-4 pb-2">
                      <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[22px] font-normal tracking-[0.06em] text-[var(--ink-primary)]">
                        {stage.title}
                      </h2>
                      <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                        {formatSiteCopy(p4Copy.sectionCountTemplate, { count: stage.count })}
                      </span>
                    </header>
                    {stage.tracks.map(({ section, subtitle }) => (
                      <div key={section.sectionKey} className="min-w-0 not-first:mt-5">
                        {subtitle && (
                          <div className="flex items-baseline gap-2 pb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                            <h3 className="m-0 font-[family-name:var(--font-display-serif)] text-[15px] font-normal tracking-[0.04em]">
                              {subtitle}
                            </h3>
                            <span>
                              {formatSiteCopy(p4Copy.sectionCountTemplate, {
                                count: activeCount(section.entries),
                              })}
                            </span>
                          </div>
                        )}

                        {splitEntries(section.entries).map((group) => (
                          <div key={group.key} className="min-w-0 not-first:mt-6">
                            {group.label ? (
                              <div className="flex items-baseline gap-2 pb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                                <h3 className="m-0 font-[family-name:var(--font-display-serif)] text-[15px] font-normal tracking-[0.04em]">
                                  {group.label}
                                </h3>
                                <span>
                                  {formatSiteCopy(p4Copy.sectionCountTemplate, {
                                    count: activeCount(group.entries),
                                  })}
                                </span>
                              </div>
                            ) : null}
                            <div className="flex flex-col">
                              {group.entries.map((entry, idx) => {
                                if ("kind" in entry) {
                                  return (
                                    <div
                                      key={`internal-${section.sectionKey}-${idx}`}
                                      className="flex min-h-[46px] items-center border-b border-[var(--border-hair)] px-3 py-2 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)] last:border-b-0"
                                    >
                                      {entry.label}
                                    </div>
                                  );
                                }

                                const bylineText =
                                  entry.bylines.kind === "signed"
                                    ? entry.bylines.authors.map((a) => a.displayName).join(" · ")
                                    : entry.bylines.stageAliasCode;
                                const inBasket = basket.has(entry.slug);

                                return (
                                  <div
                                    key={entry.slug}
                                    className="flex flex-col sm:flex-row sm:items-center sm:gap-2"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <WorkIndexRow
                                        indexLabel={
                                          group.renumber
                                            ? String(group.startIndex + idx + 1)
                                            : entry.indexLabel
                                        }
                                        href={`/works/${encodeURIComponent(entry.slug)}`}
                                        title={
                                          entry.withdrawn
                                            ? P4_UI_COPY.reviews.withdrawnLabel +
                                              " · " +
                                              entry.title
                                            : entry.title
                                        }
                                        subtitleHook={entry.subtitleHook}
                                        trackVariant={entry.trackVariant}
                                        motifTag={entry.motifTag || null}
                                        authorLabel={bylineText}
                                        wordCount={entry.wordCount}
                                        publishedDateLabel={entry.publishedDateLabel}
                                        stampBadge={entry.stampBadge}
                                        isFinalist={entry.isFinalist}
                                        totalRowsInBlock={group.entries.length}
                                        isLast={idx === group.entries.length - 1}
                                      />
                                    </div>

                                    <div className="mb-2 flex shrink-0 items-center gap-2 pl-3 sm:mb-0 sm:pl-0">
                                      {entry.reviewsHref ? (
                                        <Link
                                          href={entry.reviewsHref}
                                          className="inline-flex min-h-[44px] items-center px-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] no-underline transition-colors duration-[140ms] hover:text-[var(--accent-vermilion-ink)] hover:underline"
                                        >
                                          {p4Copy.workReviewLink}
                                        </Link>
                                      ) : null}
                                      <button
                                        type="button"
                                        aria-pressed={inBasket}
                                        onClick={() => basket.toggle(entry.slug)}
                                        className={`inline-flex min-h-[44px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium ${
                                          inBasket
                                            ? "text-[var(--accent-vermilion-ink)] underline"
                                            : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline"
                                        }`}
                                      >
                                        <Icon name="bookmark" size={12} />
                                        <span>
                                          {inBasket
                                            ? siteCopy.pages.search.removeFromBasket
                                            : workCopy.addToBasketAction}
                                        </span>
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    ))}
                  </section>
                );
              })
            )}
          </div>

          {/* Optional Creator Talk Summary Thread Entry (`05 §3.1`, `D75`: Writing -> Reviews -> Talk) */}
          {event.talkSummaryThreadId ? (
            <section className="mt-10 border-t border-[var(--border-hair)] pt-6">
              <SectionRule
                eyebrow={p4Copy.talkSummarySectionEyebrow}
                spacingTop="none"
                className="mb-3"
              />
              <Link
                href={`/salon/threads/${encodeURIComponent(event.talkSummaryThreadId)}`}
                className="inline-flex min-h-[44px] items-center gap-2 border border-[var(--border-control)] bg-[var(--bg-whisper)] px-4 font-[family-name:var(--font-display-serif)] text-[0.98rem] text-[var(--ink-primary)] no-underline transition-colors duration-[140ms] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
              >
                <Icon name="message-square" size={14} />
                <span>
                  {isMain ? powlshawCopy.enterTalkSummaryLink : eventsCopy.enterTalkSummaryLink}
                </span>
              </Link>
            </section>
          ) : null}

          {/* Archived Event Errata Appendix (`05 §3.1, §4 R1`) */}
          {event.errata.length > 0 ? (
            <section
              aria-label={eventsCopy.errataSectionTitle}
              className="mt-10 border-t border-[var(--border-hair)] pt-6"
            >
              <SectionRule
                eyebrow={eventsCopy.errataSectionTitle}
                spacingTop="none"
                className="mb-4"
              />
              <ol className="m-0 flex list-none flex-col gap-3 p-0">
                {event.errata.map((erratum, idx) => (
                  <li
                    key={idx}
                    className="border-l-2 border-[var(--border-control)] bg-[var(--bg-whisper)] px-4 py-3 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.8]"
                  >
                    <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                      {p4Copy.errataReasonLabel}：{erratum.reason}
                    </p>
                    <p className="mt-1 mb-0 text-[var(--ink-secondary)]">
                      {p4Copy.errataChangesLabel}：{erratum.changesSummary}
                    </p>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          {/* Inline Event Talk Washi Askbox (`#askbox`) */}
          <div className="mt-12 border-t border-[var(--border-hair)] pt-8">
            <WashiAskbox
              id="askbox"
              scopeType="event_talk"
              targetEventSlug={event.slug}
              targetEventTitle={event.title}
              workOptions={workOptions}
              publicItems={askboxItems}
            />
          </div>
        </article>
      </div>
    </div>
  );
}
