export interface HairlineProps {
  tier?: "l1" | "l2" | "l3" | "l3-dotted";
  className?: string;
}

/**
 * Three-tier editorial rule primitive (`02 §R0, §R4`, `D62`):
 * - `l1`: `2px solid var(--ink-primary)` master section rule
 * - `l2`: `1px solid var(--border-hair)` annual / edition grouping rule
 * - `l3`: `1px solid color-mix(in oklab, var(--border-hair) 55%, transparent)` row separator
 * - `l3-dotted`: cross-browser uniform SVG `stroke-dasharray="1 2"` hairline
 */
export function Hairline({ tier = "l2", className = "" }: Readonly<HairlineProps>) {
  if (tier === "l3-dotted") {
    return (
      <div role="separator" className={`w-full overflow-hidden leading-none ${className}`.trim()}>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="100%"
          height="1"
          aria-hidden="true"
          className="block text-[var(--border-hair)]"
        >
          <line
            x1="0"
            y1="0.5"
            x2="100%"
            y2="0.5"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="1 2"
          />
        </svg>
      </div>
    );
  }

  const ruleClass =
    tier === "l1"
      ? "border-t-2 border-[var(--ink-primary)]"
      : tier === "l3"
        ? "border-t border-[var(--row-rule-l3)]"
        : "border-t border-[var(--border-hair)]";

  return <hr className={`m-0 border-0 ${ruleClass} ${className}`.trim()} />;
}
