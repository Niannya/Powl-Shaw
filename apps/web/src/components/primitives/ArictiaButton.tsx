import type { ReactNode } from "react";
import Link from "next/link";

export interface ArictiaButtonProps {
  buttonRef?: import("react").Ref<HTMLButtonElement>;
  "aria-expanded"?: boolean;
  "aria-controls"?: string;
  "aria-haspopup"?: "dialog";
  href?: string;
  onClick?: () => void;
  type?: "button" | "submit" | "reset";
  /**
   * Button color tier (`02 §5.2`, `refactoring-ui §2.4`):
   * - `zone`: single primary ritual action per viewport, colored by active 4% zone accent (`--zone-accent-ink`)
   * - `ink`: secondary action in `--ink-primary`
   * - `secondary`: de-emphasized action in `--ink-secondary`
   */
  tone?: "zone" | "ink" | "secondary";
  leadingGlyph?: string | null;
  disabled?: boolean;
  transitionTypes?: string[];
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
}

/**
 * V6 Primary Ritual Action Primitive (`02 §5.1`, `D68`):
 * Replicates `arictia.github.io` `.button1` `6px` extending crosshair wireframe that smoothly
 * collapses into a crisp single frame (`0.58s cubic-bezier(0.22, 1, 0.36, 1)`) with a 4%/8% paper halo
 * and explicit `2px` `:focus-visible` ring. Automatically meets `>= 44×44px` on `pointer: coarse`.
 */
export function ArictiaButton({
  buttonRef,
  "aria-expanded": expanded,
  "aria-controls": controls,
  "aria-haspopup": popup,
  href,
  onClick,
  type = "button",
  tone = "zone",
  leadingGlyph = null,
  disabled = false,
  transitionTypes,
  ariaLabel,
  children,
  className = "",
}: Readonly<ArictiaButtonProps>) {
  const toneAttr = tone === "zone" ? undefined : tone;
  const content = (
    <>
      <span aria-hidden="true" className="ps-arictia-btn__h" />
      <span aria-hidden="true" className="ps-arictia-btn__v" />
      {leadingGlyph ? (
        <span aria-hidden="true" className="ps-arictia-btn__glyph">
          {leadingGlyph}
        </span>
      ) : null}
      <span>{children}</span>
    </>
  );

  if (href && !disabled) {
    return (
      <Link
        href={href}
        {...(transitionTypes ? { transitionTypes } : {})}
        data-tone={toneAttr}
        aria-label={ariaLabel}
        className={`ps-arictia-btn ${className}`.trim()}
      >
        {content}
      </Link>
    );
  }

  return (
    <button
      ref={buttonRef}
      aria-expanded={expanded}
      aria-controls={controls}
      aria-haspopup={popup}
      type={type}
      disabled={disabled}
      onClick={onClick}
      data-tone={toneAttr}
      aria-label={ariaLabel}
      className={`ps-arictia-btn ${className}`.trim()}
    >
      {content}
    </button>
  );
}
