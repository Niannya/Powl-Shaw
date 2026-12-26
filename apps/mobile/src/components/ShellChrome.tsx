/*
 * Refactoring UI Step 1-3 Constraint Brief (4 Primary Editorial Folios & 2D Solid Chrome):
 * - Content Ranking: Strictly ONE asymmetric visual hero per primary tab (Bookshelf: single-sheet desk card; Co-reading: current poster card; Community: Vol I 2-col lead; Profile: in-place current-month 7-col reading calendar)
 * - Chrome: Zero backdrop-filter glass; <640px 98% solid bottom bar, >=640px pure --bg-whisper 72px left spine rail
 * - Copy: 100% plain-language operation + site-copy.ts aligned terms (`书架 / 共读 / 社区 / 我的`, `暖白 / 浅米 / 冷白 / 纯白`)
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  ArictiaButton,
  BrandMark,
  DayNightToggle,
  DotLeader,
  Icon,
  Stamp,
  type MobileIconName,
} from "@/components/primitives";
import { BunkoCover, GhostImportCover, type BunkoBookItem } from "@/components/BunkoCover";
import {
  computePaperIndex,
  INTERFACE_PAPER_LABELS,
  type InterfacePaper,
} from "@/lib/mobile-tokens";
import { ReadingCalendarCard, type ReadingDayRecord } from "@/stats/ReadingCalendarView";

export type PrimaryTab = "shelf" | "co-reading" | "community" | "profile";

const PRIMARY_TABS: readonly {
  readonly key: PrimaryTab;
  readonly label: string;
  readonly icon: MobileIconName;
}[] = [
  { key: "shelf", label: "书架", icon: "library" },
  { key: "co-reading", label: "共读", icon: "book-open" },
  { key: "community", label: "社区", icon: "compass" },
  { key: "profile", label: "我的", icon: "user" },
];

/**
 * 2D `(W, H)` Solid-Paper Navigation Chrome (`V-05`):
 * - `< 640px`: 98% solid bottom 4-tab bar (56px / 48px compact) with top-centered 2px 44% bar + 36x24px wash pad.
 * - `>= 640px`: pure `--bg-whisper` 72px spine left rail with 24px Micro `moon` BrandMark + DayNightToggle + left-edge 2x28px vertical bar + 48x48px `--bg-sheet` pad.
 */
export function MobileShellFrame({
  activeTab,
  onSelectTab,
  isDark,
  onToggleDark,
  forceRail = false,
  compactHeight: compactHeightProp,
  children,
}: Readonly<{
  activeTab: PrimaryTab;
  onSelectTab: (tab: PrimaryTab) => void;
  isDark: boolean;
  onToggleDark: () => void;
  forceRail?: boolean;
  compactHeight?: boolean;
  children: ReactNode;
}>) {
  const [autoViewportH, setAutoViewportH] = useState<number>(() =>
    typeof window !== "undefined" ? (window.visualViewport?.height ?? window.innerHeight) : 800,
  );

  useEffect(() => {
    const update = () => {
      setAutoViewportH(window.visualViewport?.height ?? window.innerHeight);
    };
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
    };
  }, []);

  const compactHeight = compactHeightProp ?? autoViewportH < 500;
  const ultraCompactRail = autoViewportH < 340;
  return (
    <div
      className={`relative flex min-h-dvh w-full bg-[var(--bg-page)] text-[var(--ink-primary)] ${
        forceRail ? "flex-row" : "flex-col sm:flex-row"
      }`}
    >
      {/* Left 72px Spine Rail (`>= 640px` or `forceRail`) */}
      <aside
        aria-label="主导航"
        className={`${forceRail ? "flex" : "hidden sm:flex"} w-[72px] shrink-0 flex-col items-center justify-between border-r border-[var(--border-hair)] bg-[var(--bg-whisper)] py-4`}
      >
        <div className="flex flex-col items-center gap-5">
          {!ultraCompactRail ? <BrandMark phase="moon" size={24} /> : null}
          <nav className="flex flex-col items-center gap-2">
            {PRIMARY_TABS.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => onSelectTab(tab.key)}
                  className="relative flex h-[54px] w-[72px] flex-col items-center justify-center border-0 bg-transparent cursor-pointer"
                >
                  {active ? (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 h-[28px] w-[2px]"
                      style={{ backgroundColor: "var(--accent-vermilion)" }}
                    />
                  ) : null}
                  <span
                    className={`flex h-[48px] w-[48px] flex-col items-center justify-center gap-1 ${
                      active
                        ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-muted)]"
                    }`}
                  >
                    <Icon name={tab.icon} size={17} />
                    <span className="ps-ui-micro text-[11px] leading-none">{tab.label}</span>
                  </span>
                </button>
              );
            })}
          </nav>
        </div>
        {!ultraCompactRail && !compactHeight ? (
          <DayNightToggle isDark={isDark} onToggle={onToggleDark} />
        ) : null}
      </aside>

      {/* Main Content Area */}
      <main
        className={`min-w-0 flex-1 ${
          forceRail ? "pb-6" : "pb-[calc(var(--ps-bottom-nav-h)+24px)] sm:pb-6"
        }`}
      >
        {children}
      </main>

      {/* Bottom 4-Tab Bar (`< 640px`, 98% solid opaque paper, zero glass blur) */}
      {!forceRail ? (
        <nav
          aria-label="主导航"
          className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-[var(--border-hair)] sm:hidden"
          style={{
            height: compactHeight
              ? "calc(48px + var(--safe-area-bottom))"
              : "calc(56px + var(--safe-area-bottom))",
            paddingBottom: "var(--safe-area-bottom)",
            backgroundColor: "var(--ps-mobile-bg-nav)",
          }}
        >
          {PRIMARY_TABS.map((tab) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onSelectTab(tab.key)}
                className="relative flex min-h-[44px] flex-col items-center justify-center gap-0.5 border-0 bg-transparent cursor-pointer"
              >
                {active ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-0 h-[2px] w-[44%]"
                    style={{ backgroundColor: "var(--accent-vermilion)" }}
                  />
                ) : null}
                <span
                  className="flex h-[24px] w-[36px] items-center justify-center"
                  style={{
                    backgroundColor: active
                      ? "color-mix(in oklab, var(--accent-vermilion) 8%, transparent)"
                      : "transparent",
                    color: active ? "var(--ink-primary)" : "var(--ink-muted)",
                  }}
                >
                  <Icon name={tab.icon} size={17} />
                </span>
                <span
                  className="ps-ui-micro text-[11px] leading-none"
                  style={{ color: active ? "var(--ink-primary)" : "var(--ink-muted)" }}
                >
                  {tab.label}
                </span>
              </button>
            );
          })}
        </nav>
      ) : null}
    </div>
  );
}

