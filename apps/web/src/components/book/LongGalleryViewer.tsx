"use client";

import { ProseFigure } from "@/components/primitives";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

export interface LongGalleryViewerProps {
  workSlug: string;
  images: readonly {
    readonly fileName: string;
    readonly mimeType: string;
  }[];
}

/**
 * `long_gallery` Multimodal Sequential Art Viewer (`04 §4 R1`):
 * Renders images through `<ProseFigure />` so V6 smart dark-mode softening applies automatically.
 */
export function LongGalleryViewer({ workSlug, images }: Readonly<LongGalleryViewerProps>) {
  const p2Work = useExtraCopy("p2").work;
  if (images.length === 0) {
    return (
      <p className="my-6 border border-dashed border-[var(--border-control)] p-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)]">
        {p2Work.galleryEmptyNotice}
      </p>
    );
  }

  return (
    <div className="ps-long-gallery-flow my-6">
      {images.map((img, idx) => (
        <ProseFigure
          key={img.fileName}
          src={`/api/media/works/${encodeURIComponent(workSlug)}/${encodeURIComponent(img.fileName)}`}
          alt={`图 ${idx + 1} · ${img.fileName}`}
          width={960}
          height={640}
          caption={`图 ${String(idx + 1).padStart(2, "0")}`}
        />
      ))}
    </div>
  );
}
