import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@/components/primitives";
import {
  HIGHLIGHT_STYLES,
  HIGHLIGHT_SWATCHES,
  type HighlightColor,
  type HighlightStyle,
} from "@/lib/v3-tokens";
import type { ReaderHighlightMark } from "@/ports/types";

export interface SelectionDockPosition {
  readonly x: number;
  readonly y: number;
  readonly placement: "top" | "bottom";
  readonly arrowOffsetX: number;
}

export interface SelectionDockProps {
  readonly position: SelectionDockPosition;
  readonly isDark: boolean;
  readonly isCoReading: boolean;
  readonly activeMark: ReaderHighlightMark | null;
  readonly overlappingMarks: readonly ReaderHighlightMark[];
  readonly preferredStyle: HighlightStyle;
  readonly onSelectOverlapMark: (mark: ReaderHighlightMark) => void;
  readonly onPickHighlight: (color: HighlightColor, style: HighlightStyle) => void;
  readonly onDeleteHighlight: () => void;
  readonly onCopy: () => void;
  readonly onOpenNoteEditor: () => void;
  readonly onOpenExcerptCard: () => void;
  readonly onOpenDictionary: () => void;
  readonly onShareToCircle: () => void;
  readonly onSendToSalon?: () => void;
  readonly onDismiss?: () => void;
  readonly selectionKey?: string;
}

