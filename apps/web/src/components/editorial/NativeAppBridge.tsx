"use client";

import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { THEME_STORAGE_KEY } from "@powlshaw/contracts";
import { AppUpdateDialog } from "@/components/editorial/AppUpdateDialog";
import {
  applyReadingDayPaperToDom,
  applyReadingFontToDom,
  applyReadingLeadingToDom,
  applyReadingNightPaperToDom,
  applyThemeSettingToDom,
  isReadingDayPaperKey,
  isReadingFontKey,
  isReadingLeadingKey,
  isReadingNightPaperKey,
  readAppearanceUpdatedAt,
  touchAppearanceUpdatedAt,
  useAppearanceState,
  type ThemeSetting,
} from "@/lib/ui/appearance";
import { useClientPathname, useClientRoute } from "@/lib/ui/client-pathname";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import {
  addCapacitorListener,
  getCapacitor,
  getNativeOfflineCenterUrl,
  getNativePlatform,
  hideNativeSplashScreen,
  isCapacitorNative,
  isCommunityFusion,
  isStandaloneDisplay,
  openExternalUrlNatively,
  readNativeDataUtf8,
  syncNativeSystemBars,
  triggerNativeHaptic,
  writeNativeDataUtf8,
  type KeyboardEventName,
} from "@/lib/ui/native-bridge";
import { ROUTE_PUSH_EVENT } from "@/lib/ui/route-transition";

const PULL_REFRESH_THRESHOLD_PX = 76;
const PULL_REFRESH_MAX_PX = 104;
const NATIVE_APPEARANCE_PATH = "offline-library/appearance.json";
const NATIVE_APPEARANCE_SYNCED_KEY = "ps-native-appearance-synced";
const KEYBOARD_EVENTS: readonly (readonly [KeyboardEventName, boolean])[] = [
  ["keyboardWillShow", true],
  ["keyboardDidShow", true],
  ["keyboardWillHide", false],
  ["keyboardDidHide", false],
];

