"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SalonPostListItemDto, SalonThreadDetailViewDto } from "@powlshaw/contracts";
import type { ViewerAuthorOption } from "@/app/(editorial)/reading/_data";
import {
  createSalonReplyAction,
  deleteSalonPostAction,
  deleteSalonReplyAction,
} from "@/app/(editorial)/salon/actions";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { WorkHoverPreviewScope } from "@/components/editorial/WorkHoverPreview";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import { Icon, RouteHeadingFocus, StatusNotice } from "@/components/primitives";
import { ExcerptShareDialog, type ExcerptShareSeed } from "@/components/reading/ExcerptShareDialog";
import { PaperSchemePopover } from "@/components/primitives/PaperSchemePopover";
import { mapSalonError, SalonComposer } from "@/components/salon/SalonComposer";
import { SalonHtmlProse } from "@/components/salon/SalonHtmlProse";
import { SalonPinButton } from "@/components/salon/SalonPinButton";
import { SalonThreadBibliography, SalonWorkMicroCard } from "@/components/salon/SalonWorkMicroCard";
import { formatSiteCopy } from "@/config/site-copy";
import { extractProseSelection } from "@/lib/ui/bubble-anchors";
import { buildReplyTree, type ReplyTreeNode } from "@/lib/ui/reply-tree";

export interface SalonThreadDetailClientProps {
  readonly detail: SalonThreadDetailViewDto;
  readonly onlyOp: boolean;
  readonly isLoggedIn: boolean;
  readonly ownAuthors: readonly ViewerAuthorOption[];
}

function padFloor(n: number): string {
  return String(n).padStart(2, "0");
}

type ThreadFloor = SalonPostListItemDto["replies"][number];

function threadBranchListClass(depth: number): string {
  if (depth === 0) return "m-0 flex list-none flex-col gap-5 p-0";
  if (depth === 1) {
    return "m-0 mt-3.5 ml-4 flex list-none flex-col gap-4 border-l border-[var(--border-salon-cite)] pl-3.5 sm:ml-8 sm:pl-4";
  }
  return "m-0 mt-3 ml-0 flex list-none flex-col gap-3 border-l-0 pl-0";
}

