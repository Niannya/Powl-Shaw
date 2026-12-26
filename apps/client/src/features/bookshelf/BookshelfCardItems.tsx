import { useCallback, useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { Icon, Stamp } from "@/components/primitives";
import type { ShelfBook } from "@/ports/types";
import { HardcoverCover } from "./HardcoverCover";
import { authorIsKnown, formatBookLabel, progressLabel } from "./bookshelf-state";

const BOOK_ACTION_CLASS =
  "ps-focus-inset ps-pressable flex size-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)] active:bg-[var(--bg-whisper)]";
const STATUS_CLASS = "ps-ui-label shrink-0 text-[12px] tabular-nums text-[var(--ink-secondary)]";

function useLongPress(onLongPress: () => void, enabled: boolean) {
  const timerRef = useRef<{ timer: number; pointerId: number } | null>(null);
  const held = useRef<{ pointerId: number; released: boolean } | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current.timer);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!enabled) clearTimer();
    return clearTimer;
  }, [clearTimer, enabled]);

  const onPointerDown = useCallback(
    (event: PointerEvent) => {
      const { pointerId } = event;
      if (
        !enabled ||
        event.isPrimary === false ||
        (event.pointerType === "mouse" && event.button !== 0)
      )
        return;
      clearTimer();
      const timer = window.setTimeout(() => {
        timerRef.current = null;
        held.current = { pointerId, released: false };
        onLongPress();
      }, 520);
      timerRef.current = { timer, pointerId };
    },
    [clearTimer, enabled, onLongPress],
  );

  const stopTimer = (event: PointerEvent) => {
    if (timerRef.current?.pointerId === event.pointerId) clearTimer();
  };

  const onClickCapture = useCallback((event: MouseEvent) => {
    const press = held.current;
    if (!press?.released) return;
    const click = event.nativeEvent;
    // Older WebViews emit MouseEvent. Only accept a physical click after the matching up.
    const samePress = "pointerId" in click ? click.pointerId === press.pointerId : event.detail > 0;
    if (!samePress) return;
    held.current = null;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return {
    onPointerDownCapture(event: PointerEvent) {
      // Reset reused IDs even when the actions button stops the bubbling pointerdown.
      if (held.current?.released || held.current?.pointerId === event.pointerId)
        held.current = null;
    },
    onPointerDown,
    onPointerUp(event: PointerEvent) {
      stopTimer(event);
      if (held.current?.pointerId === event.pointerId) held.current.released = true;
    },
    onPointerCancel(event: PointerEvent) {
      stopTimer(event);
      if (held.current?.pointerId === event.pointerId) held.current = null;
    },
    onPointerMove: stopTimer,
    onClickCapture,
  };
}

export interface BookshelfCardItemProps {
  readonly book: ShelfBook;
  readonly selecting: boolean;
  readonly selected: boolean;
  readonly onOpenBook: (book: ShelfBook) => void;
  readonly onToggleSelect: (bookId: string) => void;
  readonly onLongPress: (book: ShelfBook) => void;
  readonly onOpenActions: (book: ShelfBook) => void;
}

function displayAuthor(book: ShelfBook) {
  return authorIsKnown(book) ? book.author : "本地文档";
}

export function BookGridTile({
  book,
  selecting,
  selected,
  onOpenBook,
  onToggleSelect,
  onLongPress,
  onOpenActions,
}: BookshelfCardItemProps) {
  const longPress = useLongPress(() => onLongPress(book), !selecting);

  return (
    <article
      className="ps-book-tile relative flex h-full min-w-0 flex-col"
      onContextMenu={(event) => {
        event.preventDefault();
        if (!selecting) onOpenActions(book);
      }}
      {...longPress}
    >
      <button
        type="button"
        data-shelf-book=""
        aria-pressed={selecting ? selected : undefined}
        onClick={() => (selecting ? onToggleSelect(book.id) : onOpenBook(book))}
        className="flex w-full min-w-0 grow flex-col border-0 bg-transparent p-0 text-left cursor-pointer"
      >
        <HardcoverCover book={book} size="grid" selecting={selecting} selected={selected} />
        {book.coverUrl ? (
          <div className="mt-2 flex w-full min-w-0 flex-col gap-1">
            <h3 className="ps-display-title m-0 line-clamp-2 text-balance text-[14px] leading-[1.35] text-[var(--ink-primary)]">
              {book.title}
            </h3>
            <span className="ps-ui-label line-clamp-2 hyphens-none text-balance text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
              {displayAuthor(book)}{" "}
              <span className="whitespace-nowrap">· {formatBookLabel(book)}</span>
            </span>
          </div>
        ) : null}
      </button>
      <div className="flex min-h-[44px] items-center justify-between gap-1">
        <span className={STATUS_CLASS}>{progressLabel(book)}</span>
        {!selecting ? (
          <button
            type="button"
            aria-label={`书籍操作 ${book.title}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => onOpenActions(book)}
            className={BOOK_ACTION_CLASS}
          >
            <Icon name="more-horizontal" size={17} />
            <span className="sr-only">更多操作</span>
          </button>
        ) : null}
      </div>
    </article>
  );
}

export function BookListRow({
  book,
  selecting,
  selected,
  onOpenBook,
  onToggleSelect,
  onLongPress,
  onOpenActions,
}: BookshelfCardItemProps) {
  const longPress = useLongPress(() => onLongPress(book), !selecting);

  return (
    <article
      className="flex min-h-[88px] items-end gap-2 border-b border-[var(--border-hair)] py-2 last:border-0"
      {...longPress}
    >
      <button
        type="button"
        data-shelf-book=""
        aria-pressed={selecting ? selected : undefined}
        onClick={() => (selecting ? onToggleSelect(book.id) : onOpenBook(book))}
        className="flex min-w-0 flex-1 items-center gap-3 border-0 bg-transparent p-0 text-left cursor-pointer"
      >
        <div className="w-[44px] shrink-0">
          <HardcoverCover book={book} size="thumb" selected={selected} selecting={selecting} />
        </div>
        <div className="min-w-0 flex-1 pt-1">
          <div className="flex items-center gap-2">
            <span className="ps-display-title line-clamp-2 min-w-0 text-balance text-[15px] leading-snug text-[var(--ink-primary)]">
              {book.title}
            </span>
            {book.origin === "coreading" ? <Stamp tone="vermilion">共读</Stamp> : null}
          </div>
          <div className="ps-ui-label mt-1 truncate text-[12px] text-[var(--ink-secondary)]">
            {displayAuthor(book)} · {formatBookLabel(book)}
            {book.currentChapterTitle ? ` · ${book.currentChapterTitle}` : ""}
          </div>
          <div className="flex min-h-[44px] items-center gap-2.5">
            <div className="h-[1.5px] flex-1 overflow-hidden bg-[var(--border-hair)]">
              <div
                className="h-full bg-[var(--accent-vermilion-ink)]"
                style={{
                  width: `${book.isFinished ? 100 : Math.min(100, Math.max(0, book.progressPercent))}%`,
                }}
              />
            </div>
            <span className={STATUS_CLASS}>{progressLabel(book)}</span>
          </div>
        </div>
      </button>
      {!selecting ? (
        <button
          type="button"
          aria-label={`更多操作 ${book.title}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onOpenActions(book)}
          className={BOOK_ACTION_CLASS}
        >
          <Icon name="more-horizontal" size={17} />
        </button>
      ) : null}
    </article>
  );
}
