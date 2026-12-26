"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BinderyDock } from "@/components/bindery/BinderyDock";
import { BackToTopButton } from "@/components/editorial/BackToTopButton";
import { Colophon } from "@/components/editorial/Colophon";
import { BrandMark } from "@/components/primitives/BrandMark";
import { DayNightToggle } from "@/components/primitives/DayNightToggle";
import { Icon } from "@/components/primitives/Icon";
import { PaperSchemePopover } from "@/components/primitives/PaperSchemePopover";
import { ReadingFontPicker } from "@/components/primitives/ReadingFontPicker";
import { PaperDrawer } from "@/components/primitives/overlays";
import {
  applyPaperToDom,
  applyReadingDayPaperToDom,
  applyReadingLeadingToDom,
  applyReadingNightPaperToDom,
  READING_DAY_PAPER_OPTIONS,
  READING_LEADING_OPTIONS,
  READING_NIGHT_PAPER_OPTIONS,
  selectEffectiveTheme,
  useAppearanceState,
  V6_PAPERS,
  type ReadingDayPaperKey,
  type ReadingNightPaperKey,
} from "@/lib/ui/appearance";
import { BookShellControlsProvider, useBookShellOverrides } from "@/lib/ui/book-shell-context";
import { useClientPathname } from "@/lib/ui/client-pathname";
import { popPreviousInAppUrl } from "@/lib/ui/nav-history";
import {
  FONT_SIZE_STEPS_PX,
  setGlobalStandardPaper,
  setWorkStandardPaperOverride,
  useReaderPrefs,
  writeFontStep,
} from "@/lib/ui/reader-prefs";
import { useRoutePopoverCleanup } from "@/lib/ui/view-transition";

function extractWorkSlugFromPathname(pathname: string): string | null {
  const match = /^\/works\/([^/]+)/.exec(pathname);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

const BOOK_HEADER_HIDDEN_KEY = "ps_book_header_hidden";
const headerHiddenListeners = new Set<() => void>();
const noopSubscribe = () => () => {};

function getSupportsAnchorClient(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("position-area: block-end") &&
    CSS.supports("anchor-name: --a")
  );
}

function getSupportsAnchorServer(): boolean {
  return false;
}

