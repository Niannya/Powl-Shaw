import { HardcoverCover } from "./HardcoverCover";
import { Stamp } from "@/components/primitives";
import type { ShelfBook } from "@/ports/types";

function progress(book: ShelfBook) {
  return book.isFinished ? 100 : Math.min(100, Math.max(0, Math.round(book.progressPercent)));
}

function chapterLabel(book: ShelfBook) {
  return (
    book.currentChapterTitle ||
    (book.totalChapters > 0 ? `第 ${book.currentChapterIndex + 1} 章` : null)
  );
}

export function ContinueReadingBanner({
  book,
  recentBooks,
  onOpenBook,
}: Readonly<{
  book: ShelfBook;
  recentBooks: readonly ShelfBook[];
  onOpenBook: (book: ShelfBook) => void;
}>) {
  const percent = progress(book);
  const quickResume = recentBooks.filter((item) => item.id !== book.id).slice(0, 2);
  const chapter = chapterLabel(book);

  return (
    <div className="mb-5">
      <section className="flex min-w-0 items-center gap-3 rounded-[5px] border border-[var(--border-hair)] bg-[color-mix(in_oklab,var(--bg-sheet)_42%,var(--bg-page))] p-3 sm:gap-4 sm:px-4">
        <div className="w-[44px] shrink-0">
          <HardcoverCover book={book} size="thumb" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="ps-display-title line-clamp-2 min-w-0 text-balance text-[16px] leading-snug text-[var(--ink-primary)]">
              {book.title}
            </span>
            {book.origin === "coreading" ? <Stamp tone="vermilion">共读</Stamp> : null}
          </div>
          <div className="ps-ui-label mt-1 flex min-w-0 items-baseline gap-2 text-[var(--ink-secondary)]">
            {chapter ? <span className="truncate">{chapter}</span> : null}
            <span className="ps-tabular shrink-0">{percent}%</span>
          </div>
          <div className="mt-2 h-[1.5px] overflow-hidden bg-[var(--border-hair)]">
            <div
              className="h-full bg-[var(--accent-vermilion-ink)]"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
        <button
          type="button"
          onClick={() => onOpenBook(book)}
          className="ps-focus-inset ps-pressable min-h-[44px] min-w-[44px] shrink-0 cursor-pointer rounded-[5px] border-0 bg-transparent px-1 text-[14px] font-medium text-[var(--accent-vermilion-ink)] hover:bg-[var(--bg-whisper)] sm:px-3"
        >
          继续阅读
        </button>
      </section>
      {quickResume.length > 0 ? (
        <div className="mt-1 hidden items-center gap-5 px-1 lg:flex">
          <span className="ps-ui-label shrink-0 text-[var(--ink-secondary)]">最近打开</span>
          {quickResume.map((item) => (
            <button
              type="button"
              key={item.id}
              onClick={() => onOpenBook(item)}
              className="ps-focus-inset ps-ui-label flex min-h-[44px] min-w-[44px] max-w-[35%] cursor-pointer items-center gap-2 rounded-[5px] border-0 bg-transparent px-1 text-left text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <span className="truncate">{item.title}</span>
              <span className="ps-tabular shrink-0">{progress(item)}%</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
