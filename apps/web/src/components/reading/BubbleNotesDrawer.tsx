"use client";

import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  CHAPTER_NOTE_PARAGRAPH_INDEX,
  type MarginBubbleViewDto,
  type PublicAuthorLinkDto,
} from "@powlshaw/contracts";
import {
  ArictiaButton,
  DangerConfirmAction,
  EmptyState,
  HairlineInput,
  HairlineSelect,
  HairlineTextarea,
  Icon,
  PaperButton,
  PaperDrawer,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { buildReplyTree, type ReplyTreeNode } from "@/lib/ui/reply-tree";
import type { CapturedSelectionAnchor } from "@/lib/ui/bubble-anchors";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";
import { useRetryCooldown } from "@/lib/ui/use-retry-cooldown";
import { PublicSignature } from "@/components/editorial/PublicSignature";

export interface BubbleNotesDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title?: string;
  readonly chapterNoteLabel?: string;
  /** Route slug passed to `/api/reading/[apiSlug]/bubbles*` (book slug or work slug). */
  readonly apiSlug: string;
  readonly targetType: "book_chapter" | "work" | "work_chapter";
  readonly targetRef: string;
  readonly chapterIndex?: number | undefined;
  readonly bubbles: readonly (MarginBubbleViewDto & { readonly readerKey?: string })[];
  /** Live DOM paragraph index per rebound bubbleRef so drifted bubbles still match their droplet click. */
  readonly reboundParagraphByBubbleRef?: ReadonlyMap<string, number> | undefined;
  readonly coReaderOptions: readonly {
    readonly readerKey?: string;
    readonly displayName: string;
    readonly count: number;
  }[];
  readonly ownAuthors: readonly PublicAuthorLinkDto[];
  /** Explicit default pen name (e.g., the book's enrolled alias, or `null` for account default). */
  readonly defaultAuthorSlug?: string | null;
  readonly canWrite: boolean;
  readonly focusedParagraphIndex: number | null;
  readonly onClearFocusedParagraph: () => void;
  readonly pendingAnchor: CapturedSelectionAnchor | null;
  readonly onClearPendingAnchor: () => void;
  readonly initialComposeMode?: "quote" | "chapter_note";
  readonly onShareBubble?: ((bubble: MarginBubbleViewDto) => void) | undefined;
  readonly onMutated: () => Promise<void>;
}

/**
 * Overlay Co-Reading & Work Margin Bubble Drawer (`07 §3.1, §3.3`, `D75`).
 * - Desktop `>= 640px`: right-side overlay sheet (zero prose squeeze).
 * - Mobile `< 640px`: `68svh` bottom-anchored sheet (`PaperDrawer mobileBottom`).
 * - Pins dedicated 「整章总批 (Chapter Notes)」 slot at top using `CHAPTER_NOTE_PARAGRAPH_INDEX = -1`.
 */
