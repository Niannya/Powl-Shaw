"use client";

import { useSyncExternalStore, type MouseEvent } from "react";
import Link from "next/link";
import { Icon, type IconName } from "@/components/primitives/Icon";
import { useClientPathname } from "@/lib/ui/client-pathname";
import {
  isCommunityFusion,
  OPEN_MOBILE_DRAWER_EVENT,
  triggerNativeHaptic,
} from "@/lib/ui/native-bridge";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

interface BottomNavTabSpec {
  readonly key: "home" | "reading" | "reviews" | "salon";
  readonly labelKey: "tabHome" | "tabReading" | "tabReviews" | "tabSalon";
  readonly href: string;
  readonly icon: IconName;
  readonly matches: (pathname: string) => boolean;
}

const BOTTOM_NAV_TABS: readonly BottomNavTabSpec[] = [
  {
    key: "home",
    labelKey: "tabHome",
    href: "/home",
    icon: "compass",
    matches: (p) =>
      p === "/home" ||
      p === "/powlshaw" ||
      p.startsWith("/powlshaw/") ||
      p === "/events" ||
      p.startsWith("/events/"),
  },
  {
    key: "reading",
    labelKey: "tabReading",
    href: "/reading",
    icon: "book-open",
    matches: (p) => p === "/reading" || p.startsWith("/reading/"),
  },
  {
    key: "reviews",
    labelKey: "tabReviews",
    href: "/reviews",
    icon: "feather",
    matches: (p) => p === "/reviews" || p.startsWith("/reviews/"),
  },
  {
    key: "salon",
    labelKey: "tabSalon",
    href: "/salon",
    icon: "layers",
    matches: (p) => p === "/salon" || p.startsWith("/salon/"),
  },
];

/** Tapping the tab of the page you are already on returns to its top instead of loading it again. */
function handleTabClick(event: MouseEvent<HTMLAnchorElement>, isCurrentPage: boolean): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  triggerNativeHaptic("light");
  if (!isCurrentPage) return;
  if (window.scrollY > 8) {
    event.preventDefault();
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduceMotion ? "instant" : "smooth" });
  } else if (!window.location.search) {
    event.preventDefault();
  }
}

/**
 * Restrained V6 Paper Bottom Navigation Bar (shown ONLY in Capacitor native app or PWA standalone `< 1024px`).
 * - Auto-hidden on `/desk/editor*` and excluded from `(prologue)` `/` & `(book)` immersive reading layouts.
 * - Dual-encoded active indicator (top 2px zone-accent rule + active ink + `aria-current="page"`).
 * - Strict `>= 44×44px` hit areas, `12px --font-ui 500`, `1.35px` `<Icon />`, zero SaaS pill/badge clutter.
 */
const subscribeNoop = () => () => {};
const getServerFusionSnapshot = () => false;

export function AppBottomNav() {
  const pathname = useClientPathname();
  const mobileAppCopy = useExtraCopy("mobileApp");
  const communityFusion = useSyncExternalStore(
    subscribeNoop,
    isCommunityFusion,
    getServerFusionSnapshot,
  );

  if (communityFusion || pathname === "/desk/editor" || pathname.startsWith("/desk/editor/")) {
    return null;
  }

  return (
    <nav aria-label={mobileAppCopy.bottomNavAriaLabel} className="ps-app-bottom-nav">
      <div className="ps-app-bottom-nav__inner">
        {BOTTOM_NAV_TABS.map((tab) => {
          const active = tab.matches(pathname);
          return (
            <Link
              key={tab.key}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              onClick={(event) => handleTabClick(event, pathname === tab.href)}
              className="ps-app-bottom-nav__item"
              data-active={active ? "true" : "false"}
            >
              <Icon name={tab.icon} size={17} />
              <span>{mobileAppCopy[tab.labelKey]}</span>
            </Link>
          );
        })}

        <button
          type="button"
          onClick={() => {
            triggerNativeHaptic("light");
            window.dispatchEvent(new Event(OPEN_MOBILE_DRAWER_EVENT));
          }}
          className="ps-app-bottom-nav__item"
          data-active="false"
        >
          <Icon name="menu" size={17} />
          <span>{mobileAppCopy.tabMenu}</span>
        </button>
      </div>
    </nav>
  );
}
