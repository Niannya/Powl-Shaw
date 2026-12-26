"use client";

import { useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { useRouter } from "next/navigation";
import {
  SEARCH_PUBLIC_GROUPS,
  SEARCH_SORT_KEYS,
  TRACK_VARIANTS,
  customTrackName,
  formatVisibleDisplayName,
  type EventCategory,
  type SearchFilterQueryDto,
  type SearchPageViewDto,
  type SearchPublicGroupKey,
  type SearchResponseDto,
  type SearchSortKey,
  type SearchViewMode,
  type SiteCopyCatalog,
  type TrackVariant,
  type WorkIndexItemDto,
} from "@powlshaw/contracts";
import {
  ArictiaButton,
  EmptyState,
  Icon,
  PaperButton,
  Stamp,
  StatusNotice,
} from "@/components/primitives";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { formatSiteCopy, SITE_COPY } from "@/config/site-copy";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { useBinderyBasket } from "@/lib/ui/bindery-basket";

export interface SearchDirectoryClientProps {
  readonly directory: SearchPageViewDto;
  readonly fullTextResults: SearchResponseDto | null;
  readonly siteCopy?: SiteCopyCatalog;
}

function toggleValue<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

function buildSearchUrl(filter: SearchFilterQueryDto): string {
  const params = new URLSearchParams();
  if (filter.query.trim()) params.set("q", filter.query.trim());
  if (filter.includeTracks.length > 0) params.set("includeTrack", filter.includeTracks.join(","));
  if (filter.excludeTracks.length > 0) params.set("excludeTrack", filter.excludeTracks.join(","));
  if (filter.includeAuthorSlugs.length > 0)
    params.set("includeAuthor", filter.includeAuthorSlugs.join(","));
  if (filter.excludeAuthorSlugs.length > 0)
    params.set("excludeAuthor", filter.excludeAuthorSlugs.join(","));
  if (filter.includeTags.length > 0) params.set("includeTags", filter.includeTags.join(","));
  if (filter.excludeTags.length > 0) params.set("excludeTags", filter.excludeTags.join(","));
  if (filter.includeMotifTags.length > 0)
    params.set("includeMotifTags", filter.includeMotifTags.join(","));
  if (filter.excludeMotifTags.length > 0)
    params.set("excludeMotifTags", filter.excludeMotifTags.join(","));
  if (filter.editions.length > 0) params.set("edition", filter.editions.join(","));
  if (filter.eventCategories.length > 0)
    params.set("eventCategory", filter.eventCategories.join(","));
  if (filter.minWords !== null) params.set("minWords", String(filter.minWords));
  if (filter.maxWords !== null) params.set("maxWords", String(filter.maxWords));
  if (filter.sort !== "published_desc") params.set("sort", filter.sort);
  if (filter.view !== "table") params.set("view", filter.view);
  if (filter.page > 1) params.set("page", String(filter.page));
  const qs = params.toString();
  return qs ? `/search?${qs}` : "/search";
}

function formatByline(item: WorkIndexItemDto): string {
  if (item.bylines.kind === "anonymous") {
    return item.bylines.stageAliasCode;
  }
  return item.bylines.authors.map((a) => formatVisibleDisplayName(a.displayName)).join("、");
}

/**
 * Unified `/search` Full-Text & AO3 Include/Exclude Directory + `订书机` Anthology Bindery (`09 §2.4`, `09 §3 R1-R2`).
 */
export function SearchDirectoryClient({
  directory,
  fullTextResults,
  siteCopy = SITE_COPY,
}: Readonly<SearchDirectoryClientProps>) {
  const router = useRouter();
  const basket = useBinderyBasket();

  const searchCopy = siteCopy.pages.search;
  const modalCopy = siteCopy.chrome.searchModal;
  const glyphCopy = siteCopy.chrome.glyphs;
  const p3 = useExtraCopy("p3").search;
  const p2Work = useExtraCopy("p2").work;

  const [syncedFilter, setSyncedFilter] = useState<SearchFilterQueryDto>(directory.filter);
  const [draft, setDraft] = useState<SearchFilterQueryDto>(directory.filter);
  const [filtersOpen, setFiltersOpen] = useState<boolean>(false);
  const [revealedHitKeys, setRevealedHitKeys] = useState<ReadonlySet<string>>(new Set());
  const [binderyNotice, setBinderyNotice] = useState<{
    readonly variant: "info" | "success" | "error";
    readonly text: string;
  } | null>(null);

  if (syncedFilter !== directory.filter) {
    setSyncedFilter(directory.filter);
    setDraft(directory.filter);
    setRevealedHitKeys(new Set());
  }

  const categories = [
    ...new Set<TrackVariant>([
      ...TRACK_VARIANTS,
      ...(directory.facets.tracks ?? []),
      ...draft.includeTracks,
      ...draft.excludeTracks,
    ]),
  ];
  const trackLabels: Readonly<Record<TrackVariant, string>> = {
    literary: glyphCopy.trackLiterary,
    fantasy: glyphCopy.trackFantasy,
    scifi: glyphCopy.trackScifi,
    out_of_comp: glyphCopy.trackOutOfComp,
    special: glyphCopy.trackSpecial,
  };

  const sortLabels: Readonly<Record<SearchSortKey, string>> = {
    published_desc: searchCopy.sortPublishedDesc,
    published_asc: searchCopy.sortPublishedAsc,
    words_desc: searchCopy.sortWordsDesc,
    words_asc: searchCopy.sortWordsAsc,
    edition_desc: searchCopy.sortEditionDesc,
    edition_asc: searchCopy.sortEditionAsc,
  };

  const groupLabels: Readonly<Record<SearchPublicGroupKey, string>> = {
    works: modalCopy.groupWorks,
    authors: modalCopy.groupAuthors,
    reviews: modalCopy.groupReviews,
    essays: modalCopy.groupEssays,
    salon: modalCopy.groupSalon,
    book_chapters: modalCopy.groupBookChapters,
  };

  const works = useMemo<readonly WorkIndexItemDto[]>(
    () => directory.groups[0]?.items ?? [],
    [directory.groups],
  );
  const totalPages = Math.max(1, Math.ceil(directory.totalCount / directory.pageSize));

  const timelineGroups = useMemo(() => {
    const map = new Map<string, WorkIndexItemDto[]>();
    for (const item of works) {
      const year =
        item.publishedDateLabel && item.publishedDateLabel.length >= 4
          ? item.publishedDateLabel.slice(0, 4)
          : p3.timelineUnknownYear;
      const list = map.get(year) ?? [];
      list.push(item);
      map.set(year, list);
    }
    return [...map.entries()];
  }, [p3.timelineUnknownYear, works]);

  const navigateWithFilter = (next: SearchFilterQueryDto) => {
    setDraft(next);
    router.push(buildSearchUrl(next));
  };

  const handleApplySubmit = (event: FormEvent) => {
    event.preventDefault();
    navigateWithFilter({ ...draft, page: 1 });
  };

  const handleResetFilters = () => {
    const cleared: SearchFilterQueryDto = {
      query: "",
      includeTracks: [],
      excludeTracks: [],
      includeAuthorSlugs: [],
      excludeAuthorSlugs: [],
      includeTags: [],
      excludeTags: [],
      includeMotifTags: [],
      excludeMotifTags: [],
      editions: [],
      eventCategories: [],
      minWords: null,
      maxWords: null,
      sort: "published_desc",
      view: draft.view,
      page: 1,
    };
    navigateWithFilter(cleared);
  };

  const handleToggleStapler = (slug: string) => {
    const outcome = basket.toggle(slug);
    if (outcome === "full") {
      setBinderyNotice({ variant: "error", text: p2Work.basketFullNotice });
    } else if (outcome === "added") {
      setBinderyNotice({ variant: "success", text: p2Work.basketAddedNotice });
    } else {
      setBinderyNotice({ variant: "info", text: p2Work.basketRemovedNotice });
    }
  };

  const renderWorkRow = (item: WorkIndexItemDto) => {
    const inStapler = basket.has(item.slug);
    return (
      <div
        key={item.slug}
        className="ps-work-row group relative flex flex-col justify-between gap-2 border-b border-[var(--row-rule-l3)] px-4 py-3 transition-colors duration-[120ms] last:border-b-0 hover:bg-[var(--bg-panel-hover)] sm:flex-row sm:items-baseline sm:gap-4"
      >
        <div className="flex min-w-0 flex-1 items-baseline gap-3">
          <span className="w-[2rem] shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
            {item.indexLabel}
          </span>
          <Link
            href={`/works/${encodeURIComponent(item.slug)}`}
            className="ps-work-row-title min-w-0 [overflow-wrap:anywhere] sm:truncate font-[family-name:var(--font-display-serif)] text-[1rem] text-[var(--ink-primary)] transition-colors hover:text-[var(--accent-vermilion-ink)]"
          >
            {item.title}
          </Link>
          {item.isFinalist ? <Stamp variant="finalist" className="shrink-0" /> : null}
        </div>

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 pl-[2.75rem] [overflow-wrap:anywhere] sm:justify-end sm:pl-0">
          {item.motifTag ? (
            <span className="font-[family-name:var(--font-marginalia)] text-[0.84rem] text-[var(--ink-muted)]">
              {item.motifTag}
            </span>
          ) : null}
          <span className="font-[family-name:var(--font-body-serif)] text-[0.875rem] text-[var(--ink-secondary)]">
            {formatByline(item)}
          </span>
          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
            {item.wordCount.toLocaleString("en-US")}
            <span className="ml-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
              字
            </span>
          </span>
          <button
            type="button"
            aria-pressed={inStapler}
            onClick={() => handleToggleStapler(item.slug)}
            className={`max-sm:ml-auto min-h-[32px] cursor-pointer border px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors [@media(pointer:coarse)]:min-h-[44px] ${
              inStapler
                ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--ink-primary)] hover:text-[var(--ink-primary)]"
            }`}
          >
            {inStapler ? searchCopy.removeFromBasket : searchCopy.addToBasket}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className={`flex flex-col gap-6 ${basket.count > 0 ? "pb-28" : "pb-6"}`}>
      <RouteHeadingFocus targetId="search-page-heading" />

      <BreadcrumbBar items={[{ label: "首页", href: "/home" }, { label: searchCopy.title }]} />

      {/* Header */}
      <header className="flex flex-col gap-2 border-b border-[var(--border-hair)] pb-5">
        <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
          {searchCopy.eyebrow}
        </p>
        <h1
          id="search-page-heading"
          tabIndex={-1}
          className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.65rem,2.6vw,2.15rem)] leading-[1.25] font-normal tracking-[0.04em] text-[var(--ink-primary)] outline-none"
        >
          {searchCopy.title}
        </h1>
        <p className="m-0 max-w-[46rem] font-[family-name:var(--font-body-serif)] text-[0.94rem] leading-[1.75] text-[var(--ink-secondary)]">
          {searchCopy.lead}
        </p>
      </header>

      {/* Top Search Form + View/Sort Controls */}
      <search>
        <form onSubmit={handleApplySubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex flex-1 items-center gap-2 border-b border-[var(--border-control)] focus-within:border-b-2 focus-within:border-[var(--ink-primary)]">
              <Icon name="search" size={16} className="text-[var(--ink-muted)]" />
              <input
                type="search"
                value={draft.query}
                onChange={(e) => setDraft((prev) => ({ ...prev, query: e.target.value }))}
                placeholder={searchCopy.queryPlaceholder}
                aria-label={searchCopy.title}
                className="min-h-[44px] w-full border-0 bg-transparent px-0 py-1.5 font-[family-name:var(--font-body-serif)] text-[0.96rem] text-[var(--ink-primary)] focus:outline-none max-sm:text-[16px]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <ArictiaButton type="submit" tone="zone">
                {p3.applyAction}
              </ArictiaButton>
              <PaperButton variant="secondary" onClick={() => setFiltersOpen((prev) => !prev)}>
                <Icon name="sliders-horizontal" size={14} />
                <span>
                  {searchCopy.includeFilterLabel} / {searchCopy.excludeFilterLabel}
                </span>
              </PaperButton>
              <PaperButton variant="secondary" onClick={handleResetFilters}>
                {searchCopy.resetFilters}
              </PaperButton>
            </div>
          </div>

          {/* AO3 Multi-Dimensional Include / Exclude Filter Drawer (collapsible on mobile, always accessible) */}
          <div
            className={`grid grid-cols-1 gap-4 border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-4 lg:grid-cols-2 ${
              filtersOpen ? "grid" : "hidden lg:grid"
            }`}
          >
            {/* Column 1: Include Conditions */}
            <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
              <legend className="mb-1 border-b border-[var(--border-hair)] pb-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.1em] text-[var(--ink-primary)]">
                {searchCopy.includeFilterLabel}
              </legend>

              {/* Editions & Categories */}
              <div className="flex flex-col gap-1.5">
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {p3.editionsHeading} / {p3.categoriesHeading}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    ["powlshaw_main", "special_event"] as const satisfies readonly EventCategory[]
                  ).map((cat) => {
                    const active = draft.eventCategories.includes(cat);
                    return (
                      <button
                        key={cat}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            eventCategories: toggleValue(prev.eventCategories, cat),
                          }))
                        }
                        className={`min-h-[32px] cursor-pointer border px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium max-sm:min-h-[44px] ${
                          active
                            ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                            : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-subtle-strong)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {cat === "powlshaw_main" ? p3.categoryMain : p3.categorySpecial}
                      </button>
                    );
                  })}
                  {directory.facets.editions.map((ed) => {
                    const active = draft.editions.includes(ed);
                    return (
                      <button
                        key={ed}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            editions: toggleValue(prev.editions, ed),
                          }))
                        }
                        className={`min-h-[32px] cursor-pointer border px-2 font-[family-name:var(--font-mono)] text-[12px] tabular-nums max-sm:min-h-[44px] ${
                          active
                            ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                            : "border-[var(--border-hair)] bg-[var(--bg-page)] text-[var(--ink-secondary)]"
                        }`}
                      >
                        {String(ed).padStart(2, "0")}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Include Tracks */}
              <div className="flex flex-col gap-1.5">
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {p3.tracksHeading}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {categories.map((track) => {
                    const active = draft.includeTracks.includes(track);
                    return (
                      <button
                        key={track}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            includeTracks: toggleValue(prev.includeTracks, track),
                          }))
                        }
                        className={`min-h-[32px] cursor-pointer border px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium max-sm:min-h-[44px] ${
                          active
                            ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                            : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-subtle-strong)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {customTrackName(track) ?? trackLabels[track]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Include Author & Motif Tag (`标签`) */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {p3.authorsHeading}
                  </span>
                  <select
                    value={draft.includeAuthorSlugs[0] ?? ""}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        includeAuthorSlugs: e.target.value ? [e.target.value] : [],
                      }))
                    }
                    className="border border-[var(--border-control)] bg-[var(--bg-page)] px-2.5 py-2 font-[family-name:var(--font-ui)] text-[12px] leading-[1.35] font-medium text-[var(--ink-primary)] max-sm:text-[16px] [@media(pointer:coarse)]:py-2.5"
                  >
                    <option value="">{p3.allOption}</option>
                    {directory.facets.authors.map((au) => (
                      <option key={au.slug} value={au.slug}>
                        {formatVisibleDisplayName(au.displayName)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {searchCopy.motifTagFilterLabel}
                  </span>
                  <select
                    value={draft.includeMotifTags[0] ?? ""}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        includeMotifTags: e.target.value ? [e.target.value] : [],
                      }))
                    }
                    className="border border-[var(--border-control)] bg-[var(--bg-page)] px-2.5 py-2 font-[family-name:var(--font-ui)] text-[12px] leading-[1.35] font-medium text-[var(--ink-primary)] max-sm:text-[16px] [@media(pointer:coarse)]:py-2.5"
                  >
                    <option value="">{p3.allOption}</option>
                    {directory.facets.motifTags.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </fieldset>

            {/* Column 2: Exclude Conditions & Word Count Range */}
            <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
              <legend className="mb-1 border-b border-[var(--border-hair)] pb-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.1em] text-[var(--accent-vermilion-ink)]">
                {searchCopy.excludeFilterLabel}
              </legend>

              {/* Exclude Tracks */}
              <div className="flex flex-col gap-1.5">
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {p3.tracksHeading}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {categories.map((track) => {
                    const active = draft.excludeTracks.includes(track);
                    return (
                      <button
                        key={track}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            excludeTracks: toggleValue(prev.excludeTracks, track),
                          }))
                        }
                        className={`min-h-[32px] cursor-pointer border px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium max-sm:min-h-[44px] ${
                          active
                            ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)] line-through"
                            : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)]"
                        }`}
                      >
                        {customTrackName(track) ?? trackLabels[track]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Exclude Author (`NOT EXISTS` blind-safe) & Exclude Tag */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {p3.authorsHeading}
                  </span>
                  <select
                    value={draft.excludeAuthorSlugs[0] ?? ""}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        excludeAuthorSlugs: e.target.value ? [e.target.value] : [],
                      }))
                    }
                    className="border border-[var(--border-control)] bg-[var(--bg-page)] px-2.5 py-2 font-[family-name:var(--font-ui)] text-[12px] leading-[1.35] font-medium text-[var(--ink-primary)] max-sm:text-[16px] [@media(pointer:coarse)]:py-2.5"
                  >
                    <option value="">{p3.allOption}</option>
                    {directory.facets.authors.map((au) => (
                      <option key={au.slug} value={au.slug}>
                        {formatVisibleDisplayName(au.displayName)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {searchCopy.motifTagFilterLabel}
                  </span>
                  <select
                    value={draft.excludeMotifTags[0] ?? ""}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        excludeMotifTags: e.target.value ? [e.target.value] : [],
                      }))
                    }
                    className="border border-[var(--border-control)] bg-[var(--bg-page)] px-2.5 py-2 font-[family-name:var(--font-ui)] text-[12px] leading-[1.35] font-medium text-[var(--ink-primary)] max-sm:text-[16px] [@media(pointer:coarse)]:py-2.5"
                  >
                    <option value="">{p3.allOption}</option>
                    {directory.facets.motifTags.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Word Count Bounds */}
              <div className="flex flex-col gap-1">
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {p3.wordRangeHeading}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min={0}
                    value={draft.minWords ?? ""}
                    placeholder={p3.minWordsPlaceholder}
                    onChange={(e) => {
                      const parsed = e.target.value ? Number.parseInt(e.target.value, 10) : null;
                      setDraft((prev) => ({
                        ...prev,
                        minWords:
                          parsed !== null && !Number.isNaN(parsed) && parsed >= 0 ? parsed : null,
                      }));
                    }}
                    className="min-h-[38px] border border-[var(--border-control)] bg-[var(--bg-page)] px-2.5 font-[family-name:var(--font-mono)] text-[12.5px] text-[var(--ink-primary)] tabular-nums max-sm:min-h-[44px] max-sm:text-[16px]"
                  />
                  <input
                    type="number"
                    min={0}
                    value={draft.maxWords ?? ""}
                    placeholder={p3.maxWordsPlaceholder}
                    onChange={(e) => {
                      const parsed = e.target.value ? Number.parseInt(e.target.value, 10) : null;
                      setDraft((prev) => ({
                        ...prev,
                        maxWords:
                          parsed !== null && !Number.isNaN(parsed) && parsed >= 0 ? parsed : null,
                      }));
                    }}
                    className="min-h-[38px] border border-[var(--border-control)] bg-[var(--bg-page)] px-2.5 font-[family-name:var(--font-mono)] text-[12.5px] text-[var(--ink-primary)] tabular-nums max-sm:min-h-[44px] max-sm:text-[16px]"
                  />
                </div>
              </div>
            </fieldset>
          </div>
        </form>
      </search>

      {directory.hasIncludeExcludeConflict ? (
        <StatusNotice variant="info">{searchCopy.conflictExcludeWinsNotice}</StatusNotice>
      ) : null}
      {binderyNotice ? (
        <StatusNotice variant={binderyNotice.variant}>{binderyNotice.text}</StatusNotice>
      ) : null}

      {/* Full-Text 6+1 Grouped Hits (when `q` is non-empty) */}
      {fullTextResults && fullTextResults.query.trim().length > 0 ? (
        <section
          aria-label={modalCopy.dialogTitle}
          className="border-y border-[var(--border-panel)] bg-[var(--bg-sheet)]"
        >
          <div className="flex items-baseline justify-between border-b border-[var(--border-hair)] bg-[var(--bg-whisper)] px-4 py-2.5">
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--ink-secondary)]">
              {modalCopy.dialogTitle} · 「{fullTextResults.query}」
            </span>
            <span
              lang="en"
              className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums"
            >
              {fullTextResults.totalCount}
            </span>
          </div>

          {fullTextResults.totalCount === 0 ? (
            <div className="p-5">
              <EmptyState
                message={formatSiteCopy(siteCopy.empty.searchNoResultsTemplate, {
                  query: fullTextResults.query,
                })}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 divide-y divide-[var(--row-rule-l3)]">
              {SEARCH_PUBLIC_GROUPS.map((groupKey) => {
                const hits = fullTextResults.groups[groupKey] ?? [];
                if (hits.length === 0) return null;
                return (
                  <div key={groupKey} className="px-4 py-3">
                    <h2 className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--ink-muted)]">
                      {groupLabels[groupKey]}
                    </h2>
                    <ul className="m-0 flex list-none flex-col gap-2 p-0">
                      {hits.map((hit, idx) => {
                        const hitKey = `${groupKey}-${hit.href}-${idx}`;
                        const isRevealed = !hit.isSpoilerZone || revealedHitKeys.has(hitKey);
                        return (
                          <li key={hitKey} className="flex flex-col gap-0.5">
                            {isRevealed ? (
                              <>
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                  <Link
                                    href={hit.href}
                                    className="font-[family-name:var(--font-display-serif)] text-[0.96rem] text-[var(--ink-primary)] underline decoration-[var(--border-control)] underline-offset-[0.22em] hover:text-[var(--accent-vermilion-ink)]"
                                  >
                                    {hit.title}
                                  </Link>
                                  {hit.subtitleMeta ? (
                                    <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                                      {hit.subtitleMeta}
                                    </span>
                                  ) : null}
                                </div>
                                {hit.excerptSegments.length > 0 ? (
                                  <p className="m-0 line-clamp-2 font-[family-name:var(--font-body-serif)] text-[0.84rem] text-[var(--ink-secondary)]">
                                    {hit.excerptSegments.map((seg, sIdx) =>
                                      seg.highlighted ? (
                                        <mark
                                          key={sIdx}
                                          className="bg-[var(--hl-bg)] px-0.5 text-[var(--ink-primary)]"
                                        >
                                          {seg.text}
                                        </mark>
                                      ) : (
                                        <span key={sIdx}>{seg.text}</span>
                                      ),
                                    )}
                                  </p>
                                ) : null}
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  setRevealedHitKeys((prev) => new Set(prev).add(hitKey))
                                }
                                className="flex min-h-[44px] w-full cursor-pointer items-center justify-between border border-dashed border-[var(--border-hair)] bg-[var(--bg-whisper)] px-3 py-2 text-left font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                              >
                                <span>{modalCopy.spoilerFoldLabel}</span>
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}

              {fullTextResults.myBubbles && fullTextResults.myBubbles.length > 0 ? (
                <div className="px-4 py-3">
                  <h2 className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--accent-vermilion-ink)]">
                    {modalCopy.groupMyBubbles}
                  </h2>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {fullTextResults.myBubbles.map((hit, idx) => (
                      <li key={`my-${hit.href}-${idx}`} className="flex flex-col gap-0.5">
                        <Link
                          href={hit.href}
                          className="font-[family-name:var(--font-display-serif)] text-[0.94rem] text-[var(--ink-primary)] underline decoration-[var(--border-control)] underline-offset-[0.22em]"
                        >
                          {hit.title}
                        </Link>
                        {hit.excerptSegments.length > 0 ? (
                          <p className="m-0 line-clamp-2 font-[family-name:var(--font-marginalia)] text-[0.84rem] text-[var(--ink-secondary)]">
                            {hit.excerptSegments.map((seg, sIdx) =>
                              seg.highlighted ? (
                                <mark
                                  key={sIdx}
                                  className="bg-[var(--hl-bg)] px-0.5 text-[var(--ink-primary)]"
                                >
                                  {seg.text}
                                </mark>
                              ) : (
                                <span key={sIdx}>{seg.text}</span>
                              ),
                            )}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </section>
      ) : null}

      {/* View & Sort Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hair)] pb-3">
        <div className="inline-flex items-center border border-[var(--border-hair)] bg-[var(--bg-sheet)]">
          {(["table", "timeline"] as const satisfies readonly SearchViewMode[]).map((mode) => {
            const active = directory.filter.view === mode;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={active}
                onClick={() => navigateWithFilter({ ...directory.filter, view: mode })}
                className={`min-h-[36px] cursor-pointer border-0 px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium max-sm:min-h-[44px] ${
                  active
                    ? "bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                    : "bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {mode === "table" ? searchCopy.tabTable : searchCopy.tabTimeline}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
            {formatSiteCopy(p3.pageSummaryTemplate, {
              page: directory.filter.page,
              totalPages,
              total: directory.totalCount,
            })}
          </span>
          <label className="inline-flex items-center gap-2">
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {searchCopy.sortLabel}
            </span>
            <select
              value={directory.filter.sort}
              onChange={(e) =>
                navigateWithFilter({
                  ...directory.filter,
                  sort: e.target.value as SearchSortKey,
                  page: 1,
                })
              }
              className="border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 py-2 font-[family-name:var(--font-ui)] text-[12px] leading-[1.35] font-medium text-[var(--ink-primary)] max-sm:text-[16px] [@media(pointer:coarse)]:py-2.5"
            >
              {SEARCH_SORT_KEYS.map((key) => (
                <option key={key} value={key}>
                  {sortLabels[key]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* Filtered Works Index (`目录视图` / `编年视图`) */}
      {works.length === 0 ? (
        <EmptyState
          message={siteCopy.empty.searchFiltered}
          action={
            <PaperButton variant="secondary" onClick={handleResetFilters}>
              {searchCopy.resetFilters}
            </PaperButton>
          }
        />
      ) : directory.filter.view === "timeline" ? (
        <div className="flex flex-col gap-6">
          {timelineGroups.map(([year, items]) => (
            <section
              key={year}
              className="border-y border-[var(--border-panel)] bg-[var(--bg-sheet)]"
            >
              <div className="border-b border-[var(--border-hair)] bg-[var(--bg-whisper)] px-4 py-2 font-[family-name:var(--font-edition-numeral)] text-[1rem] font-normal text-[var(--ink-primary)] tabular-nums">
                {year}
              </div>
              <div>{items.map((item) => renderWorkRow(item))}</div>
            </section>
          ))}
        </div>
      ) : (
        <div className="border-y border-[var(--border-panel)] bg-[var(--bg-sheet)]">
          <div className="hidden border-b border-[var(--border-hair)] bg-[var(--bg-whisper)] px-4 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] sm:flex sm:justify-between">
            <span>{modalCopy.groupWorks}</span>
            <span>
              {searchCopy.motifTagFilterLabel} · {p3.authorsHeading} · {p3.staplerHeading}
            </span>
          </div>
          <div>{works.map((item) => renderWorkRow(item))}</div>
        </div>
      )}

      {/* Pagination (`50` per page) */}
      {totalPages > 1 ? (
        <nav
          aria-label={searchCopy.title}
          className="flex items-center justify-between gap-4 border-t border-[var(--border-hair)] pt-4"
        >
          <PaperButton
            variant="secondary"
            disabled={directory.filter.page <= 1}
            onClick={() =>
              navigateWithFilter({
                ...directory.filter,
                page: Math.max(1, directory.filter.page - 1),
              })
            }
          >
            {p3.prevPage}
          </PaperButton>
          <span
            lang="en"
            className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums"
          >
            {directory.filter.page} / {totalPages}
          </span>
          <PaperButton
            variant="secondary"
            disabled={directory.filter.page >= totalPages}
            onClick={() =>
              navigateWithFilter({
                ...directory.filter,
                page: Math.min(totalPages, directory.filter.page + 1),
              })
            }
          >
            {p3.nextPage}
          </PaperButton>
        </nav>
      ) : null}
    </div>
  );
}
