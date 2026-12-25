import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/primitives";
import { HIGHLIGHT_SWATCHES, type HighlightColor } from "@/lib/v3-tokens";

export interface NoteQuickEditorProps {
  readonly open: boolean;
  readonly isDark: boolean;
  readonly isCoReading: boolean;
  readonly quoteText: string;
  readonly initialNote: string;
  readonly initialColor: HighlightColor;
  readonly initialVisibility: "private_self" | "public";
  readonly onSave: (payload: {
    note: string;
    color: HighlightColor;
    visibility: "private_self" | "public";
  }) => Promise<void> | void;
  readonly onDelete?: () => Promise<void> | void;
  readonly onClose: () => void;
}

/**
 * Direct-connect lightweight single-note / co-reading annotation editor (`D7`).
 * Opens smoothly above keyboard/bottom while keeping the reader text & highlight visible.
 */
export function NoteQuickEditor({
  open,
  isDark,
  isCoReading,
  quoteText,
  initialNote,
  initialColor,
  initialVisibility,
  onSave,
  onDelete,
  onClose,
}: NoteQuickEditorProps) {
  const [note, setNote] = useState(initialNote);
  const [color, setColor] = useState<HighlightColor>(initialColor);
  const [visibility, setVisibility] = useState<"private_self" | "public">(initialVisibility);
  const [saving, setSaving] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setNote(initialNote);
    setColor(initialColor);
    setVisibility(initialVisibility);
    const id = window.setTimeout(() => textareaRef.current?.focus(), 60);
    return () => window.clearTimeout(id);
  }, [open, initialNote, initialColor, initialVisibility]);

  if (!open) return null;

  const activeSwatch = HIGHLIGHT_SWATCHES.find((s) => s.color === color) ?? HIGHLIGHT_SWATCHES[0]!;
  const swatchHex = isDark ? activeSwatch.nightHex : activeSwatch.dayHex;

  const handleSubmit = async () => {
    setSaving(true);
    try {
      await onSave({ note: note.trim(), color, visibility });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isCoReading ? "写同读批注" : "写笔记"}
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      style={{ paddingBottom: "var(--ps-ime-bottom)" }}
    >
      <button
        type="button"
        aria-label="收起编辑器"
        onClick={onClose}
        className="fixed inset-0 border-0 bg-[var(--ps-reader-scrim)] p-0 cursor-default"
      />
      <div
        className="ps-surface-mist relative z-10 w-full max-w-[540px] rounded-t-[20px] border border-[var(--ps-border-card-strong)] p-4 shadow-[var(--ps-shadow-float)] sm:rounded-[18px]"
        style={{ paddingBottom: "calc(16px + var(--ps-safe-bottom))" }}
      >
        {/* Top Quote Preview + Color Switcher */}
        <div className="mb-3 flex items-start justify-between gap-3">
          <blockquote
            className="ps-marginalia m-0 line-clamp-2 flex-1 border-l-[2.5px] pl-2.5 text-[13px] leading-relaxed text-[var(--ink-secondary)]"
            style={{ borderColor: swatchHex }}
          >
            {quoteText}
          </blockquote>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            <Icon name="x" size={17} />
          </button>
        </div>

        {/* Textarea */}
        <textarea
          ref={textareaRef}
          rows={4}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={isCoReading ? "写下你的同读批注或想法…" : "写下这一刻的读书笔记…"}
          className="ps-prose w-full resize-none rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3 text-[14.5px] leading-relaxed text-[var(--ink-primary)] outline-none focus:border-[var(--border-control)]"
        />

        {/* Bottom Controls */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5">
              {HIGHLIGHT_SWATCHES.map((s) => {
                const hex = isDark ? s.nightHex : s.dayHex;
                const active = s.color === color;
                return (
                  <button
                    key={s.color}
                    type="button"
                    aria-label={s.label}
                    onClick={() => setColor(s.color)}
                    className={`flex h-6 w-6 items-center justify-center rounded-full border-0 cursor-pointer ${
                      active
                        ? "ring-2 ring-[var(--ink-primary)] ring-offset-1 ring-offset-[var(--bg-sheet)]"
                        : ""
                    }`}
                    style={{ backgroundColor: hex }}
                  >
                    {active ? <Icon name="check" size={11} className="text-white" /> : null}
                  </button>
                );
              })}
            </div>

            {isCoReading ? (
              <div className="ml-1 inline-flex rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-whisper)] p-0.5">
                <button
                  type="button"
                  onClick={() => setVisibility("public")}
                  className={`ps-ui-label rounded-full border-0 px-2.5 py-1 text-[11.5px] cursor-pointer ${
                    visibility === "public"
                      ? "bg-[var(--bg-sheet)] text-[var(--accent-vermilion-ink)] shadow-xs"
                      : "bg-transparent text-[var(--ink-muted)]"
                  }`}
                >
                  公开同读批注
                </button>
                <button
                  type="button"
                  onClick={() => setVisibility("private_self")}
                  className={`ps-ui-label rounded-full border-0 px-2.5 py-1 text-[11.5px] cursor-pointer ${
                    visibility === "private_self"
                      ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                      : "bg-transparent text-[var(--ink-muted)]"
                  }`}
                >
                  仅自己可见
                </button>
              </div>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {onDelete ? (
              <button
                type="button"
                onClick={async () => {
                  await onDelete();
                  onClose();
                }}
                className="ps-ui-label rounded-[10px] border-0 bg-transparent px-2.5 py-2 text-[12.5px] text-[var(--ink-muted)] cursor-pointer hover:text-[var(--accent-vermilion-ink)]"
              >
                删除
              </button>
            ) : null}
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSubmit()}
              className="ps-ui-label rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer disabled:opacity-50"
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
