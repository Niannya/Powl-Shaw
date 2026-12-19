"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { getNativeOfflineCenterUrl } from "@/lib/ui/native-bridge";
import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";

const emptySubscribe = () => () => {};
const getNativeCenterClient = () => getNativeOfflineCenterUrl("network");
const getNativeCenterServer = () => null;

export default function AppError({
  reset,
}: Readonly<{
  error: Error & { digest?: string };
  reset: () => void;
}>) {
  const catalog = useSiteCopy();
  const mobileAppCopy = useExtraCopy("mobileApp");
  const { errors } = catalog;
  const [retrying, setRetrying] = useState(false);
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
    try {
      reset();
    } catch {
      window.location.reload();
      return;
    }
    // If React re-throws the same boundary error immediately, force a real reload instead of appearing frozen.
    reloadTimerRef.current = window.setTimeout(() => {
      window.location.reload();
    }, 550);
  };

  return (
    <main className="mx-auto flex min-h-[60dvh] max-w-[44rem] flex-col justify-center px-6 py-[var(--spacing-3)] text-[var(--ink-primary)]">
      <BreadcrumbBar items={[{ label: errors.unexpectedErrorTitle }]} />
      <div className="border-t-2 border-[var(--ink-primary)] pt-[var(--spacing-2)]">
        <h1 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.56rem] font-normal tracking-[0.03em]">
          {errors.unexpectedErrorTitle}
        </h1>
        <p className="mt-[var(--spacing-h)] mb-[var(--spacing-2)] text-[var(--ink-secondary)]">
          {errors.unexpectedErrorDescription}
        </p>
        <div className="flex flex-wrap items-center gap-3 font-[family-name:var(--font-ui)] text-[0.85rem]">
          <button
            type="button"
            disabled={retrying}
            onClick={handleRetry}
            data-tone="core"
            className="ps-action-btn min-h-[44px] cursor-pointer px-5 font-[family-name:var(--font-ui)] disabled:opacity-60"
          >
            {retrying ? mobileAppCopy.errorRetryingAction : errors.retryAction}
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex min-h-[44px] cursor-pointer items-center border border-[var(--border-control)] bg-transparent px-4 text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
          >
            {mobileAppCopy.errorReloadAction}
          </button>
          <Link
            href="/offline"
            className="inline-flex min-h-[44px] items-center text-[var(--accent-vermilion-ink)] no-underline hover:underline"
          >
            [ {mobileAppCopy.errorOpenOfflineAction} ]
          </Link>
          <Link
            href="/home"
            className="inline-flex min-h-[44px] items-center text-[var(--ink-secondary)] no-underline hover:underline"
          >
            [ {errors.notFoundHomeAction} ]
          </Link>
          {nativeCenterUrl ? (
            <a
              href={nativeCenterUrl}
              className="inline-flex min-h-[44px] items-center text-[var(--ink-secondary)] no-underline hover:underline"
            >
              [ {mobileAppCopy.networkSwitchLineAction} ]
            </a>
          ) : null}
        </div>
        <p
          role="status"
          aria-live="polite"
          className="mt-3 min-h-[1.25rem] text-[12px] text-[var(--ink-muted)]"
        >
          {retrying ? mobileAppCopy.networkRetryingStatus : ""}
        </p>
      </div>
    </main>
  );
}
