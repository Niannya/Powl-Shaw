"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
/**
 * Refactoring UI Workflow B Constraint Brief (`06 §3.2`, `03 §3.2`, `D55`, `D74`):
 * - Primary content: Public answered Q&A stationery stream (`问 / 答` separated by dashed hairlines inside `max-w-[560px]` measure).
 * - Secondary content: Member-only compose form (`<= 1000` chars, real-name pen name OR anonymous toggle, optional target work for `event_talk` with `targetAuthorSlug = null`), owner manage-drawer trigger.
 * - Tertiary content: Rate-limit caption, paused-receiving notice, quiet empty state (`refactoring-ui §8.4`).
 * - Tokens: `--bg-sheet`, `--bg-whisper`, `--border-hair`, `--border-control`, `--accent-vermilion-ink`, `--ink-primary/secondary/muted`.
 */

import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import type { PublicAccountBadgeDto } from "@powlshaw/contracts";
import { ASKBOX_MAX_QUESTION_LENGTH, type AskboxItemDto } from "@powlshaw/contracts";
import {
  loadViewerAskboxContextAction,
  submitAskboxQuestionAction,
  type ViewerAskboxContextDto,
} from "@/app/(editorial)/_actions/askbox";
import {
  ArictiaButton,
  EmptyState,
  HairlineSelect,
  HairlineTextarea,
  Icon,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy, P2_UI_COPY, P4_UI_COPY } from "@/config/site-copy";
import { formatRetryAfterMessage } from "@/lib/ui/rate-limit-notice";
import { useRetryCooldown } from "@/lib/ui/use-retry-cooldown";

export interface WashiAskboxWorkOption {
  readonly slug: string;
  readonly title: string;
}

export interface WashiAskboxProps {
  readonly scopeType: "author_room" | "event_talk";
  readonly targetAuthorSlug?: string | null;
  readonly targetAuthorDisplayName?: string | null;
  readonly targetEventSlug?: string | null;
  readonly targetEventTitle?: string | null;
  readonly workOptions?: readonly WashiAskboxWorkOption[];
  readonly askboxEnabled?: boolean;
  readonly askboxAllowAnonymous?: boolean;
  readonly publicItems: readonly (AskboxItemDto & {
    readonly publicProfile?: PublicAccountBadgeDto;
    readonly answeredAt?: string | null;
  })[];
  readonly initialComposeOpen?: boolean;
  /** Optional owner trigger to open the Tier-B Askbox Management Drawer. */
  readonly onOpenManageDrawer?: (() => void) | undefined;
  readonly id?: string;
  readonly className?: string;
}

function subscribeAuthCookie(onChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("focus", onChange);
  window.addEventListener("ps-auth-change", onChange);
  return () => {
    window.removeEventListener("focus", onChange);
    window.removeEventListener("ps-auth-change", onChange);
  };
}

function getLoggedInCookieSnapshot(): boolean {
  if (typeof document === "undefined") return false;
  return /(?:^|;\s*)ps_logged_in=1(?:;|$)/.test(document.cookie);
}

/**
 * Shared Washi Stationery Askbox (`06 §3.2`, `03 §3.2`):
 * - Strictly constrained to `max-w-[560px]` stationery letter measure.
 * - Strictly zero private fetch for anonymous visitors (reads `ps_logged_in=1` cookie via `useSyncExternalStore`).
 * - Enforces `D55` (`event_talk` + `targetWorkSlug` always sends `targetAuthorSlug = null`).
 */
