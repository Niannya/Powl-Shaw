import type { ReactNode } from "react";

export interface EditionNumeralProps {
  children: ReactNode;
  variant?: "hero" | "edition" | "inline";
  tone?: "ink" | "vermilion" | "event";
  className?: string;
}

/**
 * Large `Newsreader` light (`300`) edition / archive numeral (`02 §R0, §R3.1, §R4`).
 * Explicitly sets `lang="en"` and `--font-edition-numeral` so `PS-CJK-Punct` is never mounted.
 * `hero` uses `clamp(88px, 14vw, 176px)` to prevent 3-digit edition numerals from colliding with top-right `TowerPlate` at 640/1024px.
 */
export function EditionNumeral({
  children,
  variant = "edition",
  tone = "ink",
  className = "",
}: Readonly<EditionNumeralProps>) {
  const sizeClass =
    variant === "hero"
      ? "text-[clamp(4.75rem,11.5vw,9rem)] leading-[0.88]"
      : variant === "edition"
        ? "text-[clamp(4.25rem,8.5vw,6.25rem)] leading-[0.92]"
        : "text-[2.44rem] leading-none";

  const toneClass =
    tone === "vermilion"
      ? "text-[var(--accent-vermilion)]"
      : tone === "event"
        ? "text-[var(--ev-accent)]"
        : "text-[var(--ink-primary)]";

  return (
    <span
      lang="en"
      className={`inline-block select-none font-[family-name:var(--font-edition-numeral)] font-normal tracking-[-0.02em] tabular-nums ${sizeClass} ${toneClass} ${className}`.trim()}
      style={{ fontOpticalSizing: "auto" }}
    >
      {children}
    </span>
  );
}
