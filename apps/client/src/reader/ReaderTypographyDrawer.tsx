import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, WarmDrawer, WarmSwitch } from "@/components/primitives";
import { isTauriRuntime } from "@/ports/client-port";
import {
  DAY_READING_PAPERS,
  ensureOptionalReadingFontsLoaded,
  NIGHT_READING_PAPERS,
  resolveReadingPaperPalette,
  READING_FONT_PRESETS,
  type ReadingFontPreset,
} from "@/lib/v3-tokens";
import type {
  BookTypographyOverride,
  CustomReadingFont,
  ReaderTypographyPrefs,
} from "@/ports/types";
import type { UnifiedReaderViewProps } from "./UnifiedReaderView";
import type { ComicDirection, ComicDisplay } from "./ReaderComicView";
import { FontComparison } from "./FontComparison";

const fontString = (s: string) => JSON.stringify(s).replaceAll("<", "\\3c ");
export function readingFonts(
  custom: readonly CustomReadingFont[] = [],
): readonly ReadingFontPreset[] {
  return [
    ...READING_FONT_PRESETS,
    ...custom.map((f) => ({
      key: f.id,
      label: f.name,
      cssFamily: `${fontString(f.family)}, var(--font-body-serif)`,
      sample: "",
      opticalScale: 1,
      source: "custom" as const,
    })),
  ];
}
export function ReaderFontFaces({ fonts }: { fonts: readonly CustomReadingFont[] }) {
  return (
    <style>
      {fonts
        .map(
          (f) =>
            `@font-face{font-family:${fontString(f.family)};src:url(${fontString(f.url)});font-display:swap}`,
        )
        .join("\n")}
    </style>
  );
}

export type TypographyPage = "main" | "fonts" | "layout";

// Only these fields have a per-book representation. Paper, dimming and device
// controls always go through the original global writer, even in a mixed patch.
function updateTypography(reader: UnifiedReaderViewProps, patch: Partial<ReaderTypographyPrefs>) {
  if (reader.bookTypographyOverride == null || !reader.onUpdateBookTypography) {
    reader.onUpdatePrefs(patch);
    return;
  }
  const {
    fontKey,
    usePublisherStyles,
    fontSizePx,
    lineHeight,
    marginPreset,
    writingDirection,
    pageTurnMode,
    twoColumnDesktop,
    ...global
  } = patch;
  const book: BookTypographyOverride = {
    ...(fontKey !== undefined || usePublisherStyles !== undefined
      ? {
          fontFamily: fontKey ?? reader.prefs.fontKey,
          usePublisherStyles: usePublisherStyles ?? reader.prefs.usePublisherStyles,
        }
      : {}),
    ...(fontSizePx !== undefined && { fontSizePx }),
    ...(lineHeight !== undefined && { lineHeight }),
    ...(marginPreset !== undefined && { marginLevel: marginPreset }),
    ...(writingDirection !== undefined && { layoutMode: writingDirection }),
    ...(pageTurnMode !== undefined && { pageTurnAnimation: pageTurnMode }),
    ...(twoColumnDesktop !== undefined && { spreadColumns: twoColumnDesktop ? 2 : 1 }),
  };
  if (Object.keys(book).length) void reader.onUpdateBookTypography(book);
  if (Object.keys(global).length) reader.onUpdatePrefs(global);
}

type Props = {
  reader: UnifiedReaderViewProps & {
    /** Optional file fallback for hosts that expose a separate native path picker. */
    readonly onImportCustomFontFile?: (file: File) => Promise<void>;
  };
  page: TypographyPage;
  setPage: (page: TypographyPage) => void;
  fonts: readonly ReadingFontPreset[];
  activeFont: ReadingFontPreset;
  direction: ComicDirection | null;
  setDirection: (value: ComicDirection) => void;
  comicDisplay?: ComicDisplay;
  readingFocusEnabled?: boolean;
  onReadingFocusChange?: (enabled: boolean) => void;
  resumeCue?: boolean;
  onResumeCueChange?: (enabled: boolean) => void;
  close: () => void;
};

const modes = [
  ["cover", "覆盖"],
  ["slide", "平滑"],
  ["none", "无动画"],
  ["scroll", "上下滚动"],
] as const;

const flatRowClass = "flex min-h-11 items-center gap-1 border-b border-[var(--border-hair)]";
const flatChoiceButton = "reader-action reader-choice";

