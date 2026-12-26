import { useLayoutEffect, useRef, type MouseEvent } from "react";
import { Icon } from "@/components/primitives";
import { nativePlatform } from "@/ports/client-port";
import type { ShelfGroup } from "@/ports/types";
import {
  FILTERS,
  SORT_KEYS,
  VIEW_MODES,
  type IntentFilter,
  type SortKey,
  type ViewMode,
} from "./bookshelf-state";

const TOOLBAR_ICON_CLASS =
  "ps-focus-inset ps-pressable flex size-[44px] rounded-[5px] shrink-0 items-center justify-center border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)] active:bg-[var(--bg-whisper)]";

export function ShelfFacetSelect({
  label,
  options,
  value,
  onChange,
}: Readonly<{
  label: string;
  options: readonly { label: string; count: number }[];
  value: string;
  onChange: (value: string) => void;
}>) {
  if (!value && options.length <= 1) return null;
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="ps-ui-label min-h-[44px] min-w-[44px] max-w-[12rem] flex-1 basis-28 truncate rounded-[5px] border-0 bg-transparent px-1 text-[13px] font-medium text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink-primary)]"
    >
      <option value="">全部{label}</option>
      {options.map(({ label, count }) => (
        <option key={label} value={label}>
          {label}（{count} 本）
        </option>
      ))}
    </select>
  );
}

