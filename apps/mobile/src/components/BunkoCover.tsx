/*
 * Refactoring UI Step 1-3 Constraint Brief (BunkoCover & Shelf Grid):
 * - Content Ranking: Primary = Title (Display Serif, balanced wrap) | Secondary = Author & Source Token | Tertiary = Progress hair / Format mono tag
 * - Actions: Single tap opens book (single-layer paper curtain); secondary actions tucked into quiet `⋯`
 * - Tokens: Deterministic 5-tier `paperIndex` (`--cover-bg`), 22% OKLab Obi Strip (`2.5%` day / `4.0%` night), `@container` LOD 0 / 1 / 2
 */
import type { CSSProperties } from "react";
import { computePaperIndex, type BookSourceKind } from "@/lib/mobile-tokens";

export interface BunkoBookItem {
  readonly id: string;
  readonly stableIdentity: string;
  readonly title: string;
  readonly author: string;
  readonly sourceKind: BookSourceKind;
  readonly format: "EPUB" | "TXT" | "MD" | "CBZ" | "固定版式" | "共读" | "合订卷" | "单篇";
  readonly progressPct: number;
  readonly progressLabel: string;
  readonly chapterTitle: string;
  readonly zoneAccent?: "core" | "salon";
  readonly coverImage?: {
    readonly src: string;
    readonly width: number;
    readonly height: number;
  };
}

function classifyTitleLength(title: string): "tiny" | "short" | "medium" | "long" {
  const chars = Array.from(title.replace(/[《》「」『』\s]/g, "")).length;
  if (chars <= 3) return "tiny";
  if (chars <= 6) return "short";
  if (chars <= 14) return "medium";
  return "long";
}

function getObiLabel(book: BunkoBookItem): string {
  if (book.sourceKind === "reading_book") return "共读";
  if (book.sourceKind === "site_anthology") return "合订卷";
  return book.format;
}

/**
 * `@container` 3-Tier Progressive Bunko Cover (`V-06 / A3`):
 * - `LOD 0` (<84px): Desk miniature (stripped author/obi/pause-rule)
 * - `LOD 1` (84-127px): 3-col phone standard cover (short title locked <=0.94rem)
 * - `LOD 2` (>=128px): 2-col / foldable / tablet cover (full scale + pause-rule + inner frame)
 */
