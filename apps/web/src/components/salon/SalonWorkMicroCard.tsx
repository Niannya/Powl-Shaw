"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { useState } from "react";
import Link from "next/link";
import type { SalonWorkMicroCardDto } from "@powlshaw/contracts";
import { formatSiteCopy } from "@/config/site-copy";
import { useBinderyBasket } from "@/lib/ui/bindery-basket";

export interface SalonWorkMicroCardProps {
  readonly card: SalonWorkMicroCardDto;
  readonly compact?: boolean;
}

/**
 * Quiet single-work citation slip (`08 §3.1, §3.3`, `D71`, `D75`).
 * Low-chroma neutral mist with a restrained celadon hairline so the human
 * message always remains the primary visual surface.
 */
export function SalonWorkMicroCard({ card }: Readonly<SalonWorkMicroCardProps>) {
  const catalog = useSiteCopy();

  const salonCopy = catalog.pages.salon;
  const p6 = useExtraCopy("p6").salon;

  return (
    <Link
      href={`/works/${encodeURIComponent(card.slug)}`}
      className="group inline-flex w-fit max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-[6px] border border-[var(--border-hair)] border-l-2 border-l-[var(--border-salon-cite)] bg-[var(--surface-salon-cite)] px-2.5 py-1 no-underline transition-colors duration-[140ms] hover:bg-[var(--bg-panel-hover)] [@media(pointer:coarse)]:min-h-[44px]"
    >
      <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
        {salonCopy.workMicroCardPrefix}
      </span>
      <span className="min-w-0 break-words font-[family-name:var(--font-body-serif)] text-[0.82rem] leading-[1.4] text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)]">
        《{card.title}》
      </span>
      {card.bylineText ? (
        <span className="min-w-0 break-words font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
          <span aria-hidden="true" className="mr-1.5">
            ·
          </span>
          {card.bylineText}
        </span>
      ) : null}
      <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
        <span aria-hidden="true" className="mr-1.5">
          ·
        </span>
        {formatSiteCopy(p6.microCardStatsTemplate, {
          done: card.doneCount,
          wish: card.wishCount,
          memo: card.memoCount,
        })}
      </span>
    </Link>
  );
}

export interface SalonThreadBibliographyProps {
  readonly referencedWorks: readonly SalonWorkMicroCardDto[];
  readonly anthologyWorks: readonly SalonWorkMicroCardDto[];
  readonly collectionNotes?: Readonly<Record<string, string>> | undefined;
  readonly isCollection?: boolean;
}

/**
 * End-of-thread bibliography / curated collection catalog + one-click anthology trigger (`>= 3` published works, `08 §3.3`, `D75`).
 */
export function SalonThreadBibliography({
  referencedWorks,
  anthologyWorks,
  collectionNotes,
  isCollection = false,
}: Readonly<SalonThreadBibliographyProps>) {
  const catalog = useSiteCopy();

  const salonCopy = catalog.pages.salon;
  const p6 = useExtraCopy("p6").salon;
  const c = useExtraCopy("collections");
  const basket = useBinderyBasket();
  const [addedNotice, setAddedNotice] = useState<string | null>(null);

  if (referencedWorks.length === 0) return null;

  const canBundle = anthologyWorks.length >= 3;
  const heading = isCollection
    ? `${c.catalogHeading}（共 ${referencedWorks.length} 篇）`
    : salonCopy.threadBibliographyHeading;

  const handleAddBundle = () => {
    const slugs = anthologyWorks.map((work) => work.slug);
    const added = basket.addMany(slugs);
    setAddedNotice(
      formatSiteCopy(p6.anthologyAddedTemplate, {
        count: added > 0 ? added : slugs.length,
      }),
    );
  };

  return (
    <section
      aria-label={heading}
      className="mt-7 border-t border-[var(--border-hair)] pt-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
          {heading}
        </h2>
        {canBundle ? (
          <button
            type="button"
            onClick={handleAddBundle}
            className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 border border-[var(--border-salon-cite)] bg-[var(--surface-salon-cite)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--zone-accent-ink)] transition-colors duration-[140ms] hover:bg-[var(--bg-panel-hover)] [@media(pointer:coarse)]:min-h-[44px]"
          >
            {formatSiteCopy(salonCopy.anthologyAutoTriggerTemplate, {
              count: anthologyWorks.length,
            })}
          </button>
        ) : null}
      </div>

      {addedNotice ? (
        <p className="mt-3 mb-0 flex flex-wrap items-baseline gap-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--zone-accent-ink)]">
          <span>{addedNotice}</span>
          <Link
            href="/search"
            className="text-[var(--zone-accent-ink)] underline underline-offset-[0.2em]"
          >
            {p6.openBinderyLink}
          </Link>
        </p>
      ) : null}

      <ol className="m-0 mt-3 list-none divide-y divide-[var(--border-hair)] border-y border-[var(--border-hair)] p-0">
        {referencedWorks.map((work, idx) => {
          const note = collectionNotes?.[work.slug];
          return (
            <li key={work.slug} className={isCollection ? "py-3" : ""}>
              <Link
                href={`/works/${encodeURIComponent(work.slug)}`}
                className={`flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[var(--ink-secondary)] no-underline transition-colors duration-[120ms] hover:text-[var(--ink-primary)] ${
                  isCollection ? "py-0.5" : "py-2.5"
                }`}
              >
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--zone-accent-ink)] tabular-nums">
                    {String(idx + 1).padStart(2, "0")}
                  </span>
                  <span className="font-[family-name:var(--font-display-serif)] text-[0.98rem] text-[var(--ink-primary)]">
                    《{work.title}》
                  </span>
                  {work.bylineText ? (
                    <span className="font-[family-name:var(--font-marginalia)] text-[0.84rem] text-[var(--ink-muted)]">
                      {work.bylineText}
                    </span>
                  ) : null}
                </span>
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
                  {formatSiteCopy(p6.microCardStatsTemplate, {
                    done: work.doneCount,
                    wish: work.wishCount,
                    memo: work.memoCount,
                  })}
                </span>
              </Link>
              {note ? (
                <p className="mt-1.5 mb-0 ml-7 border-l border-[var(--border-salon-cite)] pl-3 font-[family-name:var(--font-marginalia)] text-[0.88rem] leading-[1.72] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                  {note}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
