import { collectionCopy as c } from "@/config/collection-copy";
import type { folioCollections } from "@/server/salon/collections";
import Link from "next/link";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

import { ArictiaButton, EmptyState, RouteHeadingFocus } from "@/components/primitives";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { SALON_FOLIOS_COPY } from "@/config/site-copy";
import { salonFoliosHref, salonFoliosIsFiltered } from "@/components/salon/salon-folios-href";
import {
  SALON_FOLIOS_MODES,
  SALON_FOLIOS_SCOPES,
  SALON_FOLIOS_VIEWS,
  type SalonFoliosQuery,
  type SalonFoliosViewDto,
} from "@/server/salon/folios";
import { SalonFolioCatalogRow, SalonFolioEntry } from "@/components/salon/SalonFolioEntry";
import { SalonFoliosSidebar } from "@/components/salon/SalonFoliosSidebar";

export interface SalonFoliosBoardProps {
  readonly collections?: Awaited<ReturnType<typeof folioCollections>>;
  readonly view: SalonFoliosViewDto;
  readonly query: SalonFoliosQuery;
}

const VIEW_LABELS: Record<(typeof SALON_FOLIOS_VIEWS)[number], string> = {
  stream: SALON_FOLIOS_COPY.viewStream,
  catalog: SALON_FOLIOS_COPY.viewCatalog,
};

const SCOPE_LABELS: Record<(typeof SALON_FOLIOS_SCOPES)[number], string> = {
  all: SALON_FOLIOS_COPY.scopeAll,
  standalone: SALON_FOLIOS_COPY.scopeStandalone,
  event: SALON_FOLIOS_COPY.scopeEvent,
};

const MODE_LABELS: Record<(typeof SALON_FOLIOS_MODES)[number], string> = {
  all: SALON_FOLIOS_COPY.modeAll,
  completed: SALON_FOLIOS_COPY.modeCompleted,
  serializing: SALON_FOLIOS_COPY.modeSerializing,
  wip: SALON_FOLIOS_COPY.modeWip,
};

const FILTER_LINK_BASE =
  "ps-tap-44 inline-flex min-h-[24px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium no-underline underline-offset-[0.18em] transition-colors duration-[120ms] [@media(pointer:coarse)]:min-h-[44px]";
const FILTER_LINK_ON =
  "text-[var(--zone-accent-ink)] underline decoration-[var(--zone-salon-accent)] underline-offset-4";
const FILTER_LINK_OFF =
  "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline hover:decoration-[var(--border-hair)]";

interface FilterRowProps {
  readonly label: string;
  readonly items: readonly { value: string; label: string; href: string; active: boolean }[];
}

