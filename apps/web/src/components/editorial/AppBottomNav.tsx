"use client";

import Link from "next/link";
import { Icon, type IconName } from "@/components/primitives/Icon";
import { MOBILE_APP_COPY } from "@/config/site-copy";
import { useClientPathname } from "@/lib/ui/client-pathname";
import { OPEN_MOBILE_DRAWER_EVENT, triggerNativeHaptic } from "@/lib/ui/native-bridge";

interface BottomNavTab {
  readonly key: string;
  readonly label: string;
  readonly href: string;
  readonly icon: IconName;
  readonly matches: (pathname: string) => boolean;
}

const BOTTOM_NAV_TABS: readonly BottomNavTab[] = [
  {
    key: "home",
    label: MOBILE_APP_COPY.tabHome,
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
    label: MOBILE_APP_COPY.tabReading,
    href: "/reading",
    icon: "book-open",
    matches: (p) => p === "/reading" || p.startsWith("/reading/"),
  },
  {
    key: "reviews",
    label: MOBILE_APP_COPY.tabReviews,
    href: "/reviews",
    icon: "feather",
    matches: (p) => p === "/reviews" || p.startsWith("/reviews/"),
  },
  {
    key: "salon",
    label: MOBILE_APP_COPY.tabSalon,
    href: "/salon",
    icon: "layers",
    matches: (p) => p === "/salon" || p.startsWith("/salon/"),
  },
];

/**
 * Restrained V6 Paper Bottom Navigation Bar (shown ONLY in Capacitor native app or PWA standalone `< 1024px`).
 * - Auto-hidden on `/desk/editor*` and excluded from `(prologue)` `/` & `(book)` immersive reading layouts.
 * - Dual-encoded active indicator (top 2px zone-accent rule + active ink + `aria-current="page"`).
 * - Strict `>= 44×44px` hit areas, `12px --font-ui 500`, `1.35px` `<Icon />`, zero SaaS pill/badge clutter.
 */
export function AppBottomNav() {
  const pathname = useClientPathname();

  if (pathname === "/desk/editor" || pathname.startsWith("/desk/editor/")) {
    return null;
  }

  return (
    <nav aria-label={MOBILE_APP_COPY.bottomNavAriaLabel} className="ps-app-bottom-nav">
      <div className="ps-app-bottom-nav__inner">
        {BOTTOM_NAV_TABS.map((tab) => {
          const active = tab.matches(pathname);
          return (
            <Link
              key={tab.key}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              onClick={() => triggerNativeHaptic("light")}
              className="ps-app-bottom-nav__item"
              data-active={active ? "true" : "false"}
            >
              <Icon name={tab.icon} size={17} />
              <span>{tab.label}</span>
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
          <span>{MOBILE_APP_COPY.tabMenu}</span>
        </button>
      </div>
    </nav>
  );
}
