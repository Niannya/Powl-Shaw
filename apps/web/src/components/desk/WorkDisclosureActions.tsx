"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { useExtraCopy } from "@/lib/ui/site-copy-context";

type DisclosureAction = "release_body" | "reveal_bylines";

interface WorkDisclosureActionsProps {
  readonly workSlug: string;
  readonly version: number;
  readonly canReleaseBody: boolean;
  readonly canRevealBylines: boolean;
}

/**
 * Reusable per-work disclosure entry.
 *
 * The component renders nothing for an actor without the matching capability, so
 * a blind manuscript or a co-author's private name is never surfaced here. Every
 * request carries the version from the server payload; a 409 refreshes the RSC
 * tree instead of retrying the stale snapshot.
 */
export function WorkDisclosureActions({
  workSlug,
  version,
  canReleaseBody,
  canRevealBylines,
}: WorkDisclosureActionsProps) {
  const COPY = useExtraCopy("workDisclosure");
  const router = useRouter();
  const [pending, setPending] = useState<DisclosureAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!canReleaseBody && !canRevealBylines) return null;

  const run = async (action: DisclosureAction) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/works/${encodeURIComponent(workSlug)}/disclosure`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, expectedVersion: version }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (response.ok) {
        setPending(null);
        setNotice(action === "release_body" ? COPY.successBody : COPY.successBylines);
        router.refresh();
        return;
      }
      const code =
        typeof payload === "object" && payload !== null && "error" in payload
          ? String((payload as { error: unknown }).error)
          : "";
      if (response.status === 409 && code === "version_conflict") {
        setPending(null);
        setError(COPY.errorConflict);
        router.refresh();
        return;
      }
      if (response.status === 403 || response.status === 401) {
        setError(COPY.errorForbidden);
      } else if (response.status === 409) {
        setError(COPY.errorState);
      } else if (response.status === 404) {
        setError(COPY.errorState);
      } else {
        setError(COPY.errorNetwork);
      }
    } catch {
      setError(COPY.errorNetwork);
    } finally {
      setBusy(false);
    }
  };

  const confirming =
    pending === "release_body"
      ? {
          title: COPY.releaseBodyConfirmTitle,
          description: COPY.releaseBodyConfirmDesc,
        }
      : pending === "reveal_bylines"
        ? {
            title: COPY.revealBylinesConfirmTitle,
            description: COPY.revealBylinesConfirmDesc,
          }
        : null;

  return (
    <div className="mt-2 border-t border-dashed border-[var(--border-hair)] pt-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
          {COPY.sectionLabel}
        </span>
        {canReleaseBody ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setNotice(null);
              setError(null);
              setPending("release_body");
            }}
            className="inline-flex min-h-[44px] min-w-[44px] justify-center cursor-pointer items-center border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] transition-colors duration-[120ms] hover:border-[var(--accent-vermilion)] hover:text-[var(--ink-primary)] disabled:cursor-wait disabled:opacity-60"
          >
            {COPY.releaseBodyAction}
          </button>
        ) : null}
        {canRevealBylines ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setNotice(null);
              setError(null);
              setPending("reveal_bylines");
            }}
            className="inline-flex min-h-[44px] min-w-[44px] justify-center cursor-pointer items-center border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] transition-colors duration-[120ms] hover:border-[var(--accent-vermilion)] hover:text-[var(--ink-primary)] disabled:cursor-wait disabled:opacity-60"
          >
            {COPY.revealBylinesAction}
          </button>
        ) : null}
      </div>

      {confirming ? (
        <div
          role="group"
          aria-label={confirming.title}
          className="mt-2 border border-[var(--border-control)] bg-[var(--bg-whisper)] p-2.5"
        >
          <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
            {confirming.title}
          </p>
          <p className="m-0 mt-1 font-[family-name:var(--font-body-serif)] text-[0.88rem] leading-[1.6] text-[var(--ink-secondary)]">
            {confirming.description}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (pending !== null) void run(pending);
              }}
              className="inline-flex min-h-[44px] min-w-[44px] justify-center cursor-pointer items-center border border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] transition-opacity duration-[120ms] hover:border-[var(--accent-vermilion-ink)] hover:bg-[var(--bg-whisper)] disabled:cursor-wait disabled:opacity-60"
            >
              {busy ? COPY.submitting : COPY.confirmAction}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPending(null)}
              className="inline-flex min-h-[44px] min-w-[44px] justify-center cursor-pointer items-center border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] transition-colors duration-[120ms] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] disabled:cursor-wait disabled:opacity-60"
            >
              {COPY.cancelAction}
            </button>
          </div>
        </div>
      ) : null}

      {notice ? (
        <p
          role="status"
          className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
        >
          {notice}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
