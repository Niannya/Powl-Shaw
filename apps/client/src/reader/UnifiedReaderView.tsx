import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { mergeHighlightSlices, solveSelectionDockPosition } from "@powlshaw/reader-core";
import { Icon, Stamp, WarmDialog, WarmDrawer } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import {
  DAY_READING_PAPERS,
  HIGHLIGHT_SWATCHES,
  NIGHT_READING_PAPERS,
  READING_FONT_PRESETS,
  getReadingSurfaceCssVars,
  opticalFontSize,
  resolveReadingPaperPalette,
  type ExtraDimLevel,
  type HighlightColor,
  type HighlightStyle,
  type PageTurnMode,
} from "@/lib/v3-tokens";
import { ExcerptCardModal, ImageLightbox } from "./ExcerptAndLightbox";
import { NoteQuickEditor } from "./NoteQuickEditor";
import { SelectionDock, type SelectionDockPosition } from "./SelectionDock";
import type {
  CoReadingBubbleItem,
  ReaderBookmark,
  ReaderChapter,
  ReaderHighlightMark,
  ReaderTypographyPrefs,
  SearchHit,
  ShelfBook,
} from "@/ports/types";

type ReaderDrawerKind = "toc" | "search" | "typography" | "notes" | null;
type TypographySubView = "main" | "fonts" | "layout";

interface PendingSelectionState {
  readonly paragraphIndex: number;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly exact: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly dockPosition: SelectionDockPosition;
  readonly activeMark: ReaderHighlightMark | null;
  readonly overlappingMarks: readonly ReaderHighlightMark[];
}

interface JumpBackPoint {
  readonly chapterIndex: number;
  readonly chapterTitle: string;
  readonly pageOffset: number;
}

export interface UnifiedReaderViewProps {
  readonly book: ShelfBook;
  readonly chapters: readonly ReaderChapter[];
  readonly marks: readonly ReaderHighlightMark[];
  readonly bookmarks: readonly ReaderBookmark[];
  readonly coReadingBubbles: readonly CoReadingBubbleItem[];
  readonly isDark: boolean;
  readonly isLoggedIn: boolean;
  readonly prefs: ReaderTypographyPrefs;
  readonly onToggleDark: () => void;
  readonly onUpdatePrefs: (patch: Partial<ReaderTypographyPrefs>) => void;
  readonly onToggleHideAnnotations: (hide: boolean) => void;
  readonly onSaveProgress: (params: {
    chapterIndex: number;
    chapterKey: string;
    chapterTitle: string;
    progressPercent: number;
    completedChapterKey?: string;
    elapsedSeconds?: number;
  }) => void;
  readonly onUpsertMark: (
    mark: Omit<ReaderHighlightMark, "createdAt" | "updatedAt">,
  ) => Promise<ReaderHighlightMark>;
  readonly onDeleteMark: (markId: string) => Promise<void>;
  readonly onToggleBookmark: (input: {
    chapterIndex: number;
    chapterKey: string;
    chapterTitle: string;
    excerpt: string;
  }) => Promise<boolean>;
  readonly onSearchBook: (query: string) => Promise<readonly SearchHit[]>;
  readonly onOpenSystemLookup: (term: string) => Promise<boolean>;
  readonly onUpdateBookMemo: (memo: string) => Promise<void>;
  readonly onCreateCoReadingBubble: (input: {
    chapterIndex: number;
    paragraphIndex: number;
    quoteText: string;
    body: string;
    visibility: "public" | "private_self";
  }) => Promise<void>;
  readonly onReplyCoReadingBubble: (bubbleId: string, body: string) => Promise<void>;
  readonly onToggleBubbleLike: (bubbleId: string) => Promise<void>;
  readonly onShareExcerptToCircle: (quote: string, chapterTitle: string) => void;
  readonly onSendExcerptToSalon?: (quote: string) => void;
  readonly onChromeSync: (surfaceHex: string, isDarkIcons: boolean, hideStatusBar: boolean) => void;
  readonly onNotify: (message: string, tone?: "neutral" | "success" | "error") => void;
  readonly onClose: () => void;
}

interface VisualSlice {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly marks: readonly ReaderHighlightMark[];
}

/** Projects a paragraph into non-overlapping visual slices using @powlshaw/reader-core's O(n log n) sweep-line */
function sliceParagraphWithMarks(
  text: string,
  paraMarks: readonly ReaderHighlightMark[],
): readonly VisualSlice[] {
  if (paraMarks.length === 0) {
    return [{ start: 0, end: text.length, text, marks: [] }];
  }
  const byId = new Map<string, ReaderHighlightMark>();
  const coreMarks = paraMarks
    .map((m) => {
      const startUtf16 = Math.max(0, Math.min(text.length, m.startUtf16));
      const endUtf16 = Math.max(startUtf16, Math.min(text.length, m.endUtf16));
      byId.set(m.id, m);
      return {
        id: m.id,
        startUtf16,
        endUtf16,
        color: m.color,
        style: m.style,
        hasNote: m.note.trim().length > 0,
        createdAt: Date.parse(m.createdAt) || 0,
      };
    })
    .filter((m) => m.endUtf16 > m.startUtf16);

  if (coreMarks.length === 0) {
    return [{ start: 0, end: text.length, text, marks: [] }];
  }

  const merged = mergeHighlightSlices(coreMarks);
  const slices: VisualSlice[] = [];
  let cursor = 0;
  for (const seg of merged) {
    if (seg.startUtf16 > cursor) {
      slices.push({
        start: cursor,
        end: seg.startUtf16,
        text: text.slice(cursor, seg.startUtf16),
        marks: [],
      });
    }
    const covering = seg.markIds
      .map((id) => byId.get(id))
      .filter((m): m is ReaderHighlightMark => Boolean(m));
    slices.push({
      start: seg.startUtf16,
      end: seg.endUtf16,
      text: text.slice(seg.startUtf16, seg.endUtf16),
      marks: covering,
    });
    cursor = seg.endUtf16;
  }
  if (cursor < text.length) {
    slices.push({
      start: cursor,
      end: text.length,
      text: text.slice(cursor),
      marks: [],
    });
  }
  return slices;
}

function computeDockPosition(rect: DOMRect, allRects?: readonly DOMRect[]): SelectionDockPosition {
  const dockW = Math.min(332, Math.max(268, window.innerWidth - 24));
  const toDockRect = (r: DOMRect) => ({ x: r.left, y: r.top, width: r.width, height: r.height });
  const list = allRects && allRects.length > 0 ? allRects.map(toDockRect) : [toDockRect(rect)];
  return solveSelectionDockPosition({
    rects: list,
    focusRect: toDockRect(rect),
    viewport: { width: window.innerWidth, height: window.innerHeight },
    insets: { top: 48, bottom: 24 },
    width: dockW,
    height: 84,
  });
}

