import { useState } from "react";
import { Icon, WarmDrawer, WarmSwitch } from "@/components/primitives";
import { isTauriRuntime } from "@/ports/client-port";
import {
  DAY_READING_PAPERS,
  NIGHT_READING_PAPERS,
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
  reader: UnifiedReaderViewProps;
  page: TypographyPage;
  setPage: (page: TypographyPage) => void;
  fonts: readonly ReadingFontPreset[];
  activeFont: ReadingFontPreset;
  direction: ComicDirection | null;
  setDirection: (value: ComicDirection) => void;
  comicDisplay?: ComicDisplay;
  readingFocusEnabled?: boolean;
  onReadingFocusChange?: (enabled: boolean) => void;
  close: () => void;
};

const modes = [
  ["cover", "覆盖"],
  ["slide", "平滑"],
  ["none", "无动画"],
  ["scroll", "上下滚动"],
] as const;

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
        <div className="reader-choices">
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
          <div className="reader-choices" role="group" aria-label="每屏页数">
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
                aria-pressed={comicDisplay.mode === mode}
                onClick={() => comicDisplay.setMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>
          {comicDisplay.single && (
            <div className="reader-choices" role="group" aria-label="单页显示">
              {(
                [
                  ["fit-page", "整页"],
                  ["fit-width", "适合宽度"],
                ] as const
              ).map(([fit, label]) => (
                <button
                  type="button"
                  key={fit}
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
      <div className="divide-y divide-[var(--border-hair)]">
        {!direction && (
          <>
            <WarmSwitch
              label="竖排阅读（从右至左）"
              checked={vertical}
              onCheckedChange={(value) =>
                update({ writingDirection: value ? "vertical-rl" : "horizontal" })
              }
            />
            {!vertical && prefs.pageTurnMode !== "scroll" && (
              <WarmSwitch
                label="宽屏双栏"
                checked={prefs.twoColumnDesktop}
                onCheckedChange={(twoColumnDesktop) => update({ twoColumnDesktop })}
              />
            )}
            {reader.onUpdateBookTypography && <p className="ps-ui-label">所有书共用</p>}
            <WarmSwitch
              label="显示章名和页码"
              checked={prefs.showHeaderFooterMeta}
              onCheckedChange={(showHeaderFooterMeta) => update({ showHeaderFooterMeta })}
            />
          </>
        )}
        <WarmSwitch
          label="单手模式（点两侧都翻到下一页）"
          checked={prefs.oneHandNextOnly}
          onCheckedChange={(oneHandNextOnly) => update({ oneHandNextOnly })}
        />
        <WarmSwitch
          label="隐藏状态栏"
          checked={prefs.immersiveHideStatusBar}
          onCheckedChange={(immersiveHideStatusBar) => update({ immersiveHideStatusBar })}
        />
        {isTauriRuntime() && /\bAndroid\b/i.test(navigator.userAgent) && (
          <WarmSwitch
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
  const { onImportCustomFont, onRemoveCustomFont, onUpdatePrefs, prefs, onNotify } = reader;
  const [busy, setBusy] = useState(false);
  const [trialKey, setTrialKey] = useState<string | null>(null);
  const comparing = trialKey !== null;
  const current = prefs.usePublisherStyles ? null : activeFont;
  const trial = comparing ? fonts.find((font) => font.key === trialKey) : undefined;

  function applyFont(font: ReadingFontPreset) {
    setTrialKey(null);
    onUpdatePrefs({ fontKey: font.key, usePublisherStyles: false });
  }

  return (
    <>
      <button
        type="button"
        className="reader-action min-h-[44px] min-w-[44px] w-full"
        disabled={busy}
        onClick={() => {
          const first = fonts.find((font) => font.key !== current?.key);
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
      {!comparing && onImportCustomFont && (
        <button
          type="button"
          className="reader-action w-full"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onImportCustomFont();
            } catch {
              onNotify("字体导入失败，请重试", "error");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "正在导入…" : "导入本地字体"}
        </button>
      )}
      {fonts.map((font) => (
        <div key={font.key} className="flex items-center gap-2">
          <button
            type="button"
            className="reader-font min-h-[44px] min-w-[44px]! flex-1"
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
              className="reader-action min-h-[44px] min-w-[44px]"
              aria-label={`移除字体「${font.label}」`}
              disabled={busy}
              onClick={async () => {
                if (!window.confirm(`移除字体「${font.label}」？`)) return;
                setBusy(true);
                try {
                  await onRemoveCustomFont(font.key);
                } catch {
                  onNotify("字体移除失败，请重试", "error");
                } finally {
                  setBusy(false);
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
  const { reader, page, setPage, direction, close, activeFont } = props;
  const { isDark, prefs, onToggleDark, onUpdateBookTypography, bookTypographyError } = reader;
  const local = reader.bookTypographyOverride != null && !!onUpdateBookTypography;
  const update = (patch: Partial<ReaderTypographyPrefs>) => updateTypography(reader, patch);
  const controls = { ...reader, onUpdatePrefs: update };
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
      maxHeightClass="max-h-[85dvh] rounded-[2px]! [&_button]:rounded-[2px]! [&_[role=switch]]:before:rounded-[2px]! [&_[role=switch]>span]:rounded-[2px]!"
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
        !direction &&
        page === "main" && (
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
      <div className="reader-type">
        {!direction && bookTypographyError && <p role="alert">{bookTypographyError}</p>}
        {direction || page === "layout" ? (
          <LayoutOptions {...props} reader={controls} />
        ) : page === "fonts" ? (
          <FontList {...props} reader={controls} local={local} />
        ) : (
          <>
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
                      className="reader-action"
                      onClick={() => void onUpdateBookTypography(null)}
                    >
                      恢复全局排版
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="reader-choices">
              <span className="ps-ui-label">字号</span>
              <button
                type="button"
                aria-label="减小字号"
                disabled={prefs.fontSizePx <= 13}
                onClick={() => update({ fontSizePx: prefs.fontSizePx - 1 })}
              >
                A−
              </button>
              <output className="ps-tabular">{prefs.fontSizePx}</output>
              <button
                type="button"
                aria-label="增大字号"
                disabled={prefs.fontSizePx >= 28}
                onClick={() => update({ fontSizePx: prefs.fontSizePx + 1 })}
              >
                A+
              </button>
            </div>
            <div className="reader-choices">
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
                  aria-pressed={prefs.lineHeight === lineHeight}
                  onClick={() => update({ lineHeight })}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="reader-choices">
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
                  aria-pressed={prefs.marginPreset === marginPreset}
                  onClick={() => update({ marginPreset })}
                >
                  {label}
                </button>
              ))}
            </div>
            {props.onReadingFocusChange && (
              <WarmSwitch
                label="突出当前段"
                checked={!!props.readingFocusEnabled}
                onCheckedChange={props.onReadingFocusChange}
              />
            )}
            <div className="reader-choices gap-[2px]!" role="group" aria-label="纸色">
              {(isDark ? NIGHT_READING_PAPERS : DAY_READING_PAPERS).map((paper) => {
                const selected = (isDark ? prefs.nightPaper : prefs.dayPaper) === paper.key;
                return (
                  <button
                    type="button"
                    key={paper.key}
                    className="reader-paper"
                    aria-pressed={selected}
                    style={{
                      backgroundColor: paper.sheet,
                      color: paper.ink1,
                      borderColor: selected ? paper.redDisplay : paper.borderControl,
                      boxShadow: selected ? `inset 0 0 0 1px ${paper.redDisplay}` : undefined,
                    }}
                    onClick={() =>
                      update(
                        isDark
                          ? { nightPaper: paper.key as ReaderTypographyPrefs["nightPaper"] }
                          : { dayPaper: paper.key as ReaderTypographyPrefs["dayPaper"] },
                      )
                    }
                  >
                    {paper.label}
                  </button>
                );
              })}
              <button
                type="button"
                aria-label={isDark ? "切换到日间模式" : "切换到夜间模式"}
                onClick={() => {
                  if (isDark && prefs.extraDim !== 0) update({ extraDim: 0 });
                  onToggleDark();
                }}
              >
                <Icon name={isDark ? "sun" : "moon"} size={18} />
              </button>
            </div>
            {isDark && (
              <div className="reader-choices">
                <span className="ps-ui-label">极暗夜读</span>
                {([0, 15, 30, 45] as const).map((level) => (
                  <button
                    type="button"
                    key={level}
                    aria-label={level === 0 ? "关闭极暗夜读" : `极暗夜读 ${level}%`}
                    aria-pressed={prefs.extraDim === level}
                    onClick={() => update({ extraDim: level })}
                  >
                    {level === 0 ? "关" : `${level}%`}
                  </button>
                ))}
              </div>
            )}
            <div className="reader-choices">
              <button type="button" onClick={() => setPage("fonts")}>
                <span className="min-w-0 truncate">
                  字体 · {prefs.usePublisherStyles ? "默认衬线字体" : activeFont.label}
                </span>
                <Icon name="chevron-right" size={15} />
              </button>
              <button type="button" onClick={() => setPage("layout")}>
                翻页与布局
                <Icon name="chevron-right" size={15} />
              </button>
            </div>
          </>
        )}
      </div>
    </WarmDrawer>
  );
}
