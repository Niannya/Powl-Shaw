/*
 * Refactoring UI Step 1-3 Constraint Brief (AppearanceSettingsView):
 * - Content Ranking: Primary = Global 4-paper interface background (`暖白 / 浅米 / 冷白 / 纯白`, removed from reader drawer per V-04) + Theme mode + PrivacyVeil (`后台多任务隐藏画面`) + Haptics & Volume-key page turn
 * - Copy (`design.md §2`): 100% plain-language, aligned with `site-copy.ts`
 */
import { Icon } from "@/components/primitives";
import {
  INTERFACE_PAPER_LABELS,
  MOBILE_READING_FONTS,
  type InterfacePaper,
} from "@/lib/mobile-tokens";

export interface GlobalAppearancePrefs {
  readonly interfacePaper: InterfacePaper;
  readonly themePreference: "system" | "light" | "dark";
  readonly defaultFontKey: string;
  readonly hapticsEnabled: boolean;
  readonly volumeKeyTurn: boolean;
  readonly privacyVeilEnabled: boolean;
}

export function AppearanceSettingsView({
  prefs,
  isDark,
  onChange,
  onClose,
}: Readonly<{
  prefs: GlobalAppearancePrefs;
  isDark: boolean;
  onChange: (next: GlobalAppearancePrefs) => void;
  onClose: () => void;
}>) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[760px] flex-col bg-[var(--bg-page)] px-[18px] pt-2 pb-10 sm:px-7">
      <header className="flex h-[48px] items-center justify-between border-b border-[var(--border-hair)]">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-[44px] items-center gap-1 border-0 bg-transparent px-0 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
        >
          <Icon name="arrow-left" size={16} />
          <span>返回我的</span>
        </button>
        <h1 className="ps-display-title m-0 text-[18px] font-normal text-[var(--ink-primary)]">
          外观与阅读默认
        </h1>
        <span className="w-[44px]" aria-hidden="true" />
      </header>

      <div className="mt-5 flex flex-col divide-y divide-[var(--row-rule-l3)]">
        {/* Theme preference */}
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <span className="ps-ui-micro text-[var(--ink-primary)]">深浅模式</span>
          <div className="grid grid-cols-3 bg-[var(--bg-whisper)] p-0.5">
            {(
              [
                ["system", "跟随系统"],
                ["light", "日间"],
                ["dark", "夜间"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={prefs.themePreference === k}
                onClick={() => onChange({ ...prefs, themePreference: k })}
                className={`min-h-[44px] border-0 px-3 ps-ui-micro cursor-pointer ${
                  prefs.themePreference === k
                    ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                    : "bg-transparent text-[var(--ink-muted)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Interface 4 papers (`暖白 / 浅米 / 冷白 / 纯白`) */}
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <div>
            <div className="ps-ui-micro text-[var(--ink-primary)]">界面底色</div>
            <div className="ps-ui-micro text-[var(--ink-muted)]">
              仅作用于书架、共读、社区与我的；阅读正文使用独立阅读纸色
            </div>
          </div>
          <div className="flex gap-1.5">
            {(["washi", "porcelain", "dawn", "gallery"] as const).map((p) => {
              const selected = prefs.interfacePaper === p;
              const label = isDark
                ? INTERFACE_PAPER_LABELS[p].night
                : INTERFACE_PAPER_LABELS[p].day;
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onChange({ ...prefs, interfacePaper: p })}
                  className="min-h-[44px] min-w-[44px] px-2.5 ps-ui-micro cursor-pointer"
                  style={{
                    backgroundColor: selected ? "var(--bg-sheet)" : "var(--bg-whisper)",
                    border: selected
                      ? "1.5px solid var(--ink-primary)"
                      : "1px solid var(--border-hair)",
                    color: selected ? "var(--ink-primary)" : "var(--ink-muted)",
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Default Reading Font */}
        <div className="py-3.5">
          <div className="ps-ui-micro mb-2 text-[var(--ink-primary)]">默认阅读字体</div>
          <div className="flex flex-col divide-y divide-[var(--border-hair)]">
            {MOBILE_READING_FONTS.map((f) => {
              const selected = prefs.defaultFontKey === f.key;
              return (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onChange({ ...prefs, defaultFontKey: f.key })}
                  className="flex min-h-[44px] items-center justify-between border-0 bg-transparent pl-2.5 text-left cursor-pointer"
                  style={{
                    borderLeft: selected ? "2px solid var(--ink-primary)" : "2px solid transparent",
                  }}
                >
                  <span style={{ fontFamily: f.cssFamily }} className="text-[14.5px]">
                    {f.label} · 素纸静读
                  </span>
                  {selected ? <Icon name="check" size={14} /> : null}
                </button>
              );
            })}
          </div>
        </div>

        {/* Privacy Veil (`后台多任务隐藏画面`, linked with dynamic shortcut title redaction) */}
        <div className="flex items-center justify-between gap-3 py-3.5">
          <div>
            <div className="ps-ui-micro text-[var(--ink-primary)]">后台多任务隐藏画面</div>
            <div className="ps-ui-micro text-[var(--ink-muted)]">
              切换后台自动遮蔽阅读内容，并同步隐去桌面快捷方式中的书名
            </div>
          </div>
          <button
            type="button"
            aria-pressed={prefs.privacyVeilEnabled}
            onClick={() => onChange({ ...prefs, privacyVeilEnabled: !prefs.privacyVeilEnabled })}
            className="min-h-[44px] min-w-[44px] shrink-0 border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
          >
            {prefs.privacyVeilEnabled ? "开" : "关"}
          </button>
        </div>

        {/* Discrete Haptics (zero page-turn vibration) */}
        <div className="flex items-center justify-between gap-3 py-3.5">
          <div>
            <div className="ps-ui-micro text-[var(--ink-primary)]">轻微触感反馈</div>
            <div className="ps-ui-micro text-[var(--ink-muted)]">
              仅用于书签、跨章进度、长按与导图完成；常规翻页保持零震动
            </div>
          </div>
          <button
            type="button"
            aria-pressed={prefs.hapticsEnabled}
            onClick={() => onChange({ ...prefs, hapticsEnabled: !prefs.hapticsEnabled })}
            className="min-h-[44px] min-w-[44px] shrink-0 border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
          >
            {prefs.hapticsEnabled ? "开" : "关"}
          </button>
        </div>

        {/* Volume Key Page Turn */}
        <div className="flex items-center justify-between gap-3 py-3.5">
          <div>
            <div className="ps-ui-micro text-[var(--ink-primary)]">音量键与外设翻页</div>
            <div className="ps-ui-micro text-[var(--ink-muted)]">
              支持蓝牙翻页器与外接键盘方向键（输入与弹窗内自动礼让）
            </div>
          </div>
          <button
            type="button"
            aria-pressed={prefs.volumeKeyTurn}
            onClick={() => onChange({ ...prefs, volumeKeyTurn: !prefs.volumeKeyTurn })}
            className="min-h-[44px] min-w-[44px] shrink-0 border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
          >
            {prefs.volumeKeyTurn ? "开" : "关"}
          </button>
        </div>
      </div>
    </div>
  );
}
