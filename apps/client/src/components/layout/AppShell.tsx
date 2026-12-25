import { useState, type ReactNode } from "react";
import { BrandMark, Icon, type ClientIconName } from "@/components/primitives";

export type PrimaryTab = "shelf" | "coreading" | "powlshaw" | "profile";

const PRIMARY_TABS: readonly {
  readonly key: PrimaryTab;
  readonly label: string;
  readonly icon: ClientIconName;
}[] = [
  { key: "shelf", label: "书架", icon: "library" },
  { key: "coreading", label: "共读", icon: "book-open" },
  { key: "powlshaw", label: "破晓", icon: "compass" },
  { key: "profile", label: "我的", icon: "user" },
];

export interface AppShellProps {
  readonly activeTab: PrimaryTab;
  readonly onSelectTab: (tab: PrimaryTab) => void;
  readonly isDark: boolean;
  readonly onToggleDark: () => void;
  readonly onQuickImport: () => void;
  readonly onGlobalSearch: () => void;
  readonly unreadInboxCount?: number;
  readonly isDesktopTauri?: boolean;
  readonly onWindowMinimize?: () => void;
  readonly onWindowMaximize?: () => void;
  readonly onWindowClose?: () => void;
  readonly children: ReactNode;
}

/**
 * Five-Platform Responsive 4-Tab Navigation Shell (`D2`):
 * - Phone (`< 640px`): Warm 58px + `--ps-safe-bottom` bottom 4-tab bar (`书架 / 共读 / 破晓 / 我的`)
 * - Foldable / Tablet (`640..1023px`): 76px pure-paper left spine rail
 * - Desktop (`>= 1024px`): Collapsible 76px / 216px left sidebar + 38px integrated desktop titlebar
 * Strict breakpoint lock: `640px (sm)` / `1024px (lg)` / `1280px (xl)` — ZERO `md:`!
 */
