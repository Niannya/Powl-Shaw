import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Icon } from "@/components/primitives";
import type { ReaderViewport } from "./ReaderNavigation";
import type { UnifiedReaderViewProps } from "./UnifiedReaderView";
import { ComicThumbnail } from "./ReaderComicView";
import type { ReadingRestMinutes } from "./readingClock";

export type ReaderDrawerKind = "toc" | "search" | "typography" | "notes" | "encoding";

const graphemes =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

// Both destinations count UTF-16 units. Older readers iterate by code point.
export function excerptPrefix(text: string, limit: number) {
  if (text.length <= limit) return text;
  let end = 0;
  for (const part of graphemes?.segment(text) ?? text) {
    const length = typeof part === "string" ? part.length : part.segment.length;
    if (end + length > limit) break;
    end += length;
  }
  return text.slice(0, end);
}

const hudEdges =
  "[&_button]:rounded-[2px]! [&_.reader-float]:rounded-[2px]! [&_select]:rounded-[2px]!";

export function bookmarkAtPosition(
  { bookmarks, book }: Pick<UnifiedReaderViewProps, "bookmarks" | "book">,
  chapterIndex: number,
  paragraphIndex: number | undefined,
) {
  // Native storage maps legacy chapter bookmarks and comic pages to paragraph zero.
  const paragraph = Math.max(0, paragraphIndex ?? 0);
  return bookmarks.find(
    (b) =>
      b.bookId === book.id &&
      b.chapterIndex === chapterIndex &&
      (b.paragraphIndex ?? 0) === paragraph,
  );
}

interface HudProps {
  reader: UnifiedReaderViewProps;
  viewport: RefObject<ReaderViewport | null>;
  ordinal: number;
  comic: boolean;
  comicGroup?: (page: number) => readonly number[];
  overallPercent?: number;
  menuOpen: boolean;
  setMenu: (open: boolean) => void;
  restMinutes: ReadingRestMinutes;
  setRestMinutes: (minutes: ReadingRestMinutes) => void;
  openDrawer: (kind: ReaderDrawerKind) => void;
  openMemo: () => void;
  openFinis: () => void;
  backTitle: string | undefined;
  goBack: () => void;
  leave: () => void;
  bookmark: () => void;
  jump: (chapterIndex: number) => void;
  step: (delta: -1 | 1) => void;
  canStep: [boolean, boolean];
}

function ReaderScrubber({
  reader,
  ordinal,
  comic,
  comicGroup,
  jump,
  step,
  canStep,
}: Pick<HudProps, "reader" | "ordinal" | "comic" | "comicGroup" | "jump" | "step" | "canStep">) {
  const [preview, setPreview] = useState<number | null>(null);
  const pointer = useRef<number | null>(null);
  const { chapters } = reader;
  const last = chapters.length - 1;
  const value = Math.min(last, preview ?? ordinal);
  const pct = last > 0 ? (100 * value) / last : 0;
  const chapter = chapters[value]!;
  const group = comic && comicGroup ? comicGroup(value) : [value];
  const pageLabel =
    group.length > 1
      ? `第 ${Math.min(...group) + 1}–${Math.max(...group) + 1} 页`
      : `第 ${value + 1} 页`;
  const cancel = () => {
    pointer.current = null;
    setPreview(null);
  };
  const commit = () => {
    if (preview !== null && value !== ordinal) jump(chapter.index);
    cancel();
  };
  return (
    <div className="reader-scrubber">
      {preview !== null && (
        <output className="reader-float reader-preview">
          {comic ? (
            <>
              <ComicThumbnail key={group[0]} pages={chapters} group={group} />
              <span className="ps-tabular">{pageLabel}</span>
            </>
          ) : (
            <>
              <span className="ps-tabular">
                {value + 1} / {chapters.length}
              </span>
              <span className="truncate">{chapter.title}</span>
            </>
          )}
        </output>
      )}
      <button
        type="button"
        className="reader-scrubber-step"
        disabled={!canStep[0]}
        onClick={() => step(-1)}
      >
        {comic ? "上一页" : "上一章"}
      </button>
      <input
        type="range"
        className="ps-range min-w-[44px] flex-1"
        min={0}
        max={last}
        value={value}
        disabled={!last}
        aria-label={comic ? "漫画进度" : "章节进度"}
        aria-valuetext={comic ? pageLabel : chapter.title}
        style={{ "--range-pct": `${pct}%` } as CSSProperties}
        onChange={(event) => setPreview(event.currentTarget.valueAsNumber)}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          pointer.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          setPreview(ordinal);
        }}
        onPointerUp={(event) => {
          if (pointer.current === event.pointerId) commit();
        }}
        onKeyUp={() => {
          if (pointer.current === null) commit();
        }}
        onBlur={() => (pointer.current === null ? commit() : cancel())}
        onPointerCancel={cancel}
      />
      <button
        type="button"
        className="reader-scrubber-step"
        disabled={!canStep[1]}
        onClick={() => step(1)}
      >
        {comic ? "下一页" : "下一章"}
      </button>
    </div>
  );
}

