"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ArictiaButton,
  Icon,
  PaperButton,
  PaperDialog,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import {
  canvasToPngBlob,
  clampExcerptText,
  exportExcerptCardPngBlob,
  renderExcerptCardCanvas,
  type ExcerptCardStyle,
} from "@/lib/ui/excerpt-card-export";
import {
  copyImageBlobToClipboard,
  isCapacitorNative,
  shareOrSaveImageBlob,
} from "@/lib/ui/native-bridge";

const emptySubscribe = () => () => {};
const getIsNativeClient = () => isCapacitorNative();
const getIsNativeServer = () => false;
const getIsCoarseClient = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(pointer: coarse)").matches;
const getIsCoarseServer = () => false;

export interface ExcerptShareSeed {
  readonly quoteText: string;
  readonly noteText?: string | null;
  readonly noteAuthor?: string | null;
  readonly sourceTitle: string;
  readonly sourceAuthor: string;
  readonly chapterTitle?: string | null;
  readonly sourceKind: "reading_book" | "work";
  readonly brandLabel?: string | null;
  readonly publicUrlLabel?: string | null;
  readonly dateLabel?: string | null;
}

export interface ExcerptShareDialogProps {
  readonly seed: ExcerptShareSeed | null;
  readonly onClose: () => void;
}

const STYLE_OPTIONS: ReadonlyArray<{
  readonly id: ExcerptCardStyle;
  readonly labelKey:
    | "shareCardStyleWashi"
    | "shareCardStyleVermilion"
    | "shareCardStyleInkstone"
    | "shareCardStyleVertical";
}> = [
  { id: "washi", labelKey: "shareCardStyleWashi" },
  { id: "vermilion", labelKey: "shareCardStyleVermilion" },
  { id: "inkstone", labelKey: "shareCardStyleInkstone" },
  { id: "vertical", labelKey: "shareCardStyleVertical" },
];

/**
 * WeRead-style Excerpt Card Generator Dialog (`07`, `D68`, `modern-web-guidance` dialog & copy-button).
 * - Renders live 2× DPR Canvas 2D card and exposes a real `<img>` preview (enabling native mobile
 *   long-press copy/share) plus an in-memory PNG Blob for synchronous-gesture clipboard copy.
 * - Uses native Android `FileProvider` `ClipData` / iOS `UIPasteboard` inside Capacitor APP so
 *   pasting directly into mobile QQ / WeChat works reliably.
 */