function readHeaderHidden(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(BOOK_HEADER_HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

function getServerHeaderHidden(): boolean {
  return false;
}

function subscribeHeaderHidden(onStoreChange: () => void): () => void {
  headerHiddenListeners.add(onStoreChange);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === BOOK_HEADER_HIDDEN_KEY) onStoreChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    headerHiddenListeners.delete(onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

function writeHeaderHidden(hidden: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (hidden) {
      window.localStorage.setItem(BOOK_HEADER_HIDDEN_KEY, "1");
    } else {
      window.localStorage.removeItem(BOOK_HEADER_HIDDEN_KEY);
    }
  } catch {
    // Ignore storage restriction
  }
  for (const listener of headerHiddenListeners) listener();
}

function useBookScroll(pinnedHidden: boolean, keepVisible: boolean) {
  const [retracted, setRetracted] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const lastScrollYRef = useRef(0);
  const upwardDeltaRef = useRef(0);

  // Read the latest focus and drawer state even when it changes mid-frame.
  const measure = useEffectEvent(() => {
    const y = window.scrollY;
    const vh = window.innerHeight || 800;
    const docH = Math.max(1, document.documentElement.scrollHeight - vh);
    const hasOpenPopover = Boolean(
      document.querySelector("[popover]:popover-open:not([data-selection-float-bar])"),
    );
    setScrollProgress(Math.min(1, Math.max(0, y / docH)));
    const delta = y - lastScrollYRef.current;
    lastScrollYRef.current = y;

    if (pinnedHidden) {
      upwardDeltaRef.current = 0;
      return;
    }
    if (keepVisible || hasOpenPopover || y <= vh) {
      upwardDeltaRef.current = 0;
      setRetracted(false);
      return;
    }
    if (delta > 4) {
      upwardDeltaRef.current = 0;
      setRetracted(true);
    } else if (delta < 0) {
      upwardDeltaRef.current += -delta;
      if (upwardDeltaRef.current >= 48) {
        setRetracted(false);
        upwardDeltaRef.current = 0;
      }
    }
  });

  useEffect(() => {
    let frame: number | undefined;
    const onScroll = () => {
      frame ??= window.requestAnimationFrame(() => {
        frame = undefined;
        measure();
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, []);

  return { retracted, setRetracted, scrollProgress };
}

export interface BookShellFrameProps {
  children: ReactNode;
}

/**
 * V6 `(book)` Immersive Inner-Book Shell (`00 §4.2`, `02 §2.1–2.2`, `07 §3.3`, `D74`):
 * - Strictly scoped to `/works/[slug]*` and `/reading/[slug]/[chapter]`.
 * - 3-tier progressive responsive bar with zero duplication between bar and drawer/popover:
 *   - Mobile (`< 640px`): `[ ← ]` + optional TOC | title | priority slot + `[ ⋯ ]` + standalone compact hide button (`^`).
 *   - Small Web (`640–1023px`): Brand + `[ ← 返回 ]` + TOC + truncated title | contextual share + notes/standard paper + `[ 纸色 · A ]` + `[ ⋯ ]` + standalone `^`.
 *   - Large Web (`>= 1024px`): Full primary controls (incl. bookmark, notes, standard paper, day/night) + `[ ⋯ ]` (low-frequency tools & nav only) + standalone `^`.
 * - Standalone compact hide button (`^`) always sits outside the drawer; when hidden, a quiet top-right ear-tab (`v`) restores the bar.
 */
export function BookShellFrame({ children }: Readonly<BookShellFrameProps>) {
  return (
    <BookShellControlsProvider>
      <BookShellFrameInner>{children}</BookShellFrameInner>
    </BookShellControlsProvider>
  );
}

function BookShellFrameInner({ children }: Readonly<BookShellFrameProps>) {
  const catalog = useSiteCopy();
  const p3Copy = useExtraCopy("p3");
  const p5Copy = useExtraCopy("p5");
  const readingPaperCopy = useExtraCopy("readingPaper");
  const appearanceCopy = useExtraCopy("appearance");
  const mobileAppCopy = useExtraCopy("mobileApp");

  useRoutePopoverCleanup();
  const router = useRouter();
  const pathname = useClientPathname();
  const overrides = useBookShellOverrides();
  const isReadingRoomRoute = overrides?.mode === "reading_room" || pathname.startsWith("/reading/");
  const activeWorkSlug = extractWorkSlugFromPathname(pathname);
  const {
    fontStepIndex,
    activeFontSizePx,
    effectiveStandardPaper: standardPaper,
  } = useReaderPrefs(activeWorkSlug);

  const [toolsDrawerOpen, setToolsDrawerOpen] = useState(false);
  const [desktopToolsOpen, setDesktopToolsOpen] = useState(false);
  const [headerHasFocus, setHeaderHasFocus] = useState(false);
  const pinnedHidden = useSyncExternalStore(
    subscribeHeaderHidden,
    readHeaderHidden,
    getServerHeaderHidden,
  );
  const { retracted, setRetracted, scrollProgress } = useBookScroll(
    pinnedHidden,
    toolsDrawerOpen || desktopToolsOpen || headerHasFocus,
  );
  const { paper, readingDayPaper, readingNightPaper, readingLeading, effectiveTheme } =
    useAppearanceState();

  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
  const desktopToolsPopoverId = `ps-reader-tools-${safeId}`;
  const desktopToolsAnchor = `--ps-reader-tools-anchor-${safeId}`;
  const desktopToolsTriggerRef = useRef<HTMLButtonElement>(null);
  const desktopToolsPopoverRef = useRef<HTMLDivElement>(null);
  const supportsAnchor = useSyncExternalStore(
    noopSubscribe,
    getSupportsAnchorClient,
    getSupportsAnchorServer,
  );
  const [desktopToolsPos, setDesktopToolsPos] = useState<{ top: number; right: number }>({
    top: 48,
    right: 16,
  });

  const isDarkTheme = effectiveTheme === "dark";
  const activeReadingPaperLabel = isDarkTheme
    ? readingPaperCopy.nightLabels[readingNightPaper]
    : readingPaperCopy.dayLabels[readingDayPaper];
  const getPagePaperLabel = (item: (typeof V6_PAPERS)[number]) =>
    isDarkTheme ? appearanceCopy[item.darkLabel] : catalog.prologue[item.label];
  const activePagePaper = V6_PAPERS.find((item) => item.key === paper);
  const activePagePaperLabel = activePagePaper ? getPagePaperLabel(activePagePaper) : "";

  useEffect(() => {
    const el = desktopToolsPopoverRef.current;
    if (!el) return;
    const onBeforeToggle = () => {
      const btn = desktopToolsTriggerRef.current;
      if (btn && !supportsAnchor) {
        const rect = btn.getBoundingClientRect();
        const panelW = Math.min(300, window.innerWidth - 24);
        const idealRight = Math.round(window.innerWidth - rect.right);
        const maxRight = Math.max(12, window.innerWidth - panelW - 12);
        setDesktopToolsPos({
          top: Math.max(12, Math.min(Math.round(rect.bottom + 8), window.innerHeight - 140)),
          right: Math.min(Math.max(12, idealRight), maxRight),
        });
      }
    };
    const onToggle = () => {
      const nowOpen = el.matches(":popover-open");
      setDesktopToolsOpen(nowOpen);
      const isRouteClosing = el.getAttribute("data-route-closing") === "true";
      if (isRouteClosing) {
        el.removeAttribute("data-route-closing");
        return;
      }
      if (
        !nowOpen &&
        (el.contains(document.activeElement) || document.activeElement === document.body)
      ) {
        desktopToolsTriggerRef.current?.focus();
      }
    };
    el.addEventListener("beforetoggle", onBeforeToggle);
    el.addEventListener("toggle", onToggle);
    return () => {
      el.removeEventListener("beforetoggle", onBeforeToggle);
      el.removeEventListener("toggle", onToggle);
    };
  }, [supportsAnchor]);

  const closeDesktopTools = () => {
    try {
      desktopToolsPopoverRef.current?.hidePopover();
    } catch {
      // Ignore if already closed
    }
    setDesktopToolsOpen(false);
  };

  const adjustFontStep = (dir: -1 | 1) => {
    writeFontStep(fontStepIndex + dir);
  };

  const toggleStandardPaper = () => {
    const next = !standardPaper;
    if (activeWorkSlug) {
      setWorkStandardPaperOverride(activeWorkSlug, next);
    } else {
      setGlobalStandardPaper(next);
    }
  };

  const { readerBar, nav, topbar } = catalog.chrome;
  const p5 = p5Copy.reading;
  const isPinnedHiddenVisual = pinnedHidden && !toolsDrawerOpen && !desktopToolsOpen;
  const isRetractedVisual =
    isPinnedHiddenVisual || (retracted && !toolsDrawerOpen && !desktopToolsOpen && !headerHasFocus);
  const mobileEscapeVisible = isRetractedVisual && !pinnedHidden;

  useEffect(() => {
    const doc = document.documentElement;
    if (mobileEscapeVisible) {
      doc.setAttribute("data-book-escape-visible", "true");
    } else {
      doc.removeAttribute("data-book-escape-visible");
    }
    return () => {
      doc.removeAttribute("data-book-escape-visible");
    };
  }, [mobileEscapeVisible]);

  const showStandardPaper = overrides?.showStandardPaper ?? !isReadingRoomRoute;
  const backHref = overrides?.backHref ?? (isReadingRoomRoute ? "/reading" : "/home");
  const backLabel = overrides?.backLabel ?? readerBar.back;
  const backCompactLabel = overrides?.backCompactLabel ?? readerBar.backCompact;
  const centerTitle = overrides?.centerTitle ?? catalog.prologue.brandTitle;

  const handleBack = () => {
    const previousUrl = popPreviousInAppUrl(window.location.pathname + window.location.search);
    router.push(previousUrl ?? backHref);
  };

  const bookScopeStyle = {
    "--book-font-size": `${activeFontSizePx}px`,
  } as CSSProperties;

  const desktopToolsTriggerStyle = supportsAnchor
    ? ({ anchorName: desktopToolsAnchor } as CSSProperties)
    : undefined;
  const desktopToolsPopoverStyle: CSSProperties = supportsAnchor
    ? ({ positionAnchor: desktopToolsAnchor } as CSSProperties)
    : {
        position: "fixed",
        top: `${desktopToolsPos.top}px`,
        right: `${desktopToolsPos.right}px`,
        left: "auto",
        bottom: "auto",
        margin: 0,
      };

  const quickNavLinks = [
    { label: nav.powlshaw, href: "/powlshaw" },
    { label: nav.events, href: "/events" },
    { label: nav.reading, href: "/reading" },
    { label: nav.reviews, href: "/reviews" },
    { label: nav.salon, href: "/salon" },
    { label: nav.search, href: "/search" },
    { label: mobileAppCopy.offlineShelfTitle, href: "/offline" },
  ];

  const showMobileNotesOnBar = Boolean(
    !overrides?.quickShareAction && isReadingRoomRoute && overrides?.notesTrigger,
  );
  const hasMobileActionGrid = Boolean(
    showStandardPaper ||
    (overrides?.notesTrigger && !showMobileNotesOnBar) ||
    overrides?.bookmarkAction ||
    overrides?.offlineSave ||
    overrides?.spoilerLock ||
    overrides?.bubblesToggle,
  );
  const hasDesktopPopoverPrimaryActions = Boolean(
    overrides?.offlineSave ||
    overrides?.spoilerLock ||
    overrides?.bubblesToggle ||
    overrides?.bookmarkAction ||
    (showStandardPaper && overrides?.notesTrigger),
  );
  const hasDesktopOnlyLgActions = Boolean(
    overrides?.offlineSave || overrides?.spoilerLock || overrides?.bubblesToggle,
  );

  const handleHideHeader = (buttonEl?: HTMLButtonElement | null) => {
    buttonEl?.blur();
    setHeaderHasFocus(false);
    setToolsDrawerOpen(false);
    closeDesktopTools();
    writeHeaderHidden(true);
  };

  return (
    <div
      data-shell="book"
      data-zone={isReadingRoomRoute ? "core" : "works"}
      data-header-collapsed={isRetractedVisual ? "true" : "false"}
      data-header-pinned-hidden={isPinnedHiddenVisual ? "true" : "false"}
      data-standard-paper={showStandardPaper && standardPaper ? "true" : "false"}
      style={bookScopeStyle}
      className="flex min-h-dvh flex-col bg-[var(--bg-page)] text-[var(--ink-primary)] transition-colors duration-[180ms]"
    >
      {/* Constant 1px Top Reading Progress Line (`z-[103]`) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed top-[var(--safe-area-top)] right-0 left-0 z-[103] h-[1px] bg-transparent"
      >
        <div
          className="h-full origin-left bg-[var(--ws-accent)] transition-transform duration-75"
          style={{ transform: `scaleX(${scrollProgress})` }}
        />
      </div>

      {/* Sticky + Transform Compositor Header (`02 §2.1–2.2`, `07 §3.3`, `D74` — zero fixed spacer, zero CLS) */}
      <header
        inert={isPinnedHiddenVisual}
        onFocusCapture={() => {
          if (pinnedHidden) return;
          setHeaderHasFocus(true);
          setRetracted(false);
        }}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setHeaderHasFocus(false);
          }
        }}
        className="ps-book-sticky-shell bg-[var(--bg-header-frost)] pt-[var(--safe-area-top)]"
      >
        {/* Mobile < 640px Merged 48px Single-Bar Immersive Header */}
        <div className="ps-system-ui flex h-[var(--reader-mobile-bar-h)] items-center justify-between gap-1 border-b border-[var(--ws-accent)] px-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium sm:hidden">
          <div className="flex shrink-0 items-center">
            <Link
              href={backHref}
              aria-label={backLabel}
              onClick={(event) => {
                event.preventDefault();
                handleBack();
              }}
              className="inline-flex min-h-[44px] min-w-[40px] shrink-0 items-center justify-center px-1 text-[var(--ink-primary)] no-underline [@media(pointer:coarse)]:min-w-[44px]"
            >
              <span>[ {backCompactLabel} ]</span>
            </Link>

            {overrides?.tocTrigger ? (
              <button
                type="button"
                aria-label={overrides.tocTrigger.ariaLabel ?? overrides.tocTrigger.label}
                aria-pressed={overrides.tocTrigger.pressed}
                onClick={overrides.tocTrigger.onClick}
                className="inline-flex min-h-[44px] min-w-[40px] shrink-0 cursor-pointer items-center justify-center bg-transparent px-1 text-[var(--ink-primary)] [@media(pointer:coarse)]:min-w-[44px]"
              >
                <Icon name="menu" size={16} />
              </button>
            ) : null}
          </div>

          <span className="min-w-0 flex-1 truncate px-1 text-center font-[family-name:var(--font-display-serif)] text-[0.88rem] text-[var(--ink-secondary)]">
            {centerTitle}
          </span>

          <div className="flex shrink-0 items-center">
            {overrides?.quickShareAction ? (
              <button
                type="button"
                aria-label={overrides.quickShareAction.label}
                title={overrides.quickShareAction.label}
                onClick={overrides.quickShareAction.onClick}
                className="inline-flex min-h-[44px] min-w-[40px] shrink-0 cursor-pointer items-center justify-center gap-1 bg-transparent px-1 text-[var(--accent-vermilion-ink)] [@media(pointer:coarse)]:min-w-[44px]"
              >
                <Icon name="image" size={15} />
                <span className="max-[399px]:sr-only">
                  {overrides.quickShareAction.compactLabel ?? overrides.quickShareAction.label}
                </span>
              </button>
            ) : showMobileNotesOnBar && overrides?.notesTrigger ? (
              <button
                type="button"
                aria-label={overrides.notesTrigger.ariaLabel ?? overrides.notesTrigger.label}
                onClick={overrides.notesTrigger.onClick}
                className="inline-flex min-h-[44px] min-w-[40px] shrink-0 cursor-pointer items-center justify-center bg-transparent px-1 text-[var(--accent-vermilion-ink)] [@media(pointer:coarse)]:min-w-[44px]"
              >
                <span className="max-[399px]:hidden">
                  [ {overrides.notesTrigger.compactLabel ?? overrides.notesTrigger.label} ]
                </span>
                <span className="min-[400px]:hidden">[ 批注 ]</span>
              </button>
            ) : null}

            <button
              type="button"
              aria-expanded={toolsDrawerOpen}
              aria-label={readerBar.mobileToolsTrigger}
              onClick={() => setToolsDrawerOpen(true)}
              className="inline-flex min-h-[44px] min-w-[40px] shrink-0 cursor-pointer items-center justify-center bg-transparent px-1 text-[var(--ink-primary)] [@media(pointer:coarse)]:min-w-[44px]"
            >
              <span>[ ⋯ ]</span>
            </button>

            <button
              type="button"
              data-header-hide-trigger="mobile"
              aria-label={p5.headerHideAction}
              title={p5.headerHideAction}
              onClick={(event) => handleHideHeader(event.currentTarget)}
              className="inline-flex min-h-[44px] min-w-[36px] shrink-0 cursor-pointer items-center justify-center border-l border-[var(--border-hair)] bg-transparent pl-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-w-[44px]"
            >
              <Icon name="chevron-up" size={14} />
            </button>
          </div>
        </div>

        {/* Small Web (`640–1023px`) & Large Web (`>= 1024px`) Progressive Single-Layer `.ps-system-ui` Reading Eyebrow (`z-[102]`) */}
        <div className="hidden sm:block">
          <div className="ps-system-ui relative z-[var(--z-sticky-header,102)] border-b border-[var(--ws-accent)]">
            <div className="mx-auto flex h-[var(--reader-eyebrow-h)] max-w-[1200px] items-center justify-between gap-2 px-4 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] lg:gap-3 lg:px-6">
              <div className="flex min-w-0 flex-1 items-center gap-2 lg:gap-3">
                <Link
                  href="/home"
                  aria-label={nav.brandHomeAriaLabel}
                  className="ps-syzygy-trigger inline-flex min-h-[34px] shrink-0 items-center justify-center gap-1.5 text-[var(--ink-primary)] no-underline [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                >
                  <BrandMark size={16} />
                </Link>
                <span aria-hidden="true" className="h-3 w-px shrink-0 bg-[var(--border-hair)]" />
                <Link
                  href={backHref}
                  aria-label={backLabel}
                  onClick={(event) => {
                    event.preventDefault();
                    handleBack();
                  }}
                  className="inline-flex min-h-[34px] shrink-0 items-center whitespace-nowrap text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                >
                  [ {backLabel} ]
                </Link>

                {overrides?.tocTrigger ? (
                  <button
                    type="button"
                    aria-pressed={overrides.tocTrigger.pressed}
                    onClick={overrides.tocTrigger.onClick}
                    className="inline-flex min-h-[34px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap bg-transparent px-1 text-[var(--ink-primary)] underline-offset-[0.2em] hover:text-[var(--accent-vermilion-ink)] hover:underline [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:justify-center"
                  >
                    <Icon name="menu" size={14} />
                    <span>{overrides.tocTrigger.label}</span>
                  </button>
                ) : null}

                {overrides?.centerTitle ? (
                  <span className="min-w-0 truncate font-[family-name:var(--font-display-serif)] text-[13px] font-normal text-[var(--ink-secondary)] lg:text-[var(--ink-primary)]">
                    {overrides.centerTitle}
                  </span>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1 lg:gap-1.5">
                {overrides?.quickShareAction ? (
                  <button
                    type="button"
                    aria-label={overrides.quickShareAction.label}
                    title={overrides.quickShareAction.label}
                    onClick={overrides.quickShareAction.onClick}
                    className="inline-flex min-h-[34px] cursor-pointer items-center gap-1 whitespace-nowrap bg-transparent px-1 text-[var(--accent-vermilion-ink)] underline underline-offset-[0.2em] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:justify-center"
                  >
                    <Icon name="image" size={13} />
                    <span>
                      [{" "}
                      {overrides.quickShareAction.compactLabel ?? overrides.quickShareAction.label}{" "}
                      ]
                    </span>
                  </button>
                ) : null}

                {overrides?.notesTrigger ? (
                  <button
                    type="button"
                    onClick={overrides.notesTrigger.onClick}
                    className={`${
                      showStandardPaper ? "hidden lg:inline-flex" : "inline-flex"
                    } min-h-[34px] cursor-pointer items-center whitespace-nowrap bg-transparent px-1 text-[var(--ink-secondary)] underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]`}
                  >
                    [ {overrides.notesTrigger.label} ]
                  </button>
                ) : null}

                {overrides?.bookmarkAction ? (
                  <button
                    type="button"
                    disabled={overrides.bookmarkAction.disabled}
                    aria-pressed={overrides.bookmarkAction.pressed}
                    aria-label={overrides.bookmarkAction.label}
                    title={overrides.bookmarkAction.label}
                    onClick={overrides.bookmarkAction.onClick}
                    className={`hidden min-h-[34px] cursor-pointer items-center gap-1 whitespace-nowrap bg-transparent px-1 underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline disabled:opacity-60 lg:inline-flex [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:justify-center ${
                      overrides.bookmarkAction.pressed
                        ? "text-[var(--accent-vermilion-ink)] underline"
                        : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    <Icon name="bookmark" size={13} />
                    <span>
                      [ {overrides.bookmarkAction.compactLabel ?? overrides.bookmarkAction.label} ]
                    </span>
                  </button>
                ) : null}

                {showStandardPaper ? (
                  <button
                    type="button"
                    aria-pressed={standardPaper}
                    onClick={toggleStandardPaper}
                    className={`inline-flex min-h-[34px] cursor-pointer items-center whitespace-nowrap bg-transparent px-1 underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px] ${
                      standardPaper
                        ? "font-medium text-[var(--ink-primary)] underline"
                        : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    [ {standardPaper ? readerBar.originalSkin : readerBar.standardPaper} ]
                  </button>
                ) : null}

                <div className="flex items-center gap-0.5">
                  <PaperSchemePopover variant="eyebrow" showReadingPaper />
                  <span className="hidden lg:inline-flex">
                    <DayNightToggle variant="eyebrow" />
                  </span>
                </div>

                <span aria-hidden="true" className="mx-0.5 h-3 w-px bg-[var(--border-hair)]" />

                <div className="flex items-center gap-0.5">
                  <button
                    ref={desktopToolsTriggerRef}
                    type="button"
                    popoverTarget={desktopToolsPopoverId}
                    aria-expanded={desktopToolsOpen}
                    aria-controls={desktopToolsPopoverId}
                    aria-label={p5.headerMoreToolsLabel}
                    title={p5.headerMoreToolsLabel}
                    style={desktopToolsTriggerStyle}
                    className="inline-flex min-h-[34px] cursor-pointer items-center justify-center bg-transparent px-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                  >
                    [ ⋯ ]
                  </button>
                  <button
                    type="button"
                    data-header-hide-trigger="desktop"
                    aria-label={p5.headerHideAction}
                    title={p5.headerHideAction}
                    onClick={(event) => handleHideHeader(event.currentTarget)}
                    className="inline-flex min-h-[30px] min-w-[28px] cursor-pointer items-center justify-center border border-transparent bg-transparent px-1 text-[var(--ink-muted)] hover:border-[var(--border-hair)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                  >
                    <Icon name="chevron-up" size={14} />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Small Web & Desktop (`>= 640px`) Compact Anchored Tools Popover — zero duplication with visible topbar */}
      <div
        ref={desktopToolsPopoverRef}
        id={desktopToolsPopoverId}
        popover="auto"
        data-anchored={supportsAnchor ? "true" : "false"}
        style={desktopToolsPopoverStyle}
        aria-label={p5.headerMoreToolsLabel}
        className="ps-paper-popover w-[min(296px,calc(100vw-24px))] max-w-[calc(100vw-24px)] border-t-2 border-t-[var(--ink-primary)]"
      >
        <div className="flex flex-col gap-3 font-[family-name:var(--font-ui)] text-[12px] font-medium">
          {hasDesktopPopoverPrimaryActions ? (
            <div
              className={`flex flex-col gap-1.5 border-b border-[var(--border-hair)] pb-2.5 ${
                hasDesktopOnlyLgActions ? "" : "lg:hidden"
              }`}
            >
              {showStandardPaper && overrides?.notesTrigger ? (
                <button
                  type="button"
                  onClick={() => {
                    closeDesktopTools();
                    overrides.notesTrigger?.onClick();
                  }}
                  className="flex min-h-[36px] w-full cursor-pointer items-center justify-between border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)] lg:hidden [@media(pointer:coarse)]:min-h-[44px]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Icon name="message-square" size={13} />
                    <span>{overrides.notesTrigger.label}</span>
                  </span>
                </button>
              ) : null}
              {overrides?.bookmarkAction ? (
                <button
                  type="button"
                  disabled={overrides.bookmarkAction.disabled}
                  aria-pressed={overrides.bookmarkAction.pressed}
                  onClick={() => {
                    overrides.bookmarkAction?.onClick();
                  }}
                  className={`flex min-h-[36px] w-full cursor-pointer items-center justify-between border px-2.5 disabled:cursor-not-allowed disabled:opacity-60 lg:hidden [@media(pointer:coarse)]:min-h-[44px] ${
                    overrides.bookmarkAction.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Icon name="bookmark" size={13} />
                    <span>{overrides.bookmarkAction.label}</span>
                  </span>
                </button>
              ) : null}
              {overrides?.offlineSave ? (
                <button
                  type="button"
                  disabled={overrides.offlineSave.disabled}
                  aria-pressed={overrides.offlineSave.pressed}
                  onClick={overrides.offlineSave.onClick}
                  className={`flex min-h-[36px] w-full cursor-pointer items-center justify-between border px-2.5 disabled:cursor-not-allowed disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px] ${
                    overrides.offlineSave.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Icon
                      name={overrides.offlineSave.pressed ? "bookmark" : "download"}
                      size={13}
                    />
                    <span>{overrides.offlineSave.label}</span>
                  </span>
                </button>
              ) : null}
              {overrides?.spoilerLock ? (
                <button
                  type="button"
                  disabled={overrides.spoilerLock.disabled}
                  aria-pressed={overrides.spoilerLock.pressed}
                  onClick={overrides.spoilerLock.onClick}
                  className={`flex min-h-[36px] w-full cursor-pointer items-center justify-between border px-2.5 disabled:cursor-not-allowed disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px] ${
                    overrides.spoilerLock.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Icon name="lock" size={12} />
                    <span>{overrides.spoilerLock.label}</span>
                  </span>
                </button>
              ) : null}
              {overrides?.bubblesToggle ? (
                <button
                  type="button"
                  data-bubbles-toggle="true"
                  aria-pressed={overrides.bubblesToggle.pressed}
                  onClick={() => {
                    overrides.bubblesToggle?.onClick();
                    closeDesktopTools();
                  }}
                  className={`flex min-h-[36px] w-full cursor-pointer items-center justify-between border px-2.5 [@media(pointer:coarse)]:min-h-[44px] ${
                    overrides.bubblesToggle.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                  }`}
                >
                  <span>{overrides.bubblesToggle.label}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          <nav aria-label={nav.mobileDrawerTitle} className="grid grid-cols-2 gap-1.5">
            {quickNavLinks.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={closeDesktopTools}
                className="flex min-h-[34px] items-center border border-[var(--border-hair)] px-2.5 text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)] [@media(pointer:coarse)]:min-h-[44px]"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </div>

      {/* V6 Pure Single-Column Golden Folio (`--bg-sheet`, `--measure-book: min(100%, clamp(32em, 40em, 720px))`) */}
      <main className="mx-auto w-full max-w-[848px] flex-1 px-0 py-0 sm:my-[var(--spacing-1)] sm:px-4">
        <article
          data-reading-surface="true"
          style={{ fontSize: "var(--book-font-size)" }}
          className="min-h-[65dvh] bg-[var(--bg-sheet)] px-[var(--page-padding-inline)] pt-[var(--page-padding-top)] pb-[var(--page-padding-bottom)] text-[var(--ink-primary)] sm:border sm:border-[var(--border-subtle-strong)] sm:shadow-[var(--shadow-sheet-subtle)]"
        >
          <div className="mx-auto w-full max-w-[var(--measure-book)]">{children}</div>
        </article>
      </main>

      <Colophon
        colophonCopy={catalog.chrome.colophon}
        p3ColophonCopy={p3Copy.colophon}
        mobileAppCopy={mobileAppCopy}
      />
      <BinderyDock />

      {/* Quiet Top-Right Semi-Transparent Restore Ear-Tab when Reader Header is Pinned-Hidden (All Devices) */}
      {pinnedHidden && !toolsDrawerOpen && !desktopToolsOpen && !headerHasFocus ? (
        <button
          type="button"
          data-header-restore-handle="true"
          aria-label={p5.headerShowAction}
          title={p5.headerShowAction}
          onClick={() => {
            writeHeaderHidden(false);
            setRetracted(false);
          }}
          className="group fixed top-[var(--safe-area-top)] right-1.5 z-[103] inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-start justify-end border-0 bg-transparent pt-1.5 pr-1"
        >
          <span className="inline-flex h-[26px] w-[30px] items-center justify-center border border-[var(--border-control)] bg-[var(--bg-header-frost)] text-[var(--ink-secondary)] opacity-80 backdrop-blur-sm transition-all duration-[150ms] group-hover:border-[var(--ink-primary)] group-hover:text-[var(--ink-primary)] group-hover:opacity-100">
            <Icon name="chevron-down" size={14} />
          </span>
        </button>
      ) : null}

      {/* Mobile & Coarse-Pointer Persistent Bottom-Edge Escape Badge when Header Auto-Collapses */}
      <div
        inert={!mobileEscapeVisible}
        style={{
          bottom: "max(var(--safe-area-bottom, 0px), calc(var(--book-dock-offset, 0px) + 0.5rem))",
        }}
        className={`ps-system-ui fixed right-3 z-[103] flex items-center gap-1 border border-[var(--border-control)] px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-opacity duration-[150ms] sm:[@media(pointer:fine)]:hidden ${
          mobileEscapeVisible ? "visible opacity-100" : "invisible pointer-events-none opacity-0"
        }`}
      >
        {showStandardPaper ? (
          <button
            type="button"
            aria-pressed={standardPaper}
            onClick={toggleStandardPaper}
            className="inline-flex min-h-[44px] cursor-pointer items-center bg-transparent px-1.5 text-[var(--ink-primary)]"
          >
            [ {standardPaper ? readerBar.originalSkin : readerBar.standardPaper} ]
          </button>
        ) : overrides?.notesTrigger ? (
          <button
            type="button"
            onClick={overrides.notesTrigger.onClick}
            className="inline-flex min-h-[44px] cursor-pointer items-center bg-transparent px-1.5 text-[var(--accent-vermilion-ink)]"
          >
            [ {overrides.notesTrigger.compactLabel ?? overrides.notesTrigger.label} ]
          </button>
        ) : null}
        <button
          type="button"
          aria-label={catalog.pages.salon.collapsedExpandAction}
          onClick={() => setRetracted(false)}
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center border-l border-[var(--border-hair)] bg-transparent pr-1 pl-2 text-[var(--ink-secondary)]"
        >
          [ ↑ ]
        </button>
      </div>

      {/* Mobile Bottom Reading Tools & Appearance Drawer (`< 640px` only) */}
      <PaperDrawer
        open={toolsDrawerOpen}
        onClose={() => setToolsDrawerOpen(false)}
        title={readerBar.mobileToolsTrigger}
        side="bottom"
      >
        <div className="flex flex-col gap-3.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
          {/* Compact 2-Column Reading Action Grid (zero duplication with standalone hide button) */}
          {hasMobileActionGrid ? (
            <div className="grid grid-cols-2 gap-1.5 border-b border-[var(--border-hair)] pb-3">
              {showStandardPaper ? (
                <button
                  type="button"
                  aria-pressed={standardPaper}
                  onClick={() => {
                    toggleStandardPaper();
                    setToolsDrawerOpen(false);
                  }}
                  className={`flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 border px-2 ${
                    standardPaper
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                  }`}
                >
                  <span className="truncate">
                    {standardPaper ? readerBar.originalSkin : readerBar.standardPaper}
                  </span>
                </button>
              ) : null}
              {overrides?.notesTrigger && !showMobileNotesOnBar ? (
                <button
                  type="button"
                  onClick={() => {
                    setToolsDrawerOpen(false);
                    overrides.notesTrigger?.onClick();
                  }}
                  className="flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2 text-[var(--ink-primary)]"
                >
                  <Icon name="message-square" size={13} />
                  <span className="truncate">{overrides.notesTrigger.label}</span>
                </button>
              ) : null}
              {overrides?.bookmarkAction ? (
                <button
                  type="button"
                  disabled={overrides.bookmarkAction.disabled}
                  aria-pressed={overrides.bookmarkAction.pressed}
                  onClick={() => {
                    overrides.bookmarkAction?.onClick();
                  }}
                  className={`flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 border px-2 disabled:cursor-not-allowed disabled:opacity-60 ${
                    overrides.bookmarkAction.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                  }`}
                >
                  <Icon name="bookmark" size={13} />
                  <span className="truncate">{overrides.bookmarkAction.label}</span>
                </button>
              ) : null}
              {overrides?.offlineSave ? (
                <button
                  type="button"
                  disabled={overrides.offlineSave.disabled}
                  aria-pressed={overrides.offlineSave.pressed}
                  onClick={overrides.offlineSave.onClick}
                  className={`flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 border px-2 disabled:cursor-not-allowed disabled:opacity-60 ${
                    overrides.offlineSave.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                  }`}
                >
                  <Icon name={overrides.offlineSave.pressed ? "bookmark" : "download"} size={13} />
                  <span className="truncate">{overrides.offlineSave.label}</span>
                </button>
              ) : null}
              {overrides?.spoilerLock ? (
                <button
                  type="button"
                  disabled={overrides.spoilerLock.disabled}
                  aria-pressed={overrides.spoilerLock.pressed}
                  onClick={overrides.spoilerLock.onClick}
                  className={`flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 border px-2 disabled:cursor-not-allowed disabled:opacity-60 ${
                    overrides.spoilerLock.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                  }`}
                >
                  <Icon name="lock" size={12} />
                  <span className="truncate">{overrides.spoilerLock.label}</span>
                </button>
              ) : null}
              {overrides?.bubblesToggle ? (
                <button
                  type="button"
                  data-bubbles-toggle="true"
                  aria-pressed={overrides.bubblesToggle.pressed}
                  onClick={() => {
                    overrides.bubblesToggle?.onClick();
                    setToolsDrawerOpen(false);
                  }}
                  className={`flex min-h-[44px] w-full cursor-pointer items-center justify-center border px-2 ${
                    overrides.bubblesToggle.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                  }`}
                >
                  <span className="truncate">{overrides.bubblesToggle.label}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Font Size & Leading Side-by-Side */}
          <div className="grid grid-cols-2 gap-3 border-b border-[var(--border-hair)] pb-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[var(--ink-muted)]">
                <span>{readingPaperCopy.fontSectionTitle}</span>
                <span className="font-[family-name:var(--font-mono)] tabular-nums">
                  {activeFontSizePx}px
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={fontStepIndex <= 0}
                  aria-label={readerBar.fontDecreaseAria}
                  onClick={() => adjustFontStep(-1)}
                  className="inline-flex min-h-[44px] cursor-pointer items-center justify-center border border-[var(--border-control)] bg-[var(--bg-sheet)] font-[family-name:var(--font-mono)] text-[var(--ink-primary)] disabled:border-dashed disabled:text-[var(--ink-muted)]"
                >
                  {readerBar.fontDecrease}
                </button>
                <button
                  type="button"
                  disabled={fontStepIndex >= FONT_SIZE_STEPS_PX.length - 1}
                  aria-label={readerBar.fontIncreaseAria}
                  onClick={() => adjustFontStep(1)}
                  className="inline-flex min-h-[44px] cursor-pointer items-center justify-center border border-[var(--border-control)] bg-[var(--bg-sheet)] font-[family-name:var(--font-mono)] text-[var(--ink-primary)] disabled:border-dashed disabled:text-[var(--ink-muted)]"
                >
                  {readerBar.fontIncrease}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[var(--ink-muted)]">
                <span>{readingPaperCopy.leadingSectionTitle}</span>
                <span className="font-[family-name:var(--font-mono)] tabular-nums">
                  {
                    (
                      READING_LEADING_OPTIONS.find((item) => item.key === readingLeading) ??
                      READING_LEADING_OPTIONS[1]!
                    ).ratio
                  }
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {READING_LEADING_OPTIONS.map((opt) => {
                  const active = readingLeading === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => applyReadingLeadingToDom(opt.key, true)}
                      className={`min-h-[44px] cursor-pointer border px-0.5 text-[12px] ${
                        active
                          ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                          : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                      }`}
                    >
                      {readingPaperCopy.leadingLabels[opt.key]}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Reading Font Switcher (6 OFL + 2 System + Local Import) */}
          <div className="border-b border-[var(--border-hair)] pb-3">
            <ReadingFontPicker compact />
          </div>

          {/* Light / Dark + 5 Reading Papers + 4 Global Page Grounds */}
          <div className="flex flex-col gap-2.5 border-b border-[var(--border-hair)] pb-3">
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { key: "light", label: topbar.themeLightFull },
                  { key: "dark", label: topbar.themeDarkFull },
                ] as const
              ).map((item) => {
                const active = effectiveTheme === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectEffectiveTheme(item.key, true)}
                    className={`min-h-[44px] cursor-pointer border px-2 text-[12px] transition-colors duration-[140ms] ${
                      active
                        ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                        : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] hover:border-[var(--zone-accent)] hover:bg-[var(--bg-whisper)]"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between font-[family-name:var(--font-ui)] text-[12px] font-medium">
                <span className="text-[var(--ink-muted)]">
                  {readingPaperCopy.readingSectionTitle}
                </span>
                <span className="text-[var(--ink-secondary)]">
                  {activeReadingPaperLabel} ·{" "}
                  {isDarkTheme ? readingPaperCopy.nightModeTag : readingPaperCopy.dayModeTag}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {(isDarkTheme ? READING_NIGHT_PAPER_OPTIONS : READING_DAY_PAPER_OPTIONS).map(
                  (opt) => {
                    const active = isDarkTheme
                      ? readingNightPaper === opt.key
                      : readingDayPaper === opt.key;
                    const label = isDarkTheme
                      ? readingPaperCopy.nightLabels[opt.key as ReadingNightPaperKey]
                      : readingPaperCopy.dayLabels[opt.key as ReadingDayPaperKey];
                    const hint = isDarkTheme
                      ? readingPaperCopy.nightHints[opt.key as ReadingNightPaperKey]
                      : readingPaperCopy.dayHints[opt.key as ReadingDayPaperKey];
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        aria-pressed={active}
                        aria-label={`${label}（${hint}）`}
                        title={`${label} — ${hint}`}
                        onClick={() => {
                          if (isDarkTheme) {
                            applyReadingNightPaperToDom(opt.key as ReadingNightPaperKey, true);
                          } else {
                            applyReadingDayPaperToDom(opt.key as ReadingDayPaperKey, true);
                          }
                        }}
                        className={`flex min-h-[48px] w-full cursor-pointer flex-col items-center justify-center gap-1 border px-1 py-1 transition-colors duration-[140ms] ${
                          active
                            ? "border-[var(--zone-accent)] bg-[var(--bg-whisper)]"
                            : "border-[var(--border-control)] bg-[var(--bg-sheet)] hover:border-[var(--ink-primary)]"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: opt.sheetHex }}
                          className="ps-swatch-color flex h-[18px] w-[28px] flex-col justify-center gap-[2.5px] border border-[var(--border-control)] px-[4px]"
                        >
                          <span
                            className="block h-[1.5px] w-full"
                            style={{ backgroundColor: opt.inkHex, opacity: 0.72 }}
                          />
                          <span
                            className="block h-[1.5px] w-[68%]"
                            style={{ backgroundColor: opt.lineHex, opacity: 0.6 }}
                          />
                        </span>
                        <span
                          className={`font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium ${
                            active
                              ? "text-[var(--zone-accent-ink)] underline underline-offset-[0.18em]"
                              : "text-[var(--ink-primary)]"
                          }`}
                        >
                          {label}
                        </span>
                      </button>
                    );
                  },
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between font-[family-name:var(--font-ui)] text-[12px] font-medium">
                <span className="text-[var(--ink-muted)]">{readingPaperCopy.pageSectionTitle}</span>
                {activePagePaperLabel ? (
                  <span className="text-[var(--ink-secondary)]">{activePagePaperLabel}</span>
                ) : null}
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {V6_PAPERS.map((p) => {
                  const active = paper === p.key;
                  const groundHex = isDarkTheme ? p.nightHex : p.dayHex;
                  const label = getPagePaperLabel(p);
                  return (
                    <button
                      key={p.key}
                      type="button"
                      aria-pressed={active}
                      aria-label={label}
                      title={label}
                      onClick={() => applyPaperToDom(p.key, true)}
                      className={`flex min-h-[48px] w-full cursor-pointer flex-col items-center justify-center gap-1 border px-1 py-1 transition-colors duration-[140ms] ${
                        active
                          ? "border-[var(--zone-accent)] bg-[var(--bg-whisper)]"
                          : "border-[var(--border-control)] bg-[var(--bg-sheet)] hover:border-[var(--ink-primary)]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        style={{ backgroundColor: groundHex }}
                        className="ps-swatch-color block h-[18px] w-[28px] border border-[var(--border-control)]"
                      />
                      <span
                        className={`font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium ${
                          active
                            ? "text-[var(--zone-accent-ink)] underline underline-offset-[0.18em]"
                            : "text-[var(--ink-primary)]"
                        }`}
                      >
                        {label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <nav aria-label={nav.mobileDrawerTitle} className="grid grid-cols-2 gap-1.5">
            {quickNavLinks.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setToolsDrawerOpen(false)}
                className="flex min-h-[44px] items-center border border-[var(--border-hair)] px-3 text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)]"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </PaperDrawer>
      <BackToTopButton />
    </div>
  );
}