export function ReaderFilament({
  overallPercent = 0,
  quiet = false,
}: {
  overallPercent?: number;
  quiet?: boolean;
}) {
  const value = Math.max(0, Math.min(100, overallPercent));
  return (
    <div
      className="reader-filament"
      data-quiet={quiet || undefined}
      role="progressbar"
      aria-label="全书阅读进度"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Number(value.toFixed(1))}
      style={{ transform: `scaleX(${value / 100})` }}
    />
  );
}

export function ReaderHud(props: HudProps) {
  const {
    reader,
    ordinal,
    comic,
    menuOpen,
    setMenu,
    openDrawer,
    openMemo,
    openFinis,
    backTitle,
    goBack,
    leave,
    bookmark,
  } = props;
  const {
    book,
    chapters,
    prefs,
    onUpdatePrefs,
    onToggleHideAnnotations,
    onShareExcerptToCircle,
    onSendExcerptToSalon,
  } = reader;
  const chapter = chapters[ordinal]!;
  const isCoReading = book.origin === "coreading";
  const showChapterSubtitle = chapter.title.trim() !== book.title.trim();
  const { viewport, overallPercent } = props;
  const [paragraphIndex, setParagraphIndex] = useState<number>();
  useLayoutEffect(() => {
    if (!reader.bookmarks.some((b) => b.chapterIndex === chapter.index)) return;
    setParagraphIndex(viewport.current?.snapshot().paragraphIndex);
  }, [viewport, reader.bookmarks, chapter.index, overallPercent]);
  const bookmarked = !!bookmarkAtPosition(reader, chapter.index, paragraphIndex);
  const toggleLabel = book.hideAnnotations ? "显示批注" : "隐藏批注";
  const quote = excerptPrefix(
    chapter.paragraphs.find((p) => !p.hasHeimu && p.text.trim())?.text ?? "",
    140,
  );
  const actions: { label: string; run: () => void }[] = [
    { label: "全书备忘", run: openMemo },
    { label: "读完藏书票", run: openFinis },
  ];
  if (book.format === "TXT") {
    actions.push({ label: "文本编码", run: () => openDrawer("encoding") });
  }
  if (quote && !isCoReading) {
    actions.push({
      label: "分享书摘到书友圈",
      run: () => onShareExcerptToCircle(quote, chapter.title),
    });
    if (onSendExcerptToSalon && reader.isLoggedIn)
      actions.push({
        label: "发到展厅随笔",
        run: () => onSendExcerptToSalon(quote),
      });
  }
  actions.push({
    label: prefs.immersiveHideStatusBar ? "显示状态栏" : "隐藏状态栏",
    run: () => onUpdatePrefs({ immersiveHideStatusBar: !prefs.immersiveHideStatusBar }),
  });
  return (
    <>
      {menuOpen && (
        <button
          type="button"
          className="fixed inset-0 z-30 border-0 bg-transparent"
          aria-label="收起阅读选项"
          onClick={() => setMenu(false)}
        />
      )}
      <header className={`reader-hud reader-top ps-hud-top ${hudEdges}`}>
        <button type="button" aria-label="返回书架" onClick={leave}>
          <Icon name="arrow-left" size={20} />
        </button>
        <div className="min-w-0 flex-1 px-1 text-center">
          <div className="ps-display-title truncate text-[15px]">{book.title}</div>
          {showChapterSubtitle ? (
            <div className="ps-ui-label truncate text-[var(--ink-secondary)]">{chapter.title}</div>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={bookmarked ? "移除书签" : "添加书签"}
          aria-pressed={bookmarked}
          onClick={bookmark}
        >
          <Icon name="bookmark" size={19} filled={bookmarked} />
        </button>
        {isCoReading && (
          <button
            type="button"
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={() => onToggleHideAnnotations(!book.hideAnnotations)}
          >
            <Icon name={book.hideAnnotations ? "eye-off" : "eye"} size={19} />
            <span className="ps-ui-label hidden sm:inline">{toggleLabel}</span>
          </button>
        )}
        <button
          type="button"
          aria-label="更多阅读选项"
          aria-expanded={menuOpen}
          onClick={() => setMenu(!menuOpen)}
        >
          <Icon name="more-horizontal" size={20} />
        </button>
        {menuOpen && (
          <div className="reader-menu reader-float">
            <label className="reader-rest-setting">
              休息提醒
              <select
                value={props.restMinutes}
                onChange={(event) => {
                  props.setRestMinutes(Number(event.currentTarget.value) as ReadingRestMinutes);
                  setMenu(false);
                }}
              >
                <option value={0}>关闭</option>
                <option value={20}>20 分钟</option>
                <option value={30}>30 分钟</option>
                <option value={45}>45 分钟</option>
              </select>
            </label>
            {actions.map(({ label, run }) => (
              <button
                type="button"
                key={label}
                onClick={() => {
                  setMenu(false);
                  run();
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <ReaderFilament
          overallPercent={props.overallPercent ?? ((ordinal + 1) * 100) / chapters.length}
        />
      </header>
      <footer className={`reader-hud reader-bottom ps-hud-bottom ${hudEdges}`}>
        <div className="relative mx-auto max-w-[760px]">
          {backTitle !== undefined && (
            <button
              type="button"
              className="reader-float reader-back"
              title={backTitle}
              onClick={goBack}
            >
              回到刚才的位置
            </button>
          )}
          <ReaderScrubber {...props} />
          <nav
            aria-label="阅读工具"
            className="grid grid-cols-4 border-t border-[var(--border-hair)]"
          >
            {(
              [
                ["toc", "目录", "list"],
                ["search", "搜索", "search"],
                ["typography", comic ? "显示" : "排版", "type"],
                ["notes", isCoReading ? "笔记·批注" : "笔记", "pen-line"],
              ] as const
            ).map(([kind, label, icon]) => (
              <button type="button" key={kind} onClick={() => openDrawer(kind)}>
                <Icon name={icon} size={18} />
                {label}
              </button>
            ))}
          </nav>
        </div>
      </footer>
    </>
  );
}

export function ReadingRestBanner({
  message,
  snooze,
  dismiss,
}: {
  message: string;
  snooze: () => void;
  dismiss: () => void;
}) {
  return (
    <aside
      aria-label="休息提醒"
      className={`reader-rest-banner reader-float rounded-[2px]! ${hudEdges}`}
      data-reader-interactive="true"
    >
      <span role="status">{message}</span>
      <div>
        <button type="button" className="reader-action" onClick={snooze}>
          稍后提醒
        </button>
        <button type="button" className="reader-reaction" onClick={dismiss}>
          关闭提醒
        </button>
      </div>
    </aside>
  );
}
