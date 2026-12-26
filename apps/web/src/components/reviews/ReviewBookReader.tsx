"use client";
import { useRouter } from "next/navigation";
import { deleteReviewAction } from "@/app/(editorial)/reviews/[eventSlug]/actions";

/**
 * Refactoring UI Workflow B Constraint Brief (`06 §3.1`, `D74`, `D75`):
 * - Primary content: Frameless single-column magazine reader.
 * - Secondary content: Left 3-col work rail on `--bg-page` (`2px` vermilion active bar, `J/K` keyboard jumping disabled in inputs), `[并读原文 ◫]` drawer, collapsible `ReviewCrossMatrix`, reader `.xlsx` export, hot-cited paragraph banner (`::highlight(ps-citation)`), desktop singleton `WorkHoverPreviewScope`.
 * - Tertiary content: Non-scoring filters (`全部 / 被引述或有附议 / 我未评`), single-layer postscripts (`> 3` auto-collapsed), member text-selection citation trigger.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type {
  ReviewEntryViewDto,
  ReviewMatrixRowDto,
  ReviewWorkGroupDto,
  SiteCopyCatalog,
} from "@powlshaw/contracts";
import {
  createReviewPostscriptAction,
  exportReaderWorkbookAction,
  toggleReviewSecondAction,
} from "@/app/(editorial)/reviews/[eventSlug]/actions";
import { WorkHoverPreviewScope } from "@/components/editorial/WorkHoverPreview";
import { PublicSignature, projectedProfileSlug } from "@/components/editorial/PublicSignature";
import {
  EmptyState,
  HairlineSelect,
  HairlineTextarea,
  Icon,
  PaperButton,
  PaperDrawer,
  StatusNotice,
} from "@/components/primitives";
import { PaperSchemePopover } from "@/components/primitives/PaperSchemePopover";
import { ReviewCrossMatrix } from "@/components/reviews/ReviewCrossMatrix";
import { formatSiteCopy, SITE_COPY } from "@/config/site-copy";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { buildReplyTree, type ReplyTreeNode } from "@/lib/ui/reply-tree";
import { formatRetryAfterMessage } from "@/lib/ui/rate-limit-notice";
import { useRetryCooldown } from "@/lib/ui/use-retry-cooldown";
import {
  applyCitationHighlights,
  clearCitationHighlights,
  extractSelectionCitation,
} from "@/lib/ui/custom-highlight";
import type { ReviewDraftCitation } from "@/lib/ui/review-draft-idb";

export interface ReviewBookReaderProps {
  readonly eventSlug: string;
  readonly activeTrackSlug: string;
  readonly enablePassTicket: boolean;
  readonly workGroups: readonly ReviewWorkGroupDto[];
  /** Deep-linked target outside the loaded batch; selectable but never counted. */
  readonly pinnedGroup?: ReviewWorkGroupDto | null;
  readonly matrixRows: readonly ReviewMatrixRowDto[];
  readonly teaRoomReviews: readonly ReviewEntryViewDto[];
  readonly totalWorksInTrack: number;
  readonly hasMoreGroups: boolean;
  readonly loadingMore: boolean;
  readonly selectedWorkSlug: string | null;
  readonly focusedReviewRef?: string | null;
  readonly matrixOpen?: boolean;
  readonly onMatrixOpenChange?: (open: boolean) => void;
  readonly onSelectWorkSlug: (workSlug: string) => void;
  readonly onSelectReview?: (workSlug: string, reviewRef: string) => void;
  readonly onLoadMore: () => void;
  readonly viewerState: {
    readonly canWriteReview: boolean;
    readonly mySecondedReviewRefs: readonly string[];
    readonly myEditableReviewRefs: readonly string[];
    readonly myAuthoredReviewRefs?: readonly string[];
    readonly mySelfWorkSlugs: readonly string[];
  } | null;
  readonly canPlanEvents: boolean;
  readonly viewerOwnAuthors: readonly { readonly slug: string; readonly displayName: string }[];
  readonly viewerReviewedWorkSlugs: readonly string[];
  readonly onStartCite: (citation: ReviewDraftCitation, targetWorkSlug: string) => void;
  readonly onStartEditReview: (review: ReviewEntryViewDto, workSlug: string | null) => void;
  readonly onRefreshAfterWrite: () => void;
  readonly siteCopy?: SiteCopyCatalog;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

function workBylineLabel(group: ReviewWorkGroupDto): string {
  if (group.work.kind !== "work") return "";
  if (group.work.byline.kind === "anonymous") return group.work.byline.stageAliasCode.trim();
  return group.work.byline.authors
    .map((a) => a.displayName.trim())
    .filter((name) => name.length > 0)
    .join(" · ");
}

