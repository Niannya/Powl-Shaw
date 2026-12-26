import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Stamp } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import { getReadingSurfaceCssVars, resolveReadingPaperPalette } from "@/lib/v3-tokens";
import type { CustomReadingFont } from "@/ports/types";
import type {
  BookTypographyOverride,
  CoReadingBubbleInput,
  CoReadingBubbleItem,
  ReaderBookmark,
  ReaderChapter,
  ReaderHighlightMark,
  ReaderTypographyPrefs,
  SearchHit,
  ShelfBook,
  TxtEncoding,
} from "@/ports/types";
import { hasReadableContent, ReaderCanvas, withDisplayParagraphs } from "./ReaderCanvas";
import { ReaderComicView, useComicLayout, type ComicDirection } from "./ReaderComicView";
import {
  bookmarkAtPosition,
  excerptPrefix,
  ReaderHud,
  ReadingRestBanner,
  type ReaderDrawerKind,
} from "./ReaderHud";
import { useReadingRestClock, type ReadingRestMinutes } from "./readingClock";
import { retainReadingAnchor, resolveNoteJumpTarget } from "./readerAnchor";
import { useCanPinReaderPane } from "./PinnedReaderPane";
import {
  ReaderTypographyDrawer,
  ReaderFontFaces,
  readingFonts,
  type TypographyPage,
} from "./ReaderTypographyDrawer";
import {
  BubbleDraftContext,
  createNoteEdits,
  ReaderSideDrawers,
  type BubbleDraft,
  type PinnablePanel,
  type SidePanel,
} from "./ReaderSideDrawers";
import {
  ReaderNoteEditor,
  ReaderSelection,
  readerExcerptProps,
  useReaderSelectionMenu,
  type PendingSelectionState,
  type ReaderExcerptTarget,
  type NoteTarget,
} from "./ReaderSelection";
import {
  useReaderInputs,
  useReadingProgress,
  type ReaderPosition,
  type ReaderViewport,
} from "./ReaderNavigation";
import "./reader.css";

const ExcerptCardModal = lazy(() =>
  import("./ExcerptAndLightbox").then((module) => ({ default: module.ExcerptCardModal })),
);
const FinisBookplateModal = lazy(() =>
  import("./ExcerptAndLightbox").then((module) => ({ default: module.FinisBookplateModal })),
);
const ImageLightbox = lazy(() =>
  import("./ExcerptAndLightbox").then((module) => ({ default: module.ImageLightbox })),
);

type ReaderLocation = {
  readonly chapterIndex: number;
  readonly chapterKey?: string;
  readonly paragraphIndex?: number;
  readonly startUtf16?: number;
  readonly status?: string;
};

export interface UnifiedReaderViewProps {
  readonly book: ShelfBook;
  readonly chapters: readonly ReaderChapter[];
  readonly marks: readonly ReaderHighlightMark[];
  readonly bookmarks: readonly ReaderBookmark[];
  readonly coReadingBubbles: readonly CoReadingBubbleItem[];
  readonly initialChapterIndex?: number;
  readonly initialLocation?: ReaderLocation | null;
  readonly jumpRequest?: (ReaderLocation & { readonly nonce: number }) | null;
  readonly bookTypographyOverride?: BookTypographyOverride | null;
  readonly onUpdateBookTypography?: (patch: BookTypographyOverride | null) => Promise<void> | void;
  readonly bookTypographyError?: string | null;
  readonly onActiveBookId?: (bookId: string) => void;
  readonly onDrawerBlockingChange?: (blocked: boolean) => void;
  readonly onSelectionMenuSuppressed?: (suppressed: boolean) => void;
  readonly initialParagraphIndex?: number;
  readonly onChapterChange?: (chapterIndex: number) => void;
  readonly onSavePng?: (
    filename: string,
    base64Png: string,
  ) => Promise<boolean | { saved: boolean; path?: string }>;
  readonly onSharePng?: (
    filename: string,
    base64Png: string,
  ) => Promise<{ readonly shared: boolean }>;
  readonly onCopyPng?: (
    filename: string,
    base64Png: string,
  ) => Promise<{ readonly copied: boolean }>;
  readonly customFonts?: readonly CustomReadingFont[];
  readonly onImportCustomFont?: () => Promise<void>;
  readonly onRemoveCustomFont?: (id: string) => Promise<void>;
  readonly onReloadWithEncoding?: (encoding: TxtEncoding) => Promise<void>;
  readonly onWithdrawBubble?: (bubbleId: string) => Promise<void>;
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
  readonly onDeleteMark: (markId: string, partition?: "personal" | "account") => Promise<void>;
  readonly onToggleBookmark: (
    input: Omit<ReaderBookmark, "id" | "bookId" | "createdAt">,
  ) => Promise<boolean>;
  readonly onSearchBook: (query: string) => Promise<readonly SearchHit[]>;
  readonly onOpenSystemLookup: (term: string) => Promise<boolean>;
  readonly onUpdateBookMemo: (memo: string) => Promise<void>;
  readonly onCreateCoReadingBubble: (input: Omit<CoReadingBubbleInput, "bookId">) => Promise<void>;
  readonly onReplyCoReadingBubble: (bubbleId: string, body: string) => Promise<void>;
  readonly onToggleBubbleLike: (bubbleId: string) => Promise<void>;
  readonly onShareExcerptToCircle: (quote: string, chapterTitle: string) => void;
  readonly onSendExcerptToSalon?: (quote: string) => void;
  readonly onChromeSync: (surfaceHex: string, isDarkIcons: boolean, hideStatusBar: boolean) => void;
  readonly onNotify: (message: string, tone?: "neutral" | "success" | "error") => void;
  readonly onClose: () => void;
}

