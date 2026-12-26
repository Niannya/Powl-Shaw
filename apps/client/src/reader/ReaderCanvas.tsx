import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { ReaderFilament } from "./ReaderHud";
import { opticalFontSize, type ReadingFontPreset } from "@/lib/v3-tokens";
import type { ReaderChapter, ReaderParagraph, ReaderHighlightMark } from "@/ports/types";
import type { UnifiedReaderViewProps } from "./UnifiedReaderView";
import type { ReaderPosition, ReaderViewport } from "./ReaderNavigation";
import {
  selectMark,
  sliceParagraphWithMarks,
  readSelection,
  markMatchesParagraph,
  nativeClipboardText,
  type PendingSelectionState,
} from "./ReaderSelection";
import { columnGap, useMarginBubbles, useReaderLayout } from "./useReaderLayout";
import {
  InlineNote,
  type InlineFootnote,
  segmentInlineFootnotes,
  verifiedFootnotes,
} from "./InlineNote";
import { hasExplicitLineBreaks, useReadingFocus } from "./useReadingFocus";
import "./inline-reading.css";

type CanvasProps = {
  reader: UnifiedReaderViewProps;
  chapter: ReaderChapter;
  ordinal: number;
  position: ReaderPosition;
  activeFont: ReadingFontPreset;
  hudVisible: boolean;
  onProgress?: ((percent: number) => void) | undefined;
  viewport: Ref<ReaderViewport>;
  onSelect: (selection: PendingSelectionState) => void;
  onImage: (src: string, alt: string) => void;
  onDiscuss: (paragraphs: number[]) => void;
  onNext: () => void;
  onFinish: () => void;
  readingFocusEnabled?: boolean;
  onOpenFootnote?: ((note: InlineFootnote) => void) | undefined;
};

export function hasReadableContent(chapter: ReaderChapter) {
  return chapter.paragraphs.some((p) => p.text.trim() || p.imageUrl);
}

export function withDisplayParagraphs(chapter: ReaderChapter): ReaderChapter {
  if (chapter.paragraphs.length || (!chapter.html && !chapter.imageUrl)) return chapter;

  // Share one paragraph list with jumps, selections and bookmarks without parsing
  // every HTML-only chapter before the first page can paint.
  let cached: readonly ReaderParagraph[] | undefined;
  return {
    ...chapter,
    get paragraphs() {
      return (cached ??= extractParagraphs(chapter));
    },
  };
}

function extractParagraphs(chapter: ReaderChapter): readonly ReaderParagraph[] {
  const paragraphs: ReaderParagraph[] = [];
  if (chapter.html?.trim()) {
    // Keep imported markup inert. Only plain text reaches the reading surface.
    const template = document.createElement("template");
    template.innerHTML = chapter.html;
    const content = template.content;
    for (const node of content.querySelectorAll("script, style, title, noscript, template")) {
      node.remove();
    }
    for (const block of content.querySelectorAll(
      "p, div, section, article, blockquote, pre, li, h1, h2, h3, h4, h5, h6, td, th, br, hr",
    )) {
      block.before("\n");
      block.after("\n");
    }
    for (const line of (content.textContent ?? "").split(/\r?\n/)) {
      const text = line.trim();
      if (!text) continue;
      const index = paragraphs.length;
      paragraphs.push({ index, id: `${chapter.key}-html-${index}`, text });
    }
  }
  if (!paragraphs.length && chapter.imageUrl) {
    paragraphs.push({ index: 0, id: `${chapter.key}-image`, text: "", imageUrl: chapter.imageUrl });
  }
  return paragraphs;
}

function markStyle(mark: ReaderHighlightMark): CSSProperties {
  const color = `var(--ps-mark-${mark.color})`;
  return mark.style === "fill"
    ? {
        backgroundColor: `color-mix(in oklab, ${color} calc(var(--ps-mark-fill-alpha) * 100%), transparent)`,
        borderRadius: 2,
      }
    : {
        backgroundColor: "transparent",
        textDecorationLine: "underline",
        textDecorationColor: color,
        textDecorationStyle: mark.style === "wave" ? "wavy" : "solid",
        textUnderlineOffset: "4px",
        textDecorationThickness: "1.5px",
      };
}

