"use client";

import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppUpdateDialog } from "@/components/editorial/AppUpdateDialog";
import { useAppearanceState } from "@/lib/ui/appearance";
import { useClientPathname, useClientRoute } from "@/lib/ui/client-pathname";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import {
  addCapacitorListener,
  getCapacitor,
  getNativeOfflineCenterUrl,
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
    pathname === "/desk" ||
    pathname.startsWith("/desk/") ||
    pathname === "/salon/folios/new" ||
    pathname === "/salon/threads/new" ||
    pathname.startsWith("/reviews/") ||
    pathname.startsWith("/works/") ||
    /^\/reading\/[^/]+\/[^/]+/.test(pathname) ||
    pathname === "/past" ||
    pathname.startsWith("/past/")
  );
}

function isInsideNestedScrollOrEditable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']")) {
    return true;
  }
  let node: Element | null = target;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    const overflowX = style.overflowX;
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight + 2 &&
      node.scrollTop > 0
    ) {
      return true;
    }
    if (
      (overflowX === "auto" || overflowX === "scroll") &&
      node.scrollWidth > node.clientWidth + 4
    ) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

function isEquivalentSiteOrigin(target: URL, current: Location): boolean {
  if (target.origin === current.origin) return true;
  if (target.protocol !== current.protocol || target.port !== current.port) return false;
  const stripWww = (host: string) => host.toLowerCase().replace(/^www\./, "");
  return stripWww(target.hostname) === stripWww(current.hostname);
}

function isRootExitRoute(pathname: string): boolean {
  return pathname === "/" || pathname === "/home";
}

interface BridgeBoundaryState {
  readonly failed: boolean;
}

/**
 * Hard isolation boundary around `<NativeAppBridgeInner />`:
 * guarantees that no WebView / Capacitor plugin quirk can ever bubble up to `RootLayout`
 * and trigger `global-error.tsx`.
 */
class NativeBridgeErrorBoundary extends Component<
  { readonly children: ReactNode },
  BridgeBoundaryState
