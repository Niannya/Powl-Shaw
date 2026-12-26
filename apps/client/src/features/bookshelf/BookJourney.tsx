import { useEffect, useEffectEvent, useState } from "react";
import { Icon } from "@/components/primitives";
import { getClientPort } from "@/ports/client-port";
import type { BookJourneySummary, ShelfBook } from "@/ports/types";
import type { BookshelfViewProps } from "./BookshelfView";

export interface BookJourneyActions {
  readonly onLoadBookJourney?: BookshelfViewProps["onLoadBookJourney"];
  readonly onOpenBookAtLocation?: BookshelfViewProps["onOpenBookAtLocation"];
}

type ChapterItems = NonNullable<BookJourneySummary["chapterItems"]>;

function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return (
    [hours && `${hours} 小时`, minutes && `${minutes} 分钟`, rest && `${rest} 秒`]
      .filter(Boolean)
      .join(" ") || "0 秒"
  );
}

const date = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" });
const clock = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function sessionTime({ startedAt, endedAt }: BookJourneySummary["recentSessions"][number]) {
  const start = new Date(startedAt);
  const end = new Date(endedAt);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return "阅读了";
  const sameDay = start.toDateString() === end.toDateString();
  return `${date.format(start)} ${clock.format(start)} 至 ${sameDay ? "" : date.format(end) + " "}${clock.format(end)}`;
}

