/**
 * Scheme B1 — Slender calligraphic 4-blade summer fan cross (`四叠半时光机` × PowlShaw).
 * Curved slender blades harmonize with `PrologueAudioFeather` on the opposite corner while
 * spinning counter-clockwise into the past and clockwise back to the future.
 */
export function TimeMachineCrossGlyph({
  size = 19,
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
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`ps-tm-cross-svg shrink-0 ${className}`.trim()}
    >
      <circle cx="12" cy="12" r="2.1" strokeWidth={1.3} />
      <circle cx="12" cy="12" r="0.65" fill="currentColor" stroke="none" />
      <path
        d="M11.6 9.9 C11.1 6.6 11.4 3.4 13.0 2.6 C14.6 3.5 14.4 6.9 13.0 10.1"
        strokeWidth={1.3}
      />
      <path
        d="M14.1 11.6 C17.4 11.1 20.6 11.4 21.4 13.0 C20.5 14.6 17.1 14.4 13.9 13.0"
        strokeWidth={1.3}
      />
      <path
        d="M12.4 14.1 C12.9 17.4 12.6 20.6 11.0 21.4 C9.4 20.5 9.6 17.1 11.0 13.9"
        strokeWidth={1.3}
      />
      <path
        d="M9.9 12.4 C6.6 12.9 3.4 12.6 2.6 11.0 C3.5 9.4 6.9 9.6 10.1 11.0"
        strokeWidth={1.3}
      />
    </svg>
  );
}
