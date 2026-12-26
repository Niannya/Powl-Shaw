import { useLayoutEffect, useRef, useState } from "react";
import { computePaperIndex } from "@/lib/v3-tokens";
import { Icon } from "@/components/primitives";
import type { CoReadingBookSummary, ShelfBook } from "@/ports/types";
import type { CoReadingViewProps } from "./CoReadingView";
import { readingPrimary, usePendingAction } from "./CommunityControls";

const readingRequests = new Map<string, Promise<void>>();

function dedupeReadingRequest(key: string, action: () => Promise<void>) {
  const existing = readingRequests.get(key);
  if (existing) return existing;
  const request = Promise.resolve()
    .then(action)
    .finally(() => {
      if (readingRequests.get(key) === request) readingRequests.delete(key);
    });
  readingRequests.set(key, request);
  return request;
}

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
      className="ps-book-cover w-[96px] shrink-0 self-start rounded-[1px_4px_4px_1px]! data-[paper-index=0]:bg-[color-mix(in_oklab,var(--ink-primary)_7%,var(--bg-page))]! sm:w-[104px]"
      data-paper-index={computePaperIndex(book.slug || book.id)}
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
      <div className="absolute inset-0 flex flex-col justify-between gap-2 py-3 pr-1.5 pl-3 text-center text-[var(--ink-primary)]">
        <span className="ps-display-title line-clamp-3 text-[14px] leading-[1.3] text-balance [overflow-wrap:anywhere]">
          {book.title}
        </span>
        <span className="ps-ui-label line-clamp-3 text-[12px] leading-[1.25] text-balance text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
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
  const offlineReady =
    book.enrolled &&
    book.status !== "taken_down" &&
    !shelf?.coReadingTakenDown &&
    shelf?.origin === "coreading" &&
    shelf.offlineReady;
  const meta = [
    book.enrolled && started && total
      ? `读至第 ${currentChapterIndex + 1} 章 / ${chapters}`
      : chapters,
    book.enrolled && !started && "尚未开始",
    book.enrolledCount && `${book.enrolledCount} 位书友`,
    book.bubbleCount && `${book.bubbleCount} 条批注`,
    book.essayCount && `${book.essayCount} 篇长评`,
  ].filter(Boolean);
  return meta.length || offlineReady ? (
    <p className="ps-ui-label m-0 text-[12px] leading-relaxed text-[var(--ink-muted)]">
      {meta.join(" · ")}
      {offlineReady && (
        <span className="inline-flex items-center gap-1">
          {meta.length > 0 && <span aria-hidden="true"> · </span>}
          <Icon size={15} name="check-circle" />
          已离线
        </span>
      )}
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
  onBeforeOpen?: () => void,
) {
  const { pending, error, run } = usePendingAction();
  const [target, setTarget] = useState<number>();
  const withdrawn = book.status === "taken_down" || !!shelf?.coReadingTakenDown;
  // The server summary is only a hint. A real local shelf row is required
  // before the reader can be opened.
  const localRecord = shelf?.origin === "coreading" && shelf.offlineReady;
  const ready = !withdrawn && view.isLoggedIn && book.enrolled && !!localRecord;
  const disabled =
    withdrawn || pending || (view.isLoggedIn && book.enrolled && !localRecord && view.isOffline);

  function labelFor(index?: number) {
    if (withdrawn) return "已下架";
    if (!view.isLoggedIn) return "登录后阅读";
    if (ready) return readingPosition(book, shelf).started ? "继续阅读" : "开始阅读";
    if (index === target && pending) return book.enrolled ? "正在下载…" : "正在报名…";
    if (book.enrolled && view.isOffline) return "联网下载后可阅读";
    if (index === target && error) return error;
    if (!book.enrolled) return book.status === "concluded" ? "补报名共读" : "加入共读";
    return "下载整本后阅读";
  }

  function activate(index?: number) {
    if (disabled) return;
    if (!view.isLoggedIn) return view.onRequireLogin();
    if (ready) {
      // A shelf item matched by slug can have a different local identifier.
      const id = shelf?.coReadingBookId ?? shelf?.id ?? book.id;
      onBeforeOpen?.();
      return view.onOpenCoReadingBook(id, index);
    }
    setTarget(index);
    const scope = view.session?.accountScope ?? "current";
    const bookKey = book.slug || book.id;
    if (!book.enrolled)
      void run(
        () => dedupeReadingRequest(`${scope}:enroll:${bookKey}`, () => view.onEnrollBook(book.id)),
        "报名失败，重试",
      );
    else
      void run(
        () =>
          dedupeReadingRequest(`${scope}:download:${bookKey}`, () =>
            view.onDownloadOffline(book.id),
          ),
        "下载失败，重试",
      );
  }

  return { ready, withdrawn, disabled, pending, labelFor, activate };
}

export function BookActions({
  book,
  shelf,
  view,
  onBeforeOpen,
}: {
  book: CoReadingBookSummary;
  shelf: ShelfBook | undefined;
  view: CoReadingViewProps;
  onBeforeOpen?: () => void;
}) {
  const action = useReadingAction(book, view, shelf, onBeforeOpen);
  if (action.withdrawn) return null;
  return (
    <button
      type="button"
      className={readingPrimary}
      aria-live="polite"
      aria-busy={action.pending}
      disabled={action.disabled}
      onClick={() => action.activate()}
    >
      {view.isLoggedIn && book.enrolled && !action.ready && <Icon size={15} name="download" />}
      {action.labelFor()}
    </button>
  );
}
