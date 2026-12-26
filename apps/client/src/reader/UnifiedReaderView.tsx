import { useLocalChoice } from "@/lib/use-local-choice";
import {
  Component,
  lazy,
  Suspense,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ComponentProps,
  type ContextType,
  type Ref,
  type ReactNode,
} from "react";
import { Stamp } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import {
  getReadingSurfaceCssVars,
  READING_FONT_PRESETS,
  resolveReadingPaperPalette,
} from "@/lib/v3-tokens";
import { readingPoint } from "./reading-progress";
import type { ChapterRequest } from "./book-window";
import type { CustomReadingFont, ReadingProgress, BookmarkInput } from "@/ports/types";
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
import { visibleParagraphs } from "./useReaderLayout";
import { ReaderComicView, useComicLayout, type ComicDirection } from "./ReaderComicView";
import {
  bookmarkAtPosition,
  excerptPrefix,
  ReaderHud,
  ReaderReturnChip,
  ReadingRestBanner,
  type ReaderDrawerKind,
} from "./ReaderHud";
import { useReadingRestClock, type ReadingRestMinutes } from "./readingClock";
import {
  buildReaderNoteLocation,
  retainReadingAnchor,
  resolveLocation,
  validateReaderNoteLocation,
  type ReaderLocation,
} from "./readerAnchor";
import { readerSpansRevealed } from "./mark-ranges";
import { useCanPinReaderPane } from "./PinnedReaderPane";
import type { TypographyPage } from "./ReaderTypographyDrawer";
import type { BubbleDraft, PinnablePanel, SidePanel } from "./ReaderSideDrawers";
import {
  ReaderNoteEditor,
  ReaderSelection,
  paragraphIndexFor,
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

// Built-in fonts need no drawer code. Custom font faces and the drawer share
// one stable import promise so a suspended render can retry without refetching.
let typographyModule: Promise<typeof import("./ReaderTypographyDrawer")> | undefined;
const loadTypography = () => {
  const pending = (typographyModule ??= import("./ReaderTypographyDrawer"));
  void pending.catch(() => {
    if (typographyModule === pending) typographyModule = undefined;
  });
  return pending;
};
const ReaderTypographyDrawer = lazy(async () => ({
  default: (await loadTypography()).ReaderTypographyDrawer,
}));

type NoteEdits = ReturnType<typeof import("./ReaderSideDrawers").createNoteEdits>;
let sideDrawersModule: Promise<typeof import("./ReaderSideDrawers")> | undefined;
const loadSideDrawers = () => {
  const pending = (sideDrawersModule ??= import("./ReaderSideDrawers"));
  void pending.catch(() => {
    if (sideDrawersModule === pending) sideDrawersModule = undefined;
  });
  return pending;
};
const ReaderSideDrawers = lazy(async () => {
  const {
    ReaderSideDrawers: Drawers,
    BubbleDraftContext,
    createNoteEdits,
  } = await loadSideDrawers();
  type Props = ComponentProps<typeof Drawers> & {
    drafts?: ContextType<typeof BubbleDraftContext>;
    editsRef?: Ref<NoteEdits>;
  };
  function SideDrawers({ drafts, editsRef, ...props }: Props) {
    const [edits] = useState(createNoteEdits);
    useImperativeHandle(editsRef, () => edits, [edits]);
    return (
      <BubbleDraftContext value={drafts ?? null}>
        <Drawers {...props} noteEdits={edits} />
      </BubbleDraftContext>
    );
  }
  return { default: SideDrawers };
});
const loading = (
  <div role="status" className="reader-loading">
    正在打开…
  </div>
);

const ExcerptCardModal = lazy(() =>
  import("./ExcerptAndLightbox").then((module) => ({ default: module.ExcerptCardModal })),
);
const FinisBookplateModal = lazy(() =>
  import("./ExcerptAndLightbox").then((module) => ({ default: module.FinisBookplateModal })),
);
const ImageLightbox = lazy(() =>
  import("./ExcerptAndLightbox").then((module) => ({ default: module.ImageLightbox })),
);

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
  readonly onLoadChapter?: (request: ChapterRequest) => Promise<ReaderChapter | undefined>;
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
  readonly onImportCustomFontFile?: (file: File) => Promise<void>;
  readonly onRemoveCustomFont?: (id: string) => Promise<void>;
  readonly onReloadWithEncoding?: (encoding: TxtEncoding) => Promise<void>;
  readonly onWithdrawBubble?: (bubbleId: string) => Promise<void>;
  readonly isDark: boolean;
  readonly isLoggedIn: boolean;
  readonly prefs: ReaderTypographyPrefs;
  readonly onToggleDark: () => void;
  readonly onUpdatePrefs: (patch: Partial<ReaderTypographyPrefs>) => void;
  readonly onToggleHideAnnotations: (hide: boolean) => void;
  readonly onSaveProgress: (params: ReadingProgress) => void;
  readonly onUpsertMark: (
    mark: Omit<ReaderHighlightMark, "createdAt" | "updatedAt">,
  ) => Promise<ReaderHighlightMark>;
  readonly onDeleteMark: (markId: string, partition?: "personal" | "account") => Promise<void>;
  readonly onToggleBookmark: (input: BookmarkInput) => Promise<boolean>;
  readonly onSearchBook: (query: string) => Promise<readonly SearchHit[]>;
  readonly onOpenSystemLookup?: (term: string) => Promise<boolean>;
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
      <Suspense fallback={loading}>
        <ReaderSession reader={props} />
      </Suspense>
    </ReaderErrorBoundary>
  );
}

