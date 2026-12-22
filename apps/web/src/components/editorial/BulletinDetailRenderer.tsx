"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { formatSiteCopy } from "@/config/site-copy";
import {
  extractBulletinHeaderMeta,
  parseChangelogVersions,
  type ParsedChangelogVersion,
} from "@/lib/ui/bulletin-changelog";

export { extractBulletinHeaderMeta, parseChangelogVersions, type ParsedChangelogVersion };

export interface BulletinDetailRendererProps {
  readonly detailHtml: string;
  readonly latestBadge: string;
  /** On `/home`, cap rendered versions and show a direct link to `/bulletins`. */
  readonly maxInitialVersions?: number;
  readonly moreVersionsHref?: string;
  readonly moreVersionsLabel?: string;
  /** On `/bulletins`, allow in-place expand/collapse of older releases. */
  readonly expandOlderTemplate?: string;
  readonly collapseOlderLabel?: string;
}

export function BulletinDetailRenderer({
  detailHtml,
  latestBadge,
  maxInitialVersions,
  moreVersionsHref,
  moreVersionsLabel,
  expandOlderTemplate,
  collapseOlderLabel,
}: Readonly<BulletinDetailRendererProps>) {
  const [showAllOlder, setShowAllOlder] = useState(false);
  const versions = useMemo(() => parseChangelogVersions(detailHtml), [detailHtml]);

  if (!versions) {
    return (
      <div
        className="ps-bulletin-prose px-4 py-3.5 sm:px-5"
        dangerouslySetInnerHTML={{ __html: detailHtml }}
      />
    );
  }

  const limit =
    maxInitialVersions !== undefined && !showAllOlder ? maxInitialVersions : versions.length;
  const visibleVersions = versions.slice(0, limit);
  const hiddenCount = Math.max(0, versions.length - limit);

  return (
    <div className="divide-y divide-[var(--row-rule-l3)]">
      {visibleVersions.map((entry, idx) => {
        const isLatest = idx === 0;
        return (
          <div
            key={`${entry.version}-${idx}`}
            id={`release-${entry.version.replace(/[^a-zA-Z0-9.-]/g, "")}`}
            className={`grid grid-cols-1 gap-x-4 gap-y-2 px-4 py-3.5 sm:grid-cols-[7.25rem_minmax(0,1fr)] sm:px-5 ${
              isLatest
                ? "border-b border-[var(--border-bulletin-latest)] bg-[var(--surface-bulletin-latest)]"
                : ""
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-col sm:items-start sm:justify-start sm:gap-1">
              <div className="flex items-center gap-1.5">
                <span
                  className={`font-[family-name:var(--font-mono)] text-[13px] tabular-nums ${
                    isLatest
                      ? "font-semibold text-[var(--accent-vermilion-ink)]"
                      : "font-medium text-[var(--ink-primary)]"
                  }`}
                >
                  {entry.version}
                </span>
                {isLatest ? (
                  <span className="border border-[var(--accent-vermilion)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium text-[var(--accent-vermilion-ink)]">
                    {latestBadge}
                  </span>
                ) : null}
              </div>
              {entry.dateLabel ? (
                <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {entry.dateLabel}
                </span>
              ) : null}
            </div>

            <div className="min-w-0">
              {entry.extraTitle ? (
                <p className="m-0 mb-1.5 font-[family-name:var(--font-display-serif)] text-[0.94rem] font-medium text-[var(--ink-primary)]">
                  {entry.extraTitle}
                </p>
              ) : null}
              <div
                className="ps-bulletin-prose"
                dangerouslySetInnerHTML={{ __html: entry.contentHtml }}
              />
            </div>
          </div>
        );
      })}

      {hiddenCount > 0 && moreVersionsHref && moreVersionsLabel ? (
        <div className="flex items-center justify-end bg-[var(--bg-whisper)] px-4 py-2.5 sm:px-5">
          <Link href={moreVersionsHref} className="ps-spine-action ps-tap-44">
            <span>{moreVersionsLabel}</span>
            <span aria-hidden="true" className="ps-spine-action__arrow">
              →
            </span>
          </Link>
        </div>
      ) : null}

      {!moreVersionsHref &&
      maxInitialVersions !== undefined &&
      versions.length > maxInitialVersions &&
      expandOlderTemplate &&
      collapseOlderLabel ? (
        <div className="bg-[var(--bg-whisper)]">
          <button
            type="button"
            aria-expanded={showAllOlder}
            onClick={() => setShowAllOlder((prev) => !prev)}
            className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center border-0 bg-transparent px-4 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-panel-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-vermilion)]"
          >
            {showAllOlder
              ? collapseOlderLabel
              : formatSiteCopy(expandOlderTemplate, {
                  count: versions.length - maxInitialVersions,
                })}
          </button>
        </div>
      ) : null}
    </div>
  );
}
