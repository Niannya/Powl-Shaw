"use client";

import {
  ViewTransition,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import styles from "./CycleWheel.module.css";

export interface CycleWheelItem {
  readonly id: string;
  readonly label: string;
  /** Optional superscript year for `/events` season wheel (e.g. `26` -> `冬²⁶`). */
  readonly sup?: string;
  readonly editionNumber?: number;
  readonly title?: string;
  readonly href: string;
  readonly ariaLabel: string;
}

export interface CycleWheelProps {
  items: readonly CycleWheelItem[];
  activeId: string;
  mode?: "edition" | "season" | "round" | "activity";
  ariaLabel: string;
  /**
   * Optional shared `<ViewTransition name={...}>` mounted ONLY on `>= 1024px` desktop
   * when `prefers-reduced-motion` is not active (`02 §6`, `D75`).
   * Strictly omitted on `< 1024px` so zero hidden DOM ever holds a duplicate `view-transition-name`.
   */
  focusViewTransitionName?: string | undefined;
  /** Optional in-page callback for interactive specimen demos; omitted in full route mode. */
  onSelect?: ((id: string) => void) | undefined;
  className?: string;
}

const WINDOW_OFFSETS = [-2, -1, 0, 1, 2, 3, 4] as const;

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

function subscribeReducedMotion(onChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mq.addEventListener("change", onChange);

  return () => mq.removeEventListener("change", onChange);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === "undefined") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function wrapIndex(index: number, length: number): number {
  return ((index % length) + length) % length;
}

function isWrapSeam(prevIdx: number, currIdx: number, length: number): boolean {
  if (length < 2) return false;

  return (prevIdx === length - 1 && currIdx === 0) || (prevIdx === 0 && currIdx === length - 1);
}

function slotTypographyClass(offset: number, mode: "edition" | "season"): string {
  if (mode === "season") {
    switch (offset) {
      case 0:
        return "text-[108px] leading-[0.88] font-semibold text-[var(--accent-vermilion)]";
      case -1:
      case 1:
        return "text-[36px] leading-[1.08] font-light text-[var(--ink-secondary)]";
      case -2:
      case 2:
        return "text-[24px] leading-[1.14] font-light text-[var(--ink-muted)]";
      case 3:
        return "text-[18px] leading-[1.2] font-normal text-[var(--ink-muted)]";
      default:
        return "text-[14px] leading-[1.22] font-normal text-[var(--ink-muted)]";
    }
  }

  /* `02 §4.1`: Newsreader weight `300` strictly `>= 24px`; `18px`/`14px` use `font-normal` (`400`); all slots >= 4.5:1 AA */
  switch (offset) {
    case 0:
      return "text-[108px] leading-[0.88] font-semibold text-[var(--accent-vermilion)]";
    case -1:
    case 1:
      return "text-[36px] leading-[1.08] font-light text-[var(--ink-secondary)]";
    case -2:
    case 2:
      return "text-[24px] leading-[1.14] font-light text-[var(--ink-muted)]";
    case 3:
      return "text-[18px] leading-[1.2] font-normal text-[var(--ink-muted)]";
    default:
      return "text-[14px] leading-[1.22] font-normal text-[var(--ink-muted)]";
  }
}

/**
 * Refactoring UI §2.1, §4.1, §4.5. The active name and its vermilion rule
 * lead. The two neighbours are secondary and the year is marginalia.
 * Current names use the available measure and the §05 season and neighbour
 * ceilings. Archive editions retain their seven-slot numeral wheel.
 * - Strictly vertical `flex-direction: column`, `position: sticky; top: calc(var(--shell-total-h) + 2rem)`, zero header above wheel.
 * - Unmounts completely on `< 1024px` (`isDesktop === false`) so zero hidden DOM holds `view-transition-name`.
 * - Renders a `1px dashed var(--border-hair)` seam divider wherever the circular window wraps between oldest and newest entries.
 * - The focus mark has its own geometry, independent of glyph metrics.
 * - Supports native `<nav><ol><Link>`, `aria-current="page"`, and `ArrowUp` / `ArrowDown` keyboard cycling.
 */
export function CycleWheel({
  items,
  activeId,
  mode = "edition",
  ariaLabel,
  focusViewTransitionName,
  onSelect,
  className = "",
}: Readonly<CycleWheelProps>) {
  const router = useRouter();
  const listRef = useRef<HTMLOListElement | null>(null);
  const isDesktop = useSyncExternalStore(subscribeDesktopQuery, getDesktopSnapshot, () => null);
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    () => true,
  );

  const activeIndex = Math.max(
    0,
    items.findIndex((item) => item.id === activeId),
  );
  const isCurrent = mode === "round" || mode === "activity";
  const navigate = useCallback(
    (delta: number) => {
      const nextItem = items[wrapIndex(activeIndex + delta, items.length)];
      if (!nextItem) return;
      if (onSelect) onSelect(nextItem.id);
      else router.push(nextItem.href);
    },
    [activeIndex, items, onSelect, router],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLOListElement>) => {
      if (items.length < 2 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      listRef.current
        ?.querySelector<HTMLElement>('[aria-current="page"]')
        ?.focus({ preventScroll: true });
      navigate(event.key === "ArrowUp" ? -1 : 1);
    },
    [items.length, navigate],
  );

  // Only a deliberate vertical scroll over the wheel changes the selected
  // volume. Leave zoom gestures, horizontal swipes and page scrolling alone.
  const lastStep = useRef(-Infinity);
  useEffect(() => {
    const list = listRef.current;
    if (!isCurrent || !isDesktop || !list || items.length < 2) return;
    function turn(event: WheelEvent) {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        Math.abs(event.deltaY) <= Math.abs(event.deltaX)
      )
        return;
      event.preventDefault();
      if (event.timeStamp - lastStep.current < 220) return;
      lastStep.current = event.timeStamp;
      navigate(Math.sign(event.deltaY));
    }
    list.addEventListener("wheel", turn, { passive: false });
    return () => list.removeEventListener("wheel", turn);
  }, [isCurrent, isDesktop, items.length, navigate]);

  const previousId = useRef(activeId);
  useEffect(() => {
    const previous = previousId.current;
    previousId.current = activeId;
    if (!isCurrent || previous === activeId || reducedMotion || !listRef.current) return;
    const forward = items[wrapIndex(activeIndex - 1, items.length)]?.id === previous;
    for (const glyph of listRef.current.querySelectorAll<HTMLElement>("[data-wheel-name]")) {
      glyph.animate?.(
        [
          { transform: forward ? "translateY(0.5em)" : "translateY(-0.5em)" },
          { transform: "none" },
        ],
        { duration: 180, easing: "ease-out" },
      );
    }
  }, [activeId, activeIndex, isCurrent, items, reducedMotion]);

  // Completely unmount on `< 1024px` client viewports so zero hidden DOM exists.
  if (items.length === 0 || isDesktop === false) {
    return null;
  }

  const count = Math.min(items.length, isCurrent ? 3 : WINDOW_OFFSETS.length);
  const first = Math.max(0, 2 - Math.floor((count - 1) / 2));
  const slots = WINDOW_OFFSETS.slice(first, first + count).map((offset) => {
    const itemIndex = wrapIndex(activeIndex + offset, items.length);
    return { offset, itemIndex, item: items[itemIndex]! };
  });

  const canAttachViewTransition =
    !isCurrent && isDesktop === true && !reducedMotion && Boolean(focusViewTransitionName);

  const fontClass =
    mode === "season"
      ? "font-[family-name:var(--font-display-serif)]"
      : "font-[family-name:var(--font-en)] tabular-nums";

  const glyphClass =
    mode === "season"
      ? "mr-[0.12em] inline-block origin-left scale-x-[1.12] scale-y-[0.9] font-[family-name:var(--font-display-serif)]"
      : "";

  return (
    <nav
      aria-label={ariaLabel}
      data-component="cycle-wheel"
      data-mode={mode}
      className={`sticky top-[calc(var(--shell-total-h)+2rem)] hidden min-w-0 flex-col items-start select-none lg:flex ${className}`.trim()}
    >
      <ol
        ref={listRef}
        onKeyDown={handleKeyDown}
        className="m-0 flex w-full list-none flex-col items-start gap-4 p-0"
      >
        {slots.map((slot, slotIdx) => {
          const prevSlot = slotIdx > 0 ? (slots[slotIdx - 1] ?? null) : null;
          const showSeam =
            !isCurrent &&
            prevSlot !== null &&
            isWrapSeam(prevSlot.itemIndex, slot.itemIndex, items.length);
          const isFocus = slot.item.id === activeId;
          const typoClass = slotTypographyClass(
            slot.offset === 0 && !isFocus ? 1 : slot.offset,
            mode === "edition" ? "edition" : "season",
          );

          const units = Array.from(slot.item.label).length;
          const fitName = isCurrent || (mode === "season" && units > 1);
          const labelInner = fitName ? (
            <span lang="zh-CN" className={styles.name} data-wheel-name="">
              <span
                className={styles.text}
                data-pair={mode === "round" && units === 2 ? slot.item.label : undefined}
                style={{ "--units": Math.max(1, units) } as CSSProperties}
              >
                {slot.item.label}
              </span>
              {slot.item.sup ? <sup className={styles.year}>{slot.item.sup}</sup> : null}
            </span>
          ) : (
            <span
              lang={mode === "edition" ? "en" : "zh-CN"}
              className={`inline-flex w-fit items-start tracking-[-0.02em] ${fontClass} ${typoClass}`}
            >
              <span className={glyphClass}>{slot.item.label}</span>
              {slot.item.sup ? (
                <sup
                  lang="en"
                  className={`ml-0.5 font-[family-name:var(--font-edition-numeral)] font-medium leading-none tracking-[0.04em] tabular-nums ${
                    isFocus
                      ? "mt-2 text-[13px] text-[var(--accent-vermilion-ink)]"
                      : "mt-0.5 text-[11px] text-[var(--ink-muted)]"
                  }`}
                >
                  {slot.item.sup}
                </sup>
              ) : null}
            </span>
          );

          const renderedLabel =
            isFocus && canAttachViewTransition && focusViewTransitionName ? (
              <ViewTransition
                name={focusViewTransitionName}
                share="ps-edition-morph"
                default="none"
              >
                {labelInner}
              </ViewTransition>
            ) : (
              labelInner
            );

          return (
            <li
              key={slot.offset}
              className={`relative flex w-full shrink-0 flex-col items-start justify-center ${slot.offset === 0 ? "min-h-[136px]" : Math.abs(slot.offset) === 1 ? "min-h-[56px]" : "min-h-[48px]"}`}
            >
              {showSeam ? (
                <div
                  aria-hidden="true"
                  data-wheel-seam="true"
                  className="pointer-events-none absolute -top-2 right-0 left-0 ml-[calc(1rem+2.5px)] flex h-0 items-center gap-1.5 before:flex-1 before:border-t before:border-dashed before:border-[var(--border-control)]"
                >
                  <span className="font-[family-name:var(--font-mono)] text-[10px] leading-none tracking-[0.08em] text-[var(--ink-muted)]">
                    CYCLE
                  </span>
                </div>
              ) : null}

              <Link
                href={slot.item.href}
                aria-label={slot.item.ariaLabel}
                aria-current={isFocus ? "page" : undefined}
                {...(onSelect
                  ? {
                      onClick: (e) => {
                        e.preventDefault();
                        onSelect(slot.item.id);
                      },
                    }
                  : {})}
                className={`group relative inline-flex items-center justify-start border-l-[2.5px] py-0.5 pr-2 pl-4 no-underline transition-opacity duration-[140ms] hover:opacity-100 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] ${fitName ? "w-full" : ""} ${
                  isFocus
                    ? "border-l-[var(--accent-vermilion)]"
                    : "border-l-transparent hover:border-l-[var(--border-control)]"
                }`}
              >
                {renderedLabel}
              </Link>
            </li>
          );
        })}
      </ol>
      {isCurrent ? (
        <span className="sr-only" role="status">
          {items[activeIndex]?.ariaLabel}
        </span>
      ) : null}
    </nav>
  );
}
