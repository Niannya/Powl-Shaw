import type { ReactNode } from "react";

export interface ControlStripProps {
  children: ReactNode;
  ariaLabel?: string;
  className?: string;
}

/**
 * High-density operational control bar (`02 §R4`, `D57`, `D62`):
 * `border-top: 2px solid var(--ink-primary); background-color: var(--bg-subtle); border-bottom: 1px solid var(--border-hair);`
 * `0px` right-angle, zero shadow. Exposes `data-control-strip` so preceding mastheads/SectionRules omit duplicate `2px` rules.
 */
export function ControlStrip({ children, ariaLabel, className = "" }: Readonly<ControlStripProps>) {
  return (
    <div
      data-control-strip=""
      role={ariaLabel ? "region" : undefined}
      aria-label={ariaLabel}
      className={`border-t-2 border-b border-t-[var(--ink-primary)] border-b-[var(--border-hair)] bg-[var(--bg-subtle)] px-4 py-2.5 font-[family-name:var(--font-ui)] text-[0.8rem] ${className}`.trim()}
    >
      {children}
    </div>
  );
}
