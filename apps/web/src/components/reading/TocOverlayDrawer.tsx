"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import Link from "next/link";
import type { ReadingTocChapterDto } from "@powlshaw/contracts";
import {
  EmptyState,
  HairlineInput,
  Icon,
  PaperButton,
  PaperDrawer,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import type { ReadingBookmarkDto } from "@/server/reading/bookmarks";
import type { ReadingBubbleSearchHitDto, ReadingTextSearchHitDto } from "@/server/reading/search";

export interface TocOverlayDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly bookSlug: string;
  readonly bookTitle: string;
  readonly currentChapterIndex: number;
  readonly spoilerLockEnabled: boolean;
  readonly isReadonlyMode: boolean;
  readonly chapters: readonly ReadingTocChapterDto[];
  readonly bookmarks?: readonly ReadingBookmarkDto[];
  readonly canUseBookmarks?: boolean;
  readonly onAddCurrentBookmark?: (() => Promise<void>) | undefined;
  readonly onUpdateBookmarkNote?: ((id: string, noteLabel: string) => Promise<void>) | undefined;
  readonly onDeleteBookmark?: ((id: string) => Promise<void>) | undefined;
  readonly onJumpToParagraph?: ((chapterIndex: number, paragraphIndex: number) => void) | undefined;
  readonly initialTab?: "toc" | "bookmarks" | "search";
}

function renderHighlighted(text: string, query: string) {
  const needle = query.trim();
  if (!needle) return text;
  const lower = text.toLowerCase();
  const needleLower = needle.toLowerCase();
  const parts: Array<{ readonly text: string; readonly mark: boolean }> = [];
  let cursor = 0;
  let guard = 0;
  while (cursor < text.length && guard < 16) {
    const idx = lower.indexOf(needleLower, cursor);
    if (idx < 0) {
      parts.push({ text: text.slice(cursor), mark: false });
      cursor = text.length;
      break;
    }
    if (idx > cursor) {
      parts.push({ text: text.slice(cursor, idx), mark: false });
    }
    parts.push({ text: text.slice(idx, idx + needle.length), mark: true });
    cursor = idx + needle.length;
    guard += 1;
  }
  if (cursor < text.length) {
    parts.push({ text: text.slice(cursor), mark: false });
  }
  if (parts.length === 0) return text;
  return (
    <>
      {parts.map((part, idx) =>
        part.mark ? (
          <mark key={idx} className="bg-[var(--hl-bg)] px-0.5 text-[var(--ink-primary)]">
            {part.text}
          </mark>
        ) : (
          <span key={idx}>{part.text}</span>
        ),
      )}
    </>
  );
}

/**
 * Left Overlay Co-Reading Drawer (`目录 / 书签 / 检索`):
 * - Overlays the single-column golden folio without squeezing `--measure-book`.
 * - Honors `spoilerLockEnabled` across TOC density, bookmarks, and in-book search.
 * - Uses crisp V6 `IndexTab`-style `2px` vermilion bottom rule for active tab.
 */
