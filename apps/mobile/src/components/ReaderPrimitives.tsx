/*
 * Refactoring UI Step 1-3 Constraint Brief (ReaderPrimitives):
 * - Content Ranking: Primary = Book prose & active chapter opener | Secondary = Active slip controls (`--bg-sheet` floating inside `--bg-whisper` trough) | Tertiary = Running header/footer (`>= 96% --ink-muted`)
 * - Actions: Single tap on 4 swatches inks in 120ms and remains docked with in-place `✓ 已划线 · 撤销` (`✓ 撤销` in 92px compact mode); TypographyDrawer main face <= 316px zero-scroll with <= 6 borders
 * - Accessibility: All interactive targets >= 44x44px; drag handle interactive 88x44px button; SVG wave preview; native Esc/dismiss on JumpMemorySlip
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { DayNightToggle, Fleuron, Icon, Stamp } from "@/components/primitives";
import {
  computeOpticalFontSize,
  computePaperIndex,
  DAY_READING_PAPERS,
  MOBILE_READING_FONTS,
  NIGHT_READING_PAPERS,
  solveExtraDimPalette,
  type DayReadingPaper,
  type ExtraDimLevel,
  type HighlightColor,
  type HighlightStyle,
  type NightReadingPaper,
} from "@/lib/mobile-tokens";

export type PureFootnoteRun =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "em"; readonly text: string }
  | { readonly type: "strong"; readonly text: string }
  | { readonly type: "sup"; readonly text: string }
  | { readonly type: "sub"; readonly text: string }
  | { readonly type: "break" };

export interface JumpMemoryEntry {
  readonly id: string;
  readonly chapterTitle: string;
  readonly excerpt: string;
  readonly progressText: string;
}

const HIGHLIGHT_COLOR_META: readonly {
  readonly key: HighlightColor;
  readonly label: string;
  readonly cssVar: string;
}[] = [
  { key: "red", label: "红", cssVar: "var(--mark-red)" },
  { key: "green", label: "绿", cssVar: "var(--mark-green)" },
  { key: "yellow", label: "黄", cssVar: "var(--mark-yellow)" },
  { key: "gray", label: "灰", cssVar: "var(--mark-gray)" },
];

const HIGHLIGHT_STYLE_META: readonly {
  readonly key: HighlightStyle;
  readonly label: string;
}[] = [
  { key: "fill", label: "底色" },
  { key: "line", label: "直线" },
  { key: "wave", label: "波浪" },
];

export function buildReadingSurfaceVars(params: {
  isDark: boolean;
  dayPaper: DayReadingPaper;
  nightPaper: NightReadingPaper;
  extraDim: ExtraDimLevel;
}): CSSProperties {
  if (!params.isDark) {
    const p = DAY_READING_PAPERS.find((x) => x.key === params.dayPaper) ?? DAY_READING_PAPERS[0]!;
    return {
      "--bg-sheet": p.sheet,
      "--bg-whisper": p.whisper,
      "--ink-primary": p.ink1,
      "--ink-secondary": p.ink2,
      "--ink-muted": p.ink3,
      "--border-control": p.borderControl,
      "--accent-vermilion": p.redDisplay,
      "--accent-vermilion-ink": p.redText,
      "--zone-salon-ink": p.salonText,
      "--mark-red": p.redDisplay,
      "--mark-green": p.salonText,
      "--mark-yellow": p.yellowMark,
      "--mark-gray": p.ink2,
    } as CSSProperties;
  }

  const solved = solveExtraDimPalette(params.nightPaper, params.extraDim);
  return {
    "--bg-sheet": solved.sheet,
    "--bg-whisper": solved.whisper,
    "--ink-primary": solved.ink1,
    "--ink-secondary": solved.ink2,
    "--ink-muted": solved.ink3,
    "--accent-vermilion": solved.redDisplay,
    "--accent-vermilion-ink": solved.redText,
    "--zone-salon-ink": solved.salonText,
    "--mark-red": solved.redDisplay,
    "--mark-green": solved.salonText,
    "--mark-yellow": solved.yellowMark,
    "--mark-gray": solved.grayMark,
  } as CSSProperties;
}

/**
 * Left-Aligned Staggered Chapter Opener (`BookTitleBlock` lineage, `V-12 / A5`).
 */
export function ChapterOpener({
  ordinalLabel,
  title,
  epigraph,
  genre = "fiction",
  bookmarked = false,
}: Readonly<{
  ordinalLabel?: string;
  title: string;
  epigraph?: string;
  genre?: "fiction" | "poetry" | "drama" | "commentary";
  bookmarked?: boolean;
}>) {
  const hasBuiltInOrdinal = /^(?:第[一二三四五六七八九十百千0-9]+[章节回部篇]|Chapter\s+\d+)/i.test(
    title.trim(),
  );
  const showOrdinal = Boolean(ordinalLabel && !hasBuiltInOrdinal);

  return (
    <header className="relative pt-7 pb-4">
      {bookmarked ? <span aria-label="本页已加书签" className="ps-bookmark-corner" /> : null}
      {showOrdinal ? (
        <div className="ps-ui-micro ps-tabular mb-1.5 text-[var(--ink-muted)]">{ordinalLabel}</div>
      ) : null}
      <h2
        className="ps-display-title m-0 font-medium tracking-[0.03em] text-[var(--ink-primary)]"
        style={{ fontSize: "1.4em", lineHeight: 1.35 }}
      >
        {title}
      </h2>
      {epigraph ? (
        <p className="mt-2.5 mb-0 pl-[2em] font-[family-name:var(--font-marginalia)] text-[0.88em] leading-[1.7] text-[var(--ink-secondary)]">
          {epigraph}
        </p>
      ) : null}
      {genre !== "fiction" ? <span className="sr-only">文体：{genre}</span> : null}
    </header>
  );
}