/**
 * Tab 1 · `书架` (`V-24 / A2 / A3`):
 * - 48px borderless light header (collapsible search + frameless `＋ 导入`)
 * - Single-sheet `--bg-sheet` Desk Card (`1 primary + 2 secondary`, zero 2px heavy black top beam, 3x18px paperIndex spine strips)
 * - 28px breathing gap -> sole 2px `SectionRule` -> single-row 44px frameless `IndexTab` + grid/list toggle
 * - Default 3-col grid (`2-col` under `largeText` / `<340px`) with anti-stutter 20px info slots
 */
export function BookshelfView({
  books,
  largeText = false,
  showGhostImport = false,
  importingFile = null,
  importError = null,
  onClearImportError,
  onOpenBook,
  onTriggerImport,
}: Readonly<{
  books: readonly BunkoBookItem[];
  largeText?: boolean;
  showGhostImport?: boolean;
  importingFile?: { readonly name: string; readonly percent: number } | null;
  importError?: string | null;
  onClearImportError?: () => void;
  onOpenBook?: (book: BunkoBookItem) => void;
  onTriggerImport?: () => void;
}>) {
  const [filter, setFilter] = useState<"all" | "site" | "anthology" | "local" | "comic">("all");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");

  const recentPrimary = books[0];
  const recentSecondary = books.slice(1, 3);

  const filteredBooks = books.filter((b) => {
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      if (!b.title.toLowerCase().includes(q) && !b.author.toLowerCase().includes(q)) return false;
    }
    if (filter === "site") return b.sourceKind === "reading_book" || b.sourceKind === "site_work";
    if (filter === "anthology") return b.sourceKind === "site_anthology";
    if (filter === "local") return b.sourceKind === "local" || b.sourceKind === "personal_cloud";
    if (filter === "comic") return b.format === "CBZ";
    return true;
  });

  return (
    <div className="ps-shelf-container mx-auto w-full max-w-[960px] px-[18px] pt-2 pb-6 sm:px-7">
      {/* 48px Frameless Light Header */}
      <header className="flex h-[48px] items-center justify-between gap-2">
        <div className="flex items-baseline gap-2.5">
          <h1 className="ps-display-title m-0 text-[24px] leading-[1.28] font-normal text-[var(--ink-primary)]">
            书架
          </h1>
          <span className="ps-tabular font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
            {books.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="搜索书架"
            aria-expanded={searchOpen}
            onClick={() => setSearchOpen((v) => !v)}
            className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer"
          >
            <Icon name="search" size={17} />
          </button>
          <button
            type="button"
            onClick={onTriggerImport}
            className="inline-flex min-h-[44px] items-center gap-1 border-0 bg-transparent px-2 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
          >
            <Icon name="plus" size={15} />
            <span>导入</span>
          </button>
        </div>
      </header>

      {/* Collapsible On-Demand Single-Hairline Search (`>=44px` touch floor on coarse pointers) */}
      {searchOpen ? (
        <div className="mb-3 flex items-center gap-2 border-b border-[var(--ink-primary)] pb-1">
          <Icon name="search" size={14} className="text-[var(--ink-muted)]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索书名或作者"
            className="min-h-[44px] flex-1 border-0 bg-transparent text-[14px] text-[var(--ink-primary)] focus:outline-none"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center border-0 bg-transparent px-2 ps-ui-micro text-[var(--ink-muted)] cursor-pointer"
            >
              清除
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Hero: Single-Sheet Desk Card (`1 primary + 2 secondary`, ZERO heavy 2px black top beam) */}
      {recentPrimary ? (
        <section
          aria-label="最近阅读"
          className="mt-2 border border-[var(--border-hair)] bg-[var(--bg-sheet)]"
          style={{ boxShadow: "var(--shadow-sheet-subtle)" }}
        >
          {/* Primary Book Row */}
          <div className="flex gap-3.5 p-3.5">
            <div className="w-[68px] shrink-0">
              <BunkoCover book={recentPrimary} onClick={() => onOpenBook?.(recentPrimary)} />
            </div>
            <div className="flex min-w-0 flex-1 flex-col justify-between">
              <div>
                <div className="ps-ui-micro ps-tabular text-[var(--ink-muted)]">
                  {recentPrimary.sourceKind === "reading_book" ? "共读" : recentPrimary.format} ·{" "}
                  {recentPrimary.progressPct}%
                </div>
                <h2 className="ps-display-title mt-1 mb-0.5 line-clamp-2 text-[20px] leading-[1.3] font-medium text-[var(--ink-primary)]">
                  {recentPrimary.title}
                </h2>
                <p className="m-0 truncate ps-ui-micro text-[var(--ink-secondary)]">
                  {recentPrimary.chapterTitle}
                </p>
              </div>
              <div className="mt-2.5 flex items-center justify-between gap-3">
                <div className="flex flex-1 items-center gap-2">
                  <div className="h-[2px] flex-1 bg-[var(--border-hair)]">
                    <div
                      className="h-full"
                      style={{
                        width: `${recentPrimary.progressPct}%`,
                        backgroundColor: "var(--accent-vermilion)",
                      }}
                    />
                  </div>
                  <span className="ps-tabular font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)]">
                    {recentPrimary.progressPct}%
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenBook?.(recentPrimary)}
                  className="ps-spine-action shrink-0 text-[13px]"
                >
                  <span>继续阅读</span>
                  <span aria-hidden="true">→</span>
                </button>
              </div>
            </div>
          </div>

          {/* Secondary 2-3 Compact Rows (NO mini thumbnails — 3x18px deterministic `paperIndex` spine strips!) */}
          {recentSecondary.length > 0 ? (
            <div className="border-t border-[var(--row-rule-l3)]">
              {recentSecondary.map((item) => {
                const pIdx = computePaperIndex(item.stableIdentity);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onOpenBook?.(item)}
                    className="flex min-h-[48px] w-full items-center justify-between gap-3 border-0 border-b border-[var(--row-rule-l3)] bg-transparent px-3.5 text-left last:border-b-0 cursor-pointer"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        data-paper-index={pIdx}
                        aria-hidden="true"
                        className="h-[18px] w-[3px] shrink-0 border border-[var(--border-control)]"
                        style={{ backgroundColor: "var(--cover-bg)" }}
                      />
                      <span className="truncate font-[family-name:var(--font-body-serif)] text-[14.5px] text-[var(--ink-primary)]">
                        {item.title}
                      </span>
                      <span className="hidden truncate ps-ui-micro text-[var(--ink-muted)] sm:inline">
                        · {item.chapterTitle}
                      </span>
                    </div>
                    <span className="ps-tabular shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                      {item.progressPct}%
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 28px Breathing Whitespace + Sole 2px Primary Ink SectionRule */}
      <div className="mt-7">
        <div className="h-[2px] w-full bg-[var(--ink-primary)]" />

        {/* Single-Row 44px Frameless IndexTab + Grid/List Toggle (saves 64px vs 2-row toolbar) */}
        <div className="flex min-h-[44px] items-center justify-between gap-2 border-b border-[var(--border-hair)]">
          <div className="flex items-center gap-4 overflow-x-auto">
            {(
              [
                ["all", "全部"],
                ["site", "站内"],
                ["anthology", "合订卷"],
                ["local", "本地"],
                ["comic", "漫画"],
              ] as const
            ).map(([k, label]) => {
              const active = filter === k;
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(k)}
                  className="relative inline-flex min-h-[44px] shrink-0 items-center border-0 bg-transparent px-0.5 ps-ui-micro cursor-pointer"
                  style={{
                    color: active ? "var(--ink-primary)" : "var(--ink-muted)",
                  }}
                >
                  <span>{label}</span>
                  {active ? (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--ink-primary)]"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            aria-label={viewMode === "grid" ? "切换为列表视图" : "切换为网格视图"}
            onClick={() => setViewMode((m) => (m === "grid" ? "list" : "grid"))}
            className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer"
          >
            <Icon name={viewMode === "grid" ? "list" : "grid"} size={16} />
          </button>
        </div>
      </div>

      {importError ? (
        <div
          role="alert"
          className="mt-2 flex min-h-[44px] items-center justify-between gap-2 bg-[var(--bg-whisper)] px-3 py-2"
          style={{ borderLeft: "2px solid var(--accent-vermilion)" }}
        >
          <span className="ps-ui-micro text-[var(--ink-primary)]">{importError}</span>
          {onClearImportError ? (
            <button
              type="button"
              onClick={onClearImportError}
              className="min-h-[44px] border-0 bg-transparent px-1 ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
            >
              关闭
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Collection Grid / List (`@container bookshelf` adaptive: <340 -> 2 cols) */}
      {viewMode === "grid" ? (
        <div className="ps-shelf-grid mt-4" data-large-text={largeText ? "true" : "false"}>
          {importingFile || showGhostImport ? (
            <GhostImportCover
              fileName={importingFile?.name ?? "远山淡影-石黑一雄.epub"}
              percent={importingFile?.percent ?? 58}
            />
          ) : null}
          {filteredBooks.map((book) => (
            <BunkoCover
              key={book.id}
              book={book}
              showSlotBelow
              onClick={() => onOpenBook?.(book)}
            />
          ))}
        </div>
      ) : (
        <div className="mt-2 flex flex-col divide-y divide-[var(--row-rule-l3)]">
          {filteredBooks.map((book) => {
            const pIdx = computePaperIndex(book.stableIdentity);
            return (
              <div
                key={book.id}
                className="flex min-h-[56px] items-center justify-between gap-3 py-2"
              >
                <button
                  type="button"
                  onClick={() => onOpenBook?.(book)}
                  className="flex min-w-0 flex-1 items-center gap-3 border-0 bg-transparent p-0 text-left cursor-pointer"
                >
                  <span
                    data-paper-index={pIdx}
                    aria-hidden="true"
                    className="h-[32px] w-[4px] shrink-0 border border-[var(--border-control)]"
                    style={{ backgroundColor: "var(--cover-bg)" }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-[family-name:var(--font-display-serif)] text-[15px] text-[var(--ink-primary)]">
                      {book.title}
                    </div>
                    <div className="truncate ps-ui-micro text-[var(--ink-muted)]">
                      {book.author} · {book.progressLabel}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  aria-label={`${book.title} 更多操作`}
                  className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
                >
                  <Icon name="more" size={16} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Tab 2 · `共读` (`§7.1`): Current sheet poster card + frameless archive rows + frameless left-silk feed.
 */
export interface CoReadingBookSummary {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly progressPct: number;
  readonly chapterIndex: number;
  readonly chapterTotal: number;
  readonly remoteRef?: string;
}

export interface CoReadingFeedItem {
  readonly id: string;
  readonly bookId?: string;
  readonly bookTitle: string;
  readonly chapterNum: number;
  readonly who: string;
  readonly quote: string;
  readonly comment: string;
  readonly tone: "vermilion" | "salon";
}

export function CoReadingView({
  accountSignedIn = true,
  activeBook,
  otherBooks = [],
  feedItems: providedFeedItems,
  activeBookProgressPct = 33,
  activeChapterIndex = 1,
  activeChapterTotal = 3,
  isDownloaded = false,
  enrolledArchives = [],
  onSignIn,
  onOpenActiveBook,
  onOpenBookById,
  onOpenCommunityReading,
  onDownloadFullBook,
  onEnrollConcludedBook,
}: Readonly<{
  accountSignedIn?: boolean;
  activeBook?: CoReadingBookSummary | null;
  otherBooks?: readonly CoReadingBookSummary[];
  feedItems?: readonly CoReadingFeedItem[];
  activeBookProgressPct?: number;
  activeChapterIndex?: number;
  activeChapterTotal?: number;
  isDownloaded?: boolean;
  enrolledArchives?: readonly string[];
  onSignIn?: () => void;
  onOpenActiveBook?: () => void;
  onOpenBookById?: (bookId: string) => void;
  onOpenCommunityReading?: () => void;
  onDownloadFullBook?: () => void;
  onEnrollConcludedBook?: (archiveId: string, title: string) => void;
}>) {
  const [subTab, setSubTab] = useState<"books" | "feed">("books");
  const [onlyReadChapters, setOnlyReadChapters] = useState(true);
  const [selectedBookFilter, setSelectedBookFilter] = useState<string>("all");

  const resolvedActive =
    activeBook !== undefined
      ? activeBook
      : {
          id: "book_glass_tower",
          title: "关于三花猫娘发疯病例之真相",
          author: "破晓共读室",
          progressPct: activeBookProgressPct,
          chapterIndex: activeChapterIndex,
          chapterTotal: activeChapterTotal,
        };

  const allCoReadingBooks = resolvedActive ? [resolvedActive, ...otherBooks] : [...otherBooks];
  const filterOptions: readonly { id: string; label: string }[] = [
    { id: "all", label: "全部共读书" },
    ...allCoReadingBooks.map((b) => ({ id: b.id, label: b.title })),
  ];
  const currentFilterLabel =
    filterOptions.find((f) => f.id === selectedBookFilter)?.label ?? "全部共读书";

  const rawFeedItems: readonly CoReadingFeedItem[] = providedFeedItems ?? [];
  const feedItems = rawFeedItems.filter((item) => {
    if (selectedBookFilter !== "all" && item.bookId !== selectedBookFilter) return false;
    if (onlyReadChapters && resolvedActive && item.bookId === resolvedActive.id) {
      if (item.chapterNum > resolvedActive.chapterIndex) return false;
    }
    return true;
  });

  const displayPct = resolvedActive?.progressPct ?? 0;
  const displayChapter = resolvedActive?.chapterIndex ?? 1;
  const displayTotal = Math.max(1, resolvedActive?.chapterTotal ?? 1);
  const completedDots = Math.max(1, Math.min(12, Math.round((displayPct / 100) * 12)));

  return (
    <div className="mx-auto w-full max-w-[820px] px-[18px] pt-2 pb-6 sm:px-7">
      <header className="flex h-[48px] items-center justify-between">
        <h1 className="ps-display-title m-0 text-[24px] font-normal text-[var(--ink-primary)]">
          共读
        </h1>
        <div className="flex gap-4">
          {(
            [
              ["books", "共读书目"],
              ["feed", "动态"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              aria-pressed={subTab === k}
              onClick={() => setSubTab(k)}
              className="relative min-h-[44px] border-0 bg-transparent ps-ui-micro cursor-pointer"
              style={{
                color: subTab === k ? "var(--ink-primary)" : "var(--ink-muted)",
              }}
            >
              {label}
              {subTab === k ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-1 h-[2px] bg-[var(--accent-vermilion)]"
                />
              ) : null}
            </button>
          ))}
        </div>
      </header>

      {subTab === "books" ? (
        <div className="mt-2 flex flex-col gap-7">
          {!accountSignedIn && !resolvedActive ? (
            <article
              className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-5"
              style={{
                borderTop: "2px solid var(--accent-vermilion)",
                boxShadow: "var(--shadow-sheet-subtle)",
              }}
            >
              <h2 className="ps-display-title mt-0 mb-1.5 text-[20px] font-normal text-[var(--ink-primary)]">
                登录后同步站内共读室
              </h2>
              <p className="mt-0 mb-4 font-[family-name:var(--font-marginalia)] text-[14px] leading-[1.7] text-[var(--ink-secondary)]">
                登录后可自动发现你在破晓共读室报名的在读书目、下载整本离线阅读，并按书开关同读批注。
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <ArictiaButton tone="zone" onClick={onSignIn}>
                  登录破晓账号
                </ArictiaButton>
                {onOpenCommunityReading ? (
                  <button
                    type="button"
                    onClick={onOpenCommunityReading}
                    className="ps-spine-action"
                  >
                    <span>浏览共读大厅</span>
                    <span aria-hidden="true">→</span>
                  </button>
                ) : null}
              </div>
            </article>
          ) : resolvedActive ? (
            /* Hero: Current Active Co-Reading Sheet Poster Card */
            <article
              className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4"
              style={{
                borderTop: "2px solid var(--accent-vermilion)",
                boxShadow: "var(--shadow-sheet-subtle)",
              }}
            >
              <div className="flex items-center justify-between">
                <span className="ps-latin-eyebrow ps-tabular text-[var(--ink-muted)]">
                  CO-READING
                </span>
                <Stamp variant="dashed" tone="vermilion">
                  共读中
                </Stamp>
              </div>
              <h2 className="ps-display-title mt-2 mb-1 text-[21px] leading-[1.3] font-medium text-[var(--ink-primary)]">
                {resolvedActive.title}
              </h2>
              <p className="m-0 font-[family-name:var(--font-marginalia)] text-[14px] text-[var(--ink-secondary)]">
                {resolvedActive.author || "破晓共读室"} · 共 {displayTotal} 章
              </p>

              {/* Compact Type-Block Progress Strip */}
              <div className="mt-4 flex items-center gap-1" aria-label="章节进度点格">
                {Array.from({ length: 12 }).map((_, i) => (
                  <span
                    key={i}
                    className="h-[10px] flex-1"
                    style={{
                      backgroundColor:
                        i < completedDots - 1
                          ? "var(--accent-vermilion)"
                          : i === completedDots - 1
                            ? "color-mix(in oklab, var(--accent-vermilion) 28%, var(--bg-sheet))"
                            : "var(--bg-whisper)",
                      border: "1px solid var(--border-hair)",
                    }}
                  />
                ))}
              </div>
              <div className="mt-1.5 flex items-center justify-between ps-ui-micro ps-tabular text-[var(--ink-muted)]">
                <span>
                  阅读进度 · 第 {displayChapter} / {displayTotal} 章
                </span>
                <span>{displayPct}%</span>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <ArictiaButton
                  tone="zone"
                  onClick={() =>
                    onOpenBookById ? onOpenBookById(resolvedActive.id) : onOpenActiveBook?.()
                  }
                >
                  继续阅读
                </ArictiaButton>
                <button
                  type="button"
                  aria-pressed={isDownloaded}
                  onClick={onDownloadFullBook}
                  className="inline-flex min-h-[44px] items-center gap-1.5 border-0 bg-transparent px-2 ps-ui-micro text-[var(--ink-secondary)] cursor-pointer"
                >
                  <Icon name="download" size={15} />
                  <span>{isDownloaded ? "已离线保存整本 · 刷新" : "同步 / 下载整本书"}</span>
                </button>
              </div>
            </article>
          ) : (
            <article
              className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-5"
              style={{ borderTop: "2px solid var(--accent-vermilion)" }}
            >
              <h2 className="ps-display-title mt-0 mb-1.5 text-[20px] font-normal text-[var(--ink-primary)]">
                当前账号暂无已同步共读书目
              </h2>
              <p className="mt-0 mb-4 font-[family-name:var(--font-marginalia)] text-[14px] leading-[1.7] text-[var(--ink-secondary)]">
                可点击同步拉取你在网页端已报名的书目，或前往共读大厅选择当期/往期书目报名。
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <ArictiaButton tone="zone" onClick={onDownloadFullBook}>
                  立即同步已报名书目
                </ArictiaButton>
                {onOpenCommunityReading ? (
                  <button
                    type="button"
                    onClick={onOpenCommunityReading}
                    className="ps-spine-action"
                  >
                    <span>前往共读大厅报名</span>
                    <span aria-hidden="true">→</span>
                  </button>
                ) : null}
              </div>
            </article>
          )}

          {otherBooks.length > 0 ? (
            <section>
              <div className="h-[2px] w-full bg-[var(--ink-primary)]" />
              <div className="mt-3 mb-2 flex items-center justify-between">
                <h3 className="m-0 ps-ui-micro text-[var(--ink-muted)]">其余已报名共读书目</h3>
              </div>
              <div className="flex flex-col divide-y divide-[var(--border-hair)]">
                {otherBooks.map((book) => (
                  <div
                    key={book.id}
                    className="flex min-h-[64px] items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-[family-name:var(--font-display-serif)] text-[16px] text-[var(--ink-primary)]">
                        {book.title}
                      </div>
                      <div className="mt-0.5 ps-ui-micro text-[var(--ink-muted)]">
                        {book.author || "破晓共读室"} · 第 {book.chapterIndex}/{book.chapterTotal}{" "}
                        章 · {book.progressPct}%
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenBookById?.(book.id)}
                      className="min-h-[44px] shrink-0 border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                    >
                      去阅读
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* Past Concluded Archive Entry (D94: open to late enrollment) */}
          <section>
            <div className="h-[2px] w-full bg-[var(--ink-primary)]" />
            <div className="mt-3 mb-2 flex items-center justify-between">
              <h3 className="m-0 ps-ui-micro text-[var(--ink-muted)]">往期已结营 · 开放补报名</h3>
              {onOpenCommunityReading ? (
                <button
                  type="button"
                  onClick={onOpenCommunityReading}
                  className="min-h-[44px] border-0 bg-transparent ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
                >
                  共读总厅 →
                </button>
              ) : null}
            </div>
            <p className="mt-0 mb-2 ps-ui-micro text-[var(--ink-secondary)]">
              已结营共读书目仍开放新成员补报名并写批注与回复，点击可直达站内共读室报名后离线同步。
            </p>
            {enrolledArchives.length > 0 ? (
              <div className="flex flex-col divide-y divide-[var(--border-hair)]">
                {enrolledArchives.map((slug) => (
                  <div
                    key={slug}
                    className="flex min-h-[56px] items-center justify-between gap-3 py-2"
                  >
                    <span className="truncate font-[family-name:var(--font-display-serif)] text-[15.5px] text-[var(--ink-primary)]">
                      {slug}
                    </span>
                    <button
                      type="button"
                      onClick={() => onEnrollConcludedBook?.(slug, slug)}
                      className="min-h-[44px] shrink-0 border border-[var(--border-control)] bg-transparent px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                    >
                      已报名 · 去阅读
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        </div>
      ) : (
        /* Frameless Left-Silk Magazine Feed (`D93` zero auto spoiler fold) */
        <div className="mt-2">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2">
            <button
              type="button"
              onClick={() => {
                const idx = filterOptions.findIndex((f) => f.id === selectedBookFilter);
                const next = filterOptions[(idx + 1) % filterOptions.length];
                setSelectedBookFilter(next?.id ?? "all");
              }}
              className="inline-flex min-h-[44px] items-center gap-1 border-0 bg-transparent px-0 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
            >
              <span>按书筛选：{currentFilterLabel}</span>
              <Icon name="chevron-down" size={14} />
            </button>
            <label className="flex min-h-[44px] cursor-pointer items-center gap-1.5 ps-ui-micro text-[var(--ink-secondary)]">
              <input
                type="checkbox"
                checked={onlyReadChapters}
                onChange={(e) => setOnlyReadChapters(e.target.checked)}
                className="accent-[var(--accent-vermilion)]"
              />
              <span>仅看已读章节动态</span>
            </label>
          </div>

          {feedItems.length === 0 ? (
            <div className="py-10 text-center">
              <p className="m-0 font-[family-name:var(--font-display-serif)] text-[16px] text-[var(--ink-primary)]">
                暂无共读动态
              </p>
              <p className="mt-1.5 mb-0 ps-ui-micro text-[var(--ink-muted)]">
                {accountSignedIn
                  ? "当前筛选条件下尚无已同步的同读批注或摘句。"
                  : "登录破晓账号并同步共读书目后，将在此展示真实同读批注动态。"}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-hair)]">
              {feedItems.map((item) => (
                <article key={item.id} className="py-5">
                  <div className="flex items-center justify-between ps-ui-micro text-[var(--ink-muted)]">
                    <span>{item.who}</span>
                    <span>{item.bookTitle}</span>
                  </div>
                  {item.quote ? (
                    <blockquote
                      className="mt-2.5 mb-2.5 pl-3 font-[family-name:var(--font-marginalia)] text-[14px] leading-[1.7] text-[var(--ink-secondary)]"
                      style={{
                        borderLeft: `2px solid ${
                          item.tone === "vermilion"
                            ? "var(--accent-vermilion)"
                            : "var(--zone-salon-accent)"
                        }`,
                      }}
                    >
                      {item.quote}
                    </blockquote>
                  ) : null}
                  <p className="m-0 font-[family-name:var(--font-body-serif)] text-[15px] leading-[1.72] text-[var(--ink-primary)]">
                    {item.comment}
                  </p>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Tab 3 · `社区` (`V-16 / A7`): Asymmetric double-rule newspaper 3-volume TOC + 100% solid 58px fusion topbar preview.
 */
export function CommunityIndexView({
  showFusionPreview = false,
  offlineSalonOutboxCount = 0,
  onOpenOutbox,
  onOpenCommunityPath,
}: Readonly<{
  showFusionPreview?: boolean;
  offlineSalonOutboxCount?: number;
  onOpenOutbox?: () => void;
  onOpenCommunityPath?: (path: string, title: string, canPackAnthology?: boolean) => void;
}>) {
  return (
    <div className="mx-auto w-full max-w-[820px] px-[18px] pt-2 pb-6 sm:px-7">
      {showFusionPreview ? (
        <div className="mb-5 flex h-[58px] items-center justify-between border border-[var(--border-hair)] bg-[var(--bg-page)] px-3">
          <button
            type="button"
            className="inline-flex min-h-[44px] items-center gap-1 border-0 bg-transparent ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
          >
            <Icon name="arrow-left" size={16} />
            <span>返回</span>
          </button>
          <span className="truncate font-[family-name:var(--font-display-serif)] text-[15px] text-[var(--ink-primary)]">
            第十届破晓杯 · 全部入围
          </span>
          <button
            type="button"
            className="inline-flex min-h-[44px] items-center gap-1 border-0 bg-transparent ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
          >
            <Icon name="plus" size={14} />
            <span>整卷加入书架</span>
          </button>
        </div>
      ) : null}

      {/* Double-Rule Newspaper Masthead */}
      <header className="pt-2">
        <div className="flex items-baseline justify-between">
          <div className="flex items-baseline gap-2">
            <h1 className="ps-display-title m-0 text-[24px] font-normal text-[var(--ink-primary)]">
              破晓
            </h1>
            <span className="ps-latin-eyebrow text-[var(--ink-secondary)]">POWLSHAW</span>
          </div>
          <span className="ps-latin-eyebrow text-[var(--ink-muted)]">EST. 2017</span>
        </div>
        <div className="mt-2.5 flex flex-col gap-[3px]">
          <div className="h-[2px] w-full bg-[var(--ink-primary)]" />
          <div className="h-[1px] w-full bg-[var(--border-hair)]" />
        </div>
      </header>

      {/* Single-Line Pinned Bulletin Strip */}
      <button
        type="button"
        onClick={() => onOpenCommunityPath?.("/bulletins", "站务公告")}
        className="mt-3 flex min-h-[44px] w-full items-center justify-between gap-2 border-0 bg-[var(--bg-whisper)] px-3 py-2 text-left cursor-pointer"
        style={{ borderLeft: "2px solid var(--accent-vermilion)" }}
      >
        <span className="truncate ps-ui-micro text-[var(--ink-primary)]">
          公告：v0.3.0 上线本地优先阅读器、双分区书架与无加密整本共读
        </span>
        <Icon name="chevron-right" size={13} className="text-[var(--ink-muted)]" />
      </button>

      {offlineSalonOutboxCount > 0 ? (
        <button
          type="button"
          onClick={onOpenOutbox}
          className="mt-2 flex min-h-[44px] w-full items-center justify-between gap-2 bg-[var(--bg-whisper)] px-3 py-2 text-left cursor-pointer"
          style={{ borderLeft: "2px dashed var(--zone-salon-accent)" }}
        >
          <span className="ps-ui-micro text-[var(--ink-primary)]">
            {offlineSalonOutboxCount} 条展厅随笔待发送 · 联网后发布
          </span>
          <Icon name="chevron-right" size={13} className="text-[var(--ink-muted)]" />
        </button>
      ) : null}

      {/* Volume I: Contests & Anthologies (Asymmetric 2-Col Lead Block + Numbered Dot-Leader Rows) */}
      <section className="mt-8">
        <div className="flex items-baseline gap-2.5">
          <span
            className="font-[family-name:var(--font-en)] text-[24px] leading-none font-normal"
            style={{ color: "var(--accent-vermilion)" }}
          >
            I.
          </span>
          <h2 className="m-0 ps-ui-micro text-[var(--ink-secondary)]">赛事与文集</h2>
        </div>

        {/* 2-Col Front-Page Lead Block */}
        <div className="mt-3 grid grid-cols-2 divide-x divide-[var(--border-hair)] border-y border-[var(--border-hair)] py-3.5">
          <button
            type="button"
            onClick={() =>
              onOpenCommunityPath?.("/powlshaw/current", "第十届破晓杯 · 全部入围", true)
            }
            className="flex flex-col items-start border-0 bg-transparent pr-3 text-left cursor-pointer"
          >
            <span className="font-[family-name:var(--font-display-serif)] text-[17px] text-[var(--ink-primary)]">
              当期正赛
            </span>
            <span className="mt-1 ps-ui-micro text-[var(--ink-muted)]">第十届 · 评议进行中</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenCommunityPath?.("/events", "历年活动归档", true)}
            className="flex flex-col items-start border-0 bg-transparent pl-4 text-left cursor-pointer"
          >
            <span className="font-[family-name:var(--font-display-serif)] text-[17px] text-[var(--ink-primary)]">
              历年活动
            </span>
            <span className="mt-1 ps-ui-micro text-[var(--ink-muted)]">2017 – 2026 归档</span>
          </button>
        </div>

        <div className="mt-2 flex flex-col">
          {[
            { no: "01", label: "季刊首页", note: "最新导读与评注", path: "/home" },
            { no: "02", label: "评议", note: "赛道短评与丝线脉络", path: "/reviews" },
            { no: "03", label: "全站检索", note: "篇名、作者与全文", path: "/search" },
          ].map((item) => (
            <button
              key={item.no}
              type="button"
              onClick={() => onOpenCommunityPath?.(item.path, item.label)}
              className="flex min-h-[44px] items-center gap-2.5 border-0 bg-transparent px-0 text-left cursor-pointer"
            >
              <span className="ps-tabular font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)]">
                {item.no}
              </span>
              <span className="font-[family-name:var(--font-display-serif)] text-[15.5px] text-[var(--ink-primary)]">
                {item.label}
              </span>
              <DotLeader />
              <span className="ps-ui-micro text-[var(--ink-muted)]">{item.note}</span>
              <Icon name="chevron-right" size={12} className="text-[var(--ink-muted)]" />
            </button>
          ))}
        </div>
      </section>

      {/* Volume II: Salon & Archive (with Zone-Silk Anchors) */}
      <section className="mt-9">
        <div className="flex items-baseline gap-2.5">
          <span
            className="font-[family-name:var(--font-en)] text-[24px] leading-none font-normal"
            style={{ color: "var(--zone-salon-accent)" }}
          >
            II.
          </span>
          <h2 className="m-0 ps-ui-micro text-[var(--ink-secondary)]">客厅与档案</h2>
        </div>

        <div className="mt-2.5 flex flex-col">
          {[
            {
              label: "展厅",
              note: "合集 · 随笔 · 讨论",
              silk: "var(--zone-salon-accent)",
              path: "/salon",
              pack: true,
            },
            {
              label: "空房间",
              note: "摘句拼贴与回声",
              silk: "var(--zone-wander-accent)",
              path: "/wander",
            },
            { label: "提问箱", note: "向作者匿名或署名提问", path: "/askbox" },
            { label: "全部公告", note: "站务与版本更新记录", path: "/bulletins" },
            { label: "时光机", note: "往昔界面与旧站档案", path: "/past" },
            { label: "实验室", note: "6 项静态编目展厅", path: "/lab" },
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => onOpenCommunityPath?.(item.path, item.label, item.pack)}
              className="flex min-h-[44px] items-center gap-2.5 border-0 bg-transparent px-0 text-left cursor-pointer"
            >
              <span
                aria-hidden="true"
                className="h-[14px] w-[2px] shrink-0"
                style={{ backgroundColor: item.silk ?? "transparent" }}
              />
              <span className="font-[family-name:var(--font-display-serif)] text-[15.5px] text-[var(--ink-primary)]">
                {item.label}
              </span>
              <DotLeader />
              <span className="ps-ui-micro text-[var(--ink-muted)]">{item.note}</span>
              <Icon name="chevron-right" size={12} className="text-[var(--ink-muted)]" />
            </button>
          ))}
        </div>
      </section>

      {/* Volume III: Creation & Personal */}
      <section className="mt-9">
        <div className="flex items-baseline gap-2.5">
          <span className="font-[family-name:var(--font-en)] text-[24px] leading-none font-normal text-[var(--ink-primary)]">
            III.
          </span>
          <h2 className="m-0 ps-ui-micro text-[var(--ink-secondary)]">创作与个人</h2>
        </div>
        <div className="mt-2.5 flex flex-col">
          {[
            { label: "创作台", path: "/desk" },
            { label: "站内信箱", path: "/inbox" },
            { label: "个人主页", path: "/profile" },
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => onOpenCommunityPath?.(item.path, item.label)}
              className="flex min-h-[44px] items-center justify-between border-0 border-b border-[var(--row-rule-l3)] bg-transparent px-0 text-left cursor-pointer"
            >
              <span className="font-[family-name:var(--font-display-serif)] text-[15.5px] text-[var(--ink-primary)]">
                {item.label}
              </span>
              <Icon name="chevron-right" size={12} className="text-[var(--ink-muted)]" />
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

/**
 * Tab 4 · `我的` (`V-15 / A7`, ~1.15 screens):
 * - Nameplate + IN-PLACE current-month 7-column dual-encoded reading calendar summary card (whole card >= 44px entry to Full-Year detail)
 * - `全部笔记` with 1-line latest note preview
 * - Frameless settings directory (`数据与同步`, `偏好与关于` hosting the 4 interface papers `暖白 / 浅米 / 冷白 / 纯白`)
 */
export function ProfileView({
  interfacePaper,
  isDark,
  accountScope = null,
  accountLabel,
  versionLabel = "v0.3.0",
  bookCount = 18,
  noteCount = 0,
  latestNotePreview,
  readingDays = {},
  onLoginOrSwitch,
  onChangeInterfacePaper,
  onOpenFullYearCalendar,
  onOpenAllNotes,
  onOpenByosSync,
  onOpenAppearanceSettings,
  onOpenStorageInfo,
  onOpenAbout,
  onOpenDiagnostics,
  storageBackendLabel,
}: Readonly<{
  interfacePaper: InterfacePaper;
  isDark: boolean;
  accountScope?: string | null;
  accountLabel?: string;
  versionLabel?: string;
  bookCount?: number;
  noteCount?: number;
  latestNotePreview?: string;
  readingDays?: Readonly<Record<string, ReadingDayRecord>>;
  onLoginOrSwitch?: () => void;
  onChangeInterfacePaper?: (p: InterfacePaper) => void;
  onOpenFullYearCalendar?: () => void;
  onOpenAllNotes?: () => void;
  onOpenByosSync?: () => void;
  onOpenAppearanceSettings?: () => void;
  onOpenStorageInfo?: () => void;
  onOpenAbout?: () => void;
  onOpenDiagnostics?: () => void;
  storageBackendLabel?: string;
}>) {
  const [showFullYear, setShowFullYear] = useState(false);
  const totalSeconds = Object.values(readingDays).reduce((sum, d) => sum + d.seconds, 0);
  const totalHoursLabel =
    totalSeconds >= 3600
      ? `${Math.round(totalSeconds / 3600)}h`
      : `${Math.max(0, Math.round(totalSeconds / 60))}m`;
  const displayName = accountLabel || (accountScope ? "破晓已登录成员" : "本机阅读书架");

  return (
    <div className="mx-auto w-full max-w-[760px] px-[18px] pt-3 pb-6 sm:px-7">
      {/* Nameplate Header */}
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="ps-display-title m-0 text-[23px] font-normal text-[var(--ink-primary)]">
            {displayName}
          </h1>
          <p className="ps-ui-micro ps-tabular mt-1 mb-0 text-[var(--ink-muted)]">
            藏书 {bookCount} · 划线 {noteCount} · 阅读 {totalHoursLabel}
          </p>
        </div>
        {onLoginOrSwitch ? (
          <button
            type="button"
            onClick={onLoginOrSwitch}
            className="min-h-[44px] border-0 bg-transparent px-1 ps-ui-micro text-[var(--ink-secondary)] cursor-pointer"
          >
            {accountScope ? "切换账号" : "登录破晓"}
          </button>
        ) : null}
      </header>

      {/* Primary Hero: In-Place Current-Month 7-Column Dual-Encoded Reading Calendar Summary Card */}
      <section className="mt-4">
        <ReadingCalendarCard
          records={readingDays}
          onOpenFullYear={() => {
            if (onOpenFullYearCalendar) onOpenFullYearCalendar();
            else setShowFullYear((v) => !v);
          }}
        />
        {showFullYear && !onOpenFullYearCalendar ? (
          <p className="ps-ui-micro mt-2 text-[var(--ink-muted)]">已展开全年统计视图入口。</p>
        ) : null}
      </section>

      {/* All Notes Entry with 1-Line Latest Summary */}
      <section className="mt-6 border-t border-[var(--ink-primary)] pt-3">
        <button
          type="button"
          onClick={onOpenAllNotes}
          className="flex min-h-[56px] w-full items-center justify-between gap-3 border-0 bg-transparent px-0 text-left cursor-pointer"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-[family-name:var(--font-display-serif)] text-[16px] text-[var(--ink-primary)]">
                全部笔记
              </span>
              <span className="ps-tabular font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                {noteCount}
              </span>
            </div>
            <p className="mt-0.5 mb-0 truncate font-[family-name:var(--font-marginalia)] text-[13px] text-[var(--ink-secondary)]">
              {latestNotePreview
                ? `最新：${latestNotePreview}`
                : "在阅读器中选中正文即可划线或记录想法。"}
            </p>
          </div>
          <Icon name="chevron-right" size={14} className="text-[var(--ink-muted)]" />
        </button>
      </section>

      {/* Frameless Settings Directory (including 4 Interface Papers `暖白 / 浅米 / 冷白 / 纯白`) */}
      <section className="mt-4 divide-y divide-[var(--row-rule-l3)] border-t border-[var(--border-hair)]">
        <div className="py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="ps-ui-micro text-[var(--ink-primary)]">界面底色</span>
            <div className="flex gap-1.5">
              {(["washi", "porcelain", "dawn", "gallery"] as const).map((p) => {
                const selected = interfacePaper === p;
                const label = isDark
                  ? INTERFACE_PAPER_LABELS[p].night
                  : INTERFACE_PAPER_LABELS[p].day;
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onChangeInterfacePaper?.(p)}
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
        </div>
        {[
          { label: "云同步与备份", note: "云盘 · 本地导出", action: onOpenByosSync },
          {
            label: "本机存储与缓存",
            note: storageBackendLabel?.includes("SQLite") ? "原生 SQLite · WAL" : "双分区本地存储",
            action: onOpenStorageInfo ?? onOpenDiagnostics,
          },
          {
            label: "外观与阅读默认",
            note: "字体 · 触感 · 隐藏画面",
            action: onOpenAppearanceSettings,
          },
          {
            label: "版本与说明",
            note: onOpenDiagnostics ? `${versionLabel} · 自检` : `${versionLabel} · 许可声明`,
            action: onOpenAbout ?? onOpenDiagnostics,
          },
        ].map((row) =>
          row.action ? (
            <button
              key={row.label}
              type="button"
              onClick={row.action}
              className="flex min-h-[48px] w-full items-center justify-between gap-3 border-0 bg-transparent px-0 text-left cursor-pointer"
            >
              <span className="ps-ui-micro text-[var(--ink-primary)]">{row.label}</span>
              <span className="flex items-center gap-1 ps-ui-micro text-[var(--ink-muted)]">
                <span className="truncate">{row.note}</span>
                <Icon name="chevron-right" size={13} />
              </span>
            </button>
          ) : (
            <div
              key={row.label}
              className="flex min-h-[48px] w-full items-center justify-between gap-3"
            >
              <span className="ps-ui-micro text-[var(--ink-primary)]">{row.label}</span>
              <span className="truncate ps-ui-micro text-[var(--ink-muted)]">{row.note}</span>
            </div>
          ),
        )}
      </section>
    </div>
  );
}
