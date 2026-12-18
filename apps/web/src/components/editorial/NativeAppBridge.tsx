"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MOBILE_APP_COPY } from "@/config/site-copy";
import { useAppearanceState } from "@/lib/ui/appearance";
import { useClientPathname } from "@/lib/ui/client-pathname";
import {
  getCapacitor,
  getNativePlatform,
  hideNativeSplashScreen,
  isCapacitorNative,
  isStandaloneDisplay,
  openExternalUrlNatively,
  syncNativeSystemBars,
  triggerNativeHaptic,
} from "@/lib/ui/native-bridge";

const PULL_REFRESH_THRESHOLD_PX = 76;
const PULL_REFRESH_MAX_PX = 104;

function isPullRefreshBlockedRoute(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/wander" ||
    pathname.startsWith("/wander/") ||
    pathname === "/desk/editor" ||
    pathname.startsWith("/desk/editor/") ||
    pathname.startsWith("/works/") ||
    /^\/reading\/[^/]+\/[^/]+/.test(pathname) ||
    pathname === "/past" ||
    pathname.startsWith("/past/")
  );
}

function isRootExitRoute(pathname: string): boolean {
  return pathname === "/" || pathname === "/home";
}

/**
 * Global client bridge for Capacitor native containers & standalone PWA shells.
 * - Zero SSR output & zero inline scripts (preserves Phase 0 CSP hashes).
 * - Syncs V6 four-paper × day/night theme to `<meta name="theme-color">` and native SystemBars/StatusBar.
 * - Handles Android hardware/predictive back button, external URL in-app browser routing,
 *   and opt-in pull-to-refresh on editorial index screens.
 */