export function BunkoCover({
  book,
  onClick,
  showSlotBelow = false,
  className = "",
}: Readonly<{
  book: BunkoBookItem;
  onClick?: () => void;
  showSlotBelow?: boolean;
  className?: string;
}>) {
  const paperIndex = computePaperIndex(book.stableIdentity);
  const titleLen = classifyTitleLength(book.title);
  const isOffprint = book.sourceKind === "site_work";
  const isAnthology = book.sourceKind === "site_anthology";
  const isCoReading = book.sourceKind === "reading_book";
  const isCompleted = book.progressPct >= 100;
  const anthologyColor =
    book.zoneAccent === "salon" ? "var(--zone-salon-accent)" : "var(--accent-vermilion)";

  const imgRatio = book.coverImage
    ? book.coverImage.width / Math.max(1, book.coverImage.height)
    : 0;
  const isNearTwoThirds = imgRatio >= 0.5867 && imgRatio <= 0.7467;
  const isWideTippedIn = imgRatio >= 1.25;

  const wrapperStyle: CSSProperties = {
    position: "relative",
  };

  const innerCard = (
    <div
      data-paper-index={paperIndex}
      data-co-reading={isCoReading ? "true" : undefined}
      className="ps-cover-frame w-full"
      style={
        isAnthology
          ? {
              borderTop: `2px solid ${anthologyColor}`,
            }
          : undefined
      }
    >
      {/* Photo Cover vs Typographic Bunko Cover */}
      {book.coverImage ? (
        isWideTippedIn ? (
          /* 38:62 Tipped-in Plate Hardcover (`A3`) */
          <>
            <div className="ps-cover-spine-groove" />
            <div className="ps-cover-inner justify-between pb-2">
              <div
                className="w-full overflow-hidden border border-[var(--border-hair)]"
                style={{ height: "38%" }}
              >
                <img
                  src={book.coverImage.src}
                  alt=""
                  className="h-full w-full object-cover"
                  loading="lazy"
                />
              </div>
              <div className="mt-2 flex flex-1 flex-col justify-between min-h-0">
                <div className="ps-cover-title" data-len={titleLen}>
                  {book.title}
                </div>
                <div className="ps-cover-author">{book.author}</div>
              </div>
            </div>
          </>
        ) : (
          /* Standard / Tall Photo Cover with Binding Crease */
          <div className="relative h-full w-full">
            <div className="ps-cover-photo-crease" />
            <img
              src={book.coverImage.src}
              alt=""
              className={`h-full w-full ${isNearTwoThirds ? "object-cover" : "object-contain p-1.5"}`}
              loading="lazy"
            />
            {book.progressPct > 0 ? (
              <div
                className="absolute inset-x-0 bottom-0 h-[2px]"
                style={{
                  background: `linear-gradient(90deg, var(--accent-vermilion) ${book.progressPct}%, transparent ${book.progressPct}%)`,
                }}
              />
            ) : null}
          </div>
        )
      ) : (
        /* Typographic Bunko Cover */
        <>
          <div className="ps-cover-spine-groove" />
          {/* Single Source Signature Token */}
          {isCoReading ? (
            <>
              <span
                aria-hidden="true"
                className="absolute top-0 right-[10px] z-[3] block h-[11px] w-[2px]"
                style={{ backgroundColor: "var(--accent-vermilion)" }}
              />
              <span aria-hidden="true" className="ps-cover-co-inner-frame" />
            </>
          ) : null}

          <div className="ps-cover-inner justify-between">
            <div>
              {isOffprint ? (
                /* Offprint double parallel 1px top hairlines */
                <div aria-hidden="true" className="mb-2 flex flex-col gap-[2px]">
                  <div className="h-[1px] w-full bg-[var(--border-control)] opacity-60" />
                  <div className="h-[1px] w-full bg-[var(--border-control)] opacity-60" />
                </div>
              ) : null}
              <div className="ps-cover-title" data-len={titleLen}>
                {book.title}
              </div>
              <span aria-hidden="true" className="ps-cover-pause-rule" />
              <div className="ps-cover-author mt-1">{book.author}</div>
            </div>
          </div>

          {/* 22% Same-Hue OKLab Obi Strip (omitted on Offprint single works; hidden in LOD 0 via @container) */}
          {!isOffprint ? (
            <div className="ps-cover-obi relative z-[1] flex flex-col justify-end px-2 py-1 pl-3">
              {book.progressPct > 0 && !isCompleted ? (
                <div
                  aria-hidden="true"
                  className="absolute inset-x-0 top-0 h-[2px]"
                  style={{
                    background: `linear-gradient(90deg, var(--accent-vermilion) ${book.progressPct}%, transparent ${book.progressPct}%)`,
                  }}
                />
              ) : null}
              <div className="flex items-center justify-between gap-1">
                <span
                  className={
                    book.sourceKind === "local" || book.sourceKind === "personal_cloud"
                      ? "font-[family-name:var(--font-mono)] text-[11px] leading-none text-[var(--ink-muted)]"
                      : "ps-ui-micro text-[11px] leading-none text-[var(--ink-muted)]"
                  }
                >
                  {getObiLabel(book)}
                </span>
                {isCompleted ? (
                  <span
                    aria-label="已读完"
                    className="text-[10px] leading-none"
                    style={{ color: "var(--accent-vermilion-ink)" }}
                  >
                    ◆
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );

  /* Anthology 3px stacked-folio outline offset */
  const framed = (
    <div style={wrapperStyle} className="w-full">
      {isAnthology ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 translate-x-[3px] -translate-y-[3px] border border-[var(--border-hair)]"
        />
      ) : null}
      {innerCard}
    </div>
  );

  const slotBelow = showSlotBelow ? (
    /* 20-22px fixed-height anti-stutter slot (`A3`): image cover shows title; typographic cover NEVER repeats title */
    <div className="mt-1.5 h-[20px] w-full truncate ps-ui-micro ps-tabular text-[var(--ink-muted)]">
      {book.coverImage && !isWideTippedIn ? (
        <span className="text-[var(--ink-primary)]">{book.title}</span>
      ) : (
        book.progressLabel
      )}
    </div>
  ) : null;

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={`${book.title}，${book.author}，${book.progressLabel}`}
        className={`group flex w-full flex-col border-0 bg-transparent p-0 text-left cursor-pointer ${className}`.trim()}
      >
        {framed}
        {slotBelow}
      </button>
    );
  }

  return (
    <div className={`flex w-full flex-col ${className}`.trim()}>
      {framed}
      {slotBelow}
    </div>
  );
}

/**
 * In-place 2:3 dashed ghost streaming-import cover (`V-27 / A8`, zero modal spinner, CLS = 0).
 */
export function GhostImportCover({
  fileName,
  percent,
}: Readonly<{
  fileName: string;
  percent: number;
}>) {
  return (
    <div className="flex w-full flex-col" aria-live="polite">
      <div
        className="relative flex aspect-[2/3] w-full flex-col justify-between p-2.5"
        style={{
          backgroundColor: "var(--bg-whisper)",
          border: "1px dashed var(--border-control)",
        }}
      >
        <div className="ps-ui-micro line-clamp-3 break-all text-[var(--ink-secondary)]">
          {fileName}
        </div>
        <div className="ps-ui-micro ps-tabular text-[var(--ink-muted)]">正在解析 · {percent}%</div>
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-[2px]"
          style={{
            background: `linear-gradient(90deg, var(--accent-vermilion) ${percent}%, transparent ${percent}%)`,
          }}
        />
      </div>
      <div className="mt-1.5 h-[20px] truncate ps-ui-micro ps-tabular text-[var(--ink-muted)]">
        导入中 · {percent}%
      </div>
    </div>
  );
}
