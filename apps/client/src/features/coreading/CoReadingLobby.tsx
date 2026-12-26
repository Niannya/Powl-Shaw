import { useState } from "react";
import {
  ArictiaButton,
  EditorialSectionHeader,
  EmptyPlate,
  Icon,
  Stamp,
} from "@/components/primitives";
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
import { control, LoadingPlate } from "./CommunityControls";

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
        illustration="coreading"
        title="暂无共读书目"
        description={
          view.isLoggedIn
            ? "暂时没有可参与的共读，稍后再来看看。"
            : "登录后可报名共读，与书友交流批注和长评。"
        }
        primaryAction={
          <ArictiaButton onClick={view.isLoggedIn ? refresh : view.onRequireLogin}>
            {view.isLoggedIn ? "刷新书目" : "登录破晓账号"}
          </ArictiaButton>
        }
      />
    );
  }
  return (
    <div className="w-full min-w-0 space-y-8">
      {(["active", "concluded"] as const).map((status) => {
        const group = books.filter(({ book }) => book.status === status);
        if (!group.length) return null;
        const active = status === "active";
        return (
          <section className="space-y-3.5" key={status}>
            <EditorialSectionHeader
              eyebrow={active ? "01 / NOW READING" : "02 / PAST READINGS"}
              title={active ? "当期共读" : "往期共读"}
              action={
                <span className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
                  {active ? `共 ${group.length} 本` : "结营后仍可补报名"}
                </span>
              }
            />
            <div className="grid gap-4 lg:grid-cols-2">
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
    <article className="@container flex min-w-0 flex-col rounded-[2px] border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-4 sm:p-5">
      <div className="flex flex-1 items-start gap-4">
        <CoReadingCover book={book} eager={eager} />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {book.editionNo && (
              <span className="ps-tabular text-[12px] text-[var(--ink-muted)]">
                {book.editionNo}
              </span>
            )}
            <Stamp className="text-[12px]" tone={ended ? "neutral" : "vermilion"}>
              {ended
                ? book.enrolled
                  ? "已结营 · 已报名"
                  : "已结营 · 可补报名"
                : book.enrolled
                  ? "共读中 · 已报名"
                  : "报名中"}
            </Stamp>
          </div>
          <h3 className="ps-display-title m-0 text-[21px] leading-snug">{book.title}</h3>
          <p className="ps-ui-label mt-1 mb-2 text-[13px] text-[var(--ink-secondary)]">
            {book.author}
          </p>
          <BookMetadata book={book} shelf={shelf} />
        </div>
      </div>
      {book.enrolled && (
        <div
          role="progressbar"
          aria-label="已读章节"
          aria-valuenow={percent}
          className="mt-4 h-[2px] rounded-none bg-[var(--bg-whisper)]"
        >
          <div
            className="h-full origin-left bg-[var(--accent-vermilion)] motion-safe:transition-transform motion-safe:duration-500"
            style={{ transform: `scaleX(${percent / 100})` }}
          />
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <BookActions book={book} shelf={shelf} view={view} />
        {book.id.trim() && book.title.trim() && (
          <WishAction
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
        <button
          type="button"
          className={control + " ml-auto @max-[340px]:w-full"}
          onClick={onDetail}
        >
          进度与长评 <Icon name="arrow-right" size={14} />
        </button>
      </div>
    </article>
  );
}
