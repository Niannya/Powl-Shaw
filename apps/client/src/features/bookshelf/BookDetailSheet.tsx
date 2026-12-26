import { lazy, Suspense } from "react";
import { Icon, WarmDialog } from "@/components/primitives";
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
  onEditMetadata,
  onManageGroups,
  onDownload,
  onRelink,
  onToggleFinished,
  onResetProgress,
  onRemove,
}: BookJourneyActions &
  Readonly<{
    book: ShelfBook | null;
    onClose: () => void;
    onOpenBook: (book: ShelfBook) => void;
    onEditMetadata: () => void;
    onManageGroups: () => void;
    onDownload: () => void;
    onRelink: () => void;
    onToggleFinished: () => void;
    onResetProgress: () => void;
    onRemove: () => void;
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
      widthClass="w-[min(560px,calc(100vw-24px))]"
    >
      {book ? (
        <div className="flex flex-col gap-4">
          <div className="flex gap-4">
            <div className="w-[104px] shrink-0">
              <HardcoverCover book={book} size="detail" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="ps-display-title m-0 line-clamp-3 text-[20px] text-[var(--ink-primary)]">
                {book.title}
              </h2>
              <p className="ps-ui-label mt-1.5 mb-3 text-[13px] text-[var(--ink-secondary)]">
                {book.author.trim() && book.author !== "未知作者" ? book.author : "本地文档"}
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
                ? `读到 第 ${book.currentChapterIndex + 1} 章 · ${Math.round(book.progressPercent)}%`
                : "还没开始读"}
          </p>

          <button type="button" onClick={() => onOpenBook(book)} className="ps-arictia-btn w-full">
            <Icon name="book-open" size={16} />
            {started && !book.isFinished ? "继续阅读" : "开始阅读"}
          </button>

          <Suspense
            fallback={
              <p role="status" className="ps-ui-label m-0">
                正在读取阅读记录…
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

          <div className="grid gap-1 border-t border-[var(--border-hair)] pt-2">
            <button
              type="button"
              onClick={onEditMetadata}
              className="ps-ui-label flex min-h-[44px] items-center gap-2 border-0 bg-transparent px-2 text-left text-[13px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="edit" size={16} /> 编辑信息与换封面
            </button>
            <button
              type="button"
              onClick={onManageGroups}
              className="ps-ui-label flex min-h-[44px] items-center gap-2 border-0 bg-transparent px-2 text-left text-[13px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="tag" size={16} /> 管理分组
            </button>
            {book.origin === "coreading" ? (
              <button
                type="button"
                onClick={onDownload}
                className="ps-ui-label flex min-h-[44px] items-center gap-2 border-0 bg-transparent px-2 text-left text-[13px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name="download" size={16} /> 下载 / 更新离线内容
              </button>
            ) : null}
            {book.storageMode === "link" && book.bindingStatus !== "ready" ? (
              <button
                type="button"
                onClick={onRelink}
                className="ps-ui-label flex min-h-[44px] items-center gap-2 border-0 bg-transparent px-2 text-left text-[13px] text-[var(--accent-vermilion-ink)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name="link" size={16} /> 重新关联原文件
              </button>
            ) : null}
            <button
              type="button"
              onClick={onToggleFinished}
              className="ps-ui-label flex min-h-[44px] items-center gap-2 border-0 bg-transparent px-2 text-left text-[13px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="check" size={16} /> {book.isFinished ? "标记为未读完" : "标为已读完"}
            </button>
            <button
              type="button"
              onClick={onResetProgress}
              className="ps-ui-label flex min-h-[44px] items-center gap-2 border-0 bg-transparent px-2 text-left text-[13px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="rotate-ccw" size={16} /> 重置进度
            </button>
            <button
              type="button"
              onClick={onRemove}
              className="ps-ui-label flex min-h-[44px] items-center gap-2 border-0 bg-transparent px-2 text-left text-[13px] text-[var(--accent-vermilion-ink)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="trash" size={16} /> 从书架移除
            </button>
          </div>
          <p className="ps-ui-label m-0 text-[12px] text-[var(--ink-secondary)]">
            从书架移除后，笔记和原文件都会保留。
          </p>
        </div>
      ) : null}
    </WarmDialog>
  );
}
