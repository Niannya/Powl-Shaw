import { useState } from "react";
import {
  ArictiaButton,
  EditorialSectionHeader,
  EmptyPlate,
  Fleuron,
  Icon,
  PaperCard,
  Stamp,
} from "@/components/primitives";
import { WishAction } from "@/features/wishlist/WishProvider";
import { buildCoreadingWishKey, type WishRecord } from "@/features/wishlist/wishSources";
import type { CoReadingBookSummary } from "@/ports/types";
import type { CoReadingViewProps } from "./CoReadingView";
import { CoReadingDetailDrawer } from "./CoReadingDetailDrawer";
import { BookActions, CoReadingCover, readingPercent } from "./CoReadingBook";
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
}: {
  view: CoReadingViewProps;
  refresh: () => void;
  loading: boolean;
}) {
  const [bookId, setBookId] = useState<string | null>(null);
  const books = view.lobbyBooks.filter((book) => book.status !== "taken_down");
  const current = books.find((b) => b.id === bookId);
  if (bookId !== null && !current) setBookId(null);
  if (!books.length)
    return loading ? (
      <LoadingPlate>正在加载共读书目…</LoadingPlate>
    ) : (
      <EmptyPlate
        illustration="coreading"
        title="共读室"
        description="在这里报名共读，读到同一章时，看看书友们留下的批注。"
        primaryAction={
          <ArictiaButton onClick={view.isLoggedIn ? refresh : view.onRequireLogin}>
            {view.isLoggedIn ? "刷新书目" : "登录破晓账号"}
          </ArictiaButton>
        }
      />
    );
  return (
    <div className="space-y-8">
      {(["active", "concluded"] as const).map((status) => {
        const group = books.filter((b) => b.status === status);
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
              {group.map((book, index) => (
                <BookCard
                  key={book.id}
                  eager={index === 0}
                  book={book}
                  view={view}
                  onDetail={() => setBookId(book.id)}
                />
              ))}
            </div>
          </section>
        );
      })}
      <Fleuron className="mx-auto text-[var(--ink-muted)]" />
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
  view,
  onDetail,
  eager,
}: {
  book: CoReadingBookSummary;
  view: CoReadingViewProps;
  onDetail: () => void;
  eager: boolean;
}) {
  const ended = book.status === "concluded";
  const percent = readingPercent(book);
  const meta = [
    book.totalChapters && `共 ${book.totalChapters} 章`,
    book.enrolledCount && `${book.enrolledCount} 位书友`,
    book.bubbleCount && `${book.bubbleCount} 条批注`,
    book.essayCount && `${book.essayCount} 篇长评`,
  ].filter(Boolean);
  return (
    <PaperCard className="@container relative flex min-w-0 flex-col overflow-hidden p-4 sm:p-5">
      <span
        aria-hidden="true"
        className="absolute inset-x-0 top-0 h-[1.5px] bg-[var(--accent-vermilion)]"
      />
      <div className="flex flex-1 items-start gap-4">
        <CoReadingCover book={book} eager={eager} />
        <div className="min-w-0 flex-1">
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
          <p className="ps-ui-label m-0 text-[12px] leading-relaxed text-[var(--ink-muted)]">
            {meta.join(" · ")}
          </p>
        </div>
      </div>
      <div className="mt-4 h-[3px]">
        {book.enrolled && (
          <div
            role="progressbar"
            aria-label="已读章节"
            aria-valuenow={percent}
            className="h-full overflow-hidden rounded-full bg-[var(--bg-whisper)]"
          >
            <div
              className="h-full origin-left bg-[var(--accent-vermilion)] motion-safe:transition-transform motion-safe:duration-500"
              style={{ transform: `scaleX(${percent / 100})` }}
            />
          </div>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <BookActions book={book} view={view} />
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
    </PaperCard>
  );
}
