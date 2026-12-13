"use client";

import { useEffect } from "react";
import { useClientPathname } from "./client-pathname";

/**
 * Cleans up open `[popover]` elements when Next.js 16 `<Activity mode="hidden">` or route changes occur (`02 §R6`).
 */
export function useRoutePopoverCleanup() {
  const pathname = useClientPathname();

  useEffect(() => {
    const openPopovers = document.querySelectorAll<HTMLElement>("[popover]");
    openPopovers.forEach((el) => {
      if (typeof el.hidePopover === "function" && el.matches(":popover-open")) {
        try {
          el.setAttribute("data-route-closing", "true");
          el.hidePopover();
        } catch {
          el.removeAttribute("data-route-closing");
        }
      }
    });
  }, [pathname]);
}
