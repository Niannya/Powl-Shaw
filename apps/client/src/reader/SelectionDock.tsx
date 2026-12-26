import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/primitives";
import { HIGHLIGHT_SWATCHES, type HighlightColor, type HighlightStyle } from "@/lib/v3-tokens";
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
  readonly canPublish?: boolean;
  readonly published?: boolean;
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

type DockView =
  | { kind: "main" }
  | { kind: "style"; color: HighlightColor }
  | { kind: "more" }
  | { kind: "delete"; markId: ReaderHighlightMark["id"] };

const dockButton =
  "ps-ui-label inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border-0 bg-transparent text-[12px] hover:bg-[var(--bg-whisper)] active:bg-[var(--bg-whisper)]";
const lineStyles = [
  { style: "line", label: "下划线" },
  { style: "wave", label: "波浪线" },
  { style: "fill", label: "底色" },
] as const;

export function SelectionDock({
  position,
  isCoReading,
  canPublish = isCoReading,
  published = false,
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
  const [view, setView] = useState<DockView>({ kind: "main" });
  const pressTimerRef = useRef<number | null>(null);
  const pressPointerIdRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);
  const dockRef = useRef<HTMLDivElement | null>(null);

  // ReaderSelection keys each selection session, including overlap changes.
  // Only offer undo after the parent has committed the mark.
  const [original] = useState(activeMark);
  const canUndo =
    activeMark &&
    (original
      ? original.id === activeMark.id &&
        original.partition === activeMark.partition &&
        (original.color !== activeMark.color || original.style !== activeMark.style)
      : !published && !activeMark.note.trim());
  const activeColor = activeMark?.color ?? null;
  const activeStyle = activeMark?.style ?? preferredStyle;

  useEffect(() => {
    setView({ kind: "main" });
  }, [selectionKey]);

  const cancelLongPress = (pointerId?: number) => {
    if (pointerId !== undefined && pressPointerIdRef.current !== pointerId) return;
    if (pressTimerRef.current !== null) window.clearTimeout(pressTimerRef.current);
    pressTimerRef.current = null;
    pressPointerIdRef.current = null;
  };

  useEffect(() => {
    if (view.kind === "main") longPressedRef.current = false;
    return cancelLongPress;
  }, [selectionKey, view]);

  const startLongPress = (color: HighlightColor, pointerId: number) => {
    cancelLongPress();
    longPressedRef.current = false;
    pressPointerIdRef.current = pointerId;
    pressTimerRef.current = window.setTimeout(() => {
      // A release can dispatch a click before React replaces the swatch row.
      longPressedRef.current = true;
      setView({ kind: "style", color });
    }, 380);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (view.kind === "main") onDismiss?.();
      else setView({ kind: "main" });
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!dockRef.current?.contains(event.target as Node)) onDismiss?.();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [onDismiss, view.kind]);

  const showMain = () => setView({ kind: "main" });

  function renderControls() {
    if (view.kind === "delete" && activeMark?.id === view.markId) {
      return (
        <>
          <p className="ps-ui-label m-0 text-[13px]">
            删除划线和笔记？{published ? "讨论中的公开批注仍会保留。" : ""}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={showMain} className={`${dockButton} px-3`}>
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                showMain();
                onDeleteHighlight();
              }}
              className={`${dockButton} px-3`}
            >
              删除划线和笔记
            </button>
          </div>
        </>
      );
    }

    if (view.kind === "style") {
      return (
        <div className="flex flex-wrap items-center" role="group" aria-label="线型">
          {lineStyles.map((opt) => (
            <button
              key={opt.style}
              type="button"
              onClick={() => {
                onPickHighlight(view.color, opt.style);
                showMain();
              }}
              aria-pressed={activeStyle === opt.style}
              className={`${dockButton} flex-1`}
            >
              {opt.label}
            </button>
          ))}
          <button type="button" onClick={showMain} className={dockButton}>
            返回
          </button>
        </div>
      );
    }

    if (view.kind === "more" && !isCoReading) {
      return (
        <div className="flex flex-wrap items-center">
          <button
            type="button"
            onClick={() => {
              showMain();
              onShareToCircle();
            }}
            className={`${dockButton} grow px-1`}
          >
            分享到书友圈
          </button>
          {onSendToSalon ? (
            <button
              type="button"
              onClick={() => {
                showMain();
                onSendToSalon();
              }}
              className={`${dockButton} grow px-1`}
            >
              发到展厅随笔
            </button>
          ) : null}
          <button type="button" onClick={showMain} className={dockButton}>
            返回
          </button>
        </div>
      );
    }

    return (
      <>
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
                  className={`${dockButton} shrink-0 gap-1.5 px-2.5`}
                >
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: `var(--ps-mark-${mark.color})` }}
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

        <div className="ps-dock-swatches flex flex-wrap items-center justify-between">
          <div className="flex items-center gap-1">
            {HIGHLIGHT_SWATCHES.map((swatch) => {
              const isSelected = activeColor === swatch.color;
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
                  onPointerCancel={(event) => cancelLongPress(event.pointerId)}
                  onPointerLeave={(event) => cancelLongPress(event.pointerId)}
                  onLostPointerCapture={(event) => cancelLongPress(event.pointerId)}
                  onClick={() => {
                    if (!longPressedRef.current) onPickHighlight(swatch.color, activeStyle);
                  }}
                  className={`${dockButton} ps-ink-button size-[44px]`}
                >
                  <span
                    aria-hidden="true"
                    className="ps-ink-dot size-[22px] rounded-full"
                    style={{ backgroundColor: `var(--ps-mark-${swatch.color})` }}
                  />
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="选择线型"
              onClick={() =>
                setView({ kind: "style", color: activeColor ?? HIGHLIGHT_SWATCHES[0]!.color })
              }
              className={dockButton}
            >
              {lineStyles.find(({ style }) => style === activeStyle)?.label}
              <Icon name="chevron-down" size={13} />
            </button>
            {activeMark && (original || !canUndo) ? (
              <button
                type="button"
                aria-label="删除划线"
                onClick={() => {
                  if (activeMark.note.trim()) setView({ kind: "delete", markId: activeMark.id });
                  else onDeleteHighlight();
                }}
                className={dockButton}
              >
                <Icon name="trash" size={15} />
              </button>
            ) : null}
          </div>
        </div>

        {canUndo && (
          <div className="ps-dock-feedback">
            <span role="status">
              <Icon name="check" size={15} />
              已划线
            </span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              className={dockButton}
              onClick={() => {
                if (original) onPickHighlight(original.color, original.style);
                else onDeleteHighlight();
              }}
            >
              撤销
            </button>
          </div>
        )}
        <div className="flex flex-wrap border-t border-solid border-[var(--reader-rule)] *:flex-1">
          <button type="button" onClick={onCopy} className={dockButton}>
            复制
          </button>
          <button
            type="button"
            onClick={onOpenNoteEditor}
            className={`${dockButton} text-[var(--accent-vermilion-ink)]`}
          >
            {activeMark?.note ? "改笔记" : canPublish ? "写批注" : "写笔记"}
          </button>
          <button type="button" onClick={onOpenExcerptCard} className={dockButton}>
            书摘图
          </button>
          <button type="button" onClick={onOpenDictionary} className={dockButton}>
            查词
          </button>
          {!isCoReading ? (
            <button type="button" onClick={() => setView({ kind: "more" })} className={dockButton}>
              更多
            </button>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <div
      role="toolbar"
      aria-label="选区操作"
      className="reader-selection relative w-full"
      ref={dockRef}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span
        aria-hidden="true"
        className={`ps-dock-caret pointer-events-none absolute z-10 h-2.5 w-2.5 -translate-x-1/2 rotate-45 border-[var(--border-control)] bg-[var(--bg-sheet)] ${
          position.placement === "top"
            ? "-bottom-[6px] border-r border-b"
            : "-top-[6px] border-t border-l"
        }`}
        style={{ left: position.arrowOffsetX }}
      />
      <div className="ps-dock-capsule relative rounded-[var(--ps-radius-float)] border border-solid border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-[var(--ps-shadow-float)]">
        {renderControls()}
      </div>
    </div>
  );
}
