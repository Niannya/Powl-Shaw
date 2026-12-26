import type { ReactNode } from "react";
import { BrandMark } from "./BrandMark";

export interface EmptyStateProps {
  eyebrow?: string;
  message: string;
  hint?: string;
  /** At most 1 restrained primary or secondary action (`refactoring-ui §8.4`). */
  action?: ReactNode;
  /** Renders the calm monochrome Syzygy watermark above copy (default `true`, zero animation). */
  showWatermark?: boolean;
  className?: string;
}

/**
 * V6 Zero-Data Editorial Empty State Primitive (`02 §6`, `D72`, `refactoring-ui §8.4`).
 * - Centered dashed hairline frame + silent low-opacity monochrome Syzygy watermark + calm serif statement + at most one guided action.
 * - Callers MUST hide inactive filter/sort toolbars whenever rendering `<EmptyState />`.
 */
export function EmptyState({
  eyebrow,
  message,
  hint,
  action,
  showWatermark = true,
  className = "",
}: Readonly<EmptyStateProps>) {
  return (
    <div
      role="status"
      className={`flex flex-col items-center justify-center border border-dashed border-[var(--border-control)] bg-[var(--bg-sheet)] px-6 py-12 text-center ${className}`.trim()}
    >
      {showWatermark ? (
        <BrandMark
          variant="monochrome"
          size={48}
          interactiveHover={false}
          decorative
          className="mb-4 text-[var(--ink-primary)] opacity-[0.22]"
        />
      ) : null}
      {eyebrow ? (
        <p className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.14em] text-[var(--ink-muted)]">
          {eyebrow}
        </p>
      ) : null}
      <p className="m-0 max-w-[32rem] font-[family-name:var(--font-body-serif)] text-[0.98rem] leading-[1.82] text-[var(--ink-secondary)]">
        {message}
      </p>
      {hint ? (
        <p className="m-0 mt-2 max-w-[30rem] font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-muted)]">
          {hint}
        </p>
      ) : null}
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}