const COMIC_DIRECTIONS = ["rtl", "ltr", "strip"] as const;
const RESUME_CUE = ["on", "off"] as const;

type Overlay =
  | SidePanel
  | "typography"
  | "finis"
  | { src: string; alt: string }
  | { excerpt: ReaderExcerptTarget };
const emptyPages: readonly ReaderChapter[] = [];

// A paged track translates rather than scrolling. Its off-screen columns
// share the same y coordinates as the visible text, so clip on both axes.
function trackReadingFocus(frame: HTMLElement, frozen: () => boolean) {
  const track = frame.querySelector<HTMLElement>(".reader-track");
  const measure = frame.querySelector<HTMLElement>(".reader-measure");
  if (!track || !measure) return;
  const paged = frame.dataset.mode === "paged";
  const vertical = frame.dataset.mode === "vertical";
  const attribute = paged ? "data-page-focus" : "data-focused";
  let current: Element | null = null;
  let pending = 0;
  const highlight = (section: Element | null) => {
    if (current === section) return;
    current?.removeAttribute(attribute);
    current = section;
    current?.setAttribute(attribute, "true");
  };
  const locate = () => {
    pending = 0;
    if (frozen()) return;
    if (
      window.getSelection()?.isCollapsed === false ||
      track.getAnimations?.().some((a) => a.playState === "running")
    )
      return;
    const box = (paged ? measure : frame).getBoundingClientRect();
    const target = vertical ? box.right - box.width / 3 : box.top + box.height / 3;
    let best: Element | null = null;
    let distance = Infinity;
    for (const section of paragraphs.visible) {
      for (const rect of section.getClientRects()) {
        if (
          rect.right <= box.left ||
          rect.left >= box.right ||
          rect.bottom <= box.top ||
          rect.top >= box.bottom
        )
          continue;
        const delta = vertical
          ? Math.max(0, rect.left - target, target - rect.right)
          : Math.max(0, rect.top - target, target - rect.bottom);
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
  const paragraphs = visibleParagraphs(frame, queue);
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
  frame.addEventListener("scroll", queue, { passive: true });
  track.addEventListener("pointerdown", choose);
  track.addEventListener("transitionend", queue);
  track.addEventListener("transitioncancel", queue);
  queue();
  return () => {
    cancelAnimationFrame(pending);
    paragraphs.disconnect();
    changes.disconnect();
    resize.disconnect();
    frame.removeEventListener("scroll", queue);
    track.removeEventListener("pointerdown", choose);
    track.removeEventListener("transitionend", queue);
    track.removeEventListener("transitioncancel", queue);
    highlight(null);
  };
}

// Keep drafts above the transient drawer tree without rerendering the book on each keystroke.
function BubbleDraftSession({
  panel,
  ...props
}: Omit<ComponentProps<typeof ReaderSideDrawers>, "panel"> & { panel: PinnablePanel | null }) {
  const state = useState<ReadonlyMap<string, BubbleDraft>>(() => new Map());
  return panel ? (
    <Suspense fallback={loading}>
      <ReaderSideDrawers {...props} panel={panel} drafts={state} />
    </Suspense>
  ) : null;
}

function ReaderSession({ reader }: { reader: UnifiedReaderViewProps }) {
  // The shell supplies the effective preferences, including pending book edits.
  const { book, prefs, isDark, onChromeSync } = reader;
  const comic = book.format === "CBZ" || book.format === "ZIP";
  const sourceChapters = useMemo(
    () => (comic ? reader.chapters : reader.chapters.map(withDisplayParagraphs)),
    [comic, reader.chapters],
  );
  const [hydratedChapters, setHydratedChapters] = useState<ReadonlyMap<string, ReaderChapter>>(
    () => new Map(),
  );
  const chapters = useMemo(
    () =>
      sourceChapters.map((entry) =>
        entry.deferred ? (hydratedChapters.get(entry.key) ?? entry) : entry,
      ),
    [hydratedChapters, sourceChapters],
  );
  const pendingHydration = useRef(new Map<number, Promise<ReaderChapter | undefined>>());
  const hydrateChapter = useEffectEvent(async (index: number) => {
    const existing = pendingHydration.current.get(index);
    if (existing) return existing;
    const promise = (async () => {
      const ready = await reader.onLoadChapter?.(index);
      if (ready) {
        const display = comic ? ready : withDisplayParagraphs(ready);
        setHydratedChapters((current) => {
          const next = new Map(current);
          next.set(display.key, display);
          return next;
        });
        return display;
      }
      return undefined;
    })();
    pendingHydration.current.set(index, promise);
    void promise.then(
      () => {
        if (pendingHydration.current.get(index) === promise) pendingHydration.current.delete(index);
      },
      () => {
        if (pendingHydration.current.get(index) === promise) pendingHydration.current.delete(index);
      },
    );
    return promise;
  });
  const custom = reader.customFonts?.length ? use(loadTypography()) : null;
  const fonts = useMemo(
    () => custom?.readingFonts(reader.customFonts) ?? READING_FONT_PRESETS,
    [custom, reader.customFonts],
  );
  const activeFont = fonts.find((font) => font.key === prefs.fontKey) ?? fonts[0]!;
  const sessionActiveSince = useRef<number | null>(
    typeof document !== "undefined" && !document.hidden ? performance.now() : null,
  );
  const sessionElapsedMs = useRef(0);
  useEffect(() => {
    const syncVisibility = () => {
      const now = performance.now();
      if (document.hidden) {
        if (sessionActiveSince.current !== null) {
          sessionElapsedMs.current += Math.max(0, now - sessionActiveSince.current);
          sessionActiveSince.current = null;
        }
      } else if (sessionActiveSince.current === null) {
        sessionActiveSince.current = now;
      }
    };
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      syncVisibility();
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, []);
  const [finisMeta, setFinisMeta] = useState<{
    durationSeconds: number;
    completedAt: string;
  } | null>(null);
  const customFontSignature = (reader.customFonts ?? [])
    .map((font) => `${font.id}\u0000${font.family}\u0000${font.url}`)
    .join("\u0001");
  useEffect(() => {
    const customFonts = reader.customFonts;
    if (!customFonts?.length || typeof document === "undefined" || !document.fonts) return;
    void Promise.all(
      customFonts.map((font) => document.fonts.load(`1em ${JSON.stringify(font.family)}`)),
    ).catch(() => undefined);
  }, [customFontSignature]);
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
      (opening.position && {
        ...opening.position,
        ...(reader.initialLocation?.resumed && { resumed: true }),
      }) ?? {
        chapterIndex: book.currentChapterIndex,
      },
  );
  const ordinal = Math.max(
    0,
    chapters.findIndex((ch) => ch.index === position.chapterIndex),
  );
  const chapter = chapters[ordinal]!;
  const [chapterLoad, setChapterLoad] = useState<{
    key: string;
    status: "idle" | "loading" | "failed" | "ready";
  }>({ key: chapter.key, status: "idle" });
  const [retryChapter, setRetryChapter] = useState(0);
  const [probingFreshOpen, setProbingFreshOpen] = useState(false);
  const probeStarted = useRef(false);
  useEffect(() => {
    if (!chapter.deferred) {
      setChapterLoad((current) =>
        current.key === chapter.key && current.status === "ready"
          ? current
          : { key: chapter.key, status: "ready" },
      );
      return;
    }
    let active = true;
    setChapterLoad({ key: chapter.key, status: "loading" });
    void hydrateChapter(chapter.index)
      .then((ready) => {
        if (active) setChapterLoad({ key: chapter.key, status: ready ? "ready" : "failed" });
      })
      .catch(() => {
        if (active) setChapterLoad({ key: chapter.key, status: "failed" });
      });
    return () => {
      active = false;
    };
  }, [chapter.deferred, chapter.index, chapter.key, retryChapter]);
  const freshOpen =
    !reader.initialLocation &&
    reader.initialChapterIndex === undefined &&
    book.currentChapterIndex === 0;
  useEffect(() => {
    if (
      !freshOpen ||
      probeStarted.current ||
      !reader.onLoadChapter ||
      hasReadableContent(chapters[0]!)
    )
      return;
    probeStarted.current = true;
    let active = true;
    setProbingFreshOpen(true);
    void (async () => {
      try {
        for (let ordinal = 0; ordinal < Math.min(chapters.length, 4); ordinal++) {
          const entry = chapters[ordinal];
          if (!entry) break;
          const ready = entry.deferred ? await hydrateChapter(entry.index) : entry;
          if (ready && hasReadableContent(ready)) {
            if (active)
              setPosition((current) =>
                current.chapterIndex === 0 ? { chapterIndex: ready.index } : current,
              );
            break;
          }
        }
      } finally {
        if (active) setProbingFreshOpen(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [chapters, freshOpen]);
  const chapterState = chapter.deferred
    ? chapterLoad.key === chapter.key && chapterLoad.status === "failed"
      ? "failed"
      : chapterLoad.key === chapter.key && chapterLoad.status === "loading"
        ? "loading"
        : "deferred"
    : probingFreshOpen && !hasReadableContent(chapter)
      ? "loading"
      : hasReadableContent(chapter)
        ? "ready"
        : "empty";
  const retryCurrentChapter = useCallback(() => {
    setRetryChapter((value) => value + 1);
  }, []);
  const [history, setHistory] = useState<readonly ReaderPosition[]>([]);
  const navigation = useRef(0);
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
    if (!document.querySelector('dialog[open], [aria-modal="true"]'))
      stage.current?.focus({ preventScroll: true });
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
  const [direction, setDirection] = useLocalChoice<ComicDirection>(
    `ps_v3_comic_direction_${book.id}`,
    COMIC_DIRECTIONS,
    "rtl",
  );
  const [resumeCue, setResumeCue] = useLocalChoice("ps_v3_resume_cue", RESUME_CUE, "on");
  const layout = useComicLayout(comic ? chapters : emptyPages, ordinal, direction);
  const [hud, setHud] = useState(false);
  const [overallPercent, setOverallPercent] = useState(0);
  const [menu, setMenu] = useState(false);
  const [panel, setPanel] = useState<Exclude<Overlay, PinnablePanel> | null>(null);
  const [side, setSide] = useState<PinnablePanel | null>(null);
  const noteEdits = useRef<NoteEdits>(null);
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
    !!(panel || note || (side && !pinned) || menu || footnoteOpen),
  );
  const focusFrozen = useEffectEvent(() => footnoteOpen);
  useLayoutEffect(() => {
    const el = frame();
    if (!readingFocusEnabled || !el) return;
    return trackReadingFocus(el, focusFrozen);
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

  const { commit, checkpoint } = useReadingProgress(controls, ordinal, { viewport });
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
    if (noteEdits.current?.confirmClose() === false) return;
    navigation.current++;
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
      if (
        value !== "notes" &&
        (opensSide || !pinned) &&
        noteEdits.current?.confirmClose() === false
      )
        return;
      hideHud();
      navigation.current++;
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
    [hideHud, pinned, canPin, pinRequested, beforeReflow],
  );
  const openImage = useCallback((src: string, alt: string) => open({ src, alt }), [open]);
  const openFinis = useCallback(() => {
    const now = performance.now();
    const liveMs =
      sessionActiveSince.current === null ? 0 : Math.max(0, now - sessionActiveSince.current);
    setFinisMeta({
      durationSeconds: Math.floor((sessionElapsedMs.current + liveMs) / 1000),
      completedAt: new Date().toISOString(),
    });
    open("finis");
  }, [open]);
  const isSelectionRevealed = useCallback(
    (value: Pick<PendingSelectionState, "paragraphIndex" | "spans">) => {
      const root = stage.current?.querySelector<HTMLElement>(".reader-track");
      return !!root && readerSpansRevealed(root, chapter, value);
    },
    [chapter],
  );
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
    const { paragraphIndex, startUtf16, endUtf16, exact, spans } = target;
    const location = buildReaderNoteLocation({
      chapterKey: origin.key,
      paragraphIndex,
      startUtf16,
      endUtf16,
      exact,
      ...(spans && { spans }),
    });
    const valid = origin.deferred ? location : validateReaderNoteLocation(location, origin);
    if (!valid) {
      reader.onNotify("找不到原文位置，无法制作书摘图");
      return;
    }
    const hasManualHeimu = (valid.spans ?? [valid]).some(
      ({ paragraphIndex: index }) => origin.paragraphs.find((p) => p.index === index)?.hasHeimu,
    );
    const revealed =
      !origin.deferred && (!hasManualHeimu || (origin === chapter && isSelectionRevealed(valid)));
    open({
      excerpt: {
        ...valid,
        revealed,
        mark: mark && { id: mark.id, ...(mark.partition && { partition: mark.partition }) },
      },
    });
  }
  const select = useCallback(
    (value: PendingSelectionState) => {
      if (!isSelectionRevealed(value)) {
        reader.onNotify("黑幕内容未揭开，无法操作", "error");
        return;
      }
      hideHud();
      setSelection(value);
    },
    [hideHud, isSelectionRevealed, reader],
  );
  const clearHiddenSelection = useCallback(() => {
    setSelection((current) => {
      if (!current || isSelectionRevealed(current)) return current;
      window.getSelection()?.removeAllRanges();
      reader.onNotify("黑幕内容未揭开，已取消操作", "error");
      return null;
    });
  }, [isSelectionRevealed, reader]);
  const guardedShare = useCallback(
    (quote: string, chapterTitle: string) => {
      if (!selection || !isSelectionRevealed(selection)) {
        clearHiddenSelection();
        return;
      }
      reader.onShareExcerptToCircle(quote, chapterTitle);
    },
    [clearHiddenSelection, isSelectionRevealed, reader, selection],
  );
  const guardedSalonShare = useCallback(
    (quote: string) => {
      if (!selection || !isSelectionRevealed(selection)) {
        clearHiddenSelection();
        return;
      }
      reader.onSendExcerptToSalon?.(quote);
    },
    [clearHiddenSelection, isSelectionRevealed, reader, selection],
  );
  // An asynchronous action can finish after the reader opens another panel.
  const closePanel = () => {
    navigation.current++;
    setPanel((current) => (current === panel ? null : current));
  };
  const closeTypography = () => (typePage === "main" ? closePanel() : setTypePage("main"));
  const dismissSelection = () => {
    if (!selection) return false;
    navigation.current++;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    return true;
  };
  const loadingChapter = useRef<number | null>(null);
  // Notes can refer to an evicted chapter. Hydrate it before checking the
  // excerpt against live text, without changing the visible chapter or history.
  const excerptSource =
    panel && typeof panel === "object" && "excerpt" in panel
      ? chapters.find((item) => item.key === panel.excerpt.chapterKey)
      : undefined;
  const loadExcerpt = useEffectEvent(async (index: number) => {
    const ready = await hydrateChapter(index);
    if (!ready) throw new Error("Excerpt chapter unavailable");
  });
  const excerptFailed = useEffectEvent(() => {
    closePanel();
    reader.onNotify("书摘原文加载失败，请重试", "error");
  });
  useEffect(() => {
    if (!excerptSource?.deferred) return;
    const ticket = ++navigation.current;
    loadingChapter.current = ticket;
    let cancelled = false;
    void loadExcerpt(excerptSource.index)
      .catch(() => {
        if (!cancelled && navigation.current === ticket) excerptFailed();
      })
      .finally(() => {
        if (loadingChapter.current === ticket) loadingChapter.current = null;
      });
    return () => {
      cancelled = true;
    };
  }, [excerptSource]);

  async function prefetchNeighbor(delta: -1 | 1) {
    // The shell publishes the new chapter window through the same callback as
    // navigation. Never let a speculative read supersede a foreground miss.
    if (
      loadingChapter.current !== null ||
      document.hidden ||
      comic ||
      panel ||
      !reader.onLoadChapter
    )
      return false;
    const adjacent = chapters[ordinal + delta];
    if (!adjacent?.deferred) return false;
    try {
      const ready = await reader.onLoadChapter({ from: chapter.index, prefetch: delta });
      if (ready) {
        const display = comic ? ready : withDisplayParagraphs(ready);
        setHydratedChapters((current) => {
          const next = new Map(current);
          next.set(display.key, display);
          return next;
        });
      }
      return !!ready;
    } catch {
      return false;
    }
  }
  function navigate(
    input: ReaderPosition,
    mode: "jump" | "turn" | "back" | "strip",
    location?: ReaderLocation,
  ) {
    const ticket = ++navigation.current;
    const keyed = input.chapterKey ? chapters.findIndex((ch) => ch.key === input.chapterKey) : -1;
    const next = keyed < 0 ? chapters.findIndex((ch) => ch.index === input.chapterIndex) : keyed;
    const entry = chapters[next];
    if (!entry) {
      reader.onNotify("找不到对应章节", "error");
      return;
    }
    function display(ready: ReaderChapter) {
      if (navigation.current !== ticket) return;
      const resolved = location ? resolveLocation(location, [ready]) : undefined;
      if (resolved?.kind === "detached") {
        reader.onNotify("找不到原文位置");
        return;
      }
      if (resolved?.kind === "chapter" && resolved.notice) reader.onNotify(resolved.notice);
      const target = resolved?.position ?? input;
      if (mode !== "strip" && !pinned && noteEdits.current?.confirmClose() === false) return;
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
        commit(next, mode === "turn" && next > ordinal ? chapter : undefined, target, ready);
      }
      // Resolve the previous chapter's last page after its layout has mounted.
      if (!comic && (next === ordinal || target.landing === "chapter-end" || target.atEnd))
        checkpoint();
    }
    if (!entry.deferred) return display(entry);
    if (!reader.onLoadChapter) return;
    loadingChapter.current = ticket;
    void hydrateChapter(entry.index)
      .then((ready) => {
        if (ready && surface.current) display(ready);
      })
      .catch(() => {
        if (navigation.current === ticket && surface.current)
          reader.onNotify("章节加载失败，请重试", "error");
      })
      .then(
        () => {
          if (loadingChapter.current === ticket) loadingChapter.current = null;
        },
        () => {
          if (loadingChapter.current === ticket) loadingChapter.current = null;
        },
      );
  }
  const jump = (location: ReaderLocation) => navigate(location, "jump", location);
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
    } else if (!comic && delta > 0 && !manual && ordinal === chapters.length - 1) {
      commit(ordinal, chapter);
      openFinis();
    }
  }
  function turn(delta: -1 | 1) {
    ++navigation.current;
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
    if (noteEdits.current?.confirmClose() === false) return;
    ++navigation.current;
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
      const point = readingPoint(chapter, viewport.current?.snapshot());
      const { paragraphIndex, offsetUtf16 = 0 } = point;
      const current = bookmarkAtPosition(reader, chapter.index, paragraphIndex);
      const bookmarkId = current?.bookmarkId ?? current?.id;
      const paragraph =
        paragraphIndex === undefined ? undefined : paragraphIndexFor(chapter).get(paragraphIndex);
      const excerpt =
        (!paragraph?.hasHeimu && paragraph?.text.slice(offsetUtf16)) ||
        chapter.paragraphs.find((p) => !p.hasHeimu && p.text.trim())?.text ||
        chapter.title;
      const added = await reader.onToggleBookmark({
        ...point,
        chapterIndex: chapter.index,
        chapterKey: chapter.key,
        chapterTitle: chapter.title,
        ...(bookmarkId ? { bookmarkId } : {}),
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
      {custom && reader.customFonts && <custom.ReaderFontFaces fonts={reader.customFonts} />}
      <div
        {...inputs}
        className="reader-stage"
        data-jump-target={
          (!position.resumed &&
            position.paragraphIndex !== undefined &&
            position.paragraphIndex >= 0) ||
          undefined
        }
        ref={stage}
        tabIndex={-1}
        role="region"
        aria-label={book.title}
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
            resumeCue={resumeCue === "on"}
            onOpenFootnote={openFootnote}
            chapter={chapter}
            ordinal={ordinal}
            position={position}
            viewport={viewport}
            activeFont={activeFont}
            chapterState={chapterState}
            onRetryChapter={retryCurrentChapter}
            onSelectionInvalidated={clearHiddenSelection}
            hudVisible={hud}
            onPositionChange={checkpoint}
            onPrefetch={prefetchNeighbor}
            onProgress={setOverallPercent}
            onSelect={select}
            onImage={openImage}
            onDiscuss={(paragraphs) => open({ paragraphs, chapterKey: chapter.key })}
            onNext={() => step(1, false)}
            onFinish={() => {
              commit(ordinal, chapter);
              openFinis();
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
      <BubbleDraftSession
        key={String(reader.isLoggedIn)}
        reader={controls}
        chapter={chapter}
        panel={side}
        editsRef={noteEdits}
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
      {hud && (
        <ReaderHud
          reader={controls}
          viewport={viewport}
          ordinal={ordinal}
          comic={comic}
          comicGroup={layout.groupFor}
          overallPercent={comic ? layout.completionPercent : overallPercent}
          menuOpen={menu}
          setMenu={setMenu}
          restMinutes={restMinutes}
          setRestMinutes={setRestMinutes}
          openDrawer={(kind: ReaderDrawerKind) => open(kind)}
          openMemo={memo}
          openFinis={openFinis}
          leave={leave}
          bookmark={bookmark}
          backTitle={undefined}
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
      <ReaderReturnChip
        backTitle={previous && chapters.find((c) => c.index === previous.chapterIndex)?.title}
        goBack={() => {
          if (previous) navigate(previous, "back");
        }}
      />
      {selection && (
        <ReaderSelection
          reader={{
            ...controls,
            onShareExcerptToCircle: guardedShare,
            ...(reader.onSendExcerptToSalon && { onSendExcerptToSalon: guardedSalonShare }),
          }}
          selection={selection}
          setSelection={setSelection}
          chapter={chapter}
          edit={(target) => setNote({ editorInstanceId: ++nextEditorId.current, target })}
          lookup={(term) =>
            isSelectionRevealed(selection)
              ? open({
                  term,
                  at: { chapterIndex: chapter.index, paragraphIndex: selection.paragraphIndex },
                })
              : clearHiddenSelection()
          }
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
      <Suspense fallback={loading}>
        {panel === "typography" ? (
          <ReaderTypographyDrawer
            reader={controls}
            page={typePage}
            setPage={setTypePage}
            fonts={fonts}
            activeFont={activeFont}
            readingFocusEnabled={readingFocusEnabled}
            onReadingFocusChange={setReadingFocusEnabled}
            resumeCue={resumeCue === "on"}
            onResumeCueChange={(value) => setResumeCue(value ? "on" : "off")}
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
            {...(finisMeta
              ? {
                  durationSeconds: finisMeta.durationSeconds,
                  completedAt: finisMeta.completedAt,
                }
              : {})}
            {...(book.bookMemo ? { reflection: book.bookMemo } : {})}
            {...png}
          />
        ) : excerptSource?.deferred ? (
          loading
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