export function BubbleNotesDrawer({
  open,
  onClose,
  title,
  chapterNoteLabel,
  apiSlug,
  targetType,
  targetRef,
  chapterIndex,
  bubbles,
  reboundParagraphByBubbleRef,
  coReaderOptions,
  ownAuthors,
  defaultAuthorSlug,
  canWrite,
  focusedParagraphIndex,
  onClearFocusedParagraph,
  pendingAnchor,
  onClearPendingAnchor,
  initialComposeMode = "quote",
  onShareBubble,
  onMutated,
}: Readonly<BubbleNotesDrawerProps>) {
  const catalog = useSiteCopy();

  const readingCopy = catalog.pages.reading;
  const p5 = useExtraCopy("p5").reading;
  const composerSectionRef = useRef<HTMLElement | null>(null);

  const [scopeFilter, setScopeFilter] = useState<"all" | "mine">("all");
  const [partnerFilter, setPartnerFilter] = useState<string>("");
  const [tabOverride, setTabOverride] = useState<{
    readonly mode: "quote" | "chapter_note";
    readonly anchor: CapturedSelectionAnchor | null;
    readonly initial: "quote" | "chapter_note";
    readonly focused: number | null;
  } | null>(null);
  const [authorSlug, setAuthorSlug] = useState<string>(
    defaultAuthorSlug !== undefined ? (defaultAuthorSlug ?? "") : (ownAuthors[0]?.slug ?? ""),
  );
  const [visibility, setVisibility] = useState<"co_reading_shared" | "private_self">(
    "co_reading_shared",
  );
  const [noteText, setNoteText] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [openReplyRef, setOpenReplyRef] = useState<string | null>(null);
  const [replyTargetByBubble, setReplyTargetByBubble] = useState<
    Record<string, { readonly replyRef: string; readonly displayName: string } | null>
  >({});
  const [busyReactionKey, setBusyReactionKey] = useState<string | null>(null);
  const [busyReplyRef, setBusyReplyRef] = useState<string | null>(null);
  const [busyWithdrawRef, setBusyWithdrawRef] = useState<string | null>(null);
  const quoteTabRef = useRef<HTMLButtonElement | null>(null);
  const chapterTabRef = useRef<HTMLButtonElement | null>(null);
  const [notice, setNotice] = useState<{
    readonly variant: "success" | "error";
    readonly text: string;
  } | null>(null);
  const { cooldownSeconds, startCooldown } = useRetryCooldown();

  const fallbackAuthorSlug =
    defaultAuthorSlug !== undefined ? (defaultAuthorSlug ?? "") : (ownAuthors[0]?.slug ?? "");
  const effectiveAuthorSlug =
    authorSlug === ""
      ? ""
      : ownAuthors.some((a) => a.slug === authorSlug)
        ? authorSlug
        : fallbackAuthorSlug;

  const handleDrawerClose = () => {
    setTabOverride(null);
    onClose();
  };

  // Strict single-mode tab: automatically resets whenever a fresh trigger opens the drawer with
  // a different initialComposeMode, focused paragraph, or newly captured quote anchor.
  const activeTabOverride =
    tabOverride &&
    tabOverride.anchor === pendingAnchor &&
    tabOverride.initial === initialComposeMode &&
    tabOverride.focused === focusedParagraphIndex
      ? tabOverride.mode
      : null;

  const effectiveComposeMode: "quote" | "chapter_note" =
    activeTabOverride ?? (pendingAnchor ? "quote" : initialComposeMode);

  useEffect(() => {
    if (!open || pendingAnchor === null || !canWrite) return;
    const frameId = window.requestAnimationFrame(() => {
      composerSectionRef.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus();
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [open, pendingAnchor, canWrite]);

  const totalChapterNotesCount = useMemo(
    () => bubbles.filter((bubble) => bubble.isChapterNote).length,
    [bubbles],
  );
  const totalQuoteBubblesCount = bubbles.length - totalChapterNotesCount;

  const partners = useMemo(() => {
    // Work pages still supply their existing display-name options.
    const sorted = coReaderOptions
      .map(({ displayName, readerKey }) => ({
        name: displayName,
        key: readerKey ?? displayName,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN") || a.key.localeCompare(b.key));
    let ordinal = 0;
    const options = [];
    for (const [i, { name, key }] of sorted.entries()) {
      ordinal = sorted[i - 1]?.name === name ? ordinal + 1 : 1;
      const duplicate = ordinal > 1 || sorted[i + 1]?.name === name;
      options.push({ key, label: duplicate ? `${name} (${ordinal})` : name });
    }
    return options;
  }, [coReaderOptions]);
  const activePartner =
    partners.length > 1 && partners.some(({ key }) => key === partnerFilter) ? partnerFilter : "";

  const filteredBubbles = useMemo(() => {
    return bubbles.filter((bubble) => {
      if (scopeFilter === "mine" && !bubble.isMine) return false;
      if (activePartner && (bubble.readerKey ?? bubble.displayName) !== activePartner) return false;
      return true;
    });
  }, [bubbles, activePartner, scopeFilter]);

  const chapterNotes = useMemo(
    () => filteredBubbles.filter((bubble) => bubble.isChapterNote),
    [filteredBubbles],
  );

  const quoteBubbles = useMemo(() => {
    const list = filteredBubbles.filter((bubble) => !bubble.isChapterNote);
    if (focusedParagraphIndex === null) return list;
    return list.filter(
      (bubble) =>
        (reboundParagraphByBubbleRef?.get(bubble.bubbleRef) ?? bubble.anchor.paragraphIndex) ===
        focusedParagraphIndex,
    );
  }, [filteredBubbles, focusedParagraphIndex, reboundParagraphByBubbleRef]);

  const handleToggleReaction = async (bubble: MarginBubbleViewDto, kind: "clever" | "agree") => {
    const lockKey = `${bubble.bubbleRef}:${kind}`;
    if (busyReactionKey === lockKey) return;
    setBusyReactionKey(lockKey);
    setNotice(null);
    const active = kind === "clever" ? bubble.reactions.myClever : bubble.reactions.myAgree;
    try {
      const res = await fetch(
        `/api/reading/${encodeURIComponent(apiSlug)}/bubbles/${encodeURIComponent(bubble.bubbleRef)}/reactions`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            kind,
            action: active ? "remove" : "add",
          }),
        },
      );
      if (!res.ok) {
        if (res.status === 429) {
          const errPayload = await res.json().catch(() => null);
          const seconds = parseRetryAfterSeconds(res, errPayload);
          startCooldown(seconds);
          setNotice({ variant: "error", text: formatRetryAfterMessage(seconds) });
        } else {
          setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
        }
        return;
      }
      await onMutated();
    } catch {
      setNotice({ variant: "error", text: catalog.errors.serviceUnavailableDescription });
    } finally {
      setBusyReactionKey(null);
    }
  };

  const handleSubmitReply = async (bubbleRef: string) => {
    const text = (replyDrafts[bubbleRef] ?? "").trim();
    if (!text || busyReplyRef === bubbleRef) return;
    setBusyReplyRef(bubbleRef);
    setNotice(null);
    const replyTarget = replyTargetByBubble[bubbleRef] ?? null;
    try {
      const res = await fetch(
        `/api/reading/${encodeURIComponent(apiSlug)}/bubbles/${encodeURIComponent(bubbleRef)}/replies`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            contentText: text,
            ...(replyTarget ? { parentReplyRef: replyTarget.replyRef } : {}),
          }),
        },
      );
      if (!res.ok) {
        if (res.status === 429) {
          const errPayload = await res.json().catch(() => null);
          const seconds = parseRetryAfterSeconds(res, errPayload);
          startCooldown(seconds);
          setNotice({ variant: "error", text: formatRetryAfterMessage(seconds) });
        } else {
          setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
        }
        return;
      }
      setReplyDrafts((prev) => ({ ...prev, [bubbleRef]: "" }));
      setReplyTargetByBubble((prev) => ({ ...prev, [bubbleRef]: null }));
      setOpenReplyRef(null);
      await onMutated();
    } catch {
      setNotice({ variant: "error", text: catalog.errors.serviceUnavailableDescription });
    } finally {
      setBusyReplyRef(null);
    }
  };

  const handleWithdrawBubble = async (bubbleRef: string) => {
    if (busyWithdrawRef === bubbleRef) return;
    setBusyWithdrawRef(bubbleRef);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/reading/${encodeURIComponent(apiSlug)}/bubbles/${encodeURIComponent(bubbleRef)}`,
        { method: "DELETE" },
      );
      if (!res.ok) {
        if (res.status === 429) {
          const errPayload = await res.json().catch(() => null);
          const seconds = parseRetryAfterSeconds(res, errPayload);
          startCooldown(seconds);
          setNotice({ variant: "error", text: formatRetryAfterMessage(seconds) });
        } else {
          setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
        }
        return;
      }
      await onMutated();
    } catch {
      setNotice({ variant: "error", text: catalog.errors.serviceUnavailableDescription });
    } finally {
      setBusyWithdrawRef(null);
    }
  };

  const handleModeTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    const nextMode: "quote" | "chapter_note" =
      event.key === "Home"
        ? "quote"
        : event.key === "End"
          ? "chapter_note"
          : effectiveComposeMode === "quote"
            ? "chapter_note"
            : "quote";
    switchTab(nextMode);
    (nextMode === "quote" ? quoteTabRef.current : chapterTabRef.current)?.focus();
  };

  const handleCreateBubble = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || cooldownSeconds > 0 || !canWrite) return;
    const isChapterNote = effectiveComposeMode === "chapter_note";
    const trimmedNote = noteText.trim();
    if (isChapterNote && trimmedNote.length === 0) return;
    if (!isChapterNote && !pendingAnchor) return;

    setSubmitting(true);
    setNotice(null);
    try {
      const payload = isChapterNote
        ? {
            targetType,
            targetRef,
            ...(chapterIndex !== undefined ? { chapterIndex } : {}),
            authorSlug: effectiveAuthorSlug.trim() || null,
            quoteExact: "",
            quotePrefix: "",
            quoteSuffix: "",
            paragraphIndex: CHAPTER_NOTE_PARAGRAPH_INDEX,
            charOffsetStart: 0,
            charOffsetEnd: 0,
            noteText: trimmedNote,
            visibility,
          }
        : {
            targetType,
            targetRef,
            ...(chapterIndex !== undefined ? { chapterIndex } : {}),
            authorSlug: effectiveAuthorSlug.trim() || null,
            quoteExact: pendingAnchor!.quoteExact,
            quotePrefix: pendingAnchor!.quotePrefix,
            quoteSuffix: pendingAnchor!.quoteSuffix,
            paragraphIndex: pendingAnchor!.paragraphIndex,
            charOffsetStart: pendingAnchor!.charOffsetStart,
            charOffsetEnd: pendingAnchor!.charOffsetEnd,
            noteText: trimmedNote,
            visibility,
          };

      const res = await fetch(`/api/reading/${encodeURIComponent(apiSlug)}/bubbles`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        if (res.status === 429) {
          const errPayload = await res.json().catch(() => null);
          const seconds = parseRetryAfterSeconds(res, errPayload);
          startCooldown(seconds ?? 30);
          setNotice({ variant: "error", text: formatRetryAfterMessage(seconds) });
        } else {
          setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
        }
        return;
      }
      setNoteText("");
      if (!isChapterNote) onClearPendingAnchor();
      setNotice({ variant: "success", text: p5.composerSuccessNotice });
      await onMutated();
    } catch {
      setNotice({ variant: "error", text: catalog.errors.serviceUnavailableDescription });
    } finally {
      setSubmitting(false);
    }
  };

  const renderBubbleCard = (bubble: MarginBubbleViewDto) => {
    const cleverBusy = busyReactionKey === `${bubble.bubbleRef}:clever`;
    const agreeBusy = busyReactionKey === `${bubble.bubbleRef}:agree`;

    return (
      <article
        key={bubble.bubbleRef}
        data-bubble-card={bubble.isChapterNote ? "chapter-note" : "quote"}
        className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
          <div className="flex flex-wrap items-center gap-2">
            <PublicSignature
              name={bubble.displayName}
              publicProfile={bubble.publicProfile}
              nameClassName="text-[var(--ink-primary)]"
            />
            {bubble.visibility === "private_self" ? (
              <span
                data-private-lock-badge="true"
                className="inline-flex items-center gap-1 border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 text-[12px] font-medium text-[var(--ink-secondary)]"
              >
                <Icon name="lock" size={12} />
                <span>{p5.privateLockBadge}</span>
              </span>
            ) : null}
          </div>
          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
            {bubble.createdDateLabel}
          </span>
        </div>

        {!bubble.isChapterNote && bubble.anchor.exact ? (
          <blockquote className="m-0 mt-2 border-l-2 border-[var(--accent-vermilion)] pl-2.5 font-[family-name:var(--font-body-serif)] text-[0.88rem] leading-[1.7] text-[var(--ink-secondary)]">
            {bubble.anchor.exact}
          </blockquote>
        ) : null}

        {bubble.noteText ? (
          <p
            className={`m-0 mt-2 font-[family-name:var(--font-marginalia)] text-[0.92rem] leading-[1.72] whitespace-pre-wrap ${
              bubble.isWithdrawnPlaceholder
                ? "text-[var(--ink-muted)]"
                : "text-[var(--ink-primary)]"
            }`}
          >
            {bubble.noteText}
          </p>
        ) : null}

        {!bubble.isWithdrawnPlaceholder ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
            <button
              type="button"
              disabled={cleverBusy}
              aria-pressed={bubble.reactions.myClever}
              title={bubble.reactions.cleverNames.join("、") || undefined}
              onClick={() => void handleToggleReaction(bubble, "clever")}
              className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1 border px-2 max-sm:min-h-[44px] ${
                bubble.reactions.myClever
                  ? "border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)]"
                  : "border-[var(--border-hair)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-control)]"
              }`}
            >
              <span>〔{readingCopy.reactionClever}〕</span>
              {bubble.reactions.cleverCount > 0 ? (
                <span className="font-[family-name:var(--font-en)] tabular-nums">
                  {bubble.reactions.cleverCount}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              disabled={agreeBusy}
              aria-pressed={bubble.reactions.myAgree}
              title={bubble.reactions.agreeNames.join("、") || undefined}
              onClick={() => void handleToggleReaction(bubble, "agree")}
              className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1 border px-2 max-sm:min-h-[44px] ${
                bubble.reactions.myAgree
                  ? "border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)]"
                  : "border-[var(--border-hair)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-control)]"
              }`}
            >
              <span>〔{readingCopy.reactionAgree}〕</span>
              {bubble.reactions.agreeCount > 0 ? (
                <span className="font-[family-name:var(--font-en)] tabular-nums">
                  {bubble.reactions.agreeCount}
                </span>
              ) : null}
            </button>

            {canWrite ? (
              <button
                type="button"
                aria-label={`${catalog.pages.work.replyAction} ${bubble.displayName}`}
                onClick={() => {
                  setReplyTargetByBubble((prev) => ({ ...prev, [bubble.bubbleRef]: null }));
                  setOpenReplyRef((prev) => (prev === bubble.bubbleRef ? null : bubble.bubbleRef));
                }}
                className="inline-flex min-h-[36px] cursor-pointer items-center border-0 bg-transparent px-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline max-sm:min-h-[44px]"
              >
                {catalog.pages.work.replyAction}
              </button>
            ) : null}

            {onShareBubble && !bubble.isChapterNote && bubble.anchor.exact.trim().length > 0 ? (
              <button
                type="button"
                onClick={() => onShareBubble(bubble)}
                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1.5 text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)] hover:underline max-sm:min-h-[44px]"
              >
                <Icon name="image" size={12} />
                <span>{p5.shareCardActionShort}</span>
              </button>
            ) : null}

            {bubble.isMine ? (
              <DangerConfirmAction
                label={p5.withdrawBubbleAction}
                confirmTitle={p5.withdrawBubbleConfirmTitle}
                confirmDescription={p5.withdrawBubbleConfirmDesc}
                onConfirm={() => handleWithdrawBubble(bubble.bubbleRef)}
                className="ml-auto"
              />
            ) : null}
          </div>
        ) : null}

        {/* Multi-level Replies */}
        {bubble.replies.length > 0
          ? (() => {
              const replyForest = buildReplyTree(
                bubble.replies,
                (reply) => reply.replyRef,
                (reply) => reply.parentReplyRef ?? null,
              );
              const renderBubbleReplies = (
                nodes: readonly ReplyTreeNode<MarginBubbleViewDto["replies"][number]>[],
                depth: number,
              ) => {
                if (nodes.length === 0) return null;
                const listClass =
                  depth === 0
                    ? "m-0 mt-3 list-none space-y-2 border-t border-[var(--border-hair)] pt-2.5 pl-2.5"
                    : depth === 1
                      ? "m-0 mt-2 ml-2 list-none space-y-2 border-l border-[var(--border-hair)] pl-2.5"
                      : "m-0 mt-2 ml-0 list-none space-y-2 pl-0";
                return (
                  <ul role="list" className={listClass}>
                    {nodes.map(({ item: reply, children }) => (
                      <li
                        key={reply.replyRef}
                        className={
                          depth === 0
                            ? "border-l border-[var(--border-hair)] pl-2.5 text-[0.86rem]"
                            : "text-[0.86rem]"
                        }
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                          <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                            <PublicSignature
                              name={reply.displayName}
                              publicProfile={reply.publicProfile}
                              nameClassName="text-[var(--ink-primary)]"
                            />
                            {reply.replyToDisplayName ? (
                              <span className="text-[12px] text-[var(--ink-muted)]">
                                <span aria-hidden="true">↩ </span>
                                {formatSiteCopy(p5.replyToTemplate, {
                                  name: reply.replyToDisplayName,
                                })}
                              </span>
                            ) : null}
                          </div>
                          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                            {reply.createdDateLabel}
                          </span>
                        </div>
                        <p className="m-0 mt-1 font-[family-name:var(--font-body-serif)] leading-[1.65] text-[var(--ink-secondary)]">
                          {reply.contentText}
                        </p>
                        {canWrite && !bubble.isWithdrawnPlaceholder ? (
                          <div className="mt-1 flex items-center">
                            <button
                              type="button"
                              aria-label={`${catalog.pages.work.replyAction} ${reply.displayName}`}
                              onClick={() => {
                                setReplyTargetByBubble((prev) => ({
                                  ...prev,
                                  [bubble.bubbleRef]: {
                                    replyRef: reply.replyRef,
                                    displayName: reply.displayName,
                                  },
                                }));
                                setOpenReplyRef(bubble.bubbleRef);
                              }}
                              className="inline-flex min-h-[32px] cursor-pointer items-center border-0 bg-transparent px-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                            >
                              {catalog.pages.work.replyAction}
                            </button>
                          </div>
                        ) : null}
                        {renderBubbleReplies(children, depth + 1)}
                      </li>
                    ))}
                  </ul>
                );
              };
              return renderBubbleReplies(replyForest, 0);
            })()
          : null}

        {openReplyRef === bubble.bubbleRef && canWrite && !bubble.isWithdrawnPlaceholder
          ? (() => {
              const activeTarget = replyTargetByBubble[bubble.bubbleRef] ?? null;
              return (
                <form
                  className="mt-3 flex flex-col gap-2 border-t border-[var(--border-hair)] pt-2.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSubmitReply(bubble.bubbleRef);
                  }}
                >
                  {activeTarget ? (
                    <div className="flex items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      <span>
                        {formatSiteCopy(p5.replyToTemplate, { name: activeTarget.displayName })}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setReplyTargetByBubble((prev) => ({ ...prev, [bubble.bubbleRef]: null }))
                        }
                        className="inline-flex min-h-[28px] cursor-pointer items-center border-0 bg-transparent px-1 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                      >
                        {p5.replyCancelAction}
                      </button>
                    </div>
                  ) : null}
                  <div className="flex items-start gap-2">
                    <HairlineInput
                      required
                      maxLength={1000}
                      containerClassName="min-w-0 flex-1 [&>label]:sr-only"
                      className="max-sm:text-[16px]"
                      label={
                        activeTarget
                          ? formatSiteCopy(p5.replyToTemplate, { name: activeTarget.displayName })
                          : p5.replyPlaceholder
                      }
                      placeholder={p5.replyPlaceholder}
                      value={replyDrafts[bubble.bubbleRef] ?? ""}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({ ...prev, [bubble.bubbleRef]: e.target.value }))
                      }
                    />
                    <PaperButton
                      variant="secondary"
                      disabled={busyReplyRef === bubble.bubbleRef}
                      type="submit"
                    >
                      {p5.replySubmitAction}
                    </PaperButton>
                  </div>
                </form>
              );
            })()
          : null}
      </article>
    );
  };

  const chapterNotesTitle = chapterNoteLabel ?? readingCopy.chapterNotesHeading;
  const switchTab = (mode: "quote" | "chapter_note") => {
    setTabOverride({
      mode,
      anchor: pendingAnchor,
      initial: initialComposeMode,
      focused: focusedParagraphIndex,
    });
  };

  return (
    <PaperDrawer
      open={open}
      onClose={handleDrawerClose}
      title={title ?? p5.notesDrawerHeading}
      mobileBottom={true}
      widthClass="sm:w-[clamp(300px,44dvw,360px)] lg:w-[360px] xl:w-[384px]"
      bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div className="flex h-full min-h-0 flex-col">
        <div className="shrink-0 space-y-2.5 pb-2.5">
          {notice ? <StatusNotice variant={notice.variant}>{notice.text}</StatusNotice> : null}

          {/* Single-Mode Hairline Underline Switch (`划线批注` | `整章批注` — never stacked simultaneously) */}
          <div
            role="tablist"
            aria-label={title ?? p5.notesDrawerHeading}
            className="flex items-center gap-5 border-b border-[var(--border-hair)] font-[family-name:var(--font-ui)] text-[12.5px] font-medium"
          >
            <button
              ref={quoteTabRef}
              type="button"
              role="tab"
              id="ps-notes-tab-quote"
              tabIndex={effectiveComposeMode === "quote" ? 0 : -1}
              aria-selected={effectiveComposeMode === "quote"}
              aria-controls="ps-notes-panel-quote"
              onClick={() => switchTab("quote")}
              onKeyDown={handleModeTabKeyDown}
              className={`relative -mb-px inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 border-0 border-b-2 bg-transparent px-0.5 transition-colors duration-[140ms] max-sm:min-h-[44px] ${
                effectiveComposeMode === "quote"
                  ? "border-[var(--accent-vermilion)] text-[var(--accent-vermilion-ink)]"
                  : "border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <span>{p5.quoteDrawerTabLabel}</span>
              <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                ({totalQuoteBubblesCount})
              </span>
            </button>

            <button
              ref={chapterTabRef}
              type="button"
              role="tab"
              id="ps-notes-tab-chapter"
              tabIndex={effectiveComposeMode === "chapter_note" ? 0 : -1}
              aria-selected={effectiveComposeMode === "chapter_note"}
              aria-controls="ps-notes-panel-chapter"
              onClick={() => switchTab("chapter_note")}
              onKeyDown={handleModeTabKeyDown}
              className={`relative -mb-px inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 border-0 border-b-2 bg-transparent px-0.5 transition-colors duration-[140ms] max-sm:min-h-[44px] ${
                effectiveComposeMode === "chapter_note"
                  ? "border-[var(--accent-vermilion)] text-[var(--accent-vermilion-ink)]"
                  : "border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <span>{chapterNotesTitle}</span>
              <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                ({totalChapterNotesCount})
              </span>
            </button>
          </div>

          {/* Partner / Mine Filter Strip (hidden when zero bubbles) */}
          {bubbles.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { key: "all", label: readingCopy.filterAllPartners },
                    { key: "mine", label: readingCopy.filterMineOnly },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    aria-pressed={scopeFilter === tab.key}
                    onClick={() => setScopeFilter(tab.key)}
                    className={`inline-flex min-h-[34px] cursor-pointer items-center border px-2.5 max-sm:min-h-[44px] ${
                      scopeFilter === tab.key
                        ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                        : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {partners.length > 1 ? (
                <select
                  aria-label={p5.notesFilterPartnerLabel}
                  value={activePartner}
                  onChange={(e) => setPartnerFilter(e.target.value)}
                  className="min-h-[34px] border-0 border-b border-[var(--border-control)] bg-[var(--bg-sheet)] px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] max-sm:min-h-[44px] max-sm:text-[16px]"
                >
                  <option value="">{p5.notesFilterAllPartners}</option>
                  {partners.map(({ key, label }) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Dedicated Scrollable Bubble List Region */}
        <div className="ps-thin-scroll min-h-0 flex-1 overflow-y-auto py-2 pr-0.5">
          {effectiveComposeMode === "chapter_note" ? (
            <section
              id="ps-notes-panel-chapter"
              role="tabpanel"
              aria-labelledby="ps-notes-tab-chapter"
              data-chapter-notes-slot="true"
              className="flex flex-col gap-2.5"
            >
              {chapterNotes.length === 0 ? (
                <EmptyState message={p5.chapterNotesEmpty} showWatermark={false} className="py-7" />
              ) : (
                <div className="flex flex-col gap-2.5">{chapterNotes.map(renderBubbleCard)}</div>
              )}
            </section>
          ) : (
            <section
              id="ps-notes-panel-quote"
              role="tabpanel"
              aria-labelledby="ps-notes-tab-quote"
              className="flex flex-col gap-2.5"
            >
              {focusedParagraphIndex !== null ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-[var(--border-hair)] pb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                  <span className="text-[var(--ink-muted)]">
                    {formatSiteCopy(p5.quoteParagraphLabelTemplate, {
                      paragraph: focusedParagraphIndex + 1,
                    })}{" "}
                    · {p5.quoteBubblesHeading} ({quoteBubbles.length})
                  </span>
                  <button
                    type="button"
                    onClick={onClearFocusedParagraph}
                    className="inline-flex min-h-[34px] cursor-pointer items-center border-0 bg-transparent px-1 text-[var(--accent-vermilion-ink)] hover:underline max-sm:min-h-[44px]"
                  >
                    [ {p5.notesShowAllParagraphs} ]
                  </button>
                </div>
              ) : null}

              {quoteBubbles.length === 0 ? (
                <EmptyState
                  message={catalog.empty.readingChapterBubbles}
                  showWatermark={false}
                  className="py-7"
                />
              ) : (
                <div className="flex flex-col gap-2.5">{quoteBubbles.map(renderBubbleCard)}</div>
              )}
            </section>
          )}
        </div>

        {/* Docked Bottom Single-Mode Composer (strictly matches active tab & fits above mobile keyboards) */}
        <section
          ref={composerSectionRef}
          aria-label={
            effectiveComposeMode === "chapter_note" ? chapterNotesTitle : p5.composerHeading
          }
          className="shrink-0 border-t border-[var(--border-hair)] bg-[var(--bg-whisper)] px-3 pt-2.5 pb-2.5 sm:border-t-2 sm:border-t-[var(--ink-primary)] sm:p-3.5"
        >
          {!canWrite ? (
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-muted)]">
              {p5.composerReadonlyBlocked}
            </p>
          ) : effectiveComposeMode === "quote" && !pendingAnchor ? (
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.55] text-[var(--ink-muted)]">
              {p5.composerNoSelectionHint}
            </p>
          ) : (
            <form
              onSubmit={(e) => void handleCreateBubble(e)}
              className="flex flex-col gap-2 sm:gap-2.5"
            >
              {effectiveComposeMode === "quote" && pendingAnchor ? (
                <div className="border-l-2 border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-2.5 py-1.5">
                  <div className="flex items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    <span>{p5.composerSelectedQuoteLabel}</span>
                    <button
                      type="button"
                      onClick={onClearPendingAnchor}
                      aria-label={p5.replyCancelAction}
                      className="inline-flex min-h-[28px] min-w-[28px] cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                    >
                      ×
                    </button>
                  </div>
                  <p className="m-0 mt-0.5 line-clamp-2 font-[family-name:var(--font-body-serif)] text-[0.86rem] leading-[1.55] text-[var(--ink-primary)] sm:line-clamp-3">
                    {pendingAnchor.quoteExact}
                  </p>
                </div>
              ) : null}

              <HairlineTextarea
                key={effectiveComposeMode}
                label={
                  effectiveComposeMode === "chapter_note" ? chapterNotesTitle : p5.composerHeading
                }
                required={effectiveComposeMode === "chapter_note"}
                containerClassName="[&>label]:sr-only"
                className="py-1.5 leading-[1.6] max-sm:text-[16px]"
                rows={2}
                maxLength={1000}
                placeholder={
                  effectiveComposeMode === "chapter_note"
                    ? readingCopy.chapterNotePlaceholder
                    : p5.composerNotePlaceholder
                }
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
              />

              <div className="flex flex-wrap items-end gap-2">
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
                  {ownAuthors.length > 0 ? (
                    <HairlineSelect
                      label={p5.composerAuthorLabel}
                      containerClassName="[&>label]:sr-only"
                      className="min-h-[38px] max-sm:min-h-[44px] max-sm:text-[16px]"
                      value={effectiveAuthorSlug}
                      onChange={(e) => setAuthorSlug(e.target.value)}
                    >
                      {ownAuthors.map((author) => (
                        <option key={author.slug} value={author.slug}>
                          {author.displayName}
                        </option>
                      ))}
                      <option value="">{p5.enrollPenNameDefaultAccount}</option>
                    </HairlineSelect>
                  ) : null}

                  <HairlineSelect
                    label={p5.composerVisibilityLabel}
                    containerClassName={
                      ownAuthors.length > 0 ? "[&>label]:sr-only" : "col-span-2 [&>label]:sr-only"
                    }
                    className="min-h-[38px] max-sm:min-h-[44px] max-sm:text-[16px]"
                    value={visibility}
                    onChange={(e) =>
                      setVisibility(e.target.value as "co_reading_shared" | "private_self")
                    }
                  >
                    <option value="co_reading_shared">{readingCopy.bubbleSharedOption}</option>
                    <option value="private_self">{readingCopy.bubblePrivateOption}</option>
                  </HairlineSelect>
                </div>

                <ArictiaButton
                  type="submit"
                  tone="zone"
                  disabled={
                    submitting ||
                    cooldownSeconds > 0 ||
                    (effectiveComposeMode === "quote" && !pendingAnchor)
                  }
                >
                  {cooldownSeconds > 0
                    ? `${readingCopy.bubbleSubmitAction} (${cooldownSeconds}s)`
                    : readingCopy.bubbleSubmitAction}
                </ArictiaButton>
              </div>
            </form>
          )}
        </section>
      </div>
    </PaperDrawer>
  );
}
