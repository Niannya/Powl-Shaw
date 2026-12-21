import type { FolioCollectionItem } from "@/server/salon/collections";
import Link from "next/link";
import Form from "next/form";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

import {
  ArictiaButton,
  EmptyState,
  HairlineInput,
  PaperButton,
  RouteHeadingFocus,
} from "@/components/primitives";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { salonFoliosHref, salonFoliosIsFiltered } from "@/components/salon/salon-folios-href";
import {
  SALON_FOLIOS_MODES,
  SALON_FOLIOS_SCOPES,
  SALON_FOLIOS_SORTS,
  SALON_FOLIOS_VIEWS,
  type SalonFoliosQuery,
  type SalonFoliosViewDto,
} from "@/server/salon/folios";
import { FolioCollectionCard } from "@/components/salon/FolioCollectionCard";
import { SalonFolioCatalogRow, SalonFolioEntry } from "@/components/salon/SalonFolioEntry";
import { SalonFoliosSidebar } from "@/components/salon/SalonFoliosSidebar";

export interface SalonFoliosBoardProps {
  readonly collections?: readonly FolioCollectionItem[];
  readonly totalCollections?: number;
  readonly canPin?: boolean;
  readonly view: SalonFoliosViewDto;
  readonly query: SalonFoliosQuery;
}

const FILTER_LINK_BASE =
  "ps-tap-44 inline-flex min-h-[28px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium no-underline underline-offset-[0.18em] transition-colors duration-[120ms] [@media(pointer:coarse)]:min-h-[44px]";
const FILTER_LINK_ON =
  "text-[var(--zone-accent-ink)] underline decoration-[var(--zone-salon-accent)] underline-offset-4";
const FILTER_LINK_OFF =
  "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline hover:decoration-[var(--border-hair)]";

interface FilterRowProps {
  readonly label: string;
  readonly items: readonly { value: string; label: string; href: string; active: boolean }[];
}

function FilterRow({ label, items }: Readonly<FilterRowProps>) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.06em] text-[var(--ink-muted)]">
        {label}
      </span>
      <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0">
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

