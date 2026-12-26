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
  const metadata = book
    ? ([
        ["格式", book.format === "COREADING" ? "共读" : book.format],
        ["存储", book.storageMode === "link" ? "关联原文件" : "本机副本"],
        ["大小", book.fileSizeBytes > 0 ? formatBytes(book.fileSizeBytes) : "未知"],
        [
          "进度",
          book.isFinished
            ? "已读完"
            : started
              ? `第 ${book.currentChapterIndex + 1} 章 · ${Math.round(book.progressPercent)}%`
              : "未开始阅读",
        ],
      ] as const)
    : [];
  return (
    <WarmDialog
      open={Boolean(book)}
      onClose={onClose}
      title="书籍详情"
      widthClass="w-[min(560px,calc(100vw-24px))]"
    >
      {book ? (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-[104px_minmax(0,1fr)] items-start gap-4">
            <div className="w-[104px] shrink-0">
              <HardcoverCover book={book} size="detail" />
            </div>
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <h2 className="ps-display-title m-0 line-clamp-4 text-[20px] text-[var(--ink-primary)]">
                {book.title}
              </h2>
              <p className="ps-ui-label mt-1.5 mb-0 text-[13px] text-[var(--ink-secondary)]">
                {book.author.trim() || "未知作者"}
              </p>
            </div>
          </div>

          <dl className="grid grid-cols-2 border-y border-[var(--border-hair)]">
            {metadata.map(([label, value], index) => (
              <div
                key={label}
                className={`min-w-0 py-2.5 ${index < 2 ? "border-b border-[var(--border-hair)]" : ""} ${index % 2 === 1 ? "border-l border-[var(--border-hair)] pl-3" : "pr-3"}`}
              >
                <dt className="ps-ui-label m-0 text-[11px] text-[var(--ink-secondary)]">{label}</dt>
                <dd className="ps-ui-label m-0 mt-1 text-[13px] text-[var(--ink-primary)] [overflow-wrap:anywhere]">
                  {value}
                </dd>
              </div>
            ))}
          </dl>

          <button
            type="button"
            onClick={() => onOpenBook(book)}
            className="ps-ui-label min-h-[44px] min-w-[44px] w-full cursor-pointer rounded-[5px] border border-[var(--border-control)] bg-[var(--ink-primary)] px-4 text-[14px] text-[var(--bg-sheet)]"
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
      ) : null}
    </WarmDialog>
  );
}
