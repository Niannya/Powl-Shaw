"use client";

import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type {
  PrivateWorkViewerStateDto,
  PublicCommentDto,
  WorkCommentReplyDto,
  WorkCommentThreadDto,
} from "@powlshaw/contracts";
import {
  ArictiaButton,
  DangerConfirmAction,
  EmptyState,
  HairlineSelect,
  HairlineTextarea,
  Icon,
  PaperButton,
  SectionRule,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";

export interface WorkCommentsSectionProps {
  workSlug: string;
  initialComments: readonly WorkCommentThreadDto[];
  viewerState: PrivateWorkViewerStateDto | null;
  isLoggedIn: boolean;
}

type LiveCommentEntry = Extract<PublicCommentDto, { readonly kind: "comment" }>;

function formatFloorLabel(floorNumber: number): string {
  return `#${String(floorNumber).padStart(2, "0")}`;
}

function toggleHeimuNode(node: HTMLElement): void {
  const revealed = node.getAttribute("data-revealed") === "true";
  const next = revealed ? "false" : "true";
  node.setAttribute("data-revealed", next);
  node.setAttribute("aria-pressed", next);
}

interface CommentBodyHtmlProps {
  html: string;
}

function CommentBodyHtml({ html }: Readonly<CommentBodyHtmlProps>) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const nodes = container.querySelectorAll<HTMLElement>(".ps-block-heimu");
    for (const node of nodes) {
      if (!node.hasAttribute("tabindex")) {
        node.setAttribute("tabindex", "0");
      }
      if (!node.hasAttribute("role")) {
        node.setAttribute("role", "button");
      }
      if (!node.hasAttribute("aria-pressed")) {
        node.setAttribute("aria-pressed", "false");
      }
    }
  }, [html]);

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const heimu = target?.closest<HTMLElement>(".ps-block-heimu");
    if (heimu) {
      toggleHeimuNode(heimu);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const target = e.target as HTMLElement | null;
    const heimu = target?.closest<HTMLElement>(".ps-block-heimu");
    if (heimu) {
      e.preventDefault();
      toggleHeimuNode(heimu);
    }
  };

  return (
    <div
      ref={containerRef}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className="ps-prose mt-2 font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.8] text-[var(--ink-primary)] [&_blockquote]:my-2 [&_p]:my-1.5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function insertReplyRecursive(
  replies: readonly WorkCommentReplyDto[],
  parentRef: string,
  created: WorkCommentReplyDto,
): { readonly updated: readonly WorkCommentReplyDto[]; readonly inserted: boolean } {
  let inserted = false;
  const updated = replies.map((reply) => {
    if (reply.commentRef === parentRef) {
      inserted = true;
      return {
        ...reply,
        replies: [...(reply.replies ?? []), created],
      };
    }
    if (reply.replies && reply.replies.length > 0) {
      const childRes = insertReplyRecursive(reply.replies, parentRef, created);
      if (childRes.inserted) {
        inserted = true;
        return { ...reply, replies: childRes.updated };
      }
    }
    return reply;
  });
  return { updated, inserted };
}

function removeCommentRecursive(
  replies: readonly WorkCommentReplyDto[],
  targetRef: string,
  mode: "soft" | "hard",
): readonly WorkCommentReplyDto[] {
  const next: WorkCommentReplyDto[] = [];
  for (const reply of replies) {
    if (reply.commentRef === targetRef) {
      if (mode === "soft") {
        next.push({ ...reply, entry: { kind: "removed" } });
      }
      continue;
    }
    if (reply.replies && reply.replies.length > 0) {
      next.push({
        ...reply,
        replies: removeCommentRecursive(reply.replies, targetRef, mode),
      });
    } else {
      next.push(reply);
    }
  }
  return next;
}

