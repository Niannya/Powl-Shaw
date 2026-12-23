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
import { changeTheme, createTextLocator, JumpHistory, type TextLocator } from "@powlshaw/contracts";
import {
  buildReadingSurfaceVars,
  ChapterEndRitual,
  ChapterOpener,
  FootnoteSlip,
  JumpMemorySlip,
  PinnedBookMemo,
  SelectionDock,
  TypographyDrawer,
  type JumpMemoryEntry,
} from "@/components/ReaderPrimitives";
import { ExLibrisColophonPreview } from "@/components/RitualPlates";
import { Icon, Stamp } from "@/components/primitives";
import {
  computeOpticalFontSize,
  computePaperIndex,
  deriveEffectiveTheme,
  MOBILE_READING_FONTS,
  type HighlightColor,
  type HighlightStyle,
} from "@/lib/mobile-tokens";
import { hasNativeReader, openNativeReader, PowlShawReaderHost } from "@/native";
import type {
  BookChapter,
  BookProgress,
  ReaderPrefs,
  StoredBook,
  StoredMark,
} from "@/storage/golden-store";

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

function buildSanitizedChapterHtml(chapter: BookChapter): string {
  const paras = chapter.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(chapter.title)}</title><style>body{margin:0;padding:20px;font-family:serif;line-height:1.8}</style></head><body><h1>${escapeHtml(chapter.title)}</h1>${paras}</body></html>`;
}

export function GoldenReaderView({
  book,
  progress,
  marks,
  memo,
  prefs,
  onUpdatePrefs,
  onUpdateProgress,
  onAddOrUpdateMark,
  onRemoveMark,
  onUpdateMemo,
  onExit,
}: Readonly<{
  book: StoredBook;
  progress: BookProgress;
  marks: readonly StoredMark[];
  memo: string;
  prefs: ReaderPrefs;
  onUpdatePrefs: (next: ReaderPrefs) => void;
  onUpdateProgress: (next: BookProgress) => void;
  onAddOrUpdateMark: (mark: StoredMark) => void;
  onRemoveMark: (markId: string) => void;
  onUpdateMemo: (next: string) => void;
  onExit: () => void;
}>) {
  const [hudVisible, setHudVisible] = useState(true);
  const [drawer, setDrawer] = useState<
    "none" | "toc" | "search" | "typography" | "notes" | "exlibris"
  >("none");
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
  const [statusNote, setStatusNote] = useState<string>("");
  const [chapterBubblesOpen, setChapterBubblesOpen] = useState(false);
  const [isolatedViewActive, setIsolatedViewActive] = useState(false);
  const [isolatedStatus, setIsolatedStatus] = useState<string>("");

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

  // Restore persisted TextLocator paragraph viewport on chapter open
  useEffect(() => {
    const pIdx = progress.locator?.paragraphIndex;
    if (pIdx !== undefined && pIdx > 0) {
      const node = paragraphRefs.current.get(pIdx);
      node?.scrollIntoView({ block: "center", behavior: "auto" });
    }
  }, [chapterIndex, progress.locator?.paragraphIndex]);

  // Native isolated ReaderHostPort container session (Plan C preferred, Plan A′ auto-fallback)
  useEffect(() => {
    if (!isolatedViewActive || !hasNativeReader()) return;
    let cancelled = false;
    let closeHandle: (() => void) | undefined;
    setIsolatedStatus("正在启动隔离阅读容器……");

    void (async () => {
      try {
        const chapterFile = `ch_${chapterIndex}.html`;
        await PowlShawReaderHost.stageChapter({
          partition: "personal",
          bookId: book.id,
          path: chapterFile,
          html: buildSanitizedChapterHtml(chapter),
        });
        if (cancelled) return;
        const port = await openNativeReader(
          { partition: "personal", bookId: book.id, plan: "C" },
          isolatedFrameRef.current,
          (ev) => {
            if (ev.type === "opened") setIsolatedStatus(`隔离容器已就绪（${port.session.plan}）`);
            if (ev.type === "error") setIsolatedStatus(`容器提示：${ev.code}`);
          },
        );
        closeHandle = port.close;
        if (cancelled) {
          port.close();
          return;
        }
        port.send({
          type: "open",
          bookId: book.id,
          contentRevision: 1,
          position: {
            spineItemId: chapterFile,
            locator: createTextLocator(chapter.paragraphs[0] ?? "", 0, 0, 0),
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
      } catch (err) {
        if (!cancelled) {
          setIsolatedStatus(err instanceof Error ? err.message : "无法启动原生隔离容器");
        }
      }
    })();

    return () => {
      cancelled = true;
      closeHandle?.();
    };
  }, [
    isolatedViewActive,
    book.id,
    chapter,
    chapterIndex,
    effectiveDark,
    opticalSize,
    prefs.appearanceRevision,
    prefs.dayPaper,
    prefs.nightPaper,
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
    setChapterBubblesOpen(false);
    paragraphRefs.current.get(clampedPara)?.scrollIntoView({ block: "center", behavior: "smooth" });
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
      setDrawer("exlibris");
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
            className="inline-flex min-h-[44px] min-w-[44px] -my-3 items-center justify-center border-0 bg-transparent align-baseline font-[family-name:var(--font-mono)] text-[11px] text-[var(--accent-vermilion-ink)] cursor-pointer"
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
            {hasNativeReader() ? (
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
          </div>
        </header>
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
      {isolatedViewActive && hasNativeReader() ? (
        <div className="mx-auto flex w-full max-w-[720px] flex-1 flex-col px-4 pb-20">
          <div className="ps-ui-micro pb-2 text-[var(--ink-muted)]">{isolatedStatus}</div>
          <iframe
            ref={isolatedFrameRef}
            title={chapter.title}
            className="min-h-[65dvh] w-full flex-1 border border-[var(--border-hair)] bg-[var(--bg-sheet)]"
          />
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

          <div
            className={
              prefs.writingMode === "vertical"
                ? "ml-auto block h-[340px] w-full overflow-x-auto py-2"
                : "flex flex-col"
            }
            style={prefs.writingMode === "vertical" ? { writingMode: "vertical-rl" } : undefined}
          >
            {chapter.paragraphs.map((para, idx) => renderParagraph(para, idx))}
          </div>

          {statusNote ? (
            <p role="status" className="ps-ui-micro mt-3 text-[var(--accent-vermilion-ink)]">
              {statusNote}
            </p>
          ) : null}

          <ChapterEndRitual
            isFinalChapter={isFinalChapter}
            isCoReading={book.sourceKind === "reading_book"}
            bubbleCount={12}
            onOpenBubbles={() => setChapterBubblesOpen((v) => !v)}
            onOpenExLibris={() => {
              onUpdateProgress({
                ...progress,
                progressPct: 100,
                updatedAt: Date.now(),
              });
              setDrawer("exlibris");
            }}
          />

          {chapterBubblesOpen ? (
            <section className="mb-6 border-t border-[var(--border-hair)] pt-4">
              <div className="ps-ui-micro mb-3 text-[var(--ink-muted)]">本章共享批注</div>
              <div className="pl-3" style={{ borderLeft: "2px solid var(--accent-vermilion)" }}>
                <div className="ps-ui-micro text-[var(--ink-muted)]">林晚 · 刚刚</div>
                <p className="mt-1 mb-0 text-[14px] leading-[1.68] text-[var(--ink-primary)]">
                  六点钟声与东石堤薄雾的呼应把全书的节拍稳稳立住了。
                </p>
              </div>
            </section>
          ) : null}

          {!isFinalChapter ? (
            <div className="flex justify-end pb-4">
              <button
                type="button"
                onClick={() => navigateToLocation(chapterIndex + 1, 0, false, true)}
                className="ps-spine-action"
              >
                <span>进入下一章</span>
                <span aria-hidden="true">→</span>
              </button>
            </div>
          ) : null}
        </main>
      )}

      {/* In-Place Footnote Slip */}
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

      {drawer === "exlibris" ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-backdrop)] p-4">
          <div className="w-full max-w-[420px]">
            <div className="mb-2 flex justify-end">
              <button
                type="button"
                onClick={() => setDrawer("none")}
                aria-label="关闭纪念卡"
                className="inline-flex h-[44px] w-[44px] items-center justify-center border border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] cursor-pointer"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
            <ExLibrisColophonPreview
              stableIdentity={book.stableIdentity}
              title={book.title}
              author={book.author}
              finishedDate="2026.12.24"
              readingDays={12}
              totalDuration="6h 42m"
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