export function NativeAppBridge() {
  const router = useRouter();
  const pathname = useClientPathname();
  const { paper, effectiveTheme, hydrated } = useAppearanceState();

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [pullOffset, setPullOffset] = useState(0);
  const [pullRefreshing, setPullRefreshing] = useState(false);

  const paperRef = useRef(paper);
  const themeRef = useRef(effectiveTheme);
  const pathnameRef = useRef(pathname);
  const lastBackPressRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    paperRef.current = paper;
    themeRef.current = effectiveTheme;
  }, [paper, effectiveTheme]);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  // 1. Tag `<html>` for native / standalone styling and dismiss native splash after first paint.
  useEffect(() => {
    const doc = document.documentElement;
    const native = isCapacitorNative();
    const standalone = isStandaloneDisplay();
    if (native) {
      doc.dataset.psNativeApp = "1";
      doc.dataset.psPlatform = getNativePlatform();
    }
    if (standalone) {
      doc.dataset.psStandalone = "1";
    }

    const frame = window.requestAnimationFrame(() => {
      void hideNativeSplashScreen();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, []);

  // 2. Sync `<meta name="theme-color">` and native StatusBar / SystemBars with active V6 paper & theme.
  useEffect(() => {
    if (!hydrated) return;
    void syncNativeSystemBars(paper, effectiveTheme);
  }, [paper, effectiveTheme, hydrated]);

  // 3. Intercept external http(s) links inside Capacitor WebView to open via system in-app browser.
  useEffect(() => {
    if (!isCapacitorNative()) return;

    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.hasAttribute("download")) return;

      const rawHref = anchor.getAttribute("href");
      if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:")) return;

      let parsed: URL;
      try {
        parsed = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }

      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
      if (parsed.origin === window.location.origin) return;

      event.preventDefault();
      void openExternalUrlNatively(parsed.href, paperRef.current, themeRef.current).then(
        (opened) => {
          if (!opened) {
            window.open(parsed.href, "_blank", "noopener,noreferrer");
          }
        },
      );
    };

    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("click", onClick);
    };
  }, []);

  // 4. Android hardware / predictive back button handler.
  useEffect(() => {
    if (!isCapacitorNative()) return;
    const appPlugin = getCapacitor()?.Plugins?.App;
    if (!appPlugin?.addListener) return;

    let active = true;
    let removeListener: (() => Promise<void>) | null = null;

    const showToast = (message: string) => {
      setToastMessage(message);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setToastMessage(null);
        toastTimerRef.current = null;
      }, 2100);
    };

    void appPlugin
      .addListener("backButton", ({ canGoBack }) => {
        // First close any top-layer modal dialog or drawer.
        const openDialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
        if (openDialogs.length > 0) {
          openDialogs[openDialogs.length - 1]?.close();
          return;
        }

        // Next dismiss any open native popover.
        try {
          const openPopovers = document.querySelectorAll<HTMLElement>("[popover]:popover-open");
          if (openPopovers.length > 0) {
            openPopovers.forEach((node) => {
              node.hidePopover?.();
            });
            return;
          }
        } catch {
          // Ignore engines without :popover-open selector support.
        }

        const currentPath = pathnameRef.current;
        if (canGoBack && !isRootExitRoute(currentPath)) {
          window.history.back();
          return;
        }

        if (!isRootExitRoute(currentPath)) {
          router.push("/home");
          return;
        }

        const now = Date.now();
        if (now - lastBackPressRef.current < 2000) {
          lastBackPressRef.current = 0;
          setToastMessage(null);
          if (appPlugin.minimizeApp) {
            void appPlugin.minimizeApp();
          } else if (appPlugin.exitApp) {
            void appPlugin.exitApp();
          }
          return;
        }

        lastBackPressRef.current = now;
        triggerNativeHaptic("light");
        showToast(MOBILE_APP_COPY.exitConfirmHint);
      })
      .then((handle) => {
        if (active) {
          removeListener = handle.remove;
        } else {
          void handle.remove();
        }
      })
      .catch(() => {
        // Ignore on platforms without backButton listener.
      });

    return () => {
      active = false;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (removeListener) {
        void removeListener();
      }
    };
  }, [router]);

  // 5. Gentle pull-to-refresh on editorial list routes inside native app container.
  useEffect(() => {
    if (!isCapacitorNative()) return;

    let startX = 0;
    let startY = 0;
    let tracking = false;
    let crossedThreshold = false;
    let latestPull = 0;
    let refreshTimer: number | null = null;

    const canStartPull = () => {
      if (window.scrollY > 2) return false;
      if (isPullRefreshBlockedRoute(pathnameRef.current)) return false;
      if (document.querySelector("dialog[open], [popover]:popover-open")) return false;
      return true;
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || !canStartPull()) {
        tracking = false;
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      startX = touch.clientX;
      startY = touch.clientY;
      tracking = true;
      crossedThreshold = false;
      latestPull = 0;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!touch) return;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (dy <= 0 || window.scrollY > 2) {
        tracking = false;
        latestPull = 0;
        setPullOffset(0);
        return;
      }

      if (Math.abs(dx) > Math.abs(dy) * 0.55 && latestPull === 0) {
        tracking = false;
        return;
      }

      const damped = Math.min(PULL_REFRESH_MAX_PX, Math.round(dy * 0.45));
      if (damped < 10) return;
      latestPull = damped;
      setPullOffset(damped);
      if (damped >= PULL_REFRESH_THRESHOLD_PX && !crossedThreshold) {
        crossedThreshold = true;
        triggerNativeHaptic("light");
      } else if (damped < PULL_REFRESH_THRESHOLD_PX) {
        crossedThreshold = false;
      }
    };

    const onTouchEnd = () => {
      if (!tracking) return;
      tracking = false;
      if (latestPull >= PULL_REFRESH_THRESHOLD_PX) {
        setPullRefreshing(true);
        setPullOffset(44);
        router.refresh();
        refreshTimer = window.setTimeout(() => {
          setPullRefreshing(false);
          setPullOffset(0);
          refreshTimer = null;
        }, 700);
      } else {
        setPullOffset(0);
      }
      latestPull = 0;
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });

    return () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [router]);

  const showPullIndicator = pullOffset > 14 || pullRefreshing;
  const pullText = pullRefreshing
    ? MOBILE_APP_COPY.pullRefreshingHint
    : pullOffset >= PULL_REFRESH_THRESHOLD_PX
      ? MOBILE_APP_COPY.pullReleaseHint
      : MOBILE_APP_COPY.pullIdleHint;

  return (
    <>
      {showPullIndicator ? (
        <div
          aria-live="polite"
          role="status"
          className="ps-pull-refresh-pill pointer-events-none fixed left-1/2 z-[150] -translate-x-1/2 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 py-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
          style={{
            top: `calc(var(--safe-area-top) + ${Math.min(60, Math.round(pullOffset * 0.65))}px)`,
          }}
        >
          {pullText}
        </div>
      ) : null}

      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 z-[160] flex justify-center px-4"
        style={{
          bottom: "calc(var(--app-bottom-nav-h, 0px) + var(--safe-area-bottom) + 1rem)",
        }}
      >
        {toastMessage ? (
          <div className="border border-[var(--border-control)] bg-[var(--bg-sheet)] px-4 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-popover)]">
            {toastMessage}
          </div>
        ) : null}
      </div>
    </>
  );
}
