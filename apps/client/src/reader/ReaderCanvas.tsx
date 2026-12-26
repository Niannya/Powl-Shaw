import { readingPercent } from "./reading-progress";
import {
  Fragment,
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
import { Fleuron } from "@/components/primitives";
import { opticalFontSize, type ReadingFontPreset } from "@/lib/v3-tokens";
import type { ReaderChapter, ReaderParagraph, ReaderHighlightMark } from "@/ports/types";
import type { UnifiedReaderViewProps } from "./UnifiedReaderView";
import type { ReaderPosition, ReaderViewport } from "./ReaderNavigation";
import {
  selectMark,
  readSelection,
  nativeClipboardText,
  type PendingSelectionState,
} from "./ReaderSelection";
import { projectMarks, sliceParagraphWithMarks } from "./mark-ranges";
import { columnGap, useMarginBubbles, useReaderLayout } from "./useReaderLayout";
import {
  InlineNote,
  type InlineFootnote,
  segmentInlineFootnotes,
  verifiedFootnotes,
} from "./InlineNote";
import { hasExplicitLineBreaks, useReadingFocus } from "./useReadingFocus";
import { sentenceFrom } from "./last-sentence";
import { inlineGroups, richChapter, type RichParagraph, type TextRange } from "./rich-text";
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
  onPositionChange: () => void;
  onSelect: (selection: PendingSelectionState) => void;
  onImage: (src: string, alt: string) => void;
  onDiscuss: (paragraphs: number[]) => void;
  onNext: () => void;
  onFinish: () => void;
  readingFocusEnabled?: boolean;
  resumeCue?: boolean;
  onOpenFootnote?: ((note: InlineFootnote) => void) | undefined;
};

/** 注音写在属性里、由样式表显示：正文的文字节点不变，划线和续读的偏移也就不变。 */
function InlineText({
  text,
  start,
  end,
  rich,
  cue,
}: {
  text: string;
  start: number;
  end: number;
  rich: RichParagraph | undefined;
  cue: TextRange | undefined;
}) {
  if (!rich && !cue) return text.slice(start, end);
  return inlineGroups(start, end, rich, cue).map((group) => {
    const pieces = group.pieces.map((piece) => {
      const content = text.slice(piece.start, piece.end);
      const className = [
        ...piece.styles.map((style) => `reader-${style}`),
        piece.cue ? "reader-cue" : "",
      ]
        .join(" ")
        .trim();
      return className ? (
        <span key={piece.start} className={className}>
          {content}
        </span>
      ) : (
        content
      );
    });
    const key = group.pieces[0]!.start;
    return group.ruby ? (
      <ruby key={key}>
        {pieces}
        <rt data-rt={group.ruby} />
      </ruby>
    ) : (
      <Fragment key={key}>{pieces}</Fragment>
    );
  });
}

