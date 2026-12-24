"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useClientPathname } from "@/lib/ui/client-pathname";
import { isCommunityFusion } from "@/lib/ui/native-bridge";

function subscribeScroll(onStoreChange: () => void): () => void {
  window.addEventListener("scroll", onStoreChange, { passive: true });
  return () => {
    window.removeEventListener("scroll", onStoreChange);
  };
}

function getScrolledPastThreshold(): boolean {
  return typeof window !== "undefined" && window.scrollY > 360;
}

function getServerScrollSnapshot(): boolean {
  return false;
}

/**
 * Scroll-aware floating Back-to-Top control (modern-web-guidance `scroll-position-aware-elements`):
 * - Uses `useSyncExternalStore` over passive `scroll` listener for zero effect-cascading renders
 * - Smoothly lifts via compositor `transform` above the lower colophon icon strip when scrolled to bottom
 * - Circular minimal button matching PowlShaw paper-ink palette; hides cleanly on `/` & `/desk/editor*`
 * - Respects `prefers-reduced-motion: reduce`
 */
const subscribeNoop = () => () => {};

export function BackToTopButton() {
  const pathname = useClientPathname();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const scrolled = useSyncExternalStore(
    subscribeScroll,
    getScrolledPastThreshold,
    getServerScrollSnapshot,
  );
  const communityFusion = useSyncExternalStore(
    subscribeNoop,
    isCommunityFusion,
    getServerScrollSnapshot,
  );

  const isHiddenRoute =
    communityFusion ||
    pathname === "/" ||
    pathname === "/desk/editor" ||
    pathname.startsWith("/desk/editor/");

  useEffect(() => {
    if (isHiddenRoute || !scrolled) return;
    let rafId: number | null = null;
    let barHeight = 0;
    const bar = document.querySelector<HTMLElement>('[data-ps-colophon-bar="true"]');
    const measureBar = () => {
      barHeight = bar ? bar.offsetHeight : 0;
    };

    const updateFooterClearance = () => {
      rafId = null;
      const btn = buttonRef.current;
      if (!btn || barHeight <= 0) {
        btn?.removeAttribute("data-clear-footer");
        btn?.style.removeProperty("--ps-footer-lift");
        return;
      }
      const distFromBottom =
        document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
      const overlap = Math.max(0, barHeight - distFromBottom);
      if (overlap > 0) {
        btn.style.setProperty("--ps-footer-lift", `${Math.ceil(overlap)}px`);
        btn.setAttribute("data-clear-footer", "true");
      } else {
        btn.removeAttribute("data-clear-footer");
        btn.style.removeProperty("--ps-footer-lift");
      }
    };

    const schedule = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateFooterClearance);
    };

    const onResize = () => {
      measureBar();
      schedule();
    };

    measureBar();
    updateFooterClearance();
    const ro = bar ? new ResizeObserver(onResize) : null;
    if (bar && ro) ro.observe(bar);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      ro?.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", onResize);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [isHiddenRoute, scrolled, pathname]);

  if (isHiddenRoute || !scrolled) {
    return null;
  }

  const handleClick = () => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({
      top: 0,
      behavior: prefersReduced ? "auto" : "smooth",
    });
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={handleClick}
      aria-label="回到页顶"
      title="回到页顶"
      className="ps-back-to-top cursor-pointer"
    >
      <svg
        aria-hidden="true"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
        strokeLinejoin="miter"
        className="h-[17px] w-[17px]"
      >
        <path d="M6 6h12" />
        <path d="M12 19V9.5" />
        <path d="M7.5 14L12 9.5L16.5 14" />
      </svg>
    </button>
  );
}
