"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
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
import { FONT_SIZE_STEPS_PX, useReaderPrefs, writeFontStep } from "@/lib/ui/reader-prefs";
import { ReadingFontPicker } from "@/components/primitives/ReadingFontPicker";
import { extractCustomFontId, resolveReadingFontStack } from "@/lib/ui/reading-fonts";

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

export interface PaperSchemePopoverProps {
  compact?: boolean;
  variant?: "default" | "eyebrow";
  /** When true (reading pages only), displays the full Reading Appearance panel (live sample, day/night, 5+5 papers, font size & leading). */
  showReadingPaper?: boolean;
  className?: string;
}

/**
 * V6 Paper Scheme & Upgraded Reading Appearance Popover:
 * - On non-reading pages: compact frameless icon switching the 4 global paper grounds.
 * - On reading pages (`showReadingPaper`): explicit `[ 纸色 · A ]` trigger opening an editorial
 *   sharp-cornered panel with live sample preview, direct light/dark switch, 5+5 optical
 *   reading papers, font-size & leading presets, and 4 labeled global page grounds.
 */
export function PaperSchemePopover({
  compact = false,
  variant = "default",
  showReadingPaper = false,
  className = "",
}: Readonly<PaperSchemePopoverProps>) {
  const catalog = useSiteCopy();
  const readingPaperCopy = useExtraCopy("readingPaper");
  const appearanceCopy = useExtraCopy("appearance");

  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
  const popoverId = `ps-paper-scheme-${safeId}`;
  const anchorName = `--ps-paper-anchor-${safeId}`;

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const { paper, readingDayPaper, readingNightPaper, readingLeading, readingFont, effectiveTheme } =
    useAppearanceState();
  const { fontStepIndex, activeFontSizePx } = useReaderPrefs(null);
  const supportsAnchor = useSyncExternalStore(
    noopSubscribe,
    getSupportsAnchorClient,
    getSupportsAnchorServer,
  );
  const [panelPos, setPanelPos] = useState<{ top: number; right: number }>({ top: 64, right: 24 });

  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    const onBeforeToggle = () => {
      const btn = triggerRef.current;
      if (btn && !supportsAnchor) {
        const rect = btn.getBoundingClientRect();
        const panelW = showReadingPaper
          ? Math.min(360, window.innerWidth - 24)
          : Math.min(228, window.innerWidth - 24);
        const idealRight = Math.round(window.innerWidth - rect.right);
        const maxRight = Math.max(12, window.innerWidth - panelW - 12);
        setPanelPos({
          top: Math.max(12, Math.min(Math.round(rect.bottom + 8), window.innerHeight - 140)),
          right: Math.min(Math.max(12, idealRight), maxRight),
        });
      }
    };
    const onToggle = () => {
      const nowOpen = el.matches(":popover-open");
      setOpen(nowOpen);
      const isRouteClosing = el.getAttribute("data-route-closing") === "true";
      if (isRouteClosing) {
        el.removeAttribute("data-route-closing");
        return;
      }
      if (
        !nowOpen &&
        (el.contains(document.activeElement) || document.activeElement === document.body)
      ) {
        triggerRef.current?.focus();
      }
    };
    el.addEventListener("beforetoggle", onBeforeToggle);
    el.addEventListener("toggle", onToggle);
    return () => {
      el.removeEventListener("beforetoggle", onBeforeToggle);
      el.removeEventListener("toggle", onToggle);
    };
  }, [supportsAnchor, showReadingPaper]);

  const { prologue, chrome } = catalog;
  const triggerStyle = supportsAnchor ? ({ anchorName } as CSSProperties) : undefined;
  const popoverStyle: CSSProperties & { "--ps-paper-top"?: string } = supportsAnchor
    ? ({ positionAnchor: anchorName } as CSSProperties)
    : {
        position: "fixed",
        "--ps-paper-top": `${panelPos.top}px`,
        top: "var(--ps-paper-top)",
        right: `${panelPos.right}px`,
        left: "auto",
        bottom: "auto",
        margin: 0,
      };

  const sizeClass = showReadingPaper
    ? "h-[30px] gap-1 px-1.5 [@media(pointer:coarse)]:min-h-[44px]"
    : compact
      ? "h-[44px] w-[44px]"
      : variant === "eyebrow"
        ? "h-[28px] w-[28px] [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:w-[44px]"
        : "h-[34px] w-[34px] [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:w-[44px]";

  const iconSizeClass = variant === "eyebrow" ? "h-[14px] w-[14px]" : "h-[19px] w-[19px]";

  const isDark = effectiveTheme === "dark";
  const readingOptions = isDark ? READING_NIGHT_PAPER_OPTIONS : READING_DAY_PAPER_OPTIONS;
  const activeReadingKey = isDark ? readingNightPaper : readingDayPaper;
  const activeReadingOption =
    readingOptions.find((item) => item.key === activeReadingKey) ?? readingOptions[0]!;
  const activeReadingLabel = isDark
    ? readingPaperCopy.nightLabels[readingNightPaper]
    : readingPaperCopy.dayLabels[readingDayPaper];
  const activeReadingHint = isDark
    ? readingPaperCopy.nightHints[readingNightPaper]
    : readingPaperCopy.dayHints[readingDayPaper];
  const activeLeadingOption =
    READING_LEADING_OPTIONS.find((item) => item.key === readingLeading) ??
    READING_LEADING_OPTIONS[1]!;
  const resolvedPreviewFont = resolveReadingFontStack(readingFont, "css");
  const activeReadingFontShortLabel = extractCustomFontId(readingFont)
    ? readingPaperCopy.readingFontCustomSectionTitle.slice(0, 4)
    : (readingPaperCopy.readingFontLabels[
        readingFont as keyof typeof readingPaperCopy.readingFontLabels
      ] ?? readingPaperCopy.readingFontLabels.default);
  const getPagePaperLabel = (item: (typeof V6_PAPERS)[number]) =>
    isDark ? appearanceCopy[item.darkLabel] : prologue[item.label];
  const activePagePaper = V6_PAPERS.find((item) => item.key === paper);
  const activePageLabel = activePagePaper ? getPagePaperLabel(activePagePaper) : "";
  const triggerAriaLabel = showReadingPaper
    ? readingPaperCopy.triggerAria
    : catalog.chrome.topbar.themeToggleAria;

  return (
    <div className={`relative inline-flex items-center ${className}`.trim()}>
      <button
        ref={triggerRef}
        type="button"
        popoverTarget={popoverId}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={triggerAriaLabel}
        title={triggerAriaLabel}
        style={triggerStyle}
        data-open={open ? "true" : undefined}
        className={`ps-icon-action ${sizeClass}`}
      >
        <svg
          aria-hidden="true"
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="square"
          strokeLinejoin="miter"
          className={iconSizeClass}
        >
          <path d="M4.5 6.5H13L16.5 10V20.5H4.5Z" />
          <path d="M13 6.5V10H16.5" />
          <path d="M8 6.5V3.5H19.5V17H16.5" />
        </svg>
        {showReadingPaper ? (
          <span className="font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium whitespace-nowrap">
            {readingPaperCopy.triggerLabel} · A
          </span>
        ) : null}
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        data-anchored={supportsAnchor ? "true" : "false"}
        data-reading={showReadingPaper}
        style={popoverStyle}
        aria-label={
          showReadingPaper ? readingPaperCopy.readerPopoverAria : prologue.paperSelectorTitle
        }
        className={`ps-paper-popover max-w-[calc(100vw-24px)] ${
          showReadingPaper
            ? "w-[min(360px,calc(100vw-24px))] border-t-2 border-t-[var(--accent-vermilion)]"
            : "w-[min(228px,calc(100vw-24px))]"
        }`}
      >
        {showReadingPaper ? (
          <div className="space-y-2 leading-[1.5]">
            {/* Live Sample Preview Card */}
            <div
              className="ps-swatch-color border border-[var(--border-hair)] px-3 py-2"
              style={{
                backgroundColor: activeReadingOption.sheetHex,
                color: activeReadingOption.inkHex,
              }}
            >
              <div
                className="mb-1 flex items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium"
                style={{ color: activeReadingOption.lineHex }}
              >
                <span>{readingPaperCopy.previewTitle}</span>
                <span className="truncate">
                  {activeReadingLabel} · {activeReadingFontShortLabel} · {activeFontSizePx}px
                </span>
              </div>
              <p
                className="m-0"
                style={{
                  fontFamily: resolvedPreviewFont.family,
                  fontSize: `${Math.min(18, Math.max(13.5, Math.round((activeFontSizePx - 1) * resolvedPreviewFont.opticalScale * 10) / 10))}px`,
                  lineHeight: activeLeadingOption.ratio,
                }}
              >
                {readingPaperCopy.previewSample}
              </p>
            </div>

            {/* Light / Dark Direct Toggle */}
            <div className="grid grid-cols-2 gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
              {(
                [
                  { key: "light", label: chrome.topbar.themeLightFull },
                  { key: "dark", label: chrome.topbar.themeDarkFull },
                ] as const
              ).map((item) => {
                const active = effectiveTheme === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectEffectiveTheme(item.key, true)}
                    className={`min-h-[36px] cursor-pointer border px-2 transition-colors duration-[140ms] [@media(pointer:coarse)]:min-h-[44px] ${
                      active
                        ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                        : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            {/* 5 Light / 5 Dark Reading Papers */}
            <div className="border-t border-[var(--border-hair)] pt-2">
              <div className="mb-1.5 flex items-baseline justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                <span className="shrink-0 tracking-[0.04em] text-[var(--ink-muted)]">
                  {readingPaperCopy.readingSectionTitle}
                </span>
                <span className="truncate text-[var(--ink-secondary)]">{activeReadingHint}</span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {readingOptions.map((opt) => {
                  const active = activeReadingKey === opt.key;
                  const label = isDark
                    ? readingPaperCopy.nightLabels[opt.key as ReadingNightPaperKey]
                    : readingPaperCopy.dayLabels[opt.key as ReadingDayPaperKey];
                  const hint = isDark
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
                        if (isDark) {
                          applyReadingNightPaperToDom(opt.key as ReadingNightPaperKey, true);
                        } else {
                          applyReadingDayPaperToDom(opt.key as ReadingDayPaperKey, true);
                        }
                      }}
                      className="group flex min-h-[44px] cursor-pointer flex-col items-center justify-center gap-1 border-0 bg-transparent p-0.5 text-center"
                    >
                      <span
                        aria-hidden="true"
                        style={{ backgroundColor: opt.sheetHex }}
                        className={`ps-swatch-color relative flex h-[28px] w-[36px] flex-col items-start justify-center gap-[3px] border px-[5px] transition-colors duration-[140ms] ${
                          active
                            ? "border-[var(--zone-accent)] ring-1 ring-[var(--zone-accent)] ring-offset-1 ring-offset-[var(--bg-sheet)]"
                            : "border-[var(--border-control)] group-hover:border-[var(--ink-primary)]"
                        }`}
                      >
                        <span
                          className="block h-[1.5px] w-full"
                          style={{ backgroundColor: opt.inkHex, opacity: 0.72 }}
                        />
                        <span
                          className="block h-[1.5px] w-[72%]"
                          style={{ backgroundColor: opt.lineHex, opacity: 0.6 }}
                        />
                        {active ? (
                          <span
                            className="absolute right-[2px] bottom-[2px] h-[4px] w-[4px]"
                            style={{ backgroundColor: "var(--zone-accent)" }}
                          />
                        ) : null}
                      </span>
                      <span
                        className={`font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium ${
                          active
                            ? "text-[var(--zone-accent-ink)] underline underline-offset-[0.2em]"
                            : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        {label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Font Size & Leading Controls */}
            <div className="grid grid-cols-2 gap-3 border-t border-[var(--border-hair)] pt-2 font-[family-name:var(--font-ui)] text-[12px] font-medium [@media(pointer:coarse)]:grid-cols-[repeat(auto-fit,minmax(148px,1fr))]">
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
                    aria-label={chrome.readerBar.fontDecreaseAria}
                    onClick={() => writeFontStep(fontStepIndex - 1)}
                    className="min-h-[34px] cursor-pointer border border-[var(--border-control)] bg-[var(--bg-sheet)] font-[family-name:var(--font-mono)] text-[var(--ink-primary)] disabled:border-dashed disabled:text-[var(--ink-muted)] [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    disabled={fontStepIndex >= FONT_SIZE_STEPS_PX.length - 1}
                    aria-label={chrome.readerBar.fontIncreaseAria}
                    onClick={() => writeFontStep(fontStepIndex + 1)}
                    className="min-h-[34px] cursor-pointer border border-[var(--border-control)] bg-[var(--bg-sheet)] font-[family-name:var(--font-mono)] text-[var(--ink-primary)] disabled:border-dashed disabled:text-[var(--ink-muted)] [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    A+
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[var(--ink-muted)]">
                  <span>{readingPaperCopy.leadingSectionTitle}</span>
                  <span className="font-[family-name:var(--font-mono)] tabular-nums">
                    {activeLeadingOption.ratio}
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
                        className={`min-h-[34px] cursor-pointer border px-0.5 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] ${
                          active
                            ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                            : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {readingPaperCopy.leadingLabels[opt.key]}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Independent Global Page Ground Section (clearly labeled in both light & dark modes) */}
            <div className="border-t border-[var(--border-hair)] pt-2">
              <div className="mb-1.5 flex items-baseline justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                <span className="tracking-[0.04em] text-[var(--ink-muted)]">
                  {readingPaperCopy.pageSectionTitle}
                </span>
                <span className="text-[var(--ink-secondary)]">{activePageLabel}</span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {V6_PAPERS.map((p) => {
                  const active = paper === p.key;
                  const groundHex = isDark ? p.nightHex : p.dayHex;
                  const label = getPagePaperLabel(p);
                  return (
                    <button
                      key={p.key}
                      type="button"
                      aria-pressed={active}
                      aria-label={label}
                      title={label}
                      onClick={() => applyPaperToDom(p.key, true)}
                      className="group flex min-h-[44px] w-full cursor-pointer flex-col items-center justify-center gap-1 border-0 bg-transparent p-0.5 text-center"
                    >
                      <span
                        aria-hidden="true"
                        style={{ backgroundColor: groundHex }}
                        className={`ps-swatch-color relative block h-[22px] w-[32px] border transition-colors duration-[140ms] ${
                          active
                            ? "border-[var(--zone-accent)] ring-1 ring-[var(--zone-accent)] ring-offset-1 ring-offset-[var(--bg-sheet)]"
                            : "border-[var(--border-control)] group-hover:border-[var(--ink-primary)]"
                        }`}
                      >
                        {active ? (
                          <span
                            className="absolute right-[2px] bottom-[2px] h-[4px] w-[4px]"
                            style={{ backgroundColor: "var(--zone-accent)" }}
                          />
                        ) : null}
                      </span>
                      <span
                        className={`font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium ${
                          active
                            ? "text-[var(--zone-accent-ink)] underline underline-offset-[0.2em]"
                            : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        {label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Keep the expandable font library below the common appearance controls. */}
            <div className="border-t border-[var(--border-hair)] pt-2">
              <ReadingFontPicker />
            </div>
          </div>
        ) : (
          <>
            <div className="mb-2 flex items-baseline justify-between gap-2 border-b border-[var(--border-hair)] pb-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
              <span className="tracking-[0.06em] text-[var(--ink-muted)]">
                {prologue.paperSelectorTitle}
              </span>
              <span className="text-[var(--ink-secondary)]">{activePageLabel}</span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {V6_PAPERS.map((p) => {
                const active = paper === p.key;
                const groundHex = isDark ? p.nightHex : p.dayHex;
                const label = getPagePaperLabel(p);
                return (
                  <button
                    key={p.key}
                    type="button"
                    aria-pressed={active}
                    aria-label={label}
                    title={label}
                    onClick={() => applyPaperToDom(p.key, true)}
                    className="group flex min-h-[44px] w-full cursor-pointer flex-col items-center justify-center gap-1 border-0 bg-transparent p-0.5 text-center"
                  >
                    <span
                      aria-hidden="true"
                      style={{ backgroundColor: groundHex }}
                      className={`ps-swatch-color relative block h-[24px] w-[30px] border transition-colors duration-[140ms] ${
                        active
                          ? "border-[var(--zone-accent)] ring-1 ring-[var(--zone-accent)] ring-offset-1 ring-offset-[var(--bg-sheet)]"
                          : "border-[var(--border-control)] group-hover:border-[var(--ink-primary)]"
                      }`}
                    >
                      {active ? (
                        <span
                          className="absolute right-[2px] bottom-[2px] h-[4px] w-[4px]"
                          style={{ backgroundColor: "var(--zone-accent)" }}
                        />
                      ) : null}
                    </span>
                    <span
                      className={`font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium ${
                        active
                          ? "text-[var(--zone-accent-ink)] underline underline-offset-[0.2em]"
                          : "text-[var(--ink-secondary)]"
                      }`}
                    >
                      {label}
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
