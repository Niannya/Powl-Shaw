"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useId, useRef, type ReactNode } from "react";

export interface PaperDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  eyebrow?: string;
  /**
   * Dismissal mode (`modern-web-guidance` `dialog`):
   * - `"any"`: light dismiss (outside click) + `Esc`
   * - `"closerequest"`: `Esc` and explicit close buttons only
   * - `"none"`: developer-controlled close only (e.g. dirty form guard)
   */
  closedBy?: "any" | "closerequest" | "none";
  maxWidthClass?: string;
  children: ReactNode;
  footer?: ReactNode;
}

/**
 * Native modal `<dialog>` (`02 §R6, §R8`, `modern-web-guidance` `dialog` Rule 1).
 * Uses `showModal()` for browser-managed inertness, top-layer stacking, focus containment, and focus return.
 * Never sets `role="dialog"` / `aria-modal` or mutates `html`/`body` `overflow`.
 */
export function PaperDialog({
  open,
  onClose,
  title,
  eyebrow,
  closedBy = "any",
  maxWidthClass = "max-w-[30rem]",
  children,
  footer,
}: Readonly<PaperDialogProps>) {
  const catalog = useSiteCopy();

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOutsideRef = useRef(false);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      const autoTarget = dialog.querySelector<HTMLElement>("[autofocus], [data-dialog-autofocus]");
      autoTarget?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
      dialog.returnValue = "";
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      onClose();
    };
    const handleCancel = (event: Event) => {
      if (closedBy === "none" && event.cancelable) {
        event.preventDefault();
      }
    };

    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("cancel", handleCancel);
    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("cancel", handleCancel);
    };
  }, [closedBy, onClose]);

  const isOutside = (clientX: number, clientY: number, el: HTMLDialogElement) => {
    const rect = el.getBoundingClientRect();
    return (
      clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom
    );
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: closedBy } as Record<string, string>)}
      onPointerDown={(e) => {
        if (closedBy !== "any" || !dialogRef.current) return;
        if (e.target !== dialogRef.current) {
          pressedOutsideRef.current = false;
          return;
        }
        pressedOutsideRef.current = isOutside(e.clientX, e.clientY, dialogRef.current);
      }}
      onPointerUp={(e) => {
        if (closedBy !== "any" || !dialogRef.current) return;
        if (
          pressedOutsideRef.current &&
          e.target === dialogRef.current &&
          isOutside(e.clientX, e.clientY, dialogRef.current)
        ) {
          dialogRef.current.close();
        }
        pressedOutsideRef.current = false;
      }}
      className={`ps-modal-dialog m-auto max-h-[calc(100dvh-2rem-var(--safe-area-top)-var(--safe-area-bottom))] w-[calc(100vw-2rem)] ${maxWidthClass} overflow-hidden border border-[var(--border-hair)] bg-[var(--bg-book-page)] p-0 text-[var(--ink-primary)]`}
    >
      <div className="flex max-h-[calc(100dvh-2rem-var(--safe-area-top)-var(--safe-area-bottom))] flex-col border-t-2 border-[var(--ink-primary)]">
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--border-hair)] px-5 py-4 sm:px-6">
          <div className="min-w-0">
            {eyebrow ? (
              <p className="m-0 mb-1 font-[family-name:var(--font-ui)] text-[0.75rem] tracking-[0.14em] text-[var(--ink-muted)]">
                {eyebrow}
              </p>
            ) : null}
            <h1
              id={titleId}
              className="m-0 font-[family-name:var(--font-display-serif)] text-[1.15rem] font-normal tracking-[0.03em] text-[var(--ink-primary)] sm:text-[1.25rem]"
            >
              {title}
            </h1>
          </div>
          {closedBy !== "none" ? (
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label={catalog.chrome.nav.mobileDrawerClose}
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-end bg-transparent px-1 font-[family-name:var(--font-ui)] text-[0.8rem] whitespace-nowrap text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline"
            >
              [ {catalog.chrome.nav.mobileDrawerClose} ]
            </button>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[0.95rem] text-[var(--ink-secondary)] sm:px-6 sm:py-5">
          {children}
        </div>

        {footer ? (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-[var(--border-hair)] px-5 py-3.5 font-[family-name:var(--font-ui)] text-[0.82rem] sm:px-6">
            {footer}
          </div>
        ) : null}
      </div>
    </dialog>
  );
}