const Paragraph = memo(function Paragraph({
  para,
  marks,
  focused,
  jumpFocused,
  onSelect,
  onImage,
  readingFocusEnabled,
  onFocusParagraph,
  onOpenFootnote,
  onFootnoteOpenChange,
}: Pick<CanvasProps, "onSelect" | "onImage"> & {
  para: ReaderParagraph;
  marks: readonly ReaderHighlightMark[];
  focused: boolean;
  jumpFocused: boolean;
  readingFocusEnabled: boolean;
  onFocusParagraph: (index: number) => void;
  onOpenFootnote?: ((note: InlineFootnote) => void) | undefined;
  onFootnoteOpenChange: (open: boolean) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const noteId = useId();
  const anchors = useMemo(() => new Map<string, HTMLElement>(), []);
  const slices = useMemo(() => sliceParagraphWithMarks(para.text, marks), [para.text, marks]);
  const hidden = para.hasHeimu && !revealed;
  const { segments, fallback } = useMemo(
    () =>
      segmentInlineFootnotes(
        para.text,
        hidden ? [] : verifiedFootnotes(para.text, para.footnotes ?? []),
      ),
    [hidden, para.footnotes, para.text],
  );
  const image = para.imageUrl;
  const noIndent = hasExplicitLineBreaks(para);
  const renderSliceText = (slice: (typeof slices)[number], start: number, end: number) => {
    const text = slice.text.slice(start - slice.start, end - slice.start);
    const primary = slice.marks[0];
    if (!primary) return text;
    return (
      <mark
        key={`${slice.start}-${start}-${end}`}
        style={markStyle(primary)}
        data-reader-interactive="true"
        onClick={(event) => {
          event.stopPropagation();
          if (event.currentTarget.closest(".inline-note-anchor")) return;
          if (!window.getSelection()?.toString())
            onSelect(selectMark(event.currentTarget.getBoundingClientRect(), slice.marks));
        }}
      >
        {text}
      </mark>
    );
  };
  const anchored = new Set<InlineFootnote>();
  let sliceIndex = 0;
  const sourceContent = hidden
    ? para.text
    : segments.map(({ start, end, notes }) => {
        const parts: ReactNode[] = [];
        while (sliceIndex < slices.length) {
          const slice = slices[sliceIndex]!;
          parts.push(
            renderSliceText(slice, Math.max(start, slice.start), Math.min(end, slice.end)),
          );
          if (slice.end > end) break;
          sliceIndex++;
          if (slice.end === end) break;
        }
        const note = notes[0];
        if (!note) return parts;
        anchored.add(note);
        return (
          <label
            key={start}
            htmlFor={`${noteId}-${note.id}`}
            className="inline-note-anchor"
            data-reader-interactive="true"
            ref={(node) => {
              if (node) anchors.set(note.id, node);
              else anchors.delete(note.id);
            }}
            onClick={(event) => {
              event.stopPropagation();
              if (window.getSelection()?.toString()) event.preventDefault();
            }}
          >
            {parts}
          </label>
        );
      });
  return (
    <section
      className="reader-paragraph"
      data-focused={focused || undefined}
      data-jump-focus={jumpFocused || undefined}
      data-no-indent={noIndent || undefined}
      data-poetry={noIndent || undefined}
      onPointerDown={() => {
        if (readingFocusEnabled) onFocusParagraph(para.index);
      }}
    >
      {image && (
        <button
          type="button"
          className="reader-figure"
          aria-label={para.imageAlt || "查看插图"}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            onImage(image, para.imageAlt ?? "");
          }}
        >
          <img src={image} alt={para.imageAlt ?? ""} />
        </button>
      )}
      <p className="ps-prose">
        <span
          {...(para.hasHeimu
            ? {
                className: "ps-heimu",
                role: "button",
                tabIndex: 0,
                "data-revealed": revealed,
                "aria-label": revealed ? "隐藏黑幕" : "揭开黑幕",
                onClick: () => {
                  if (!window.getSelection()?.toString()) setRevealed(!revealed);
                },
                onKeyDown: (e: React.KeyboardEvent) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setRevealed(!revealed);
                  }
                },
              }
            : {})}
        >
          <span data-para-index={para.index}>{sourceContent}</span>
        </span>
        {!hidden &&
          [...anchored, ...fallback].map((note) => (
            <InlineNote
              key={note.id}
              triggerId={`${noteId}-${note.id}`}
              note={note}
              anchor={anchored.has(note) ? () => anchors.get(note.id) ?? null : undefined}
              onOpen={onOpenFootnote}
              onOpenChange={onFootnoteOpenChange}
            />
          ))}
      </p>
    </section>
  );
});

