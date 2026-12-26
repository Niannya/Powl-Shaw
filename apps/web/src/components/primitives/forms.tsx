"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import {
  useEffect,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type ChangeEvent,
  type FocusEvent,
  type InvalidEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { PaperDialog } from "./overlays";

export interface DelayedLoadingTextProps {
  active?: boolean;
  delayMs?: number;
  label?: string;
  minHeightClass?: string;
  className?: string;
}

/**
 * Pure typographic delayed loading indicator (`02 §R1.4`, `D59`, Redline #1):
 * Reserves deterministic height (`CLS = 0`) and renders `「正在取卷……」` only after `400ms`.
 * Strictly zero rotating spinners and zero skeleton shimmer.
 */
export function DelayedLoadingText({
  active = true,
  delayMs = 400,
  label: customLabel,
  minHeightClass = "min-h-[var(--lh)]",
  className = "",
}: Readonly<DelayedLoadingTextProps>) {
  const catalog = useSiteCopy();
  const label = customLabel ?? catalog.chrome.status.loadingDelayed;

  const [elapsed, setElapsed] = useState(false);

  useEffect(() => {
    if (!active || delayMs <= 0) return;
    const timer = window.setTimeout(() => setElapsed(true), delayMs);
    return () => {
      window.clearTimeout(timer);
      setElapsed(false);
    };
  }, [active, delayMs]);

  const showLabel = active && (delayMs <= 0 || elapsed);

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-center ${minHeightClass} font-[family-name:var(--font-marginalia)] text-[0.9rem] text-[var(--ink-muted)] ${className}`.trim()}
    >
      {showLabel ? <span>「{label}」</span> : null}
    </div>
  );
}

export interface PaperButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary";
  busy?: boolean;
  busyLabel?: string;
}

/**
 * Standard `0px` right-angle typographic button (`02 §R8`, `D40`, `D59`):
 * - `primary`: `1px solid var(--ink-primary)`, `13.6px` `--font-ui`, `120ms` hover inverts to solid ink + paper text
 * - `secondary`: frameless `[ label ]` bracket action with `1px` underline on hover
 * - `:disabled`: `--ink-muted` text + `1px dashed var(--border-control)`, `cursor: not-allowed` (zero `opacity < 1`)
 */
export function PaperButton({
  variant = "primary",
  busy = false,
  busyLabel: customBusyLabel,
  disabled,
  children,
  className = "",
  type = "button",
  ...rest
}: Readonly<PaperButtonProps>) {
  const catalog = useSiteCopy();
  const busyLabel = customBusyLabel ?? catalog.chrome.status.loadingDelayed;

  const isDisabled = Boolean(disabled || busy);

  if (variant === "secondary") {
    return (
      <button
        type={type}
        disabled={isDisabled}
        className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 bg-transparent px-2 font-[family-name:var(--font-ui)] text-[0.82rem] tracking-[0.02em] underline-offset-[0.2em] transition-colors duration-[120ms] ease-[var(--ease-editorial)] ${
          isDisabled
            ? "cursor-not-allowed border-b border-dashed border-[var(--border-control)] text-[var(--ink-muted)]"
            : "cursor-pointer text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
        } ${className}`.trim()}
        {...rest}
      >
        <span aria-hidden="true">[</span>
        <span className="inline-flex items-center gap-1.5">{busy ? busyLabel : children}</span>
        <span aria-hidden="true">]</span>
      </button>
    );
  }

  return (
    <button
      type={type}
      disabled={isDisabled}
      data-tone="core"
      className={`${
        isDisabled
          ? "inline-flex min-h-[44px] cursor-not-allowed items-center justify-center gap-1.5 border border-dashed border-[var(--border-control)] bg-transparent px-5 font-[family-name:var(--font-ui)] text-[0.82rem] tracking-[0.02em] text-[var(--ink-muted)]"
          : "ps-action-btn min-h-[44px] gap-1.5 px-5 font-[family-name:var(--font-ui)] text-[0.82rem] tracking-[0.02em]"
      } ${className}`.trim()}
      {...rest}
    >
      {busy ? busyLabel : children}
    </button>
  );
}

export interface DangerConfirmActionProps {
  label: string;
  confirmTitle: string;
  confirmDescription: ReactNode;
  confirmActionLabel?: string;
  cancelActionLabel?: string;
  disabled?: boolean;
  onConfirm: () => void | Promise<void>;
  className?: string;
}

/**
 * Orthogonal main-ink `[ ✕ ... ]` destructive action with mandatory secondary `<dialog>` confirmation (`02 §R8`, `D59`).
 * Never uses vermilion (reserved for `！` validation errors); places `autoFocus` on the safe cancel button.
 */
