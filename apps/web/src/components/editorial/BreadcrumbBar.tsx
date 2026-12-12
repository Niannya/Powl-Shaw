"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/primitives/Icon";
import { popPreviousInAppUrl } from "@/lib/ui/nav-history";

export interface BreadcrumbItem {
  readonly label: string;
  readonly href?: string;
}

export interface BreadcrumbBarProps {
  readonly items: readonly BreadcrumbItem[];
  readonly backHref?: string | null;
  readonly backLabel?: string;
  readonly useHistoryBack?: boolean;
  readonly rightSlot?: ReactNode;
  readonly className?: string;
}

/**
 * Unified editorial breadcrumb trail (`首页 > ...`) + context-aware back trigger.
 * Respects existing font tokens (`--font-ui`) and restrained hairline grammar.
 */
export function BreadcrumbBar({
  items,
  backHref,
  backLabel = "返回",
  useHistoryBack = true,
  rightSlot,
  className = "",
}: Readonly<BreadcrumbBarProps>) {
  const router = useRouter();
  const resolvedFallback =
    backHref ??
    [...items]
      .slice(0, -1)
      .reverse()
      .find((item) => Boolean(item.href))?.href ??
    "/home";

  const handleSmartBack = () => {
    const previousUrl = popPreviousInAppUrl(window.location.pathname + window.location.search);
    router.push(previousUrl ?? resolvedFallback);
  };

  return (
    <div
      className={`mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] ${className}`.trim()}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {useHistoryBack ? (
          <button
            type="button"
            onClick={handleSmartBack}
            className="inline-flex min-h-[28px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1 text-[var(--ink-secondary)] transition-colors duration-[140ms] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
          >
            <Icon name="arrow-left" size={13} />
            <span>{backLabel}</span>
          </button>
        ) : (
          <Link
            href={resolvedFallback}
            className="inline-flex min-h-[28px] items-center gap-1 px-1 text-[var(--ink-secondary)] no-underline transition-colors duration-[140ms] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
          >
            <Icon name="arrow-left" size={13} />
            <span>{backLabel}</span>
          </Link>
        )}

        {items.length > 0 ? (
          <>
            <span aria-hidden="true" className="h-3 w-px bg-[var(--border-hair)]" />
            <nav aria-label="页面位置" className="min-w-0">
              <ol className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0">
                {items.map((item, idx) => {
                  const isLast = idx === items.length - 1;
                  return (
                    <li
                      key={`${item.label}-${idx}`}
                      className="inline-flex min-w-0 items-center gap-1.5"
                    >
                      {idx > 0 ? (
                        <Icon
                          name="chevron-right"
                          size={12}
                          className="shrink-0 text-[var(--ink-muted)]"
                        />
                      ) : null}
                      {item.href && !isLast ? (
                        <Link
                          href={item.href}
                          className="ps-tap-44 inline-flex items-center truncate text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] transition-colors duration-[140ms] hover:text-[var(--ink-primary)] hover:underline"
                        >
                          {item.label}
                        </Link>
                      ) : (
                        <span
                          aria-current={isLast ? "page" : undefined}
                          className={`truncate ${isLast ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)]"}`}
                        >
                          {item.label}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            </nav>
          </>
        ) : null}
      </div>

      {rightSlot ? <div className="flex shrink-0 items-center gap-2">{rightSlot}</div> : null}
    </div>
  );
}
