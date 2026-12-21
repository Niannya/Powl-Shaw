"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SalonNotesViewDto, SalonPostListItemDto } from "@powlshaw/contracts";
import type { ViewerAuthorOption } from "@/app/(editorial)/reading/_data";
import {
  createSalonReplyAction,
  deleteSalonPostAction,
  deleteSalonReplyAction,
} from "@/app/(editorial)/salon/actions";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { WorkHoverPreviewScope } from "@/components/editorial/WorkHoverPreview";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import { EmptyState, RouteHeadingFocus, StatusNotice } from "@/components/primitives";
import { mapSalonError, SalonComposer } from "@/components/salon/SalonComposer";
import { SalonHtmlProse } from "@/components/salon/SalonHtmlProse";
import { SalonPinButton } from "@/components/salon/SalonPinButton";
import { formatSiteCopy } from "@/config/site-copy";
import { buildReplyTree, type ReplyTreeNode } from "@/lib/ui/reply-tree";

export interface SalonNotesClientProps {
  readonly view: SalonNotesViewDto;
  readonly isLoggedIn: boolean;
  readonly ownAuthors: readonly ViewerAuthorOption[];
}

function NoteStreamCard({
  item,
  isLoggedIn,
  ownAuthors,
}: Readonly<{
  item: SalonPostListItemDto;
  isLoggedIn: boolean;
  ownAuthors: readonly ViewerAuthorOption[];
}>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const salonCopy = catalog.pages.salon;
  const p6 = useExtraCopy("p6").salon;

  const [editing, setEditing] = useState(false);
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [replyBody, setReplyBody] = useState("");
  const [replyTarget, setReplyTarget] = useState<{
    readonly replyRef: string;
    readonly displayName: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const replyInputRef = useRef<HTMLInputElement | null>(null);
  const replyInputId = useId();

  const handleReply = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || !replyBody.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const normalized = replyBody.trim().replace(/\/heimu\{([^}]+)\}/g, "%%$1%%");
      const res = await createSalonReplyAction({
        postId: item.postRef,
        parentReplyId: replyTarget?.replyRef ?? null,
        channel: "notes",
        contentMarkdown: normalized,
      });
      if (!res.ok) {
        setError(mapSalonError(res.code, res.retryAfterSeconds, p6));
        return;
      }
      setReplyBody("");
      setReplyTarget(null);
      setRepliesOpen(true);
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeletePost = async () => {
    if (!window.confirm(p6.confirmDeletePost)) return;
    const res = await deleteSalonPostAction({ postId: item.postRef, channel: "notes" });
    if (!res.ok) {
      setError(mapSalonError(res.code, res.retryAfterSeconds, p6));
      return;
    }
    router.refresh();
  };

  const handleDeleteReply = async (replyId: string) => {
    if (!window.confirm(p6.confirmDeleteReply)) return;
    const res = await deleteSalonReplyAction({
      postId: item.postRef,
      replyId,
      channel: "notes",
    });
    if (!res.ok) {
      setError(mapSalonError(res.code, res.retryAfterSeconds, p6));
      return;
    }
    router.refresh();
  };

  return (
    <li id={`note-${item.postRef}`} className="scroll-mt-[calc(var(--shell-total-h)+1.5rem)]">
      <article className="py-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            {item.post.isPinned ? (
              <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5 text-[var(--zone-accent-ink)]">
                {salonCopy.pinnedBadge}
              </span>
            ) : null}
            <PublicSignature
              avatarSize={32}
              name={item.post.displayName}
              publicProfile={item.post.publicProfile}
              nameClassName="text-[var(--ink-primary)] font-semibold"
            />
            <span aria-hidden="true">·</span>
            <span className="font-[family-name:var(--font-mono)] tabular-nums">
              {item.post.postedOn}
            </span>
            {item.post.wasEdited ? <span>· {salonCopy.editedSuffix}</span> : null}
            {item.visibility === "members_only" ? (
              <span className="border border-[var(--border-hair)] bg-[var(--surface-salon-cite)] px-1.5 py-0.5 text-[12px] text-[var(--ink-muted)]">
                {p6.membersOnlyBadge}
              </span>
            ) : null}
          </div>

          {item.canPin || item.canEdit || item.canDelete ? (
            <div className="flex items-center gap-3">
              {item.canPin && !item.post.isDeleted ? (
                <SalonPinButton
                  targetType="salon_post"
                  targetId={item.postRef}
                  isPinned={item.post.isPinned}
                />
              ) : null}
              {item.canEdit && !item.post.isDeleted ? (
                <button
                  type="button"
                  onClick={() => setEditing((prev) => !prev)}
                  className="cursor-pointer border-0 bg-transparent p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                >
                  {editing ? p6.cancelAction : p6.editAction}
                </button>
              ) : null}
              {item.canDelete ? (
                <button
                  type="button"
                  onClick={() => void handleDeletePost()}
                  className="cursor-pointer border-0 bg-transparent p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--accent-vermilion-ink)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                >
                  {salonCopy.deletePostDanger}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {editing ? (
          <div className="mt-3">
            <SalonComposer
              channel="notes"
              isLoggedIn={isLoggedIn}
              ownAuthors={ownAuthors}
              editPostId={item.postRef}
              initialVisibility={item.visibility}
              onCancel={() => setEditing(false)}
              onSuccess={() => setEditing(false)}
            />
          </div>
        ) : (
          <>
            {item.post.isCollapsed ? (
              <p className="mt-2.5 mb-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {item.collapsedReason || p6.collapsedNoticeDefault}
              </p>
            ) : null}

            {item.post.quote ? (
              <blockquote className="my-3 border-l-2 border-l-[var(--border-salon-cite)] bg-[var(--surface-salon-reply)] px-3.5 py-2.5 font-[family-name:var(--font-marginalia)] text-[0.9rem] text-[var(--ink-secondary)]">
                <p className="m-0">「{item.post.quote.quoteText}」</p>
                <footer className="mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  <Link
                    href={`/works/${encodeURIComponent(item.post.quote.slug)}`}
                    className="rounded-md text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
                  >
                    《{item.post.quote.title}》
                  </Link>{" "}
                  · {item.post.quote.authorDisplayName}
                </footer>
              </blockquote>
            ) : null}

            {item.post.bodyHtml ? (
              <SalonHtmlProse
                html={item.post.bodyHtml}
                className="ps-prose mt-2.5 font-[family-name:var(--font-marginalia)] text-[0.96rem] leading-[1.86] text-[var(--ink-primary)] [&_p]:my-1.5"
              />
            ) : null}

            {item.post.referencedWorks.length > 0 ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {item.post.referencedWorks.map((work) => (
                  <Link
                    key={work.slug}
                    href={`/works/${encodeURIComponent(work.slug)}`}
                    className="inline-flex w-fit max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-[6px] border border-[var(--border-hair)] border-l-2 border-l-[var(--border-salon-cite)] bg-[var(--surface-salon-cite)] px-2.5 py-1 font-[family-name:var(--font-body-serif)] text-[0.82rem] text-[var(--ink-secondary)] no-underline transition-colors duration-[120ms] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      关联作品
                    </span>
                    <span>《{work.title}》</span>
                    {work.bylineText ? (
                      <span className="font-[family-name:var(--font-marginalia)] font-normal text-[var(--ink-muted)]">
                        {work.bylineText}
                      </span>
                    ) : null}
                  </Link>
                ))}
              </div>
            ) : null}
          </>
        )}

        <div className="mt-3.5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setRepliesOpen((prev) => !prev)}
            aria-expanded={repliesOpen}
            data-tone="salon"
            className="ps-action-btn ps-action-btn--compact"
          >
            {repliesOpen
              ? p6.collapseRepliesLabel
              : item.post.repliesCount > 0
                ? formatSiteCopy(p6.expandRepliesTemplate, { count: item.post.repliesCount })
                : p6.replyButtonLabel}
          </button>
        </div>

        {repliesOpen ? (
          <div className="mt-3 ml-2 space-y-3 border-l border-[var(--border-salon-cite)] pl-3.5 sm:ml-4">
            {item.replies.length > 0
              ? (() => {
                  const forest = buildReplyTree(
                    item.replies,
                    (r) => r.replyRef,
                    (r) => r.parentReplyRef ?? null,
                  );
                  const renderNoteReplies = (
                    nodes: readonly ReplyTreeNode<SalonPostListItemDto["replies"][number]>[],
                    depth: number,
                  ) => {
                    if (nodes.length === 0) return null;
                    const listClass =
                      depth === 0
                        ? "m-0 list-none space-y-3 p-0"
                        : depth === 1
                          ? "m-0 mt-2.5 ml-3 list-none space-y-2.5 border-l border-[var(--border-salon-cite)] pl-3 sm:ml-4"
                          : "m-0 mt-2.5 ml-0 list-none space-y-2.5 border-l-0 pl-0";
                    return (
                      <ol role="list" className={listClass}>
                        {nodes.map(({ item: r, children }) => (
                          <li key={r.replyRef}>
                            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                              <span className="flex flex-wrap items-baseline gap-x-1.5">
                                <PublicSignature
                                  avatarSize={32}
                                  name={r.reply.displayName}
                                  publicProfile={r.reply.publicProfile}
                                  nameClassName="text-[var(--ink-primary)]"
                                />
                                {r.replyToDisplayName ? (
                                  <span className="text-[var(--ink-muted)]">
                                    <span aria-hidden="true">↩ </span>
                                    {formatSiteCopy(p6.replyToNameTemplate, {
                                      name: r.replyToDisplayName,
                                    })}
                                  </span>
                                ) : null}
                                <span aria-hidden="true">·</span>
                                <span className="font-[family-name:var(--font-mono)] tabular-nums">
                                  {r.postedOn}
                                </span>
                              </span>
                              {isLoggedIn ? (
                                <button
                                  type="button"
                                  aria-label={`${p6.replyButtonLabel} ${r.reply.displayName}`}
                                  onClick={() => {
                                    setReplyTarget({
                                      replyRef: r.replyRef,
                                      displayName: r.reply.displayName,
                                    });
                                    replyInputRef.current?.focus();
                                  }}
                                  className="cursor-pointer border-0 bg-transparent p-0 text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                                >
                                  {p6.replyButtonLabel}
                                </button>
                              ) : null}
                              {r.canDelete ? (
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteReply(r.replyRef)}
                                  className="cursor-pointer border-0 bg-transparent p-0 text-[12px] text-[var(--ink-muted)] hover:text-[var(--accent-vermilion-ink)] hover:underline [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                                >
                                  {p6.deleteReplyAction}
                                </button>
                              ) : null}
                            </div>
                            <SalonHtmlProse
                              html={r.reply.contentHtml}
                              className="ps-prose mt-1 inline-block w-fit max-w-[92%] rounded-[16px] rounded-tl-[4px] border border-[var(--border-hair)] bg-[var(--surface-salon-reply)] px-3.5 py-2 font-[family-name:var(--font-body-serif)] text-[0.92rem] leading-[1.78] text-[var(--ink-primary)] [overflow-wrap:anywhere] [&_p]:my-0 [&_p+p]:mt-1"
                            />
                            {renderNoteReplies(children, depth + 1)}
                          </li>
                        ))}
                      </ol>
                    );
                  };
                  return renderNoteReplies(forest, 0);
                })()
              : null}

            {error ? <StatusNotice variant="error">{error}</StatusNotice> : null}

            {isLoggedIn ? (
              <form onSubmit={(e) => void handleReply(e)} className="flex flex-col gap-2">
                {replyTarget ? (
                  <div className="flex items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    <span>
                      {formatSiteCopy(p6.replyToNameTemplate, { name: replyTarget.displayName })}
                    </span>
                    <button
                      type="button"
                      onClick={() => setReplyTarget(null)}
                      className="cursor-pointer border-0 bg-transparent px-1 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                    >
                      {p6.replyCancelAction}
                    </button>
                  </div>
                ) : null}
                <div className="flex gap-2">
                  <label htmlFor={replyInputId} className="sr-only">
                    {replyTarget
                      ? formatSiteCopy(p6.replyToNameTemplate, { name: replyTarget.displayName })
                      : p6.replyPlaceholder}
                  </label>
                  <input
                    id={replyInputId}
                    ref={replyInputRef}
                    type="text"
                    value={replyBody}
                    onChange={(e) => setReplyBody(e.target.value)}
                    maxLength={4000}
                    placeholder={p6.replyPlaceholder}
                    className="min-w-0 flex-1 rounded-full border border-[var(--border-control)] bg-[var(--surface-salon-msg)] px-3.5 py-1.5 font-[family-name:var(--font-body-serif)] text-[0.9rem] text-[var(--ink-primary)] focus-visible:border-[var(--zone-accent)] focus-visible:outline-2 focus-visible:outline-[var(--border-control)] max-sm:text-[16px]"
                  />
                  <button
                    type="submit"
                    disabled={submitting}
                    data-tone="salon"
                    className="ps-btn-editorial-rule min-h-[34px] shrink-0 px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                  >
                    {p6.replySubmitAction}
                  </button>
                </div>
              </form>
            ) : null}
          </div>
        ) : null}
      </article>
    </li>
  );
}

