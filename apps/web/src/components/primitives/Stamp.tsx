"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import type { ReactNode } from "react";

export type StampVariant = "finalist" | "new" | "updated" | "ink" | "vermilion-ink";

export interface StampProps {
  variant?: StampVariant;
  /**
   * Triggers Ritual ① Stamp Settle (`320ms`, `scale(1.08) -> 1`, `opacity 0 -> 1`).
   * Automatically suppressed under `prefers-reduced-motion: reduce`.
   */
  ritualAnimate?: boolean;
  children?: ReactNode;
  className?: string;
}

/**
 * `0px` right-angle typographic micro-stamp (`02 §3.2, §4.1`).
 * - Sub-24px vermilion stamps strictly use `--accent-vermilion-ink` (`>= 7.4:1` day / `>= 8.4:1` night).
 * - Chinese micro-stamps (`决赛入围`) obey Layer 0 (`>= 12px`, `--font-ui`, `font-weight: 500`).
 */
export function Stamp({
  variant = "ink",
  ritualAnimate = false,
  children,
  className = "",
}: Readonly<StampProps>) {
  const catalog = useSiteCopy();

  const { glyphs } = catalog.chrome;

  const defaultLabel =
    variant === "finalist"
      ? glyphs.stampFinalist
      : variant === "new"
        ? glyphs.stampNew
        : variant === "updated"
          ? glyphs.stampUpdated
          : null;

  const isMonoBadge = variant === "new" || variant === "updated";
  const isVermilionTextBadge = variant === "vermilion-ink";

  const visualClasses = isMonoBadge
    ? "border border-dashed border-[var(--accent-vermilion-ink)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[11px] font-medium leading-none tracking-[0.06em] text-[var(--accent-vermilion-ink)]"
    : isVermilionTextBadge
      ? "border border-dashed border-[var(--accent-vermilion-ink)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-none tracking-[0.04em] text-[var(--accent-vermilion-ink)]"
      : "border border-[var(--ink-primary)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-none tracking-[0.04em] text-[var(--ink-primary)]";

  const ritualClass = ritualAnimate ? "ps-ritual-stamp" : "";

  return (
    <span
      className={`inline-flex items-center align-middle select-none ${visualClasses} ${ritualClass} ${className}`.trim()}
    >
      {children ?? defaultLabel}
    </span>
  );
}
