"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { hasVisibleText } from "@powlshaw/contracts";
import type { TrackVariant } from "@powlshaw/contracts";
import { Hairline } from "@/components/primitives/Hairline";
import { Stamp } from "@/components/primitives/Stamp";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

export interface WorkIndexRowProps {
  indexLabel: string;
  href: string;
  title: string;
  subtitleHook?: string | null;
  /** @deprecated Kept optional for caller compatibility; Phase B locks all work lists to pure typography without track icons. */
  trackVariant?: TrackVariant;
  /** Optional author-authored wind-and-motif tag (`works.motif_tag`, `D69`), displayed in quiet Kai at row tail. */
  motifTag?: string | null;
  /** @deprecated Kept optional for caller compatibility; Phase B locks all work lists to pure typography without track icons. */
  isTeaRoom?: boolean;
  authorLabel: string;
  wordCount: number;
  publishedDateLabel?: string | null;
  stampBadge?: "new" | "updated" | null;
  isFinalist?: boolean;
  advancementStatus?: "none" | "passed" | "finalist" | "loss_once" | "eliminated" | undefined;
  manualResultLabel?: string | null | undefined;
  /**
   * Total rows in the enclosing list block.
   * Lists with `<= 8` rows automatically hide inter-row hairlines to breathe via vertical rhythm alone.
   */
  totalRowsInBlock?: number;
  isLast?: boolean;
  ruleStyle?: "translucent" | "svg-dotted";
  className?: string;
  actions?: ReactNode;
}

/**
 * Pure typographic hairline index row (`02 §6`, `05 §3.1`, `D69`, Phase B icon-free lock).
 * - Renders icon-free pure typography across all editions (no geometric track glyphs) + optional quiet Kai `motifTag`.
 * - Zero cover thumbnails, zero rounded cards, zero `md:` prefixes, zero CJK in `--font-mono`.
 */
export function WorkIndexRow({
  indexLabel,
  href,
  title,
  subtitleHook,
  motifTag,
  authorLabel,
  wordCount,
  publishedDateLabel,
  stampBadge = null,
  isFinalist = false,
  advancementStatus,
  manualResultLabel,
  totalRowsInBlock = 9,
  isLast = false,
  ruleStyle = "translucent",
  className = "",
  actions,
}: Readonly<WorkIndexRowProps>) {
  const eventCopy = useExtraCopy("eventsExtra");
  const showBottomRule = totalRowsInBlock > 8 && !isLast;
  const formattedCount = wordCount.toLocaleString("en-US");
  const trimmedResultLabel = manualResultLabel?.trim() || "";
  const effectiveAdvancement =
    advancementStatus && advancementStatus !== "none"
      ? advancementStatus
      : isFinalist
        ? "finalist"
        : null;
  const advancementStampText =
    trimmedResultLabel ||
    (effectiveAdvancement ? eventCopy.advancementBadges[effectiveAdvancement] : "");
  const advancementPositive =
    effectiveAdvancement === "finalist" || effectiveAdvancement === "passed";

  return (
    <div className={className}>
      <div className="flex min-w-0 flex-col sm:flex-row sm:items-center sm:gap-2">
        <Link
          href={href}
          className="ps-work-row group relative flex min-w-0 sm:flex-1 min-h-[calc(1.75*var(--lh-mobile))] flex-col justify-center gap-1 px-3 py-2 text-[var(--ink-primary)] no-underline transition-colors duration-[120ms] ease-[var(--ease-editorial)] hover:bg-[var(--bg-whisper)] sm:min-h-[calc(1.5*var(--lh))] sm:flex-row sm:items-baseline sm:justify-between sm:gap-4 sm:py-1.5"
        >
          <div className="flex min-w-0 items-baseline gap-2.5">
            <span className="w-[2.5em] shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
              {indexLabel}
            </span>
            <span className="ps-work-row-title min-w-0 [overflow-wrap:anywhere] font-[family-name:var(--font-display-serif)] text-[1.02rem] tracking-[0.02em] text-[var(--ink-primary)]">
              {title}
            </span>
            {subtitleHook ? (
              <span className="hidden truncate font-[family-name:var(--font-marginalia)] text-[0.85rem] text-[var(--ink-muted)] lg:inline">
                — {subtitleHook}
              </span>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-wrap items-baseline justify-end gap-3 [overflow-wrap:anywhere] pl-[calc(2.5em+0.75rem)] sm:pl-0">
            {motifTag ? (
              <span className="font-[family-name:var(--font-marginalia)] text-[0.84rem] text-[var(--ink-muted)]">
                {motifTag}
              </span>
            ) : null}
            {advancementStampText ? (
              <Stamp variant={advancementPositive ? "vermilion-ink" : "ink"}>
                {advancementStampText}
              </Stamp>
            ) : null}
            {stampBadge === "new" ? <Stamp variant="new" /> : null}
            {stampBadge === "updated" ? <Stamp variant="updated" /> : null}
            {hasVisibleText(authorLabel) ? (
              <span className="font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]">
                {authorLabel}
              </span>
            ) : null}
            <span className="inline-flex items-baseline gap-0.5 text-[var(--ink-muted)]">
              <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                {formattedCount}
              </span>
              <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium">字</span>
            </span>
            {publishedDateLabel ? (
              <span className="hidden font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums lg:inline">
                {publishedDateLabel}
              </span>
            ) : null}
          </div>
        </Link>
        {actions ? (
          <div className="flex flex-wrap items-center justify-end gap-2 px-3 pb-2 sm:shrink-0 sm:p-0">
            {actions}
          </div>
        ) : null}
      </div>
      {showBottomRule ? <Hairline tier={ruleStyle === "svg-dotted" ? "l3-dotted" : "l3"} /> : null}
    </div>
  );
}
