"use client";

import { Icon } from "@/components/primitives/Icon";
import { CHECK_APP_UPDATE_EVENT } from "@/lib/ui/native-bridge";

export interface AppDownloadIconTriggerProps {
  readonly ariaLabel: string;
}

/**
 * Quiet footer trigger that opens `<AppUpdateDialog />` with Mainland China
 * direct-connect APK/IPA download channels (plus GitHub Releases fallback).
 */
export function AppDownloadIconTrigger({ ariaLabel }: Readonly<AppDownloadIconTriggerProps>) {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(CHECK_APP_UPDATE_EVENT))}
      aria-label={ariaLabel}
      title={ariaLabel}
      className="ps-icon-action h-[36px] w-[36px] cursor-pointer border-0 bg-transparent text-inherit max-sm:h-[44px] max-sm:w-[44px]"
    >
      <Icon name="download" size={16} />
    </button>
  );
}
