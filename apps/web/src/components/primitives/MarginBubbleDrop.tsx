"use client";

export interface MarginBubbleDropProps {
  count: number;
  active?: boolean;
  ariaLabel: string;
  onClick?: () => void;
  className?: string;
}

/**
 * Layer 2 Co-Reading & Work Margin Bubble Droplet (`02 §3.2–3.3`, `07 §3`, `D71`).
 * - Visual geometry: `20px × 20px` frameless translucent vermilion circular droplet (`--surface-bubble-drop`)
 *   displaying a `var(--font-en)` tabular count in `--accent-vermilion-ink` (`>= 6.26:1` day / `>= 6.72:1` night).
 * - Touch ergonomics: expands transparently to a `>= 44×44px` hit box on `< 640px` and `pointer: coarse`
 *   without inflating the visible `20px` droplet silhouette.
 */
export function MarginBubbleDrop({
  count,
  active = false,
  ariaLabel,
  onClick,
  className = "",
}: Readonly<MarginBubbleDropProps>) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      aria-pressed={active}
      className={`group relative inline-flex cursor-pointer items-center justify-center border-0 bg-transparent p-1.5 align-middle max-sm:min-h-[44px] max-sm:min-w-[44px] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] ${className}`.trim()}
    >
      <span
        className={`inline-flex h-[20px] min-w-[20px] items-center justify-center rounded-full px-1 font-[family-name:var(--font-en)] text-[12px] font-normal leading-none tabular-nums transition-colors duration-[140ms] ${
          active
            ? "bg-[var(--surface-bubble-drop-active)] text-[var(--accent-vermilion-ink)] ring-1 ring-[var(--accent-vermilion)]"
            : "bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)] group-hover:bg-[var(--surface-bubble-drop-active)]"
        }`}
      >
        {count}
      </span>
    </button>
  );
}
