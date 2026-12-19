"use client";

import { useEffect, useRef, useState } from "react";
import { ArictiaButton, Icon, PaperButton, PaperDialog } from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import type { EffectiveTheme, PaperKey } from "@/lib/ui/appearance";
import {
  CHECK_APP_UPDATE_EVENT,
  getNativePlatform,
  isCapacitorNative,
  openExternalUrlNatively,
} from "@/lib/ui/native-bridge";
import type { AppVersionPayload } from "@/app/api/app/version/route";

import {
  compareSemver,
  createAppUpdateCheck,
  IGNORED_VERSION_KEY,
} from "@/lib/ui/app-update-check";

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

  useEffect(() => {
    const controller = new AbortController();
    const checkUpdate = createAppUpdateCheck(
      (status) => onNotify(mobileAppCopyRef.current[status]),
      (payload, installed) => {
        setCurrentVersion(installed);
        setRelease(payload);
      },
      controller.signal,
    );

    const timer = window.setTimeout(() => {
      void checkUpdate(false);
    }, 2500);

    const onManualCheck = () => {
      void checkUpdate(true);
    };
    window.addEventListener(CHECK_APP_UPDATE_EVENT, onManualCheck);

    return () => {
      controller.abort();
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
  const isIos =
    platform === "ios" ||
    (platform === "web" &&
      typeof navigator !== "undefined" &&
      /iPhone|iPad|iPod/i.test(navigator.userAgent));
  const isNative = isCapacitorNative();
  const androidTarget = release?.directAndroidApkUrl ?? release?.androidApkUrl ?? null;
  const iosTarget = release?.directIosIpaUrl ?? release?.iosIpaUrl ?? null;
  const primaryDownloadUrl = isAndroid ? androidTarget : isIos ? iosTarget : androidTarget;
  const secondaryDirectUrl = !isAndroid && !isIos ? iosTarget : null;

  const openUrl = (url: string) => {
    const absoluteUrl =
      typeof window !== "undefined" ? new URL(url, window.location.origin).href : url;
    if (isNative) {
      void openExternalUrlNatively(absoluteUrl, paper, effectiveTheme).then((opened) => {
        if (!opened) window.open(absoluteUrl, "_blank", "noopener,noreferrer");
      });
    } else {
      window.open(absoluteUrl, "_blank", "noopener,noreferrer");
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
            <ul className="m-0 max-h-[34vh] list-disc space-y-1.5 overflow-y-auto pr-1.5 pl-5 font-[family-name:var(--font-body-serif)] text-[0.9rem] font-normal leading-[1.65] text-[var(--ink-primary)]">
              {release.notesSummary.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          ) : null}

          <p className="m-0 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] p-3 leading-[1.65] text-[var(--ink-secondary)]">
            {isAndroid
              ? mobileAppCopy.updateDialogAndroidHint
              : isIos
                ? mobileAppCopy.updateDialogIosHint
                : mobileAppCopy.updateDialogDesktopHint}
          </p>

          <div className="flex flex-col gap-2.5 pt-1">
            <ArictiaButton
              type="button"
              tone="zone"
              onClick={() => openUrl(primaryDownloadUrl ?? release.releaseUrl)}
            >
              <Icon name={primaryDownloadUrl ? "download" : "arrow-up-right"} size={14} />
              <span>
                {!primaryDownloadUrl
                  ? mobileAppCopy.updateDialogOpenReleaseIos
                  : isIos
                    ? mobileAppCopy.updateDialogDownloadIos
                    : mobileAppCopy.updateDialogDownloadAndroid}
              </span>
            </ArictiaButton>

            {secondaryDirectUrl ? (
              <PaperButton
                type="button"
                variant="secondary"
                onClick={() => openUrl(secondaryDirectUrl)}
              >
                <Icon name="download" size={13} />
                <span>{mobileAppCopy.updateDialogDownloadIos}</span>
              </PaperButton>
            ) : null}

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