export function DangerConfirmAction({
  label,
  confirmTitle,
  confirmDescription,
  confirmActionLabel,
  cancelActionLabel: customCancelActionLabel,
  disabled = false,
  onConfirm,
  className = "",
}: Readonly<DangerConfirmActionProps>) {
  const catalog = useSiteCopy();
  const cancelActionLabel = customCancelActionLabel ?? catalog.chrome.nav.mobileDrawerClose;

  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const prefix = catalog.chrome.status.dangerPrefix;
  const normalizedLabel = label.startsWith(prefix) ? label : `${prefix} ${label}`;

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await onConfirm();
      setOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className={`inline-flex min-h-[44px] items-center bg-transparent px-2 font-[family-name:var(--font-ui)] text-[0.82rem] tracking-[0.02em] underline-offset-[0.2em] ${
          disabled
            ? "cursor-not-allowed border-b border-dashed border-[var(--border-control)] text-[var(--ink-muted)]"
            : "cursor-pointer text-[var(--ink-primary)] hover:underline"
        } ${className}`.trim()}
      >
        [ {normalizedLabel} ]
      </button>

      <PaperDialog
        open={open}
        onClose={() => !submitting && setOpen(false)}
        title={confirmTitle}
        closedBy={submitting ? "none" : "closerequest"}
        footer={
          <>
            <button
              type="button"
              autoFocus
              disabled={submitting}
              onClick={() => setOpen(false)}
              data-tone="core"
              className="ps-action-btn min-h-[44px] px-4 font-[family-name:var(--font-ui)] text-[0.82rem]"
            >
              {cancelActionLabel}
            </button>
            <PaperButton
              variant="secondary"
              busy={submitting}
              onClick={() => void handleConfirm()}
              className="text-[var(--ink-primary)]"
            >
              {confirmActionLabel ?? normalizedLabel}
            </PaperButton>
          </>
        }
      >
        <div className="leading-[1.8]">{confirmDescription}</div>
      </PaperDialog>
    </>
  );
}

export interface FieldErrorProps {
  id?: string | undefined;
  message?: string | null | undefined;
  className?: string | undefined;
}

/**
 * Form validation error line (`02 §R1.4, §R8`, `D59`):
 * Exclusively pairs fullwidth `！` prefix with `--accent-vermilion-ink` (`>= 7.19:1` AAA).
 */
export function FieldError({ id, message, className = "" }: Readonly<FieldErrorProps>) {
  const catalog = useSiteCopy();

  if (!message) return null;
  const prefix = catalog.chrome.status.errorPrefix;
  return (
    <p
      id={id}
      role="alert"
      className={`m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[0.8rem] leading-[1.5] text-[var(--accent-vermilion-ink)] ${className}`.trim()}
    >
      <span aria-hidden="true">{prefix}</span>
      {message}
    </p>
  );
}

export interface StatusNoticeProps {
  variant: "success" | "error" | "info";
  children: ReactNode;
  className?: string;
}

/**
 * Feedback notice (`02 §R1.4, §R8`, `D59`):
 * `success` strictly uses `--ink-primary` + `✓` prefix (zero green hues allowed).
 */
export function StatusNotice({ variant, children, className = "" }: Readonly<StatusNoticeProps>) {
  const catalog = useSiteCopy();

  const { successPrefix, errorPrefix } = catalog.chrome.status;
  const colorClass =
    variant === "error"
      ? "border-[var(--accent-vermilion-ink)] text-[var(--accent-vermilion-ink)]"
      : variant === "success"
        ? "border-[var(--ink-primary)] text-[var(--ink-primary)]"
        : "border-[var(--border-hair)] text-[var(--ink-secondary)]";

  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      aria-live="polite"
      className={`border-l-2 bg-[var(--bg-subtle)] px-3.5 py-2.5 font-[family-name:var(--font-ui)] text-[0.82rem] leading-[1.65] ${colorClass} ${className}`.trim()}
    >
      {variant === "success" ? <span className="mr-1.5">{successPrefix}</span> : null}
      {variant === "error" ? <span className="mr-1">{errorPrefix}</span> : null}
      {children}
    </div>
  );
}

type NativeField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

type FormCopyDict = ReturnType<typeof useExtraCopy<"forms">>;

function syncFieldValidity(field: NativeField | null, formCopy: FormCopyDict) {
  if (!field || field.type === "password") return;
  let error = "";
  if (field.required && field.value !== "" && !field.value.trim()) error = formCopy.spaces;
  if (!(field instanceof HTMLSelectElement) && field.value !== "") {
    // Browser length constraints don't apply to programmatically restored values.
    if (field.minLength > field.value.length) error = formCopy.tooShort(field.minLength);
    if (field.maxLength >= 0 && field.value.length > field.maxLength)
      error = formCopy.tooLong(field.maxLength);
  }
  field.setCustomValidity(error);
}

