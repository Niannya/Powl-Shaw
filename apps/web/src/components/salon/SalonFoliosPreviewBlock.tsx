import Link from "next/link";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

import { EmptyState } from "@/components/primitives";
import { FolioBadges, FolioByline, FolioDates } from "./SalonFolioEntry";
import { SalonPinButton } from "./SalonPinButton";
import {
  SALON_FOLIOS_LEAD_EXCERPT_MAX,
  SALON_FOLIOS_SECONDARY_EXCERPT_MAX,
  type SalonFoliosPreview,
} from "@/server/salon/folios";

export interface SalonFoliosPreviewBlockProps {
  readonly preview: SalonFoliosPreview;
  readonly canPin?: boolean;
}

function trimExcerpt(text: string, maxChars: number): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trimEnd()}…`;
}

export async function SalonFoliosPreviewBlock({
  preview,
  canPin = false,
}: Readonly<SalonFoliosPreviewBlockProps>) {
  const { pages, empty } = await getResolvedSiteCopyCached();
  return (
    <section
      aria-labelledby="salon-folios-preview-heading"
      className="flex min-w-0 flex-col gap-1 border border-[var(--border-hair)] border-t-[3px] [border-top-style:double] border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] px-5 pt-5 pb-4 sm:px-7"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hair)] pb-3">
        <h2
          id="salon-folios-preview-heading"
          lang="en"
          className="m-0 font-[family-name:var(--font-display-serif)] text-[1.15rem] leading-none font-normal tracking-[0.14em] text-[var(--zone-accent-ink)]"
        >
          {pages.salon.foliosHeading}
        </h2>
        <Link
          href="/salon/folios"
          className="ps-sweep-link inline-flex items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
          data-tone="salon"
        >
          {pages.salon.enterFoliosAction}
        </Link>
      </div>

      {preview.hasAny ? (
        <div className="grid min-w-0 gap-x-8 lg:grid-cols-2">
          {preview.entries.map((entry, index) => {
            const lead = index === 0;
            const displayExcerpt = entry.excerpt
              ? trimExcerpt(
                  entry.excerpt,
                  lead ? SALON_FOLIOS_LEAD_EXCERPT_MAX : SALON_FOLIOS_SECONDARY_EXCERPT_MAX,
                )
              : "";
            return (
              <article
                key={entry.workId}
                className={
                  lead
                    ? "flex min-w-0 flex-col justify-center gap-3.5 py-6 " +
                      (preview.entries.length === 1
                        ? "lg:col-span-2"
                        : "lg:row-span-3 lg:justify-start lg:border-r lg:border-[var(--border-hair)] lg:pr-8")
                    : "flex min-w-0 flex-col gap-1.5 border-t border-[var(--border-hair)] py-3.5 lg:[&:nth-child(2)]:border-0"
                }
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--zone-accent-ink)] tabular-nums"
                    >
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    {entry.isPinned ? (
                      <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--zone-accent-ink)]">
                        {pages.salon.pinnedBadge}
                      </span>
                    ) : null}
                    <FolioDates entry={entry} />
                  </div>
                  {canPin ? (
                    <SalonPinButton
                      targetType="folio_work"
                      targetId={entry.slug}
                      isPinned={entry.isPinned}
                    />
                  ) : null}
                </div>
                <h3
                  className={
                    "m-0 font-[family-name:var(--font-display-serif)] leading-[1.42] font-normal tracking-[0.03em] text-[var(--ink-primary)] " +
                    (lead ? "text-[1.35rem] sm:text-[1.65rem]" : "text-[1.04rem]")
                  }
                >
                  <Link
                    href={"/works/" + encodeURIComponent(entry.slug)}
                    className="ps-work-row ps-folio-title ps-tap-44 group inline-flex max-w-full items-center gap-3"
                  >
                    <span className="ps-work-row-title min-w-0">{entry.title}</span>
                    <span
                      aria-hidden="true"
                      className="shrink-0 text-base text-[var(--zone-accent-ink)] motion-safe:transition-transform motion-safe:group-hover:translate-x-1"
                    >
                      →
                    </span>
                  </Link>
                </h3>
                {displayExcerpt ? (
                  lead ? (
                    <p className="m-0 line-clamp-3 max-w-[40rem] border-l border-[var(--zone-salon-accent)] pl-4 font-[family-name:var(--font-marginalia)] text-[0.98rem] leading-[1.82] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                      {displayExcerpt}
                    </p>
                  ) : (
                    <p className="m-0 line-clamp-1 font-[family-name:var(--font-marginalia)] text-[0.86rem] leading-[1.64] text-[var(--ink-muted)] [overflow-wrap:anywhere]">
                      {displayExcerpt}
                    </p>
                  )
                ) : null}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <FolioByline entry={entry} />
                  <FolioBadges entry={entry} />
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <EmptyState message={empty.salonFolios} />
      )}
      <div className="flex justify-end border-t border-[var(--border-hair)] pt-3">
        <Link
          href="/desk/editor?source=folios"
          data-tone="salon"
          className="ps-btn-editorial-rule ps-tap-44 font-[family-name:var(--font-ui)] text-[12.5px] font-medium"
        >
          {pages.salon.publishFolioAction}
        </Link>
      </div>
    </section>
  );
}