export function BookshelfToolbar({
  empty,
  importing,
  matchCount,
  visibleCount,
  searchOpen,
  filter,
  groups,
  selecting,
  selectedCount,
  batchBusy = false,
  allVisibleSelected,
  viewMode,
  sortBy,
  viewMenuOpen,
  importMenuOpen,
  onFilterChange,
  onOpenGroups,
  onExitSelection,
  onSelectAllVisible,
  onToggleViewMenu,
  onToggleImportMenu,
  onViewModeChange,
  onSortChange,
  onStartSelecting,
  onImportCopy,
  onImportLink,
  onImportFolder,
  onToggleSearch,
  onAssignSelected,
  onMarkSelectedFinished,
  onRemoveSelected,
}: Readonly<{
  empty: boolean;
  importing: boolean;
  matchCount: number;
  visibleCount: number;
  searchOpen: boolean;
  filter: IntentFilter;
  groups: readonly ShelfGroup[];
  selecting: boolean;
  selectedCount: number;
  batchBusy?: boolean;
  allVisibleSelected: boolean;
  viewMode: ViewMode;
  sortBy: SortKey;
  viewMenuOpen: boolean;
  importMenuOpen: boolean;
  onFilterChange: (filter: IntentFilter) => void;
  onOpenGroups: () => void;
  onExitSelection: () => void;
  onSelectAllVisible: () => void;
  onToggleViewMenu: () => void;
  onToggleImportMenu: () => void;
  onViewModeChange: (mode: ViewMode) => void;
  onSortChange: (sort: SortKey) => void;
  onStartSelecting: () => void;
  onImportCopy: () => void;
  onImportLink: () => void;
  onImportFolder: () => void;
  onToggleSearch: () => void;
  onAssignSelected: () => void;
  onMarkSelectedFinished: () => void;
  onRemoveSelected: () => void;
}>) {
  const viewMenu = useRef<HTMLDivElement>(null);
  const importMenu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const toggleView = (event: MouseEvent<HTMLButtonElement>) => {
    if (!viewMenuOpen) trigger.current = event.currentTarget;
    onToggleViewMenu();
  };

  useLayoutEffect(() => {
    if (!viewMenuOpen && !importMenuOpen) {
      trigger.current?.focus({ preventScroll: true });
      trigger.current = null;
      return;
    }
    const menu = viewMenuOpen ? viewMenu.current : importMenu.current;
    if (!menu) return;
    if (importMenuOpen) trigger.current = menu.querySelector("button");
    const dismiss = viewMenuOpen ? onToggleViewMenu : onToggleImportMenu;
    const outside = (event: Event) => {
      const path = event.composedPath();
      if (path.includes(menu)) return;
      // Let an outside control keep focus if the click already moved it there.
      const focused = document.activeElement;
      if (focused && focused !== document.body && path.includes(focused)) trigger.current = null;
      dismiss();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      } else if (
        event.key === "?" ||
        event.key === "？" ||
        ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k")
      ) {
        dismiss();
      }
    };
    document.addEventListener("click", outside, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("click", outside, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [viewMenuOpen, importMenuOpen, onToggleViewMenu, onToggleImportMenu]);

  const activeLabel =
    FILTERS.find(([key]) => key === filter)?.[1] ??
    groups.find((group) => group.id === filter)?.name;
  const summary = (
    <span
      role="status"
      aria-atomic="true"
      className="ps-ui-label flex min-w-0 max-w-full items-baseline gap-1.5 overflow-hidden whitespace-nowrap text-[12px] text-[var(--ink-secondary)]"
    >
      <span className="hidden truncate sm:block">{activeLabel}</span>
      <span className="truncate tabular-nums">
        {visibleCount < matchCount
          ? `已显示 ${visibleCount} / ${matchCount} 本`
          : `${matchCount} 本`}
      </span>
    </span>
  );

  if (!empty && selecting) {
    return (
      <>
        <header className="mb-4 grid min-h-[56px] grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={onExitSelection}
              className="ps-focus-inset ps-pressable ps-ui-label min-h-[52px] min-w-[52px] shrink-0 border-0 bg-transparent px-1 text-[var(--ink-secondary)] cursor-pointer"
            >
              取消
            </button>
            <div className="min-w-0">
              <span className="ps-ui-label text-[14px]">已选 {selectedCount} 本</span>
              {summary}
            </div>
          </div>
          <button
            type="button"
            onClick={onSelectAllVisible}
            disabled={visibleCount === 0}
            className="ps-focus-inset ps-pressable ps-ui-label min-h-[52px] min-w-[52px] shrink-0 border-0 bg-transparent px-2 text-[var(--ink-primary)] cursor-pointer"
          >
            {allVisibleSelected ? "取消全选" : `全选这 ${visibleCount} 本`}
          </button>
        </header>
        <div className="fixed inset-x-0 bottom-[calc(var(--ps-bottom-nav-h)+var(--ps-safe-bottom))] z-40 mx-auto flex max-w-[440px] items-center justify-around border-t border-[var(--border-hair)] bg-[var(--bg-sheet)] px-3 sm:inset-x-4 sm:bottom-6">
          <button
            type="button"
            disabled={batchBusy || selectedCount === 0}
            onClick={onAssignSelected}
            className="ps-focus-inset ps-pressable ps-ui-label flex min-h-[52px] min-w-[52px] flex-col items-center justify-center gap-1 border-0 bg-transparent px-3 text-[12px] text-[var(--ink-primary)] cursor-pointer disabled:opacity-40"
          >
            <Icon name="folder-plus" size={17} />
            移动分组
          </button>
          <button
            type="button"
            disabled={batchBusy || selectedCount === 0}
            onClick={onMarkSelectedFinished}
            className="ps-focus-inset ps-pressable ps-ui-label flex min-h-[52px] min-w-[52px] flex-col items-center justify-center gap-1 border-0 bg-transparent px-3 text-[12px] text-[var(--ink-primary)] cursor-pointer disabled:opacity-40"
          >
            <Icon name="check" size={17} />
            标记已读
          </button>
          <button
            type="button"
            disabled={batchBusy || selectedCount === 0}
            onClick={onRemoveSelected}
            className="ps-focus-inset ps-pressable ps-ui-label flex min-h-[52px] min-w-[52px] flex-col items-center justify-center gap-1 border-0 bg-transparent px-3 text-[12px] text-[var(--accent-vermilion-ink)] cursor-pointer disabled:opacity-40"
          >
            <Icon name="trash" size={17} />
            移除
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <header
        className="grid min-h-[56px] grid-cols-[minmax(0,1fr)_auto] items-center gap-2"
        style={{ borderBottomWidth: 0 }}
      >
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <h1 className="ps-display-title m-0 shrink-0 text-[22px] leading-none text-[var(--ink-primary)]">
              书架
            </h1>
            {!empty ? summary : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {!empty ? (
            <>
              <button
                type="button"
                aria-label={searchOpen ? "收起书架搜索" : "搜索书架"}
                aria-expanded={searchOpen}
                aria-keyshortcuts="/"
                onClick={onToggleSearch}
                className={TOOLBAR_ICON_CLASS}
              >
                <Icon name="search" size={18} />
              </button>
              <div ref={viewMenu} className="relative">
                <button
                  type="button"
                  aria-label="视图与排序"
                  aria-expanded={viewMenuOpen}
                  onClick={toggleView}
                  className={TOOLBAR_ICON_CLASS}
                >
                  <Icon name="sliders" size={18} />
                </button>
                {viewMenuOpen ? (
                  <div className="absolute right-0 top-[calc(100%+8px)] z-40 max-h-[clamp(44px,calc(100dvh-var(--ps-safe-top)-var(--ps-safe-bottom)-var(--ps-bottom-nav-h)-10rem),60dvh)] w-[min(232px,calc(100vw-104px))] overflow-y-auto overscroll-contain rounded-[5px] border border-[var(--border-hair)] bg-[var(--bg-sheet)] shadow-[var(--ps-shadow-float)]">
                    <div className="ps-ui-label px-3 py-2 text-[12px] text-[var(--ink-muted)]">
                      显示视图
                    </div>
                    {VIEW_MODES.map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => onViewModeChange(mode)}
                        aria-pressed={viewMode === mode}
                        className={`ps-focus-inset ps-pressable ps-ui-label flex min-h-[44px] w-full items-center justify-between border-0 bg-transparent px-3 text-left text-[13px] cursor-pointer hover:bg-[var(--bg-whisper)] ${viewMode === mode ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)]"}`}
                      >
                        <span>
                          {mode === "grid" ? "网格" : mode === "large" ? "大封面" : "列表"}
                        </span>
                        {viewMode === mode ? (
                          <Icon
                            name="check"
                            size={14}
                            className="text-[var(--accent-vermilion-ink)]"
                          />
                        ) : null}
                      </button>
                    ))}
                    <div className="ps-ui-label mt-3 border-t border-[var(--border-hair)] px-3 py-2 text-[12px] text-[var(--ink-muted)]">
                      排序方式
                    </div>
                    {SORT_KEYS.map((sort) => (
                      <button
                        key={sort}
                        type="button"
                        onClick={() => onSortChange(sort)}
                        aria-pressed={sortBy === sort}
                        className={`ps-focus-inset ps-pressable ps-ui-label flex min-h-[44px] w-full items-center justify-between border-0 bg-transparent px-3 text-left text-[13px] cursor-pointer hover:bg-[var(--bg-whisper)] ${sortBy === sort ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)]"}`}
                      >
                        <span>
                          {sort === "recent"
                            ? "最近阅读"
                            : sort === "added"
                              ? "最近加入"
                              : sort === "title"
                                ? "书名排序"
                                : "阅读进度"}
                        </span>
                        {sortBy === sort ? (
                          <Icon
                            name="check"
                            size={14}
                            className="text-[var(--accent-vermilion-ink)]"
                          />
                        ) : null}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={onStartSelecting}
                      className="ps-focus-inset ps-pressable ps-ui-label mt-2 flex min-h-[44px] w-full items-center gap-2 border-0 bg-transparent px-3 pt-2 text-[13px] text-[var(--ink-secondary)] cursor-pointer"
                    >
                      <Icon name="check-square" size={15} />
                      批量整理书架
                    </button>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
          <div ref={importMenu} className="relative">
            <button
              type="button"
              aria-expanded={importMenuOpen}
              disabled={importing}
              onClick={onToggleImportMenu}
              className="ps-shelf-import-btn ps-bracket-btn ps-focus-inset ps-pressable mr-[4px] flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center gap-1 px-2 text-[14px] font-medium disabled:cursor-wait"
            >
              <Icon name="plus" size={15} className="text-[var(--accent-vermilion)]" />
              <span className="text-[var(--ink-primary)]">导入</span>
            </button>
            {importMenuOpen ? (
              <div className="absolute right-0 top-[calc(100%+8px)] z-40 max-h-[clamp(44px,calc(100dvh-var(--ps-safe-top)-var(--ps-safe-bottom)-var(--ps-bottom-nav-h)-10rem),60dvh)] w-[240px] overflow-y-auto overscroll-contain rounded-[5px] border border-[var(--border-hair)] bg-[var(--bg-sheet)] shadow-[var(--ps-shadow-float)]">
                <button
                  type="button"
                  onClick={onImportCopy}
                  className="ps-shelf-menu-item ps-focus-inset ps-pressable ps-ui-label flex min-h-[54px] w-full items-center gap-2.5 border-0 bg-transparent px-3 text-left cursor-pointer hover:bg-[var(--bg-whisper)]"
                >
                  <Icon name="file-text" size={16} />
                  <span>
                    <span className="ps-ui-label block text-[13px] text-[var(--ink-primary)]">
                      导入本地文件
                    </span>
                    <span className="ps-ui-label block text-[12px] text-[var(--ink-muted)]">
                      复制到本机书库
                    </span>
                  </span>
                </button>
                {["desktop", "android"].includes(nativePlatform()) && (
                  <>
                    <button
                      type="button"
                      onClick={onImportLink}
                      className="ps-shelf-menu-item ps-focus-inset ps-pressable ps-ui-label flex min-h-[54px] w-full items-center gap-2.5 border-0 bg-transparent px-3 text-left cursor-pointer hover:bg-[var(--bg-whisper)]"
                    >
                      <Icon name="link" size={16} />
                      <span>
                        <span className="ps-ui-label block text-[13px] text-[var(--ink-primary)]">
                          关联原文件
                        </span>
                        <span className="ps-ui-label block text-[12px] text-[var(--ink-muted)]">
                          不复制大文件
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={onImportFolder}
                      className="ps-shelf-menu-item ps-focus-inset ps-pressable ps-ui-label flex min-h-[54px] w-full items-center gap-2.5 border-0 bg-transparent px-3 text-left cursor-pointer hover:bg-[var(--bg-whisper)]"
                    >
                      <Icon name="folder-open" size={16} />
                      <span>
                        <span className="ps-ui-label block text-[13px] text-[var(--ink-primary)]">
                          扫描书库文件夹
                        </span>
                        <span className="ps-ui-label block text-[12px] text-[var(--ink-muted)]">
                          批量识别电子书
                        </span>
                      </span>
                    </button>
                  </>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </header>

      {!empty ? (
        <div className="ps-no-scrollbar mb-4 flex snap-x snap-mandatory items-center gap-2 overflow-x-auto overscroll-contain border-b border-[var(--border-hair)] py-0">
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => onFilterChange(key)}
              aria-pressed={filter === key}
              className={`ps-focus-inset ps-ui-label inline-flex min-h-[44px] min-w-[44px] shrink-0 snap-start items-center justify-center whitespace-nowrap border-0 border-b-2 bg-transparent px-1 text-center text-[12.5px] cursor-pointer ${filter === key ? "border-[var(--accent-vermilion)] font-medium text-[var(--ink-primary)]" : "border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"}`}
            >
              {label}
            </button>
          ))}
          {groups.map((group) => (
            <button
              key={group.id}
              type="button"
              onClick={() => onFilterChange(group.id)}
              aria-pressed={filter === group.id}
              className={`ps-focus-inset ps-ui-label inline-flex min-h-[44px] min-w-[44px] shrink-0 snap-start items-center justify-center whitespace-nowrap border-0 border-b-2 bg-transparent px-1 text-center text-[12.5px] cursor-pointer ${filter === group.id ? "border-[var(--accent-vermilion)] font-medium text-[var(--ink-primary)]" : "border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"}`}
            >
              {group.name}
            </button>
          ))}
          <button
            type="button"
            onClick={onOpenGroups}
            className="ps-focus-inset ps-ui-label ml-auto inline-flex min-h-[44px] min-w-[44px] shrink-0 snap-start items-center gap-1 whitespace-nowrap border-0 bg-transparent px-1 text-[12px] text-[var(--ink-muted)] cursor-pointer hover:text-[var(--ink-primary)]"
          >
            <Icon name="folder-plus" size={14} />
            管理分组
          </button>
        </div>
      ) : null}
    </>
  );
}
