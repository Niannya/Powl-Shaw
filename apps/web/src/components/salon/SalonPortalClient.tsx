"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import Link from "next/link";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import type { ReactNode } from "react";
import type { SalonPortalViewDto } from "@powlshaw/contracts";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { WorkHoverPreviewScope } from "@/components/editorial/WorkHoverPreview";
import { EmptyState, RouteHeadingFocus } from "@/components/primitives";
import { SalonHtmlProse } from "@/components/salon/SalonHtmlProse";
import { SalonPinButton } from "@/components/salon/SalonPinButton";
import { SalonWorkMicroCard } from "@/components/salon/SalonWorkMicroCard";
import { formatSiteCopy } from "@/config/site-copy";

function curatedListBadge(prefixTag: string | null, listBadge: string): string | null {
  if (prefixTag === "清单" || prefixTag === "书单" || prefixTag === "文章单") return listBadge;
  return null;
}

export interface SalonPortalClientProps {
  readonly view: SalonPortalViewDto;
  /** 服务端渲染好的 `FOLIOS` 预览舱，排在 NOTES 之上；不传则完全省略。 */
  readonly foliosSlot?: ReactNode;
}

function plainExcerpt(html: string | null, limit = 160): string {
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

export function SalonPortalClient({ view, foliosSlot }: Readonly<SalonPortalClientProps>) {
  const catalog = useSiteCopy();

  const salonCopy = catalog.pages.salon;
  const emptyCopy = catalog.empty;
  const p6 = useExtraCopy("p6").salon;
  const c = useExtraCopy("collections");

  return (
    <WorkHoverPreviewScope>
      <div data-zone="salon" className="flex flex-col gap-6">
        <RouteHeadingFocus targetId="salon-portal-heading" />

        <BreadcrumbBar items={[{ label: "首页", href: "/home" }, { label: salonCopy.title }]} />

        <header className="border-b border-[var(--border-hair)] pb-5">
          <p className="m-0 mb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.14em] text-[var(--zone-accent-ink)]">
            {salonCopy.eyebrow}
          </p>
          <h1
            id="salon-portal-heading"
            tabIndex={-1}
            className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.7rem,3vw,2.25rem)] leading-[1.28] font-normal tracking-[0.04em] text-[var(--ink-primary)] outline-none"
          >
            {salonCopy.title}
          </h1>
          <p className="mt-2.5 mb-0 max-w-[44rem] font-[family-name:var(--font-marginalia)] text-[0.95rem] leading-[1.84] text-[var(--ink-secondary)]">
            {salonCopy.lead}
          </p>
        </header>

        <div className="flex flex-col gap-6">
          {foliosSlot ?? null}
          <section
            aria-labelledby="salon-notes-cabin-heading"
            className="flex min-w-0 flex-col gap-3 border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] px-5 py-6 sm:px-7"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[var(--border-hair)] pb-3">
              <h2
                id="salon-notes-cabin-heading"
                lang="en"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[1.15rem] leading-none font-normal tracking-[0.14em] text-[var(--zone-accent-ink)]"
              >
                {salonCopy.notesHeading}
              </h2>
              <Link
                href="/salon/notes"
                className="ps-sweep-link inline-flex items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
                data-tone="salon"
              >
                {salonCopy.enterNotesAction}
              </Link>
            </div>

            {view.latestNotes.length === 0 ? (
              <EmptyState message={emptyCopy.salonNotes} />
            ) : (
              <ol className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
                {view.latestNotes.map((item) => (
                  <li key={item.postRef} className="py-3.5 first:pt-1">
                    <article>
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                        <div className="flex min-w-0 flex-wrap items-baseline gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          {item.post.isPinned ? (
                            <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5 text-[var(--zone-accent-ink)]">
                              {salonCopy.pinnedBadge}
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
                          {item.post.wasEdited ? <span>· {salonCopy.editedSuffix}</span> : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-2.5">
                          {item.visibility === "members_only" ? (
                            <span className="shrink-0 rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                              {p6.membersOnlyBadge}
                            </span>
                          ) : null}
                          {item.canPin ? (
                            <SalonPinButton
                              targetType="salon_post"
                              targetId={item.postRef}
                              isPinned={item.post.isPinned}
                            />
                          ) : null}
                        </div>
                      </div>

                      {item.post.bodyHtml ? (
                        <SalonHtmlProse
                          html={item.post.bodyHtml}
                          className="ps-prose mt-2 font-[family-name:var(--font-marginalia)] text-[0.94rem] leading-[1.82] text-[var(--ink-primary)] [&_p]:my-1"
                        />
                      ) : null}

                      {item.post.referencedWorks.length > 0 ? (
                        <div className="mt-2.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          <span className="shrink-0">关联作品</span>
                          {item.post.referencedWorks.map((work) => (
                            <Link
                              key={work.slug}
                              href={`/works/${encodeURIComponent(work.slug)}`}
                              className="inline-flex items-center font-[family-name:var(--font-body-serif)] text-[0.82rem] text-[var(--ink-secondary)] no-underline transition-colors duration-[120ms] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
                            >
                              《{work.title}》
                            </Link>
                          ))}
                        </div>
                      ) : null}

                      <div className="mt-2.5 w-fit rounded-full bg-[var(--surface-salon-cite)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
                        {formatSiteCopy(p6.repliesCountTemplate, {
                          count: item.post.repliesCount,
                        })}
                      </div>
                    </article>
                  </li>
                ))}
              </ol>
            )}

            <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--border-hair)] pt-3">
              <Link
                href="/salon/notes#salon-note-composer"
                className="ps-btn-editorial-rule font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
                data-tone="salon"
              >
                {salonCopy.newNoteAction}
              </Link>
            </div>
          </section>

          <section
            aria-labelledby="salon-threads-cabin-heading"
            className="flex min-w-0 flex-col gap-3 border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] px-5 py-6 sm:px-7"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[var(--border-hair)] pb-3">
              <h2
                id="salon-threads-cabin-heading"
                lang="en"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[1.15rem] leading-none font-normal tracking-[0.14em] text-[var(--zone-accent-ink)]"
              >
                {salonCopy.threadsHeading}
              </h2>
              <Link
                href="/salon/threads"
                className="ps-sweep-link inline-flex items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
                data-tone="salon"
              >
                {salonCopy.enterThreadsAction}
              </Link>
            </div>

            {view.latestThreads.length === 0 ? (
              <EmptyState message={emptyCopy.salonThreads} />
            ) : (
              <ol className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
                {view.latestThreads.map((item) => {
                  const listBadge = curatedListBadge(item.post.prefixTag, c.listBadge);
                  const singleCard =
                    !listBadge && item.post.referencedWorks.length === 1
                      ? (item.post.referencedWorks[0] ?? null)
                      : null;
                  const excerpt = plainExcerpt(item.post.bodyHtml);
                  const listPreview =
                    listBadge && !excerpt && item.post.referencedWorks.length > 0
                      ? `收录 ${item.post.referencedWorks.length} 篇：${item.post.referencedWorks
                          .slice(0, 3)
                          .map((w) => `《${w.title}》`)
                          .join("、")}${item.post.referencedWorks.length > 3 ? " 等" : ""}`
                      : "";

                  return (
                    <li key={item.postRef} className="py-3.5 first:pt-1">
                      <article>
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                            {item.post.isPinned ? (
                              <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5 text-[var(--zone-accent-ink)]">
                                {salonCopy.pinnedBadge}
                              </span>
                            ) : null}
                            {listBadge ? (
                              <span className="border border-[var(--border-salon-cite)] bg-[var(--surface-salon-cite)] px-1.5 py-0.5 text-[var(--zone-accent-ink)]">
                                {listBadge}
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
                          <div className="flex shrink-0 items-center gap-2.5">
                            {item.canPin ? (
                              <SalonPinButton
                                targetType="salon_post"
                                targetId={item.postRef}
                                isPinned={item.post.isPinned}
                              />
                            ) : null}
                            <span className="shrink-0 rounded-full bg-[var(--surface-salon-cite)] px-2 py-0.5 text-[var(--ink-secondary)] tabular-nums">
                              {formatSiteCopy(p6.repliesCountTemplate, {
                                count: item.post.repliesCount,
                              })}
                            </span>
                          </div>
                        </div>

                        <Link
                          href={`/salon/threads/${encodeURIComponent(item.postRef)}`}
                          className="ps-tap-44 mt-2 flex items-center font-[family-name:var(--font-display-serif)] text-[1.06rem] leading-[1.4] tracking-[0.02em] text-[var(--ink-primary)] no-underline hover:underline hover:decoration-[var(--border-subtle-strong)] hover:underline-offset-[0.18em]"
                        >
                          {item.post.title || salonCopy.threadsHeading}
                        </Link>

                        {excerpt ? (
                          <p className="mt-2 mb-0 ml-3 line-clamp-2 border-l border-[var(--border-salon-cite)] pl-3 font-[family-name:var(--font-marginalia)] text-[0.94rem] leading-[1.82] text-[var(--ink-secondary)]">
                            {excerpt}
                          </p>
                        ) : listPreview ? (
                          <p className="mt-1.5 mb-0 line-clamp-1 font-[family-name:var(--font-marginalia)] text-[0.88rem] leading-[1.7] text-[var(--ink-muted)]">
                            {listPreview}
                          </p>
                        ) : null}

                        {singleCard ? (
                          <div className="mt-2.5">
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

            <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--border-hair)] pt-3">
              <Link
                href="/salon/threads#salon-threads-compose"
                className="ps-btn-editorial-rule font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
                data-tone="salon"
              >
                {salonCopy.newThreadAction}
              </Link>
            </div>
          </section>
        </div>
      </div>
    </WorkHoverPreviewScope>
  );
}
