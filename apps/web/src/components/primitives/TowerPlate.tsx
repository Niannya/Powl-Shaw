import type { TowerToneKey } from "@powlshaw/contracts";
import { TOWER_TONE_MANIFEST } from "@/lib/ui/tower-plates-manifest.generated";

export type { TowerToneKey } from "@powlshaw/contracts";

export interface TowerPlateProps {
  /**
   * Five red-spectrum gradings of the complete inverted Tokyo Tower:
   * - `"vermilion"` (default): primary benchmark red (`/home`, `/powlshaw`)
   * - `"lacquer"`: deeper antique lacquer-red (`/reading`, `/search`)
   * - `"mist"`: restrained muted coral-vermilion (`/salon` celadon zone, `404/403`)
   * - `"amber"`: warm sunlit cinnabar-red (`/events` summer & warm-palette events)
   * - `"crimson"`: cool carmine kiln-red (`/events` winter & cool-palette events)
   */
  tone?: TowerToneKey;
  /**
   * Complete-tower editorial scale hierarchy (zero cropping, zero edge blur):
   * - `"masthead"` (default · `/reading`, `/search`, `/salon`, `404/403`): `112px` mobile → `136px` sm → `156px` lg
   * - `"hero"` (`/powlshaw`, `/events`, `/specimen` masthead): `128px` mobile → `180px` sm → `220px` lg
   * - `"specimen"` (showcase card): `176px`
   */
  size?: "masthead" | "hero" | "specimen";
  /**
   * Flush top-right borderless overhang (`top: 0; right: 0`) matching the 4x master's native top & right bleed edges,
   * or `"inline"` for custom flow layouts.
   */
  placement?: "overhang" | "inline";
  /** Use `"lazy"` for below-the-fold gallery items; omit for above-the-fold mastheads (`modern-web-guidance` `optimize-image-priority`). */
  loading?: "eager" | "lazy";
  /** Accessible label; omit when purely decorative (`aria-hidden="true"`). */
  label?: string;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<TowerPlateProps["size"]>, string> = {
  masthead: "h-[112px] sm:h-[136px] lg:h-[156px]",
  hero: "h-[128px] sm:h-[180px] lg:h-[220px]",
  specimen: "h-[176px]",
};

/**
 * Complete inverted 3D Tokyo Tower editorial plate primitive.
 * - Always renders the full silhouette (zero cropping, zero feathering/blur) using pre-baked Lanczos3 + sharpened 1x/2x/3x WebPs.
 * - Day/night switching via `.ps-mode-day` / `.ps-mode-night` (zero JS flash, zero `filter: invert`, explicit dimensions for zero CLS).
 * - Callers using `placement="overhang"` MUST mount inside a `relative border-t-2` container and reserve
 *   tiered right clearance on upper eyebrow/heading rows (`pr-[7.25rem]` for `masthead`, `pr-[8rem]` for `hero` on `< 640px`).
 */
export function TowerPlate({
  tone = "vermilion",
  size = "masthead",
  placement = "overhang",
  loading,
  label,
  className = "",
}: Readonly<TowerPlateProps>) {
  const entry = TOWER_TONE_MANIFEST[tone];
  const isLazy = loading === "lazy";

  const placementClass =
    placement === "overhang"
      ? "pointer-events-none absolute top-0 right-0 z-0 select-none"
      : "relative inline-block shrink-0 select-none";

  const imgBaseClass = "h-full w-auto max-w-none";

  return (
    <span
      data-tower-tone={tone}
      data-tower-size={size}
      aria-hidden={label ? undefined : true}
      style={{ aspectRatio: String(entry.aspectRatio) }}
      className={`block ${placementClass} ${SIZE_CLASSES[size]} ${className}`.trim()}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={entry.day1x}
        srcSet={`${entry.day1x} 1x, ${entry.day2x} 2x, ${entry.day3x} 3x`}
        width={entry.width1x}
        height={entry.height1x}
        alt={label ?? ""}
        loading={isLazy ? "lazy" : undefined}
        decoding="async"
        className={`ps-mode-day ${imgBaseClass}`}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={entry.night1x}
        srcSet={`${entry.night1x} 1x, ${entry.night2x} 2x, ${entry.night3x} 3x`}
        width={entry.width1x}
        height={entry.height1x}
        alt={label ?? ""}
        loading={isLazy ? "lazy" : undefined}
        fetchPriority={isLazy ? undefined : "low"}
        decoding="async"
        className={`ps-mode-night ${imgBaseClass}`}
      />
    </span>
  );
}
