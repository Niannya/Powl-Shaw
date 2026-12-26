/*
 * Refactoring UI Step 1-3 Constraint Brief (ImageLightbox):
 * - Content Ranking: Primary = Full-bleed crisp illustration | Secondary = One-tap `原图亮度` toggle & close button (>=44x44px)
 * - Extra-Dim Brightness (`V-11 / §2.2`): Single direct multiplier `0.88 / 0.84 / 0.78 / 0.72` for line art under dark/extra-dim; color plates stay 1.0
 * - Modern Web Guidance: Native modal `<dialog>` with `showModal()` & `overscroll-behavior: contain`
 */
import { useEffect, useRef, useState } from "react";
import { MOBILE_COPY } from "@powlshaw/contracts";
import { Icon } from "@/components/primitives";
import type { ExtraDimLevel } from "@/lib/mobile-tokens";

export function lineArtBrightness(isDark: boolean, extraDim: ExtraDimLevel): number {
  if (!isDark) return 1;
  if (extraDim === 45) return 0.72;
  if (extraDim === 30) return 0.78;
  if (extraDim === 15) return 0.84;
  return 0.88;
}

export function ImageLightbox({
  src,
  alt,
  isDark,
  extraDim,
  isLineArt = false,
  onClose,
}: Readonly<{
  src: string;
  alt: string;
  isDark: boolean;
  extraDim: ExtraDimLevel;
  isLineArt?: boolean;
  onClose: () => void;
}>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [originalBrightness, setOriginalBrightness] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const handleCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    dialog.addEventListener("cancel", handleCancel);
    return () => {
      dialog.removeEventListener("cancel", handleCancel);
      if (dialog.open) dialog.close();
    };
  }, [onClose]);

  const brightness = originalBrightness || !isLineArt ? 1 : lineArtBrightness(isDark, extraDim);

  return (
    <dialog
      ref={dialogRef}
      aria-label={alt || "插图预览"}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="fixed inset-0 h-dvh w-screen bg-transparent p-0"
    >
      <div className="flex h-full w-full flex-col bg-[#0B0B0C] text-[#EBE6DE]">
        <header
          className="flex items-center justify-between px-3"
          style={{
            paddingTop: "var(--safe-area-top)",
            minHeight: "calc(48px + var(--safe-area-top))",
          }}
        >
          <span className="truncate ps-ui-micro text-[#EBE6DE]">{alt || "插图"}</span>
          <div className="flex items-center gap-1">
            {isDark && isLineArt ? (
              <button
                type="button"
                aria-pressed={originalBrightness}
                onClick={() => setOriginalBrightness((v) => !v)}
                className="min-h-[44px] border border-[#585859] bg-transparent px-3 ps-ui-micro text-[#EBE6DE] cursor-pointer"
              >
                {MOBILE_COPY.layout.brightness}
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭插图预览"
              className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[#EBE6DE] cursor-pointer"
            >
              <Icon name="x" size={18} />
            </button>
          </div>
        </header>
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <img
            src={src}
            alt={alt}
            className="max-h-full max-w-full object-contain"
            style={brightness < 1 ? { filter: `brightness(${brightness})` } : undefined}
          />
        </div>
      </div>
    </dialog>
  );
}