export function AppShell({
  activeTab,
  onSelectTab,
  isDark,
  onToggleDark,
  onQuickImport,
  onGlobalSearch,
  unreadInboxCount = 0,
  isDesktopTauri = false,
  onWindowMinimize,
  onWindowMaximize,
  onWindowClose,
  children,
}: AppShellProps) {
  const [sidebarExpanded, setSidebarExpanded] = useState(true);

  return (
    <div className="relative flex min-h-dvh w-full flex-col bg-[var(--bg-page)] text-[var(--ink-primary)] sm:flex-row">
      {/* Left Spine Rail (`640..1023px`: 76px) / Expandable Desktop Sidebar (`>= 1024px`: 216px or 76px) */}
      <aside
        aria-label="主导航"
        className={`hidden shrink-0 flex-col justify-between border-r border-[var(--border-hair)] bg-[var(--bg-whisper)] py-4 transition-[width] duration-200 sm:sticky sm:top-0 sm:flex sm:h-dvh ${
          sidebarExpanded ? "w-[76px] lg:w-[216px]" : "w-[76px]"
        }`}
        style={{ paddingTop: "calc(16px + var(--ps-safe-top))" }}
      >
        <div className="flex flex-col gap-5 px-3">
          {/* Brand Header */}
          <div
            className={`flex items-center ${
              sidebarExpanded ? "justify-center lg:justify-between lg:px-1.5" : "justify-center"
            }`}
          >
            <div className="flex items-center gap-2.5">
              <BrandMark size={26} />
              {sidebarExpanded ? (
                <div className="hidden flex-col lg:flex">
                  <span className="ps-display-title text-[16px] leading-tight text-[var(--ink-primary)]">
                    破晓
                  </span>
                  <span className="ps-latin-eyebrow text-[10px] text-[var(--ink-muted)]">
                    POWLSHAW
                  </span>
                </div>
              ) : null}
            </div>
            <button
              type="button"
              aria-label={sidebarExpanded ? "收起侧栏" : "展开侧栏"}
              onClick={() => setSidebarExpanded((prev) => !prev)}
              className="hidden h-8 w-8 items-center justify-center rounded-lg border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer hover:bg-[var(--bg-sheet)] hover:text-[var(--ink-primary)] lg:flex"
            >
              <Icon name={sidebarExpanded ? "panel-left-close" : "panel-left-open"} size={16} />
            </button>
          </div>

          {/* 4 Primary Navigation Tabs */}
          <nav className="flex flex-col gap-1.5">
            {PRIMARY_TABS.map((tab) => {
              const active = activeTab === tab.key;
              const showDot = tab.key === "profile" && unreadInboxCount > 0;
              return (
                <button
                  key={tab.key}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => onSelectTab(tab.key)}
                  className={`group relative flex min-h-[46px] items-center rounded-[12px] border transition-colors cursor-pointer ${
                    sidebarExpanded
                      ? "flex-col justify-center gap-0.5 px-1.5 lg:flex-row lg:justify-start lg:gap-3 lg:px-3"
                      : "flex-col justify-center gap-0.5 px-1.5"
                  } ${
                    active
                      ? "border-[var(--ps-border-card)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-[var(--ps-shadow-card)]"
                      : "border-transparent bg-transparent text-[var(--ink-secondary)] hover:bg-[color-mix(in_oklab,var(--bg-sheet)_60%,transparent)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {active ? (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 h-5 w-[2.5px] rounded-r-full bg-[var(--accent-vermilion)]"
                    />
                  ) : null}
                  <span className="relative flex items-center justify-center">
                    <Icon
                      name={tab.icon}
                      size={18}
                      className={active ? "text-[var(--accent-vermilion-ink)]" : ""}
                    />
                    {showDot ? (
                      <span
                        aria-label={`${unreadInboxCount} 条未读消息`}
                        className="absolute -top-0.5 -right-1 h-2 w-2 rounded-full bg-[var(--accent-vermilion)]"
                      />
                    ) : null}
                  </span>
                  <span
                    className={`ps-ui-label leading-none ${
                      sidebarExpanded ? "text-[11px] lg:text-[14px]" : "text-[11px]"
                    }`}
                  >
                    {tab.label}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Utility Actions on Rail / Sidebar */}
        <div className="flex flex-col gap-2 px-3">
          <button
            type="button"
            onClick={onQuickImport}
            className={`flex min-h-[42px] items-center justify-center gap-2 rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] cursor-pointer transition-colors hover:border-[var(--accent-vermilion)] ${
              sidebarExpanded ? "px-2 lg:justify-start lg:px-3" : "px-2"
            }`}
            title="导入电子书"
          >
            <Icon name="plus" size={17} />
            {sidebarExpanded ? (
              <span className="ps-ui-label hidden text-[13px] lg:inline">导入电子书</span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={onToggleDark}
            aria-label={isDark ? "切换日间素纸" : "切换夜间墨砚"}
            className={`flex min-h-[42px] items-center justify-center gap-2 rounded-[11px] border border-transparent bg-transparent text-[var(--ink-secondary)] cursor-pointer transition-colors hover:bg-[var(--bg-sheet)] hover:text-[var(--ink-primary)] ${
              sidebarExpanded ? "px-2 lg:justify-start lg:px-3" : "px-2"
            }`}
          >
            <Icon name={isDark ? "sun" : "moon"} size={17} />
            {sidebarExpanded ? (
              <span className="ps-ui-label hidden text-[13px] lg:inline">
                {isDark ? "日间素纸" : "夜间墨砚"}
              </span>
            ) : null}
          </button>
        </div>
      </aside>

      {/* Right Content Column */}
      <div className="flex min-h-dvh min-w-0 flex-1 flex-col">
        {/* Android / iOS Edge-to-Edge Status Bar Paper Shield (prevents scrolled cards colliding with system clock) */}
        <div
          aria-hidden="true"
          className="ps-nav-mist pointer-events-none fixed inset-x-0 top-0 z-30 sm:hidden"
          style={{ height: "var(--ps-safe-top)" }}
        />

        {/* Integrated Desktop Window Titlebar (`>= 1024px`) */}
        <header
          data-tauri-drag-region=""
          className="hidden h-[var(--ps-desktop-titlebar-h)] shrink-0 items-center justify-between border-b border-[var(--border-hair)] bg-[var(--bg-page)] px-4 select-none lg:flex"
        >
          <div className="flex items-center gap-3" data-tauri-drag-region="">
            <span className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
              {PRIMARY_TABS.find((t) => t.key === activeTab)?.label ?? "破晓"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onGlobalSearch}
              className="flex h-7 items-center gap-2 rounded-lg border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-2.5 text-[12px] text-[var(--ink-muted)] cursor-pointer hover:border-[var(--ps-border-card-strong)] hover:text-[var(--ink-primary)]"
            >
              <Icon name="search" size={13} />
              <span className="ps-ui-label text-[12px]">搜索书架与全文</span>
              <kbd className="ps-tabular rounded bg-[var(--bg-whisper)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                Ctrl K
              </kbd>
            </button>
            {isDesktopTauri ? (
              <div className="ml-2 flex items-center gap-0.5">
                <button
                  type="button"
                  aria-label="最小化"
                  onClick={onWindowMinimize}
                  className="flex h-7 w-8 items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                >
                  <Icon name="minus" size={14} />
                </button>
                <button
                  type="button"
                  aria-label="最大化"
                  onClick={onWindowMaximize}
                  className="flex h-7 w-8 items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                >
                  <Icon name="square" size={12} />
                </button>
                <button
                  type="button"
                  aria-label="关闭窗口"
                  onClick={onWindowClose}
                  className="flex h-7 w-8 items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--accent-vermilion)] hover:text-white"
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            ) : null}
          </div>
        </header>

        {/* Main Scrollable Viewport */}
        <main
          className="min-w-0 flex-1 pb-[calc(var(--ps-bottom-nav-h)+var(--ps-safe-bottom)+18px)] sm:pb-8"
          style={{
            paddingTop: "var(--ps-safe-top)",
            paddingLeft: "var(--ps-safe-left)",
            paddingRight: "var(--ps-safe-right)",
          }}
        >
          {children}
        </main>
      </div>

      {/* Mobile Bottom 4-Tab Bar (`< 640px`) */}
      <nav
        aria-label="主导航"
        className="ps-nav-mist fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-[var(--border-hair)] sm:hidden"
        style={{
          height: "calc(var(--ps-bottom-nav-h) + var(--ps-safe-bottom))",
          paddingBottom: "var(--ps-safe-bottom)",
          paddingLeft: "var(--ps-safe-left)",
          paddingRight: "var(--ps-safe-right)",
        }}
      >
        {PRIMARY_TABS.map((tab) => {
          const active = activeTab === tab.key;
          const showDot = tab.key === "profile" && unreadInboxCount > 0;
          return (
            <button
              key={tab.key}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => onSelectTab(tab.key)}
              className="ps-pressable relative flex min-h-[48px] flex-col items-center justify-center gap-1 border-0 bg-transparent px-1 cursor-pointer"
            >
              <span
                className={`relative flex h-7 w-12 items-center justify-center rounded-full transition-[background-color,color] duration-150 ${
                  active
                    ? "bg-[color-mix(in_oklab,var(--accent-vermilion)_11%,var(--bg-sheet))] text-[var(--accent-vermilion-ink)]"
                    : "bg-transparent text-[var(--ink-muted)]"
                }`}
              >
                <Icon name={tab.icon} size={18} />
                {showDot ? (
                  <span
                    aria-label={`${unreadInboxCount} 条未读消息`}
                    className="absolute top-0.5 right-2.5 h-2 w-2 rounded-full bg-[var(--accent-vermilion)]"
                  />
                ) : null}
              </span>
              <span
                className={`ps-ui-label text-[12px] leading-none transition-colors duration-150 ${
                  active ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)]"
                }`}
              >
                {tab.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