export function ReviewBookReader({
  eventSlug,
  activeTrackSlug,
  enablePassTicket,
  workGroups,
  pinnedGroup,
  matrixRows,
  teaRoomReviews,
  totalWorksInTrack,
  hasMoreGroups,
  loadingMore,
  selectedWorkSlug,
  focusedReviewRef,
  matrixOpen: controlledMatrixOpen,
  onMatrixOpenChange,
  onSelectWorkSlug,
  onSelectReview,
  onLoadMore,
  viewerState,
  canPlanEvents,
  viewerOwnAuthors,
  viewerReviewedWorkSlugs,
  onStartCite,
  onStartEditReview,
  onRefreshAfterWrite,
  siteCopy = SITE_COPY,
}: Readonly<ReviewBookReaderProps>) {
  const revCopy = siteCopy.pages.reviews;
  const p4 = useExtraCopy("p4").reviews;
  const renewal = useExtraCopy("reviewsRenewal");

  const [localMatrixOpen, setLocalMatrixOpen] = useState(false);
  const matrixOpen = controlledMatrixOpen ?? localMatrixOpen;
  const setMatrixOpen = onMatrixOpenChange ?? setLocalMatrixOpen;
  const [originalDrawerOpen, setOriginalDrawerOpen] = useState(false);
  const [originalData, setOriginalData] = useState<{
    slug: string;
    title: string;
    excerpt: string;
    wordCount: number;
  } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<{
    variant: "success" | "error";
    text: string;
  } | null>(null);

  const [secondedSet, setSecondedSet] = useState<ReadonlySet<string>>(
    () => new Set(viewerState?.mySecondedReviewRefs ?? []),
  );
  const [secondingRefs, setSecondingRefs] = useState<ReadonlySet<string>>(() => new Set());
  const [secondDeltaMap, setSecondDeltaMap] = useState<Record<string, number>>({});
  const [expandedPostscripts, setExpandedPostscripts] = useState<Record<string, boolean>>({});
  const [openPostscriptComposerRef, setOpenPostscriptComposerRef] = useState<string | null>(null);
  const [postscriptReplyTarget, setPostscriptReplyTarget] = useState<{
    readonly reviewRef: string;
    readonly postscriptRef: string;
    readonly displayAlias: string;
  } | null>(null);
  const [postscriptText, setPostscriptText] = useState("");
  const [postscriptAuthorSlug, setPostscriptAuthorSlug] = useState<string>(
    viewerOwnAuthors[0]?.slug ?? "",
  );
  const [postscriptAnon, setPostscriptAnon] = useState(false);
  const [postscriptBusy, setPostscriptBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState<{
    variant: "success" | "error";
    text: string;
  } | null>(null);
  const { cooldownSeconds: secondCooldownSeconds, startCooldown: startSecondCooldown } =
    useRetryCooldown();
  const { cooldownSeconds: postscriptCooldownSeconds, startCooldown: startPostscriptCooldown } =
    useRetryCooldown();

  // Active text selection inside a review body (for CSS Custom Highlight citation)
  const [pendingSelection, setPendingSelection] = useState<{
    readonly workSlug: string;
    readonly reviewRef: string;
    readonly judgeDisplayName: string;
    readonly anchor: NonNullable<ReturnType<typeof extractSelectionCitation>>;
  } | null>(null);

  const reviewBodyRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const citationBarRef = useRef<HTMLDivElement>(null);
  const selectionFrame = useRef<number | null>(null);

  const selectableWorks = useMemo(() => {
    const loaded = workGroups.filter((g) => "workSlug" in g.work);
    const loadedSlugs = new Set(loaded.map((g) => ("workSlug" in g.work ? g.work.workSlug : "")));
    const extraGroup = pinnedGroup ?? null;
    const extraSlug =
      extraGroup !== null && "workSlug" in extraGroup.work ? extraGroup.work.workSlug : null;
    if (extraGroup === null || extraSlug === null || loadedSlugs.has(extraSlug)) return loaded;
    return [...loaded, extraGroup];
  }, [pinnedGroup, workGroups]);

  const activeGroup = useMemo(() => {
    if (selectableWorks.length === 0) return null;
    if (selectedWorkSlug) {
      const found = selectableWorks.find(
        (g) => g.work.kind === "work" && g.work.workSlug === selectedWorkSlug,
      );
      if (found) return found;
    }
    return selectableWorks[0] ?? null;
  }, [selectableWorks, selectedWorkSlug]);

  const activeWorkSlug = activeGroup?.work.kind === "work" ? activeGroup.work.workSlug : null;

  // Leave typing and shortcuts inside overlays to their own controls.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || originalDrawerOpen) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(event.target)) return;
      if (selectableWorks.length < 2 || !activeWorkSlug) return;

      const key = event.key.toLowerCase();
      if (key !== "j" && key !== "k") return;
      if (document.querySelector(":is(dialog[open], [popover]:popover-open)")) return;
      const idx = selectableWorks.findIndex(
        (g) => g.work.kind === "work" && g.work.workSlug === activeWorkSlug,
      );
      if (idx < 0) return;

      const nextIdx =
        key === "j" ? Math.min(selectableWorks.length - 1, idx + 1) : Math.max(0, idx - 1);
      const next = selectableWorks[nextIdx];
      if (next?.work.kind === "work" && next.work.workSlug !== activeWorkSlug) {
        event.preventDefault();
        clearCitationHighlights();
        onSelectWorkSlug(next.work.workSlug);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeWorkSlug, onSelectWorkSlug, originalDrawerOpen, selectableWorks]);

  // Clear custom highlight when switching works or unmounting
  useEffect(() => {
    clearCitationHighlights();
    return () => clearCitationHighlights();
  }, [activeWorkSlug]);

  const canCite =
    viewerState?.canWriteReview && activeGroup?.work.kind === "work" && !activeGroup.work.withdrawn;
  const scheduleSelectionRead = useCallback(() => {
    if (!canCite || !activeGroup || !activeWorkSlug || selectionFrame.current !== null) return;
    selectionFrame.current = window.requestAnimationFrame(() => {
      selectionFrame.current = null;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) {
        // Moving focus to either action can collapse the native range before click.
        if (!citationBarRef.current?.contains(document.activeElement)) setPendingSelection(null);
        return;
      }

      const container = selection.getRangeAt(0).commonAncestorContainer;
      const review = activeGroup.reviews.find(({ reviewRef }) =>
        reviewBodyRefs.current[reviewRef]?.contains(container),
      );
      const body = review && reviewBodyRefs.current[review.reviewRef];
      const anchor = body && extractSelectionCitation(body);
      setPendingSelection(
        review && anchor
          ? {
              workSlug: activeWorkSlug,
              reviewRef: review.reviewRef,
              judgeDisplayName: review.judgeDisplayName,
              anchor,
            }
          : null,
      );
    });
  }, [activeGroup, activeWorkSlug, canCite]);

  useEffect(() => {
    if (!canCite) return;
    document.addEventListener("selectionchange", scheduleSelectionRead);
    return () => {
      document.removeEventListener("selectionchange", scheduleSelectionRead);
      if (selectionFrame.current !== null) window.cancelAnimationFrame(selectionFrame.current);
      selectionFrame.current = null;
    };
  }, [canCite, scheduleSelectionRead]);

  if (pendingSelection && (!canCite || pendingSelection.workSlug !== activeWorkSlug)) {
    setPendingSelection(null);
  }
  const dismissSelection = () => {
    window.getSelection()?.removeAllRanges();
    setPendingSelection(null);
  };
  const originalLoading =
    originalDrawerOpen && Boolean(activeWorkSlug) && originalData?.slug !== activeWorkSlug;
  const currentOriginalData = originalData?.slug === activeWorkSlug ? originalData : null;

  // Load original work preview when `[并读原文 ◫]` opens
  useEffect(() => {
    if (!originalDrawerOpen || !activeWorkSlug) return;
    const controller = new AbortController();
    const title = activeGroup?.work.kind === "work" ? activeGroup.work.title : "";
    void fetch(`/api/works/${encodeURIComponent(activeWorkSlug)}/preview`, {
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
        setOriginalData({
          slug: activeWorkSlug,
          title: preview?.title ?? title,
          excerpt: preview?.excerpt ?? "",
          wordCount: preview?.wordCount ?? 0,
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setOriginalData({ slug: activeWorkSlug, title, excerpt: "", wordCount: 0 });
      });
    return () => controller.abort();
  }, [activeGroup, activeWorkSlug, originalDrawerOpen]);

  const handleHighlightCitation = useCallback(
    (
      reviewRef: string,
      anchor: {
        quotedExcerpt: string;
        quotePrefix?: string;
        quoteSuffix?: string;
        targetParagraphIndex?: number;
      },
    ) => {
      const container = reviewBodyRefs.current[reviewRef];
      if (!container) return;
      const { firstTargetElement } = applyCitationHighlights(container, [anchor]);
      const target = firstTargetElement ?? container;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
    },
    [],
  );

  const handleExportWorkbook = async () => {
    if (exporting) return;
    setExporting(true);
    setExportNotice(null);
    try {
      const res = await exportReaderWorkbookAction(eventSlug, activeTrackSlug);
      if (!res.ok) {
        setExportNotice({ variant: "error", text: res.error.message });
        return;
      }
      const binary = atob(res.data.base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = res.data.fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setExportNotice({ variant: "success", text: p4.readerExportSuccess });
    } catch {
      setExportNotice({ variant: "error", text: p4.copyErrorFallback });
    } finally {
      setExporting(false);
    }
  };

  const handleToggleSecond = async (reviewRef: string) => {
    if (!viewerState || secondingRefs.has(reviewRef) || secondCooldownSeconds > 0) return;
    const isCurrentlySeconded = secondedSet.has(reviewRef);
    setSecondingRefs((prev) => {
      const next = new Set(prev);
      next.add(reviewRef);
      return next;
    });
    setActionNotice(null);
    try {
      const res = await toggleReviewSecondAction({
        reviewRef,
        action: isCurrentlySeconded ? "remove" : "add",
      });
      if (!res.ok) {
        if (res.error.code === "rate_limited") {
          startSecondCooldown(res.error.retryAfterSeconds ?? 30);
          setActionNotice({
            variant: "error",
            text: formatRetryAfterMessage(res.error.retryAfterSeconds),
          });
        } else {
          setActionNotice({ variant: "error", text: res.error.message });
        }
        return;
      }
      setSecondedSet((prev) => {
        const next = new Set(prev);
        if (res.data.seconded) next.add(reviewRef);
        else next.delete(reviewRef);
        return next;
      });
      setSecondDeltaMap((prev) => ({
        ...prev,
        [reviewRef]: res.data.secondCount,
      }));
    } catch {
      setActionNotice({ variant: "error", text: p4.copyErrorFallback });
    } finally {
      setSecondingRefs((prev) => {
        const next = new Set(prev);
        next.delete(reviewRef);
        return next;
      });
    }
  };

  const handleSubmitPostscript = async (reviewRef: string, isSelfWork: boolean) => {
    if (postscriptBusy || postscriptCooldownSeconds > 0 || postscriptText.trim().length === 0) {
      return;
    }
    setPostscriptBusy(true);
    setActionNotice(null);
    const activeParentRef =
      postscriptReplyTarget?.reviewRef === reviewRef ? postscriptReplyTarget.postscriptRef : null;
    try {
      const res = await createReviewPostscriptAction({
        reviewRef,
        parentPostscriptRef: activeParentRef,
        authorSlug: isSelfWork && postscriptAuthorSlug ? postscriptAuthorSlug : null,
        asAnonymousWorkAuthor: isSelfWork && postscriptAnon,
        contentText: postscriptText.trim(),
      });
      if (!res.ok) {
        if (res.error.code === "rate_limited") {
          startPostscriptCooldown(res.error.retryAfterSeconds ?? 30);
          setActionNotice({
            variant: "error",
            text: formatRetryAfterMessage(res.error.retryAfterSeconds),
          });
        } else {
          setActionNotice({ variant: "error", text: res.error.message });
        }
        return;
      }
      setPostscriptText("");
      setPostscriptReplyTarget(null);
      setOpenPostscriptComposerRef(null);
      setActionNotice({ variant: "success", text: p4.readerPostscriptSuccess });
      onRefreshAfterWrite();
    } catch {
      setActionNotice({ variant: "error", text: p4.copyErrorFallback });
    } finally {
      setPostscriptBusy(false);
    }
  };

  const router = useRouter();
  function revisionActions(review: ReviewEntryViewDto, slug: string | null) {
    if (!review.editSource || !review.isEditableByViewer) return null;
    const { version } = review.editSource;
    return (
      <span className="inline-flex flex-wrap gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
        <button
          type="button"
          className="ps-tap-44 min-h-[44px] px-2 text-[var(--accent-vermilion-ink)] hover:underline"
          onClick={() => onStartEditReview(review, slug)}
        >
          {renewal.edit}
        </button>
        <button
          type="button"
          className="ps-tap-44 min-h-[44px] px-2 text-[var(--ink-secondary)] hover:underline"
          onClick={async () => {
            if (!window.confirm(renewal.confirm)) return;
            try {
              const res = await deleteReviewAction(review.reviewRef, version);
              if (res.ok) router.refresh();
              else setActionNotice({ variant: "error", text: res.message });
            } catch {
              setActionNotice({ variant: "error", text: p4.copyErrorFallback });
            }
          }}
        >
          {renewal.delete}
        </button>
      </span>
    );
  }

  useEffect(() => {
    if (!focusedReviewRef) return;
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth";
    document.getElementById(`review-${focusedReviewRef}`)?.scrollIntoView({
      behavior,
      block: "start",
    });
  }, [activeGroup, focusedReviewRef, teaRoomReviews]);

  function teaRoomDetails(review: ReviewEntryViewDto) {
    return (
      <>
        {review.outgoingCitations.map((quote) => (
          <blockquote
            key={quote.citationRef}
            className="my-2 border-l-2 border-[var(--border-control)] pl-3 text-[var(--ink-secondary)]"
          >
            {quote.citation.kind === "removed" ? (
              quote.citation.label
            ) : (
              <>
                {quote.targetWorkTitle && "《" + quote.targetWorkTitle + "》"}
                {quote.targetJudgeDisplayName}「{quote.citation.quotedExcerpt}」
              </>
            )}
          </blockquote>
        ))}
        {review.incomingCitations.map((quote) => (
          <p key={quote.citationRef} className="my-2 text-[var(--ink-secondary)]">
            <Icon name="quote" size={12} /> {quote.fromJudgeDisplayName}「{quote.quotedExcerpt}」
          </p>
        ))}
        {review.seconds.length > 0 && (
          <p className="my-2 text-[var(--ink-muted)]">
            {formatSiteCopy(p4.secondCountTemplate, { count: review.seconds.length })} ·{" "}
            {review.seconds.map((second) => second.judgeDisplayName).join("、")}
          </p>
        )}
        {review.postscripts.map((note) => (
          <p
            key={note.postscriptRef}
            className="my-2 border-l border-[var(--border-control)] pl-3 text-[var(--ink-secondary)]"
          >
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium">
              {note.postscript.displayAlias}{" "}
              {note.replyToDisplayAlias &&
                formatSiteCopy(p4.readerPostscriptReplyToTemplate, {
                  name: note.replyToDisplayAlias,
                })}
            </span>{" "}
            {note.postscript.contentText}
          </p>
        ))}
      </>
    );
  }
  const isSelfActiveWork =
    activeWorkSlug !== null && Boolean(viewerState?.mySelfWorkSlugs.includes(activeWorkSlug));
  const withdrawn = activeGroup?.work.kind === "work" && activeGroup.work.withdrawn;

  return (
    <div className="flex flex-col gap-6">
      {/* Collapsible Panorama Cross-Matrix */}
      {matrixOpen ? (
        <ReviewCrossMatrix
          matrixRows={matrixRows}
          workGroups={workGroups}
          enablePassTicket={enablePassTicket}
          onSelectReview={onSelectReview}
          onSelectWorkSlug={(slug) => {
            onSelectWorkSlug(slug);
            setMatrixOpen(false);
          }}
          siteCopy={siteCopy}
        />
      ) : null}

      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
        {/* Left 3 Cols Work Rail on `--bg-page` (`2px` vermilion active rule + `J/K` hint + Matrix & Export triggers) */}
        <aside
          aria-label={p4.readerWorksRailAria}
          className="flex flex-col gap-3 border border-[var(--border-hair)] bg-[var(--surface-admin-sidebar)] p-3 lg:sticky lg:top-[calc(var(--shell-total-h)+1.5rem)] lg:col-span-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            <span>{p4.readerWorksRailAria}</span>
            <span className="hidden lg:inline" title={p4.readerShortcutsHint}>
              J / K
            </span>
          </div>

          {selectableWorks.length === 0 ? (
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {p4.readerNoMatchingWorks}
            </p>
          ) : (
            <ol className="ps-thin-scroll m-0 flex max-h-[calc(100dvh-var(--shell-total-h)-12rem)] list-none flex-row gap-1 overflow-x-auto p-0 lg:flex-col lg:overflow-x-visible lg:overflow-y-auto">
              {selectableWorks.map((group) => {
                if (group.work.kind !== "work") return null;
                const isSelected = group.work.workSlug === activeWorkSlug;
                const isReviewedByMe = viewerReviewedWorkSlugs.includes(group.work.workSlug);
                return (
                  <li key={group.groupKey} className="shrink-0 lg:shrink">
                    <button
                      type="button"
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => {
                        if (group.work.kind === "work") {
                          onSelectWorkSlug(group.work.workSlug);
                        }
                      }}
                      className={`flex min-h-[44px] w-full cursor-pointer items-baseline justify-between gap-2 border-0 border-l-2 px-3 py-2 text-left transition-colors duration-[120ms] ${
                        isSelected
                          ? "border-l-[var(--accent-vermilion)] bg-[var(--bg-sheet)] font-medium text-[var(--ink-primary)]"
                          : "border-l-transparent bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span
                          className={`shrink-0 font-[family-name:var(--font-mono)] text-[12px] tabular-nums ${
                            isSelected
                              ? "text-[var(--accent-vermilion-ink)]"
                              : "text-[var(--ink-muted)]"
                          }`}
                        >
                          {String(group.work.indexLabel).padStart(2, "0")}
                        </span>
                        <span className="truncate font-[family-name:var(--font-display-serif)] text-[0.92rem]">
                          {group.work.withdrawn && (
                            <span className="mr-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                              {p4.withdrawnLabel}
                            </span>
                          )}
                          {group.work.title}
                        </span>
                      </span>
                      <span className="shrink-0 border border-[var(--border-hair)] bg-[var(--bg-page)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                        {isReviewedByMe ? "✓ " : ""}
                        {group.work.reviewCount}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}

          {hasMoreGroups ? (
            <button
              type="button"
              disabled={loadingMore}
              onClick={onLoadMore}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)]"
            >
              {loadingMore
                ? siteCopy.chrome.status.loadingDelayed
                : formatSiteCopy(p4.silkLoadMoreTemplate, {
                    loaded: workGroups.length,
                    total: totalWorksInTrack,
                  })}
            </button>
          ) : null}

          <div className="flex flex-wrap gap-2 border-t border-[var(--border-hair)] pt-3 lg:flex-col">
            <button
              type="button"
              aria-expanded={matrixOpen}
              onClick={() => setMatrixOpen(!matrixOpen)}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-between gap-2 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
            >
              <span className="inline-flex items-center gap-1.5">
                <Icon name="grid-3x3" size={13} />
                <span>{matrixOpen ? p4.readerCollapseMatrix : revCopy.matrixDrawerTrigger}</span>
              </span>
            </button>

            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExportWorkbook()}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-between gap-2 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="inline-flex items-center gap-1.5">
                <Icon name="file-spreadsheet" size={13} />
                <span>{exporting ? p4.readerExportingNotice : revCopy.exportPublicWorkbook}</span>
              </span>
            </button>
          </div>

          {exportNotice ? (
            <StatusNotice variant={exportNotice.variant}>{exportNotice.text}</StatusNotice>
          ) : null}
        </aside>

        {/* Right 9 Cols Elevated Pure-White Frameless Magazine Book Sheet (`max-w-[650px]` measure) */}
        <section
          data-reading-surface="true"
          className="min-w-0 bg-[var(--bg-sheet)] px-5 py-7 sm:px-9 sm:py-9 lg:col-span-9"
        >
          {!activeGroup || activeGroup.work.kind !== "work" ? (
            teaRoomReviews.length === 0 ? (
              <EmptyState message={siteCopy.empty.reviewsEventEmpty} />
            ) : (
              <WorkHoverPreviewScope className="mx-auto flex w-full max-w-[650px] flex-col gap-6">
                <section>
                  <div className="mb-4 flex items-center justify-between gap-3">
                    <h3 className="m-0 font-[family-name:var(--font-ui)] text-[12.5px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
                      {p4.teaRoomHeading}
                    </h3>
                    <PaperSchemePopover variant="eyebrow" showReadingPaper />
                  </div>
                  <div className="flex flex-col gap-4">
                    {teaRoomReviews.map((review) => (
                      <article
                        key={review.reviewRef}
                        id={`review-${review.reviewRef}`}
                        className="py-5 first:pt-1"
                      >
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                          <span className="text-[var(--ink-secondary)]">
                            <PublicSignature
                              name={review.judgeDisplayName}
                              publicProfile={review.publicProfile}
                            />
                          </span>
                          {revisionActions(review, null)}
                          <span className="font-[family-name:var(--font-mono)] text-[var(--ink-muted)] tabular-nums">
                            {review.publishedDateLabel}
                          </span>
                        </div>
                        <div
                          data-reading-prose="true"
                          className="ps-prose mt-1 inline-block w-fit max-w-[92%] border-l-2 border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-4 py-3 font-[family-name:var(--font-body-serif)] text-[0.94rem] leading-[1.85] text-[var(--ink-secondary)]"
                          dangerouslySetInnerHTML={{ __html: review.bodyHtml }}
                        />
                        {teaRoomDetails(review)}
                      </article>
                    ))}
                  </div>
                </section>
              </WorkHoverPreviewScope>
            )
          ) : (
            <WorkHoverPreviewScope className="mx-auto flex w-full max-w-[650px] flex-col gap-6">
              {/* Work Magazine Masthead */}
              <header className="ps-reader-masthead flex flex-wrap items-baseline justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-baseline gap-3">
                    <span className="font-[family-name:var(--font-en)] text-[28px] leading-none font-light text-[var(--accent-vermilion-ink)] opacity-80 tabular-nums">
                      {String(activeGroup.work.indexLabel).padStart(2, "0")}
                    </span>
                    <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.5rem] leading-[1.3] font-normal text-[var(--ink-primary)]">
                      <Link
                        href={`/works/${encodeURIComponent(activeGroup.work.workSlug)}`}
                        className="text-[var(--ink-primary)] no-underline hover:text-[var(--accent-vermilion-ink)] hover:underline"
                      >
                        《{activeGroup.work.title}》
                        {activeGroup.work.withdrawn && p4.withdrawnLabel}
                      </Link>
                    </h2>
                  </div>
                  <p className="mt-1.5 mb-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {workBylineLabel(activeGroup) ? `${workBylineLabel(activeGroup)} · ` : ""}
                    <button
                      type="button"
                      onClick={() => setOriginalDrawerOpen(true)}
                      className="ps-tap-44 cursor-pointer border-0 bg-transparent p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] underline-offset-2 hover:text-[var(--accent-vermilion-ink)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion-ink)]"
                    >
                      {p4.readerParallelOriginalAction}
                    </button>
                  </p>
                </div>
                <PaperSchemePopover variant="eyebrow" showReadingPaper />
              </header>

              {/* Hot-Cited Paragraphs Silent Hint (`D75`, hidden when empty, zero scoring) */}
              {activeGroup.hotCitedParagraphs.length > 0 ? (
                <div className="border-l-2 border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] px-4 py-3">
                  <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                    {formatSiteCopy(revCopy.hotCitedParagraphsTemplate, {
                      count: activeGroup.hotCitedParagraphs.length,
                    })}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {activeGroup.hotCitedParagraphs.slice(0, 4).map((hot) => {
                      const targetReview = activeGroup.reviews.find((r) =>
                        r.incomingCitations.some(
                          (c) => c.targetParagraphIndex === hot.paragraphIndex,
                        ),
                      );
                      return (
                        <button
                          key={hot.paragraphIndex}
                          type="button"
                          onClick={() => {
                            if (targetReview) {
                              handleHighlightCitation(targetReview.reviewRef, {
                                quotedExcerpt: hot.sampleExcerpt,
                                targetParagraphIndex: hot.paragraphIndex,
                              });
                            }
                          }}
                          className="ps-tap-44 inline-flex min-h-[44px] max-w-full cursor-pointer items-center border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-2.5 text-left font-[family-name:var(--font-body-serif)] text-[0.84rem] text-[var(--ink-secondary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--ink-primary)] lg:pointer-fine:min-h-[36px]"
                        >
                          <span className="truncate">「{hot.sampleExcerpt}」</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Floating Text-Selection Citation Bar (Member-Only, zero DOM mutation) */}
              {canCite && pendingSelection && activeWorkSlug ? (
                <div
                  ref={citationBarRef}
                  onBlur={scheduleSelectionRead}
                  className="flex flex-wrap items-center justify-between gap-2 border border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] px-4 py-2.5"
                >
                  <span className="truncate font-[family-name:var(--font-body-serif)] text-[0.86rem] text-[var(--ink-primary)]">
                    「{pendingSelection.anchor.quotedExcerpt}」
                  </span>
                  <div className="flex items-center gap-2" onMouseDown={(e) => e.preventDefault()}>
                    <button
                      type="button"
                      onClick={() => {
                        dismissSelection();
                        onStartCite(
                          {
                            toReviewRef: pendingSelection.reviewRef,
                            targetJudgeDisplayName: pendingSelection.judgeDisplayName,
                            ...pendingSelection.anchor,
                          },
                          activeWorkSlug,
                        );
                        handleHighlightCitation(
                          pendingSelection.reviewRef,
                          pendingSelection.anchor,
                        );
                      }}
                      className="ps-tap-44 inline-flex min-h-[44px] cursor-pointer items-center gap-1 border border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] lg:pointer-fine:min-h-[36px]"
                    >
                      <Icon name="quote" size={12} />
                      <span>{p4.readerCitePromptAction}</span>
                    </button>
                    <button
                      type="button"
                      onClick={dismissSelection}
                      aria-label={p4.composerCloseAction}
                      className="ps-tap-44 inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] lg:pointer-fine:min-h-[36px] lg:pointer-fine:min-w-[36px]"
                    >
                      <Icon name="x" size={14} />
                    </button>
                  </div>
                </div>
              ) : null}

              {secondCooldownSeconds > 0 ? (
                <StatusNotice variant="error">
                  {formatRetryAfterMessage(secondCooldownSeconds)}
                </StatusNotice>
              ) : postscriptCooldownSeconds > 0 ? (
                <StatusNotice variant="error">
                  {formatRetryAfterMessage(postscriptCooldownSeconds)}
                </StatusNotice>
              ) : actionNotice ? (
                <StatusNotice variant={actionNotice.variant}>{actionNotice.text}</StatusNotice>
              ) : null}

              {/* Frameless Magazine Review Stream */}
              {activeGroup.reviews.length === 0 ? (
                <EmptyState message={siteCopy.empty.reviewsEventEmpty} />
              ) : (
                <div className="divide-y divide-[var(--border-hair)] bg-[var(--bg-sheet)]">
                  {activeGroup.reviews.map((review) => {
                    const isSeconded = secondedSet.has(review.reviewRef);
                    const totalSeconds = secondDeltaMap[review.reviewRef] ?? review.seconds.length;
                    const psExpanded = Boolean(expandedPostscripts[review.reviewRef]);
                    const visiblePostscripts = psExpanded
                      ? review.postscripts
                      : review.postscripts.slice(0, 3);
                    const hiddenPsCount = Math.max(0, review.postscripts.length - 3);
                    const isEditingPostscript = openPostscriptComposerRef === review.reviewRef;
                    const isFocused = focusedReviewRef === review.reviewRef;
                    const isMyAuthoredReview = Boolean(
                      viewerState?.myAuthoredReviewRefs?.includes(review.reviewRef),
                    );
                    const canPostscriptReview =
                      !withdrawn &&
                      viewerState !== null &&
                      (isSelfActiveWork || isMyAuthoredReview || canPlanEvents);
                    const activePostscriptReplyTarget =
                      postscriptReplyTarget?.reviewRef === review.reviewRef
                        ? postscriptReplyTarget
                        : null;

                    const reviewProse = (
                      <div className="min-w-0">
                        {/* Outgoing Citations */}
                        {review.outgoingCitations.length > 0 ? (
                          <div className="mb-3 flex flex-col gap-1.5">
                            {review.outgoingCitations.map((cit) => (
                              <div
                                key={cit.citationRef}
                                className="border-l-2 border-[var(--border-control)] bg-[var(--bg-whisper)] px-3 py-2 font-[family-name:var(--font-body-serif)] text-[0.86rem] text-[var(--ink-secondary)]"
                              >
                                {cit.citation.kind === "removed" ? (
                                  <span>{cit.citation.label}</span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (cit.targetReviewRef && cit.citation.kind === "quote") {
                                        if (
                                          cit.targetWorkSlug &&
                                          cit.targetWorkSlug !== activeWorkSlug &&
                                          onSelectReview
                                        )
                                          onSelectReview(cit.targetWorkSlug, cit.targetReviewRef);
                                        else
                                          handleHighlightCitation(
                                            cit.targetReviewRef,
                                            cit.citation,
                                          );
                                      }
                                    }}
                                    className="ps-tap-44 cursor-pointer border-0 bg-transparent p-0 text-left font-[family-name:var(--font-body-serif)] text-[0.86rem] text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)]"
                                  >
                                    {cit.targetWorkTitle && "《" + cit.targetWorkTitle + "》"}
                                    {cit.targetJudgeDisplayName}「{cit.citation.quotedExcerpt}」
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        ) : null}

                        {/* Main Review Body (supports zero-DOM-mutation CSS Custom Highlight selection) */}
                        <div
                          ref={(el) => {
                            reviewBodyRefs.current[review.reviewRef] = el;
                          }}
                          onMouseUp={scheduleSelectionRead}
                          data-reading-prose="true"
                          className="ps-prose font-[family-name:var(--font-body-serif)] text-[0.98rem] leading-[1.9] text-[var(--ink-primary)]"
                          dangerouslySetInnerHTML={{ __html: review.bodyHtml }}
                        />

                        {/* Review Interaction Footer (Incoming Citations, Second, Postscript, Edit Own) */}
                        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          {review.incomingCitations.length > 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                const first = review.incomingCitations[0];
                                if (first) {
                                  handleHighlightCitation(review.reviewRef, {
                                    quotedExcerpt: first.quotedExcerpt,
                                    quotePrefix: first.quotePrefix,
                                    quoteSuffix: first.quoteSuffix,
                                    targetParagraphIndex: first.targetParagraphIndex,
                                  });
                                }
                              }}
                              className="ps-tap-44 inline-flex min-h-[38px] cursor-pointer items-center gap-1 border-0 bg-transparent px-0 text-[var(--accent-vermilion-ink)] hover:underline"
                            >
                              <Icon name="quote" size={12} />
                              <span>
                                {formatSiteCopy(revCopy.citedByCountTemplate, {
                                  count: review.incomingCitations.length,
                                })}
                              </span>
                            </button>
                          ) : null}

                          {viewerState && !withdrawn ? (
                            <button
                              type="button"
                              aria-pressed={isSeconded}
                              disabled={
                                secondingRefs.has(review.reviewRef) || secondCooldownSeconds > 0
                              }
                              onClick={() => void handleToggleSecond(review.reviewRef)}
                              className={`ps-tap-44 inline-flex min-h-[44px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1 lg:pointer-fine:min-h-[38px] ${
                                isSeconded
                                  ? "text-[var(--accent-vermilion-ink)]"
                                  : "text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)]"
                              } disabled:cursor-not-allowed disabled:opacity-50`}
                            >
                              <Icon name="heart" size={12} />
                              <span>
                                {isSeconded ? revCopy.secondedLabel : revCopy.secondAction}
                                {totalSeconds > 0 ? ` (${totalSeconds})` : ""}
                              </span>
                            </button>
                          ) : totalSeconds > 0 ? (
                            <span>
                              {formatSiteCopy(p4.secondCountTemplate, { count: totalSeconds })}
                            </span>
                          ) : null}

                          {canPostscriptReview ? (
                            <button
                              type="button"
                              onClick={() => {
                                setPostscriptReplyTarget(null);
                                setOpenPostscriptComposerRef(
                                  isEditingPostscript ? null : review.reviewRef,
                                );
                              }}
                              className="ps-tap-44 inline-flex min-h-[44px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline lg:pointer-fine:min-h-[38px]"
                            >
                              <Icon name="message-square" size={12} />
                              <span>{revCopy.addPostscriptAction}</span>
                            </button>
                          ) : null}

                          {revisionActions(review, activeWorkSlug)}
                        </div>

                        {/* Multi-Level Postscripts (`> 3` auto-collapsed, `06 §3.1`) */}
                        {review.postscripts.length > 0
                          ? (() => {
                              type PostscriptEntry = ReviewEntryViewDto["postscripts"][number];
                              const forest = buildReplyTree(
                                visiblePostscripts,
                                (ps) => ps.postscriptRef,
                                (ps) => ps.parentPostscriptRef ?? null,
                              );
                              const renderPostscriptBranch = (
                                nodes: readonly ReplyTreeNode<PostscriptEntry>[],
                                depth: number,
                              ) => {
                                if (nodes.length === 0) return null;
                                const listClass =
                                  depth === 0
                                    ? "m-0 flex list-none flex-col gap-2.5 p-0"
                                    : depth === 1
                                      ? "m-0 mt-2 ml-3 flex list-none flex-col gap-2 border-l border-[var(--border-hair)] pl-3 sm:ml-4"
                                      : "m-0 mt-2 ml-0 flex list-none flex-col gap-2 border-l-0 pl-0";
                                return (
                                  <ol role="list" className={listClass}>
                                    {nodes.map(({ item: ps, children }) => (
                                      <li
                                        key={ps.postscriptRef}
                                        className="text-[0.88rem] leading-[1.78]"
                                      >
                                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                          <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                                            {ps.postscript.displayAlias}
                                            {ps.postscript.isWorkAuthor
                                              ? ` (${siteCopy.pages.work.authorBadge})`
                                              : ""}
                                          </span>
                                          {ps.replyToDisplayAlias ? (
                                            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                                              <span aria-hidden="true">↩ </span>
                                              {formatSiteCopy(p4.readerPostscriptReplyToTemplate, {
                                                name: ps.replyToDisplayAlias,
                                              })}
                                            </span>
                                          ) : null}
                                          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                                            {ps.createdDateLabel}
                                          </span>
                                          {canPostscriptReview ? (
                                            <button
                                              type="button"
                                              aria-label={`${p4.readerPostscriptReplyAction} ${ps.postscript.displayAlias}`}
                                              onClick={() => {
                                                setPostscriptReplyTarget({
                                                  reviewRef: review.reviewRef,
                                                  postscriptRef: ps.postscriptRef,
                                                  displayAlias: ps.postscript.displayAlias,
                                                });
                                                setOpenPostscriptComposerRef(review.reviewRef);
                                                setExpandedPostscripts((prev) => ({
                                                  ...prev,
                                                  [review.reviewRef]: true,
                                                }));
                                              }}
                                              className="ps-tap-44 inline-flex cursor-pointer items-center border-0 bg-transparent px-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline"
                                            >
                                              {p4.readerPostscriptReplyAction}
                                            </button>
                                          ) : null}
                                        </div>
                                        <p className="m-0 mt-0.5 font-[family-name:var(--font-body-serif)] text-[var(--ink-secondary)]">
                                          {ps.postscript.contentText}
                                        </p>
                                        {renderPostscriptBranch(children, depth + 1)}
                                      </li>
                                    ))}
                                  </ol>
                                );
                              };
                              return (
                                <div className="mt-4 flex flex-col gap-2 border-l-2 border-[var(--border-hair)] pl-4">
                                  {renderPostscriptBranch(forest, 0)}

                                  {hiddenPsCount > 0 && !psExpanded ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedPostscripts((prev) => ({
                                          ...prev,
                                          [review.reviewRef]: true,
                                        }))
                                      }
                                      className="ps-tap-44 inline-flex min-h-[44px] w-fit cursor-pointer items-center border-0 bg-transparent px-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] hover:underline lg:pointer-fine:min-h-[36px]"
                                    >
                                      {formatSiteCopy(revCopy.expandMorePostscriptsTemplate, {
                                        count: hiddenPsCount,
                                      })}
                                    </button>
                                  ) : null}
                                </div>
                              );
                            })()
                          : null}

                        {/* Inline Multi-Level Postscript Form */}
                        {isEditingPostscript ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleSubmitPostscript(review.reviewRef, isSelfActiveWork);
                            }}
                            className="mt-4 flex flex-col gap-3 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-4"
                          >
                            {activePostscriptReplyTarget ? (
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                                <span>
                                  {formatSiteCopy(p4.readerPostscriptReplyToTemplate, {
                                    name: activePostscriptReplyTarget.displayAlias,
                                  })}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setPostscriptReplyTarget(null)}
                                  className="ps-tap-44 cursor-pointer border-0 bg-transparent px-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline"
                                >
                                  {p4.readerPostscriptCancelReply}
                                </button>
                              </div>
                            ) : null}
                            {isSelfActiveWork && viewerOwnAuthors.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-4">
                                <HairlineSelect
                                  label={p4.readerPostscriptAuthorLabel}
                                  value={postscriptAuthorSlug}
                                  onChange={(e) => setPostscriptAuthorSlug(e.target.value)}
                                >
                                  {viewerOwnAuthors.map((a) => (
                                    <option key={a.slug} value={a.slug}>
                                      {a.displayName}
                                    </option>
                                  ))}
                                </HairlineSelect>
                                <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                                  <input
                                    type="checkbox"
                                    checked={postscriptAnon}
                                    onChange={(e) => setPostscriptAnon(e.target.checked)}
                                    className="accent-[var(--accent-vermilion)]"
                                  />
                                  <span>{p4.readerPostscriptAsAnonAuthor}</span>
                                </label>
                              </div>
                            ) : (
                              <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                                {isMyAuthoredReview
                                  ? p4.readerPostscriptReviewerLabel
                                  : p4.readerPostscriptStaffLabel}
                              </span>
                            )}
                            <HairlineTextarea
                              label={revCopy.addPostscriptAction}
                              rows={3}
                              maxLength={1500}
                              required
                              value={postscriptText}
                              onChange={(e) => setPostscriptText(e.target.value)}
                              placeholder={p4.readerPostscriptPlaceholder}
                            />
                            <div className="flex justify-end gap-2">
                              <PaperButton
                                variant="secondary"
                                type="button"
                                onClick={() => {
                                  setPostscriptReplyTarget(null);
                                  setOpenPostscriptComposerRef(null);
                                }}
                              >
                                {p4.composerCloseAction}
                              </PaperButton>
                              <PaperButton
                                variant="primary"
                                type="submit"
                                busy={postscriptBusy}
                                disabled={
                                  postscriptCooldownSeconds > 0 ||
                                  postscriptText.trim().length === 0
                                }
                              >
                                {postscriptCooldownSeconds > 0
                                  ? `${p4.readerPostscriptSubmit} (${postscriptCooldownSeconds}s)`
                                  : p4.readerPostscriptSubmit}
                              </PaperButton>
                            </div>
                          </form>
                        ) : null}
                      </div>
                    );

                    return (
                      <article
                        key={review.reviewRef}
                        id={`review-${review.reviewRef}`}
                        data-review-id={review.reviewRef}
                        data-focused-review={isFocused ? "true" : undefined}
                        className={`grid scroll-mt-[calc(var(--shell-total-h)+1.5rem)] grid-cols-1 items-start gap-3 py-6 transition-colors duration-[220ms] sm:grid-cols-[148px_minmax(0,1fr)] sm:gap-6 ${
                          isFocused
                            ? "-mx-4 border-l-2 border-l-[var(--accent-vermilion)] bg-[var(--bg-whisper)] px-4"
                            : ""
                        }`}
                      >
                        <div className="flex flex-col gap-1.5 sm:border-r sm:border-[var(--border-hair)] sm:pr-4">
                          <div className="flex items-start gap-1.5 font-[family-name:var(--font-display-serif)] text-[0.96rem] font-medium text-[var(--ink-primary)] [overflow-wrap:anywhere]">
                            <svg
                              aria-hidden="true"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.35"
                              strokeLinecap="square"
                              strokeLinejoin="miter"
                              className={`mt-[3.5px] h-[13px] w-[13px] shrink-0 ${
                                review.passVote === "fail"
                                  ? "text-[var(--ink-muted)]"
                                  : "text-[var(--accent-vermilion-ink)]"
                              }`}
                            >
                              <path d="M13 3C10 3.2 7 5.2 5.2 8.6L3.5 13l4.4-1.7C11.3 9.5 13.3 6.5 13.5 3.5Z" />
                              <path d="M3.5 13L10 6.5" />
                            </svg>
                            <PublicSignature
                              name={review.judgeDisplayName}
                              publicProfile={review.publicProfile}
                              profileSlug={projectedProfileSlug(review.judgeAuthorLink)}
                              nameClassName="text-[var(--ink-primary)]"
                            />
                          </div>
                          <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
                            {review.netWordCount} 字 · {review.publishedDateLabel}
                          </p>
                          {enablePassTicket &&
                          (review.passVote === "pass" || review.passVote === "fail") ? (
                            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                              {review.passVote === "pass"
                                ? revCopy.votePass
                                : `× ${revCopy.voteFail}`}
                            </span>
                          ) : null}
                        </div>
                        {reviewProse}
                      </article>
                    );
                  })}
                </div>
              )}

              {/* Tea Room / General Reviews (when present on active track) */}
              {teaRoomReviews.length > 0 ? (
                <section className="mt-6 border-t border-[var(--border-hair)] pt-6">
                  <h3 className="m-0 mb-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
                    {p4.teaRoomHeading}
                  </h3>
                  <div className="flex flex-col gap-4">
                    {teaRoomReviews.map((review) => (
                      <article
                        key={review.reviewRef}
                        id={`review-${review.reviewRef}`}
                        className="py-4 first:pt-1"
                      >
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                          <span className="text-[var(--ink-secondary)]">
                            <PublicSignature
                              name={review.judgeDisplayName}
                              publicProfile={review.publicProfile}
                            />
                          </span>
                          {revisionActions(review, null)}
                          <span className="font-[family-name:var(--font-mono)] text-[var(--ink-muted)] tabular-nums">
                            {review.publishedDateLabel}
                          </span>
                        </div>
                        <div
                          data-reading-prose="true"
                          className="ps-prose mt-1 inline-block w-fit max-w-[92%] border-l-2 border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-4 py-3 font-[family-name:var(--font-body-serif)] text-[0.94rem] leading-[1.85] text-[var(--ink-secondary)]"
                          dangerouslySetInnerHTML={{ __html: review.bodyHtml }}
                        />
                        {teaRoomDetails(review)}
                      </article>
                    ))}
                  </div>
                </section>
              ) : null}
            </WorkHoverPreviewScope>
          )}
        </section>
      </div>

      {/* Side-by-Side Original Work Drawer (`[并读原文 ◫]`) */}
      <PaperDrawer
        open={originalDrawerOpen}
        onClose={() => setOriginalDrawerOpen(false)}
        title={
          currentOriginalData?.title
            ? `《${currentOriginalData.title}》`
            : p4.readerParallelOriginalAction
        }
        side="right"
      >
        <div className="flex flex-col gap-4">
          {originalLoading ? (
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {p4.composerReadOriginalLoading}
            </p>
          ) : currentOriginalData?.excerpt ? (
            <p
              data-reading-prose="true"
              className="m-0 whitespace-pre-wrap font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.9] text-[var(--ink-primary)]"
            >
              {currentOriginalData.excerpt}
            </p>
          ) : (
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {p4.composerReadOriginalEmpty}
            </p>
          )}

          {activeWorkSlug ? (
            <Link
              href={`/works/${encodeURIComponent(activeWorkSlug)}`}
              className="inline-flex min-h-[44px] w-fit items-center border border-[var(--border-control)] bg-[var(--bg-sheet)] px-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] no-underline hover:border-[var(--accent-vermilion)]"
            >
              {p4.openFullWorkLink}
            </Link>
          ) : null}
        </div>
      </PaperDrawer>
    </div>
  );
}
