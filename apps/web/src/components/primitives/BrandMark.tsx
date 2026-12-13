"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useId, ViewTransition } from "react";

/**
 * PowlShaw Brand Mark (`方案 F1+ · 朔望同圆` — Enlarged Tangent Sun R=286 ⇄ E3 Crescent R=370).
 *
 * Geometry & Rendering Invariants:
 * - Unified imaginary circle `cx=514, cy=502, R=370` with zero bird displacement between phases:
 *   standard bird anchor `translate(468 502) scale(0.89) translate(-485 -495)`;
 *   micro bird anchor (`<= 24px`) `translate(466 500) scale(0.89) translate(-485 -495)`.
 * - `<mask>` is locked to `maskUnits="userSpaceOnUse" x="0" y="0" width="1000" height="1000"`
 *   with a per-instance `useId()` ID and an untransformed `<g mask="url(#...)">` wrapping
 *   `<circle className="ps-syzygy-disc" cx={0} cy={0} r={370} />` so CSS `transform` never clips.
 * - Far-wing mask stroke is widened to `56` (`58` in Micro) to seal wing-gap red slivers cleanly
 *   while preserving the bird's own calligraphic gap.
 * - Celestial tint locks to `var(--brand-accent, var(--accent-vermilion))` across all 5 V6 zones,
 *   while exposing `--brand-accent` and ancestor `data-brand-phase="sun|moon"` hooks for seasonal routes.
 */
export const BRAND_MARK_BIRD_D =
  "M30 208C144 252 256 226 366 244C452 258 512 302 552 358C596 308 636 278 668 262C640 252 612 244 586 234C660 220 720 196 772 198C826 200 874 224 914 252C854 252 812 286 782 356C738 462 688 586 576 666C502 718 420 744 344 770C308 810 264 854 206 878C228 840 254 802 286 770C232 814 178 860 124 878C168 818 222 762 288 716C372 658 450 598 470 548C484 516 472 486 430 470C350 440 248 432 156 426C112 422 84 402 68 368C126 374 184 366 234 350C136 338 66 286 30 208Z";

export const BRAND_MARK_FAR_WING_D =
  "M304 100C428 134 524 208 566 312C518 258 452 224 366 214C348 212 334 212 320 212C300 174 296 136 304 100Z";

export const BRAND_MARK_MICRO_BIRD_D =
  "M46 214C160 258 272 232 380 250C464 264 522 306 560 362C602 314 640 284 672 268C644 258 618 250 594 240C666 226 726 202 778 204C834 206 882 230 924 260C862 260 818 294 788 364C744 470 694 594 580 676C506 728 424 756 346 782C306 824 258 872 198 896C222 854 250 814 282 780C226 826 168 874 112 894C158 830 214 772 282 724C368 666 446 606 468 554C482 522 470 492 426 476C346 446 244 438 152 432C108 428 80 406 64 372C122 378 180 370 230 354C134 342 74 290 46 214Z";

export const BRAND_MARK_MICRO_FAR_WING_D =
  "M304 94C434 132 534 210 582 316C530 260 462 224 370 210C350 207 334 206 318 205C298 166 294 128 304 94Z";

export const BRAND_MARK_MOON_MICRO_D =
  "M608.7 142.3A372.0 372.0 0 1 1 154.3 596.7A332.0 332.0 0 1 0 608.7 142.3Z";

/** Backward-compatible alias for the standard main bird silhouette. */
export const BRAND_MARK_PATH_D = BRAND_MARK_BIRD_D;

export type BrandMarkVariant = "ink" | "vermilion" | "monochrome";
export type BrandMarkPhase = "auto" | "sun" | "moon";

