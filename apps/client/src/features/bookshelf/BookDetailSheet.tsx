import { lazy, Suspense } from "react";
import { WarmDialog } from "@/components/primitives";
import { BookActions, type BookActionHandlers } from "./BookActionSheet";
import type { BookJourneyActions } from "./BookJourney";
import { HardcoverCover } from "./HardcoverCover";
import type { ShelfBook } from "@/ports/types";

const BookJourney = lazy(() => import("./BookJourney"));

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BookDetailSheet({
  book,
  onClose,
  onOpenBook,
  onOpenBookAtLocation,
  onLoadBookJourney,
  ...actions
}: BookJourneyActions &
  BookActionHandlers &
  Readonly<{
    book: ShelfBook | null;
    onClose: () => void;
    onOpenBook: (book: ShelfBook) => void;
  }>) {
  const started =
    book &&
    (book.isFinished ||
      book.progressPercent > 0 ||
      book.currentChapterIndex > 0 ||
      book.completedChapterKeys.length > 0);
  return (
    <WarmDialog
      open={Boolean(book)}
      onClose={onClose}
      title="书籍详情"
      widthClass="w-[min(560px,calc(100vw-24px))] [--ps-radius-modal:2px] [--ps-radius-book-edge:2px] [&>.ps-drawer-scroll]:contents [&_.ps-touch-btn]:rounded-[2px] [&_.ps-touch-btn]:border [&_.ps-touch-btn]:border-[var(--border-control)]"
    >
      {/* The dialog's default scroll wrapper uses display: contents to keep one scroll area. */}
      {book ? (
        <div className="ps-drawer-scroll min-h-0 overflow-y-auto px-5 py-4">
          <div className="flex flex-col gap-4">
            <div className="flex gap-4">
              <div className="w-[104px] shrink-0">
                <HardcoverCover book={book} size="detail" />
              </div>
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <h2 className="ps-display-title m-0 text-[20px] text-[var(--ink-primary)]">
                  {book.title}
                </h2>
                <p className="ps-ui-label mt-1.5 mb-3 text-[13px] text-[var(--ink-secondary)]">
                  {book.author.trim() || "未知作者"}
                </p>
                <p className="ps-ui-label m-0 text-[12px] text-[var(--ink-secondary)]">
                  {book.format === "COREADING" ? "共读" : book.format}
                  {" · "}
                  {book.storageMode === "link" ? "关联原文件" : "本机副本"}
                  {book.fileSizeBytes > 0 ? ` · ${formatBytes(book.fileSizeBytes)}` : null}
                </p>
              </div>
            </div>

            <p className="ps-display-title m-0 border-t border-[var(--border-hair)] pt-4 text-[16px] text-[var(--ink-primary)] tabular-nums">
              {book.isFinished
                ? "已读完"
                : started
                  ? `第 ${book.currentChapterIndex + 1} 章 · ${Math.round(book.progressPercent)}%`
                  : "未开始阅读"}
            </p>

            <button
              type="button"
              onClick={() => onOpenBook(book)}
              className="ps-ui-label min-h-[44px] min-w-[44px] w-full cursor-pointer rounded-[2px] border border-[var(--border-control)] bg-[var(--ink-primary)] px-4 text-[14px] text-[var(--bg-sheet)]"
            >
              {started && !book.isFinished ? "继续阅读" : "开始阅读"}
            </button>

            <Suspense
              fallback={
                <p role="status" className="ps-ui-label m-0">
                  正在加载阅读记录…
                </p>
              }
            >
              <BookJourney
                key={book.id}
                book={book}
                onLoadBookJourney={onLoadBookJourney}
                onOpenChapter={(index) => {
                  if (!onOpenBookAtLocation) return onOpenBook(book);
                  onClose();
                  onOpenBookAtLocation(book.id, index);
                }}
              />
            </Suspense>

            {book.description ? (
              <p className="ps-prose m-0 text-[14px] leading-relaxed text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                {book.description}
              </p>
            ) : null}

            <BookActions book={book} {...actions} />
          </div>
        </div>
      ) : null}
    </WarmDialog>
  );
}
