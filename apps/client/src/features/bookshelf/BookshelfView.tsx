import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { ArictiaButton, EmptyPlate, Icon, OfflineBanner } from "@/components/primitives";
import { isTauriRuntime, onImportFailures, useBackHandler } from "@/ports/client-port";
import type { BookMetadataPatch } from "./BookMetadataDialog";
import type { BookJourneySummary, ShelfBook, ShelfGroup, StorageMode } from "@/ports/types";
import { BookGridTile, BookListRow } from "./BookshelfCardItems";
import type { BookshelfCardItemProps } from "./BookshelfCardItems";
import { BookshelfEmptyHero } from "./BookshelfEmptyHero";
import { BookshelfDropOverlay } from "./BookshelfDropOverlay";
import { BookshelfOverlays } from "./BookshelfOverlays";
import { BookshelfToolbar, ShelfFacetSelect } from "./BookshelfToolbar";
import { ContinueReadingBanner } from "./ContinueReadingBanner";
import {
  areAllVisibleSelected,
  buildShelfResults,
  isCoreFilter,
  loadShelfPreferences,
  pruneSelection,
  saveShelfPreferences,
  type ShelfPreferences,
} from "./bookshelf-state";
import { importFailureNotice } from "./bookshelf-import";

const BATCH_SIZE = 60;
const EMPTY_SEARCH = { query: "", author: "", format: "" };
const BOOK_BUTTON = "button[data-shelf-book]";

export interface BookshelfViewProps {
  readonly books: readonly ShelfBook[];
  readonly groups: readonly ShelfGroup[];
  readonly isOffline: boolean;
  readonly largeText: boolean;
  readonly importingNote: string | null;
  readonly onOpenBook: (book: ShelfBook) => void;
  readonly onOpenBookAtLocation?: (bookId: string, chapterIndex: number) => void;
  readonly onLoadBookJourney?: (bookId: string, cursor?: number) => Promise<BookJourneySummary>;
  readonly onImportFiles: (files: readonly File[], mode: StorageMode) => void;
  readonly onImportNativePicker: (mode: StorageMode) => void;
  readonly onImportNativeFolder: () => void;
  readonly onCreateGroup: (name: string) => Promise<void>;
  readonly onDeleteGroup: (groupId: string) => Promise<void>;
  readonly onAssignGroup: (bookIds: readonly string[], groupId: string | null) => Promise<void>;
  readonly onUpdateMetadata: (
    bookId: string,
    patch: Omit<BookMetadataPatch, "coverDataUrl"> & { readonly coverUrl?: string | null },
  ) => Promise<boolean | void>;
  readonly onMarkFinished: (bookIds: readonly string[], finished: boolean) => Promise<void>;
  readonly onResetProgress: (bookId: string) => Promise<void>;
  readonly onRemoveBooks: (bookIds: readonly string[]) => Promise<void>;
  readonly onRelinkFile: (bookId: string) => Promise<void>;
  readonly onDownloadCoReading: (bookId: string) => Promise<void>;
  readonly onOpenGlobalSearch: () => void;
  readonly onGoCoReading: () => void;
  readonly onGoByosRestore: () => void;
}

