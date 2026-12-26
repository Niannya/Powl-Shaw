"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { useState } from "react";
import Link from "next/link";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import { useRouter } from "next/navigation";
import type { SalonThreadsViewDto } from "@powlshaw/contracts";
import type { ViewerAuthorOption } from "@/app/(editorial)/reading/_data";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { WorkHoverPreviewScope } from "@/components/editorial/WorkHoverPreview";
import { ArictiaButton, EmptyState, RouteHeadingFocus } from "@/components/primitives";
import { SalonComposer } from "@/components/salon/SalonComposer";
import { SalonPinButton } from "@/components/salon/SalonPinButton";
import { SalonWorkMicroCard } from "@/components/salon/SalonWorkMicroCard";
import { formatSiteCopy } from "@/config/site-copy";

function buildThreadsHref(
  sort: "activity" | "created",
  filter: SalonThreadsViewDto["smartFilter"] = "all",
  cursor?: string | null,
): string {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("filter", filter);
  if (sort !== "activity") params.set("sort", sort);
  if (cursor) params.set("cursor", cursor);
  const qs = params.toString();
  return qs ? `/salon/threads?${qs}` : "/salon/threads";
}

function isCuratedListTag(tag: string | null): boolean {
  return tag === "清单" || tag === "书单" || tag === "文章单";
}

export interface SalonThreadsClientProps {
  readonly view: SalonThreadsViewDto;
  readonly isLoggedIn: boolean;
  readonly ownAuthors: readonly ViewerAuthorOption[];
}

