"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { MOBILE_APP_COPY, SITE_COPY } from "@/config/site-copy";
import { getNativeOfflineCenterUrl } from "@/lib/ui/native-bridge";
import { popPreviousInAppUrl } from "@/lib/ui/nav-history";

const emptySubscribe = () => () => {};
const getNativeCenterClient = () => getNativeOfflineCenterUrl("network");
const getNativeCenterServer = () => null;
const papers = {
  washi: { light: ["#F7F6F3", "#1B1A18", "#504D47"], dark: ["#161412", "#EBE6DE", "#C2BBB0"] },
  porcelain: { light: ["#F4F4F2", "#1B1B19", "#4F4E4A"], dark: ["#141517", "#E9E8E4", "#BFBDB8"] },
  dawn: { light: ["#F2F4F4", "#191C1D", "#4B5255"], dark: ["#10151A", "#E6EBEF", "#BCC6CD"] },
  gallery: { light: ["#F6F6F5", "#1A1A1A", "#505050"], dark: ["#0B0B0C", "#E9E9EB", "#C0C0C4"] },
} as const;
const getPaper = () => {
  try {
    const paper = window.localStorage.getItem("ps-paper");
    if (paper && Object.hasOwn(papers, paper)) return papers[paper as keyof typeof papers];
  } catch {
    // Storage can be unavailable on the error page.
  }
  return papers.washi;
};
const getDarkThemeClient = () => {
  const osDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  try {
    const stored = window.localStorage.getItem("ps-theme");
    return stored === "dark" || (stored !== "light" && osDark);
  } catch {
    return osDark;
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

  const paper = useSyncExternalStore(emptySubscribe, getPaper, () => papers.washi);
  const [bgPage, inkPrimary, inkSecondary] = paper[dark ? "dark" : "light"];
  const accentInk = dark ? "#F09F95" : "#9E2A22";
  const accentBorder = dark ? "#CC6258" : "#B2342C";
  const controlBorder = dark ? (paper === papers.gallery ? "#8D8D94" : "#847D72") : "#7D7870";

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
