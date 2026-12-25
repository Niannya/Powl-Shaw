import { useRef, useState } from "react";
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
}

/**
 * V3 Redesigned Proximity Minimal 2-Row Floating Capsule (`D7`, total height ~84px):
 * - Row 1 (40px): 4 tactile color dots (`朱砂/青瓷/琥珀/烟灰`) + checkmark state + delete icon (when highlighted).
 *   Long-pressing any color dot pops a tiny 3-style pill (`底色/直线/波浪`) — zero 12-button sprawl!
 * - Row 2 (44px): 4-5 crisp plain-language actions (`复制 / 写笔记(批注) / 书摘图 / 查词 / 更多`).
 * - Overlap chips appear seamlessly at top when tapping overlapping highlight slices.
 */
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
}: SelectionDockProps) {
  const [stylePickerColor, setStylePickerColor] = useState<HighlightColor | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const pressTimerRef = useRef<number | null>(null);

  const activeColor = activeMark?.color ?? null;
  const activeStyle = activeMark?.style ?? preferredStyle;

  const startLongPress = (color: HighlightColor) => {
    pressTimerRef.current = window.setTimeout(() => {
      setStylePickerColor(color);
    }, 380);
  };

  const cancelLongPress = () => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };

  return (
    <div
      role="toolbar"
      aria-label="选区操作胶囊"
      className="fixed z-50 w-[min(332px,calc(100vw-24px))]"
      style={{
        left: `${Math.round(position.x)}px`,
        top: `${Math.round(position.y)}px`,
      }}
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
                onClick={() => onSelectOverlapMark(mark)}
                className={`ps-ui-label inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] cursor-pointer ${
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

      {/* Long-press line style mini-pill (only shown on long press of a swatch) */}
      {stylePickerColor ? (
        <div className="ps-surface-mist mb-1.5 inline-flex items-center gap-1 rounded-full border border-[var(--ps-border-card-strong)] px-2 py-1 shadow-[var(--ps-shadow-float)]">
          <span className="ps-ui-label px-1.5 text-[11px] text-[var(--ink-muted)]">线型</span>
          {HIGHLIGHT_STYLES.map((opt) => (
            <button
              key={opt.style}
              type="button"
              onClick={() => {
                onPickHighlight(stylePickerColor, opt.style);
                setStylePickerColor(null);
              }}
              className={`ps-ui-label rounded-full border-0 px-2.5 py-1 text-[11.5px] cursor-pointer ${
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

      {/* Main 84px 2-Row Capsule */}
      <div className="ps-surface-mist ps-dock-capsule relative rounded-[14px] border border-[var(--ps-border-card-strong)] shadow-[var(--ps-shadow-float)]">
        {/* Directional Caret Pointer */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute h-2.5 w-2.5 rotate-45 border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] ${
            position.placement === "top"
              ? "-bottom-[5.5px] border-r border-b"
              : "-top-[5.5px] border-t border-l"
          }`}
          style={{ left: `${Math.round(position.arrowOffsetX)}px` }}
        />

        {/* Row 1 (40px): 4 Color Swatches + Delete when highlighted */}
        <div className="flex h-[40px] items-center justify-between px-3">
          <div className="flex items-center gap-3">
            {HIGHLIGHT_SWATCHES.map((swatch) => {
              const isSelected = activeColor === swatch.color;
              const hex = isDark ? swatch.nightHex : swatch.dayHex;
              return (
                <button
                  key={swatch.color}
                  type="button"
                  aria-label={`${swatch.label}划线（长按切线型）`}
                  aria-pressed={isSelected}
                  onPointerDown={() => startLongPress(swatch.color)}
                  onPointerUp={cancelLongPress}
                  onPointerLeave={cancelLongPress}
                  onClick={() => onPickHighlight(swatch.color, activeStyle)}
                  className="flex h-8 w-8 items-center justify-center rounded-full border-0 bg-transparent p-0 cursor-pointer"
                >
                  <span
                    className={`flex h-[22px] w-[22px] items-center justify-center rounded-full transition-transform ${
                      isSelected
                        ? "scale-110 ring-2 ring-[var(--ink-primary)] ring-offset-1 ring-offset-[var(--bg-sheet)]"
                        : ""
                    }`}
                    style={{ backgroundColor: hex }}
                  >
                    {isSelected ? <Icon name="check" size={12} className="text-white" /> : null}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1">
            {activeMark ? (
              <button
                type="button"
                aria-label="删除划线"
                onClick={onDeleteHighlight}
                className="flex h-8 w-8 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)] hover:text-[var(--accent-vermilion-ink)]"
              >
                <Icon name="trash" size={15} />
              </button>
            ) : (
              <span className="ps-ui-label text-[10.5px] text-[var(--ink-muted)]">长按换线型</span>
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