/**
 * Pure-data `runs` In-Place Footnote Slip (`V-11`, zero HTML string crossing boundary).
 */
export function FootnoteSlip({
  label,
  runs,
  onJumpToOrigin,
  onClose,
}: Readonly<{
  label: string;
  runs: readonly PureFootnoteRun[];
  onJumpToOrigin?: () => void;
  onClose: () => void;
}>) {
  return (
    <aside
      aria-label={`脚注 ${label}`}
      className="border-t border-[var(--border-hair)] bg-[var(--bg-whisper)] px-4 py-3 text-[var(--ink-primary)]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="ps-ui-micro text-[var(--ink-secondary)]">{label}</span>
        <div className="flex items-center gap-1">
          {onJumpToOrigin ? (
            <button
              type="button"
              onClick={onJumpToOrigin}
              className="inline-flex min-h-[44px] items-center gap-1 border-0 bg-transparent px-2 ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
            >
              <span>前往原注位置</span>
              <Icon name="chevron-right" size={14} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭脚注"
            className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      </div>
      <p className="ps-prose-body mt-1 mb-0 font-[family-name:var(--font-marginalia)] text-[0.875rem] leading-[1.7] text-[var(--ink-primary)]">
        {runs.map((run, idx) => {
          if (run.type === "break") return <br key={idx} />;
          if (run.type === "em") return <em key={idx}>{run.text}</em>;
          if (run.type === "strong") return <strong key={idx}>{run.text}</strong>;
          if (run.type === "sup") return <sup key={idx}>{run.text}</sup>;
          if (run.type === "sub") return <sub key={idx}>{run.text}</sub>;
          return <span key={idx}>{run.text}</span>;
        })}
      </p>
    </aside>
  );
}

/**
 * Frameless-Divider Inserted-Slip Selection Dock (`V-10 / A6`):
 * - `H >= 500`: Exact 136px border-box 3-band (`44 + 44 + 48`), zero internal vertical dividers.
 * - `H < 500`: Exact 92px border-box 2-row compact dock (`44 + 48`) with `✓ 撤销` compact undo.
 * - All controls satisfy >= 44x44px touch targets and valid SVG wave previews.
 */
export function SelectionDock({
  selectedCharCount,
  activeColor,
  activeStyle,
  isHighlighted,
  isCoReading = false,
  compactHeight = false,
  narrowLabels = false,
  onSelectStyle,
  onSelectColor,
  onUndoHighlight,
  onAction,
  onClose,
}: Readonly<{
  selectedCharCount: number;
  activeColor: HighlightColor;
  activeStyle: HighlightStyle;
  isHighlighted: boolean;
  isCoReading?: boolean;
  compactHeight?: boolean;
  narrowLabels?: boolean;
  onSelectStyle: (style: HighlightStyle) => void;
  onSelectColor: (color: HighlightColor) => void;
  onUndoHighlight: () => void;
  onAction: (action: "copy" | "note" | "card" | "lookup" | "more") => void;
  onClose: () => void;
}>) {
  const noteLabel = isCoReading
    ? narrowLabels
      ? "批注"
      : "写批注"
    : narrowLabels
      ? "笔记"
      : "写笔记";
  const cardLabel = narrowLabels ? "书摘图" : "生成图片";

  const renderStyleSwatchGlyph = (style: HighlightStyle) => {
    const styleProps: CSSProperties =
      style === "fill"
        ? {
            backgroundColor: "color-mix(in oklab, var(--accent-vermilion) 14%, var(--bg-sheet))",
            borderBottom: "1px solid var(--accent-vermilion)",
            paddingInline: "3px",
          }
        : style === "line"
          ? {
              textDecorationLine: "underline",
              textDecorationStyle: "solid",
              textDecorationColor: "var(--ink-primary)",
              textUnderlineOffset: "3px",
            }
          : {
              textDecorationLine: "underline",
              textDecorationStyle: "wavy",
              textDecorationColor: "var(--ink-primary)",
              textUnderlineOffset: "3px",
            };
    return (
      <span className="font-[family-name:var(--font-body-serif)] text-[14px]" style={styleProps}>
        文
      </span>
    );
  };

  const renderColorPreviewSample = (cssVar: string) => {
    if (activeStyle === "fill") {
      return (
        <span
          aria-hidden="true"
          className="inline-block h-[10px] w-[22px] shrink-0"
          style={{
            backgroundColor: `color-mix(in oklab, ${cssVar} 18%, var(--bg-sheet))`,
            borderBottom: `1.5px solid ${cssVar}`,
          }}
        />
      );
    }
    if (activeStyle === "line") {
      return (
        <span
          aria-hidden="true"
          className="inline-block h-[2px] w-[22px] shrink-0"
          style={{ backgroundColor: cssVar }}
        />
      );
    }
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 8"
        width={22}
        height={8}
        fill="none"
        className="shrink-0"
      >
        <path
          d="M1 5 Q4 1 7 5 T13 5 T19 5 T23 5"
          stroke={cssVar}
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  };

  if (compactHeight) {
    /* 92px border-box (44 + 48) Compact Landscape / Split-Screen Mode (`V-10`) */
    return (
      <div
        role="toolbar"
        aria-label="划词标注工具栏"
        className="box-border w-full max-w-[600px] border border-[var(--border-control)] bg-[var(--bg-sheet)]"
        style={{
          minHeight: "92px",
          borderTop: "1.5px solid var(--ink-primary)",
          boxShadow: "var(--shadow-popover)",
        }}
      >
        {/* Row 1 (44px, --bg-whisper trough, all controls >= 44x44px) */}
        <div className="flex h-[44px] items-center justify-between gap-1 bg-[var(--bg-whisper)] px-1.5">
          <div className="flex shrink-0 items-center">
            {isHighlighted ? (
              <button
                type="button"
                onClick={onUndoHighlight}
                aria-label="已划线，点击撤销"
                className="inline-flex h-[44px] min-w-[44px] items-center whitespace-nowrap border-0 bg-transparent px-2 ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
              >
                ✓ 撤销
              </button>
            ) : (
              <span className="ps-ui-micro ps-tabular whitespace-nowrap px-2 text-[var(--ink-muted)]">
                已选 {selectedCharCount} 字
              </span>
            )}
          </div>

          <div role="group" aria-label="划线样式" className="flex shrink-0 items-center">
            {HIGHLIGHT_STYLE_META.map((s) => {
              const pressed = activeStyle === s.key;
              return (
                <button
                  key={s.key}
                  type="button"
                  aria-pressed={pressed}
                  aria-label={s.label}
                  onClick={() => onSelectStyle(s.key)}
                  className={`inline-flex h-[44px] w-[44px] items-center justify-center border-0 cursor-pointer ${
                    pressed
                      ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                      : "bg-transparent text-[var(--ink-secondary)]"
                  }`}
                  style={pressed ? { boxShadow: "inset 0 -2px 0 var(--ink-primary)" } : undefined}
                >
                  {renderStyleSwatchGlyph(s.key)}
                </button>
              );
            })}
          </div>

          <div role="group" aria-label="划线颜色" className="flex shrink-0 items-center">
            {HIGHLIGHT_COLOR_META.map((c) => {
              const active = isHighlighted && activeColor === c.key;
              return (
                <button
                  key={c.key}
                  type="button"
                  aria-label={`${c.label}色划线`}
                  aria-pressed={active}
                  onClick={() => onSelectColor(c.key)}
                  className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent cursor-pointer"
                >
                  <span
                    className="inline-flex h-[22px] w-[22px] items-center justify-center"
                    style={{
                      border: `2px solid ${c.cssVar}`,
                      backgroundColor: active
                        ? `color-mix(in oklab, ${c.cssVar} 20%, var(--bg-sheet))`
                        : "var(--bg-sheet)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    {active ? <Icon name="check" size={11} /> : null}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭划词工具栏"
            className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        {/* Row 2 (48px, --bg-sheet actions) */}
        <div className="flex min-h-[46px] flex-wrap items-center justify-around px-1">
          {(
            [
              ["copy", "复制"],
              ["note", noteLabel],
              ["card", cardLabel],
              ["lookup", "查词"],
              ["more", "更多"],
            ] as const
          ).map(([key, text]) => (
            <button
              key={key}
              type="button"
              aria-label={key === "card" ? "生成书摘图" : text}
              onClick={() => onAction(key)}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center whitespace-nowrap border-0 bg-transparent px-2 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
            >
              {text}
            </button>
          ))}
        </div>
      </div>
    );
  }

  /* 136px border-box (44 + 44 + 48) Standard 3-Band Inserted-Slip Dock (`V-10 / A6`) */
  return (
    <div
      role="toolbar"
      aria-label="划词标注工具栏"
      className="box-border w-full max-w-[520px] border border-[var(--border-control)] bg-[var(--bg-sheet)]"
      style={{
        minHeight: "136px",
        borderTop: "1.5px solid var(--ink-primary)",
        boxShadow: "var(--shadow-popover)",
      }}
    >
      {/* Band 1 (44px, --bg-whisper recessed trough, zero hard bottom border) */}
      <div className="flex h-[44px] items-center justify-between gap-1 bg-[var(--bg-whisper)] px-1.5">
        <div className="flex shrink-0 items-center">
          {isHighlighted ? (
            <div className="flex items-center whitespace-nowrap pl-1">
              <span className="ps-ui-micro whitespace-nowrap text-[var(--ink-primary)]">
                ✓ 已划线
              </span>
              <span aria-hidden="true" className="px-0.5 text-[var(--ink-muted)]">
                ·
              </span>
              <button
                type="button"
                onClick={onUndoHighlight}
                className="inline-flex h-[44px] min-w-[44px] items-center justify-center whitespace-nowrap border-0 bg-transparent px-1 ps-ui-micro text-[var(--accent-vermilion-ink)] underline underline-offset-4 cursor-pointer"
              >
                撤销
              </button>
            </div>
          ) : (
            <span className="ps-ui-micro ps-tabular whitespace-nowrap pl-1.5 text-[var(--ink-muted)]">
              已选 {selectedCharCount} 字
            </span>
          )}
        </div>

        <div role="group" aria-label="划线样式" className="flex shrink-0 items-center">
          {HIGHLIGHT_STYLE_META.map((s) => {
            const pressed = activeStyle === s.key;
            return (
              <button
                key={s.key}
                type="button"
                aria-pressed={pressed}
                aria-label={s.label}
                onClick={() => onSelectStyle(s.key)}
                className={`inline-flex h-[44px] min-w-[44px] items-center justify-center border-0 px-1.5 cursor-pointer ${
                  pressed
                    ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                    : "bg-transparent text-[var(--ink-secondary)]"
                }`}
                style={pressed ? { boxShadow: "inset 0 -2px 0 var(--ink-primary)" } : undefined}
              >
                {renderStyleSwatchGlyph(s.key)}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="关闭划词工具栏"
          className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
        >
          <Icon name="x" size={16} />
        </button>
      </div>

      {/* Band 2 (44px, pure --bg-sheet, 4 open swatches dynamically synced with activeStyle) */}
      <div
        role="group"
        aria-label="划线颜色"
        className="grid h-[44px] grid-cols-4 items-center px-1.5"
      >
        {HIGHLIGHT_COLOR_META.map((c) => {
          const active = isHighlighted && activeColor === c.key;
          return (
            <button
              key={c.key}
              type="button"
              aria-pressed={active}
              aria-label={`${c.label}色`}
              onClick={() => onSelectColor(c.key)}
              className="flex h-[44px] min-w-[44px] items-center justify-center gap-1.5 bg-transparent px-1 cursor-pointer"
              style={{
                border: active ? `1.5px solid ${c.cssVar}` : "1.5px solid transparent",
              }}
            >
              {renderColorPreviewSample(c.cssVar)}
              <span className="ps-ui-micro whitespace-nowrap text-[var(--ink-primary)]">
                {c.label}
              </span>
              {active ? (
                <Icon name="check" size={11} className="text-[var(--ink-primary)]" />
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Band 3 (46px inside 136px border-box, inset 12px horizontal hairline via pseudo-border, ZERO vertical dividers) */}
      <div className="relative flex min-h-[46px] flex-wrap items-center justify-around px-1">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-3 left-3 h-[1px] bg-[var(--border-hair)]"
        />
        {(
          [
            ["copy", "复制"],
            ["note", noteLabel],
            ["card", cardLabel],
            ["lookup", "查词"],
            ["more", "更多"],
          ] as const
        ).map(([key, text]) => (
          <button
            key={key}
            type="button"
            aria-label={key === "card" ? "生成书摘图" : text}
            onClick={() => onAction(key)}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center whitespace-nowrap border-0 bg-transparent px-1.5 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * <= 56dvh Half-Height Zero-Scroll Two-Level Typography Drawer (`V-25 / A6`).
 * - Total main-face height <= 314px (fits <= 56dvh even at 568px viewport with ZERO scrollbar).
 * - Total permanent borders <= 6; interface paper selector removed (lives in Profile Settings).
 * - Interactive 88x44px drag handle button; every interactive control >= 44x44px.
 */
export function TypographyDrawer({
  isDark,
  dayPaper,
  nightPaper,
  extraDim,
  baseFontSize,
  spacingPreset,
  fontKey,
  originalStyle,
  pageMode,
  writingMode,
  twoColumnAllowed,
  twoColumnEnabled,
  isCoReading = false,
  hideSharedBubbles = false,
  onToggleHideSharedBubbles,
  oneHandMode = false,
  onToggleOneHandMode,
  marginPreset = "normal",
  onChangeMarginPreset,
  customFontCount = 0,
  onImportFont,
  onToggleDark,
  onChangeDayPaper,
  onChangeNightPaper,
  onChangeExtraDim,
  onChangeBaseFontSize,
  onChangeSpacing,
  onChangeFont,
  onToggleOriginalStyle,
  onChangePageMode,
  onChangeWritingMode,
  onToggleTwoColumn,
  onDismiss,
}: Readonly<{
  isDark: boolean;
  dayPaper: DayReadingPaper;
  nightPaper: NightReadingPaper;
  extraDim: ExtraDimLevel;
  baseFontSize: number;
  spacingPreset: "compact" | "normal" | "relaxed";
  fontKey: string;
  originalStyle: boolean;
  pageMode: "cover" | "slide" | "scroll";
  writingMode: "horizontal" | "vertical";
  twoColumnAllowed: boolean;
  twoColumnEnabled: boolean;
  isCoReading?: boolean;
  hideSharedBubbles?: boolean;
  onToggleHideSharedBubbles?: () => void;
  oneHandMode?: boolean;
  onToggleOneHandMode?: () => void;
  marginPreset?: "narrow" | "normal" | "wide";
  onChangeMarginPreset?: (m: "narrow" | "normal" | "wide") => void;
  customFontCount?: number;
  onImportFont?: () => void;
  onToggleDark: () => void;
  onChangeDayPaper: (p: DayReadingPaper) => void;
  onChangeNightPaper: (p: NightReadingPaper) => void;
  onChangeExtraDim: (d: ExtraDimLevel) => void;
  onChangeBaseFontSize: (s: number) => void;
  onChangeSpacing: (p: "compact" | "normal" | "relaxed") => void;
  onChangeFont: (k: string) => void;
  onToggleOriginalStyle: () => void;
  onChangePageMode: (m: "cover" | "slide" | "scroll") => void;
  onChangeWritingMode: (m: "horizontal" | "vertical") => void;
  onToggleTwoColumn: () => void;
  onDismiss?: () => void;
}>) {
  const [subPanel, setSubPanel] = useState<"main" | "fonts" | "more">("main");
  const activeFont =
    MOBILE_READING_FONTS.find((f) => f.key === fontKey) ?? MOBILE_READING_FONTS[0]!;
  const opticalSize = computeOpticalFontSize(baseFontSize, activeFont.opticalScale);

  const papers = isDark ? NIGHT_READING_PAPERS : DAY_READING_PAPERS;
  const activePaperKey = isDark ? nightPaper : dayPaper;

  return (
    <section
      aria-label="排版设置"
      className="flex w-full flex-col overflow-hidden border-t border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
      style={{
        maxHeight: "min(56dvh, 440px)",
        boxShadow: "var(--shadow-popover)",
      }}
    >
      {subPanel === "main" ? (
        <div className="ps-drawer-scroll flex flex-col gap-1.5 px-4 pb-2.5">
          {/* Row 1 (44px): Title + Centered Interactive 88x44px Drag Handle + Original Style */}
          <div className="relative flex h-[44px] items-center justify-between">
            <h3 className="m-0 font-[family-name:var(--font-display-serif)] text-[1rem] font-medium">
              排版
            </h3>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="收起排版抽屉"
              className="absolute left-1/2 flex h-[44px] w-[88px] -translate-x-1/2 items-start justify-center border-0 bg-transparent pt-2 cursor-pointer"
            >
              <span
                aria-hidden="true"
                className="h-[3px] w-[32px] bg-[var(--border-control)] opacity-55"
              />
            </button>
            <button
              type="button"
              aria-pressed={originalStyle}
              onClick={onToggleOriginalStyle}
              className="inline-flex h-[44px] min-w-[44px] items-center gap-1.5 border-0 bg-transparent px-1 ps-ui-micro text-[var(--ink-secondary)] cursor-pointer"
            >
              <span>原作样式</span>
              <span
                className="px-1.5 py-0.5 text-[11px]"
                style={{
                  backgroundColor: originalStyle ? "var(--bg-whisper)" : "transparent",
                  color: originalStyle ? "var(--ink-primary)" : "var(--ink-muted)",
                }}
              >
                {originalStyle ? "开" : "关"}
              </span>
            </button>
          </div>

          {/* Row 2 (44px): Size + Spacing Combined Recessed Trough (zero extra borders) */}
          <div className="grid grid-cols-2 gap-2">
            <div className="grid h-[44px] grid-cols-3 items-center bg-[var(--bg-whisper)] p-0.5">
              <button
                type="button"
                aria-label="减小字号"
                onClick={() => onChangeBaseFontSize(Math.max(14, baseFontSize - 1))}
                className="h-[44px] min-w-[44px] border-0 bg-transparent font-[family-name:var(--font-body-serif)] text-[14px] text-[var(--ink-primary)] cursor-pointer"
              >
                A-
              </button>
              <span className="ps-tabular text-center font-[family-name:var(--font-mono)] text-[13px] text-[var(--ink-primary)]">
                {baseFontSize}
              </span>
              <button
                type="button"
                aria-label="增大字号"
                onClick={() => onChangeBaseFontSize(Math.min(26, baseFontSize + 1))}
                className="h-[44px] min-w-[44px] border-0 bg-transparent font-[family-name:var(--font-body-serif)] text-[15px] text-[var(--ink-primary)] cursor-pointer"
              >
                A+
              </button>
            </div>

            <div className="grid h-[44px] grid-cols-3 items-center bg-[var(--bg-whisper)] p-0.5">
              {(
                [
                  ["compact", "紧凑"],
                  ["normal", "标准"],
                  ["relaxed", "宽松"],
                ] as const
              ).map(([key, label]) => {
                const active = spacingPreset === key;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChangeSpacing(key)}
                    className={`h-[44px] border-0 ps-ui-micro cursor-pointer ${
                      active
                        ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-muted)]"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Row 3 (44px): DayNightToggle + 5 Square 36x30px Visual Swatches inside 44x44px Hitboxes */}
          <div className="flex h-[44px] items-center justify-between gap-1">
            <DayNightToggle isDark={isDark} onToggle={onToggleDark} />
            <div role="group" aria-label="阅读纸色" className="grid flex-1 grid-cols-5">
              {papers.map((paper) => {
                const selected = activePaperKey === paper.key;
                return (
                  <button
                    key={paper.key}
                    type="button"
                    aria-pressed={selected}
                    aria-label={`阅读纸色：${paper.label}`}
                    onClick={() =>
                      isDark
                        ? onChangeNightPaper(paper.key as NightReadingPaper)
                        : onChangeDayPaper(paper.key as DayReadingPaper)
                    }
                    className="flex h-[44px] min-w-[44px] items-center justify-center border-0 bg-transparent p-0 cursor-pointer"
                  >
                    <span
                      className="relative flex h-[30px] w-[36px] items-center justify-center font-[family-name:var(--font-body-serif)] text-[13px]"
                      style={{
                        backgroundColor: paper.sheet,
                        color: paper.ink1,
                        border: selected
                          ? `2px solid ${paper.ink1}`
                          : `1px solid ${paper.borderControl}`,
                      }}
                    >
                      <span>文</span>
                      {selected ? (
                        <span
                          aria-hidden="true"
                          className="absolute top-0 right-0 h-[6px] w-[6px]"
                          style={{
                            borderTop: `2px solid ${paper.redDisplay}`,
                            borderRight: `2px solid ${paper.redDisplay}`,
                          }}
                        />
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Row 4 (44px): Role-Aware Extra-Dim Scale */}
          <div className="flex h-[44px] items-center justify-between gap-2.5">
            <span className="ps-ui-micro shrink-0 text-[var(--ink-muted)]">极暗夜读</span>
            <div className="grid h-[44px] flex-1 grid-cols-4 bg-[var(--bg-whisper)] p-0.5">
              {([0, 15, 30, 45] as const).map((lvl) => {
                const active = extraDim === lvl;
                return (
                  <button
                    key={lvl}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChangeExtraDim(lvl)}
                    className={`h-[44px] min-w-[44px] border-0 ps-ui-micro ps-tabular cursor-pointer ${
                      active
                        ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-muted)]"
                    }`}
                  >
                    {lvl === 0 ? "关" : `${lvl}%`}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Row 5-6 (88px): Two Frameless Drill-In Rows (only 2 subtle row rules -> total permanent borders <= 6) */}
          <div className="flex flex-col border-t border-[var(--row-rule-l3)]">
            <button
              type="button"
              onClick={() => setSubPanel("fonts")}
              className="flex h-[44px] items-center justify-between border-0 bg-transparent px-0 text-left cursor-pointer"
            >
              <span className="ps-ui-micro text-[var(--ink-primary)]">字体</span>
              <span className="flex items-center gap-1 ps-ui-micro ps-tabular text-[var(--ink-muted)]">
                <span>
                  {activeFont.label} · {opticalSize.toFixed(1)}px
                </span>
                <Icon name="chevron-right" size={14} />
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSubPanel("more")}
              className="flex h-[44px] items-center justify-between border-0 border-t border-[var(--row-rule-l3)] bg-transparent px-0 text-left cursor-pointer"
            >
              <span className="ps-ui-micro text-[var(--ink-primary)]">更多排版</span>
              <span className="flex items-center gap-1 ps-ui-micro text-[var(--ink-muted)]">
                <span>翻页 / 横竖排 / 双栏</span>
                <Icon name="chevron-right" size={14} />
              </span>
            </button>
          </div>
        </div>
      ) : subPanel === "fonts" ? (
        /* Level 2: Single-Column Frameless Live Font Specimens (`A6`) */
        <div className="flex min-h-0 flex-1 flex-col px-4 pb-3">
          <div className="flex h-[44px] shrink-0 items-center justify-between">
            <button
              type="button"
              onClick={() => setSubPanel("main")}
              className="inline-flex h-[44px] min-w-[44px] items-center gap-1 border-0 bg-transparent px-0 font-[family-name:var(--font-display-serif)] text-[15px] text-[var(--ink-primary)] cursor-pointer"
            >
              <Icon name="chevron-left" size={16} />
              <span>字体</span>
            </button>
            <div className="flex items-center gap-2">
              <span className="ps-ui-micro text-[var(--ink-muted)]">
                本地导入字体 ({customFontCount}/5)
              </span>
              {onImportFont ? (
                <button
                  type="button"
                  onClick={onImportFont}
                  className="min-h-[44px] border-0 bg-transparent px-1 ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
                >
                  ＋ 导入字体
                </button>
              ) : null}
            </div>
          </div>
          <div className="ps-drawer-scroll flex flex-1 flex-col divide-y divide-[var(--border-hair)] pr-1.5">
            {MOBILE_READING_FONTS.map((f) => {
              const selected = f.key === fontKey;
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => onChangeFont(f.key)}
                  className="flex min-h-[48px] shrink-0 items-center justify-between gap-2 border-0 bg-transparent py-1.5 pl-2.5 text-left cursor-pointer"
                  style={{
                    borderLeft: selected ? "2px solid var(--ink-primary)" : "2px solid transparent",
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div
                      className="truncate text-[15px] text-[var(--ink-primary)]"
                      style={{ fontFamily: f.cssFamily }}
                    >
                      春山微雨，纸页留白
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="ps-ui-micro text-[var(--ink-secondary)]">{f.label}</span>
                    <span className="ps-tabular font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)]">
                      {f.opticalScale.toFixed(2)}×
                    </span>
                    {selected ? (
                      <Icon name="check" size={14} className="text-[var(--ink-primary)]" />
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        /* Level 2: More Typography */
        <div className="flex min-h-0 flex-1 flex-col gap-2 px-4 pb-3">
          <div className="flex h-[44px] shrink-0 items-center justify-between">
            <button
              type="button"
              onClick={() => setSubPanel("main")}
              className="inline-flex h-[44px] min-w-[44px] items-center gap-1 border-0 bg-transparent px-0 font-[family-name:var(--font-display-serif)] text-[15px] text-[var(--ink-primary)] cursor-pointer"
            >
              <Icon name="chevron-left" size={16} />
              <span>更多排版</span>
            </button>
          </div>
          <div className="ps-drawer-scroll flex flex-1 flex-col gap-2.5">
            <div className="flex items-center justify-between gap-3">
              <span className="ps-ui-micro text-[var(--ink-secondary)]">翻页方式</span>
              <div className="grid grid-cols-3 bg-[var(--bg-whisper)] p-0.5">
                {(
                  [
                    ["cover", "覆盖"],
                    ["slide", "平移"],
                    ["scroll", "上下滚动"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={pageMode === k}
                    onClick={() => onChangePageMode(k)}
                    className={`min-h-[44px] border-0 px-2.5 ps-ui-micro cursor-pointer ${
                      pageMode === k
                        ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-muted)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="ps-ui-micro text-[var(--ink-secondary)]">排印方向</span>
              <div className="grid grid-cols-2 bg-[var(--bg-whisper)] p-0.5">
                {(
                  [
                    ["horizontal", "横排"],
                    ["vertical", "竖排"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={writingMode === k}
                    onClick={() => onChangeWritingMode(k)}
                    className={`min-h-[44px] border-0 px-3 ps-ui-micro cursor-pointer ${
                      writingMode === k
                        ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-muted)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {onChangeMarginPreset ? (
              <div className="flex items-center justify-between gap-3">
                <span className="ps-ui-micro text-[var(--ink-secondary)]">页边距</span>
                <div className="grid grid-cols-3 bg-[var(--bg-whisper)] p-0.5">
                  {(
                    [
                      ["narrow", "窄"],
                      ["normal", "标准"],
                      ["wide", "宽"],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={marginPreset === k}
                      onClick={() => onChangeMarginPreset(k)}
                      className={`min-h-[44px] border-0 px-3 ps-ui-micro cursor-pointer ${
                        marginPreset === k
                          ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                          : "bg-transparent text-[var(--ink-muted)]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-3 border-t border-[var(--row-rule-l3)] pt-2">
              <div className="flex flex-col">
                <span className="ps-ui-micro text-[var(--ink-primary)]">双栏对页</span>
                {!twoColumnAllowed ? (
                  <span className="ps-ui-micro text-[var(--ink-muted)]">
                    当前屏宽每栏不足 18 字，已保持单栏
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                disabled={!twoColumnAllowed}
                aria-pressed={twoColumnEnabled}
                onClick={onToggleTwoColumn}
                className="min-h-[44px] min-w-[44px] border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] disabled:opacity-45 cursor-pointer"
              >
                {twoColumnEnabled && twoColumnAllowed ? "开" : "关"}
              </button>
            </div>

            {onToggleOneHandMode ? (
              <div className="flex items-center justify-between gap-3 border-t border-[var(--row-rule-l3)] pt-2">
                <span className="ps-ui-micro text-[var(--ink-primary)]">单手模式</span>
                <button
                  type="button"
                  aria-pressed={oneHandMode}
                  onClick={onToggleOneHandMode}
                  className="min-h-[44px] min-w-[44px] border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                >
                  {oneHandMode ? "开" : "关"}
                </button>
              </div>
            ) : null}

            {isCoReading && onToggleHideSharedBubbles ? (
              <div className="flex items-center justify-between gap-3 border-t border-[var(--row-rule-l3)] pt-2">
                <div className="flex flex-col">
                  <span className="ps-ui-micro text-[var(--ink-primary)]">
                    {hideSharedBubbles ? "显示批注" : "隐藏批注"}
                  </span>
                  <span className="ps-ui-micro text-[var(--ink-muted)]">
                    按书记忆，切换章节不重置
                  </span>
                </div>
                <button
                  type="button"
                  aria-pressed={!hideSharedBubbles}
                  onClick={onToggleHideSharedBubbles}
                  className="min-h-[44px] border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                >
                  {hideSharedBubbles ? "已隐藏 · 点击显示" : "显示中 · 点击隐藏"}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Jump-History 3-Step Memory Slip (`V-19`) with Esc dismissal and 44x44px hit targets.
 */
export function JumpMemorySlip({
  entries,
  onJump,
  onClose,
}: Readonly<{
  entries: readonly JumpMemoryEntry[];
  onJump: (entry: JumpMemoryEntry) => void;
  onClose: () => void;
}>) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label="最近 3 次跳转位置"
      className="w-full max-w-[320px] border border-[var(--border-control)] bg-[var(--bg-sheet)] p-2.5"
      style={{ boxShadow: "var(--shadow-popover)" }}
    >
      <div className="flex items-center justify-between">
        <span className="ps-ui-micro pl-1 text-[var(--ink-muted)]">返回原位置 · 最近 3 步</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭记忆笺"
          className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      <div className="flex flex-col divide-y divide-[var(--row-rule-l3)]">
        {entries.slice(0, 3).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onJump(item)}
            className="flex min-h-[44px] flex-col items-start justify-center border-0 bg-transparent px-1 py-1.5 text-left cursor-pointer"
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="truncate ps-ui-micro text-[var(--ink-primary)]">
                {item.chapterTitle}
              </span>
              <span className="ps-tabular shrink-0 font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)]">
                {item.progressText}
              </span>
            </div>
            <span className="mt-0.5 line-clamp-1 font-[family-name:var(--font-marginalia)] text-[12.5px] text-[var(--ink-secondary)]">
              “{item.excerpt}”
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Single-Slip 3-Window TXT Encoding Preview (`§6.3`).
 */
export function TxtEncodingPreviewSlip({
  initialEncoding = "Big5",
  previewWindows,
  onApplyEncoding,
  onClose,
}: Readonly<{
  initialEncoding?: "UTF-8" | "GB18030" | "Big5" | "UTF-16";
  previewWindows?: readonly {
    readonly percent: number;
    readonly utf8: string;
    readonly gb18030: string;
    readonly big5: string;
    readonly utf16: string;
  }[];
  onApplyEncoding?: (encoding: "utf-8" | "gb18030" | "big5" | "utf-16le") => void;
  onClose?: () => void;
}> = {}) {
  const [encoding, setEncoding] = useState<"UTF-8" | "GB18030" | "Big5" | "UTF-16">(
    initialEncoding,
  );

  const windows = useMemo(() => {
    if (previewWindows && previewWindows.length >= 3) {
      const pick = (w: (typeof previewWindows)[number]) =>
        encoding === "UTF-8"
          ? w.utf8.slice(0, 180)
          : encoding === "GB18030"
            ? w.gb18030.slice(0, 180)
            : encoding === "Big5"
              ? w.big5.slice(0, 180)
              : w.utf16.slice(0, 180);
      return {
        head: pick(previewWindows[0]!),
        mid: pick(previewWindows[1]!),
        tail: pick(previewWindows[2]!),
      };
    }
    if (encoding === "Big5") {
      return {
        head: "第一章 遠行的鐘聲\n清晨六點，碼頭的霧還未散盡，他把那冊抄本夾進大衣內袋。",
        mid: "「你還記得中文排版的間距嗎？」老人抬起頭，窗外正好有渡輪鳴笛。",
        tail: "尾聲：當最後一頁合上，港口只剩潮水拍打石階的回音。",
      };
    }
    if (encoding === "GB18030") {
      return {
        head: "第一章 遠行的鐘聲（Big5/GB18030 重疊字樣對照）\n清晨六點，碼頭的霧還未散盡。",
        mid: "「你還記得いゅ排版的間距嗎？」（雙合法重疊字節示例）",
        tail: "尾聲：當最後一頁合上，港口只剩潮水拍打石階的回音。",
      };
    }
    return {
      head: "һ Զе\n峿㣬ͷδɢ",
      mid: "Űļ",
      tail: "βһҳϣۿֻʣˮ",
    };
  }, [encoding, previewWindows]);

  const toCodec = (label: typeof encoding) =>
    label === "UTF-8"
      ? "utf-8"
      : label === "GB18030"
        ? "gb18030"
        : label === "Big5"
          ? "big5"
          : "utf-16le";

  return (
    <div className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4">
      <div className="flex items-center justify-between border-b border-[var(--border-hair)] pb-1">
        <span className="font-[family-name:var(--font-display-serif)] text-[15px] text-[var(--ink-primary)]">
          文本编码
        </span>
        <div className="flex items-center gap-1">
          {(["UTF-8", "GB18030", "Big5", "UTF-16"] as const).map((enc) => (
            <button
              key={enc}
              type="button"
              aria-pressed={encoding === enc}
              onClick={() => setEncoding(enc)}
              className="min-h-[44px] min-w-[44px] border-0 bg-transparent px-1.5 font-[family-name:var(--font-mono)] text-[12px] cursor-pointer"
              style={{
                color: encoding === enc ? "var(--ink-primary)" : "var(--ink-muted)",
                borderBottom:
                  encoding === enc ? "2px solid var(--ink-primary)" : "2px solid transparent",
              }}
            >
              {enc}
            </button>
          ))}
          {onClose ? (
            <button
              type="button"
              aria-label="关闭编码预览"
              onClick={onClose}
              className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
            >
              <Icon name="x" size={16} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Single slip with 3 dashed vertical slices: 0% / 50% / 98% */}
      <div className="mt-3 flex flex-col divide-y divide-dashed divide-[var(--border-hair)] bg-[var(--bg-whisper)] p-3">
        {(
          [
            ["首段 · 0%", windows.head],
            ["中段 · 50%", windows.mid],
            ["末尾 · 98%", windows.tail],
          ] as const
        ).map(([label, sample]) => (
          <div key={label} className="py-2 first:pt-0 last:pb-0">
            <div className="ps-ui-micro text-[11px] text-[var(--ink-muted)]">{label}</div>
            <p className="mt-1 mb-0 whitespace-pre-line text-[13px] leading-[1.6] text-[var(--ink-primary)]">
              {sample}
            </p>
          </div>
        ))}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="ps-ui-micro text-[var(--ink-muted)]">
          切换后按原字节区间无损重绑划线与笔记
        </span>
        {onApplyEncoding ? (
          <button
            type="button"
            onClick={() => onApplyEncoding(toCodec(encoding))}
            className="min-h-[44px] border border-[var(--ink-primary)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
          >
            应用 {encoding}
          </button>
        ) : (
          <Stamp variant="solid" tone="ink">
            已选 {encoding}
          </Stamp>
        )}
      </div>
    </div>
  );
}

/**
 * Pinned Book Memo (`paperIndex` wash, frameless top inside Notes drawer).
 */
export function PinnedBookMemo({
  stableIdentity,
  value,
  onChange,
}: Readonly<{
  stableIdentity: string;
  value: string;
  onChange: (next: string) => void;
}>) {
  const [collapsed, setCollapsed] = useState(false);
  const paperIndex = computePaperIndex(stableIdentity);

  return (
    <div
      data-paper-index={paperIndex}
      className="px-3.5 py-2"
      style={{
        backgroundColor: "var(--cover-bg)",
        borderBottom: "1px solid var(--border-hair)",
      }}
    >
      <div className="flex items-center justify-between">
        <span className="ps-ui-micro text-[var(--ink-secondary)]">本书备忘 · 置顶</span>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="inline-flex h-[44px] min-w-[44px] items-center justify-end border-0 bg-transparent px-1 ps-ui-micro text-[var(--ink-muted)] cursor-pointer"
        >
          {collapsed ? "展开" : "收起"}
        </button>
      </div>
      {!collapsed ? (
        <textarea
          aria-label="本书备忘"
          rows={2}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="记录人物表、时间线或读后线索……"
          className="w-full resize-none border-0 bg-transparent p-0 font-[family-name:var(--font-marginalia)] text-[13.5px] leading-[1.65] text-[var(--ink-primary)] focus:outline-none"
        />
      ) : (
        <p className="mt-0.5 mb-0 truncate font-[family-name:var(--font-marginalia)] text-[13px] text-[var(--ink-secondary)]">
          {value || "点击展开记录人物与线索"}
        </p>
      )}
    </div>
  );
}

/**
 * Chapter-End & Book-End Fleuron Bar (`V-22`, updated for 2026-12-24 D93 per-book bubble toggle).
 */
export function ChapterEndRitual({
  isFinalChapter = false,
  isCoReading = false,
  bubbleCount = 12,
  hideSharedBubbles = false,
  onToggleHideSharedBubbles,
  onOpenBubbles,
  onOpenExLibris,
  onNextChapter,
}: Readonly<{
  isFinalChapter?: boolean;
  isCoReading?: boolean;
  bubbleCount?: number;
  hideSharedBubbles?: boolean;
  onToggleHideSharedBubbles?: () => void;
  onOpenBubbles?: () => void;
  onOpenExLibris?: () => void;
  onNextChapter?: () => void;
}>) {
  return (
    <footer className="mt-8 flex flex-col items-center pb-6 text-center">
      <Fleuron variant={isFinalChapter ? "eclipse-phases" : "cjk-rings"} />
      <p className="ps-ui-micro mt-4 mb-3 text-[var(--ink-muted)]">
        {isFinalChapter ? "全书读完" : "本章读完"}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        {isCoReading && onToggleHideSharedBubbles ? (
          <button
            type="button"
            aria-pressed={!hideSharedBubbles}
            onClick={onToggleHideSharedBubbles}
            className="min-h-[44px] border border-[var(--border-control)] bg-transparent px-3.5 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
          >
            {hideSharedBubbles ? "显示批注" : "隐藏批注"}
          </button>
        ) : null}
        {isCoReading && onOpenBubbles ? (
          <button
            type="button"
            onClick={onOpenBubbles}
            className="min-h-[44px] whitespace-nowrap border border-[var(--border-control)] bg-transparent px-4 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
          >
            {hideSharedBubbles ? `查看本章批注（${bubbleCount}）` : `共 ${bubbleCount} 条批注`}
          </button>
        ) : null}
        {isFinalChapter ? (
          <button
            type="button"
            onClick={onOpenExLibris}
            className="min-h-[44px] whitespace-nowrap border border-[var(--accent-vermilion-ink)] bg-transparent px-4 ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
          >
            保存读完纪念卡
          </button>
        ) : onNextChapter ? (
          <button
            type="button"
            onClick={onNextChapter}
            className="ps-spine-action shrink-0 whitespace-nowrap"
          >
            <span>下一章</span>
            <span aria-hidden="true">→</span>
          </button>
        ) : null}
      </div>
    </footer>
  );
}
