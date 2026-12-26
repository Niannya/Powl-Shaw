"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import {
  EmptyState,
  HairlineInput,
  HairlineSelect,
  Icon,
  PaperButton,
  RouteHeadingFocus,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import type {
  BookAnnotationsPageDto,
  BookAnnotationsScope,
  BookAnnotationsSort,
} from "@/server/reading/bubble-queries";
import { ExcerptShareDialog, type ExcerptShareSeed } from "./ExcerptShareDialog";

export interface ReadingAnnotationsClientProps {
  readonly data: BookAnnotationsPageDto;
  readonly initialFilters: {
    readonly sort: BookAnnotationsSort;
    readonly scope: BookAnnotationsScope;
    readonly chapter: number | null;
    readonly member: string;
    readonly q: string;
  };
}

const SORT_OPTIONS: ReadonlyArray<{
  readonly key: BookAnnotationsSort;
  readonly labelKey:
    | "annotationsSortNewest"
    | "annotationsSortOldest"
    | "annotationsSortChapter"
    | "annotationsSortPopular"
    | "annotationsSortReplies";
}> = [
  { key: "newest", labelKey: "annotationsSortNewest" },
  { key: "oldest", labelKey: "annotationsSortOldest" },
  { key: "chapter", labelKey: "annotationsSortChapter" },
  { key: "popular", labelKey: "annotationsSortPopular" },
  { key: "replies", labelKey: "annotationsSortReplies" },
];

const SCOPE_OPTIONS: ReadonlyArray<{
  readonly key: BookAnnotationsScope;
  readonly labelKey:
    | "annotationsScopeAll"
    | "annotationsScopeQuotes"
    | "annotationsScopeChapterNote"
    | "annotationsScopeMine";
}> = [
  { key: "all", labelKey: "annotationsScopeAll" },
  { key: "quotes", labelKey: "annotationsScopeQuotes" },
  { key: "chapter_note", labelKey: "annotationsScopeChapterNote" },
  { key: "mine", labelKey: "annotationsScopeMine" },
];

/**
 * Full-book annotations & highlights ledger (`/reading/[slug]/annotations`).
 * - Pure V6 editorial grammar: `0px` sharp corners, `1px` hairlines, `2px` vermilion top/active rules.
 * - Spoiler-guarded cards arrive pre-folded from the server and expand on demand via `/recent-bubbles`.
 */
