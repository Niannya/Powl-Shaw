import { DeskNavigation } from "../DeskNavigation";
import { DeskAdminShell } from "@/components/desk/DeskAdminShell";
import type { Metadata } from "next";
import Link from "next/link";
import { ArictiaButton, EmptyState, Icon } from "@/components/primitives";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { formatSiteCopy } from "@/config/site-copy";
import { getDatabase } from "@/server/db";
import {
  filterBookshelfItems,
  loadBookshelf,
  type BookshelfFilter,
  type BookshelfItem,
} from "@/server/works/bookshelf";
import { requireDeskActor } from "../_data";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const p2 = await getResolvedExtraCopyCached("p2");
  return {
    title: p2.desk.bookshelf.title,
    robots: { index: false, follow: false },
  };
}

function parseFilter(value: string | string[] | undefined): BookshelfFilter {
  const first = Array.isArray(value) ? value[0] : value;
  return first === "wish" || first === "reading" || first === "done" || first === "liked"
    ? first
    : "all";
}

function filterHref(filter: BookshelfFilter): string {
  return filter === "all" ? "/desk/bookshelf" : `/desk/bookshelf?filter=${filter}`;
}

function targetHref(item: BookshelfItem): string {
  const base = item.targetType === "work" ? "/works" : "/reading";
  return `${base}/${encodeURIComponent(item.slug)}`;
}

export default async function DeskBookshelfPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ filter?: string | string[] }> }>) {
  const [siteCopy, p2] = await Promise.all([
    getResolvedSiteCopyCached(),
    getResolvedExtraCopyCached("p2"),
  ]);
  const COPY = p2.desk.bookshelf;
  const FILTER_OPTIONS: readonly { readonly id: BookshelfFilter; readonly label: string }[] = [
    { id: "all", label: COPY.filterAll },
    { id: "wish", label: COPY.filterWish },
    { id: "reading", label: COPY.filterReading },
    { id: "done", label: COPY.filterDone },
    { id: "liked", label: COPY.filterLiked },
  ];
  const statusLabel = (item: BookshelfItem): string | null => {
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
  };
  const query = await searchParams;
  const filter = parseFilter(query.filter);
  const actor = await requireDeskActor("/desk/bookshelf");
  const handle = await getDatabase();
  const view = await loadBookshelf(handle.client, actor);
  const items = filterBookshelfItems(view.items, filter);

  return (
    <DeskNavigation actor={actor}>
      <DeskAdminShell
        activeSection="bookshelf"
        role={actor.role}
        username={actor.username}
        title={COPY.title}
        headerActions={
          <div className="flex flex-wrap gap-5">
            <ArictiaButton href="/reading">{COPY.emptyAction}</ArictiaButton>
            <ArictiaButton href="/powlshaw/current">{COPY.currentAction}</ArictiaButton>
          </div>
        }
      >
        <div className="mb-6">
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
                        ? "ps-tap-44 inline-flex min-h-[42px] items-center gap-1.5 border-b-2 border-b-[var(--accent-vermilion)] font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline"
                        : "ps-tap-44 inline-flex min-h-[42px] items-center gap-1.5 border-b-2 border-b-transparent font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] no-underline hover:text-[var(--ink-primary)]"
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
          <EmptyState message={siteCopy.empty.bookshelf} showWatermark={false} />
        ) : items.length === 0 ? (
          <EmptyState
            message={siteCopy.empty.bookshelfFiltered}
            showWatermark={false}
            action={
              <ArictiaButton href="/desk/bookshelf">{COPY.emptyFilteredAction}</ArictiaButton>
            }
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
      </DeskAdminShell>
    </DeskNavigation>
  );
}
