import type { ReactNode } from "react";
import Link from "next/link";

export interface GateFrameButtonProps {
  href?: string;
  onClick?: () => void;
  variant?: "primary" | "secondary";
  /** Optional BCP-47 language tag (e.g. `"en"`) so Latin gates use optical Newsreader metrics. */
  labelLang?: string | undefined;
  /**
   * Tags `<Link>` with `transitionTypes={['bird-return']}` for Ritual ④ (`02`, `D66`).
   */
  birdReturnTransition?: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * Prologue dual-hairline offset interlocking frame button (`02 §5.1.1`, `D66`, Scheme B / K1-C).
 * `0px` right-angle, `min-height: 46px`, two `1px` frames offset by `6px × 5px`
 * that converge into a single frame on hover/focus-visible while rotating the leading `❖` glyph `45°`
 * and shifting both `❖` and label text into the high-contrast vermilion/kiln-red ink.
 */
export function GateFrameButton({
  href,
  onClick,
  variant = "primary",
  labelLang,
  birdReturnTransition = false,
  children,
  className = "",
}: Readonly<GateFrameButtonProps>) {
  const toneAttr = variant === "primary" ? "primary" : "secondary";

  const content = (
    <>
      <span aria-hidden="true" className="ps-gate-diamond">
        ❖
      </span>
      <span lang={labelLang} className="ps-gate-label">
        {children}
      </span>
    </>
  );

  if (href) {
    return (
      <Link
        href={href}
        {...(birdReturnTransition ? { transitionTypes: ["bird-return"] } : {})}
        data-tone={toneAttr}
        className={`ps-gate-btn ${className}`.trim()}
      >
        {content}
      </Link>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      data-tone={toneAttr}
      className={`ps-gate-btn cursor-pointer bg-transparent ${className}`.trim()}
    >
      {content}
    </button>
  );
}