/** 一组筛选是一行真实链接，不做客户端状态；键盘 Tab 即可逐枚遍历。 */
function FilterRow({ label, items }: Readonly<FilterRowProps>) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 lg:flex-col lg:items-start lg:gap-2">
      <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--ink-muted)]">
        {label}
      </span>
      <ul className="m-0 flex list-none flex-wrap gap-x-2 gap-y-1 p-0 sm:gap-x-4">
        {items.map((item) => (
          <li key={item.value}>
            <Link
              href={item.href}
              aria-current={item.active ? "true" : undefined}
              className={`${FILTER_LINK_BASE} ${item.active ? FILTER_LINK_ON : FILTER_LINK_OFF}`}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * `/salon/folios` 页面主体（设计稿 §2.1–§3.3）：
 * 门廊式页眉（GALLERY / FOLIOS）→ 三组筛选 → 9 : 3 主栏 + 编目边栏 → 游标分页 → 右下「发布作品」。
 * 首次空态隐藏筛选与边栏；筛选无结果保留筛选并提供「清除筛选」。
 */
export async function SalonFoliosBoard({
  view,
  query,
  collections = [],
}: Readonly<SalonFoliosBoardProps>) {
  const { pages, empty } = await getResolvedSiteCopyCached();
  const filtersVisible = view.hasAny;
  const filtered = salonFoliosIsFiltered(query);

  return (
    <div data-zone="salon" className="flex flex-col gap-6">
      <RouteHeadingFocus targetId="salon-folios-heading" />

      <BreadcrumbBar
        items={[
          { label: "首页", href: "/home" },
          { label: pages.salon.title, href: "/salon" },
          { label: pages.salon.foliosHeading },
        ]}
      />

      <header className="flex flex-wrap items-center justify-between gap-4 py-2">
        <h1
          id="salon-folios-heading"
          tabIndex={-1}
          lang="en"
          className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.7rem,3vw,2.25rem)] leading-[1.28] font-normal tracking-[0.14em] text-[var(--ink-primary)] outline-none"
        >
          {pages.salon.foliosHeading}
        </h1>
        <div className="flex flex-wrap gap-3">
          <ArictiaButton href="/salon/folios/new" tone="ink">
            {c.personal}
          </ArictiaButton>
          <ArictiaButton href="/desk/editor?source=folios" tone="ink">
            {pages.salon.publishFolioAction}
          </ArictiaButton>
        </div>
      </header>
      {collections.length ? (
        <section className="border-y border-[var(--border-hair)] py-4">
          <h2 className="mb-2 text-lg">{c.folioHeading}</h2>
          <ul className="grid gap-x-6 sm:grid-cols-2">
            {collections.map((item) => (
              <li key={item.id} className="min-w-0">
                <Link
                  className="flex min-h-[44px] items-center justify-between gap-3 py-2 wrap-anywhere hover:underline"
                  href={"/salon/threads/" + encodeURIComponent(item.id)}
                >
                  <span>{item.title}</span>
                  <span className="text-sm text-[var(--ink-secondary)]">
                    {item.members ? c.memberLabel + " · " : ""}
                    {item.name}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {filtersVisible ? (
        <section
          aria-label={SALON_FOLIOS_COPY.filterLegend}
          className="grid gap-1 border-y border-[var(--border-hair)] bg-[var(--bg-whisper)] px-3 py-3 sm:px-5 sm:py-4 lg:grid-cols-[1fr_1fr_1.2fr] lg:gap-x-6"
        >
          <FilterRow
            label={SALON_FOLIOS_COPY.viewLegend}
            items={SALON_FOLIOS_VIEWS.map((value) => ({
              value,
              label: VIEW_LABELS[value],
              href: salonFoliosHref(query, { view: value }),
              active: query.view === value,
            }))}
          />
          <FilterRow
            label={SALON_FOLIOS_COPY.scopeLegend}
            items={SALON_FOLIOS_SCOPES.map((value) => ({
              value,
              label: SCOPE_LABELS[value],
              href: salonFoliosHref(query, { scope: value }),
              active: query.scope === value,
            }))}
          />
          <FilterRow
            label={SALON_FOLIOS_COPY.modeLegend}
            items={SALON_FOLIOS_MODES.map((value) => ({
              value,
              label: MODE_LABELS[value],
              href: salonFoliosHref(query, { mode: value }),
              active: query.mode === value,
            }))}
          />
          {filtered ? (
            <div className="flex justify-end lg:col-span-3">
              <Link
                href={salonFoliosHref(query, {
                  scope: "all",
                  mode: "all",
                  motif: null,
                  sort: "published",
                })}
                className={`${FILTER_LINK_BASE} ${FILTER_LINK_OFF}`}
              >
                {pages.salon.clearFilters}
              </Link>
            </div>
          ) : null}
        </section>
      ) : null}

      {!view.hasAny ? (
        collections.length ? null : (
          <EmptyState message={empty.salonFolios} />
        )
      ) : view.entries.length === 0 ? (
        <EmptyState
          message={empty.salonFoliosFiltered}
          action={
            <Link
              href={salonFoliosHref(query, {
                scope: "all",
                mode: "all",
                motif: null,
                sort: "published",
              })}
              className="ps-btn-editorial-rule inline-flex items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
              data-tone="salon"
            >
              {pages.salon.clearFilters}
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div
            className={
              "min-w-0 border border-[var(--border-hair)] border-t-[3px] [border-top-style:double] border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] px-5 sm:px-8 " +
              (view.motifs.length || view.echoes.length ? "lg:col-span-9" : "lg:col-span-12")
            }
          >
            {query.view === "catalog" ? (
              <ul className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
                {view.entries.map((entry) => (
                  <SalonFolioCatalogRow key={entry.workId} entry={entry} />
                ))}
              </ul>
            ) : (
              <ol className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
                {view.entries.map((entry) => (
                  <li key={entry.workId}>
                    <SalonFolioEntry entry={entry} readAction={pages.salon.readAction} />
                  </li>
                ))}
              </ol>
            )}

            {view.nextCursor !== null || query.cursor !== null ? (
              <nav
                aria-label={SALON_FOLIOS_COPY.paginationLabel}
                className="mb-6 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-hair)] pt-4"
              >
                {query.cursor !== null ? (
                  <Link
                    href={salonFoliosHref(query, { cursor: null })}
                    className={`${FILTER_LINK_BASE} ${FILTER_LINK_OFF}`}
                  >
                    {SALON_FOLIOS_COPY.firstPage}
                  </Link>
                ) : (
                  <span aria-hidden="true" />
                )}
                {view.nextCursor !== null ? (
                  <Link
                    href={salonFoliosHref(query, { cursor: view.nextCursor })}
                    className={`${FILTER_LINK_BASE} ${FILTER_LINK_ON}`}
                  >
                    {SALON_FOLIOS_COPY.nextPage}
                  </Link>
                ) : null}
              </nav>
            ) : null}
          </div>

          <SalonFoliosSidebar motifs={view.motifs} echoes={view.echoes} query={query} />
        </div>
      )}
    </div>
  );
}