export interface BrandMarkProps {
  /**
   * Visual treatment:
   * - `"ink"`: Dual-tone ink bird + kiln-red sun/crescent (`var(--brand-accent, var(--accent-vermilion))`).
   * - `"vermilion"`: Single-hue cinnabar stamp (100% kiln-red bird + 52% kiln-red celestial disc, 32u cutout) for Colophon & ritual seals.
   * - `"monochrome"`: Single-hue `currentColor` watermark (100% bird + 52% disc, 32u cutout) for EmptyState & monochrome print.
   */
  variant?: BrandMarkVariant;
  /** Phase behavior: `"auto"` defaults to Crescent Moon across Day & Night (respects ancestor `[data-brand-phase]`); `"sun"` or `"moon"` locks explicitly. */
  phase?: BrandMarkPhase;
  size?: 16 | 24 | 28 | 32 | 48 | 56;
  /** Forces Micro thick-cutout paths (`42u/58u`). Defaults automatically to `true` when `size <= 24`. */
  micro?: boolean;
  showWordmark?: boolean;
  /** Hides the Latin `PowlShaw` suffix below `640px` (`02 §2.1`) so narrow 390px mobile headers never crowd. */
  hideLatinOnMobile?: boolean;
  /**
   * Enables Ritual ④ "Bird Return" (`ps-brand-seal` / `ps-brand-wordmark`).
   * MUST only be enabled on the single primary visible brand mark per page (never inside hidden drawers or collapsed duplicate bars).
   */
  enableViewTransition?: boolean;
  /** Enables pure-CSS fine-pointer hover & parent `.ps-syzygy-trigger` focus-visible eclipse flip. */
  interactiveHover?: boolean;
  /** Marks the SVG purely decorative (`aria-hidden="true"` without `role="img"`), e.g., inside `EmptyState` watermarks. */
  decorative?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function BrandMark({
  variant = "ink",
  phase = "auto",
  size = 28,
  micro,
  showWordmark = false,
  hideLatinOnMobile = false,
  enableViewTransition = false,
  interactiveHover = true,
  decorative = false,
  ariaLabel,
  className = "",
}: Readonly<BrandMarkProps>) {
  const catalog = useSiteCopy();

  const rawId = useId();
  const maskId = `ps-syzygy-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const { brandTitle, brandLatin, sealAriaLabel } = catalog.prologue;

  const useMicro = micro ?? size <= 24;
  const birdD = useMicro ? BRAND_MARK_MICRO_BIRD_D : BRAND_MARK_BIRD_D;
  const farD = useMicro ? BRAND_MARK_MICRO_FAR_WING_D : BRAND_MARK_FAR_WING_D;
  const birdMaskStroke = useMicro ? 42 : 32;
  const farMaskStroke = useMicro ? 58 : 56;
  const birdTransform = useMicro
    ? "translate(466 500) scale(0.89) translate(-485 -495)"
    : "translate(468 502) scale(0.89) translate(-485 -495)";

  const birdFill =
    variant === "vermilion"
      ? "var(--brand-accent, var(--accent-vermilion))"
      : variant === "monochrome"
        ? "currentColor"
        : "var(--ink-primary)";

  const celestialFill =
    variant === "monochrome" ? "currentColor" : "var(--brand-accent, var(--accent-vermilion))";

  const celestialOpacity = variant === "ink" ? undefined : 0.52;
  const isHiddenFromAt = decorative || showWordmark;

  const sealSvg = (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1000 1000"
      width={size}
      height={size}
      fill="none"
      aria-hidden={isHiddenFromAt ? true : undefined}
      role={isHiddenFromAt ? undefined : "img"}
      aria-label={isHiddenFromAt ? undefined : (ariaLabel ?? sealAriaLabel)}
      data-phase={phase}
      data-interactive={interactiveHover ? "true" : "false"}
      data-variant={variant}
      data-micro={useMicro ? "true" : "false"}
      className="ps-syzygy-svg shrink-0 select-none"
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={1000} height={1000}>
          <rect width={1000} height={1000} fill="white" />
          <circle className="ps-syzygy-shadow" cx={0} cy={0} r={340} fill="black" />
          <g transform={birdTransform}>
            <path
              d={birdD}
              fill="black"
              stroke="black"
              strokeWidth={birdMaskStroke}
              strokeLinejoin="round"
            />
            <path
              d={farD}
              fill="black"
              stroke="black"
              strokeWidth={farMaskStroke}
              strokeLinejoin="round"
            />
          </g>
        </mask>
      </defs>
      <g mask={`url(#${maskId})`}>
        <circle
          className="ps-syzygy-disc"
          cx={0}
          cy={0}
          r={370}
          fill={celestialFill}
          fillOpacity={celestialOpacity}
        />
      </g>
      <g transform={birdTransform}>
        <path fill={birdFill} d={farD} />
        <path fill={birdFill} d={birdD} />
      </g>
    </svg>
  );

  const wordmarkNode = showWordmark ? (
    <span className="w-fit whitespace-nowrap font-[family-name:var(--font-display-serif)] text-[1.06rem] leading-none font-normal tracking-[0.03em] text-[var(--ink-primary)]">
      <span>{brandTitle}</span>
      <span
        lang="en"
        className={`ml-1.5 tracking-[0.06em] ${hideLatinOnMobile ? "hidden sm:inline" : "inline"}`}
        style={{ fontVariantCaps: "all-small-caps" }}
      >
        {brandLatin}
      </span>
    </span>
  ) : null;

  return (
    <span
      data-interactive={interactiveHover ? "true" : "false"}
      className={`ps-syzygy-root inline-flex items-center gap-[var(--spacing-h)] ${className}`.trim()}
    >
      {enableViewTransition ? (
        <ViewTransition name="ps-brand-seal" share="ps-bird-morph" default="none">
          {sealSvg}
        </ViewTransition>
      ) : (
        sealSvg
      )}
      {wordmarkNode ? (
        enableViewTransition ? (
          <ViewTransition name="ps-brand-wordmark" share="ps-bird-morph" default="none">
            {wordmarkNode}
          </ViewTransition>
        ) : (
          wordmarkNode
        )
      ) : null}
    </span>
  );
}