// Two rows of 44px controls, a divider and two borders.
export function SelectionDock({
  position,
  isDark,
  isCoReading,
  activeMark,
  overlappingMarks,
  preferredStyle,
  onSelectOverlapMark,
  onPickHighlight,
  onDeleteHighlight,
  onCopy,
  onOpenNoteEditor,
  onOpenExcerptCard,
  onOpenDictionary,
  onShareToCircle,
  onSendToSalon,
  onDismiss,
  selectionKey,
}: SelectionDockProps) {
  const [stylePickerColor, setStylePickerColor] = useState<HighlightColor | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const pressTimerRef = useRef<number | null>(null);
  const pressPointerIdRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);
  const dockRef = useRef<HTMLDivElement | null>(null);

  // The core solver uses an 84px reference. Anchor the measured rows to the same edge.
  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const place = () => {
      const height = dock.offsetHeight;
      const y = position.placement === "top" ? position.y + 84 - height : position.y;
      dock.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 12))}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [position]);

  const activeColor = activeMark?.color ?? null;
  const activeStyle = activeMark?.style ?? preferredStyle;

  useEffect(() => {
    setStylePickerColor(null);
    setMoreOpen(false);
    setDeleteConfirmOpen(false);
    if (pressTimerRef.current !== null) window.clearTimeout(pressTimerRef.current);
    pressTimerRef.current = null;
    pressPointerIdRef.current = null;
    longPressedRef.current = false;
  }, [selectionKey]);

  const startLongPress = (color: HighlightColor, pointerId: number) => {
    // A primary pointer owns the gesture. Starting a new primary gesture must
    // retire any stale timer before it receives the new pointer id.
    cancelLongPress(undefined, true);
    pressPointerIdRef.current = pointerId;
    longPressedRef.current = false;
    pressTimerRef.current = window.setTimeout(() => {
      longPressedRef.current = true;
      setStylePickerColor(color);
    }, 380);
  };

  const cancelLongPress = (pointerId?: number, resetClick = false) => {
    if (pointerId !== undefined && pressPointerIdRef.current !== pointerId) return;
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
    pressPointerIdRef.current = null;
    if (resetClick) longPressedRef.current = false;
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss?.();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!dockRef.current?.contains(event.target as Node)) onDismiss?.();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
      if (pressTimerRef.current !== null) window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
      pressPointerIdRef.current = null;
    };
  }, [onDismiss]);

  return (
    <div
      role="toolbar"
      aria-label="选区操作"
      className="reader-selection fixed z-50 w-[min(332px,calc(100vw-24px))]"
      style={{
        left: `${Math.round(position.x)}px`,
        top: `${Math.round(position.y)}px`,
      }}
      ref={dockRef}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Overlapping highlight slice disambiguation strip */}
      {overlappingMarks.length > 1 ? (
        <div className="mb-1.5 flex items-center gap-1 overflow-x-auto px-1">
          {overlappingMarks.map((mark, idx) => {
            const swatch = HIGHLIGHT_SWATCHES.find((s) => s.color === mark.color);
            const selected = activeMark?.id === mark.id;
            return (
              <button
                key={mark.id}
                type="button"
                aria-label={`${swatch?.label ?? `划线 ${idx + 1}`}，第 ${idx + 1} 个重叠划线${
                  mark.note ? "，含笔记" : ""
                }`}
                aria-pressed={selected}
                onClick={() => onSelectOverlapMark(mark)}
                className={`ps-ui-label inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] cursor-pointer ${
                  selected
                    ? "border-[var(--ink-primary)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                    : "border-[var(--ps-border-card)] bg-[var(--ps-surface-mist)] text-[var(--ink-secondary)]"
                }`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: isDark ? swatch?.nightHex : swatch?.dayHex }}
                />
                <span>
                  {swatch?.label ?? `划线 ${idx + 1}`}
                  {mark.note ? " · 笔记" : ""}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {deleteConfirmOpen ? (
        <div className="ps-surface-mist mb-1.5 rounded-[12px] border border-[var(--ps-border-card-strong)] px-3 py-2 shadow-[var(--ps-shadow-float)]">
          <p className="ps-ui-label m-0 text-[13px] text-[var(--ink-primary)]">
            删除划线和笔记？{isCoReading ? "讨论中的公开批注仍会保留。" : ""}
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setDeleteConfirmOpen(false)}
              className="ps-ui-label min-h-11 rounded-[9px] border border-[var(--ps-border-card)] bg-transparent px-3 py-2 text-[12px] text-[var(--ink-secondary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                setDeleteConfirmOpen(false);
                onDeleteHighlight();
              }}
              className="ps-ui-label min-h-11 rounded-[9px] border border-[var(--accent-vermilion-ink)] bg-transparent px-3 py-2 text-[12px] text-[var(--accent-vermilion-ink)] cursor-pointer"
            >
              删除划线和笔记
            </button>
          </div>
        </div>
      ) : null}

      {/* Long-press line style mini-pill (only shown on long press of a swatch) */}
      {stylePickerColor ? (
        <div className="ps-surface-mist mb-1.5 inline-flex items-center gap-1 rounded-full border border-[var(--ps-border-card-strong)] px-2 py-1 shadow-[var(--ps-shadow-float)]">
          <span className="ps-ui-label px-1.5 text-[12px] text-[var(--ink-secondary)]">线型</span>
          {HIGHLIGHT_STYLES.map((opt) => (
            <button
              key={opt.style}
              type="button"
              onClick={() => {
                onPickHighlight(stylePickerColor, opt.style);
                setStylePickerColor(null);
              }}
              className={`ps-ui-label rounded-full border-0 px-2.5 py-1 text-[12px] cursor-pointer ${
                activeStyle === opt.style
                  ? "bg-[var(--ink-primary)] text-[var(--bg-sheet)]"
                  : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      ) : null}

      {/* Main controls */}
      <div className="ps-surface-mist ps-dock-capsule relative rounded-[14px] border border-[var(--ps-border-card-strong)] shadow-[var(--ps-shadow-float)]">
        {/* Directional Caret Pointer */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute h-2.5 w-2.5 rotate-45 border-[var(--ps-border-card-strong)] bg-[var(--ps-surface-mist)] ${
            position.placement === "top"
              ? "-bottom-[5.5px] border-r border-b"
              : "-top-[5.5px] border-t border-l"
          }`}
          style={{ left: `${Math.round(position.arrowOffsetX)}px` }}
        />

        {/* Row 1 (44px): 4 Color Swatches + Delete when highlighted */}
        <div className="ps-dock-swatches flex h-[44px] items-center justify-between px-2">
          <div className="flex items-center gap-1.5">
            {HIGHLIGHT_SWATCHES.map((swatch) => {
              const isSelected = activeColor === swatch.color;
              const hex = isDark ? swatch.nightHex : swatch.dayHex;
              return (
                <button
                  key={swatch.color}
                  type="button"
                  aria-label={`${swatch.label}划线（长按切线型）`}
                  aria-pressed={isSelected}
                  onPointerDown={(event) => {
                    if (event.isPrimary) startLongPress(swatch.color, event.pointerId);
                  }}
                  onPointerUp={(event) => cancelLongPress(event.pointerId)}
                  onPointerCancel={(event) => cancelLongPress(event.pointerId, true)}
                  onPointerLeave={(event) => cancelLongPress(event.pointerId, true)}
                  onLostPointerCapture={(event) => cancelLongPress(event.pointerId, true)}
                  onClick={() => {
                    if (longPressedRef.current) {
                      longPressedRef.current = false;
                      return;
                    }
                    onPickHighlight(swatch.color, activeStyle);
                  }}
                  className="flex h-11 w-11 items-center justify-center rounded-full border-0 bg-transparent p-0 cursor-pointer"
                >
                  <span
                    className={`flex h-[22px] w-[22px] items-center justify-center rounded-full transition-transform ${
                      isSelected
                        ? "scale-110 ring-2 ring-[var(--ink-primary)] ring-offset-1 ring-offset-[var(--bg-sheet)]"
                        : ""
                    }`}
                    style={{ backgroundColor: hex }}
                  >
                    {isSelected ? (
                      <Icon
                        name="check"
                        size={12}
                        className={isDark ? "text-black" : "text-white"}
                      />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="选择线型"
              aria-expanded={Boolean(stylePickerColor)}
              onClick={() => setStylePickerColor(activeColor ?? HIGHLIGHT_SWATCHES[0]!.color)}
              className="ps-ui-label flex h-11 min-w-11 items-center justify-center rounded-full border border-[var(--ps-border-card)] bg-transparent px-2 text-[12px] text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              线型
            </button>
            {activeMark ? (
              <button
                type="button"
                aria-label="删除划线"
                onClick={() => {
                  if (activeMark.note.trim()) setDeleteConfirmOpen(true);
                  else onDeleteHighlight();
                }}
                className="flex h-11 w-11 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)] hover:text-[var(--accent-vermilion-ink)]"
              >
                <Icon name="trash" size={15} />
              </button>
            ) : (
              <span className="ps-ui-label text-[12px] text-[var(--ink-secondary)]">
                长按换线型
              </span>
            )}
          </div>
        </div>

        {/* Hairline Divider */}
        <div className="h-[1px] w-full bg-[var(--border-hair)]" />

        {/* Row 2 (44px): 4-5 Crisp Plain Actions */}
        <div className="grid h-[44px] grid-cols-5 items-center px-1">
          <button
            type="button"
            onClick={onCopy}
            className="ps-ui-label flex h-full items-center justify-center gap-1 rounded-[10px] border-0 bg-transparent text-[12px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            复制
          </button>
          <button
            type="button"
            onClick={onOpenNoteEditor}
            className="ps-ui-label flex h-full items-center justify-center gap-1 rounded-[10px] border-0 bg-transparent text-[12px] text-[var(--accent-vermilion-ink)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            {activeMark?.note ? "改笔记" : isCoReading ? "写批注" : "写笔记"}
          </button>
          <button
            type="button"
            onClick={onOpenExcerptCard}
            className="ps-ui-label flex h-full items-center justify-center gap-1 rounded-[10px] border-0 bg-transparent text-[12px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            书摘图
          </button>
          <button
            type="button"
            onClick={onOpenDictionary}
            className="ps-ui-label flex h-full items-center justify-center gap-1 rounded-[10px] border-0 bg-transparent text-[12px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            查词
          </button>
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((prev) => !prev)}
            className="ps-ui-label flex h-full items-center justify-center gap-0.5 rounded-[10px] border-0 bg-transparent text-[12px] text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            更多
          </button>
        </div>

        {/* Contextual More Menu (zero empty shells) */}
        {moreOpen ? (
          <div className="border-t border-[var(--border-hair)] px-2 py-1.5 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                onShareToCircle();
              }}
              className="ps-ui-label flex-1 rounded-[9px] border-0 bg-[var(--bg-whisper)] px-2.5 py-2 text-[12px] text-[var(--ink-primary)] cursor-pointer hover:opacity-90"
            >
              分享到书友圈
            </button>
            {onSendToSalon ? (
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onSendToSalon();
                }}
                className="ps-ui-label flex-1 rounded-[9px] border-0 bg-[var(--bg-whisper)] px-2.5 py-2 text-[12px] text-[var(--zone-salon-ink)] cursor-pointer hover:opacity-90"
              >
                发到展厅随笔
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
