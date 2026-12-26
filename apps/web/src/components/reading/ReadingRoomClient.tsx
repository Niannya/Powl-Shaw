"use client";

import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
import { formatSiteCopy } from "@/config/site-copy";
import { useRegisterBookShellOverrides } from "@/lib/ui/book-shell-context";
import { useOfflineReadingSync } from "@/lib/ui/use-offline-reading-sync";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";
import {
  applyBubbleQuoteHighlights,
  clearBubbleQuoteHighlights,
  collectProseParagraphs,
  rebindChapterBubbles,
  type CapturedProseSelection,
  type CapturedSelectionAnchor,
  type ReboundChapterBubbles,
} from "@/lib/ui/bubble-anchors";
import { syncClientAccountScope } from "@/lib/ui/auth-cookie";
import {
  flushPendingReadingProgress,
  pickFresherResume,
  postReadingProgress,
  readLocalReadingResume,
  saveLocalReadingResume,
  sendReadingProgressBeacon,
  startReadingTimeTracker,
  type ReadingProgressPayload,
} from "@/lib/ui/reading-progress-beacon";
import { BubbleNotesDrawer } from "./BubbleNotesDrawer";
import { ExcerptShareDialog, type ExcerptShareSeed } from "./ExcerptShareDialog";
import { SelectionFloatBar } from "./SelectionFloatBar";
import { TocOverlayDrawer } from "./TocOverlayDrawer";
import type { ReadingBookmarkDto } from "@/server/reading/bookmarks";

const GUIDE_DISMISSED_KEY = "ps-reading-guide-dismissed";

function createBubblePreference(slug: string) {
  const key = `ps-hide-bubbles:${slug}`;
  const listeners = new Set<() => void>();
  let fallback: boolean | undefined;
  function getSnapshot() {
    if (fallback !== undefined) return fallback;
    try {
      return window.localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  }
  return {
    getSnapshot,
    getServerSnapshot: () => false,
    subscribe(listener: () => void) {
      listeners.add(listener);
      const onStorage = (event: StorageEvent) => {
        if (event.key === key || event.key === null) listener();
      };
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", onStorage);
      };
    },
    toggle() {
      const hidden = !getSnapshot();
      try {
        if (hidden) window.localStorage.setItem(key, "1");
        else window.localStorage.removeItem(key);
        fallback = undefined;
      } catch {
        // Keep the toggle usable when persistence is disabled.
        fallback = hidden;
      }
      for (const listener of listeners) listener();
    },
  };
}

function createLatestGet<T>(url: string, apply: (value: T) => void) {
  let generation = 0;
  let controller: AbortController | undefined;
  let active = false;
  function cancel() {
    generation++;
    controller?.abort();
    controller = undefined;
  }
  return {
    connect() {
      active = true;
      return () => {
        active = false;
        cancel();
      };
    },
    cancel,
    async refresh() {
      if (!active) return;
      cancel();
      const id = generation;
      controller = new AbortController();
      try {
        const res = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (!res.ok || id !== generation) return;
        const data = (await res.json()) as T;
        if (id === generation) apply(data);
      } catch {
        // A cancellation or transient failure leaves the previous data intact.
      } finally {
        if (id === generation) controller = undefined;
      }
    },
  };
}

function useLatestGet<T>(url: string, apply: (value: T) => void) {
  const resource = useMemo(() => createLatestGet(url, apply), [url, apply]);
  useLayoutEffect(() => resource.connect(), [resource]);
  return resource;
}

function createScrollFrame(measure: () => void) {
  let frame: number | undefined;
  function run() {
    frame = undefined;
    measure();
  }
  return {
    schedule() {
      frame ??= window.requestAnimationFrame(run);
    },
    finish() {
      if (frame === undefined) return;
      window.cancelAnimationFrame(frame);
      run();
    },
  };
}

function positionAtProbe(paragraphs: readonly HTMLElement[], last: number, probe: number) {
  let low = 0;
  let high = paragraphs.length;
  let index = Math.max(0, Math.min(last, high - 1));
  let current: DOMRect | undefined;
  // Walk adjacent blocks for ordinary scrolling, then bisect the remaining range on jumps.
  for (let reads = 0; low < high; reads++) {
    if (reads >= 4) index = Math.floor((low + high) / 2);
    const rect = paragraphs[index]!.getBoundingClientRect();
    if (rect.top <= probe) {
      current = rect;
      low = index + 1;
      index = low;
    } else {
      high = index;
      index = high - 1;
    }
  }
  if (!current) return { paragraph: 0, ratio: 0 };
  const ratio = Math.round(((probe - current.top) / Math.max(current.height, 1)) * 1000) / 1000;
  return { paragraph: low - 1, ratio: Math.min(1, Math.max(0, ratio)) };
}

