"use client";

import { useRef, useState } from "react";
import { ExcerptShareDialog, type ExcerptShareSeed } from "@/components/reading/ExcerptShareDialog";
import { SelectionFloatBar } from "@/components/reading/SelectionFloatBar";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

export type ExcerptBrandBadgeKey =
  "shareCardSourceEssayBadge" | "shareCardSourceSalonBadge" | "shareCardSourcePastBadge";

export interface ProseExcerptShareWrapperProps {
  readonly html: string;
  readonly className?: string;
  readonly dataParagraphMode?: string;
  readonly readingProse?: boolean;
  readonly sourceTitle: string;
  readonly sourceAuthor: string;
  readonly chapterTitle?: string | null;
  readonly sourceKind?: "reading_book" | "work";
  readonly brandBadgeKey?: ExcerptBrandBadgeKey;
  /** Safe same-origin path (e.g. `/past/post/foo`) ONLY for publicly shareable, non-blind content. */
  readonly publicUrlPath?: string | null;
  readonly dateLabel?: string | null;
}

/**
 * Reusable client prose wrapper enabling multi-paragraph selection & excerpt card sharing
 * on server-rendered reading pages (reading essays, time-machine posts, etc.).
 */
export function ProseExcerptShareWrapper({
  html,
  className = "",
  dataParagraphMode,
  readingProse = true,
  sourceTitle,
  sourceAuthor,
  chapterTitle = null,
  sourceKind = "work",
  brandBadgeKey,
  publicUrlPath = null,
  dateLabel = null,
}: Readonly<ProseExcerptShareWrapperProps>) {
  const p5 = useExtraCopy("p5").reading;
  const proseRef = useRef<HTMLDivElement | null>(null);
  const [shareSeed, setShareSeed] = useState<ExcerptShareSeed | null>(null);

  const hasContent = html.trim().length > 0;
  const brandLabel = brandBadgeKey ? p5[brandBadgeKey] : null;

  return (
    <>
      <div
        ref={proseRef}
        data-reading-prose={readingProse ? "true" : undefined}
        data-paragraph-mode={dataParagraphMode}
        className={className}
        dangerouslySetInnerHTML={{ __html: html }}
      />

      {hasContent ? (
        <SelectionFloatBar
          proseRef={proseRef}
          enabled={true}
          suppressed={shareSeed !== null}
          showBubbleActions={false}
          onShareExcerpt={(selection) => {
            const origin = typeof window !== "undefined" ? window.location.origin : "";
            const publicUrl =
              publicUrlPath && publicUrlPath.startsWith("/") && !publicUrlPath.startsWith("//")
                ? `${origin}${publicUrlPath}`
                : null;
            setShareSeed({
              quoteText: selection.quoteText,
              sourceTitle,
              sourceAuthor,
              chapterTitle,
              sourceKind,
              brandLabel,
              publicUrlLabel: publicUrl,
              dateLabel: dateLabel ?? new Date().toISOString().slice(0, 10),
            });
          }}
        />
      ) : null}

      <ExcerptShareDialog seed={shareSeed} onClose={() => setShareSeed(null)} />
    </>
  );
}
