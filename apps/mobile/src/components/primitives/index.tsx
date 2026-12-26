import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Grid2x2,
  Library,
  List,
  MoreHorizontal,
  PenLine,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  StickyNote,
  Type,
  User,
  X,
  type LucideIcon,
} from "lucide-react";
import { useId, type ReactNode } from "react";

const ICON_MAP = {
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  bookmark: Bookmark,
  "book-open": BookOpen,
  check: Check,
  "chevron-down": ChevronDown,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  compass: Compass,
  copy: Copy,
  download: Download,
  "external-link": ExternalLink,
  "file-text": FileText,
  grid: Grid2x2,
  library: Library,
  list: List,
  more: MoreHorizontal,
  "pen-line": PenLine,
  plus: Plus,
  "rotate-ccw": RotateCcw,
  search: Search,
  sliders: SlidersHorizontal,
  "sticky-note": StickyNote,
  type: Type,
  user: User,
  x: X,
} as const satisfies Record<string, LucideIcon>;

export type MobileIconName = keyof typeof ICON_MAP;

/**
 * PowlShaw V6 Engraved Icon wrapper: enforces `1.35px square/miter` stroke invariants.
 * Business components MUST NEVER import `lucide-react` directly.
 */
export function Icon({
  name,
  size = 16,
  className = "",
}: Readonly<{
  name: MobileIconName;
  size?: number;
  className?: string;
}>) {
  const Comp = ICON_MAP[name];
  return (
    <Comp
      size={size}
      strokeWidth={1.35}
      absoluteStrokeWidth
      aria-hidden="true"
      className={`ps-engraved-icon shrink-0 ${className}`.trim()}
    />
  );
}

const BRAND_MARK_BIRD_D =
  "M30 208C144 252 256 226 366 244C452 258 512 302 552 358C596 308 636 278 668 262C640 252 612 244 586 234C660 220 720 196 772 198C826 200 874 224 914 252C854 252 812 286 782 356C738 462 688 586 576 666C502 718 420 744 344 770C308 810 264 854 206 878C228 840 254 802 286 770C232 814 178 860 124 878C168 818 222 762 288 716C372 658 450 598 470 548C484 516 472 486 430 470C350 440 248 432 156 426C112 422 84 402 68 368C126 374 184 366 234 350C136 338 66 286 30 208Z";

const BRAND_MARK_FAR_WING_D =
  "M304 100C428 134 524 208 566 312C518 258 452 224 366 214C348 212 334 212 320 212C300 174 296 136 304 100Z";

const BRAND_MARK_MICRO_BIRD_D =
  "M46 214C160 258 272 232 380 250C464 264 522 306 560 362C602 314 640 284 672 268C644 258 618 250 594 240C666 226 726 202 778 204C834 206 882 230 924 260C862 260 818 294 788 364C744 470 694 594 580 676C506 728 424 756 346 782C306 824 258 872 198 896C222 854 250 814 282 780C226 826 168 874 112 894C158 830 214 772 282 724C368 666 446 606 468 554C482 522 470 492 426 476C346 446 244 438 152 432C108 428 80 406 64 372C122 378 180 370 230 354C134 342 74 290 46 214Z";

const BRAND_MARK_MICRO_FAR_WING_D =
  "M304 94C434 132 534 210 582 316C530 260 462 224 370 210C350 207 334 206 318 205C298 166 294 128 304 94Z";

/**
 * PowlShaw Syzygy BrandMark (`Plan F1+`):
 * - `moon`: resting, archive frontispiece, 72px rail top mark, empty-state watermark, privacy veil.
 * - `sun`: ONLY current-season anthology frontispiece & completed 3:4 Ex-Libris colophon card (`A1`).
 */
