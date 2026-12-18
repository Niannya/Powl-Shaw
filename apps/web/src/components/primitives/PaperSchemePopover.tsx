"use client";

import { READING_PAPER_COPY } from "@/config/site-copy";
import { useSiteCopy } from "@/lib/ui/site-copy-context";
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
  applyReadingNightPaperToDom,
  READING_DAY_PAPER_OPTIONS,
  READING_NIGHT_PAPER_OPTIONS,
  useAppearanceState,
  V6_PAPERS,
} from "@/lib/ui/appearance";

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
  /** When true (reading pages only), displays a dedicated Reading Paper section above the global Page Ground section. */
  showReadingPaper?: boolean;
  className?: string;
}

/**
 * V6 Standalone Four-Paper Scheme Popover (`02 §3.1, §5.2`):
 * - Decoupled from Day/Night switching: dedicated to selecting the four global paper grounds
 *   (`washi / porcelain / dawn / gallery`), with swatches synced live to the active day/night scheme.
 * - On reading pages (`showReadingPaper`), adds a primary Reading Paper section above the global ground
 *   section with 5 Day / 5 Night palettes stored independently per Day & Night mode.
 * - Frameless, background-free 1.35px square/miter stacked-sheets trigger matching `DayNightToggle`.
 * - Uses native `popoverTarget` + `popover="auto"` + `@supports` CSS Anchor Positioning with fixed fallback;
 *   selecting a paper keeps the popover open for immediate side-by-side comparison.
 */
export function PaperSchemePopover({
  compact = false,
  variant = "default",
  showReadingPaper = false,
  className = "",
}: Readonly<PaperSchemePopoverProps>) {
  const catalog = useSiteCopy();

  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
  const popoverId = `ps-paper-scheme-${safeId}`;
  const anchorName = `--ps-paper-anchor-${safeId}`;

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const { paper, readingDayPaper, readingNightPaper, effectiveTheme } = useAppearanceState();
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
        setPanelPos({
          top: Math.round(rect.bottom + 8),
          right: Math.max(12, Math.round(window.innerWidth - rect.right)),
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
  }, [supportsAnchor]);

  const { prologue } = catalog;
  const triggerStyle = supportsAnchor ? ({ anchorName } as CSSProperties) : undefined;
  const popoverStyle: CSSProperties = supportsAnchor
    ? ({ positionAnchor: anchorName } as CSSProperties)
    : {
        position: "fixed",
        top: `${panelPos.top}px`,
        right: `${panelPos.right}px`,
        left: "auto",
        bottom: "auto",
        margin: 0,
      };

  const sizeClass = compact
    ? "h-[44px] w-[44px]"
    : variant === "eyebrow"
      ? "h-[28px] w-[28px] [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:w-[44px]"
      : "h-[34px] w-[34px] [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:w-[44px]";

  const iconSizeClass = variant === "eyebrow" ? "h-[15px] w-[15px]" : "h-[19px] w-[19px]";

  const isDark = effectiveTheme === "dark";
  const activeReadingLabel = isDark
    ? READING_PAPER_COPY.nightLabels[readingNightPaper]
    : READING_PAPER_COPY.dayLabels[readingDayPaper];
  const activePagePaper = V6_PAPERS.find((item) => item.key === paper);
  const activePageLabel = activePagePaper ? prologue[activePagePaper.label] : "";
  const triggerAriaLabel = showReadingPaper
    ? READING_PAPER_COPY.readerPopoverAria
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
          {/* Foreground folded paper sheet */}
          <path d="M4.5 6.5H13L16.5 10V20.5H4.5Z" />
          <path d="M13 6.5V10H16.5" />
          {/* Background offset stacked sheet edge */}
          <path d="M8 6.5V3.5H19.5V17H16.5" />
        </svg>
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        data-anchored={supportsAnchor ? "true" : "false"}
        style={popoverStyle}
        aria-label={
          showReadingPaper ? READING_PAPER_COPY.readerPopoverAria : prologue.paperSelectorTitle
        }
        className={`ps-paper-popover w-auto max-w-[calc(100vw-24px)] ${
          showReadingPaper ? "min-w-[248px]" : "min-w-[164px]"
        }`}
      >
        {showReadingPaper ? (
          <div className="mb-3.5 border-b border-[var(--border-hair)] pb-3">
            <div className="mb-2 flex items-baseline justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
              <span className="tracking-[0.08em] text-[var(--ink-muted)]">
                {READING_PAPER_COPY.readingSectionTitle}
              </span>
              <span className="text-[var(--ink-secondary)]">
                {activeReadingLabel} ·{" "}
                {isDark ? READING_PAPER_COPY.nightModeTag : READING_PAPER_COPY.dayModeTag}
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {(isDark ? READING_NIGHT_PAPER_OPTIONS : READING_DAY_PAPER_OPTIONS).map((opt) => {
                const active = isDark ? readingNightPaper === opt.key : readingDayPaper === opt.key;
                const label = isDark
                  ? READING_PAPER_COPY.nightLabels[
                      opt.key as keyof typeof READING_PAPER_COPY.nightLabels
                    ]
                  : READING_PAPER_COPY.dayLabels[
                      opt.key as keyof typeof READING_PAPER_COPY.dayLabels
                    ];
                const hint = isDark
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
                      if (isDark) {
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
                    className="group flex min-h-[44px] cursor-pointer flex-col items-center justify-center gap-1 border-0 bg-transparent p-0.5 text-center"
                  >
                    <span
                      aria-hidden="true"
                      style={{ backgroundColor: opt.sheetHex }}
                      className={`ps-swatch-color relative flex h-[28px] w-[32px] flex-col items-start justify-center gap-[3px] border px-[5px] transition-colors duration-[140ms] ${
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
        ) : null}

        <div className="mb-2.5 flex items-baseline justify-between gap-2 border-b border-[var(--border-hair)] pb-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
          <span className="tracking-[0.08em] text-[var(--ink-muted)]">
            {showReadingPaper ? READING_PAPER_COPY.pageSectionTitle : prologue.paperSelectorTitle}
          </span>
          {showReadingPaper && activePageLabel ? (
            <span className="text-[var(--ink-secondary)]">{activePageLabel}</span>
          ) : null}
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {V6_PAPERS.map((p) => {
            const active = paper === p.key;
            const groundHex = isDark ? p.nightHex : p.dayHex;
            return (
              <button
                key={p.key}
                type="button"
                aria-pressed={active}
                aria-label={prologue[p.label]}
                title={prologue[p.label]}
                onClick={() => applyPaperToDom(p.key, true)}
                className="flex h-[36px] w-[30px] cursor-pointer items-center justify-center border-0 bg-transparent p-0 [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:w-[44px]"
              >
                <span
                  aria-hidden="true"
                  style={{ backgroundColor: groundHex }}
                  className={`ps-swatch-color block h-[26px] w-[26px] border transition-colors duration-[140ms] ${
                    active
                      ? "border-[var(--zone-accent)] ring-1 ring-[var(--zone-accent)] ring-offset-1 ring-offset-[var(--bg-sheet)]"
                      : "border-[var(--border-control)] hover:border-[var(--ink-primary)]"
                  }`}
                />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
