import { useState } from "react";
import { AsyncActionButton, Icon } from "@/components/primitives";
import type { CoReadingBookSummary } from "@/ports/types";
import type { CoReadingViewProps } from "./CoReadingView";
import { control, pill, selected } from "./CommunityControls";

export function CoReadingCover({
  book,
  eager = false,
}: {
  book: CoReadingBookSummary;
  eager?: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return (
    <div
      aria-hidden="true"
      className="ps-book-cover w-[78px] shrink-0 self-start sm:w-[86px]"
      data-paper-index={book.status === "active" ? 2 : 3}
    >
      <span className="ps-book-crease" />
      {book.coverUrl && book.coverUrl !== failedUrl ? (
        <img
          key={book.coverUrl}
          src={book.coverUrl}
          alt=""
          loading={eager ? "eager" : "lazy"}
          className="absolute inset-0 h-full w-full object-cover"
          onError={() => setFailedUrl(book.coverUrl ?? null)}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col justify-between px-2 py-2.5 pl-3">
          <span className="ps-display-title line-clamp-3 text-[14px] leading-snug [overflow-wrap:anywhere]">
            {book.title}
          </span>
          <span className="h-px w-5 bg-[var(--accent-vermilion)]" />
          <span className="ps-ui-label truncate text-[12px] text-[var(--ink-secondary)]">
            {book.author}
          </span>
        </div>
      )}
    </div>
  );
}

export function readingPercent(book: CoReadingBookSummary) {
  return book.totalChapters
    ? Math.max(
        0,
        Math.min(100, Math.round((book.viewerCompletedChapters * 100) / book.totalChapters)),
      )
    : 0;
}

export function BookActions({
  book,
  view,
}: {
  book: CoReadingBookSummary;
  view: CoReadingViewProps;
}) {
  const enrollLabel = book.status === "concluded" ? "补报名共读" : "加入共读";
  const enrollStyle =
    pill +
    " w-[116px] justify-center border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] text-[var(--accent-vermilion-ink)]";
  if (!view.isLoggedIn && !book.enrolled) {
    return (
      <button type="button" className={enrollStyle + " ps-pressable"} onClick={view.onRequireLogin}>
        {enrollLabel}
      </button>
    );
  }
  const percent = readingPercent(book);
  return (
    <AsyncActionButton
      className={enrollStyle}
      action={() => view.onEnrollBook(book.id)}
      doneLabel="已加入"
      errorLabel="报名失败，重试"
      completed={book.enrolled}
      completedContent={
        <>
          <button
            type="button"
            className={pill + " " + selected + " ps-pressable"}
            onClick={() => view.onOpenCoReadingBook(book.id)}
          >
            {percent ? "继续阅读" : "开始阅读"}
            {percent > 0 && <span className="ps-tabular">{percent}%</span>}
          </button>
          <AsyncActionButton
            className={control + " w-[116px]"}
            action={() => view.onDownloadOffline(book.id)}
            doneLabel="已离线"
            errorLabel="下载失败，重试"
            completed={book.offlineCached}
            completedContent={
              <span className="ps-ui-label inline-flex min-h-11 w-[116px] items-center justify-center gap-1 text-[13px] text-[var(--ink-secondary)]">
                <Icon size={15} name="check-circle" />
                已离线
              </span>
            }
          >
            <Icon size={15} name="download" />
            下载整本离线
          </AsyncActionButton>
        </>
      }
    >
      {enrollLabel}
    </AsyncActionButton>
  );
}
