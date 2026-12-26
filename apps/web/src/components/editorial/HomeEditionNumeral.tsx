"use client";

import { useSyncExternalStore, ViewTransition } from "react";
import { EditionNumeral } from "@/components/primitives/EditionNumeral";

export interface HomeEditionNumeralProps {
  readonly numeral: string;
}

function subscribeDesktopMedia(onStoreChange: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia("(min-width: 1024px)");
  mq.addEventListener("change", onStoreChange);
  return () => mq.removeEventListener("change", onStoreChange);
}

function getIsDesktopClient(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(min-width: 1024px)").matches;
}

function getIsDesktopServer(): boolean {
  return false;
}

/**
 * Conditional desktop (`>= 1024px`) `<ViewTransition>` wrapper for the `/home` cover numeral (`D75`):
 * - Strictly outside any suspended `<Suspense>` boundary, locked to `w-fit` to avoid snapshot stretch.
 * - Unmounts `<ViewTransition>` below `1024px` so mobile never retains a hidden duplicate `view-transition-name`.
 */
export function HomeEditionNumeral({ numeral }: Readonly<HomeEditionNumeralProps>) {
  const isDesktop = useSyncExternalStore(
    subscribeDesktopMedia,
    getIsDesktopClient,
    getIsDesktopServer,
  );

  const inner = (
    <div className="mb-4 w-fit">
      <EditionNumeral variant="hero" tone="vermilion">
        {numeral}
      </EditionNumeral>
    </div>
  );

  if (!isDesktop) {
    return inner;
  }

  return (
    <ViewTransition name={`ps-edition-${numeral}`} share="ps-edition-morph" default="none">
      {inner}
    </ViewTransition>
  );
}
