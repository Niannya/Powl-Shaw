"use client";

import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Icon } from "@/components/primitives";
import { extractSelectionAnchor, type CapturedSelectionAnchor } from "@/lib/ui/bubble-anchors";

export interface SelectionFloatBarProps {
  readonly proseRef: RefObject<HTMLElement | null>;
  readonly enabled: boolean;
  /** Suppresses the top-layer popover while another modal/drawer is open so overlays never collide. */
  readonly suppressed?: boolean;
  readonly savingQuickPrivate?: boolean;
  readonly showBubbleActions?: boolean;
  readonly onDropBubble?: ((anchor: CapturedSelectionAnchor) => void) | undefined;
  readonly onQuickPrivateSave?: ((anchor: CapturedSelectionAnchor) => void) | undefined;
  readonly onShareExcerpt?: ((anchor: CapturedSelectionAnchor) => void) | undefined;
  /** Strictly provided ONLY for revealed, publicly published original works (`08 §3.2`, `D75`). */
  readonly onTransferToNotes?: ((anchor: CapturedSelectionAnchor) => void) | undefined;
  /** Notifies parent reader chrome whenever a latched selection exists (for safe topbar/drawer entry). */
  readonly onCaptureChange?: ((anchor: CapturedSelectionAnchor | null) => void) | undefined;
  /** Incrementing signal from parent to clear latched selection (e.g. when topbar quick-share triggers). */
  readonly clearSignal?: number;
}

const SELECTION_DEBOUNCE_MS = 180;

/**
 * Top-Layer `popover="manual"` Safe-Area Selection Bar:
 * - Renders inside the browser top layer (`showPopover()` / `hidePopover()`) so no ancestor
 *   `overflow`, `transform`, or `z-index` can bury the bar behind site chrome or hovercards.
 * - Latches the last valid selection snapshot so if a mobile/tablet browser menu (e.g. Edge/Android
 *   translate/search overlay) or focus shift clears `window.getSelection()`, actions remain usable
 *   until the user clicks an action, dismisses the bar, or switches chapters.
 * - Automatically hides while `suppressed` is true (e.g. ExcerptShareDialog / BubbleNotesDrawer open).
 */
export function SelectionFloatBar({
  proseRef,
  enabled,
  suppressed = false,
  savingQuickPrivate = false,
  showBubbleActions = true,
  onDropBubble,
  onQuickPrivateSave,
  onShareExcerpt,
  onTransferToNotes,
  onCaptureChange,
  clearSignal = 0,
}: Readonly<SelectionFloatBarProps>) {
  const catalog = useSiteCopy();
  const p5 = useExtraCopy("p5").reading;

  const [capturedState, setCapturedState] = useState<{
    readonly anchor: CapturedSelectionAnchor | null;
    readonly signal: number;
  }>({ anchor: null, signal: clearSignal });
  const timerRef = useRef<number | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const onCaptureChangeRef = useRef(onCaptureChange);
  const suppressedRef = useRef(suppressed);

  useEffect(() => {
    onCaptureChangeRef.current = onCaptureChange;
  }, [onCaptureChange]);

  useEffect(() => {
    suppressedRef.current = suppressed;
  }, [suppressed]);

  const activeCapture =
    enabled && capturedState.signal === clearSignal ? capturedState.anchor : null;

  useEffect(() => {
    onCaptureChangeRef.current?.(activeCapture);
  }, [activeCapture]);

  useEffect(() => {
    if (!enabled) return;

    const handleSelectionChange = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        const proseEl = proseRef.current;
        if (!proseEl) return;
        const anchor = extractSelectionAnchor(proseEl);
        // Latch: keep the previous non-empty capture when the browser briefly clears selection
        // on toolbar tap or native OS overlay focus loss; clear explicitly via button or Esc.
        if (anchor) {
          setCapturedState({ anchor, signal: clearSignal });
        }
      }, SELECTION_DEBOUNCE_MS);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !suppressedRef.current) {
        setCapturedState({ anchor: null, signal: clearSignal });
      }
    };

    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("keydown", handleKeyDown);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [clearSignal, enabled, proseRef]);

  // Sync React latch state if external code (Android back button / route cleanup) calls `hidePopover()`.
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const onToggle = (event: Event) => {
      const nextState = (event as Event & { readonly newState?: string }).newState;
      if (el.hasAttribute("data-route-closing")) {
        el.removeAttribute("data-route-closing");
      }
      let popoverOpen = false;
      try {
        popoverOpen = el.matches(":popover-open");
      } catch {
        popoverOpen = false;
      }
      const isNowClosed = nextState === "closed" && !popoverOpen;
      if (isNowClosed && !suppressedRef.current) {
        setCapturedState((prev) => ({ anchor: null, signal: prev.signal }));
      }
    };
    el.addEventListener("toggle", onToggle);
    return () => el.removeEventListener("toggle", onToggle);
  }, []);

  const shouldShow = Boolean(activeCapture) && !suppressed;

  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const canPopover = typeof el.showPopover === "function" && typeof el.hidePopover === "function";
    if (!canPopover) {
      el.style.display = shouldShow ? "flex" : "";
      return;
    }
    try {
      const isOpen = el.matches(":popover-open");
      if (shouldShow && !isOpen) {
        el.showPopover();
      } else if (!shouldShow && isOpen) {
        el.hidePopover();
      }
      el.style.display = "";
    } catch {
      // Gracefully fall back to fixed CSS positioning if engine rejects top-layer toggle.
      el.style.display = shouldShow ? "flex" : "";
    }
  }, [shouldShow]);

  const clearSelection = () => {
    setCapturedState({ anchor: null, signal: clearSignal });
    window.getSelection()?.removeAllRanges();
  };

  const previewText = activeCapture
    ? activeCapture.quoteExact.length > 22
      ? `${activeCapture.quoteExact.slice(0, 22)}…`
      : activeCapture.quoteExact
    : "";

  return (
    <div
      ref={barRef}
      popover="manual"
      role="region"
      aria-label={p5.selectionBarDropBubble}
      data-selection-float-bar="true"
      data-open={shouldShow ? "true" : "false"}
      onMouseDown={(e) => e.preventDefault()}
      className="ps-selection-float-bar flex-wrap items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium"
    >
      {activeCapture ? (
        <>
          <span className="hidden max-w-[13rem] truncate font-[family-name:var(--font-marginalia)] text-[12.5px] text-[var(--ink-muted)] sm:inline">
            {p5.selectionLatchedLabel}「{previewText}」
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
        </>
      ) : null}
    </div>
  );
}
