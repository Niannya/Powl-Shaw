"use client";

import { useEffect, useRef, useSyncExternalStore, type KeyboardEvent } from "react";
import Link from "next/link";
import type { CycleWheelItem, CycleWheelProps } from "./CycleWheel";

export interface EditionStripProps {
  items: readonly CycleWheelItem[];
  activeId: string;
  mode?: CycleWheelProps["mode"];
  ariaLabel: string;
  onSelect?: ((id: string) => void) | undefined;
  className?: string;
}

function subscribeDesktopQuery(onChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const mq = window.matchMedia("(min-width: 1024px)");
  mq.addEventListener("change", onChange);
  window.addEventListener("resize", onChange);
  return () => {
    mq.removeEventListener("change", onChange);
    window.removeEventListener("resize", onChange);
  };
}

function getDesktopSnapshot(): boolean | null {
  if (typeof window === "undefined") return null;
  return window.matchMedia("(min-width: 1024px)").matches;
}

/**
 * Narrow-viewport `< 1024px` Horizontal Scrollable EditionStrip (`02 §6`, `05 §3.1`, `D74`).
 * - Completely independent from desktop `CycleWheel` (zero hidden `view-transition-name`, unmounts on `>= 1024px`).
 * - Every `<Link>` meets `>= 44×44px` touch hit area and auto-centers the `aria-current="page"` item.
 */
export function EditionStrip({
  items,
  activeId,
  mode = "edition",
  ariaLabel,
  onSelect,
  className = "",
}: Readonly<EditionStripProps>) {
  const isDesktop = useSyncExternalStore(subscribeDesktopQuery, getDesktopSnapshot, () => null);
  const activeLinkRef = useRef<HTMLAnchorElement | null>(null);
  const isCurrent = mode === "round" || mode === "activity";

  function handleKeyDown(event: KeyboardEvent<HTMLOListElement>) {
    if (items.length < 2 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = event.key === "ArrowLeft" ? -1 : 1;
    const links = event.currentTarget.querySelectorAll("a");
    const position = Array.from(links).findIndex((link) => link === event.target);
    if (position < 0) return;
    const target = links[(position + step + links.length) % links.length];
    target?.focus({ preventScroll: true });
    target?.click();
  }

  useEffect(() => {
    if (isDesktop !== false) return;
    const el = activeLinkRef.current;
    if (!el || typeof el.scrollIntoView !== "function") return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({
      inline: "center",
      block: "nearest",
      behavior: reduced ? "auto" : "smooth",
    });
  }, [activeId, isDesktop]);

  if (items.length === 0 || isDesktop === true) {
    return null;
  }

  return (
    <nav
      aria-label={ariaLabel}
      data-component="edition-strip"
      data-mode={mode}
      className={`ps-hide-scrollbar w-full min-w-0 max-w-full overflow-x-auto overscroll-x-contain border-b border-[var(--border-hair)] bg-[var(--bg-page)] lg:hidden ${className}`.trim()}
    >
      <ol onKeyDown={handleKeyDown} className="m-0 flex list-none items-center gap-1 px-1 py-1.5">
        {items.map((item) => {
          const isActive = item.id === activeId;
          return (
            <li key={item.id} className="max-w-full shrink-0">
              <Link
                {...(isActive ? { ref: activeLinkRef } : {})}
                href={item.href}
                aria-label={item.ariaLabel}
                aria-current={isActive ? "page" : undefined}
                {...(onSelect
                  ? {
                      onClick: (e) => {
                        e.preventDefault();
                        onSelect(item.id);
                      },
                    }
                  : {})}
                className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center border-b-2 px-3 no-underline transition-colors duration-[140ms] ${
                  isActive
                    ? `border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] font-semibold text-[var(--accent-vermilion-ink)] ${isCurrent ? "border-l-[2.5px]" : ""}`
                    : "border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <span
                  lang={mode === "edition" ? "en" : "zh-CN"}
                  className={
                    mode === "round" && Array.from(item.label).length === 2
                      ? "font-[family-name:var(--font-display-serif)] text-[1.06rem] font-normal tracking-[-0.02em] scale-x-[0.95] translate-y-[0.1em]"
                      : mode !== "edition"
                        ? "font-[family-name:var(--font-display-serif)] text-[15px] [overflow-wrap:anywhere]"
                        : "font-[family-name:var(--font-en)] text-[16px] tabular-nums"
                  }
                >
                  {item.label}
                </span>
                {item.sup ? (
                  <sup
                    lang="en"
                    className="ml-0.5 font-[family-name:var(--font-mono)] text-[11px] font-medium tabular-nums"
                  >
                    {item.sup}
                  </sup>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