/**
 * `/salon/notes` conversational micro-stream (`08 §3.2`).
 * A tinted reading canvas carries crisp white note cards; replies are recessed
 * conversation bubbles with the same clear author/body hierarchy as the note.
 */
export function SalonNotesClient({
  view,
  isLoggedIn,
  ownAuthors,
}: Readonly<SalonNotesClientProps>) {
  const catalog = useSiteCopy();

  const salonCopy = catalog.pages.salon;
  const emptyCopy = catalog.empty;
  const p6 = useExtraCopy("p6").salon;

  return (
    <WorkHoverPreviewScope>
      <div data-zone="salon" className="flex flex-col gap-6">
        <RouteHeadingFocus targetId="salon-notes-heading" />

        <BreadcrumbBar
          items={[
            { label: "首页", href: "/home" },
            { label: salonCopy.title, href: "/salon" },
            { label: salonCopy.notesHeading },
          ]}
          backHref="/salon"
        />

        <header className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border-hair)] pb-4">
          <div className="min-w-0">
            <h1
              id="salon-notes-heading"
              tabIndex={-1}
              className="m-0 font-[family-name:var(--font-display-serif)] text-[1.15rem] leading-[1.28] font-normal tracking-[0.14em] text-[var(--zone-accent-ink)] outline-none"
            >
              {salonCopy.notesHeading}
            </h1>
            <p className="mt-2 mb-0 ml-4 max-w-[42rem] font-[family-name:var(--font-marginalia)] text-[0.9rem] leading-[1.75] text-[var(--ink-secondary)]">
              {salonCopy.lead}
            </p>
          </div>
          <Link
            href="/salon/threads"
            className="inline-flex min-h-[36px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
          >
            进入 THREADS →
          </Link>
        </header>

        <div className="grid grid-cols-1 items-start gap-7 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-9">
            <div id="salon-note-composer">
              <SalonComposer channel="notes" isLoggedIn={isLoggedIn} ownAuthors={ownAuthors} />
            </div>

            <section
              aria-label={salonCopy.notesHeading}
              className="border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] px-5 py-4 sm:px-7"
            >
              {view.items.length === 0 ? (
                <EmptyState message={emptyCopy.salonNotes} />
              ) : (
                <ol className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
                  {view.items.map((item) => (
                    <NoteStreamCard
                      key={item.postRef}
                      item={item}
                      isLoggedIn={isLoggedIn}
                      ownAuthors={ownAuthors}
                    />
                  ))}
                </ol>
              )}

              {view.nextCursor ? (
                <div className="flex justify-center border-t border-[var(--border-hair)] pt-4">
                  <Link
                    href={`/salon/notes?${new URLSearchParams({
                      ...(view.activeMonth ? { month: view.activeMonth } : {}),
                      cursor: view.nextCursor,
                    }).toString()}`}
                    data-tone="salon"
                    className="ps-btn-editorial-rule inline-flex min-h-[42px] items-center justify-center px-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium no-underline [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    {p6.loadMoreAction}
                  </Link>
                </div>
              ) : null}
            </section>
          </div>

          <aside
            aria-label={p6.monthlyRailHeading}
            className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4 lg:sticky lg:top-[calc(var(--shell-total-h)+2rem)] lg:col-span-3"
          >
            <p className="m-0 mb-3 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
              {p6.monthlyRailHeading}
            </p>
            {view.monthlyCounts.length === 0 ? (
              <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] text-[var(--ink-muted)]">
                {catalog.empty.notesCountEmpty}
              </p>
            ) : (
              <ol className="m-0 list-none space-y-1 border-l border-[var(--border-hair)] pl-3">
                {view.monthlyCounts.map((entry) => {
                  const active = entry.yearMonth === view.activeMonth;
                  return (
                    <li key={entry.yearMonth}>
                      <Link
                        href={`/salon/notes?month=${encodeURIComponent(entry.yearMonth)}`}
                        aria-current={active ? "page" : undefined}
                        className={`inline-flex min-h-[34px] items-center gap-1.5 font-[family-name:var(--font-mono)] text-[12px] no-underline tabular-nums [@media(pointer:coarse)]:min-h-[44px] ${
                          active
                            ? "font-medium text-[var(--zone-accent-ink)]"
                            : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-3 w-0.5 ${active ? "bg-[var(--zone-accent)]" : "bg-transparent"}`}
                        />
                        <span>{entry.yearMonth.replace("-", " · ")}</span>
                        <span>({entry.count})</span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
            )}
          </aside>
        </div>
      </div>
    </WorkHoverPreviewScope>
  );
}
