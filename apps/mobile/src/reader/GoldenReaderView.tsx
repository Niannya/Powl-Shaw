/*
 * Track 1 Golden Reading Prototype (`GoldenReaderView`):
 * - Real `TextLocator` (UTF-16 + Unicode codepoint) persistence & viewport restoration
 * - Real `window.getSelection()` range capture + accessible paragraph tap fallback
 * - Non-destructive Undo & Recolor (preserves `note` and restores pre-edit snapshot)
 * - Multi-footnote per-paragraph anchors with real origin jump + same-chapter `JumpHistory`
 * - Native isolated `ReaderHostPort` container preview mode when running inside Capacitor APK
 * - All interactive targets >= 44x44px; 100% plain-language copy (`D96`); `changeTheme` delegation
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";
import {
  changeTheme,
  createTextLocator,
  JumpHistory,
  type PureFootnoteRun,
  type TextLocator,
} from "@powlshaw/contracts";
import {
  buildReadingSurfaceVars,
  ChapterEndRitual,
  ChapterOpener,
  FootnoteSlip,
  JumpMemorySlip,
  PinnedBookMemo,
  SelectionDock,
  TxtEncodingPreviewSlip,
  TypographyDrawer,
  type JumpMemoryEntry,
} from "@/components/ReaderPrimitives";
import { AnthologyFrontispiece, ExLibrisColophonPreview } from "@/components/RitualPlates";
import { ExcerptCardModal } from "@/components/ExcerptCardModal";
import { SalonNoteDrawer, type SalonNoteDraftPayload } from "@/components/SalonNoteDrawer";
import { emptyRoomUrl, reviewUrl } from "@/community";
import { Icon, Stamp } from "@/components/primitives";
import { bindKeyboardTurner } from "@/reader/keyboard-turner";
import { formatDurationCompact, type ReadingDayRecord } from "@/stats/ReadingCalendarView";
import { encodingPreview } from "@/formats/txt-stream";
import type { ByteSource } from "@/formats/streaming-zip";
import {
  computeOpticalFontSize,
  computePaperIndex,
  deriveEffectiveTheme,
  MOBILE_READING_FONTS,
  type HighlightColor,
  type HighlightStyle,
} from "@/lib/mobile-tokens";
import {
  DeviceBridge,
  hasNativeReader,
  openNativeReader,
  PowlShawReaderHost,
  type TopLayer,
} from "@/native";
import type { ReaderHostPort } from "@/reader/protocol";
import { loadAsset, rawPath } from "@/storage/asset-store";
import {
  redecodeTxtBookFromStoredBytes,
  resolveEpubChapterHtml,
  type BookChapter,
  type BookProgress,
  type ReaderPrefs,
  type StoredBook,
  type StoredMark,
} from "@/storage/golden-store";

export interface SharedChapterAnnotation {
  readonly id: string;
  readonly chapterIndex: number;
  readonly author: string;
  readonly timeLabel: string;
  readonly body: string;
}

function preferredScrollBehavior(): ScrollBehavior {
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
  ) {
    return "auto";
  }
  return "smooth";
}

interface ActiveSelection {
  readonly chapterIndex: number;
  readonly locator: TextLocator;
  readonly quote: string;
}

const CIRCLED_NUMERALS = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨"];

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildSanitizedChapterHtml(
  chapter: BookChapter,
  resolvedBodyHtml?: string,
  appearance?: {
    readonly bg: string;
    readonly ink: string;
    readonly muted: string;
    readonly fontSize: number;
    readonly lineHeight: number;
    readonly fontFamily: string;
  },
): string {
  const body =
    resolvedBodyHtml && resolvedBodyHtml.trim().length > 0
      ? resolvedBodyHtml
      : `<h1>${escapeHtml(chapter.title)}</h1>${chapter.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n")}`;
  const bg = appearance?.bg ?? "#ffffff";
  const ink = appearance?.ink ?? "#1b1a18";
  const muted = appearance?.muted ?? "#53504a";
  const fontSize = appearance?.fontSize ?? 18;
  const lineHeight = appearance?.lineHeight ?? 1.8;
  const rawFamily = appearance?.fontFamily ?? "serif";
  const fontFamily = rawFamily.includes("--font-ui")
    ? 'system-ui, -apple-system, "PingFang SC", "Noto Sans CJK SC", sans-serif'
    : rawFamily.includes("var(")
      ? '"Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", Georgia, serif'
      : rawFamily;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(chapter.title)}</title><style>html,body{margin:0;padding:0;background:${bg};color:${ink}}body{padding:20px;font-family:${fontFamily};font-size:${fontSize}px;line-height:${lineHeight};overflow-wrap:break-word}h1,h2,h3{color:${ink};line-height:1.35;margin:0 0 0.85em}p{margin:0 0 0.75em;text-indent:2em}blockquote{color:${muted};border-left:2px solid ${muted};margin:1em 0;padding-left:1em}img{max-width:100%;height:auto;display:block;margin:12px auto}</style></head><body>${body}</body></html>`;
}

export function GoldenReaderView({
  book,
  progress,
  marks,
  sharedAnnotations = [],
  memo,
  prefs,
  accountScope = null,
  ownedAuthorSlugs = [],
  readingDays = {},
  onUpdatePrefs,
  onUpdateProgress,
  onAddOrUpdateMark,
  onRemoveMark,
  onUpdateMemo,
  onAddReadingSeconds,
  onReplaceBook,
  onQueueSalonNote,
  onOpenCommunityUrl,
  onTopLayerChange,
  dismissTopLayerSignal = 0,
  onExit,
}: Readonly<{
  book: StoredBook;
  progress: BookProgress;
  marks: readonly StoredMark[];
  sharedAnnotations?: readonly SharedChapterAnnotation[];
  memo: string;
  prefs: ReaderPrefs;
  accountScope?: string | null;
  ownedAuthorSlugs?: readonly string[];
  readingDays?: Readonly<Record<string, ReadingDayRecord>>;
  onUpdatePrefs: (next: ReaderPrefs) => void;
  onUpdateProgress: (next: BookProgress) => void;
  onAddOrUpdateMark: (mark: StoredMark) => void;
  onRemoveMark: (markId: string) => void;
  onUpdateMemo: (next: string) => void;
  onAddReadingSeconds?: (bookId: string, bookTitle: string, deltaSeconds: number) => void;
  onReplaceBook?: (nextBook: StoredBook, reboundMarks: readonly StoredMark[]) => void;
  onQueueSalonNote?: (payload: SalonNoteDraftPayload) => Promise<void> | void;
  onOpenCommunityUrl?: (url: string, title: string) => void;
  onTopLayerChange?: (layer: TopLayer) => void;
  dismissTopLayerSignal?: number;
  onExit: () => void;
}>) {
  const [hudVisible, setHudVisible] = useState(true);
  const [drawer, setDrawer] = useState<
    "none" | "toc" | "search" | "typography" | "notes" | "exlibris" | "encoding" | "frontispiece"
  >(() =>
    book.sourceKind === "site_anthology" && progress.progressPct === 0 ? "frontispiece" : "none",
  );
  const [salonSeed, setSalonSeed] = useState<{
    readonly quote: string;
    readonly paragraphIndex: number;
    readonly startUtf16: number;
    readonly endUtf16: number;
  } | null>(null);
  const [tocTab, setTocTab] = useState<"chapters" | "bookmarks">("chapters");
  const [activeFootnoteId, setActiveFootnoteId] = useState<string | null>(null);
  const [selection, setSelection] = useState<ActiveSelection | null>(null);
  const [activeStyle, setActiveStyle] = useState<HighlightStyle>("fill");
  const [activeColor, setActiveColor] = useState<HighlightColor>("red");
  const [editingMarkId, setEditingMarkId] = useState<string | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<StoredMark | null>(null);
  const [hasUnsavedEdit, setHasUnsavedEdit] = useState(false);
  const [lookupTerm, setLookupTerm] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [jumpMenuOpen, setJumpMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [excerptModalQuote, setExcerptModalQuote] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string>("");
  const bookPartition = useMemo(
    () =>
      book.sourceKind === "local" || book.sourceKind === "personal_cloud"
        ? ({ partition: "personal" } as const)
        : accountScope
          ? ({ partition: "account", scope: accountScope } as const)
          : null,
    [book.sourceKind, accountScope],
  );
  const canUseIsolatedReader = hasNativeReader() && bookPartition !== null;
  const [isolatedViewActive, setIsolatedViewActive] = useState(() => canUseIsolatedReader);
  // D93 2026-12-24 revision: co-reading chapters default to showing others' shared bubbles directly;
  // per-book manual hide/show toggle persists across chapter changes.
  const hideSharedBubbles = prefs.hideSharedBubblesByBook[book.id] === true;
  const toggleHideSharedBubbles = () => {
    onUpdatePrefs({
      ...prefs,
      hideSharedBubblesByBook: {
        ...prefs.hideSharedBubblesByBook,
        [book.id]: !hideSharedBubbles,
      },
    });
  };
  const [isolatedStatus, setIsolatedStatus] = useState<string>("");
  const [isolatedSessionNonce, setIsolatedSessionNonce] = useState(0);
  const [resolvedChapterHtml, setResolvedChapterHtml] = useState<string | null>(null);
  const [nativeFootnoteRuns, setNativeFootnoteRuns] = useState<readonly PureFootnoteRun[] | null>(
    null,
  );
  const [viewportDims, setViewportDims] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 390,
    h: typeof window !== "undefined" ? window.innerHeight : 844,
  }));
  useEffect(() => {
    const onResize = () => setViewportDims({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const compactLandscape = viewportDims.h < 500 && viewportDims.w > viewportDims.h;
  const [txtPreviewWindows, setTxtPreviewWindows] = useState<
    Awaited<ReturnType<typeof encodingPreview>> | undefined
  >(undefined);
  const bookCompletionStats = useMemo(() => {
    let totalSec = 0;
    let days = 0;
    for (const rec of Object.values(readingDays)) {
      const entry = rec.books.find((b) => b.bookId === book.id);
      if (entry && entry.seconds > 0) {
        totalSec += entry.seconds;
        days += 1;
      }
    }
    const now = new Date();
    return {
      finishedDate: `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, "0")}.${String(now.getDate()).padStart(2, "0")}`,
      readingDays: Math.max(1, days),
      totalDuration: totalSec > 0 ? formatDurationCompact(totalSec) : undefined,
    };
  }, [book.id, readingDays]);
  const jumpHistoryRef = useRef(
    new JumpHistory<{ chapterIndex: number; paragraphIndex: number }>(),
  );
  const [jumpStackSize, setJumpStackSize] = useState(0);
  const paragraphRefs = useRef<Map<number, HTMLParagraphElement>>(new Map());
  const isolatedFrameRef = useRef<HTMLIFrameElement>(null);

  const chapterIndex = Math.max(0, Math.min(progress.chapterIndex, book.chapters.length - 1));
  const chapter: BookChapter = book.chapters[chapterIndex] ?? book.chapters[0]!;
  const isFinalChapter = chapterIndex === book.chapters.length - 1;
  const isBookmarked = progress.bookmarkedChapters.includes(chapterIndex);
  const paperIndex = computePaperIndex(book.stableIdentity);
  const chapterSharedAnnotations = useMemo(
    () =>
      book.sourceKind === "reading_book"
        ? sharedAnnotations.filter((note) => note.chapterIndex === chapterIndex)
        : [],
    [book.sourceKind, chapterIndex, sharedAnnotations],
  );

  // Resolve persisted EPUB/fixed-layout HTML & inline image URLs cleanly (`P1-11`)
  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    if (chapter.sanitizedHtml) {
      void resolveEpubChapterHtml(book, chapter, bookPartition ?? undefined)
        .then((res) => {
          if (!active) {
            res.dispose();
            return;
          }
          dispose = res.dispose;
          setResolvedChapterHtml(res.sanitizedHtml ?? null);
        })
        .catch(() => {
          if (active) setResolvedChapterHtml(chapter.sanitizedHtml ?? null);
        });
    } else {
      setResolvedChapterHtml(null);
    }
    return () => {
      active = false;
      dispose?.();
    };
  }, [book, chapter, bookPartition]);

  // Report topmost active reader layer to Android 16 Predictive Back state machine (`P1-21`)
  const activeTopLayer: TopLayer = useMemo(() => {
    if (activeFootnoteId || nativeFootnoteRuns) return "FootnoteSlip";
    if (excerptModalQuote || salonSeed || moreMenuOpen) return "Sheet";
    if (drawer === "frontispiece") return "Frontispiece";
    if (drawer === "search" || lookupTerm) return "SearchPreview";
    if (drawer !== "none") return "Sheet";
    if (selection) return "SelectionDock";
    if (jumpMenuOpen) return "JumpMemorySlip";
    return "None";
  }, [
    activeFootnoteId,
    nativeFootnoteRuns,
    excerptModalQuote,
    salonSeed,
    moreMenuOpen,
    drawer,
    lookupTerm,
    selection,
    jumpMenuOpen,
  ]);

  useEffect(() => {
    onTopLayerChange?.(activeTopLayer);
  }, [activeTopLayer, onTopLayerChange]);

  const dismissOneLayerRef = useRef<() => boolean>(() => false);
  dismissOneLayerRef.current = () => {
    if (activeFootnoteId || nativeFootnoteRuns) {
      setActiveFootnoteId(null);
      setNativeFootnoteRuns(null);
      return true;
    }
    if (moreMenuOpen) {
      setMoreMenuOpen(false);
      return true;
    }
    if (excerptModalQuote) {
      setExcerptModalQuote(null);
      return true;
    }
    if (salonSeed) {
      setSalonSeed(null);
      return true;
    }
    if (drawer !== "none") {
      setDrawer("none");
      return true;
    }
    if (lookupTerm) {
      setLookupTerm(null);
      return true;
    }
    if (selection) {
      setSelection(null);
      return true;
    }
    if (jumpMenuOpen) {
      setJumpMenuOpen(false);
      return true;
    }
    return false;
  };

  const lastDismissSignalRef = useRef(dismissTopLayerSignal);
  useEffect(() => {
    if (dismissTopLayerSignal === lastDismissSignalRef.current) return;
    lastDismissSignalRef.current = dismissTopLayerSignal;
    dismissOneLayerRef.current();
  }, [dismissTopLayerSignal]);

  // Restore focus to trigger when modal overlays close (`P2-31` / Modern Web Guidance)
  const modalTriggerRef = useRef<HTMLElement | null>(null);
  const hasModalOverlay = drawer === "frontispiece" || drawer === "exlibris";
  useEffect(() => {
    if (hasModalOverlay) {
      modalTriggerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      return () => {
        modalTriggerRef.current?.focus();
        modalTriggerRef.current = null;
      };
    }
    return undefined;
  }, [hasModalOverlay]);

  const systemDark =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)")?.matches === true;

  const effectiveDark =
    deriveEffectiveTheme({
      themePreference: prefs.themePreference,
      systemTheme: systemDark ? "dark" : "light",
      extraDim: prefs.extraDim,
    }) === "dark";

  const readingVars = buildReadingSurfaceVars({
    isDark: effectiveDark,
    dayPaper: prefs.dayPaper,
    nightPaper: prefs.nightPaper,
    extraDim: prefs.extraDim,
  });

  const activeFont =
    MOBILE_READING_FONTS.find((f) => f.key === prefs.fontKey) ?? MOBILE_READING_FONTS[0]!;
  const opticalSize = computeOpticalFontSize(prefs.baseFontSize, activeFont.opticalScale);

  const readingVarMap = readingVars as Record<string, string>;
  const readingBgHex = readingVarMap["--bg-sheet"] ?? (effectiveDark ? "#1c1a18" : "#ffffff");
  const readingInkHex = readingVarMap["--ink-primary"] ?? (effectiveDark ? "#e4dfd6" : "#1b1a18");
  const readingMutedHex =
    readingVarMap["--ink-secondary"] ?? (effectiveDark ? "#b8b1a5" : "#53504a");

  // Sync native status bar icons & system chrome surface with reading paper polarity and color
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", readingBgHex);
    if (!Capacitor.isNativePlatform()) return;
    void StatusBar.setStyle({ style: effectiveDark ? Style.Dark : Style.Light }).catch(() => {});
    void DeviceBridge.setSystemChrome({
      backgroundColor: readingBgHex,
      dark: effectiveDark,
    }).catch(() => {});
  }, [effectiveDark, readingBgHex]);

  // Restore persisted TextLocator paragraph viewport on chapter open
  useEffect(() => {
    const pIdx = progress.locator?.paragraphIndex;
    if (pIdx !== undefined && pIdx > 0) {
      const node = paragraphRefs.current.get(pIdx);
      node?.scrollIntoView({ block: "center", behavior: "auto" });
    }
  }, [chapterIndex, progress.locator?.paragraphIndex]);

  // Prevent blank iframe when an account-scoped book is opened before authentication completes
  useEffect(() => {
    if (!canUseIsolatedReader && isolatedViewActive) {
      setIsolatedViewActive(false);
    }
  }, [canUseIsolatedReader, isolatedViewActive]);

  // Native isolated ReaderHostPort container session (Plan C preferred, Plan A′ auto-fallback; `P1-12` + `P1-05` + `P1-4` + `P1-5`)
  const progressRef = useRef(progress);
  progressRef.current = progress;
  const onUpdateProgressRef = useRef(onUpdateProgress);
  onUpdateProgressRef.current = onUpdateProgress;
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  const chapterRef = useRef(chapter);
  chapterRef.current = chapter;
  const activeTopLayerRef = useRef(activeTopLayer);
  activeTopLayerRef.current = activeTopLayer;
  const nativePortRef = useRef<ReaderHostPort | null>(null);
  const partitionKind = bookPartition?.partition ?? null;
  const partitionScope =
    bookPartition && bookPartition.partition === "account" ? bookPartition.scope : null;

  // Hide standalone native WebView whenever any React drawer/modal/menu overlays it (`P1-5`)
  useEffect(() => {
    const port = nativePortRef.current;
    if (!port) return;
    port.send({ type: activeTopLayer !== "None" ? "suspend" : "resume" });
  }, [activeTopLayer]);

  useEffect(() => {
    if (!isolatedViewActive || !canUseIsolatedReader || !partitionKind) return;
    const partition:
      | { readonly partition: "personal" }
      | { readonly partition: "account"; readonly scope: string } =
      partitionKind === "personal"
        ? { partition: "personal" }
        : { partition: "account", scope: partitionScope! };
    let cancelled = false;
    let closeHandle: (() => void) | undefined;
    setIsolatedStatus("正在启动隔离阅读容器……");

    void (async () => {
      try {
        const ch = chapterRef.current;
        const chapterFile = `ch_${chapterIndex}.html`;
        const stageLineHeight =
          prefs.spacingPreset === "compact" ? 1.7 : prefs.spacingPreset === "relaxed" ? 1.9 : 1.8;
        await PowlShawReaderHost.stageChapter({
          ...partition,
          bookId: book.id,
          path: chapterFile,
          html: buildSanitizedChapterHtml(ch, ch.sanitizedHtml, {
            bg: readingBgHex,
            ink: readingInkHex,
            muted: readingMutedHex,
            fontSize: opticalSize,
            lineHeight: stageLineHeight,
            fontFamily: activeFont.cssFamily,
          }),
        });
        if (cancelled) return;
        const port = await openNativeReader(
          {
            ...partition,
            bookId: book.id,
            plan: "C",
            insets: { top: 56, bottom: 60, left: 0, right: 0 },
          },
          isolatedFrameRef.current,
          (ev) => {
            if (cancelled) return;
            if (ev.type === "opened") {
              setIsolatedStatus(`隔离容器已就绪（${port.session.plan}）`);
            } else if (ev.type === "selection") {
              setSelection({
                chapterIndex,
                locator: ev.locator,
                quote: ev.text,
              });
              setDrawer("none");
            } else if (ev.type === "footnoteTap") {
              setNativeFootnoteRuns(ev.runs);
            } else if (ev.type === "position" && "locator" in ev.position) {
              const cur = progressRef.current;
              const activeCh = chapterRef.current;
              const pIdx = ev.position.locator.paragraphIndex;
              const computedPct =
                book.chapters.length <= 1
                  ? Math.min(
                      99,
                      Math.round(((pIdx + 1) / Math.max(1, activeCh.paragraphs.length)) * 100),
                    )
                  : Math.round(
                      ((chapterIndex + (pIdx + 1) / Math.max(1, activeCh.paragraphs.length)) /
                        book.chapters.length) *
                        100,
                    );
              onUpdateProgressRef.current({
                ...cur,
                chapterIndex,
                locator: ev.position.locator,
                progressPct: Math.max(cur.progressPct, computedPct),
                updatedAt: Date.now(),
              });
            } else if (ev.type === "intent") {
              if (ev.intent === "showControls") setHudVisible((v) => !v);
              else if (ev.intent === "showAnnotations") setDrawer("notes");
              else if (ev.intent === "back") {
                if (!dismissOneLayerRef.current()) onExitRef.current();
              }
            } else if (ev.type === "error") {
              if (ev.code === "SESSION_EXPIRED") {
                setIsolatedStatus("阅读会话已自动续期重连……");
                setIsolatedSessionNonce((n) => n + 1);
              } else {
                setIsolatedStatus(`容器提示：${ev.code}`);
              }
            }
          },
        );
        closeHandle = port.close;
        if (cancelled) {
          port.close();
          return;
        }
        nativePortRef.current = port;
        const initialLocator =
          progressRef.current.locator ?? createTextLocator(ch.paragraphs[0] ?? "", 0, 0, 0);
        const contentRevision = Math.max(1, ch.contentRevision ?? book.contentRevision ?? 1);
        port.send({
          type: "open",
          bookId: book.id,
          contentRevision,
          position: {
            spineItemId: chapterFile,
            locator: initialLocator,
          },
        });
        port.send(
          {
            type: "layout",
            fontSize: opticalSize,
            lineHeight:
              prefs.spacingPreset === "compact"
                ? 1.7
                : prefs.spacingPreset === "relaxed"
                  ? 1.9
                  : 1.8,
            paper: effectiveDark ? prefs.nightPaper : prefs.dayPaper,
            columns: 1,
          },
          prefs.appearanceRevision,
        );
        if (activeTopLayerRef.current !== "None") {
          port.send({ type: "suspend" });
        }
      } catch (err) {
        if (!cancelled) {
          setIsolatedStatus(err instanceof Error ? err.message : "无法启动原生隔离容器");
          setIsolatedViewActive(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      nativePortRef.current = null;
      closeHandle?.();
    };
  }, [
    isolatedViewActive,
    isolatedSessionNonce,
    canUseIsolatedReader,
    partitionKind,
    partitionScope,
    book.id,
    book.contentRevision,
    book.chapters.length,
    chapter.id,
    chapter.sanitizedHtml,
    chapter.contentRevision,
    chapterIndex,
    effectiveDark,
    readingBgHex,
    readingInkHex,
    readingMutedHex,
    opticalSize,
    activeFont.cssFamily,
    prefs.appearanceRevision,
    prefs.dayPaper,
    prefs.nightPaper,
    prefs.extraDim,
    prefs.spacingPreset,
  ]);

  const chapterMarks = useMemo(
    () => marks.filter((m) => m.bookId === book.id && m.chapterIndex === chapterIndex),
    [marks, book.id, chapterIndex],
  );
  const bookMarks = useMemo(() => marks.filter((m) => m.bookId === book.id), [marks, book.id]);

  const activeFootnote = useMemo(
    () => chapter.footnotes.find((f) => f.id === activeFootnoteId) ?? null,
    [chapter.footnotes, activeFootnoteId],
  );

  const occurrences = useMemo(() => {
    const term = (lookupTerm ?? searchQuery).trim();
    if (!term) return [];
    const results: {
      chapterIndex: number;
      chapterTitle: string;
      paragraphIndex: number;
      excerpt: string;
      isFirst: boolean;
    }[] = [];
    book.chapters.forEach((ch, chIdx) => {
      ch.paragraphs.forEach((para, pIdx) => {
        if (para.includes(term)) {
          results.push({
            chapterIndex: chIdx,
            chapterTitle: ch.title,
            paragraphIndex: pIdx,
            excerpt: para,
            isFirst: results.length === 0,
          });
        }
      });
    });
    return results;
  }, [book.chapters, lookupTerm, searchQuery]);

  const navigateToLocation = (
    nextChapterIdx: number,
    nextParagraphIdx: number,
    recordJump: boolean,
    advanceProgress: boolean,
  ) => {
    const clampedCh = Math.max(0, Math.min(nextChapterIdx, book.chapters.length - 1));
    const targetChapter = book.chapters[clampedCh] ?? chapter;
    const clampedPara = Math.max(
      0,
      Math.min(nextParagraphIdx, Math.max(0, targetChapter.paragraphs.length - 1)),
    );
    const currentParaIdx = progress.locator?.paragraphIndex ?? 0;

    if (recordJump && (clampedCh !== chapterIndex || clampedPara !== currentParaIdx)) {
      jumpHistoryRef.current.push({
        locator: { chapterIndex, paragraphIndex: currentParaIdx },
        chapter: chapter.title,
        excerpt: chapter.paragraphs[currentParaIdx] ?? chapter.title,
        pageLabel: `${Math.max(1, progress.progressPct)}%`,
      });
      setJumpStackSize(jumpHistoryRef.current.size);
    }

    const targetParaText = targetChapter.paragraphs[clampedPara] ?? "";
    const locator = createTextLocator(targetParaText, 0, 0, clampedPara);
    const computedPct =
      book.chapters.length <= 1
        ? Math.min(
            99,
            Math.round(((clampedPara + 1) / Math.max(1, targetChapter.paragraphs.length)) * 100),
          )
        : Math.round(
            ((clampedCh + (clampedPara + 1) / Math.max(1, targetChapter.paragraphs.length)) /
              book.chapters.length) *
              100,
          );

    onUpdateProgress({
      ...progress,
      chapterIndex: clampedCh,
      locator,
      progressPct: advanceProgress
        ? Math.max(progress.progressPct, computedPct)
        : progress.progressPct,
      updatedAt: Date.now(),
    });
    setActiveFootnoteId(null);
    setSelection(null);
    setEditingMarkId(null);
    setUndoSnapshot(null);
    setHasUnsavedEdit(false);
    paragraphRefs.current
      .get(clampedPara)
      ?.scrollIntoView({ block: "center", behavior: preferredScrollBehavior() });
  };

  const handleReturnJump = (target?: JumpMemoryEntry) => {
    if (target) {
      const steps = jumpHistoryRef.current.memorySlip();
      const idx = steps.findIndex((s, i) => `${i}-${s.chapter}` === target.id);
      if (idx >= 0) {
        const chosen = steps[idx]!;
        for (let k = 0; k <= idx; k += 1) jumpHistoryRef.current.pop();
        setJumpStackSize(jumpHistoryRef.current.size);
        navigateToLocation(
          chosen.locator.chapterIndex,
          chosen.locator.paragraphIndex,
          false,
          false,
        );
      }
      setJumpMenuOpen(false);
      return;
    }
    const popped = jumpHistoryRef.current.pop();
    setJumpStackSize(jumpHistoryRef.current.size);
    if (popped) {
      navigateToLocation(popped.locator.chapterIndex, popped.locator.paragraphIndex, false, false);
      setStatusNote(`已返回 ${popped.chapter}`);
    }
  };

  const toggleBookmark = () => {
    const exists = progress.bookmarkedChapters.includes(chapterIndex);
    const nextList = exists
      ? progress.bookmarkedChapters.filter((i) => i !== chapterIndex)
      : [...progress.bookmarkedChapters, chapterIndex].sort((a, b) => a - b);
    onUpdateProgress({
      ...progress,
      bookmarkedChapters: nextList,
      updatedAt: Date.now(),
    });
  };

  const openSelectionAt = (pIdx: number, paraText: string, start: number, end: number) => {
    const safeStart = Math.max(0, Math.min(start, paraText.length));
    const safeEnd = Math.max(safeStart, Math.min(end, paraText.length));
    if (safeEnd <= safeStart) return;
    const locator = createTextLocator(paraText, safeStart, safeEnd, pIdx);
    const quote = paraText.slice(safeStart, safeEnd);
    const existing = chapterMarks.find(
      (m) => m.paragraphIndex === pIdx && m.startUtf16 === safeStart && m.endUtf16 === safeEnd,
    );

    setSelection({ chapterIndex, locator, quote });
    if (existing) {
      setActiveColor(existing.color);
      setActiveStyle(existing.style);
      setEditingMarkId(existing.id);
      setUndoSnapshot(existing);
      setHasUnsavedEdit(false);
    } else {
      setEditingMarkId(null);
      setUndoSnapshot(null);
      setHasUnsavedEdit(false);
    }
    setDrawer("none");
  };

  const handleParagraphInteract = (pIdx: number, paraText: string) => {
    // Prefer real DOM text selection range inside this paragraph; fall back to first sentence tap
    const domSel = window.getSelection();
    const paraNode = paragraphRefs.current.get(pIdx);
    if (domSel && !domSel.isCollapsed && domSel.rangeCount > 0 && paraNode) {
      const range = domSel.getRangeAt(0);
      if (paraNode.contains(range.commonAncestorContainer)) {
        const pre = document.createRange();
        pre.selectNodeContents(paraNode);
        pre.setEnd(range.startContainer, range.startOffset);
        const rawStart = pre.toString().length;
        const selectedText = range.toString();
        const rawEnd = Math.min(paraText.length, rawStart + selectedText.length);
        if (rawEnd > rawStart && paraText.slice(rawStart, rawEnd) === selectedText) {
          openSelectionAt(pIdx, paraText, rawStart, rawEnd);
          return;
        }
      }
    }

    // Accessible sentence-tap fallback when no drag selection was made
    const sentenceEnd = paraText.search(/[。！？]/);
    const end = sentenceEnd > 4 ? sentenceEnd + 1 : Math.min(paraText.length, 28);
    openSelectionAt(pIdx, paraText, 0, end);
  };

  const handleInkColor = (color: HighlightColor) => {
    if (!selection) return;
    setActiveColor(color);
    const existing = editingMarkId ? bookMarks.find((m) => m.id === editingMarkId) : undefined;
    if (!hasUnsavedEdit) {
      setUndoSnapshot(existing ?? null);
      setHasUnsavedEdit(true);
    }
    const id = existing?.id ?? `mark_${Date.now().toString(36)}`;
    onAddOrUpdateMark({
      id,
      bookId: book.id,
      chapterIndex: selection.chapterIndex,
      paragraphIndex: selection.locator.paragraphIndex,
      startUtf16: selection.locator.startUtf16,
      endUtf16: selection.locator.endUtf16,
      quote: selection.quote,
      // Preserve existing user note on recolor!
      note: existing?.note ?? "",
      color,
      style: activeStyle,
      createdAt: existing?.createdAt ?? Date.now(),
    });
    setEditingMarkId(id);
  };

  const handleInkStyle = (style: HighlightStyle) => {
    setActiveStyle(style);
    if (selection && editingMarkId) {
      const existing = bookMarks.find((m) => m.id === editingMarkId);
      if (existing) {
        if (!hasUnsavedEdit) {
          setUndoSnapshot(existing);
          setHasUnsavedEdit(true);
        }
        onAddOrUpdateMark({ ...existing, style });
      }
    }
  };

  const handleUndoHighlight = () => {
    if (!editingMarkId) return;
    if (undoSnapshot) {
      // Non-destructive Undo: restore exact pre-edit mark snapshot (preserves pre-existing highlights!)
      onAddOrUpdateMark(undoSnapshot);
      setActiveColor(undoSnapshot.color);
      setActiveStyle(undoSnapshot.style);
      setEditingMarkId(undoSnapshot.id);
      setHasUnsavedEdit(false);
    } else {
      onRemoveMark(editingMarkId);
      setEditingMarkId(null);
      setHasUnsavedEdit(false);
    }
  };

  // Foreground reading session timer (flushes every 30s & on unmount when document is visible)
  useEffect(() => {
    if (!onAddReadingSeconds) return;
    let startedAt = document.visibilityState === "visible" ? Date.now() : 0;
    const flush = () => {
      if (!startedAt) return;
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      startedAt = document.visibilityState === "visible" ? Date.now() : 0;
      if (elapsed >= 5 && elapsed <= 3600) {
        onAddReadingSeconds(book.id, book.title, elapsed);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") startedAt = Date.now();
      else flush();
    };
    const timer = window.setInterval(flush, 30_000);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, [book.id, book.title, onAddReadingSeconds]);

  // Independent Escape handler — never gated behind volume-key page-turn setting (`P2-31`)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (dismissOneLayerRef.current()) {
        e.preventDefault();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // Bluetooth page turner & external keyboard etiquette (`visual-system.md §3.5, §4.2`)
  useEffect(() => {
    if (!prefs.volumeKeyTurn) return;
    return bindKeyboardTurner(
      document,
      () => ({
        writingMode: prefs.writingMode === "vertical" ? "vertical-rl" : "horizontal-tb",
        oneHandMode: prefs.oneHandMode,
      }),
      (action) => {
        if (action === "next" && chapterIndex < book.chapters.length - 1) {
          navigateToLocation(chapterIndex + 1, 0, false, true);
        } else if (action === "previous" && chapterIndex > 0) {
          navigateToLocation(chapterIndex - 1, 0, false, false);
        } else if (action === "bookmark") {
          toggleBookmark();
        } else if (action === "close") {
          if (!dismissOneLayerRef.current()) onExit();
        }
      },
    );
  });

  const handleSelectionAction = (action: "copy" | "note" | "card" | "lookup" | "more") => {
    if (!selection) return;
    if (action === "copy") {
      void navigator.clipboard?.writeText(selection.quote).catch(() => {});
      setStatusNote("已复制选定文字");
      return;
    }
    if (action === "note") {
      if (!editingMarkId) handleInkColor(activeColor);
      setDrawer("notes");
      setSelection(null);
      return;
    }
    if (action === "lookup") {
      const knownTerm = ["玻璃塔", "东石堤", "守夜人", "钟楼", "三花猫"].find((t) =>
        selection.quote.includes(t),
      );
      setLookupTerm(knownTerm ?? selection.quote.slice(0, 2));
      setSelection(null);
      return;
    }
    if (action === "card") {
      setExcerptModalQuote(selection.quote);
      setSelection(null);
      return;
    }
    if (action === "more" && book.sourceKind !== "reading_book") {
      // Capture exact selection locator coordinates BEFORE clearing selection (`P1-7`)
      setSalonSeed({
        quote: selection.quote,
        paragraphIndex: selection.locator.paragraphIndex,
        startUtf16: selection.locator.startUtf16,
        endUtf16: selection.locator.endUtf16,
      });
      setSelection(null);
      return;
    }
    setStatusNote("已记录至本书摘句");
  };

  const applyThemeTransition = (
    change:
      | { type: "theme"; value: "system" | "light" | "dark" }
      | { type: "dim"; value: 0 | 15 | 30 | 45 },
  ) => {
    const nextTheme = changeTheme(
      {
        themePreference: prefs.themePreference,
        dayPaper: prefs.dayPaper,
        nightPaper: prefs.nightPaper,
        extraDim: prefs.extraDim,
        appearanceRevision: prefs.appearanceRevision,
      },
      change,
    );
    onUpdatePrefs({
      ...prefs,
      themePreference: nextTheme.themePreference,
      extraDim: nextTheme.extraDim,
      appearanceRevision: nextTheme.appearanceRevision,
    });
  };

  const jumpEntries: JumpMemoryEntry[] = jumpHistoryRef.current.memorySlip().map((s, idx) => ({
    id: `${idx}-${s.chapter}`,
    chapterTitle: s.chapter,
    excerpt: s.excerpt,
    progressText: s.pageLabel,
  }));

  const lineHeightValue =
    prefs.spacingPreset === "compact" ? 1.7 : prefs.spacingPreset === "relaxed" ? 1.9 : 1.8;

  const renderParagraph = (para: string, pIdx: number) => {
    const paraMarks = chapterMarks
      .filter((m) => m.paragraphIndex === pIdx)
      .sort((a, b) => a.startUtf16 - b.startUtf16);
    const paraFootnotes = chapter.footnotes.filter((f) => f.paragraphIndex === pIdx);

    // Build non-overlapping segments cleanly
    const segments: { text: string; mark?: StoredMark }[] = [];
    let cursor = 0;
    for (const m of paraMarks) {
      const s = Math.max(cursor, Math.min(m.startUtf16, para.length));
      const e = Math.max(s, Math.min(m.endUtf16, para.length));
      if (s > cursor) segments.push({ text: para.slice(cursor, s) });
      if (e > s) segments.push({ text: para.slice(s, e), mark: m });
      cursor = Math.max(cursor, e);
    }
    if (cursor < para.length) segments.push({ text: para.slice(cursor) });

    return (
      <p
        key={pIdx}
        ref={(el) => {
          if (el) paragraphRefs.current.set(pIdx, el);
          else paragraphRefs.current.delete(pIdx);
        }}
        onClick={() => handleParagraphInteract(pIdx, para)}
        className="ps-prose-body my-0 indent-[2em] cursor-text"
        style={{
          fontFamily: activeFont.cssFamily,
          fontSize: `${opticalSize}px`,
          lineHeight: lineHeightValue,
          marginBottom:
            prefs.spacingPreset === "compact"
              ? "6px"
              : prefs.spacingPreset === "relaxed"
                ? "12px"
                : "9px",
        }}
      >
        {segments.map((seg, i) =>
          seg.mark ? (
            <span
              key={seg.mark.id}
              className="ps-mark-span"
              data-color={seg.mark.color}
              data-style={seg.mark.style}
              data-selected={editingMarkId === seg.mark.id ? "true" : "false"}
            >
              {seg.text}
            </span>
          ) : (
            <span key={i}>{seg.text}</span>
          ),
        )}
        {paraFootnotes.map((fn, fnIdx) => (
          <button
            key={fn.id}
            type="button"
            aria-label={`查看${fn.label}`}
            onClick={(e) => {
              e.stopPropagation();
              setActiveFootnoteId((cur) => (cur === fn.id ? null : fn.id));
            }}
            className="relative mx-0.5 inline-flex items-baseline justify-center border-0 bg-transparent p-0 align-super font-[family-name:var(--font-mono)] text-[11px] leading-none text-[var(--accent-vermilion-ink)] after:absolute after:inset-[-14px] after:content-[''] cursor-pointer"
          >
            {CIRCLED_NUMERALS[fnIdx] ?? `[${fnIdx + 1}]`}
          </button>
        ))}
      </p>
    );
  };

  return (
    <div
      data-reading-surface="true"
      data-writing-mode={prefs.writingMode === "vertical" ? "vertical-rl" : "horizontal-tb"}
      style={readingVars}
      className="ps-paper-curtain-open relative flex min-h-dvh flex-col bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
    >
      {/* Clean Frameless Top HUD (`48px + safe-top`) */}
      {hudVisible ? (
        <header
          className="sticky top-0 z-30 flex items-center justify-between border-b border-[var(--border-hair)] bg-[var(--bg-sheet)] px-2"
          style={{
            paddingTop: "var(--safe-area-top)",
            minHeight: "calc(48px + var(--safe-area-top))",
          }}
        >
          <button
            type="button"
            onClick={onExit}
            aria-label="返回书架"
            className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer"
          >
            <Icon name="arrow-left" size={17} />
          </button>

          <span className="truncate px-2 font-[family-name:var(--font-display-serif)] text-[14px] text-[var(--ink-primary)]">
            {chapter.title}
          </span>

          <div className="flex items-center">
            {canUseIsolatedReader ? (
              <button
                type="button"
                aria-pressed={isolatedViewActive}
                onClick={() => setIsolatedViewActive((v) => !v)}
                className="inline-flex h-[44px] items-center border-0 bg-transparent px-2 ps-ui-micro text-[var(--ink-secondary)] cursor-pointer"
              >
                {isolatedViewActive ? "退出隔离页" : "隔离容器"}
              </button>
            ) : null}
            <button
              type="button"
              onClick={toggleBookmark}
              aria-pressed={isBookmarked}
              aria-label={isBookmarked ? "取消书签" : "添加书签"}
              className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent cursor-pointer"
              style={{
                color: isBookmarked ? "var(--accent-vermilion)" : "var(--ink-primary)",
              }}
            >
              <Icon name="bookmark" size={17} />
            </button>
            <button
              type="button"
              aria-expanded={moreMenuOpen}
              aria-label="更多操作"
              onClick={() => setMoreMenuOpen((v) => !v)}
              className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer"
            >
              <Icon name="more" size={17} />
            </button>
          </div>
        </header>
      ) : null}

      {hudVisible && moreMenuOpen ? (
        <div
          role="menu"
          aria-label="更多阅读操作"
          className="fixed right-3 z-40 flex min-w-[180px] flex-col border border-[var(--border-control)] bg-[var(--bg-sheet)] py-1"
          style={{
            top: "calc(50px + var(--safe-area-top))",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          {book.sourceKind === "reading_book" ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                toggleHideSharedBubbles();
                setMoreMenuOpen(false);
              }}
              className="flex min-h-[44px] items-center justify-between border-0 bg-transparent px-3.5 text-left ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
            >
              <span>{hideSharedBubbles ? "显示批注" : "隐藏批注"}</span>
              <span className="text-[var(--ink-muted)]">
                {hideSharedBubbles ? "已隐藏" : "显示中"}
              </span>
            </button>
          ) : null}
          {book.format === "TXT" ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMoreMenuOpen(false);
                void (async () => {
                  let rawBytes: Uint8Array | null = null;
                  try {
                    rawBytes = await loadAsset({
                      ...(bookPartition ?? { partition: "personal" as const }),
                      bookId: book.id,
                      path: rawPath,
                      mimeType: "application/octet-stream",
                    });
                  } catch {
                    rawBytes = null;
                  }
                  const bytes =
                    rawBytes && rawBytes.byteLength > 0
                      ? rawBytes
                      : new TextEncoder().encode(
                          book.chapters
                            .map((c) => `${c.title}\n${c.paragraphs.join("\n")}`)
                            .join("\n\n"),
                        );
                  const txtSource: ByteSource = {
                    size: bytes.byteLength,
                    async read(offset, length) {
                      return bytes.slice(offset, offset + length);
                    },
                  };
                  const w = await encodingPreview(txtSource);
                  setTxtPreviewWindows(w);
                })().catch(() => setTxtPreviewWindows(undefined));
                setDrawer("encoding");
              }}
              className="flex min-h-[44px] items-center justify-between border-0 bg-transparent px-3.5 text-left ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
            >
              <span>文本编码</span>
              <span className="text-[var(--ink-muted)]">
                {(book.txtEncoding ?? "utf-8").toUpperCase()}
              </span>
            </button>
          ) : null}
          {book.sourceKind === "site_anthology" ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false);
                  setDrawer("frontispiece");
                }}
                className="flex min-h-[44px] items-center border-0 bg-transparent px-3.5 text-left ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
              >
                <span>查看扉页</span>
              </button>
              {onOpenCommunityUrl &&
              (chapter.roundEventSlug ?? book.roundEventSlug) &&
              (chapter.trackSlug ?? book.trackSlug) &&
              (chapter.canonicalWorkSlug ?? book.canonicalWorkSlug) ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    const url = reviewUrl({
                      roundEventSlug: (chapter.roundEventSlug ?? book.roundEventSlug)!,
                      trackSlug: (chapter.trackSlug ?? book.trackSlug)!,
                      workSlug: (chapter.canonicalWorkSlug ?? book.canonicalWorkSlug)!,
                    });
                    onOpenCommunityUrl(url, `${chapter.title} · 评议`);
                  }}
                  className="flex min-h-[44px] items-center border-0 bg-transparent px-3.5 text-left ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                >
                  <span>查看对应评议</span>
                </button>
              ) : null}
            </>
          ) : null}
          {(book.sourceKind === "site_anthology" || book.sourceKind === "site_work") &&
          onOpenCommunityUrl &&
          (chapter.canonicalWorkSlug ?? book.canonicalWorkSlug) ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMoreMenuOpen(false);
                const pIdx =
                  selection?.locator.paragraphIndex ?? progress.locator?.paragraphIndex ?? 0;
                const para = chapter.paragraphs[pIdx] ?? "";
                const start = selection?.locator.startUtf16 ?? 0;
                const end = selection?.locator.endUtf16 ?? Math.max(1, Math.min(20, para.length));
                const workSlug = (chapter.canonicalWorkSlug ?? book.canonicalWorkSlug)!;
                const chapterSlug = chapter.canonicalChapterSlug;
                const contentRevision = chapter.contentRevision ?? book.contentRevision ?? 1;
                const url = emptyRoomUrl({
                  workSlug,
                  ...(chapterSlug ? { chapterSlug } : {}),
                  paragraphIndex: pIdx,
                  offsetStart: start,
                  offsetEnd: end,
                  contentRevision,
                  textVersion: 1,
                });
                onOpenCommunityUrl(url, "空房间 · 摘句拼贴");
              }}
              className="flex min-h-[44px] items-center border-0 bg-transparent px-3.5 text-left ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
            >
              <span>发到空房间</span>
            </button>
          ) : null}
          {book.sourceKind !== "reading_book" && onQueueSalonNote ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMoreMenuOpen(false);
                setSalonSeed({
                  quote: "",
                  paragraphIndex: progress.locator?.paragraphIndex ?? 0,
                  startUtf16: 0,
                  endUtf16: 0,
                });
              }}
              className="flex min-h-[44px] items-center border-0 bg-transparent px-3.5 text-left ps-ui-micro text-[var(--zone-salon-ink)] cursor-pointer"
            >
              <span>发到展厅随笔</span>
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMoreMenuOpen(false);
              setDrawer("exlibris");
            }}
            className="flex min-h-[44px] items-center border-0 bg-transparent px-3.5 text-left ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
          >
            <span>读完纪念卡</span>
          </button>
        </div>
      ) : null}

      {/* Running Header (`>= 4.71:1`, 44px touch targets on return controls) */}
      <div
        className="mx-auto flex min-h-[44px] w-full max-w-[720px] items-center justify-between px-5"
        style={{ color: "var(--ps-running-ink)" }}
      >
        <span className="ps-ui-micro truncate">{book.title}</span>
        {jumpStackSize > 0 ? (
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => handleReturnJump()}
              className="inline-flex min-h-[44px] items-center border-0 bg-transparent px-1 ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
            >
              返回原位置
            </button>
            <button
              type="button"
              aria-label="展开最近 3 步跳转位置"
              onClick={() => setJumpMenuOpen((v) => !v)}
              className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--accent-vermilion-ink)] cursor-pointer"
            >
              <Icon name="chevron-down" size={13} />
            </button>
          </div>
        ) : null}
      </div>

      {jumpMenuOpen && jumpEntries.length > 0 ? (
        <div className="mx-auto flex w-full max-w-[720px] justify-end px-5">
          <JumpMemorySlip
            entries={jumpEntries}
            onJump={(entry) => handleReturnJump(entry)}
            onClose={() => setJumpMenuOpen(false)}
          />
        </div>
      ) : null}

      {/* Main Book Content OR Live Native Isolated ReaderHostPort Frame */}
      {isolatedViewActive && canUseIsolatedReader ? (
        <div className="mx-auto flex w-full max-w-[720px] flex-1 flex-col px-4 pb-24">
          <div className="ps-ui-micro pb-2 text-[var(--ink-muted)]">{isolatedStatus}</div>
          <iframe
            ref={isolatedFrameRef}
            title={chapter.title}
            className="min-h-[65dvh] w-full flex-1 border border-[var(--border-hair)] bg-[var(--bg-sheet)]"
          />
          {book.sourceKind === "reading_book" &&
          !hideSharedBubbles &&
          chapterSharedAnnotations.length > 0 ? (
            <section className="mt-4 border-t border-[var(--border-hair)] pt-4">
              <div className="ps-ui-micro mb-3 text-[var(--ink-muted)]">
                本章共享批注（默认显示）
              </div>
              <div className="flex flex-col gap-3">
                {chapterSharedAnnotations.map((note) => (
                  <div
                    key={note.id}
                    className="pl-3"
                    style={{ borderLeft: "2px solid var(--accent-vermilion)" }}
                  >
                    <div className="ps-ui-micro text-[var(--ink-muted)]">
                      {note.author} · {note.timeLabel}
                    </div>
                    <p className="mt-1 mb-0 text-[14px] leading-[1.68] text-[var(--ink-primary)]">
                      {note.body}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      ) : (
        <main
          className="mx-auto flex w-full max-w-[720px] flex-1 flex-col px-5 pb-32"
          onDoubleClick={() => setHudVisible((v) => !v)}
        >
          <ChapterOpener
            ordinalLabel={chapter.ordinalLabel}
            title={chapter.title}
            {...(chapter.epigraph ? { epigraph: chapter.epigraph } : {})}
            bookmarked={isBookmarked}
          />

          {resolvedChapterHtml &&
          (chapter.isFixedLayout ||
            (chapter.paragraphs.length === 0 && resolvedChapterHtml.trim().length > 0)) ? (
            <div
              className="ps-epub-rich-body py-2 text-[var(--ink-primary)] [&_img]:mx-auto [&_img]:my-3 [&_img]:block [&_img]:h-auto [&_img]:max-w-full"
              style={{
                fontFamily: activeFont.cssFamily,
                fontSize: `${opticalSize}px`,
                lineHeight:
                  prefs.spacingPreset === "compact"
                    ? 1.7
                    : prefs.spacingPreset === "relaxed"
                      ? 1.9
                      : 1.8,
              }}
              dangerouslySetInnerHTML={{ __html: resolvedChapterHtml }}
            />
          ) : (
            <div
              className={
                prefs.writingMode === "vertical"
                  ? "ml-auto block h-[340px] w-full overflow-x-auto py-2"
                  : "flex flex-col"
              }
              style={prefs.writingMode === "vertical" ? { writingMode: "vertical-rl" } : undefined}
            >
              {chapter.paragraphs.map((para, idx) => renderParagraph(para, idx))}
              {resolvedChapterHtml && /<img\b/i.test(resolvedChapterHtml) ? (
                <div
                  className="mt-4 [&_img]:mx-auto [&_img]:my-3 [&_img]:block [&_img]:h-auto [&_img]:max-w-full"
                  dangerouslySetInnerHTML={{
                    __html: resolvedChapterHtml.replace(/<(?!img\b)[^>]*>[\s\S]*?<\/[^>]+>/gi, ""),
                  }}
                />
              ) : null}
            </div>
          )}

          {statusNote ? (
            <p role="status" className="ps-ui-micro mt-3 text-[var(--accent-vermilion-ink)]">
              {statusNote}
            </p>
          ) : null}

          <ChapterEndRitual
            isFinalChapter={isFinalChapter}
            isCoReading={book.sourceKind === "reading_book"}
            bubbleCount={chapterSharedAnnotations.length}
            hideSharedBubbles={hideSharedBubbles}
            onToggleHideSharedBubbles={toggleHideSharedBubbles}
            onOpenBubbles={() => setDrawer("notes")}
            {...(!isFinalChapter
              ? { onNextChapter: () => navigateToLocation(chapterIndex + 1, 0, false, true) }
              : {})}
            onOpenExLibris={() => {
              onUpdateProgress({
                ...progress,
                progressPct: 100,
                updatedAt: Date.now(),
              });
              setDrawer("exlibris");
            }}
          />

          {book.sourceKind === "reading_book" &&
          !hideSharedBubbles &&
          chapterSharedAnnotations.length > 0 ? (
            <section className="mb-6 border-t border-[var(--border-hair)] pt-4">
              <div className="ps-ui-micro mb-3 text-[var(--ink-muted)]">
                本章共享批注（默认显示）
              </div>
              <div className="flex flex-col gap-3">
                {chapterSharedAnnotations.map((note) => (
                  <div
                    key={note.id}
                    className="pl-3"
                    style={{ borderLeft: "2px solid var(--accent-vermilion)" }}
                  >
                    <div className="ps-ui-micro text-[var(--ink-muted)]">
                      {note.author} · {note.timeLabel}
                    </div>
                    <p className="mt-1 mb-0 text-[14px] leading-[1.68] text-[var(--ink-primary)]">
                      {note.body}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </main>
      )}

      {/* In-Place Footnote Slip (both DOM footnotes & isolated ReaderHost `footnoteTap.runs`) */}
      {activeFootnote ? (
        <div className="fixed inset-x-0 bottom-[calc(56px+var(--safe-area-bottom))] z-30 mx-auto max-w-[720px]">
          <FootnoteSlip
            label={activeFootnote.label}
            runs={activeFootnote.runs}
            onJumpToOrigin={() => {
              const targetCh = activeFootnote.originChapterIndex;
              const targetPara = activeFootnote.originParagraphIndex;
              setActiveFootnoteId(null);
              navigateToLocation(targetCh, targetPara, true, false);
              setStatusNote("已前往原注位置，可点顶部「返回原位置」回退");
            }}
            onClose={() => setActiveFootnoteId(null)}
          />
        </div>
      ) : null}

      {/* Frameless Selection Dock */}
      {selection ? (
        <div className="fixed inset-x-0 bottom-[calc(12px+var(--safe-area-bottom))] z-40 flex justify-center px-3">
          <SelectionDock
            selectedCharCount={Array.from(selection.quote).length}
            activeColor={activeColor}
            activeStyle={activeStyle}
            isHighlighted={Boolean(editingMarkId)}
            isCoReading={book.sourceKind === "reading_book"}
            onSelectStyle={handleInkStyle}
            onSelectColor={handleInkColor}
            onUndoHighlight={handleUndoHighlight}
            onAction={handleSelectionAction}
            onClose={() => {
              setSelection(null);
              setHasUnsavedEdit(false);
            }}
          />
        </div>
      ) : null}

      {/* Same-Word Occurrence Lookup Panel (`查词`) */}
      {lookupTerm ? (
        <section
          aria-label="本书出场记录"
          className="fixed inset-x-0 bottom-0 z-40 mx-auto flex max-h-[58dvh] w-full max-w-[720px] flex-col border-t border-[var(--border-control)] bg-[var(--bg-sheet)] px-4 pb-4"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          <div className="flex h-[48px] items-center justify-between border-b border-[var(--border-hair)]">
            <div className="flex items-baseline gap-2">
              <span className="font-[family-name:var(--font-display-serif)] text-[18px] text-[var(--ink-primary)]">
                {lookupTerm}
              </span>
              <span className="ps-ui-micro ps-tabular text-[var(--ink-muted)]">
                本书出场记录（共 {occurrences.length} 处）
              </span>
            </div>
            <button
              type="button"
              onClick={() => setLookupTerm(null)}
              aria-label="关闭查词面板"
              className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
            >
              <Icon name="x" size={16} />
            </button>
          </div>
          <div className="ps-drawer-scroll mt-2 flex flex-col divide-y divide-[var(--border-hair)]">
            {occurrences.map((occ, idx) => (
              <button
                key={`${occ.chapterIndex}-${occ.paragraphIndex}-${idx}`}
                type="button"
                onClick={() => {
                  setLookupTerm(null);
                  navigateToLocation(occ.chapterIndex, occ.paragraphIndex, true, false);
                  setStatusNote(`已跳转至「${occ.chapterTitle}」`);
                }}
                className="flex min-h-[56px] flex-col items-start gap-1 border-0 bg-transparent py-2.5 text-left cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <span className="ps-ui-micro text-[var(--ink-secondary)]">
                    {occ.chapterTitle}
                  </span>
                  {occ.isFirst ? (
                    <Stamp variant="dashed" tone="vermilion">
                      首次出场
                    </Stamp>
                  ) : null}
                </div>
                <p className="m-0 line-clamp-2 text-[13.5px] leading-[1.6] text-[var(--ink-primary)]">
                  {occ.excerpt}
                </p>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {/* Bottom Drawers */}
      {drawer === "typography" ? (
        <div className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-[720px]">
          <TypographyDrawer
            isDark={effectiveDark}
            dayPaper={prefs.dayPaper}
            nightPaper={prefs.nightPaper}
            extraDim={prefs.extraDim}
            baseFontSize={prefs.baseFontSize}
            spacingPreset={prefs.spacingPreset}
            fontKey={prefs.fontKey}
            originalStyle={prefs.originalStyle}
            pageMode={prefs.pageMode}
            writingMode={prefs.writingMode}
            twoColumnAllowed={false}
            twoColumnEnabled={prefs.twoColumnEnabled}
            isCoReading={book.sourceKind === "reading_book"}
            hideSharedBubbles={hideSharedBubbles}
            onToggleHideSharedBubbles={toggleHideSharedBubbles}
            oneHandMode={prefs.oneHandMode}
            onToggleOneHandMode={() => onUpdatePrefs({ ...prefs, oneHandMode: !prefs.oneHandMode })}
            marginPreset={prefs.marginPreset}
            onChangeMarginPreset={(marginPreset) => onUpdatePrefs({ ...prefs, marginPreset })}
            onToggleDark={() =>
              applyThemeTransition({ type: "theme", value: effectiveDark ? "light" : "dark" })
            }
            onChangeDayPaper={(dayPaper) =>
              onUpdatePrefs({
                ...prefs,
                dayPaper,
                appearanceRevision: prefs.appearanceRevision + 1,
              })
            }
            onChangeNightPaper={(nightPaper) =>
              onUpdatePrefs({
                ...prefs,
                nightPaper,
                appearanceRevision: prefs.appearanceRevision + 1,
              })
            }
            onChangeExtraDim={(value) => applyThemeTransition({ type: "dim", value })}
            onChangeBaseFontSize={(baseFontSize) =>
              onUpdatePrefs({
                ...prefs,
                baseFontSize,
                appearanceRevision: prefs.appearanceRevision + 1,
              })
            }
            onChangeSpacing={(spacingPreset) =>
              onUpdatePrefs({
                ...prefs,
                spacingPreset,
                appearanceRevision: prefs.appearanceRevision + 1,
              })
            }
            onChangeFont={(fontKey) =>
              onUpdatePrefs({
                ...prefs,
                fontKey,
                appearanceRevision: prefs.appearanceRevision + 1,
              })
            }
            onToggleOriginalStyle={() =>
              onUpdatePrefs({ ...prefs, originalStyle: !prefs.originalStyle })
            }
            onChangePageMode={(pageMode) => onUpdatePrefs({ ...prefs, pageMode })}
            onChangeWritingMode={(writingMode) => onUpdatePrefs({ ...prefs, writingMode })}
            onToggleTwoColumn={() =>
              onUpdatePrefs({ ...prefs, twoColumnEnabled: !prefs.twoColumnEnabled })
            }
            onDismiss={() => setDrawer("none")}
          />
        </div>
      ) : null}

      {drawer === "toc" ? (
        <section
          aria-label="目录与书签"
          data-paper-index={paperIndex}
          className="fixed inset-x-0 bottom-0 z-40 mx-auto flex max-h-[70dvh] w-full max-w-[720px] flex-col bg-[var(--bg-sheet)] px-4 pb-4"
          style={{
            borderTop: "2px solid var(--cover-bg)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          <div className="flex h-[48px] items-center justify-between border-b border-[var(--border-hair)]">
            <div className="flex gap-4">
              {(
                [
                  ["chapters", "目录"],
                  ["bookmarks", `书签 (${progress.bookmarkedChapters.length})`],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTocTab(k)}
                  className="relative min-h-[44px] border-0 bg-transparent ps-ui-micro cursor-pointer"
                  style={{ color: tocTab === k ? "var(--ink-primary)" : "var(--ink-muted)" }}
                >
                  {label}
                  {tocTab === k ? (
                    <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--ink-primary)]" />
                  ) : null}
                </button>
              ))}
            </div>
            <button
              type="button"
              aria-label="关闭目录"
              onClick={() => setDrawer("none")}
              className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
            >
              <Icon name="x" size={16} />
            </button>
          </div>
          <div className="ps-drawer-scroll mt-2 flex flex-col divide-y divide-[var(--row-rule-l3)]">
            {(tocTab === "chapters"
              ? book.chapters.map((c, idx) => ({ c, idx }))
              : progress.bookmarkedChapters
                  .filter((idx) => Boolean(book.chapters[idx]))
                  .map((idx) => ({ c: book.chapters[idx]!, idx }))
            ).map(({ c, idx }) => (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setDrawer("none");
                  navigateToLocation(idx, 0, true, false);
                }}
                className="flex min-h-[48px] items-center justify-between border-0 bg-transparent pl-3 text-left cursor-pointer"
                style={{
                  borderLeft:
                    idx === chapterIndex ? "2px solid var(--ink-primary)" : "2px solid transparent",
                }}
              >
                <span className="truncate font-[family-name:var(--font-body-serif)] text-[15px] text-[var(--ink-primary)]">
                  {c.title}
                </span>
                <span className="ps-tabular font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)]">
                  {idx + 1} / {book.chapters.length}
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {drawer === "notes" ? (
        <section
          aria-label="笔记与本书备忘"
          className="fixed inset-x-0 bottom-0 z-40 mx-auto flex max-h-[72dvh] w-full max-w-[720px] flex-col border-t border-[var(--border-control)] bg-[var(--bg-sheet)]"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          <div className="flex h-[48px] items-center justify-between border-b border-[var(--border-hair)] px-4">
            <span className="font-[family-name:var(--font-display-serif)] text-[16px]">
              {book.sourceKind === "reading_book" ? "批注与备忘" : "笔记与备忘"}（{bookMarks.length}
              ）
            </span>
            <button
              type="button"
              aria-label="关闭笔记抽屉"
              onClick={() => setDrawer("none")}
              className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
            >
              <Icon name="x" size={16} />
            </button>
          </div>
          <PinnedBookMemo
            stableIdentity={book.stableIdentity}
            value={memo}
            onChange={onUpdateMemo}
          />
          <div className="ps-drawer-scroll flex flex-1 flex-col gap-4 p-4">
            {bookMarks.length === 0 ? (
              <p className="ps-ui-micro m-0 text-[var(--ink-muted)]">
                暂无划线笔记，选中正文文字即可划线或写笔记。
              </p>
            ) : (
              bookMarks.map((m) => (
                <div
                  key={m.id}
                  className="flex items-start justify-between gap-3 pl-3"
                  style={{
                    borderLeft: `2px solid ${
                      m.color === "red"
                        ? "var(--mark-red)"
                        : m.color === "green"
                          ? "var(--mark-green)"
                          : m.color === "yellow"
                            ? "var(--mark-yellow)"
                            : "var(--mark-gray)"
                    }`,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setDrawer("none");
                      navigateToLocation(m.chapterIndex, m.paragraphIndex, true, false);
                    }}
                    className="min-w-0 flex-1 border-0 bg-transparent p-0 text-left cursor-pointer"
                  >
                    <div className="font-[family-name:var(--font-marginalia)] text-[13.5px] leading-[1.65] text-[var(--ink-secondary)]">
                      “{m.quote}”
                    </div>
                    {m.note ? (
                      <div className="mt-1 text-[13.5px] text-[var(--ink-primary)]">{m.note}</div>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    aria-label="删除划线"
                    onClick={() => onRemoveMark(m.id)}
                    className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      ) : null}

      {drawer === "search" ? (
        <section
          aria-label="书内搜索"
          className="fixed inset-x-0 bottom-0 z-40 mx-auto flex max-h-[68dvh] w-full max-w-[720px] flex-col border-t border-[var(--border-control)] bg-[var(--bg-sheet)] px-4 pb-4"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          <div className="flex h-[48px] items-center gap-2 border-b border-[var(--ink-primary)]">
            <Icon name="search" size={15} className="text-[var(--ink-muted)]" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索本书正文"
              className="min-h-[44px] flex-1 border-0 bg-transparent text-[14px] text-[var(--ink-primary)] focus:outline-none"
            />
            <button
              type="button"
              aria-label="关闭搜索"
              onClick={() => setDrawer("none")}
              className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
            >
              <Icon name="x" size={16} />
            </button>
          </div>
          <div className="ps-drawer-scroll mt-2 flex flex-col divide-y divide-[var(--border-hair)]">
            {occurrences.map((occ, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  setDrawer("none");
                  navigateToLocation(occ.chapterIndex, occ.paragraphIndex, true, false);
                }}
                className="flex min-h-[52px] flex-col items-start gap-1 border-0 bg-transparent py-2 text-left cursor-pointer"
              >
                <span className="ps-ui-micro text-[var(--ink-muted)]">{occ.chapterTitle}</span>
                <span className="line-clamp-2 text-[13.5px] text-[var(--ink-primary)]">
                  {occ.excerpt}
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {drawer === "encoding" ? (
        <div className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-[720px] p-3">
          <TxtEncodingPreviewSlip
            initialEncoding={
              book.txtEncoding === "big5"
                ? "Big5"
                : book.txtEncoding === "gb18030"
                  ? "GB18030"
                  : book.txtEncoding === "utf-16le"
                    ? "UTF-16"
                    : "UTF-8"
            }
            {...(txtPreviewWindows ? { previewWindows: txtPreviewWindows } : {})}
            onApplyEncoding={(enc) => {
              void redecodeTxtBookFromStoredBytes(
                book,
                enc,
                bookPartition ?? { partition: "personal" },
                bookMarks,
              )
                .then(({ book: nextBook, marks: reboundMarks }) => {
                  onReplaceBook?.(nextBook, reboundMarks);
                  const needsReloc = reboundMarks.filter(
                    (m) => m.anchorState === "needs_relocation",
                  ).length;
                  setStatusNote(
                    needsReloc > 0
                      ? `已切换为 ${enc.toUpperCase()}（${needsReloc} 条待重新定位）`
                      : `已切换为 ${enc.toUpperCase()}（划线已无损重绑）`,
                  );
                })
                .catch((err) => {
                  setStatusNote(
                    err instanceof Error ? `编码切换失败：${err.message}` : "编码切换失败",
                  );
                });
              setDrawer("none");
            }}
            onClose={() => setDrawer("none")}
          />
        </div>
      ) : null}

      {salonSeed !== null && book.sourceKind !== "reading_book" ? (
        <SalonNoteDrawer
          isOnline={typeof navigator !== "undefined" ? navigator.onLine : true}
          {...(salonSeed.quote ? { quoteText: salonSeed.quote } : {})}
          {...((chapter.canonicalWorkSlug ?? book.canonicalWorkSlug)
            ? { linkedWorkSlug: (chapter.canonicalWorkSlug ?? book.canonicalWorkSlug)! }
            : {})}
          {...(chapter.canonicalChapterSlug
            ? { linkedChapterSlug: chapter.canonicalChapterSlug }
            : {})}
          contentRevision={chapter.contentRevision ?? book.contentRevision ?? 1}
          paragraphIndex={salonSeed.paragraphIndex}
          offsetStart={salonSeed.startUtf16}
          offsetEnd={salonSeed.endUtf16}
          availablePenNames={[
            {
              id: "account-default",
              slug: null,
              name: "账号默认身份",
              isAccountDefault: true,
            },
            ...(chapter.creditedAuthorSlugs ?? book.creditedAuthorSlugs ?? [])
              .filter((slug) => ownedAuthorSlugs.includes(slug))
              .map((slug) => ({
                id: `pen:${slug}`,
                slug,
                name: slug,
                isAccountDefault: false,
                creditedForWork: true,
              })),
          ]}
          onSubmit={async (payload) => {
            await onQueueSalonNote?.(payload);
            setSalonSeed(null);
            setStatusNote(
              typeof navigator !== "undefined" && !navigator.onLine
                ? "已加入离线随笔队列 · 联网后发布"
                : "随笔已持久化至发送队列",
            );
          }}
          onClose={() => setSalonSeed(null)}
        />
      ) : null}

      {drawer === "frontispiece" ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="合订卷扉页"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[var(--bg-backdrop)] p-4"
          style={{
            paddingTop: "calc(16px + var(--safe-area-top))",
            paddingBottom: "calc(16px + var(--safe-area-bottom))",
          }}
        >
          <div className="w-full max-w-[780px]">
            <div className="mb-2 flex justify-end">
              <button
                type="button"
                autoFocus
                onClick={() => setDrawer("none")}
                aria-label="关闭扉页"
                className="inline-flex h-[44px] w-[44px] items-center justify-center border border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] cursor-pointer"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
            <AnthologyFrontispiece
              compactLandscape={compactLandscape}
              data={{
                variant:
                  book.zoneAccent === "salon"
                    ? "salon-collection"
                    : book.stableIdentity.includes("10")
                      ? "contest-current"
                      : "event-archive",
                stableIdentity: book.stableIdentity,
                editionNumber: "10",
                periodLabel: "2026 · 破晓季刊合订卷",
                title: book.title,
                editorNote: `${book.author} · 收录 ${book.chapters.length} 篇`,
                tracks: [{ name: "正文收录", count: book.chapters.length }],
                collectedDate: "2026.12.24",
              }}
              onStartReading={() => setDrawer("none")}
              onOpenToc={() => setDrawer("toc")}
            />
          </div>
        </div>
      ) : null}

      {excerptModalQuote ? (
        <ExcerptCardModal
          quote={excerptModalQuote}
          bookTitle={book.title}
          author={book.author}
          onClose={() => setExcerptModalQuote(null)}
        />
      ) : null}

      {nativeFootnoteRuns && !activeFootnote ? (
        <div className="fixed inset-x-0 bottom-[calc(56px+var(--safe-area-bottom))] z-30 mx-auto max-w-[720px]">
          <FootnoteSlip
            label="注释"
            runs={nativeFootnoteRuns}
            onClose={() => setNativeFootnoteRuns(null)}
          />
        </div>
      ) : null}

      {drawer === "exlibris" ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="读完纪念卡"
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[var(--bg-backdrop)] p-4 sm:items-center"
          style={{
            paddingTop: "calc(16px + var(--safe-area-top))",
            paddingBottom: "calc(16px + var(--safe-area-bottom))",
          }}
        >
          <div
            className={
              compactLandscape ? "my-auto w-full max-w-[680px]" : "my-auto w-full max-w-[420px]"
            }
          >
            <div className="mb-2 flex justify-end">
              <button
                type="button"
                autoFocus
                onClick={() => setDrawer("none")}
                aria-label="关闭纪念卡"
                className="inline-flex h-[44px] w-[44px] items-center justify-center border border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] cursor-pointer"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
            <ExLibrisColophonPreview
              compactLandscape={compactLandscape}
              stableIdentity={book.stableIdentity}
              title={book.title}
              author={book.author}
              finishedDate={bookCompletionStats.finishedDate}
              readingDays={bookCompletionStats.readingDays}
              {...(bookCompletionStats.totalDuration
                ? { totalDuration: bookCompletionStats.totalDuration }
                : {})}
              sampleQuote={
                bookMarks[0]?.quote ?? "钟楼刚好敲过六下，远处港口的汽笛拉出一条很细的灰线。"
              }
            />
          </div>
        </div>
      ) : null}

      {/* Bottom 4-Action Reader HUD */}
      {hudVisible && !selection && drawer === "none" && !lookupTerm ? (
        <nav
          aria-label="阅读器工具栏"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border-hair)] bg-[var(--bg-sheet)]"
          style={{ paddingBottom: "var(--safe-area-bottom)" }}
        >
          <div className="mx-auto grid h-[52px] max-w-[720px] grid-cols-4">
            {(
              [
                ["toc", "目录", "list"],
                ["search", "搜索", "search"],
                ["typography", "排版", "type"],
                ["notes", book.sourceKind === "reading_book" ? "批注" : "笔记", "sticky-note"],
              ] as const
            ).map(([key, label, icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setDrawer(key)}
                className="flex min-h-[44px] flex-col items-center justify-center gap-0.5 border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer"
              >
                <Icon name={icon} size={16} />
                <span className="ps-ui-micro text-[11px] leading-none">{label}</span>
              </button>
            ))}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
