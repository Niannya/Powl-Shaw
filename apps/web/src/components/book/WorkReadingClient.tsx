"use client";

import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
/**
 * Refactoring UI Constraint Brief (`04 §3.2`, `D74`, `D75`):
 * - Primary content: Staggered `<BookTitleBlock />` + isolated `.work-skin-canvas` literary prose folio.
 * - Secondary content: Multi-chapter nav, BGM epigraph, optional read-only `[查看装帧源码]` drawer, 4-way intertextual backlinks, adjacent volume micro-nav.
 * - Tertiary content: Update stamp, color-policy standard-paper notice, single-layer comments, colophon.
 * - Tokens: `--bg-sheet`, `--bg-whisper`, `--ink-primary/secondary/muted`, `--accent-vermilion-ink`, `--ws-*` 7 work-scoped vars.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import {
  extractCustomCssArtistNote,
  type PrivateWorkViewerStateDto,
  type WorkReadingViewDto,
  type WorkTypographyConfigDto,
} from "@powlshaw/contracts";
import { formatSiteCopy } from "@/config/site-copy";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";
import {
  Fleuron,
  Icon,
  MarginBubbleDrop,
  PaperButton,
  PaperDialog,
  PaperDrawer,
  StatusNotice,
} from "@/components/primitives";
import { createSalonPostAction } from "@/app/(editorial)/salon/actions";
import { mapSalonError } from "@/components/salon/SalonComposer";
import { PublicSignature, projectedProfileSlug } from "@/components/editorial/PublicSignature";
import { BubbleNotesDrawer } from "@/components/reading/BubbleNotesDrawer";
import { ExcerptShareDialog, type ExcerptShareSeed } from "@/components/reading/ExcerptShareDialog";
import { SelectionFloatBar } from "@/components/reading/SelectionFloatBar";
import { syncClientAccountScope, useAuthCookie } from "@/lib/ui/auth-cookie";
import { useRegisterBookShellOverrides } from "@/lib/ui/book-shell-context";
import { useOfflineReadingSync } from "@/lib/ui/use-offline-reading-sync";
import {
  applyBubbleQuoteHighlights,
  clearBubbleQuoteHighlights,
  rebindChapterBubbles,
  type CapturedProseSelection,
  type CapturedSelectionAnchor,
} from "@/lib/ui/bubble-anchors";
import {
  setGlobalStandardPaper,
  setWorkStandardPaperOverride,
  useReaderPrefs,
} from "@/lib/ui/reader-prefs";
import { BookTitleBlock } from "./BookTitleBlock";
import { LongGalleryViewer } from "./LongGalleryViewer";
import { PdfSpreadViewer } from "./PdfSpreadViewer";
import { WorkBacklinksBar } from "./WorkBacklinksBar";
import { WorkCommentsSection } from "./WorkCommentsSection";

const FONT_CSS_MAP: Readonly<Record<WorkTypographyConfigDto["bodyFont"], string>> = {
  genryumin: '"GenRyuMin", "Noto Serif SC", serif',
  source_han_serif: '"Noto Serif SC", "Source Han Serif SC", serif',
  lxgw_wenkai: '"Zhuque Fangsong", "STFangsong", "FangSong", serif',
  newsreader: '"Newsreader", Georgia, serif',
  jetbrains_mono: '"JetBrains Mono", ui-monospace, monospace',
};

const MEASURE_CSS_MAP: Readonly<Record<WorkTypographyConfigDto["measureWidth"], string>> = {
  narrow_32: "min(100%, 32em)",
  standard_40: "min(100%, clamp(32em, 40em, 720px))",
  wide_44: "min(100%, 44em)",
};

export interface WorkReadingClientProps {
  view: WorkReadingViewDto;
  /** True only for publicly readable, signed original works (`08 §3.2`, `D75`). */
  canQuoteToPublicNotes?: boolean;
  /** Staff/author direct edit link rendered beside the bindery basket button at work footer. */
  editWorkHref?: string | null;
  /** True when the rendered work or active chapter is member-restricted (`P1-08`). */
  isMemberRestrictedWork?: boolean;
  /** Opaque per-account client storage scope when signed in. */
  viewerAccountScope?: string | null;
}

function useWorkViewerState(
  workSlug: string,
  chapterSlug: string | null,
  viewerAccountScope: string | null,
  isLoggedIn: boolean,
) {
  const target = useMemo(
    () => ({ workSlug, chapterSlug, viewerAccountScope, isLoggedIn }),
    [workSlug, chapterSlug, viewerAccountScope, isLoggedIn],
  );
  const [viewer, setViewer] = useState<{
    target: typeof target;
    data: PrivateWorkViewerStateDto;
  } | null>(null);
  const active = useRef<{
    target: typeof target;
    request?: AbortController;
  } | null>(null);
  useLayoutEffect(() => {
    const owner: NonNullable<typeof active.current> = { target };
    active.current = owner;
    return () => {
      active.current = null;
      owner.request?.abort();
    };
  }, [target]);

  const refreshWorkViewerState = useCallback(async () => {
    // A mutation from the previous chapter can finish after navigation.
    const owner = active.current;
    if (!target.isLoggedIn || owner?.target !== target) return;
    owner.request?.abort();
    const controller = new AbortController();
    owner.request = controller;
    const { signal } = controller;
    const query = target.chapterSlug
      ? `?chapterSlug=${encodeURIComponent(target.chapterSlug)}`
      : "";
    const url = `/api/private/work-state/${encodeURIComponent(target.workSlug)}${query}`;
    return fetch(url, { signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok || signal.aborted) return;
        const data = (await res.json()) as PrivateWorkViewerStateDto;
        if (data && !signal.aborted) setViewer({ target, data });
      })
      .catch((error) => {
        if (!signal.aborted) throw error;
      });
  }, [target]);

  useEffect(() => {
    void refreshWorkViewerState().catch(() => {
      // Preserve the initial view when offline.
    });
  }, [refreshWorkViewerState]);

  return {
    effectiveViewerState: viewer?.target === target ? viewer.data : null,
    refreshWorkViewerState,
    viewerKey: JSON.stringify(target),
  };
}

