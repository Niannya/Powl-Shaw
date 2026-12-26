import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { WarmDialog } from "@/components/primitives";
import type { ReaderHighlightMark, SearchHit, ShelfBook } from "@/ports/types";
import {
  buildPaletteSections,
  canOpenNoteLocation,
  createContextualCommands,
  createSearchSequenceGuard,
  flattenPaletteSections,
  type PaletteChapter,
  type PaletteCommand,
  type PaletteResult,
  type PaletteSectionId,
} from "./commandResults";

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly readerActive?: boolean;
  readonly startInShortcuts?: boolean;
  readonly onShortcutsOpened?: () => void;
  readonly onClose: () => void;
  readonly onSearch: (query: string) => Promise<readonly SearchHit[]>;
  readonly onOpenHit: (hit: SearchHit) => void;
  readonly books?: readonly ShelfBook[];
  readonly onOpenBook?: (book: ShelfBook) => void;
  readonly commands?: readonly PaletteCommand[];
  readonly activeChapters?: readonly PaletteChapter[];
  readonly marks?: readonly ReaderHighlightMark[];
  readonly currentBookId?: string;
  readonly isDark?: boolean;
  readonly onToggleTheme?: () => void;
  readonly onChangePaper?: () => void;
  readonly onOpenReading?: () => void;
  readonly onOpenHome?: () => void;
  readonly onOpenProfile?: () => void;
  readonly onSearchFullText?: (query: string) => Promise<readonly SearchHit[]>;
  readonly onJumpChapter?: (chapter: PaletteChapter) => void;
  readonly onOpenNoteLocation?: (mark: ReaderHighlightMark) => void;
  readonly onNavigateLocation?: (location: {
    readonly bookId: string;
    readonly chapterIndex: number;
    readonly paragraphIndex: number;
    readonly startUtf16: number;
    readonly chapterKey: string;
    readonly status: ReaderHighlightMark["anchorState"];
  }) => void;
}

const fieldClass =
  "min-h-[44px] w-full rounded-[5px] border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 py-2.5 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] placeholder:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--ink-primary)]";

function HighlightedText({ text, term }: Readonly<{ text: string; term: string }>) {
  const cleanTerm = term.trim();
  if (!cleanTerm) return <>{text}</>;
  const escaped = cleanTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return (
    <>
      {parts.map((part, index) =>
        part.toLocaleLowerCase() === cleanTerm.toLocaleLowerCase() ? (
          <mark
            key={`${part}-${index}`}
            className="bg-[color-mix(in_oklab,var(--accent-vermilion)_18%,transparent)] text-[var(--ink-primary)]"
          >
            {part}
          </mark>
        ) : (
          <span key={`${part}-${index}`}>{part}</span>
        ),
      )}
    </>
  );
}

const generalShortcuts = [
  ["搜索与快捷操作", "Ctrl + K / ⌘ + K"],
  ["快捷键", "?"],
  ["选择搜索结果", "↑ ↓"],
  ["打开所选结果", "Enter"],
  ["关闭弹窗", "Esc"],
] as const;

const readerShortcuts = [
  ["上一页", "Page Up"],
  ["下一页", "Page Down"],
  ["按阅读方向翻页", "← →"],
  ["前进", "空格"],
  ["后退", "Shift + 空格"],
  ["查找", "Ctrl + F / ⌘ + F"],
  ["添加书签", "Ctrl + D / ⌘ + D"],
  ["返回", "Esc"],
] as const;

