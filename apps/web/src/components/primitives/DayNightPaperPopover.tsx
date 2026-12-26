"use client";

import { DayNightToggle } from "./DayNightToggle";
import { PaperSchemePopover } from "./PaperSchemePopover";

export {
  APPEARANCE_EVENT,
  applyPaperToDom,
  applyThemeSettingToDom,
  getOsPreferredTheme,
  isPaperKey,
  readCurrentEffectiveTheme,
  readCurrentPaper,
  readCurrentThemeSetting,
  resolveEffectiveTheme,
  selectEffectiveTheme,
  toggleEffectiveTheme,
  useAppearanceState,
  V6_PAPERS,
  type AppearanceState,
  type EffectiveTheme,
  type PaperKey,
  type ThemeSetting,
  type V6PaperOption,
} from "@/lib/ui/appearance";

export { DayNightToggle, type DayNightToggleProps } from "./DayNightToggle";
export { PaperSchemePopover, type PaperSchemePopoverProps } from "./PaperSchemePopover";

export interface DayNightPaperPopoverProps {
  compact?: boolean;
  variant?: "default" | "eyebrow";
  className?: string;
}

/**
 * Convenience pair rendering the decoupled `PaperSchemePopover` and `DayNightToggle` side by side
 * in the standard order (`素纸 · 昼/夜`).
 */
export function DayNightPaperPopover({
  compact = false,
  variant = "default",
  className = "",
}: Readonly<DayNightPaperPopoverProps>) {
  const gapClass = variant === "eyebrow" ? "gap-1" : "gap-1.5";
  return (
    <div className={`inline-flex items-center ${gapClass} ${className}`.trim()}>
      <PaperSchemePopover compact={compact} variant={variant} />
      <DayNightToggle compact={compact} variant={variant} />
    </div>
  );
}
