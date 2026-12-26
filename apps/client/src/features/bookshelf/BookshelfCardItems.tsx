import { useCallback, useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { Icon, Stamp } from "@/components/primitives";
import type { ShelfBook } from "@/ports/types";
import { HardcoverCover } from "./HardcoverCover";
import { authorIsKnown, formatBookLabel, progressLabel } from "./bookshelf-state";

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

function hasImageCover(book: ShelfBook) {
  return Boolean(book.coverUrl);
}

function statusLabel(book: ShelfBook) {
  return progressLabel(book);
}

function statusClass(book: ShelfBook) {
  return book.isFinished || !(book.progressPercent > 0)
    ? "ps-ui-label text-[12px] font-medium text-[var(--ink-secondary)]"
    : "ps-tabular text-[12px] text-[var(--ink-muted)]";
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
      className="ps-book-tile group relative flex w-full max-w-full min-w-0 flex-col self-start lg:max-w-[176px]"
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
        className="flex w-full min-w-0 flex-col border-0 bg-transparent p-0 text-left cursor-pointer"
      >
        <HardcoverCover book={book} size="grid" selecting={selecting} selected={selected} />
        {hasImageCover(book) ? (
          <div className="mt-2.5 flex min-w-0 flex-col gap-0.5 px-0.5">
            <h3 className="ps-display-title m-0 line-clamp-2 min-h-[2.7em] text-[13.5px] leading-[1.35] text-[var(--ink-primary)]">
              {book.title}
            </h3>
            <div className="flex min-w-0 items-center justify-between gap-1 text-[12px] text-[var(--ink-muted)]">
              <span className="ps-ui-label min-w-0 truncate text-[12px]">
                {displayAuthor(book)} · {formatBookLabel(book)}
              </span>
            </div>
          </div>
        ) : null}
      </button>
      <div className="mt-2 flex min-h-[44px] items-center justify-between gap-2 px-0.5">
        <span className={statusClass(book)}>{statusLabel(book)}</span>
        {!selecting ? (
          <button
            type="button"
            aria-label={`书籍操作 ${book.title}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => onOpenActions(book)}
            className="ps-focus-inset ps-ui-label flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 border-0 bg-transparent px-1 text-[var(--ink-muted)] cursor-pointer hover:text-[var(--ink-primary)]"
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
      className="flex min-h-[88px] items-center gap-3.5 border-b border-[var(--border-hair)] py-3"
      {...longPress}
    >
      <button
        type="button"
        data-shelf-book=""
        aria-pressed={selecting ? selected : undefined}
        onClick={() => (selecting ? onToggleSelect(book.id) : onOpenBook(book))}
        className="flex min-w-0 flex-1 items-center gap-3.5 border-0 bg-transparent p-0 text-left cursor-pointer"
      >
        <div className="w-[44px] shrink-0">
          <HardcoverCover book={book} size="thumb" selected={selected} selecting={selecting} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="ps-display-title truncate text-[15px] text-[var(--ink-primary)]">
              {book.title}
            </span>
            {book.origin === "coreading" ? <Stamp tone="vermilion">共读</Stamp> : null}
          </div>
          <div className="ps-ui-label mt-0.5 truncate text-[12px] text-[var(--ink-muted)]">
            {displayAuthor(book)} · {formatBookLabel(book)}
            {book.currentChapterTitle ? ` · ${book.currentChapterTitle}` : ""}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <div className="h-[2px] flex-1 overflow-hidden rounded-full bg-[var(--bg-whisper)]">
              <div
                className="h-full rounded-full bg-[var(--accent-vermilion)]"
                style={{ width: `${Math.min(100, Math.max(0, book.progressPercent))}%` }}
              />
            </div>
            <span className={statusClass(book)}>{progressLabel(book)}</span>
          </div>
        </div>
      </button>
      {!selecting ? (
        <button
          type="button"
          aria-label={`更多操作 ${book.title}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onOpenActions(book)}
          className="ps-focus-inset ps-touch-btn flex shrink-0 items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer hover:text-[var(--ink-primary)]"
        >
          <Icon name="more-vertical" size={17} />
        </button>
      ) : null}
    </article>
  );
}
