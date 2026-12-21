"use client";

import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Icon } from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import {
  extractProseSelection,
  type CapturedProseSelection,
  type CapturedSelectionAnchor,
} from "@/lib/ui/bubble-anchors";

export interface SelectionFloatBarProps {
  readonly proseRef: RefObject<HTMLElement | null>;
  readonly enabled: boolean;
  /** Suppresses the top-layer popover while another modal/drawer is open so overlays never collide. */
  readonly suppressed?: boolean;
  readonly savingQuickPrivate?: boolean;
  readonly showBubbleActions?: boolean;
  readonly onDropBubble?: ((anchor: CapturedSelectionAnchor) => void) | undefined;
  readonly onQuickPrivateSave?: ((anchor: CapturedSelectionAnchor) => void) | undefined;
  readonly onShareExcerpt?: ((selection: CapturedProseSelection) => void) | undefined;
  /** Strictly provided ONLY for revealed, publicly published original works (`08 §3.2`, `D75`). */
  readonly onTransferToNotes?: ((selection: CapturedProseSelection) => void) | undefined;
  /** Notifies parent reader chrome whenever a latched selection exists (for safe topbar/drawer entry). */
  readonly onCaptureChange?: ((selection: CapturedProseSelection | null) => void) | undefined;
  /** Incrementing signal from parent to clear latched selection (e.g. when topbar quick-share triggers). */
  readonly clearSignal?: number;
}

const SELECTION_DEBOUNCE_MS = 90;

function isCoarsePointerDevice(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(pointer: coarse)").matches;
}

