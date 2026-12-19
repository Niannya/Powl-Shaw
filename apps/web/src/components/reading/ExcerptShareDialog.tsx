"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ArictiaButton,
  Icon,
  PaperButton,
  PaperDialog,
  StatusNotice,
} from "@/components/primitives";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import {
  clampExcerptText,
  exportExcerptCardPngBlob,
  renderExcerptCardCanvas,
  type ExcerptCardStyle,
} from "@/lib/ui/excerpt-card-export";
import { isCapacitorNative, shareOrSaveImageBlob } from "@/lib/ui/native-bridge";

const emptySubscribe = () => () => {};
const getIsNativeClient = () => isCapacitorNative();
const getIsNativeServer = () => false;

export interface ExcerptShareSeed {
  readonly quoteText: string;
  readonly noteText?: string | null;
  readonly noteAuthor?: string | null;
  readonly sourceTitle: string;
  readonly sourceAuthor: string;
  readonly chapterTitle?: string | null;
  readonly sourceKind: "reading_book" | "work";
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
 * - Renders live 2× DPR Canvas 2D preview with PowlShaw editorial styles (incl. vertical CJK).
 * - Supports one-click PNG download & Clipboard API image copy with external `role="status"` live region.
 */
export function ExcerptShareDialog({ seed, onClose }: Readonly<ExcerptShareDialogProps>) {
  const p5 = useExtraCopy("p5").reading;
  const mobileAppCopy = useExtraCopy("mobileApp");
  const isNative = useSyncExternalStore(emptySubscribe, getIsNativeClient, getIsNativeServer);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [style, setStyle] = useState<ExcerptCardStyle>("washi");
  const [includeNote, setIncludeNote] = useState<boolean>(true);
  const [includeChapter, setIncludeChapter] = useState<boolean>(true);
  const [includeMeta, setIncludeMeta] = useState<boolean>(true);
  const [includePublicUrl, setIncludePublicUrl] = useState<boolean>(true);
  const [exporting, setExporting] = useState<boolean>(false);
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

  useEffect(() => {
    if (!seed || !canvasRef.current) return;
    let cancelled = false;
    void renderExcerptCardCanvas(canvasRef.current, {
      quoteText: seed.quoteText,
      noteText: hasNote ? (seed.noteText ?? null) : null,
      noteAuthor: seed.noteAuthor ?? null,
      sourceTitle: seed.sourceTitle,
      sourceAuthor: seed.sourceAuthor,
      chapterTitle: seed.chapterTitle ?? null,
      sourceKind: seed.sourceKind,
      publicUrlLabel: seed.publicUrlLabel ?? null,
      dateLabel: seed.dateLabel ?? null,
      style,
      includeNote: hasNote && includeNote && style !== "vertical",
      includeChapter: hasChapter && includeChapter,
      includeMeta,
      includePublicUrl: hasPublicUrl && includePublicUrl && style !== "vertical",
    }).catch(() => {
      if (!cancelled) {
        setStatusMessage({ variant: "error", text: p5.shareCardCopyFallbackNotice });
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
      publicUrlLabel: seed.publicUrlLabel ?? null,
      dateLabel: seed.dateLabel ?? null,
      style,
      includeNote: hasNote && includeNote && style !== "vertical",
      includeChapter: hasChapter && includeChapter,
      includeMeta,
      includePublicUrl: hasPublicUrl && includePublicUrl && style !== "vertical",
    };
  };

  const handleDownload = async () => {
    const payload = buildInput();
    if (!payload || exporting) return;
    setExporting(true);
    setStatusMessage(null);
    try {
      const { blob } = await exportExcerptCardPngBlob(payload);
      const safeTitle =
        payload.sourceTitle.replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 28) || "excerpt";
      const filename = `powlshaw-${safeTitle}-${payload.style}.png`;

      const shareOutcome = await shareOrSaveImageBlob(blob, filename, payload.sourceTitle);
      if (shareOutcome === "shared") {
        setStatusMessage({
          variant: "success",
          text: mobileAppCopy.shareCardNativeSharedNotice,
        });
        return;
      }
      if (shareOutcome === "cancelled") {
        setStatusMessage({
          variant: "info",
          text: mobileAppCopy.shareCardNativeCancelledNotice,
        });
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
      setStatusMessage({ variant: "success", text: p5.shareCardDownloadedNotice });
    } catch {
      setStatusMessage({ variant: "error", text: p5.shareCardCopyFallbackNotice });
    } finally {
      setExporting(false);
    }
  };

  const handleCopyImage = () => {
    const payload = buildInput();
    if (!payload || exporting) return;
    setExporting(true);
    setStatusMessage(null);
    if (
      typeof navigator === "undefined" ||
      !navigator.clipboard?.write ||
      typeof ClipboardItem === "undefined"
    ) {
      setStatusMessage({ variant: "info", text: p5.shareCardCopyFallbackNotice });
      setExporting(false);
      return;
    }
    try {
      // Pass a Promise synchronously into ClipboardItem so iOS Safari/WKWebView keeps user gesture activation.
      const item = new ClipboardItem({
        "image/png": exportExcerptCardPngBlob(payload).then((r) => r.blob),
      });
      void navigator.clipboard
        .write([item])
        .then(() => {
          setStatusMessage({ variant: "success", text: p5.shareCardCopiedNotice });
        })
        .catch(() => {
          setStatusMessage({ variant: "info", text: p5.shareCardCopyFallbackNotice });
        })
        .finally(() => {
          setExporting(false);
        });
    } catch {
      setStatusMessage({ variant: "info", text: p5.shareCardCopyFallbackNotice });
      setExporting(false);
    }
  };

  return (
    <PaperDialog
      open={seed !== null}
      onClose={() => {
        setStatusMessage(null);
        onClose();
      }}
      title={p5.shareCardDialogTitle}
      {...(seed ? { eyebrow: `《${seed.sourceTitle}》` } : {})}
      closedBy="any"
      maxWidthClass="max-w-[760px]"
    >
      {seed ? (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-[minmax(0,1fr)_220px]">
          <div className="flex flex-col items-center justify-center border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3">
            <canvas
              ref={canvasRef}
              aria-label={`${p5.shareCardDialogTitle}：${seed.sourceTitle}`}
              className="max-h-[40dvh] w-auto max-w-full border border-[var(--border-hair)] sm:max-h-[58vh]"
            />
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

            {clamped?.truncated && seed.sourceKind === "reading_book" ? (
              <p className="m-0 border-l-2 border-[var(--border-control)] pl-2 text-[12px] leading-[1.6] text-[var(--ink-muted)]">
                {p5.shareCardTruncatedHint}
              </p>
            ) : null}

            <div className="mt-auto flex flex-col gap-2.5 border-t border-[var(--border-hair)] pt-3">
              <ArictiaButton
                type="button"
                tone="zone"
                disabled={exporting}
                onClick={() => void handleDownload()}
              >
                <Icon name={isNative ? "share-2" : "download"} size={14} />
                <span>
                  {isNative ? mobileAppCopy.shareCardNativeAction : p5.shareCardDownloadAction}
                </span>
              </ArictiaButton>
              <PaperButton
                type="button"
                variant="secondary"
                disabled={exporting}
                onClick={handleCopyImage}
              >
                <Icon name="copy" size={13} />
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