export function WashiAskbox({
  scopeType,
  targetAuthorSlug = null,
  targetAuthorDisplayName = null,
  targetEventSlug = null,
  targetEventTitle = null,
  workOptions = [],
  askboxEnabled = true,
  askboxAllowAnonymous = true,
  publicItems,
  initialComposeOpen = false,
  onOpenManageDrawer,
  id,
  className = "",
}: Readonly<WashiAskboxProps>) {
  const catalog = useSiteCopy();

  const reviewCopy = catalog.pages.reviews;
  const askCopy = P4_UI_COPY.askbox;
  const p2Copy = P2_UI_COPY.authorProfile;

  const isLoggedIn = useSyncExternalStore(
    subscribeAuthCookie,
    getLoggedInCookieSnapshot,
    () => false,
  );

  const [viewerCtx, setViewerCtx] = useState<ViewerAskboxContextDto | null>(null);
  const [composeOpen, setComposeOpen] = useState(initialComposeOpen);
  const [questionText, setQuestionText] = useState("");
  const [isAnonymous, setIsAnonymous] = useState(askboxAllowAnonymous);
  const [senderAuthorSlug, setSenderAuthorSlug] = useState<string>("");
  const [selectedWorkSlug, setSelectedWorkSlug] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ variant: "success" | "error"; text: string } | null>(null);
  const { cooldownSeconds, startCooldown } = useRetryCooldown();

  useEffect(() => {
    if (!isLoggedIn) {
      return;
    }
    let active = true;
    void loadViewerAskboxContextAction().then((res) => {
      if (!active || !res.ok) return;
      setViewerCtx(res.data);
      const firstSlug = res.data.ownAuthors[0]?.slug ?? "";
      setSenderAuthorSlug((prev) => prev || firstSlug);
    });
    return () => {
      active = false;
    };
  }, [isLoggedIn]);

  const effectiveViewerCtx = isLoggedIn ? viewerCtx : null;

  const effectiveAnonymous = askboxAllowAnonymous ? isAnonymous : false;
  const charCount = questionText.length;
  const heading =
    scopeType === "event_talk"
      ? targetEventTitle
        ? `${targetEventTitle} · ${reviewCopy.askboxTitle}`
        : askCopy.eventTalkHeading
      : targetAuthorDisplayName
        ? `${targetAuthorDisplayName} · ${reviewCopy.askboxTitle}`
        : askCopy.authorRoomHeading;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || cooldownSeconds > 0) return;
    const trimmed = questionText.trim();
    if (trimmed.length === 0 || trimmed.length > ASKBOX_MAX_QUESTION_LENGTH) {
      setNotice({ variant: "error", text: catalog.pages.reviews.askboxQuestionPlaceholder });
      return;
    }

    setSubmitting(true);
    setNotice(null);
    try {
      const res = await submitAskboxQuestionAction({
        scopeType,
        targetEventSlug: scopeType === "event_talk" ? targetEventSlug : null,
        // D55: `event_talk` targeting a work strictly sends `targetAuthorSlug = null`
        targetAuthorSlug: scopeType === "author_room" ? targetAuthorSlug : null,
        targetWorkSlug: scopeType === "event_talk" && selectedWorkSlug ? selectedWorkSlug : null,
        senderAuthorSlug:
          !effectiveAnonymous && senderAuthorSlug.length > 0 ? senderAuthorSlug : null,
        isAnonymous: effectiveAnonymous,
        questionText: trimmed,
      });

      if (!res.ok) {
        if (res.error.code === "rate_limited") {
          startCooldown(res.error.retryAfterSeconds ?? 60);
          setNotice({
            variant: "error",
            text: formatRetryAfterMessage(res.error.retryAfterSeconds),
          });
        } else {
          setNotice({ variant: "error", text: res.error.message });
        }
        return;
      }

      setQuestionText("");
      setNotice({ variant: "success", text: askCopy.submitSuccessNotice });
    } catch {
      setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      id={id}
      aria-label={heading}
      data-component="washi-askbox"
      className={`mx-auto w-full max-w-[560px] ${className}`.trim()}
    >
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hair)] pb-3">
        <div className="flex flex-col gap-0.5">
          <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
            {askCopy.sectionEyebrow}
          </span>
          <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.15rem] font-normal text-[var(--ink-primary)]">
            {heading}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenManageDrawer ? (
            <button
              type="button"
              onClick={onOpenManageDrawer}
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)]"
            >
              <Icon name="inbox" size={13} />
              <span>{askCopy.manageDrawerTrigger}</span>
            </button>
          ) : null}

          {askboxEnabled ? (
            <button
              type="button"
              aria-expanded={composeOpen}
              onClick={() => {
                setComposeOpen((prev) => !prev);
                setNotice(null);
              }}
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] underline-offset-[0.2em] hover:underline"
            >
              <Icon name="feather" size={13} />
              <span>
                {composeOpen
                  ? P4_UI_COPY.reviews.composerCloseAction
                  : catalog.pages.authorProfile.askboxComposeLink}
              </span>
            </button>
          ) : (
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {reviewCopy.askboxClosedNotice}
            </span>
          )}
        </div>
      </div>

      {/* Member-Only Stationery Compose Area */}
      {composeOpen && askboxEnabled ? (
        <div className="mb-8 border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-whisper)] p-5">
          {!isLoggedIn ? (
            <div className="flex flex-col gap-3">
              <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.92rem] leading-[1.8] text-[var(--ink-secondary)]">
                {askCopy.loginRequiredHint}
              </p>
              <div className="flex items-center justify-between gap-3">
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {reviewCopy.askboxLimitHint}
                </span>
                <Link
                  href="/login"
                  className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] no-underline hover:underline"
                >
                  {askCopy.loginLinkLabel}
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
              {scopeType === "event_talk" && workOptions.length > 0 ? (
                <HairlineSelect
                  label={askCopy.targetWorkLabel}
                  value={selectedWorkSlug}
                  onChange={(e) => setSelectedWorkSlug(e.target.value)}
                >
                  <option value="">{askCopy.targetEventWholeOption}</option>
                  {workOptions.map((work) => (
                    <option key={work.slug} value={work.slug}>
                      《{work.title}》
                    </option>
                  ))}
                </HairlineSelect>
              ) : null}

              <div className="flex flex-wrap items-center gap-4">
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {askCopy.senderIdentityLabel}
                </span>
                <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                  <input
                    type="radio"
                    name={`askbox-anon-${id ?? scopeType}`}
                    checked={!effectiveAnonymous}
                    onChange={() => setIsAnonymous(false)}
                    className="accent-[var(--accent-vermilion)]"
                  />
                  <span>{reviewCopy.askboxRealNameOption}</span>
                </label>
                {askboxAllowAnonymous ? (
                  <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                    <input
                      type="radio"
                      name={`askbox-anon-${id ?? scopeType}`}
                      checked={effectiveAnonymous}
                      onChange={() => setIsAnonymous(true)}
                      className="accent-[var(--accent-vermilion)]"
                    />
                    <span>{reviewCopy.askboxAnonymousOption}</span>
                  </label>
                ) : null}
              </div>

              {!effectiveAnonymous && (effectiveViewerCtx?.ownAuthors.length ?? 0) > 0 ? (
                <HairlineSelect
                  label={askCopy.senderPenNameLabel}
                  value={senderAuthorSlug}
                  onChange={(e) => setSenderAuthorSlug(e.target.value)}
                >
                  {effectiveViewerCtx?.ownAuthors.map((author) => (
                    <option key={author.slug} value={author.slug}>
                      {author.displayName}
                    </option>
                  ))}
                </HairlineSelect>
              ) : null}

              <HairlineTextarea
                label={reviewCopy.askboxTitle}
                rows={4}
                maxLength={ASKBOX_MAX_QUESTION_LENGTH}
                value={questionText}
                onChange={(e) => setQuestionText(e.target.value)}
                placeholder={reviewCopy.askboxQuestionPlaceholder}
                hint={`${reviewCopy.askboxLimitHint} · ${formatSiteCopy(askCopy.charCountTemplate, { count: charCount })}`}
              />

              {cooldownSeconds > 0 ? (
                <StatusNotice variant="error">
                  {formatRetryAfterMessage(cooldownSeconds)}
                </StatusNotice>
              ) : notice ? (
                <StatusNotice variant={notice.variant}>{notice.text}</StatusNotice>
              ) : null}

              <div className="flex items-center justify-end gap-3">
                <ArictiaButton
                  type="submit"
                  disabled={submitting || cooldownSeconds > 0 || questionText.trim().length === 0}
                  leadingGlyph="✥"
                >
                  {submitting
                    ? catalog.chrome.status.loadingDelayed
                    : cooldownSeconds > 0
                      ? `${reviewCopy.askboxSubmitAction} (${cooldownSeconds}s)`
                      : reviewCopy.askboxSubmitAction}
                </ArictiaButton>
              </div>
            </form>
          )}
        </div>
      ) : null}

      {/* Public Answered Stationery Stream */}
      {publicItems.length === 0 ? (
        <EmptyState
          message={
            scopeType === "event_talk" ? catalog.empty.askboxPublic : catalog.empty.authorAskbox
          }
          showWatermark={false}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {publicItems.map((item, idx) => (
            <article
              key={idx}
              className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 py-5"
            >
              <div className="flex gap-3">
                <span className="mt-1 shrink-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] font-medium text-[var(--accent-vermilion-ink)]">
                  {p2Copy.askboxQuestionLabel}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="m-0 whitespace-pre-wrap font-[family-name:var(--font-body-serif)] text-[0.96rem] leading-[1.85] text-[var(--ink-primary)]">
                    {item.questionText}
                  </p>
                  <p className="m-0 mt-1 flex items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    <span>
                      —{" "}
                      <PublicSignature
                        name={item.senderDisplayName ?? reviewCopy.askboxAnonymousDisplayName}
                        publicProfile={item.publicProfile}
                      />
                    </span>
                    {item.answeredAt ? (
                      <span className="font-[family-name:var(--font-mono)] text-[11px] tabular-nums">
                        {item.answeredAt.slice(0, 10)}
                      </span>
                    ) : null}
                  </p>
                </div>
              </div>

              {item.answerHtml ? (
                <div className="mt-4 flex gap-3 border-t border-dashed border-[var(--border-hair)] pt-4">
                  <span className="mt-1 shrink-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] font-medium text-[var(--ink-secondary)]">
                    {p2Copy.askboxAnswerLabel}
                  </span>
                  <div
                    className="ps-prose min-w-0 flex-1 font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.88] text-[var(--ink-secondary)]"
                    dangerouslySetInnerHTML={{ __html: item.answerHtml }}
                  />
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
