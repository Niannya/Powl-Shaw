"use client";

import { useSyncExternalStore } from "react";

const PATHNAME_EVENT = "ps:client-pathname-change";
let historyPatched = false;

function ensureHistoryPatched(): void {
  if (historyPatched || typeof window === "undefined") return;
  historyPatched = true;
  const origPush = window.history.pushState.bind(window.history);
  const origReplace = window.history.replaceState.bind(window.history);

  window.history.pushState = (...args: Parameters<History["pushState"]>) => {
    origPush(...args);
    queueMicrotask(() => window.dispatchEvent(new Event(PATHNAME_EVENT)));
  };
  window.history.replaceState = (...args: Parameters<History["replaceState"]>) => {
    origReplace(...args);
    queueMicrotask(() => window.dispatchEvent(new Event(PATHNAME_EVENT)));
  };
}

function subscribePathname(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  ensureHistoryPatched();
  window.addEventListener("popstate", onStoreChange);
  window.addEventListener(PATHNAME_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("popstate", onStoreChange);
    window.removeEventListener(PATHNAME_EVENT, onStoreChange);
  };
}

function readPathnameClient(): string {
  return typeof window === "undefined" ? "" : window.location.pathname;
}

function readPathnameServer(): string {
  return "";
}

/**
 * Pure client pathname store for shared shells (`EditorialHeader`, `BookShellFrame`, `useRoutePopoverCleanup`).
 * Avoids calling Next.js `usePathname()` in top-level layouts outside `<Suspense>`, keeping static shells
 * 100% prerenderable under `cacheComponents: true` with zero `$RT`/`$RV` streaming scripts in CSP.
 */
export function useClientPathname(): string {
  return useSyncExternalStore(subscribePathname, readPathnameClient, readPathnameServer);
}

function readRouteClient() {
  return window.location.pathname + window.location.search;
}
export function useClientRoute() {
  return useSyncExternalStore(subscribePathname, readRouteClient, readPathnameServer);
}
