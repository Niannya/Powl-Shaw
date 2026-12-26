"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { PublicBulletinArchiveItem } from "@/server/queries/home";
import { EmptyState, IndexTab, RouteHeadingFocus } from "@/components/primitives";
import { BulletinDetailRenderer } from "@/components/editorial/BulletinDetailRenderer";
import { extractBulletinHeaderMeta, formatShanghaiDate } from "@/lib/ui/bulletin-changelog";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

type BulletinFilterTab = "all" | "notice" | "changelog";

export interface BulletinsArchiveClientProps {
  readonly items: readonly PublicBulletinArchiveItem[];
}

function readShanghaiBulletinYear(iso: string): string {
  const shanghaiDate = formatShanghaiDate(iso);
  const year = shanghaiDate.slice(0, 4);
  return /^\d{4}$/.test(year) ? year : "其他";
}

function groupByShanghaiYear(
  list: readonly PublicBulletinArchiveItem[],
): readonly (readonly [string, readonly PublicBulletinArchiveItem[]])[] {
  const groups = new Map<string, PublicBulletinArchiveItem[]>();
  for (const item of list) {
    const year = readShanghaiBulletinYear(item.publishedAt);
    const bucket = groups.get(year) ?? [];
    bucket.push(item);
    groups.set(year, bucket);
  }
  return [...groups.entries()];
}

/**
 * Standalone `/bulletins` Archive Page — Scheme BL1 Centered Dual-Section Chronicle (`v0.2.12`).
 * - Golden centered reading measure (`max-w-[47.5rem]`, harmonizing with `/about`).
 * - Always-visible concise filter tabs (`全部` / `站务公告` / `更新日志`) — never hides the
 *   Affairs/Notices region when only changelogs exist.
 * - Pinned affairs notices share the exact same elevated vermilion-topped card hierarchy as
 *   pinned release changelogs.
 * - Groups chronological archive rows by `Asia/Shanghai` year matching displayed dates.
 * - Every visible label resolves from editable `BULLETINS_PAGE_COPY` (`/desk/admin/copy`).
 */
