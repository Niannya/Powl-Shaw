"use client";

import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type {
  MarginBubbleViewDto,
  PublicAuthorLinkDto,
  ReadingWorkbenchDto,
} from "@powlshaw/contracts";
import {
  ArictiaButton,
  Fleuron,
  Icon,
  MarginBubbleDrop,
  PaperButton,
  RouteHeadingFocus,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy, P5_UI_COPY } from "@/config/site-copy";
import { useRegisterBookShellOverrides } from "@/lib/ui/book-shell-context";
import { useOfflineReadingSync } from "@/lib/ui/use-offline-reading-sync";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";
import {
  applyBubbleQuoteHighlights,
  clearBubbleQuoteHighlights,
  collectProseParagraphs,
  rebindChapterBubbles,
  type CapturedSelectionAnchor,
  type ReboundChapterBubbles,
} from "@/lib/ui/bubble-anchors";
import {
  flushPendingReadingProgress,
  postReadingProgress,
  sendReadingProgressBeacon,
  type ReadingProgressPayload,
} from "@/lib/ui/reading-progress-beacon";
import { BubbleNotesDrawer } from "./BubbleNotesDrawer";
import { ExcerptShareDialog, type ExcerptShareSeed } from "./ExcerptShareDialog";
import { SelectionFloatBar } from "./SelectionFloatBar";
import { TocOverlayDrawer } from "./TocOverlayDrawer";

export interface ReadingRoomClientProps {
  readonly initialWorkbench: ReadingWorkbenchDto;
  readonly ownAuthors: readonly PublicAuthorLinkDto[];
  /** Pen name chosen when enrolling in this book (or `null` for account default). */
  readonly defaultAuthorSlug?: string | null;
}

interface DropHostEntry {
  readonly paragraphIndex: number;
  readonly host: HTMLSpanElement;
  readonly count: number;
}

/**
 * Refactoring UI Constraint Brief (`07 §3.3`, `D74`, `D75`):
 * - Primary focus: Pure centered single-column golden folio (`--measure-book`), zero permanent sidebars.
 * - Secondary focus: On-demand left overlay TOC drawer (spoiler-masked density) & right/bottom overlay Notes drawer
 *   (pinned top 「整章总批」 slot via `paragraph_index = -1`).
 * - Tertiary focus: `20px` frameless vermilion droplets at paragraph ends, `1px dotted` zero-jitter underlines,
 *   debounced `selectionchange` safe-area bar, monotonic `sendBeacon` progress telemetry.
 */
