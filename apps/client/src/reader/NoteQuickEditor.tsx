import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Icon } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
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
  }) => Promise<string | void> | void;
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
  const inFlight = useRef<symbol | null>(null);
  useLayoutEffect(
    () => () => {
      inFlight.current = null;
    },
    [open],
  );
  const [error, setError] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const initialDraftRef = useRef(initialNote);

  useEffect(() => {
    if (!open) return;
    setNote(initialNote);
    setError("");
    initialDraftRef.current = initialNote;
    setColor(initialColor);
    setVisibility(initialVisibility);
    const id = window.setTimeout(() => textareaRef.current?.focus(), 60);
    return () => window.clearTimeout(id);
  }, [open, initialNote, initialColor, initialVisibility]);

  useLayoutEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const fallback = dialogRef.current
      ?.closest<HTMLElement>(".ps-reader-root")
      ?.querySelector<HTMLElement>(".reader-stage");
    restoreFocusRef.current = opener;
    return () => {
      const target = opener?.isConnected ? opener : fallback?.isConnected ? fallback : null;
      target?.focus({ preventScroll: true });
      if (restoreFocusRef.current === opener) restoreFocusRef.current = null;
    };
  }, [open]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    return () => {
      if (dialog.open) {
        if (typeof dialog.close === "function") dialog.close();
        else dialog.removeAttribute("open");
      }
    };
  }, [open]);

  const isDirty =
    note !== initialDraftRef.current || color !== initialColor || visibility !== initialVisibility;
  const requestClose = () => {
    if (saving || inFlight.current) return;
    if (isDirty && !window.confirm("笔记尚未保存，确定要关闭吗？")) return;
    onClose();
  };

  useBackHandler(open, requestClose);

  if (!open) return null;

  const activeSwatch = HIGHLIGHT_SWATCHES.find((s) => s.color === color) ?? HIGHLIGHT_SWATCHES[0]!;
  const swatchHex = isDark ? activeSwatch.nightHex : activeSwatch.dayHex;

  const handleSubmit = async (remove = false) => {
    if (saving || inFlight.current) return;
    const hasInitialNote = initialDraftRef.current.trim().length > 0;
    const hasUnsavedNote = !hasInitialNote && note.trim().length > 0;
    if (
      remove &&
      (hasInitialNote || hasUnsavedNote) &&
      !window.confirm(
        hasUnsavedNote
          ? "删除划线并丢弃尚未保存的笔记？"
          : `删除划线和笔记？${isCoReading ? "讨论中的公开批注仍会保留。" : ""}`,
      )
    )
      return;
    const request = Symbol();
    inFlight.current = request;
    setSaving(true);
    try {
      setError("");
      const warning = remove
        ? await onDelete?.()
        : await onSave({ note: note.trim(), color, visibility });
      if (inFlight.current !== request) return;
      if (warning) setError(warning);
      else onClose();
    } catch {
      if (inFlight.current === request)
        setError(remove ? "删除失败，请重试。" : "笔记未能保存，请重试。");
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        setSaving(false);
      }
    }
  };

  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (
      event.defaultPrevented ||
      !(event.ctrlKey || event.metaKey) ||
      event.key !== "Enter" ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    event.preventDefault();
    if (!saving) void handleSubmit();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label={isCoReading ? "写共读批注" : "写笔记"}
      className="fixed inset-0 z-50 m-0 flex max-h-none max-w-none items-end justify-center border-0 bg-transparent p-0 sm:items-center sm:p-4"
      style={{ paddingBottom: "var(--ps-ime-bottom)" }}
      onKeyDown={onDialogKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
    >
      <button
        type="button"
        aria-label="收起编辑器"
        disabled={saving}
        onClick={requestClose}
        className="fixed inset-0 border-0 bg-[var(--ps-reader-scrim)] p-0 cursor-default"
      />
      <div
        className="reader-note ps-surface-mist relative z-10 w-full max-w-[540px] rounded-t-[20px] border border-[var(--ps-border-card-strong)] p-4 shadow-[var(--ps-shadow-float)] sm:rounded-[18px]"
        style={{ paddingBottom: "calc(16px + var(--ps-safe-bottom))" }}
      >
        {error && (
          <p role="alert" className="ps-ui-label mb-2 text-[var(--accent-vermilion-ink)]">
            {error}
          </p>
        )}
        <div className="mb-3 flex items-start justify-between gap-3">
          <blockquote
            className="ps-marginalia m-0 line-clamp-2 flex-1 border-l-[2.5px] pl-2.5 text-[13px] leading-relaxed text-[var(--ink-secondary)]"
            style={{ borderColor: swatchHex }}
          >
            {quoteText}
          </blockquote>
          <button
            type="button"
            aria-label="关闭笔记编辑器"
            disabled={saving}
            onClick={requestClose}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            <Icon name="x" size={17} />
          </button>
        </div>

        {/* Textarea */}
        <textarea
          aria-label={isCoReading ? "批注内容" : "笔记内容"}
          ref={textareaRef}
          autoFocus
          readOnly={saving}
          rows={4}
          maxLength={2000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={isCoReading ? "写下你的同读批注或想法…" : "写下这一刻的读书笔记…"}
          className="ps-prose w-full resize-none rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3 text-[16px] leading-relaxed text-[var(--ink-primary)] focus-visible:border-[var(--border-control)] focus-visible:outline-2 focus-visible:outline-[var(--border-control)] focus-visible:outline-offset-2"
        />
        <div
          className="mt-1 text-right ps-tabular text-[11px] text-[var(--ink-secondary)]"
          aria-live="polite"
        >
          {note.length} / 2000
        </div>

        {/* Bottom Controls */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              {HIGHLIGHT_SWATCHES.map((s) => {
                const hex = isDark ? s.nightHex : s.dayHex;
                const active = s.color === color;
                return (
                  <button
                    key={s.color}
                    type="button"
                    aria-label={s.label}
                    aria-pressed={active}
                    disabled={saving}
                    onClick={() => setColor(s.color)}
                    className="flex h-11 w-11 items-center justify-center border-0 bg-transparent cursor-pointer p-0"
                  >
                    <span
                      className={`flex h-[22px] w-[22px] items-center justify-center rounded-full ${
                        active
                          ? "ring-2 ring-[var(--ink-primary)] ring-offset-1 ring-offset-[var(--bg-sheet)]"
                          : ""
                      }`}
                      style={{ backgroundColor: hex }}
                    >
                      {active ? (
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

            {isCoReading ? (
              <div className="ml-1 inline-flex rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-whisper)] p-0.5">
                <button
                  type="button"
                  aria-pressed={visibility === "public"}
                  disabled={saving}
                  onClick={() => setVisibility("public")}
                  className={`ps-ui-label rounded-full border-0 px-2.5 py-1 text-[12px] cursor-pointer ${
                    visibility === "public"
                      ? "bg-[var(--bg-sheet)] text-[var(--accent-vermilion-ink)] shadow-xs"
                      : "bg-transparent text-[var(--ink-secondary)]"
                  }`}
                >
                  公开同读批注
                </button>
                <button
                  type="button"
                  aria-pressed={visibility === "private_self"}
                  disabled={saving}
                  onClick={() => setVisibility("private_self")}
                  className={`ps-ui-label rounded-full border-0 px-2.5 py-1 text-[12px] cursor-pointer ${
                    visibility === "private_self"
                      ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                      : "bg-transparent text-[var(--ink-secondary)]"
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
                disabled={saving}
                type="button"
                onClick={() => void handleSubmit(true)}
                className="ps-ui-label rounded-[10px] border-0 bg-transparent px-2.5 py-2 text-[12.5px] text-[var(--ink-secondary)] cursor-pointer hover:text-[var(--accent-vermilion-ink)]"
              >
                删除
              </button>
            ) : null}
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSubmit()}
              className="ps-ui-label rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer disabled:cursor-wait"
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