const noMarks: readonly ReaderHighlightMark[] = [];

function formatRunningTime(date: Date) {
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function RunningClock() {
  const [time, setTime] = useState(() => formatRunningTime(new Date()));

  useEffect(() => {
    let timer: number | undefined;
    const clearTimer = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
    };
    const schedule = () => {
      clearTimer();
      if (document.hidden) return;
      const delay = 60_000 - (Date.now() % 60_000) + 1;
      timer = window.setTimeout(() => {
        setTime(formatRunningTime(new Date()));
        schedule();
      }, delay);
    };
    const handleVisibility = () => {
      clearTimer();
      if (!document.hidden) {
        setTime(formatRunningTime(new Date()));
        schedule();
      }
    };
    schedule();
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      clearTimer();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  return <span className="ps-tabular">{time}</span>;
}

function sanitizedSelectionText(track: HTMLElement, selection: Selection | null) {
  if (!selection || selection.rangeCount === 0) return null;
  const ranges = Array.from({ length: selection.rangeCount }, (_, index) =>
    selection.getRangeAt(index),
  );
  const hiddenSpans = track.querySelectorAll<HTMLElement>('.ps-heimu:not([data-revealed="true"])');
  const hasHidden = ranges.some((range) =>
    Array.from(hiddenSpans).some((span) => {
      try {
        return range.intersectsNode(span);
      } catch {
        return false;
      }
    }),
  );
  if (!hasHidden) return null;
  const walker = document.createTreeWalker(track, NodeFilter.SHOW_TEXT);
  const output: string[] = [];
  let paragraph: string | null = null;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const textNode = node as Text;
    const matchingRanges = ranges.filter((range) => {
      try {
        return range.intersectsNode(textNode);
      } catch {
        return false;
      }
    });
    if (!matchingRanges.length) continue;
    if (textNode.parentElement?.closest('.ps-heimu:not([data-revealed="true"])')) continue;
    const length = textNode.data.length;
    const intervals = matchingRanges
      .map(
        (range) =>
          [
            range.startContainer === textNode ? range.startOffset : 0,
            range.endContainer === textNode ? range.endOffset : length,
          ] as const,
      )
      .map(([start, end]) => [Math.max(0, start), Math.min(length, end)] as const)
      .filter(([start, end]) => end > start)
      .sort(([a], [b]) => a - b);
    if (!intervals.length) continue;
    const selected = intervals.map(([start, end]) => textNode.data.slice(start, end)).join("");
    if (!selected) continue;
    const currentParagraph =
      textNode.parentElement?.closest("[data-para-index]")?.getAttribute("data-para-index") ?? null;
    if (output.length && currentParagraph !== paragraph) output.push("\n");
    output.push(selected);
    paragraph = currentParagraph;
  }
  return output.join("");
}

// Keep scroll updates local to the running header while the toolbar is out of sight.
function RunningHeader({
  frame,
  paged,
  vertical,
  layout,
  ordinal,
  chapter,
  reader,
  hudVisible,
  onProgress,
}: Pick<CanvasProps, "reader" | "ordinal" | "chapter" | "hudVisible" | "onProgress"> &
  Pick<ReturnType<typeof useReaderLayout>, "frame" | "paged" | "vertical" | "layout">) {
  const [scrolled, setScrolled] = useState(0);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el || paged) return;
    const update = () => {
      const extent = vertical ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
      const offset = vertical ? -el.scrollLeft : el.scrollTop;
      setScrolled(extent > 0 ? Math.min(1, Math.max(0, offset / extent)) : 1);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [frame, paged, vertical, layout]);
  const fraction = paged ? (layout.page + 1) / layout.total : scrolled;
  const overallPercent = (100 * (ordinal + fraction)) / reader.chapters.length;
  useLayoutEffect(() => {
    if (hudVisible) onProgress?.(overallPercent);
  }, [onProgress, hudVisible, overallPercent]);
  return (
    <>
      {reader.prefs.showHeaderFooterMeta && (
        <div className="reader-running ps-ui-label" aria-hidden={hudVisible}>
          <span className="truncate">{chapter.title}</span>
          <span className="ps-tabular">{Math.round(overallPercent)}%</span>
        </div>
      )}
      {!paged && !hudVisible && <ReaderFilament quiet overallPercent={overallPercent} />}
    </>
  );
}