export function BookshelfView({
  books: shelfBooks,
  groups,
  isOffline,
  largeText,
  importingNote,
  onOpenBook,
  onOpenBookAtLocation,
  onLoadBookJourney,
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
  const [preferences, setPreferences] = useState(loadShelfPreferences);
  const { filter, sortBy, viewMode } = preferences;
  const [limit, setLimit] = useState(BATCH_SIZE);
  const [search, setSearch] = useState<typeof EMPTY_SEARCH | null>(null);
  const searchOpen = search !== null;
  const { query, author, format } = search ?? EMPTY_SEARCH;
  const hasSearchConditions = Boolean(query.trim() || author || format);
  const shelfRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const cardsRef = useRef<HTMLDivElement>(null);
  const firstNewBook = useRef<number | null>(null);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const batchId = useRef(0);
  const batchLock = useRef<Promise<void> | null>(null);
  const [activeMenuBook, setActiveMenuBook] = useState<ShelfBook | null>(null);
  const [detailBook, setDetailBook] = useState<ShelfBook | null>(null);
  const editSequence = useRef(0);
  const [editSession, setEditSession] = useState<{ id: number; book: ShelfBook } | null>(null);
  const editBook = editSession?.book ?? null;
  const groupSequence = useRef(0);
  const [groupDialog, setGroupDialog] = useState<{
    id: number;
    bookIds: readonly string[] | null;
    batch: boolean;
  } | null>(null);
  const groupDialogOpen = groupDialog !== null;
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [dropNotice, setDropNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const books = useMemo(() => shelfBooks.filter((book) => !book.coReadingTakenDown), [shelfBooks]);
  const openBook = activeMenuBook ?? detailBook ?? editBook;
  const liveBook = openBook
    ? (books.find(
        (book) => book.id === openBook.id && book.stableIdentity === openBook.stableIdentity,
      ) ?? null)
    : null;

  useEffect(() => {
    if (!openBook || liveBook) return;
    setActiveMenuBook(null);
    setDetailBook(null);
    setEditSession(null);
  }, [liveBook, openBook]);

  useEffect(() => onImportFailures((report) => setDropNotice(importFailureNotice(report))), []);

  if (!isCoreFilter(filter) && !groups.some((group) => group.id === filter)) {
    setPreferences({ ...preferences, filter: "all" });
    setLimit(BATCH_SIZE);
  }

  const changePreferences = (change: Partial<ShelfPreferences>) => {
    const next = { ...preferences, ...change };
    if (next.filter === filter && next.viewMode === viewMode && next.sortBy === sortBy) return;
    setPreferences(next);
    saveShelfPreferences(next);
    setLimit(BATCH_SIZE);
  };

  const changeSearch = (value: typeof EMPTY_SEARCH | null) => {
    if (value || hasSearchConditions) setLimit(BATCH_SIZE);
    setSearch(value);
  };

  const closeSearch = () => {
    changeSearch(null);
    const toggle = shelfRef.current?.querySelector<HTMLButtonElement>(
      'button[aria-keyshortcuts="/"]',
    );
    (toggle ?? shelfRef.current)?.focus({ preventScroll: true });
  };

  const { matches, authors, formats } = useMemo(
    () => buildShelfResults(books, filter, query, sortBy, search ?? undefined),
    [books, filter, query, sortBy, search],
  );
  const visibleBooks = useMemo(() => matches.slice(0, limit), [matches, limit]);
  const recentBooks = useMemo(
    () =>
      books
        .filter((book) => Boolean(book.lastOpenedAt))
        .sort((a, b) => (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? "")),
    [books],
  );
  const continueBook = filter === "all" && !hasSearchConditions ? recentBooks[0] : null;
  const visibleSelection = useMemo(
    () => pruneSelection(selectedIds, visibleBooks),
    [selectedIds, visibleBooks],
  );
  const allVisibleSelected = areAllVisibleSelected(visibleBooks, visibleSelection);
  const groupTargetIds = useMemo(
    () => (groupDialog?.batch ? [...visibleSelection] : (groupDialog?.bookIds ?? null)),
    [groupDialog, visibleSelection],
  );

  const invalidateBatch = useCallback(() => {
    batchId.current++;
    batchLock.current = null;
    setBatchBusy(false);
  }, []);

  const exitMultiSelect = useCallback(() => {
    invalidateBatch();
    setSelecting(false);
    setSelectedIds(new Set());
  }, [invalidateBatch]);

  const closeGroups = (exitSelection: boolean) => {
    if (!groupDialog || groupDialog.id !== groupSequence.current) return;
    groupSequence.current++;
    setGroupDialog(null);
    if (!groupDialog.batch) return;
    if (exitSelection) exitMultiSelect();
    else invalidateBatch();
  };

  const runBatch = (write: (ids: readonly string[]) => Promise<void>) => {
    // Share the in-flight promise with repeated submissions, including the group dialog.
    if (batchLock.current) return batchLock.current;
    const ids = [...pruneSelection(selectedIds, visibleBooks)];
    if (!selecting || !ids.length) return Promise.resolve();
    const id = ++batchId.current;
    setBatchBusy(true);
    const operation = Promise.resolve()
      .then(() => write(ids))
      .then(() => {
        if (batchId.current !== id) return;
        if (groupDialog?.batch) closeGroups(true);
        else exitMultiSelect();
      })
      .finally(() => {
        if (batchId.current === id) invalidateBatch();
      });
    batchLock.current = operation;
    return operation;
  };

  useLayoutEffect(() => {
    // Closing a menu can unmount the focused button. Keep shortcuts within the shelf.
    if (!viewMenuOpen && !importMenuOpen && document.activeElement === document.body) {
      shelfRef.current?.focus({ preventScroll: true });
    }
  }, [viewMenuOpen, importMenuOpen, selecting]);

  useLayoutEffect(() => {
    if (firstNewBook.current === null) return;
    cardsRef.current
      ?.querySelectorAll<HTMLButtonElement>(BOOK_BUTTON)
      [firstNewBook.current]?.focus();
    firstNewBook.current = null;
  }, [limit]);

  useEffect(() => {
    setSelectedIds((previous) => {
      const next = pruneSelection(previous, visibleBooks);
      return next.size === previous.size ? previous : next;
    });
  }, [visibleBooks]);

  useEffect(() => {
    if (books.length) return;
    setSearch(null);
    setLimit(BATCH_SIZE);
    setImportMenuOpen(false);
    setViewMenuOpen(false);
    if (selecting) exitMultiSelect();
    if (groupDialogOpen) {
      groupSequence.current++;
      setGroupDialog(null);
    }
  }, [books.length, selecting, groupDialogOpen, exitMultiSelect]);

  useBackHandler(
    Boolean(
      dropNotice ||
      activeMenuBook ||
      editBook ||
      detailBook ||
      groupDialogOpen ||
      importMenuOpen ||
      viewMenuOpen ||
      searchOpen ||
      selecting,
    ),
    () => {
      if (dropNotice) setDropNotice(null);
      else if (activeMenuBook) setActiveMenuBook(null);
      else if (editBook) setEditSession(null);
      else if (detailBook) setDetailBook(null);
      else if (groupDialogOpen) closeGroups(false);
      else if (importMenuOpen) setImportMenuOpen(false);
      else if (viewMenuOpen) setViewMenuOpen(false);
      else if (searchOpen) closeSearch();
      else if (selecting) exitMultiSelect();
    },
  );

  const handleShelfKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      !books.length ||
      openBook ||
      groupDialogOpen ||
      viewMenuOpen ||
      importMenuOpen ||
      dropNotice
    )
      return;

    const target = event.target;
    if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
    if (event.key === "/") {
      if (
        target.isContentEditable ||
        target.closest('input, textarea, select, [role="textbox"]') ||
        document.querySelector(
          'dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"]',
        )
      )
        return;
      event.preventDefault();
      if (searchOpen) searchRef.current?.focus();
      else setSearch(EMPTY_SEARCH);
      return;
    }

    if (!event.key.startsWith("Arrow") || !cardsRef.current) return;
    if (target === searchRef.current && event.key === "ArrowDown") {
      event.preventDefault();
      cardsRef.current.querySelector<HTMLButtonElement>(BOOK_BUTTON)?.focus();
      return;
    }
    if (!target.matches(BOOK_BUTTON)) return;
    const list = viewMode === "list";
    const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
    if (list && horizontal) return;
    event.preventDefault();
    const cards = Array.from(cardsRef.current.querySelectorAll<HTMLElement>(BOOK_BUTTON));
    const index = cards.indexOf(target);
    // The browser resolves the container's repeat() tracks after every resize.
    const columns = list
      ? 1
      : getComputedStyle(cardsRef.current).gridTemplateColumns.split(/\s+/).length;
    const step = horizontal ? 1 : columns;
    const next = index + (event.key === "ArrowUp" || event.key === "ArrowLeft" ? -step : step);
    if (horizontal && Math.floor(index / columns) !== Math.floor(next / columns)) return;
    cards[next]?.focus();
  };

  const toggleSelect = (bookId: string) => {
    invalidateBatch();
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(bookId)) next.delete(bookId);
      else next.add(bookId);
      return next;
    });
  };

  const openGroupManager = (bookIds: readonly string[] | null = null) => {
    setActiveMenuBook(null);
    setDetailBook(null);
    setGroupDialog({ id: ++groupSequence.current, bookIds, batch: selecting });
  };

  const openEditMetadata = (book: ShelfBook | null) => {
    if (!book) return;
    setActiveMenuBook(null);
    setDetailBook(null);
    setEditSession({ id: ++editSequence.current, book });
  };

  const triggerCopyImport = () => {
    setDropNotice(null);
    if (isTauriRuntime()) onImportNativePicker("copy");
    else fileInputRef.current?.click();
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const files = Array.from(event.dataTransfer.files);
    if (!files.length) {
      setDropNotice("请拖入要导入的书籍文件。");
      return;
    }
    setDropNotice(null);
    onImportFiles(files, "copy");
  };

  const cardProps = (book: ShelfBook): BookshelfCardItemProps => ({
    book,
    selecting,
    selected: visibleSelection.has(book.id),
    onOpenBook,
    onToggleSelect: toggleSelect,
    onLongPress: (pressedBook) => {
      setSelecting(true);
      setSelectedIds(new Set([pressedBook.id]));
    },
    onOpenActions: setActiveMenuBook,
  });

  return (
    <div
      ref={shelfRef}
      tabIndex={-1}
      onKeyDown={handleShelfKey}
      role="region"
      aria-label="书架"
      className={`ps-shelf-container relative mx-auto w-full max-w-[1180px] px-4 pt-3 sm:px-7 ${selecting ? "pb-28" : "pb-8"}`}
      onDragEnter={(event) => {
        event.preventDefault();
        dragDepthRef.current += 1;
        setIsDraggingFiles(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        dragDepthRef.current -= 1;
        if (dragDepthRef.current <= 0) {
          dragDepthRef.current = 0;
          setIsDraggingFiles(false);
        }
      }}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) onImportFiles(files, "copy");
          event.target.value = "";
        }}
      />

      <BookshelfDropOverlay
        isDraggingFiles={isDraggingFiles}
        dropNotice={dropNotice}
        onDismiss={() => setDropNotice(null)}
      />

      {books.length === 0 ? (
        <BookshelfEmptyHero
          onImport={triggerCopyImport}
          onGoCoReading={onGoCoReading}
          onGoByosRestore={onGoByosRestore}
        />
      ) : (
        <>
          <BookshelfToolbar
            matchCount={matches.length}
            visibleCount={visibleBooks.length}
            searchOpen={searchOpen}
            filter={filter}
            groups={groups}
            selecting={selecting}
            selectedCount={visibleSelection.size}
            batchBusy={batchBusy}
            allVisibleSelected={allVisibleSelected}
            viewMode={viewMode}
            sortBy={sortBy}
            viewMenuOpen={viewMenuOpen}
            importMenuOpen={importMenuOpen}
            onFilterChange={(filter) => changePreferences({ filter })}
            onOpenGroups={() => openGroupManager()}
            onExitSelection={exitMultiSelect}
            onSelectAllVisible={() => {
              if (!batchLock.current) invalidateBatch();
              setSelectedIds(
                allVisibleSelected ? new Set() : new Set(visibleBooks.map((book) => book.id)),
              );
            }}
            onToggleViewMenu={() => {
              setViewMenuOpen((open) => !open);
              setImportMenuOpen(false);
            }}
            onToggleImportMenu={() => {
              setImportMenuOpen((open) => !open);
              setViewMenuOpen(false);
            }}
            onViewModeChange={(mode) => {
              changePreferences({ viewMode: mode });
              setViewMenuOpen(false);
            }}
            onSortChange={(sort) => {
              changePreferences({ sortBy: sort });
              setViewMenuOpen(false);
            }}
            onStartSelecting={() => {
              setSelecting(true);
              setViewMenuOpen(false);
            }}
            onImportCopy={() => {
              setImportMenuOpen(false);
              triggerCopyImport();
            }}
            onImportLink={() => {
              setImportMenuOpen(false);
              setDropNotice(null);
              onImportNativePicker("link");
            }}
            onImportFolder={() => {
              setImportMenuOpen(false);
              setDropNotice(null);
              onImportNativeFolder();
            }}
            onToggleSearch={() => {
              setViewMenuOpen(false);
              setImportMenuOpen(false);
              if (searchOpen) closeSearch();
              else setSearch(EMPTY_SEARCH);
            }}
            onAssignSelected={() => {
              if (!batchLock.current && visibleSelection.size) openGroupManager();
            }}
            onMarkSelectedFinished={() => runBatch((ids) => onMarkFinished(ids, true))}
            onRemoveSelected={() => runBatch(onRemoveBooks)}
          />

          {searchOpen ? (
            <div className="mb-3">
              <div className="flex min-h-[44px] items-center gap-2 border-b border-[var(--border-hair)] bg-transparent px-1">
                <Icon name="search" size={16} className="text-[var(--ink-muted)]" />
                <input
                  ref={searchRef}
                  type="search"
                  aria-label="筛选书名、作者或简介"
                  value={query}
                  onChange={(event) => changeSearch({ ...search, query: event.target.value })}
                  placeholder="筛选书名、作者或简介"
                  className="ps-ui-label min-h-[44px] min-w-[44px] flex-1 border-0 bg-transparent text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink-primary)]"
                  autoFocus
                />
                <button
                  type="button"
                  aria-label="收起搜索"
                  onClick={closeSearch}
                  className="ps-focus-inset ps-touch-btn ps-ui-label border-0 bg-transparent text-[12px] text-[var(--ink-secondary)] cursor-pointer"
                >
                  收起
                </button>
                <button
                  type="button"
                  onClick={onOpenGlobalSearch}
                  className="ps-focus-inset ps-ui-label min-h-[44px] shrink-0 border-0 border-b border-[var(--accent-vermilion)] bg-transparent px-1.5 text-[12px] text-[var(--ink-primary)] cursor-pointer"
                >
                  全库搜索
                </button>
              </div>
              <div className="flex flex-wrap gap-x-3">
                <ShelfFacetSelect
                  label="作者"
                  options={authors}
                  value={author}
                  onChange={(author) => changeSearch({ ...search, author })}
                />
                <ShelfFacetSelect
                  label="格式"
                  options={formats}
                  value={format}
                  onChange={(format) => changeSearch({ ...search, format })}
                />
              </div>
            </div>
          ) : null}
          {isOffline ? (
            <div className="mb-3">
              <OfflineBanner />
            </div>
          ) : null}
          {importingNote ? (
            <div className="mb-3 flex min-h-[44px] items-center gap-2.5 rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-3.5 text-[13px] text-[var(--ink-secondary)]">
              <span className="motion-safe:animate-pulse h-2 w-2 rounded-full bg-[var(--accent-vermilion)]" />
              <span className="ps-ui-label">{importingNote}</span>
            </div>
          ) : null}
          {!selecting && continueBook ? (
            <ContinueReadingBanner
              book={continueBook}
              recentBooks={recentBooks}
              onOpenBook={onOpenBook}
            />
          ) : null}

          {visibleBooks.length === 0 ? (
            <EmptyPlate
              icon={filter === "coreading" ? "users" : "search"}
              title="没有符合条件的书"
              description={
                hasSearchConditions
                  ? "试试其他关键词、作者或格式。"
                  : "清除筛选后，可以查看书架上的全部藏书。"
              }
              primaryAction={
                <ArictiaButton
                  onClick={() => {
                    if (hasSearchConditions) {
                      changeSearch(EMPTY_SEARCH);
                      searchRef.current?.focus();
                      return;
                    }
                    changePreferences({ filter: "all" });
                    closeSearch();
                  }}
                >
                  {hasSearchConditions ? "清除搜索条件" : "清除筛选"}
                </ArictiaButton>
              }
            />
          ) : (
            <div
              ref={cardsRef}
              className={viewMode === "list" ? "flex flex-col gap-2.5" : "ps-shelf-grid"}
              data-density={viewMode === "large" ? "large" : "normal"}
              data-large-text={largeText ? "true" : "false"}
            >
              {visibleBooks.map((book) =>
                viewMode === "list" ? (
                  <BookListRow key={book.id} {...cardProps(book)} />
                ) : (
                  <BookGridTile key={book.id} {...cardProps(book)} />
                ),
              )}
            </div>
          )}
          {visibleBooks.length < matches.length ? (
            <button
              type="button"
              className="ps-focus-inset ps-ui-label mt-4 min-h-[44px] w-full cursor-pointer border-0 border-t border-[var(--border-hair)] bg-transparent text-[13px] text-[var(--ink-primary)]"
              onClick={() => {
                firstNewBook.current = visibleBooks.length;
                setLimit((current) => current + BATCH_SIZE);
              }}
            >
              显示更多（余 {matches.length - visibleBooks.length} 本）
            </button>
          ) : null}
        </>
      )}

      <BookshelfOverlays
        activeMenuBook={activeMenuBook && liveBook}
        detailBook={detailBook && liveBook}
        editBook={editBook && liveBook}
        groupDialogOpen={groupDialogOpen}
        groupTargetIds={groupTargetIds}
        groups={groups}
        onCloseActions={() => setActiveMenuBook(null)}
        onCloseDetail={() => setDetailBook(null)}
        onCloseEdit={() => setEditSession(null)}
        onCloseGroups={() => closeGroups(true)}
        onOpenBook={(book) => {
          setDetailBook(null);
          onOpenBook(book);
        }}
        onOpenBookAtLocation={onOpenBookAtLocation}
        onLoadBookJourney={onLoadBookJourney}
        onOpenDetail={() => {
          setDetailBook(activeMenuBook);
          setActiveMenuBook(null);
        }}
        onEditMetadata={() => openEditMetadata(activeMenuBook ?? detailBook)}
        onManageGroups={() => {
          const book = activeMenuBook ?? detailBook;
          if (book) openGroupManager([book.id]);
        }}
        onDownload={async (book) => {
          setActiveMenuBook(null);
          setDetailBook(null);
          await onDownloadCoReading(book.coReadingBookId ?? book.id);
        }}
        onRelink={async (book) => {
          setActiveMenuBook(null);
          setDetailBook(null);
          await onRelinkFile(book.id);
        }}
        onToggleFinished={async (book) => {
          setActiveMenuBook(null);
          setDetailBook(null);
          await onMarkFinished([book.id], !book.isFinished);
        }}
        onResetProgress={async (book) => {
          setActiveMenuBook(null);
          setDetailBook(null);
          await onResetProgress(book.id);
        }}
        onRemove={async (book) => {
          setActiveMenuBook(null);
          setDetailBook(null);
          await onRemoveBooks([book.id]);
        }}
        onSaveMetadata={async (book, { coverDataUrl, ...metadata }) => {
          const saved = await onUpdateMetadata(book.id, {
            ...metadata,
            ...(coverDataUrl !== undefined && { coverUrl: coverDataUrl }),
          });
          if (saved !== false)
            setEditSession((current) => (current?.id === editSession?.id ? null : current));
        }}
        onCreateGroup={onCreateGroup}
        onDeleteGroup={onDeleteGroup}
        onAssignGroup={(ids, groupId) => {
          if (!groupDialog?.batch) return onAssignGroup(ids, groupId);
          if (groupDialog.id !== groupSequence.current) return Promise.resolve();
          return runBatch((targets) => onAssignGroup(targets, groupId));
        }}
      />
    </div>
  );
}