export function ReadingAnnotationsClient({
  data,
  initialFilters,
}: Readonly<ReadingAnnotationsClientProps>) {
  const catalog = useSiteCopy();
  const router = useRouter();
  const readingCopy = catalog.pages.reading;
  const p5 = useExtraCopy("p5").reading;

  const [prevQueryProp, setPrevQueryProp] = useState(initialFilters.q);
  const [queryDraft, setQueryDraft] = useState(initialFilters.q);
  if (prevQueryProp !== initialFilters.q) {
    setPrevQueryProp(initialFilters.q);
    setQueryDraft(initialFilters.q);
  }
  const [revealed, setRevealed] = useState<
    Record<string, { readonly quoteExact: string; readonly noteText: string }>
  >({});
  const [loadingRefs, setLoadingRefs] = useState<Readonly<Record<string, boolean>>>({});
  const [errorText, setErrorText] = useState<string | null>(null);
  const [shareSeed, setShareSeed] = useState<ExcerptShareSeed | null>(null);

  const navigateWith = (next: {
    sort?: BookAnnotationsSort;
    scope?: BookAnnotationsScope;
    chapter?: number | null;
    member?: string;
    q?: string;
    page?: number;
  }) => {
    const merged = {
      sort: next.sort ?? initialFilters.sort,
      scope: next.scope ?? initialFilters.scope,
      chapter: next.chapter !== undefined ? next.chapter : initialFilters.chapter,
      member: next.member !== undefined ? next.member : initialFilters.member,
      q: next.q !== undefined ? next.q : initialFilters.q,
      page: next.page ?? 1,
    };
    const params = new URLSearchParams();
    if (merged.sort !== "newest") params.set("sort", merged.sort);
    if (merged.scope !== "all") params.set("scope", merged.scope);
    if (merged.chapter !== null && merged.chapter > 0)
      params.set("chapter", String(merged.chapter));
    if (merged.member) params.set("member", merged.member);
    if (merged.q.trim()) params.set("q", merged.q.trim());
    if (merged.page > 1) params.set("page", String(merged.page));
    const qs = params.toString();
    router.push(`/reading/${encodeURIComponent(data.bookSlug)}/annotations${qs ? `?${qs}` : ""}`);
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    navigateWith({ q: queryDraft });
  };

  const handleExpand = async (bubbleRef: string) => {
    if (loadingRefs[bubbleRef]) return;
    setLoadingRefs((prev) => ({ ...prev, [bubbleRef]: true }));
    setErrorText(null);
    try {
      const res = await fetch(
        `/api/reading/${encodeURIComponent(data.bookSlug)}/recent-bubbles?bubbleRef=${encodeURIComponent(bubbleRef)}`,
        { cache: "no-store" },
      );
      if (!res.ok) {
        setErrorText(
          res.status === 401
            ? catalog.errors.unauthorized
            : catalog.errors.unexpectedErrorDescription,
        );
        return;
      }
      const payload = (await res.json()) as { quoteExact?: string; noteText?: string };
      setRevealed((prev) => ({
        ...prev,
        [bubbleRef]: {
          quoteExact: payload.quoteExact ?? "",
          noteText: payload.noteText ?? "",
        },
      }));
    } catch {
      setErrorText(catalog.errors.serviceUnavailableDescription);
    } finally {
      setLoadingRefs((prev) => {
        const next = { ...prev };
        delete next[bubbleRef];
        return next;
      });
    }
  };

  const hasActiveFilter =
    initialFilters.scope !== "all" ||
    initialFilters.chapter !== null ||
    Boolean(initialFilters.member) ||
    Boolean(initialFilters.q);

  return (
    <div className="flex flex-col gap-[var(--spacing-1)]">
      <BreadcrumbBar
        items={[
          { label: readingCopy.title, href: "/reading" },
          { label: data.bookTitle, href: `/reading/${encodeURIComponent(data.bookSlug)}` },
          { label: p5.annotationsPageTitle },
        ]}
      />

      <header className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-6 py-6 sm:px-8">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <p className="m-0 font-[family-name:var(--font-mono)] text-[12px] tracking-[0.14em] text-[var(--accent-vermilion-ink)]">
              {p5.annotationsPageEyebrow}
            </p>
            <RouteHeadingFocus targetId="reading-annotations-heading" />
            <h1
              id="reading-annotations-heading"
              tabIndex={-1}
              className="m-0 mt-1.5 font-[family-name:var(--font-display-serif)] text-[clamp(1.45rem,2.5vw,2rem)] font-normal tracking-[0.03em] text-[var(--ink-primary)]"
            >
              《{data.bookTitle}》 · {p5.annotationsPageTitle}
            </h1>
            <p className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
              {data.bookAuthor} ·{" "}
              {formatSiteCopy(p5.annotationsCountTemplate, { count: data.totalFilteredCount })}
              {hasActiveFilter ? ` / ${data.totalCount}` : ""}
            </p>
          </div>
          <Link
            href={`/reading/${encodeURIComponent(data.bookSlug)}`}
            className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
          >
            {p5.annotationsBackToBook}
          </Link>
        </div>

        {/* Sort Strip (IndexTab grammar) */}
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--border-hair)] pt-4 font-[family-name:var(--font-ui)] text-[12px] font-medium">
          <span className="text-[var(--ink-muted)]">{p5.annotationsSortLabel}</span>
          <div
            className="flex flex-wrap items-center gap-1"
            role="group"
            aria-label={p5.annotationsSortLabel}
          >
            {SORT_OPTIONS.map((opt) => {
              const active = initialFilters.sort === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => navigateWith({ sort: opt.key })}
                  className={`min-h-[36px] cursor-pointer border-0 border-b-2 bg-transparent px-2.5 transition-colors duration-[140ms] max-sm:min-h-[44px] ${
                    active
                      ? "border-[var(--accent-vermilion)] text-[var(--accent-vermilion-ink)]"
                      : "border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {p5[opt.labelKey]}
                </button>
              );
            })}
          </div>
        </div>

        {/* Filters Row */}
        <div className="mt-3 grid grid-cols-1 gap-3 border-t border-[var(--border-hair)] pt-4 sm:grid-cols-2 lg:grid-cols-[auto_11rem_11rem_minmax(0,1fr)] lg:items-end">
          <div className="flex flex-wrap items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
            {SCOPE_OPTIONS.map((opt) => {
              const active = initialFilters.scope === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => navigateWith({ scope: opt.key })}
                  className={`min-h-[38px] cursor-pointer border px-2.5 max-sm:min-h-[44px] ${
                    active
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {p5[opt.labelKey]}
                </button>
              );
            })}
          </div>

          <HairlineSelect
            label={p5.annotationsAllChapters}
            value={initialFilters.chapter !== null ? String(initialFilters.chapter) : ""}
            onChange={(e) => {
              const v = Number(e.target.value);
              navigateWith({ chapter: Number.isInteger(v) && v > 0 ? v : null });
            }}
          >
            <option value="">{p5.annotationsAllChapters}</option>
            {data.chapterOptions.map((ch) => (
              <option key={ch.chapterIndex} value={String(ch.chapterIndex)}>
                第 {ch.chapterIndex} 章 · {ch.title}
              </option>
            ))}
          </HairlineSelect>

          <HairlineSelect
            label={p5.annotationsAllMembers}
            value={initialFilters.member}
            onChange={(e) => navigateWith({ member: e.target.value })}
          >
            <option value="">{p5.annotationsAllMembers}</option>
            {data.memberOptions.map((m) => (
              <option key={m.displayName} value={m.displayName}>
                {m.displayName} ({m.count})
              </option>
            ))}
          </HairlineSelect>

          <form onSubmit={handleSearchSubmit} className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <HairlineInput
                label={p5.bookSearchSubmit}
                value={queryDraft}
                onChange={(e) => setQueryDraft(e.target.value)}
                placeholder={p5.annotationsSearchPlaceholder}
              />
            </div>
            <PaperButton type="submit" variant="secondary">
              {p5.bookSearchSubmit}
            </PaperButton>
            {hasActiveFilter ? (
              <button
                type="button"
                onClick={() => {
                  setQueryDraft("");
                  router.push(`/reading/${encodeURIComponent(data.bookSlug)}/annotations`);
                }}
                className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline"
              >
                {p5.annotationsSearchClear}
              </button>
            ) : null}
          </form>
        </div>

        {data.spoilerLockEnabled ? (
          <p className="m-0 mt-3 flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            <Icon name="lock" size={12} className="shrink-0 text-[var(--accent-vermilion-ink)]" />
            <span>{p5.annotationsFoldDefaultNote}</span>
          </p>
        ) : null}
      </header>

      {errorText ? <StatusNotice variant="error">{errorText}</StatusNotice> : null}

      {data.items.length === 0 ? (
        <EmptyState
          message={hasActiveFilter ? p5.annotationsEmptyFiltered : p5.recentBubblesEmpty}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {data.items.map((item) => {
            const exp = revealed[item.bubbleRef] ?? null;
            const isFolded = item.isSpoilerFolded && exp === null;
            const quoteText = exp ? exp.quoteExact : (item.quoteExact ?? "");
            const noteText = exp ? exp.noteText : (item.noteText ?? "");
            const chapterLabel = `第 ${item.chapterIndex} 章${item.chapterTitle ? ` · ${item.chapterTitle}` : ""}`;

            return (
              <article
                key={item.bubbleRef}
                className="flex flex-col justify-between gap-3 border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-5 py-4"
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                    <div className="flex flex-wrap items-center gap-2">
                      <PublicSignature
                        name={item.displayName}
                        publicProfile={item.publicProfile}
                        nameClassName="text-[var(--ink-primary)]"
                      />
                      {item.visibility === "private_self" ? (
                        <span className="border border-dashed border-[var(--border-control)] px-1.5 py-0.5 text-[12px] text-[var(--ink-muted)]">
                          {p5.privateLockBadge}
                        </span>
                      ) : null}
                    </div>
                    <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {item.createdDateLabel}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                    <span className="text-[var(--ink-muted)]">{chapterLabel}</span>
                    <span
                      className={`border px-1.5 py-0.5 text-[12px] ${
                        item.isChapterNote
                          ? "border-[var(--border-control)] bg-[var(--bg-whisper)] text-[var(--ink-secondary)]"
                          : "border-[var(--border-hair)] bg-transparent text-[var(--accent-vermilion-ink)]"
                      }`}
                    >
                      {item.isChapterNote
                        ? p5.annotationsChapterNoteBadge
                        : p5.annotationsQuoteBadge}
                    </span>
                  </div>

                  {isFolded ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-3.5 py-3">
                      <p className="m-0 flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                        <Icon
                          name="lock"
                          size={12}
                          className="shrink-0 text-[var(--accent-vermilion-ink)]"
                        />
                        <span>
                          {formatSiteCopy(p5.recentBubblesSpoilerFoldTemplate, {
                            chapter: item.chapterIndex,
                            title: item.chapterTitle || `第 ${item.chapterIndex} 章`,
                          })}
                        </span>
                      </p>
                      <PaperButton
                        variant="secondary"
                        disabled={Boolean(loadingRefs[item.bubbleRef])}
                        onClick={() => void handleExpand(item.bubbleRef)}
                      >
                        {loadingRefs[item.bubbleRef]
                          ? p5.essayExpanding
                          : p5.recentBubblesExpandAction}
                      </PaperButton>
                    </div>
                  ) : (
                    <>
                      {!item.isChapterNote && quoteText.trim().length > 0 ? (
                        <blockquote className="m-0 border-l-2 border-[var(--accent-vermilion)] pl-3 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.75] text-[var(--ink-secondary)]">
                          {quoteText}
                        </blockquote>
                      ) : null}
                      {noteText.trim().length > 0 ? (
                        <p className="m-0 font-[family-name:var(--font-marginalia)] text-[0.92rem] leading-[1.75] whitespace-pre-wrap text-[var(--ink-primary)]">
                          {noteText}
                        </p>
                      ) : null}
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hair)] pt-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="tabular-nums">
                      {formatSiteCopy(p5.annotationsReactionsTemplate, {
                        agree: item.agreeCount,
                        clever: item.cleverCount,
                      })}
                    </span>
                    {item.repliesCount > 0 ? (
                      <span className="tabular-nums">
                        {formatSiteCopy(p5.annotationsRepliesTemplate, {
                          count: item.repliesCount,
                        })}
                      </span>
                    ) : null}
                  </div>

                  {!isFolded ? (
                    <div className="flex flex-wrap items-center gap-3">
                      {!item.isChapterNote && quoteText.trim().length > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setShareSeed({
                              quoteText,
                              noteText: noteText || null,
                              noteAuthor: item.displayName,
                              sourceTitle: data.bookTitle,
                              sourceAuthor: data.bookAuthor,
                              chapterTitle: chapterLabel,
                              sourceKind: "reading_book",
                              dateLabel: item.createdDateLabel,
                            })
                          }
                          className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1 text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)] hover:underline max-sm:min-h-[44px]"
                        >
                          <Icon name="image" size={12} />
                          <span>{p5.shareCardActionShort}</span>
                        </button>
                      ) : null}
                      {item.isSpoilerFolded ? (
                        <button
                          type="button"
                          onClick={() =>
                            setRevealed((prev) => {
                              const next = { ...prev };
                              delete next[item.bubbleRef];
                              return next;
                            })
                          }
                          className="inline-flex min-h-[36px] cursor-pointer items-center border-0 bg-transparent px-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline max-sm:min-h-[44px]"
                        >
                          [ {p5.recentBubblesCollapseAction} ]
                        </button>
                      ) : null}
                      {!(item.isSpoilerFolded && data.spoilerLockEnabled) ? (
                        <Link
                          href={`/reading/${encodeURIComponent(data.bookSlug)}/${item.chapterIndex}`}
                          className="inline-flex min-h-[36px] items-center text-[var(--accent-vermilion-ink)] no-underline hover:underline max-sm:min-h-[44px]"
                        >
                          {p5.recentBubblesJumpAction}
                        </Link>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {data.totalPages > 1 ? (
        <nav
          aria-label="Pagination"
          className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hair)] pt-4 font-[family-name:var(--font-ui)] text-[12px] font-medium"
        >
          <PaperButton
            variant="secondary"
            disabled={data.page <= 1}
            onClick={() => navigateWith({ page: data.page - 1 })}
          >
            ← {catalog.pages.work.prevChapter}
          </PaperButton>
          <span className="font-[family-name:var(--font-mono)] text-[var(--ink-muted)] tabular-nums">
            {data.page} / {data.totalPages}
          </span>
          <PaperButton
            variant="secondary"
            disabled={data.page >= data.totalPages}
            onClick={() => navigateWith({ page: data.page + 1 })}
          >
            {catalog.pages.work.nextChapter} →
          </PaperButton>
        </nav>
      ) : null}

      <ExcerptShareDialog seed={shareSeed} onClose={() => setShareSeed(null)} />
    </div>
  );
}
