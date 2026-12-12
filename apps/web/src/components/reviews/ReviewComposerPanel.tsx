"use client";
import { REVIEW_RENEWAL_COPY as renewal } from "@/config/site-copy";

/**
 * Refactoring UI Workflow B Constraint Brief (`06 §3.1`, `D71`, `D72`, `D75`):
 * - Primary content: Wide frameless-edge stationery writing surface (`--bg-sheet`, `2px` vermilion top rule), free temporary alias input (`--border-control`, never `#9E3E37`), Markdown body textarea, `ArictiaButton` `发布评议`.
 * - Secondary content: `[换名]` inspiration cycler, optional `[对照原文]` slide-out preview column, pass-vote 3-state selector (silently hidden on own works), collapsible non-mandatory `评议维度参考`, pending quote citations chips.
 * - Tertiary content: Live net word count (`>= 240` heavy review indicator), local draft status & offline notice.
 */

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import {
  countNetWords,
  LONG_REVIEW_MIN_WORDS,
  REVIEW_DISPLAY_NAME_MAX_LENGTH,
  type ReviewPassVote,
  type SiteCopyCatalog,
} from "@powlshaw/contracts";
import { submitReviewAction } from "@/app/(editorial)/reviews/[eventSlug]/actions";
import {
  ArictiaButton,
  HairlineInput,
  HairlineSelect,
  HairlineTextarea,
  Icon,
  PaperButton,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy, P4_UI_COPY, SITE_COPY } from "@/config/site-copy";
import { formatRetryAfterMessage } from "@/lib/ui/rate-limit-notice";
import { useRetryCooldown } from "@/lib/ui/use-retry-cooldown";
import {
  buildReviewDraftKey,
  clearReviewDraft,
  loadReviewDraft,
  saveReviewDraft,
  type ReviewDraftCitation,
} from "@/lib/ui/review-draft-idb";

export interface ComposerWorkOption {
  readonly slug: string;
  readonly title: string;
  readonly indexLabel: string;
}

export interface ComposerEditingSeed {
  readonly version: number;
  readonly reviewRef: string;
  readonly workSlug: string | null;
  readonly judgeDisplayName: string;
  readonly bodyMarkdown: string;
  readonly passVote: ReviewPassVote | null;
  readonly isBoundJudge: boolean;
  readonly boundAuthorSlug: string | null;
}

export interface ReviewComposerPanelProps {
  readonly eventSlug: string;
  readonly trackSlug: string;
  readonly isTeaRoomTrack: boolean;
  readonly enablePassTicket: boolean;
  readonly workOptions: readonly ComposerWorkOption[];
  readonly initialWorkSlug: string | null;
  readonly mySelfWorkSlugs: readonly string[];
  readonly ownAuthors: readonly { readonly slug: string; readonly displayName: string }[];
  readonly pendingCitations: readonly ReviewDraftCitation[];
  readonly onRemoveCitation: (index: number) => void;
  readonly editingSeed?: ComposerEditingSeed | null;
  readonly onClose: () => void;
  readonly onSubmitted: (workSlug: string | null) => void;
  readonly siteCopy?: SiteCopyCatalog;
}

interface OriginalPreviewState {
  readonly slug: string;
  readonly title: string;
  readonly excerpt: string;
  readonly wordCount: number;
  readonly failed: boolean;
}

function subscribeOnlineState(onChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

function getOfflineSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  return !window.navigator.onLine;
}

