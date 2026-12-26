import { HardcoverCover } from "./HardcoverCover";
import { Stamp } from "@/components/primitives";
import type { ShelfBook } from "@/ports/types";

function progress(book: ShelfBook) {
  return Math.min(100, Math.max(0, Math.round(book.progressPercent)));
}

function chapterLabel(book: ShelfBook) {
  return (
    book.currentChapterTitle ||
    (book.totalChapters > 0 ? `第 ${book.currentChapterIndex + 1} 章` : "继续阅读")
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

  return (
    <div className="mb-5">
      <div className="lg:hidden">
        <section className="ps-card relative border-t-[1.5px] border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-2.5 shadow-none">
          <div className="flex min-h-[86px] items-center gap-3">
            <div className="w-[46px] shrink-0">
              <HardcoverCover book={book} size="thumb" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="ps-display-title truncate text-[15px] text-[var(--ink-primary)]">
                  {book.title}
                </span>
                {book.origin === "coreading" ? <Stamp tone="vermilion">共读</Stamp> : null}
              </div>
              <div className="ps-ui-label mt-1 truncate text-[12px] text-[var(--ink-muted)]">
                {chapterLabel(book)} · <span className="ps-tabular">{percent}%</span>
              </div>
              <div className="mt-2 h-px w-full overflow-hidden bg-[var(--bg-whisper)]">
                <div
                  className="h-full bg-[var(--accent-vermilion)]"
                  style={{ width: `${percent}%` }}
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => onOpenBook(book)}
              className="ps-focus-inset ps-ui-label min-h-[44px] shrink-0 border-0 border-b border-[var(--accent-vermilion)] bg-transparent px-2 text-[12.5px] text-[var(--ink-primary)] cursor-pointer"
            >
              继续阅读
            </button>
          </div>
        </section>
      </div>

      <div className="hidden items-stretch gap-4 lg:flex">
        <section className="ps-card relative flex w-full max-w-[560px] items-center gap-4 border-t-[1.5px] border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-4 shadow-none">
          <div className="w-[72px] shrink-0">
            <HardcoverCover book={book} size="thumb" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="ps-ui-label mb-1 text-[11px] tracking-[0.16em] text-[var(--accent-vermilion-ink)]">
              继续阅读
            </div>
            <div className="ps-display-title truncate text-[19px] text-[var(--ink-primary)]">
              {book.title}
            </div>
            <div className="ps-ui-label mt-1 truncate text-[13px] text-[var(--ink-secondary)]">
              {chapterLabel(book)}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <div className="h-px flex-1 overflow-hidden bg-[var(--bg-whisper)]">
                <div
                  className="h-full bg-[var(--accent-vermilion)]"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <span className="ps-tabular text-[12px] text-[var(--ink-muted)]">{percent}%</span>
            </div>
            <div className="ps-ui-label mt-2 text-[11.5px] text-[var(--ink-muted)]">
              {book.totalChapters > 0
                ? `${book.currentChapterIndex + 1} / ${book.totalChapters} 章`
                : "本地文档"}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenBook(book)}
            className="ps-focus-inset ps-ui-label min-h-[44px] shrink-0 border-0 border-b border-[var(--accent-vermilion)] bg-transparent px-2 text-[13px] text-[var(--ink-primary)] cursor-pointer"
          >
            恢复阅读
          </button>
        </section>

        {quickResume.length > 0 ? (
          <section className="ps-card flex min-w-[250px] max-w-[330px] flex-1 flex-col justify-center gap-2.5 bg-[var(--bg-sheet)] p-4 shadow-none">
            <div className="ps-ui-label text-[11px] tracking-[0.14em] text-[var(--ink-muted)]">
              最近打开
            </div>
            {quickResume.map((item) => (
              <button
                type="button"
                key={item.id}
                onClick={() => onOpenBook(item)}
                className="ps-focus-inset flex min-h-[44px] items-center gap-2 border-0 bg-transparent px-0 text-left cursor-pointer"
              >
                <span className="h-5 w-[3px] shrink-0 rounded-full bg-[var(--accent-vermilion)]" />
                <span className="min-w-0 flex-1 truncate ps-ui-label text-[13px] text-[var(--ink-primary)]">
                  {item.title}
                </span>
                <span className="ps-tabular text-[11px] text-[var(--ink-muted)]">
                  {progress(item)}%
                </span>
              </button>
            ))}
          </section>
        ) : null}
      </div>
    </div>
  );
}