export function BrandMark({
  phase = "moon",
  variant = "ink",
  size = 24,
  decorative = true,
  className = "",
}: Readonly<{
  phase?: "moon" | "sun";
  variant?: "ink" | "vermilion" | "monochrome";
  size?: 16 | 24 | 28 | 32 | 48;
  decorative?: boolean;
  className?: string;
}>) {
  const rawId = useId();
  const maskId = `ps-m-syzygy-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const useMicro = size <= 24;
  const birdD = useMicro ? BRAND_MARK_MICRO_BIRD_D : BRAND_MARK_BIRD_D;
  const farD = useMicro ? BRAND_MARK_MICRO_FAR_WING_D : BRAND_MARK_FAR_WING_D;
  const birdTransform = useMicro
    ? "translate(466 500) scale(0.89) translate(-485 -495)"
    : "translate(468 502) scale(0.89) translate(-485 -495)";
  const birdFill =
    variant === "vermilion"
      ? "var(--accent-vermilion)"
      : variant === "monochrome"
        ? "currentColor"
        : "var(--ink-primary)";
  const celestialFill = variant === "monochrome" ? "currentColor" : "var(--accent-vermilion)";

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1000 1000"
      width={size}
      height={size}
      fill="none"
      aria-hidden={decorative ? true : undefined}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "破晓 PowlShaw 标志"}
      data-brand-mark="true"
      data-phase={phase}
      className={`ps-syzygy-svg shrink-0 select-none ${className}`.trim()}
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
              strokeWidth={useMicro ? 42 : 32}
              strokeLinejoin="round"
            />
            <path
              d={farD}
              fill="black"
              stroke="black"
              strokeWidth={useMicro ? 58 : 56}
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
          fillOpacity={variant === "ink" ? undefined : 0.52}
        />
      </g>
      <g transform={birdTransform}>
        <path fill={birdFill} d={farD} />
        <path fill={birdFill} d={birdD} />
      </g>
    </svg>
  );
}

/**
 * Dual-Layer Chapter-End / Book-End Fleuron (`V-22`):
 * - `cjk-rings`: chapter-end breathing pause (`116-132px`).
 * - `eclipse-phases`: final-chapter book-end leading into Ex-Libris colophon card.
 */
export function Fleuron({
  variant = "cjk-rings",
  className = "",
}: Readonly<{
  variant?: "cjk-rings" | "eclipse-phases";
  className?: string;
}>) {
  return (
    <div
      role="separator"
      className={`flex items-center justify-center text-[var(--ink-muted)] select-none ${className}`.trim()}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={128}
        height={24}
        viewBox="0 0 260 48"
        aria-hidden="true"
        className="h-auto w-[124px] max-w-full shrink-0"
      >
        {variant === "cjk-rings" ? (
          <>
            <line
              x1="16"
              y1="24"
              x2="76"
              y2="24"
              stroke="currentColor"
              strokeWidth="1.2"
              opacity="0.5"
            />
            <line
              x1="184"
              y1="24"
              x2="244"
              y2="24"
              stroke="currentColor"
              strokeWidth="1.2"
              opacity="0.5"
            />
            <circle cx="102" cy="24" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <circle cx="130" cy="24" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <circle cx="158" cy="24" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </>
        ) : (
          <>
            <line
              x1="16"
              y1="24"
              x2="80"
              y2="24"
              stroke="currentColor"
              strokeWidth="1.2"
              opacity="0.5"
            />
            <line
              x1="180"
              y1="24"
              x2="244"
              y2="24"
              stroke="currentColor"
              strokeWidth="1.2"
              opacity="0.5"
            />
            <circle
              cx="102"
              cy="24"
              r="6.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.25"
              opacity="0.7"
            />
            <path d="M102 17.5 A6.5 6.5 0 0 0 102 30.5 Z" fill="currentColor" />
            <circle
              cx="130"
              cy="24"
              r="10.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
              opacity="0.55"
            />
            <circle cx="130" cy="24" r="7.5" fill="currentColor" />
            <circle
              cx="158"
              cy="24"
              r="6.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.25"
              opacity="0.7"
            />
            <path d="M158 17.5 A6.5 6.5 0 0 1 158 30.5 Z" fill="currentColor" />
          </>
        )}
      </svg>
    </div>
  );
}

/**
 * Hand-engraved 12-ray double-ring star-sun / four-point crescent toggle (`DayNightToggle.tsx` parity).
 */
export function DayNightToggle({
  isDark,
  onToggle,
  className = "",
}: Readonly<{
  isDark: boolean;
  onToggle: () => void;
  className?: string;
}>) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={isDark ? "切换为日间浅色" : "切换为夜间深色"}
      title={isDark ? "切换为日间浅色" : "切换为夜间深色"}
      className={`inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer ${className}`.trim()}
    >
      {isDark ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeLinecap="square"
          strokeLinejoin="miter"
          className="h-[20px] w-[20px]"
        >
          <path d="M14.8 4.3A8.2 8.2 0 1 0 19.4 15.5A6.6 6.6 0 1 1 14.8 4.3Z" strokeWidth="1.35" />
          <path d="M17.2 5V8.6M15.4 6.8H19" strokeWidth="1.15" />
        </svg>
      ) : (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeLinecap="square"
          strokeLinejoin="miter"
          className="h-[20px] w-[20px]"
        >
          <circle cx="12" cy="12" r="5.3" strokeWidth="1.25" />
          <circle cx="12" cy="12" r="2.6" strokeWidth="1.2" />
          <path d="M12 4.7V1.3M12 19.3V22.7M4.7 12H1.3M19.3 12H22.7" strokeWidth="1.35" />
          <path
            d="M18.5 8.25L20.49 7.1M15.75 5.5L16.9 3.51M8.25 5.5L7.1 3.51M5.5 8.25L3.51 7.1M5.5 15.75L3.51 16.9M8.25 18.5L7.1 20.49M15.75 18.5L16.9 20.49M18.5 15.75L20.49 16.9"
            strokeWidth="1.15"
          />
        </svg>
      )}
    </button>
  );
}

/**
 * Primary Ritual CTA (`ArictiaButton`, strictly <= 1 per viewport).
 */
export function ArictiaButton({
  tone = "zone",
  leadingGlyph,
  onClick,
  disabled = false,
  className = "",
  children,
}: Readonly<{
  tone?: "zone" | "ink";
  leadingGlyph?: string | undefined;
  onClick?: (() => void) | undefined;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}>) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      data-tone={tone === "zone" ? undefined : tone}
      className={`ps-arictia-btn ${className}`.trim()}
    >
      <span aria-hidden="true" className="ps-arictia-btn__h" />
      <span aria-hidden="true" className="ps-arictia-btn__v" />
      {leadingGlyph ? <span aria-hidden="true">{leadingGlyph}</span> : null}
      <span>{children}</span>
    </button>
  );
}

/**
 * Right-angle Stamp micro-badge (`12px --font-ui 500`, solid ownership vs dashed status).
 */
export function Stamp({
  variant = "solid",
  tone = "ink",
  children,
}: Readonly<{
  variant?: "solid" | "dashed";
  tone?: "ink" | "vermilion" | "salon";
  children: ReactNode;
}>) {
  const borderColor =
    tone === "vermilion"
      ? "var(--accent-vermilion-ink)"
      : tone === "salon"
        ? "var(--zone-salon-ink)"
        : "var(--border-control)";
  const textColor =
    tone === "vermilion"
      ? "var(--accent-vermilion-ink)"
      : tone === "salon"
        ? "var(--zone-salon-ink)"
        : "var(--ink-secondary)";

  return (
    <span
      className="ps-ui-micro inline-flex items-center px-1.5 py-0.5 leading-none"
      style={{
        border: `1px ${variant} ${borderColor}`,
        color: textColor,
      }}
    >
      {children}
    </span>
  );
}

/**
 * Hairline dot-leader separator (`l3-dotted`, SVG 1 2).
 */
export function DotLeader({ className = "" }: Readonly<{ className?: string }>) {
  return (
    <svg
      aria-hidden="true"
      className={`h-[2px] flex-1 min-w-[16px] text-[var(--border-control)] ${className}`.trim()}
      preserveAspectRatio="none"
      viewBox="0 0 200 2"
    >
      <line
        x1="0"
        y1="1"
        x2="200"
        y2="1"
        stroke="currentColor"
        strokeWidth="1"
        strokeDasharray="1 3"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/**
 * Low-aggression mist TowerPlate strictly reserved for 404/403, takedown/revoked, and fatal error screens (`V-09`).
 */
export function MistTowerPlate({ className = "" }: Readonly<{ className?: string }>) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 120 180"
      fill="none"
      className={`h-[132px] w-[88px] text-[var(--ink-muted)] opacity-45 select-none ${className}`.trim()}
    >
      <path
        d="M60 8 L60 36 M60 36 L44 128 L24 172 M60 36 L76 128 L96 172 M46 116 L74 116 M38 144 L82 144 M50 74 L70 74 M48 92 L72 92 M44 128 L76 144 M76 128 L44 144 M51 74 L69 92 M69 74 L51 92 M34 156 Q60 142 86 156"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <rect x="47" y="70" width="26" height="8" stroke="currentColor" strokeWidth="1.2" />
      <rect x="41" y="114" width="38" height="10" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}