/**
 * Top-Layer `popover="manual"` Safe-Area Selection Bar (`modern-web-guidance` `copy-button` §3):
 * - Renders inside the browser top layer (`showPopover()` / `hidePopover()`) so no ancestor
 *   `overflow`, `transform`, or `z-index` can bury the bar behind site chrome or hovercards.
 * - Continuously tracks multi-paragraph & HTML-rich selections via `selectionchange` + immediate
 *   `pointerup` / `touchend` / `keyup` flush so dragging across paragraphs never stalls on paragraph 1.
 * - Preserves live selection on bar `pointerdown` / `mousedown`, and latches on coarse-pointer
 *   devices when mobile OS overlays momentarily clear `window.getSelection()`.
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
    readonly selection: CapturedProseSelection | null;
    readonly signal: number;
  }>({ selection: null, signal: clearSignal });
  const timerRef = useRef<number | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const pointerDownInBarRef = useRef(false);
  const onCaptureChangeRef = useRef(onCaptureChange);
  const suppressedRef = useRef(suppressed);

  useEffect(() => {
    onCaptureChangeRef.current = onCaptureChange;
  }, [onCaptureChange]);

  useEffect(() => {
    suppressedRef.current = suppressed;
  }, [suppressed]);

  const activeCapture =
    enabled && capturedState.signal === clearSignal ? capturedState.selection : null;

  useEffect(() => {
    onCaptureChangeRef.current?.(activeCapture);
  }, [activeCapture]);

  useEffect(() => {
    if (!enabled) return;

    const readSelectionNow = (allowEmptyClear: boolean) => {
      if (suppressedRef.current) return;
      const proseEl = proseRef.current;
      if (!proseEl) return;
      const extracted = extractProseSelection(proseEl);
      if (extracted) {
        setCapturedState({ selection: extracted, signal: clearSignal });
        return;
      }

      if (!allowEmptyClear || pointerDownInBarRef.current) return;
      const barEl = barRef.current;
      if (barEl && document.activeElement && barEl.contains(document.activeElement)) return;

      const liveSel = window.getSelection();
      const collapsedOrEmpty = !liveSel || liveSel.isCollapsed || liveSel.rangeCount === 0;
      // On desktop (`pointer: fine`), clicking away collapses selection and dismisses the bar cleanly.
      // On touch (`pointer: coarse`), mobile OS copy/translate menus may momentarily collapse selection,
      // so keep the latch until explicit cancel, Esc, or tapping outside after selection ended.
      if (collapsedOrEmpty && !isCoarsePointerDevice()) {
        setCapturedState((prev) =>
          prev.selection === null ? prev : { selection: null, signal: clearSignal },
        );
      }
    };

    const scheduleRead = (allowEmptyClear: boolean) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        readSelectionNow(allowEmptyClear);
      }, SELECTION_DEBOUNCE_MS);
    };

    const handleSelectionChange = () => {
      scheduleRead(true);
    };

    const handleGestureEnd = (event: Event) => {
      const target = event.target as Node | null;
      if (target && barRef.current?.contains(target)) {
        pointerDownInBarRef.current = false;
        return;
      }
      pointerDownInBarRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      // Flush on next frame so the browser finalizes the selection range after pointer/touch release.
      window.requestAnimationFrame(() => readSelectionNow(true));
    };

    const handlePointerCancel = () => {
      pointerDownInBarRef.current = false;
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (
        event.shiftKey ||
        event.key === "ArrowLeft" ||
        event.key === "ArrowRight" ||
        event.key === "ArrowUp" ||
        event.key === "ArrowDown" ||
        event.key === "a" ||
        event.key === "A"
      ) {
        readSelectionNow(true);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !suppressedRef.current) {
        setCapturedState({ selection: null, signal: clearSignal });
      }
    };

    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("pointerup", handleGestureEnd, true);
    document.addEventListener("touchend", handleGestureEnd, true);
    document.addEventListener("pointercancel", handlePointerCancel, true);
    document.addEventListener("keyup", handleKeyUp);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("pointerup", handleGestureEnd, true);
      document.removeEventListener("touchend", handleGestureEnd, true);
      document.removeEventListener("pointercancel", handlePointerCancel, true);
      document.removeEventListener("keyup", handleKeyUp);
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
        setCapturedState((prev) => ({ selection: null, signal: prev.signal }));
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
    pointerDownInBarRef.current = false;
    setCapturedState({ selection: null, signal: clearSignal });
    window.getSelection()?.removeAllRanges();
  };

  const previewText = activeCapture
    ? Array.from(activeCapture.previewText).length > 22
      ? `${Array.from(activeCapture.previewText).slice(0, 22).join("")}…`
      : activeCapture.previewText
    : "";

  const selectionSummaryLabel = activeCapture
    ? activeCapture.isMultiParagraph
      ? formatSiteCopy(p5.selectionSummaryMultiTemplate, {
          paragraphs: activeCapture.paragraphCount,
          chars: activeCapture.charCount,
        })
      : formatSiteCopy(p5.selectionSummarySingleTemplate, {
          chars: activeCapture.charCount,
        })
    : "";

  const activeBubbleAnchor = activeCapture?.bubbleAnchor ?? null;

  return (
    <div
      ref={barRef}
      popover="manual"
      role="region"
      aria-label={p5.selectionBarShareCard}
      data-selection-float-bar="true"
      data-open={shouldShow ? "true" : "false"}
      onPointerDown={(e) => {
        pointerDownInBarRef.current = true;
        e.preventDefault();
      }}
      onMouseDown={(e) => {
        pointerDownInBarRef.current = true;
        e.preventDefault();
      }}
      className="ps-selection-float-bar flex-wrap items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium"
    >
      {activeCapture ? (
        <>
          <span className="inline-flex max-w-[14rem] items-center gap-1.5 truncate text-[var(--ink-muted)] sm:max-w-[18rem]">
            <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] tabular-nums">
              {selectionSummaryLabel}
            </span>
            <span className="hidden truncate font-[family-name:var(--font-marginalia)] text-[12.5px] sm:inline">
              「{previewText}」
            </span>
          </span>

          {showBubbleActions && onDropBubble && activeBubbleAnchor ? (
            <button
              type="button"
              onClick={() => {
                const anchor = activeBubbleAnchor;
                clearSelection();
                onDropBubble(anchor);
              }}
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] px-3 text-[var(--accent-vermilion-ink)] hover:bg-[var(--surface-bubble-drop-active)]"
            >
              <Icon name="message-square" size={13} />
              <span>{p5.selectionBarDropBubble}</span>
            </button>
          ) : null}

          {showBubbleActions && onQuickPrivateSave && activeBubbleAnchor ? (
            <button
              type="button"
              disabled={savingQuickPrivate}
              onClick={() => {
                const anchor = activeBubbleAnchor;
                clearSelection();
                onQuickPrivateSave(anchor);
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
