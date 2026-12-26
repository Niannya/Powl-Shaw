import type { ReactNode } from "react";

export interface ProseFigureProps {
  src: string;
  alt: string;
  width: number;
  height: number;
  caption?: ReactNode;
  /**
   * Set when `media_assets.is_bright = 1` (`02 §R4`, `D61`): softened in dark mode via `brightness(0.88) contrast(0.95)`.
   */
  isBright?: boolean;
  /**
   * Author manual override: `"dim"` forces dark-mode softening; `"exempt"` preserves exact brightness (`data-no-dim`).
   */
  dimPolicy?: "auto" | "dim" | "exempt";
  /**
   * Pure black-and-white line art / map paperization (`data-paperize`, `02 §R4`):
   * blends white backdrop into warm Day/Night paper via `multiply` / `invert + screen`.
   */
  paperize?: boolean;
  bordered?: boolean;
  className?: string;
}

/**
 * Controlled in-prose figure (`02 §R4`, `D61`).
 * `0px` right-angle, aligned to `40em` prose measure, `--font-marginalia` caption (`max(12.5px, 0.8em)`).
 */
export function ProseFigure({
  src,
  alt,
  width,
  height,
  caption,
  isBright = false,
  dimPolicy = "auto",
  paperize = false,
  bordered = true,
  className = "",
}: Readonly<ProseFigureProps>) {
  return (
    <figure className={`ps-prose-figure my-[var(--spacing-1)] mx-0 ${className}`.trim()}>
      {/* Controlled manuscript/specimen media requires raw <img> to honor R2 307 presigned URLs & CSS blend modes */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
        data-bright={isBright ? "" : undefined}
        data-dim={dimPolicy === "dim" ? "" : undefined}
        data-no-dim={dimPolicy === "exempt" ? "" : undefined}
        data-paperize={paperize ? "" : undefined}
        className={`block h-auto max-w-full ${bordered && !paperize ? "border border-[var(--border-hair)]" : ""}`.trim()}
      />
      {caption ? (
        <figcaption className="mt-[var(--spacing-h)] font-[family-name:var(--font-marginalia)] text-[length:var(--font-marginalia-size)] leading-[1.75] text-[var(--ink-muted)]">
          {caption}
        </figcaption>
      ) : null}
    </figure>
  );
}
