import {
  normalizeFleuronStyle,
  type ActiveFleuronStyle,
  type FleuronStyleCompatInput,
} from "@powlshaw/contracts";

export const FLEURON_VARIANTS = [
  "cjk-rings",
  "feather",
  "twig",
  "eclipse-phases",
  "arch-portal",
] as const;

export type FleuronVariant = (typeof FLEURON_VARIANTS)[number];
export type LegacyFleuronVariant = "floral" | "asterism" | "ivy" | "triple_zero";

export interface FleuronProps {
  variant?: FleuronStyleCompatInput | undefined;
  className?: string | undefined;
}

export const FLEURON_VARIANT_LABELS: Record<FleuronVariant, string> = {
  "cjk-rings": "三连零分隔符",
  feather: "羽毛分隔符",
  twig: "折枝分隔符",
  "eclipse-phases": "日蚀分隔符",
  "arch-portal": "拱门分隔符",
};

const ACTIVE_TO_VARIANT: Readonly<Record<ActiveFleuronStyle, FleuronVariant>> = {
  cjk_rings: "cjk-rings",
  feather: "feather",
  twig: "twig",
  eclipse_phases: "eclipse-phases",
  arch_portal: "arch-portal",
};

function resolveFleuronVariant(variant: FleuronStyleCompatInput = "cjk_rings"): FleuronVariant {
  return ACTIVE_TO_VARIANT[normalizeFleuronStyle(variant)];
}

function FleuronHairlines({
  leftEnd,
  rightStart,
}: Readonly<{ leftEnd: number; rightStart: number }>) {
  return (
    <>
      <line
        x1="16"
        y1="24"
        x2={leftEnd}
        y2="24"
        stroke="currentColor"
        strokeWidth="1"
        opacity="0.45"
      />
      <line
        x1={rightStart}
        y1="24"
        x2="244"
        y2="24"
        stroke="currentColor"
        strokeWidth="1"
        opacity="0.45"
      />
    </>
  );
}

function renderFleuronArtwork(variant: FleuronVariant) {
  switch (variant) {
    case "cjk-rings":
      return (
        <>
          <FleuronHairlines leftEnd={76} rightStart={184} />
          <circle cx="102" cy="24" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="130" cy="24" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="158" cy="24" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </>
      );
    case "feather":
      return (
        <>
          <FleuronHairlines leftEnd={88} rightStart={172} />
          <path d="M104 30 C118 24 136 16 156 14 C146 24 132 30 116 30 Z" fill="currentColor" />
          <path
            d="M100 32 L156 14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </>
      );
    case "twig":
      return (
        <>
          <FleuronHairlines leftEnd={86} rightStart={174} />
          <path
            d="M104 28 C120 26 138 22 156 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path d="M124 24 C122 14 130 10 138 14 C134 20 128 24 124 24 Z" fill="currentColor" />
          <path d="M138 22 C142 30 150 32 156 28 C150 24 144 22 138 22 Z" fill="currentColor" />
        </>
      );
    case "eclipse-phases":
      return (
        <>
          <FleuronHairlines leftEnd={80} rightStart={180} />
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
      );
    case "arch-portal":
      return (
        <>
          <FleuronHairlines leftEnd={96} rightStart={164} />
          <path
            d="M116 36 V20 A14 14 0 0 1 144 20 V36 H138 V21 A8 8 0 0 0 122 21 V36 Z"
            fill="currentColor"
          />
          <circle cx="130" cy="24" r="2.2" fill="currentColor" />
        </>
      );
  }
}

/**
 * V6 Phase B chapter & section divider ornaments (`02 §R4, §R5`, `AST-22`, Round 2 locked set).
 * Renders the 5 selected horizontal-hairline SVG emblems (`160–220px` responsive measure) in `--ink-muted`,
 * while safely mapping legacy `@powlshaw/contracts` `FLEURON_STYLES` values (`ivy`, `asterism`, `triple_zero`).
 */
export function Fleuron({ variant = "cjk-rings", className = "" }: Readonly<FleuronProps>) {
  const resolved = resolveFleuronVariant(variant);

  return (
    <div
      role="separator"
      className={`my-[var(--spacing-1)] flex items-center justify-center text-[var(--ink-muted)] select-none ${className}`.trim()}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={260}
        height={48}
        viewBox="0 0 260 48"
        aria-hidden="true"
        focusable="false"
        className="h-auto w-[11.25rem] max-w-full shrink-0 sm:w-[13.75rem]"
      >
        {renderFleuronArtwork(resolved)}
      </svg>
    </div>
  );
}