export function ReaderCanvas({
  reader,
  chapter: sourceChapter,
  ordinal,
  position,
  viewport,
  activeFont,
  hudVisible,
  onProgress,
  onSelect,
  onImage,
  onDiscuss,
  onNext,
  onFinish,
  readingFocusEnabled = false,
  onOpenFootnote,
}: CanvasProps) {
  const { prefs, book, chapters } = reader;
  const chapter = useMemo(() => withDisplayParagraphs(sourceChapter), [sourceChapter]);
  const readable = hasReadableContent(chapter);
  const next = chapters[ordinal + 1];
  const isLastChapter = !next;
  const fontFamily = prefs.usePublisherStyles ? "var(--font-body-serif)" : activeFont.cssFamily;
  const fontSize = opticalFontSize(
    prefs.fontSizePx,
    prefs.usePublisherStyles ? 1 : activeFont.opticalScale,
  );
  const { frame, track, paged, vertical, layout, jumpFocus } = useReaderLayout({
    prefs,
    position,
    chapter,
    viewport,
    typography: `${fontFamily}:${fontSize}`,
  });
  const [footnoteOpen, setFootnoteOpen] = useState(false);
  const readingFocus = useReadingFocus({
    frame,
    track,
    enabled: readingFocusEnabled,
    vertical,
    frozen: footnoteOpen,
  });
  const activeFocus = readingFocusEnabled ? readingFocus.activeParagraph : null;
  const marks = useMemo(() => {
    const paragraphs = new Map(chapter.paragraphs.map((p) => [p.index, p]));
    return reader.marks.filter((mark) => {
      const para = paragraphs.get(mark.paragraphIndex);
      return para && markMatchesParagraph(mark, chapter, para);
    });
  }, [reader.marks, chapter]);
  const grouped = useMemo(() => {
    const map = new Map<number, ReaderHighlightMark[]>();
    for (const m of marks) {
      const group = map.get(m.paragraphIndex) ?? [];
      group.push(m);
      map.set(m.paragraphIndex, group);
    }
    return map;
  }, [marks]);
  // A progress update should not rebuild every paragraph in a long chapter.
  const paragraphs = useMemo(
    () =>
      chapter.paragraphs.map((para) => (
        <Paragraph
          key={para.id}
          para={para}
          marks={grouped.get(para.index) ?? noMarks}
          focused={activeFocus === para.index}
          jumpFocused={jumpFocus === para.index}
          onSelect={onSelect}
          onImage={onImage}
          readingFocusEnabled={readingFocusEnabled}
          onFocusParagraph={readingFocus.focusParagraph}
          onOpenFootnote={onOpenFootnote}
          onFootnoteOpenChange={setFootnoteOpen}
        />
      )),
    [
      chapter.paragraphs,
      grouped,
      activeFocus,
      jumpFocus,
      onSelect,
      onImage,
      readingFocusEnabled,
      readingFocus.focusParagraph,
      onOpenFootnote,
    ],
  );

  const bubbles = useMemo(
    () =>
      book.origin === "coreading" && !book.hideAnnotations
        ? reader.coReadingBubbles.filter(
            (b) =>
              b.chapterIndex === chapter.index &&
              b.visibility === "public" &&
              b.paragraphIndex >= 0,
          )
        : [],
    [reader.coReadingBubbles, book.hideAnnotations, book.origin, chapter.index],
  );
  const clusters = useMarginBubbles(frame, bubbles, layout, vertical, paged);

  useEffect(() => {
    let timer = 0;
    const inspectSelection = () => {
      if (!track.current) return;
      const selection = readSelection(track.current, chapter, marks);
      if (selection) onSelect(selection);
    };
    const change = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        inspectSelection();
      }, 160);
    };
    const settle = () => {
      clearTimeout(timer);
      timer = window.setTimeout(inspectSelection, 0);
    };
    const element = track.current;
    document.addEventListener("selectionchange", change);
    element?.addEventListener("pointerup", settle);
    element?.addEventListener("mouseup", settle);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", change);
      element?.removeEventListener("pointerup", settle);
      element?.removeEventListener("mouseup", settle);
    };
  }, [chapter, marks, onSelect, track]);

  const margin = { compact: 18, standard: 26, wide: 40 }[prefs.marginPreset];
  const tx = Number.isFinite(layout.page * layout.stride) ? -layout.page * layout.stride : 0;
  const style = {
    "--reader-margin": `${margin}px`,
    "--reader-edge": bubbles.length && !vertical ? "44px" : "0px",
    "--reader-gap": `${columnGap}px`,
    "--ps-reader-font": fontFamily,
    fontSize,
  } as CSSProperties;
  return (
    <div
      className="reader-canvas"
      data-reader-book={book.id}
      data-reader-chapter={chapter.index}
      style={style}
      onCopy={(event) => {
        if (!track.current) return;
        const text = nativeClipboardText(track.current, chapter);
        const sanitized = sanitizedSelectionText(track.current, window.getSelection());
        if (text === null && sanitized === null) return;
        event.preventDefault();
        event.clipboardData.setData("text/plain", sanitized ?? text ?? "");
      }}
    >
      <RunningHeader
        frame={frame}
        paged={paged}
        vertical={vertical}
        layout={layout}
        ordinal={ordinal}
        chapter={chapter}
        reader={reader}
        hudVisible={hudVisible}
        onProgress={onProgress}
      />
      <div
        ref={frame}
        className="reader-frame ps-no-scrollbar"
        data-mode={paged ? "paged" : vertical ? "vertical" : "scroll"}
      >
        <div className="reader-measure">
          <article
            ref={track}
            data-turn-mode={paged ? (layout.animateTurn ? prefs.pageTurnMode : "none") : undefined}
            data-reading-focus={readingFocusEnabled || undefined}
            className={paged ? "reader-track ps-reader-paginated-track" : "reader-track"}
            style={{
              fontFamily,
              lineHeight: prefs.lineHeight,
              ...(paged
                ? {
                    transform: `translate3d(calc(${tx}px + var(--reader-drag, 0px)), 0, 0)`,
                  }
                : {}),
            }}
          >
            <h1 className="reader-chapter-title">{chapter.title || book.title}</h1>
            {readable ? (
              <>
                {paragraphs}
                <footer className="reader-finis" inert={paged && layout.page + 1 < layout.total}>
                  <button type="button" onClick={isLastChapter ? onFinish : onNext}>
                    {isLastChapter ? "生成 3:4 读完藏书票" : `下一章 · ${next.title} →`}
                  </button>
                </footer>
              </>
            ) : (
              <div className="reader-finis">
                <p role="status">本章无正文内容</p>
                {next && (
                  <button type="button" onClick={onNext}>
                    前往下一章
                  </button>
                )}
              </div>
            )}
          </article>
        </div>
      </div>
      {layout.spread && <div className="reader-gutter" aria-hidden="true" />}
      {clusters.map((cluster) => (
        <button
          key={cluster.dots.map((d) => d.paragraphIndex).join("-")}
          type="button"
          className="reader-bubble"
          style={{ left: cluster.x - 22, top: cluster.y - 22 }}
          aria-label={`查看 ${cluster.count} 条段落批注`}
          onClick={() => onDiscuss(cluster.dots.map((dot) => dot.paragraphIndex))}
        >
          <span>{cluster.label}</span>
        </button>
      ))}
      {prefs.showHeaderFooterMeta &&
        (layout.spread ? (
          <div
            className="reader-running reader-folio reader-leaves ps-ui-label"
            aria-hidden={hudVisible}
          >
            <span aria-label={`左页 ${layout.page * 2 + 1}`}>
              左页 <bdi className="ps-tabular">{layout.page * 2 + 1}</bdi>
            </span>
            {layout.page * 2 + 2 <= layout.leaves && (
              <span aria-label={`右页 ${layout.page * 2 + 2}`}>
                右页 <bdi className="ps-tabular">{layout.page * 2 + 2}</bdi>
              </span>
            )}
          </div>
        ) : (
          <div className="reader-running reader-folio ps-ui-label" aria-hidden={hudVisible}>
            <span>
              第 {ordinal + 1} / {chapters.length} 章
            </span>
            {paged && (
              <span className="ps-tabular">
                {layout.page + 1} / {layout.total} 页
              </span>
            )}
            <RunningClock />
          </div>
        ))}
    </div>
  );
}
