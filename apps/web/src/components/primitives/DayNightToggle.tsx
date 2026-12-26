"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { toggleEffectiveTheme } from "@/lib/ui/appearance";

export interface DayNightToggleProps {
  compact?: boolean;
  variant?: "default" | "eyebrow";
  className?: string;
}

/**
 * V6 Standalone Day/Night One-Click Toggle (`02 §5.2`, `arictia` 12-ray double-ring star-sun / crescent):
 * - Frameless, background-free transparent vector trigger sitting directly on the page paper.
 * - Uses dual-branch `.ps-mode-day` / `.ps-mode-night` icons AND sr-only action text for zero pre-hydration flash
 *   and zero JS dependency on initial paint.
 * - Clicking toggles directly between day and night; returning to the current OS preference unpins `localStorage`
 *   so `prefers-color-scheme` resumes seamlessly.
 */
export function DayNightToggle({
  compact = false,
  variant = "default",
  className = "",
}: Readonly<DayNightToggleProps>) {
  const { prologue } = useSiteCopy();
  const appearanceCopy = useExtraCopy("appearance");
  const sizeClass = compact
    ? "h-[44px] w-[44px]"
    : variant === "eyebrow"
      ? "h-[28px] w-[28px] max-sm:h-[44px] max-sm:w-[44px]"
      : "h-[34px] w-[34px] max-sm:h-[44px] max-sm:w-[44px]";

  const iconSizeClass = variant === "eyebrow" ? "h-[16px] w-[16px]" : "h-[20px] w-[20px]";

  return (
    <button
      type="button"
      onClick={() => toggleEffectiveTheme(true)}
      title={prologue.themeSwitchAriaLabel}
      className={`ps-icon-action ${sizeClass} ${className}`.trim()}
    >
      {/* Day active: arictia 12-ray double-ring star-sun */}
      <svg
        aria-hidden="true"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeLinecap="square"
        strokeLinejoin="miter"
        className={`ps-mode-day ${iconSizeClass}`}
      >
        <circle cx="12" cy="12" r="5.3" strokeWidth="1.25" />
        <circle cx="12" cy="12" r="2.6" strokeWidth="1.2" />
        {/* 4 cardinal major rays */}
        <path d="M12 4.7V1.3M12 19.3V22.7M4.7 12H1.3M19.3 12H22.7" strokeWidth="1.35" />
        {/* 8 secondary 30-degree rays */}
        <path
          d="M18.5 8.25L20.49 7.1M15.75 5.5L16.9 3.51M8.25 5.5L7.1 3.51M5.5 8.25L3.51 7.1M5.5 15.75L3.51 16.9M8.25 18.5L7.1 20.49M15.75 18.5L16.9 20.49M18.5 15.75L20.49 16.9"
          strokeWidth="1.15"
        />
      </svg>
      <span className="ps-mode-day sr-only">{appearanceCopy.dayNightSwitchToDark}</span>

      {/* Night active: slender engraved crescent with four-point star */}
      <svg
        aria-hidden="true"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeLinecap="square"
        strokeLinejoin="miter"
        className={`ps-mode-night ${iconSizeClass}`}
      >
        <path d="M14.8 4.3A8.2 8.2 0 1 0 19.4 15.5A6.6 6.6 0 1 1 14.8 4.3Z" strokeWidth="1.35" />
        <path d="M17.2 5V8.6M15.4 6.8H19" strokeWidth="1.15" />
      </svg>
      <span className="ps-mode-night sr-only">{appearanceCopy.dayNightSwitchToLight}</span>
    </button>
  );
}
