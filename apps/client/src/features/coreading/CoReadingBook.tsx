import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@/components/primitives";
import type { CoReadingBookSummary, ShelfBook } from "@/ports/types";
import type { CoReadingViewProps } from "./CoReadingView";
import { pill, selected, usePendingAction } from "./CommunityControls";

export function CoReadingCover({
  book,
  eager = false,
}: {
  book: CoReadingBookSummary;
  eager?: boolean;
}) {
  const coverUrl = book.coverUrl?.trim();
  return (
    <div
      aria-hidden="true"
      className="ps-book-cover aspect-[2/3] w-[82px] shrink-0 self-start rounded-[0_3px_3px_0]! sm:w-[92px]"
      data-paper-index="0"
    >
      <span className="ps-book-crease" />
      <CoverArtwork key={coverUrl} url={coverUrl} book={book} eager={eager} />
    </div>
  );
}

function CoverArtwork({
  url,
  book,
  eager,
}: {
  url: string | undefined;
  book: CoReadingBookSummary;
  eager: boolean;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  useLayoutEffect(() => {
    // A cached cover can finish before React attaches the load handler.
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) setLoaded(true);
  }, [url]);
  return (
    <>
      <div className="absolute inset-0 flex flex-col justify-between border-t-2 border-[var(--accent-vermilion)] py-2.5 pr-2 pl-3">
        <span className="ps-display-title line-clamp-3 text-[14px] leading-snug [overflow-wrap:anywhere]">
          {book.title}
        </span>
        <span className="ps-ui-label truncate text-[12px] text-[var(--ink-secondary)]">
          {book.author}
        </span>
      </div>
      {url && (
        <img
          ref={imgRef}
          src={url}
          alt=""
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          className={`absolute inset-0 h-full w-full bg-[var(--bg-sheet)] object-contain motion-safe:transition-opacity motion-safe:duration-200 ${loaded ? "opacity-100" : "opacity-0"}`}
          onLoad={() => setLoaded(true)}
          onError={() => setLoaded(false)}
        />
      )}
    </>
  );
}

export function shelfBookFor(book: CoReadingBookSummary, shelf: readonly ShelfBook[]) {
  return shelf.find(
    (item) =>
      item.origin === "coreading" &&
      (item.coReadingBookId === book.id ||
        item.id === book.id ||
        (book.slug && item.coReadingSlug === book.slug)),
  );
}

export function readingPosition(book: CoReadingBookSummary, shelf?: ShelfBook) {
  const currentChapterIndex = shelf?.currentChapterIndex ?? book.viewerCurrentChapter;
  const started = !!(
    shelf?.lastOpenedAt ||
    shelf?.progressPercent ||
    shelf?.completedChapterKeys?.length ||
    currentChapterIndex > 0 ||
    book.viewerCompletedChapters > 0
  );
  return { currentChapterIndex, started };
}

export function BookMetadata({
  book,
  shelf,
}: {
  book: CoReadingBookSummary;
  shelf: ShelfBook | undefined;
}) {
  const { currentChapterIndex, started } = readingPosition(book, shelf);
  const total = book.totalChapters || shelf?.totalChapters;
  const chapters = total ? `共 ${total} 章` : "";
  const meta = [
    book.enrolled && started && total
      ? `读至第 ${currentChapterIndex + 1} 章 / ${chapters}`
      : chapters,
    book.enrolled && !started && "尚未开始",
    book.enrolledCount && `${book.enrolledCount} 位书友`,
    book.bubbleCount && `${book.bubbleCount} 条批注`,
    book.essayCount && `${book.essayCount} 篇长评`,
  ].filter(Boolean);
  return meta.length ? (
    <p className="ps-ui-label m-0 text-[12px] leading-relaxed text-[var(--ink-muted)]">
      {meta.join(" · ")}
    </p>
  ) : null;
}

export function readingPercent(book: CoReadingBookSummary) {
  return book.totalChapters
    ? Math.max(
        0,
        Math.min(100, Math.round((book.viewerCompletedChapters * 100) / book.totalChapters)),
      )
    : 0;
}

// All chapter rows in a book share one enrollment/download and a single retry target.
export function useReadingAction(
  book: CoReadingBookSummary,
  view: CoReadingViewProps,
  shelf: ShelfBook | undefined,
) {
  const { pending, error, run } = usePendingAction();
  const [target, setTarget] = useState<number>();
  const withdrawn = book.status === "taken_down" || !!shelf?.coReadingTakenDown;
  const cached = shelf?.offlineReady ?? book.offlineCached;
  const ready = !withdrawn && view.isLoggedIn && book.enrolled && cached;
  const disabled =
    withdrawn || pending || (view.isLoggedIn && book.enrolled && !cached && view.isOffline);

  function labelFor(index?: number) {
    if (withdrawn) return "已下架";
    if (!view.isLoggedIn) return "登录后阅读";
    if (ready) return readingPosition(book, shelf).started ? "继续阅读" : "开始阅读";
    if (index === target && pending) return book.enrolled ? "正在下载…" : "正在报名…";
    if (book.enrolled && view.isOffline) return "联网下载后可阅读";
    if (index === target && error) return error;
    if (!book.enrolled) return book.status === "concluded" ? "补报名共读" : "报名参与共读";
    return "下载整本后阅读";
  }

  function activate(index?: number) {
    if (disabled) return;
    if (!view.isLoggedIn) return view.onRequireLogin();
    if (ready) {
      // A shelf item matched by slug can have a different local identifier.
      const id = shelf?.coReadingBookId ?? shelf?.id ?? book.id;
      return view.onOpenCoReadingBook(id, index);
    }
    setTarget(index);
    if (!book.enrolled) void run(() => view.onEnrollBook(book.id), "报名失败，重试");
    else void run(() => view.onDownloadOffline(book.id), "下载失败，重试");
  }

  return { ready, withdrawn, disabled, pending, labelFor, activate };
}

export function BookActions({
  book,
  shelf,
  view,
}: {
  book: CoReadingBookSummary;
  shelf: ShelfBook | undefined;
  view: CoReadingViewProps;
}) {
  const action = useReadingAction(book, view, shelf);
  if (action.withdrawn) return null;
  return (
    <>
      <button
        type="button"
        className={
          pill +
          " ps-pressable " +
          (action.ready
            ? selected
            : "border-[var(--accent-vermilion)]! bg-[var(--bg-sheet)] text-[var(--accent-vermilion-ink)]")
        }
        aria-live="polite"
        aria-busy={action.pending}
        disabled={action.disabled}
        onClick={() => action.activate()}
      >
        {view.isLoggedIn && book.enrolled && !action.ready && <Icon size={15} name="download" />}
        {action.labelFor()}
      </button>
      {action.ready && (
        <span className="ps-ui-label inline-flex min-h-11 items-center gap-1 text-[13px] text-[var(--ink-secondary)]">
          <Icon size={15} name="check-circle" />
          已离线
        </span>
      )}
    </>
  );
}
