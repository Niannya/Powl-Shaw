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

const dockSurface = "rounded-[2px] border border-[var(--border-control)] bg-[var(--bg-sheet)]";
const dockButton = `${dockSurface} ps-ui-label inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center text-[12px] hover:bg-[var(--bg-whisper)] aria-pressed:inset-ring-1 aria-pressed:inset-ring-[var(--ink-primary)]`;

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
        <div className="mb-1.5 flex items-center gap-1 overflow-x-auto">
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
                className={`${dockButton} shrink-0 gap-1.5 px-2.5 text-[var(--ink-primary)]`}
              >
                <span
                  className="h-2 w-2 rounded-[2px]"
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
        <div className={`${dockSurface} mb-1.5 px-3 py-2 shadow-[var(--ps-shadow-float)]`}>
          <p className="ps-ui-label m-0 text-[13px] text-[var(--ink-primary)]">
            删除划线和笔记？{isCoReading ? "讨论中的公开批注仍会保留。" : ""}
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setDeleteConfirmOpen(false)}
              className={`${dockButton} px-3 text-[var(--ink-secondary)]`}
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                setDeleteConfirmOpen(false);
                onDeleteHighlight();
              }}
              className={`${dockButton} px-3 text-[var(--accent-vermilion-ink)]`}
            >
              删除划线和笔记
            </button>
          </div>
        </div>
      ) : null}

      {stylePickerColor ? (
        <div
          className={`${dockSurface} mb-1.5 flex flex-wrap items-center gap-1 p-1 shadow-[var(--ps-shadow-float)]`}
        >
          <span className="ps-ui-label px-1.5 text-[12px] text-[var(--ink-secondary)]">线型</span>
          {HIGHLIGHT_STYLES.map((opt) => (
            <button
              key={opt.style}
              type="button"
              onClick={() => {
                onPickHighlight(stylePickerColor, opt.style);
                setStylePickerColor(null);
              }}
              aria-pressed={activeStyle === opt.style}
              className={`${dockButton} flex-1 text-[var(--ink-primary)]`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      ) : null}

      {/* Main controls */}
      <div className={`${dockSurface} ps-dock-capsule relative shadow-[var(--ps-shadow-float)]`}>
        {/* Directional Caret Pointer */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute h-2.5 w-2.5 rotate-45 border-[var(--border-control)] bg-[var(--bg-sheet)] ${
            position.placement === "top"
              ? "-bottom-[5.5px] border-r border-b"
              : "-top-[5.5px] border-t border-l"
          }`}
          style={{ left: `${Math.round(position.arrowOffsetX)}px` }}
        />

        <div className="flex flex-wrap items-center gap-1 p-1">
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
                className={`${dockButton} flex-1`}
              >
                <span
                  className={`flex h-[22px] w-[22px] items-center justify-center rounded-[50%] motion-safe:transition-transform ${
                    isSelected
                      ? "scale-110 ring-2 ring-[var(--ink-primary)] ring-offset-1 ring-offset-[var(--bg-sheet)]"
                      : ""
                  }`}
                  style={{ backgroundColor: hex }}
                >
                  {isSelected ? (
                    <Icon name="check" size={12} className={isDark ? "text-black" : "text-white"} />
                  ) : null}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            aria-label="选择线型"
            aria-expanded={Boolean(stylePickerColor)}
            onClick={() =>
              setStylePickerColor(
                stylePickerColor ? null : (activeColor ?? HIGHLIGHT_SWATCHES[0]!.color),
              )
            }
            className={`${dockButton} flex-1 text-[var(--ink-secondary)]`}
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
              className={`${dockButton} flex-1 text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)]`}
            >
              <Icon name="trash" size={15} />
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-[repeat(5,minmax(44px,1fr))] gap-1 px-1 pb-1">
          <button
            type="button"
            onClick={onCopy}
            className={`${dockButton} text-[var(--ink-primary)]`}
          >
            复制
          </button>
          <button
            type="button"
            onClick={onOpenNoteEditor}
            className={`${dockButton} text-[var(--accent-vermilion-ink)]`}
          >
            {activeMark?.note ? "改笔记" : isCoReading ? "写批注" : "写笔记"}
          </button>
          <button
            type="button"
            onClick={onOpenExcerptCard}
            className={`${dockButton} text-[var(--ink-primary)]`}
          >
            书摘图
          </button>
          <button
            type="button"
            onClick={onOpenDictionary}
            className={`${dockButton} text-[var(--ink-primary)]`}
          >
            查词
          </button>
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((prev) => !prev)}
            className={`${dockButton} text-[var(--ink-secondary)]`}
          >
            更多
          </button>
        </div>

        {/* Contextual More Menu (zero empty shells) */}
        {moreOpen ? (
          <div className="flex items-center gap-1 px-1 pb-1">
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                onShareToCircle();
              }}
              className={`${dockButton} flex-1 text-[var(--ink-primary)]`}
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
                className={`${dockButton} flex-1 text-[var(--zone-salon-ink)]`}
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
