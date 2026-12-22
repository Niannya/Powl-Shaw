"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ArictiaButton,
  Icon,
  PaperButton,
  PaperDialog,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { useAppearanceState } from "@/lib/ui/appearance";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import {
  canvasToPngBlob,
  clampExcerptText,
  drawExcerptCardSync,
  ensureExcerptFontsReady,
  exportExcerptCardPngBlob,
  type ExcerptCardInput,
  type ExcerptCardStyle,
} from "@/lib/ui/excerpt-card-export";
import {
  extractCustomFontId,
  isBuiltinReadingFont,
  listCustomReadingFonts,
} from "@/lib/ui/reading-fonts";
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
    | "shareCardStyleCeladon";
}> = [
  { id: "washi", labelKey: "shareCardStyleWashi" },
  { id: "vermilion", labelKey: "shareCardStyleVermilion" },
  { id: "inkstone", labelKey: "shareCardStyleInkstone" },
  { id: "celadon", labelKey: "shareCardStyleCeladon" },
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
  const readingPaperCopy = useExtraCopy("readingPaper");
  const { readingFont } = useAppearanceState();
  const isNative = useSyncExternalStore(emptySubscribe, getIsNativeClient, getIsNativeServer);
  const isCoarsePointer = useSyncExternalStore(
    emptySubscribe,
    getIsCoarseClient,
    getIsCoarseServer,
  );
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cachedBlobRef = useRef<{ readonly seq: number; readonly blob: Blob } | null>(null);
  const renderSeqRef = useRef<number>(0);
  const previewUrlRef = useRef<string | null>(null);
  const lastStatusTextRef = useRef<string>("");
  const copyFeedbackTimerRef = useRef<number | null>(null);

  const [style, setStyle] = useState<ExcerptCardStyle>("washi");
  const [followReadingFont, setFollowReadingFont] = useState<boolean>(false);
  const [firstLineIndent, setFirstLineIndent] = useState<boolean>(false);
  const [includeNote, setIncludeNote] = useState<boolean>(true);
  const [includeChapter, setIncludeChapter] = useState<boolean>(true);
  const [includeMeta, setIncludeMeta] = useState<boolean>(true);
  const [includePublicUrl, setIncludePublicUrl] = useState<boolean>(true);
  const [customFontMeta, setCustomFontMeta] = useState<{
    readonly id: string;
    readonly label: string;
  } | null>(null);
  const [previewState, setPreviewState] = useState<{
    readonly key: string;
    readonly url: string;
  } | null>(null);
  const [fontLoadingKey, setFontLoadingKey] = useState<string | null>(null);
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
  const customFontId = extractCustomFontId(readingFont);
  const renderKey = seed
    ? JSON.stringify([
        seed.quoteText,
        seed.noteText ?? "",
        seed.noteAuthor ?? "",
        seed.sourceTitle,
        seed.sourceAuthor,
        seed.chapterTitle ?? "",
        seed.sourceKind,
        seed.brandLabel ?? "",
        seed.publicUrlLabel ?? "",
        seed.dateLabel ?? "",
        style,
        hasNote && includeNote,
        hasChapter && includeChapter,
        includeMeta,
        hasPublicUrl && includePublicUrl,
        followReadingFont,
        readingFont,
        firstLineIndent,
      ])
    : "";
  const previewUrl = seed ? (previewState?.url ?? null) : null;
  const previewReady = Boolean(seed && previewState && previewState.key === renderKey);
  const fontLoading = Boolean(seed && fontLoadingKey === renderKey);

  useEffect(() => {
    if (!customFontId) return;
    let active = true;
    void listCustomReadingFonts(readingPaperCopy.readingFontCustomSectionTitle).then((list) => {
      if (!active) return;
      const found = list.find((item) => item.id === customFontId);
      setCustomFontMeta({
        id: customFontId,
        label: found?.label ?? readingPaperCopy.readingFontCustomSectionTitle,
      });
    });
    return () => {
      active = false;
    };
  }, [customFontId, readingPaperCopy.readingFontCustomSectionTitle]);

  const activeReadingFontLabel = customFontId
    ? customFontMeta?.id === customFontId
      ? customFontMeta.label
      : readingPaperCopy.readingFontCustomSectionTitle
    : isBuiltinReadingFont(readingFont)
      ? readingPaperCopy.readingFontLabels[readingFont]
      : readingPaperCopy.readingFontLabels.default;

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

  // Phase 1 (synchronous before paint): immediately repaint the visible `<canvas>` so every style
  // or checkbox change reflects on screen in `< 16ms` without waiting for webfonts or PNG encoding.
  // Phase 2 (background): load any cold font shards with a bounded timeout (repaint once if loaded),
  // then encode the latest PNG Blob for synchronous-gesture clipboard copy and mobile long-press `<img>`.
  useLayoutEffect(() => {
    const seq = ++renderSeqRef.current;
    cachedBlobRef.current = null;
    if (!seed || !canvasRef.current) {
      return;
    }

    const canvas = canvasRef.current;
    const activeKey = renderKey;
    const payload: ExcerptCardInput = {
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
      includeNote: hasNote && includeNote,
      includeChapter: hasChapter && includeChapter,
      includeMeta,
      includePublicUrl: hasPublicUrl && includePublicUrl,
      followReadingFont,
      readingFont,
      firstLineIndent,
    };

    try {
      drawExcerptCardSync(canvas, payload);
    } catch {
      window.setTimeout(() => {
        if (seq === renderSeqRef.current) {
          announceStatus("error", p5.shareCardCopyFallbackNotice);
        }
      }, 0);
      return;
    }

    let cancelled = false;
    const encodeCurrent = async () => {
      const blob = await canvasToPngBlob(canvas);
      if (cancelled || seq !== renderSeqRef.current) return;
      cachedBlobRef.current = { seq, blob };
      const nextUrl = URL.createObjectURL(blob);
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = nextUrl;
      setPreviewState({ key: activeKey, url: nextUrl });
    };

    // Start background PNG encode immediately for the synchronous frame so `<img>` refreshes in
    // tens of milliseconds even when a cold font shard is still hydrating.
    void encodeCurrent().catch(() => {
      // Non-fatal: the visible `<canvas>` already reflects the latest frame.
    });

    const fontTask = ensureExcerptFontsReady(payload, () => {
      if (cancelled || seq !== renderSeqRef.current) return;
      try {
        drawExcerptCardSync(canvas, payload);
        void encodeCurrent().catch(() => undefined);
      } catch {
        // Non-fatal: canvas already displays the previous frame.
      }
    });
    const loadingTimer = window.setTimeout(() => {
      if (!cancelled && seq === renderSeqRef.current) {
        setFontLoadingKey(activeKey);
      }
    }, 120);

    void fontTask
      .then((didLoadNewFonts) => {
        window.clearTimeout(loadingTimer);
        if (cancelled || seq !== renderSeqRef.current) return;
        setFontLoadingKey((cur) => (cur === activeKey ? null : cur));
        if (didLoadNewFonts) {
          drawExcerptCardSync(canvas, payload);
          return encodeCurrent();
        }
        return undefined;
      })
      .catch(() => {
        window.clearTimeout(loadingTimer);
        if (!cancelled && seq === renderSeqRef.current) {
          setFontLoadingKey((cur) => (cur === activeKey ? null : cur));
          announceStatus("error", p5.shareCardCopyFallbackNotice);
        }
      });

    return () => {
      cancelled = true;
      window.clearTimeout(loadingTimer);
    };
  }, [
    firstLineIndent,
    followReadingFont,
    hasChapter,
    hasNote,
    hasPublicUrl,
    includeChapter,
    includeMeta,
    includeNote,
    includePublicUrl,
    p5.shareCardCopyFallbackNotice,
    readingFont,
    renderKey,
    seed,
    style,
  ]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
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
      includeNote: hasNote && includeNote,
      includeChapter: hasChapter && includeChapter,
      includeMeta,
      includePublicUrl: hasPublicUrl && includePublicUrl,
      followReadingFont,
      readingFont,
      firstLineIndent,
    };
  };

  const buildFilename = (sourceTitle: string, activeStyle: ExcerptCardStyle) => {
    const safeTitle = sourceTitle.replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 28) || "excerpt";
    return `powlshaw-${safeTitle}-${activeStyle}.png`;
  };

  const resolveLatestBlob = async () => {
    const expectedSeq = renderSeqRef.current;
    if (cachedBlobRef.current && cachedBlobRef.current.seq === expectedSeq) {
      return cachedBlobRef.current.blob;
    }
    const payload = buildInput();
    if (!payload) return null;
    const { blob } = await exportExcerptCardPngBlob(payload);
    if (expectedSeq === renderSeqRef.current) {
      cachedBlobRef.current = { seq: expectedSeq, blob };
    }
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
    const readyBlob =
      cachedBlobRef.current && cachedBlobRef.current.seq === renderSeqRef.current
        ? cachedBlobRef.current.blob
        : null;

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
        if (previewUrlRef.current) {
          URL.revokeObjectURL(previewUrlRef.current);
          previewUrlRef.current = null;
        }
        cachedBlobRef.current = null;
        setPreviewState(null);
        setFontLoadingKey(null);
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
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_228px] sm:gap-5">
          <div className="sticky -top-4 z-10 -mx-5 -mt-4 border-b border-[var(--border-hair)] bg-[var(--bg-book-page)] px-5 pt-3 pb-2.5 sm:static sm:top-auto sm:z-auto sm:mx-0 sm:mt-0 sm:border-0 sm:bg-transparent sm:p-0">
            <div className="flex flex-col items-center justify-center gap-2 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-2.5 sm:h-full sm:p-3">
              <div className="grid place-items-center">
                <canvas
                  ref={canvasRef}
                  aria-hidden={previewReady ? "true" : undefined}
                  aria-label={
                    previewReady ? undefined : `${p5.shareCardDialogTitle}：${seed.sourceTitle}`
                  }
                  className="col-start-1 row-start-1 block max-h-[30dvh] w-auto max-w-full border border-[var(--border-hair)] sm:max-h-[58vh]"
                />
                {previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={previewUrl}
                    alt={`${p5.shareCardDialogTitle}：${seed.sourceTitle}`}
                    className={`col-start-1 row-start-1 block max-h-[30dvh] w-auto max-w-full border border-[var(--border-hair)] select-none sm:max-h-[58vh] ${
                      previewReady
                        ? "pointer-events-auto opacity-100"
                        : "pointer-events-none opacity-0"
                    }`}
                  />
                ) : null}
              </div>
              {fontLoading ? (
                <p className="m-0 text-center font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {readingPaperCopy.readingFontLoadingHint}
                </p>
              ) : showMobileLongPressHint ? (
                <p className="m-0 text-center font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {p5.shareCardLongPressHint}
                </p>
              ) : null}
            </div>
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
              <label className="flex min-h-[36px] cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-[44px]">
                <input
                  type="checkbox"
                  checked={followReadingFont}
                  onChange={(e) => setFollowReadingFont(e.target.checked)}
                  className="size-4 accent-[var(--accent-vermilion)]"
                />
                <span className="min-w-0 leading-[1.4]">
                  {p5.shareCardFollowFontLabel}
                  <span className="ml-1 text-[var(--ink-muted)]">（{activeReadingFontLabel}）</span>
                </span>
              </label>
              <label className="flex min-h-[36px] cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-[44px]">
                <input
                  type="checkbox"
                  checked={firstLineIndent}
                  onChange={(e) => setFirstLineIndent(e.target.checked)}
                  className="size-4 accent-[var(--accent-vermilion)]"
                />
                <span>{p5.shareCardFirstLineIndentLabel}</span>
              </label>
              {hasNote ? (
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
              {hasPublicUrl ? (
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
