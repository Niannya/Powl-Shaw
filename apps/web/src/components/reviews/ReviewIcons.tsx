import type { CSSProperties, ReactNode } from "react";

/**
 * PowlShaw V6 评议脊柱图标（Engraved 1.35px square/miter）。
 * 原样移自 `D:/Downloads/powlshaw_reviews_icons_v2 (1).svg` 的 17 枚 symbol：
 * viewBox、path、stroke-width、fill-opacity 与线帽均保持源稿，不做二次绘制。
 * 颜色一律 `currentColor`（spool 的纸底用 `--bg-sheet`），由调用处按四态令牌着色。
 */
export type ReviewIconName =
  | "work-feather"
  | "judge-spool"
  | "reviewed"
  | "unreviewed"
  | "pass"
  | "fail"
  | "mode-silk"
  | "mode-reader"
  | "compose"
  | "matrix"
  | "parallel"
  | "export-xlsx"
  | "wind-reset"
  | "isolate-silk"
  | "second"
  | "postscript"
  | "cite";

type Sprite = { readonly width: number; readonly height: number; readonly body: ReactNode };

const SPRITES: Record<ReviewIconName, Sprite> = {
  "work-feather": {
    width: 28,
    height: 28,
    body: (
      <>
        <path
          d="M22.8 5.2C18.2 5.4 13.4 7.7 9.8 11.7c-1.8 2-3.1 4.2-3.9 6.5l1.8-.3c2.4-.5 4.9-1.7 7-3.6l-1.5-.6 2.5-.5c2.2-1.8 4.4-4.5 7.1-8Z"
          fill="currentColor"
          fillOpacity="0.09"
        />
        <path d="M22.8 5.2C18.2 5.4 13.4 7.7 9.8 11.7c-1.7 1.9-3 4.1-3.8 6.4" strokeWidth="1.25" />
        <path
          d="M22.8 5.2c-.8 3.6-2.9 6.9-5.8 9.2l-2.3.5 1.4.6c-2.2 1.7-4.8 2.8-7.6 3.2"
          strokeWidth="1.25"
        />
        <path d="M4.2 21.8C8.6 17.2 14.5 11.8 21.6 6.2" strokeWidth="1.35" />
        <path
          d="M11.6 14.2l-1.4-2.1M14.8 11.4l-1.3-2M17.8 8.8l-1-1.6"
          strokeWidth="0.9"
          strokeOpacity="0.55"
        />
      </>
    ),
  },
  "judge-spool": {
    width: 28,
    height: 28,
    body: (
      <>
        <path
          d="M7.5 6.5h13l-2.2 3.2v8.6l2.2 3.2h-13l2.2-3.2V9.7L7.5 6.5Z"
          fill="var(--bg-sheet)"
          strokeWidth="1.35"
        />
        <path d="M9.7 11.6h8.6M9.7 14h8.6M9.7 16.4h8.6" strokeWidth="1.05" strokeOpacity="0.55" />
        <circle cx="14" cy="14" r="1.7" fill="currentColor" stroke="none" />
      </>
    ),
  },
  reviewed: {
    width: 16,
    height: 16,
    body: (
      <>
        <path
          d="M13 3C9.8 3.2 6.8 5.2 5 8.5L3.4 12.6l4.1-1.6C10.8 9.2 12.8 6.2 13 3Z"
          fill="currentColor"
          fillOpacity="0.1"
        />
        <path d="M3.4 12.6L9.8 6.2" />
      </>
    ),
  },
  unreviewed: {
    width: 16,
    height: 16,
    body: <circle cx="8" cy="8" r="2.1" strokeWidth="1.2" />,
  },
  pass: {
    width: 24,
    height: 16,
    body: (
      <>
        <path
          d="M11.6 3.2C8.8 3.4 6.1 5.2 4.5 8.2L3.1 12l3.7-1.4c3-1.6 4.7-4.4 4.8-7.4Z"
          fill="currentColor"
          fillOpacity="0.14"
        />
        <path d="M3.1 12l5.6-5.6" />
        <path d="M14.2 8.4l2.4 2.5 4.4-5.2" strokeWidth="1.5" />
      </>
    ),
  },
  fail: {
    width: 24,
    height: 16,
    body: (
      <>
        <path
          d="M11.6 3.2C8.8 3.4 6.1 5.2 4.5 8.2L3.1 12l3.7-1.4c3-1.6 4.7-4.4 4.8-7.4Z"
          fill="currentColor"
          fillOpacity="0.14"
        />
        <path d="M3.1 12l5.6-5.6" />
        <path d="M15 5.6l5.2 5.2M20.2 5.6L15 10.8" strokeWidth="1.5" />
      </>
    ),
  },
  "mode-silk": {
    width: 24,
    height: 24,
    body: (
      <>
        <path d="M19.5 5.5c-3 .2-5.7 2-7.3 4.8l-1.2 3 3-1.2c2.8-1.6 4.6-4.3 5.5-6.6Z" />
        <circle cx="6" cy="18" r="2.1" />
        <path d="M7.6 16.5C10.5 15.5 11.5 13 13 11.5" strokeDasharray="2 2" />
      </>
    ),
  },
  "mode-reader": {
    width: 24,
    height: 24,
    body: (
      <>
        <path d="M4 5.5h7.2c1.2 0 1.8.6 1.8 1.8V19c-.6-.7-1.4-1-2.5-1H4V5.5Z" />
        <path d="M20 5.5h-5.2c-1.2 0-1.8.6-1.8 1.8V19c.6-.7 1.4-1 2.5-1H20V5.5Z" />
        <path d="M6.8 9.5h3.2M6.8 12.8h2.6M15.8 9.5h1.6" />
      </>
    ),
  },
  compose: {
    width: 24,
    height: 24,
    body: (
      <>
        <path d="M18.8 4.2C14.8 4.5 11 7.2 8.7 11.7L6.5 17.5l5.8-2.2c4.5-2.3 7.2-6.1 6.5-11.1Z" />
        <path d="M6.5 17.5L15 9" />
        <path d="M4.5 20h15" />
      </>
    ),
  },
  matrix: {
    width: 24,
    height: 24,
    body: (
      <>
        <rect x="4" y="4" width="16" height="16" />
        <path d="M4 9.5h16M9.5 4v16" />
        <path d="M12.2 13.6l1.3 1.3 2.5-2.7" strokeWidth="1.3" />
        <circle cx="13.5" cy="17.2" r="0.9" fill="currentColor" stroke="none" />
      </>
    ),
  },
  parallel: {
    width: 24,
    height: 24,
    body: (
      <>
        <rect x="3.5" y="4.5" width="17" height="15" />
        <path d="M12 4.5v15" />
        <path d="M6.5 8.5h2.5M6.5 11.8h2.5M6.5 15h2M15 8.5h2.5M15 11.8h2.5" />
      </>
    ),
  },
  "export-xlsx": {
    width: 24,
    height: 24,
    body: (
      <>
        <path d="M5 4h9.5L19 8.5V20H5V4Z" />
        <path d="M14.5 4v4.5H19" />
        <path d="M8.5 12h7M8.5 15.5h7M12 12v5.5" />
      </>
    ),
  },
  "wind-reset": {
    width: 24,
    height: 24,
    body: (
      <>
        <path d="M4.5 9.5h11a2.5 2.5 0 1 0-2.5-2.5" />
        <path d="M4.5 14h14a2.2 2.2 0 1 1-2.2 2.2" />
        <path d="M4.5 18h7" />
      </>
    ),
  },
  "isolate-silk": {
    width: 24,
    height: 24,
    body: (
      <>
        <circle cx="5" cy="14" r="2" />
        <circle cx="19" cy="10" r="2" />
        <path d="M7 13.5C11 13.5 13 9.5 17 10" />
        <path d="M7.5 15.5C11.5 17 14 14.5 17 12" strokeDasharray="1.8 2.4" opacity="0.4" />
      </>
    ),
  },
  second: {
    width: 24,
    height: 24,
    body: (
      <path d="M12 18.8L5.2 12.2A4.4 4.4 0 0 1 11.4 6l.6.6.6-.6a4.4 4.4 0 0 1 6.2 6.2L12 18.8Z" />
    ),
  },
  postscript: {
    width: 24,
    height: 24,
    body: (
      <>
        <path d="M4.5 5h15v11.5h-8l-3.5 3v-3H4.5V5Z" />
        <path d="M8 9.2h8M8 12.5h5" />
      </>
    ),
  },
  cite: {
    width: 24,
    height: 24,
    body: (
      <>
        <path d="M10.5 6H5.5v5.5M13.5 18h5v-5.5M9.5 12h5" strokeWidth="1.5" />
      </>
    ),
  },
};

export function ReviewIcon({
  name,
  size,
  className,
  style,
}: {
  readonly name: ReviewIconName;
  readonly size?: number;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  const sprite = SPRITES[name];
  const height = size ?? sprite.height;
  const width = size ?? sprite.width;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox={`0 0 ${sprite.width} ${sprite.height}`}
      width={width}
      height={height}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className={className}
      style={style}
    >
      {sprite.body}
    </svg>
  );
}
