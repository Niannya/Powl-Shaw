import { ROUTE_PUSH_EVENT } from "./lib/ui/route-transition";

/**
 * `next/link` cancels the click it handles, so a document click listener cannot tell that a client-side
 * navigation began. The router reports it here instead.
 */
export function onRouterTransitionStart(
  url: string,
  navigationType: "push" | "replace" | "traverse",
): void {
  if (navigationType !== "push") return;
  // Leave the router's transition first; feedback scheduled inside it would only paint once the page is ready.
  queueMicrotask(() => window.dispatchEvent(new CustomEvent(ROUTE_PUSH_EVENT, { detail: url })));
}
