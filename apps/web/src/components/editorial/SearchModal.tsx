"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  SEARCH_PUBLIC_GROUPS,
  type SearchHitDto,
  type SearchPublicGroupKey,
  type SearchResponseDto,
} from "@powlshaw/contracts";
import { Icon, PaperDialog } from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";

export interface SearchModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly shortcutLabel: string;
}

interface FlatResultEntry {
  readonly key: string;
  readonly groupLabel: string;
  readonly hit: SearchHitDto;
}

function renderExcerptSegments(segments: SearchHitDto["excerptSegments"]) {
  return segments.map((seg, idx) =>
    seg.highlighted ? (
      <mark key={idx} className="bg-[var(--hl-bg)] px-0.5 text-[var(--ink-primary)]">
        {seg.text}
      </mark>
    ) : (
      <span key={idx}>{seg.text}</span>
    ),
  );
}

export function SearchModal({ open, onClose, shortcutLabel }: Readonly<SearchModalProps>) {
  const catalog = useSiteCopy();
  const p3Copy = useExtraCopy("p3");

  const router = useRouter();
  const modalCopy = catalog.chrome.searchModal;
  const p3 = p3Copy.search;
  const statusCopy = catalog.chrome.status;

  const [query, setQuery] = useState<string>("");
  const [response, setResponse] = useState<SearchResponseDto | null>(null);
  const [showLoadingText, setShowLoadingText] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [revealedIds, setRevealedIds] = useState<ReadonlySet<string>>(new Set());

  const inputRef = useRef<HTMLInputElement | null>(null);
  const responseVersionRef = useRef(0);
  const listboxId = useId();
  const trimmedQuery = query.trim();
  const currentResponse = response?.query === trimmedQuery ? response : null;
  const clearCachedResults = useCallback(() => {
    responseVersionRef.current += 1;
    setResponse(null);
    setActiveIndex(-1);
    setErrorText(null);
    setShowLoadingText(false);
    setRevealedIds(new Set());
  }, []);

  const groupLabels: Readonly<Record<SearchPublicGroupKey, string>> = useMemo(
    () => ({
      works: modalCopy.groupWorks,
      authors: modalCopy.groupAuthors,
      reviews: modalCopy.groupReviews,
      essays: modalCopy.groupEssays,
      salon: modalCopy.groupSalon,
      book_chapters: modalCopy.groupBookChapters,
    }),
    [modalCopy],
  );

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  useEffect(() => {
    window.addEventListener("ps-search-close", clearCachedResults);
    window.addEventListener("ps-auth-change", clearCachedResults);
    return () => {
      window.removeEventListener("ps-search-close", clearCachedResults);
      window.removeEventListener("ps-auth-change", clearCachedResults);
    };
  }, [clearCachedResults]);

  const handleClose = () => {
    clearCachedResults();
    onClose();
  };

  const handleQueryChange = (nextVal: string) => {
    setQuery(nextVal);
    clearCachedResults();
  };

  // Debounced live query to `GET /api/search?q=...` with 400ms delayed pure-typography loading notice
  useEffect(() => {
    if (!open || Array.from(trimmedQuery).length < 2) return;

    const controller = new AbortController();
    const responseVersion = responseVersionRef.current;
    let loadingTimer: number | null = null;
    const debounceTimer = window.setTimeout(async () => {
      loadingTimer = window.setTimeout(() => setShowLoadingText(true), 400);
      setErrorText(null);
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmedQuery)}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || responseVersion !== responseVersionRef.current) return;
        if (!res.ok) {
          clearCachedResults();
          setErrorText(catalog.errors.unexpectedErrorDescription);
          return;
        }
        const data = (await res.json()) as SearchResponseDto;
        if (
          controller.signal.aborted ||
          responseVersion !== responseVersionRef.current ||
          data.query !== trimmedQuery
        ) {
          return;
        }
        setResponse(data);
        setActiveIndex(data.totalCount > 0 ? 0 : -1);
      } catch (err) {
        if (
          controller.signal.aborted ||
          responseVersion !== responseVersionRef.current ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        clearCachedResults();
        setErrorText(catalog.errors.serviceUnavailableTitle);
      } finally {
        if (loadingTimer !== null) window.clearTimeout(loadingTimer);
        if (!controller.signal.aborted && responseVersion === responseVersionRef.current) {
          setShowLoadingText(false);
        }
      }
    }, 380);

    return () => {
      window.clearTimeout(debounceTimer);
      if (loadingTimer !== null) window.clearTimeout(loadingTimer);
      controller.abort();
    };
  }, [
    catalog.errors.serviceUnavailableTitle,
    catalog.errors.unexpectedErrorDescription,
    clearCachedResults,
    open,
    trimmedQuery,
  ]);

  const flatEntries = useMemo<readonly FlatResultEntry[]>(() => {
    if (!currentResponse) return [];
    const list: FlatResultEntry[] = [];
    for (const groupKey of SEARCH_PUBLIC_GROUPS) {
      const hits = currentResponse.groups[groupKey] ?? [];
      hits.forEach((hit, idx) => {
        list.push({
          key: `${groupKey}:${hit.href}:${idx}`,
          groupLabel: groupLabels[groupKey],
          hit,
        });
      });
    }
    if (currentResponse.myBubbles && currentResponse.myBubbles.length > 0) {
      currentResponse.myBubbles.forEach((hit, idx) => {
        list.push({
          key: `myBubbles:${hit.href}:${idx}`,
          groupLabel: modalCopy.groupMyBubbles,
          hit,
        });
      });
    }
    return list;
  }, [groupLabels, modalCopy.groupMyBubbles, currentResponse]);

  const active = flatEntries[activeIndex];
  const optionId = (index: number) => `${listboxId}-option-${index}`;
  const optionProps = (index: number, label: string) => ({
    id: optionId(index),
    role: "option" as const,
    tabIndex: -1,
    "aria-label": label,
    "aria-selected": index === activeIndex,
    "aria-posinset": index + 1,
    "aria-setsize": flatEntries.length,
    // Scrolling can fire mouseenter under a stationary pointer.
    onMouseMove: () => setActiveIndex(index),
  });
  const searchHref = trimmedQuery ? `/search?q=${encodeURIComponent(trimmedQuery)}` : "/search";

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (flatEntries.length === 0) return;
      event.preventDefault();
      const count = flatEntries.length;
      const nextIndex =
        event.key === "ArrowDown"
          ? (activeIndex + 1) % count
          : (Math.max(activeIndex, 0) + count - 1) % count;
      setActiveIndex(nextIndex);
      document.getElementById(optionId(nextIndex))?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      handleClose();
      router.push(active?.hit.href ?? searchHref);
      return;
    }
    if (event.key === "ArrowRight" || (event.key === " " && activeIndex >= 0)) {
      if (active && active.hit.isSpoilerZone && !revealedIds.has(active.key)) {
        event.preventDefault();
        setRevealedIds((prev) => new Set(prev).add(active.key));
      }
    }
  };

  const quickLinks = [
    { label: p3.modalQuickHome, href: "/home" },
    { label: p3.modalQuickPowlshaw, href: "/powlshaw" },
    { label: p3.modalQuickEvents, href: "/events" },
    { label: p3.modalQuickWander, href: "/wander" },
    { label: catalog.pages.reviews.askboxTitle, href: "/askbox" },
    { label: p3.modalQuickAbout, href: "/about" },
  ] as const;

  return (
    <PaperDialog open={open} onClose={handleClose} title={modalCopy.dialogTitle}>
      <div className="flex flex-col gap-4">
        {/* Search Input + Platform Shortcut Badge */}
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            handleClose();
            router.push(searchHref);
          }}
          className="flex items-center gap-2 border-b border-[var(--border-control)] focus-within:border-b-2 focus-within:border-[var(--ink-primary)]"
        >
          <Icon name="search" size={16} className="text-[var(--ink-muted)]" />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={flatEntries.length > 0}
            aria-controls={flatEntries.length > 0 ? listboxId : undefined}
            aria-activedescendant={active ? optionId(activeIndex) : undefined}
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={modalCopy.inputPlaceholder}
            aria-label={modalCopy.dialogTitle}
            className="ps-search-modal-input min-h-[44px] w-full border-0 bg-transparent px-0 py-1.5 font-[family-name:var(--font-body-serif)] text-[16px] text-[var(--ink-primary)] focus:outline-none sm:text-[0.95rem]"
          />
          <kbd
            lang="en"
            className="hidden shrink-0 border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)] sm:inline-block"
          >
            {shortcutLabel}
          </kbd>
        </form>

        {/* Delayed pure-typography loading indicator (zero spinner) */}
        {showLoadingText ? (
          <p className="m-0 py-2 font-[family-name:var(--font-body-serif)] text-[0.9rem] text-[var(--ink-muted)]">
            {statusCopy.loadingDelayed}
          </p>
        ) : null}

        {errorText ? (
          <p className="m-0 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
            {errorText}
          </p>
        ) : null}

        {/* Empty query: Quick Links */}
        {!trimmedQuery ? (
          <div className="flex flex-col gap-2">
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--ink-muted)]">
              {modalCopy.quickLinksHeading}
            </p>
            <div className="flex flex-wrap gap-2">
              {quickLinks.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={handleClose}
                  className="inline-flex min-h-[36px] items-center border border-[var(--border-hair)] bg-[var(--bg-page)] px-3 font-[family-name:var(--font-body-serif)] text-[0.875rem] text-[var(--ink-primary)] no-underline transition-colors hover:border-[var(--ink-primary)] max-sm:min-h-[44px]"
                >
                  {item.label}
                </Link>
              ))}
            </div>
          </div>
        ) : null}

        {/* Grouped Live Results */}
        {trimmedQuery && currentResponse ? (
          flatEntries.length === 0 ? (
            <p className="m-0 py-3 font-[family-name:var(--font-body-serif)] text-[0.9rem] text-[var(--ink-muted)]">
              {formatSiteCopy(catalog.empty.searchNoResultsTemplate, { query: trimmedQuery })}
            </p>
          ) : (
            <div
              id={listboxId}
              role="listbox"
              aria-label={modalCopy.dialogTitle}
              onClickCapture={(event) => {
                if (currentResponse.query !== inputRef.current?.value.trim()) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              }}
              className="flex max-h-[52vh] flex-col gap-4 overflow-y-auto pr-1"
            >
              {SEARCH_PUBLIC_GROUPS.map((groupKey) => {
                const hits = currentResponse.groups[groupKey] ?? [];
                if (hits.length === 0) return null;
                return (
                  <div
                    key={groupKey}
                    role="group"
                    aria-label={groupLabels[groupKey]}
                    className="flex flex-col gap-1"
                  >
                    <div
                      aria-hidden="true"
                      className="border-b border-[var(--border-hair)] pb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--ink-muted)]"
                    >
                      {groupLabels[groupKey]}
                    </div>
                    <ul role="none" className="m-0 flex list-none flex-col p-0">
                      {hits.map((hit, idx) => {
                        const entryKey = `${groupKey}:${hit.href}:${idx}`;
                        const flatIdx = flatEntries.findIndex((e) => e.key === entryKey);
                        const isActive = flatIdx === activeIndex;
                        const isRevealed = !hit.isSpoilerZone || revealedIds.has(entryKey);
                        return (
                          <li
                            key={entryKey}
                            role="none"
                            className="border-b border-[var(--row-rule-l3)] last:border-b-0"
                          >
                            {isRevealed ? (
                              <Link
                                {...optionProps(flatIdx, hit.title)}
                                href={hit.href}
                                onClick={handleClose}
                                className={`flex flex-col gap-0.5 px-2 py-2 no-underline transition-colors ${
                                  isActive
                                    ? "bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                                    : "text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                                }`}
                              >
                                <div className="flex items-baseline justify-between gap-2">
                                  <span className="truncate font-[family-name:var(--font-display-serif)] text-[0.94rem] text-[var(--ink-primary)]">
                                    {hit.title}
                                  </span>
                                  {hit.subtitleMeta ? (
                                    <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                                      {hit.subtitleMeta}
                                    </span>
                                  ) : null}
                                </div>
                                {hit.excerptSegments.length > 0 ? (
                                  <span className="line-clamp-1 font-[family-name:var(--font-body-serif)] text-[0.82rem] text-[var(--ink-secondary)]">
                                    {renderExcerptSegments(hit.excerptSegments)}
                                  </span>
                                ) : null}
                              </Link>
                            ) : (
                              <button
                                {...optionProps(flatIdx, modalCopy.spoilerFoldLabel)}
                                type="button"
                                onClick={() => {
                                  setActiveIndex(flatIdx);
                                  setRevealedIds((prev) => new Set(prev).add(entryKey));
                                  inputRef.current?.focus({ preventScroll: true });
                                }}
                                className={`flex min-h-[44px] w-full cursor-pointer items-center justify-between border-0 px-2 py-2 text-left font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] ${
                                  isActive
                                    ? "bg-[var(--bg-whisper)]"
                                    : "bg-transparent hover:bg-[var(--bg-whisper)]"
                                }`}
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

              {currentResponse.myBubbles && currentResponse.myBubbles.length > 0 ? (
                <div
                  role="group"
                  aria-label={modalCopy.groupMyBubbles}
                  className="flex flex-col gap-1"
                >
                  <div
                    aria-hidden="true"
                    className="border-b border-[var(--border-hair)] pb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--accent-vermilion-ink)]"
                  >
                    {modalCopy.groupMyBubbles}
                  </div>
                  <ul role="none" className="m-0 flex list-none flex-col p-0">
                    {currentResponse.myBubbles.map((hit, idx) => {
                      const entryKey = `myBubbles:${hit.href}:${idx}`;
                      const flatIdx = flatEntries.findIndex((e) => e.key === entryKey);
                      const isActive = flatIdx === activeIndex;
                      return (
                        <li
                          key={entryKey}
                          role="none"
                          className="border-b border-[var(--row-rule-l3)] last:border-b-0"
                        >
                          <Link
                            {...optionProps(flatIdx, hit.title)}
                            href={hit.href}
                            onClick={handleClose}
                            className={`flex flex-col gap-0.5 px-2 py-2 no-underline ${
                              isActive ? "bg-[var(--bg-whisper)]" : "hover:bg-[var(--bg-whisper)]"
                            }`}
                          >
                            <span className="truncate font-[family-name:var(--font-display-serif)] text-[0.92rem] text-[var(--ink-primary)]">
                              {hit.title}
                            </span>
                            {hit.excerptSegments.length > 0 ? (
                              <span className="line-clamp-1 font-[family-name:var(--font-marginalia)] text-[0.84rem] text-[var(--ink-secondary)]">
                                {renderExcerptSegments(hit.excerptSegments)}
                              </span>
                            ) : null}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
            </div>
          )
        ) : null}

        {/* Footer: Keyboard Hint + Jump to Full `/search` */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hair)] pt-3">
          <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            {Array.from(trimmedQuery).length === 1
              ? "按 Enter 立即搜索单字或符号"
              : modalCopy.keyboardHint}
          </p>
          <Link
            href={searchHref}
            onClick={handleClose}
            className="font-[family-name:var(--font-body-serif)] text-[0.875rem] text-[var(--accent-vermilion-ink)] underline decoration-[var(--accent-vermilion-ink)] underline-offset-[0.22em]"
          >
            {trimmedQuery
              ? formatSiteCopy(p3.modalViewAllTemplate, { query: trimmedQuery })
              : `${catalog.pages.home.viewAllWorksLink} →`}
          </Link>
        </div>
      </div>
    </PaperDialog>
  );
}