export function TocOverlayDrawer({
  open,
  onClose,
  bookSlug,
  bookTitle,
  currentChapterIndex,
  spoilerLockEnabled,
  isReadonlyMode,
  chapters,
  bookmarks = [],
  canUseBookmarks = false,
  onAddCurrentBookmark,
  onUpdateBookmarkNote,
  onDeleteBookmark,
  onJumpToParagraph,
  initialTab = "toc",
}: Readonly<TocOverlayDrawerProps>) {
  const catalog = useSiteCopy();
  const readingCopy = catalog.pages.reading;
  const p5 = useExtraCopy("p5").reading;

  const tabBaseId = useId();
  const [activeTab, setActiveTab] = useState<"toc" | "bookmarks" | "search">(initialTab);
  const prevOpenRef = useRef(open);
  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchAbortRef = useRef<AbortController | null>(null);
  const [editingBookmarkId, setEditingBookmarkId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [bookmarkBusy, setBookmarkBusy] = useState(false);

  const [trackedBookSlug, setTrackedBookSlug] = useState(bookSlug);
  const [searchScope, setSearchScope] = useState<"text" | "bubbles">("text");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchedQueryByScope, setSearchedQueryByScope] = useState<{
    readonly text: string | null;
    readonly bubbles: string | null;
  }>({ text: null, bubbles: null });
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchSpoilerFiltered, setSearchSpoilerFiltered] = useState(spoilerLockEnabled);
  const [textHits, setTextHits] = useState<readonly ReadingTextSearchHitDto[]>([]);
  const [bubbleHits, setBubbleHits] = useState<readonly ReadingBubbleSearchHitDto[]>([]);

  if (trackedBookSlug !== bookSlug) {
    setTrackedBookSlug(bookSlug);
    setSearchQuery("");
    setSearchedQueryByScope({ text: null, bubbles: null });
    setSearching(false);
    setSearchError(null);
    setTextHits([]);
    setBubbleHits([]);
    setEditingBookmarkId(null);
  }

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setActiveTab(initialTab);
    }
    prevOpenRef.current = open;
  }, [initialTab, open]);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
    };
  }, [bookSlug]);

  const runSearch = async (scope: "text" | "bubbles", rawQuery: string) => {
    const q = rawQuery.trim();
    if (!q) {
      setSearchError(p5.bookSearchTooShort);
      return;
    }
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await fetch(
        `/api/reading/${encodeURIComponent(bookSlug)}/search?scope=${encodeURIComponent(scope)}&q=${encodeURIComponent(q)}`,
        { cache: "no-store", signal: controller.signal },
      );
      if (controller.signal.aborted || searchAbortRef.current !== controller) return;
      if (!res.ok) {
        setSearchError(
          res.status === 401
            ? catalog.errors.unauthorized
            : catalog.errors.unexpectedErrorDescription,
        );
        return;
      }
      const data = (await res.json()) as {
        readonly spoilerFiltered?: boolean;
        readonly textHits?: readonly ReadingTextSearchHitDto[];
        readonly bubbleHits?: readonly ReadingBubbleSearchHitDto[];
      };
      if (controller.signal.aborted || searchAbortRef.current !== controller) return;
      setSearchSpoilerFiltered(Boolean(data.spoilerFiltered));
      if (scope === "text") {
        setTextHits(data.textHits ?? []);
        setSearchedQueryByScope((prev) => ({ ...prev, text: q }));
      } else {
        setBubbleHits(data.bubbleHits ?? []);
        setSearchedQueryByScope((prev) => ({ ...prev, bubbles: q }));
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (controller.signal.aborted) return;
      setSearchError(catalog.errors.serviceUnavailableDescription);
    } finally {
      if (searchAbortRef.current === controller) {
        setSearching(false);
      }
    }
  };

  const activeSubmittedQuery = searchedQueryByScope[searchScope];
  const hasSearchedInActiveScope = activeSubmittedQuery !== null;

  const tabItems = [
    { key: "toc", label: `${p5.drawerTabToc} (${chapters.length})` },
    { key: "bookmarks", label: `${p5.drawerTabBookmarks} (${bookmarks.length})` },
    { key: "search", label: p5.drawerTabSearch },
  ] as const;

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIdx: number | null = null;
    if (event.key === "ArrowRight") nextIdx = (index + 1) % tabItems.length;
    else if (event.key === "ArrowLeft") nextIdx = (index - 1 + tabItems.length) % tabItems.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = tabItems.length - 1;
    if (nextIdx === null) return;
    event.preventDefault();
    const nextTab = tabItems[nextIdx];
    if (nextTab) {
      setActiveTab(nextTab.key);
      tabButtonRefs.current[nextIdx]?.focus();
    }
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runSearch(searchScope, searchQuery);
  };

  return (
    <PaperDrawer
      open={open}
      onClose={onClose}
      title={bookTitle}
      side="left"
      widthClass="w-[min(82dvw,320px)] sm:w-[clamp(264px,38dvw,320px)] lg:w-[320px] xl:w-[340px]"
    >
      <div className="flex flex-col gap-4">
        {/* Sharp V6 3-Tab Strip (`目录 / 书签 / 检索`) */}
        <div
          role="tablist"
          aria-label={p5.tocDrawerHeading}
          className="grid grid-cols-3 border-b border-[var(--border-hair)] font-[family-name:var(--font-ui)] text-[12px] font-medium"
        >
          {tabItems.map((tab, idx) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                ref={(node) => {
                  tabButtonRefs.current[idx] = node;
                }}
                id={`${tabBaseId}-tab-${tab.key}`}
                type="button"
                role="tab"
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                aria-controls={`${tabBaseId}-panel-${tab.key}`}
                onClick={() => setActiveTab(tab.key)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`min-h-[42px] cursor-pointer border-0 border-b-2 bg-transparent px-2 transition-colors duration-[140ms] [@media(pointer:coarse)]:min-h-[44px] ${
                  active
                    ? "border-[var(--accent-vermilion)] text-[var(--accent-vermilion-ink)]"
                    : "border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab 1: Table of Contents */}
        {activeTab === "toc" ? (
          <div
            role="tabpanel"
            id={`${tabBaseId}-panel-toc`}
            aria-labelledby={`${tabBaseId}-tab-toc`}
            className="flex flex-col gap-3"
          >
            {spoilerLockEnabled ? (
              <p className="m-0 flex items-start gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.55] text-[var(--ink-muted)]">
                <Icon
                  name="lock"
                  size={12}
                  className="mt-0.5 shrink-0 text-[var(--accent-vermilion-ink)]"
                />
                <span>{p5.tocLockedHint}</span>
              </p>
            ) : isReadonlyMode ? (
              <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.55] text-[var(--ink-muted)]">
                {p5.tocReadonlyNotice}
              </p>
            ) : null}

            <nav aria-label={p5.tocDrawerHeading}>
              <ol className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
                {chapters.map((chapter) => {
                  const isCurrent = chapter.chapterIndex === currentChapterIndex;
                  if (chapter.isLockedBySpoiler) {
                    return (
                      <li
                        key={chapter.chapterIndex}
                        data-toc-locked="true"
                        className="flex min-h-[46px] items-center justify-between gap-2 px-2.5 py-2 text-[var(--ink-muted)]"
                      >
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                            {String(chapter.chapterIndex).padStart(2, "0")}
                          </span>
                          <span className="truncate font-[family-name:var(--font-body-serif)] text-[0.92rem]">
                            {chapter.title}
                          </span>
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          <Icon name="lock" size={12} />
                          <span>{readingCopy.spoilerLockedChapterLabel}</span>
                        </span>
                      </li>
                    );
                  }

                  return (
                    <li key={chapter.chapterIndex}>
                      <Link
                        href={`/reading/${encodeURIComponent(bookSlug)}/${chapter.chapterIndex}`}
                        onClick={onClose}
                        aria-current={isCurrent ? "page" : undefined}
                        className={`flex min-h-[46px] items-center justify-between gap-2 px-2.5 py-2 no-underline transition-colors duration-[140ms] ${
                          isCurrent
                            ? "border-l-2 border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                            : "text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                        }`}
                      >
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                            {String(chapter.chapterIndex).padStart(2, "0")}
                          </span>
                          <span className="truncate font-[family-name:var(--font-body-serif)] text-[0.94rem]">
                            {chapter.title}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                          {chapter.bubbleDensityCount !== null && chapter.bubbleDensityCount > 0 ? (
                            <span className="text-[var(--accent-vermilion-ink)] tabular-nums">
                              {formatSiteCopy(p5.tocBubblesCountTemplate, {
                                count: chapter.bubbleDensityCount,
                              })}
                            </span>
                          ) : null}
                          {chapter.isCompleted ? (
                            <Icon
                              name="check"
                              size={13}
                              label={p5.tocCompletedMark}
                              className="text-[var(--ink-secondary)]"
                            />
                          ) : null}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
            </nav>
          </div>
        ) : null}

        {/* Tab 2: Cross-Device Bookmarks */}
        {activeTab === "bookmarks" ? (
          <div
            role="tabpanel"
            id={`${tabBaseId}-panel-bookmarks`}
            aria-labelledby={`${tabBaseId}-tab-bookmarks`}
            className="flex flex-col gap-3"
          >
            {canUseBookmarks && onAddCurrentBookmark ? (
              <PaperButton
                type="button"
                variant="secondary"
                disabled={bookmarkBusy}
                onClick={async () => {
                  setBookmarkBusy(true);
                  try {
                    await onAddCurrentBookmark();
                  } finally {
                    setBookmarkBusy(false);
                  }
                }}
              >
                <Icon name="bookmark" size={13} />
                <span>{p5.bookmarkAddAction}</span>
              </PaperButton>
            ) : null}

            {bookmarks.length === 0 ? (
              <EmptyState message={p5.bookmarkEmpty} />
            ) : (
              <ul className="m-0 list-none divide-y divide-[var(--border-hair)] border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-0">
                {bookmarks.map((bm) => {
                  const isEditing = editingBookmarkId === bm.id;
                  return (
                    <li key={bm.id} className="space-y-2 p-3">
                      <div className="flex items-start justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                        <span className="text-[var(--ink-primary)]">
                          {formatSiteCopy(p5.bookmarkJumpTemplate, {
                            chapter: bm.chapterIndex,
                            paragraph: bm.paragraphIndex + 1,
                          })}
                          {bm.chapterTitle ? ` · ${bm.chapterTitle}` : ""}
                        </span>
                        <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {bm.createdDateLabel}
                        </span>
                      </div>

                      {bm.quoteSnippet ? (
                        <blockquote className="m-0 border-l-2 border-[var(--accent-vermilion)] pl-2.5 font-[family-name:var(--font-body-serif)] text-[0.86rem] leading-[1.65] text-[var(--ink-secondary)]">
                          {bm.quoteSnippet}
                        </blockquote>
                      ) : null}

                      {isEditing ? (
                        <form
                          className="flex items-end gap-2"
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (!onUpdateBookmarkNote) return;
                            setBookmarkBusy(true);
                            try {
                              await onUpdateBookmarkNote(bm.id, noteDraft);
                              setEditingBookmarkId(null);
                            } finally {
                              setBookmarkBusy(false);
                            }
                          }}
                        >
                          <div className="min-w-0 flex-1">
                            <HairlineInput
                              label={p5.bookmarkNoteSave}
                              value={noteDraft}
                              onChange={(e) => setNoteDraft(e.target.value)}
                              placeholder={p5.bookmarkNotePlaceholder}
                              maxLength={120}
                            />
                          </div>
                          <PaperButton type="submit" variant="secondary" disabled={bookmarkBusy}>
                            {p5.bookmarkNoteSave}
                          </PaperButton>
                        </form>
                      ) : bm.noteLabel ? (
                        <p className="m-0 font-[family-name:var(--font-marginalia)] text-[0.88rem] text-[var(--ink-primary)]">
                          {bm.noteLabel}
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                        {bm.chapterIndex === currentChapterIndex && onJumpToParagraph ? (
                          <button
                            type="button"
                            onClick={() => {
                              onJumpToParagraph(bm.chapterIndex, bm.paragraphIndex);
                              onClose();
                            }}
                            className="inline-flex min-h-[36px] cursor-pointer items-center border-0 bg-transparent px-0 text-[var(--accent-vermilion-ink)] hover:underline max-sm:min-h-[44px]"
                          >
                            {p5.recentBubblesJumpAction}
                          </button>
                        ) : (
                          <Link
                            href={`/reading/${encodeURIComponent(bookSlug)}/${bm.chapterIndex}?p=${bm.paragraphIndex}`}
                            onClick={onClose}
                            className="inline-flex min-h-[36px] items-center text-[var(--accent-vermilion-ink)] no-underline hover:underline max-sm:min-h-[44px]"
                          >
                            {p5.recentBubblesJumpAction}
                          </Link>
                        )}

                        <div className="flex items-center gap-3 text-[var(--ink-muted)]">
                          {onUpdateBookmarkNote ? (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingBookmarkId(isEditing ? null : bm.id);
                                setNoteDraft(bm.noteLabel);
                              }}
                              className="inline-flex min-h-[36px] cursor-pointer items-center border-0 bg-transparent px-1 hover:text-[var(--ink-primary)] hover:underline max-sm:min-h-[44px]"
                            >
                              {isEditing ? p5.matrixForwardCancelAction : p5.bookmarkNoteEdit}
                            </button>
                          ) : null}
                          {onDeleteBookmark ? (
                            <button
                              type="button"
                              disabled={bookmarkBusy}
                              onClick={async () => {
                                setBookmarkBusy(true);
                                try {
                                  await onDeleteBookmark(bm.id);
                                } finally {
                                  setBookmarkBusy(false);
                                }
                              }}
                              className="inline-flex min-h-[36px] cursor-pointer items-center border-0 bg-transparent px-1 hover:text-[var(--accent-vermilion-ink)] hover:underline max-sm:min-h-[44px]"
                            >
                              {p5.bookmarkDeleteAction}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : null}

        {/* Tab 3: Spoiler-Safe Full-Text & Bubble Search */}
        {activeTab === "search" ? (
          <div
            role="tabpanel"
            id={`${tabBaseId}-panel-search`}
            aria-labelledby={`${tabBaseId}-tab-search`}
            className="flex flex-col gap-3"
          >
            <form onSubmit={handleSearchSubmit} className="space-y-2.5">
              <div className="grid grid-cols-2 gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                {(
                  [
                    { key: "text", label: p5.bookSearchScopeText },
                    { key: "bubbles", label: p5.bookSearchScopeBubbles },
                  ] as const
                ).map((item) => {
                  const active = searchScope === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setSearchScope(item.key);
                        if (searchQuery.trim()) void runSearch(item.key, searchQuery);
                      }}
                      className={`min-h-[38px] cursor-pointer border [@media(pointer:coarse)]:min-h-[44px] ${
                        active
                          ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                          : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <HairlineInput
                    label={p5.drawerTabSearch}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={p5.bookSearchPlaceholder}
                    maxLength={64}
                  />
                </div>
                <PaperButton type="submit" variant="secondary" disabled={searching}>
                  {searching ? p5.essayExpanding : p5.bookSearchSubmit}
                </PaperButton>
              </div>
            </form>

            {searchSpoilerFiltered || spoilerLockEnabled ? (
              <p className="m-0 flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                <Icon
                  name="lock"
                  size={12}
                  className="shrink-0 text-[var(--accent-vermilion-ink)]"
                />
                <span>{p5.bookSearchSpoilerNotice}</span>
              </p>
            ) : null}

            {searchError ? <StatusNotice variant="error">{searchError}</StatusNotice> : null}

            {!hasSearchedInActiveScope ? (
              <p className="m-0 border border-dashed border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-muted)]">
                {p5.bookSearchHint}
              </p>
            ) : searchScope === "text" ? (
              textHits.length === 0 ? (
                <EmptyState message={p5.bookSearchEmpty} />
              ) : (
                <ul className="m-0 list-none divide-y divide-[var(--border-hair)] border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-0">
                  {textHits.map((hit, idx) => (
                    <li key={`${hit.chapterIndex}-${idx}`}>
                      <Link
                        href={`/reading/${encodeURIComponent(bookSlug)}/${hit.chapterIndex}`}
                        onClick={onClose}
                        className="block space-y-1 p-3 no-underline hover:bg-[var(--bg-whisper)]"
                      >
                        <div className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                          第 {hit.chapterIndex} 章 · {hit.chapterTitle}
                        </div>
                        <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.86rem] leading-[1.65] text-[var(--ink-secondary)]">
                          {renderHighlighted(hit.snippet, activeSubmittedQuery ?? "")}
                        </p>
                      </Link>
                    </li>
                  ))}
                </ul>
              )
            ) : bubbleHits.length === 0 ? (
              <EmptyState message={p5.bookSearchEmpty} />
            ) : (
              <ul className="m-0 list-none divide-y divide-[var(--border-hair)] border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-0">
                {bubbleHits.map((hit) => {
                  const targetHref = `/reading/${encodeURIComponent(bookSlug)}/${hit.chapterIndex}${
                    hit.paragraphIndex >= 0 ? `?p=${hit.paragraphIndex}` : ""
                  }#bubble-${encodeURIComponent(hit.bubbleRef)}`;
                  return (
                    <li key={hit.bubbleRef}>
                      <Link
                        href={targetHref}
                        onClick={onClose}
                        className="block space-y-1 p-3 no-underline hover:bg-[var(--bg-whisper)]"
                      >
                        <div className="flex items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                          <span className="text-[var(--ink-primary)]">{hit.displayName}</span>
                          <span className="text-[var(--ink-muted)]">第 {hit.chapterIndex} 章</span>
                        </div>
                        {hit.quoteExact ? (
                          <p className="m-0 border-l-2 border-[var(--accent-vermilion)] pl-2 font-[family-name:var(--font-body-serif)] text-[0.84rem] text-[var(--ink-secondary)]">
                            {renderHighlighted(hit.quoteExact, activeSubmittedQuery ?? "")}
                          </p>
                        ) : null}
                        {hit.noteText ? (
                          <p className="m-0 font-[family-name:var(--font-marginalia)] text-[0.88rem] text-[var(--ink-primary)]">
                            {renderHighlighted(hit.noteText, activeSubmittedQuery ?? "")}
                          </p>
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hair)] pt-3">
          <Link
            href={`/reading/${encodeURIComponent(bookSlug)}`}
            onClick={onClose}
            className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
          >
            {p5.backToBookLink}
          </Link>
          <Link
            href={`/reading/${encodeURIComponent(bookSlug)}/annotations`}
            onClick={onClose}
            className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] no-underline hover:underline"
          >
            {p5.recentBubblesViewAllAction}
          </Link>
        </div>
      </div>
    </PaperDrawer>
  );
}
