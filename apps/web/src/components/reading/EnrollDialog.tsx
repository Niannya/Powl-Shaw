"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import {
  ArictiaButton,
  HairlineSelect,
  Icon,
  PaperButton,
  PaperDialog,
  StatusNotice,
} from "@/components/primitives";
import { P5_UI_COPY } from "@/config/site-copy";
import type { ViewerAuthorOption } from "@/app/(editorial)/reading/_data";

export interface EnrollDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly bookSlug: string;
  readonly bookTitle: string;
  readonly bookAuthor: string;
  readonly totalChapters?: number;
  readonly ownAuthors: readonly ViewerAuthorOption[];
  readonly onEnrolled: (result: {
    readonly spoilerLockEnabled: boolean;
    readonly authorSlug: string | null;
  }) => void;
}

/**
 * Native modal `<dialog>` for Co-Reading Enrollment (`07 §3.2`, `modern-web-guidance` `dialog` Rule 1).
 * Allows choosing any owned pen name (including strictly isolated aliases) and defaults spoiler lock ON.
 */
export function EnrollDialog({
  open,
  onClose,
  bookSlug,
  bookTitle,
  bookAuthor,
  totalChapters,
  ownAuthors,
  onEnrolled,
}: Readonly<EnrollDialogProps>) {
  const catalog = useSiteCopy();

  const readingCopy = catalog.pages.reading;
  const p5 = P5_UI_COPY.reading;

  const [selectedAuthorSlug, setSelectedAuthorSlug] = useState<string>(ownAuthors[0]?.slug ?? "");
  const [spoilerLockEnabled, setSpoilerLockEnabled] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [enrolledDone, setEnrolledDone] = useState<boolean>(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    const authorSlug = selectedAuthorSlug.trim().length > 0 ? selectedAuthorSlug.trim() : null;
    try {
      const response = await fetch(`/api/reading/${encodeURIComponent(bookSlug)}/enroll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bookSlug,
          authorSlug,
          spoilerLockEnabled,
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        if (response.status === 401 || payload?.error === "unauthorized") {
          setErrorMessage(catalog.errors.unauthorized);
        } else if (response.status === 404) {
          setErrorMessage(catalog.errors.readingTakenDownTitle);
        } else {
          setErrorMessage(catalog.errors.unexpectedErrorDescription);
        }
        return;
      }
      setEnrolledDone(true);
      onEnrolled({ spoilerLockEnabled, authorSlug });
    } catch {
      setErrorMessage(catalog.errors.serviceUnavailableDescription);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDialogClose = () => {
    setErrorMessage(null);
    setEnrolledDone(false);
    onClose();
  };

  return (
    <PaperDialog
      open={open}
      onClose={handleDialogClose}
      eyebrow={readingCopy.eyebrow}
      title={readingCopy.enrollDialogTitle}
      maxWidthClass="max-w-[32rem]"
    >
      <div className="mb-4 border-b border-[var(--border-hair)] pb-3">
        <p className="m-0 font-[family-name:var(--font-display-serif)] text-[1.08rem] text-[var(--ink-primary)]">
          《{bookTitle}》
        </p>
        <p className="m-0 mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
          {bookAuthor}
        </p>
      </div>

      {enrolledDone ? (
        <div className="flex flex-col gap-4">
          <StatusNotice variant="success">{p5.enrollSuccessNotice}</StatusNotice>
          {totalChapters === 0 ? (
            <StatusNotice variant="info">{p5.bookPendingUploadNotice}</StatusNotice>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
            <PaperButton variant="secondary" onClick={handleDialogClose}>
              {catalog.chrome.nav.mobileDrawerClose}
            </PaperButton>
            {totalChapters === undefined || totalChapters > 0 ? (
              <Link
                href={`/reading/${encodeURIComponent(bookSlug)}/1`}
                onClick={handleDialogClose}
                className="inline-flex min-h-[44px] items-center border border-[var(--accent-vermilion)] px-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] no-underline hover:bg-[var(--halo-accent)]"
              >
                {p5.enrollEnterNowAction}
              </Link>
            ) : null}
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-5">
          <HairlineSelect
            label={p5.enrollPenNameLabel}
            value={selectedAuthorSlug}
            onChange={(e) => setSelectedAuthorSlug(e.target.value)}
          >
            {ownAuthors.map((author) => (
              <option key={author.slug} value={author.slug}>
                {author.linkVisibility === "strictly_isolated"
                  ? `${author.displayName}（${p5.enrollIsolatedBadge}）`
                  : author.displayName}
              </option>
            ))}
            <option value="">{p5.enrollPenNameDefaultAccount}</option>
          </HairlineSelect>

          <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3 font-[family-name:var(--font-ui)] text-[12.5px] font-medium leading-[1.6] text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={spoilerLockEnabled}
              onChange={(e) => setSpoilerLockEnabled(e.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent-vermilion)]"
            />
            <span className="flex items-start gap-1.5">
              <Icon
                name="lock"
                size={13}
                className="mt-1 shrink-0 text-[var(--accent-vermilion-ink)]"
              />
              <span>{readingCopy.enrollSpoilerLockLabel}</span>
            </span>
          </label>

          {errorMessage ? <StatusNotice variant="error">{errorMessage}</StatusNotice> : null}

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-hair)] pt-4">
            <PaperButton variant="secondary" onClick={handleDialogClose}>
              {p5.matrixForwardCancelAction}
            </PaperButton>
            <ArictiaButton type="submit" tone="zone" disabled={submitting}>
              {submitting ? p5.enrollSubmitting : p5.enrollSubmitAction}
            </ArictiaButton>
          </div>
        </form>
      )}
    </PaperDialog>
  );
}