function commentIndentClass(depth: number): string {
  if (depth <= 1) {
    return "mt-4 mb-0 ml-4 list-none space-y-4 border-l border-[var(--border-hair)] pl-4 sm:ml-6 sm:pl-5";
  }
  return "mt-3 mb-0 ml-0 list-none space-y-3 border-l-0 pl-0";
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function WorkCommentsSection({
  workSlug,
  initialComments,
  viewerState,
  isLoggedIn,
}: Readonly<WorkCommentsSectionProps>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const formRef = useRef<HTMLFormElement | null>(null);
  const blindCheckboxId = useId();

  const [prevInitialComments, setPrevInitialComments] = useState(initialComments);
  const [comments, setComments] = useState<readonly WorkCommentThreadDto[]>(initialComments);
  if (prevInitialComments !== initialComments) {
    setPrevInitialComments(initialComments);
    setComments(initialComments);
  }

  const [replyTarget, setReplyTarget] = useState<{
    commentRef: string;
    floorNumber: number;
    displayName: string;
  } | null>(null);
  const [selectedAuthorSlug, setSelectedAuthorSlug] = useState("");
  const [asAnonymousWorkAuthor, setAsAnonymousWorkAuthor] = useState(false);
  const [contentMarkdown, setContentMarkdown] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusSuccess, setStatusSuccess] = useState<string | null>(null);

  const workCopy = catalog.pages.work;
  const p2Copy = useExtraCopy("p2");
  const p2WorkCopy = p2Copy.work;
  const canUseBlindAlias = Boolean(viewerState?.isWorkAuthor && viewerState.blindStageAliasCode);
  const ownAuthors = viewerState?.ownAuthors ?? [];

  const handleStartReply = (commentRef: string, floorNumber: number, displayName: string) => {
    setReplyTarget({
      commentRef,
      floorNumber,
      displayName,
    });
    setStatusError(null);
    setStatusSuccess(null);
    formRef.current?.scrollIntoView({
      behavior: prefersReducedMotion() ? "instant" : "smooth",
      block: "nearest",
    });
    const textarea = formRef.current?.querySelector<HTMLTextAreaElement>("textarea");
    textarea?.focus();
  };

  const handleDeleteComment = async (targetCommentRef: string, isTopLevel: boolean) => {
    setStatusError(null);
    setStatusSuccess(null);

    try {
      const response = await fetch(
        `/api/works/${encodeURIComponent(workSlug)}/comments/${encodeURIComponent(targetCommentRef)}`,
        { method: "DELETE" },
      );
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        mode?: "soft" | "hard";
        error?: string;
      } | null;

      if (response.ok && payload?.ok) {
        const mode = payload.mode ?? "hard";
        if (isTopLevel) {
          if (mode === "soft") {
            setComments((prev) =>
              prev.map((thread) =>
                thread.commentRef === targetCommentRef
                  ? { ...thread, entry: { kind: "removed" } }
                  : thread,
              ),
            );
          } else {
            setComments((prev) => prev.filter((thread) => thread.commentRef !== targetCommentRef));
          }
        } else {
          setComments((prev) =>
            prev.map((thread) => ({
              ...thread,
              replies: removeCommentRecursive(thread.replies, targetCommentRef, mode),
            })),
          );
        }
        if (replyTarget?.commentRef === targetCommentRef) {
          setReplyTarget(null);
        }
        setStatusSuccess(p2WorkCopy.commentDeleteSuccess);
        router.refresh();
        return;
      }

      const code = payload?.error;
      if (response.status === 401 || code === "unauthorized") {
        setStatusError(catalog.errors.unauthorized);
      } else if (response.status === 403 || code === "forbidden") {
        setStatusError(catalog.errors.forbiddenDescription);
      } else if (response.status === 404 || code === "comment_not_found") {
        setStatusError(catalog.errors.notFoundTitle);
      } else {
        setStatusError(p2Copy.auth.errorNetwork);
      }
    } catch {
      setStatusError(p2Copy.auth.errorNetwork);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setStatusError(null);
    setStatusSuccess(null);

    const normalizedMarkdown = contentMarkdown.trim().replace(/\/heimu\{([^{}]+)\}/g, "%%$1%%");
    setSubmitting(true);

    const effectiveAsBlindAuthor = canUseBlindAlias && asAnonymousWorkAuthor;
    const effectiveAuthorSlug =
      !effectiveAsBlindAuthor && selectedAuthorSlug.length > 0 ? selectedAuthorSlug : null;
    const parentRef = replyTarget?.commentRef ?? null;

    try {
      const response = await fetch(`/api/works/${encodeURIComponent(workSlug)}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workSlug,
          parentCommentRef: parentRef,
          authorSlug: effectiveAuthorSlug,
          asAnonymousWorkAuthor: effectiveAsBlindAuthor,
          contentMarkdown: normalizedMarkdown,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        commentRef?: string;
        comment?: LiveCommentEntry;
        error?: string;
        retryAfterSeconds?: number;
      } | null;

      if (response.ok && payload?.ok && payload.comment) {
        const createdComment = payload.comment;
        const createdRef = payload.commentRef ?? `pending-${Date.now()}`;
        const todayLabel = new Date().toISOString().slice(0, 10);

        if (parentRef === null) {
          setComments((prev) => [
            ...prev,
            {
              floorNumber: (prev[prev.length - 1]?.floorNumber ?? 0) + 1,
              commentRef: createdRef,
              entry: createdComment,
              dateLabel: todayLabel,
              replies: [],
            },
          ]);
        } else {
          const createdNode: WorkCommentReplyDto = {
            commentRef: createdRef,
            parentCommentRef: parentRef,
            replyToDisplayName: replyTarget?.displayName ?? null,
            entry: createdComment,
            dateLabel: todayLabel,
            replies: [],
          };
          setComments((prev) =>
            prev.map((thread) => {
              if (thread.commentRef === parentRef) {
                return {
                  ...thread,
                  replies: [...thread.replies, createdNode],
                };
              }
              const nested = insertReplyRecursive(thread.replies, parentRef, createdNode);
              return nested.inserted ? { ...thread, replies: nested.updated } : thread;
            }),
          );
        }

        setContentMarkdown("");
        setReplyTarget(null);
        setStatusSuccess(p2WorkCopy.commentSubmitSuccess);
        router.refresh();
        return;
      }

      const code = payload?.error;
      if (response.status === 401 || code === "unauthorized") {
        setStatusError(catalog.errors.unauthorized);
      } else if (response.status === 429 || code === "rate_limited") {
        setStatusError(formatRetryAfterMessage(parseRetryAfterSeconds(response, payload)));
      } else if (code === "author_not_owned") {
        setStatusError(catalog.errors.forbiddenDescription);
      } else if (code === "target_not_found") {
        setStatusError(catalog.errors.notFoundTitle);
      } else if (code === "invalid_input" || code === "invalid_parent" || code === "invalid_json") {
        setStatusError(p2Copy.auth.errorInvalidInput);
      } else {
        setStatusError(p2Copy.auth.errorNetwork);
      }
    } catch {
      setStatusError(p2Copy.auth.errorNetwork);
    } finally {
      setSubmitting(false);
    }
  };

  const renderReplyBranch = (
    replies: readonly WorkCommentReplyDto[],
    floorNumber: number,
    depth: number,
  ) => {
    if (replies.length === 0) return null;
    return (
      <ol role="list" className={commentIndentClass(depth)}>
        {replies.map((reply) => {
          const isPendingReply = reply.commentRef.startsWith("pending-");
          const childReplies = reply.replies ?? [];
          return (
            <li
              key={reply.commentRef}
              id={`comment-${reply.commentRef}`}
              className="scroll-mt-[calc(var(--shell-total-h)+1.5rem)] pt-1"
            >
              {reply.entry.kind === "removed" ? (
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="m-0 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-muted)]">
                    {workCopy.removedCommentPlaceholder}
                  </p>
                  {reply.dateLabel ? (
                    <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {reply.dateLabel}
                    </span>
                  ) : null}
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <PublicSignature
                        name={reply.entry.displayName}
                        publicProfile={reply.entry.publicProfile}
                        nameClassName="font-[family-name:var(--font-ui)] text-[0.86rem] font-medium text-[var(--ink-primary)]"
                      />
                      {reply.entry.isWorkAuthor ? (
                        <span className="inline-flex items-center border border-[var(--border-control)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-none text-[var(--ink-primary)]">
                          {workCopy.authorBadge}
                        </span>
                      ) : null}
                      {depth >= 2 && reply.replyToDisplayName ? (
                        <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          <span aria-hidden="true">↩ </span>
                          {formatSiteCopy(p2WorkCopy.commentReplyToNameTemplate, {
                            name: reply.replyToDisplayName,
                          })}
                        </span>
                      ) : null}
                    </div>
                    {reply.dateLabel ? (
                      <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                        {reply.dateLabel}
                      </span>
                    ) : null}
                  </div>

                  <CommentBodyHtml html={reply.entry.contentHtml} />

                  {isLoggedIn && !isPendingReply ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <PaperButton
                        variant="secondary"
                        aria-label={`${workCopy.replyAction} ${reply.entry.displayName}`}
                        onClick={() => {
                          if (reply.entry.kind === "comment") {
                            handleStartReply(
                              reply.commentRef,
                              floorNumber,
                              reply.entry.displayName,
                            );
                          }
                        }}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Icon name="message-square" size={13} />
                          <span>{workCopy.replyAction}</span>
                        </span>
                      </PaperButton>

                      <DangerConfirmAction
                        label={workCopy.deleteCommentDanger}
                        confirmTitle={p2WorkCopy.commentDeleteConfirmTitle}
                        confirmDescription={p2WorkCopy.commentDeleteConfirmDesc}
                        confirmActionLabel={workCopy.deleteCommentDanger}
                        onConfirm={() => handleDeleteComment(reply.commentRef, false)}
                      />
                    </div>
                  ) : null}
                </>
              )}

              {renderReplyBranch(childReplies, floorNumber, depth + 1)}
            </li>
          );
        })}
      </ol>
    );
  };

  return (
    <section aria-labelledby="work-comments-heading" className="mt-[var(--spacing-2)]">
      <SectionRule
        eyebrow={workCopy.commentsHeading}
        spacingTop="none"
        trailing={
          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
            {comments.length}
          </span>
        }
      />

      <h2 id="work-comments-heading" className="sr-only">
        {workCopy.commentsHeading}
      </h2>

      {statusError ? (
        <StatusNotice variant="error" className="mt-4">
          {statusError}
        </StatusNotice>
      ) : null}
      {statusSuccess ? (
        <StatusNotice variant="success" className="mt-4">
          {statusSuccess}
        </StatusNotice>
      ) : null}

      <div className="mt-[var(--spacing-1)]">
        {comments.length === 0 ? (
          <EmptyState message={catalog.empty.workComments} showWatermark={false} />
        ) : (
          <ol className="m-0 list-none divide-y divide-[var(--border-hair)] border-y border-[var(--border-hair)] p-0">
            {comments.map((thread) => {
              const isPendingFloor = thread.commentRef.startsWith("pending-");
              return (
                <li
                  key={thread.commentRef}
                  id={`comment-${thread.commentRef}`}
                  className="scroll-mt-[calc(var(--shell-total-h)+1.5rem)] py-5"
                >
                  {thread.entry.kind === "removed" ? (
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                        {formatFloorLabel(thread.floorNumber)}
                      </span>
                      {thread.dateLabel ? (
                        <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {thread.dateLabel}
                        </span>
                      ) : null}
                    </div>
                  ) : null}

                  {thread.entry.kind === "removed" ? (
                    <p className="mt-2 mb-0 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-muted)]">
                      {workCopy.removedCommentPlaceholder}
                    </p>
                  ) : (
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                            {formatFloorLabel(thread.floorNumber)}
                          </span>
                          <PublicSignature
                            name={thread.entry.displayName}
                            publicProfile={thread.entry.publicProfile}
                            nameClassName="font-[family-name:var(--font-ui)] text-[0.9rem] font-medium text-[var(--ink-primary)]"
                          />
                          {thread.entry.isWorkAuthor ? (
                            <span className="inline-flex items-center border border-[var(--border-control)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-none text-[var(--ink-primary)]">
                              {workCopy.authorBadge}
                            </span>
                          ) : null}
                        </div>

                        {thread.dateLabel ? (
                          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                            {thread.dateLabel}
                          </span>
                        ) : null}
                      </div>

                      <CommentBodyHtml html={thread.entry.contentHtml} />

                      {isLoggedIn && !isPendingFloor ? (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <PaperButton
                            variant="secondary"
                            aria-label={`${workCopy.replyAction} ${thread.entry.displayName}`}
                            onClick={() => {
                              if (thread.entry.kind === "comment") {
                                handleStartReply(
                                  thread.commentRef,
                                  thread.floorNumber,
                                  thread.entry.displayName,
                                );
                              }
                            }}
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <Icon name="message-square" size={13} />
                              <span>{workCopy.replyAction}</span>
                            </span>
                          </PaperButton>

                          <DangerConfirmAction
                            label={workCopy.deleteCommentDanger}
                            confirmTitle={p2WorkCopy.commentDeleteConfirmTitle}
                            confirmDescription={p2WorkCopy.commentDeleteConfirmDesc}
                            confirmActionLabel={workCopy.deleteCommentDanger}
                            onConfirm={() => handleDeleteComment(thread.commentRef, true)}
                          />
                        </div>
                      ) : null}
                    </div>
                  )}

                  {renderReplyBranch(thread.replies, thread.floorNumber, 1)}
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <div className="mt-[var(--spacing-1)]">
        {!isLoggedIn ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-4 py-3 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]">
            <span>{p2WorkCopy.commentLoginPrompt}</span>
            <Link
              href={`/login?next=${encodeURIComponent(`/works/${workSlug}`)}`}
              data-tone="core"
              className="ps-action-btn min-h-[44px] px-4 no-underline"
            >
              {catalog.chrome.nav.login}
            </Link>
          </div>
        ) : (
          <form
            ref={formRef}
            onSubmit={(e) => void handleSubmit(e)}
            className="flex flex-col gap-4 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-4 sm:p-5"
          >
            {replyTarget ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2.5 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-primary)]">
                <span>
                  {formatSiteCopy(p2WorkCopy.commentReplyToTemplate, {
                    floor: String(replyTarget.floorNumber).padStart(2, "0"),
                    name: replyTarget.displayName,
                  })}
                </span>
                <PaperButton
                  variant="secondary"
                  onClick={() => setReplyTarget(null)}
                  disabled={submitting}
                >
                  {p2WorkCopy.commentCancelReply}
                </PaperButton>
              </div>
            ) : null}

            {ownAuthors.length > 0 ? (
              <HairlineSelect
                label={p2WorkCopy.commentIdentityLabel}
                value={selectedAuthorSlug}
                onChange={(e) => setSelectedAuthorSlug(e.target.value)}
                disabled={submitting || (canUseBlindAlias && asAnonymousWorkAuthor)}
              >
                <option value="">{p2WorkCopy.commentIdentityAccount}</option>
                {ownAuthors.map((author) => (
                  <option key={author.slug} value={author.slug}>
                    {author.displayName}
                  </option>
                ))}
              </HairlineSelect>
            ) : null}

            {canUseBlindAlias && viewerState?.blindStageAliasCode ? (
              <div className="flex flex-col gap-1 border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-3.5 py-2.5">
                <label
                  htmlFor={blindCheckboxId}
                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-2.5 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-primary)]"
                >
                  <input
                    id={blindCheckboxId}
                    type="checkbox"
                    checked={asAnonymousWorkAuthor}
                    onChange={(e) => setAsAnonymousWorkAuthor(e.target.checked)}
                    disabled={submitting}
                    className="h-4 w-4 accent-[var(--ink-primary)]"
                  />
                  <span>
                    {formatSiteCopy(workCopy.blindAuthorOptInTemplate, {
                      code: viewerState.blindStageAliasCode,
                    })}
                  </span>
                </label>
                <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-muted)]">
                  {workCopy.blindAuthorTimingHint}
                </p>
              </div>
            ) : null}

            <HairlineTextarea
              label={workCopy.commentSubmit}
              placeholder={workCopy.commentPlaceholder}
              value={contentMarkdown}
              onChange={(e) => setContentMarkdown(e.target.value)}
              required
              disabled={submitting}
              rows={4}
              maxLength={4000}
            />

            <div className="flex justify-end">
              <ArictiaButton type="submit" disabled={submitting}>
                <span className="inline-flex items-center justify-center gap-1.5 leading-none">
                  <Icon name="send" size={14} />
                  <span className="-mr-[0.16em]">
                    {submitting ? catalog.chrome.status.loadingDelayed : workCopy.commentSubmit}
                  </span>
                </span>
              </ArictiaButton>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