function fieldMessage(field: NativeField, formCopy: FormCopyDict) {
  const { validity } = field;
  if (validity.valueMissing)
    return field instanceof HTMLSelectElement ? formCopy.select : formCopy.required;
  if (field instanceof HTMLInputElement) {
    if (validity.patternMismatch && field.title) return field.title;
    if (field.type === "number") {
      if (validity.rangeUnderflow) return formCopy.minimum(field.min);
      if (validity.rangeOverflow) return formCopy.maximum(field.max);
      if (validity.stepMismatch && (!field.step || field.step === "1")) return formCopy.integer;
    }
  }

  return field.validationMessage;
}

/** Leave the first edit quiet. After blur or a submit attempt, explain errors next to
 * the control and clear them as soon as the value is corrected. */
function useFieldValidity<T extends NativeField>(
  value: unknown,
  onBlur?: (event: FocusEvent<T>) => void,
  onChange?: (event: ChangeEvent<T>) => void,
  onInvalid?: (event: InvalidEvent<T>) => void,
) {
  const formCopy = useExtraCopy("forms");
  const [issue, setIssue] = useState<{ value: string; message: string } | null>(null);
  const check = (field: T) => {
    syncFieldValidity(field, formCopy);
    setIssue({ value: field.value, message: fieldMessage(field, formCopy) });
  };
  return {
    message: issue && (value == null || String(value) === issue.value) ? issue.message : null,
    handlers: {
      // Recheck controlled values replaced by an import, a successful save or a form reset.
      ref: (field: T | null) => syncFieldValidity(field, formCopy),
      onBlur(event: FocusEvent<T>) {
        // Inserting an error during pointerdown can move the submit button out
        // from under the pointer. Let the browser fire invalid on submission.
        const next = event.relatedTarget;
        const submitting =
          next instanceof HTMLButtonElement &&
          next.type === "submit" &&
          next.form &&
          next.form === event.currentTarget.form &&
          !next.formNoValidate &&
          !next.form.noValidate;
        if (!submitting) check(event.currentTarget);
        onBlur?.(event);
      },
      onChange(event: ChangeEvent<T>) {
        if (issue) check(event.currentTarget);
        else syncFieldValidity(event.currentTarget, formCopy);
        onChange?.(event);
      },
      onInvalid(event: InvalidEvent<T>) {
        check(event.currentTarget);
        onInvalid?.(event);
      },
    },
  };
}

export interface HairlineInputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: string;
  error?: string | null;
  containerClassName?: string;
}

/**
 * Bottom-hairline input (`02 §R8`, `D56`, `modern-web-guidance` `validate-input-after-interaction`):
 * - Places hint *above* input so mobile keyboards & autofill popovers never cover format rules
 * - Uses `1px solid var(--border-control)` (`>= 3.13:1` WCAG 1.4.11) widening to `2px solid var(--ink-primary)` on focus
 * - Defers native validation feedback until blur/submit interaction (`aria-invalid` starts `"false"` unless server `error` is passed)
 */
export function HairlineInput({
  label,
  hint,
  error,
  id: providedId,
  disabled,
  containerClassName = "",
  className = "",
  onBlur,
  onChange,
  onInvalid,
  ...rest
}: Readonly<HairlineInputProps>) {
  const autoId = useId();
  const inputId = providedId ?? autoId;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const validity = useFieldValidity<HTMLInputElement>(rest.value, onBlur, onChange, onInvalid);
  const activeError = error || validity.message;
  const describedBy = [hint ? hintId : null, activeError ? errorId : null]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={`flex flex-col ${containerClassName}`.trim()}>
      <label
        htmlFor={inputId}
        className="mb-1 font-[family-name:var(--font-ui)] text-[0.82rem] font-medium tracking-[0.02em] text-[var(--ink-primary)]"
      >
        {label}
      </label>
      {hint ? (
        <span
          id={hintId}
          className="mb-1.5 font-[family-name:var(--font-ui)] text-[0.76rem] leading-[1.5] text-[var(--ink-muted)]"
        >
          {hint}
        </span>
      ) : null}
      <input
        id={inputId}
        disabled={disabled}
        aria-invalid={activeError ? "true" : "false"}
        aria-describedby={describedBy || undefined}
        {...validity.handlers}
        className={`ps-hairline-field min-h-[42px] w-full bg-transparent px-0 py-1.5 font-[family-name:var(--font-body-serif)] text-[16px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] sm:text-[0.98rem] ${
          disabled
            ? "cursor-not-allowed border-0 border-b border-dashed border-[var(--border-control)] text-[var(--ink-muted)]"
            : activeError
              ? "border-0 border-b-2 border-[var(--accent-vermilion-ink)]"
              : "border-0 border-b border-[var(--border-control)] focus:border-b-2 focus:border-[var(--ink-primary)]"
        } ${className}`.trim()}
        {...rest}
      />
      <FieldError id={errorId} message={activeError} />
    </div>
  );
}