class ReaderErrorBoundary extends Component<
  { children: ReactNode; onClose: () => void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="ps-reader-root fixed inset-0 z-40 grid place-items-center overflow-auto bg-[var(--bg-page)] p-6 text-center text-[var(--ink-primary)]">
        <div className="reader-float p-6">
          <div role="alert">
            <h1 className="ps-display-title mb-4 text-xl">本书页面渲染异常</h1>
          </div>
          <div className="flex flex-wrap justify-center gap-3">
            <button
              type="button"
              className="reader-action"
              onClick={() => this.setState({ failed: false })}
            >
              重试
            </button>
            <button type="button" className="reader-action" onClick={this.props.onClose}>
              返回书架
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export function UnifiedReaderView(props: UnifiedReaderViewProps) {
  const { book, onClose } = props;
  if (book.coReadingTakenDown)
    return (
      <div className="fixed inset-0 z-50 grid place-items-center bg-[var(--bg-page)] p-6 text-center text-[var(--ink-primary)]">
        <div className="ps-card max-w-[420px] p-7">
          <Stamp tone="vermilion">版权下架通知</Stamp>
          <h1 className="ps-display-title my-4 text-xl">《{book.title}》已停止阅读服务</h1>
          <p>因版权方要求，本书已下架。你写下的文字笔记仍可在「我的 → 全部笔记」中查看。</p>
          <button type="button" className="reader-action mt-4" onClick={onClose}>
            返回书架
          </button>
        </div>
      </div>
    );
  if (!props.chapters.length)
    return (
      <div className="fixed inset-0 z-40 grid place-content-center bg-[var(--bg-sheet)] text-center">
        <p>暂无可阅读的章节</p>
        <button className="reader-action" type="button" onClick={onClose}>
          返回书架
        </button>
      </div>
    );
  return (
    <ReaderErrorBoundary key={book.id} onClose={onClose}>
      <ReaderSession reader={props} />
    </ReaderErrorBoundary>
  );
}

type Overlay =
  | SidePanel
  | "typography"
  | "finis"
  | { src: string; alt: string }
  | { excerpt: ReaderExcerptTarget };
const emptyPages: readonly ReaderChapter[] = [];

function resolveLocation(location: ReaderLocation, chapters: readonly ReaderChapter[]) {
  const { status, chapterIndex, chapterKey = "", paragraphIndex = -1, startUtf16 = 0 } = location;
  return resolveNoteJumpTarget(
    {
      chapterIndex,
      chapterKey,
      paragraphIndex,
      startUtf16,
      anchorState: status === "detached" || status === "needs_relocation" ? status : "attached",
    },
    chapters,
  );
}

// A paged track translates rather than scrolling. Its off-screen columns
// share the same y coordinates as the visible text, so clip on both axes.
function trackPagedFocus(frame: HTMLElement) {
  const track = frame.querySelector<HTMLElement>(".reader-track");
  const measure = frame.querySelector<HTMLElement>(".reader-measure");
  if (!track || !measure) return;
  let current: Element | null = null;
  let pending = 0;
  const highlight = (section: Element | null) => {
    if (current === section) return;
    current?.removeAttribute("data-page-focus");
    current = section;
    current?.setAttribute("data-page-focus", "true");
  };
  const locate = () => {
    pending = 0;
    if (track.querySelector(".inline-note-popover")) return;
    if (
      window.getSelection()?.isCollapsed === false ||
      track.getAnimations?.().some((a) => a.playState === "running")
    )
      return;
    const box = measure.getBoundingClientRect();
    const target = box.top + box.height / 3;
    let best: Element | null = null;
    let distance = Infinity;
    for (const section of track.querySelectorAll(".reader-paragraph")) {
      for (const rect of section.getClientRects()) {
        if (
          rect.right <= box.left ||
          rect.left >= box.right ||
          rect.bottom <= box.top ||
          rect.top >= box.bottom
        )
          continue;
        const delta = Math.max(0, rect.top - target, target - rect.bottom);
        if (delta < distance) {
          best = section;
          distance = delta;
        }
      }
      if (!distance) break;
    }
    highlight(best);
  };
  const queue = () => {
    if (!pending) pending = requestAnimationFrame(locate);
  };
  const choose = (event: PointerEvent) => {
    if (!(event.target instanceof Element) || window.getSelection()?.isCollapsed === false) return;
    const paragraph = event.target.closest(".reader-paragraph");
    if (paragraph && !event.target.closest("[data-reader-interactive], button"))
      highlight(paragraph);
  };
  const resize = new ResizeObserver(queue);
  resize.observe(measure);
  const changes = new MutationObserver(queue);
  changes.observe(track, { attributes: true, attributeFilter: ["style"] });
  track.addEventListener("pointerdown", choose);
  track.addEventListener("transitionend", queue);
  track.addEventListener("transitioncancel", queue);
  queue();
  return () => {
    cancelAnimationFrame(pending);
    changes.disconnect();
    resize.disconnect();
    track.removeEventListener("pointerdown", choose);
    track.removeEventListener("transitionend", queue);
    track.removeEventListener("transitioncancel", queue);
    highlight(null);
  };
}

// Keep drafts above the transient drawer tree without rerendering the book on each keystroke.
function BubbleDraftSession({ children }: { children: ReactNode }) {
  const state = useState<ReadonlyMap<string, BubbleDraft>>(() => new Map());
  return <BubbleDraftContext value={state}>{children}</BubbleDraftContext>;
}

function ReaderSession({ reader }: { reader: UnifiedReaderViewProps }) {
  // The shell supplies the effective preferences, including pending book edits.
  const { book, prefs, isDark, onChromeSync } = reader;
  const comic = book.format === "CBZ" || book.format === "ZIP";
  const chapters = useMemo(
    () => (comic ? reader.chapters : reader.chapters.map(withDisplayParagraphs)),
    [comic, reader.chapters],
  );
  const fonts = useMemo(() => readingFonts(reader.customFonts), [reader.customFonts]);
  const activeFont = fonts.find((font) => font.key === prefs.fontKey) ?? fonts[0]!;
  // The opening target belongs to this session. Progress refreshes must not undo a manual jump.
  const [opening] = useState(() => {
    const location = reader.initialLocation ?? {
      chapterIndex: reader.initialChapterIndex ?? book.currentChapterIndex,
      paragraphIndex: reader.initialParagraphIndex ?? -1,
    };
    const target = resolveLocation(location, chapters);
    if (
      book.currentChapterIndex === 0 &&
      target.position?.chapterIndex === 0 &&
      (location.paragraphIndex ?? -1) < 0
    ) {
      const first = chapters.find((ch) => (comic && ch.imageUrl) || hasReadableContent(ch));
      if (first && first.index !== 0)
        return resolveLocation({ chapterIndex: first.index }, chapters);
    }
    return target;
  });
  const [position, setPosition] = useState<ReaderPosition>(
    () =>
      opening.position ?? {
        chapterIndex: book.currentChapterIndex,
      },
  );
  const ordinal = Math.max(
    0,
    chapters.findIndex((ch) => ch.index === position.chapterIndex),
  );
  const chapter = chapters[ordinal]!;
  const [history, setHistory] = useState<readonly ReaderPosition[]>([]);
  const previous = history.at(-1);
  const viewport = useRef<ReaderViewport>(null);
  const surface = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const frame = () => stage.current?.querySelector<HTMLElement>(".reader-frame");
  const beforeReflow = useCallback(() => {
    const el = frame();
    if (el) retainReadingAnchor(el);
  }, []);
  const announceOpening = useEffectEvent(() => {
    reader.onActiveBookId?.(book.id);
    if (opening.kind === "chapter" && opening.notice) reader.onNotify(opening.notice);
    if (opening.kind === "detached") reader.onNotify("找不到原文位置");
    if (chapter.index !== (reader.initialChapterIndex ?? book.currentChapterIndex))
      reader.onChapterChange?.(chapter.index);
  });
  const announced = useRef(false);
  useEffect(() => {
    if (announced.current) return;
    announced.current = true;
    announceOpening();
  }, []);
  // The native status bar follows preferences. Browser fullscreen also needs a user gesture.
  const controls = {
    ...reader,
    chapters,
    ...(reader.onUpdateBookTypography && {
      async onUpdateBookTypography(patch: BookTypographyOverride | null) {
        if (!patch || Object.keys(patch).length) beforeReflow();
        try {
          await reader.onUpdateBookTypography?.(patch);
        } catch {
          if (surface.current) reader.onNotify("未能保存本书排版", "error");
        }
      },
    }),
    onUpdatePrefs(patch: Partial<ReaderTypographyPrefs>) {
      if (
        "fontKey" in patch ||
        "usePublisherStyles" in patch ||
        "fontSizePx" in patch ||
        "lineHeight" in patch ||
        "marginPreset" in patch ||
        "twoColumnDesktop" in patch ||
        "pageTurnMode" in patch ||
        "writingDirection" in patch
      )
        beforeReflow();
      const root = surface.current;
      if (root && document.fullscreenEnabled && patch.immersiveHideStatusBar !== undefined) {
        if (patch.immersiveHideStatusBar && !document.fullscreenElement) {
          void root.requestFullscreen().catch(() => reader.onNotify("无法进入全屏"));
        } else if (!patch.immersiveHideStatusBar && document.fullscreenElement === root) {
          void document.exitFullscreen().catch(() => reader.onNotify("无法退出全屏"));
        }
      }
      reader.onUpdatePrefs(patch);
    },
  };
  useEffect(() => {
    const root = surface.current;
    const exit = () => {
      if (!document.fullscreenElement && prefs.immersiveHideStatusBar)
        reader.onUpdatePrefs({ immersiveHideStatusBar: false });
    };
    root?.addEventListener("fullscreenchange", exit);
    return () => root?.removeEventListener("fullscreenchange", exit);
  }, [reader.onUpdatePrefs, prefs.immersiveHideStatusBar]);
  const [direction, setDirection] = useState<ComicDirection>("rtl");
  const layout = useComicLayout(comic ? chapters : emptyPages, ordinal, direction);
  const [hud, setHud] = useState(false);
  const [overallPercent, setOverallPercent] = useState(0);
  const [menu, setMenu] = useState(false);
  const [panel, setPanel] = useState<Exclude<Overlay, PinnablePanel> | null>(null);
  const [side, setSide] = useState<PinnablePanel | null>(null);
  const [noteEdits] = useState(createNoteEdits);
  const [pinRequested, setPinRequested] = useState(false);
  const canPin = useCanPinReaderPane(surface) && !comic;
  const pinned = !!side && pinRequested && canPin;
  const [readingFocusEnabled, setReadingFocusEnabled] = useState(false);
  const [restMinutes, setRestMinutes] = useState<ReadingRestMinutes>(0);
  const [footnoteOpen, setFootnoteOpen] = useState(false);
  const [typePage, setTypePage] = useState<TypographyPage>("main");
  const [selection, setSelection] = useState<PendingSelectionState | null>(null);
  const nextEditorId = useRef(0);
  const [note, setNote] = useState<{ editorInstanceId: number; target: NoteTarget } | null>(null);
  const temporary = !!(panel || note || selection || menu || footnoteOpen);
  const blocked = temporary || (!!side && !pinned);
  // The selection dock replaces Android ActionMode and must keep it suppressed.
  useReaderSelectionMenu(
    surface,
    reader.onSelectionMenuSuppressed,
    !!(panel || note || side || menu || footnoteOpen),
  );
  useLayoutEffect(() => {
    const el = frame();
    if (!readingFocusEnabled || el?.dataset.mode !== "paged") return;
    return trackPagedFocus(el);
  }, [readingFocusEnabled, chapter.key, prefs.pageTurnMode, prefs.writingDirection]);
  const rest = useReadingRestClock({ minutes: restMinutes, active: true, paused: blocked });
  const onScrollPause = useEffectEvent(() => {
    if (rest.due) rest.onScrollPause();
  });
  useEffect(() => {
    const root = stage.current;
    if (!root || !restMinutes || blocked || rest.visible) return;
    let scrolling = false;
    const begin = () => {
      scrolling = true;
    };
    let timer: number | undefined;
    const settle = (event: Event) => {
      if (!scrolling) return;
      if (!(
        event.target instanceof Element &&
        event.target.matches(".reader-frame, .reader-strip, .reader-spread[data-fit-width]")
      ))
        return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        scrolling = false;
        onScrollPause();
      }, 160);
    };
    root.addEventListener("wheel", begin, { passive: true });
    root.addEventListener("touchmove", begin, { passive: true });
    root.addEventListener("pointerdown", begin);
    root.addEventListener("scroll", settle, true);
    return () => {
      window.clearTimeout(timer);
      root.removeEventListener("wheel", begin);
      root.removeEventListener("touchmove", begin);
      root.removeEventListener("pointerdown", begin);
      root.removeEventListener("scroll", settle, true);
    };
  }, [restMinutes, blocked, rest.visible, chapter.key, pinned]);

  const reportBlocking = useEffectEvent(() => {
    reader.onDrawerBlockingChange?.(blocked);
  });
  const clearBlocking = useEffectEvent(() => {
    reader.onDrawerBlockingChange?.(false);
  });
  useLayoutEffect(() => {
    reportBlocking();
  }, [blocked]);
  useLayoutEffect(() => () => clearBlocking(), []);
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
  useEffect(() => {
    onChromeSync(palette.sheet, !isDark, prefs.immersiveHideStatusBar);
  }, [palette.sheet, isDark, prefs.immersiveHideStatusBar, onChromeSync]);

  const commit = useReadingProgress(reader, ordinal);
  const hideHud = useCallback(() => {
    setHud(false);
    setMenu(false);
  }, []);
  const openFootnote = useCallback(() => {
    hideHud();
    setFootnoteOpen(true);
  }, [hideHud]);
  const closeFootnote = () => {
    stage.current
      ?.querySelector<HTMLButtonElement>('.inline-note-trigger[aria-expanded="true"]')
      ?.click();
    setFootnoteOpen(false);
  };
  useLayoutEffect(() => {
    if (!footnoteOpen) return;
    // InlineNote owns its trigger, Escape handler and focus return. Lift its
    // existing dialog out of the paginated track's transformed clipping box.
    const trigger = stage.current?.querySelector('.inline-note-trigger[aria-expanded="true"]');
    const popover = trigger?.parentElement?.querySelector<HTMLElement>(".inline-note-popover");
    if (!trigger || !popover) {
      setFootnoteOpen(false);
      return;
    }
    if (typeof popover.showPopover === "function") {
      popover.popover = "manual";
      popover.showPopover();
    } else {
      // On older webviews a transformed track is the containing block for
      // fixed descendants. Keep the note within the visible sheet instead.
      const sheet = popover.closest('.reader-frame[data-mode="paged"] .reader-measure');
      if (sheet) {
        const box = sheet.getBoundingClientRect();
        popover.style.maxWidth = `${Math.max(0, box.width - 16)}px`;
        popover.style.maxHeight = `${Math.max(0, box.height - 16)}px`;
        const rect = popover.getBoundingClientRect();
        const dx = box.left + (box.width - rect.width) / 2 - rect.left;
        const dy = box.bottom - rect.bottom - 8;
        popover.style.transform = `translate(${dx}px, ${dy}px)`;
      }
    }
    const observer = new MutationObserver(() => {
      if (trigger.getAttribute("aria-expanded") !== "true") setFootnoteOpen(false);
    });
    observer.observe(trigger, { attributes: true, attributeFilter: ["aria-expanded"] });
    return () => observer.disconnect();
  }, [footnoteOpen, chapter.key]);
  const closeSide = () => {
    if (!noteEdits.confirmClose()) return;
    if (pinned) {
      beforeReflow();
      stage.current?.focus({ preventScroll: true });
    }
    setSide(null);
  };
  const open = useCallback(
    (value: Overlay) => {
      const opensSide =
        value === "toc" ||
        value === "notes" ||
        (typeof value === "object" && "paragraphs" in value);
      if (value !== "notes" && (opensSide || !pinned) && !noteEdits.confirmClose()) return;
      hideHud();
      setSelection(null);
      setTypePage("main");
      if (opensSide) {
        if (!pinned && canPin && pinRequested) beforeReflow();
        setPanel(null);
        setSide(value);
        return;
      }
      if (!pinned) setSide(null);
      setPanel(value);
    },
    [hideHud, pinned, canPin, pinRequested, beforeReflow, noteEdits],
  );
  const openImage = useCallback((src: string, alt: string) => open({ src, alt }), [open]);
  function openExcerpt(target: PendingSelectionState | ReaderHighlightMark) {
    const mark = "activeMark" in target ? target.activeMark : target;
    const origin =
      "activeMark" in target
        ? chapter
        : chapters.find((item) =>
            target.chapterKey ? item.key === target.chapterKey : item.index === target.chapterIndex,
          );
    if (!origin || (mark && (mark.bookId !== book.id || mark.anchorState !== "attached"))) {
      reader.onNotify("找不到原文位置，无法制作书摘图");
      return;
    }
    const { paragraphIndex, startUtf16, endUtf16, exact } = target;
    const revealed =
      origin === chapter &&
      !!stage.current?.querySelector(
        `.ps-heimu[data-revealed="true"] [data-para-index="${paragraphIndex}"]`,
      );
    open({
      excerpt: {
        chapterKey: origin.key,
        paragraphIndex,
        startUtf16,
        endUtf16,
        exact,
        revealed,
        mark: mark && { id: mark.id, ...(mark.partition && { partition: mark.partition }) },
      },
    });
  }
  const select = useCallback(
    (value: PendingSelectionState) => {
      hideHud();
      setSelection(value);
    },
    [hideHud],
  );
  // An asynchronous action can finish after the reader opens another panel.
  const closePanel = () => setPanel((current) => (current === panel ? null : current));
  const closeTypography = () => (typePage === "main" ? closePanel() : setTypePage("main"));
  const dismissSelection = () => {
    if (!selection) return false;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    return true;
  };
  function navigate(target: ReaderPosition, mode: "jump" | "turn" | "back" | "strip") {
    const next = chapters.findIndex((ch) => ch.index === target.chapterIndex);
    if (next < 0) {
      reader.onNotify("找不到对应章节", "error");
      return;
    }
    if (mode !== "strip" && !pinned && !noteEdits.confirmClose()) return;
    if (mode === "jump") {
      const point = {
        chapterIndex: chapter.index,
        chapterKey: chapter.key,
        ...viewport.current?.snapshot(),
      };
      setHistory((stack) => [...stack.slice(-2), point]);
    }
    if (mode === "back") setHistory((stack) => stack.slice(0, -1));
    if (mode !== "strip") {
      hideHud();
      closePanel();
      if (!pinned) setSide(null);
      if (footnoteOpen) closeFootnote();
      dismissSelection();
    }
    setPosition(target);
    if (next !== ordinal) {
      reader.onChapterChange?.(target.chapterIndex);
      commit(next, mode === "turn" && next > ordinal ? chapter : undefined);
    }
  }
  const jump = (location: ReaderLocation) => {
    const target = resolveLocation(location, chapters);
    if (target.kind === "detached") {
      reader.onNotify("找不到原文位置");
      return;
    }
    if (target.kind === "chapter" && target.notice) reader.onNotify(target.notice);
    navigate(target.position, "jump");
  };
  const lastJump = useRef<number | null>(null);
  const acceptJump = useEffectEvent(jump);
  useLayoutEffect(() => {
    const request = reader.jumpRequest;
    if (!request || lastJump.current === request.nonce || note || panel === "memo") return;
    lastJump.current = request.nonce;
    acceptJump(request);
  }, [reader.jumpRequest, note, panel]);
  const before = comic ? layout.prev : ordinal - 1;
  const after = comic ? layout.next : ordinal + 1;
  function step(delta: -1 | 1, manual: boolean) {
    const index = delta > 0 ? after : before;
    const target = index === undefined ? undefined : chapters[index];
    if (target) {
      rest.onPageTurn();
      navigate(
        {
          chapterIndex: target.index,
          ...(!comic && delta === -1 ? { landing: "chapter-end" } : {}),
        },
        manual ? "jump" : "turn",
      );
    }
  }
  function turn(delta: -1 | 1) {
    hideHud();
    dismissSelection();
    if (viewport.current?.turn(delta)) rest.onPageTurn();
    else step(delta, false);
  }
  const wheelTurn = useEffectEvent(turn);
  const wheelEnabled =
    !comic &&
    !blocked &&
    prefs.pageTurnMode !== "scroll" &&
    prefs.writingDirection !== "vertical-rl";
  useEffect(() => {
    const root = stage.current;
    if (!root || !wheelEnabled) return;
    let last = -Infinity;
    let distance = 0;
    // useReaderInputs' capture handler leaves nested scrollers and controls
    // alone. Keep momentum on the stage across chapter remounts.
    const onWheel = (event: WheelEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (window.visualViewport?.scale ?? 1) > 1 ||
        window.getSelection()?.isCollapsed === false ||
        document.querySelector('dialog[open], [aria-modal="true"], .inline-note-popover') ||
        !(event.target instanceof Element) ||
        !event.target.closest('.reader-frame[data-mode="paged"]')
      )
        return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      if (event.timeStamp - last >= 180 || distance * delta < 0) distance = 0;
      last = event.timeStamp;
      if (Math.abs(distance) >= 48) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? root.clientHeight : 1;
      distance += delta * unit;
      if (Math.abs(distance) >= 48) wheelTurn(distance > 0 ? 1 : -1);
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, [wheelEnabled]);
  const leave = () => {
    if (!noteEdits.confirmClose()) return;
    commit(ordinal);
    reader.onClose();
  };
  const back = (native = false) => {
    if (note) return;
    if (footnoteOpen) closeFootnote();
    else if (panel === "typography") closeTypography();
    else if (panel) closePanel();
    else if (dismissSelection()) return;
    else if (menu) setMenu(false);
    else if (hud) hideHud();
    else if (side && (!pinned || native)) closeSide();
    else leave();
  };
  useBackHandler(!note && panel !== "memo", () => back(true));
  async function bookmark() {
    try {
      const { paragraphIndex, startUtf16 = 0 } = viewport.current?.snapshot() ?? {};
      const current = bookmarkAtPosition(reader, chapter.index, paragraphIndex);
      const paragraph = chapter.paragraphs.find((p) => p.index === paragraphIndex && !p.hasHeimu);
      const excerpt =
        paragraph?.text.slice(startUtf16) ||
        chapter.paragraphs.find((p) => !p.hasHeimu && p.text.trim())?.text ||
        chapter.title;
      const added = await reader.onToggleBookmark({
        chapterIndex: chapter.index,
        chapterKey: chapter.key,
        chapterTitle: chapter.title,
        ...(paragraphIndex !== undefined && paragraphIndex >= 0
          ? { paragraphIndex, offsetUtf16: startUtf16 }
          : {}),
        ...(current && { bookmarkId: current.bookmarkId ?? current.id }),
        excerpt: excerptPrefix(excerpt, 60),
      });
      reader.onNotify(added ? "已添加书签" : "已移除书签");
    } catch {
      reader.onNotify("书签更新失败", "error");
    }
  }
  const image = panel && typeof panel === "object" && "src" in panel ? panel : null;
  const inputs = useReaderInputs({
    rtl: comic ? direction === "rtl" : prefs.writingDirection === "vertical-rl",
    blocked,
    swipe: comic
      ? direction !== "strip"
      : prefs.pageTurnMode !== "scroll" && prefs.writingDirection !== "vertical-rl",
    volume: prefs.volumeKeyTurn,
    oneHand: prefs.oneHandNextOnly,
    turn,
    // The drawer and dialog primitives handle Escape themselves.
    back: () => {
      const dialog = document.querySelector('dialog[open], [aria-modal="true"]');
      if (dialog && !surface.current?.contains(dialog)) return;
      if (image || (!panel && (!side || pinned || temporary))) back();
    },
    toggle: () => setHud((value) => !value),
    dismissSelection,
    bookmark,
    search: () => open("search"),
  });
  const png = {
    ...(reader.onSavePng && { onSavePng: reader.onSavePng }),
    ...(reader.onSharePng && { onSharePng: reader.onSharePng }),
    ...(reader.onCopyPng && { onCopyPng: reader.onCopyPng }),
  };
  const memo = () => open("memo");
  return (
    <div
      ref={surface}
      data-reading-surface="true"
      data-pane-pinned={pinned || undefined}
      className="ps-reader-root fixed inset-0 z-40 overflow-hidden bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
      style={getReadingSurfaceCssVars(palette) as CSSProperties}
    >
      {reader.customFonts?.length ? <ReaderFontFaces fonts={reader.customFonts} /> : null}
      <div
        {...inputs}
        className="reader-stage"
        data-jump-target={
          (position.paragraphIndex !== undefined && position.paragraphIndex >= 0) || undefined
        }
        ref={stage}
        tabIndex={-1}
        onClickCapture={(event) => {
          if (
            !footnoteOpen ||
            (event.target as Element)
              .closest(".inline-note-host")
              ?.querySelector('[aria-expanded="true"]')
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          closeFootnote();
        }}
        onClick={(event) => {
          // ReaderInputs uses viewport fractions. With a pane, the edge zones
          // must instead end at the right edge of the reading stage.
          if (!pinned) return inputs.onClick(event);
          const box = event.currentTarget.getBoundingClientRect();
          inputs.onClick({
            ...event,
            clientX: ((event.clientX - box.left) / Math.max(1, box.width)) * window.innerWidth,
          });
        }}
      >
        {comic ? (
          <ReaderComicView
            pages={chapters}
            direction={direction}
            ordinal={ordinal}
            position={position}
            layout={layout}
            viewport={viewport}
            onVisible={(index) =>
              navigate({ chapterIndex: chapters[index]!.index, followStrip: true }, "strip")
            }
          />
        ) : (
          <ReaderCanvas
            key={chapter.key}
            reader={controls}
            readingFocusEnabled={readingFocusEnabled}
            onOpenFootnote={openFootnote}
            chapter={chapter}
            ordinal={ordinal}
            position={position}
            viewport={viewport}
            activeFont={activeFont}
            hudVisible={hud}
            onProgress={setOverallPercent}
            onSelect={select}
            onImage={openImage}
            onDiscuss={(paragraphs) => open({ paragraphs, chapterKey: chapter.key })}
            onNext={() => step(1, false)}
            onFinish={() => {
              commit(ordinal, chapter);
              open("finis");
            }}
          />
        )}
      </div>
      {rest.visible && !hud && (
        <ReadingRestBanner
          message={rest.message}
          snooze={rest.snooze}
          dismiss={() => {
            rest.dismiss();
            setRestMinutes(0);
          }}
        />
      )}
      <BubbleDraftSession key={String(reader.isLoggedIn)}>
        {side && (
          <ReaderSideDrawers
            reader={controls}
            chapter={chapter}
            panel={side}
            noteEdits={noteEdits}
            openExcerpt={openExcerpt}
            close={closeSide}
            jump={jump}
            openMemo={memo}
            paneMode={{
              pinned,
              canPin,
              blocked: temporary,
              togglePin: () => {
                beforeReflow();
                setPinRequested(!pinned);
              },
            }}
          />
        )}
      </BubbleDraftSession>
      {hud && (
        <ReaderHud
          reader={controls}
          viewport={viewport}
          ordinal={ordinal}
          comic={comic}
          comicGroup={layout.groupFor}
          overallPercent={
            comic
              ? ((Math.max(ordinal, ...layout.visible) + 1) * 100) / chapters.length
              : overallPercent
          }
          menuOpen={menu}
          setMenu={setMenu}
          restMinutes={restMinutes}
          setRestMinutes={setRestMinutes}
          openDrawer={(kind: ReaderDrawerKind) => open(kind)}
          openMemo={memo}
          openFinis={() => open("finis")}
          leave={leave}
          bookmark={bookmark}
          backTitle={previous && chapters.find((c) => c.index === previous.chapterIndex)?.title}
          goBack={() => {
            if (previous) navigate(previous, "back");
          }}
          jump={(chapterIndex) => jump({ chapterIndex })}
          step={(delta) => (layout.fitWidth ? turn(delta) : step(delta, true))}
          canStep={[
            (layout.fitWidth && layout.pan.up) || (before !== undefined && before >= 0),
            (layout.fitWidth && layout.pan.down) ||
              (after !== undefined && after < chapters.length),
          ]}
        />
      )}
      {selection && (
        <ReaderSelection
          reader={controls}
          selection={selection}
          setSelection={setSelection}
          chapter={chapter}
          edit={(target) => setNote({ editorInstanceId: ++nextEditorId.current, target })}
          lookup={(term) => open({ term })}
          excerpt={openExcerpt}
        />
      )}
      {note && (
        <ReaderNoteEditor
          key={note.editorInstanceId}
          reader={{
            ...reader,
            onCreateCoReadingBubble: (input) =>
              reader.onCreateCoReadingBubble({
                ...input,
                charOffsetStart: note.target.startUtf16,
                charOffsetEnd: note.target.endUtf16,
                quotePrefix: note.target.prefix,
                quoteSuffix: note.target.suffix,
              }),
          }}
          target={note.target}
          close={() =>
            setNote((current) =>
              current?.editorInstanceId === note.editorInstanceId ? null : current,
            )
          }
        />
      )}
      <Suspense
        fallback={
          <div role="status" className="reader-loading">
            正在打开…
          </div>
        }
      >
        {panel === "typography" ? (
          <ReaderTypographyDrawer
            reader={controls}
            page={typePage}
            setPage={setTypePage}
            fonts={fonts}
            activeFont={activeFont}
            readingFocusEnabled={readingFocusEnabled}
            onReadingFocusChange={setReadingFocusEnabled}
            direction={comic ? direction : null}
            comicDisplay={layout.display}
            setDirection={(value) => {
              setDirection(value);
              setPosition({ chapterIndex: chapter.index });
            }}
            close={closeTypography}
          />
        ) : panel === "finis" ? (
          <FinisBookplateModal
            open
            onClose={closePanel}
            bookTitle={book.title}
            author={book.author}
            {...(book.bookMemo ? { reflection: book.bookMemo } : {})}
            {...png}
          />
        ) : panel && typeof panel === "object" && "excerpt" in panel ? (
          <ExcerptCardModal
            open
            onClose={closePanel}
            {...readerExcerptProps(controls, panel.excerpt)}
            bookTitle={book.title}
            author={book.author}
            {...png}
          />
        ) : panel && typeof panel === "object" && "src" in panel ? (
          <ImageLightbox {...panel} onClose={closePanel} />
        ) : panel ? (
          <ReaderSideDrawers
            reader={reader}
            panel={panel}
            chapter={chapter}
            openExcerpt={openExcerpt}
            close={closePanel}
            jump={jump}
            openMemo={memo}
          />
        ) : null}
      </Suspense>
    </div>
  );
}