export function ReviewComposerPanel({
  eventSlug,
  trackSlug,
  isTeaRoomTrack,
  enablePassTicket,
  workOptions,
  initialWorkSlug,
  mySelfWorkSlugs,
  pendingCitations,
  onRemoveCitation,
  editingSeed = null,
  onClose,
  onSubmitted,
  siteCopy = SITE_COPY,
}: Readonly<ReviewComposerPanelProps>) {
  const revCopy = siteCopy.pages.reviews;
  const p4 = P4_UI_COPY.reviews;
  const aliasPool = p4.freeAliasInspirationPool;

  const defaultWorkSlug = isTeaRoomTrack
    ? null
    : (editingSeed?.workSlug ?? initialWorkSlug ?? workOptions[0]?.slug ?? null);

  const [selectedWorkSlug, setSelectedWorkSlug] = useState<string | null>(defaultWorkSlug);
  const [aliasIndex, setAliasIndex] = useState(0);
  const [judgeDisplayName, setJudgeDisplayName] = useState(editingSeed?.judgeDisplayName ?? "");
  const [bodyMarkdown, setBodyMarkdown] = useState(editingSeed?.bodyMarkdown ?? "");
  const [passVote, setPassVote] = useState<ReviewPassVote | null>(editingSeed?.passVote ?? null);
  const [asSelf, setAsSelf] = useState(false);
  const [dimensionsOpen, setDimensionsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [originalPreview, setOriginalPreview] = useState<OriginalPreviewState | null>(null);
  const [draftStatus, setDraftStatus] = useState<string | null>(null);
  const isOffline = useSyncExternalStore(subscribeOnlineState, getOfflineSnapshot, () => false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ variant: "success" | "error"; text: string } | null>(null);
  const { cooldownSeconds, startCooldown } = useRetryCooldown();

  const draftKey = buildReviewDraftKey(eventSlug, trackSlug, selectedWorkSlug);
  const hydratedDraftKeyRef = useRef<string | null>(null);

  const activeWork = workOptions.find((w) => w.slug === selectedWorkSlug) ?? null;
  const isSelfWork = selectedWorkSlug !== null && mySelfWorkSlugs.includes(selectedWorkSlug);
  const showPassVoteControls =
    !editingSeed && enablePassTicket && !isTeaRoomTrack && selectedWorkSlug !== null && !isSelfWork;
  const netWords = countNetWords(bodyMarkdown);

  // Load local draft on target switch (skip when editing an existing server review)
  useEffect(() => {
    if (editingSeed) return;
    let active = true;
    hydratedDraftKeyRef.current = null;
    void loadReviewDraft(draftKey).then((saved) => {
      if (!active) return;
      hydratedDraftKeyRef.current = draftKey;
      if (
        saved &&
        (saved.bodyMarkdown.trim().length > 0 || saved.judgeDisplayName.trim().length > 0)
      ) {
        setJudgeDisplayName(saved.judgeDisplayName);
        setBodyMarkdown(saved.bodyMarkdown);
        setPassVote(saved.passVote);
        setAsSelf(saved.asSelf === true);
        setDraftStatus(p4.composerDraftRestored);
      } else {
        setBodyMarkdown("");
        setPassVote(null);
        setDraftStatus(null);
      }
    });
    return () => {
      active = false;
    };
  }, [draftKey, editingSeed, p4.composerDraftRestored]);

  // Debounced local autosave
  useEffect(() => {
    if (editingSeed || hydratedDraftKeyRef.current !== draftKey) return;
    if (bodyMarkdown.trim().length === 0 && judgeDisplayName.trim().length === 0) return;
    const timer = window.setTimeout(() => {
      void saveReviewDraft({
        key: draftKey,
        judgeDisplayName,
        bodyMarkdown,
        passVote,
        bindPublicJudgeProfile: false,
        bindAuthorSlug: null,
        asSelf,
        citations: pendingCitations,
        updatedAt: new Date().toISOString(),
      }).then((ok) => {
        if (ok) setDraftStatus(p4.composerDraftSaved);
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [
    asSelf,
    bodyMarkdown,
    draftKey,
    editingSeed,
    judgeDisplayName,
    p4.composerDraftSaved,
    passVote,
    pendingCitations,
  ]);

  const compareLoading =
    compareOpen && Boolean(selectedWorkSlug) && originalPreview?.slug !== selectedWorkSlug;
  const currentOriginalPreview =
    originalPreview?.slug === selectedWorkSlug ? originalPreview : null;

  // Fetch original work excerpt when `[对照原文]` slide-out pane opens
  useEffect(() => {
    if (!compareOpen || !selectedWorkSlug) return;
    const controller = new AbortController();
    void fetch(`/api/works/${encodeURIComponent(selectedWorkSlug)}/preview`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return null;
        const json = (await res.json()) as {
          preview?: { title?: string; excerpt?: string; wordCount?: number };
        };
        return json.preview ?? null;
      })
      .then((preview) => {
        if (controller.signal.aborted) return;
        if (!preview) {
          setOriginalPreview({
            slug: selectedWorkSlug,
            title: activeWork?.title ?? "",
            excerpt: "",
            wordCount: 0,
            failed: true,
          });
          return;
        }
        setOriginalPreview({
          slug: selectedWorkSlug,
          title: preview.title ?? activeWork?.title ?? "",
          excerpt: preview.excerpt ?? "",
          wordCount: preview.wordCount ?? 0,
          failed: false,
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setOriginalPreview({
          slug: selectedWorkSlug,
          title: activeWork?.title ?? "",
          excerpt: "",
          wordCount: 0,
          failed: true,
        });
      });
    return () => controller.abort();
  }, [activeWork?.title, compareOpen, selectedWorkSlug]);

  const handleSwapAlias = () => {
    const nextIdx = (aliasIndex + 1) % aliasPool.length;
    setAliasIndex(nextIdx);
    const chosen = aliasPool[nextIdx];
    if (chosen) setJudgeDisplayName(chosen);
  };

  const applyMarkdown = (prefix: string, suffix: string, placeholder: string) => {
    const el = document.getElementById("review-body-textarea") as HTMLTextAreaElement | null;
    if (!el) return;
    const start = el.selectionStart ?? bodyMarkdown.length;
    const end = el.selectionEnd ?? start;
    const selected = bodyMarkdown.slice(start, end) || placeholder;
    const next = `${bodyMarkdown.slice(0, start)}${prefix}${selected}${suffix}${bodyMarkdown.slice(end)}`;
    setBodyMarkdown(next);
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + prefix.length + selected.length + suffix.length;
      el.setSelectionRange(caret, caret);
    });
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting || cooldownSeconds > 0) return;
    const trimmedAlias = asSelf ? renewal.asSelf : judgeDisplayName.trim();
    const trimmedBody = bodyMarkdown.trim();
    if (trimmedAlias.length === 0) {
      setNotice({ variant: "error", text: revCopy.freeAliasPlaceholder });
      return;
    }
    if (trimmedBody.length === 0) {
      setNotice({ variant: "error", text: p4.composerBodyPlaceholder });
      return;
    }

    setSubmitting(true);
    setNotice(null);
    try {
      const res = await submitReviewAction({
        eventSlug,
        trackSlug,
        workSlug: isTeaRoomTrack ? null : selectedWorkSlug,
        ...(editingSeed
          ? { reviewRef: editingSeed.reviewRef, expectedVersion: editingSeed.version }
          : {}),
        judgeDisplayName: trimmedAlias,
        bindPublicJudgeProfile: false,
        asSelf,
        bodyMarkdown: trimmedBody,
        passVote: showPassVoteControls ? passVote : null,
        citations: pendingCitations.map((c) => ({
          toReviewRef: c.toReviewRef,
          quotedExcerpt: c.quotedExcerpt,
          quotePrefix: c.quotePrefix,
          quoteSuffix: c.quoteSuffix,
          targetParagraphIndex: c.targetParagraphIndex,
        })),
      });

      if (!res.ok) {
        if (res.error.code === "rate_limited") {
          startCooldown(res.error.retryAfterSeconds ?? 30);
          setNotice({
            variant: "error",
            text: formatRetryAfterMessage(res.error.retryAfterSeconds),
          });
        } else {
          setNotice({ variant: "error", text: res.error.message });
        }
        return;
      }

      if (!editingSeed) {
        await clearReviewDraft(draftKey);
      }
      setBodyMarkdown("");
      setDraftStatus(null);
      setNotice({ variant: "success", text: p4.composerSubmittedNotice });
      onSubmitted(isTeaRoomTrack ? null : selectedWorkSlug);
    } catch {
      setNotice({ variant: "error", text: p4.copyErrorFallback });
    } finally {
      setSubmitting(false);
    }
  };

  const headingTitle = editingSeed
    ? formatSiteCopy(p4.composerEditTitleTemplate, {
        title: activeWork?.title ?? p4.teaRoomHeading,
      })
    : formatSiteCopy(revCopy.writeReviewTitleTemplate, {
        title: activeWork?.title ?? p4.teaRoomHeading,
      });

  return (
    <section
      aria-label={headingTitle}
      data-component="review-composer-panel"
      className="border border-[var(--border-control)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-5 py-6 sm:px-8"
    >
      {/* Top Row: Heading + Free-Alias Zero-Binding Reminder + Close */}
      <div className="mb-5 flex flex-wrap items-baseline justify-between gap-3 border-b border-[var(--border-hair)] pb-3">
        <div>
          <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.2rem] font-normal text-[var(--ink-primary)]">
            {headingTitle}
          </h2>
          <p className="mt-1 mb-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            {revCopy.freeAliasHint}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {selectedWorkSlug ? (
            <button
              type="button"
              aria-pressed={compareOpen}
              onClick={() => setCompareOpen((prev) => !prev)}
              className={`inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[140ms] ${
                compareOpen
                  ? "border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] text-[var(--accent-vermilion-ink)]"
                  : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)]"
              }`}
            >
              <Icon name="columns-2" size={14} />
              <span>
                {compareOpen
                  ? `[ ${p4.composerOriginalToggleOpen} ]`
                  : `[ ${revCopy.compareOriginalAction} ]`}
              </span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={onClose}
            aria-label={p4.composerCloseAction}
            className="inline-flex min-h-[44px] cursor-pointer items-center gap-1 border border-[var(--border-hair)] bg-transparent px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
          >
            <Icon name="x" size={14} />
            <span>{p4.composerCloseAction}</span>
          </button>
        </div>
      </div>

      {isOffline ? (
        <div className="mb-4">
          <StatusNotice variant="info">{siteCopy.chrome.status.offlineBanner}</StatusNotice>
        </div>
      ) : null}

      <div className={compareOpen ? "grid grid-cols-1 gap-6 lg:grid-cols-12" : ""}>
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className={`flex flex-col gap-5 ${compareOpen ? "lg:col-span-7" : ""}`}
        >
          {/* Target Work & Free Alias Row */}
          <div className="grid grid-cols-1 gap-4 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4 sm:grid-cols-2">
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.1em] text-[var(--ink-muted)] sm:col-span-2">
              {p4.composerTargetHeading}
            </p>
            {!isTeaRoomTrack && workOptions.length > 0 ? (
              <HairlineSelect
                label={p4.composerTargetWorkLabel}
                value={selectedWorkSlug ?? ""}
                disabled={Boolean(editingSeed)}
                onChange={(e) => {
                  const nextSlug = e.target.value || null;
                  hydratedDraftKeyRef.current = null;
                  setSelectedWorkSlug(nextSlug);
                  if (!editingSeed) {
                    setBodyMarkdown("");
                    setPassVote(null);
                    setDraftStatus(null);
                  }
                }}
              >
                {workOptions.map((w) => (
                  <option key={w.slug} value={w.slug}>
                    {w.indexLabel}. 《{w.title}》
                  </option>
                ))}
              </HairlineSelect>
            ) : (
              <div className="flex flex-col justify-end pb-2 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]">
                {p4.composerTeaRoomOption}
              </div>
            )}

            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <HairlineInput
                  label={p4.freeAliasBadge}
                  disabled={asSelf || Boolean(editingSeed)}
                  value={asSelf ? renewal.asSelf : judgeDisplayName}
                  maxLength={REVIEW_DISPLAY_NAME_MAX_LENGTH}
                  onChange={(e) => setJudgeDisplayName(e.target.value)}
                  placeholder={revCopy.freeAliasPlaceholder}
                  required
                />
              </div>
              <button
                type="button"
                disabled={asSelf || Boolean(editingSeed)}
                onClick={handleSwapAlias}
                className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1 border border-[var(--border-control)] bg-[var(--bg-whisper)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
              >
                <Icon name="shuffle" size={13} />
                <span>[{p4.composerSwapAliasLabel}]</span>
              </button>
            </div>
          </div>

          {editingSeed ? (
            <p>{renewal.locked}</p>
          ) : (
            <label className="inline-flex min-h-[44px] cursor-pointer flex-wrap items-center gap-3 font-[family-name:var(--font-ui)] text-sm font-medium">
              <input
                type="checkbox"
                checked={asSelf}
                onChange={(e) => setAsSelf(e.target.checked)}
                className="size-4 accent-[var(--ink-primary)]"
              />
              {renewal.asSelf}
              <span className="text-[var(--ink-secondary)]">{renewal.selfHint}</span>
            </label>
          )}
          {/* Optional Pass Vote Row (Silently hidden when `isSelfWork === true`, D09/R1) */}
          {showPassVoteControls ? (
            <div className="flex flex-wrap items-center gap-2 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4">
              <p className="m-0 w-full font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.1em] text-[var(--ink-muted)]">
                {p4.composerPassVoteHeading}
              </p>
              {(
                [
                  { key: "pass", label: revCopy.votePass },
                  { key: "fail", label: revCopy.voteFail },
                  { key: "abstain", label: revCopy.voteAbstain },
                ] as const
              ).map((opt) => {
                const active = passVote === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPassVote(active ? null : opt.key)}
                    className={`inline-flex min-h-[44px] cursor-pointer items-center border px-3.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium transition-colors duration-[140ms] ${
                      active
                        ? "border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] text-[var(--accent-vermilion-ink)]"
                        : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* Pending Text-Selection Citations */}
          {pendingCitations.length > 0 ? (
            <div className="border-l-2 border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] px-4 py-3">
              <p className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {p4.composerCitationsHeading}（{pendingCitations.length}）
              </p>
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {pendingCitations.map((cit, idx) => (
                  <li
                    key={`${cit.toReviewRef}-${idx}`}
                    className="flex items-start justify-between gap-3 text-[0.88rem] text-[var(--ink-secondary)]"
                  >
                    <span className="font-[family-name:var(--font-body-serif)]">
                      「{cit.quotedExcerpt}」— {cit.targetJudgeDisplayName}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveCitation(idx)}
                      className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--accent-vermilion-ink)] lg:min-h-[36px]"
                    >
                      {p4.composerRemoveCitation}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Body Textarea + Collapsible Non-Mandatory Dimension Prompts (`D75`) */}
          <div className="flex flex-col gap-2 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2">
              <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.1em] text-[var(--ink-muted)]">
                {p4.composerBodyShortLabel}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={p4.composerMarkdownBoldLabel}
                  title={p4.composerMarkdownBoldLabel}
                  onClick={() => applyMarkdown("**", "**", p4.composerMarkdownBoldSample)}
                  className="inline-flex min-h-[34px] min-w-[34px] cursor-pointer items-center justify-center border border-transparent bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                >
                  <Icon name="bold" size={14} />
                </button>
                <button
                  type="button"
                  aria-label={p4.composerMarkdownItalicLabel}
                  title={p4.composerMarkdownItalicLabel}
                  onClick={() => applyMarkdown("*", "*", p4.composerMarkdownItalicSample)}
                  className="inline-flex min-h-[34px] min-w-[34px] cursor-pointer items-center justify-center border border-transparent bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                >
                  <Icon name="italic" size={14} />
                </button>
                <button
                  type="button"
                  aria-label={p4.composerMarkdownQuoteLabel}
                  title={p4.composerMarkdownQuoteLabel}
                  onClick={() => applyMarkdown("> ", "", p4.composerMarkdownQuoteSample)}
                  className="inline-flex min-h-[34px] min-w-[34px] cursor-pointer items-center justify-center border border-transparent bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                >
                  <Icon name="quote" size={14} />
                </button>
              </div>
            </div>
            <HairlineTextarea
              id="review-body-textarea"
              label={p4.composerBodyFieldLabel}
              rows={7}
              value={bodyMarkdown}
              onChange={(e) => setBodyMarkdown(e.target.value)}
              placeholder={p4.composerBodyPlaceholder}
              hint={formatSiteCopy(p4.composerWordCountTemplate, { count: netWords })}
              required
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                aria-expanded={dimensionsOpen}
                onClick={() => setDimensionsOpen((prev) => !prev)}
                className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border-0 bg-transparent px-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)]"
              >
                <Icon name={dimensionsOpen ? "chevron-up" : "chevron-down"} size={13} />
                <span>{revCopy.promptDimensionsTrigger}</span>
              </button>

              {draftStatus ? (
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {draftStatus}
                  {netWords >= LONG_REVIEW_MIN_WORDS ? ` · ${p4.readerLongReviewBadge}` : ""}
                </span>
              ) : null}
            </div>

            {dimensionsOpen ? (
              <p className="m-0 border-l-2 border-[var(--border-control)] bg-[var(--bg-whisper)] px-3.5 py-2.5 font-[family-name:var(--font-marginalia)] text-[0.88rem] leading-[1.7] text-[var(--ink-secondary)]">
                {revCopy.promptDimensionsList}
              </p>
            ) : null}
          </div>

          {cooldownSeconds > 0 ? (
            <StatusNotice variant="error">{formatRetryAfterMessage(cooldownSeconds)}</StatusNotice>
          ) : notice ? (
            <StatusNotice variant={notice.variant}>{notice.text}</StatusNotice>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
            <PaperButton variant="secondary" type="button" onClick={onClose}>
              {p4.composerCloseAction}
            </PaperButton>
            <ArictiaButton
              type="submit"
              disabled={submitting || cooldownSeconds > 0}
              leadingGlyph="✥"
            >
              {submitting
                ? siteCopy.chrome.status.loadingDelayed
                : cooldownSeconds > 0
                  ? `${revCopy.submitReviewAction} (${cooldownSeconds}s)`
                  : revCopy.submitReviewAction}
            </ArictiaButton>
          </div>
        </form>

        {/* Optional Side-by-Side Original Work Reference Pane (`[对照原文]`) */}
        {compareOpen && selectedWorkSlug ? (
          <aside
            aria-label={revCopy.compareOriginalAction}
            className="flex flex-col gap-3 border-t border-[var(--border-hair)] pt-4 lg:col-span-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6"
          >
            <div className="flex items-baseline justify-between gap-2 border-b border-[var(--border-hair)] pb-2">
              <h3 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.02rem] font-normal text-[var(--ink-primary)]">
                《{currentOriginalPreview?.title || activeWork?.title}》
              </h3>
              <Link
                href={`/works/${encodeURIComponent(selectedWorkSlug)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] no-underline hover:underline lg:min-h-[36px]"
              >
                {p4.openFullWorkLink}
              </Link>
            </div>

            {compareLoading ? (
              <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {p4.composerReadOriginalLoading}
              </p>
            ) : currentOriginalPreview?.failed || !currentOriginalPreview?.excerpt ? (
              <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {p4.composerReadOriginalEmpty}
              </p>
            ) : (
              <div className="font-[family-name:var(--font-body-serif)] text-[0.92rem] leading-[1.88] text-[var(--ink-secondary)]">
                <p className="m-0 whitespace-pre-wrap">{currentOriginalPreview.excerpt}</p>
                {currentOriginalPreview.wordCount > 0 ? (
                  <p className="mt-3 mb-0 inline-flex items-baseline gap-1 text-[var(--ink-muted)]">
                    <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                      {currentOriginalPreview.wordCount.toLocaleString("en-US")}
                    </span>
                    <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium">
                      {p4.composerWordUnit}
                    </span>
                  </p>
                ) : null}
              </div>
            )}
          </aside>
        ) : null}
      </div>
    </section>
  );
}
