import { useState } from "react";
import { EditorialSectionHeader, EmptyPlate, Icon } from "@/components/primitives";
import { WishAction } from "@/features/wishlist/WishProvider";
import { buildCoreadingWishKey, type WishRecord } from "@/features/wishlist/wishSources";
import type { CoReadingBookSummary, ShelfBook } from "@/ports/types";
import type { CoReadingViewProps } from "./CoReadingView";
import { CoReadingDetailDrawer } from "./CoReadingDetailDrawer";
import {
  BookActions,
  BookMetadata,
  CoReadingCover,
  readingPercent,
  shelfBookFor,
} from "./CoReadingBook";
import { LoadingPlate, readingPrimary, readingTag, readingWish } from "./CommunityControls";

// Cards can sit open for a long time. WishAction reads only the key until
// selection, so fix the timestamp when the provider first uses the record.
export function wishOnSelection(item: Omit<WishRecord, "createdAt">): WishRecord {
  let createdAt: string | undefined;
  return {
    ...item,
    get createdAt() {
      return (createdAt ??= new Date().toISOString());
    },
  };
}

export function CoReadingLobby({
  view,
  refresh,
  loading,
  failed,
}: {
  view: CoReadingViewProps;
  refresh: () => void;
  loading: boolean;
  failed: boolean;
}) {
  const [bookId, setBookId] = useState<string | null>(null);
  const books = view.lobbyBooks
    .map((book) => ({ book, shelf: shelfBookFor(book, view.shelfBooks) }))
    .filter(({ book, shelf }) => book.status !== "taken_down" && !shelf?.coReadingTakenDown);
  const current = books.find(({ book }) => book.id === bookId)?.book;
  if (bookId !== null && !current) setBookId(null);
  if (!books.length) {
    if (loading) return <LoadingPlate>正在加载共读书目…</LoadingPlate>;
    if (failed) return null;
    return (
      <EmptyPlate
        title="暂无共读书目"
        description={
          view.isLoggedIn ? "有新书时会显示在这里。" : "登录后可加入共读，和书友交流批注与长评。"
        }
        primaryAction={
          <button
            type="button"
            className={readingPrimary}
            onClick={view.isLoggedIn ? refresh : view.onRequireLogin}
          >
            {view.isLoggedIn ? "刷新书目" : "登录破晓账号"}
          </button>
        }
      />
    );
  }
  return (
    <div className="w-full min-w-0 space-y-6">
      {(["active", "concluded"] as const).map((status) => {
        const group = books.filter(({ book }) => book.status === status);
        if (!group.length) return null;
        const active = status === "active";
        return (
          <section key={status}>
            <EditorialSectionHeader
              eyebrow={active ? "01 / NOW READING" : "02 / PAST READINGS"}
              title={active ? "当期共读" : "往期共读"}
              className="[&_.ps-latin-eyebrow]:hidden sm:[&_.ps-latin-eyebrow]:block"
              action={
                <span className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
                  {active ? `共 ${group.length} 本` : "结营后仍可补报名"}
                </span>
              }
            />
            <div className="grid divide-y divide-[var(--border-hair)] lg:grid-cols-2 lg:gap-x-10 lg:divide-y-0">
              {group.map(({ book, shelf }, index) => (
                <BookCard
                  key={book.id}
                  eager={index === 0}
                  book={book}
                  shelf={shelf}
                  view={view}
                  onDetail={() => setBookId(book.id)}
                />
              ))}
            </div>
          </section>
        );
      })}
      {current && (
        <CoReadingDetailDrawer
          key={current.id}
          book={current}
          view={view}
          onClose={() => setBookId(null)}
        />
      )}
    </div>
  );
}

function BookCard({
  book,
  shelf,
  view,
  onDetail,
  eager,
}: {
  book: CoReadingBookSummary;
  shelf: ShelfBook | undefined;
  view: CoReadingViewProps;
  onDetail: () => void;
  eager: boolean;
}) {
  const ended = book.status === "concluded";
  const percent = readingPercent(book);
  return (
    <article className="flex min-w-0 flex-col py-5 lg:border-b lg:border-[var(--border-hair)] lg:py-6">
      <div className="flex flex-1 items-start gap-4 sm:gap-5">
        <CoReadingCover book={book} eager={eager} />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            {book.editionNo && (
              <span className="ps-tabular text-[12px] text-[var(--ink-muted)]">
                {book.editionNo}
              </span>
            )}
            <span className={readingTag}>
              {ended ? "已结营" : book.enrolled ? "进行中" : "报名中"}
            </span>
          </div>
          <h3 className="ps-display-title m-0 text-[21px] leading-snug">{book.title}</h3>
          <p className="ps-ui-label mt-1 mb-2 text-[13px] text-[var(--ink-secondary)]">
            {book.author}
          </p>
          <BookMetadata book={book} shelf={shelf} />
          <button
            type="button"
            className="ps-ui-label ps-pressable inline-flex min-h-11 max-w-full min-w-11 cursor-pointer items-center gap-1 border-0 bg-transparent px-0 text-left text-[13px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            aria-label={`查看《${book.title}》进度与长评`}
            onClick={onDetail}
          >
            <span>进度与长评</span>
            <Icon name="arrow-right" size={14} />
          </button>
        </div>
      </div>
      {book.enrolled && (
        <div
          role="progressbar"
          aria-label="已读章节"
          aria-valuenow={percent}
          className="mt-1 h-[1.5px] bg-[var(--bg-whisper)]"
        >
          <div
            className="h-full origin-left bg-[var(--accent-vermilion)] motion-safe:transition-transform motion-safe:duration-500"
            style={{ transform: `scaleX(${percent / 100})` }}
          />
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <BookActions book={book} shelf={shelf} view={view} />
        {book.id.trim() && book.title.trim() && (
          <WishAction
            className={readingWish}
            item={wishOnSelection({
              key: buildCoreadingWishKey(book.id),
              sourceKind: "coreading",
              sourceId: book.id,
              bookId: book.id,
              title: book.title,
              author: book.author,
            })}
          />
        )}
      </div>
    </article>
  );
}
