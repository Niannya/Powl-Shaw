import type { ReactNode } from "react";

export interface SectionRuleProps {
  eyebrow: string;
  trailing?: ReactNode;
  /**
   * When immediately followed by `<ControlStrip />`, omits the bottom/top duplicate `2px` rule (`02 §R4`, `D62`).
   * Also automatically handled via CSS `.ps-section-rule:has(+ [data-control-strip])`.
   */
  adjacentToControlStrip?: boolean;
  spacingTop?: "default" | "none";
  className?: string;
}

/**
 * Editorial L1 master rule & section eyebrow (`02 §R4`, `D62`).
 * Top `2px solid var(--ink-primary)` after `3 --lh` breathing room, `13.6px` `0.14em` `--ink-muted` eyebrow spaced `½ --lh`.
 */
export function SectionRule({
  eyebrow,
  trailing,
  adjacentToControlStrip = false,
  spacingTop = "default",
  className = "",
}: Readonly<SectionRuleProps>) {
  const topMargin = spacingTop === "none" ? "" : "mt-[var(--spacing-3)]";
  const borderRule = adjacentToControlStrip
    ? "border-t-0"
    : "ps-section-rule border-t-2 border-[var(--ink-primary)]";

  return (
    <div className={`${topMargin} ${borderRule} pt-[var(--spacing-h)] ${className}`.trim()}>
      <div className="flex items-baseline justify-between gap-4">
        <span className="font-[family-name:var(--font-ui)] text-[0.8rem] leading-none tracking-[0.14em] text-[var(--ink-muted)]">
          {eyebrow}
        </span>
        {trailing ? (
          <div className="font-[family-name:var(--font-ui)] text-[0.8rem] text-[var(--ink-secondary)]">
            {trailing}
          </div>
        ) : null}
      </div>
    </div>
  );
}
