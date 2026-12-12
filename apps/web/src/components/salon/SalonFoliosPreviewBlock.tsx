import Link from "next/link";

import { EmptyState } from "@/components/primitives";
import { FolioByline } from "./SalonFolioEntry";
import { SALON_FOLIOS_COPY, formatSiteCopy } from "@/config/site-copy";
import type { SalonFoliosPreview } from "@/server/salon/folios";

export interface SalonFoliosPreviewBlockProps {
  readonly preview: SalonFoliosPreview;
}

function folioDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return match === null ? iso : `${match[1]}·${match[2]}·${match[3]}`;
}

export function SalonFoliosPreviewBlock({ preview }: Readonly<SalonFoliosPreviewBlockProps>) {
  return (
    <section
      aria-labelledby="salon-folios-preview-heading"
      className="flex min-w-0 flex-col gap-4 border border-[var(--border-hair)] border-t-[3px] [border-top-style:double] border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] px-5 pt-5 pb-4 sm:px-7"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[var(--border-hair)] pb-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2
            id="salon-folios-preview-heading"
            lang="en"
            className="m-0 font-[family-name:var(--font-display-serif)] text-[1.15rem] leading-none font-normal tracking-[0.14em] text-[var(--zone-accent-ink)]"
          >
            {SALON_FOLIOS_COPY.foliosHeading}
          </h2>
          <p className="m-0 font-[family-name:var(--font-marginalia)] text-[0.86rem] leading-[1.7] text-[var(--ink-muted)]">
            {SALON_FOLIOS_COPY.foliosLead}
          </p>
        </div>
        <Link
          href="/salon/folios"
          className="ps-sweep-link inline-flex items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
          data-tone="salon"
        >
          {SALON_FOLIOS_COPY.enterFoliosAction}
        </Link>
      </div>

      {preview.hasAny ? (
        <div className="grid grid-cols-1 gap-x-9 gap-y-4 sm:grid-cols-2">
          {preview.entries.map((entry) => (
            <article key={entry.workId} className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                <FolioByline entry={entry} />
                {entry.byline.length > 0 ? <span aria-hidden="true">·</span> : null}
                {entry.chapter ? (
                  <span>
                    {formatSiteCopy(SALON_FOLIOS_COPY.serialTemplate, {
                      chapter: entry.chapter.index,
                    })}
                  </span>
                ) : (
                  <span>
                    {formatSiteCopy(SALON_FOLIOS_COPY.firstPublishedTemplate, { date: "" })}
                    <time
                      dateTime={entry.publishedAt}
                      className="font-[family-name:var(--font-mono)] tabular-nums"
                    >
                      {folioDate(entry.publishedAt)}
                    </time>
                  </span>
                )}
                {entry.membersOnly ? <span>{SALON_FOLIOS_COPY.membersOnlyBadge}</span> : null}
                {entry.coEvent !== null ? (
                  <span className="border-l border-[var(--border-hair)] pl-2 text-[var(--zone-salon-accent)]">
                    {SALON_FOLIOS_COPY.coEventTemplate.replace("{title}", entry.coEvent.title)}
                  </span>
                ) : null}
              </div>
              <h3 className="mt-1 mb-0 max-w-[24rem] font-[family-name:var(--font-display-serif)] text-[1.02rem] leading-[1.42] font-normal tracking-[0.02em] text-[var(--ink-primary)]">
                <Link
                  href={`/works/${encodeURIComponent(entry.slug)}`}
                  className="ps-tap-44 inline-flex items-center text-inherit no-underline underline-offset-[0.2em] transition-colors duration-[120ms] hover:underline hover:decoration-[var(--border-subtle-strong)]"
                >
                  《{entry.title}》
                </Link>
              </h3>
              {entry.excerpt.length > 0 ? (
                <p className="mt-1 mb-0 line-clamp-2 max-w-[26rem] font-[family-name:var(--font-marginalia)] text-[0.9rem] leading-[1.82] text-[var(--ink-secondary)]">
                  {entry.excerpt}
                </p>
              ) : null}
              <Link
                href={`/works/${encodeURIComponent(entry.slug)}`}
                data-tone="salon"
                className="ps-sweep-link ps-tap-44 mt-2 inline-flex items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium"
              >
                {formatSiteCopy(SALON_FOLIOS_COPY.continueReadingTemplate, { title: entry.title })}
                <span aria-hidden="true"> →</span>
              </Link>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState message={SALON_FOLIOS_COPY.emptyFirst} />
      )}
      <div className="flex justify-end border-t border-[var(--border-hair)] pt-3">
        <Link
          href="/desk/editor?source=folios"
          data-tone="salon"
          className="ps-btn-editorial-rule ps-tap-44 font-[family-name:var(--font-ui)] text-[12.5px] font-medium"
        >
          {SALON_FOLIOS_COPY.publishFolioAction}
        </Link>
      </div>
    </section>
  );
}