export interface PaperDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  side?: "right" | "left" | "bottom";
  /** When true, renders as a right-side overlay sheet on `>= 640px` and a bottom sheet on `< 640px` (`07 §3.3`). */
  mobileBottom?: boolean;
  widthClass?: string;
  bodyClassName?: string;
  children: ReactNode;
}

/**
 * Top-layer paper sheet drawer (`02 §3.2, §R6`, `modern-web-guidance` `navigation-drawer` / `dialog`).
 * `0px` right-angle `--bg-book-page` sheet (`100svh` for left/right, bottom-anchored sheet for mobile reading tools).
 */
export function PaperDrawer({
  open,
  onClose,
  title,
  side = "right",
  mobileBottom = false,
  widthClass,
  bodyClassName = "min-h-0 flex-1 overflow-y-auto pr-1 [scrollbar-width:thin]",
  children,
}: Readonly<PaperDrawerProps>) {
  const catalog = useSiteCopy();

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const pressedBackdropRef = useRef<boolean>(false);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      const autoTarget = dialog.querySelector<HTMLElement>("[autofocus], [data-dialog-autofocus]");
      autoTarget?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
      dialog.returnValue = "";
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = "";
      onClose();
    };
    dialog.addEventListener("close", handleClose);
    return () => dialog.removeEventListener("close", handleClose);
  }, [onClose]);

  const layoutClass = mobileBottom
    ? ""
    : side === "bottom"
      ? "items-end justify-stretch"
      : side === "left"
        ? "items-stretch justify-start"
        : "items-stretch justify-end";

  const resolvedWidth = widthClass ?? "w-[min(20rem,84dvw)]";
  const sheetClass =
    side === "bottom" && !mobileBottom
      ? "max-h-[min(70svh,560px)] w-full border-t-2 border-t-[var(--ink-primary)]"
      : side === "left" && !mobileBottom
        ? `h-svh ${resolvedWidth} border-r border-[var(--border-hair)]`
        : `h-svh ${resolvedWidth} border-l border-[var(--border-hair)]`;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      data-paper-drawer={side}
      data-mobile-bottom={mobileBottom ? "true" : undefined}
      onPointerDown={(e) => {
        pressedBackdropRef.current = Boolean(
          sheetRef.current && !sheetRef.current.contains(e.target as Node),
        );
      }}
      onClick={(e) => {
        const shouldClose =
          pressedBackdropRef.current &&
          Boolean(sheetRef.current && !sheetRef.current.contains(e.target as Node));
        pressedBackdropRef.current = false;
        if (shouldClose) {
          dialogRef.current?.close();
        }
      }}
      className={`ps-paper-drawer inset-0 m-0 h-full max-h-none w-full max-w-none border-0 bg-transparent p-0 text-[var(--ink-primary)] ${layoutClass}`}
    >
      <div
        ref={sheetRef}
        className={`ps-drawer-sheet flex flex-col overflow-hidden bg-[var(--bg-book-page)] p-5 ${sheetClass}`}
      >
        <div className="mb-3 flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hair)] pb-2.5">
          <h1
            id={titleId}
            className="m-0 min-w-0 truncate font-[family-name:var(--font-display-serif)] text-[1.05rem] font-normal tracking-[0.04em] text-[var(--ink-primary)]"
          >
            {title}
          </h1>
          <button
            type="button"
            autoFocus
            onClick={() => dialogRef.current?.close()}
            className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center bg-transparent px-2 font-[family-name:var(--font-ui)] text-[0.8rem] whitespace-nowrap text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
          >
            [ {catalog.chrome.nav.mobileDrawerClose} ]
          </button>
        </div>
        <div className={bodyClassName}>{children}</div>
      </div>
    </dialog>
  );
}