function SalonThreadFloorTree({
  nodes,
  depth,
  isLoggedIn,
  isPostDeleted,
  replyFloorTemplate,
  onStartReply,
  onQuoteSelection,
  onDeleteReply,
}: Readonly<{
  nodes: readonly ReplyTreeNode<ThreadFloor>[];
  depth: number;
  isLoggedIn: boolean;
  isPostDeleted: boolean;
  replyFloorTemplate: string;
  onStartReply: (replyRef: string, floorNumber: number, displayName: string) => void;
  onQuoteSelection: (replyRef: string, floorNumber: number, displayName: string) => void;
  onDeleteReply: (replyRef: string) => void;
}>) {
  const p6 = useExtraCopy("p6").salon;
  if (nodes.length === 0) return null;
  return (
    <ol role="list" className={threadBranchListClass(depth)}>
      {nodes.map(({ item: floor, children }) => {
        const floorTag = padFloor(floor.floorNumber);
        const hasStructuralParent =
          Boolean(floor.parentReplyRef) ||
          floor.parentFloorNumber != null ||
          Boolean(floor.replyToDisplayName);
        const isLegacyQuoted =
          depth === 0 && !hasStructuralParent && /<blockquote\b/i.test(floor.reply.contentHtml);
        const isReplyStyle = depth > 0 || hasStructuralParent || isLegacyQuoted;
        const replyBadgeText =
          floor.parentFloorNumber != null && floor.replyToDisplayName
            ? formatSiteCopy(replyFloorTemplate, {
                floor: padFloor(floor.parentFloorNumber),
                name: floor.replyToDisplayName,
              })
            : floor.replyToDisplayName
              ? formatSiteCopy(p6.replyToNameTemplate, {
                  name: floor.replyToDisplayName,
                })
              : null;

        return (
          <li
            key={floor.replyRef}
            id={`floor-${floorTag}`}
            data-salon-quote-source="floor"
            data-reply-ref={floor.replyRef}
            data-floor-number={String(floor.floorNumber)}
            data-floor-name={floor.reply.displayName}
            className="scroll-mt-[calc(var(--shell-total-h)+1.5rem)]"
          >
            <div
              className={
                isLegacyQuoted
                  ? "ml-6 border-l border-[var(--border-salon-cite)] pl-3.5 sm:ml-10"
                  : undefined
              }
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                <div className="flex flex-wrap items-baseline gap-2">
                  <a
                    href={`#floor-${floorTag}`}
                    className="inline-flex items-center justify-center rounded-full bg-[var(--surface-salon-cite)] px-2 py-0.5 font-[family-name:var(--font-mono)] text-[var(--zone-accent-ink)] no-underline tabular-nums hover:underline [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                  >
                    #{floorTag}
                  </a>
                  {replyBadgeText ? (
                    <span className="rounded-full bg-[var(--surface-salon-reply)] px-2 py-0.5 text-[var(--ink-muted)]">
                      <span aria-hidden="true">↩ </span>
                      {replyBadgeText}
                    </span>
                  ) : isLegacyQuoted ? (
                    <span className="rounded-full bg-[var(--surface-salon-reply)] px-2 py-0.5 text-[var(--ink-muted)]">
                      <span aria-hidden="true">↩</span> 回复他人
                    </span>
                  ) : null}
                  <PublicSignature
                    avatarSize={32}
                    name={floor.reply.displayName}
                    publicProfile={floor.reply.publicProfile}
                    nameClassName="text-[var(--ink-primary)] font-medium"
                  />
                  {floor.isOriginalPoster ? (
                    <span className="rounded-full border border-[var(--border-salon-cite)] px-1.5 py-0.5 text-[var(--zone-accent-ink)]">
                      {p6.opBadge}
                    </span>
                  ) : null}
                  <span className="font-[family-name:var(--font-mono)] text-[var(--ink-muted)] tabular-nums">
                    {floor.postedOn}
                  </span>
                </div>

                <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
                  {isLoggedIn && !isPostDeleted ? (
                    <>
                      <button
                        type="button"
                        aria-label={`${p6.replyButtonLabel} #${floorTag} ${floor.reply.displayName}`}
                        onClick={() =>
                          onStartReply(floor.replyRef, floor.floorNumber, floor.reply.displayName)
                        }
                        className="inline-flex cursor-pointer items-center justify-center border-0 bg-transparent px-0 py-0.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                      >
                        {p6.replyButtonLabel}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onQuoteSelection(
                            floor.replyRef,
                            floor.floorNumber,
                            floor.reply.displayName,
                          )
                        }
                        className="inline-flex cursor-pointer items-center justify-center border-0 bg-transparent px-0 py-0.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                      >
                        {formatSiteCopy(p6.quoteFloorTemplate, { floor: floorTag })}
                      </button>
                    </>
                  ) : null}
                  {floor.canDelete ? (
                    <button
                      type="button"
                      onClick={() => onDeleteReply(floor.replyRef)}
                      className="inline-flex cursor-pointer items-center justify-center border-0 bg-transparent px-0 py-0.5 text-[var(--ink-muted)] hover:text-[var(--accent-vermilion-ink)] hover:underline [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                    >
                      {p6.deleteReplyAction}
                    </button>
                  ) : null}
                </div>
              </div>

              <div
                className={
                  isReplyStyle
                    ? "mt-1.5 inline-block w-fit max-w-full rounded-[16px] rounded-tl-[4px] border border-[var(--border-salon-cite)] bg-[var(--surface-salon-reply)] px-3.5 py-2 align-top sm:max-w-[88%]"
                    : "mt-1.5 inline-block w-fit max-w-full rounded-[16px] rounded-tl-[4px] border border-[var(--border-hair)] bg-[var(--bg-page)] px-4 py-2.5 align-top sm:max-w-[92%]"
                }
              >
                <SalonHtmlProse
                  html={floor.reply.contentHtml}
                  className="ps-prose font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.7] wrap-anywhere text-[var(--ink-primary)] [&_blockquote]:mx-0 [&_blockquote]:mt-0 [&_blockquote]:mb-1.5 [&_blockquote]:w-fit [&_blockquote]:max-w-full [&_blockquote]:rounded-[10px] [&_blockquote]:border [&_blockquote]:border-[var(--border-hair)] [&_blockquote]:bg-[var(--bg-sheet)] [&_blockquote]:px-2.5 [&_blockquote]:py-1 [&_blockquote]:text-[0.82rem] [&_blockquote]:text-[var(--ink-muted)] [&_p]:my-0 [&_p+p]:mt-1.5"
                />
              </div>
            </div>
            <SalonThreadFloorTree
              nodes={children}
              depth={depth + 1}
              isLoggedIn={isLoggedIn}
              isPostDeleted={isPostDeleted}
              replyFloorTemplate={replyFloorTemplate}
              onStartReply={onStartReply}
              onQuoteSelection={onQuoteSelection}
              onDeleteReply={onDeleteReply}
            />
          </li>
        );
      })}
    </ol>
  );
}

