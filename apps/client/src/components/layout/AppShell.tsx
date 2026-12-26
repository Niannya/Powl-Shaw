import { lazy, useState, type ReactNode } from "react";
import { BrandMark, Icon, WarmDrawer, type ClientIconName } from "@/components/primitives";
import type { CoReadingViewProps } from "@/features/coreading/CoReadingView";
import type { PowlshawSpaceViewProps } from "@/features/powlshaw/PowlshawSpaceView";
import type { EditorialMedia } from "@/features/powlshaw/RichEditorialHtml";
import type { SalonTarget } from "@/features/powlshaw/SalonDetailDrawer";
import type { WorkTarget } from "@/features/powlshaw/libraryHistory";
import { useWishContext } from "@/features/wishlist/WishProvider";
import type { WishDrawerProps } from "@/features/wishlist/WishDrawer";
import type { WishSource } from "@/lib/useWishList";
import { useBackHandler } from "@/ports/client-port";

export type PrimaryTab = "shelf" | "coreading" | "powlshaw" | "profile";

const WishDrawer = lazy(() =>
  import("@/features/wishlist/WishDrawer").then(({ WishDrawer }) => ({ default: WishDrawer })),
);

export function ShellWishDrawer(props: Omit<WishDrawerProps, "items" | "onRemoveWish">) {
  const { items, removeWish } = useWishContext();
  useBackHandler(props.open, props.onClose);
  return <WishDrawer {...props} items={items} onRemoveWish={removeWish} />;
}

const CoReadingDetail = lazy(() =>
  import("@/features/coreading/CoReadingDetailDrawer").then(({ CoReadingDetailDrawer }) => ({
    default: CoReadingDetailDrawer,
  })),
);

export function CoReadingWishSource({
  source,
  view,
  onClose,
}: {
  source: Extract<WishSource, { kind: "coreading" | "booklist" }>;
  view: CoReadingViewProps;
  onClose: () => void;
}) {
  useBackHandler(source.kind === "booklist", onClose);
  if (source.kind === "coreading")
    return <CoReadingDetail book={source.book} view={view} onClose={onClose} />;
  const { entry } = source;
  return (
    <WarmDrawer open title={entry.listTitle || "书单"} onClose={onClose}>
      <p className="ps-ui-label text-[13px] text-[var(--ink-secondary)]">{entry.authorName}</p>
      <p className="whitespace-pre-wrap">{entry.commentary}</p>
      <ol className="divide-y divide-[var(--border-hair)]">
        {entry.listItems?.map((item, index) => (
          <li key={index} className="py-3">
            <p className="ps-display-title">{item.title}</p>
            <p className="ps-ui-label text-[13px] text-[var(--ink-secondary)]">{item.author}</p>
            <p className="whitespace-pre-wrap">{item.recommendation}</p>
          </li>
        ))}
      </ol>
    </WarmDrawer>
  );
}

const WishWorkReader = lazy(async () => {
  const [{ LibraryWorkReader }, { readRecent, recordRecent }] = await Promise.all([
    import("@/features/powlshaw/LibraryWorkReader"),
    import("@/features/powlshaw/libraryHistory"),
  ]);
  return {
    default: function WorkReader(
      props: Omit<React.ComponentProps<typeof LibraryWorkReader>, "onOpened">,
    ) {
      return <LibraryWorkReader {...props} onOpened={(slug) => recordRecent(slug, readRecent())} />;
    },
  };
});

const WishPostDetail = lazy(async () => {
  const [{ SalonDetailDrawer }, { SalonWorkGuard }] = await Promise.all([
    import("@/features/powlshaw/SalonDetailDrawer"),
    import("@/features/powlshaw/SalonQuoteActions"),
  ]);
  return {
    default: function PostDetail(props: React.ComponentProps<typeof SalonDetailDrawer>) {
      return (
        <SalonWorkGuard value={props.view.isDeniedWork}>
          <SalonDetailDrawer {...props} />
        </SalonWorkGuard>
      );
    },
  };
});
const WishMedia = lazy(() =>
  import("@/features/powlshaw/RichEditorialHtml").then(({ EditorialMediaOverlay }) => ({
    default: EditorialMediaOverlay,
  })),
);

