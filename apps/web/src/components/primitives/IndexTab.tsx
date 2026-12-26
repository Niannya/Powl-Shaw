import type { KeyboardEvent, ReactNode } from "react";
import Link from "next/link";

export type IndexTabProps = {
  active?: boolean;
  href?: string;
  onClick?: () => void;
  disabled?: boolean;
  count?: number | undefined;
  children: ReactNode;
  className?: string;
} & ({ mode?: "filter"; tabId?: never } | { mode: "tabs"; tabId: string });

function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;

  const current = event.currentTarget;
  const list = current.closest('[role="tablist"]');
  if (!list) return;
  const tabs = Array.from(
    list.querySelectorAll<HTMLButtonElement>(':scope > button[role="tab"]:enabled'),
  );
  const index = tabs.indexOf(current);
  if (index < 0) return;

  event.preventDefault();
  const offset = event.key === "ArrowLeft" ? -1 : 1;
  const next =
    event.key === "Home"
      ? tabs[0]
      : event.key === "End"
        ? tabs.at(-1)
        : tabs[(index + offset + tabs.length) % tabs.length];
  if (next && next !== current) {
    next.focus();
    next.click();
  }
}

/** Keep control targets mounted while only rendering the active pane's contents. */
export function IndexTabPanel({
  tabId,
  active,
  children,
}: Readonly<{ tabId: string | undefined; active: boolean; children: ReactNode }>) {
  if (!tabId) return children;
  return (
    <div
      id={`${tabId}-panel`}
      role="tabpanel"
      aria-labelledby={tabId}
      hidden={!active}
      tabIndex={active ? 0 : undefined}
    >
      {active ? children : null}
    </div>
  );
}

/**
 * Right-angle frameless `IndexTab` (`02 §R8`, `D40`) replacing pills/capsules sitewide.
 * Built-in `min-height: 44px` transparent touch target (`D57`); selected state displays a `2px solid var(--ink-primary)` bottom rule.
 */
export function IndexTab({
  mode,
  tabId,
  active = false,
  href,
  onClick,
  disabled = false,
  count,
  children,
  className = "",
}: Readonly<IndexTabProps>) {
  const baseClasses =
    "relative inline-flex min-h-[44px] items-center gap-1.5 px-2.5 font-[family-name:var(--font-ui)] text-[0.82rem] tracking-[0.02em] no-underline transition-colors duration-[120ms] ease-[var(--ease-editorial)]";

  const stateClasses = disabled
    ? "cursor-not-allowed border-b border-dashed border-[var(--border-control)] text-[var(--ink-muted)]"
    : active
      ? "border-b-2 border-[var(--ink-primary)] font-medium text-[var(--ink-primary)]"
      : "border-b-2 border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]";

  const inner = (
    <>
      <span>{children}</span>
      {count !== undefined ? (
        <span className="font-[family-name:var(--font-mono)] text-[0.72rem] tabular-nums text-[var(--ink-muted)]">
          {count}
        </span>
      ) : null}
    </>
  );

  if (href && !disabled) {
    return (
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        className={`${baseClasses} ${stateClasses} ${className}`.trim()}
      >
        {inner}
      </Link>
    );
  }

  const panelId = mode === "tabs" && tabId ? `${tabId}-panel` : undefined;
  return (
    <button
      type="button"
      role={panelId ? "tab" : undefined}
      aria-pressed={panelId ? undefined : active}
      aria-selected={panelId ? active : undefined}
      id={panelId ? tabId : undefined}
      aria-controls={panelId}
      tabIndex={panelId ? (active && !disabled ? 0 : -1) : undefined}
      onKeyDown={panelId ? handleTabKeyDown : undefined}
      disabled={disabled}
      onClick={onClick}
      className={`cursor-pointer bg-transparent ${baseClasses} ${stateClasses} ${className}`.trim()}
    >
      {inner}
    </button>
  );
}