export function WorkReadingClient({
  view,
  canQuoteToPublicNotes = false,
  editWorkHref = null,
  isMemberRestrictedWork = false,
  viewerAccountScope = null,
}: Readonly<WorkReadingClientProps>) {
  const catalog = useSiteCopy();

  const workCopy = catalog.pages.work;
  const p2Work = useExtraCopy("p2").work;
  const p5Reading = useExtraCopy("p5").reading;
  const p6Copy = useExtraCopy("p6");
  const p6Work = p6Copy.work;
  const p6Salon = p6Copy.salon;
  const readerBar = catalog.chrome.readerBar;

  const isLoggedIn = useAuthCookie();
  const { effectiveStandardPaper, globalStandardPaper } = useReaderPrefs(view.work.slug);

  const [tocOpen, setTocOpen] = useState<boolean>(false);
  const [skinSourceOpen, setSkinSourceOpen] = useState<boolean>(false);
  const [copiedCss, setCopiedCss] = useState<boolean>(false);
  const [bgmExpanded, setBgmExpanded] = useState<boolean>(false);
  // Track 1 single-work margin bubbles (`07 §3.1`, `D12`): strictly default OFF, never rendered for guests.
  const [workBubblesEnabled, setWorkBubblesEnabled] = useState<boolean>(false);
  const [workNotesOpen, setWorkNotesOpen] = useState<boolean>(false);
  const [focusedBubbleParagraph, setFocusedBubbleParagraph] = useState<number | null>(null);
  const [pendingWorkAnchor, setPendingWorkAnchor] = useState<CapturedSelectionAnchor | null>(null);
  const [workComposeMode, setWorkComposeMode] = useState<"quote" | "chapter_note">("quote");
  const [savingQuickPrivate, setSavingQuickPrivate] = useState<boolean>(false);
  const [quickPrivateNotice, setQuickPrivateNotice] = useState<{
    readonly variant: "success" | "error";
    readonly text: string;
  } | null>(null);
  const quickNoticeTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (quickNoticeTimerRef.current !== null) {
        window.clearTimeout(quickNoticeTimerRef.current);
      }
    };
  }, []);
  const [pendingNotesSelection, setPendingNotesSelection] = useState<CapturedProseSelection | null>(
    null,
  );
  const [notesComment, setNotesComment] = useState<string>("");
  const [notesAuthorSlug, setNotesAuthorSlug] = useState<string>("");
  const [submittingNoteQuote, setSubmittingNoteQuote] = useState<boolean>(false);
  const [noteQuoteError, setNoteQuoteError] = useState<string | null>(null);
  const [noteQuoteSuccess, setNoteQuoteSuccess] = useState<boolean>(false);
  const [workDropHosts, setWorkDropHosts] = useState<
    readonly {
      readonly paragraphIndex: number;
      readonly host: HTMLSpanElement;
      readonly count: number;
    }[]
  >([]);
  const [workReboundMap, setWorkReboundMap] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const proseRef = useRef<HTMLDivElement | null>(null);
  const [excerptShareSeed, setExcerptShareSeed] = useState<ExcerptShareSeed | null>(null);
  const [latchedSelection, setLatchedSelection] = useState<CapturedProseSelection | null>(null);
  const [selectionClearSeq, setSelectionClearSeq] = useState(0);

  const chapterSlugParam = view.currentChapter?.slug ?? null;

  useEffect(() => {
    if (viewerAccountScope) syncClientAccountScope(viewerAccountScope);
  }, [viewerAccountScope]);

  // The table of contents lists headings too; chapters are its distinct slugs, in order.
  const chapterOrder = chapterSlugParam
    ? [...new Set(view.toc.map((item) => item.chapterSlug).filter(Boolean))].indexOf(
        chapterSlugParam,
      )
    : -1;

  const { bylines } = view;
  const authorLabel =
    bylines.kind === "signed"
      ? bylines.authors.map((author) => author.displayName).join(" · ")
      : bylines.stageAliasCode;
  const canSharePublicly = canQuoteToPublicNotes && bylines.kind === "signed";

  const offlinePayload = useMemo(() => {
    const html = view.reading.contentHtml;
    if (!html || html.trim().length === 0) return null;
    if (isMemberRestrictedWork && !viewerAccountScope) return null;
    const href = chapterSlugParam
      ? `/works/${encodeURIComponent(view.work.slug)}/${encodeURIComponent(chapterSlugParam)}`
      : `/works/${encodeURIComponent(view.work.slug)}`;
    return {
      key: chapterSlugParam
        ? `work:${view.work.slug}:${chapterSlugParam}`
        : `work:${view.work.slug}`,
      kind: "work" as const,
      accessScope: isMemberRestrictedWork ? ("member" as const) : ("public" as const),
      ownerScope: isMemberRestrictedWork ? viewerAccountScope : null,
      title: view.work.title,
      subtitle: view.currentChapter?.title ?? null,
      authorLabel,
      href,
      wordCount: view.work.wordCount,
      ...(chapterOrder >= 0 ? { chapterOrder } : {}),
      contentHtml: html,
      paragraphMode: view.typography.indentMode,
    };
  }, [
    chapterOrder,
    chapterSlugParam,
    isMemberRestrictedWork,
    authorLabel,
    view.currentChapter?.title,
    view.reading.contentHtml,
    view.typography.indentMode,
    view.work.slug,
    view.work.title,
    view.work.wordCount,
    viewerAccountScope,
  ]);
  const offlineSaveSlot = useOfflineReadingSync(offlinePayload);

  const { effectiveViewerState, refreshWorkViewerState, viewerKey } = useWorkViewerState(
    view.work.slug,
    chapterSlugParam,
    viewerAccountScope,
    isLoggedIn,
  );
  const workBubbles = useMemo(
    () => effectiveViewerState?.bubbles ?? [],
    [effectiveViewerState?.bubbles],
  );
  const workCoReaderOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const bubble of workBubbles) {
      counts.set(bubble.displayName, (counts.get(bubble.displayName) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([displayName, count]) => ({ displayName, count }))
      .sort((a, b) => b.count - a.count || a.displayName.localeCompare(b.displayName));
  }, [workBubbles]);

  const openExcerptShareFromText = useCallback(
    (quoteText: string, note?: Pick<ExcerptShareSeed, "noteText" | "noteAuthor" | "dateLabel">) => {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const publicUrl = canSharePublicly
        ? `${origin}/works/${encodeURIComponent(view.work.slug)}`
        : null;
      setExcerptShareSeed({
        quoteText,
        sourceTitle: view.work.title,
        sourceAuthor: authorLabel,
        chapterTitle: view.currentChapter?.title ?? null,
        sourceKind: "work",
        publicUrlLabel: publicUrl,
        ...note,
        dateLabel: note?.dateLabel ?? new Date().toISOString().slice(0, 10),
      });
    },
    [canSharePublicly, authorLabel, view.currentChapter?.title, view.work.slug, view.work.title],
  );

  // Register Track 1 bubbles toggle, title, TOC & contextual share in `(book)` eyebrow (`07 §3.1`, guest = zero bubble toggle)
  const bookShellOverrides = useMemo(() => {
    const backHref = chapterSlugParam
      ? `/works/${encodeURIComponent(view.work.slug)}`
      : (view.backlinks.volume?.href ?? "/home");
    const bubbleToggleLabel = workBubblesEnabled
      ? p5Reading.workBubblesToggleOn
      : p5Reading.workBubblesToggleOff;
    const centerTitle = view.currentChapter
      ? `${view.work.title} · ${view.currentChapter.title}`
      : view.work.title;
    return {
      mode: "work" as const,
      showStandardPaper: true,
      backHref,
      centerTitle,
      ...(view.toc.length > 0
        ? {
            tocTrigger: {
              label: readerBar.toc,
              pressed: tocOpen,
              onClick: () => setTocOpen(true),
            },
          }
        : {}),
      ...(isLoggedIn
        ? {
            bubblesToggle: {
              label: bubbleToggleLabel,
              pressed: workBubblesEnabled,
              onClick: () => setWorkBubblesEnabled((prev) => !prev),
            },
          }
        : {}),
      ...(isLoggedIn
        ? {
            notesTrigger: {
              label: `${p5Reading.quoteDrawerTabLabel} (${workBubbles.filter((b) => !b.isChapterNote).length})`,
              compactLabel: p5Reading.quoteDrawerTabLabel,
              onClick: () => {
                setFocusedBubbleParagraph(null);
                setWorkComposeMode("quote");
                setWorkNotesOpen(true);
              },
            },
          }
        : {}),
      ...(offlineSaveSlot ? { offlineSave: offlineSaveSlot } : {}),
      ...(latchedSelection
        ? {
            quickShareAction: {
              label: p5Reading.quickSelectionOpenAction,
              compactLabel: p5Reading.shareCardActionShort,
              onClick: () => {
                const quote = latchedSelection.quoteText;
                setLatchedSelection(null);
                setSelectionClearSeq((n) => n + 1);
                openExcerptShareFromText(quote);
              },
            },
          }
        : {}),
    };
  }, [
    chapterSlugParam,
    isLoggedIn,
    latchedSelection,
    offlineSaveSlot,
    openExcerptShareFromText,
    p5Reading.quickSelectionOpenAction,
    p5Reading.quoteDrawerTabLabel,
    p5Reading.shareCardActionShort,
    p5Reading.workBubblesToggleOff,
    p5Reading.workBubblesToggleOn,
    readerBar.toc,
    tocOpen,
    view.backlinks.volume?.href,
    view.currentChapter,
    view.toc.length,
    view.work.slug,
    view.work.title,
    workBubbles,
    workBubblesEnabled,
  ]);
  useRegisterBookShellOverrides(bookShellOverrides);

  // Rebind Track 1 single-work margin bubbles & mount `20px` droplets ONLY when logged in AND toggled ON
  useEffect(() => {
    const proseEl = proseRef.current;
    if (!proseEl) return;

    let cancelled = false;
    const hosts: {
      readonly paragraphIndex: number;
      readonly host: HTMLSpanElement;
      readonly count: number;
    }[] = [];

    const existingHosts = proseEl.querySelectorAll<HTMLElement>('[data-bubble-ui="true"]');
    existingHosts.forEach((node) => node.remove());

    if (!isLoggedIn || !workBubblesEnabled) {
      clearBubbleQuoteHighlights();
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const rebound = rebindChapterBubbles(proseEl, workBubbles);
      const nextMap = new Map<string, number>();
      for (const entry of rebound.anchored) {
        nextMap.set(entry.bubble.bubbleRef, entry.paragraphIndex);
      }
      setWorkReboundMap(nextMap);
      const activeBubbleRef =
        focusedBubbleParagraph !== null
          ? (rebound.byParagraph.get(focusedBubbleParagraph)?.[0]?.bubble.bubbleRef ?? null)
          : null;
      applyBubbleQuoteHighlights(rebound, activeBubbleRef);

      for (const [paragraphIndex, items] of rebound.byParagraph.entries()) {
        const paraEl = rebound.paragraphs[paragraphIndex];
        if (!paraEl || items.length === 0) continue;
        const host = document.createElement("span");
        host.setAttribute("data-bubble-ui", "true");
        host.className = "inline-flex align-middle ml-1";
        paraEl.appendChild(host);
        hosts.push({ paragraphIndex, host, count: items.length });
      }
      setWorkDropHosts([...hosts]);
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frameId);
      clearBubbleQuoteHighlights();
      for (const entry of hosts) {
        entry.host.remove();
      }
    };
  }, [
    focusedBubbleParagraph,
    isLoggedIn,
    view.reading.contentHtml,
    workBubbles,
    workBubblesEnabled,
  ]);

  const workBubbleTargetType = chapterSlugParam ? "work_chapter" : "work";
  const workBubbleTargetRef = chapterSlugParam
    ? `${view.work.slug}:${chapterSlugParam}`
    : view.work.slug;

  const canTransferHighlightToNotes = isLoggedIn && canSharePublicly;

  const currentChapterIndex = useMemo(() => {
    if (!view.currentChapter) return undefined;
    const chapterItems = view.toc.filter((item) => item.chapterSlug !== null);
    const idx = chapterItems.findIndex((item) => item.chapterSlug === view.currentChapter?.slug);
    return idx >= 0 ? idx + 1 : 1;
  }, [view.currentChapter, view.toc]);

  const handleSubmitQuoteToNotes = async () => {
    if (!pendingNotesSelection || submittingNoteQuote || !canTransferHighlightToNotes) return;
    const trimmed = notesComment.trim().replace(/\/heimu\{([^}]+)\}/g, "%%$1%%");
    if (!trimmed) {
      setNoteQuoteError(p6Salon.errorInvalidInput);
      return;
    }
    setSubmittingNoteQuote(true);
    setNoteQuoteError(null);
    try {
      const res = await createSalonPostAction({
        channel: "notes",
        visibility: "public",
        bodyMarkdown: trimmed,
        authorSlug: notesAuthorSlug || null,
        quoteSource: {
          targetType: view.currentChapter ? "work_chapter" : "work",
          slug: view.work.slug,
          ...(view.currentChapter && currentChapterIndex
            ? { chapterIndex: currentChapterIndex }
            : {}),
          quoteText: pendingNotesSelection.quoteText.slice(0, 1000),
        },
      });
      if (!res.ok) {
        setNoteQuoteError(mapSalonError(res.code, res.retryAfterSeconds));
        return;
      }
      setNotesComment("");
      setNoteQuoteSuccess(true);
    } catch {
      setNoteQuoteError(p6Salon.errorOffline);
    } finally {
      setSubmittingNoteQuote(false);
    }
  };

  const handleQuickPrivateWorkBubble = async (anchor: CapturedSelectionAnchor) => {
    if (!isLoggedIn || savingQuickPrivate) return;
    setSavingQuickPrivate(true);
    setQuickPrivateNotice(null);
    if (quickNoticeTimerRef.current !== null) {
      window.clearTimeout(quickNoticeTimerRef.current);
      quickNoticeTimerRef.current = null;
    }
    try {
      const res = await fetch(`/api/reading/${encodeURIComponent(view.work.slug)}/bubbles`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetType: workBubbleTargetType,
          targetRef: workBubbleTargetRef,
          authorSlug: effectiveViewerState?.ownAuthors[0]?.slug ?? null,
          quoteExact: anchor.quoteExact,
          quotePrefix: anchor.quotePrefix,
          quoteSuffix: anchor.quoteSuffix,
          paragraphIndex: anchor.paragraphIndex,
          charOffsetStart: anchor.charOffsetStart,
          charOffsetEnd: anchor.charOffsetEnd,
          noteText: "",
          visibility: "private_self",
        }),
      });
      if (res.ok) {
        setQuickPrivateNotice({
          variant: "success",
          text: p5Reading.selectionPrivateSavedNotice,
        });
        quickNoticeTimerRef.current = window.setTimeout(() => {
          setQuickPrivateNotice(null);
          quickNoticeTimerRef.current = null;
        }, 4000);
        await refreshWorkViewerState();
      } else if (res.status === 429) {
        const errPayload = await res.json().catch(() => null);
        const seconds = parseRetryAfterSeconds(res, errPayload);
        const msg = formatRetryAfterMessage(seconds);
        setNoteQuoteError(msg);
        setQuickPrivateNotice({ variant: "error", text: msg });
      } else {
        setQuickPrivateNotice({
          variant: "error",
          text: catalog.errors.unexpectedErrorDescription,
        });
      }
    } catch {
      setQuickPrivateNotice({
        variant: "error",
        text: catalog.errors.serviceUnavailableDescription,
      });
    } finally {
      setSavingQuickPrivate(false);
    }
  };

  const parsedSkinSource = useMemo(() => {
    if (!view.rawCustomCssSource) return null;
    return extractCustomCssArtistNote(view.rawCustomCssSource);
  }, [view.rawCustomCssSource]);

  const pdfAttachment = useMemo(
    () => view.attachments.find((item) => item.kind === "pdf") ?? null,
    [view.attachments],
  );
  const galleryAttachments = useMemo(
    () => view.attachments.filter((item) => item.kind === "gallery_image"),
    [view.attachments],
  );

  const effectivePreset = effectiveStandardPaper ? "classic_book" : view.work.layoutPreset;
  const shouldInjectWorkskinCss = !effectiveStandardPaper && view.compiledScopedCss.length > 0;
  // Sol P0 #6: wrap author workskin CSS in lower-priority `@layer workskin` so unlayered system
  // components (`.ps-block-heimu`, `.ps-system-ui`, reading chrome) always win the cascade.
  const layeredWorkskinCss = useMemo(
    () => (shouldInjectWorkskinCss ? `@layer workskin {\n${view.compiledScopedCss}\n}` : ""),
    [shouldInjectWorkskinCss, view.compiledScopedCss],
  );
  const showColorPolicyNotice =
    !effectiveStandardPaper &&
    (view.colorSchemePolicy === "light_only" || view.colorSchemePolicy === "custom_only");

  // Sol P0 #6: ensure every `.ps-block-heimu` spoiler inside prose is keyboard focusable & ARIA-exposed
  useEffect(() => {
    const container = proseRef.current;
    if (!container) return;
    const nodes = container.querySelectorAll<HTMLElement>(".ps-block-heimu");
    nodes.forEach((node) => {
      if (!node.hasAttribute("tabindex")) node.setAttribute("tabindex", "0");
      if (!node.hasAttribute("role")) node.setAttribute("role", "button");
      const revealed = node.getAttribute("data-revealed") === "true";
      node.setAttribute("aria-pressed", revealed ? "true" : "false");
    });
  }, [view.reading.contentHtml]);

  const toggleHeimuElement = (heimu: HTMLElement) => {
    const next = heimu.getAttribute("data-revealed") !== "true";
    heimu.setAttribute("data-revealed", next ? "true" : "false");
    heimu.setAttribute("aria-pressed", next ? "true" : "false");
  };

  const canvasStyle = useMemo(() => {
    if (effectiveStandardPaper) {
      return undefined;
    }
    return {
      "--ws-display-font": FONT_CSS_MAP[view.typography.displayFont],
      "--ws-body-font": FONT_CSS_MAP[view.typography.bodyFont],
      maxWidth: MEASURE_CSS_MAP[view.typography.measureWidth],
    } as CSSProperties;
  }, [effectiveStandardPaper, view.typography]);

  const handleProseClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const heimu = target?.closest<HTMLElement>(".ps-block-heimu");
    if (heimu) {
      toggleHeimuElement(heimu);
    }
  };

  const handleProseKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target as HTMLElement | null;
    const heimu = target?.closest<HTMLElement>(".ps-block-heimu");
    if (heimu) {
      event.preventDefault();
      toggleHeimuElement(heimu);
    }
  };

  const handleCopySource = async () => {
    if (!view.rawCustomCssSource) return;
    try {
      await navigator.clipboard.writeText(view.rawCustomCssSource);
      setCopiedCss(true);
      window.setTimeout(() => setCopiedCss(false), 2000);
    } catch {
      // Ignore clipboard denials
    }
  };

  const authorLine =
    bylines.kind !== "signed" ? (
      <span className="font-[family-name:var(--font-mono)] text-[12px]">{authorLabel}</span>
    ) : bylines.authors.length === 0 ? null : (
      <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-1">
        {bylines.authors.map((au, idx) => (
          <span key={au.slug} className="inline-flex items-baseline gap-1">
            {idx > 0 ? <span aria-hidden="true">·</span> : null}
            {/* 每个合著者各自解析；只有服务端投影出合法 profileSlug 才链到账号主页 */}
            <PublicSignature
              name={au.displayName}
              profileSlug={projectedProfileSlug(au)}
              avatarUrl={
                "avatarUrl" in au && typeof au.avatarUrl === "string" ? au.avatarUrl : null
              }
              nameClassName="text-[var(--ink-secondary)]"
              linkClassName="text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
            />
          </span>
        ))}
      </span>
    );

  const motifTag = view.work.motifTag.trim();
  const kickerText =
    motifTag.length > 0 && motifTag !== view.work.title ? `破晓·${motifTag}` : "破晓";
  const hasSidenotes = view.reading.sidenotes.length > 0;
  const useAncientSidenotesGrid =
    !effectiveStandardPaper && (effectivePreset === "ancient_sidenotes" || hasSidenotes);

  return (
    <div className="flex flex-col">
      {/* Inject server-validated scoped CSS inside lower-priority `@layer workskin` ONLY when Standard Paper is OFF */}
      {layeredWorkskinCss ? <style>{layeredWorkskinCss}</style> : null}

      {/* Color Scheme Policy Notice (`light_only` / `custom_only`) + Dual-Layer Standard Paper Controls */}
      {showColorPolicyNotice || effectiveStandardPaper ? (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-2 border-y border-[var(--border-hair)] bg-[var(--bg-whisper)] px-3 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
          <span>
            {effectiveStandardPaper
              ? globalStandardPaper
                ? `${readerBar.standardPaper}（${p2Work.standardPaperScopeGlobal}）`
                : `${readerBar.standardPaper}（${p2Work.standardPaperScopeSingle}）`
              : view.colorSchemePolicy === "light_only"
                ? readerBar.lightOnlyNotice
                : readerBar.customOnlyNotice}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {!effectiveStandardPaper ? (
              <button
                type="button"
                onClick={() => setWorkStandardPaperOverride(view.work.slug, true)}
                className="min-h-[36px] cursor-pointer border-0 bg-transparent px-1 text-[var(--accent-vermilion-ink)] underline-offset-[0.2em] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
              >
                [ {p2Work.standardPaperScopeSingle} ]
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setWorkStandardPaperOverride(view.work.slug, false)}
                  className="min-h-[36px] cursor-pointer border-0 bg-transparent px-1 text-[var(--ink-primary)] underline-offset-[0.2em] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                >
                  [ {readerBar.originalSkin} ]
                </button>
                <button
                  type="button"
                  onClick={() => setGlobalStandardPaper(!globalStandardPaper)}
                  className="min-h-[36px] cursor-pointer border-0 bg-transparent px-1 text-[var(--ink-muted)] underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                >
                  [{" "}
                  {globalStandardPaper
                    ? p6Work.cancelGlobalStandardPaper
                    : p2Work.standardPaperScopeGlobal}{" "}
                  ]
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}

      {/* Staggered Editorial Book Title Block (`BookTitleBlock` + optional `motifTag`, zero D73 rule cards) */}
      <BreadcrumbBar
        hideBack
        items={[
          ...(view.backlinks.volume
            ? [
                {
                  label: view.backlinks.volume.title,
                  href: view.backlinks.volume.href,
                },
              ]
            : []),
          ...(view.currentChapter && chapterSlugParam
            ? [
                {
                  label: view.work.title,
                  href: "/works/" + encodeURIComponent(view.work.slug),
                },
                { label: view.currentChapter.title },
              ]
            : [{ label: view.work.title }]),
        ]}
      />
      <BookTitleBlock
        eyebrow={kickerText}
        motifTag={null}
        title={view.work.title}
        subtitleHook={view.work.subtitleHook || null}
        authorLine={authorLine}
        wordCount={view.work.wordCount}
        publishedDateLabel={view.publishedDateLabel}
      />

      {/* Multi-Chapter Header Strip */}
      {view.currentChapter ? (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-2 border-y border-[var(--border-hair)] py-2.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium">
          <span className="font-[family-name:var(--font-display-serif)] text-[1rem] text-[var(--ink-primary)]">
            {view.currentChapter.title}
          </span>
          <button
            type="button"
            onClick={() => setTocOpen(true)}
            className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border-0 bg-transparent px-1 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
          >
            <Icon name="list" size={14} />
            <span>[ {workCopy.chapterDirectory} ]</span>
          </button>
        </div>
      ) : null}

      {/* Isolated Work-Skin Canvas (`isolation: isolate; z-index: 0; overflow: clip; contain: layout paint`) */}
      <div className={useAncientSidenotesGrid ? "ps-ancient-layout-grid" : ""}>
        <div
          className="work-skin-canvas mx-auto w-full"
          data-layout-preset={effectivePreset}
          data-color-policy={effectiveStandardPaper ? "follow_site" : view.colorSchemePolicy}
          style={canvasStyle}
        >
          {/* Multimodal: Scriptless `pdf_spread` */}
          {effectivePreset === "pdf_spread" ? (
            pdfAttachment ? (
              <PdfSpreadViewer
                pdfUrl={`/api/media/works/${encodeURIComponent(view.work.slug)}/${encodeURIComponent(pdfAttachment.fileName)}`}
                fileName={pdfAttachment.fileName}
                declaredPageCount={pdfAttachment.pageCount}
              />
            ) : (
              <p className="my-4 border border-dashed border-[var(--border-control)] p-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {p2Work.pdfEmptyNotice}
              </p>
            )
          ) : null}

          {/* Multimodal: `long_gallery` */}
          {effectivePreset === "long_gallery" ? (
            <LongGalleryViewer workSlug={view.work.slug} images={galleryAttachments} />
          ) : null}

          {/* Primary Sanitized Work Prose Body */}
          {view.reading.contentHtml.trim().length > 0 ? (
            <div
              ref={proseRef}
              onClick={handleProseClick}
              onKeyDown={handleProseKeyDown}
              data-paragraph-mode={view.typography.indentMode}
              className="ps-prose ps-work-body"
              dangerouslySetInnerHTML={{ __html: view.reading.contentHtml }}
            />
          ) : null}
        </div>

        {/* Sidenotes Corridor (mounted sibling to `.work-skin-canvas` so `overflow: clip` never clips notes) */}
        {hasSidenotes ? (
          <aside
            aria-label={p2Work.sidenotesDrawerTitle}
            className="ps-sidenotes-corridor font-[family-name:var(--font-marginalia)] text-[var(--font-marginalia-size)] leading-[1.7] text-[var(--ink-secondary)]"
          >
            <h2 className="m-0 mb-3 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
              {p2Work.sidenotesDrawerTitle}
            </h2>
            <ol className="m-0 list-none space-y-3 p-0">
              {view.reading.sidenotes.map((note) => (
                <li key={note.id} id={`sidenote-${note.id}`} className="flex gap-2">
                  <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--accent-vermilion-ink)]">
                    [{note.label}]
                  </span>
                  <div
                    className="min-w-0 flex-1"
                    dangerouslySetInnerHTML={{ __html: note.contentHtml }}
                  />
                </li>
              ))}
            </ol>
          </aside>
        ) : null}
      </div>

      {/* Chapter End Fleuron + Update Stamp + BGM Micro-Box + Read-Only `[查看装帧源码]` Trigger */}
      <div className="mt-[var(--spacing-2)] flex flex-col items-center gap-4">
        <Fleuron variant={view.typography.fleuronStyle} />

        <div className="flex w-full flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hair)] pt-4">
          <div className="flex flex-wrap items-center gap-4">
            {view.updatedStampLabel ? (
              <span className="border border-[var(--accent-vermilion)] px-2 py-0.5 font-[family-name:var(--font-mono)] text-[12px] tracking-[0.06em] text-[var(--accent-vermilion-ink)]">
                {view.updatedStampLabel}
              </span>
            ) : null}

            {view.reading.bgm ? (
              <button
                type="button"
                aria-expanded={bgmExpanded}
                onClick={() => setBgmExpanded((prev) => !prev)}
                className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
              >
                <Icon name="music" size={14} />
                <span>
                  {workCopy.bgmBoxTrigger} · {view.reading.bgm.title}
                </span>
              </button>
            ) : null}
          </div>

          {/* D75 Strict Read-Only `[查看装帧源码]` Trigger: ONLY when `rawCustomCssSource !== null` */}
          {view.rawCustomCssSource !== null && parsedSkinSource ? (
            <button
              type="button"
              onClick={() => setSkinSourceOpen(true)}
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-transparent px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="code-2" size={14} />
              <span>[ {workCopy.viewSkinSourceAction} ]</span>
            </button>
          ) : null}
        </div>

        {/* Expanded BGM Accompaniment Micro-Box */}
        {bgmExpanded && view.reading.bgm ? (
          <div className="w-full border border-[var(--border-hair)] border-l-2 border-l-[var(--ink-primary)] bg-[var(--bg-whisper)] px-4 py-3">
            <p className="m-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] text-[var(--ink-primary)]">
              {view.reading.bgm.title}
              {view.reading.bgm.artist ? (
                <span className="ml-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  — {view.reading.bgm.artist}
                </span>
              ) : null}
            </p>
            {view.reading.bgm.lyricQuote ? (
              <p className="m-0 mt-1.5 font-[family-name:var(--font-marginalia)] text-[0.88rem] text-[var(--ink-secondary)]">
                「{view.reading.bgm.lyricQuote}」
              </p>
            ) : null}
          </div>
        ) : null}

        {/* Author Postscripts (when signed & non-empty) */}
        {bylines.kind === "signed" &&
        bylines.authors.some((a) => a.postscriptMarkdown.trim().length > 0) ? (
          <div className="w-full border-t border-[var(--border-hair)] pt-4">
            {bylines.authors
              .filter((a) => a.postscriptMarkdown.trim().length > 0)
              .map((au) => (
                <div key={au.slug} className="mb-3 last:mb-0">
                  <p className="m-0 mb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {formatSiteCopy(p6Work.authorPostscriptPrefixTemplate, {
                      name: au.displayName,
                    })}
                  </p>
                  <p className="m-0 font-[family-name:var(--font-marginalia)] text-[0.92rem] leading-[1.8] whitespace-pre-wrap text-[var(--ink-secondary)]">
                    {au.postscriptMarkdown}
                  </p>
                </div>
              ))}
          </div>
        ) : null}
      </div>

      {/* Multi-Chapter Footer Navigation */}
      {view.currentChapter ? (
        <nav
          aria-label={workCopy.chapterDirectory}
          className="mt-[var(--spacing-1)] flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hair)] pt-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium"
        >
          {view.currentChapter.prevChapterSlug ? (
            <Link
              href={`/works/${encodeURIComponent(view.work.slug)}/${encodeURIComponent(view.currentChapter.prevChapterSlug)}`}
              className="inline-flex min-h-[44px] items-center text-[var(--ink-primary)] no-underline hover:underline"
            >
              {workCopy.prevChapter}
            </Link>
          ) : (
            <span />
          )}

          <button
            type="button"
            onClick={() => setTocOpen(true)}
            className="inline-flex min-h-[44px] cursor-pointer items-center border-0 bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
          >
            [ {workCopy.chapterDirectory} ]
          </button>

          {view.currentChapter.nextChapterSlug ? (
            <Link
              href={`/works/${encodeURIComponent(view.work.slug)}/${encodeURIComponent(view.currentChapter.nextChapterSlug)}`}
              className="inline-flex min-h-[44px] items-center text-[var(--ink-primary)] no-underline hover:underline"
            >
              {workCopy.nextChapter}
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}

      {/* Four-Way Silent Intertextual Backlinks + Adjacent Volume Navigation & `✜ 随机串门` */}
      <WorkBacklinksBar
        key={viewerKey}
        workSlug={view.work.slug}
        backlinks={view.backlinks}
        adjacentNavigation={view.adjacentNavigation}
        markSummary={view.markSummary}
        viewerState={effectiveViewerState}
        isLoggedIn={isLoggedIn}
        editWorkHref={editWorkHref}
      />

      {/* End-of-Work Single-Layer Comments (`Tier-B WorkCommentsSection`) */}
      <div className="mt-[var(--spacing-2)]">
        <WorkCommentsSection
          workSlug={view.work.slug}
          initialComments={view.comments}
          viewerState={effectiveViewerState}
          isLoggedIn={isLoggedIn}
        />
      </div>

      {/* Track 1 Single-Work Margin Bubble Droplets, Selection Bar & Overlay Drawer (Logged-in ONLY, Default OFF) */}
      {isLoggedIn &&
        workBubblesEnabled &&
        workDropHosts.map((entry) =>
          createPortal(
            <MarginBubbleDrop
              key={entry.paragraphIndex}
              count={entry.count}
              active={workNotesOpen && focusedBubbleParagraph === entry.paragraphIndex}
              ariaLabel={formatSiteCopy(p6Work.bubbleCountLabelTemplate, {
                paragraph: formatSiteCopy(p5Reading.quoteParagraphLabelTemplate, {
                  paragraph: entry.paragraphIndex + 1,
                }),
                count: entry.count,
              })}
              onClick={() => {
                setFocusedBubbleParagraph(entry.paragraphIndex);
                setWorkComposeMode("quote");
                setWorkNotesOpen(true);
              }}
            />,
            entry.host,
          ),
        )}

      {view.reading.contentHtml.trim().length > 0 ? (
        <SelectionFloatBar
          proseRef={proseRef}
          enabled={true}
          suppressed={
            workNotesOpen ||
            excerptShareSeed !== null ||
            tocOpen ||
            skinSourceOpen ||
            pendingNotesSelection !== null
          }
          showBubbleActions={isLoggedIn && workBubblesEnabled}
          savingQuickPrivate={savingQuickPrivate}
          onCaptureChange={setLatchedSelection}
          clearSignal={selectionClearSeq}
          onDropBubble={
            isLoggedIn && workBubblesEnabled
              ? (anchor) => {
                  setPendingWorkAnchor(anchor);
                  setFocusedBubbleParagraph(anchor.paragraphIndex);
                  setWorkComposeMode("quote");
                  setWorkNotesOpen(true);
                }
              : undefined
          }
          onQuickPrivateSave={
            isLoggedIn && workBubblesEnabled
              ? (anchor) => void handleQuickPrivateWorkBubble(anchor)
              : undefined
          }
          onShareExcerpt={(selection) => openExcerptShareFromText(selection.quoteText)}
          onTransferToNotes={
            isLoggedIn && canTransferHighlightToNotes
              ? (selection) => {
                  setPendingNotesSelection(selection);
                  setNotesComment("");
                  setNoteQuoteError(null);
                  setNoteQuoteSuccess(false);
                }
              : undefined
          }
        />
      ) : null}

      {quickPrivateNotice ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 bottom-[max(1rem,calc(var(--app-bottom-nav-h,0px)+1rem),var(--safe-area-bottom))] left-4 z-40 mx-auto max-w-[30rem] bg-[var(--bg-sheet)] shadow-[var(--shadow-sheet-subtle)]"
        >
          <div className="flex items-start gap-2">
            <StatusNotice variant={quickPrivateNotice.variant} className="flex-1">
              {quickPrivateNotice.text}
            </StatusNotice>
            <button
              type="button"
              aria-label={catalog.chrome.nav.mobileDrawerClose}
              onClick={() => setQuickPrivateNotice(null)}
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        </div>
      ) : null}

      {isLoggedIn && workBubblesEnabled ? (
        <BubbleNotesDrawer
          open={workNotesOpen}
          onClose={() => setWorkNotesOpen(false)}
          title={p5Reading.workBubbleDrawerTitle}
          chapterNoteLabel={p5Reading.workChapterNoteLabel}
          apiSlug={view.work.slug}
          targetType={workBubbleTargetType}
          targetRef={workBubbleTargetRef}
          bubbles={workBubbles}
          reboundParagraphByBubbleRef={workReboundMap}
          coReaderOptions={workCoReaderOptions}
          ownAuthors={effectiveViewerState?.ownAuthors ?? []}
          canWrite={Boolean(effectiveViewerState)}
          focusedParagraphIndex={focusedBubbleParagraph}
          onClearFocusedParagraph={() => setFocusedBubbleParagraph(null)}
          pendingAnchor={pendingWorkAnchor}
          onClearPendingAnchor={() => setPendingWorkAnchor(null)}
          initialComposeMode={workComposeMode}
          onShareBubble={(bubble) =>
            openExcerptShareFromText(bubble.anchor.exact, {
              noteText: bubble.noteText || null,
              noteAuthor: bubble.displayName,
              dateLabel: bubble.createdDateLabel,
            })
          }
          onMutated={refreshWorkViewerState}
        />
      ) : null}

      <ExcerptShareDialog seed={excerptShareSeed} onClose={() => setExcerptShareSeed(null)} />

      {/* Public Work Highlight -> Salon NOTES Dialog (`08 §3.2`, `D75`) */}
      <PaperDialog
        open={pendingNotesSelection !== null}
        onClose={() => setPendingNotesSelection(null)}
        title={p6Salon.quoteToNotesDialogTitle}
      >
        {pendingNotesSelection ? (
          <div data-zone="salon" className="flex flex-col gap-4">
            <blockquote className="m-0 border-l-2 border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] px-3.5 py-2.5 font-[family-name:var(--font-marginalia)] text-[0.92rem] leading-[1.8] whitespace-pre-line text-[var(--ink-secondary)]">
              <p className="m-0">「{pendingNotesSelection.quoteText}」</p>
              <footer className="mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                《{view.work.title}》{view.currentChapter ? ` · ${view.currentChapter.title}` : ""}
              </footer>
            </blockquote>

            {noteQuoteSuccess ? (
              <div className="flex flex-col gap-3">
                <StatusNotice variant="success">{p6Salon.quoteToNotesSuccess}</StatusNotice>
                <div className="flex items-center justify-end gap-3">
                  <PaperButton variant="secondary" onClick={() => setPendingNotesSelection(null)}>
                    {p6Salon.cancelAction}
                  </PaperButton>
                  <Link
                    href="/salon/notes"
                    className="inline-flex min-h-[38px] items-center border border-[var(--zone-salon-accent)] px-3.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--zone-salon-ink)] no-underline hover:bg-[var(--bg-whisper)] [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    {p6Salon.quoteToNotesOpenLink}
                  </Link>
                </div>
              </div>
            ) : (
              <>
                <label className="flex flex-col gap-1.5">
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                    {p6Salon.quoteToNotesCommentLabel}
                  </span>
                  <textarea
                    value={notesComment}
                    onChange={(e) => setNotesComment(e.target.value)}
                    rows={3}
                    maxLength={4000}
                    placeholder={p6Salon.quoteToNotesCommentPlaceholder}
                    className="w-full resize-y border border-[var(--border-control)] bg-[var(--bg-page)] px-3 py-2 font-[family-name:var(--font-marginalia)] text-[0.94rem] leading-[1.8] text-[var(--ink-primary)] focus:border-[var(--zone-salon-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-control)] max-sm:text-[16px]"
                  />
                </label>

                {effectiveViewerState && effectiveViewerState.ownAuthors.length > 0 ? (
                  <label className="flex flex-col gap-1">
                    <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      {p6Salon.authorIdentityLabel}
                    </span>
                    <select
                      value={notesAuthorSlug}
                      onChange={(e) => setNotesAuthorSlug(e.target.value)}
                      className="h-[36px] border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] max-sm:text-[16px] [@media(pointer:coarse)]:h-[44px]"
                    >
                      <option value="">{p6Salon.authorIdentityAccount}</option>
                      {effectiveViewerState.ownAuthors.map((au) => (
                        <option key={au.slug} value={au.slug}>
                          {au.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {noteQuoteError ? (
                  <StatusNotice variant="error">{noteQuoteError}</StatusNotice>
                ) : null}

                <div className="flex items-center justify-end gap-2.5">
                  <PaperButton variant="secondary" onClick={() => setPendingNotesSelection(null)}>
                    {p6Salon.cancelAction}
                  </PaperButton>
                  <button
                    type="button"
                    disabled={submittingNoteQuote}
                    onClick={() => void handleSubmitQuoteToNotes()}
                    className="inline-flex min-h-[38px] cursor-pointer items-center border border-[var(--zone-salon-accent)] bg-transparent px-4 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--zone-salon-ink)] hover:bg-[var(--bg-whisper)] disabled:cursor-not-allowed disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    {submittingNoteQuote
                      ? p6Salon.submittingAction
                      : p6Salon.quoteToNotesSubmitAction}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : null}
      </PaperDialog>

      {/* Chapter TOC Overlay Drawer */}
      <PaperDrawer
        open={tocOpen}
        onClose={() => setTocOpen(false)}
        title={p2Work.tocDrawerTitle}
        side="left"
        widthClass="w-[min(82dvw,320px)] sm:w-[clamp(264px,38dvw,320px)] lg:w-[320px]"
      >
        <ol className="m-0 list-none space-y-1 p-0">
          {view.toc.map((item, idx) => {
            const href = item.chapterSlug
              ? `/works/${encodeURIComponent(view.work.slug)}/${encodeURIComponent(item.chapterSlug)}`
              : `#${item.id}`;
            const active =
              item.chapterSlug !== null && item.chapterSlug === view.currentChapter?.slug;
            return (
              <li key={item.id}>
                <Link
                  href={href}
                  onClick={() => setTocOpen(false)}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-h-[44px] items-baseline justify-between gap-2 px-2.5 py-2 text-[var(--ink-primary)] no-underline ${
                    active
                      ? "border-l-2 border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] font-medium"
                      : "hover:bg-[var(--bg-whisper)]"
                  }`}
                >
                  <span className="font-[family-name:var(--font-display-serif)] text-[0.94rem]">
                    <span className="mr-2 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                    {item.title}
                  </span>
                  {item.wordCount !== null ? (
                    <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {item.wordCount.toLocaleString("en-US")}
                    </span>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ol>
      </PaperDrawer>

      {/* Read-Only `[查看装帧源码]` Drawer with Taper-Style Extracted Artist Note (`D75`) */}
      {view.rawCustomCssSource !== null && parsedSkinSource ? (
        <PaperDrawer
          open={skinSourceOpen}
          onClose={() => setSkinSourceOpen(false)}
          title={workCopy.viewSkinSourceTitle}
          side="right"
          widthClass="w-[min(82dvw,320px)] sm:w-[clamp(264px,38dvw,320px)] lg:w-[320px]"
        >
          <div className="flex flex-col gap-4">
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-muted)]">
              {p2Work.skinSourceReadonlyHint}
            </p>

            {parsedSkinSource.artistNote ? (
              <div className="border-l-2 border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] px-3.5 py-3">
                <p className="m-0 mb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--accent-vermilion-ink)]">
                  {workCopy.skinArtistNoteHeading}
                </p>
                <p className="m-0 font-[family-name:var(--font-marginalia)] text-[0.92rem] leading-[1.75] whitespace-pre-wrap text-[var(--ink-primary)]">
                  {parsedSkinSource.artistNote}
                </p>
              </div>
            ) : null}

            <div className="flex items-center justify-end">
              <PaperButton variant="secondary" onClick={() => void handleCopySource()}>
                {copiedCss ? p2Work.skinSourceCopied : p2Work.skinSourceCopyAction}
              </PaperButton>
            </div>

            <pre className="m-0 max-h-[60vh] overflow-auto border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3 font-[family-name:var(--font-mono)] text-[12px] leading-[1.6] text-[var(--ink-primary)]">
              <code>{parsedSkinSource.cssBody || view.rawCustomCssSource}</code>
            </pre>
          </div>
        </PaperDrawer>
      ) : null}
    </div>
  );
}
