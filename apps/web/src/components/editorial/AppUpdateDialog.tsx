"use client";

import { useEffect, useRef, useState } from "react";
import { ArictiaButton, Icon, PaperButton, PaperDialog } from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import type { EffectiveTheme, PaperKey } from "@/lib/ui/appearance";
import {
  CHECK_APP_UPDATE_EVENT,
  getNativeAppVersion,
  getNativePlatform,
  isCapacitorNative,
  openExternalUrlNatively,
} from "@/lib/ui/native-bridge";
import type { AppVersionPayload } from "@/app/api/app/version/route";

const LAST_CHECK_KEY = "ps-app-update-last-check";
const IGNORED_VERSION_KEY = "ps-app-update-ignored";
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

function compareSemver(a: string, b: string): number {
  const parse = (raw: string) => {
    const clean = raw.trim().replace(/^v/, "");
    const dashIdx = clean.indexOf("-");
    const core = dashIdx >= 0 ? clean.slice(0, dashIdx) : clean;
    const pre = dashIdx >= 0 ? clean.slice(dashIdx + 1) : "";
    const parts = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return { parts, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa.parts[i] ?? 0) - (pb.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  // Stable release > prerelease of same core version
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

export interface AppUpdateDialogProps {
  readonly paper: PaperKey;
  readonly effectiveTheme: EffectiveTheme;
  readonly onNotify: (message: string) => void;
}

/**
 * Quiet V6 Paper App Update Dialog:
 * - Auto-checks `/api/app/version` 2.5s after native app launch (throttled to 24h).
 * - Responds immediately to manual `CHECK_APP_UPDATE_EVENT` triggers from the drawer.
 * - Android downloads the signed APK via system browser; iOS links to GitHub Releases.
 */
export function AppUpdateDialog({
  paper,
  effectiveTheme,
  onNotify,
}: Readonly<AppUpdateDialogProps>) {
  const mobileAppCopy = useExtraCopy("mobileApp");
  const mobileAppCopyRef = useRef(mobileAppCopy);
  useEffect(() => {
    mobileAppCopyRef.current = mobileAppCopy;
  }, [mobileAppCopy]);
  const [release, setRelease] = useState<AppVersionPayload | null>(null);
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const inFlightRef = useRef<boolean>(false);

  useEffect(() => {
    let cancelled = false;

    const checkUpdate = async (manual: boolean) => {
      if (inFlightRef.current) return;
      const native = isCapacitorNative();
      if (!manual && !native) return;

      if (!manual) {
        try {
          const lastCheck = Number(window.localStorage.getItem(LAST_CHECK_KEY) ?? "0");
          if (Number.isFinite(lastCheck) && Date.now() - lastCheck < CHECK_INTERVAL_MS) {
            return;
          }
        } catch {
          // Proceed on restricted storage
        }
      }

      if (manual) {
        onNotify(mobileAppCopyRef.current.updateCheckingStatus);
      }

      inFlightRef.current = true;
      try {
        const installed = native ? await getNativeAppVersion() : null;
        // If native version cannot be probed reliably, skip silent auto-nag to avoid infinite loop.
        if (!manual && native && !installed) return;
        const url = manual ? `/api/app/version?fresh=1&_t=${Date.now()}` : "/api/app/version";
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok || cancelled) {
          if (manual) onNotify(mobileAppCopyRef.current.updateErrorStatus);
          return;
        }
        const payload = (await res.json()) as AppVersionPayload;
        try {
          window.localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
        } catch {
          // Ignore storage error
        }
        if (cancelled) return;

        if (!native || !installed) {
          // Web manual check or unknown native version opens release info directly without fake version diff.
          setCurrentVersion(null);
          setRelease(payload);
          return;
        }

        if (compareSemver(payload.latestVersion, installed) <= 0) {
          if (manual) {
            onNotify(mobileAppCopyRef.current.updateLatestStatus);
            setCurrentVersion(installed);
            setRelease(payload);
          }
          return;
        }

        if (!manual) {
          try {
            const ignored = window.localStorage.getItem(IGNORED_VERSION_KEY);
            if (ignored === payload.latestVersion) return;
          } catch {
            // Ignore
          }
        }

        setCurrentVersion(installed);
        setRelease(payload);
      } catch {
        if (manual) onNotify(mobileAppCopyRef.current.updateErrorStatus);
      } finally {
        inFlightRef.current = false;
      }
    };

    const timer = window.setTimeout(() => {
      void checkUpdate(false);
    }, 2500);

    const onManualCheck = () => {
      void checkUpdate(true);
    };
    window.addEventListener(CHECK_APP_UPDATE_EVENT, onManualCheck);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener(CHECK_APP_UPDATE_EVENT, onManualCheck);
    };
  }, [onNotify]);

  const platform = getNativePlatform();
  const isAndroid =
    platform === "android" ||
    (platform === "web" &&
      typeof navigator !== "undefined" &&
      /Android/i.test(navigator.userAgent));
  const isNative = isCapacitorNative();

  const openUrl = (url: string) => {
    if (isNative) {
      void openExternalUrlNatively(url, paper, effectiveTheme).then((opened) => {
        if (!opened) window.open(url, "_blank", "noopener,noreferrer");
      });
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <PaperDialog
      open={release !== null}
      onClose={() => setRelease(null)}
      eyebrow={mobileAppCopy.updateDialogEyebrow}
      title={
        release
          ? isNative && currentVersion && compareSemver(release.latestVersion, currentVersion) <= 0
            ? `${release.title}（${mobileAppCopy.updateLatestStatus.replace(/[。.]$/, "")}）`
            : formatSiteCopy(mobileAppCopy.updateDialogTitleTemplate, {
                version: release.latestVersion,
              })
          : ""
      }
      closedBy="any"
      maxWidthClass="max-w-[440px]"
    >
      {release ? (
        <div className="flex flex-col gap-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2.5 text-[var(--ink-muted)]">
            <div className="flex flex-col gap-0.5">
              <span>{release.title}</span>
              {release.publishedAt ? (
                <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {release.publishedAt.slice(0, 10)}
                </span>
              ) : null}
            </div>
            <span className="border border-[var(--border-control)] px-2 py-0.5 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-primary)] tabular-nums">
              {isNative &&
              currentVersion &&
              compareSemver(release.latestVersion, currentVersion) > 0
                ? formatSiteCopy(mobileAppCopy.updateVersionPairTemplate, {
                    current: currentVersion,
                    latest: release.latestVersion,
                  })
                : `v${release.latestVersion}`}
            </span>
          </div>

          {release.notesSummary.length > 0 ? (
            <ul className="m-0 list-disc space-y-1.5 pl-5 font-[family-name:var(--font-body-serif)] text-[0.9rem] font-normal leading-[1.65] text-[var(--ink-primary)]">
              {release.notesSummary.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          ) : null}

          <p className="m-0 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] p-3 leading-[1.65] text-[var(--ink-secondary)]">
            {isAndroid ? mobileAppCopy.updateDialogAndroidHint : mobileAppCopy.updateDialogIosHint}
          </p>

          <div className="flex flex-col gap-2.5 pt-1">
            <ArictiaButton
              type="button"
              tone="zone"
              onClick={() => {
                const targetUrl =
                  isAndroid && release.androidApkUrl ? release.androidApkUrl : release.releaseUrl;
                openUrl(targetUrl);
              }}
            >
              <Icon name={isAndroid ? "download" : "arrow-up-right"} size={14} />
              <span>
                {isAndroid
                  ? mobileAppCopy.updateDialogDownloadAndroid
                  : mobileAppCopy.updateDialogOpenReleaseIos}
              </span>
            </ArictiaButton>

            <div className="grid grid-cols-2 gap-2">
              <PaperButton
                type="button"
                variant="secondary"
                onClick={() => openUrl(release.releaseUrl)}
              >
                <Icon name="arrow-up-right" size={13} />
                <span>{mobileAppCopy.updateOpenGithubAction}</span>
              </PaperButton>
              <PaperButton
                type="button"
                variant="secondary"
                onClick={() => {
                  if (isNative) {
                    try {
                      window.localStorage.setItem(IGNORED_VERSION_KEY, release.latestVersion);
                    } catch {
                      // Ignore
                    }
                  }
                  setRelease(null);
                }}
              >
                {isNative
                  ? mobileAppCopy.updateDialogIgnoreAction
                  : mobileAppCopy.updateDialogLaterAction}
              </PaperButton>
            </div>
          </div>
        </div>
      ) : null}
    </PaperDialog>
  );
}
