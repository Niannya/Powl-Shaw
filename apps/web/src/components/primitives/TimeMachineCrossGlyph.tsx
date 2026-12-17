/**
 * Bespoke engraved astronomical chronometer cross (`1.35px square/miter`),
 * shared by the `/` prologue Time Machine trigger (spins counter-clockwise
 * toward the past) and the `/past` return anchor (spins clockwise toward the future).
 */
export function TimeMachineCrossGlyph({
  size = 18,
  className = "",
}: Readonly<{ size?: number; className?: string }>) {
  return (
    <svg
      aria-hidden="true"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className={`ps-tm-cross-svg shrink-0 ${className}`.trim()}
    >
      {/* Primary orthogonal cross arms */}
      <path d="M12 2.75V21.25M2.75 12H21.25" strokeWidth={1.35} />
      {/* Inner chronometer diamond reticle */}
      <path d="M12 8.75L15.25 12L12 15.25L8.75 12Z" strokeWidth={1.15} />
      {/* Subtle diagonal tick tips that catch motion during high-speed rotation */}
      <path
        d="M6.4 6.4L7.7 7.7M17.6 6.4L16.3 7.7M6.4 17.6L7.7 16.3M17.6 17.6L16.3 16.3"
        strokeWidth={1.1}
      />
    </svg>
  );
}