export function ReadingRoomClient({
  initialWorkbench,
  ownAuthors,
  defaultAuthorSlug = null,
}: Readonly<ReadingRoomClientProps>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const readingCopy = catalog.pages.reading;
  const readerBar = catalog.chrome.readerBar;
  const p5 = P5_UI_COPY.reading;

  const [workbench, setWorkbench] = useState<ReadingWorkbenchDto>(initialWorkbench);
  const [tocOpen, setTocOpen] = useState<boolean>(false);
  const [notesOpen, setNotesOpen] = useState<boolean>(false);
  const [bubblesVisible, setBubblesVisible] = useState<boolean>(true);
  const [focusedParagraphIndex, setFocusedParagraphIndex] = useState<number | null>(null);
  const [pendingAnchor, setPendingAnchor] = useState<CapturedSelectionAnchor | null>(null);
  const [composeMode, setComposeMode] = useState<"quote" | "chapter_note">("quote");
  const [togglingLock, setTogglingLock] = useState<boolean>(false);
  const [advancingChapter, setAdvancingChapter] = useState<boolean>(false);
  const [savingQuickPrivate, setSavingQuickPrivate] = useState<boolean>(false);
  const [markingDone, setMarkingDone] = useState<boolean>(false);
  const [shareSeed, setShareSeed] = useState<ExcerptShareSeed | null>(null);
  const [publishChoice, setPublishToWall] = useState<boolean | null>(null);
  const [defaultPublic, setDefaultPublic] = useState(false);
  const publishToWall = publishChoice ?? defaultPublic;
  useEffect(() => {
    if (
      !initialWorkbench.viewerEnrollment.isEnrolled ||
      !initialWorkbench.currentChapter.isFinalChapter
    )
      return;
    const controller = new AbortController();
    void fetch("/api/profile?preferences", { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        if (res.ok) {
          const pref: { defaultMarkPublic: boolean } = await res.json();
          if (!controller.signal.aborted) setDefaultPublic(pref.defaultMarkPublic);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [
    initialWorkbench.viewerEnrollment.isEnrolled,
    initialWorkbench.currentChapter.isFinalChapter,
  ]);
  const [bannerNotice, setBannerNotice] = useState<{
    readonly variant: "success" | "error" | "info";
    readonly text: string;
  } | null>(null);

  const [rebound, setRebound] = useState<ReboundChapterBubbles | null>(null);
  const [dropHosts, setDropHosts] = useState<readonly DropHostEntry[]>([]);

  const proseRef = useRef<HTMLDivElement | null>(null);
  const scrollParagraphRef = useRef<number>(initialWorkbench.viewerEnrollment.lastScrollParagraph);
  const lastReportedRef = useRef<{ paragraph: number; at: number }>({
    paragraph: initialWorkbench.viewerEnrollment.lastScrollParagraph,
    at: 0,
  });

  const { book, viewerEnrollment, tocChapters, currentChapter, bubbles, coReaderOptions } =
    workbench;

  const offlineChapterPayload = useMemo(() => {
    const html = currentChapter.sanitizedHtml;
    if (!html || html.trim().length === 0) return null;
    return {
      key: `reading:${book.slug}:${currentChapter.chapterIndex}`,
      kind: "reading" as const,
      title: book.title,
      subtitle: currentChapter.title,
      authorLabel: book.bookAuthor,
      href: `/reading/${encodeURIComponent(book.slug)}/${currentChapter.chapterIndex}`,
      wordCount: currentChapter.wordCount,
      contentHtml: html,
    };
  }, [
    book.bookAuthor,
    book.slug,
    book.title,
    currentChapter.chapterIndex,
    currentChapter.sanitizedHtml,
    currentChapter.title,
    currentChapter.wordCount,
  ]);
  const offlineSaveSlot = useOfflineReadingSync(offlineChapterPayload);

  const refreshWorkbench = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/reading/${encodeURIComponent(book.slug)}/workbench?chapter=${currentChapter.chapterIndex}`,
        { cache: "no-store" },
      );
      if (!res.ok) return;
      const fresh = (await res.json()) as ReadingWorkbenchDto;
      setWorkbench(fresh);
    } catch {
      // Preserve current state on transient network error
    }
  }, [book.slug, currentChapter.chapterIndex]);

  const buildProgressPayload = useCallback(
    (overrides?: {
      readonly lastChapterIndex?: number;
      readonly completedChapterIndices?: readonly number[];
      readonly spoilerLockEnabled?: boolean;
    }): ReadingProgressPayload => {
      // Send the chapter currently being read (or the explicit override) clamped to
      // `book.totalChapters`. The server enforces `MAX(last_chapter_index, incoming.chapter)`
      // so earlier-chapter scrolling neither rewinds the frontier nor clobbers the frontier's
      // scroll offset, and stale frontiers from a re-split never trigger HTTP 400.
      const targetChapter = overrides?.lastChapterIndex ?? currentChapter.chapterIndex;
      const safeChapter =
        book.totalChapters > 0
          ? Math.min(Math.max(1, targetChapter), book.totalChapters)
          : targetChapter;
      return {
        bookSlug: book.slug,
        lastChapterIndex: safeChapter,
        lastScrollParagraph: scrollParagraphRef.current,
        completedChapterIndices:
          overrides?.completedChapterIndices ?? viewerEnrollment.completedChapterIndices,
        ...(overrides?.spoilerLockEnabled !== undefined
          ? { spoilerLockEnabled: overrides.spoilerLockEnabled }
          : {}),
        clientRecordedAt: new Date().toISOString(),
      };
    },
    [
      book.slug,
      book.totalChapters,
      currentChapter.chapterIndex,
      viewerEnrollment.completedChapterIndices,
    ],
  );

  // Flush offline progress queue on mount and online reconnection
  useEffect(() => {
    if (!viewerEnrollment.isEnrolled) return;
    void flushPendingReadingProgress();
    const handleOnline = () => {
      void flushPendingReadingProgress();
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [viewerEnrollment.isEnrolled]);

  // Throttled 3.5s scroll progress heartbeat + sendBeacon on background/unload (`07 §4 R3`)
  useEffect(() => {
    if (!viewerEnrollment.isEnrolled) return;

    const measureCurrentParagraph = (): number => {
      const proseEl = proseRef.current;
      if (!proseEl) return scrollParagraphRef.current;
      const paragraphs = collectProseParagraphs(proseEl);
      const viewportProbe = Math.min(window.innerHeight * 0.38, 320);
      let currentIdx = 0;
      for (let i = 0; i < paragraphs.length; i += 1) {
        const rect = paragraphs[i]?.getBoundingClientRect();
        if (rect && rect.top <= viewportProbe) {
          currentIdx = i;
        } else {
          break;
        }
      }
      return currentIdx;
    };

    const onScroll = () => {
      const idx = measureCurrentParagraph();
      scrollParagraphRef.current = idx;
      const now = Date.now();
      if (idx !== lastReportedRef.current.paragraph && now - lastReportedRef.current.at >= 3500) {
        lastReportedRef.current = { paragraph: idx, at: now };
        void postReadingProgress(buildProgressPayload());
      }
    };

    const flushBeacon = () => {
      sendReadingProgressBeacon(buildProgressPayload());
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushBeacon();
      }
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", flushBeacon);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", flushBeacon);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [buildProgressPayload, viewerEnrollment.isEnrolled]);

  // Rebind W3C bubble anchors, apply `1px dotted` CSS highlights, and mount paragraph-end `20px` droplet portals
  useEffect(() => {
    const proseEl = proseRef.current;
    if (!proseEl) return;

    let cancelled = false;
    const hosts: DropHostEntry[] = [];

    const existingHosts = proseEl.querySelectorAll<HTMLElement>('[data-bubble-ui="true"]');
    existingHosts.forEach((node) => node.remove());

    const frameId = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const result = rebindChapterBubbles(proseEl, bubbles);
      setRebound(result);

      if (!bubblesVisible) {
        clearBubbleQuoteHighlights();
        setDropHosts([]);
        return;
      }

      const activeBubbleRef =
        focusedParagraphIndex !== null
          ? (result.byParagraph.get(focusedParagraphIndex)?.[0]?.bubble.bubbleRef ?? null)
          : null;
      applyBubbleQuoteHighlights(result, activeBubbleRef);

      for (const [paragraphIndex, items] of result.byParagraph.entries()) {
        const paraEl = result.paragraphs[paragraphIndex];
        if (!paraEl || items.length === 0) continue;
        const host = document.createElement("span");
        host.setAttribute("data-bubble-ui", "true");
        host.className = "inline-flex align-middle ml-1";
        paraEl.appendChild(host);
        hosts.push({ paragraphIndex, host, count: items.length });
      }
      setDropHosts([...hosts]);
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frameId);
      clearBubbleQuoteHighlights();
      for (const entry of hosts) {
        entry.host.remove();
      }
    };
  }, [bubbles, bubblesVisible, currentChapter.sanitizedHtml, focusedParagraphIndex]);

  const handleToggleSpoilerLock = useCallback(async () => {
    if (!viewerEnrollment.isEnrolled || togglingLock) return;
    setTogglingLock(true);
    setBannerNotice(null);
    const nextEnabled = !viewerEnrollment.spoilerLockEnabled;
    const outcome = await postReadingProgress(
      buildProgressPayload({ spoilerLockEnabled: nextEnabled }),
    );
    if (outcome.ok) {
      setBannerNotice({
        variant: "info",
        text: nextEnabled ? p5.spoilerLockToggledOn : p5.spoilerLockToggledOff,
      });
      await refreshWorkbench();
    } else {
      setBannerNotice({
        variant: "error",
        text: catalog.errors.unexpectedErrorDescription,
      });
    }
    setTogglingLock(false);
  }, [
    catalog.errors.unexpectedErrorDescription,
    buildProgressPayload,
    p5.spoilerLockToggledOff,
    p5.spoilerLockToggledOn,
    refreshWorkbench,
    togglingLock,
    viewerEnrollment.isEnrolled,
    viewerEnrollment.spoilerLockEnabled,
  ]);

  const handleAdvanceNextChapter = async (nextChapterIndex: number) => {
    if (advancingChapter) return;
    setAdvancingChapter(true);
    setBannerNotice(null);
    if (viewerEnrollment.isEnrolled) {
      const mergedCompleted = Array.from(
        new Set([...viewerEnrollment.completedChapterIndices, currentChapter.chapterIndex]),
      ).sort((a, b) => a - b);
      const outcome = await postReadingProgress(
        buildProgressPayload({
          lastChapterIndex: nextChapterIndex,
          completedChapterIndices: mergedCompleted,
        }),
      );
      if (
        !outcome.ok &&
        viewerEnrollment.spoilerLockEnabled &&
        nextChapterIndex > viewerEnrollment.lastChapterIndex
      ) {
        setBannerNotice({ variant: "error", text: p5.advanceChapterErrorNotice });
        setAdvancingChapter(false);
        return;
      }
    }
    router.push(`/reading/${encodeURIComponent(book.slug)}/${nextChapterIndex}`);
    setAdvancingChapter(false);
  };

  const handleQuickPrivateSave = async (anchor: CapturedSelectionAnchor) => {
    if (!viewerEnrollment.canWriteBubbles || savingQuickPrivate) return;
    setSavingQuickPrivate(true);
    setBannerNotice(null);
    try {
      const res = await fetch(`/api/reading/${encodeURIComponent(book.slug)}/bubbles`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetType: "book_chapter",
          targetRef: book.slug,
          chapterIndex: currentChapter.chapterIndex,
          authorSlug: defaultAuthorSlug,
          quoteExact: anchor.quoteExact,
          quotePrefix: anchor.quotePrefix,
          quoteSuffix: anchor.quoteSuffix,
          paragraphIndex: anchor.paragraphIndex,
          charOffsetStart: anchor.charOffsetStart,
          charOffsetEnd: anchor.charOffsetEnd,
          noteText: "",
          visibility: "private_self",
        }),
      });
      if (!res.ok) {
        if (res.status === 429) {
          const errPayload = await res.json().catch(() => null);
          const seconds = parseRetryAfterSeconds(res, errPayload);
          setBannerNotice({ variant: "error", text: formatRetryAfterMessage(seconds) });
        } else {
          setBannerNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
        }
        return;
      }
      setBannerNotice({ variant: "success", text: p5.selectionPrivateSavedNotice });
      await refreshWorkbench();
    } catch {
      setBannerNotice({ variant: "error", text: catalog.errors.serviceUnavailableDescription });
    } finally {
      setSavingQuickPrivate(false);
    }
  };

  const finalIndex = currentChapter.chapterIndex;
  const markedDone = viewerEnrollment.completedChapterIndices.includes(finalIndex);
  const handleFinishChapter = async () => {
    if (!viewerEnrollment.isEnrolled || !currentChapter.isFinalChapter || markingDone || markedDone)
      return;
    setMarkingDone(true);
    setBannerNotice(null);
    try {
      // Finishing a chapter is a progress update, never a publication or a blanket mark on unread chapters.
      const completed = [
        ...new Set([...viewerEnrollment.completedChapterIndices, finalIndex]),
      ].sort((a, b) => a - b);
      const result = await postReadingProgress(
        buildProgressPayload({ completedChapterIndices: completed }),
      );
      if (!result.ok) {
        setBannerNotice({ variant: "error", text: catalog.errors.serviceUnavailableDescription });
        return;
      }
      setWorkbench((previous) => ({
        ...previous,
        viewerEnrollment: {
          ...previous.viewerEnrollment,
          completedChapterIndices: [
            ...new Set([
              ...previous.viewerEnrollment.completedChapterIndices,
              ...(result.data?.completedChapterIndices ?? completed),
            ]),
          ].sort((a, b) => a - b),
        },
        tocChapters: previous.tocChapters.map((ch) =>
          ch.chapterIndex === finalIndex ? { ...ch, isCompleted: true } : ch,
        ),
      }));
      let publishError = false;
      if (publishToWall) {
        // Only this explicit opt-in publishes. `preserveMarkMetadata` keeps any
        // tags, memo, like or pen-name attribution the reader already saved.
        try {
          const res = await fetch(`/api/works/${encodeURIComponent(book.slug)}/mark`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              targetType: "reading_book",
              targetSlug: book.slug,
              authorSlug: ownAuthors[0]?.slug ?? null,
              liked: false,
              readStatus: "done",
              tags: [],
              shortMemo: "",
              ...(publishChoice === null ? {} : { isPublic: true }),
              preserveMarkMetadata: true,
            }),
          });
          publishError = !res.ok;
        } catch {
          publishError = true;
        }
      }
      setBannerNotice(
        publishError
          ? { variant: "error", text: catalog.errors.serviceUnavailableDescription }
          : {
              variant: "success",
              text: publishToWall ? p5.finishBookMarkedNotice : p5.finishChapterRecorded,
            },
      );
    } finally {
      setMarkingDone(false);
    }
  };

  // Register reading-room eyebrow controls inside `(book)` `BookShellFrame` (`07 §3.3`)
  const shellOverrides = useMemo(
    () => ({
      mode: "reading_room" as const,
      backHref: `/reading/${encodeURIComponent(book.slug)}`,
      centerTitle: currentChapter.title,
      showStandardPaper: false,
      tocTrigger: {
        label: readingCopy.tocDrawerTrigger,
        pressed: tocOpen,
        onClick: () => setTocOpen(true),
      },
      ...(viewerEnrollment.isEnrolled
        ? {
            spoilerLock: {
              label: viewerEnrollment.spoilerLockEnabled
                ? readerBar.spoilerLockOn
                : readerBar.spoilerLockOff,
              pressed: viewerEnrollment.spoilerLockEnabled,
              disabled: togglingLock,
              onClick: () => void handleToggleSpoilerLock(),
            },
          }
        : {}),
      bubblesToggle: {
        label: bubblesVisible ? p5.workBubblesToggleOn : p5.workBubblesToggleOff,
        pressed: bubblesVisible,
        onClick: () => setBubblesVisible((prev) => !prev),
      },
      notesTrigger: {
        label: `${readingCopy.notesDrawerTrigger} (${bubbles.length})`,
        compactLabel: readingCopy.notesDrawerTrigger,
        onClick: () => {
          setFocusedParagraphIndex(null);
          setComposeMode("chapter_note");
          setNotesOpen(true);
        },
      },
      ...(offlineSaveSlot ? { offlineSave: offlineSaveSlot } : {}),
    }),
    [
      book.slug,
      bubbles.length,
      bubblesVisible,
      currentChapter.title,
      handleToggleSpoilerLock,
      offlineSaveSlot,
      p5.workBubblesToggleOff,
      p5.workBubblesToggleOn,
      readerBar.spoilerLockOff,
      readerBar.spoilerLockOn,
      readingCopy.notesDrawerTrigger,
      readingCopy.tocDrawerTrigger,
      tocOpen,
      togglingLock,
      viewerEnrollment.isEnrolled,
      viewerEnrollment.spoilerLockEnabled,
    ],
  );
  useRegisterBookShellOverrides(shellOverrides);

  const chapterNotesCount = useMemo(() => bubbles.filter((b) => b.isChapterNote).length, [bubbles]);

  const isRetiredChapter = currentChapter.sanitizedHtml.trim().length === 0;

  return (
    <div className="flex flex-col">
      <RouteHeadingFocus targetId="reading-chapter-heading" />
      <BreadcrumbBar
        hideBack
        items={[
          { label: readingCopy.title, href: "/reading" },
          { label: book.title, href: "/reading/" + encodeURIComponent(book.slug) },
          { label: currentChapter.title },
        ]}
      />

      {/* Chapter Opening Typographic Header (Pure Single-Column Golden Folio) */}
      <header className="mb-[var(--spacing-1)] border-b border-[var(--border-hair)] pb-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
          <span>
            《{book.title}》 · {book.bookAuthor}
          </span>
          <span className="font-[family-name:var(--font-mono)] tabular-nums">
            {String(currentChapter.chapterIndex).padStart(2, "0")} /{" "}
            {String(Math.max(book.totalChapters, currentChapter.chapterIndex)).padStart(2, "0")}
          </span>
        </div>

        <h1
          id="reading-chapter-heading"
          tabIndex={-1}
          className="m-0 mt-3 font-[family-name:var(--font-display-serif)] text-[clamp(1.45rem,2.6vw,1.95rem)] font-normal leading-[1.35] tracking-[0.03em] text-[var(--ink-primary)]"
        >
          {currentChapter.title}
        </h1>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
          <span className="tabular-nums">
            {formatSiteCopy(catalog.pages.work.wordCountTemplate, {
              count: currentChapter.wordCount.toLocaleString("en-US"),
            })}
          </span>
          <button
            type="button"
            onClick={() => {
              setFocusedParagraphIndex(null);
              setComposeMode("chapter_note");
              setNotesOpen(true);
            }}
            className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 border-0 bg-transparent px-1 text-[var(--accent-vermilion-ink)] hover:underline max-sm:min-h-[44px]"
          >
            <Icon name="message-square" size={13} />
            <span>
              {readingCopy.chapterNotesHeading} ({chapterNotesCount}) ·{" "}
              {readingCopy.notesDrawerTrigger} ({bubbles.length})
            </span>
          </button>
        </div>
      </header>

      {bannerNotice ? (
        <div className="mb-5">
          <StatusNotice variant={bannerNotice.variant}>{bannerNotice.text}</StatusNotice>
        </div>
      ) : null}

      {/* Pure Single-Column Chapter Prose (`cjk_indent`, `line-height: 1.92` / mobile `1.78`) */}
      {isRetiredChapter ? (
        <div className="my-6 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] p-5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium leading-[1.7] text-[var(--ink-secondary)]">
          {p5.retiredChapterNotice}
        </div>
      ) : (
        <div
          ref={proseRef}
          data-paragraph-mode="cjk_indent"
          className="ps-prose ps-reading-chapter-prose leading-[1.78] sm:leading-[1.92]"
          dangerouslySetInnerHTML={{ __html: currentChapter.sanitizedHtml }}
        />
      )}

      {/* Portal-Mounted `20px` Frameless Translucent Vermilion Margin Bubble Droplets */}
      {bubblesVisible &&
        dropHosts.map((entry) =>
          createPortal(
            <MarginBubbleDrop
              key={entry.paragraphIndex}
              count={entry.count}
              active={notesOpen && focusedParagraphIndex === entry.paragraphIndex}
              ariaLabel={`${formatSiteCopy(p5.quoteParagraphLabelTemplate, {
                paragraph: entry.paragraphIndex + 1,
              })} · ${entry.count} 枚气泡`}
              onClick={() => {
                setFocusedParagraphIndex(entry.paragraphIndex);
                setComposeMode("quote");
                setNotesOpen(true);
              }}
            />,
            entry.host,
          ),
        )}

      {/* Chapter End Fleuron & Chapter Notes Prompt */}
      <div className="mt-[var(--spacing-2)] flex flex-col items-center gap-5">
        <Fleuron variant="cjk_rings" />

        <div className="flex w-full flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hair)] pt-4">
          <button
            type="button"
            onClick={() => {
              setFocusedParagraphIndex(null);
              setComposeMode("chapter_note");
              setNotesOpen(true);
            }}
            className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-transparent px-3.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
          >
            <Icon name="pen-line" size={13} />
            <span>
              {readingCopy.chapterNotesHeading}（{chapterNotesCount}）
            </span>
          </button>

          <button
            type="button"
            onClick={() => setTocOpen(true)}
            className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border-0 bg-transparent px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
          >
            <Icon name="list" size={14} />
            <span>[ {readingCopy.tocDrawerTrigger} ]</span>
          </button>
        </div>
      </div>

      {/* Orphaned Historical Bubbles Fold (`07 §4 R1`, never force-bound) */}
      {rebound && rebound.orphaned.length > 0 ? (
        <details className="mt-6 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-4 py-3">
          <summary className="cursor-pointer font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]">
            {readingCopy.orphanedBubblesFoldTitle} ({rebound.orphaned.length})
          </summary>
          <ul className="m-0 mt-3 list-none space-y-2.5 p-0">
            {rebound.orphaned.map((bubble: MarginBubbleViewDto) => (
              <li
                key={bubble.bubbleRef}
                className="border-l-2 border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 py-2.5"
              >
                <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {bubble.displayName} · {bubble.createdDateLabel}
                </p>
                {bubble.anchor.exact ? (
                  <p className="m-0 mt-1 font-[family-name:var(--font-body-serif)] text-[0.86rem] text-[var(--ink-secondary)]">
                    「{bubble.anchor.exact}」
                  </p>
                ) : null}
                {bubble.noteText ? (
                  <p className="m-0 mt-1 font-[family-name:var(--font-marginalia)] text-[0.9rem] text-[var(--ink-primary)]">
                    {bubble.noteText}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {/* Final Chapter Completion Prompt */}
      {currentChapter.isFinalChapter ? (
        <section className="mt-8 border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-whisper)] p-5">
          {viewerEnrollment.isEnrolled && (
            <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.8] text-[var(--ink-primary)]">
              {readingCopy.finishBookMarkPrompt}
            </p>
          )}
          {viewerEnrollment.isEnrolled && !markedDone ? (
            <label className="mt-4 flex items-start gap-2.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium leading-[1.7] text-[var(--ink-secondary)]">
              <input
                type="checkbox"
                checked={publishToWall}
                onChange={(event) => setPublishToWall(event.target.checked)}
                className="mt-[3px] size-4 shrink-0 accent-[var(--accent-vermilion)]"
              />
              <span>
                {p5.finishPublishToWallLabel}
                <span className="mt-1 block text-[12px] text-[var(--ink-muted)]">
                  {p5.finishPublishToWallHint}
                </span>
              </span>
            </label>
          ) : null}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {viewerEnrollment.isEnrolled && (
              <PaperButton
                variant="secondary"
                disabled={markingDone || markedDone}
                onClick={() => void handleFinishChapter()}
              >
                {markedDone ? p5.finishChapterRecorded : p5.finishBookMarkAction}
              </PaperButton>
            )}
            <ArictiaButton
              href={`/reading/${encodeURIComponent(book.slug)}/essays/new`}
              tone="zone"
            >
              {readingCopy.writeEssayAction}
            </ArictiaButton>
          </div>
        </section>
      ) : null}

      {/* Chapter Prev / Next Navigation */}
      <nav
        aria-label={p5.tocDrawerHeading}
        className="mt-[var(--spacing-1)] flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hair)] pt-5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium"
      >
        {currentChapter.prevChapterIndex !== null ? (
          <Link
            href={`/reading/${encodeURIComponent(book.slug)}/${currentChapter.prevChapterIndex}`}
            className="inline-flex min-h-[44px] items-center text-[var(--ink-primary)] no-underline hover:text-[var(--accent-vermilion-ink)] hover:underline"
          >
            {p5.prevChapterAction}
          </Link>
        ) : (
          <Link
            href={`/reading/${encodeURIComponent(book.slug)}`}
            className="inline-flex min-h-[44px] items-center text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
          >
            {p5.backToBookLink}
          </Link>
        )}

        {currentChapter.nextChapterIndex !== null ? (
          <button
            type="button"
            disabled={advancingChapter}
            onClick={() => void handleAdvanceNextChapter(currentChapter.nextChapterIndex!)}
            className="inline-flex min-h-[44px] cursor-pointer items-center border border-[var(--ink-primary)] bg-transparent px-4 text-[var(--ink-primary)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-sheet)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {viewerEnrollment.isEnrolled ? p5.nextChapterUnlockAction : p5.nextChapterAction}
          </button>
        ) : null}
      </nav>

      {/* Debounced Safe-Area Floating Selection Bar (`07 §4 R3`) */}
      <SelectionFloatBar
        proseRef={proseRef}
        enabled={!isRetiredChapter}
        showBubbleActions={viewerEnrollment.canWriteBubbles}
        savingQuickPrivate={savingQuickPrivate}
        onDropBubble={
          viewerEnrollment.canWriteBubbles
            ? (anchor) => {
                setPendingAnchor(anchor);
                setFocusedParagraphIndex(anchor.paragraphIndex);
                setComposeMode("quote");
                setNotesOpen(true);
              }
            : undefined
        }
        onQuickPrivateSave={
          viewerEnrollment.canWriteBubbles
            ? (anchor) => void handleQuickPrivateSave(anchor)
            : undefined
        }
        onShareExcerpt={(anchor) =>
          setShareSeed({
            quoteText: anchor.quoteExact,
            sourceTitle: book.title,
            sourceAuthor: book.bookAuthor,
            chapterTitle: `第 ${currentChapter.chapterIndex} 章 · ${currentChapter.title}`,
            sourceKind: "reading_book",
            dateLabel: new Date().toISOString().slice(0, 10),
          })
        }
      />

      {/* Left Overlay TOC Drawer */}
      <TocOverlayDrawer
        open={tocOpen}
        onClose={() => setTocOpen(false)}
        bookSlug={book.slug}
        bookTitle={book.title}
        currentChapterIndex={currentChapter.chapterIndex}
        spoilerLockEnabled={viewerEnrollment.spoilerLockEnabled}
        isReadonlyMode={!viewerEnrollment.isEnrolled}
        chapters={tocChapters}
      />

      {/* Right Overlay / Mobile Bottom Co-Reading Notes Drawer (Pinned Chapter Notes `-1`) */}
      <BubbleNotesDrawer
        open={notesOpen}
        onClose={() => setNotesOpen(false)}
        apiSlug={book.slug}
        targetType="book_chapter"
        targetRef={book.slug}
        chapterIndex={currentChapter.chapterIndex}
        bubbles={bubbles}
        coReaderOptions={coReaderOptions}
        ownAuthors={ownAuthors}
        defaultAuthorSlug={defaultAuthorSlug}
        canWrite={viewerEnrollment.canWriteBubbles}
        focusedParagraphIndex={focusedParagraphIndex}
        onClearFocusedParagraph={() => setFocusedParagraphIndex(null)}
        pendingAnchor={pendingAnchor}
        onClearPendingAnchor={() => setPendingAnchor(null)}
        initialComposeMode={composeMode}
        onShareBubble={(bubble) =>
          setShareSeed({
            quoteText: bubble.anchor.exact,
            noteText: bubble.noteText || null,
            noteAuthor: bubble.displayName,
            sourceTitle: book.title,
            sourceAuthor: book.bookAuthor,
            chapterTitle: `第 ${currentChapter.chapterIndex} 章 · ${currentChapter.title}`,
            sourceKind: "reading_book",
            dateLabel: bubble.createdDateLabel,
          })
        }
        onMutated={refreshWorkbench}
      />

      <ExcerptShareDialog seed={shareSeed} onClose={() => setShareSeed(null)} />
    </div>
  );
}
