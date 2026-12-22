"use client";

import { useState } from "react";
import Link from "next/link";
import type { HomeRecentCommentDto } from "@powlshaw/contracts";
import { formatSiteCopy } from "@/config/site-copy";

const MOBILE_INITIAL_LIMIT = 4;

const SHANGHAI_MONTH_DAY = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
});

function formatShanghaiMonthDay(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return iso.length >= 10 ? iso.slice(5, 10) : "";
  }
  const parts = SHANGHAI_MONTH_DAY.formatToParts(new Date(parsed));
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  if (month && day) return `${month}-${day}`;
  return iso.length >= 10 ? iso.slice(5, 10) : "";
}

export interface HomeRecentCommentsListProps {
  readonly items: readonly HomeRecentCommentDto[];
  readonly sourceLabels: Readonly<Record<HomeRecentCommentDto["source"], string>>;
  readonly expandTemplate: string;
  readonly collapseLabel: string;
}

/**
 * Single DOM list for both desktop sticky rail (all 8 items visible at `>= 1024px`)
 * and compact mobile flow (first 4 items visible + expandable toggle at `< 1024px`).
 */
export function HomeRecentCommentsList({
  items,
  sourceLabels,
  expandTemplate,
  collapseLabel,
}: Readonly<HomeRecentCommentsListProps>) {
  const [expanded, setExpanded] = useState(false);
  const hiddenCount = Math.max(0, items.length - MOBILE_INITIAL_LIMIT);

  return (
    <div className="mt-4">
      <ul className="ps-home-comments-panel m-0 list-none p-0">
        {items.map((item, idx) => {
          const dateLabel = formatShanghaiMonthDay(item.createdAt);
          const collapseOnMobile = !expanded && idx >= MOBILE_INITIAL_LIMIT;
          return (
            <li
              key={item.id}
              className={`border-b border-[var(--row-rule-l3)] last:border-b-0 ${collapseOnMobile ? "hidden lg:block" : ""}`}
            >
              <Link href={item.href} className="ps-home-comment-link">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                      {item.authorName}
                    </span>
                    <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-indigo-ink)]">
                      · {sourceLabels[item.source]}
                    </span>
                  </div>
                  {dateLabel ? (
                    <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {dateLabel}
                    </span>
                  ) : null}
                </div>
                <p className="ps-home-comment-excerpt">{item.excerpt}</p>
                <p className="ps-home-comment-target">《{item.targetTitle}》</p>
              </Link>
            </li>
          );
        })}
      </ul>

      {hiddenCount > 0 ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="ps-home-comments-toggle lg:hidden"
        >
          {expanded ? collapseLabel : formatSiteCopy(expandTemplate, { count: hiddenCount })}
        </button>
      ) : null}
    </div>
  );
}