// The first-paint script resolves "follow the system" to light or dark in the DOM; only storage still tells them apart.
function readStoredThemeSetting(): ThemeSetting {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

function readSyncedAppearance(): string | null {
  try {
    return window.localStorage.getItem(NATIVE_APPEARANCE_SYNCED_KEY);
  } catch {
    return null;
  }
}

function rememberSyncedAppearance(payload: string | null): void {
  try {
    if (payload === null) window.localStorage.removeItem(NATIVE_APPEARANCE_SYNCED_KEY);
    else window.localStorage.setItem(NATIVE_APPEARANCE_SYNCED_KEY, payload);
  } catch {
    // Ignore storage restrictions
  }
}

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
    const canScrollY = node.scrollHeight > node.clientHeight + 2 && node.scrollTop > 0;
    const canScrollX = node.scrollWidth > node.clientWidth + 4;
    if (canScrollY || canScrollX) {
      const style = window.getComputedStyle(node);
      if (canScrollY && (style.overflowY === "auto" || style.overflowY === "scroll")) {
        return true;
      }
      if (canScrollX && (style.overflowX === "auto" || style.overflowX === "scroll")) {
        return true;
      }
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
  const {
    paper,
    readingDayPaper,
    readingNightPaper,
    readingLeading,
    readingFont,
    themeSetting,
    effectiveTheme,
    hydrated,
  } = useAppearanceState();

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [pullPhase, setPullPhase] = useState<"idle" | "pulling" | "ready" | "refreshing">("idle");
  const [isOffline, setIsOffline] = useState(false);
  const [offlineDismissed, setOfflineDismissed] = useState(false);
  const [recheckingNet, setRecheckingNet] = useState(false);
  const [navPendingFromRoute, setNavPendingFromRoute] = useState<string | null>(null);
  const [navSlow, setNavSlow] = useState(false);
  const [nativeAppearanceReady, setNativeAppearanceReady] = useState(false);
  const navLoading = navPendingFromRoute !== null && navPendingFromRoute === routeKey;
  // Forget a finished navigation, or coming back to the page it started from would show it as loading again.
  if (navPendingFromRoute !== null && !navLoading) {
    setNavPendingFromRoute(null);
    setNavSlow(false);
  }

  const paperRef = useRef(paper);
  const themeRef = useRef(effectiveTheme);
  const pathnameRef = useRef(pathname);
  const wasOfflineRef = useRef(false);
  const lastBackPressRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const navTimerRef = useRef<number | null>(null);
  const navSlowTimerRef = useRef<number | null>(null);
  const pullPillRef = useRef<HTMLDivElement | null>(null);
  const pullRefreshingRef = useRef(false);
  const mobileHandoffInFlightRef = useRef(false);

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
    if (isCommunityFusion()) {
      doc.dataset.psCommunityFusion = "1";
    }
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

  // 1b. Handle `?mobile_session_handoff=1` across client-side navigations (shared layout never remounts!)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("mobile_session_handoff") !== "1" || mobileHandoffInFlightRef.current) return;
    mobileHandoffInFlightRef.current = true;
    params.delete("mobile_session_handoff");
    const cleanSearch = params.toString();
    const cleanUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", cleanUrl);
    void fetch("/api/mobile/session/code", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceLabel: "PowlShaw Mobile" }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { code?: string; expiresAt?: string } | null) => {
        if (data?.code && data?.expiresAt) {
          window.location.href = `powlshaw://session/callback?code=${encodeURIComponent(data.code)}&expiresAt=${encodeURIComponent(data.expiresAt)}`;
        }
      })
      .catch(() => {})
      .finally(() => {
        mobileHandoffInFlightRef.current = false;
      });
  }, [routeKey]);

  // 2a. Pull newer appearance changes written by the native offline center (`offline-library/appearance.json`).
  useEffect(() => {
    if (!hydrated || !isCapacitorNative()) return;
    let disposed = false;

    const pullNativeAppearance = () => {
      void readNativeDataUtf8(NATIVE_APPEARANCE_PATH)
        .then((raw) => {
          if (disposed || typeof raw !== "string" || !raw.trim()) return;
          let doc: Record<string, unknown>;
          try {
            const parsed = JSON.parse(raw) as unknown;
            if (!parsed || typeof parsed !== "object") return;
            doc = parsed as Record<string, unknown>;
          } catch {
            return;
          }
          const nativeUpdatedAt =
            typeof doc["updatedAt"] === "number" && Number.isFinite(doc["updatedAt"])
              ? doc["updatedAt"]
              : 0;
          const localUpdatedAt = readAppearanceUpdatedAt();
          if (nativeUpdatedAt <= 0 || nativeUpdatedAt <= localUpdatedAt) return;

          const nextTheme: ThemeSetting | null =
            doc["theme"] === "light" || doc["theme"] === "dark" || doc["theme"] === "system"
              ? doc["theme"]
              : null;
          const nextDay =
            typeof doc["readingPaperDay"] === "string" &&
            isReadingDayPaperKey(doc["readingPaperDay"])
              ? doc["readingPaperDay"]
              : null;
          const nextNight =
            typeof doc["readingPaperNight"] === "string" &&
            isReadingNightPaperKey(doc["readingPaperNight"])
              ? doc["readingPaperNight"]
              : null;
          const nextLeading =
            typeof doc["readingLeading"] === "string" && isReadingLeadingKey(doc["readingLeading"])
              ? doc["readingLeading"]
              : null;
          const nextFont =
            typeof doc["readingFont"] === "string" && isReadingFontKey(doc["readingFont"])
              ? doc["readingFont"]
              : null;

          if (nextTheme) applyThemeSettingToDom(nextTheme, true);
          if (nextDay) applyReadingDayPaperToDom(nextDay, true);
          if (nextNight) applyReadingNightPaperToDom(nextNight, true);
          if (nextLeading) applyReadingLeadingToDom(nextLeading, true);
          if (nextFont) applyReadingFontToDom(nextFont, true);
          touchAppearanceUpdatedAt(nativeUpdatedAt);

          const fingerprint = JSON.stringify({
            theme: nextTheme ?? readStoredThemeSetting(),
            readingPaperDay: nextDay ?? readingDayPaper,
            readingPaperNight: nextNight ?? readingNightPaper,
            readingLeading: nextLeading ?? readingLeading,
            readingFont: nextFont ?? readingFont,
          });
          rememberSyncedAppearance(fingerprint);
        })
        .finally(() => {
          if (!disposed) setNativeAppearanceReady(true);
        });
    };

    pullNativeAppearance();
    const onVisibility = () => {
      if (document.visibilityState === "visible") pullNativeAppearance();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const appPlugin = getCapacitor()?.Plugins?.App;
    const removeAppState = addCapacitorListener<{ isActive?: boolean }>(
      appPlugin,
      "appStateChange",
      (state) => {
        if (state?.isActive) pullNativeAppearance();
      },
    );
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      removeAppState();
    };
  }, [hydrated, readingDayPaper, readingNightPaper, readingLeading, readingFont]);

  // 2b. Sync `<meta name="theme-color">`, native StatusBar / SystemBars, and offline center appearance.
  useEffect(() => {
    if (!hydrated) return;
    void syncNativeSystemBars(paper, effectiveTheme);
    if (!isCapacitorNative() || !nativeAppearanceReady) return;
    // The offline center writes this file too. Only pushing real changes keeps what was chosen there,
    // and saves a bridge write on every page load.
    const snapshot = {
      theme: readStoredThemeSetting(),
      readingPaperDay: readingDayPaper,
      readingPaperNight: readingNightPaper,
      readingLeading,
      readingFont,
    };
    const fingerprint = JSON.stringify(snapshot);
    if (fingerprint === readSyncedAppearance()) return;
    rememberSyncedAppearance(fingerprint);
    const updatedAt = readAppearanceUpdatedAt() || Date.now();
    const payload = JSON.stringify({ ...snapshot, updatedAt });
    void writeNativeDataUtf8(NATIVE_APPEARANCE_PATH, payload).then((ok) => {
      if (!ok && readSyncedAppearance() === fingerprint) rememberSyncedAppearance(null);
    });
  }, [
    paper,
    readingDayPaper,
    readingNightPaper,
    readingLeading,
    readingFont,
    themeSetting,
    effectiveTheme,
    hydrated,
    nativeAppearanceReady,
  ]);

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
    const beginNavigation = (parsed: URL) => {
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

    const onRoutePush = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
      try {
        beginNavigation(new URL(event.detail, window.location.href));
      } catch {
        // Ignore unparsable targets
      }
    };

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
      beginNavigation(parsed);
    };

    document.addEventListener("click", onClick);
    window.addEventListener(ROUTE_PUSH_EVENT, onRoutePush);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener(ROUTE_PUSH_EVENT, onRoutePush);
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

  // 6. Zero-rerender GPU-composited pull-to-refresh on editorial list routes inside native container.
  useEffect(() => {
    if (!isCapacitorNative()) return;

    let startX = 0;
    let startY = 0;
    let tracking = false;
    let crossedThreshold = false;
    let latestPull = 0;
    let currentPhase: "idle" | "pulling" | "ready" | "refreshing" = "idle";
    let refreshTimer: number | null = null;
    let rafId = 0;
    let pendingPillY = 0;

    const applyPhase = (next: "idle" | "pulling" | "ready" | "refreshing") => {
      if (currentPhase === next) return;
      currentPhase = next;
      setPullPhase(next);
    };

    const schedulePillTransform = (offsetPx: number) => {
      pendingPillY = Math.min(60, Math.round(offsetPx * 0.65));
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        if (pullPillRef.current) {
          pullPillRef.current.style.transform = `translate3d(-50%, ${pendingPillY}px, 0)`;
        }
      });
    };

    const canStartPull = () => {
      if (pullRefreshingRef.current) return false;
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

    // The system taking the gesture over (or a second finger) is not a release: put the pill back, refresh nothing.
    const cancelPull = () => {
      if (!tracking) return;
      tracking = false;
      latestPull = 0;
      schedulePillTransform(0);
      applyPhase("idle");
    };

    const onTouchStart = (event: TouchEvent) => {
      cancelPull();
      if (
        event.touches.length !== 1 ||
        !canStartPull() ||
        isInsideNestedScrollOrEditable(event.target)
      ) {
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
        cancelPull();
        return;
      }

      if (Math.abs(dx) > Math.abs(dy) * 0.55 && latestPull === 0) {
        tracking = false;
        return;
      }

      const damped = Math.min(PULL_REFRESH_MAX_PX, Math.round(dy * 0.45));
      if (damped < 10) return;
      latestPull = damped;
      schedulePillTransform(damped);
      if (damped >= PULL_REFRESH_THRESHOLD_PX) {
        applyPhase("ready");
        if (!crossedThreshold) {
          crossedThreshold = true;
          triggerNativeHaptic("light");
        }
      } else {
        crossedThreshold = false;
        if (damped > 14) {
          applyPhase("pulling");
        }
      }
    };

    const onTouchEnd = () => {
      if (!tracking) return;
      tracking = false;
      if (latestPull >= PULL_REFRESH_THRESHOLD_PX) {
        pullRefreshingRef.current = true;
        applyPhase("refreshing");
        schedulePillTransform(44);
        router.refresh();
        refreshTimer = window.setTimeout(() => {
          pullRefreshingRef.current = false;
          schedulePillTransform(0);
          applyPhase("idle");
          refreshTimer = null;
        }, 700);
      } else {
        schedulePillTransform(0);
        applyPhase("idle");
      }
      latestPull = 0;
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", cancelPull, { passive: true });

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      pullRefreshingRef.current = false;
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", cancelPull);
    };
  }, [router]);

  // 7. Hide the bottom nav while the soft keyboard is up (`globals.css` reads the attribute).
  useEffect(() => {
    if (!isCapacitorNative()) return;
    const keyboard = getCapacitor()?.Plugins?.Keyboard;
    const root = document.documentElement;
    const setKeyboardOpen = (open: boolean) => {
      if (open) root.dataset.psKeyboardOpen = "1";
      else delete root.dataset.psKeyboardOpen;
    };
    const removers = KEYBOARD_EVENTS.map(([eventName, open]) =>
      addCapacitorListener<{ keyboardHeight?: number } | undefined>(keyboard, eventName, (info) =>
        setKeyboardOpen(open && info?.keyboardHeight !== 0),
      ),
    );
    // Leaving the app closes the keyboard, sometimes without a hide event.
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") setKeyboardOpen(false);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      removers.forEach((remove) => remove());
      document.removeEventListener("visibilitychange", onVisibilityChange);
      setKeyboardOpen(false);
    };
  }, []);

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

  const showPullIndicator = pullPhase !== "idle";
  const pullText =
    pullPhase === "refreshing"
      ? mobileAppCopy.pullRefreshingHint
      : pullPhase === "ready"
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
                aria-label={mobileAppCopy.routeLoadingDismissAction}
                onClick={() => setOfflineDismissed(true)}
                className="inline-flex min-h-[32px] min-w-[32px] cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
              >
                ×
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div
        ref={pullPillRef}
        aria-live="polite"
        role="status"
        className={`ps-pull-refresh-pill pointer-events-none fixed left-1/2 z-[var(--z-pull-pill,150)] border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 py-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] will-change-transform ${
          showPullIndicator ? "opacity-100" : "opacity-0"
        }`}
        style={{
          top: "var(--safe-area-top)",
          transform: "translate3d(-50%, 0px, 0)",
        }}
      >
        {showPullIndicator ? pullText : null}
      </div>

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