export function ExcerptShareDialog({ seed, onClose }: Readonly<ExcerptShareDialogProps>) {
  const p5 = useExtraCopy("p5").reading;
  const mobileAppCopy = useExtraCopy("mobileApp");
  const isNative = useSyncExternalStore(emptySubscribe, getIsNativeClient, getIsNativeServer);
  const isCoarsePointer = useSyncExternalStore(
    emptySubscribe,
    getIsCoarseClient,
    getIsCoarseServer,
  );
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cachedBlobRef = useRef<Blob | null>(null);
  const lastStatusTextRef = useRef<string>("");
  const copyFeedbackTimerRef = useRef<number | null>(null);

  const [style, setStyle] = useState<ExcerptCardStyle>("washi");
  const [includeNote, setIncludeNote] = useState<boolean>(true);
  const [includeChapter, setIncludeChapter] = useState<boolean>(true);
  const [includeMeta, setIncludeMeta] = useState<boolean>(true);
  const [includePublicUrl, setIncludePublicUrl] = useState<boolean>(true);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);
  const [copiedTick, setCopiedTick] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{
    readonly variant: "success" | "info" | "error";
    readonly text: string;
  } | null>(null);

  const hasNote = Boolean(seed?.noteText && seed.noteText.trim().length > 0);
  const hasChapter = Boolean(seed?.chapterTitle && seed.chapterTitle.trim().length > 0);
  const hasPublicUrl = Boolean(
    seed?.sourceKind === "work" && seed.publicUrlLabel && seed.publicUrlLabel.trim().length > 0,
  );
  const clamped = seed ? clampExcerptText(seed.quoteText, seed.sourceKind) : null;

  const announceStatus = (variant: "success" | "info" | "error", rawText: string) => {
    // Append NBSP when repeating identical status text so VoiceOver re-announces (`modern-web-guidance`).
    const text = rawText === lastStatusTextRef.current ? `${rawText}\u00A0` : rawText;
    lastStatusTextRef.current = text;
    setStatusMessage({ variant, text });
  };

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    cachedBlobRef.current = null;
    if (!seed || !canvasRef.current) {
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }
    let cancelled = false;
    const canvas = canvasRef.current;
    void renderExcerptCardCanvas(canvas, {
      quoteText: seed.quoteText,
      noteText: hasNote ? (seed.noteText ?? null) : null,
      noteAuthor: seed.noteAuthor ?? null,
      sourceTitle: seed.sourceTitle,
      sourceAuthor: seed.sourceAuthor,
      chapterTitle: seed.chapterTitle ?? null,
      sourceKind: seed.sourceKind,
      brandLabel: seed.brandLabel ?? null,
      publicUrlLabel: seed.publicUrlLabel ?? null,
      dateLabel: seed.dateLabel ?? null,
      style,
      includeNote: hasNote && includeNote && style !== "vertical",
      includeChapter: hasChapter && includeChapter,
      includeMeta,
      includePublicUrl: hasPublicUrl && includePublicUrl && style !== "vertical",
    })
      .then(() => canvasToPngBlob(canvas))
      .then((blob) => {
        if (cancelled) return;
        cachedBlobRef.current = blob;
        const nextUrl = URL.createObjectURL(blob);
        setPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return nextUrl;
        });
      })
      .catch(() => {
        if (!cancelled) {
          announceStatus("error", p5.shareCardCopyFallbackNotice);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    hasChapter,
    hasNote,
    hasPublicUrl,
    includeChapter,
    includeMeta,
    includeNote,
    includePublicUrl,
    p5.shareCardCopyFallbackNotice,
    seed,
    style,
  ]);

  useEffect(() => {
    return () => {
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    };
  }, []);

  const buildInput = () => {
    if (!seed) return null;
    return {
      quoteText: seed.quoteText,
      noteText: hasNote ? (seed.noteText ?? null) : null,
      noteAuthor: seed.noteAuthor ?? null,
      sourceTitle: seed.sourceTitle,
      sourceAuthor: seed.sourceAuthor,
      chapterTitle: seed.chapterTitle ?? null,
      sourceKind: seed.sourceKind,
      brandLabel: seed.brandLabel ?? null,
      publicUrlLabel: seed.publicUrlLabel ?? null,
      dateLabel: seed.dateLabel ?? null,
      style,
      includeNote: hasNote && includeNote && style !== "vertical",
      includeChapter: hasChapter && includeChapter,
      includeMeta,
      includePublicUrl: hasPublicUrl && includePublicUrl && style !== "vertical",
    };
  };

  const buildFilename = (sourceTitle: string, activeStyle: ExcerptCardStyle) => {
    const safeTitle = sourceTitle.replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 28) || "excerpt";
    return `powlshaw-${safeTitle}-${activeStyle}.png`;
  };

  const resolveLatestBlob = async () => {
    if (cachedBlobRef.current) return cachedBlobRef.current;
    const payload = buildInput();
    if (!payload) return null;
    const { blob } = await exportExcerptCardPngBlob(payload);
    cachedBlobRef.current = blob;
    return blob;
  };

  const handleDownload = async () => {
    const payload = buildInput();
    if (!payload || exporting) return;
    setExporting(true);
    setStatusMessage(null);
    try {
      const blob = await resolveLatestBlob();
      if (!blob) return;
      const filename = buildFilename(payload.sourceTitle, payload.style);

      const shareOutcome = await shareOrSaveImageBlob(blob, filename, payload.sourceTitle);
      if (shareOutcome === "shared") {
        announceStatus("success", mobileAppCopy.shareCardNativeSharedNotice);
        return;
      }
      if (shareOutcome === "cancelled") {
        announceStatus("info", mobileAppCopy.shareCardNativeCancelledNotice);
        return;
      }

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      announceStatus("success", p5.shareCardDownloadedNotice);
    } catch {
      announceStatus("error", p5.shareCardCopyFallbackNotice);
    } finally {
      setExporting(false);
    }
  };

  const handleCopyImage = () => {
    const payload = buildInput();
    if (!payload) return;
    setStatusMessage(null);
    const filename = buildFilename(payload.sourceTitle, payload.style);
    const readyBlob = cachedBlobRef.current;

    const finishCopy = (outcome: "copied_native" | "copied_web" | "unsupported") => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
      if (outcome === "copied_native") {
        setCopiedTick(true);
        announceStatus("success", p5.shareCardCopiedNativeNotice);
        copyFeedbackTimerRef.current = window.setTimeout(() => setCopiedTick(false), 2200);
        return;
      }
      if (outcome === "copied_web") {
        setCopiedTick(true);
        announceStatus(
          "success",
          isCoarsePointer ? p5.shareCardCopiedMobileWebNotice : p5.shareCardCopiedNotice,
        );
        copyFeedbackTimerRef.current = window.setTimeout(() => setCopiedTick(false), 2200);
        return;
      }
      setCopiedTick(false);
      announceStatus(
        "info",
        isCoarsePointer || isNative
          ? p5.shareCardCopyMobileWebFallbackNotice
          : p5.shareCardCopyFallbackNotice,
      );
    };

    // Prefer already-encoded PNG Blob so `navigator.clipboard.write()` executes synchronously inside the click gesture.
    if (readyBlob) {
      void copyImageBlobToClipboard(readyBlob, filename).then(finishCopy);
      return;
    }

    // Fallback when user clicks before initial preview Blob finishes encoding.
    void resolveLatestBlob()
      .then((blob) => (blob ? copyImageBlobToClipboard(blob, filename) : ("unsupported" as const)))
      .then(finishCopy)
      .catch(() => finishCopy("unsupported"));
  };

  const showMobileLongPressHint = !isNative && isCoarsePointer && Boolean(previewUrl);

  return (
    <PaperDialog
      open={seed !== null}
      onClose={() => {
        setStatusMessage(null);
        setCopiedTick(false);
        onClose();
      }}
      title={p5.shareCardDialogTitle}
      {...(seed ? { eyebrow: `《${seed.sourceTitle}》` } : {})}
      closedBy="any"
      maxWidthClass="max-w-[760px]"
    >
      {seed ? (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-[minmax(0,1fr)_220px]">
          <div className="flex flex-col items-center justify-center gap-2 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3">
            <canvas
              ref={canvasRef}
              aria-hidden={previewUrl ? "true" : undefined}
              aria-label={
                previewUrl ? undefined : `${p5.shareCardDialogTitle}：${seed.sourceTitle}`
              }
              className={
                previewUrl
                  ? "sr-only"
                  : "max-h-[40dvh] w-auto max-w-full border border-[var(--border-hair)] sm:max-h-[58vh]"
              }
            />
            {previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt={`${p5.shareCardDialogTitle}：${seed.sourceTitle}`}
                className="max-h-[40dvh] w-auto max-w-full select-none border border-[var(--border-hair)] sm:max-h-[58vh]"
              />
            ) : null}
            {showMobileLongPressHint ? (
              <p className="m-0 text-center font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {p5.shareCardLongPressHint}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-4 font-[family-name:var(--font-ui)] text-[12px] font-medium">
            <div className="space-y-2">
              <p className="m-0 text-[var(--ink-muted)]">{p5.shareCardStyleLabel}</p>
              <div className="grid grid-cols-2 gap-2">
                {STYLE_OPTIONS.map((opt) => {
                  const active = style === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setStyle(opt.id)}
                      className={`min-h-[40px] cursor-pointer border px-2.5 text-center transition-colors duration-[120ms] [@media(pointer:coarse)]:min-h-[44px] ${
                        active
                          ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                          : "border-[var(--border-hair)] bg-[var(--bg-sheet)] text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {p5[opt.labelKey]}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5 border-t border-[var(--border-hair)] pt-3 text-[var(--ink-secondary)]">
              {hasNote && style !== "vertical" ? (
                <label className="flex min-h-[36px] cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-[44px]">
                  <input
                    type="checkbox"
                    checked={includeNote}
                    onChange={(e) => setIncludeNote(e.target.checked)}
                    className="size-4 accent-[var(--accent-vermilion)]"
                  />
                  <span>{p5.shareCardIncludeNoteLabel}</span>
                </label>
              ) : null}
              {hasChapter ? (
                <label className="flex min-h-[36px] cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-[44px]">
                  <input
                    type="checkbox"
                    checked={includeChapter}
                    onChange={(e) => setIncludeChapter(e.target.checked)}
                    className="size-4 accent-[var(--accent-vermilion)]"
                  />
                  <span>{p5.shareCardIncludeChapterLabel}</span>
                </label>
              ) : null}
              <label className="flex min-h-[36px] cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-[44px]">
                <input
                  type="checkbox"
                  checked={includeMeta}
                  onChange={(e) => setIncludeMeta(e.target.checked)}
                  className="size-4 accent-[var(--accent-vermilion)]"
                />
                <span>{p5.shareCardIncludeMetaLabel}</span>
              </label>
              {hasPublicUrl && style !== "vertical" ? (
                <label className="flex min-h-[36px] cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-[44px]">
                  <input
                    type="checkbox"
                    checked={includePublicUrl}
                    onChange={(e) => setIncludePublicUrl(e.target.checked)}
                    className="size-4 accent-[var(--accent-vermilion)]"
                  />
                  <span>{p5.shareCardIncludeLinkLabel}</span>
                </label>
              ) : null}
            </div>

            {clamped?.truncated ? (
              <p className="m-0 border-l-2 border-[var(--border-control)] pl-2 text-[12px] leading-[1.6] text-[var(--ink-muted)]">
                {formatSiteCopy(p5.shareCardTruncatedHint, { limit: clamped.limit })}
              </p>
            ) : null}

            <div className="mt-auto flex flex-col gap-2.5 border-t border-[var(--border-hair)] pt-3">
              <ArictiaButton
                type="button"
                tone="zone"
                disabled={exporting}
                onClick={() => void handleDownload()}
              >
                <Icon name={isNative || isCoarsePointer ? "share-2" : "download"} size={14} />
                <span>
                  {isNative || isCoarsePointer
                    ? mobileAppCopy.shareCardNativeAction
                    : p5.shareCardDownloadAction}
                </span>
              </ArictiaButton>
              <PaperButton type="button" variant="secondary" onClick={handleCopyImage}>
                <Icon name={copiedTick ? "check" : "copy"} size={13} />
                <span>{p5.shareCardCopyImageAction}</span>
              </PaperButton>
            </div>

            <div role="status" aria-live="polite" className="min-h-[1.5rem]">
              {statusMessage ? (
                <StatusNotice variant={statusMessage.variant}>{statusMessage.text}</StatusNotice>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </PaperDialog>
  );
}
