import { ReviewIcon } from "./ReviewIcons";
import "@/styles/reviews.css";

export function WindIllustration() {
  return (
    <svg
      width="320"
      height="180"
      viewBox="0 0 320 180"
      fill="none"
      aria-hidden="true"
      className="h-auto max-w-full"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="square"
      strokeLinejoin="miter"
    >
      <g className="ps-wind-current" stroke="var(--silk-thread-idle)" strokeDasharray="80 11 2 7">
        <path d="M6 96C85 93 106 28 206 32S281 20 321 16" />
        <path d="M-3 125C102 96 75 61 196 56S276 29 329 28" />
        <path d="M23 134C100 132 141 69 215 77S283 44 322 47" />
      </g>
      <path stroke="var(--border-control)" d="M13 161 Q53 150 109 157T183 157" />
      <g transform="translate(39 126)" color="var(--accent-indigo)">
        <ReviewIcon name="judge-spool" size={32} />
      </g>
      <g className="ps-wind-string">
        <path stroke="var(--silk-thread-selected)" d="M55 141C95 78 171 149 242 59" />
        <g transform="translate(234 13)" color="var(--accent-vermilion)">
          <g className="ps-wind-tip">
            <ReviewIcon name="work-feather" size={54} />
          </g>
        </g>
      </g>
    </svg>
  );
}