function ChapterMap({
  items,
  current,
  onOpenChapter,
}: Readonly<{
  items: ChapterItems;
  current: number | null;
  onOpenChapter: (index: number) => void;
}>) {
  return (
    <>
      <div
        aria-hidden="true"
        className="grid gap-y-1 py-3"
        style={{ gridTemplateColumns: `repeat(${Math.min(40, items.length)}, minmax(0, 1fr))` }}
      >
        {items.map((chapter) => (
          <span
            key={chapter.key}
            className="relative grid h-3 place-items-center before:absolute before:inset-x-0 before:top-1/2 before:h-px before:bg-[var(--border-hair)]"
          >
            {!chapter.completed && chapter.index !== current && (
              <span className="relative h-1 w-px bg-[var(--border-control)]" />
            )}
            {chapter.index === current && (
              <span className="absolute h-3 w-[2px] bg-[var(--accent-vermilion)]" />
            )}
            {chapter.completed && (
              <span className="relative size-1 rounded-full bg-[var(--ink-primary)]" />
            )}
          </span>
        ))}
      </div>
      <ol className="m-0 max-h-[min(44dvh,24rem)] list-none overflow-y-auto p-0">
        {items.map((chapter) => {
          const active = chapter.index === current;
          return (
            <li key={chapter.key} className="border-t border-[var(--border-hair)]">
              <button
                type="button"
                aria-current={active ? "location" : undefined}
                className="ps-ui-label flex min-h-[44px] w-full cursor-pointer items-center gap-3 border-0 bg-transparent py-2 text-left text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                onClick={() => onOpenChapter(chapter.index)}
              >
                <span className="ps-tabular text-[var(--ink-secondary)]">{chapter.index + 1}</span>
                <span className="min-w-0 flex-1 text-[14px] [overflow-wrap:anywhere]">
                  {chapter.title.trim() || `第 ${chapter.index + 1} 章`}
                </span>
                <span
                  className={
                    active ? "text-[var(--accent-vermilion-ink)]" : "text-[var(--ink-secondary)]"
                  }
                >
                  {active
                    ? chapter.completed
                      ? "当前章 · 已读"
                      : "当前章"
                    : chapter.completed
                      ? "已读"
                      : "未读"}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}

export default function BookJourney({
  book,
  onLoadBookJourney,
  onOpenChapter,
}: Pick<BookJourneyActions, "onLoadBookJourney"> &
  Readonly<{
    book: ShelfBook;
    onOpenChapter: (index: number) => void;
  }>) {
  const [summary, setSummary] = useState<BookJourneySummary | null>(null);
  const [expanded, setExpanded] = useState(false);
  // Omit the cursor for the summary. Only an explicit expansion requests chapter metadata.
  const [request, setRequest] = useState<{ cursor?: number } | null>({});
  const [failed, setFailed] = useState(false);

  const load = useEffectEvent(async (bookId: string, cursor?: number) =>
    onLoadBookJourney
      ? onLoadBookJourney(bookId, cursor)
      : getClientPort().getBookJourney(bookId, cursor),
  );

  useEffect(() => {
    if (!request) return;
    let active = true;
    const { cursor } = request;
    load(book.id, cursor)
      .then((page) => {
        if (!active) return;
        if (
          page.bookId !== book.id ||
          (page.nextCursor != null && page.nextCursor <= (cursor ?? -1))
        ) {
          throw new Error();
        }
        setSummary((previous) =>
          cursor !== undefined && cursor > 0
            ? {
                ...page,
                chapterItems: [...(previous?.chapterItems ?? []), ...(page.chapterItems ?? [])],
              }
            : page,
        );
        setRequest(null);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [book.id, request]);

  const items = summary?.chapterItems;
  const next = summary?.nextCursor;
  const sessions = summary?.recentSessions.slice(0, 3);
  const current =
    book.progressPercent > 0 || book.currentChapterIndex > 0 || book.completedChapterKeys.length
      ? book.currentChapterIndex
      : null;

  return (
    <section
      aria-label="阅读记录"
      className="ps-ui-label text-[12px] text-[var(--ink-secondary)] tabular-nums"
    >
      {summary && (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="text-[var(--ink-primary)]">
              在本机读了 {duration(summary.totalCreditedSeconds)}
            </span>
            <span>
              划线 {summary.markCount} 处 · 笔记 {summary.noteCount} 条
            </span>
          </div>
          {sessions?.length ? (
            <details className="mt-1">
              <summary className="min-h-[44px] cursor-pointer leading-[44px]">最近阅读</summary>
              <ul className="m-0 grid list-none gap-2 px-0 pb-3">
                {sessions.map((session) => (
                  <li key={session.startedAt} className="flex flex-wrap justify-between gap-x-2">
                    <span>{sessionTime(session)}</span>
                    <span>{duration(session.seconds)}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
      {book.bookMemo?.trim() && (
        <div className="my-3 border-l border-[var(--border-control)] pl-3">
          书籍随记
          <p className="ps-prose mt-1 mb-0 text-[14px] leading-relaxed whitespace-pre-wrap text-[var(--ink-primary)] [overflow-wrap:anywhere]">
            {book.bookMemo}
          </p>
        </div>
      )}
      <button
        type="button"
        aria-expanded={expanded}
        className="ps-ui-label mt-2 flex min-h-[44px] w-full cursor-pointer items-center gap-2 border-0 border-t border-[var(--border-hair)] bg-transparent text-left text-[var(--ink-secondary)]"
        onClick={() => {
          if (!expanded && !items) {
            setFailed(false);
            setRequest({ cursor: 0 });
          }
          setExpanded(!expanded);
        }}
      >
        <span className="flex-1 text-[14px] text-[var(--ink-primary)]">章节目录</span>
        {summary && summary.chaptersTotal > 0 && (
          <span>
            已读 {summary.chaptersCompleted} 章，共 {summary.chaptersTotal} 章
          </span>
        )}
        <span className={expanded ? "rotate-180" : ""}>
          <Icon name="chevron-down" size={16} />
        </span>
      </button>
      {expanded && items?.length ? (
        <ChapterMap items={items} current={current} onOpenChapter={onOpenChapter} />
      ) : null}
      {request && (expanded || request.cursor === undefined) ? (
        failed ? (
          <div role="alert" className="flex items-center justify-between">
            {request.cursor === undefined ? "暂时无法读取阅读记录" : "暂时无法读取目录"}
            <button
              type="button"
              className="ps-ui-label min-h-[44px] min-w-[44px] cursor-pointer border-0 bg-transparent text-[var(--accent-vermilion-ink)]"
              onClick={() => {
                setFailed(false);
                setRequest({ ...request });
              }}
            >
              重试
            </button>
          </div>
        ) : (
          <p role="status">
            {request.cursor === undefined ? "正在读取阅读记录…" : "正在读取目录…"}
          </p>
        )
      ) : expanded && next != null ? (
        <button
          type="button"
          className="ps-ui-label min-h-[44px] w-full cursor-pointer border-0 bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
          onClick={() => setRequest({ cursor: next })}
        >
          加载更多章节
        </button>
      ) : expanded && !items?.length ? (
        <p>暂无目录</p>
      ) : null}
    </section>
  );
}