export interface ReadingRoomClientProps {
  readonly initialWorkbench: ReadingWorkbenchDto;
  readonly ownAuthors: readonly PublicAuthorLinkDto[];
  /** Pen name chosen when enrolling in this book (or `null` for account default). */
  readonly defaultAuthorSlug?: string | null;
  /** Opaque per-account client storage scope (`P1-06`, `P1-08`). */
  readonly accountScope?: string | null;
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
  accountScope = null,
}: Readonly<ReadingRoomClientProps>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const readingCopy = catalog.pages.reading;
  const p5 = useExtraCopy("p5").reading;

  const [workbench, setWorkbench] = useState<ReadingWorkbenchDto>(initialWorkbench);
  const [tocOpen, setTocOpen] = useState<boolean>(false);
  const [notesOpen, setNotesOpen] = useState<boolean>(false);
  // D93 2026-12-24 revision: co-reading chapters default to showing others' shared annotations directly;
  // persist per-book manual hide/show preference in localStorage across chapter changes.
  const bubblePreference = useMemo(
    () => createBubblePreference(initialWorkbench.book.slug),
    [initialWorkbench.book.slug],
  );
  const bubblesVisible = !useSyncExternalStore(
    bubblePreference.subscribe,
    bubblePreference.getSnapshot,
    bubblePreference.getServerSnapshot,
  );
  const [focusedParagraphIndex, setFocusedParagraphIndex] = useState<number | null>(null);
  const [pendingAnchor, setPendingAnchor] = useState<CapturedSelectionAnchor | null>(null);
  const [composeMode, setComposeMode] = useState<"quote" | "chapter_note">("quote");
  const [advancingChapter, setAdvancingChapter] = useState<boolean>(false);
  const [savingQuickPrivate, setSavingQuickPrivate] = useState<boolean>(false);
  const [markingDone, setMarkingDone] = useState<boolean>(false);
  const [shareSeed, setShareSeed] = useState<ExcerptShareSeed | null>(null);
  const [bookmarks, setBookmarks] = useState<readonly ReadingBookmarkDto[]>([]);
  const [bookmarkBusy, setBookmarkBusy] = useState<boolean>(false);
  const [latchedSelection, setLatchedSelection] = useState<CapturedProseSelection | null>(null);
  const [guideVisible, setGuideVisible] = useState<boolean>(false);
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
  const [selectionClearSeq, setSelectionClearSeq] = useState(0);

  const serverResumeChapter =
    initialWorkbench.viewerEnrollment.currentChapterIndex ??
    initialWorkbench.viewerEnrollment.lastChapterIndex;
  const serverResumeParagraph =
    initialWorkbench.viewerEnrollment.currentScrollParagraph ??
    initialWorkbench.viewerEnrollment.lastScrollParagraph;
  const serverResumeRatio = initialWorkbench.viewerEnrollment.currentScrollRatio ?? 0;
  const initialParagraphForChapter =
    initialWorkbench.currentChapter.chapterIndex === serverResumeChapter
      ? serverResumeParagraph
      : 0;
  const initialRatioForChapter =
    initialWorkbench.currentChapter.chapterIndex === serverResumeChapter ? serverResumeRatio : 0;
  const proseRef = useRef<HTMLDivElement | null>(null);
  const scrollParagraphRef = useRef<number>(initialParagraphForChapter);
  const scrollRatioRef = useRef<number>(initialRatioForChapter);
  const restoringRef = useRef<boolean>(false);
  const suppressExitSaveRef = useRef<boolean>(false);
  const [activeParagraphIndex, setActiveParagraphIndex] = useState<number>(
    initialParagraphForChapter,
  );
  const trackerRef = useRef<ReturnType<typeof startReadingTimeTracker> | null>(null);
  const dirtyRef = useRef(false);
  const completedRef = useRef(initialWorkbench.viewerEnrollment.completedChapterIndices);
  useEffect(() => {
    completedRef.current = workbench.viewerEnrollment.completedChapterIndices;
  }, [workbench.viewerEnrollment.completedChapterIndices]);

  const { book, viewerEnrollment, tocChapters, currentChapter, bubbles, coReaderOptions } =
    workbench;

  const reboundParagraphByBubbleRef = useMemo(() => {
    const map = new Map<string, number>();
    if (rebound) {
      for (const entry of rebound.anchored) {
        map.set(entry.bubble.bubbleRef, entry.paragraphIndex);
      }
    }
    return map;
  }, [rebound]);

  const paragraphCache = useRef<readonly HTMLElement[] | null>(null);
  useLayoutEffect(() => {
    paragraphCache.current = null;
  }, [currentChapter.chapterIndex, currentChapter.sanitizedHtml]);
  const getParagraphs = useCallback(() => {
    if (!proseRef.current) return [];
    return (paragraphCache.current ??= collectProseParagraphs(proseRef.current));
  }, []);

  const measureCurrentPosition = useCallback((): {
    readonly paragraph: number;
    readonly ratio: number;
  } => {
    const proseEl = proseRef.current;
    if (!proseEl) {
      return { paragraph: scrollParagraphRef.current, ratio: scrollRatioRef.current };
    }
    if (window.scrollY < 16) {
      return { paragraph: 0, ratio: 0 };
    }
    const viewportProbe = Math.min(window.innerHeight * 0.28, 220);
    return positionAtProbe(getParagraphs(), scrollParagraphRef.current, viewportProbe);
  }, [getParagraphs]);

  const measureCurrentParagraph = useCallback(
    (): number => measureCurrentPosition().paragraph,
    [measureCurrentPosition],
  );

  useEffect(() => {
    if (accountScope) syncClientAccountScope(accountScope);
  }, [accountScope]);

  const offlineChapterPayload = useMemo(() => {
    const html = currentChapter.sanitizedHtml;
    if (!html || html.trim().length === 0 || !accountScope) return null;
    return {
      key: `reading:${book.slug}:${currentChapter.chapterIndex}`,
      kind: "reading" as const,
      accessScope: "member" as const,
      ownerScope: accountScope,
      title: book.title,
      subtitle: currentChapter.title,
      authorLabel: book.bookAuthor,
      href: `/reading/${encodeURIComponent(book.slug)}/${currentChapter.chapterIndex}`,
      wordCount: currentChapter.wordCount,
      chapterOrder: currentChapter.chapterIndex,
      contentHtml: html,
      paragraphMode: "cjk_indent" as const,
    };
  }, [
    accountScope,
    book.bookAuthor,
    book.slug,
    book.title,
    currentChapter.chapterIndex,
    currentChapter.sanitizedHtml,
    currentChapter.title,
    currentChapter.wordCount,
  ]);
  const offlineSaveSlot = useOfflineReadingSync(offlineChapterPayload);

  const { refresh: refreshWorkbench, cancel: cancelWorkbench } = useLatestGet<ReadingWorkbenchDto>(
    `/api/reading/${encodeURIComponent(book.slug)}/workbench?chapter=${currentChapter.chapterIndex}`,
    setWorkbench,
  );

  const buildProgressPayload = useCallback(
    (overrides?: {
      readonly lastChapterIndex?: number;
      readonly lastScrollParagraph?: number;
      readonly currentChapterIndex?: number;
      readonly currentScrollParagraph?: number;
      readonly currentScrollRatio?: number;
      readonly updatePosition?: boolean;
      readonly completedChapterIndices?: readonly number[];
      readonly spoilerLockEnabled?: boolean;
    }): ReadingProgressPayload => {
      const clampChapter = (ch: number) =>
        book.totalChapters > 0 ? Math.min(Math.max(1, ch), book.totalChapters) : Math.max(1, ch);
      const targetChapter = clampChapter(
        overrides?.lastChapterIndex ?? currentChapter.chapterIndex,
      );
      const targetCurrentChapter = clampChapter(
        overrides?.currentChapterIndex ?? currentChapter.chapterIndex,
      );
      const targetCurrentParagraph = Math.max(
        0,
        overrides?.currentScrollParagraph ?? scrollParagraphRef.current,
      );
      const targetCurrentRatio = Math.min(
        1,
        Math.max(0, overrides?.currentScrollRatio ?? scrollRatioRef.current),
      );
      return {
        bookSlug: book.slug,
        lastChapterIndex: targetChapter,
        lastScrollParagraph: overrides?.lastScrollParagraph ?? targetCurrentParagraph,
        currentChapterIndex: targetCurrentChapter,
        currentScrollParagraph: targetCurrentParagraph,
        currentScrollRatio: targetCurrentRatio,
        ...(overrides?.updatePosition !== undefined
          ? { updatePosition: overrides.updatePosition }
          : { updatePosition: true }),
        completedChapterIndices: overrides?.completedChapterIndices ?? completedRef.current,
        ...(overrides?.spoilerLockEnabled !== undefined
          ? { spoilerLockEnabled: overrides.spoilerLockEnabled }
          : {}),
        clientRecordedAt: new Date().toISOString(),
        accountScope,
      };
    },
    [accountScope, book.slug, book.totalChapters, currentChapter.chapterIndex],
  );

  // Flush offline progress queue on mount and online reconnection (strictly scoped to current account)
  useEffect(() => {
    if (!viewerEnrollment.isEnrolled || !accountScope) return;
    void flushPendingReadingProgress(accountScope);
    const handleOnline = () => {
      void flushPendingReadingProgress(accountScope);
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [accountScope, viewerEnrollment.isEnrolled]);

  const postNow = useCallback((payload: ReadingProgressPayload) => {
    const readingIntervals = trackerRef.current?.take();
    dirtyRef.current = false;
    return postReadingProgress({ ...payload, readingIntervals });
  }, []);

  // Layout cleanup can still measure the outgoing chapter before React detaches its DOM.
  useLayoutEffect(() => {
    let timer: number | undefined;
    let leaving = false;
    suppressExitSaveRef.current = false;
    dirtyRef.current = false;
    const save = () => {
      if (restoringRef.current || suppressExitSaveRef.current) return;
      saveLocalReadingResume(
        {
          bookSlug: book.slug,
          chapterIndex: currentChapter.chapterIndex,
          scrollParagraph: scrollParagraphRef.current,
          scrollRatio: scrollRatioRef.current,
          savedAt: new Date().toISOString(),
        },
        accountScope,
      );
    };
    const scrollFrame = createScrollFrame(() => {
      if (restoringRef.current || suppressExitSaveRef.current) return;
      const { paragraph, ratio } = measureCurrentPosition();
      if (
        paragraph === scrollParagraphRef.current &&
        Math.abs(ratio - scrollRatioRef.current) < 0.04
      )
        return;
      scrollParagraphRef.current = paragraph;
      scrollRatioRef.current = ratio;
      dirtyRef.current = true;
      if (leaving) return;
      setActiveParagraphIndex(paragraph);
      window.clearTimeout(timer);
      timer = window.setTimeout(save, 650);
    });
    const onScroll = () => {
      if (!restoringRef.current && !suppressExitSaveRef.current) scrollFrame.schedule();
    };
    const flush = (
      readingIntervals: NonNullable<ReadingProgressPayload["readingIntervals"]>,
      exit: boolean,
    ) => {
      if (exit) scrollFrame.finish();
      const position = dirtyRef.current && !restoringRef.current && !suppressExitSaveRef.current;
      if (!position && !readingIntervals.length) return;
      if (position) {
        window.clearTimeout(timer);
        save();
        dirtyRef.current = false;
      }
      const payload = { ...buildProgressPayload(), readingIntervals, timeOnly: !position };
      if (exit) sendReadingProgressBeacon(payload);
      else void postReadingProgress(payload);
    };
    const tracker =
      viewerEnrollment.isEnrolled && accountScope
        ? startReadingTimeTracker(accountScope, book.slug, flush)
        : null;
    trackerRef.current = tracker;
    window.addEventListener("scroll", onScroll, { passive: true });
    // The tracker already calls flush on visibilitychange, pagehide and stop.
    const saveOnExit = (event: Event) => {
      if (event.type === "visibilitychange" && document.visibilityState !== "hidden") return;
      scrollFrame.finish();
      if (!dirtyRef.current && event.type !== "pagehide") return;
      window.clearTimeout(timer);
      save();
      dirtyRef.current = false;
    };
    if (!tracker) {
      window.addEventListener("pagehide", saveOnExit);
      document.addEventListener("visibilitychange", saveOnExit);
    }
    return () => {
      leaving = true;
      scrollFrame.finish();
      window.clearTimeout(timer);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", saveOnExit);
      document.removeEventListener("visibilitychange", saveOnExit);
      tracker?.stop();
      if (dirtyRef.current) save();
      trackerRef.current = null;
    };
  }, [
    accountScope,
    book.slug,
    buildProgressPayload,
    currentChapter.chapterIndex,
    measureCurrentPosition,
    viewerEnrollment.isEnrolled,
  ]);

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
      paragraphCache.current = result.paragraphs;
      setRebound(result);

      if (!bubblesVisible || bubblePreference.getSnapshot()) {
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
  }, [
    bubblePreference,
    bubbles,
    bubblesVisible,
    currentChapter.sanitizedHtml,
    focusedParagraphIndex,
  ]);

  const isCurrentChapterCompleted = viewerEnrollment.completedChapterIndices.includes(
    currentChapter.chapterIndex,
  );

  const handleAdvanceNextChapter = async (nextChapterIndex: number) => {
    if (advancingChapter) return;
    setAdvancingChapter(true);
    setBannerNotice(null);
    suppressExitSaveRef.current = true;
    const nowIso = new Date().toISOString();
    saveLocalReadingResume(
      {
        bookSlug: book.slug,
        chapterIndex: nextChapterIndex,
        scrollParagraph: 0,
        scrollRatio: 0,
        savedAt: nowIso,
      },
      accountScope,
    );
    if (viewerEnrollment.isEnrolled) {
      const mergedCompleted = Array.from(
        new Set([...viewerEnrollment.completedChapterIndices, currentChapter.chapterIndex]),
      ).sort((a, b) => a - b);
      await postNow(
        buildProgressPayload({
          lastChapterIndex: Math.max(viewerEnrollment.lastChapterIndex, nextChapterIndex),
          lastScrollParagraph:
            nextChapterIndex > viewerEnrollment.lastChapterIndex ? 0 : scrollParagraphRef.current,
          currentChapterIndex: nextChapterIndex,
          currentScrollParagraph: 0,
          currentScrollRatio: 0,
          updatePosition: true,
          completedChapterIndices: mergedCompleted,
        }),
      );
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
      const result = await postNow(buildProgressPayload({ completedChapterIndices: completed }));
      if (!result.ok) {
        setBannerNotice({ variant: "error", text: catalog.errors.serviceUnavailableDescription });
        return;
      }
      cancelWorkbench();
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
              authorSlug: defaultAuthorSlug ?? ownAuthors[0]?.slug ?? null,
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

  // Load cross-device bookmarks and onboarding guide preference.
  const applyBookmarks = useCallback((data: { bookmarks?: readonly ReadingBookmarkDto[] }) => {
    setBookmarks(data.bookmarks ?? []);
  }, []);
  const { refresh: refreshBookmarks } = useLatestGet(
    `/api/reading/${encodeURIComponent(book.slug)}/bookmarks`,
    applyBookmarks,
  );

  useEffect(() => {
    void refreshBookmarks();
    const frame = window.requestAnimationFrame(() => {
      try {
        if (window.localStorage.getItem(GUIDE_DISMISSED_KEY) !== "1") {
          setGuideVisible(true);
        }
      } catch {
        // Ignore storage access errors
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [refreshBookmarks]);

  const scrollToParagraph = useCallback(
    (paragraphIndex: number, scrollRatio = 0, instant = false) => {
      const proseEl = proseRef.current;
      if (!proseEl) return;
      const paragraphs = getParagraphs();
      const target =
        paragraphs[Math.min(Math.max(0, paragraphIndex), Math.max(0, paragraphs.length - 1))];
      if (!target) return;
      if (instant) {
        const viewportProbe = Math.min(window.innerHeight * 0.28, 220);
        const rect = target.getBoundingClientRect();
        const clampedRatio = Math.min(1, Math.max(0, scrollRatio));
        const absTop = rect.top + window.scrollY + clampedRatio * rect.height;
        window.scrollTo({
          top: Math.max(0, Math.round(absTop - viewportProbe)),
          behavior: "instant",
        });
        return;
      }
      const prefersReduced =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth", block: "center" });
    },
    [getParagraphs],
  );

  useEffect(() => {
    let cancelled = false;
    let settleTimer: number | null = null;
    let unlockTimer: number | null = null;
    let toastTimer: number | null = null;

    const rawP = new URLSearchParams(window.location.search).get("p");
    if (rawP !== null) {
      const pIdx = Number(rawP);
      if (!Number.isInteger(pIdx) || pIdx < 0) return;
      restoringRef.current = true;
      const frame = window.requestAnimationFrame(() => {
        if (cancelled) return;
        scrollToParagraph(pIdx, 0, true);
        scrollParagraphRef.current = pIdx;
        scrollRatioRef.current = 0;
        setActiveParagraphIndex(pIdx);
        settleTimer = window.setTimeout(() => {
          if (cancelled) return;
          scrollToParagraph(pIdx, 0, true);
          unlockTimer = window.setTimeout(() => {
            if (cancelled) return;
            restoringRef.current = false;
            saveLocalReadingResume(
              {
                bookSlug: book.slug,
                chapterIndex: currentChapter.chapterIndex,
                scrollParagraph: pIdx,
                scrollRatio: 0,
                savedAt: new Date().toISOString(),
              },
              accountScope,
            );
            if (viewerEnrollment.isEnrolled) {
              void postNow(
                buildProgressPayload({
                  currentChapterIndex: currentChapter.chapterIndex,
                  currentScrollParagraph: pIdx,
                  currentScrollRatio: 0,
                  updatePosition: true,
                }),
              );
            }
          }, 120);
        }, 160);
      });
      return () => {
        cancelled = true;
        restoringRef.current = false;
        window.cancelAnimationFrame(frame);
        if (settleTimer !== null) window.clearTimeout(settleTimer);
        if (unlockTimer !== null) window.clearTimeout(unlockTimer);
      };
    }

    if (window.location.hash) return;

    const serverResume = viewerEnrollment.isEnrolled
      ? {
          chapterIndex: serverResumeChapter,
          scrollParagraph: serverResumeParagraph,
          scrollRatio: serverResumeRatio,
          savedAt: initialWorkbench.viewerEnrollment.lastReadAt ?? "",
        }
      : null;
    const localResume = readLocalReadingResume(book.slug, accountScope);
    const freshest = pickFresherResume(serverResume, localResume, {
      maxChapter: book.totalChapters > 0 ? book.totalChapters : undefined,
    });

    const matchesCurrentChapter =
      freshest !== null && freshest.chapterIndex === currentChapter.chapterIndex;
    const hasSavedOffset =
      matchesCurrentChapter && (freshest.scrollParagraph > 0 || freshest.scrollRatio > 0.04);

    if (hasSavedOffset && freshest) {
      restoringRef.current = true;
      const targetPara = freshest.scrollParagraph;
      const targetRatio = freshest.scrollRatio;
      const applyRestore = () => {
        if (cancelled) return;
        scrollToParagraph(targetPara, targetRatio, true);
        scrollParagraphRef.current = targetPara;
        scrollRatioRef.current = targetRatio;
        setActiveParagraphIndex(targetPara);
      };
      const frame = window.requestAnimationFrame(() => {
        applyRestore();
        void document.fonts?.ready.then(() => {
          if (!cancelled) applyRestore();
        });
        settleTimer = window.setTimeout(() => {
          applyRestore();
          unlockTimer = window.setTimeout(() => {
            if (!cancelled) {
              restoringRef.current = false;
              setBannerNotice((prev) => prev ?? { variant: "info", text: "已回到上次阅读位置" });
              toastTimer = window.setTimeout(() => {
                setBannerNotice((prev) => (prev?.text === "已回到上次阅读位置" ? null : prev));
              }, 2600);
            }
          }, 120);
        }, 160);
      });
      return () => {
        cancelled = true;
        restoringRef.current = false;
        window.cancelAnimationFrame(frame);
        if (settleTimer !== null) window.clearTimeout(settleTimer);
        if (unlockTimer !== null) window.clearTimeout(unlockTimer);
        if (toastTimer !== null) window.clearTimeout(toastTimer);
      };
    }

    // Opened a different chapter (or chapter start): record entry immediately so exiting before
    // scrolling still resumes to this chapter next time.
    scrollParagraphRef.current = 0;
    scrollRatioRef.current = 0;
    const resetFrame = window.requestAnimationFrame(() => {
      if (!cancelled) setActiveParagraphIndex(0);
    });
    saveLocalReadingResume(
      {
        bookSlug: book.slug,
        chapterIndex: currentChapter.chapterIndex,
        scrollParagraph: 0,
        scrollRatio: 0,
        savedAt: new Date().toISOString(),
      },
      accountScope,
    );
    if (viewerEnrollment.isEnrolled && !matchesCurrentChapter) {
      void postNow(
        buildProgressPayload({
          currentChapterIndex: currentChapter.chapterIndex,
          currentScrollParagraph: 0,
          currentScrollRatio: 0,
          updatePosition: true,
        }),
      );
    }
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(resetFrame);
    };
  }, [
    accountScope,
    book.slug,
    book.totalChapters,
    buildProgressPayload,
    postNow,
    currentChapter.chapterIndex,
    initialWorkbench.viewerEnrollment.lastReadAt,
    scrollToParagraph,
    serverResumeChapter,
    serverResumeParagraph,
    serverResumeRatio,
    viewerEnrollment.isEnrolled,
  ]);

  const currentParagraphBookmark = useMemo(
    () =>
      bookmarks.find(
        (bm) =>
          bm.chapterIndex === currentChapter.chapterIndex &&
          bm.paragraphIndex === activeParagraphIndex,
      ) ?? null,
    [activeParagraphIndex, bookmarks, currentChapter.chapterIndex],
  );

  const handleAddOrToggleCurrentBookmark = useCallback(async () => {
    if (bookmarkBusy) return;
    setBookmarkBusy(true);
    setBannerNotice(null);
    try {
      const paragraphs = getParagraphs();
      const liveIdx = measureCurrentParagraph();
      scrollParagraphRef.current = liveIdx;
      setActiveParagraphIndex(liveIdx);
      const pIdx = Math.min(Math.max(0, liveIdx), Math.max(0, paragraphs.length - 1));
      const existingAtPara = bookmarks.find(
        (bm) => bm.chapterIndex === currentChapter.chapterIndex && bm.paragraphIndex === pIdx,
      );
      if (existingAtPara) {
        const res = await fetch(
          `/api/reading/${encodeURIComponent(book.slug)}/bookmarks/${encodeURIComponent(existingAtPara.id)}`,
          { method: "DELETE" },
        );
        if (!res.ok) {
          setBannerNotice({ variant: "error", text: p5.bookmarkOfflineError });
          return;
        }
        setBannerNotice({ variant: "info", text: p5.bookmarkRemovedNotice });
        await refreshBookmarks();
        return;
      }
      const snippet = (paragraphs[pIdx]?.textContent ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120);
      const res = await fetch(`/api/reading/${encodeURIComponent(book.slug)}/bookmarks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chapterIndex: currentChapter.chapterIndex,
          paragraphIndex: pIdx,
          charOffset: 0,
          quoteSnippet: snippet,
          noteLabel: "",
        }),
      });
      if (!res.ok) {
        setBannerNotice({ variant: "error", text: p5.bookmarkOfflineError });
        return;
      }
      setBannerNotice({ variant: "success", text: p5.bookmarkAddedNotice });
      await refreshBookmarks();
    } catch {
      setBannerNotice({ variant: "error", text: p5.bookmarkOfflineError });
    } finally {
      setBookmarkBusy(false);
    }
  }, [
    book.slug,
    bookmarkBusy,
    bookmarks,
    currentChapter.chapterIndex,
    getParagraphs,
    measureCurrentParagraph,
    p5.bookmarkAddedNotice,
    p5.bookmarkOfflineError,
    p5.bookmarkRemovedNotice,
    refreshBookmarks,
  ]);

  const handleUpdateBookmarkNote = useCallback(
    async (id: string, noteLabel: string) => {
      try {
        const res = await fetch(
          `/api/reading/${encodeURIComponent(book.slug)}/bookmarks/${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ noteLabel }),
          },
        );
        if (!res.ok) {
          setBannerNotice({ variant: "error", text: p5.bookmarkOfflineError });
          return;
        }
        setBannerNotice({ variant: "success", text: p5.bookmarkUpdatedNotice });
        await refreshBookmarks();
      } catch {
        setBannerNotice({ variant: "error", text: p5.bookmarkOfflineError });
      }
    },
    [book.slug, p5.bookmarkOfflineError, p5.bookmarkUpdatedNotice, refreshBookmarks],
  );

  const handleDeleteBookmark = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(
          `/api/reading/${encodeURIComponent(book.slug)}/bookmarks/${encodeURIComponent(id)}`,
          { method: "DELETE" },
        );
        if (!res.ok) {
          setBannerNotice({ variant: "error", text: p5.bookmarkOfflineError });
          return;
        }
        setBannerNotice({ variant: "info", text: p5.bookmarkRemovedNotice });
        await refreshBookmarks();
      } catch {
        setBannerNotice({ variant: "error", text: p5.bookmarkOfflineError });
      }
    },
    [book.slug, p5.bookmarkOfflineError, p5.bookmarkRemovedNotice, refreshBookmarks],
  );

  const isRetiredChapter = currentChapter.sanitizedHtml.trim().length === 0;

  const chapterNotesCount = useMemo(() => bubbles.filter((b) => b.isChapterNote).length, [bubbles]);
  const quoteBubblesCount = bubbles.length - chapterNotesCount;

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
      bubblesToggle: {
        label: bubblesVisible ? p5.workBubblesToggleOn : p5.workBubblesToggleOff,
        pressed: bubblesVisible,
        onClick: bubblePreference.toggle,
      },
      notesTrigger: {
        label: `${p5.quoteDrawerTabLabel} (${quoteBubblesCount})`,
        compactLabel: p5.quoteDrawerTabLabel,
        onClick: () => {
          setFocusedParagraphIndex(null);
          setComposeMode("quote");
          setNotesOpen(true);
        },
      },
      ...(offlineSaveSlot ? { offlineSave: offlineSaveSlot } : {}),
      ...(isRetiredChapter
        ? {}
        : {
            bookmarkAction: {
              label: currentParagraphBookmark ? p5.bookmarkSavedAction : p5.bookmarkAddAction,
              compactLabel: p5.bookmarkCompact,
              pressed: Boolean(currentParagraphBookmark),
              disabled: bookmarkBusy,
              onClick: () => void handleAddOrToggleCurrentBookmark(),
            },
          }),
      ...(latchedSelection
        ? {
            quickShareAction: {
              label: p5.quickSelectionOpenAction,
              compactLabel: p5.shareCardActionShort,
              onClick: () => {
                const quote = latchedSelection.quoteText;
                setLatchedSelection(null);
                setSelectionClearSeq((n) => n + 1);
                setShareSeed({
                  quoteText: quote,
                  sourceTitle: book.title,
                  sourceAuthor: book.bookAuthor,
                  chapterTitle: `第 ${currentChapter.chapterIndex} 章 · ${currentChapter.title}`,
                  sourceKind: "reading_book",
                  dateLabel: new Date().toISOString().slice(0, 10),
                });
              },
            },
          }
        : {}),
    }),
    [
      book.bookAuthor,
      book.slug,
      book.title,
      bookmarkBusy,
      bubblePreference,
      bubblesVisible,
      currentChapter.chapterIndex,
      currentChapter.title,
      currentParagraphBookmark,
      isRetiredChapter,
      handleAddOrToggleCurrentBookmark,
      latchedSelection,
      offlineSaveSlot,
      p5.bookmarkAddAction,
      p5.bookmarkCompact,
      p5.bookmarkSavedAction,
      p5.quickSelectionOpenAction,
      p5.quoteDrawerTabLabel,
      p5.shareCardActionShort,
      p5.workBubblesToggleOff,
      p5.workBubblesToggleOn,
      quoteBubblesCount,
      readingCopy.tocDrawerTrigger,
      tocOpen,
    ],
  );
  useRegisterBookShellOverrides(shellOverrides);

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
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setFocusedParagraphIndex(null);
                setComposeMode("quote");
                setNotesOpen(true);
              }}
              className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 border-0 bg-transparent px-1 text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)] hover:underline max-sm:min-h-[44px]"
            >
              <Icon name="message-square" size={13} />
              <span>
                {p5.quoteDrawerTabLabel} ({quoteBubblesCount})
              </span>
            </button>
            <span aria-hidden="true" className="text-[var(--border-control)]">
              ·
            </span>
            <button
              type="button"
              onClick={() => {
                setFocusedParagraphIndex(null);
                setComposeMode("chapter_note");
                setNotesOpen(true);
              }}
              className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1 text-[var(--accent-vermilion-ink)] hover:underline max-sm:min-h-[44px]"
            >
              <span>
                {readingCopy.chapterNotesHeading} ({chapterNotesCount})
              </span>
            </button>
          </div>
        </div>
      </header>

      {guideVisible ? (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-4 py-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-secondary)]">
          <span>{p5.guideTipText}</span>
          <button
            type="button"
            onClick={() => {
              setGuideVisible(false);
              try {
                window.localStorage.setItem(GUIDE_DISMISSED_KEY, "1");
              } catch {
                // Ignore storage restrictions
              }
            }}
            className="inline-flex min-h-[32px] shrink-0 cursor-pointer items-center border-0 bg-transparent px-1 text-[var(--accent-vermilion-ink)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
          >
            [ {p5.guideTipDismiss} ]
          </button>
        </div>
      ) : null}

      {bannerNotice ? (
        <div className="mb-5">
          <StatusNotice variant={bannerNotice.variant}>{bannerNotice.text}</StatusNotice>
        </div>
      ) : null}

      {/* Pure Single-Column Chapter Prose (`cjk_indent`, coordinated `--reading-leading`) */}
      {isRetiredChapter ? (
        <div className="my-6 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] p-5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium leading-[1.7] text-[var(--ink-secondary)]">
          {p5.retiredChapterNotice}
        </div>
      ) : (
        <div
          ref={proseRef}
          data-paragraph-mode="cjk_indent"
          className="ps-prose ps-reading-chapter-prose"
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

      {/* Chapter End Fleuron & Quiet Chapter-Note Marginalia Droplet Trigger */}
      <div className="mt-[var(--spacing-2)] flex flex-col items-center gap-4">
        <Fleuron variant="cjk_rings" />

        <div className="flex w-full flex-wrap items-center justify-between gap-3 pt-1">
          <button
            type="button"
            data-chapter-end-note-bubble="true"
            onClick={() => {
              setFocusedParagraphIndex(null);
              setComposeMode("chapter_note");
              setNotesOpen(true);
            }}
            className="group inline-flex min-h-[44px] cursor-pointer items-center gap-2 border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] transition-colors duration-[150ms] hover:text-[var(--accent-vermilion-ink)]"
          >
            <span
              aria-hidden="true"
              className={`inline-flex size-[22px] shrink-0 items-center justify-center rounded-full font-[family-name:var(--font-mono)] text-[12px] tabular-nums transition-colors duration-[150ms] ${
                chapterNotesCount > 0
                  ? "bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)] group-hover:bg-[var(--accent-vermilion-ink)] group-hover:text-[var(--bg-sheet)]"
                  : "border border-dashed border-[var(--border-control)] bg-transparent text-[var(--ink-muted)] group-hover:border-[var(--accent-vermilion)] group-hover:text-[var(--accent-vermilion-ink)]"
              }`}
            >
              {chapterNotesCount > 0 ? chapterNotesCount : "+"}
            </span>
            <span className="underline-offset-[0.22em] group-hover:underline">
              {chapterNotesCount > 0
                ? formatSiteCopy(p5.chapterEndNoteCountTemplate, { count: chapterNotesCount })
                : p5.chapterEndNotePromptEmpty}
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
            className="inline-flex min-h-[44px] cursor-pointer items-center border border-[var(--ink-primary)] bg-transparent px-4 text-[var(--ink-primary)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-sheet)] disabled:cursor-not-allowed disabled:border-dashed disabled:text-[var(--ink-muted)]"
          >
            {viewerEnrollment.isEnrolled && !isCurrentChapterCompleted
              ? p5.nextChapterUnlockAction
              : p5.nextChapterAction}
          </button>
        ) : null}
      </nav>

      {/* Top-Layer `popover="manual"` Safe-Area Floating Selection Bar */}
      <SelectionFloatBar
        proseRef={proseRef}
        enabled={!isRetiredChapter}
        suppressed={tocOpen || notesOpen || shareSeed !== null}
        showBubbleActions={viewerEnrollment.canWriteBubbles}
        savingQuickPrivate={savingQuickPrivate}
        onCaptureChange={setLatchedSelection}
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
        onShareExcerpt={(selection) =>
          setShareSeed({
            quoteText: selection.quoteText,
            sourceTitle: book.title,
            sourceAuthor: book.bookAuthor,
            chapterTitle: `第 ${currentChapter.chapterIndex} 章 · ${currentChapter.title}`,
            sourceKind: "reading_book",
            dateLabel: new Date().toISOString().slice(0, 10),
          })
        }
        clearSignal={selectionClearSeq}
      />

      {/* Left Overlay 3-Tab Drawer (`目录 / 书签 / 检索`) */}
      <TocOverlayDrawer
        open={tocOpen}
        onClose={() => setTocOpen(false)}
        bookSlug={book.slug}
        bookTitle={book.title}
        currentChapterIndex={currentChapter.chapterIndex}
        spoilerLockEnabled={false}
        isReadonlyMode={!viewerEnrollment.isEnrolled}
        chapters={tocChapters}
        bookmarks={bookmarks}
        canUseBookmarks={!isRetiredChapter}
        onAddCurrentBookmark={handleAddOrToggleCurrentBookmark}
        onUpdateBookmarkNote={handleUpdateBookmarkNote}
        onDeleteBookmark={handleDeleteBookmark}
        onJumpToParagraph={(_chIdx, pIdx) => scrollToParagraph(pIdx)}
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
        reboundParagraphByBubbleRef={reboundParagraphByBubbleRef}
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