function markStyle(mark: { color: string; style: string }): CSSProperties {
  const color = `var(--ps-mark-${mark.color})`;
  return mark.style === "fill"
    ? {
        backgroundColor: `color-mix(in oklab, ${color} calc(var(--ps-mark-fill-alpha) * 100%), transparent)`,
        borderRadius: 3,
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
  heading,
  rich,
  cue,
  marks,
  focused,
  onSelect,
  onImage,
  readingFocusEnabled,
  onFocusParagraph,
  onOpenFootnote,
  onFootnoteOpenChange,
}: Pick<CanvasProps, "onSelect" | "onImage"> & {
  para: ReaderParagraph;
  heading: boolean;
  rich: RichParagraph | undefined;
  cue: TextRange | undefined;
  marks: readonly ReaderHighlightMark[];
  focused: boolean;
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
  const level = heading ? 1 : (rich?.level ?? 0);
  const Line = level ? (`h${level}` as "h1") : "p";
  const image = para.imageUrl;
  const noIndent = hasExplicitLineBreaks(para);
  const renderSliceText = (slice: (typeof slices)[number], start: number, end: number) => {
    const text = (
      <InlineText
        key={`${slice.start}-${start}-${end}`}
        text={para.text}
        start={start}
        end={end}
        rich={rich}
        cue={cue}
      />
    );
    const primary = slice.primary;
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
      data-no-indent={noIndent || undefined}
      data-poetry={noIndent || undefined}
      data-quoted={rich?.quoted || undefined}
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
      <Line
        className={
          heading ? "reader-chapter-title" : level ? "reader-subhead ps-prose" : "ps-prose"
        }
      >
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
      </Line>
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
      setScrolled(extent > 0 ? Math.min(1, Math.max(0, offset / extent)) : 0);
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
  const fraction = paged ? layout.page / layout.total : scrolled;
  const overallPercent = readingPercent(
    ordinal,
    reader.chapters.length,
    fraction,
    reader.book.isFinished,
  );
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
  chapter,
  ordinal,
  position,
  viewport,
  onPositionChange,
  activeFont,
  hudVisible,
  onProgress,
  onSelect,
  onImage,
  onDiscuss,
  onNext,
  onFinish,
  readingFocusEnabled = false,
  resumeCue = false,
  onOpenFootnote,
}: CanvasProps) {
  const { prefs, book, chapters } = reader;
  const next = chapters[ordinal + 1];
  const isLastChapter = !next;
  const bodyFont = prefs.usePublisherStyles ? "var(--font-body-serif)" : activeFont.cssFamily;
  const fontFamily =
    prefs.writingDirection === "vertical-rl" ? `"PS Vertical Punct", ${bodyFont}` : bodyFont;
  const fontSize = opticalFontSize(
    prefs.fontSizePx,
    prefs.usePublisherStyles ? 1 : activeFont.opticalScale,
  );
  const { frame, track, paged, vertical, layout, focus } = useReaderLayout({
    prefs,
    position,
    chapter,
    viewport,
    onPositionChange,
    typography: `${fontFamily}:${fontSize}:${readingFocusEnabled ? "focus" : "plain"}`,
  });
  const [footnoteOpen, setFootnoteOpen] = useState(false);
  const readingFocus = useReadingFocus({
    frame,
    track,
    enabled: readingFocusEnabled,
    vertical,
    frozen: footnoteOpen,
  });
  const activeFocus = readingFocusEnabled ? readingFocus.activeParagraph : focus;
  const marks = useMemo(() => projectMarks(chapter, reader.marks), [chapter, reader.marks]);
  const grouped = useMemo(() => {
    const map = new Map<number, ReaderHighlightMark[]>();
    for (const m of marks) {
      const group = map.get(m.paragraphIndex) ?? [];
      group.push(m);
      map.set(m.paragraphIndex, group);
    }
    return map;
  }, [marks]);
  // TXT chapter splitting keeps the heading as a real paragraph. Render that
  // paragraph in place so its selection, notes and search offsets stay valid.
  const first = chapter.paragraphs[0];
  const heading =
    first &&
    !first.imageUrl &&
    !first.hasHeimu &&
    chapter.title.trim() &&
    first.text.trim() === chapter.title.trim()
      ? first
      : undefined;
  const rich = useMemo(() => richChapter(chapter), [chapter]);
  const cue = useMemo(() => {
    const { resumed, paragraphIndex, startUtf16 = 0 } = position;
    if (!resumeCue || !resumed || (!paragraphIndex && !startUtf16)) return undefined;
    const para = chapter.paragraphs.find((p) => p.index === paragraphIndex);
    const range = para && !para.hasHeimu ? sentenceFrom(para.text, startUtf16) : null;
    return range && para ? { index: para.index, range } : undefined;
  }, [chapter, position, resumeCue]);
  // A progress update should not rebuild every paragraph in a long chapter.
  const paragraphs = useMemo(
    () =>
      chapter.paragraphs.map((para) => (
        <Paragraph
          key={para.id}
          para={para}
          heading={para === heading}
          rich={rich?.get(para.index)}
          cue={cue?.index === para.index ? cue.range : undefined}
          marks={grouped.get(para.index) ?? noMarks}
          focused={activeFocus === para.index}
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
      heading,
      rich,
      cue,
      grouped,
      activeFocus,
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
            data-turn-mode={paged ? prefs.pageTurnMode : undefined}
            data-reading-focus={readingFocusEnabled || undefined}
            className={paged ? "reader-track ps-reader-paginated-track" : "reader-track"}
            style={{
              fontFamily,
              lineHeight: prefs.lineHeight,
              ...(paged
                ? {
                    transform: `translate3d(calc(${-layout.page * layout.stride}px + var(--reader-drag, 0px)), 0, 0)`,
                  }
                : {}),
            }}
          >
            {!heading && <h1 className="reader-chapter-title">{chapter.title || book.title}</h1>}
            {paragraphs}
            <footer className="reader-finis" inert={paged && layout.page + 1 < layout.total}>
              <Fleuron variant={isLastChapter ? "eclipse-phases" : "cjk-rings"} />
              <button type="button" onClick={isLastChapter ? onFinish : onNext}>
                {isLastChapter ? "生成 3:4 读完藏书票" : `下一章 · ${next.title} →`}
              </button>
            </footer>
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
