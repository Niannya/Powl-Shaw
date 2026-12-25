import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppShell, type PrimaryTab } from "@/components/layout/AppShell";
import { ToastViewport, type ToastItem } from "@/components/primitives";
import {
  GlobalSearchDialog,
  NativeAuthModal,
  PrivacyLockCurtain,
} from "@/features/auth/AuthAndGlobalOverlays";
import { BookshelfView } from "@/features/bookshelf/BookshelfView";
import { CoReadingView } from "@/features/coreading/CoReadingView";
import { PowlshawSpaceView } from "@/features/powlshaw/PowlshawSpaceView";
import { ProfileDashboardView } from "@/features/profile/ProfileDashboardView";
import { deriveEffectiveTheme, resolveShellSurfaceHex } from "@/lib/v3-tokens";
import {
  DEFAULT_APPEARANCE_PREFS,
  DEFAULT_TYPOGRAPHY_PREFS,
  bindNativeBackBridge,
  getClientPort,
  isTauriRuntime,
  useBackHandler,
} from "@/ports/client-port";
import type {
  AppLockConfig,
  AppearancePrefs,
  ByosStatus,
  CircleFeedEntry,
  CoReadingBookSummary,
  CoReadingBubbleItem,
  DeviceSessionInfo,
  InboxMessage,
  LibraryEventEdition,
  LibraryWorkSummary,
  PowlshawBulletinItem,
  ReaderBookmark,
  ReaderChapter,
  ReaderHighlightMark,
  ReaderTypographyPrefs,
  ReadingStatsSummary,
  SalonPostItem,
  ShelfBook,
  ShelfGroup,
  StorageUsageBreakdown,
  UserSession,
  WatchRootItem,
} from "@/ports/types";
import { UnifiedReaderView } from "@/reader/UnifiedReaderView";