function LayoutOptions({
  reader,
  direction,
  setDirection,
  comicDisplay,
}: Pick<Props, "reader" | "direction" | "setDirection" | "comicDisplay">) {
  const { prefs, onUpdatePrefs: update } = reader;
  const vertical = !direction && prefs.writingDirection === "vertical-rl";
  return (
    <>
      {vertical ? (
        <p className="ps-ui-label">竖排时左右滚动</p>
      ) : (
        <div className={flatRowClass}>
          {direction
            ? (
                [
                  ["rtl", "从右向左"],
                  ["ltr", "从左向右"],
                  ["strip", "条漫长卷"],
                ] as const
              ).map(([key, label]) => (
                <button
                  type="button"
                  key={key}
                  className={flatChoiceButton}
                  aria-pressed={direction === key}
                  onClick={() => setDirection(key)}
                >
                  {label}
                </button>
              ))
            : modes.map(([key, label]) => (
                <button
                  type="button"
                  key={key}
                  className={flatChoiceButton}
                  aria-pressed={prefs.pageTurnMode === key}
                  onClick={() => update({ pageTurnMode: key })}
                >
                  {label}
                </button>
              ))}
        </div>
      )}
      {direction && direction !== "strip" && comicDisplay && (
        <>
          <div className={flatRowClass} role="group" aria-label="每屏页数">
            {(
              [
                ["auto", "自动"],
                ["single", "单页"],
                ["spread", "双页"],
              ] as const
            ).map(([mode, label]) => (
              <button
                type="button"
                key={mode}
                className={flatChoiceButton}
                aria-pressed={comicDisplay.mode === mode}
                onClick={() => comicDisplay.setMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>
          {comicDisplay.single && (
            <div className={flatRowClass} role="group" aria-label="单页显示">
              {(
                [
                  ["fit-page", "整页"],
                  ["fit-width", "适合宽度"],
                ] as const
              ).map(([fit, label]) => (
                <button
                  type="button"
                  key={fit}
                  className={flatChoiceButton}
                  aria-pressed={comicDisplay.fit === fit}
                  onClick={() => comicDisplay.setFit(fit)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <div>
        {!direction && (
          <>
            <WarmSwitch
              className={flatRowClass}
              label="竖排阅读（从右至左）"
              checked={vertical}
              onCheckedChange={(value) =>
                update({ writingDirection: value ? "vertical-rl" : "horizontal" })
              }
            />
            {!vertical && prefs.pageTurnMode !== "scroll" && (
              <WarmSwitch
                className={flatRowClass}
                label="宽屏双栏"
                checked={prefs.twoColumnDesktop}
                onCheckedChange={(twoColumnDesktop) => update({ twoColumnDesktop })}
              />
            )}
            {reader.onUpdateBookTypography && <p className="ps-ui-label">所有书共用</p>}
            <WarmSwitch
              className={flatRowClass}
              label="显示章名和页码"
              checked={prefs.showHeaderFooterMeta}
              onCheckedChange={(showHeaderFooterMeta) => update({ showHeaderFooterMeta })}
            />
          </>
        )}
        <WarmSwitch
          className={flatRowClass}
          label="单手模式（点两侧都翻到下一页）"
          checked={prefs.oneHandNextOnly}
          onCheckedChange={(oneHandNextOnly) => update({ oneHandNextOnly })}
        />
        <WarmSwitch
          className={flatRowClass}
          label="隐藏状态栏"
          checked={prefs.immersiveHideStatusBar}
          onCheckedChange={(immersiveHideStatusBar) => update({ immersiveHideStatusBar })}
        />
        {isTauriRuntime() && /\bAndroid\b/i.test(navigator.userAgent) && (
          <WarmSwitch
            className={flatRowClass}
            label="音量键翻页"
            checked={prefs.volumeKeyTurn}
            onCheckedChange={(volumeKeyTurn) => update({ volumeKeyTurn })}
          />
        )}
      </div>
    </>
  );
}

function FontList({
  reader,
  fonts,
  activeFont,
  local,
}: Pick<Props, "reader" | "fonts" | "activeFont"> & { local: boolean }) {
  const {
    onImportCustomFont,
    onImportCustomFontFile,
    onRemoveCustomFont,
    onUpdatePrefs,
    prefs,
    onNotify,
  } = reader;
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<"import" | "remove" | null>(null);
  const busy = pending !== null;
  // A refreshed list can arrive before or after the picker resolves.
  const [initialKeys] = useState(() => new Set(fonts.map((font) => font.key)));
  const newFonts = fonts.filter((font) => !initialKeys.has(font.key));
  const listed = [...newFonts, ...fonts.filter((font) => initialKeys.has(font.key))];
  const [trialKey, setTrialKey] = useState<string | null>(null);
  const comparing = trialKey !== null;
  const current = prefs.usePublisherStyles ? null : activeFont;
  const trial = comparing ? fonts.find((font) => font.key === trialKey) : undefined;

  async function importFont(run: () => Promise<void>) {
    if (busy) return;
    setPending("import");
    try {
      // Both routes refresh the host's customFonts, including the live reader.
      await run();
    } catch {
      onNotify("字体导入失败，请重试", "error");
    } finally {
      setPending(null);
    }
  }

  function applyFont(font: ReadingFontPreset) {
    setTrialKey(null);
    onUpdatePrefs({ fontKey: font.key, usePublisherStyles: false });
  }

  return (
    <>
      <button
        type="button"
        className="reader-action w-full"
        disabled={busy}
        onClick={() => {
          const first = listed.find((font) => font.key !== current?.key);
          setTrialKey(comparing ? null : (first?.key ?? activeFont.key));
        }}
      >
        {comparing ? "退出对比" : "对比字体"}
      </button>
      {comparing && !trial && <p role="status">试用字体已移除，请重新选择</p>}
      {trial && (
        <FontComparison
          key={JSON.stringify([
            current?.key,
            current?.cssFamily,
            trial.key,
            trial.cssFamily,
            prefs.fontSizePx,
          ])}
          current={current}
          trial={trial}
          prefs={prefs}
          isDark={reader.isDark}
          scope={local ? "仅本书" : "全局排版"}
          onApply={applyFont}
        />
      )}
      {!comparing && (onImportCustomFont || onImportCustomFontFile) && (
        <div className="reader-font-import">
          <button
            type="button"
            className="reader-action"
            disabled={busy}
            aria-busy={pending === "import"}
            onClick={() => {
              if (onImportCustomFont) void importFont(onImportCustomFont);
              else input.current?.click();
            }}
          >
            {pending === "import" ? "正在导入字体…" : "导入本地字体"}
          </button>
          {onImportCustomFontFile && (
            <>
              <input
                ref={input}
                type="file"
                hidden
                accept=".ttf,.otf,.woff,.woff2,.ttc"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (!file) return;
                  if (!file.size || !/\.(ttf|otf|woff2?|ttc)$/i.test(file.name)) {
                    onNotify("请选择有效的字体文件", "error");
                    return;
                  }
                  void importFont(() => onImportCustomFontFile(file));
                }}
              />
              {onImportCustomFont && (
                <button
                  type="button"
                  className="reader-action"
                  disabled={busy}
                  onClick={() => input.current?.click()}
                >
                  从文件选择
                </button>
              )}
            </>
          )}
          <span className="ps-ui-label" role="status">
            {pending === "import" ? (
              <progress aria-label="正在导入字体" />
            ) : newFonts.length ? (
              `已导入 ${newFonts.length} 款字体`
            ) : (
              "TTF · OTF · WOFF · WOFF2 · TTC"
            )}
          </span>
        </div>
      )}
      {listed.map((font) => (
        <div key={font.key} className={flatRowClass}>
          <button
            type="button"
            className="reader-font"
            aria-pressed={(comparing ? trialKey : current?.key) === font.key}
            onClick={() => (comparing ? setTrialKey(font.key) : applyFont(font))}
          >
            <span className="ps-ui-label">{font.label}</span>
            <span style={{ fontFamily: font.cssFamily }} className="block truncate text-[17px]">
              {reader.book.title} · {reader.book.author}
            </span>
          </button>
          {!comparing && font.source === "custom" && onRemoveCustomFont && (
            <button
              type="button"
              className="ps-action-btn min-h-11 min-w-11 border-0! bg-transparent! px-2! text-[var(--ink-secondary)]"
              aria-label={`移除字体「${font.label}」`}
              disabled={busy}
              onClick={async () => {
                if (!window.confirm(`移除字体「${font.label}」？`)) return;
                setPending("remove");
                try {
                  await onRemoveCustomFont(font.key);
                } catch {
                  onNotify("字体移除失败，请重试", "error");
                } finally {
                  setPending(null);
                }
              }}
            >
              移除
            </button>
          )}
        </div>
      ))}
    </>
  );
}

export function ReaderTypographyDrawer(props: Props) {
  useEffect(() => {
    ensureOptionalReadingFontsLoaded();
  }, []);

  const { reader, page, setPage, direction, close, activeFont } = props;
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // WarmDrawer keeps its scroll container across drill-downs.
    const scroll = panel.current?.closest(".ps-drawer-scroll");
    if (scroll) scroll.scrollTop = 0;
  }, [page]);
  const { isDark, prefs, onToggleDark, onUpdateBookTypography, bookTypographyError } = reader;
  const local = reader.bookTypographyOverride != null && !!onUpdateBookTypography;
  const update = (patch: Partial<ReaderTypographyPrefs>) => updateTypography(reader, patch);
  const controls = { ...reader, onUpdatePrefs: update };
  const main = !direction && page === "main";
  const title = direction
    ? "漫画显示设置"
    : page === "fonts"
      ? "选择阅读字体"
      : page === "layout"
        ? "翻页与布局"
        : "排版与纸色";
  return (
    <WarmDrawer
      open
      onClose={close}
      title={title}
      scrimLight
      desktopFloating
      autoHeightDesktop
      maxHeightClass={main ? "reader-drawer reader-preview-sheet" : "reader-drawer max-h-[85dvh]"}
      headerLeft={
        page !== "main" && (
          <button
            className="reader-action"
            type="button"
            aria-label="返回排版与纸色"
            onClick={() => setPage("main")}
          >
            <Icon name="chevron-left" size={18} />
          </button>
        )
      }
      headerRight={
        main && (
          <button
            type="button"
            className="reader-action"
            aria-pressed={prefs.usePublisherStyles}
            onClick={() => update({ usePublisherStyles: !prefs.usePublisherStyles })}
          >
            默认衬线字体
          </button>
        )
      }
    >
      <div ref={panel} className="reader-type">
        {!direction && bookTypographyError && <p role="alert">{bookTypographyError}</p>}
        {direction || page === "layout" ? (
          <LayoutOptions {...props} reader={controls} />
        ) : page === "fonts" ? (
          <FontList {...props} reader={controls} local={local} />
        ) : (
          <>
            <div className={`${flatRowClass} reader-size`}>
              <span className="ps-ui-label">字号</span>
              <div role="group" aria-label="字号">
                <button
                  type="button"
                  className="reader-action"
                  aria-label="减小字号"
                  disabled={prefs.fontSizePx <= 13}
                  onClick={() => update({ fontSizePx: prefs.fontSizePx - 1 })}
                >
                  A−
                </button>
                <output className="ps-tabular">{prefs.fontSizePx}</output>
                <button
                  type="button"
                  className="reader-action"
                  aria-label="增大字号"
                  disabled={prefs.fontSizePx >= 28}
                  onClick={() => update({ fontSizePx: prefs.fontSizePx + 1 })}
                >
                  A+
                </button>
              </div>
              <button
                type="button"
                className="reader-action"
                aria-label={isDark ? "切换到日间模式" : "切换到夜间模式"}
                aria-pressed={isDark}
                onClick={() => {
                  if (isDark && prefs.extraDim !== 0) update({ extraDim: 0 });
                  onToggleDark();
                }}
              >
                <Icon name={isDark ? "sun" : "moon"} size={18} />
                <span className="ps-ui-label">{isDark ? "夜间" : "日间"}</span>
              </button>
            </div>
            <div className={flatRowClass}>
              <span className="ps-ui-label">行距</span>
              {(
                [
                  [1.65, "紧凑"],
                  [1.85, "标准"],
                  [2.08, "宽松"],
                ] as const
              ).map(([lineHeight, label]) => (
                <button
                  type="button"
                  key={lineHeight}
                  className={flatChoiceButton}
                  aria-pressed={prefs.lineHeight === lineHeight}
                  onClick={() => update({ lineHeight })}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className={flatRowClass}>
              <span className="ps-ui-label">边距</span>
              {(
                [
                  ["compact", "窄"],
                  ["standard", "适中"],
                  ["wide", "宽"],
                ] as const
              ).map(([marginPreset, label]) => (
                <button
                  type="button"
                  key={marginPreset}
                  className={flatChoiceButton}
                  aria-pressed={prefs.marginPreset === marginPreset}
                  onClick={() => update({ marginPreset })}
                >
                  {label}
                </button>
              ))}
            </div>
            <section aria-label="纸色" className="border-b border-[var(--border-hair)] py-2">
              <div className="reader-papers" role="group" aria-label="纸色选项">
                {(isDark ? NIGHT_READING_PAPERS : DAY_READING_PAPERS).map((paper) => {
                  const selected = (isDark ? prefs.nightPaper : prefs.dayPaper) === paper.key;
                  const palette = resolveReadingPaperPalette({
                    isDark,
                    dayPaper: isDark
                      ? prefs.dayPaper
                      : (paper.key as ReaderTypographyPrefs["dayPaper"]),
                    nightPaper: isDark
                      ? (paper.key as ReaderTypographyPrefs["nightPaper"])
                      : prefs.nightPaper,
                    extraDim: isDark ? prefs.extraDim : 0,
                  });
                  return (
                    <button
                      type="button"
                      key={paper.key}
                      className="reader-paper"
                      aria-pressed={selected}
                      style={{
                        backgroundColor: palette.sheet,
                        color: palette.ink1,
                        borderColor: selected ? palette.redDisplay : palette.borderControl,
                        boxShadow: selected ? `inset 0 0 0 1px ${palette.redDisplay}` : undefined,
                      }}
                      onClick={() =>
                        update(
                          isDark
                            ? { nightPaper: paper.key as ReaderTypographyPrefs["nightPaper"] }
                            : { dayPaper: paper.key as ReaderTypographyPrefs["dayPaper"] },
                        )
                      }
                    >
                      <span
                        aria-hidden="true"
                        className="reader-paper-sample"
                        style={{ color: selected ? palette.redDisplay : palette.ink1 }}
                      >
                        {selected ? <Icon name="check" size={17} /> : "文"}
                      </span>
                      {paper.label}
                    </button>
                  );
                })}
              </div>
            </section>
            {isDark && (
              <div className={flatRowClass}>
                <span className="ps-ui-label">极暗夜读</span>
                {([0, 15, 30, 45] as const).map((level) => (
                  <button
                    type="button"
                    key={level}
                    aria-label={level === 0 ? "关闭极暗夜读" : `极暗夜读 ${level}%`}
                    className={flatChoiceButton}
                    aria-pressed={prefs.extraDim === level}
                    onClick={() => update({ extraDim: level })}
                  >
                    {level === 0 ? "关" : `${level}%`}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="reader-action reader-drill"
              onClick={() => setPage("fonts")}
            >
              字体
              <span className="ps-ui-label min-w-0 truncate">
                {prefs.usePublisherStyles ? "默认衬线字体" : activeFont.label}
              </span>
              <Icon name="chevron-right" size={16} />
            </button>
            <button
              type="button"
              className="reader-action reader-drill"
              onClick={() => setPage("layout")}
            >
              翻页与布局
              <Icon name="chevron-right" size={16} />
            </button>
            {onUpdateBookTypography && (
              <div className="reader-type-scope">
                <WarmSwitch
                  label="只对本书生效"
                  checked={local}
                  onCheckedChange={(enabled) => void onUpdateBookTypography(enabled ? {} : null)}
                />
                {local && (
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="ps-ui-label">
                      字体、字号、行距、边距和翻页布局只对本书生效。纸色、亮度和操作习惯由所有书共用。
                    </span>
                    <button
                      type="button"
                      className="ps-action-btn"
                      onClick={() => void onUpdateBookTypography(null)}
                    >
                      恢复全局排版
                    </button>
                  </div>
                )}
              </div>
            )}
            {props.onReadingFocusChange && (
              <WarmSwitch
                label="突出当前段"
                checked={!!props.readingFocusEnabled}
                onCheckedChange={props.onReadingFocusChange}
              />
            )}
            {props.onResumeCueChange && !direction && (
              <WarmSwitch
                label="打开书时标出上次读到的那句"
                checked={!!props.resumeCue}
                onCheckedChange={props.onResumeCueChange}
              />
            )}
          </>
        )}
      </div>
    </WarmDrawer>
  );
}
