"use client";

import { useEffect, useId, useRef, useState } from "react";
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
import {
  copyTextWithFallback,
  formatDownloadByteSize,
  isDifferentOrigin,
  isDirectDownloadApiPath,
  resolveCanonicalDownloadUrl,
  resolveDirectDownloadTarget,
  triggerAnchorDownload,
} from "@/lib/ui/app-download";

export interface AppUpdateDialogProps {
  readonly paper: PaperKey;
  readonly effectiveTheme: EffectiveTheme;
  readonly onNotify: (message: string) => void;
}

/**
 * Quiet V6 Paper App Update Dialog:
 * - Auto-checks `/api/app/version` 2.5s after native app launch (throttled to 24h).
 * - Responds immediately to manual `CHECK_APP_UPDATE_EVENT` triggers from the drawer.
 * - Android native resolves an R2 presigned URL and hands off via `Intent.ACTION_VIEW` to the
 *   full system browser (bypassing Chrome Custom Tab `DownloadInterstitial` hangs); web triggers
 *   direct `<a download>` without spawning blank tabs; includes a direct-link copy fallback.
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
  const [preparing, setPreparing] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [copyStatusText, setCopyStatusText] = useState("");
  const copyTargetId = useId();
  const copyTimerRef = useRef<number | null>(null);
  const lastCopyAnnouncementRef = useRef("");
  const downloadAbortRef = useRef<AbortController | null>(null);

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
      downloadAbortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      window.clearTimeout(timer);
      window.removeEventListener(CHECK_APP_UPDATE_EVENT, onManualCheck);
    };
  }, [onNotify]);

  const closeDialog = () => {
    downloadAbortRef.current?.abort();
    downloadAbortRef.current = null;
    setPreparing(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopyState("idle");
    setCopyStatusText("");
    setRelease(null);
  };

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
  const primarySizeLabel = formatDownloadByteSize(
    isIos ? release?.iosIpaSizeBytes : release?.androidApkSizeBytes,
  );
  const secondarySizeLabel = formatDownloadByteSize(release?.iosIpaSizeBytes);
  const canonicalPrimaryUrl = primaryDownloadUrl
    ? resolveCanonicalDownloadUrl(primaryDownloadUrl)
    : null;

  const openWebPage = (url: string) => {
    const absoluteUrl = resolveCanonicalDownloadUrl(url);
    if (isNative) {
      void openExternalUrlNatively(absoluteUrl, paper, effectiveTheme).then((opened) => {
        if (!opened) window.open(absoluteUrl, "_blank", "noopener,noreferrer");
      });
    } else {
      window.open(absoluteUrl, "_blank", "noopener,noreferrer");
    }
  };

  const startDirectDownload = async (targetUrl: string, targetPlatform: "android" | "ios") => {
    const canonicalUrl = resolveCanonicalDownloadUrl(targetUrl);
    const defaultFileName = release
      ? targetPlatform === "android"
        ? `PowlShaw-v${release.latestVersion}-android-release.apk`
        : `PowlShaw-v${release.latestVersion}-ios-unsigned.ipa`
      : undefined;

    if (!isDirectDownloadApiPath(targetUrl)) {
      openWebPage(canonicalUrl);
      return;
    }

    if (!isNative) {
      triggerAnchorDownload(canonicalUrl, defaultFileName);
      onNotify(mobileAppCopy.updateDialogDownloadStartedNotice);
      return;
    }

    // Android native: resolve R2 presigned URL (same-origin API call) and hand off via
    // external-origin navigation so Capacitor `Bridge.launchIntent` opens the full system
    // browser (`Intent.ACTION_VIEW`), completely bypassing Chrome Custom Tab DownloadInterstitial.
    if (isAndroid && targetPlatform === "android") {
      if (preparing) return;
      downloadAbortRef.current?.abort();
      const controller = new AbortController();
      downloadAbortRef.current = controller;
      setPreparing(true);
      try {
        const resolved = await resolveDirectDownloadTarget(targetUrl, controller.signal);
        if (controller.signal.aborted) return;
        const handoffUrl =
          resolved?.delivery === "r2" ? resolved.url : (resolved?.directUrl ?? canonicalUrl);
        if (isDifferentOrigin(handoffUrl)) {
          onNotify(mobileAppCopy.updateDialogHandoffNotice);
          window.location.assign(handoffUrl);
          return;
        }
        // Same-origin relay fallback (e.g. R2 unavailable): open externally instead of trapping WebView.
        const opened = await openExternalUrlNatively(handoffUrl, paper, effectiveTheme);
        if (!opened) {
          window.open(handoffUrl, "_blank", "noopener,noreferrer");
        }
        onNotify(mobileAppCopy.updateDialogHandoffNotice);
      } finally {
        if (downloadAbortRef.current === controller) {
          downloadAbortRef.current = null;
        }
        setPreparing(false);
      }
      return;
    }

    // iOS native: open canonical direct URL in SFSafariViewController (redirects to R2 with Content-Length).
    const opened = await openExternalUrlNatively(canonicalUrl, paper, effectiveTheme);
    if (!opened) {
      window.open(canonicalUrl, "_blank", "noopener,noreferrer");
    }
  };

  const handleCopyDirectLink = async () => {
    if (!canonicalPrimaryUrl) return;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    const ok = await copyTextWithFallback(canonicalPrimaryUrl);
    let message: string = ok
      ? mobileAppCopy.updateDialogCopiedStatus
      : mobileAppCopy.updateDialogCopyFailedStatus;
    // Append NBSP when repeating the same announcement so VoiceOver re-announces the live region.
    if (message === lastCopyAnnouncementRef.current) {
      message = `${message}\u00A0`;
    }
    lastCopyAnnouncementRef.current = message;
    setCopyState(ok ? "copied" : "failed");
    setCopyStatusText(message);
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState("idle");
      setCopyStatusText("");
      copyTimerRef.current = null;
    }, 2400);
  };

  const primaryActionText = preparing
    ? mobileAppCopy.updateDialogPreparingAction
    : !primaryDownloadUrl
      ? mobileAppCopy.updateDialogOpenReleaseIos
      : isIos
        ? mobileAppCopy.updateDialogDownloadIos
        : mobileAppCopy.updateDialogDownloadAndroid;

  return (
    <PaperDialog
      open={release !== null}
      onClose={closeDialog}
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
            <ul className="m-0 max-h-[24vh] list-disc space-y-1.5 overflow-y-auto pr-1.5 pl-5 font-[family-name:var(--font-body-serif)] text-[0.9rem] font-normal leading-[1.65] text-[var(--ink-primary)]">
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
              disabled={preparing}
              onClick={() => {
                if (primaryDownloadUrl) {
                  void startDirectDownload(primaryDownloadUrl, isIos ? "ios" : "android");
                } else {
                  openWebPage(release.releaseUrl);
                }
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <Icon name={primaryDownloadUrl ? "download" : "arrow-up-right"} size={14} />
                <span>
                  {primaryActionText}
                  {!preparing && primaryDownloadUrl && primarySizeLabel
                    ? `（${primarySizeLabel}）`
                    : ""}
                </span>
              </span>
            </ArictiaButton>

            {secondaryDirectUrl ? (
              <PaperButton
                type="button"
                variant="secondary"
                onClick={() => void startDirectDownload(secondaryDirectUrl, "ios")}
              >
                <Icon name="download" size={13} />
                <span>
                  {mobileAppCopy.updateDialogDownloadIos}
                  {secondarySizeLabel ? `（${secondarySizeLabel}）` : ""}
                </span>
              </PaperButton>
            ) : null}

            {canonicalPrimaryUrl ? (
              <div className="flex flex-col gap-2 border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-3 py-2.5">
                <span className="font-[family-name:var(--font-ui)] text-[12px] leading-[1.5] font-medium text-[var(--ink-muted)]">
                  {mobileAppCopy.updateDialogFallbackHint}
                </span>
                <code
                  id={copyTargetId}
                  className="block select-all break-all font-[family-name:var(--font-mono)] text-[11.5px] leading-[1.45] text-[var(--ink-primary)]"
                >
                  {canonicalPrimaryUrl}
                </code>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <PaperButton
                    type="button"
                    variant="secondary"
                    data-copied={copyState === "copied" ? "" : undefined}
                    data-failed={copyState === "failed" ? "" : undefined}
                    onClick={() => void handleCopyDirectLink()}
                  >
                    <Icon name={copyState === "copied" ? "check" : "copy"} size={13} />
                    <span>{mobileAppCopy.updateDialogCopyLinkAction}</span>
                  </PaperButton>
                  <span
                    role="status"
                    aria-live="polite"
                    className={`font-[family-name:var(--font-ui)] text-[12px] font-medium transition-opacity duration-150 motion-reduce:transition-none ${
                      copyStatusText ? "opacity-100" : "opacity-0"
                    } ${
                      copyState === "failed"
                        ? "text-[var(--accent-vermilion-ink)]"
                        : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    {copyStatusText}
                  </span>
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-2">
              <PaperButton
                type="button"
                variant="secondary"
                onClick={() => openWebPage(release.releaseUrl)}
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
                  closeDialog();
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