export function App() {
  const port = useMemo(() => getClientPort(), []);
  const chromeRevRef = useRef(0);

  const [activeTab, setActiveTab] = useState<PrimaryTab>("shelf");
  const [systemTheme, setSystemTheme] = useState<"light" | "dark">(() =>
    typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light",
  );
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? !navigator.onLine : false,
  );
  const [appearance, setAppearance] = useState<AppearancePrefs>(DEFAULT_APPEARANCE_PREFS);
  const [typography, setTypography] = useState<ReaderTypographyPrefs>(DEFAULT_TYPOGRAPHY_PREFS);

  // Domain state (STRICTLY ZERO DEMO DATA on clean install!)
  const [books, setBooks] = useState<readonly ShelfBook[]>([]);
  const [groups, setGroups] = useState<readonly ShelfGroup[]>([]);
  const [marks, setMarks] = useState<readonly ReaderHighlightMark[]>([]);
  const [session, setSession] = useState<UserSession | null>(null);
  const [devices, setDevices] = useState<readonly DeviceSessionInfo[]>([]);
  const [lobbyBooks, setLobbyBooks] = useState<readonly CoReadingBookSummary[]>([]);
  const [circleFeed, setCircleFeed] = useState<readonly CircleFeedEntry[]>([]);
  const [bulletins, setBulletins] = useState<readonly PowlshawBulletinItem[]>([]);
  const [salonPosts, setSalonPosts] = useState<readonly SalonPostItem[]>([]);
  const [libraryEditions, setLibraryEditions] = useState<readonly LibraryEventEdition[]>([]);
  const [libraryWorks, setLibraryWorks] = useState<readonly LibraryWorkSummary[]>([]);
  const [inbox, setInbox] = useState<readonly InboxMessage[]>([]);
  const [stats, setStats] = useState<ReadingStatsSummary>({
    totalMinutes: 0,
    monthActiveDays: 0,
    finishedCount: 0,
    notesCount: 0,
    days: [],
  });
  const [byos, setByos] = useState<ByosStatus>({
    connected: false,
    provider: null,
    endpointLabel: "",
    syncBookFiles: false,
    lastSyncAt: null,
    pendingOps: 0,
    conflicts: [],
  });
  const [storage, setStorage] = useState<StorageUsageBreakdown>({
    localBooksBytes: 0,
    coReadingCacheBytes: 0,
    coverThumbnailsBytes: 0,
    ftsIndexBytes: 0,
  });
  const [appLock, setAppLock] = useState<AppLockConfig>({
    enabled: false,
    hasPin: false,
    biometricEnabled: false,
    idleLockSeconds: 300,
    privacyMaskOnBackground: false,
    hideTitleInShortcuts: false,
  });
  const [watchRoots, setWatchRoots] = useState<readonly WatchRootItem[]>([]);

  // Active reader state
  const [openBookId, setOpenBookId] = useState<string | null>(null);
  const [openChapters, setOpenChapters] = useState<readonly ReaderChapter[]>([]);
  const [openBookmarks, setOpenBookmarks] = useState<readonly ReaderBookmark[]>([]);
  const [openBubbles, setOpenBubbles] = useState<readonly CoReadingBubbleItem[]>([]);

  // Overlays & cross-tab handoffs
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [importingNote, setImportingNote] = useState<string | null>(null);
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const [isAppLocked, setIsAppLocked] = useState(false);
  const [backgroundMaskActive, setBackgroundMaskActive] = useState(false);
  const [circleDraftQuote, setCircleDraftQuote] = useState<{
    quote: string;
    bookTitle: string;
    bookAuthor: string;
  } | null>(null);
  const [salonDraftText, setSalonDraftText] = useState<string | null>(null);

  const isDark =
    deriveEffectiveTheme({
      themePreference: appearance.themePreference,
      systemTheme,
      extraDim: typography.extraDim,
    }) === "dark";

  const notify = useCallback((message: string, tone: ToastItem["tone"] = "neutral") => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3200);
  }, []);

  const syncSystemChrome = useCallback(
    (surfaceHex: string, isDarkIcons: boolean, hideStatusBar: boolean) => {
      chromeRevRef.current += 1;
      void port
        .applySystemChrome({
          surfaceHex,
          isDarkIcons,
          hideStatusBar,
          revision: chromeRevRef.current,
        })
        .catch(() => {});
    },
    [port],
  );

  // Bind Android 16 predictive-back bridge & root tab/modal unwind handlers
  useEffect(() => bindNativeBackBridge(), []);
  useBackHandler(activeTab !== "shelf", () => setActiveTab("shelf"));
  useBackHandler(globalSearchOpen, () => setGlobalSearchOpen(false));
  useBackHandler(authModalOpen, () => setAuthModalOpen(false));

  // Reflect theme, paper & paper-mist onto DOM + <meta name="color-scheme"> per modern-web-guidance
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-paper", appearance.interfacePaper);
    root.setAttribute("data-mist", appearance.paperMist ? "on" : "off");
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (appearance.themePreference === "system") {
      root.removeAttribute("data-theme");
      if (meta) meta.content = "light dark";
    } else {
      root.setAttribute("data-theme", appearance.themePreference);
      if (meta) meta.content = appearance.themePreference;
    }
    if (!openBookId) {
      const hex = resolveShellSurfaceHex(appearance.interfacePaper, isDark);
      syncSystemChrome(hex, !isDark, false);
    }
  }, [appearance, isDark, openBookId, syncSystemChrome]);

  // Listen OS theme, online/offline, Ctrl/⌘K global search & background privacy mask
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onMq = (e: MediaQueryListEvent) => setSystemTheme(e.matches ? "dark" : "light");
    mq.addEventListener("change", onMq);

    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setGlobalSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    const onVis = () => {
      if (document.visibilityState === "hidden" && appLock.privacyMaskOnBackground) {
        setBackgroundMaskActive(true);
      } else if (document.visibilityState === "visible") {
        setBackgroundMaskActive(false);
      }
    };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      mq.removeEventListener("change", onMq);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [appLock.privacyMaskOnBackground]);

  // Initial hydration (strictly local-first, resilient to any single IPC failure, 0 demo books!)
  const refreshAllLocal = useCallback(async () => {
    const results = await Promise.allSettled([
      port.getAppearancePrefs(),
      port.getTypographyPrefs(),
      port.listShelfBooks(),
      port.listShelfGroups(),
      port.listMarks(),
      port.getSession(),
      port.getReadingStats(),
      port.getByosStatus(),
      port.getStorageUsage(),
      port.getAppLockConfig(),
      port.listWatchRoots(),
    ]);
    if (results[0].status === "fulfilled") setAppearance(results[0].value);
    if (results[1].status === "fulfilled") setTypography(results[1].value);
    if (results[2].status === "fulfilled") setBooks(results[2].value);
    if (results[3].status === "fulfilled") setGroups(results[3].value);
    if (results[4].status === "fulfilled") setMarks(results[4].value);
    if (results[5].status === "fulfilled") setSession(results[5].value);
    if (results[6].status === "fulfilled") setStats(results[6].value);
    if (results[7].status === "fulfilled") setByos(results[7].value);
    if (results[8].status === "fulfilled") setStorage(results[8].value);
    if (results[9].status === "fulfilled") {
      setAppLock(results[9].value);
      if (results[9].value.enabled && results[9].value.hasPin) {
        setIsAppLocked(true);
      }
    }
    if (results[10].status === "fulfilled") setWatchRoots(results[10].value);
  }, [port]);

  const refreshOnlineFeeds = useCallback(async () => {
    const [lobby, feed, bList, salon, editions, works, msgs] = await Promise.all([
      port.listCoReadingLobby().catch(() => []),
      port.listCircleFeed("all").catch(() => []),
      port.listBulletins().catch(() => []),
      port.listSalonPosts("folio").catch(() => []),
      port.listLibraryEditions().catch(() => []),
      port.listLibraryWorks().catch(() => []),
      port.listInbox().catch(() => []),
    ]);
    setLobbyBooks(lobby);
    setCircleFeed(feed);
    setBulletins(bList);
    setSalonPosts(salon);
    setLibraryEditions(editions);
    setLibraryWorks(works);
    setInbox(msgs);
  }, [port]);

  useEffect(() => {
    void refreshAllLocal();
    void refreshOnlineFeeds();
  }, [refreshAllLocal, refreshOnlineFeeds]);

  const openBook = useCallback(
    async (book: ShelfBook) => {
      const [chapters, bms, bubbles] = await Promise.all([
        port.loadBookChapters(book.id),
        port.listBookmarks(book.id),
        book.origin === "coreading"
          ? port.listCoReadingBubbles(book.coReadingBookId ?? book.id, book.currentChapterIndex)
          : Promise.resolve([]),
      ]);
      setOpenChapters(chapters);
      setOpenBookmarks(bms);
      setOpenBubbles(bubbles);
      setOpenBookId(book.id);
    },
    [port],
  );

  const activeBook = useMemo(
    () => books.find((b) => b.id === openBookId) ?? null,
    [books, openBookId],
  );

  const toggleDarkQuick = useCallback(() => {
    const target = isDark ? "light" : "dark";
    const nextPref = target === systemTheme ? "system" : target;
    const next = { ...appearance, themePreference: nextPref as AppearancePrefs["themePreference"] };
    setAppearance(next);
    void port.saveAppearancePrefs(next);
  }, [appearance, isDark, port, systemTheme]);

  return (
    <>
      <AppShell
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        isDark={isDark}
        onToggleDark={toggleDarkQuick}
        onQuickImport={async () => {
          setActiveTab("shelf");
          const imported = await port.importFromNativePicker("copy");
          if (imported.length > 0) {
            await refreshAllLocal();
            notify(`已导入 ${imported.length} 本书`, "success");
          }
        }}
        onGlobalSearch={() => setGlobalSearchOpen(true)}
        unreadInboxCount={inbox.filter((m) => !m.read).length}
        isDesktopTauri={isTauriRuntime()}
      >
        {activeTab === "shelf" ? (
          <BookshelfView
            books={books}
            groups={groups}
            isOffline={isOffline}
            largeText={appearance.largeText}
            importingNote={importingNote}
            onOpenBook={(b) => void openBook(b)}
            onImportFiles={async (files, mode) => {
              setImportingNote(`正在解析 ${files.length} 个文件并提取封面…`);
              try {
                const imported = await port.importBrowserFiles(files, mode);
                await refreshAllLocal();
                if (imported.length > 0) notify(`成功导入 ${imported.length} 本电子书`, "success");
              } finally {
                setImportingNote(null);
              }
            }}
            onImportNativePicker={async (mode) => {
              if (!isTauriRuntime()) return;
              setImportingNote("正在导入电子书并提取封面与元数据…");
              try {
                const imported = await port.importFromNativePicker(mode);
                await refreshAllLocal();
                if (imported.length > 0) notify(`成功导入 ${imported.length} 本电子书`, "success");
              } finally {
                setImportingNote(null);
              }
            }}
            onImportNativeFolder={async () => {
              setImportingNote("正在扫描文件夹并提取书籍封面…");
              try {
                const imported = await port.importFromNativeFolder();
                await refreshAllLocal();
                notify(
                  imported.length > 0 ? `已扫描导入 ${imported.length} 本书` : "未选择文件夹",
                  imported.length > 0 ? "success" : "neutral",
                );
              } finally {
                setImportingNote(null);
              }
            }}
            onCreateGroup={async (name) => {
              await port.createShelfGroup(name);
              setGroups(await port.listShelfGroups());
            }}
            onDeleteGroup={async (id) => {
              await port.deleteShelfGroup(id);
              await refreshAllLocal();
            }}
            onAssignGroup={async (bookIds, groupId) => {
              await port.assignBooksToGroup(bookIds, groupId);
              await refreshAllLocal();
              notify("已更新分组");
            }}
            onUpdateMetadata={async (bookId, patch) => {
              await port.updateBookMetadata(bookId, patch);
              await refreshAllLocal();
              notify("书籍信息已保存", "success");
            }}
            onMarkFinished={async (bookIds, finished) => {
              await port.markBooksFinished(bookIds, finished);
              await refreshAllLocal();
            }}
            onResetProgress={async (bookId) => {
              await port.resetBookProgress(bookId);
              await refreshAllLocal();
              notify("已重置阅读进度");
            }}
            onRemoveBooks={async (bookIds) => {
              await port.removeBooks(bookIds);
              await refreshAllLocal();
              notify("已从书架移除（你的笔记已安全保留）");
            }}
            onRelinkFile={async (bookId) => {
              await port.relinkBookFile(bookId);
              await refreshAllLocal();
            }}
            onDownloadCoReading={async (bookId) => {
              await port.downloadCoReadingOffline(bookId);
              await refreshAllLocal();
              notify("整本共读内容已离线就绪", "success");
            }}
            onOpenGlobalSearch={() => setGlobalSearchOpen(true)}
            onGoCoReading={() => setActiveTab("coreading")}
            onGoByosRestore={() => setActiveTab("profile")}
          />
        ) : activeTab === "coreading" ? (
          <CoReadingView
            isLoggedIn={Boolean(session?.authenticated)}
            isOffline={isOffline}
            lobbyBooks={lobbyBooks}
            shelfBooks={books}
            circleFeed={circleFeed}
            onRequireLogin={() => setAuthModalOpen(true)}
            onRefreshLobby={async () => {
              await refreshOnlineFeeds();
              notify("共读与书友圈已刷新");
            }}
            onEnrollBook={async (bookId) => {
              await port.enrollCoReadingBook(bookId);
              await Promise.all([refreshAllLocal(), refreshOnlineFeeds()]);
              notify("报名成功，已同步至书架", "success");
            }}
            onOpenCoReadingBook={(coId) => {
              const found = books.find((b) => b.coReadingBookId === coId || b.id === coId);
              if (found) void openBook(found);
              else notify("请先下载离线内容后打开");
            }}
            onDownloadOffline={async (bookId) => {
              await port.downloadCoReadingOffline(bookId);
              await Promise.all([refreshAllLocal(), refreshOnlineFeeds()]);
              notify("整本已离线缓存", "success");
            }}
            onLoadMatrix={(bookId) => port.listCoReadingMatrix(bookId)}
            onLoadEssays={(bookId) => port.listCoReadingEssays(bookId)}
            onSaveEssay={(input) => port.saveCoReadingEssay(input)}
            onPublishExcerpt={async (input) => {
              await port.publishCircleExcerpt(input);
              setCircleFeed(await port.listCircleFeed("all"));
              notify("已发布至书友圈", "success");
            }}
            onPublishBookList={async (input) => {
              await port.publishCircleBookList(input);
              setCircleFeed(await port.listCircleFeed("all"));
              notify("书单已发布", "success");
            }}
            onToggleCircleLike={async (entryId) => {
              await port.toggleCircleLike(entryId);
              setCircleFeed(await port.listCircleFeed("all"));
            }}
            onReplyCircleEntry={async (entryId, body) => {
              await port.replyCircleEntry(entryId, body);
              setCircleFeed(await port.listCircleFeed("all"));
            }}
            initialComposerQuote={circleDraftQuote}
            onClearInitialComposerQuote={() => setCircleDraftQuote(null)}
          />
        ) : activeTab === "powlshaw" ? (
          <PowlshawSpaceView
            isLoggedIn={Boolean(session?.authenticated)}
            isOffline={isOffline}
            isDark={isDark}
            readerPrefs={typography}
            bulletins={bulletins}
            salonPosts={salonPosts}
            libraryEditions={libraryEditions}
            libraryWorks={libraryWorks}
            onRequireLogin={() => setAuthModalOpen(true)}
            onSelectSalonKind={async (kind) => {
              const items = await port.listSalonPosts(kind).catch(() => []);
              setSalonPosts(items);
            }}
            onPublishSalonNote={async (input) => {
              const created = await port.publishSalonNote(input);
              setSalonPosts((prev) => [created, ...prev]);
              notify(created.pendingSync ? "随笔已存入离线待发队列" : "展厅随笔已发布", "success");
            }}
            onReplySalonPost={async (postId, body) => {
              await port.replySalonPost(postId, body);
              notify("回应已发送", "success");
            }}
            onSelectLibraryEdition={async (editionSlug, query) => {
              setLibraryWorks(await port.listLibraryWorks(editionSlug, query).catch(() => []));
            }}
            onLoadLibraryWork={(slug) => port.loadLibraryWork(slug)}
            onRefresh={refreshOnlineFeeds}
            initialNoteDraft={salonDraftText}
            onClearInitialNoteDraft={() => setSalonDraftText(null)}
          />
        ) : (
          <ProfileDashboardView
            session={session}
            isDark={isDark}
            appearance={appearance}
            stats={stats}
            books={books}
            marks={marks}
            inbox={inbox}
            byos={byos}
            storage={storage}
            appLock={appLock}
            watchRoots={watchRoots}
            devices={devices}
            onToggleDark={toggleDarkQuick}
            onUpdateAppearance={(patch) => {
              const next = { ...appearance, ...patch };
              setAppearance(next);
              void port.saveAppearancePrefs(next);
            }}
            onOpenLogin={() => setAuthModalOpen(true)}
            onLogout={async () => {
              await port.logout();
              setSession(null);
              await refreshAllLocal();
            }}
            onUpdateProfile={async (patch) => {
              const updated = await port.updateProfile(patch);
              setSession(updated);
            }}
            onChangePassword={(input) => port.changePassword(input)}
            onRefreshDevices={async () => setDevices(await port.listDevices())}
            onRevokeDevice={async (id) => {
              await port.revokeDevice(id);
              setDevices(await port.listDevices());
            }}
            onMarkAllInboxRead={async () => {
              await port.markAllInboxRead();
              setInbox((prev) => prev.map((m) => ({ ...m, read: true })));
            }}
            onUpdateMark={async (mark, patch) => {
              await port.upsertMark({ ...mark, ...patch });
              setMarks(await port.listMarks());
            }}
            onDeleteMark={async (markId) => {
              await port.deleteMark(markId);
              setMarks(await port.listMarks());
            }}
            onConfigureByos={async (input) => {
              setByos(await port.configureByos(input));
            }}
            onTriggerByosSync={async () => {
              setByos(await port.triggerByosSync());
              await refreshAllLocal();
              notify("云盘同步完成", "success");
            }}
            onResolveConflict={async (id, res) => {
              setByos(await port.resolveByosConflict(id, res));
              notify("冲突已安全处理", "success");
            }}
            onDisconnectByos={async () => {
              setByos(await port.disconnectByos());
              notify("已断开云盘连接");
            }}
            onExportBackup={async (inc) => {
              const out = await port.exportLocalBackup(inc);
              notify(`已导出 ${out.filename}`, "success");
            }}
            onClearCache={async () => {
              setStorage(await port.clearCache());
            }}
            onSaveAppLock={async (cfg, pin) => {
              setAppLock(await port.saveAppLockConfig(cfg, pin));
            }}
            onAddWatchRoot={async () => {
              const added = await port.addWatchRoot();
              if (added) {
                setWatchRoots(await port.listWatchRoots());
                await refreshAllLocal();
              }
            }}
            onRemoveWatchRoot={async (id) => {
              await port.removeWatchRoot(id);
              setWatchRoots(await port.listWatchRoots());
            }}
            onNotify={notify}
          />
        )}
      </AppShell>

      {/* Unified Immersive Reader Overlay */}
      {activeBook ? (
        <UnifiedReaderView
          book={activeBook}
          chapters={openChapters}
          marks={marks.filter((m) => m.bookId === activeBook.id)}
          bookmarks={openBookmarks}
          coReadingBubbles={openBubbles}
          isDark={isDark}
          isLoggedIn={Boolean(session?.authenticated)}
          prefs={typography}
          onToggleDark={toggleDarkQuick}
          onUpdatePrefs={(patch) => {
            const next = { ...typography, ...patch };
            setTypography(next);
            void port.saveTypographyPrefs(next);
          }}
          onToggleHideAnnotations={async (hide) => {
            await port.setBookHideAnnotations(activeBook.id, hide);
            setBooks((prev) =>
              prev.map((b) => (b.id === activeBook.id ? { ...b, hideAnnotations: hide } : b)),
            );
          }}
          onSaveProgress={(params) => {
            void port.saveReadingProgress({ bookId: activeBook.id, ...params }).then(() => {
              void refreshAllLocal();
            });
          }}
          onUpsertMark={async (mark) => {
            const saved = await port.upsertMark(mark);
            setMarks(await port.listMarks());
            return saved;
          }}
          onDeleteMark={async (markId) => {
            await port.deleteMark(markId);
            setMarks(await port.listMarks());
          }}
          onToggleBookmark={async (input) => {
            const added = await port.toggleBookmark({ bookId: activeBook.id, ...input });
            setOpenBookmarks(await port.listBookmarks(activeBook.id));
            return added;
          }}
          onSearchBook={(query) => port.searchFullText(query, activeBook.id)}
          onOpenSystemLookup={(term) => port.openSystemDictionary(term)}
          onUpdateBookMemo={async (memo) => {
            await port.updateBookMetadata(activeBook.id, { bookMemo: memo });
            await refreshAllLocal();
          }}
          onCreateCoReadingBubble={async (input) => {
            await port.createCoReadingBubble({
              bookId: activeBook.coReadingBookId ?? activeBook.id,
              ...input,
            });
            setOpenBubbles(
              await port.listCoReadingBubbles(
                activeBook.coReadingBookId ?? activeBook.id,
                input.chapterIndex,
              ),
            );
          }}
          onReplyCoReadingBubble={async (bubbleId, body) => {
            await port.replyCoReadingBubble(bubbleId, body);
            setOpenBubbles(
              await port.listCoReadingBubbles(
                activeBook.coReadingBookId ?? activeBook.id,
                activeBook.currentChapterIndex,
              ),
            );
          }}
          onToggleBubbleLike={async (bubbleId) => {
            await port.toggleBubbleLike(bubbleId);
            setOpenBubbles(
              await port.listCoReadingBubbles(
                activeBook.coReadingBookId ?? activeBook.id,
                activeBook.currentChapterIndex,
              ),
            );
          }}
          onShareExcerptToCircle={(quote) => {
            setCircleDraftQuote({
              quote,
              bookTitle: activeBook.title,
              bookAuthor: activeBook.author,
            });
            setOpenBookId(null);
            setActiveTab("coreading");
          }}
          onSendExcerptToSalon={(quote) => {
            setSalonDraftText(`> ${quote}\n\n—— 摘自《${activeBook.title}》\n\n`);
            setOpenBookId(null);
            setActiveTab("powlshaw");
          }}
          onChromeSync={syncSystemChrome}
          onNotify={notify}
          onClose={() => {
            setOpenBookId(null);
            void refreshAllLocal();
          }}
        />
      ) : null}

      {/* Native Auth Modal, Global FTS5 Search, App Lock Curtain & Toasts */}
      <NativeAuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onLogin={async (input) => {
          const user = await port.loginNative(input);
          setSession(user);
          await Promise.all([refreshAllLocal(), refreshOnlineFeeds()]);
          notify(`欢迎回来，${user.displayName}`, "success");
        }}
        onRegister={async (input) => {
          const user = await port.registerNative(input);
          setSession(user);
          await Promise.all([refreshAllLocal(), refreshOnlineFeeds()]);
          notify(`注册成功，欢迎加入破晓`, "success");
        }}
      />

      <GlobalSearchDialog
        open={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        onSearch={(q) => port.searchFullText(q)}
        onOpenHit={(hit) => {
          const target = books.find((b) => b.id === hit.bookId);
          if (target) {
            void openBook({ ...target, currentChapterIndex: hit.chapterIndex });
          }
        }}
      />

      <PrivacyLockCurtain
        locked={isAppLocked}
        privacyMaskOnly={!isAppLocked && backgroundMaskActive}
        onVerifyPin={(pin) => port.verifyAppLockPin(pin)}
        onUnlocked={() => setIsAppLocked(false)}
      />

      <ToastViewport
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </>
  );
}