function plainExcerpt(html: string | null, limit = 180): string {
  if (!html) return "";
  const text = html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * `/salon/threads` discussion catalog (`08 §3.3`).
 * Clean white discussion cards on a tinted canvas; category filters are removed
 * in favor of a single sort toggle and a prominent compose action.
 */
export function SalonThreadsClient({
  view,
  isLoggedIn,
  ownAuthors,
}: Readonly<SalonThreadsClientProps>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const salonCopy = catalog.pages.salon;
  const emptyCopy = catalog.empty;
  const p6 = useExtraCopy("p6").salon;
  const c = useExtraCopy("collections");

  const [composerOpen, setComposerOpen] = useState(false);

  const proposalBadgeLabel = (status: "open" | "adopted" | "archived" | null): string | null => {
    if (status === "open") return salonCopy.proposalOpenBadge;
    if (status === "adopted") return salonCopy.proposalAdoptedBadge;
    if (status === "archived") return salonCopy.proposalArchivedBadge;
    return null;
  };

  return (
    <WorkHoverPreviewScope>
      <div data-zone="salon" className="flex flex-col gap-6">
        <RouteHeadingFocus targetId="salon-threads-heading" />

        <BreadcrumbBar
          items={[
            { label: "首页", href: "/home" },
            { label: salonCopy.title, href: "/salon" },
            { label: salonCopy.threadsHeading },
          ]}
          backHref="/salon"
        />

        <header className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border-hair)] pb-4">
          <div className="min-w-0">
            <h1
              id="salon-threads-heading"
              tabIndex={-1}
              className="m-0 font-[family-name:var(--font-display-serif)] text-[1.15rem] leading-[1.28] font-normal tracking-[0.14em] text-[var(--zone-accent-ink)] outline-none"
            >
              {salonCopy.threadsHeading}
            </h1>
            <p className="mt-2 mb-0 ml-4 max-w-[42rem] font-[family-name:var(--font-marginalia)] text-[0.9rem] leading-[1.75] text-[var(--ink-secondary)]">
              {salonCopy.lead}
            </p>
          </div>
          <ArictiaButton tone="ink" href="/salon/threads/new">
            {c.list}
          </ArictiaButton>
        </header>

        {composerOpen ? (
          <SalonComposer
            channel="threads"
            isLoggedIn={isLoggedIn}
            ownAuthors={ownAuthors}
            onCancel={() => setComposerOpen(false)}
            onSuccess={(postRef) => {
              setComposerOpen(false);
              router.push(`/salon/threads/${encodeURIComponent(postRef)}`);
            }}
          />
        ) : null}

        <section
          aria-label={salonCopy.threadsHeading}
          className="border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] px-5 py-5 sm:px-7"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hair)] pb-3">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
              <div className="flex items-center gap-2.5">
                <Link
                  href={buildThreadsHref(view.sort, "all")}
                  aria-current={view.smartFilter === "all" ? "page" : undefined}
                  className={`ps-tap-44 inline-flex items-center no-underline ${
                    view.smartFilter === "all"
                      ? "text-[var(--zone-accent-ink)] underline underline-offset-[0.24em]"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {c.filterAllThreads}
                </Link>
                <span aria-hidden="true" className="text-[var(--border-control)]">
                  /
                </span>
                <Link
                  href={buildThreadsHref(view.sort, "lists")}
                  aria-current={view.smartFilter === "lists" ? "page" : undefined}
                  className={`ps-tap-44 inline-flex items-center no-underline ${
                    view.smartFilter === "lists"
                      ? "text-[var(--zone-accent-ink)] underline underline-offset-[0.24em]"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {c.filterListsOnly}
                </Link>
              </div>

              <span
                aria-hidden="true"
                className="hidden h-3 w-px bg-[var(--border-hair)] sm:inline-block"
              />

              <div className="flex items-center gap-2.5">
                <Link
                  href={buildThreadsHref("activity", view.smartFilter)}
                  className={`ps-tap-44 inline-flex items-center no-underline ${
                    view.sort === "activity"
                      ? "text-[var(--zone-accent-ink)] underline underline-offset-[0.24em]"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {salonCopy.sortByActivity}
                </Link>
                <span aria-hidden="true" className="text-[var(--border-control)]">
                  /
                </span>
                <Link
                  href={buildThreadsHref("created", view.smartFilter)}
                  className={`ps-tap-44 inline-flex items-center no-underline ${
                    view.sort === "created"
                      ? "text-[var(--zone-accent-ink)] underline underline-offset-[0.24em]"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {salonCopy.sortByCreated}
                </Link>
              </div>
            </div>

            <button
              id="salon-threads-compose"
              type="button"
              onClick={() => setComposerOpen((prev) => !prev)}
              className="ps-btn-editorial-rule cursor-pointer font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
              data-tone="salon"
            >
              {composerOpen ? p6.cancelAction : salonCopy.newThreadAction}
            </button>
          </div>

          {view.items.length === 0 ? (
            <EmptyState message={emptyCopy.salonThreads} />
          ) : (
            <ol className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
              {view.items.map((item) => {
                const isList = isCuratedListTag(item.post.prefixTag);
                const singleCard =
                  !isList && item.post.referencedWorks.length === 1
                    ? (item.post.referencedWorks[0] ?? null)
                    : null;
                const excerpt = plainExcerpt(item.post.bodyHtml);
                const proposalLabel = proposalBadgeLabel(item.post.proposalStatus);
                const listPreview =
                  isList && item.post.referencedWorks.length > 0
                    ? `收录 ${item.post.referencedWorks.length} 篇：${item.post.referencedWorks
                        .slice(0, 3)
                        .map((w) => `《${w.title}》`)
                        .join("、")}${item.post.referencedWorks.length > 3 ? " 等" : ""}`
                    : "";

                return (
                  <li key={item.postRef}>
                    <article className="-mx-2 rounded-lg px-2 py-4 transition-colors hover:bg-[var(--bg-whisper)]">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
                        <div className="flex min-w-0 flex-wrap items-baseline gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          {item.post.isPinned ? (
                            <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5 text-[var(--zone-accent-ink)]">
                              {salonCopy.pinnedBadge}
                            </span>
                          ) : null}
                          {isList ? (
                            <span className="border border-[var(--border-salon-cite)] bg-[var(--surface-salon-cite)] px-1.5 py-0.5 text-[var(--zone-accent-ink)]">
                              {c.listBadge}
                            </span>
                          ) : null}
                          {item.visibility === "members_only" ? (
                            <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5">
                              {p6.membersOnlyBadge}
                            </span>
                          ) : null}
                          {proposalLabel ? (
                            <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5">
                              {proposalLabel}
                            </span>
                          ) : null}
                          <PublicSignature
                            avatarSize={32}
                            name={item.post.displayName}
                            publicProfile={item.post.publicProfile}
                            nameClassName="text-[var(--ink-primary)]"
                          />
                          <span aria-hidden="true">·</span>
                          <span className="font-[family-name:var(--font-mono)] tabular-nums">
                            {item.post.postedOn}
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-3">
                          {item.canPin ? (
                            <SalonPinButton
                              targetType="salon_post"
                              targetId={item.postRef}
                              isPinned={item.post.isPinned}
                            />
                          ) : null}
                          <span className="shrink-0 rounded-full bg-[var(--surface-salon-cite)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] tabular-nums">
                            {formatSiteCopy(p6.repliesCountTemplate, {
                              count: item.post.repliesCount,
                            })}
                          </span>
                        </div>
                      </div>

                      <Link
                        href={`/salon/threads/${encodeURIComponent(item.postRef)}`}
                        className="ps-tap-44 mt-2 flex items-center font-[family-name:var(--font-display-serif)] text-[1.08rem] leading-[1.42] tracking-[0.02em] text-[var(--ink-primary)] no-underline hover:underline hover:decoration-[var(--border-subtle-strong)] hover:underline-offset-[0.18em]"
                      >
                        {!isList && item.post.prefixTag ? item.post.prefixTag + " · " : ""}
                        {item.post.title || salonCopy.threadsHeading}
                      </Link>

                      {excerpt ? (
                        <p className="mt-2 mb-0 ml-3 line-clamp-2 border-l border-[var(--border-salon-cite)] pl-3 font-[family-name:var(--font-marginalia)] text-[0.94rem] leading-[1.82] text-[var(--ink-secondary)]">
                          {excerpt}
                        </p>
                      ) : null}

                      {listPreview ? (
                        <p className="mt-1.5 mb-0 line-clamp-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          {listPreview}
                        </p>
                      ) : null}

                      {singleCard ? (
                        <div className="mt-3">
                          <SalonWorkMicroCard card={singleCard} compact />
                        </div>
                      ) : null}

                      {item.hasAnthologyBundle ? (
                        <p className="mt-2 mb-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          {formatSiteCopy(p6.anthologyHintTemplate, {
                            count: item.post.referencedWorks.length,
                          })}
                        </p>
                      ) : null}
                    </article>
                  </li>
                );
              })}
            </ol>
          )}

          {view.nextCursor ? (
            <div className="mt-5 flex justify-center border-t border-[var(--border-hair)] pt-4">
              <Link
                href={buildThreadsHref(view.sort, view.smartFilter, view.nextCursor)}
                className="ps-btn-editorial-rule font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
                data-tone="salon"
              >
                {p6.loadMoreAction}
              </Link>
            </div>
          ) : null}
        </section>
      </div>
    </WorkHoverPreviewScope>
  );
}
