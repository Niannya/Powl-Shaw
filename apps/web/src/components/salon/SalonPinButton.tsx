"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  toggleFolioWorkPinAction,
  toggleSalonPostPinAction,
} from "@/app/(editorial)/salon/actions";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

export interface SalonPinButtonProps {
  readonly targetType: "salon_post" | "folio_work";
  readonly targetId: string;
  readonly isPinned: boolean;
  readonly className?: string;
}

/**
 * Quiet editorial pin toggle visible only to admins / `moderation` grant holders.
 * Calls the server action (which re-verifies grant + writes `admin_audit_logs`) and refreshes.
 */
export function SalonPinButton({
  targetType,
  targetId,
  isPinned,
  className = "",
}: Readonly<SalonPinButtonProps>) {
  const router = useRouter();
  const c = useExtraCopy("collections");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const handleToggle = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const res =
        targetType === "salon_post"
          ? await toggleSalonPostPinAction({ postId: targetId, pinned: !isPinned })
          : await toggleFolioWorkPinAction({ workSlug: targetId, pinned: !isPinned });
      if (!res.ok) {
        setFailed(true);
        return;
      }
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        disabled={busy}
        aria-pressed={isPinned}
        onClick={() => void handleToggle()}
        className={`ps-tap-44 inline-flex cursor-pointer items-center justify-center border-0 bg-transparent p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[120ms] disabled:opacity-50 [@media(pointer:coarse)]:px-1 ${
          isPinned
            ? "text-[var(--zone-accent-ink)] hover:underline"
            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
        } ${className}`}
      >
        {busy ? "…" : isPinned ? c.unpinAction : c.pinAction}
      </button>
      <span
        role="status"
        className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] empty:sr-only"
      >
        {failed ? c.pinFail : null}
      </span>
    </>
  );
}