export async function SalonFoliosBoard({
  view,
  query,
  collections = [],
  totalCollections,
  canPin = false,
}: Readonly<SalonFoliosBoardProps>) {
  const [{ pages, empty }, foliosCopy, c] = await Promise.all([
    getResolvedSiteCopyCached(),
    getResolvedExtraCopyCached("folios"),
    getResolvedExtraCopyCached("collections"),
  ]);
  const VIEW_LABELS: Record<(typeof SALON_FOLIOS_VIEWS)[number], string> = {
    stream: foliosCopy.viewStream,
    catalog: foliosCopy.viewCatalog,
  };
  const SCOPE_LABELS: Record<(typeof SALON_FOLIOS_SCOPES)[number], string> = {
    all: foliosCopy.scopeAll,
    standalone: foliosCopy.scopeStandalone,
    event: foliosCopy.scopeEvent,
  };
  const MODE_LABELS: Record<(typeof SALON_FOLIOS_MODES)[number], string> = {
    all: foliosCopy.modeAll,
    completed: foliosCopy.modeCompleted,
    serializing: foliosCopy.modeSerializing,
    wip: foliosCopy.modeWip,
  };
  const SORT_LABELS: Record<(typeof SALON_FOLIOS_SORTS)[number], string> = {
    published: foliosCopy.sortPublished,
    updated: foliosCopy.sortUpdated,
    done: foliosCopy.sortDone,
    wish: foliosCopy.sortWish,
    random: foliosCopy.sortRandom,
  };
  const filtersVisible = view.hasAny;
  const filtered = salonFoliosIsFiltered(query);
  const collectionTotal = totalCollections ?? collections.length;
  const visibleCollections = collections.slice(0, 4);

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

      {visibleCollections.length > 0 ? (
        <section
          aria-labelledby="folio-collections-preview-heading"
          className="border-y border-[var(--border-hair)] py-5"
        >
          <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-3">
            <div className="flex items-baseline gap-2.5">
              <h2
                id="folio-collections-preview-heading"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[1.08rem] leading-none font-normal tracking-[0.06em] text-[var(--ink-primary)]"
              >
                {c.folioHeading}
              </h2>
              <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums text-[var(--ink-muted)]">
                {collectionTotal}
              </span>
            </div>
            <Link
              href="/salon/folios/collections"
              data-tone="salon"
              className="ps-sweep-link inline-flex items-center gap-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
            >
              <span>
                {c.allLink}（{collectionTotal}）
              </span>
              <span aria-hidden="true">→</span>
            </Link>
          </div>
          <ul className="m-0 grid list-none grid-cols-1 gap-3.5 p-0 sm:grid-cols-2">
            {visibleCollections.map((item) => (
              <li key={item.id} className="min-w-0">
                <FolioCollectionCard item={item} canPin={canPin} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {filtersVisible ? (
        <section
          aria-label={foliosCopy.filterLegend}
          className="space-y-3 border-y border-[var(--border-hair)] bg-[var(--bg-whisper)] px-4 py-3.5 sm:px-5 sm:py-4"
        >
          <div className="flex flex-col gap-3 border-b border-[var(--border-hair)] pb-3 lg:flex-row lg:items-end lg:justify-between">
            <Form
              role="search"
              action="/salon/folios"
              className="flex min-w-0 flex-1 flex-wrap items-end gap-2.5"
            >
              {query.view !== "stream" ? (
                <input type="hidden" name="view" value={query.view} />
              ) : null}
              {query.scope !== "all" ? (
                <input type="hidden" name="scope" value={query.scope} />
              ) : null}
              {query.mode !== "all" ? <input type="hidden" name="mode" value={query.mode} /> : null}
              {query.sort !== "published" ? (
                <input type="hidden" name="sort" value={query.sort} />
              ) : null}
              {query.motif ? <input type="hidden" name="motif" value={query.motif} /> : null}
              <HairlineInput
                key={query.q ?? ""}
                type="search"
                name="q"
                maxLength={80}
                label={foliosCopy.searchLabel}
                placeholder={foliosCopy.searchPlaceholder}
                defaultValue={query.q ?? ""}
                containerClassName="min-w-[180px] flex-1"
              />
              <PaperButton type="submit" variant="secondary">
                {foliosCopy.searchAction}
              </PaperButton>
            </Form>

            <FilterRow
              label={foliosCopy.sortLegend}
              items={SALON_FOLIOS_SORTS.map((value) => ({
                value,
                label: SORT_LABELS[value],
                href: salonFoliosHref(query, { sort: value }),
                active: query.sort === value,
              }))}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <FilterRow
                label={foliosCopy.viewLegend}
                items={SALON_FOLIOS_VIEWS.map((value) => ({
                  value,
                  label: VIEW_LABELS[value],
                  href: salonFoliosHref(query, { view: value }),
                  active: query.view === value,
                }))}
              />
              <FilterRow
                label={foliosCopy.scopeLegend}
                items={SALON_FOLIOS_SCOPES.map((value) => ({
                  value,
                  label: SCOPE_LABELS[value],
                  href: salonFoliosHref(query, { scope: value }),
                  active: query.scope === value,
                }))}
              />
              <FilterRow
                label={foliosCopy.modeLegend}
                items={SALON_FOLIOS_MODES.map((value) => ({
                  value,
                  label: MODE_LABELS[value],
                  href: salonFoliosHref(query, { mode: value }),
                  active: query.mode === value,
                }))}
              />
            </div>

            {filtered ? (
              <Link
                href={salonFoliosHref(query, {
                  scope: "all",
                  mode: "all",
                  motif: null,
                  q: null,
                  sort: "published",
                })}
                className={`${FILTER_LINK_BASE} ${FILTER_LINK_OFF}`}
              >
                {pages.salon.clearFilters}
              </Link>
            ) : null}
          </div>
        </section>
      ) : null}

      {!view.hasAny ? (
        visibleCollections.length > 0 ? null : (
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
                q: null,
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
                  <SalonFolioCatalogRow key={entry.workId} entry={entry} canPin={canPin} />
                ))}
              </ul>
            ) : (
              <ol className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
                {view.entries.map((entry) => (
                  <li key={entry.workId}>
                    <SalonFolioEntry
                      entry={entry}
                      readAction={pages.salon.readAction}
                      canPin={canPin}
                    />
                  </li>
                ))}
              </ol>
            )}

            {view.nextCursor !== null || query.cursor !== null ? (
              <nav
                aria-label={foliosCopy.paginationLabel}
                className="mb-6 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-hair)] pt-4"
              >
                {query.cursor !== null ? (
                  <Link
                    href={salonFoliosHref(query, { cursor: null })}
                    className={`${FILTER_LINK_BASE} ${FILTER_LINK_OFF}`}
                  >
                    {foliosCopy.firstPage}
                  </Link>
                ) : (
                  <span aria-hidden="true" />
                )}
                {view.nextCursor !== null ? (
                  <Link
                    href={salonFoliosHref(query, { cursor: view.nextCursor })}
                    className={`${FILTER_LINK_BASE} ${FILTER_LINK_ON}`}
                  >
                    {foliosCopy.nextPage}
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
