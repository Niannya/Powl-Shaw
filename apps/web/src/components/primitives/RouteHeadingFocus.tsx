"use client";

import { useEffect } from "react";

/**
 * Accessibility Focus Router (`02 §6`, `D75`, `modern-web-guidance` `same-document-transitions`):
 * Moves programmatic focus to the destination page's main heading (`h1[tabindex="-1"]`) after route transition
 * without scrolling, preventing abandoned focus on removed controls.
 */
export function RouteHeadingFocus({ targetId }: Readonly<{ targetId: string }>) {
  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('[data-component="cycle-wheel"]')) {
      return;
    }
    const el = document.getElementById(targetId);
    if (!el) return;
    if (!el.hasAttribute("tabindex")) {
      el.setAttribute("tabindex", "-1");
    }
    el.focus({ preventScroll: true });
  }, [targetId]);

  return null;
}
