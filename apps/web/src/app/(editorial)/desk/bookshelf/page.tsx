import type { Metadata } from "next";
import Link from "next/link";
import { ArictiaButton, EmptyState, Icon } from "@/components/primitives";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { P2_UI_COPY, formatSiteCopy } from "@/config/site-copy";
import { getDatabase } from "@/server/db";
import {
  filterBookshelfItems,
  loadBookshelf,
  type BookshelfFilter,
  type BookshelfItem,
} from "@/server/works/bookshelf";
import { requireDeskActor } from "../_data";

export const instant = false;

const COPY = P2_UI_COPY.desk.bookshelf;

export const metadata: Metadata = {
  title: COPY.title,
  robots: { index: false, follow: false },
};

const FILTER_OPTIONS: readonly { readonly id: BookshelfFilter; readonly label: string }[] = [
  { id: "all", label: COPY.filterAll },
  { id: "wish", label: COPY.filterWish },
  { id: "reading", label: COPY.filterReading },
  { id: "done", label: COPY.filterDone },
  { id: "liked", label: COPY.filterLiked },
];

function parseFilter(value: string | string[] | undefined): BookshelfFilter {
  const first = Array.isArray(value) ? value[0] : value;
  return first === "wish" || first === "reading" || first === "done" || first === "liked"
    ? first
    : "all";
}

function filterHref(filter: BookshelfFilter): string {
  return filter === "all" ? "/desk/bookshelf" : `/desk/bookshelf?filter=${filter}`;
}

function statusLabel(item: BookshelfItem): string | null {
  switch (item.readStatus) {
    case "wish":
      return COPY.filterWish;
    case "reading":
      return COPY.filterReading;
    case "done":
      return COPY.filterDone;
    default:
      return null;
  }
}

function targetHref(item: BookshelfItem): string {
  const base = item.targetType === "work" ? "/works" : "/reading";
  return `${base}/${encodeURIComponent(item.slug)}`;
}

export default async function DeskBookshelfPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ filter?: string | string[] }> }>) {
  const siteCopy = await getResolvedSiteCopyCached();
  const query = await searchParams;
  const filter = parseFilter(query.filter);
  const actor = await requireDeskActor("/desk/bookshelf");
  const handle = await getDatabase();
  const view = await loadBookshelf(handle.client, actor);
  const items = filterBookshelfItems(view.items, filter);

  return (
    <div className="mx-auto w-full max-w-[1000px] py-8 sm:py-10">
      <div className="mb-6 border-b border-[var(--border-hair)] pb-5">
        <Link
          href="/desk"
          className="inline-flex min-h-[36px] items-center font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] no-underline hover:text-[var(--ink-primary)] hover:underline"
        >
          ← {COPY.backToDesk}
        </Link>
        <p className="m-0 mt-4 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--ink-muted)] uppercase">
          {COPY.eyebrow}
        </p>
        <h1 className="m-0 mt-2 font-[family-name:var(--font-display-serif)] text-[1.7rem] leading-[1.3] font-normal text-[var(--ink-primary)]">
          {COPY.title}
        </h1>
        <p className="m-0 mt-2 max-w-[64ch] font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.8] text-[var(--ink-secondary)]">
          {COPY.intro}
        </p>
      </div>

      <nav aria-label={COPY.title} className="mb-5">
        <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 border-b border-[var(--border-hair)] p-0">
          {FILTER_OPTIONS.map((option) => {
            const active = option.id === filter;
            return (
              <li key={option.id} className="m-0">
                <Link
                  href={filterHref(option.id)}
                  aria-current={active ? "page" : undefined}
                  className={
                    active
                      ? "inline-flex min-h-[42px] items-center gap-1.5 border-b-2 border-b-[var(--accent-vermilion)] font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline"
                      : "inline-flex min-h-[42px] items-center gap-1.5 border-b-2 border-b-transparent font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] no-underline hover:text-[var(--ink-primary)]"
                  }
                >
                  {option.label}
                  <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                    {view.counts[option.id]}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {view.items.length === 0 ? (
        <EmptyState
          message={siteCopy.empty.bookshelf}
          showWatermark={false}
          action={<ArictiaButton href="/reading">{COPY.emptyAction}</ArictiaButton>}
        />
      ) : items.length === 0 ? (
        <EmptyState
          message={siteCopy.empty.bookshelfFiltered}
          showWatermark={false}
          action={<ArictiaButton href="/desk/bookshelf">{COPY.emptyFilteredAction}</ArictiaButton>}
        />
      ) : (
        <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-col gap-3 border border-[var(--border-hair)] bg-[var(--bg-panel)] p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                  {item.targetType === "work" ? COPY.typeWork : COPY.typeBook}
                </span>
                {statusLabel(item) ? (
                  <span className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                    {statusLabel(item)}
                  </span>
                ) : null}
                {item.liked ? (
                  <span className="inline-flex items-center gap-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                    <Icon name="heart" size={12} />
                    {COPY.likedLabel}
                  </span>
                ) : null}
              </div>

              <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.12rem] leading-[1.5] font-normal text-[var(--ink-primary)]">
                <Link
                  href={targetHref(item)}
                  className="text-inherit no-underline hover:underline hover:underline-offset-[0.18em]"
                >
                  {item.title}
                </Link>
              </h2>

              {item.tags.length > 0 ? (
                <ul
                  aria-label={COPY.tagsLabel}
                  className="m-0 flex list-none flex-wrap gap-1.5 p-0"
                >
                  {item.tags.map((tag) => (
                    <li
                      key={`${item.id}-${tag}`}
                      className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] text-[var(--ink-secondary)]"
                    >
                      #{tag}
                    </li>
                  ))}
                </ul>
              ) : null}

              {item.shortMemo.length > 0 ? (
                <p className="m-0 line-clamp-2 font-[family-name:var(--font-body-serif)] text-[0.88rem] leading-[1.7] text-[var(--ink-secondary)]">
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {COPY.memoLabel}
                  </span>{" "}
                  {item.shortMemo}
                </p>
              ) : null}

              <p className="m-0 border-t border-[var(--border-hair)] pt-2 font-[family-name:var(--font-ui)] text-[12px] text-[var(--ink-muted)]">
                {formatSiteCopy(COPY.updatedTemplate, {
                  date: item.updatedAt.length >= 10 ? item.updatedAt.slice(0, 10) : "—",
                })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
