import type { ReactNode } from "react";
import type { TrackVariant } from "@powlshaw/contracts";

export interface BookTitleBlockProps {
  eyebrow: string;
  /** @deprecated Kept optional for caller compatibility; BookTitleBlock renders pure typography without track icons. */
  trackVariant?: TrackVariant;
  motifTag?: string | null;
  /** @deprecated Kept optional for caller compatibility; BookTitleBlock renders pure typography without track icons. */
  isTeaRoom?: boolean;
  title: string;
  subtitleHook?: string | null;
  authorLine: ReactNode;
  wordCount: number;
  publishedDateLabel?: string | null;
  className?: string;
}

/**
 * Inner-book left-aligned staggered folio header (`02 §6`, `04`, `D69`):
 * Eyebrow (`12px --font-ui 500`) -> `GenRyuMin` / `Noto Serif SC` title ->
 * `2em` indented `LXGW WenKai` lead -> hairline byline, optional `motifTag`, & tabular word count.
 */
export function BookTitleBlock({
  eyebrow,
  motifTag,
  title,
  subtitleHook,
  authorLine,
  wordCount,
  publishedDateLabel,
  className = "",
}: Readonly<BookTitleBlockProps>) {
  const formattedCount = wordCount.toLocaleString("en-US");

  return (
    <header className={`mb-[var(--spacing-2)] text-left ${className}`.trim()}>
      <div className="mb-[var(--spacing-h)] flex flex-wrap items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.14em] text-[var(--ink-muted)]">
        <span>{eyebrow}</span>
        {motifTag ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-[family-name:var(--font-marginalia)] text-[0.86rem] font-normal tracking-[0.04em] text-[var(--ink-secondary)]">
              {motifTag}
            </span>
          </>
        ) : null}
      </div>

      <h1
        tabIndex={-1}
        className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.75rem,3.2vw,2.44rem)] leading-[1.35] font-normal tracking-[0.03em] text-[var(--ink-primary)] outline-none"
      >
        {title}
      </h1>

      {subtitleHook ? (
        <p className="mt-[var(--spacing-h)] mb-0 pl-[2em] font-[family-name:var(--font-marginalia)] text-[0.96rem] leading-[1.78] text-[var(--ink-secondary)]">
          {subtitleHook}
        </p>
      ) : null}

      <div className="mt-[var(--spacing-1)] flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-[var(--border-hair)] pt-2.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)]">
        <div className="text-[var(--ink-secondary)]">{authorLine}</div>
        <div className="flex items-baseline gap-3">
          <span className="inline-flex items-baseline gap-0.5">
            <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
              {formattedCount}
            </span>
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium">字</span>
          </span>
          {publishedDateLabel ? (
            <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
              · {publishedDateLabel}
            </span>
          ) : null}
        </div>
      </div>
    </header>
  );
}