function ShortcutList({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className="ps-ui-label m-0 text-[14px] text-[var(--ink-primary)]">
      {rows.map(([action, keys]) => (
        <div
          key={action}
          className="flex items-center justify-between gap-3 border-b border-[var(--border-hair)] py-2 last:border-0"
        >
          <dt>{action}</dt>
          <dd className="m-0 shrink-0">
            <kbd className="ps-ui-label text-[13px] text-[var(--ink-secondary)]">{keys}</kbd>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function CommandPalette({
  open,
  readerActive = false,
  startInShortcuts = false,
  onShortcutsOpened,
  onClose,
  onSearch,
  onOpenHit,
  books,
  onOpenBook,
  commands,
  activeChapters,
  marks,
  currentBookId,
  isDark,
  onToggleTheme,
  onChangePaper,
  onOpenReading,
  onOpenHome,
  onOpenProfile,
  onSearchFullText,
  onJumpChapter,
  onOpenNoteLocation,
  onNavigateLocation,
}: CommandPaletteProps) {
  const [showShortcuts, setShowShortcuts] = useState(startInShortcuts);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim();
  // The shell replaces the immutable shelf snapshot even for same-size refreshes.
  const bookCount = books?.length ?? 0;
  const [completed, setCompleted] = useState<{
    query: string;
    shelf: typeof books;
    bookCount: number;
    hits: readonly SearchHit[] | null;
  } | null>(null);
  const hasSearched =
    completed?.query === normalizedQuery &&
    completed.shelf === books &&
    completed.bookCount === bookCount;
  const hits = hasSearched ? completed.hits : undefined;
  const searchFailed = hits === null;
  const busy = !!normalizedQuery && !hasSearched;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedSections, setExpandedSections] = useState<ReadonlySet<PaletteSectionId>>(
    () => new Set(),
  );
  const composing = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const sequence = useRef(createSearchSequenceGuard());
  const searchFullText = onSearchFullText ?? onSearch;
  const searchFullTextRef = useRef(searchFullText);
  const defaultCommands = useMemo(
    () =>
      createContextualCommands({
        ...(isDark !== undefined ? { isDark } : {}),
        ...(onToggleTheme ? { onToggleTheme } : {}),
        ...(onChangePaper ? { onChangePaper } : {}),
        ...(onOpenReading ? { onOpenReading } : {}),
        ...(onOpenHome ? { onOpenHome } : {}),
        ...(onOpenProfile ? { onOpenProfile } : {}),
      }),
    [isDark, onToggleTheme, onChangePaper, onOpenReading, onOpenHome, onOpenProfile],
  );

  useEffect(() => {
    searchFullTextRef.current = searchFullText;
  }, [searchFullText]);

  // The shell unmounts the dialog on close, including on native back.
  useLayoutEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    if (previous instanceof HTMLElement && !previous.closest("dialog"))
      returnFocus.current = previous;
    return () => {
      const target = returnFocus.current;
      queueMicrotask(() => {
        if (target?.isConnected && document.activeElement === document.body)
          target.focus({ preventScroll: true });
      });
    };
  }, [open]);

  useEffect(() => {
    if (!open) setShowShortcuts(false);
    else if (startInShortcuts) {
      setShowShortcuts(true);
      onShortcutsOpened?.();
    }
  }, [open, startInShortcuts, onShortcutsOpened]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCompleted(null);
    composing.current = false;
    setSelectedId(null);
    setExpandedSections(new Set());
    sequence.current.begin();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      (showShortcuts ? toggleRef : inputRef).current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, showShortcuts]);

  function updateQuery(value: string) {
    if (value.trim() !== normalizedQuery) {
      sequence.current.begin();
      setCompleted(null);
      setSelectedId(null);
      setExpandedSections(new Set());
    }
    setQuery(value);
  }

  useEffect(() => {
    if (!open || showShortcuts || !normalizedQuery || hasSearched) return;
    const request = sequence.current.begin();
    const timer = window.setTimeout(async () => {
      let nextHits: readonly SearchHit[] | null;
      try {
        nextHits = await searchFullTextRef.current(normalizedQuery);
      } catch {
        nextHits = null;
      }
      if (sequence.current.isCurrent(request)) {
        setCompleted({ query: normalizedQuery, shelf: books, bookCount, hits: nextHits });
      }
    }, 220);
    return () => {
      window.clearTimeout(timer);
      sequence.current.begin();
    };
  }, [open, showShortcuts, normalizedQuery, books, bookCount, hasSearched]);

  const sections = useMemo(() => {
    if (showShortcuts) return [];
    return buildPaletteSections({
      query,
      ...(hits && { hits }),
      includeExpandOptions: true,
      commands: commands ?? defaultCommands,
      ...(books ? { books } : {}),
      ...(activeChapters ? { activeChapters } : {}),
      ...(marks ? { marks } : {}),
      ...(currentBookId ? { currentBookId } : {}),
      expandedSections,
    });
  }, [
    showShortcuts,
    query,
    books,
    bookCount,
    activeChapters,
    marks,
    hits,
    commands,
    defaultCommands,
    currentBookId,
    expandedSections,
  ]);
  const flatResults = useMemo(() => flattenPaletteSections(sections), [sections]);
  const visibleCount = flatResults.reduce((sum, item) => (item.expand ? sum : sum + 1), 0);
  const totalCount = sections.reduce(
    (sum, section) => sum + (section.hiddenCount ?? 0),
    visibleCount,
  );
  const selectedIndex = Math.max(
    0,
    flatResults.findIndex((result) => result.id === selectedId),
  );
  const activeResult = flatResults[selectedIndex];
  const activeId = activeResult?.id;
  const activeOption = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (!open || showShortcuts) return;
    // Pin the fallback too, so a removed row cannot reclaim focus if it returns.
    if (selectedId !== (activeId ?? null)) setSelectedId(activeId ?? null);
    if (!activeId) return;
    activeOption.current?.scrollIntoView?.({ block: "nearest" });
  }, [open, showShortcuts, activeId, selectedId, selectedIndex]);

  function activate(result: PaletteResult | undefined) {
    if (!result || composing.current) return;
    if (result.expand) {
      setSelectedId(result.firstHiddenId ?? null);
      setExpandedSections((current) => new Set(current).add(result.section));
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (result.section === "chapters" && result.chapter) onJumpChapter?.(result.chapter);
    if (result.section === "books" && result.book) onOpenBook?.(result.book);
    if (result.section === "notes" && result.mark) {
      onOpenNoteLocation?.(result.mark);
      if (result.mark.bookId && canOpenNoteLocation(result.mark)) {
        onNavigateLocation?.({
          bookId: result.mark.bookId,
          chapterIndex: result.mark.chapterIndex,
          paragraphIndex: result.mark.paragraphIndex,
          startUtf16: result.mark.startUtf16,
          chapterKey: result.mark.chapterKey,
          status: result.mark.anchorState,
        });
      }
    }
    if (result.section === "fullText" && result.hit) onOpenHit(result.hit);
    if (result.section === "commands" && result.command) {
      (result.command.onSelect ?? result.command.action)?.();
    }
    onClose();
  }

  const searchView = !showShortcuts && (
    <>
      <form
        className="mb-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (
            composing.current ||
            ("isComposing" in event.nativeEvent && event.nativeEvent.isComposing)
          )
            return;
          activate(activeResult);
        }}
      >
        <input
          id="powlshaw-command-query"
          ref={inputRef}
          type="search"
          value={query}
          onChange={(event) => updateQuery(event.target.value)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            updateQuery(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || composing.current || event.key === "Process") {
              event.stopPropagation();
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
              return;
            }
            if (event.key === "ArrowDown" && flatResults.length) {
              event.preventDefault();
              setSelectedId(flatResults[(selectedIndex + 1) % flatResults.length]?.id ?? null);
            } else if (event.key === "ArrowUp" && flatResults.length) {
              event.preventDefault();
              const previous = selectedIndex > 0 ? selectedIndex - 1 : flatResults.length - 1;
              setSelectedId(flatResults[previous]?.id ?? null);
            } else if (event.key === "Enter" && activeResult) {
              event.preventDefault();
              activate(activeResult);
            }
          }}
          aria-controls="powlshaw-command-results"
          aria-activedescendant={activeId ? `palette-result-${activeId}` : undefined}
          aria-autocomplete="list"
          aria-expanded={flatResults.length > 0}
          role="combobox"
          placeholder="书名、作者、章节、笔记或操作"
          className={fieldClass}
          autoFocus
        />
      </form>

      <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
        <p className="ps-ui-label m-0 text-[12px] text-[var(--ink-muted)]" aria-live="polite">
          {!normalizedQuery
            ? "常用操作"
            : busy
              ? "正在搜索"
              : searchFailed && !visibleCount
                ? ""
                : totalCount > visibleCount
                  ? `共 ${totalCount} 项，已显示 ${visibleCount} 项`
                  : `找到 ${visibleCount} 项`}
        </p>
        <span className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
          ↑ ↓ 选择 · Enter 打开 · Esc 关闭
        </span>
      </div>

      {searchFailed ? (
        <div role="alert" className="mb-2">
          <button
            type="button"
            className="ps-touch-btn ps-ui-label min-h-[44px] rounded-[5px] border border-[var(--border-control)] bg-transparent px-3 text-[13px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--ink-primary)]"
            onClick={() => {
              setCompleted(null);
              inputRef.current?.focus({ preventScroll: true });
            }}
          >
            全文搜索失败，请重试
          </button>
        </div>
      ) : null}
      <div
        id="powlshaw-command-results"
        role="listbox"
        aria-label="搜索结果与快捷操作"
        className="flex max-h-[52dvh] flex-col gap-3 overflow-y-auto"
      >
        {sections.map((section) => (
          <section key={section.id} role="group" aria-label={section.title}>
            <div className="mb-1.5 flex items-center justify-between">
              <h3 className="ps-ui-label m-0 text-[12px] uppercase tracking-[0.12em] text-[var(--ink-muted)]">
                {section.title}
              </h3>
            </div>
            <div className="grid gap-1.5">
              {section.items.map((result) => {
                const selected = result.id === activeId;
                const detail = result.detail;
                return (
                  <button
                    id={`palette-result-${result.id}`}
                    key={result.id}
                    type="button"
                    role="option"
                    ref={selected ? activeOption : undefined}
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    aria-selected={selected}
                    onMouseMove={() => setSelectedId(result.id)}
                    onClick={() => activate(result)}
                    className={`ps-touch-btn flex min-h-[44px] items-center justify-between gap-3 rounded-[5px] border px-3 py-2.5 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--ink-primary)] ${
                      selected
                        ? "border-[var(--border-control)] bg-[var(--bg-whisper)]"
                        : "border-[var(--border-hair)] bg-transparent hover:border-[var(--border-control)]"
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="ps-display-title block truncate text-[14px] text-[var(--ink-primary)]">
                        <HighlightedText text={result.label} term={query} />
                      </span>
                      {detail ? (
                        <span className="ps-ui-label block truncate text-[12px] text-[var(--ink-muted)]">
                          {detail}
                        </span>
                      ) : null}
                    </span>
                    <span className="ps-ui-label shrink-0 text-[12px] text-[var(--ink-muted)]">
                      ↵
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {!sections.length && !searchFailed ? (
          <p className="ps-ui-label py-10 text-center text-[13px] text-[var(--ink-muted)]">
            {busy ? "正在搜索" : "没有找到匹配内容"}
          </p>
        ) : null}
      </div>
    </>
  );

  return (
    <WarmDialog
      open={open}
      onClose={() => {
        if (!composing.current) onClose();
      }}
      title={showShortcuts ? "快捷键" : "搜索与快捷操作"}
      subtitle={showShortcuts ? "" : "搜索章节、书架、笔记与常用操作"}
      widthClass="w-[min(620px,calc(100vw-24px))]"
    >
      <div className="ps-ui-label mb-2 flex items-center justify-between gap-3 text-[13px] text-[var(--ink-secondary)]">
        {showShortcuts ? (
          <h3 className="ps-ui-label m-0 text-[13px]">通用</h3>
        ) : (
          <label htmlFor="powlshaw-command-query">输入关键词</label>
        )}
        <button
          type="button"
          ref={toggleRef}
          className="ps-touch-btn ps-ui-label cursor-pointer rounded-[5px] border border-[var(--border-control)] bg-transparent px-2 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--ink-primary)]"
          onClick={() => {
            if (!composing.current) setShowShortcuts((visible) => !visible);
          }}
        >
          {showShortcuts ? "返回搜索" : "快捷键"}
        </button>
      </div>
      {showShortcuts ? (
        <>
          <ShortcutList rows={generalShortcuts} />
          {readerActive && (
            <>
              <h3 className="ps-ui-label mt-5 mb-1 text-[13px] text-[var(--ink-secondary)]">
                阅读时
              </h3>
              <ShortcutList rows={readerShortcuts} />
            </>
          )}
        </>
      ) : (
        searchView
      )}
    </WarmDialog>
  );
}