/**
 * `/salon/threads/[id]` centered reading sheet (`08 §3.3`).
 * The original post sits on a crisp primary sheet; every floor reply is its own
 * framed message card on a subtly tinted conversation canvas.
 */
export function SalonThreadDetailClient({
  detail,
  onlyOp,
  isLoggedIn,
  ownAuthors,
}: Readonly<SalonThreadDetailClientProps>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const salonCopy = catalog.pages.salon;
  const p5Reading = useExtraCopy("p5").reading;
  const p6 = useExtraCopy("p6").salon;
  const c = useExtraCopy("collections");
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const floatBarRef = useRef<HTMLDivElement | null>(null);
  const pointerDownInFloatBarRef = useRef(false);
  const replyTextareaId = useId();
  const threadScopeRef = useRef<HTMLElement | null>(null);

  const { item, singleWorkCard, anthologyWorks } = detail;
  const personal = item.post.prefixTag === "个人合集";
  const isCuratedList =
    item.post.prefixTag === "清单" ||
    item.post.prefixTag === "书单" ||
    item.post.prefixTag === "文章单";
  const curated = personal || isCuratedList;
  const curatedBadge = personal ? c.personalBadge : isCuratedList ? c.listBadge : null;
  const [editing, setEditing] = useState(false);
  const [replyBody, setReplyBody] = useState("");
  const [replyTarget, setReplyTarget] = useState<{
    readonly replyRef: string;
    readonly floorNumber: number;
    readonly displayName: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shareSeed, setShareSeed] = useState<ExcerptShareSeed | null>(null);
  const [floatingQuote, setFloatingQuote] = useState<{
    readonly replyRef: string | null;
    readonly floorNumber: number | null;
    readonly displayName: string;
    readonly quoteText: string;
    readonly previewText: string;
    readonly paragraphCount: number;
    readonly charCount: number;
  } | null>(null);

  // Unified multi-paragraph floating selection bar (`08 §3.3`):
  // - Available to ALL viewers for excerpt card sharing, plus quote-reply when signed in.
  // - Tracks `selectionchange` + `pointerup` / `touchend` / `keyup` so cross-paragraph selections update live.
  useEffect(() => {
    if (item.post.isDeleted || editing || shareSeed !== null) return;
    let timer: number | null = null;
    const readSelectionNow = () => {
      const scope = threadScopeRef.current;
      const sel = window.getSelection();
      if (!scope || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        if (
          !pointerDownInFloatBarRef.current &&
          !window.matchMedia?.("(pointer: coarse)").matches
        ) {
          setFloatingQuote(null);
        }
        return;
      }
      const range = sel.getRangeAt(0);
      const startEl =
        range.startContainer instanceof HTMLElement
          ? range.startContainer
          : (range.startContainer.parentElement ?? null);
      const quoteRegion = startEl?.closest<HTMLElement>("[data-salon-quote-source]") ?? null;
      const container = quoteRegion && scope.contains(quoteRegion) ? quoteRegion : scope;
      const extracted = extractProseSelection(container);
      if (!extracted) {
        if (
          !pointerDownInFloatBarRef.current &&
          !window.matchMedia?.("(pointer: coarse)").matches
        ) {
          setFloatingQuote(null);
        }
        return;
      }
      const rawFloor = quoteRegion?.getAttribute("data-floor-number");
      const floorNumber = rawFloor ? Number.parseInt(rawFloor, 10) : null;
      const replyRef = quoteRegion?.getAttribute("data-reply-ref");
      const displayName = quoteRegion?.getAttribute("data-floor-name") || item.post.displayName;
      setFloatingQuote({
        replyRef: replyRef && replyRef.length > 0 ? replyRef : null,
        floorNumber: floorNumber !== null && Number.isFinite(floorNumber) ? floorNumber : null,
        displayName,
        quoteText: extracted.quoteText,
        previewText: extracted.previewText,
        paragraphCount: extracted.paragraphCount,
        charCount: extracted.charCount,
      });
    };

    const onSelectionChange = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        readSelectionNow();
      }, 90);
    };

    const onGestureEnd = (event: Event) => {
      const target = event.target as Node | null;
      if (target && floatBarRef.current?.contains(target)) {
        pointerDownInFloatBarRef.current = false;
        return;
      }
      pointerDownInFloatBarRef.current = false;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      window.requestAnimationFrame(readSelectionNow);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setFloatingQuote(null);
      }
    };

    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("pointerup", onGestureEnd, true);
    document.addEventListener("touchend", onGestureEnd, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerup", onGestureEnd, true);
      document.removeEventListener("touchend", onGestureEnd, true);
      document.removeEventListener("keydown", onKeyDown);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [editing, item.post.displayName, item.post.isDeleted, shareSeed]);

  useEffect(() => {
    const el = floatBarRef.current;
    if (!el) return;
    const shouldShow = Boolean(floatingQuote) && !editing && shareSeed === null;
    const canPopover = typeof el.showPopover === "function" && typeof el.hidePopover === "function";
    if (!canPopover) {
      el.style.display = shouldShow ? "flex" : "";
      return;
    }
    try {
      const isOpen = el.matches(":popover-open");
      if (shouldShow && !isOpen) {
        el.showPopover();
      } else if (!shouldShow && isOpen) {
        el.hidePopover();
      }
      el.style.display = "";
    } catch {
      el.style.display = shouldShow ? "flex" : "";
    }
  }, [editing, floatingQuote, shareSeed]);

  const focusReplyInput = () => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    replyInputRef.current?.focus();
    replyInputRef.current?.scrollIntoView({
      behavior: reduced ? "instant" : "smooth",
      block: "center",
    });
  };

  const handleStartReplyToFloor = (replyRef: string, floorNumber: number, displayName: string) => {
    setReplyTarget({ replyRef, floorNumber, displayName });
    focusReplyInput();
  };

  const insertQuoteReply = (
    floorNumber: number | null,
    displayName: string,
    selectedExcerpt?: string,
    replyRef?: string,
  ) => {
    const header =
      floorNumber !== null
        ? formatSiteCopy(salonCopy.replyFloorTemplate, {
            floor: padFloor(floorNumber),
            name: displayName,
          })
        : `@${displayName}`;
    const quoteLine = selectedExcerpt?.trim()
      ? `> ${header}：${selectedExcerpt.trim().slice(0, 180)}\n\n`
      : `> ${header}\n\n`;
    if (replyRef && floorNumber !== null) {
      setReplyTarget({ replyRef, floorNumber, displayName });
    }
    setReplyBody((prev) =>
      prev.trim().length > 0 ? `${prev.trimEnd()}\n\n${quoteLine}` : quoteLine,
    );
    setFloatingQuote(null);
    window.getSelection()?.removeAllRanges();
    focusReplyInput();
  };

  const handleQuoteSelection = (replyRef: string, floorNumber: number, displayName: string) => {
    const sel = typeof window !== "undefined" ? (window.getSelection()?.toString() ?? "") : "";
    insertQuoteReply(floorNumber, displayName, sel, replyRef);
  };

  const handleReplySubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || !replyBody.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const normalized = replyBody.trim().replace(/\/heimu\{([^}]+)\}/g, "%%$1%%");
      const res = await createSalonReplyAction({
        postId: item.postRef,
        parentReplyId: replyTarget?.replyRef ?? null,
        channel: item.post.channel,
        contentMarkdown: normalized,
      });
      if (!res.ok) {
        setError(mapSalonError(res.code, res.retryAfterSeconds, p6));
        return;
      }
      setReplyBody("");
      setReplyTarget(null);
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeletePost = async () => {
    if (!window.confirm(p6.confirmDeletePost)) return;
    const res = await deleteSalonPostAction({
      postId: item.postRef,
      channel: item.post.channel,
    });
    if (!res.ok) {
      setError(mapSalonError(res.code, res.retryAfterSeconds, p6));
      return;
    }
    if (res.mode === "hard") {
      router.push("/salon/threads");
    } else {
      router.refresh();
    }
  };

  const handleDeleteReply = async (replyId: string) => {
    if (!window.confirm(p6.confirmDeleteReply)) return;
    const res = await deleteSalonReplyAction({
      postId: item.postRef,
      replyId,
      channel: item.post.channel,
    });
    if (!res.ok) {
      setError(mapSalonError(res.code, res.retryAfterSeconds, p6));
      return;
    }
    router.refresh();
  };

  const threadBaseHref = `/salon/threads/${encodeURIComponent(item.postRef)}`;
  const threadTitle = item.post.isDeleted
    ? salonCopy.deletedPostPlaceholder
    : item.post.title || salonCopy.threadsHeading;

  return (
    <WorkHoverPreviewScope>
      <div data-zone="salon" className="flex w-full flex-col gap-4">
        <RouteHeadingFocus targetId="salon-thread-title" />

        <BreadcrumbBar
          items={[
            { label: "首页", href: "/home" },
            { label: salonCopy.title, href: "/salon" },
            personal
              ? { label: salonCopy.foliosHeading, href: "/salon/folios" }
              : { label: salonCopy.threadsHeading, href: "/salon/threads" },
            { label: threadTitle },
          ]}
          backHref={personal ? "/salon/folios" : "/salon/threads"}
          rightSlot={
            <Link
              href={onlyOp ? threadBaseHref : `${threadBaseHref}?onlyOp=1`}
              aria-pressed={onlyOp}
              className={`inline-flex min-h-[34px] items-center border px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium no-underline transition-colors duration-[140ms] [@media(pointer:coarse)]:min-h-[44px] ${
                onlyOp
                  ? "border-[var(--border-salon-cite)] bg-[var(--surface-salon-cite)] text-[var(--zone-accent-ink)]"
                  : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-secondary)] hover:border-[var(--border-subtle-strong)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {salonCopy.onlyOpToggle}
            </Link>
          }
        />

        {/* Main reading sheet: pure-white card with a restrained celadon top rule */}
        <article
          ref={threadScopeRef}
          data-reading-surface="true"
          className="border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-salon-accent)] bg-[var(--bg-sheet)] px-5 py-7 shadow-[var(--shadow-sheet-subtle)] sm:px-10 sm:py-9"
        >
          <div className="mx-auto max-w-[720px]">
            <header className="border-b border-[var(--border-hair)] pb-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                <div className="flex flex-wrap items-baseline gap-2.5">
                  {item.post.isPinned ? (
                    <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5 text-[var(--zone-accent-ink)]">
                      {salonCopy.pinnedBadge}
                    </span>
                  ) : null}
                  {curatedBadge ? (
                    <span className="border border-[var(--border-salon-cite)] bg-[var(--surface-salon-cite)] px-1.5 py-0.5 text-[var(--zone-accent-ink)]">
                      {curatedBadge}
                    </span>
                  ) : null}
                  <PublicSignature
                    avatarSize={32}
                    name={item.post.displayName}
                    publicProfile={item.post.publicProfile}
                    nameClassName="text-[var(--ink-primary)] font-medium"
                  />
                  <span aria-hidden="true">·</span>
                  <span className="font-[family-name:var(--font-mono)] tabular-nums">
                    {item.post.postedOn}
                  </span>
                  {item.post.wasEdited ? <span>· {salonCopy.editedSuffix}</span> : null}
                  {item.visibility === "members_only" ? (
                    <span className="border border-[var(--border-hair)] bg-[var(--surface-salon-cite)] px-1.5 py-0.5 text-[12px]">
                      {p6.membersOnlyBadge}
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-3">
                  <PaperSchemePopover variant="eyebrow" showReadingPaper />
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
                      onClick={() =>
                        curated
                          ? router.push(
                              (personal ? "/salon/folios/new" : "/salon/threads/new") +
                                "?edit=" +
                                encodeURIComponent(item.postRef),
                            )
                          : setEditing((prev) => !prev)
                      }
                      className="cursor-pointer border-0 bg-transparent p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                    >
                      {editing ? p6.cancelAction : p6.editAction}
                    </button>
                  ) : null}
                  {item.canDelete && !item.post.isDeleted ? (
                    <button
                      type="button"
                      onClick={() => void handleDeletePost()}
                      className="cursor-pointer border-0 bg-transparent p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--accent-vermilion-ink)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                    >
                      {salonCopy.deletePostDanger}
                    </button>
                  ) : null}
                </div>
              </div>

              <h1
                id="salon-thread-title"
                tabIndex={-1}
                className="m-0 mt-3 font-[family-name:var(--font-display-serif)] text-[clamp(1.45rem,2.6vw,1.9rem)] leading-[1.34] font-normal tracking-[0.02em] text-[var(--ink-primary)] outline-none"
              >
                {threadTitle}
              </h1>
            </header>

            {!curated && singleWorkCard && !item.post.isDeleted ? (
              <div className="mt-5">
                <SalonWorkMicroCard card={singleWorkCard} />
              </div>
            ) : null}

            {editing ? (
              <div className="mt-5">
                <SalonComposer
                  channel={item.post.channel}
                  isLoggedIn={isLoggedIn}
                  ownAuthors={ownAuthors}
                  editPostId={item.postRef}
                  initialTitle={item.post.title ?? ""}
                  initialVisibility={item.visibility}
                  onCancel={() => setEditing(false)}
                  onSuccess={() => setEditing(false)}
                />
              </div>
            ) : (
              <div
                className="mt-6"
                data-salon-quote-source="post"
                data-floor-name={item.post.displayName}
              >
                {item.post.isCollapsed ? (
                  <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {item.collapsedReason || p6.collapsedNoticeDefault}
                  </p>
                ) : null}

                {item.post.quote ? (
                  <blockquote className="mb-5 border-l-2 border-l-[var(--border-salon-cite)] bg-[var(--surface-salon-reply)] px-4 py-3 font-[family-name:var(--font-marginalia)] text-[0.94rem] leading-[1.82] text-[var(--ink-secondary)]">
                    <p className="m-0">「{item.post.quote.quoteText}」</p>
                    <footer className="mt-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      <Link
                        href={`/works/${encodeURIComponent(item.post.quote.slug)}`}
                        className="text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
                      >
                        《{item.post.quote.title}》
                      </Link>{" "}
                      · {item.post.quote.authorDisplayName}
                    </footer>
                  </blockquote>
                ) : null}

                {item.post.isDeleted ? (
                  <p className="m-0 font-[family-name:var(--font-marginalia)] text-[0.95rem] text-[var(--ink-muted)]">
                    {salonCopy.deletedPostPlaceholder}
                  </p>
                ) : item.post.bodyHtml ? (
                  <SalonHtmlProse
                    html={item.post.bodyHtml}
                    readingProse
                    className="ps-prose font-[family-name:var(--font-body-serif)] text-[1rem] leading-[1.9] text-[var(--ink-primary)] [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-l-[var(--border-salon-cite)] [&_blockquote]:bg-[var(--surface-salon-reply)] [&_blockquote]:px-3.5 [&_blockquote]:py-2 [&_blockquote]:text-[var(--ink-secondary)]"
                  />
                ) : null}
              </div>
            )}

            {!item.post.isDeleted &&
            (curated ||
              !(
                singleWorkCard &&
                item.post.referencedWorks.length <= 1 &&
                anthologyWorks.length < 3
              )) ? (
              <SalonThreadBibliography
                referencedWorks={item.post.referencedWorks}
                anthologyWorks={anthologyWorks}
                collectionNotes={item.post.collectionNotes}
                isCollection={curated}
              />
            ) : null}

            <section
              aria-label={formatSiteCopy(p6.repliesCountTemplate, {
                count: item.post.repliesCount,
              })}
              className="mt-9 border-t border-[var(--border-hair)] pt-5"
            >
              <h2 className="m-0 mb-4 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
                {formatSiteCopy(p6.repliesCountTemplate, { count: item.post.repliesCount })}
              </h2>

              <div>
                {item.replies.length > 0 ? (
                  <SalonThreadFloorTree
                    nodes={
                      onlyOp
                        ? item.replies.map((floor) => ({
                            item: floor,
                            children: [] as readonly ReplyTreeNode<ThreadFloor>[],
                          }))
                        : buildReplyTree(
                            item.replies,
                            (floor) => floor.replyRef,
                            (floor) => floor.parentReplyRef ?? null,
                          )
                    }
                    depth={0}
                    isLoggedIn={isLoggedIn}
                    isPostDeleted={item.post.isDeleted}
                    replyFloorTemplate={salonCopy.replyFloorTemplate}
                    onStartReply={handleStartReplyToFloor}
                    onQuoteSelection={handleQuoteSelection}
                    onDeleteReply={(replyRef) => void handleDeleteReply(replyRef)}
                  />
                ) : null}

                {error ? (
                  <div className="mt-4">
                    <StatusNotice variant="error">{error}</StatusNotice>
                  </div>
                ) : null}

                {isLoggedIn && !item.post.isDeleted ? (
                  <form
                    onSubmit={(e) => void handleReplySubmit(e)}
                    className="mt-6 rounded-[14px] border border-[var(--border-hair)] bg-[var(--bg-page)] p-3.5"
                  >
                    {replyTarget ? (
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                        <span>
                          {formatSiteCopy(p6.replyToFloorBannerTemplate, {
                            floor: padFloor(replyTarget.floorNumber),
                            name: replyTarget.displayName,
                          })}
                        </span>
                        <button
                          type="button"
                          onClick={() => setReplyTarget(null)}
                          className="cursor-pointer border-0 bg-transparent px-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                        >
                          {p6.replyCancelAction}
                        </button>
                      </div>
                    ) : null}
                    <label htmlFor={replyTextareaId} className="sr-only">
                      {replyTarget
                        ? formatSiteCopy(p6.replyToFloorBannerTemplate, {
                            floor: padFloor(replyTarget.floorNumber),
                            name: replyTarget.displayName,
                          })
                        : p6.replyPlaceholder}
                    </label>
                    <textarea
                      id={replyTextareaId}
                      ref={replyInputRef}
                      value={replyBody}
                      onChange={(e) => setReplyBody(e.target.value)}
                      rows={3}
                      maxLength={4000}
                      required
                      placeholder={p6.replyPlaceholder}
                      className="block w-full resize-y rounded-lg border-0 bg-transparent px-2 py-1.5 font-[family-name:var(--font-body-serif)] text-[0.94rem] leading-[1.75] text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--border-control)] max-sm:text-[16px]"
                    />
                    <div className="mt-2 flex items-center justify-end">
                      <button
                        type="submit"
                        disabled={submitting}
                        data-tone="salon"
                        className="ps-btn-editorial-rule min-h-[32px] px-3 text-[12px] font-medium disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                      >
                        {submitting ? p6.submittingAction : p6.replySubmitAction}
                      </button>
                    </div>
                  </form>
                ) : !isLoggedIn ? (
                  <p className="mt-4 mb-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {p6.guestComposeHint}{" "}
                    <Link
                      href={`/login?next=${encodeURIComponent(threadBaseHref)}`}
                      className="text-[var(--zone-accent-ink)] underline underline-offset-[0.2em]"
                    >
                      {p6.loginToJoinAction}
                    </Link>
                  </p>
                ) : null}
              </div>
            </section>
          </div>
        </article>

        {/* Floating selection bar: quote-reply (logged-in) + excerpt card sharing (all viewers) */}
        <div
          ref={floatBarRef}
          popover="manual"
          role="region"
          aria-label={p5Reading.selectionBarShareCard}
          data-selection-float-bar="true"
          data-open={floatingQuote && !editing && shareSeed === null ? "true" : "false"}
          onPointerDown={(e) => {
            pointerDownInFloatBarRef.current = true;
            e.preventDefault();
          }}
          onMouseDown={(e) => {
            pointerDownInFloatBarRef.current = true;
            e.preventDefault();
          }}
          className="ps-selection-float-bar flex-wrap items-center gap-2 px-3 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium"
        >
          {floatingQuote ? (
            <>
              <span className="inline-flex max-w-[14rem] items-center gap-1.5 truncate text-[var(--ink-muted)] sm:max-w-[18rem]">
                <span className="shrink-0 text-[var(--ink-secondary)] tabular-nums">
                  {floatingQuote.paragraphCount > 1
                    ? formatSiteCopy(p5Reading.selectionSummaryMultiTemplate, {
                        paragraphs: floatingQuote.paragraphCount,
                        chars: floatingQuote.charCount,
                      })
                    : formatSiteCopy(p5Reading.selectionSummarySingleTemplate, {
                        chars: floatingQuote.charCount,
                      })}
                </span>
                <span className="hidden truncate font-[family-name:var(--font-marginalia)] text-[12.5px] sm:inline">
                  「{floatingQuote.previewText.slice(0, 22)}
                  {floatingQuote.previewText.length > 22 ? "…" : ""}」
                </span>
              </span>
              {isLoggedIn && !item.post.isDeleted ? (
                <button
                  type="button"
                  onClick={() =>
                    insertQuoteReply(
                      floatingQuote.floorNumber,
                      floatingQuote.displayName,
                      floatingQuote.quoteText.slice(0, 180),
                      floatingQuote.replyRef ?? undefined,
                    )
                  }
                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--border-salon-cite)] bg-[var(--bg-sheet)] px-3 text-[var(--zone-accent-ink)] hover:bg-[var(--bg-panel-hover)]"
                >
                  <Icon name="quote" size={13} />
                  <span>
                    {salonCopy.quoteSelectionAction}
                    {floatingQuote.floorNumber !== null
                      ? ` #${padFloor(floatingQuote.floorNumber)}`
                      : ""}
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  const snapshot = floatingQuote;
                  setFloatingQuote(null);
                  window.getSelection()?.removeAllRanges();
                  const origin = typeof window !== "undefined" ? window.location.origin : "";
                  setShareSeed({
                    quoteText: snapshot.quoteText,
                    sourceTitle: threadTitle,
                    sourceAuthor: snapshot.displayName,
                    chapterTitle:
                      snapshot.floorNumber !== null ? `#${padFloor(snapshot.floorNumber)}` : null,
                    sourceKind: "work",
                    brandLabel: p5Reading.shareCardSourceSalonBadge,
                    publicUrlLabel:
                      item.visibility === "public" ? `${origin}${threadBaseHref}` : null,
                    dateLabel: item.post.postedOn,
                  });
                }}
                className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-transparent px-3 text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
              >
                <Icon name="image" size={13} />
                <span>{p5Reading.selectionBarShareCard}</span>
              </button>
              <button
                type="button"
                aria-label={p6.cancelAction}
                onClick={() => {
                  pointerDownInFloatBarRef.current = false;
                  setFloatingQuote(null);
                  window.getSelection()?.removeAllRanges();
                }}
                className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border-0 bg-transparent px-2 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                <Icon name="x" size={14} />
              </button>
            </>
          ) : null}
        </div>

        <ExcerptShareDialog seed={shareSeed} onClose={() => setShareSeed(null)} />
      </div>
    </WorkHoverPreviewScope>
  );
}
