"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import Link from "next/link";
import type { ReadingTocChapterDto } from "@powlshaw/contracts";
import { Icon, PaperDrawer } from "@/components/primitives";
import { formatSiteCopy, P5_UI_COPY } from "@/config/site-copy";

export interface TocOverlayDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly bookSlug: string;
  readonly bookTitle: string;
  readonly currentChapterIndex: number;
  readonly spoilerLockEnabled: boolean;
  readonly isReadonlyMode: boolean;
  readonly chapters: readonly ReadingTocChapterDto[];
}

/**
 * Left Overlay Co-Reading TOC Drawer (`07 §3.3`):
 * - Overlays the single-column golden folio without ever squeezing `--measure-book`.
 * - Strictly masks future bubble density and direct links (`isLockedBySpoiler === true`)
 *   whenever `spoilerLockEnabled` is ON.
 */
export function TocOverlayDrawer({
  open,
  onClose,
  bookSlug,
  bookTitle,
  currentChapterIndex,
  spoilerLockEnabled,
  isReadonlyMode,
  chapters,
}: Readonly<TocOverlayDrawerProps>) {
  const catalog = useSiteCopy();

  const readingCopy = catalog.pages.reading;
  const p5 = P5_UI_COPY.reading;

  return (
    <PaperDrawer
      open={open}
      onClose={onClose}
      title={p5.tocDrawerHeading}
      side="left"
      widthClass="w-[min(23rem,86dvw)]"
    >
      <div className="flex flex-col gap-4">
        <div className="border-b border-[var(--border-hair)] pb-3">
          <p className="m-0 font-[family-name:var(--font-display-serif)] text-[0.98rem] text-[var(--ink-primary)]">
            《{bookTitle}》
          </p>
          {spoilerLockEnabled ? (
            <p className="m-0 mt-1.5 flex items-start gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.55] text-[var(--ink-muted)]">
              <Icon
                name="lock"
                size={12}
                className="mt-0.5 shrink-0 text-[var(--accent-vermilion-ink)]"
              />
              <span>{p5.tocLockedHint}</span>
            </p>
          ) : isReadonlyMode ? (
            <p className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.55] text-[var(--ink-muted)]">
              {p5.tocReadonlyNotice}
            </p>
          ) : null}
        </div>

        <nav aria-label={p5.tocDrawerHeading}>
          <ol className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
            {chapters.map((chapter) => {
              const isCurrent = chapter.chapterIndex === currentChapterIndex;
              if (chapter.isLockedBySpoiler) {
                return (
                  <li
                    key={chapter.chapterIndex}
                    data-toc-locked="true"
                    className="flex min-h-[46px] items-center justify-between gap-2 px-2.5 py-2 text-[var(--ink-muted)]"
                  >
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                        {String(chapter.chapterIndex).padStart(2, "0")}
                      </span>
                      <span className="truncate font-[family-name:var(--font-body-serif)] text-[0.92rem]">
                        {chapter.title}
                      </span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      <Icon name="lock" size={12} />
                      <span>{readingCopy.spoilerLockedChapterLabel}</span>
                    </span>
                  </li>
                );
              }

              return (
                <li key={chapter.chapterIndex}>
                  <Link
                    href={`/reading/${encodeURIComponent(bookSlug)}/${chapter.chapterIndex}`}
                    onClick={onClose}
                    aria-current={isCurrent ? "page" : undefined}
                    className={`flex min-h-[46px] items-center justify-between gap-2 px-2.5 py-2 no-underline transition-colors duration-[140ms] ${
                      isCurrent
                        ? "border-l-2 border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                        : "text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                    }`}
                  >
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                        {String(chapter.chapterIndex).padStart(2, "0")}
                      </span>
                      <span className="truncate font-[family-name:var(--font-body-serif)] text-[0.94rem]">
                        {chapter.title}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                      {chapter.bubbleDensityCount !== null && chapter.bubbleDensityCount > 0 ? (
                        <span className="text-[var(--accent-vermilion-ink)] tabular-nums">
                          {formatSiteCopy(p5.tocBubblesCountTemplate, {
                            count: chapter.bubbleDensityCount,
                          })}
                        </span>
                      ) : null}
                      {chapter.isCompleted ? (
                        <Icon
                          name="check"
                          size={13}
                          label={p5.tocCompletedMark}
                          className="text-[var(--ink-secondary)]"
                        />
                      ) : null}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </nav>

        <div className="border-t border-[var(--border-hair)] pt-3">
          <Link
            href={`/reading/${encodeURIComponent(bookSlug)}`}
            onClick={onClose}
            className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
          >
            {p5.backToBookLink}
          </Link>
        </div>
      </div>
    </PaperDrawer>
  );
}