export function BulletinsArchiveClient({ items }: Readonly<BulletinsArchiveClientProps>) {
  const copy = useExtraCopy("bulletins");
  const [activeTab, setActiveTab] = useState<BulletinFilterTab>("all");
  const copyRequest = useRef(0);
  const [copyResult, setCopyResult] = useState<{ anchorId: string; manualUrl?: string } | null>(
    null,
  );
  const copiedAnchor = copyResult?.manualUrl ? null : copyResult?.anchorId;

  const noticeItems = useMemo(() => items.filter((item) => !item.isChangelog), [items]);
  const changelogItems = useMemo(() => items.filter((item) => item.isChangelog), [items]);

  const pinnedNotices = useMemo(() => noticeItems.filter((item) => item.isPinned), [noticeItems]);
  const regularNoticesByYear = useMemo(
    () => groupByShanghaiYear(noticeItems.filter((item) => !item.isPinned)),
    [noticeItems],
  );

  const handleCopyAnchor = async (anchorId: string) => {
    if (typeof window === "undefined") return;
    const request = ++copyRequest.current;
    const url = `${window.location.origin}/bulletins#${anchorId}`;
    try {
      await navigator.clipboard.writeText(url);
      if (request !== copyRequest.current) return;
      const result = { anchorId };
      setCopyResult(result);
      window.setTimeout(() => {
        setCopyResult((prev) => (prev === result ? null : prev));
      }, 1800);
    } catch {
      if (request !== copyRequest.current) return;
      setCopyResult({ anchorId, manualUrl: url });
      window.history.replaceState(null, "", `#${anchorId}`);
    }
  };

  const renderCopyFallback = (anchorId: string) => (
    <div role="status" aria-live="polite">
      {copyResult?.anchorId === anchorId && copyResult.manualUrl ? (
        <label className="flex flex-col gap-1 px-4 py-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] sm:px-5">
          {copy.copyLinkFallback}
          <input
            readOnly
            value={copyResult.manualUrl}
            onFocus={(event) => event.currentTarget.select()}
            className="min-h-[32px] w-full min-w-0 select-all border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2 font-[family-name:var(--font-mono)] text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
          />
        </label>
      ) : null}
    </div>
  );

  const renderElevatedCard = (item: PublicBulletinArchiveItem) => {
    const dateLabel = formatShanghaiDate(item.publishedAt);
    const { latestVersion, cleanSummaryHtml } = extractBulletinHeaderMeta(
      item.bodyHtml,
      item.detailHtml,
    );
    const isHighlighted = item.isPinned || item.isChangelog;

    return (
      <article
        key={item.anchorId}
        id={item.anchorId}
        className={`ps-bulletin-card scroll-mt-[calc(var(--shell-visible-h)+1rem)] ${
          isHighlighted ? "ps-bulletin-card--pinned" : ""
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--border-hair)] px-4 py-3 sm:px-5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-2">
            {item.isPinned ? (
              <span className="shrink-0 border border-[var(--accent-vermilion)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium text-[var(--accent-vermilion-ink)]">
                {copy.pinnedBadge}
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
              {copiedAnchor === item.anchorId ? copy.copyLinkDone : copy.copyLinkAction}
            </button>
          </div>
        </div>

        {renderCopyFallback(item.anchorId)}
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
  };

  const showNoticesSection = activeTab === "all" || activeTab === "notice";
  const showChangelogSection = activeTab === "all" || activeTab === "changelog";
  const compactNotices =
    activeTab === "all" && noticeItems.length === 0 && changelogItems.length > 0;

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

        <div role="group" aria-label={copy.title} className="mt-5 flex flex-wrap gap-1.5">
          <IndexTab
            mode="filter"
            active={activeTab === "all"}
            count={items.length}
            onClick={() => setActiveTab("all")}
          >
            {copy.tabAll}
          </IndexTab>
          <IndexTab
            mode="filter"
            active={activeTab === "notice"}
            count={noticeItems.length}
            onClick={() => setActiveTab("notice")}
          >
            {copy.tabNotice}
          </IndexTab>
          <IndexTab
            mode="filter"
            active={activeTab === "changelog"}
            count={changelogItems.length}
            onClick={() => setActiveTab("changelog")}
          >
            {copy.tabChangelog}
          </IndexTab>
        </div>
      </header>

      <div className={compactNotices ? "mt-5 space-y-5" : "mt-7 space-y-12"}>
        {/* Section 1: Dedicated Affairs / General Notices Region (Always Visible in All & Notice Views) */}
        {showNoticesSection ? (
          <section
            aria-labelledby="bulletins-notices-heading"
            className={compactNotices ? undefined : "space-y-4"}
          >
            <div
              className={compactNotices ? "sr-only" : "border-t-2 border-[var(--ink-primary)] pt-3"}
            >
              <h2
                id="bulletins-notices-heading"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] leading-none font-normal tracking-[0.12em] text-[var(--ink-primary)]"
              >
                {copy.noticesSectionHeading}
              </h2>
            </div>

            {compactNotices ? (
              <p className="m-0 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-muted)]">
                {copy.emptyNotices}
              </p>
            ) : noticeItems.length === 0 ? (
              <div className="ps-bulletin-card px-4 py-5 sm:px-5">
                <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.92rem] text-[var(--ink-muted)]">
                  {copy.emptyNotices}
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {/* Pinned Affairs Notices — Equal Vermilion-Top Visual Hierarchy */}
                {pinnedNotices.length > 0 ? (
                  <div className="space-y-4">{pinnedNotices.map(renderElevatedCard)}</div>
                ) : null}

                {/* Regular Affairs Notices Grouped by Asia/Shanghai Year */}
                {regularNoticesByYear.length > 0 ? (
                  <div className="space-y-6">
                    {regularNoticesByYear.map(([year, yearItems]) => (
                      <div key={year} className="space-y-3">
                        <div className="flex items-center gap-3">
                          <span className="font-[family-name:var(--font-edition-numeral)] text-[1.05rem] text-[var(--ink-primary)] tabular-nums">
                            {year}
                          </span>
                          <span
                            aria-hidden="true"
                            className="h-px flex-1 bg-[var(--border-hair)]"
                          />
                        </div>

                        <div className="ps-bulletin-card divide-y divide-[var(--row-rule-l3)]">
                          {yearItems.map((item) => {
                            const dateLabel = formatShanghaiDate(item.publishedAt);
                            const { cleanSummaryHtml } = extractBulletinHeaderMeta(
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
                                    <div
                                      className="font-[family-name:var(--font-body-serif)] text-[0.96rem] text-[var(--ink-primary)] [&_p]:m-0 [&_p]:inline"
                                      dangerouslySetInnerHTML={{ __html: cleanSummaryHtml }}
                                    />
                                  </div>

                                  <div className="flex shrink-0 items-center gap-2.5">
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

                                {renderCopyFallback(item.anchorId)}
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
                  </div>
                ) : null}
              </div>
            )}
          </section>
        ) : null}

        {/* Section 2: Dedicated Release Changelog Region */}
        {showChangelogSection ? (
          <section aria-labelledby="bulletins-changelog-heading" className="space-y-4">
            <div className="border-t-2 border-[var(--ink-primary)] pt-3">
              <h2
                id="bulletins-changelog-heading"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] leading-none font-normal tracking-[0.12em] text-[var(--ink-primary)]"
              >
                {copy.changelogSectionHeading}
              </h2>
            </div>

            {changelogItems.length === 0 ? (
              <EmptyState message={copy.emptyChangelog} />
            ) : (
              <div className="space-y-4">{changelogItems.map(renderElevatedCard)}</div>
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}
