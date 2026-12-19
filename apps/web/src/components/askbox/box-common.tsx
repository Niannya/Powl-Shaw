"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import type { BoxAction, BoxPage, BoxPerson, BoxResult } from "@powlshaw/contracts";
import { ArictiaButton, PaperDialog } from "@/components/primitives";
import { submitAskboxAction } from "@/app/(editorial)/askbox/actions";
import { askboxCopy } from "@/config/askbox-copy";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { boxHref, loginHref, type BoxRoute } from "./box-route";
import styles from "./askbox.module.css";

export type Viewer = NonNullable<BoxPage["viewer"]>;

export function useBoxAction(route: BoxRoute, viewer: Viewer) {
  const copy = useExtraCopy("askbox");
  const [pending, start] = useTransition();
  const [error, setError] = useState<Extract<BoxResult, { ok: false }>["code"]>();
  const router = useRouter();
  const inFlight = useRef(false);

  function run(input: BoxAction, onSuccess: () => void) {
    if (inFlight.current || pending) return;
    inFlight.current = true;
    setError(undefined);
    start(async () => {
      try {
        const result = await submitAskboxAction(input, viewer.person.slug);
        if (result.ok) onSuccess();
        else setError(result.code);
      } catch {
        setError("error");
      } finally {
        inFlight.current = false;
      }
    });
  }

  const feedback = error ? (
    <div role="alert" className={styles.line}>
      <span className="font-[family-name:var(--font-ui)] text-[0.82rem] text-[var(--accent-vermilion-ink)]">
        {copy.errors[error]}
      </span>
      {error === "unauthorized" ? (
        <Link className={styles.action} href={loginHref(route)}>
          {copy.login}
        </Link>
      ) : error !== "invalid" && error !== "error" ? (
        <button
          type="button"
          className={styles.action}
          onClick={() => {
            setError(undefined);
            router.refresh();
          }}
        >
          {copy.reload}
        </button>
      ) : null}
    </div>
  ) : null;

  return { pending, run, feedback };
}

// Keep unsent writing across client navigations only. Never write private letters to disk.
const drafts = new Map<string, unknown>();

export function useLetterDraft<T extends { body: string }>(key: string, initial: T) {
  const [draft, setDraft] = useState<T>(() => (drafts.get(key) as T | undefined) ?? initial);
  const dirty = draft.body !== initial.body;
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function edit(changes: Partial<T>) {
    const updated = { ...draft, ...changes };
    if (updated.body !== initial.body) drafts.set(key, updated);
    else drafts.delete(key);
    setDraft(updated);
  }
  function clear() {
    drafts.delete(key);
    setDraft(initial);
  }
  return { draft, edit, clear, dirty };
}

export function DraftNotice({ clear }: { clear: () => void }) {
  const copy = useExtraCopy("askbox");
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.line}>
      <p className={styles.note}>{copy.draft}</p>
      <button
        className={styles.action}
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {copy.discard}
      </button>
      {open ? (
        <PaperDialog
          open
          onClose={() => setOpen(false)}
          title={copy.discard}
          closedBy="closerequest"
          footer={
            <>
              <button
                className={styles.action}
                type="button"
                data-dialog-autofocus=""
                onClick={() => setOpen(false)}
              >
                {copy.cancel}
              </button>
              <ArictiaButton
                tone="ink"
                onClick={() => {
                  setOpen(false);
                  clear();
                }}
              >
                {copy.discard}
              </ArictiaButton>
            </>
          }
        >
          {copy.discardHint}
        </PaperDialog>
      ) : null}
    </div>
  );
}

export function CopyLink({ href, label }: { href: string; label?: string }) {
  const copy = useExtraCopy("askbox");
  const resolvedLabel = label ?? copy.copy;
  const [feedback, setFeedback] = useState<string>();
  useEffect(() => {
    if (feedback !== copy.copied) return;
    const id = window.setTimeout(() => setFeedback(undefined), 2500);
    return () => window.clearTimeout(id);
  }, [copy.copied, feedback]);
  async function copyLink() {
    const url = new URL(href, window.location.origin).toString();
    try {
      await navigator.clipboard.writeText(url);
      setFeedback(copy.copied);
    } catch {
      setFeedback(url);
    }
  }
  return (
    <>
      <button className={styles.action} type="button" onClick={copyLink} aria-live="polite">
        {feedback === copy.copied ? feedback : resolvedLabel}
      </button>
      {feedback && feedback !== copy.copied ? (
        <input
          className="max-w-full border-b border-[var(--border-control)]"
          type="text"
          readOnly
          aria-label={copy.copyManually}
          value={feedback}
          onFocus={(e) => e.target.select()}
        />
      ) : null}
    </>
  );
}

export function Paging({
  route,
  more,
  search = false,
}: {
  route: BoxRoute;
  more: boolean;
  search?: boolean;
}) {
  const copy = useExtraCopy("askbox");
  const key = search ? "searchPage" : "page";
  const current = route[key] ?? 1;
  if (!more && current === 1) return null;
  const href = (page: number) =>
    boxHref({ ...route, [key]: page }) + (search ? "#box-results" : "#box-letters");
  return (
    <nav
      aria-label={search ? copy.searchPages : copy.pages}
      className="flex items-center justify-center gap-6"
    >
      {current > 1 ? (
        <Link className={styles.action} href={href(current - 1)}>
          {copy.previous}
        </Link>
      ) : null}
      <span
        className="font-[family-name:var(--font-mono)] text-[0.8rem] tabular-nums"
        aria-current="page"
      >
        {current}
      </span>
      {more ? (
        <Link className={styles.action} href={href(current + 1)}>
          {copy.next}
        </Link>
      ) : null}
    </nav>
  );
}

export function WorkTitle({ work }: { work: { slug: string; title: string } }) {
  const copy = useExtraCopy("askbox");
  return (
    <Link
      className="ps-work-row ps-folio-title ps-tap-44 inline-flex max-w-[calc(100%+0.75rem)] items-center"
      href={`/works/${encodeURIComponent(work.slug)}`}
    >
      <span className="ps-work-row-title text-balance">{copy.work(work.title)}</span>
    </Link>
  );
}

export function receiving(person: BoxPerson, copy: typeof askboxCopy = askboxCopy) {
  return !person.enabled
    ? copy.unavailable.disabled
    : !person.allowAnonymous
      ? copy.signedOnly
      : copy.open;
}
