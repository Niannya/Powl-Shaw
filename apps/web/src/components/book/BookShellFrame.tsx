"use client";

import { MOBILE_APP_COPY, READING_PAPER_COPY } from "@/config/site-copy";
import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BinderyDock } from "@/components/bindery/BinderyDock";
import { BackToTopButton } from "@/components/editorial/BackToTopButton";
import { Colophon } from "@/components/editorial/Colophon";
import { BrandMark } from "@/components/primitives/BrandMark";
import { DayNightToggle } from "@/components/primitives/DayNightToggle";
import { Icon } from "@/components/primitives/Icon";
import { PaperSchemePopover } from "@/components/primitives/PaperSchemePopover";
import { PaperDrawer } from "@/components/primitives/overlays";
import {
  applyPaperToDom,
  applyReadingDayPaperToDom,
  applyReadingNightPaperToDom,
  READING_DAY_PAPER_OPTIONS,
  READING_NIGHT_PAPER_OPTIONS,
  selectEffectiveTheme,
  useAppearanceState,
  V6_PAPERS,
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

export interface BookShellFrameProps {
  children: ReactNode;
}

/**
 * V6 `(book)` Immersive Inner-Book Shell (`00 §4.2`, `02 §2.1–2.2`, `07 §3.3`, `D74`):
 * - Strictly scoped to `/works/[slug]*` and `/reading/[slug]/[chapter]`.
 * - Shares active four-paper `--bg-page` ground and elevated `--bg-sheet` pure-white single-column golden folio
 *   (`--measure-book: min(100%, clamp(32em, 40em, 720px))`) with zero V5 3-column squeeze or dark washi tint.
 * - Uses `position: sticky` + `transform: translateY(-100%)` compositor collapse driven by `data-header-collapsed`
 *   which synchronously maintains `--shell-visible-h` (`tokens.css`) for exact `scroll-margin-top` and `CLS = 0`.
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
  const [retracted, setRetracted] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [headerHasFocus, setHeaderHasFocus] = useState(false);
  const { paper, readingDayPaper, readingNightPaper, effectiveTheme } = useAppearanceState();
  const isDarkTheme = effectiveTheme === "dark";
  const activeReadingPaperLabel = isDarkTheme
    ? READING_PAPER_COPY.nightLabels[readingNightPaper]
    : READING_PAPER_COPY.dayLabels[readingDayPaper];
  const activePagePaper = V6_PAPERS.find((item) => item.key === paper);
  const activePagePaperLabel = activePagePaper ? catalog.prologue[activePagePaper.label] : "";

  const lastScrollYRef = useRef(0);
  const upwardDeltaRef = useRef(0);

  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY;
      const vh = window.innerHeight || 800;
      const docH = Math.max(1, document.documentElement.scrollHeight - vh);
      setScrollProgress(Math.min(1, Math.max(0, y / docH)));

      const delta = y - lastScrollYRef.current;
      lastScrollYRef.current = y;

      const hasOpenPopover = Boolean(document.querySelector("[popover]:popover-open"));
      if (toolsDrawerOpen || headerHasFocus || hasOpenPopover || y <= vh) {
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
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [toolsDrawerOpen, headerHasFocus]);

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
  const isRetractedVisual = retracted && !toolsDrawerOpen && !headerHasFocus;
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

  return (
    <div
      data-shell="book"
      data-zone={isReadingRoomRoute ? "core" : "works"}
      data-header-collapsed={isRetractedVisual ? "true" : "false"}
      data-standard-paper={showStandardPaper && standardPaper ? "true" : "false"}
      style={bookScopeStyle}
      className="flex min-h-dvh flex-col bg-[var(--bg-page)] text-[var(--ink-primary)]"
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
        onFocusCapture={() => {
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
        {/* Mobile < 640px Merged 48px Single-Bar Immersive Header (`< 400px` compact abbreviations) */}
        <div className="ps-system-ui flex h-[var(--reader-mobile-bar-h)] items-center justify-between gap-1.5 border-b border-[var(--ws-accent)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium sm:hidden">
          <div className="flex shrink-0 items-center gap-0.5">
            <Link
              href={backHref}
              aria-label="返回上一页"
              onClick={(event) => {
                event.preventDefault();
                handleBack();
              }}
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center px-1 text-[var(--ink-primary)] no-underline"
            >
              <span className="max-[399px]:hidden">[ {backCompactLabel} ]</span>
              <span className="min-[400px]:hidden">[ {readerBar.backCompact} ]</span>
            </Link>

            {overrides?.tocTrigger ? (
              <button
                type="button"
                aria-label={overrides.tocTrigger.ariaLabel ?? overrides.tocTrigger.label}
                aria-pressed={overrides.tocTrigger.pressed}
                onClick={overrides.tocTrigger.onClick}
                className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center bg-transparent px-1 text-[var(--ink-primary)]"
              >
                <Icon name="menu" size={16} />
              </button>
            ) : null}
          </div>

          <span className="min-w-0 flex-1 truncate text-center font-[family-name:var(--font-display-serif)] text-[0.88rem] text-[var(--ink-secondary)]">
            {centerTitle}
          </span>

          <div className="flex shrink-0 items-center gap-0.5">
            {showStandardPaper ? (
              <button
                type="button"
                aria-pressed={standardPaper}
                aria-label={readerBar.standardPaper}
                onClick={toggleStandardPaper}
                className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center bg-transparent px-1 ${
                  standardPaper
                    ? "font-medium text-[var(--ink-primary)] underline"
                    : "text-[var(--ink-secondary)]"
                }`}
              >
                <span className="max-[399px]:hidden">[ {readerBar.standardPaper} ]</span>
                <span className="min-[400px]:hidden">[ {readerBar.standardPaperCompact} ]</span>
              </button>
            ) : overrides?.notesTrigger ? (
              <button
                type="button"
                aria-label={overrides.notesTrigger.ariaLabel ?? overrides.notesTrigger.label}
                onClick={overrides.notesTrigger.onClick}
                className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center bg-transparent px-1 text-[var(--accent-vermilion-ink)]"
              >
                <span>
                  [ {overrides.notesTrigger.compactLabel ?? overrides.notesTrigger.label} ]
                </span>
              </button>
            ) : null}

            <button
              type="button"
              aria-expanded={toolsDrawerOpen}
              aria-label={readerBar.mobileToolsTrigger}
              onClick={() => setToolsDrawerOpen(true)}
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center bg-transparent px-1 text-[var(--ink-primary)]"
            >
              <span className="max-[399px]:hidden">[ {readerBar.mobileToolsTrigger} ]</span>
              <span className="min-[400px]:hidden">[ ⋯ ]</span>
            </button>
          </div>
        </div>

        {/* Desktop & Tablet >= 640px Single-Layer Solid Opaque `.ps-system-ui` Reading Eyebrow (`z-[102]`) */}
        <div className="hidden sm:block">
          <div className="ps-system-ui relative z-[102] border-b border-[var(--ws-accent)]">
            <div className="mx-auto flex h-[var(--reader-eyebrow-h)] max-w-[1200px] items-center justify-between gap-3 px-6 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
              <div className="flex min-w-0 items-center gap-3">
                <Link
                  href="/home"
                  aria-label={nav.brandHomeAriaLabel}
                  className="ps-syzygy-trigger inline-flex min-h-[34px] shrink-0 items-center gap-1.5 text-[var(--ink-primary)] no-underline [@media(pointer:coarse)]:min-h-[44px]"
                >
                  <BrandMark size={16} />
                </Link>
                <span aria-hidden="true" className="h-3 w-px bg-[var(--border-hair)]" />
                <Link
                  href={backHref}
                  aria-label="返回上一页"
                  onClick={(event) => {
                    event.preventDefault();
                    handleBack();
                  }}
                  className="inline-flex min-h-[34px] shrink-0 items-center text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                >
                  [ {backLabel} ]
                </Link>

                {overrides?.tocTrigger ? (
                  <button
                    type="button"
                    aria-pressed={overrides.tocTrigger.pressed}
                    onClick={overrides.tocTrigger.onClick}
                    className="inline-flex min-h-[34px] shrink-0 cursor-pointer items-center gap-1.5 bg-transparent px-1 text-[var(--ink-primary)] underline-offset-[0.2em] hover:text-[var(--accent-vermilion-ink)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    <Icon name="menu" size={14} />
                    <span>{overrides.tocTrigger.label}</span>
                  </button>
                ) : null}

                {isReadingRoomRoute && overrides?.centerTitle ? (
                  <span className="hidden min-w-0 truncate font-[family-name:var(--font-display-serif)] text-[13px] font-normal text-[var(--ink-primary)] lg:inline">
                    {overrides.centerTitle}
                  </span>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-2.5">
                {overrides?.spoilerLock ? (
                  <button
                    type="button"
                    disabled={overrides.spoilerLock.disabled}
                    aria-pressed={overrides.spoilerLock.pressed}
                    onClick={overrides.spoilerLock.onClick}
                    className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1 bg-transparent px-1 underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline disabled:cursor-not-allowed disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px] ${
                      overrides.spoilerLock.pressed
                        ? "text-[var(--accent-vermilion-ink)]"
                        : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    <Icon name="lock" size={12} />
                    <span>{overrides.spoilerLock.label}</span>
                  </button>
                ) : null}

                {overrides?.bubblesToggle ? (
                  <button
                    type="button"
                    data-bubbles-toggle="true"
                    aria-pressed={overrides.bubblesToggle.pressed}
                    onClick={overrides.bubblesToggle.onClick}
                    className={`inline-flex min-h-[34px] cursor-pointer items-center bg-transparent px-1 underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px] ${
                      overrides.bubblesToggle.pressed
                        ? "text-[var(--accent-vermilion-ink)] underline"
                        : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    [ {overrides.bubblesToggle.label} ]
                  </button>
                ) : null}

                {overrides?.notesTrigger ? (
                  <button
                    type="button"
                    onClick={overrides.notesTrigger.onClick}
                    className="inline-flex min-h-[34px] cursor-pointer items-center bg-transparent px-1 text-[var(--ink-secondary)] underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    [ {overrides.notesTrigger.label} ]
                  </button>
                ) : null}

                {overrides?.offlineSave ? (
                  <button
                    type="button"
                    disabled={overrides.offlineSave.disabled}
                    aria-pressed={overrides.offlineSave.pressed}
                    onClick={overrides.offlineSave.onClick}
                    className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1 bg-transparent px-1 underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px] ${
                      overrides.offlineSave.pressed
                        ? "text-[var(--accent-vermilion-ink)] underline"
                        : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    <Icon
                      name={overrides.offlineSave.pressed ? "bookmark" : "download"}
                      size={12}
                    />
                    <span>[ {overrides.offlineSave.label} ]</span>
                  </button>
                ) : null}

                {showStandardPaper ? (
                  <button
                    type="button"
                    aria-pressed={standardPaper}
                    onClick={toggleStandardPaper}
                    className={`inline-flex min-h-[34px] cursor-pointer items-center bg-transparent px-1 underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px] ${
                      standardPaper
                        ? "font-medium text-[var(--ink-primary)] underline"
                        : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    [ {standardPaper ? readerBar.originalSkin : readerBar.standardPaper} ]
                  </button>
                ) : null}

                <button
                  type="button"
                  disabled={fontStepIndex <= 0}
                  aria-label={readerBar.fontDecreaseAria}
                  onClick={() => adjustFontStep(-1)}
                  className="inline-flex min-h-[34px] cursor-pointer items-center bg-transparent px-1 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:text-[var(--ink-muted)] [@media(pointer:coarse)]:min-h-[44px]"
                >
                  [ {readerBar.fontDecrease} ]
                </button>
                <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {activeFontSizePx}px
                </span>
                <button
                  type="button"
                  disabled={fontStepIndex >= FONT_SIZE_STEPS_PX.length - 1}
                  aria-label={readerBar.fontIncreaseAria}
                  onClick={() => adjustFontStep(1)}
                  className="inline-flex min-h-[34px] cursor-pointer items-center bg-transparent px-1 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:text-[var(--ink-muted)] [@media(pointer:coarse)]:min-h-[44px]"
                >
                  [ {readerBar.fontIncrease} ]
                </button>

                <div className="flex items-center gap-1">
                  <PaperSchemePopover variant="eyebrow" showReadingPaper />
                  <DayNightToggle variant="eyebrow" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* V6 Pure Single-Column Golden Folio (`--bg-sheet`, `--measure-book: min(100%, clamp(32em, 40em, 720px))`) */}
      <main className="mx-auto w-full max-w-[848px] flex-1 px-0 py-0 sm:my-[var(--spacing-1)] sm:px-4">
        <article
          data-reading-surface="true"
          style={{ fontSize: "var(--book-font-size)" }}
          className="min-h-[65dvh] bg-[var(--bg-sheet)] px-[var(--page-padding-inline)] pt-[var(--page-padding-top)] pb-[var(--page-padding-bottom)] text-[var(--ink-primary)] lg:border lg:border-[var(--border-hair)]"
        >
          <div className="mx-auto w-full max-w-[var(--measure-book)]">{children}</div>
        </article>
      </main>

      <Colophon />
      <BinderyDock />

      {/* Mobile & Coarse-Pointer Persistent Bottom-Edge Escape Badge when Header Collapses */}
      <div
        inert={!isRetractedVisual}
        className={`ps-system-ui fixed right-3 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-[103] flex items-center gap-1 border border-[var(--border-control)] px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-opacity duration-[150ms] sm:[@media(pointer:fine)]:hidden ${
          isRetractedVisual ? "visible opacity-100" : "invisible pointer-events-none opacity-0"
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
          className="inline-flex min-h-[44px] cursor-pointer items-center border-l border-[var(--border-hair)] bg-transparent pr-1 pl-2 text-[var(--ink-secondary)]"
        >
          [ ↑ ]
        </button>
      </div>

      {/* Mobile Bottom Reading Tools & Four-Paper Drawer (`< 640px`) */}
      <PaperDrawer
        open={toolsDrawerOpen}
        onClose={() => setToolsDrawerOpen(false)}
        title={readerBar.mobileToolsTrigger}
        side="bottom"
      >
        <div className="flex flex-col gap-4 font-[family-name:var(--font-ui)] text-[13px] font-medium">
          {overrides?.spoilerLock || overrides?.bubblesToggle || overrides?.offlineSave ? (
            <div className="flex flex-col gap-2 border-b border-[var(--border-hair)] pb-3">
              {overrides.offlineSave ? (
                <button
                  type="button"
                  disabled={overrides.offlineSave.disabled}
                  aria-pressed={overrides.offlineSave.pressed}
                  onClick={overrides.offlineSave.onClick}
                  className={`flex min-h-[44px] w-full cursor-pointer items-center justify-between border px-3 text-[12.5px] disabled:cursor-not-allowed disabled:opacity-60 ${
                    overrides.offlineSave.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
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
              {overrides.spoilerLock ? (
                <button
                  type="button"
                  disabled={overrides.spoilerLock.disabled}
                  aria-pressed={overrides.spoilerLock.pressed}
                  onClick={overrides.spoilerLock.onClick}
                  className={`flex min-h-[44px] w-full cursor-pointer items-center justify-between border px-3 text-[12.5px] disabled:cursor-not-allowed disabled:opacity-60 ${
                    overrides.spoilerLock.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Icon name="lock" size={12} />
                    <span>{overrides.spoilerLock.label}</span>
                  </span>
                </button>
              ) : null}
              {overrides.bubblesToggle ? (
                <button
                  type="button"
                  data-bubbles-toggle="true"
                  aria-pressed={overrides.bubblesToggle.pressed}
                  onClick={() => {
                    overrides.bubblesToggle?.onClick();
                    setToolsDrawerOpen(false);
                  }}
                  className={`flex min-h-[44px] w-full cursor-pointer items-center justify-between border px-3 text-[12.5px] ${
                    overrides.bubblesToggle.pressed
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                  }`}
                >
                  <span>{overrides.bubblesToggle.label}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="flex items-center justify-between border-b border-[var(--border-hair)] pb-3">
            <span className="text-[var(--ink-muted)]">
              {readerBar.fontDecrease} / {readerBar.fontIncrease}
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={fontStepIndex <= 0}
                aria-label={readerBar.fontDecreaseAria}
                onClick={() => adjustFontStep(-1)}
                className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border border-[var(--ink-primary)] bg-transparent px-3 font-[family-name:var(--font-mono)] text-[var(--ink-primary)] disabled:border-dashed disabled:border-[var(--border-control)] disabled:text-[var(--ink-muted)]"
              >
                {readerBar.fontDecrease}
              </button>
              <span className="font-[family-name:var(--font-mono)] text-[12.5px] tabular-nums">
                {activeFontSizePx}px
              </span>
              <button
                type="button"
                disabled={fontStepIndex >= FONT_SIZE_STEPS_PX.length - 1}
                aria-label={readerBar.fontIncreaseAria}
                onClick={() => adjustFontStep(1)}
                className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border border-[var(--ink-primary)] bg-transparent px-3 font-[family-name:var(--font-mono)] text-[var(--ink-primary)] disabled:border-dashed disabled:border-[var(--border-control)] disabled:text-[var(--ink-muted)]"
              >
                {readerBar.fontIncrease}
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2 border-b border-[var(--border-hair)] pb-3">
            <div className="grid grid-cols-2 gap-2">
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
            <div className="flex flex-col gap-1.5 pt-1">
              <div className="flex items-baseline justify-between font-[family-name:var(--font-ui)] text-[12px] font-medium">
                <span className="text-[var(--ink-muted)]">
                  {READING_PAPER_COPY.readingSectionTitle}
                </span>
                <span className="text-[var(--ink-secondary)]">
                  {activeReadingPaperLabel} ·{" "}
                  {isDarkTheme ? READING_PAPER_COPY.nightModeTag : READING_PAPER_COPY.dayModeTag}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {(isDarkTheme ? READING_NIGHT_PAPER_OPTIONS : READING_DAY_PAPER_OPTIONS).map(
                  (opt) => {
                    const active = isDarkTheme
                      ? readingNightPaper === opt.key
                      : readingDayPaper === opt.key;
                    const label = isDarkTheme
                      ? READING_PAPER_COPY.nightLabels[
                          opt.key as keyof typeof READING_PAPER_COPY.nightLabels
                        ]
                      : READING_PAPER_COPY.dayLabels[
                          opt.key as keyof typeof READING_PAPER_COPY.dayLabels
                        ];
                    const hint = isDarkTheme
                      ? READING_PAPER_COPY.nightHints[
                          opt.key as keyof typeof READING_PAPER_COPY.nightHints
                        ]
                      : READING_PAPER_COPY.dayHints[
                          opt.key as keyof typeof READING_PAPER_COPY.dayHints
                        ];
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        aria-pressed={active}
                        aria-label={`${label}（${hint}）`}
                        title={`${label} — ${hint}`}
                        onClick={() => {
                          if (isDarkTheme) {
                            applyReadingNightPaperToDom(
                              opt.key as keyof typeof READING_PAPER_COPY.nightLabels,
                              true,
                            );
                          } else {
                            applyReadingDayPaperToDom(
                              opt.key as keyof typeof READING_PAPER_COPY.dayLabels,
                              true,
                            );
                          }
                        }}
                        className={`flex min-h-[52px] w-full cursor-pointer flex-col items-center justify-center gap-1 border px-1 py-1.5 transition-colors duration-[140ms] ${
                          active
                            ? "border-[var(--zone-accent)] bg-[var(--bg-whisper)]"
                            : "border-[var(--border-control)] bg-[var(--bg-sheet)] hover:border-[var(--ink-primary)]"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: opt.sheetHex }}
                          className="ps-swatch-color flex h-[20px] w-[28px] flex-col justify-center gap-[2.5px] border border-[var(--border-control)] px-[4px]"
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

            <div className="flex flex-col gap-1.5 pt-1">
              <div className="flex items-baseline justify-between font-[family-name:var(--font-ui)] text-[12px] font-medium">
                <span className="text-[var(--ink-muted)]">
                  {READING_PAPER_COPY.pageSectionTitle}
                </span>
                {activePagePaperLabel ? (
                  <span className="text-[var(--ink-secondary)]">{activePagePaperLabel}</span>
                ) : null}
              </div>
              <div className="grid grid-cols-4 gap-2">
                {V6_PAPERS.map((p) => {
                  const active = paper === p.key;
                  const groundHex = isDarkTheme ? p.nightHex : p.dayHex;
                  const sheetHex = isDarkTheme ? "#1E1D1B" : "#FFFFFF";
                  const strokeHex = isDarkTheme ? "#989084" : "#716D65";
                  return (
                    <button
                      key={p.key}
                      type="button"
                      aria-pressed={active}
                      aria-label={catalog.prologue[p.label]}
                      title={catalog.prologue[p.label]}
                      onClick={() => applyPaperToDom(p.key, true)}
                      className={`flex h-[44px] w-full cursor-pointer items-center justify-center border p-1 transition-colors duration-[140ms] ${
                        active
                          ? "border-[var(--zone-accent)] bg-[var(--bg-whisper)]"
                          : "border-[var(--border-control)] bg-[var(--bg-sheet)] hover:border-[var(--ink-primary)]"
                      }`}
                    >
                      <svg aria-hidden="true" viewBox="0 0 32 32" className="h-full w-full">
                        <rect
                          x="0.5"
                          y="0.5"
                          width="31"
                          height="31"
                          fill={groundHex}
                          stroke={strokeHex}
                          strokeOpacity="0.35"
                          strokeWidth="1"
                        />
                        <rect
                          x="5.5"
                          y="5.5"
                          width="21"
                          height="21"
                          fill={sheetHex}
                          stroke={strokeHex}
                          strokeOpacity="0.28"
                          strokeWidth="0.75"
                        />
                        <line
                          x1="9"
                          y1="12"
                          x2="23"
                          y2="12"
                          stroke={strokeHex}
                          strokeOpacity="0.55"
                          strokeWidth="1.2"
                        />
                        <line
                          x1="9"
                          y1="16"
                          x2="20"
                          y2="16"
                          stroke={strokeHex}
                          strokeOpacity="0.4"
                          strokeWidth="1.2"
                        />
                        <line
                          x1="9"
                          y1="20"
                          x2="17"
                          y2="20"
                          stroke={strokeHex}
                          strokeOpacity="0.35"
                          strokeWidth="1.2"
                        />
                      </svg>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <nav aria-label={nav.mobileDrawerTitle} className="grid grid-cols-2 gap-2">
            {[
              { label: nav.powlshaw, href: "/powlshaw" },
              { label: nav.events, href: "/events" },
              { label: nav.reading, href: "/reading" },
              { label: nav.reviews, href: "/reviews" },
              { label: nav.salon, href: "/salon" },
              { label: nav.search, href: "/search" },
              { label: MOBILE_APP_COPY.offlineShelfTitle, href: "/offline" },
            ].map((item) => (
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