export function PowlshawWishSource({
  source,
  view,
  onClose,
}: {
  source: Extract<WishSource, { kind: "salon_collection" | "salon_work" }>;
  view: PowlshawSpaceViewProps;
  onClose: () => void;
}) {
  const [post, setPost] = useState<SalonTarget | null>(
    source.kind === "salon_collection"
      ? { id: source.post.id, kind: source.post.kind, post: source.post }
      : null,
  );
  const [work, setWork] = useState<WorkTarget | null>(
    source.kind === "salon_work" ? source.work : null,
  );
  const [media, setMedia] = useState<EditorialMedia | null>(null);
  if (work && !view.isDeniedWork?.(work.slug)) {
    return (
      <WishWorkReader
        key={JSON.stringify([work.slug, work.chapterSlug])}
        target={work}
        view={view}
        onRead={setWork}
        onFollow={(target) => {
          setWork(null);
          setPost(target);
        }}
        onClose={() => (post ? setWork(null) : onClose())}
      />
    );
  }
  if (!post) return null;
  return (
    <>
      <WishPostDetail
        key={post.id}
        target={post}
        summary={post.post}
        view={view}
        onLoaded={(full) => setPost({ ...post, post: full })}
        onMedia={setMedia}
        onRead={setWork}
        onClose={onClose}
      />
      {media && <WishMedia media={media} onClose={() => setMedia(null)} />}
    </>
  );
}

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
  readonly onQuickImport?: () => void;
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
 * Strict breakpoint lock: `640px (sm)` / `1024px (lg)` / `1280px (xl)`.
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
  const themeAction = isDark ? "切换到日间模式" : "切换到夜间模式";

  return (
    <div className="relative flex min-h-dvh w-full flex-col bg-[var(--bg-page)] text-[var(--ink-primary)] sm:flex-row">
      {/* Left Spine Rail (`640..1023px`: 76px) / Expandable Desktop Sidebar (`>= 1024px`: 216px or 76px) */}
      <aside
        aria-label="主导航"
        className={`hidden w-[calc(76px+var(--ps-safe-left))] shrink-0 flex-col justify-between gap-4 overflow-y-auto border-r border-[var(--ps-rail-divider)] bg-[var(--ps-surface-rail)] py-4 transition-[width] duration-200 sm:sticky sm:top-0 sm:flex sm:h-dvh ${
          sidebarExpanded ? "lg:w-[calc(216px+var(--ps-safe-left))]" : ""
        }`}
        style={{
          paddingTop: "calc(16px + var(--ps-safe-top))",
          paddingLeft: "var(--ps-safe-left)",
        }}
      >
        <div className="flex shrink-0 flex-col gap-5 px-3">
          {/* Brand Header */}
          <div
            className={`flex items-center ${
              sidebarExpanded
                ? "justify-center lg:justify-between lg:px-1.5"
                : "flex-col justify-center gap-2"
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
              className="ps-touch-btn hidden shrink-0 items-center justify-center rounded-[2px] border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer hover:bg-[var(--bg-sheet)] hover:text-[var(--ink-primary)] lg:flex"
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
                  className={`group relative flex min-h-[46px] min-w-[44px] items-center rounded-[2px] border-y-0 border-r-0 border-l-2 transition-colors cursor-pointer ${
                    sidebarExpanded
                      ? "flex-col justify-center gap-0.5 px-1.5 lg:flex-row lg:justify-start lg:gap-3 lg:px-3"
                      : "flex-col justify-center gap-0.5 px-1.5"
                  } ${
                    active
                      ? "border-l-[var(--accent-vermilion)] bg-transparent text-[var(--ink-primary)]"
                      : "border-l-transparent bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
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
                      sidebarExpanded ? "text-[12px] lg:text-[14px]" : "text-[12px]"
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
        <div className="flex shrink-0 flex-col gap-2 px-3">
          <button
            type="button"
            onClick={onGlobalSearch}
            className={`ps-touch-btn flex items-center justify-center gap-2 rounded-[2px] border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer transition-colors hover:text-[var(--ink-primary)] ${
              sidebarExpanded ? "px-2 lg:hidden" : "px-2"
            }`}
            aria-label="搜索与快捷操作"
            aria-keyshortcuts="Control+k Meta+k"
            title="搜索与快捷操作 · Ctrl K"
          >
            <Icon name="search" size={17} />
            {sidebarExpanded ? (
              <span className="ps-ui-label hidden items-center gap-2 text-[13px] lg:flex">
                搜索
                <kbd className="ps-tabular rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                  Ctrl K
                </kbd>
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={onToggleDark}
            aria-label={themeAction}
            className={`ps-touch-btn flex items-center justify-center gap-2 rounded-[2px] border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer transition-colors hover:text-[var(--ink-primary)] ${
              sidebarExpanded ? "px-2 lg:justify-start lg:px-3" : "px-2"
            }`}
          >
            <Icon name={isDark ? "sun" : "moon"} size={17} />
            {sidebarExpanded ? (
              <span className="ps-ui-label hidden text-[13px] lg:inline">{themeAction}</span>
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
          className="sticky top-0 z-30 hidden h-[calc(var(--ps-desktop-titlebar-h)+var(--ps-safe-top))] min-h-[calc(48px+var(--ps-safe-top))] shrink-0 items-center justify-between border-b border-[var(--ps-rail-divider)] bg-[var(--ps-surface-rail)] px-4 pt-[var(--ps-safe-top)] select-none lg:flex"
        >
          <div className="flex items-center gap-3" data-tauri-drag-region="">
            <span className="ps-ui-label tracking-[0.14em] text-[var(--ink-muted)]">
              破晓 · {PRIMARY_TABS.find((t) => t.key === activeTab)?.label ?? "书架"}
            </span>
          </div>
          <div className="absolute left-1/2 flex -translate-x-1/2 items-center gap-2">
            <button
              type="button"
              onClick={onGlobalSearch}
              aria-keyshortcuts="Control+k Meta+k"
              className="ps-touch-btn group flex items-center rounded-[2px] border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer hover:text-[var(--ink-primary)]"
            >
              <span className="ps-ui-label flex h-7 items-center gap-2 border-b border-[var(--border-hair)] px-2.5 group-hover:border-[var(--accent-vermilion)]">
                <Icon name="search" size={13} />
                搜索与快捷操作
                <kbd className="ps-tabular rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                  Ctrl K
                </kbd>
              </span>
            </button>
          </div>
          {isDesktopTauri && onWindowMinimize && onWindowMaximize && onWindowClose ? (
            <div data-ps-window-controls="" className="ml-auto flex items-center gap-0.5">
              {onQuickImport && (
                <button
                  type="button"
                  className="ps-touch-btn ps-ui-label mr-3 cursor-pointer rounded-[2px] border-0 bg-transparent px-2 text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  onClick={onQuickImport}
                >
                  导入书籍
                </button>
              )}
              <button
                type="button"
                aria-label="最小化"
                onClick={onWindowMinimize}
                className="ps-touch-btn flex items-center justify-center rounded-[2px] border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name="minus" size={14} />
              </button>
              <button
                type="button"
                aria-label="最大化"
                onClick={onWindowMaximize}
                className="ps-touch-btn flex items-center justify-center rounded-[2px] border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name="square" size={12} />
              </button>
              <button
                type="button"
                aria-label="关闭窗口"
                onClick={onWindowClose}
                className="ps-touch-btn flex items-center justify-center rounded-[2px] border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)] hover:text-[var(--accent-vermilion-ink)]"
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          ) : null}
        </header>

        {/* Main Scrollable Viewport */}
        <main className="ps-tab-content min-w-0 flex-1 pt-[var(--ps-safe-top)] pr-[var(--ps-safe-right)] pb-[calc(var(--ps-bottom-nav-h)+var(--ps-safe-bottom)+18px)] pl-[var(--ps-safe-left)] sm:pb-8 sm:pl-0 lg:pt-0">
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
              className="ps-focus-inset ps-pressable relative flex min-h-[48px] min-w-[44px] flex-col items-center justify-center gap-0.5 border-0 bg-transparent px-1 cursor-pointer"
            >
              {active ? (
                <span
                  aria-hidden="true"
                  className="absolute top-0 left-1/2 h-[2px] w-[18px] -translate-x-1/2 bg-[var(--accent-vermilion)]"
                />
              ) : null}
              <span
                className={`relative flex h-7 w-12 items-center justify-center transition-[color] duration-150 ${
                  active ? "text-[var(--accent-vermilion-ink)]" : "text-[var(--ink-muted)]"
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
