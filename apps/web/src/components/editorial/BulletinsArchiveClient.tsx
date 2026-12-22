"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { PublicBulletinArchiveItem } from "@/server/queries/home";
import { EmptyState, IndexTab, RouteHeadingFocus } from "@/components/primitives";
import { BulletinDetailRenderer } from "@/components/editorial/BulletinDetailRenderer";
import { extractBulletinHeaderMeta, formatShanghaiDate } from "@/lib/ui/bulletin-changelog";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

type BulletinFilterTab = "all" | "changelog" | "notice";

export interface BulletinsArchiveClientProps {
  readonly items: readonly PublicBulletinArchiveItem[];
}

function readBulletinYear(iso: string): string {
  const year = iso.slice(0, 4);
  return /^\d{4}$/.test(year) ? year : "其他";
}

/**
 * Standalone `/bulletins` Archive Page — Scheme P2 Centered Single-Column Literary Chronicle (`v0.2.11`).
 * - Golden centered reading measure (`max-w-[47.5rem]`, harmonizing with `/about`).
 * - Straightforward editable copy via `BULLETINS_PAGE_COPY` (`/desk/admin/copy`).
 * - Pinned general notices receive the exact same elevated vermilion-topped card hierarchy
 *   as pinned version changelogs.
 */
export function BulletinsArchiveClient({ items }: Readonly<BulletinsArchiveClientProps>) {
  const copy = useExtraCopy("bulletins");
  const [activeTab, setActiveTab] = useState<BulletinFilterTab>("all");
  const [copiedAnchor, setCopiedAnchor] = useState<string | null>(null);

  const changelogCount = useMemo(() => items.filter((item) => item.isChangelog).length, [items]);
  const noticeCount = useMemo(() => items.filter((item) => !item.isChangelog).length, [items]);
  const showTabs = changelogCount > 0 && noticeCount > 0;

  const filteredItems = useMemo(() => {
    if (activeTab === "changelog") return items.filter((item) => item.isChangelog);
    if (activeTab === "notice") return items.filter((item) => !item.isChangelog);
    return items;
  }, [activeTab, items]);

  const pinnedItems = useMemo(() => filteredItems.filter((item) => item.isPinned), [filteredItems]);
  const regularByYear = useMemo(() => {
    const groups = new Map<string, PublicBulletinArchiveItem[]>();
    for (const item of filteredItems) {
      if (item.isPinned) continue;
      const year = readBulletinYear(item.publishedAt);
      const list = groups.get(year) ?? [];
      list.push(item);
      groups.set(year, list);
    }
    return [...groups.entries()];
  }, [filteredItems]);

  const handleCopyAnchor = async (anchorId: string) => {
    if (typeof window === "undefined") return;
    const url = `${window.location.origin}/bulletins#${anchorId}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedAnchor(anchorId);
      window.setTimeout(() => {
        setCopiedAnchor((prev) => (prev === anchorId ? null : prev));
      }, 1800);
    } catch {
      window.history.replaceState(null, "", `#${anchorId}`);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[47.5rem] pb-8">
      <RouteHeadingFocus targetId="bulletins-page-heading" />

      {/* Centered Single-Column Header */}
      <header className="border-b border-[var(--border-hair)] pb-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--accent-vermilion-ink)]">
            {copy.eyebrow}
          </p>
          <Link href="/home" className="ps-spine-action ps-tap-44">
            <span aria-hidden="true">←</span>
            <span>{copy.backHomeLink}</span>
          </Link>
        </div>

        <h1
          id="bulletins-page-heading"
          tabIndex={-1}
          className="m-0 mt-2 font-[family-name:var(--font-display-serif)] text-[clamp(1.6rem,3vw,2.1rem)] leading-[1.3] font-normal tracking-[0.03em] text-[var(--ink-primary)] outline-none"
        >
          {copy.title}
        </h1>
        <p className="m-0 mt-2 font-[family-name:var(--font-body-serif)] text-[0.94rem] leading-[1.8] text-[var(--ink-secondary)]">
          {copy.lead}
        </p>

        {showTabs ? (
          <div role="tablist" aria-label={copy.title} className="mt-5 flex flex-wrap gap-1.5">
            <IndexTab
              active={activeTab === "all"}
              count={items.length}
              onClick={() => setActiveTab("all")}
            >
              {copy.tabAll}
            </IndexTab>
            <IndexTab
              active={activeTab === "changelog"}
              count={changelogCount}
              onClick={() => setActiveTab("changelog")}
            >
              {copy.tabChangelog}
            </IndexTab>
            <IndexTab
              active={activeTab === "notice"}
              count={noticeCount}
              onClick={() => setActiveTab("notice")}
            >
              {copy.tabNotice}
            </IndexTab>
          </div>
        ) : null}
      </header>

      {filteredItems.length === 0 ? (
        <div className="mt-8">
          <EmptyState message={items.length === 0 ? copy.emptyAll : copy.emptyCategory} />
        </div>
      ) : (
        <div className="mt-7 space-y-10">
          {/* Pinned Section: Equal Visual Hierarchy for Pinned Changelogs AND Pinned Notices */}
          {pinnedItems.length > 0 ? (
            <section aria-labelledby="bulletins-pinned-heading" className="space-y-4">
              <h2
                id="bulletins-pinned-heading"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] leading-none font-normal tracking-[0.12em] text-[var(--ink-primary)]"
              >
                {copy.pinnedSectionHeading}
              </h2>

              <div className="space-y-4">
                {pinnedItems.map((item) => {
                  const dateLabel = formatShanghaiDate(item.publishedAt);
                  const { latestVersion, cleanSummaryHtml } = extractBulletinHeaderMeta(
                    item.bodyHtml,
                    item.detailHtml,
                  );
                  return (
                    <article
                      key={item.anchorId}
                      id={item.anchorId}
                      className="ps-bulletin-card ps-bulletin-card--pinned scroll-mt-[calc(var(--shell-visible-h)+1rem)]"
                    >
                      {/* B2-H2 Single-Line Editorial Header */}
                      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--border-hair)] px-4 py-3 sm:px-5">
                        <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                          <span className="shrink-0 border border-[var(--accent-vermilion)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium text-[var(--accent-vermilion-ink)]">
                            {copy.pinnedBadge}
                          </span>
                          {item.isChangelog ? (
                            <span className="shrink-0 border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium text-[var(--ink-secondary)]">
                              {copy.changelogBadge}
                            </span>
                          ) : null}
                          <div
                            className="font-[family-name:var(--font-display-serif)] text-[1rem] text-[var(--ink-primary)] [&_p]:m-0 [&_p]:inline"
                            dangerouslySetInnerHTML={{ __html: cleanSummaryHtml }}
                          />
                        </div>

                        <div className="flex shrink-0 items-center gap-3">
                          {latestVersion ? (
                            <span className="font-[family-name:var(--font-mono)] text-[12px] font-semibold text-[var(--accent-vermilion-ink)] tabular-nums">
                              {latestVersion}
                            </span>
                          ) : null}
                          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                            {dateLabel}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyAnchor(item.anchorId)}
                            className="inline-flex min-h-[32px] cursor-pointer items-center border border-[var(--border-hair)] bg-transparent px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-vermilion)] [@media(pointer:coarse)]:min-h-[44px]"
                          >
                            {copiedAnchor === item.anchorId
                              ? copy.copyLinkDone
                              : copy.copyLinkAction}
                          </button>
                        </div>
                      </div>

                      {item.detailHtml ? (
                        <BulletinDetailRenderer
                          detailHtml={item.detailHtml}
                          latestBadge={copy.latestBadge}
                          maxInitialVersions={3}
                          expandOlderTemplate={copy.expandOlderVersionsTemplate}
                          collapseOlderLabel={copy.collapseOlderVersions}
                        />
                      ) : null}
                    </article>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* Chronological Archive Grouped by Year */}
          {regularByYear.length > 0 ? (
            <section aria-labelledby="bulletins-archive-heading" className="space-y-7">
              {pinnedItems.length > 0 ? (
                <h2
                  id="bulletins-archive-heading"
                  className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] leading-none font-normal tracking-[0.12em] text-[var(--ink-primary)]"
                >
                  {copy.archiveSectionHeading}
                </h2>
              ) : (
                <h2 id="bulletins-archive-heading" className="sr-only">
                  {copy.archiveSectionHeading}
                </h2>
              )}

              {regularByYear.map(([year, yearItems]) => (
                <div key={year} className="space-y-3">
                  <div className="flex items-center gap-3">
                    <span className="font-[family-name:var(--font-edition-numeral)] text-[1.05rem] text-[var(--ink-primary)] tabular-nums">
                      {year}
                    </span>
                    <span aria-hidden="true" className="h-px flex-1 bg-[var(--border-hair)]" />
                  </div>

                  <div className="ps-bulletin-card divide-y divide-[var(--row-rule-l3)]">
                    {yearItems.map((item) => {
                      const dateLabel = formatShanghaiDate(item.publishedAt);
                      const { latestVersion, cleanSummaryHtml } = extractBulletinHeaderMeta(
                        item.bodyHtml,
                        item.detailHtml,
                      );

                      return (
                        <article
                          key={item.anchorId}
                          id={item.anchorId}
                          className="scroll-mt-[calc(var(--shell-visible-h)+1rem)]"
                        >
                          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5 px-4 py-3.5 sm:px-5">
                            <div className="flex min-w-0 flex-wrap items-baseline gap-2.5">
                              <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                                {dateLabel}
                              </span>
                              {item.isChangelog ? (
                                <span className="shrink-0 border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium text-[var(--ink-secondary)]">
                                  {copy.changelogBadge}
                                </span>
                              ) : null}
                              <div
                                className="font-[family-name:var(--font-body-serif)] text-[0.96rem] text-[var(--ink-primary)] [&_p]:m-0 [&_p]:inline"
                                dangerouslySetInnerHTML={{ __html: cleanSummaryHtml }}
                              />
                            </div>

                            <div className="flex shrink-0 items-center gap-2.5">
                              {latestVersion ? (
                                <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-secondary)] tabular-nums">
                                  {latestVersion}
                                </span>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => void handleCopyAnchor(item.anchorId)}
                                className="inline-flex min-h-[32px] cursor-pointer items-center border border-transparent px-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] transition-colors hover:border-[var(--border-hair)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-vermilion)] [@media(pointer:coarse)]:min-h-[44px]"
                              >
                                {copiedAnchor === item.anchorId
                                  ? copy.copyLinkDone
                                  : copy.copyLinkAction}
                              </button>
                            </div>
                          </div>

                          {item.detailHtml ? (
                            <div className="border-t border-[var(--row-rule-l3)]">
                              <BulletinDetailRenderer
                                detailHtml={item.detailHtml}
                                latestBadge={copy.latestBadge}
                              />
                            </div>
                          ) : null}
                        </article>
                      );
                    })}
                  </div>
                </div>
              ))}
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
