import { useMemo, useRef, useState, type DragEvent } from "react";
import {
  ArictiaButton,
  EmptyPlate,
  Icon,
  OfflineBanner,
  PaperCard,
  Stamp,
  WarmDialog,
  WarmDrawer,
} from "@/components/primitives";
import { HardcoverCover } from "./HardcoverCover";
import { isTauriRuntime, useBackHandler } from "@/ports/client-port";
import type { ShelfBook, ShelfGroup, StorageMode } from "@/ports/types";

type IntentFilter = "all" | "reading" | "coreading" | "finished" | string;
type SortKey = "recent" | "added" | "title" | "progress";
type ViewMode = "grid" | "large" | "list";

export interface BookshelfViewProps {
  readonly books: readonly ShelfBook[];
  readonly groups: readonly ShelfGroup[];
  readonly isOffline: boolean;
  readonly largeText: boolean;
  readonly importingNote: string | null;
  readonly onOpenBook: (book: ShelfBook) => void;
  readonly onImportFiles: (files: readonly File[], mode: StorageMode) => void;
  readonly onImportNativePicker: (mode: StorageMode) => void;
  readonly onImportNativeFolder: () => void;
  readonly onCreateGroup: (name: string) => Promise<void>;
  readonly onDeleteGroup: (groupId: string) => Promise<void>;
  readonly onAssignGroup: (bookIds: readonly string[], groupId: string | null) => Promise<void>;
  readonly onUpdateMetadata: (
    bookId: string,
    patch: { title?: string; author?: string; coverUrl?: string | null },
  ) => Promise<void>;
  readonly onMarkFinished: (bookIds: readonly string[], finished: boolean) => Promise<void>;
  readonly onResetProgress: (bookId: string) => Promise<void>;
  readonly onRemoveBooks: (bookIds: readonly string[]) => Promise<void>;
  readonly onRelinkFile: (bookId: string) => Promise<void>;
  readonly onDownloadCoReading: (bookId: string) => Promise<void>;
  readonly onOpenGlobalSearch: () => void;
  readonly onGoCoReading: () => void;
  readonly onGoByosRestore: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BookshelfView({
  books,
  groups,
  isOffline,
  largeText,
  importingNote,
  onOpenBook,
  onImportFiles,
  onImportNativePicker,
  onImportNativeFolder,
  onCreateGroup,
  onDeleteGroup,
  onAssignGroup,
  onUpdateMetadata,
  onMarkFinished,
  onResetProgress,
  onRemoveBooks,
  onRelinkFile,
  onDownloadCoReading,
  onOpenGlobalSearch,
  onGoCoReading,
  onGoByosRestore,
}: BookshelfViewProps) {
  const [filter, setFilter] = useState<IntentFilter>("all");
  const [sortBy, setSortBy] = useState<SortKey>("recent");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  // Selection & single-book management
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [activeMenuBook, setActiveMenuBook] = useState<ShelfBook | null>(null);
  const [editBook, setEditBook] = useState<ShelfBook | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editAuthor, setEditAuthor] = useState("");
  const [editCoverUrl, setEditCoverUrl] = useState<string | null>(null);
  const [detailBook, setDetailBook] = useState<ShelfBook | null>(null);
  const [assignGroupTargetIds, setAssignGroupTargetIds] = useState<readonly string[] | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);

  useBackHandler(
    Boolean(
      assignGroupTargetIds ||
      detailBook ||
      editBook ||
      activeMenuBook ||
      groupDialogOpen ||
      importMenuOpen ||
      viewMenuOpen ||
      searchOpen ||
      selecting,
    ),
    () => {
      if (assignGroupTargetIds) setAssignGroupTargetIds(null);
      else if (detailBook) setDetailBook(null);
      else if (editBook) setEditBook(null);
      else if (activeMenuBook) setActiveMenuBook(null);
      else if (groupDialogOpen) setGroupDialogOpen(false);
      else if (importMenuOpen) setImportMenuOpen(false);
      else if (viewMenuOpen) setViewMenuOpen(false);
      else if (searchOpen) {
        setSearchOpen(false);
        setSearchQuery("");
      } else if (selecting) {
        setSelecting(false);
        setSelectedIds(new Set());
      }
    },
  );

  const triggerCopyImport = () => {
    if (isTauriRuntime()) {
      onImportNativePicker("copy");
    } else {
      fileInputRef.current?.click();
    }
  };

  // Single compact "Continue Reading" book (most recently opened)
  const continueBook = useMemo(() => {
    const opened = books.filter((b) => Boolean(b.lastOpenedAt));
    if (opened.length === 0) return null;
    return [...opened].sort((a, b) =>
      (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? ""),
    )[0]!;
  }, [books]);

  const coReadingCount = useMemo(
    () => books.filter((b) => b.origin === "coreading").length,
    [books],
  );

  const visibleBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = books.filter((b) => {
      if (q) {
        const hit =
          b.title.toLowerCase().includes(q) ||
          b.author.toLowerCase().includes(q) ||
          (b.description ?? "").toLowerCase().includes(q);
        if (!hit) return false;
      }
      if (filter === "all") return true;
      if (filter === "reading") return !b.isFinished && b.progressPercent > 0;
      if (filter === "coreading") return b.origin === "coreading";
      if (filter === "finished") return b.isFinished;
      return b.groupIds.includes(filter);
    });

    return [...list].sort((a, b) => {
      if (sortBy === "recent") {
        const aKey = a.lastOpenedAt ?? a.importedAt;
        const bKey = b.lastOpenedAt ?? b.importedAt;
        return bKey.localeCompare(aKey);
      }
      if (sortBy === "added") return b.importedAt.localeCompare(a.importedAt);
      if (sortBy === "progress") return b.progressPercent - a.progressPercent;
      return a.title.localeCompare(b.title, "zh-CN");
    });
  }, [books, filter, searchQuery, sortBy]);

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exitMultiSelect = () => {
    setSelecting(false);
    setSelectedIds(new Set());
  };

  const openEditMetadata = (book: ShelfBook) => {
    setActiveMenuBook(null);
    setEditBook(book);
    setEditTitle(book.title);
    setEditAuthor(book.author);
    setEditCoverUrl(book.coverUrl ?? null);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) {
      onImportFiles(files, "copy");
    }
  };

  return (
    <div
      className="ps-shelf-container relative mx-auto w-full max-w-[1180px] px-4 pt-3 pb-8 sm:px-7"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDraggingFiles) setIsDraggingFiles(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFiles(false);
      }}
      onDrop={handleDrop}
    >
      {/* Hidden browser file pickers */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".epub,.txt,.md,.markdown,.cbz,.zip,.mobi,.azw3"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) onImportFiles(files, "copy");
          e.target.value = "";
        }}
      />
      <input
        ref={coverInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === "string") setEditCoverUrl(reader.result);
          };
          reader.readAsDataURL(file);
          e.target.value = "";
        }}
      />

      {/* Drag-and-drop overlay */}
      {isDraggingFiles ? (
        <div className="pointer-events-none fixed inset-4 z-50 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[var(--accent-vermilion)] bg-[color-mix(in_oklab,var(--bg-sheet)_92%,transparent)] backdrop-blur-sm">
          <Icon name="upload" size={32} className="text-[var(--accent-vermilion-ink)]" />
          <p className="ps-display-title mt-3 mb-1 text-[20px]">松开即可导入书架</p>
          <p className="ps-ui-label m-0 text-[var(--ink-muted)]">
            支持 EPUB / TXT / MD / CBZ / ZIP / MOBI / AZW3
          </p>
        </div>
      ) : null}

      {/* Click-outside backdrop to dismiss open view/import popovers cleanly */}
      {viewMenuOpen || importMenuOpen ? (
        <button
          type="button"
          aria-label="关闭菜单"
          onClick={() => {
            setViewMenuOpen(false);
            setImportMenuOpen(false);
          }}
          className="fixed inset-0 z-30 border-0 bg-transparent p-0 cursor-default"
        />
      ) : null}

      {/* Top 52px Clean Header or Multi-Select Action Header */}
      {selecting ? (
        <header className="mb-4 flex h-[52px] items-center justify-between gap-2 rounded-[14px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={exitMultiSelect}
              className="ps-ui-label border-0 bg-transparent p-1 text-[var(--ink-secondary)] cursor-pointer hover:text-[var(--ink-primary)]"
            >
              取消
            </button>
            <span className="ps-display-title text-[16px]">已选 {selectedIds.size} 本</span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (selectedIds.size === visibleBooks.length) {
                setSelectedIds(new Set());
              } else {
                setSelectedIds(new Set(visibleBooks.map((b) => b.id)));
              }
            }}
            className="ps-ui-label border-0 bg-transparent px-2 py-1 text-[var(--accent-vermilion-ink)] cursor-pointer"
          >
            {selectedIds.size === visibleBooks.length ? "取消全选" : "全选"}
          </button>
        </header>
      ) : (
        <header className="mb-3 flex h-[52px] items-center justify-between gap-2">
          <div className="flex items-baseline gap-2.5">
            <h1 className="ps-display-title m-0 text-[24px] leading-tight text-[var(--ink-primary)]">
              书架
            </h1>
            {books.length > 0 ? (
              <span className="ps-tabular text-[12px] text-[var(--ink-muted)]">{books.length}</span>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="搜索书架"
              onClick={() => setSearchOpen((prev) => !prev)}
              className={`ps-touch-btn flex items-center justify-center rounded-full border-0 cursor-pointer transition-colors ${
                searchOpen
                  ? "bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                  : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)]"
              }`}
            >
              <Icon name="search" size={19} />
            </button>

            <div className="relative">
              <button
                type="button"
                aria-label="视图与排序"
                aria-expanded={viewMenuOpen}
                onClick={() => {
                  setViewMenuOpen((prev) => !prev);
                  setImportMenuOpen(false);
                }}
                className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name={viewMode === "list" ? "list" : "grid"} size={19} />
              </button>

              {viewMenuOpen ? (
                <div className="ps-surface-mist absolute right-0 top-[48px] z-40 w-[224px] rounded-[14px] border border-[var(--ps-border-card-strong)] p-3 shadow-[var(--ps-shadow-float)]">
                  <div className="ps-ui-label mb-2 text-[11px] text-[var(--ink-muted)]">
                    显示视图
                  </div>
                  <div className="mb-3 grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--bg-whisper)] p-1">
                    {(
                      [
                        { key: "grid", label: "标准" },
                        { key: "large", label: "大封面" },
                        { key: "list", label: "列表" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setViewMode(opt.key)}
                        className={`ps-ui-label rounded-[8px] border-0 py-1.5 text-[12px] cursor-pointer ${
                          viewMode === opt.key
                            ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                            : "bg-transparent text-[var(--ink-muted)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="ps-ui-label mb-1.5 text-[11px] text-[var(--ink-muted)]">
                    排序方式
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {(
                      [
                        { key: "recent", label: "最近阅读" },
                        { key: "added", label: "最近加入" },
                        { key: "title", label: "书名排序" },
                        { key: "progress", label: "阅读进度" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          setSortBy(opt.key);
                          setViewMenuOpen(false);
                        }}
                        className="ps-ui-label flex items-center justify-between rounded-[9px] border-0 bg-transparent px-2.5 py-2 text-left text-[13px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                      >
                        <span>{opt.label}</span>
                        {sortBy === opt.key ? (
                          <Icon
                            name="check"
                            size={14}
                            className="text-[var(--accent-vermilion-ink)]"
                          />
                        ) : null}
                      </button>
                    ))}
                  </div>
                  {books.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setViewMenuOpen(false);
                        setSelecting(true);
                      }}
                      className="ps-ui-label mt-2 flex w-full items-center gap-2 border-t border-[var(--border-hair)] bg-transparent px-2.5 pt-2.5 pb-1 text-[13px] text-[var(--ink-secondary)] cursor-pointer hover:text-[var(--ink-primary)]"
                    >
                      <Icon name="check-square" size={15} />
                      批量整理书架
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="relative">
              <button
                type="button"
                aria-expanded={importMenuOpen}
                onClick={() => {
                  setImportMenuOpen((prev) => !prev);
                  setViewMenuOpen(false);
                }}
                className="flex min-h-[38px] items-center gap-1.5 rounded-full border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-3.5 text-[13px] text-[var(--ink-primary)] cursor-pointer transition-colors hover:border-[var(--accent-vermilion)]"
              >
                <Icon name="plus" size={16} />
                <span className="ps-ui-label text-[13px]">导入</span>
              </button>

              {importMenuOpen ? (
                <div className="ps-surface-mist absolute right-0 top-[46px] z-40 w-[232px] rounded-[14px] border border-[var(--ps-border-card-strong)] p-1.5 shadow-[var(--ps-shadow-float)]">
                  <button
                    type="button"
                    onClick={() => {
                      setImportMenuOpen(false);
                      triggerCopyImport();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-[10px] border-0 bg-transparent px-3 py-2.5 text-left text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                  >
                    <Icon name="file-text" size={16} />
                    <div>
                      <div className="ps-ui-label text-[13px]">从本地文件导入</div>
                      <div className="ps-ui-label text-[11px] text-[var(--ink-muted)]">
                        拷贝入私有库，安全不丢失
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setImportMenuOpen(false);
                      onImportNativePicker("link");
                    }}
                    className="flex w-full items-center gap-2.5 rounded-[10px] border-0 bg-transparent px-3 py-2.5 text-left text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                  >
                    <Icon name="link" size={16} />
                    <div>
                      <div className="ps-ui-label text-[13px]">关联本地原文件</div>
                      <div className="ps-ui-label text-[11px] text-[var(--ink-muted)]">
                        大文件零复制，删书不删原件
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setImportMenuOpen(false);
                      onImportNativeFolder();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-[10px] border-0 bg-transparent px-3 py-2.5 text-left text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
                  >
                    <Icon name="folder-open" size={16} />
                    <div>
                      <div className="ps-ui-label text-[13px]">扫描书库文件夹</div>
                      <div className="ps-ui-label text-[11px] text-[var(--ink-muted)]">
                        批量识别并提取封面与目录
                      </div>
                    </div>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </header>
      )}

      {/* Collapsible Inline Search Bar */}
      {searchOpen ? (
        <div className="mb-3 flex items-center gap-2 rounded-[12px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-3 py-2">
          <Icon name="search" size={16} className="text-[var(--ink-muted)]" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="筛查书名、作者或简介…"
            className="min-w-0 flex-1 border-0 bg-transparent text-[14px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
            autoFocus
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="清空"
              className="border-0 bg-transparent p-1 text-[var(--ink-muted)] cursor-pointer"
            >
              <Icon name="x" size={15} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onOpenGlobalSearch}
            className="ps-ui-label shrink-0 rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-whisper)] px-2.5 py-1 text-[11.5px] text-[var(--ink-primary)] cursor-pointer"
          >
            跨书全文搜索
          </button>
        </div>
      ) : null}

      {/* Non-blocking status lines */}
      {isOffline ? (
        <div className="mb-3">
          <OfflineBanner />
        </div>
      ) : null}
      {importingNote ? (
        <div className="mb-3 flex items-center gap-2.5 rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-3.5 py-2.5 text-[13px] text-[var(--ink-secondary)]">
          <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent-vermilion)]" />
          <span className="ps-ui-label">{importingNote}</span>
        </div>
      ) : null}

      {/* Pure Zero-Demo Empty State when shelf has 0 books */}
      {books.length === 0 ? (
        <EmptyPlate
          icon="book-open"
          title="从第一本书开始"
          description="书架仅收纳你导入的个人电子书与已报名共读书，保持纯净零预装。支持 EPUB、固定版式 EPUB、TXT、Markdown、CBZ、ZIP、MOBI 与 AZW3。"
          primaryAction={<ArictiaButton onClick={triggerCopyImport}>导入本地电子书</ArictiaButton>}
          secondaryActions={
            <>
              <button
                type="button"
                onClick={onGoCoReading}
                className="ps-ui-label border-0 bg-transparent p-1 text-[13px] text-[var(--accent-vermilion-ink)] cursor-pointer hover:underline"
              >
                逛逛共读室，加入当期共读 →
              </button>
              <button
                type="button"
                onClick={onGoByosRestore}
                className="ps-ui-label border-0 bg-transparent p-1 text-[13px] text-[var(--ink-secondary)] cursor-pointer hover:text-[var(--ink-primary)] hover:underline"
              >
                从云盘恢复已有书库 →
              </button>
            </>
          }
        />
      ) : (
        <>
          {/* Compact Single-Row Continue Reading Card (84px height, zero duplication with old 1+2 block) */}
          {continueBook && !selecting ? (
            <PaperCard className="mb-4 p-3">
              <div className="flex items-center gap-3.5">
                <div className="w-[44px] shrink-0">
                  <HardcoverCover book={continueBook} size="thumb" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="ps-display-title truncate text-[15px] text-[var(--ink-primary)]">
                      {continueBook.title}
                    </span>
                    {continueBook.origin === "coreading" ? (
                      <Stamp tone="vermilion">共读</Stamp>
                    ) : null}
                  </div>
                  <div className="ps-ui-label mt-0.5 truncate text-[12px] text-[var(--ink-muted)]">
                    {continueBook.currentChapterTitle || "继续阅读"} ·{" "}
                    <span className="ps-tabular">{Math.round(continueBook.progressPercent)}%</span>
                  </div>
                  <div className="mt-2 h-[2px] w-full overflow-hidden rounded-full bg-[var(--bg-whisper)]">
                    <div
                      className="h-full rounded-full bg-[var(--accent-vermilion)] transition-[width] duration-300"
                      style={{
                        width: `${Math.min(100, Math.max(2, continueBook.progressPercent))}%`,
                      }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenBook(continueBook)}
                  className="ps-ui-label shrink-0 rounded-full border border-[var(--ps-border-card-strong)] bg-[var(--bg-whisper)] px-4 py-2 text-[13px] text-[var(--ink-primary)] cursor-pointer transition-colors hover:border-[var(--accent-vermilion)] hover:bg-[var(--bg-sheet)]"
                >
                  继续阅读
                </button>
              </div>
            </PaperCard>
          ) : null}

          {/* Intent & Custom Group Filter Strip */}
          <div className="ps-no-scrollbar mb-4 flex items-center gap-1.5 overflow-x-auto py-0.5">
            {(
              [
                { key: "all", label: "全部" },
                { key: "reading", label: "在读" },
                {
                  key: "coreading",
                  label: coReadingCount > 0 ? `共读 ${coReadingCount}` : "共读",
                },
                { key: "finished", label: "已读完" },
              ] as const
            ).map((pill) => {
              const active = filter === pill.key;
              return (
                <button
                  key={pill.key}
                  type="button"
                  onClick={() => setFilter(pill.key)}
                  className={`ps-ui-label shrink-0 rounded-full border px-3.5 py-1.5 text-[12.5px] transition-colors cursor-pointer ${
                    active
                      ? "border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                      : "border-transparent bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}

            {groups.map((grp) => {
              const active = filter === grp.id;
              return (
                <button
                  key={grp.id}
                  type="button"
                  onClick={() => setFilter(grp.id)}
                  className={`ps-ui-label shrink-0 rounded-full border px-3.5 py-1.5 text-[12.5px] transition-colors cursor-pointer ${
                    active
                      ? "border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                      : "border-transparent bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {grp.name}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setGroupDialogOpen(true)}
              className="ps-ui-label ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-transparent bg-transparent px-2.5 py-1.5 text-[12px] text-[var(--ink-muted)] cursor-pointer hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
            >
              <Icon name="folder-plus" size={14} />
              管理分组
            </button>
          </div>

          {/* Filtered Empty States */}
          {visibleBooks.length === 0 ? (
            filter === "coreading" ? (
              <EmptyPlate
                icon="users"
                title="尚未加入共读书目"
                description="在共读室报名后，当期与往期共读书会自动同步到你的书架，并支持整本无限期离线阅读。"
                primaryAction={
                  <ArictiaButton onClick={onGoCoReading}>前往共读室发现书目 →</ArictiaButton>
                }
              />
            ) : (
              <EmptyPlate
                icon="search"
                title="当前筛选下没有藏书"
                description="可以切换筛选条件、清空搜索关键词，或导入新的电子书。"
              />
            )
          ) : viewMode === "list" ? (
            /* Detail List View */
            <div className="flex flex-col gap-2.5">
              {visibleBooks.map((book) => {
                const isSelected = selectedIds.has(book.id);
                return (
                  <div
                    key={book.id}
                    className="ps-card flex items-center gap-3.5 p-3 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => (selecting ? toggleSelectId(book.id) : onOpenBook(book))}
                      className="flex min-w-0 flex-1 items-center gap-3.5 border-0 bg-transparent p-0 text-left cursor-pointer"
                    >
                      <div className="w-[48px] shrink-0">
                        <HardcoverCover
                          book={book}
                          size="thumb"
                          selecting={selecting}
                          selected={isSelected}
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="ps-display-title truncate text-[15px] text-[var(--ink-primary)]">
                            {book.title}
                          </span>
                          {book.origin === "coreading" ? (
                            <Stamp tone="vermilion">共读</Stamp>
                          ) : null}
                          {book.isFinished ? <Stamp tone="celadon">已读完</Stamp> : null}
                        </div>
                        <div className="ps-ui-label mt-0.5 truncate text-[12px] text-[var(--ink-muted)]">
                          {book.author} · {book.format === "COREADING" ? "共读" : book.format}
                          {book.currentChapterTitle ? ` · ${book.currentChapterTitle}` : ""}
                        </div>
                        <div className="mt-2 flex items-center gap-2">
                          <div className="h-[2.5px] flex-1 overflow-hidden rounded-full bg-[var(--bg-whisper)]">
                            <div
                              className="h-full rounded-full bg-[var(--accent-vermilion)]"
                              style={{ width: `${Math.min(100, book.progressPercent)}%` }}
                            />
                          </div>
                          <span className="ps-tabular text-[11px] text-[var(--ink-muted)]">
                            {book.isFinished
                              ? "已读完"
                              : book.progressPercent > 0
                                ? `${Math.round(book.progressPercent)}%`
                                : "未读"}
                          </span>
                        </div>
                      </div>
                    </button>
                    {!selecting ? (
                      <button
                        type="button"
                        aria-label={`更多操作：${book.title}`}
                        onClick={() => setActiveMenuBook(book)}
                        className="ps-touch-btn flex shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                      >
                        <Icon name="more-vertical" size={17} />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            /* Hardcover True-Cover Grid (3-6 columns) */
            <div
              className="ps-shelf-grid"
              data-density={viewMode === "large" ? "large" : "normal"}
              data-large-text={largeText ? "true" : "false"}
            >
              {visibleBooks.map((book) => {
                const isSelected = selectedIds.has(book.id);
                return (
                  <article
                    key={book.id}
                    className="ps-book-tile group relative flex flex-col"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setActiveMenuBook(book);
                    }}
                    onPointerDown={() => {
                      if (selecting) return;
                      longPressTimerRef.current = window.setTimeout(() => {
                        setSelecting(true);
                        setSelectedIds(new Set([book.id]));
                      }, 520);
                    }}
                    onPointerUp={() => {
                      if (longPressTimerRef.current) {
                        window.clearTimeout(longPressTimerRef.current);
                        longPressTimerRef.current = null;
                      }
                    }}
                    onPointerCancel={() => {
                      if (longPressTimerRef.current) {
                        window.clearTimeout(longPressTimerRef.current);
                        longPressTimerRef.current = null;
                      }
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => (selecting ? toggleSelectId(book.id) : onOpenBook(book))}
                      className="flex w-full flex-col border-0 bg-transparent p-0 text-left cursor-pointer"
                    >
                      <HardcoverCover
                        book={book}
                        size="grid"
                        selecting={selecting}
                        selected={isSelected}
                      />
                      {/* Fixed 2-row caption below cover (zero clutter, zero jump) */}
                      <div className="mt-2.5 flex flex-col gap-0.5 px-0.5">
                        <h3 className="ps-display-title m-0 line-clamp-2 text-[13.5px] leading-[1.35] text-[var(--ink-primary)]">
                          {book.title}
                        </h3>
                        <div className="flex items-center justify-between gap-1 text-[11.5px] text-[var(--ink-muted)]">
                          <span className="ps-ui-label min-w-0 truncate text-[11.5px]">
                            {book.author}
                          </span>
                          <span className="ps-tabular inline-flex shrink-0 items-center gap-1 text-[11px]">
                            {book.isFinished ? (
                              <>
                                <span className="h-1.5 w-1.5 rounded-full bg-[var(--zone-salon-accent)]" />
                                已读完
                              </>
                            ) : book.progressPercent > 0 ? (
                              `${Math.round(book.progressPercent)}%`
                            ) : (
                              "未读"
                            )}
                          </span>
                        </div>
                      </div>
                    </button>

                    {/* Subtle hover/tap context trigger */}
                    {!selecting ? (
                      <button
                        type="button"
                        aria-label={`书籍操作：${book.title}`}
                        onClick={() => setActiveMenuBook(book)}
                        className="absolute right-1.5 bottom-1.5 flex h-7 w-7 items-center justify-center rounded-full border-0 bg-[color-mix(in_oklab,var(--bg-sheet)_86%,transparent)] text-[var(--ink-muted)] opacity-0 transition-opacity cursor-pointer group-hover:opacity-100 focus-visible:opacity-100"
                      >
                        <Icon name="more-horizontal" size={15} />
                      </button>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Multi-Select Bottom Action Bar */}
      {selecting ? (
        <div className="ps-surface-mist fixed inset-x-4 bottom-[calc(var(--ps-bottom-nav-h)+var(--ps-safe-bottom)+10px)] z-40 mx-auto flex max-w-[440px] items-center justify-around rounded-2xl border border-[var(--ps-border-card-strong)] px-3 py-2 shadow-[var(--ps-shadow-float)] sm:bottom-6">
          <button
            type="button"
            disabled={selectedIds.size === 0}
            onClick={() => setAssignGroupTargetIds([...selectedIds])}
            className="ps-ui-label flex flex-col items-center gap-1 border-0 bg-transparent px-3 py-1.5 text-[12px] text-[var(--ink-primary)] cursor-pointer disabled:opacity-40"
          >
            <Icon name="folder-plus" size={17} />
            移动分组
          </button>
          <button
            type="button"
            disabled={selectedIds.size === 0}
            onClick={async () => {
              await onMarkFinished([...selectedIds], true);
              exitMultiSelect();
            }}
            className="ps-ui-label flex flex-col items-center gap-1 border-0 bg-transparent px-3 py-1.5 text-[12px] text-[var(--ink-primary)] cursor-pointer disabled:opacity-40"
          >
            <Icon name="check" size={17} />
            标记已读
          </button>
          <button
            type="button"
            disabled={selectedIds.size === 0}
            onClick={async () => {
              await onRemoveBooks([...selectedIds]);
              exitMultiSelect();
            }}
            className="ps-ui-label flex flex-col items-center gap-1 border-0 bg-transparent px-3 py-1.5 text-[12px] text-[var(--accent-vermilion-ink)] cursor-pointer disabled:opacity-40"
          >
            <Icon name="trash" size={17} />
            移除
          </button>
        </div>
      ) : null}

      {/* Single-Book Action Drawer */}
      <WarmDrawer
        open={Boolean(activeMenuBook)}
        onClose={() => setActiveMenuBook(null)}
        title={activeMenuBook?.title ?? ""}
      >
        {activeMenuBook ? (
          <div className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => {
                setDetailBook(activeMenuBook);
                setActiveMenuBook(null);
              }}
              className="ps-ui-label flex items-center gap-3 rounded-[11px] border-0 bg-transparent px-3 py-3 text-left text-[14px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="info" size={17} />
              书籍详情与简介
            </button>
            <button
              type="button"
              onClick={() => {
                setAssignGroupTargetIds([activeMenuBook.id]);
                setActiveMenuBook(null);
              }}
              className="ps-ui-label flex items-center gap-3 rounded-[11px] border-0 bg-transparent px-3 py-3 text-left text-[14px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="tag" size={17} />
              移入 / 管理分组
            </button>
            {activeMenuBook.origin === "local" ? (
              <button
                type="button"
                onClick={() => openEditMetadata(activeMenuBook)}
                className="ps-ui-label flex items-center gap-3 rounded-[11px] border-0 bg-transparent px-3 py-3 text-left text-[14px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name="edit" size={17} />
                编辑书名、作者与封面
              </button>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  const id = activeMenuBook.coReadingBookId ?? activeMenuBook.id;
                  setActiveMenuBook(null);
                  await onDownloadCoReading(id);
                }}
                className="ps-ui-label flex items-center gap-3 rounded-[11px] border-0 bg-transparent px-3 py-3 text-left text-[14px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name="download" size={17} />
                下载 / 刷新整本离线内容
              </button>
            )}
            {activeMenuBook.storageMode === "link" && activeMenuBook.bindingStatus !== "ready" ? (
              <button
                type="button"
                onClick={async () => {
                  const id = activeMenuBook.id;
                  setActiveMenuBook(null);
                  await onRelinkFile(id);
                }}
                className="ps-ui-label flex items-center gap-3 rounded-[11px] border-0 bg-transparent px-3 py-3 text-left text-[14px] text-[var(--accent-vermilion-ink)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name="link" size={17} />
                重新关联本地原文件
              </button>
            ) : null}
            <button
              type="button"
              onClick={async () => {
                const target = activeMenuBook;
                setActiveMenuBook(null);
                await onMarkFinished([target.id], !target.isFinished);
              }}
              className="ps-ui-label flex items-center gap-3 rounded-[11px] border-0 bg-transparent px-3 py-3 text-left text-[14px] text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="check" size={17} />
              {activeMenuBook.isFinished ? "取消已读完标记" : "标记为已读完"}
            </button>
            <button
              type="button"
              onClick={async () => {
                const id = activeMenuBook.id;
                setActiveMenuBook(null);
                await onResetProgress(id);
              }}
              className="ps-ui-label flex items-center gap-3 rounded-[11px] border-0 bg-transparent px-3 py-3 text-left text-[14px] text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <Icon name="rotate-ccw" size={17} />
              重置阅读进度
            </button>
            <div className="my-1 border-t border-[var(--border-hair)]" />
            <button
              type="button"
              onClick={async () => {
                const target = activeMenuBook;
                setActiveMenuBook(null);
                await onRemoveBooks([target.id]);
              }}
              className="ps-ui-label flex flex-col items-start gap-0.5 rounded-[11px] border-0 bg-transparent px-3 py-3 text-left text-[14px] text-[var(--accent-vermilion-ink)] cursor-pointer hover:bg-[var(--bg-whisper)]"
            >
              <span className="flex items-center gap-3">
                <Icon name="trash" size={17} />
                {activeMenuBook.origin === "coreading" ? "清除本机离线缓存" : "从书架移除"}
              </span>
              <span className="pl-7 text-[11.5px] text-[var(--ink-muted)]">
                {activeMenuBook.storageMode === "link"
                  ? "仅移出书架，不删除磁盘原文件；你的笔记将安全保留"
                  : "你写下的笔记会自动脱锚保留在「全部笔记」中"}
              </span>
            </button>
          </div>
        ) : null}
      </WarmDrawer>

      {/* Book Detail Modal */}
      <WarmDialog open={Boolean(detailBook)} onClose={() => setDetailBook(null)} title="书籍详情">
        {detailBook ? (
          <div className="flex flex-col gap-4">
            <div className="flex gap-4">
              <div className="w-[88px] shrink-0">
                <HardcoverCover book={detailBook} size="detail" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="ps-display-title m-0 text-[18px] text-[var(--ink-primary)]">
                  {detailBook.title}
                </h3>
                <p className="ps-ui-label mt-1 mb-2 text-[13px] text-[var(--ink-secondary)]">
                  {detailBook.author}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <Stamp tone="neutral">
                    {detailBook.format === "COREADING" ? "共读书" : detailBook.format}
                  </Stamp>
                  <Stamp tone="neutral">
                    {detailBook.storageMode === "link" ? "关联原文件" : "私有库拷贝"}
                  </Stamp>
                  {detailBook.fileSizeBytes > 0 ? (
                    <Stamp tone="neutral">{formatBytes(detailBook.fileSizeBytes)}</Stamp>
                  ) : null}
                </div>
              </div>
            </div>
            {detailBook.description ? (
              <p className="ps-prose m-0 rounded-[12px] bg-[var(--bg-whisper)] p-3.5 text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
                {detailBook.description}
              </p>
            ) : null}
            <div className="grid grid-cols-2 gap-2.5 text-[12.5px] text-[var(--ink-secondary)]">
              <div className="rounded-[10px] bg-[var(--bg-whisper)] px-3 py-2">
                <div className="text-[11px] text-[var(--ink-muted)]">章节数</div>
                <div className="ps-tabular mt-0.5 text-[14px] text-[var(--ink-primary)]">
                  {detailBook.completedChapterKeys.length} / {detailBook.totalChapters} 章已读
                </div>
              </div>
              <div className="rounded-[10px] bg-[var(--bg-whisper)] px-3 py-2">
                <div className="text-[11px] text-[var(--ink-muted)]">文件状态</div>
                <div className="mt-0.5 text-[14px] text-[var(--ink-primary)]">
                  {detailBook.bindingStatus === "ready" ? "可离线阅读" : "需重新关联"}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </WarmDialog>

      {/* Edit Metadata & Custom Cover Modal */}
      <WarmDialog
        open={Boolean(editBook)}
        onClose={() => setEditBook(null)}
        title="编辑书籍信息"
        subtitle="自定义修改会独立保存，重扫目录时绝不会被覆盖"
      >
        {editBook ? (
          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              await onUpdateMetadata(editBook.id, {
                title: editTitle.trim() || editBook.title,
                author: editAuthor.trim() || editBook.author,
                coverUrl: editCoverUrl,
              });
              setEditBook(null);
            }}
          >
            <div className="flex items-center gap-4">
              <div className="w-[72px] shrink-0">
                <HardcoverCover
                  book={{
                    ...editBook,
                    title: editTitle,
                    author: editAuthor,
                    coverUrl: editCoverUrl,
                  }}
                  size="grid"
                />
              </div>
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => coverInputRef.current?.click()}
                  className="ps-ui-label inline-flex items-center gap-1.5 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-3 py-2 text-[12.5px] text-[var(--ink-primary)] cursor-pointer"
                >
                  <Icon name="image" size={15} />
                  从相册更换封面
                </button>
                {editCoverUrl ? (
                  <button
                    type="button"
                    onClick={() => setEditCoverUrl(null)}
                    className="ps-ui-label border-0 bg-transparent px-1 text-left text-[12px] text-[var(--ink-muted)] cursor-pointer hover:text-[var(--accent-vermilion-ink)]"
                  >
                    恢复素纸排版封面
                  </button>
                ) : null}
              </div>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="ps-ui-label text-[12px] text-[var(--ink-secondary)]">书名</span>
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px] text-[var(--ink-primary)]"
                required
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="ps-ui-label text-[12px] text-[var(--ink-secondary)]">作者</span>
              <input
                type="text"
                value={editAuthor}
                onChange={(e) => setEditAuthor(e.target.value)}
                className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px] text-[var(--ink-primary)]"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditBook(null)}
                className="ps-ui-label rounded-[10px] border border-[var(--ps-border-card)] bg-transparent px-4 py-2 text-[13px] text-[var(--ink-secondary)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                className="ps-ui-label rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
              >
                保存修改
              </button>
            </div>
          </form>
        ) : null}
      </WarmDialog>

      {/* Manage Shelf Groups Dialog */}
      <WarmDialog
        open={groupDialogOpen}
        onClose={() => setGroupDialogOpen(false)}
        title="管理书架分组"
        subtitle="自定义分组会在同步时跨设备保持一致"
      >
        <div className="flex flex-col gap-3">
          <form
            className="flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newGroupName.trim()) return;
              await onCreateGroup(newGroupName.trim());
              setNewGroupName("");
            }}
          >
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="新建分组名称（如：科幻、漫画）"
              className="min-w-0 flex-1 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px] text-[var(--ink-primary)]"
            />
            <button
              type="submit"
              className="ps-ui-label shrink-0 rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-3.5 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
            >
              添加
            </button>
          </form>

          {groups.length === 0 ? (
            <p className="ps-ui-label py-6 text-center text-[13px] text-[var(--ink-muted)]">
              还没有自定义分组
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {groups.map((grp) => (
                <div
                  key={grp.id}
                  className="flex items-center justify-between rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3.5 py-2.5"
                >
                  <div>
                    <div className="ps-ui-label text-[13.5px] text-[var(--ink-primary)]">
                      {grp.name}
                    </div>
                    <div className="ps-tabular text-[11px] text-[var(--ink-muted)]">
                      {grp.bookCount} 本书
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`删除分组 ${grp.name}`}
                    onClick={() => void onDeleteGroup(grp.id)}
                    className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer hover:text-[var(--accent-vermilion-ink)]"
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </WarmDialog>

      {/* Assign Books to Group Dialog */}
      <WarmDialog
        open={Boolean(assignGroupTargetIds)}
        onClose={() => setAssignGroupTargetIds(null)}
        title="移入书架分组"
      >
        {assignGroupTargetIds ? (
          <div className="flex flex-col gap-1.5">
            {groups.map((grp) => (
              <button
                key={grp.id}
                type="button"
                onClick={async () => {
                  await onAssignGroup(assignGroupTargetIds, grp.id);
                  setAssignGroupTargetIds(null);
                  exitMultiSelect();
                }}
                className="ps-ui-label flex items-center justify-between rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3.5 py-3 text-left text-[14px] text-[var(--ink-primary)] cursor-pointer hover:border-[var(--accent-vermilion)]"
              >
                <span>{grp.name}</span>
                <span className="ps-tabular text-[12px] text-[var(--ink-muted)]">
                  {grp.bookCount} 本
                </span>
              </button>
            ))}
            <button
              type="button"
              onClick={async () => {
                await onAssignGroup(assignGroupTargetIds, null);
                setAssignGroupTargetIds(null);
                exitMultiSelect();
              }}
              className="ps-ui-label rounded-[11px] border border-dashed border-[var(--ps-border-card-strong)] bg-transparent px-3.5 py-2.5 text-[13px] text-[var(--ink-secondary)] cursor-pointer"
            >
              清除所属分组
            </button>
            {groups.length === 0 ? (
              <button
                type="button"
                onClick={() => {
                  setAssignGroupTargetIds(null);
                  setGroupDialogOpen(true);
                }}
                className="ps-ui-label mt-1 border-0 bg-transparent py-2 text-[13px] text-[var(--accent-vermilion-ink)] cursor-pointer"
              >
                去创建第一个分组 →
              </button>
            ) : null}
          </div>
        ) : null}
      </WarmDialog>
    </div>
  );
}
