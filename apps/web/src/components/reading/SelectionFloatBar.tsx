"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Icon } from "@/components/primitives";
import { P5_UI_COPY } from "@/config/site-copy";
import { extractSelectionAnchor, type CapturedSelectionAnchor } from "@/lib/ui/bubble-anchors";

export interface SelectionFloatBarProps {
  readonly proseRef: RefObject<HTMLElement | null>;
  readonly enabled: boolean;
  readonly savingQuickPrivate?: boolean;
  readonly showBubbleActions?: boolean;
  readonly onDropBubble?: ((anchor: CapturedSelectionAnchor) => void) | undefined;
  readonly onQuickPrivateSave?: ((anchor: CapturedSelectionAnchor) => void) | undefined;
  readonly onShareExcerpt?: ((anchor: CapturedSelectionAnchor) => void) | undefined;
  /** Strictly provided ONLY for revealed, publicly published original works (`08 §3.2`, `D75`). */
  readonly onTransferToNotes?: ((anchor: CapturedSelectionAnchor) => void) | undefined;
}

const SELECTION_DEBOUNCE_MS = 200;

/**
 * Debounced (`200ms`) Safe-Area Selection Floating Bar (`07 §4 R3`):
 * - Listens to standard `selectionchange` with `180–250ms` debounce.
 * - Anchors cleanly above viewport bottom safe area so it never collides with iOS/Android
 *   native copy/share menus and never causes horizontal overflow at `390px`.
 */
export function SelectionFloatBar({
  proseRef,
  enabled,
  savingQuickPrivate = false,
  showBubbleActions = true,
  onDropBubble,
  onQuickPrivateSave,
  onShareExcerpt,
  onTransferToNotes,
}: Readonly<SelectionFloatBarProps>) {
  const catalog = useSiteCopy();

  const p5 = P5_UI_COPY.reading;
  const [captured, setCaptured] = useState<CapturedSelectionAnchor | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled) return;

    const handleSelectionChange = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        const proseEl = proseRef.current;
        if (!proseEl) {
          setCaptured(null);
          return;
        }
        const anchor = extractSelectionAnchor(proseEl);
        setCaptured(anchor);
      }, SELECTION_DEBOUNCE_MS);
    };

    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [enabled, proseRef]);

  const activeCapture = enabled ? captured : null;
  if (!activeCapture) return null;

  const previewText =
    activeCapture.quoteExact.length > 26
      ? `${activeCapture.quoteExact.slice(0, 26)}…`
      : activeCapture.quoteExact;

  const clearSelection = () => {
    setCaptured(null);
    window.getSelection()?.removeAllRanges();
  };

  return (
    <div
      role="region"
      aria-label={p5.selectionBarDropBubble}
      data-selection-float-bar="true"
      onMouseDown={(e) => e.preventDefault()}
      className="ps-selection-float-bar flex flex-wrap items-center gap-2 px-3 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium"
    >
      <span className="hidden max-w-[14rem] truncate font-[family-name:var(--font-marginalia)] text-[12.5px] text-[var(--ink-muted)] sm:inline">
        「{previewText}」
      </span>

      {showBubbleActions && onDropBubble ? (
        <button
          type="button"
          onClick={() => {
            const snapshot = activeCapture;
            clearSelection();
            onDropBubble(snapshot);
          }}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] px-3 text-[var(--accent-vermilion-ink)] hover:bg-[var(--surface-bubble-drop-active)]"
        >
          <Icon name="message-square" size={13} />
          <span>{p5.selectionBarDropBubble}</span>
        </button>
      ) : null}

      {showBubbleActions && onQuickPrivateSave ? (
        <button
          type="button"
          disabled={savingQuickPrivate}
          onClick={() => {
            const snapshot = activeCapture;
            clearSelection();
            onQuickPrivateSave(snapshot);
          }}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-transparent px-3 text-[var(--ink-primary)] hover:border-[var(--ink-primary)] hover:bg-[var(--bg-whisper)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Icon name="lock" size={12} />
          <span>{p5.selectionBarPrivateSave}</span>
        </button>
      ) : null}

      {onShareExcerpt ? (
        <button
          type="button"
          onClick={() => {
            const snapshot = activeCapture;
            clearSelection();
            onShareExcerpt(snapshot);
          }}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-transparent px-3 text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
        >
          <Icon name="image" size={13} />
          <span>{p5.selectionBarShareCard}</span>
        </button>
      ) : null}

      {onTransferToNotes ? (
        <button
          type="button"
          onClick={() => {
            const snapshot = activeCapture;
            clearSelection();
            onTransferToNotes(snapshot);
          }}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--zone-salon-accent)] bg-transparent px-3 text-[var(--zone-salon-ink)] hover:bg-[var(--bg-whisper)]"
        >
          <Icon name="send" size={12} />
          <span>{catalog.pages.salon.sendHighlightToNotesAction}</span>
        </button>
      ) : null}

      <button
        type="button"
        aria-label={p5.selectionBarCancel}
        onClick={clearSelection}
        className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border-0 bg-transparent px-2 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
      >
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}
