import { useState } from "react";
import { computePaperIndex } from "@/lib/v3-tokens";
import { Icon } from "@/components/primitives";
import type { ShelfBook } from "@/ports/types";

function hasAuthor(book: ShelfBook) {
  const author = book.author.trim();
  return Boolean(author) && author !== "未知作者" && author !== "Unknown author";
}

function displayFormat(book: ShelfBook) {
  return book.format === "COREADING" ? "共读" : book.format;
}

function firstGrapheme(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return "书";
  const Segmenter = (
    Intl as unknown as {
      Segmenter?: new (
        locales?: string | string[],
        options?: { granularity: "grapheme" },
      ) => { segment: (value: string) => Iterable<{ segment: string }> };
    }
  ).Segmenter;
  if (Segmenter) {
    const first = Array.from(
      new Segmenter(undefined, { granularity: "grapheme" }).segment(trimmed),
    )[0];
    if (first?.segment) return first.segment;
  }
  return Array.from(trimmed)[0] || "书";
}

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
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const paperIndex = computePaperIndex(book.stableIdentity);
  const monogram = firstGrapheme(book.title);
  const thumbMonogram = /^[a-z]$/.test(monogram) ? monogram.toUpperCase() : monogram;
  const hasRealCover = Boolean(book.coverUrl && book.coverUrl !== failedSrc);
  const hasBindingIssue =
    book.bindingStatus === "missing" ||
    book.bindingStatus === "permission_lost" ||
    book.bindingStatus === "offline";

  return (
    <div
      data-paper-index={paperIndex}
      data-cover-kind={hasRealCover ? "image" : "typographic"}
      className={`ps-book-cover relative select-none ${
        selected
          ? "ring-2 ring-[var(--accent-vermilion)] ring-offset-2 ring-offset-[var(--bg-page)]"
          : ""
      }`}
    >
      <span aria-hidden="true" className="ps-book-crease" />

      {hasRealCover ? (
        <img
          src={book.coverUrl!}
          alt={book.title}
          className="h-full w-full object-cover"
          loading="lazy"
          onError={() => setFailedSrc(book.coverUrl ?? null)}
        />
      ) : (
        <div
          className={`relative flex h-full w-full flex-col justify-between overflow-hidden ${
            size === "thumb" ? "items-center justify-center p-1.5 pl-2.5 text-center" : "p-3 pl-3.5"
          }`}
        >
          <span
            aria-hidden="true"
            className="absolute inset-y-0 left-[22%] w-px bg-[var(--ink-primary)] opacity-[0.08]"
          />
          <span
            aria-hidden="true"
            className="absolute inset-y-0 right-[18%] w-px bg-[var(--ink-primary)] opacity-[0.06]"
          />
          <span
            aria-hidden="true"
            className="absolute right-2.5 top-2.5 h-2.5 w-2.5 border border-[var(--ink-muted)] opacity-40"
          />
          {size === "thumb" ? (
            <div className="flex min-w-0 flex-col items-center gap-1 whitespace-nowrap">
              <span className="ps-display-title text-[15px] leading-tight text-[var(--ink-primary)]">
                {thumbMonogram}
              </span>
              <span className="ps-ui-label text-[12px] tracking-wider text-[var(--ink-muted)] opacity-70">
                {displayFormat(book)}
              </span>
            </div>
          ) : (
            <div className="min-w-0">
              <div className="mb-2 h-px w-7 bg-[var(--accent-vermilion)] opacity-75" />
              <div
                className={`ps-display-title text-[var(--ink-primary)] ${
                  size === "detail"
                    ? "line-clamp-5 text-[16px] leading-snug"
                    : "line-clamp-4 text-[13.5px] leading-snug"
                }`}
              >
                {book.title}
              </div>
            </div>
          )}

          {size !== "thumb" ? (
            <div className="relative z-[1] flex items-end gap-1.5 border-t border-[var(--border-hair)] pt-1.5">
              {hasAuthor(book) ? (
                <span className="ps-ui-label min-w-0 truncate text-[10.5px] text-[var(--ink-secondary)]">
                  {book.author}
                </span>
              ) : null}
              <span className="ps-ui-label ml-auto shrink-0 text-[12px] tracking-wider text-[var(--ink-muted)] opacity-70">
                {displayFormat(book)}
              </span>
            </div>
          ) : null}

          {size !== "thumb" ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[22%] bg-[var(--ink-primary)] opacity-[0.06]" />
          ) : null}
        </div>
      )}

      {book.origin === "coreading" ? (
        <span
          aria-label="共读书"
          title="共读书"
          className="absolute right-2.5 top-0 z-10 h-3.5 w-[3px] rounded-b-[2px] bg-[var(--accent-vermilion)] shadow-sm"
        />
      ) : null}

      {hasBindingIssue && size !== "thumb" ? (
        <span className="ps-ui-label absolute bottom-1.5 left-2 z-10 inline-flex items-center gap-1 border border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-2 py-0.5 text-[10px] text-[var(--accent-vermilion-ink)]">
          <Icon name="link" size={10} />
          需重连
        </span>
      ) : null}

      {selecting ? (
        <span
          aria-hidden="true"
          className={`absolute left-2.5 top-2 z-20 flex h-5 w-5 items-center justify-center rounded-[var(--ps-radius-control)] border transition-colors ${
            selected
              ? "border-[var(--accent-vermilion)] bg-[var(--accent-vermilion)] text-white"
              : "border-[var(--ink-primary)] bg-[var(--bg-sheet)] text-transparent"
          }`}
        >
          <Icon name="check" size={12} />
        </span>
      ) : null}
    </div>
  );
}