export interface HairlineTextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  hint?: string;
  error?: string | null;
  containerClassName?: string;
}

export function HairlineTextarea({
  label,
  hint,
  error,
  id: providedId,
  disabled,
  rows = 4,
  containerClassName = "",
  className = "",
  onBlur,
  onChange,
  onInvalid,
  ...rest
}: Readonly<HairlineTextareaProps>) {
  const autoId = useId();
  const validity = useFieldValidity<HTMLTextAreaElement>(rest.value, onBlur, onChange, onInvalid);
  const textareaId = providedId ?? autoId;
  const hintId = `${textareaId}-hint`;
  const errorId = `${textareaId}-error`;
  const activeError = error || validity.message;
  const describedBy = [hint ? hintId : null, activeError ? errorId : null]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={`flex flex-col ${containerClassName}`.trim()}>
      <label
        htmlFor={textareaId}
        className="mb-1 font-[family-name:var(--font-ui)] text-[0.82rem] font-medium tracking-[0.02em] text-[var(--ink-primary)]"
      >
        {label}
      </label>
      {hint ? (
        <span
          id={hintId}
          className="mb-1.5 font-[family-name:var(--font-ui)] text-[0.76rem] leading-[1.5] text-[var(--ink-muted)]"
        >
          {hint}
        </span>
      ) : null}
      <textarea
        id={textareaId}
        rows={rows}
        disabled={disabled}
        {...validity.handlers}
        aria-invalid={activeError ? "true" : "false"}
        aria-describedby={describedBy || undefined}
        className={`ps-hairline-field w-full resize-y bg-transparent px-0 py-2 font-[family-name:var(--font-body-serif)] text-[16px] leading-[1.8] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] sm:text-[0.98rem] ${
          disabled
            ? "cursor-not-allowed border-0 border-b border-dashed border-[var(--border-control)] text-[var(--ink-muted)]"
            : activeError
              ? "border-0 border-b-2 border-[var(--accent-vermilion-ink)]"
              : "border-0 border-b border-[var(--border-control)] focus:border-b-2 focus:border-[var(--ink-primary)]"
        } ${className}`.trim()}
        {...rest}
      />
      <FieldError id={errorId} message={activeError} />
    </div>
  );
}

export interface HairlineSelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  hint?: string;
  error?: string | null;
  containerClassName?: string;
}

export function HairlineSelect({
  label,
  hint,
  error,
  id: providedId,
  disabled,
  children,
  containerClassName = "",
  className = "",
  onBlur,
  onChange,
  onInvalid,
  ...rest
}: Readonly<HairlineSelectProps>) {
  const autoId = useId();
  const validity = useFieldValidity<HTMLSelectElement>(rest.value, onBlur, onChange, onInvalid);
  const selectId = providedId ?? autoId;
  const hintId = `${selectId}-hint`;
  const errorId = `${selectId}-error`;
  const activeError = error || validity.message;
  const describedBy = [hint ? hintId : null, activeError ? errorId : null]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={`flex flex-col ${containerClassName}`.trim()}>
      <label
        htmlFor={selectId}
        className="mb-1 font-[family-name:var(--font-ui)] text-[0.82rem] font-medium tracking-[0.02em] text-[var(--ink-primary)]"
      >
        {label}
      </label>
      {hint ? (
        <span
          id={hintId}
          className="mb-1.5 font-[family-name:var(--font-ui)] text-[0.76rem] leading-[1.5] text-[var(--ink-muted)]"
        >
          {hint}
        </span>
      ) : null}
      <select
        id={selectId}
        disabled={disabled}
        {...validity.handlers}
        aria-invalid={activeError ? "true" : "false"}
        aria-describedby={describedBy || undefined}
        className={`ps-hairline-field min-h-[42px] w-full bg-[var(--bg-book-page)] px-1 py-1.5 font-[family-name:var(--font-ui)] text-[16px] text-[var(--ink-primary)] sm:text-[0.85rem] ${
          disabled
            ? "cursor-not-allowed border-0 border-b border-dashed border-[var(--border-control)] text-[var(--ink-muted)]"
            : activeError
              ? "border-0 border-b-2 border-[var(--accent-vermilion-ink)]"
              : "border-0 border-b border-[var(--border-control)] focus:border-b-2 focus:border-[var(--ink-primary)]"
        } ${className}`.trim()}
        {...rest}
      >
        {children}
      </select>
      <FieldError id={errorId} message={activeError} />
    </div>
  );
}
