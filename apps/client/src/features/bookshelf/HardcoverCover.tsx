import { useState } from "react";
import { computePaperIndex } from "@/lib/v3-tokens";
import { Icon } from "@/components/primitives";
import type { ShelfBook } from "@/ports/types";
import { authorIsKnown } from "./bookshelf-state";

// Mix into the active sheet so all five pigments follow the selected paper, including OLED.
const PAPER_WASHES = [
  "color-mix(in oklab, #c5933d 19%, var(--bg-sheet))",
  "color-mix(in oklab, #29836b 18%, var(--bg-sheet))",
  "color-mix(in oklab, #386698 20%, var(--bg-sheet))",
  "color-mix(in oklab, #b17515 25%, var(--bg-sheet))",
  "color-mix(in oklab, #625e72 20%, var(--bg-sheet))",
] as const;

function displayFormat(book: ShelfBook) {
  if (book.format === "FIXED_EPUB") return "EPUB";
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
  const thumb = size === "thumb";
  const monogram = thumb ? firstGrapheme(book.title) : "";
  const author = authorIsKnown(book) ? book.author.trim() : "";
  const progress = book.isFinished ? 100 : Math.min(100, Math.max(0, book.progressPercent));
  const hasRealCover = Boolean(book.coverUrl && book.coverUrl !== failedSrc);
  const hasBindingIssue =
    book.bindingStatus === "missing" ||
    book.bindingStatus === "permission_lost" ||
    book.bindingStatus === "offline";

  return (
    <div
      data-paper-index={paperIndex}
      data-cover-kind={hasRealCover ? "image" : "typographic"}
      style={{ backgroundColor: PAPER_WASHES[paperIndex] }}
      className={`ps-book-cover relative w-full select-none motion-reduce:transform-none! motion-reduce:transition-none! [container-type:inline-size] [--ps-radius-book-spine:0px] [--ps-radius-book-edge:4px] ${
        selecting && selected ? "outline-2 outline-offset-2 outline-[var(--ink-primary)]" : ""
      }`}
    >
      <span aria-hidden="true" className="ps-book-crease" />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 z-[2] w-[clamp(5px,7%,11px)] border-r border-[color-mix(in_oklab,var(--ink-primary)_14%,transparent)] bg-[color-mix(in_oklab,var(--ink-primary)_4%,transparent)] shadow-[1px_0_0_#ffffff26]"
      />
      {hasRealCover ? (
        <img
          src={book.coverUrl!}
          alt={book.title}
          className="h-full w-full object-cover"
          loading="lazy"
          onError={() => setFailedSrc(book.coverUrl ?? null)}
        />
      ) : thumb ? (
        <span className="ps-display-title flex h-full items-center justify-center pl-1 text-[17px] text-[var(--ink-primary)]">
          {/^[a-z]$/.test(monogram) ? monogram.toUpperCase() : monogram}
        </span>
      ) : (
        <div className="grid h-full grid-rows-[78%_22%]">
          <div
            className={`flex min-w-0 flex-col justify-center gap-1.5 pl-[13%] pr-[6%] ${selecting ? "pt-7" : ""}`}
          >
            <span
              className={`ps-display-title text-balance text-[clamp(13px,13cqi,17px)] leading-[1.3] text-[var(--ink-primary)] [overflow-wrap:anywhere] ${
                selecting && author
                  ? "line-clamp-2 @[128px]:line-clamp-3"
                  : "line-clamp-3 @[128px]:line-clamp-4"
              }`}
            >
              {book.title}
            </span>
            {author ? (
              <span className="ps-ui-label line-clamp-2 hyphens-none text-balance text-[12px] leading-tight text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                {author}
              </span>
            ) : null}
          </div>
          <div className="flex min-w-0 items-center bg-[color-mix(in_oklab,var(--ink-primary)_5%,transparent)] pl-[13%] pr-[6%]">
            <span className="ps-ui-label tracking-[0.08em] text-[var(--ink-secondary)]">
              {displayFormat(book)}
            </span>
          </div>
          {progress > 0 ? (
            <span
              aria-hidden="true"
              className="absolute bottom-0 left-0 h-[1.5px] bg-[var(--ink-primary)]"
              style={{ width: `${progress}%` }}
            />
          ) : null}
        </div>
      )}
      {book.origin === "coreading" && !thumb ? (
        <span
          aria-label="共读书"
          title="共读书"
          className="absolute right-2.5 top-0 z-10 h-3.5 w-[3px] bg-[var(--accent-vermilion-ink)]"
        />
      ) : null}

      {hasBindingIssue && !thumb ? (
        <span className="ps-ui-label absolute bottom-1.5 left-[10%] z-10 inline-flex items-center gap-1 rounded-[4px] bg-[var(--bg-sheet)] px-1 py-0.5 text-[12px] text-[var(--ink-primary)] shadow-none">
          <Icon name="link" size={10} />
          需重连
        </span>
      ) : null}

      {selecting ? (
        <span
          aria-hidden="true"
          className={`absolute z-20 flex h-5 w-5 items-center justify-center rounded-[4px] border motion-safe:transition-colors ${
            thumb ? "left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" : "left-2.5 top-2"
          } ${
            selected
              ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-page)]"
              : "border-[var(--ink-primary)] bg-[var(--bg-sheet)] text-transparent"
          }`}
        >
          <Icon name="check" size={12} />
        </span>
      ) : null}
    </div>
  );
}
