import Link from "next/link";
import { PublicSignature } from "@/components/editorial/PublicSignature";

import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import { salonFoliosHref } from "@/components/salon/salon-folios-href";
import type { SalonFolioMotif, SalonFoliosEcho, SalonFoliosQuery } from "@/server/salon/folios";

export interface SalonFoliosSidebarProps {
  readonly motifs: readonly SalonFolioMotif[];
  readonly echoes: readonly SalonFoliosEcho[];
  readonly query: SalonFoliosQuery;
}

function SectionHeading({ id, children }: Readonly<{ id: string; children: string }>) {
  return (
    <h2
      id={id}
      className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] leading-none font-normal tracking-[0.08em] text-[var(--zone-accent-ink)]"
    >
      {children}
    </h2>
  );
}

/**
 * 右侧轻量编目边栏（设计稿 §3.3）：只保留「主题词索引」与「近期展厅回声」两块纯排印面板。
 * 无标签 / 无回声时整块不渲染（`refactoring-ui §8.4`：不显示空筛选装置）。
 */
export async function SalonFoliosSidebar({
  motifs,
  echoes,
  query,
}: Readonly<SalonFoliosSidebarProps>) {
  if (motifs.length === 0 && echoes.length === 0) return null;
  const foliosCopy = await getResolvedExtraCopyCached("folios");

  return (
    <aside
      aria-label={foliosCopy.filterLegend}
      className="flex min-w-0 flex-col gap-6 lg:col-span-3"
    >
      {motifs.length > 0 ? (
        <section
          aria-labelledby="folio-motifs-heading"
          className="flex flex-col gap-4 border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] p-5"
        >
          <SectionHeading id="folio-motifs-heading">{foliosCopy.motifHeading}</SectionHeading>
          <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1.5 p-0">
            {motifs.map((motif) => {
              const active = query.motif === motif.tag;
              return (
                <li key={motif.tag} className="min-w-0">
                  <Link
                    href={salonFoliosHref(query, { motif: active ? null : motif.tag })}
                    aria-current={active ? "true" : undefined}
                    className={`ps-tap-44 inline-flex min-h-[24px] items-baseline gap-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium no-underline underline-offset-[0.18em] transition-colors duration-[120ms] [@media(pointer:coarse)]:min-h-[44px] ${
                      active
                        ? "text-[var(--zone-accent-ink)] underline decoration-[var(--border-subtle-strong)]"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline hover:decoration-[var(--border-hair)]"
                    }`}
                  >
                    {motif.tag}
                    <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums text-[var(--ink-muted)]">
                      ({motif.count})
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {echoes.length > 0 ? (
        <section
          aria-labelledby="folio-echoes-heading"
          className="flex flex-col gap-4 border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] p-5"
        >
          <SectionHeading id="folio-echoes-heading">{foliosCopy.echoHeading}</SectionHeading>
          <ul className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
            {echoes.map((echo) => (
              <li
                key={`${echo.workSlug}-${echo.createdAt}-${echo.displayName}`}
                className="py-4 first:pt-0 last:pb-0"
              >
                <div className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                  <PublicSignature
                    avatarSize={32}
                    name={echo.displayName || foliosCopy.readerFallback}
                    publicProfile={echo.badge}
                  />
                </div>
                <Link
                  href={`/works/${encodeURIComponent(echo.workSlug)}#work-comments-heading`}
                  className="ps-work-row ps-folio-title group mt-2 flex min-h-[24px] flex-col gap-1.5 no-underline [@media(pointer:coarse)]:min-h-[44px]"
                >
                  <span className="ps-work-row-title w-fit max-w-full font-[family-name:var(--font-ui)] text-[12px] font-medium">
                    {foliosCopy.echoOnWorkTemplate.replace("{title}", echo.workTitle)}
                  </span>
                  <span className="line-clamp-2 font-[family-name:var(--font-body-serif)] text-[0.82rem] leading-[1.62] text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)]">
                    {echo.excerpt}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </aside>
  );
}