> {
  override state: BridgeBoundaryState = { failed: false };

  static getDerivedStateFromError(): BridgeBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(): void {
    // Swallow native bridge failures silently so the web application keeps functioning.
  }

  override render(): ReactNode {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

export function NativeAppBridge() {
  return (
    <NativeBridgeErrorBoundary>
      <NativeAppBridgeInner />
    </NativeBridgeErrorBoundary>
  );
}

/**
 * Global client bridge for Capacitor native containers, standalone PWAs, and weak-network UX.
 * - Zero SSR output & zero inline scripts (preserves Phase 0 CSP hashes).
 * - Uses `addCapacitorListener` to handle BOTH synchronous `JSExport` handles and async Promises.
 * - Provides 1px vermilion route-loading progress line, non-blocking offline banner, and safe SW registration.
 */
function NativeAppBridgeInner() {
  const mobileAppCopy = useExtraCopy("mobileApp");
  const mobileAppCopyRef = useRef(mobileAppCopy);
  useEffect(() => {
    mobileAppCopyRef.current = mobileAppCopy;
  }, [mobileAppCopy]);
  const router = useRouter();
  const pathname = useClientPathname();
  const routeKey = useClientRoute();
  const { paper, effectiveTheme, hydrated } = useAppearanceState();

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [pullOffset, setPullOffset] = useState(0);
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [offlineDismissed, setOfflineDismissed] = useState(false);
  const [recheckingNet, setRecheckingNet] = useState(false);
  const [navPendingFromRoute, setNavPendingFromRoute] = useState<string | null>(null);
  const [navSlow, setNavSlow] = useState(false);
  const navLoading = navPendingFromRoute !== null && navPendingFromRoute === routeKey;

  const paperRef = useRef(paper);
  const themeRef = useRef(effectiveTheme);
  const pathnameRef = useRef(pathname);
  const wasOfflineRef = useRef(false);
  const lastBackPressRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const navTimerRef = useRef<number | null>(null);
  const navSlowTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2200);
  }, []);

  useEffect(() => {
    paperRef.current = paper;
    themeRef.current = effectiveTheme;
  }, [paper, effectiveTheme]);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  // Cancel fallback & slow-network timers once the route commits.
  useEffect(() => {
    if (navTimerRef.current !== null) {
      window.clearTimeout(navTimerRef.current);
      navTimerRef.current = null;
    }
    if (navSlowTimerRef.current !== null) {
      window.clearTimeout(navSlowTimerRef.current);
      navSlowTimerRef.current = null;
    }
  }, [routeKey]);

  // 1. Tag `<html>` for native/standalone styling, dismiss native splash, and register static SW.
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

    if (
      typeof navigator !== "undefined" &&
      "serviceWorker" in navigator &&
      (window.location.protocol === "https:" || window.location.hostname === "localhost")
    ) {
      void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
        // Ignore Service Worker registration failure in restricted WebViews.
      });
    }

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, []);

  // 2. Sync `<meta name="theme-color">` and native StatusBar / SystemBars with active V6 paper & theme.
  useEffect(() => {
    if (!hydrated) return;
    void syncNativeSystemBars(paper, effectiveTheme);
  }, [paper, effectiveTheme, hydrated]);

  // 3. Real-time online / offline status tracking (browser events + Capacitor Network plugin).
  useEffect(() => {
    const applyConnected = (connected: boolean) => {
      if (!connected) {
        wasOfflineRef.current = true;
        setIsOffline(true);
        setOfflineDismissed(false);
      } else {
        setIsOffline(false);
        setRecheckingNet(false);
        if (wasOfflineRef.current) {
          wasOfflineRef.current = false;
          showToast(mobileAppCopyRef.current.networkRestoredNotice);
        }
      }
    };

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      applyConnected(false);
    }

    const onOnline = () => applyConnected(true);
    const onOffline = () => applyConnected(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    const networkPlugin = getCapacitor()?.Plugins?.Network;
    if (networkPlugin?.getStatus) {
      try {
        void Promise.resolve(networkPlugin.getStatus())
          .then((status) => {
            if (status && typeof status.connected === "boolean") {
              applyConnected(status.connected);
            }
          })
          .catch(() => {});
      } catch {
        // Ignore plugin probe failure
      }
    }

    const removeNetworkListener = addCapacitorListener<{ connected?: boolean }>(
      networkPlugin,
      "networkStatusChange",
      (status) => {
        if (status && typeof status.connected === "boolean") {
          applyConnected(status.connected);
        }
      },
    );

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      removeNetworkListener();
    };
  }, [showToast]);

  // 4. Intercept external links in Capacitor + show immediate 1px progress bar for in-app navigation.
  useEffect(() => {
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
      if (anchor.hasAttribute("download") || anchor.dataset.psSystemBrowser === "1") return;

      const rawHref = anchor.getAttribute("href");
      if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:")) return;

      let parsed: URL;
      try {
        parsed = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }

      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;

      // External URL inside native Capacitor WebView → open in SFSafariViewController / Custom Tabs.
      if (!isEquivalentSiteOrigin(parsed, window.location)) {
        if (!isCapacitorNative()) return;
        event.preventDefault();
        void openExternalUrlNatively(parsed.href, paperRef.current, themeRef.current).then(
          (opened) => {
            if (!opened) {
              window.open(parsed.href, "_blank", "noopener,noreferrer");
            }
          },
        );
        return;
      }

      // Same-origin navigation feedback for weak networks (skip same-route hash jumps or `_blank`).
      if (anchor.target && anchor.target !== "_self") return;
      const nextRoute = parsed.pathname + parsed.search;
      const currentRoute = window.location.pathname + window.location.search;
      if (nextRoute === currentRoute) return;

      setNavPendingFromRoute(currentRoute);
      setNavSlow(false);
      if (navTimerRef.current !== null) {
        window.clearTimeout(navTimerRef.current);
      }
      if (navSlowTimerRef.current !== null) {
        window.clearTimeout(navSlowTimerRef.current);
      }
      navSlowTimerRef.current = window.setTimeout(() => {
        setNavSlow(true);
        navSlowTimerRef.current = null;
      }, 4500);
      navTimerRef.current = window.setTimeout(() => {
        setNavPendingFromRoute(null);
        setNavSlow(false);
        navTimerRef.current = null;
      }, 18000);
    };

    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      if (navTimerRef.current !== null) {
        window.clearTimeout(navTimerRef.current);
        navTimerRef.current = null;
      }
      if (navSlowTimerRef.current !== null) {
        window.clearTimeout(navSlowTimerRef.current);
        navSlowTimerRef.current = null;
      }
    };
  }, []);

  // 5. Android hardware / predictive back button handler (safe for synchronous JSExport handles).
  useEffect(() => {
    if (!isCapacitorNative()) return;
    const appPlugin = getCapacitor()?.Plugins?.App;
    if (!appPlugin?.addListener) return;

    const removeBackListener = addCapacitorListener<{ canGoBack?: boolean }>(
      appPlugin,
      "backButton",
      ({ canGoBack }) => {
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
          try {
            if (appPlugin.minimizeApp) {
              void Promise.resolve(appPlugin.minimizeApp()).catch(() => {});
            } else if (appPlugin.exitApp) {
              void Promise.resolve(appPlugin.exitApp()).catch(() => {});
            }
          } catch {
            // Ignore exit failure
          }
          return;
        }

        lastBackPressRef.current = now;
        triggerNativeHaptic("light");
        showToast(mobileAppCopyRef.current.exitConfirmHint);
      },
    );

    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      removeBackListener();
    };
  }, [router, showToast]);

  // 6. Gentle pull-to-refresh on editorial list routes inside native app container.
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
      if (document.querySelector("dialog[open]")) return false;
      try {
        if (document.querySelector("[popover]:popover-open")) return false;
      } catch {
        // Ignore
      }
      return true;
    };

    const onTouchStart = (event: TouchEvent) => {
      if (
        event.touches.length !== 1 ||
        !canStartPull() ||
        isInsideNestedScrollOrEditable(event.target)
      ) {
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

  const handleRecheckNetwork = async () => {
    if (recheckingNet) return;
    setRecheckingNet(true);
    try {
      let res = await fetch("/api/ping", {
        method: "GET",
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      });
      if (res.status === 404) {
        res = await fetch("/api/health", {
          method: "GET",
          cache: "no-store",
          signal: AbortSignal.timeout(6000),
        });
      }
      if (res.ok) {
        wasOfflineRef.current = false;
        setIsOffline(false);
        showToast(mobileAppCopy.networkRestoredNotice);
        router.refresh();
      } else {
        showToast(mobileAppCopy.networkOfflineBanner);
      }
    } catch {
      showToast(mobileAppCopy.networkOfflineBanner);
    } finally {
      setRecheckingNet(false);
    }
  };

  const showPullIndicator = pullOffset > 14 || pullRefreshing;
  const pullText = pullRefreshing
    ? mobileAppCopy.pullRefreshingHint
    : pullOffset >= PULL_REFRESH_THRESHOLD_PX
      ? mobileAppCopy.pullReleaseHint
      : mobileAppCopy.pullIdleHint;

  const nativeOfflineCenterUrl = getNativeOfflineCenterUrl("network");

  return (
    <>
      {navLoading ? (
        <progress className="ps-nav-progress" aria-label={mobileAppCopy.routeLoadingLabel} />
      ) : null}

      {navLoading && navSlow && !isOffline ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-x-0 z-[var(--z-offline-banner,145)] flex justify-center px-4"
          style={{
            bottom: "calc(var(--app-bottom-nav-h, 0px) + var(--safe-area-bottom) + 1rem)",
          }}
        >
          <div className="flex flex-wrap items-center gap-3 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3.5 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] shadow-[var(--shadow-popover)]">
            <span>{mobileAppCopy.routeLoadingSlowHint}</span>
            <Link
              href="/offline"
              onClick={() => {
                setNavPendingFromRoute(null);
                setNavSlow(false);
              }}
              className="inline-flex min-h-[32px] items-center text-[var(--accent-vermilion-ink)] underline underline-offset-4 [@media(pointer:coarse)]:min-h-[44px]"
            >
              {mobileAppCopy.offlineShelfTitle}
            </Link>
            <button
              type="button"
              onClick={() => {
                setNavPendingFromRoute(null);
                setNavSlow(false);
              }}
              className="inline-flex min-h-[32px] cursor-pointer items-center border-0 bg-transparent px-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
            >
              {mobileAppCopy.routeLoadingDismissAction}
            </button>
          </div>
        </div>
      ) : null}

      {isOffline && !offlineDismissed ? (
        <div
          role="status"
          aria-live="polite"
          className="ps-offline-banner fixed inset-x-0 z-[var(--z-offline-banner,145)] border-b border-[var(--border-control)] bg-[var(--bg-sheet)] px-4 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]"
          style={{ top: "max(var(--safe-area-top), var(--shell-visible-h, var(--safe-area-top)))" }}
        >
          <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-2">
            <span className="text-[var(--ink-secondary)]">
              {recheckingNet
                ? mobileAppCopy.networkRetryingStatus
                : mobileAppCopy.networkOfflineBanner}
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <Link
                href="/offline"
                className="inline-flex min-h-[32px] items-center text-[var(--accent-vermilion-ink)] underline underline-offset-4 [@media(pointer:coarse)]:min-h-[44px]"
              >
                {mobileAppCopy.offlineShelfTitle}
              </Link>
              {nativeOfflineCenterUrl ? (
                <a
                  href={nativeOfflineCenterUrl}
                  className="inline-flex min-h-[32px] items-center text-[var(--ink-secondary)] underline underline-offset-4 [@media(pointer:coarse)]:min-h-[44px]"
                >
                  {mobileAppCopy.networkSwitchLineAction}
                </a>
              ) : null}
              <button
                type="button"
                disabled={recheckingNet}
                onClick={() => void handleRecheckNetwork()}
                className="inline-flex min-h-[32px] cursor-pointer items-center border border-[var(--border-control)] bg-transparent px-2.5 text-[var(--ink-primary)] disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px]"
              >
                {mobileAppCopy.networkRetryAction}
              </button>
              <button
                type="button"
                aria-label={mobileAppCopy.offlineRemoveAction}
                onClick={() => setOfflineDismissed(true)}
                className="inline-flex min-h-[32px] min-w-[32px] cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
              >
                ×
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showPullIndicator ? (
        <div
          aria-live="polite"
          role="status"
          className="ps-pull-refresh-pill pointer-events-none fixed left-1/2 z-[var(--z-pull-pill,150)] -translate-x-1/2 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 py-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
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
        className="pointer-events-none fixed inset-x-0 z-[var(--z-toast,160)] flex justify-center px-4"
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

      <AppUpdateDialog paper={paper} effectiveTheme={effectiveTheme} onNotify={showToast} />
    </>
  );
}
