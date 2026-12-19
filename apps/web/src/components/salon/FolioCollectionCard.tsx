import Link from "next/link";
import type { FolioCollectionItem } from "@/server/salon/collections";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";

function formatShortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/u.exec(iso);
  return m ? `${m[1]}·${m[2]}·${m[3]}` : "";
}

/**
 * Shared personal-collection catalog card (`salon` zone):
 * Pure white sheet + hairline border + celadon spine accent so side-by-side collections
 * stay clearly separated without decorative clutter.
 */
export async function FolioCollectionCard({ item }: Readonly<{ item: FolioCollectionItem }>) {
  const c = await getResolvedExtraCopyCached("collections");
  const dateLabel = formatShortDate(item.createdAt);
  return (
    <Link
      href={`/salon/threads/${encodeURIComponent(item.id)}`}
      className="group flex h-full min-h-[108px] flex-col gap-2 border border-[var(--border-hair)] border-l-2 border-l-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] p-4 text-[var(--ink-primary)] no-underline transition-colors duration-[140ms] hover:border-[var(--zone-salon-accent)] hover:bg-[var(--bg-whisper)]"
    >
      <div className="flex items-start justify-between gap-2.5">
        <h3 className="m-0 min-w-0 flex-1 font-[family-name:var(--font-display-serif)] text-[1.04rem] leading-[1.42] font-normal tracking-[0.02em] text-[var(--ink-primary)] [overflow-wrap:anywhere] group-hover:text-[var(--zone-accent-ink)]">
          {item.title}
        </h3>
        {item.members ? (
          <span className="shrink-0 border border-[var(--border-hair)] bg-[var(--surface-salon-cite)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
            {c.memberLabel}
          </span>
        ) : null}
      </div>

      {item.excerpt ? (
        <p className="m-0 line-clamp-2 font-[family-name:var(--font-marginalia)] text-[0.87rem] leading-[1.68] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
          {item.excerpt}
        </p>
      ) : null}

      <div className="mt-auto flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-[var(--row-rule-l3)] pt-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
        <span className="truncate text-[var(--ink-secondary)]">{item.name}</span>
        <span className="inline-flex shrink-0 items-baseline gap-2">
          {item.workCount > 0 ? (
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium tabular-nums">
              收 {item.workCount} 篇
            </span>
          ) : null}
          {dateLabel ? (
            <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
              {dateLabel}
            </span>
          ) : null}
        </span>
      </div>
    </Link>
  );
}
