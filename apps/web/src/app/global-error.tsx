"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { MOBILE_APP_COPY, SITE_COPY } from "@/config/site-copy";
import { getNativeOfflineCenterUrl } from "@/lib/ui/native-bridge";
import { popPreviousInAppUrl } from "@/lib/ui/nav-history";

const emptySubscribe = () => () => {};
const getNativeCenterClient = () => getNativeOfflineCenterUrl("network");
const getNativeCenterServer = () => null;
const getDarkThemeClient = () => {
  try {
    const stored = window.localStorage.getItem("ps-theme");
    const osDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
    return stored === "dark" || (stored !== "light" && osDark);
  } catch {
    return false;
  }
};
const getDarkThemeServer = () => false;

export default function GlobalError({
  reset,
}: Readonly<{
  error: Error & { digest?: string };
  reset: () => void;
}>) {
  const { errors } = SITE_COPY;
  const [retrying, setRetrying] = useState(false);
  const [statusText, setStatusText] = useState("");
  const dark = useSyncExternalStore(emptySubscribe, getDarkThemeClient, getDarkThemeServer);
  const nativeCenterUrl = useSyncExternalStore(
    emptySubscribe,
    getNativeCenterClient,
    getNativeCenterServer,
  );
  const reloadTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (reloadTimerRef.current !== null) {
        window.clearTimeout(reloadTimerRef.current);
      }
    };
  }, []);

  const handleRetry = () => {
    if (retrying) return;
    setRetrying(true);
    setStatusText(MOBILE_APP_COPY.networkRetryingStatus);
    try {
      reset();
    } catch {
      window.location.reload();
      return;
    }
    reloadTimerRef.current = window.setTimeout(() => {
      window.location.reload();
    }, 3500);
  };

  const handleBack = () => {
    setStatusText(MOBILE_APP_COPY.networkRetryingStatus);
    if (window.history.length > 1) {
      window.history.back();
      return;
    }
    const prev = popPreviousInAppUrl(window.location.pathname + window.location.search);
    window.location.assign(prev ?? "/home");
  };

  const bgPage = dark ? "#181511" : "#F9F8F5";
  const inkPrimary = dark ? "#EBE6DD" : "#1B1A18";
  const inkSecondary = dark ? "#BCB5A9" : "#53504A";
  const accentInk = dark ? "#F09F95" : "#9E2A22";
  const accentBorder = dark ? "#CC6258" : "#B2342C";
  const controlBorder = dark ? "#7E786E" : "#807B73";

  return (
    <html lang="zh-CN">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          backgroundColor: bgPage,
          color: inkPrimary,
          fontFamily: '"Noto Serif SC", "Source Han Serif SC", Georgia, serif',
        }}
      >
        <main
          style={{
            maxWidth: "44rem",
            margin: "0 auto",
            paddingTop: "calc(3rem + var(--safe-area-inset-top, env(safe-area-inset-top, 0px)))",
            paddingBottom:
              "calc(3rem + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))",
            paddingLeft: "1.5rem",
            paddingRight: "1.5rem",
          }}
        >
          <nav
            aria-label="页面位置"
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "1rem",
              marginBottom: "1.5rem",
              fontFamily: 'system-ui, -apple-system, "PingFang SC", sans-serif',
              fontSize: "0.85rem",
            }}
          >
            <button
              type="button"
              style={{
                minHeight: "44px",
                padding: "0 0.25rem",
                border: 0,
                background: "transparent",
                color: inkSecondary,
                cursor: "pointer",
                textDecoration: "underline",
              }}
              onClick={handleBack}
            >
              返回上一页
            </button>
            <a
              href="/home"
              style={{
                display: "inline-flex",
                minHeight: "44px",
                alignItems: "center",
                color: inkSecondary,
                textDecoration: "underline",
              }}
            >
              {errors.notFoundHomeAction}
            </a>
            <a
              href={nativeCenterUrl ? nativeCenterUrl.replace("#network", "#library") : "/offline"}
              style={{
                display: "inline-flex",
                minHeight: "44px",
                alignItems: "center",
                color: accentInk,
                textDecoration: "underline",
              }}
            >
              {MOBILE_APP_COPY.errorOpenOfflineAction}
            </a>
          </nav>

          <div style={{ borderTop: `2px solid ${inkPrimary}`, paddingTop: "1.5rem" }}>
            <h1 style={{ fontWeight: 400, fontSize: "1.56rem", margin: 0 }}>
              {errors.unexpectedErrorTitle}
            </h1>
            <p
              style={{
                marginTop: "1rem",
                marginBottom: "2rem",
                color: inkSecondary,
                lineHeight: 1.8,
              }}
            >
              {errors.unexpectedErrorDescription}
            </p>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "0.75rem",
                fontFamily: 'system-ui, -apple-system, "PingFang SC", sans-serif',
                fontSize: "0.875rem",
              }}
            >
              <button
                type="button"
                disabled={retrying}
                onClick={handleRetry}
                style={{
                  minHeight: "44px",
                  padding: "0 1.25rem",
                  border: `1px solid ${accentBorder}`,
                  borderRadius: 0,
                  background: "transparent",
                  color: accentInk,
                  cursor: retrying ? "wait" : "pointer",
                  opacity: retrying ? 0.65 : 1,
                }}
              >
                {retrying ? MOBILE_APP_COPY.errorRetryingAction : errors.retryAction}
              </button>
              <button
                type="button"
                onClick={() => {
                  setStatusText(MOBILE_APP_COPY.networkRetryingStatus);
                  window.location.reload();
                }}
                style={{
                  minHeight: "44px",
                  padding: "0 1.25rem",
                  border: `1px solid ${controlBorder}`,
                  borderRadius: 0,
                  background: "transparent",
                  color: inkPrimary,
                  cursor: "pointer",
                }}
              >
                {MOBILE_APP_COPY.errorReloadAction}
              </button>
              {nativeCenterUrl ? (
                <a
                  href={nativeCenterUrl}
                  style={{
                    display: "inline-flex",
                    minHeight: "44px",
                    alignItems: "center",
                    padding: "0 1rem",
                    border: `1px solid ${controlBorder}`,
                    color: inkSecondary,
                    textDecoration: "none",
                  }}
                >
                  {MOBILE_APP_COPY.networkSwitchLineAction}
                </a>
              ) : null}
            </div>
            <p
              role="status"
              aria-live="polite"
              style={{
                marginTop: "0.85rem",
                minHeight: "1.25rem",
                fontFamily: 'system-ui, -apple-system, "PingFang SC", sans-serif',
                fontSize: "0.8rem",
                color: inkSecondary,
              }}
            >
              {statusText}
            </p>
          </div>
        </main>
      </body>
    </html>
  );
}