export function UnifiedReaderView({
  book,
  chapters,
  marks,
  bookmarks,
  coReadingBubbles,
  isDark,
  isLoggedIn,
  prefs,
  onToggleDark,
  onUpdatePrefs,
  onToggleHideAnnotations,
  onSaveProgress,
  onUpsertMark,
  onDeleteMark,
  onToggleBookmark,
  onSearchBook,
  onOpenSystemLookup,
  onUpdateBookMemo,
  onCreateCoReadingBubble,
  onReplyCoReadingBubble,
  onToggleBubbleLike,
  onShareExcerptToCircle,
  onSendExcerptToSalon,
  onChromeSync,
  onNotify,
  onClose,
}: UnifiedReaderViewProps) {
  const isComic = book.format === "CBZ" || book.format === "ZIP";
  const isCoReading = book.origin === "coreading";
  const hideAnnotations = Boolean(book.hideAnnotations);

  const [chapterIndex, setChapterIndex] = useState(
    Math.min(Math.max(0, book.currentChapterIndex), Math.max(0, chapters.length - 1)),
  );
  const [pageIdx, setPageIdx] = useState(0);
  const [totalPagesInChapter, setTotalPagesInChapter] = useState(1);
  const [hudVisible, setHudVisible] = useState(false);
  const [drawer, setDrawer] = useState<ReaderDrawerKind>(null);
  const [tocSubTab, setTocSubTab] = useState<"chapters" | "bookmarks">("chapters");
  const [tocReversed, setTocReversed] = useState(false);
  const [typoSubView, setTypoSubView] = useState<TypographySubView>("main");
  const [notesSubTab, setNotesSubTab] = useState<"mine" | "shared">("mine");
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  // Selection, Note Editor, Excerpt, Lightbox, Dictionary, Memo, Bubble Drawer
  const [selectionState, setSelectionState] = useState<PendingSelectionState | null>(null);
  const [noteEditorTarget, setNoteEditorTarget] = useState<{
    markId?: string;
    paragraphIndex: number;
    startUtf16: number;
    endUtf16: number;
    exact: string;
    prefix: string;
    suffix: string;
    color: HighlightColor;
    style: HighlightStyle;
    note: string;
    visibility: "private_self" | "public";
  } | null>(null);
  const [excerptTarget, setExcerptTarget] = useState<{ quote: string; note?: string } | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);
  const [dictState, setDictState] = useState<{ term: string; hits: readonly SearchHit[] } | null>(
    null,
  );
  const [memoDialogOpen, setMemoDialogOpen] = useState(false);
  const [memoDraft, setMemoDraft] = useState(book.bookMemo ?? "");
  const [activeBubbleParagraph, setActiveBubbleParagraph] = useState<number | null>(null);
  const [bubbleReplyDrafts, setBubbleReplyDrafts] = useState<Record<string, string>>({});
  const [newParagraphComment, setNewParagraphComment] = useState("");
  const [revealedHeimu, setRevealedHeimu] = useState<ReadonlySet<string>>(new Set());

  // Comic specific mode
  const [comicDirection, setComicDirection] = useState<"rtl" | "ltr" | "strip">("rtl");

  // Search state
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<readonly SearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  // 3-step JumpHistory (never falsely marks skipped chapters read)
  const [jumpStack, setJumpStack] = useState<readonly JumpBackPoint[]>([]);
  const [scrubPreviewChapter, setScrubPreviewChapter] = useState<number | null>(null);

  // Foreground elapsed timer (batched on exit / chapter switch / 5-min cadence)
  const sessionStartMsRef = useRef<number>(Date.now());
  const contentRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLElement | null>(null);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const swipeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startTime: number;
    locked: boolean;
    aborted: boolean;
    lastDx: number;
  } | null>(null);
  const suppressNextClickRef = useRef(false);

  const isPaginated =
    !isComic && prefs.pageTurnMode !== "scroll" && prefs.writingDirection !== "vertical-rl";
  const isTwoColumnSpread = isPaginated && prefs.twoColumnDesktop && frameSize.width >= 960;
  const pageGapPx = isTwoColumnSpread ? 48 : 32;
  const pageStridePx = Math.max(1, frameSize.width + pageGapPx);
  const columnWidthPx = isTwoColumnSpread
    ? Math.max(220, Math.floor((frameSize.width - pageGapPx) / 2))
    : Math.max(180, frameSize.width);

  const chapter = chapters[chapterIndex] ?? chapters[0];
  const palette = useMemo(
    () =>
      resolveReadingPaperPalette({
        isDark,
        dayPaper: prefs.dayPaper,
        nightPaper: prefs.nightPaper,
        extraDim: isDark ? prefs.extraDim : 0,
      }),
    [isDark, prefs.dayPaper, prefs.nightPaper, prefs.extraDim],
  );

  const surfaceVars = useMemo(() => getReadingSurfaceCssVars(palette), [palette]);

  // Synchronize Android/iOS SystemChrome status bar with reading paper (zero jump!)
  useEffect(() => {
    onChromeSync(palette.sheet, !isDark, prefs.immersiveHideStatusBar);
  }, [palette.sheet, isDark, prefs.immersiveHideStatusBar, onChromeSync]);

  // Observe real paginated viewport frame dimensions
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const measure = () => {
      const rect = frame.getBoundingClientRect();
      setFrameSize((prev) => {
        const w = Math.floor(rect.width);
        const h = Math.floor(rect.height);
        return prev.width === w && prev.height === h ? prev : { width: w, height: h };
      });
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(frame);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [isPaginated, prefs.marginPreset, prefs.showHeaderFooterMeta]);

  // Recalculate true multi-column page count whenever typography, chapter or frame size changes
  useEffect(() => {
    if (!isPaginated || frameSize.width <= 0) {
      setTotalPagesInChapter(1);
      setPageIdx(0);
      return;
    }
    const recalc = () => {
      const track = trackRef.current;
      if (!track) return;
      const sw = track.scrollWidth;
      const pages = Math.max(1, Math.ceil((sw + pageGapPx - 2) / pageStridePx));
      setTotalPagesInChapter(pages);
      setPageIdx((prev) => Math.min(prev, pages - 1));
    };
    const raf = window.requestAnimationFrame(() => window.requestAnimationFrame(recalc));
    return () => window.cancelAnimationFrame(raf);
  }, [
    isPaginated,
    frameSize.width,
    frameSize.height,
    pageGapPx,
    pageStridePx,
    chapterIndex,
    prefs.fontSizePx,
    prefs.lineHeight,
    prefs.marginPreset,
    prefs.fontKey,
    prefs.pageTurnMode,
    prefs.writingDirection,
    prefs.twoColumnDesktop,
    chapter?.paragraphs.length,
  ]);

  // Persist reading progress with elapsed seconds
  const commitProgress = useCallback(
    (nextChapterIndex: number, completedKey?: string) => {
      const ch = chapters[nextChapterIndex];
      if (!ch) return;
      const now = Date.now();
      const elapsedSeconds = Math.floor((now - sessionStartMsRef.current) / 1000);
      if (elapsedSeconds >= 10) sessionStartMsRef.current = now;
      const pct =
        chapters.length > 0
          ? Math.min(100, Math.round(((nextChapterIndex + 1) / chapters.length) * 100))
          : 0;
      onSaveProgress({
        chapterIndex: nextChapterIndex,
        chapterKey: ch.key,
        chapterTitle: ch.title,
        progressPercent: pct,
        ...(completedKey ? { completedChapterKey: completedKey } : {}),
        ...(elapsedSeconds >= 10 ? { elapsedSeconds } : {}),
      });
    },
    [chapters, onSaveProgress],
  );

  // Flush 5-minute foreground reading time batch (strictly obeys Turso Free quota governance)
  useEffect(() => {
    const id = window.setInterval(
      () => {
        if (document.visibilityState === "visible") {
          commitProgress(chapterIndex);
        }
      },
      5 * 60 * 1000,
    );
    return () => window.clearInterval(id);
  }, [chapterIndex, commitProgress]);

  const jumpToChapter = useCallback(
    (targetIdx: number, pushHistory: boolean, markCurrentCompleted = false) => {
      const clamped = Math.max(0, Math.min(chapters.length - 1, targetIdx));
      if (pushHistory && clamped !== chapterIndex && chapter) {
        setJumpStack((prev) => [
          ...prev.slice(-2),
          { chapterIndex, chapterTitle: chapter.title, pageOffset: pageIdx },
        ]);
      }
      const completedKey = markCurrentCompleted && chapter ? chapter.key : undefined;
      setChapterIndex(clamped);
      setPageIdx(0);
      setSelectionState(null);
      if (contentRef.current) {
        contentRef.current.scrollTo({ left: 0, top: 0, behavior: "instant" as ScrollBehavior });
      }
      commitProgress(clamped, completedKey);
    },
    [chapter, chapterIndex, chapters.length, commitProgress, pageIdx],
  );

  const turnPage = useCallback(
    (delta: -1 | 1) => {
      setHudVisible(false);
      setMoreMenuOpen(false);
      setSelectionState(null);
      if (!isPaginated) {
        if (delta > 0 && chapterIndex < chapters.length - 1) {
          jumpToChapter(chapterIndex + 1, false, true);
        } else if (delta < 0 && chapterIndex > 0) {
          jumpToChapter(chapterIndex - 1, false, false);
        }
        return;
      }
      const nextPage = pageIdx + delta;
      if (nextPage >= 0 && nextPage < totalPagesInChapter) {
        setPageIdx(nextPage);
      } else if (delta > 0 && chapterIndex < chapters.length - 1) {
        // Natural end-of-chapter arrival marks chapter truly completed!
        jumpToChapter(chapterIndex + 1, false, true);
      } else if (delta < 0 && chapterIndex > 0) {
        jumpToChapter(chapterIndex - 1, false, false);
      }
    },
    [chapterIndex, chapters.length, isPaginated, jumpToChapter, pageIdx, totalPagesInChapter],
  );

  // Android 16 predictive-back single state machine inside reader
  useBackHandler(true, () => {
    if (lightboxImage) setLightboxImage(null);
    else if (noteEditorTarget) setNoteEditorTarget(null);
    else if (excerptTarget) setExcerptTarget(null);
    else if (memoDialogOpen) setMemoDialogOpen(false);
    else if (activeBubbleParagraph !== null) setActiveBubbleParagraph(null);
    else if (dictState) setDictState(null);
    else if (selectionState) {
      setSelectionState(null);
      window.getSelection()?.removeAllRanges();
    } else if (drawer) setDrawer(null);
    else if (moreMenuOpen) setMoreMenuOpen(false);
    else if (hudVisible) setHudVisible(false);
    else {
      commitProgress(chapterIndex);
      onClose();
    }
  });

  // Desktop keyboard shortcuts (vertical-rl aware)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        noteEditorTarget
      ) {
        return;
      }
      if (e.key === "Escape") {
        if (lightboxImage) setLightboxImage(null);
        else if (selectionState) setSelectionState(null);
        else if (drawer) setDrawer(null);
        else if (hudVisible) setHudVisible(false);
        else {
          commitProgress(chapterIndex);
          onClose();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setDrawer("search");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        if (chapter) {
          void onToggleBookmark({
            chapterIndex,
            chapterKey: chapter.key,
            chapterTitle: chapter.title,
            excerpt: chapter.paragraphs[0]?.text.slice(0, 60) ?? chapter.title,
          });
        }
        return;
      }
      const isVert = prefs.writingDirection === "vertical-rl";
      if (e.key === "ArrowRight" || e.key === "PageDown" || (e.key === " " && !e.shiftKey)) {
        e.preventDefault();
        turnPage(isVert && e.key === "ArrowRight" ? -1 : 1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp" || (e.key === " " && e.shiftKey)) {
        e.preventDefault();
        turnPage(isVert && e.key === "ArrowLeft" ? 1 : -1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    chapter,
    chapterIndex,
    commitProgress,
    drawer,
    hudVisible,
    lightboxImage,
    noteEditorTarget,
    onClose,
    onToggleBookmark,
    prefs.writingDirection,
    selectionState,
    turnPage,
  ]);

  // Real drag/long-press text selection listener (ZERO paragraph single-click hijack!)
  const handleTextSelectionComplete = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const exact = sel.toString().trim();
    if (!exact || exact.length < 1) return;
    const range = sel.getRangeAt(0);
    const containerEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : range.startContainer.parentElement;
    const paraEl = containerEl?.closest<HTMLElement>("[data-para-index]");
    if (!paraEl || !chapter) return;

    const paragraphIndex = Number(paraEl.dataset.paraIndex ?? "0");
    const para = chapter.paragraphs.find((p) => p.index === paragraphIndex);
    if (!para) return;

    const startUtf16 = Math.max(0, para.text.indexOf(exact));
    const endUtf16 = startUtf16 + exact.length;
    const rectList = Array.from(range.getClientRects());
    const anchorRect = rectList.length > 0 ? rectList[0]! : range.getBoundingClientRect();
    const overlapping = marks.filter(
      (m) =>
        m.chapterIndex === chapterIndex &&
        m.paragraphIndex === paragraphIndex &&
        m.startUtf16 < endUtf16 &&
        m.endUtf16 > startUtf16,
    );

    setHudVisible(false);
    setMoreMenuOpen(false);
    setSelectionState({
      paragraphIndex,
      startUtf16,
      endUtf16,
      exact,
      prefix: para.text.slice(Math.max(0, startUtf16 - 24), startUtf16),
      suffix: para.text.slice(endUtf16, Math.min(para.text.length, endUtf16 + 24)),
      dockPosition: computeDockPosition(anchorRect, rectList),
      activeMark: overlapping[0] ?? null,
      overlappingMarks: overlapping,
    });
  }, [chapter, chapterIndex, marks]);

  // Debounced selectionchange listener so Android WebView touch selection handles reliably show SelectionDock
  useEffect(() => {
    if (isComic) return;
    let timer: number | null = null;
    const onSelectionChange = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
        handleTextSelectionComplete();
      }, 180);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [handleTextSelectionComplete, isComic]);

  // 1:1 horizontal swipe gesture for paginated reading (zero conflict with selection or vertical scroll)
  const handleCanvasPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isPaginated || e.button !== 0) return;
    if (drawer || noteEditorTarget || lightboxImage || selectionState) return;
    if ((e.target as HTMLElement).closest("button, a, input, [data-reader-interactive='true']")) {
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
    swipeRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startTime: performance.now(),
      locked: false,
      aborted: false,
      lastDx: 0,
    };
  };

  const handleCanvasPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = swipeRef.current;
    if (!s || s.pointerId !== e.pointerId || s.aborted) return;
    const dx = e.clientX - s.startX;
    const dy = e.clientY - s.startY;
    if (!s.locked) {
      if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
        s.aborted = true;
        return;
      }
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
          s.aborted = true;
          return;
        }
        s.locked = true;
        trackRef.current?.setAttribute("data-dragging", "true");
      } else {
        return;
      }
    }
    const atStart = pageIdx === 0 && chapterIndex === 0 && dx > 0;
    const atEnd =
      pageIdx >= totalPagesInChapter - 1 && chapterIndex >= chapters.length - 1 && dx < 0;
    const resisted = atStart || atEnd ? dx * 0.24 : dx;
    s.lastDx = resisted;
    if (trackRef.current) {
      trackRef.current.style.transform = `translate3d(${Math.round(-pageIdx * pageStridePx + resisted)}px, 0, 0)`;
    }
  };

  const finishCanvasSwipe = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const s = swipeRef.current;
    swipeRef.current = null;
    const track = trackRef.current;
    if (track) {
      track.removeAttribute("data-dragging");
      track.style.transform = `translate3d(${-pageIdx * pageStridePx}px, 0, 0)`;
    }
    if (!s || !s.locked || cancelled) return;
    suppressNextClickRef.current = true;
    window.setTimeout(() => {
      suppressNextClickRef.current = false;
    }, 80);
    const dx = e.clientX - s.startX;
    const dt = Math.max(16, performance.now() - s.startTime);
    const velocity = Math.abs(dx) / dt;
    const threshold = Math.min(84, Math.max(44, frameSize.width * 0.2));
    if (Math.abs(dx) > threshold || (Math.abs(dx) > 22 && velocity > 0.36)) {
      turnPage(dx < 0 ? 1 : -1);
    }
  };

  // Tap zone dispatch on reader canvas (Left 28% / Center 44% HUD / Right 28%)
  const handleCanvasClick = (e: MouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
      return;
    }
    if (selectionState) {
      setSelectionState(null);
      window.getSelection()?.removeAllRanges();
      return;
    }
    const target = e.target as HTMLElement;
    if (target.closest("button, a, input, [data-reader-interactive='true']")) {
      return;
    }
    const ratioX = e.clientX / Math.max(1, window.innerWidth);
    const isVert = prefs.writingDirection === "vertical-rl";
    if (ratioX < 0.28) {
      turnPage(prefs.oneHandNextOnly ? 1 : isVert ? 1 : -1);
    } else if (ratioX > 0.72) {
      turnPage(isVert && !prefs.oneHandNextOnly ? -1 : 1);
    } else {
      setHudVisible((prev) => !prev);
      setMoreMenuOpen(false);
    }
  };

  // D94 Copyright Takedown Immediate Plate
  if (book.coReadingTakenDown) {
    return (
      <div
        className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[var(--bg-page)] px-6 text-center text-[var(--ink-primary)]"
        style={{ paddingTop: "var(--ps-safe-top)", paddingBottom: "var(--ps-safe-bottom)" }}
      >
        <div className="ps-card max-w-[420px] p-7">
          <Stamp tone="vermilion" className="mb-3">
            版权下架通知
          </Stamp>
          <h1 className="ps-display-title m-0 text-[20px]">《{book.title}》已停止阅读服务</h1>
          <p className="ps-prose mt-3 mb-0 text-[14px] leading-relaxed text-[var(--ink-secondary)]">
            因版权方要求，本书正文、插图与本机检索索引已即时清除并停止展示。你亲手写下的纯文字笔记已自动安全脱锚，完整保留在「我的
            → 全部笔记」中。
          </p>
          <button
            type="button"
            onClick={onClose}
            className="ps-ui-label mt-6 rounded-full border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-6 py-2.5 text-[13.5px] text-[var(--bg-sheet)] cursor-pointer"
          >
            返回书架
          </button>
        </div>
      </div>
    );
  }

  const chapterMarks = useMemo(
    () => marks.filter((m) => m.chapterIndex === chapterIndex),
    [marks, chapterIndex],
  );

  const chapterBubbles = useMemo(
    () => coReadingBubbles.filter((b) => b.chapterIndex === chapterIndex),
    [coReadingBubbles, chapterIndex],
  );

  const isBookmarkedHere = bookmarks.some((b) => b.chapterIndex === chapterIndex);
  const activeFont =
    READING_FONT_PRESETS.find((f) => f.key === prefs.fontKey) ?? READING_FONT_PRESETS[0]!;
  const effectiveFontPx = opticalFontSize(prefs.fontSizePx, activeFont.opticalScale);

  const paddingInline =
    prefs.marginPreset === "compact" ? "18px" : prefs.marginPreset === "wide" ? "40px" : "26px";

  const activeParagraphBubbles =
    activeBubbleParagraph !== null
      ? chapterBubbles.filter((b) => b.paragraphIndex === activeBubbleParagraph)
      : [];

  return (
    <div
      data-reading-surface="true"
      className="fixed inset-0 z-40 flex flex-col overflow-hidden bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
      style={surfaceVars as CSSProperties}
    >
      {/* Subtle Top Micro-Header (fades out cleanly when HUD appears) */}
      {prefs.showHeaderFooterMeta ? (
        <div
          className={`pointer-events-none flex shrink-0 items-center justify-between pb-1 text-[11px] text-[var(--ink-muted)] transition-opacity duration-150 ${
            hudVisible ? "opacity-0" : "opacity-80"
          }`}
          style={{
            paddingTop: "calc(8px + var(--ps-safe-top))",
            paddingLeft: "calc(20px + var(--ps-safe-left))",
            paddingRight: "calc(20px + var(--ps-safe-right))",
          }}
        >
          <span className="ps-ui-label truncate">{chapter?.title ?? book.title}</span>
          <span className="ps-tabular shrink-0">
            {chapters.length > 0
              ? `${Math.round(((chapterIndex + 1) / chapters.length) * 100)}%`
              : ""}
          </span>
        </div>
      ) : (
        <div style={{ height: "var(--ps-safe-top)" }} />
      )}

      {/* Main Live Full-Bleed Reading Canvas (NEVER display:none, ZERO gray box, true multi-column pagination!) */}
      <div
        ref={contentRef}
        onClick={handleCanvasClick}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={(e) => {
          finishCanvasSwipe(e, false);
          handleTextSelectionComplete();
        }}
        onPointerCancel={(e) => finishCanvasSwipe(e, true)}
        onKeyUp={handleTextSelectionComplete}
        className={`relative min-h-0 flex-1 ${
          isComic
            ? comicDirection === "strip"
              ? "overflow-y-auto"
              : "flex items-center justify-center overflow-hidden"
            : isPaginated
              ? "ps-reader-paginated-viewport"
              : "overflow-y-auto"
        }`}
        style={{
          paddingLeft: isComic
            ? "var(--ps-safe-left)"
            : `calc(${paddingInline} + var(--ps-safe-left))`,
          paddingRight: isComic
            ? "var(--ps-safe-right)"
            : `calc(${paddingInline} + var(--ps-safe-right))`,
          paddingBlock: isComic ? 0 : "12px",
          writingMode:
            !isComic && prefs.writingDirection === "vertical-rl" ? "vertical-rl" : "horizontal-tb",
        }}
      >
        {isComic ? (
          /* Comic Mode (CBZ / ZIP) */
          <div className="mx-auto flex h-full w-full max-w-[1080px] flex-col items-center justify-center">
            {comicDirection === "strip" ? (
              chapters.map((ch) => (
                <div key={ch.key} className="w-full">
                  {ch.imageUrl ? (
                    <img
                      src={ch.imageUrl}
                      alt={ch.title}
                      className="block w-full select-none"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLightboxImage({ src: ch.imageUrl!, alt: ch.title });
                      }}
                    />
                  ) : null}
                </div>
              ))
            ) : chapter?.imageUrl ? (
              <img
                src={chapter.imageUrl}
                alt={chapter.title}
                className="max-h-full max-w-full object-contain select-none"
              />
            ) : (
              <div className="ps-ui-label py-20 text-[var(--ink-muted)]">
                第 {chapterIndex + 1} 页 · {chapter?.title}
              </div>
            )}
          </div>
        ) : (
          /* Full-Bleed Refined Editorial Prose (True Multi-Column Paginated or Scroll) */
          <div
            ref={frameRef}
            className={
              isPaginated
                ? `mx-auto h-full w-full overflow-hidden ${
                    prefs.twoColumnDesktop ? "max-w-[740px] lg:max-w-[1060px]" : "max-w-[720px]"
                  }`
                : "w-full"
            }
          >
            <article
              ref={trackRef}
              data-turn-mode={isPaginated ? prefs.pageTurnMode : undefined}
              className={
                isPaginated
                  ? "ps-reader-paginated-track"
                  : `mx-auto w-full ${
                      prefs.twoColumnDesktop
                        ? "max-w-[740px] lg:max-w-[1060px] lg:columns-2 lg:gap-14"
                        : "max-w-[720px]"
                    }`
              }
              style={{
                fontFamily: prefs.usePublisherStyles
                  ? "var(--font-body-serif)"
                  : activeFont.cssFamily,
                fontSize: `${effectiveFontPx}px`,
                lineHeight: prefs.lineHeight,
                ...(isPaginated && frameSize.width > 0
                  ? {
                      width: `${frameSize.width}px`,
                      columnWidth: `${columnWidthPx}px`,
                      columnGap: `${pageGapPx}px`,
                      transform: `translate3d(${-pageIdx * pageStridePx}px, 0, 0)`,
                    }
                  : {}),
              }}
            >
              <h1 className="ps-display-title mt-1 mb-6 text-[1.4em] leading-snug text-[var(--ink-primary)] [break-after:avoid-column]">
                {chapter?.title ?? book.title}
              </h1>

              {(chapter?.paragraphs ?? []).map((para) => {
                const pMarks = chapterMarks.filter((m) => m.paragraphIndex === para.index);
                const slices = sliceParagraphWithMarks(para.text, pMarks);
                const pBubbles = !hideAnnotations
                  ? chapterBubbles.filter((b) => b.paragraphIndex === para.index)
                  : [];
                const hasSharedAnnotation = pBubbles.length > 0;

                return (
                  <div key={para.id} className="relative mb-[0.95em]">
                    {para.imageUrl ? (
                      <figure className="my-4 flex flex-col items-center break-inside-avoid-column">
                        <img
                          src={para.imageUrl}
                          alt={para.imageAlt ?? ""}
                          data-reader-interactive="true"
                          onClick={() =>
                            setLightboxImage({
                              src: para.imageUrl!,
                              alt: para.imageAlt ?? chapter?.title ?? "",
                            })
                          }
                          className="max-h-[60dvh] max-w-full rounded-[8px] object-contain cursor-zoom-in"
                        />
                      </figure>
                    ) : null}

                    <p
                      data-para-index={para.index}
                      className={`ps-prose m-0 indent-[2em] ${
                        hasSharedAnnotation
                          ? "underline decoration-[color-mix(in_oklab,var(--accent-vermilion)_48%,transparent)] decoration-dotted underline-offset-[6px]"
                          : ""
                      }`}
                    >
                      {slices.map((sl, idx) => {
                        if (sl.marks.length === 0) {
                          if (para.hasHeimu) {
                            const revealed = revealedHeimu.has(`${para.id}-${idx}`);
                            return (
                              <span
                                key={idx}
                                data-reader-interactive="true"
                                data-revealed={revealed ? "true" : "false"}
                                onClick={() =>
                                  setRevealedHeimu((prev) => {
                                    const next = new Set(prev);
                                    const k = `${para.id}-${idx}`;
                                    if (next.has(k)) next.delete(k);
                                    else next.add(k);
                                    return next;
                                  })
                                }
                                className="ps-heimu"
                              >
                                {sl.text}
                              </span>
                            );
                          }
                          return <span key={idx}>{sl.text}</span>;
                        }

                        const topMark = sl.marks[0]!;
                        const colorVar =
                          topMark.color === "red"
                            ? "var(--ps-mark-red)"
                            : topMark.color === "green"
                              ? "var(--ps-mark-green)"
                              : topMark.color === "yellow"
                                ? "var(--ps-mark-yellow)"
                                : "var(--ps-mark-gray)";
                        const fillVar =
                          topMark.color === "red"
                            ? "var(--ps-mark-red-fill)"
                            : topMark.color === "green"
                              ? "var(--ps-mark-green-fill)"
                              : topMark.color === "yellow"
                                ? "var(--ps-mark-yellow-fill)"
                                : "var(--ps-mark-gray-fill)";

                        const styleObj: CSSProperties =
                          topMark.style === "fill"
                            ? { backgroundColor: fillVar, borderRadius: "3px" }
                            : {
                                textDecorationLine: "underline",
                                textDecorationColor: colorVar,
                                textDecorationStyle: topMark.style === "wave" ? "wavy" : "solid",
                                textUnderlineOffset: "4px",
                                textDecorationThickness: "1.5px",
                              };

                        return (
                          <mark
                            key={idx}
                            data-reader-interactive="true"
                            style={{
                              ...styleObj,
                              color: "inherit",
                              background: styleObj.backgroundColor ?? "transparent",
                            }}
                            className="cursor-pointer"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              const rect = (
                                ev.currentTarget as HTMLElement
                              ).getBoundingClientRect();
                              setHudVisible(false);
                              setSelectionState({
                                paragraphIndex: para.index,
                                startUtf16: topMark.startUtf16,
                                endUtf16: topMark.endUtf16,
                                exact: topMark.exact,
                                prefix: topMark.prefix,
                                suffix: topMark.suffix,
                                dockPosition: computeDockPosition(rect),
                                activeMark: topMark,
                                overlappingMarks: sl.marks,
                              });
                            }}
                          >
                            {sl.text}
                          </mark>
                        );
                      })}

                      {/* Outer-Margin Co-Reading Paragraph Bubble Pill (44x44 touch target, D93 default on) */}
                      {hasSharedAnnotation ? (
                        <button
                          type="button"
                          data-reader-interactive="true"
                          aria-label={`查看本段 ${pBubbles.length} 条同读批注`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setActiveBubbleParagraph(para.index);
                          }}
                          className="ps-tabular ml-1.5 inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-full border border-[color-mix(in_oklab,var(--accent-vermilion)_48%,transparent)] bg-[color-mix(in_oklab,var(--accent-vermilion)_10%,var(--bg-sheet))] px-1.5 text-[11px] text-[var(--accent-vermilion-ink)] align-middle cursor-pointer"
                        >
                          {pBubbles.length}
                        </button>
                      ) : null}
                    </p>
                  </div>
                );
              })}

              {/* Natural Chapter Navigation Footer */}
              <div className="mt-10 mb-8 flex items-center justify-between gap-3 border-t border-[var(--border-hair)] pt-6 break-inside-avoid-column">
                <button
                  type="button"
                  data-reader-interactive="true"
                  disabled={chapterIndex <= 0}
                  onClick={() => jumpToChapter(chapterIndex - 1, false, false)}
                  className="ps-ui-label ps-pressable rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-whisper)] px-4 py-2 text-[13px] text-[var(--ink-primary)] cursor-pointer disabled:opacity-35"
                >
                  ← 上一章
                </button>
                <button
                  type="button"
                  data-reader-interactive="true"
                  disabled={chapterIndex >= chapters.length - 1}
                  onClick={() => jumpToChapter(chapterIndex + 1, false, true)}
                  className="ps-ui-label ps-pressable rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-whisper)] px-4 py-2 text-[13px] text-[var(--ink-primary)] cursor-pointer disabled:opacity-35"
                >
                  下一章 →
                </button>
              </div>
            </article>
          </div>
        )}
      </div>

      {/* Subtle Bottom Micro-Footer */}
      {prefs.showHeaderFooterMeta ? (
        <div
          className={`pointer-events-none flex shrink-0 items-center justify-between pt-1 text-[11px] text-[var(--ink-muted)] transition-opacity duration-150 ${
            hudVisible ? "opacity-0" : "opacity-80"
          }`}
          style={{
            paddingBottom: "calc(8px + var(--ps-safe-bottom))",
            paddingLeft: "calc(20px + var(--ps-safe-left))",
            paddingRight: "calc(20px + var(--ps-safe-right))",
          }}
        >
          <span className="ps-tabular">
            {isComic
              ? `第 ${chapterIndex + 1} / ${Math.max(1, chapters.length)} 页`
              : `${pageIdx + 1} / ${totalPagesInChapter} 页 · 第 ${chapterIndex + 1}/${Math.max(1, chapters.length)} 章`}
          </span>
          <span className="ps-tabular">
            {new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
          </span>
        </div>
      ) : (
        <div style={{ height: "var(--ps-safe-bottom)" }} />
      )}

      {/* Floating Top HUD (position: fixed — 0px layout shift on reader canvas!) */}
      {hudVisible ? (
        <header
          className="ps-surface-mist ps-hud-top fixed inset-x-0 top-0 z-40 flex items-center justify-between gap-2 border-b border-[var(--border-hair)] shadow-[var(--ps-shadow-card)]"
          style={{
            paddingTop: "var(--ps-safe-top)",
            paddingLeft: "calc(8px + var(--ps-safe-left))",
            paddingRight: "calc(8px + var(--ps-safe-right))",
            height: "calc(52px + var(--ps-safe-top))",
          }}
        >
          <button
            type="button"
            aria-label="返回书架"
            onClick={() => {
              commitProgress(chapterIndex);
              onClose();
            }}
            className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            <Icon name="arrow-left" size={20} />
          </button>

          <div className="min-w-0 flex-1 text-center">
            <div className="ps-display-title truncate text-[15px] text-[var(--ink-primary)]">
              {book.title}
            </div>
            <div className="ps-ui-label truncate text-[11px] text-[var(--ink-muted)]">
              {chapter?.title ?? ""}
            </div>
          </div>

          <div className="relative flex items-center">
            <button
              type="button"
              aria-label={isBookmarkedHere ? "取消本章书签" : "添加书签"}
              onClick={async () => {
                if (!chapter) return;
                const added = await onToggleBookmark({
                  chapterIndex,
                  chapterKey: chapter.key,
                  chapterTitle: chapter.title,
                  excerpt: chapter.paragraphs[0]?.text.slice(0, 60) ?? chapter.title,
                });
                onNotify(added ? "已添加书签" : "已移除书签");
              }}
              className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon
                name="bookmark"
                size={19}
                filled={isBookmarkedHere}
                className={
                  isBookmarkedHere ? "text-[var(--accent-vermilion)]" : "text-[var(--ink-primary)]"
                }
              />
            </button>

            {isCoReading ? (
              <button
                type="button"
                aria-label={hideAnnotations ? "显示他人批注" : "隐藏他人批注"}
                title={hideAnnotations ? "显示批注" : "隐藏批注"}
                onClick={() => {
                  onToggleHideAnnotations(!hideAnnotations);
                  onNotify(
                    hideAnnotations ? "已显示他人批注（按书记忆）" : "已隐藏他人批注（按书记忆）",
                  );
                }}
                className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name={hideAnnotations ? "eye-off" : "eye"} size={19} />
              </button>
            ) : null}

            <button
              type="button"
              aria-label="更多阅读选项"
              onClick={() => setMoreMenuOpen((prev) => !prev)}
              className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="more-horizontal" size={20} />
            </button>

            {moreMenuOpen ? (
              <div className="ps-surface-mist absolute right-1 top-[48px] z-50 w-[204px] rounded-[14px] border border-[var(--ps-border-card-strong)] p-1.5 shadow-[var(--ps-shadow-float)]">
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setMemoDraft(book.bookMemo ?? "");
                    setMemoDialogOpen(true);
                  }}
                  className="ps-ui-label flex w-full items-center gap-2.5 rounded-[10px] border-0 bg-transparent px-3 py-2.5 text-left text-[13px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                >
                  <Icon name="file-text" size={15} />
                  全书备忘
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onUpdatePrefs({ immersiveHideStatusBar: !prefs.immersiveHideStatusBar });
                  }}
                  className="ps-ui-label flex w-full items-center justify-between rounded-[10px] border-0 bg-transparent px-3 py-2.5 text-left text-[13px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                >
                  <span className="flex items-center gap-2.5">
                    <Icon name="maximize" size={15} />
                    隐藏状态栏全沉浸
                  </span>
                  {prefs.immersiveHideStatusBar ? (
                    <Icon name="check" size={14} className="text-[var(--accent-vermilion-ink)]" />
                  ) : null}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onShareExcerptToCircle(
                      chapter?.paragraphs[0]?.text.slice(0, 140) ?? book.title,
                      chapter?.title ?? "",
                    );
                  }}
                  className="ps-ui-label flex w-full items-center gap-2.5 rounded-[10px] border-0 bg-transparent px-3 py-2.5 text-left text-[13px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                >
                  <Icon name="share" size={15} />
                  分享摘句到书友圈
                </button>
              </div>
            ) : null}
          </div>
        </header>
      ) : null}

      {/* Floating Bottom HUD (2-section: Progress Scrub + 4 Clean Functions) */}
      {hudVisible ? (
        <footer
          className="ps-surface-mist ps-hud-bottom fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border-hair)] shadow-[var(--ps-shadow-float)]"
          style={{
            paddingBottom: "var(--ps-safe-bottom)",
            paddingLeft: "var(--ps-safe-left)",
            paddingRight: "var(--ps-safe-right)",
          }}
        >
          {/* Floating Jump-Back Pill (3-step history) */}
          {jumpStack.length > 0 ? (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => {
                  const last = jumpStack[jumpStack.length - 1]!;
                  setJumpStack((prev) => prev.slice(0, -1));
                  jumpToChapter(last.chapterIndex, false, false);
                }}
                className="ps-ui-label inline-flex items-center gap-1.5 rounded-full border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-3.5 py-1 text-[12px] text-[var(--accent-vermilion-ink)] shadow-xs cursor-pointer"
              >
                <Icon name="rotate-ccw" size={13} />
                返回原位置：{jumpStack[jumpStack.length - 1]!.chapterTitle}
              </button>
            </div>
          ) : null}

          {/* Progress Scrub Tooltip */}
          {scrubPreviewChapter !== null ? (
            <div className="flex justify-center pt-1.5">
              <span className="ps-ui-label rounded-full bg-[var(--ink-primary)] px-3 py-1 text-[11.5px] text-[var(--bg-sheet)]">
                {chapters[scrubPreviewChapter]?.title ?? ""} ·{" "}
                {Math.round(((scrubPreviewChapter + 1) / Math.max(1, chapters.length)) * 100)}%
              </span>
            </div>
          ) : null}

          {/* Row 1 (48px): Chapter Prev / Range Slider / Chapter Next */}
          <div className="flex h-[48px] items-center gap-3 px-4">
            <button
              type="button"
              disabled={chapterIndex <= 0}
              onClick={() => jumpToChapter(chapterIndex - 1, true, false)}
              className="ps-ui-label shrink-0 border-0 bg-transparent px-1 py-2 text-[12.5px] text-[var(--ink-secondary)] cursor-pointer disabled:opacity-35"
            >
              上一章
            </button>
            <input
              type="range"
              aria-label="章节进度"
              min={0}
              max={Math.max(0, chapters.length - 1)}
              value={scrubPreviewChapter ?? chapterIndex}
              onChange={(e) => setScrubPreviewChapter(Number(e.target.value))}
              onPointerUp={() => {
                if (scrubPreviewChapter !== null) {
                  jumpToChapter(scrubPreviewChapter, true, false);
                  setScrubPreviewChapter(null);
                }
              }}
              onKeyUp={() => {
                if (scrubPreviewChapter !== null) {
                  jumpToChapter(scrubPreviewChapter, true, false);
                  setScrubPreviewChapter(null);
                }
              }}
              className="h-1.5 flex-1 cursor-pointer accent-[var(--accent-vermilion)]"
            />
            <button
              type="button"
              disabled={chapterIndex >= chapters.length - 1}
              onClick={() => jumpToChapter(chapterIndex + 1, true, false)}
              className="ps-ui-label shrink-0 border-0 bg-transparent px-1 py-2 text-[12.5px] text-[var(--ink-secondary)] cursor-pointer disabled:opacity-35"
            >
              下一章
            </button>
          </div>

          {/* Row 2 (52px): 4 Plain Function Buttons */}
          <div className="grid h-[52px] grid-cols-4 border-t border-[var(--border-hair)] px-2">
            {(
              [
                { key: "toc", label: "目录", icon: "list" },
                { key: "search", label: "搜索", icon: "search" },
                { key: "typography", label: isComic ? "显示" : "排版", icon: "type" },
                { key: "notes", label: isCoReading ? "批注" : "笔记", icon: "pen-line" },
              ] as const
            ).map((btn) => (
              <button
                key={btn.key}
                type="button"
                onClick={() => {
                  setHudVisible(false);
                  setTypoSubView("main");
                  setDrawer(btn.key);
                }}
                className="flex flex-col items-center justify-center gap-0.5 border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name={btn.icon} size={18} />
                <span className="ps-ui-label text-[11px]">{btn.label}</span>
              </button>
            ))}
          </div>
        </footer>
      ) : null}

      {/* Proximity 84px SelectionDock Capsule */}
      {selectionState ? (
        <SelectionDock
          position={selectionState.dockPosition}
          isDark={isDark}
          isCoReading={isCoReading}
          activeMark={selectionState.activeMark}
          overlappingMarks={selectionState.overlappingMarks}
          preferredStyle={prefs.defaultHighlightStyle}
          onSelectOverlapMark={(mark) =>
            setSelectionState((prev) => (prev ? { ...prev, activeMark: mark } : null))
          }
          onPickHighlight={async (color, style) => {
            if (!chapter) return;
            const id = selectionState.activeMark?.id ?? `mk_${Date.now().toString(36)}`;
            const saved = await onUpsertMark({
              id,
              bookId: book.id,
              bookTitle: book.title,
              bookAuthor: book.author,
              chapterIndex,
              chapterKey: chapter.key,
              chapterTitle: chapter.title,
              paragraphIndex: selectionState.paragraphIndex,
              startUtf16: selectionState.startUtf16,
              endUtf16: selectionState.endUtf16,
              exact: selectionState.exact,
              prefix: selectionState.prefix,
              suffix: selectionState.suffix,
              color,
              style,
              note: selectionState.activeMark?.note ?? "",
              visibility: selectionState.activeMark?.visibility ?? "private_self",
              anchorState: "attached",
            });
            setSelectionState((prev) => (prev ? { ...prev, activeMark: saved } : null));
            onNotify("已落墨划线");
          }}
          onDeleteHighlight={async () => {
            if (!selectionState.activeMark) return;
            await onDeleteMark(selectionState.activeMark.id);
            setSelectionState(null);
            window.getSelection()?.removeAllRanges();
            onNotify("已删除划线");
          }}
          onCopy={async () => {
            try {
              await navigator.clipboard.writeText(selectionState.exact);
              onNotify("已复制纯正文");
            } catch {
              onNotify("复制失败，请手动复制", "error");
            }
            setSelectionState(null);
            window.getSelection()?.removeAllRanges();
          }}
          onOpenNoteEditor={() => {
            setNoteEditorTarget({
              ...(selectionState.activeMark ? { markId: selectionState.activeMark.id } : {}),
              paragraphIndex: selectionState.paragraphIndex,
              startUtf16: selectionState.startUtf16,
              endUtf16: selectionState.endUtf16,
              exact: selectionState.exact,
              prefix: selectionState.prefix,
              suffix: selectionState.suffix,
              color: selectionState.activeMark?.color ?? "red",
              style: selectionState.activeMark?.style ?? prefs.defaultHighlightStyle,
              note: selectionState.activeMark?.note ?? "",
              visibility:
                selectionState.activeMark?.visibility ?? (isCoReading ? "public" : "private_self"),
            });
            setSelectionState(null);
          }}
          onOpenExcerptCard={() => {
            setExcerptTarget({
              quote: selectionState.exact,
              ...(selectionState.activeMark?.note ? { note: selectionState.activeMark.note } : {}),
            });
            setSelectionState(null);
          }}
          onOpenDictionary={async () => {
            const term = selectionState.exact.slice(0, 32);
            setSelectionState(null);
            const hits = await onSearchBook(term);
            setDictState({ term, hits });
          }}
          onShareToCircle={() => {
            onShareExcerptToCircle(selectionState.exact, chapter?.title ?? "");
            setSelectionState(null);
          }}
          {...(onSendExcerptToSalon && isLoggedIn && !isCoReading
            ? {
                onSendToSalon: () => {
                  onSendExcerptToSalon(selectionState.exact);
                  setSelectionState(null);
                },
              }
            : {})}
        />
      ) : null}

      {/* Direct Lightweight Note / Co-Reading Annotation Editor */}
      <NoteQuickEditor
        open={Boolean(noteEditorTarget)}
        isDark={isDark}
        isCoReading={isCoReading}
        quoteText={noteEditorTarget?.exact ?? ""}
        initialNote={noteEditorTarget?.note ?? ""}
        initialColor={noteEditorTarget?.color ?? "red"}
        initialVisibility={noteEditorTarget?.visibility ?? "private_self"}
        onClose={() => setNoteEditorTarget(null)}
        onSave={async ({ note, color, visibility }) => {
          if (!noteEditorTarget || !chapter) return;
          await onUpsertMark({
            id: noteEditorTarget.markId ?? `mk_${Date.now().toString(36)}`,
            bookId: book.id,
            bookTitle: book.title,
            bookAuthor: book.author,
            chapterIndex,
            chapterKey: chapter.key,
            chapterTitle: chapter.title,
            paragraphIndex: noteEditorTarget.paragraphIndex,
            startUtf16: noteEditorTarget.startUtf16,
            endUtf16: noteEditorTarget.endUtf16,
            exact: noteEditorTarget.exact,
            prefix: noteEditorTarget.prefix,
            suffix: noteEditorTarget.suffix,
            color,
            style: noteEditorTarget.style,
            note,
            visibility,
            anchorState: "attached",
          });
          if (isCoReading && note.trim()) {
            await onCreateCoReadingBubble({
              chapterIndex,
              paragraphIndex: noteEditorTarget.paragraphIndex,
              quoteText: noteEditorTarget.exact,
              body: note,
              visibility,
            });
          }
          onNotify(isCoReading ? "批注已保存" : "笔记已保存", "success");
        }}
        {...(noteEditorTarget?.markId
          ? {
              onDelete: async () => {
                await onDeleteMark(noteEditorTarget.markId!);
                onNotify("已删除");
              },
            }
          : {})}
      />

      {/* Drawer 1: TOC & Bookmarks */}
      <WarmDrawer
        open={drawer === "toc"}
        onClose={() => setDrawer(null)}
        title="目录与书签"
        scrimLight
        headerRight={
          tocSubTab === "chapters" ? (
            <button
              type="button"
              onClick={() => setTocReversed((r) => !r)}
              className="ps-ui-label rounded-full border border-[var(--ps-border-card)] bg-transparent px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)] cursor-pointer"
            >
              {tocReversed ? "正序" : "倒序"}
            </button>
          ) : null
        }
      >
        <div className="mb-3 grid grid-cols-2 gap-1 rounded-[10px] bg-[var(--bg-whisper)] p-1">
          <button
            type="button"
            onClick={() => setTocSubTab("chapters")}
            className={`ps-ui-label rounded-[8px] border-0 py-1.5 text-[12.5px] cursor-pointer ${
              tocSubTab === "chapters"
                ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                : "bg-transparent text-[var(--ink-muted)]"
            }`}
          >
            章节目录（{chapters.length}）
          </button>
          <button
            type="button"
            onClick={() => setTocSubTab("bookmarks")}
            className={`ps-ui-label rounded-[8px] border-0 py-1.5 text-[12.5px] cursor-pointer ${
              tocSubTab === "bookmarks"
                ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                : "bg-transparent text-[var(--ink-muted)]"
            }`}
          >
            书签（{bookmarks.length}）
          </button>
        </div>

        {tocSubTab === "chapters" ? (
          <div className="flex flex-col gap-0.5">
            {(tocReversed ? [...chapters].reverse() : chapters).map((ch) => {
              const active = ch.index === chapterIndex;
              const bubbleCount = coReadingBubbles.filter(
                (b) => b.chapterIndex === ch.index,
              ).length;
              return (
                <button
                  key={ch.key}
                  type="button"
                  onClick={() => {
                    jumpToChapter(ch.index, true, false);
                    setDrawer(null);
                  }}
                  className={`flex items-center justify-between gap-2 rounded-[10px] border-0 px-3 py-2.5 text-left cursor-pointer ${
                    active
                      ? "bg-[color-mix(in_oklab,var(--accent-vermilion)_9%,var(--bg-sheet))] text-[var(--accent-vermilion-ink)]"
                      : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                  }`}
                >
                  <span className="ps-prose truncate text-[14px]">{ch.title}</span>
                  {bubbleCount > 0 ? (
                    <span className="ps-tabular shrink-0 rounded-full bg-[var(--bg-whisper)] px-2 py-0.5 text-[11px] text-[var(--ink-muted)]">
                      {bubbleCount} 批注
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : bookmarks.length === 0 ? (
          <p className="ps-ui-label py-12 text-center text-[13px] text-[var(--ink-muted)]">
            还没有添加书签，点击阅读顶栏书签图标即可收藏当前章节
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {bookmarks.map((bm) => (
              <button
                key={bm.id}
                type="button"
                onClick={() => {
                  jumpToChapter(bm.chapterIndex, true, false);
                  setDrawer(null);
                }}
                className="flex flex-col gap-1 rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3 text-left cursor-pointer hover:border-[var(--accent-vermilion)]"
              >
                <div className="ps-display-title text-[14px] text-[var(--ink-primary)]">
                  {bm.chapterTitle}
                </div>
                <p className="ps-marginalia m-0 line-clamp-2 text-[12.5px] text-[var(--ink-secondary)]">
                  {bm.excerpt}
                </p>
              </button>
            ))}
          </div>
        )}
      </WarmDrawer>

      {/* Drawer 2: Real FTS5 In-Book Full-Text Search */}
      <WarmDrawer
        open={drawer === "search"}
        onClose={() => setDrawer(null)}
        title="全书检索"
        scrimLight
      >
        <form
          className="mb-3 flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!searchQuery.trim()) return;
            setSearching(true);
            try {
              const hits = await onSearchBook(searchQuery.trim());
              setSearchHits(hits);
            } finally {
              setSearching(false);
            }
          }}
        >
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="输入正文关键词（FTS5 全文索引）"
            className="min-w-0 flex-1 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[14px] text-[var(--ink-primary)]"
            autoFocus
          />
          <button
            type="submit"
            className="ps-ui-label shrink-0 rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-3.5 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
          >
            {searching ? "检索中" : "搜索"}
          </button>
        </form>

        {searchHits.length === 0 ? (
          <p className="ps-ui-label py-10 text-center text-[13px] text-[var(--ink-muted)]">
            {searchQuery.trim() ? "未找到匹配段落" : "点击搜索结果仅临时跳看，随时可一键返回原位置"}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {searchHits.map((hit, i) => (
              <button
                key={`${hit.chapterIndex}-${hit.paragraphIndex}-${i}`}
                type="button"
                onClick={() => {
                  jumpToChapter(hit.chapterIndex, true, false);
                  setDrawer(null);
                  setHudVisible(true);
                }}
                className="flex flex-col gap-1 rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3 text-left cursor-pointer hover:border-[var(--accent-vermilion)]"
              >
                <span className="ps-ui-label text-[11.5px] text-[var(--accent-vermilion-ink)]">
                  {hit.chapterTitle}
                </span>
                <p className="ps-prose m-0 text-[13.5px] leading-relaxed text-[var(--ink-primary)]">
                  {hit.snippet}
                </p>
              </button>
            ))}
          </div>
        )}
      </WarmDrawer>

      {/* Drawer 3: Typography & Reading Paper (live preview behind light 12% scrim!) */}
      <WarmDrawer
        open={drawer === "typography"}
        onClose={() => setDrawer(null)}
        title={
          isComic
            ? "漫画显示设置"
            : typoSubView === "fonts"
              ? "选择阅读字体"
              : typoSubView === "layout"
                ? "翻页与布局"
                : "排版与纸色"
        }
        scrimLight
        maxHeightClass="max-h-[450px]"
        headerLeft={
          typoSubView !== "main" ? (
            <button
              type="button"
              aria-label="返回"
              onClick={() => setTypoSubView("main")}
              className="flex h-8 w-8 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="chevron-left" size={18} />
            </button>
          ) : null
        }
        headerRight={
          !isComic && typoSubView === "main" ? (
            <button
              type="button"
              onClick={() => onUpdatePrefs({ usePublisherStyles: !prefs.usePublisherStyles })}
              className={`ps-ui-label rounded-full border px-2.5 py-1 text-[11.5px] cursor-pointer ${
                prefs.usePublisherStyles
                  ? "border-[var(--accent-vermilion)] bg-[color-mix(in_oklab,var(--accent-vermilion)_10%,var(--bg-sheet))] text-[var(--accent-vermilion-ink)]"
                  : "border-[var(--ps-border-card)] bg-transparent text-[var(--ink-secondary)]"
              }`}
            >
              原书样式
            </button>
          ) : null
        }
      >
        {isComic ? (
          <div className="flex flex-col gap-4">
            <div>
              <div className="ps-ui-label mb-2 text-[12px] text-[var(--ink-muted)]">翻页方向</div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { key: "rtl", label: "日漫右翻" },
                    { key: "ltr", label: "普通左翻" },
                    { key: "strip", label: "条漫长卷" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setComicDirection(opt.key)}
                    className={`ps-ui-label rounded-[10px] border py-2.5 text-[13px] cursor-pointer ${
                      comicDirection === opt.key
                        ? "border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] text-[var(--accent-vermilion-ink)]"
                        : "border-[var(--ps-border-card)] bg-[var(--bg-page)] text-[var(--ink-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : typoSubView === "fonts" ? (
          <div className="flex flex-col gap-2">
            {READING_FONT_PRESETS.map((font) => {
              const active = font.key === prefs.fontKey;
              return (
                <button
                  key={font.key}
                  type="button"
                  onClick={() => onUpdatePrefs({ fontKey: font.key })}
                  className={`flex flex-col gap-1 rounded-[12px] border px-3.5 py-3 text-left cursor-pointer ${
                    active
                      ? "border-[var(--accent-vermilion)] bg-[var(--bg-whisper)]"
                      : "border-[var(--ps-border-card)] bg-[var(--bg-page)]"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="ps-ui-label text-[13px] text-[var(--ink-primary)]">
                      {font.label}
                    </span>
                    {active ? (
                      <Icon name="check" size={15} className="text-[var(--accent-vermilion-ink)]" />
                    ) : null}
                  </div>
                  <div
                    className="text-[15px] text-[var(--ink-secondary)]"
                    style={{ fontFamily: font.cssFamily }}
                  >
                    {font.sample}
                  </div>
                </button>
              );
            })}
          </div>
        ) : typoSubView === "layout" ? (
          <div className="flex flex-col gap-4">
            <div>
              <div className="ps-ui-label mb-2 text-[12px] text-[var(--ink-muted)]">翻页方式</div>
              <div className="grid grid-cols-4 gap-1.5">
                {(
                  [
                    { key: "cover", label: "覆盖" },
                    { key: "slide", label: "平滑" },
                    { key: "none", label: "无动画" },
                    { key: "scroll", label: "上下滚动" },
                  ] as readonly { key: PageTurnMode; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => onUpdatePrefs({ pageTurnMode: opt.key })}
                    className={`ps-ui-label rounded-[10px] border py-2 text-[12.5px] cursor-pointer ${
                      prefs.pageTurnMode === opt.key
                        ? "border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] text-[var(--accent-vermilion-ink)]"
                        : "border-[var(--ps-border-card)] bg-[var(--bg-page)] text-[var(--ink-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col divide-y divide-[var(--border-hair)] rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3.5">
              {(
                [
                  {
                    label: "竖排阅读（从右至左）",
                    checked: prefs.writingDirection === "vertical-rl",
                    toggle: () =>
                      onUpdatePrefs({
                        writingDirection:
                          prefs.writingDirection === "vertical-rl" ? "horizontal" : "vertical-rl",
                      }),
                  },
                  {
                    label: "宽屏双栏对开",
                    checked: prefs.twoColumnDesktop,
                    toggle: () => onUpdatePrefs({ twoColumnDesktop: !prefs.twoColumnDesktop }),
                  },
                  {
                    label: "单手模式（点左侧亦下一页）",
                    checked: prefs.oneHandNextOnly,
                    toggle: () => onUpdatePrefs({ oneHandNextOnly: !prefs.oneHandNextOnly }),
                  },
                  {
                    label: "显示页眉章名与页脚页码",
                    checked: prefs.showHeaderFooterMeta,
                    toggle: () =>
                      onUpdatePrefs({ showHeaderFooterMeta: !prefs.showHeaderFooterMeta }),
                  },
                  {
                    label: "隐藏状态栏全沉浸阅读",
                    checked: prefs.immersiveHideStatusBar,
                    toggle: () =>
                      onUpdatePrefs({ immersiveHideStatusBar: !prefs.immersiveHideStatusBar }),
                  },
                  {
                    label: "音量键翻页",
                    checked: prefs.volumeKeyTurn,
                    toggle: () => onUpdatePrefs({ volumeKeyTurn: !prefs.volumeKeyTurn }),
                  },
                ] as const
              ).map((row) => (
                <label
                  key={row.label}
                  className="flex items-center justify-between py-3 cursor-pointer"
                >
                  <span className="ps-ui-label text-[13.5px] text-[var(--ink-primary)]">
                    {row.label}
                  </span>
                  <input
                    type="checkbox"
                    checked={row.checked}
                    onChange={row.toggle}
                    className="h-4 w-4 accent-[var(--accent-vermilion)]"
                  />
                </label>
              ))}
            </div>
          </div>
        ) : (
          /* Main Typography Panel (compact, zero scrolling needed!) */
          <div className="flex flex-col gap-4">
            {/* Band 1: Font Size + Line Spacing / Margin */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-1 items-center justify-between rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-2 py-1">
                <button
                  type="button"
                  aria-label="减小字号"
                  onClick={() => onUpdatePrefs({ fontSizePx: Math.max(13, prefs.fontSizePx - 1) })}
                  className="ps-ui-label flex h-9 w-11 items-center justify-center rounded-lg border-0 bg-transparent text-[15px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                >
                  A-
                </button>
                <span className="ps-tabular text-[13.5px] text-[var(--ink-primary)]">
                  {prefs.fontSizePx}
                </span>
                <button
                  type="button"
                  aria-label="增大字号"
                  onClick={() => onUpdatePrefs({ fontSizePx: Math.min(28, prefs.fontSizePx + 1) })}
                  className="ps-ui-label flex h-9 w-11 items-center justify-center rounded-lg border-0 bg-transparent text-[15px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                >
                  A+
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1 rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-1">
                {(
                  [
                    { key: "compact", label: "紧凑", lh: 1.65 },
                    { key: "standard", label: "标准", lh: 1.85 },
                    { key: "wide", label: "宽松", lh: 2.08 },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => onUpdatePrefs({ marginPreset: m.key, lineHeight: m.lh })}
                    className={`ps-ui-label rounded-[8px] border-0 px-2.5 py-1.5 text-[12px] cursor-pointer ${
                      prefs.marginPreset === m.key
                        ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                        : "bg-transparent text-[var(--ink-muted)]"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Band 2: Day/Night Toggle + 5 Reading Papers */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={isDark ? "切至日间阅读" : "切至夜间阅读"}
                onClick={onToggleDark}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[11px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] text-[var(--ink-primary)] cursor-pointer"
              >
                <Icon name={isDark ? "sun" : "moon"} size={18} />
              </button>
              <div className="grid flex-1 grid-cols-5 gap-1.5">
                {(isDark ? NIGHT_READING_PAPERS : DAY_READING_PAPERS).map((paper) => {
                  const selected = isDark
                    ? prefs.nightPaper === paper.key
                    : prefs.dayPaper === paper.key;
                  return (
                    <button
                      key={paper.key}
                      type="button"
                      onClick={() =>
                        onUpdatePrefs(
                          isDark
                            ? { nightPaper: paper.key as ReaderTypographyPrefs["nightPaper"] }
                            : { dayPaper: paper.key as ReaderTypographyPrefs["dayPaper"] },
                        )
                      }
                      className={`ps-ui-label flex h-11 items-center justify-center rounded-[10px] border text-[12px] cursor-pointer ${
                        selected
                          ? "border-[var(--accent-vermilion)] ring-1 ring-[var(--accent-vermilion)]"
                          : "border-[var(--ps-border-card)]"
                      }`}
                      style={{ backgroundColor: paper.sheet, color: paper.ink1 }}
                    >
                      {paper.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Band 2.5: Night-ONLY Extra-Dim (STRICTLY hidden in Day mode!) */}
            {isDark ? (
              <div className="flex items-center justify-between gap-2">
                <span className="ps-ui-label text-[12px] text-[var(--ink-muted)]">极暗夜读</span>
                <div className="grid flex-1 grid-cols-4 gap-1 rounded-[10px] bg-[var(--bg-whisper)] p-1">
                  {([0, 15, 30, 45] as readonly ExtraDimLevel[]).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => onUpdatePrefs({ extraDim: lvl })}
                      className={`ps-ui-label rounded-[8px] border-0 py-1 text-[12px] cursor-pointer ${
                        prefs.extraDim === lvl
                          ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                          : "bg-transparent text-[var(--ink-muted)]"
                      }`}
                    >
                      {lvl === 0 ? "关闭" : `${lvl}%`}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Band 3: Sub-panels */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setTypoSubView("fonts")}
                className="flex items-center justify-between rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3.5 py-2.5 text-left cursor-pointer hover:border-[var(--ps-border-card-strong)]"
              >
                <div>
                  <div className="ps-ui-label text-[11px] text-[var(--ink-muted)]">字体</div>
                  <div className="ps-ui-label text-[13.5px] text-[var(--ink-primary)]">
                    {activeFont.label}
                  </div>
                </div>
                <Icon name="chevron-right" size={16} className="text-[var(--ink-muted)]" />
              </button>

              <button
                type="button"
                onClick={() => setTypoSubView("layout")}
                className="flex items-center justify-between rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3.5 py-2.5 text-left cursor-pointer hover:border-[var(--ps-border-card-strong)]"
              >
                <div>
                  <div className="ps-ui-label text-[11px] text-[var(--ink-muted)]">翻页与布局</div>
                  <div className="ps-ui-label text-[13.5px] text-[var(--ink-primary)]">
                    {prefs.pageTurnMode === "scroll" ? "上下滚动" : "真分页"}
                  </div>
                </div>
                <Icon name="chevron-right" size={16} className="text-[var(--ink-muted)]" />
              </button>
            </div>
          </div>
        )}
      </WarmDrawer>

      {/* Drawer 4: Notes & Co-Reading Chapter Annotations */}
      <WarmDrawer
        open={drawer === "notes"}
        onClose={() => setDrawer(null)}
        title={isCoReading ? "笔记与同读批注" : "本书笔记"}
        scrimLight
      >
        {/* Book Memo Card */}
        <button
          type="button"
          onClick={() => {
            setMemoDraft(book.bookMemo ?? "");
            setMemoDialogOpen(true);
          }}
          className="mb-3 flex w-full flex-col gap-1 rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3 text-left cursor-pointer hover:border-[var(--ps-border-card-strong)]"
        >
          <div className="flex items-center justify-between">
            <span className="ps-ui-label text-[12px] text-[var(--ink-muted)]">本书备忘</span>
            <Icon name="edit" size={13} className="text-[var(--ink-muted)]" />
          </div>
          <p className="ps-prose m-0 line-clamp-2 text-[13px] text-[var(--ink-secondary)]">
            {book.bookMemo?.trim() || "记录人物线索、读后感或全书总览…"}
          </p>
        </button>

        {isCoReading ? (
          <div className="mb-3 grid grid-cols-2 gap-1 rounded-[10px] bg-[var(--bg-whisper)] p-1">
            <button
              type="button"
              onClick={() => setNotesSubTab("mine")}
              className={`ps-ui-label rounded-[8px] border-0 py-1.5 text-[12.5px] cursor-pointer ${
                notesSubTab === "mine"
                  ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                  : "bg-transparent text-[var(--ink-muted)]"
              }`}
            >
              我的笔记（{marks.length}）
            </button>
            <button
              type="button"
              onClick={() => setNotesSubTab("shared")}
              className={`ps-ui-label rounded-[8px] border-0 py-1.5 text-[12.5px] cursor-pointer ${
                notesSubTab === "shared"
                  ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                  : "bg-transparent text-[var(--ink-muted)]"
              }`}
            >
              本章批注（{chapterBubbles.length}）
            </button>
          </div>
        ) : null}

        {notesSubTab === "mine" || !isCoReading ? (
          marks.length === 0 ? (
            <p className="ps-ui-label py-10 text-center text-[13px] text-[var(--ink-muted)]">
              长按拖选正文即可划线并写下笔记
            </p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {marks.map((m) => {
                const sw = HIGHLIGHT_SWATCHES.find((s) => s.color === m.color);
                return (
                  <div
                    key={m.id}
                    className="rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          jumpToChapter(m.chapterIndex, true, false);
                          setDrawer(null);
                        }}
                        className="ps-ui-label truncate border-0 bg-transparent p-0 text-[11.5px] text-[var(--ink-muted)] cursor-pointer hover:text-[var(--accent-vermilion-ink)]"
                      >
                        {m.chapterTitle}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDrawer(null);
                          setNoteEditorTarget({
                            markId: m.id,
                            paragraphIndex: m.paragraphIndex,
                            startUtf16: m.startUtf16,
                            endUtf16: m.endUtf16,
                            exact: m.exact,
                            prefix: m.prefix,
                            suffix: m.suffix,
                            color: m.color,
                            style: m.style,
                            note: m.note,
                            visibility: m.visibility,
                          });
                        }}
                        className="ps-ui-label shrink-0 border-0 bg-transparent p-0 text-[12px] text-[var(--accent-vermilion-ink)] cursor-pointer"
                      >
                        编辑
                      </button>
                    </div>
                    <blockquote
                      className="ps-marginalia m-0 border-l-[2.5px] pl-2.5 text-[13px] leading-relaxed text-[var(--ink-secondary)]"
                      style={{ borderColor: isDark ? sw?.nightHex : sw?.dayHex }}
                    >
                      {m.exact}
                    </blockquote>
                    {m.note ? (
                      <p className="ps-prose mt-2 mb-0 text-[13.5px] text-[var(--ink-primary)]">
                        {m.note}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <div className="flex flex-col gap-3">
            {/* Whole-Chapter Annotation Input (`paragraphIndex = -1`) */}
            <form
              className="flex gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newParagraphComment.trim() || !chapter) return;
                await onCreateCoReadingBubble({
                  chapterIndex,
                  paragraphIndex: -1,
                  quoteText: chapter.title,
                  body: newParagraphComment.trim(),
                  visibility: "public",
                });
                setNewParagraphComment("");
                onNotify("已发表整章批注", "success");
              }}
            >
              <input
                type="text"
                value={newParagraphComment}
                onChange={(e) => setNewParagraphComment(e.target.value)}
                placeholder="写一条本章整体感受…"
                className="min-w-0 flex-1 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px] text-[var(--ink-primary)]"
              />
              <button
                type="submit"
                className="ps-ui-label shrink-0 rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-3 py-2 text-[12.5px] text-[var(--bg-sheet)] cursor-pointer"
              >
                发布
              </button>
            </form>

            {chapterBubbles.map((bubble) => (
              <div
                key={bubble.id}
                className="rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3"
              >
                <div className="flex items-center justify-between text-[12px]">
                  <span className="ps-ui-label text-[var(--ink-primary)]">{bubble.authorName}</span>
                  <span className="ps-ui-label text-[11px] text-[var(--ink-muted)]">
                    {bubble.paragraphIndex === -1
                      ? "整章批注"
                      : `第 ${bubble.paragraphIndex + 1} 段`}
                  </span>
                </div>
                {bubble.quoteText ? (
                  <blockquote className="ps-marginalia mt-1.5 mb-0 border-l-2 border-[var(--accent-vermilion)] pl-2 text-[12.5px] text-[var(--ink-muted)]">
                    {bubble.quoteText}
                  </blockquote>
                ) : null}
                <p className="ps-prose mt-2 mb-0 text-[13.5px] text-[var(--ink-primary)]">
                  {bubble.body}
                </p>
              </div>
            ))}
          </div>
        )}
      </WarmDrawer>

      {/* Paragraph Co-Reading Bubble Discussion Drawer */}
      <WarmDrawer
        open={activeBubbleParagraph !== null}
        onClose={() => setActiveBubbleParagraph(null)}
        title={`本段同读批注（${activeParagraphBubbles.length}）`}
        scrimLight
      >
        <div className="flex flex-col gap-3">
          {activeBubbleParagraph !== null && chapter?.paragraphs[activeBubbleParagraph] ? (
            <blockquote className="ps-marginalia m-0 rounded-[10px] border-l-[2.5px] border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] p-3 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
              {chapter.paragraphs[activeBubbleParagraph]!.text.slice(0, 140)}
            </blockquote>
          ) : null}

          {activeParagraphBubbles.map((bubble) => (
            <div
              key={bubble.id}
              className="rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3.5"
            >
              <div className="flex items-center justify-between">
                <span className="ps-ui-label text-[13px] text-[var(--ink-primary)]">
                  {bubble.authorName}
                </span>
                <button
                  type="button"
                  onClick={() => void onToggleBubbleLike(bubble.id)}
                  className={`ps-ui-label inline-flex items-center gap-1 border-0 bg-transparent p-1 text-[12px] cursor-pointer ${
                    bubble.viewerLiked
                      ? "text-[var(--accent-vermilion-ink)]"
                      : "text-[var(--ink-muted)]"
                  }`}
                >
                  <Icon name="heart" size={14} filled={bubble.viewerLiked} />
                  {bubble.likeCount}
                </button>
              </div>
              <p className="ps-prose mt-1.5 mb-0 text-[14px] leading-relaxed text-[var(--ink-primary)]">
                {bubble.body}
              </p>

              {bubble.replies.length > 0 ? (
                <div className="mt-2.5 flex flex-col gap-1.5 border-l-2 border-[var(--border-hair)] pl-3">
                  {bubble.replies.map((rep) => (
                    <div key={rep.id} className="text-[12.5px]">
                      <span className="ps-ui-label text-[var(--ink-primary)]">
                        {rep.authorName}：
                      </span>
                      <span className="text-[var(--ink-secondary)]">{rep.body}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              <form
                className="mt-2.5 flex gap-1.5"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const text = (bubbleReplyDrafts[bubble.id] ?? "").trim();
                  if (!text) return;
                  await onReplyCoReadingBubble(bubble.id, text);
                  setBubbleReplyDrafts((prev) => ({ ...prev, [bubble.id]: "" }));
                }}
              >
                <input
                  type="text"
                  value={bubbleReplyDrafts[bubble.id] ?? ""}
                  onChange={(e) =>
                    setBubbleReplyDrafts((prev) => ({ ...prev, [bubble.id]: e.target.value }))
                  }
                  placeholder="回复这条批注…"
                  className="min-w-0 flex-1 rounded-[8px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink-primary)]"
                />
                <button
                  type="submit"
                  className="ps-ui-label shrink-0 rounded-[8px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-2.5 py-1.5 text-[12px] text-[var(--ink-primary)] cursor-pointer"
                >
                  回复
                </button>
              </form>
            </div>
          ))}

          {/* Quick new annotation on this paragraph */}
          {activeBubbleParagraph !== null ? (
            <form
              className="flex gap-2 border-t border-[var(--border-hair)] pt-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newParagraphComment.trim()) return;
                await onCreateCoReadingBubble({
                  chapterIndex,
                  paragraphIndex: activeBubbleParagraph,
                  quoteText: chapter?.paragraphs[activeBubbleParagraph]?.text.slice(0, 80) ?? "",
                  body: newParagraphComment.trim(),
                  visibility: "public",
                });
                setNewParagraphComment("");
                onNotify("同读批注已发表", "success");
              }}
            >
              <input
                type="text"
                value={newParagraphComment}
                onChange={(e) => setNewParagraphComment(e.target.value)}
                placeholder="对这一段发表同读批注…"
                className="min-w-0 flex-1 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px] text-[var(--ink-primary)]"
              />
              <button
                type="submit"
                className="ps-ui-label shrink-0 rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-3.5 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
              >
                发送
              </button>
            </form>
          ) : null}
        </div>
      </WarmDrawer>

      {/* Real Dictionary Sheet (System Lookup + FTS5 Real In-Book Occurrences — ZERO fake dictionary!) */}
      <WarmDrawer
        open={Boolean(dictState)}
        onClose={() => setDictState(null)}
        title={dictState ? `查词 · ${dictState.term}` : "查词"}
        scrimLight
      >
        {dictState ? (
          <div className="flex flex-col gap-3">
            <button
              type="button"
              onClick={async () => {
                const ok = await onOpenSystemLookup(dictState.term);
                if (!ok) {
                  onNotify("当前桌面/预览环境已优先展示本书 FTS5 出场记录");
                }
              }}
              className="ps-ui-label flex items-center justify-between rounded-[12px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3.5 py-3 text-[13.5px] text-[var(--ink-primary)] cursor-pointer hover:border-[var(--accent-vermilion)]"
            >
              <span className="flex items-center gap-2">
                <Icon name="book-open" size={16} />
                调用系统词典释义
              </span>
              <Icon name="chevron-right" size={16} className="text-[var(--ink-muted)]" />
            </button>

            <div className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
              本书共出现 {dictState.hits.length} 处（点击临时跳看）
            </div>

            {dictState.hits.length === 0 ? (
              <p className="ps-ui-label py-6 text-center text-[13px] text-[var(--ink-muted)]">
                本书其他位置未检索到该词条
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {dictState.hits.map((hit, i) => (
                  <button
                    key={`${hit.chapterIndex}-${hit.paragraphIndex}-${i}`}
                    type="button"
                    onClick={() => {
                      jumpToChapter(hit.chapterIndex, true, false);
                      setDictState(null);
                      setHudVisible(true);
                    }}
                    className="flex flex-col gap-1 rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-2">
                      <span className="ps-ui-label text-[11.5px] text-[var(--accent-vermilion-ink)]">
                        {hit.chapterTitle}
                      </span>
                      {i === 0 ? <Stamp tone="celadon">首次出场</Stamp> : null}
                    </div>
                    <p className="ps-prose m-0 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                      {hit.snippet}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </WarmDrawer>

      {/* Book Memo Dialog */}
      <WarmDialog
        open={memoDialogOpen}
        onClose={() => setMemoDialogOpen(false)}
        title="全书备忘"
        subtitle={`《${book.title}》`}
      >
        <div className="flex flex-col gap-3">
          <textarea
            rows={6}
            value={memoDraft}
            onChange={(e) => setMemoDraft(e.target.value)}
            placeholder="记录本书人物关系、线索或阅读随想…"
            className="ps-prose w-full rounded-[12px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] p-3 text-[14px] leading-relaxed text-[var(--ink-primary)]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setMemoDialogOpen(false)}
              className="ps-ui-label rounded-[10px] border border-[var(--ps-border-card)] bg-transparent px-4 py-2 text-[13px] text-[var(--ink-secondary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={async () => {
                await onUpdateBookMemo(memoDraft.trim());
                setMemoDialogOpen(false);
                onNotify("全书备忘已保存", "success");
              }}
              className="ps-ui-label rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
            >
              保存备忘
            </button>
          </div>
        </div>
      </WarmDialog>

      {/* Excerpt Card Generator & Image Lightbox */}
      <ExcerptCardModal
        open={Boolean(excerptTarget)}
        onClose={() => setExcerptTarget(null)}
        quote={excerptTarget?.quote ?? ""}
        {...(excerptTarget?.note ? { note: excerptTarget.note } : {})}
        bookTitle={book.title}
        author={book.author}
        {...(chapter?.title ? { chapterTitle: chapter.title } : {})}
      />
      <ImageLightbox
        src={lightboxImage?.src ?? null}
        {...(lightboxImage?.alt ? { alt: lightboxImage.alt } : {})}
        onClose={() => setLightboxImage(null)}
      />
    </div>
  );
}
