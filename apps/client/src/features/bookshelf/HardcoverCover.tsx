import { computePaperIndex } from "@/lib/v3-tokens";
import { Icon } from "@/components/primitives";
import type { ShelfBook } from "@/ports/types";

export function HardcoverCover({
  book,
  size = "grid",
  selected = false,
  selecting = false,
}: Readonly<{
  book: ShelfBook;
  size?: "grid" | "thumb" | "detail";
  selected?: boolean;
  selecting?: boolean;
}>) {
  const paperIdx = computePaperIndex(book.stableIdentity);
  const hasRealCover = Boolean(book.coverUrl);
  const isWideCover = Boolean(book.coverAspectRatio && book.coverAspectRatio > 1.08);
  const isBindingIssue =
    book.bindingStatus === "missing" ||
    book.bindingStatus === "permission_lost" ||
    book.bindingStatus === "offline";

  return (
    <div
      data-paper-index={paperIdx}
      className={`ps-book-cover relative select-none ${
        selected
          ? "ring-2 ring-[var(--accent-vermilion)] ring-offset-2 ring-offset-[var(--bg-page)]"
          : ""
      }`}
    >
      {/* Realistic 6px left binding crease highlight */}
      <span aria-hidden="true" className="ps-book-crease" />

      {hasRealCover ? (
        isWideCover ? (
          /* Wide landscape cover: framed upper artwork + clean typographic plate below */
          <div className="flex h-full w-full flex-col bg-[var(--bg-sheet)]">
            <div className="relative h-[62%] w-full overflow-hidden bg-[var(--bg-whisper)]">
              <img
                src={book.coverUrl!}
                alt={book.title}
                className="h-full w-full object-cover"
                loading="lazy"
              />
            </div>
            <div className="flex flex-1 flex-col justify-between px-2.5 py-2 pl-3">
              <div className="ps-display-title line-clamp-2 text-[11.5px] leading-snug text-[var(--ink-primary)]">
                {book.title}
              </div>
              {size !== "thumb" ? (
                <div className="ps-ui-label truncate text-[10px] text-[var(--ink-muted)]">
                  {book.author}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <img
            src={book.coverUrl!}
            alt={book.title}
            className="h-full w-full object-cover"
            loading="lazy"
          />
        )
      ) : (
        /* Graceful PowlShaw paper typographic cover ONLY when no embedded cover exists */
        <div
          className={`flex h-full w-full flex-col justify-between ${
            size === "thumb" ? "items-center justify-center p-1.5 pl-2.5 text-center" : "p-3 pl-3.5"
          }`}
        >
          {size === "thumb" ? (
            <div className="flex flex-col items-center gap-1">
              <span className="ps-display-title text-[16px] leading-none text-[var(--ink-primary)]">
                {book.title.trim().charAt(0).toUpperCase() || "书"}
              </span>
              <span className="ps-tabular text-[8.5px] tracking-wider text-[var(--ink-muted)]">
                {book.format === "COREADING" ? "共读" : book.format}
              </span>
            </div>
          ) : (
            <div className="min-w-0">
              <div className="mb-2 h-[1px] w-5 bg-[var(--ink-primary)] opacity-25" />
              <div
                className={`ps-display-title text-[var(--ink-primary)] ${
                  size === "detail"
                    ? "line-clamp-4 text-[16px] leading-snug"
                    : "line-clamp-4 text-[13.5px] leading-snug"
                }`}
              >
                {book.title}
              </div>
            </div>
          )}

          {size !== "thumb" ? (
            <div className="flex items-end justify-between gap-1.5 border-t border-[var(--border-hair)] pt-1.5">
              <span className="ps-ui-label min-w-0 truncate text-[10.5px] text-[var(--ink-secondary)]">
                {book.author}
              </span>
              <span className="ps-tabular shrink-0 text-[9.5px] tracking-wider text-[var(--ink-muted)]">
                {book.format === "COREADING" ? "共读" : book.format}
              </span>
            </div>
          ) : null}
        </div>
      )}

      {/* Restrained co-reading vermilion bookmark ribbon (ONLY for enrolled co-reading books) */}
      {book.origin === "coreading" ? (
        <span
          aria-label="共读书"
          title="共读书"
          className="absolute top-0 right-2.5 z-10 h-3.5 w-[3.5px] rounded-b-[2px] bg-[var(--accent-vermilion)] shadow-xs"
        />
      ) : null}

      {/* Missing / disconnected linked file subtle bottom-left status */}
      {isBindingIssue && size !== "thumb" ? (
        <span className="ps-ui-label absolute bottom-1.5 left-2 z-10 inline-flex items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--bg-sheet)_90%,transparent)] px-2 py-0.5 text-[10px] text-[var(--accent-vermilion-ink)] backdrop-blur-xs">
          <Icon name="link" size={10} />
          需重连
        </span>
      ) : null}

      {/* Multi-select indicator */}
      {selecting ? (
        <span
          aria-hidden="true"
          className={`absolute top-2 left-2.5 z-20 flex h-5 w-5 items-center justify-center rounded-full border transition-colors ${
            selected
              ? "border-[var(--accent-vermilion)] bg-[var(--accent-vermilion)] text-white"
              : "border-[var(--ink-primary)] bg-[color-mix(in_oklab,var(--bg-sheet)_85%,transparent)] text-transparent"
          }`}
        >
          <Icon name="check" size={12} />
        </span>
      ) : null}
    </div>
  );
}
