import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  AppShell,
  CoReadingWishSource,
  PowlshawWishSource,
  ShellWishDrawer,
  type PrimaryTab,
} from "@/components/layout/AppShell";
import { ToastViewport, type ToastItem } from "@/components/primitives";
import { BookshelfView } from "@/features/bookshelf/BookshelfView";
import type { CoReadingViewProps } from "@/features/coreading/CoReadingView";
import type { PowlshawSpaceViewProps } from "@/features/powlshaw/PowlshawSpaceView";
import type { ProfileDashboardViewProps } from "@/features/profile/ProfileDashboardView";
import { autoSyncKey, readAutoSyncOnLaunch } from "@/features/profile/cloudPresets";
import { WishProvider } from "@/features/wishlist/WishProvider";
import { ProgressQueue } from "@/reader/reading-progress";
import { BookWindow } from "@/reader/book-window";
import { useAppCommands, type OpenTarget } from "@/lib/useAppCommands";
import { useBookTypography } from "@/lib/useBookTypography";
import { useWishList } from "@/lib/useWishList";
import type { UnifiedReaderViewProps } from "@/reader/UnifiedReaderView";
import type { TypographyPage } from "@/reader/ReaderTypographyDrawer";
import { deriveEffectiveTheme, resolveShellSurfaceHex } from "@/lib/v3-tokens";
import {
  DEFAULT_APPEARANCE_PREFS,
  DEFAULT_TYPOGRAPHY_PREFS,
  bindNativeBackBridge,
  getClientPort,
  onImportFailures,
  supportsSystemLookup,
  isTauriRuntime,
  useBackHandler,
} from "@/ports/client-port";
import type {
  AppLockConfig,
  AppUpdateInfo,
  AppearancePrefs,
  ByosStatus,
  CircleFeedEntry,
  CoReadingBookSummary,
  CoReadingBubbleItem,
  CustomReadingFont,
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
  RevocationEvent,
  SalonPostItem,
  ShelfBook,
  ShelfGroup,
  StorageUsageBreakdown,
  TxtEncoding,
  UserSession,
  WatchRootItem,
} from "@/ports/types";

// The auth module also exports the palette. Keep every runtime import of it on demand.
const loadOverlays = () => import("@/features/auth/AuthAndGlobalOverlays");
const GlobalSearchDialog = lazy(() =>
  loadOverlays().then((m) => ({ default: m.GlobalSearchDialog })),
);
const NativeAuthModal = lazy(() => loadOverlays().then((m) => ({ default: m.NativeAuthModal })));
const PrivacyLockCurtain = lazy(() =>
  loadOverlays().then((m) => ({ default: m.PrivacyLockCurtain })),
);
const AllNotesSheet = lazy(() =>
  import("@/features/profile/AllNotesSheet").then((m) => ({ default: m.AllNotesSheet })),
);
const PaperSwitcher = lazy(async () => {
  const { ReaderTypographyDrawer, readingFonts } = await import("@/reader/ReaderTypographyDrawer");
  return {
    default: function PaperSwitcher({
      reader,
      onClose,
    }: {
      reader: UnifiedReaderViewProps;
      onClose: () => void;
    }) {
      const [page, setPage] = useState<TypographyPage>("main");
      const fonts = readingFonts(reader.customFonts);
      const close = () => (page === "main" ? onClose() : setPage("main"));
      useBackHandler(true, close);
      return (
        <ReaderTypographyDrawer
          reader={reader}
          fonts={fonts}
          activeFont={fonts.find((font) => font.key === reader.prefs.fontKey) ?? fonts[0]!}
          page={page}
          setPage={setPage}
          direction={null}
          setDirection={() => {}}
          close={close}
        />
      );
    },
  };
});

const LazyCoReadingView = lazy(() =>
  import("@/features/coreading/CoReadingView").then(({ CoReadingView }) => ({
    default: CoReadingView,
  })),
);
const LazyPowlshawSpaceView = lazy(() =>
  import("@/features/powlshaw/PowlshawSpaceView").then(({ PowlshawSpaceView }) => ({
    default: PowlshawSpaceView,
  })),
);
const LazyProfileDashboardView = lazy(() =>
  import("@/features/profile/ProfileDashboardView").then(({ ProfileDashboardView }) => ({
    default: ProfileDashboardView,
  })),
);
const LazyUnifiedReaderView = lazy(() =>
  import("@/reader/UnifiedReaderView").then(({ UnifiedReaderView }) => ({
    default: UnifiedReaderView,
  })),
);

function ClientSurfaceFallback() {
  return <div className="min-h-[calc(100dvh-var(--ps-bottom-nav-h))] w-full" aria-hidden="true" />;
}

function ReaderSurfaceFallback() {
  return <div className="fixed inset-0 z-40 min-h-dvh bg-[var(--bg-page)]" aria-hidden="true" />;
}

type SalonKind = SalonPostItem["kind"];
const ignoredVersionKey = "ps_v3_ignored_update_version";

function importErrorMessage(error: unknown, fallback: string) {
  const code =
    typeof error === "object" && error && "code" in error
      ? error.code
      : error instanceof Error
        ? error.message
        : error;
  switch (code) {
    case "import_unsupported_format":
      return "无法读取这本书，请检查文件格式或换一个文件";
    case "import_file_too_large":
      return "文件过大，请选择不超过 512 MB 的书籍";
    case "import_permission_denied":
      return "无法访问文件，请授予读取权限后重试";
    case "import_empty_file":
      return "文件为空，请重新选择";
    case "import_file_not_found":
      return "找不到文件，请重新选择";
    case "import_duplicate":
      return "这本书已在书架中";
    case "native_required":
      return "请在破晓客户端中导入";
    default:
      return fallback;
  }
}

// Older native clients only send the local id and the server reference.
const salonKinds = ["folio", "note", "thread"] as const;
const readingKey = (id: string) => `coreading:${id}`;

// The composer stores one map of account drafts per book. Keep quote as an
// empty string so its schema check still accepts the author's remaining prose.
function clearEssayQuotes(aliases: ReadonlySet<string>) {
  let failed = false;
  for (const id of aliases) {
    const key = `ps:v3:essay-draft:${id}`;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const drafts: unknown = JSON.parse(raw);
      if (!drafts || typeof drafts !== "object" || Array.isArray(drafts)) continue;
      let changed = false;
      for (const draft of Object.values(drafts)) {
        if (!draft || typeof draft !== "object") continue;
        if (draft.quote) {
          draft.quote = "";
          changed = true;
        }
        if (typeof draft.body === "string") {
          const body = draft.body
            .split("\n")
            .filter((line: string) => !/^\s*[>＞]/u.test(line))
            .join("\n");
          if (body !== draft.body) {
            draft.body = body;
            changed = true;
          }
        }
      }
      if (changed) localStorage.setItem(key, JSON.stringify(drafts));
    } catch {
      failed = true;
    }
  }
  return !failed;
}

function isWithdrawn(book: ShelfBook, denied: ReadonlySet<string>) {
  return (
    book.origin === "coreading" &&
    (book.coReadingTakenDown ||
      [book.id, book.coReadingBookId, book.coReadingSlug].some(
        (id) => id && denied.has(readingKey(id)),
      ))
  );
}

const emptyStats: ReadingStatsSummary = {
  totalMinutes: 0,
  monthActiveDays: 0,
  finishedCount: 0,
  notesCount: 0,
  days: [],
};

async function requireRefresh(result: Promise<boolean>) {
  if (!(await result)) throw new Error("刷新失败，请重试");
}

function withSyncPreference(status: ByosStatus) {
  return {
    ...status,
    autoSyncOnLaunch: readAutoSyncOnLaunch(status.autoSyncOnLaunch ?? true),
  };
}

async function readSetting<T>(
  state: { readGeneration: number; chain: Promise<void> },
  load: () => Promise<T>,
  commit: (value: T) => void,
) {
  const generation = ++state.readGeneration;
  // A read issued during a save must see the persisted result of that save.
  await state.chain;
  if (generation !== state.readGeneration) return;
  try {
    const value = await load();
    if (generation === state.readGeneration) commit(value);
  } catch (error) {
    if (generation === state.readGeneration) throw error;
  }
}

export function App() {
  const port = useMemo(() => getClientPort(), []);
  const chromeRevRef = useRef(0);
  const chromeStateRef = useRef({
    surfaceHex: "",
    isDarkIcons: true,
    hideStatusBar: false,
  });
  const volumeTurnBlockedRef = useRef(false);
  const typographySaveRef = useRef({ sequence: 0, readGeneration: 0, chain: Promise.resolve() });
  const appearanceSaveRef = useRef({ sequence: 0, readGeneration: 0, chain: Promise.resolve() });
  const appLockSaveRef = useRef({ readGeneration: 0, chain: Promise.resolve() });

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
  // Undefined means the native partition is still unknown. Null is a verified guest.
  const currentSession = useRef<UserSession | null | undefined>(undefined);
  const sessionRequest = useRef(0);
  const changingSession = useRef(false);
  const [sessionIssue, setSessionIssue] = useState<"logout" | "session" | null>(null);
  const accountGeneration = useRef(0);
  const [accountVersion, setAccountVersion] = useState(0);
  const [overlayVersion, setOverlayVersion] = useState(0);
  const overlayGeneration = useRef(0);
  const deniedBooks = useRef(new Set<string>());
  const deniedLocalIds = useRef(new Set<string>());
  const denials = useRef(
    new Map<string, { aliases: Set<string>; keys: Set<string>; takenDown: boolean }>(),
  );
  const requests = useRef(new Map<string, symbol>());
  const [devices, setDevices] = useState<readonly DeviceSessionInfo[]>([]);
  const [lobbyBooks, setLobbyBooks] = useState<readonly CoReadingBookSummary[]>([]);
  const [circleFeed, setCircleFeed] = useState<readonly CircleFeedEntry[]>([]);
  const [bulletins, setBulletins] = useState<readonly PowlshawBulletinItem[]>([]);
  const [salonByKind, setSalonByKind] = useState<Record<SalonKind, readonly SalonPostItem[]>>({
    folio: [],
    note: [],
    thread: [],
  });
  const [salonLoadingByKind, setSalonLoadingByKind] = useState<Record<SalonKind, boolean>>({
    folio: false,
    note: false,
    thread: false,
  });
  const [salonErrorByKind, setSalonErrorByKind] = useState<Record<SalonKind, string | null>>({
    folio: null,
    note: null,
    thread: null,
  });
  const salonGeneration = useRef({ folio: 0, note: 0, thread: 0 });
  const salonPages = useRef({ folio: 1, note: 1, thread: 1 });
  const [salonHasMore, setSalonHasMore] = useState<Partial<Record<SalonKind, boolean>>>({});
  const circlePages = useRef(1);
  const [circleHasMore, setCircleHasMore] = useState(false);
  const libraryQuery = useRef<Parameters<typeof port.listLibraryWorks>>([]);
  const [libraryEditions, setLibraryEditions] = useState<readonly LibraryEventEdition[]>([]);
  const [libraryWorks, setLibraryWorks] = useState<readonly LibraryWorkSummary[]>([]);
  const [inbox, setInbox] = useState<readonly InboxMessage[]>([]);
  const [stats, setStats] = useState<ReadingStatsSummary>(emptyStats);
  const [byos, setByos] = useState<ByosStatus>({
    connected: false,
    provider: null,
    endpointLabel: "",
    syncBookFiles: false,
    autoSyncOnLaunch: true,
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
  const [appLockLoaded, setAppLockLoaded] = useState<"pending" | "ready" | "error">("pending");
  const [appLock, setAppLock] = useState<AppLockConfig>({
    enabled: false,
    hasPin: false,
    biometricEnabled: false,
    idleLockSeconds: 300,
    privacyMaskOnBackground: false,
    hideTitleInShortcuts: false,
  });
  const [watchRoots, setWatchRoots] = useState<readonly WatchRootItem[]>([]);
  const [customFonts, setCustomFonts] = useState<readonly CustomReadingFont[]>([]);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [ignoredUpdateVersion, setIgnoredUpdateVersion] = useState(() => {
    try {
      return localStorage.getItem(ignoredVersionKey);
    } catch {
      return null;
    }
  });
  const updateGeneration = useRef(0);

  // Active reader state
  const [openBookId, setOpenBookId] = useState<string | null>(null);
  const [openTarget, setOpenTarget] = useState<(OpenTarget & { key: number }) | null>(null);
  const [progressWrites] = useState(() => new ProgressQueue());
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!openBookId && opener.current) {
      const previous = opener.current;
      opener.current = null;
      if (previous.isConnected && document.activeElement === document.body)
        previous.focus({ preventScroll: true });
    }
  }, [openBookId]);
  const mountedReaderId = useRef<string | null>(null);
  const openGeneration = useRef(0);
  const txtReloadSequence = useRef(0);
  const pendingBook = useRef<ShelfBook | null>(null);
  const cancelPendingOpen = useCallback(() => {
    ++openGeneration.current;
    pendingBook.current = null;
  }, []);
  const reader = useRef<{ book: ShelfBook; chapterIndex: number; window: BookWindow } | null>(null);
  const [openChapters, setOpenChapters] = useState<readonly ReaderChapter[]>([]);
  const [openBookmarks, setOpenBookmarks] = useState<readonly ReaderBookmark[]>([]);
  const [openBubbles, setOpenBubbles] = useState<readonly CoReadingBubbleItem[]>([]);

  // Overlays & cross-tab handoffs
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const searchRequest = useRef(0);
  const searchHitBooks = useRef(new Set<string>());
  const [searchVersion, setSearchVersion] = useState(0);
  const [paperOpen, setPaperOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [importingNote, setImportingNote] = useState<string | null>(null);
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const [isAppLocked, setIsAppLocked] = useState(false);
  const lockEvents = useRef(Promise.resolve());
  const changeLockState = useCallback(
    (state: "hidden" | "visible" | "idle") => {
      lockEvents.current = lockEvents.current
        .then(async () => {
          if (await port.setAppLockState(state)) setIsAppLocked(true);
        })
        .catch(() => {
          setIsAppLocked(true);
        });
    },
    [port],
  );
  const loadAppLock = useCallback(async () => {
    const generation = ++appLockSaveRef.current.readGeneration;
    setAppLockLoaded("pending");
    try {
      const config = await port.getAppLockConfig();
      if (generation !== appLockSaveRef.current.readGeneration) return;
      if (
        typeof config.enabled !== "boolean" ||
        typeof config.hasPin !== "boolean" ||
        (config.enabled && !config.hasPin)
      ) {
        throw new Error("应用锁设置不完整");
      }
      setAppLock(config);
      setIsAppLocked(config.enabled && config.hasPin);
      setAppLockLoaded("ready");
    } catch {
      if (generation === appLockSaveRef.current.readGeneration) setAppLockLoaded("error");
    }
  }, [port]);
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

  const { loadBookTypography, clearBookTypography, ...bookType } = useBookTypography(
    port,
    typography,
    customFonts,
    accountGeneration,
    deniedLocalIds,
    notify,
  );
  const posts = useMemo(() => Object.values(salonByKind).flat(), [salonByKind]);
  const wishes = useWishList(port, accountGeneration, changingSession, deniedBooks, notify, {
    lobby: lobbyBooks,
    shelf: books,
    feed: circleFeed,
    posts,
    works: libraryWorks,
  });
  const { resetAccount: resetWishAccount, resetOverlays: resetWishes } = wishes;

  const offerRetry = useCallback((id: string, message: string, retry: () => void) => {
    const toast: ToastItem = {
      id,
      message,
      tone: "error",
      actionLabel: "重试",
      onAction: retry,
    };
    setToasts((prev) => [...prev.filter((item) => item.id !== id).slice(-2), toast]);
    window.setTimeout(() => setToasts((prev) => prev.filter((item) => item !== toast)), 12000);
  }, []);

  // A failed read keeps the last good value. Its retry never replays a write.
  const read = useCallback(
    async function load<T>(
      id: string,
      message: string,
      fetchValue: () => Promise<T>,
      commit: (value: T) => void,
    ): Promise<boolean> {
      const request = Symbol(id);
      requests.current.set(id, request);
      const current = () => requests.current.get(id) === request;
      try {
        const value = await fetchValue();
        if (current()) {
          commit(value);
          setToasts((prev) =>
            prev.some((item) => item.id === id) ? prev.filter((item) => item.id !== id) : prev,
          );
        }
        return true;
      } catch {
        if (!current()) return true;
        offerRetry(id, message, () => {
          if (current()) void load(id, message, fetchValue, commit);
        });
        return false;
      }
    },
    [offerRetry],
  );

  const syncSystemChrome = useCallback(
    (
      surfaceHex: string,
      isDarkIcons: boolean,
      hideStatusBar: boolean,
      volumeTurnBlocked = volumeTurnBlockedRef.current,
    ) => {
      chromeRevRef.current += 1;
      chromeStateRef.current = { surfaceHex, isDarkIcons, hideStatusBar };
      volumeTurnBlockedRef.current = volumeTurnBlocked;
      const state = {
        ...chromeStateRef.current,
        volumeTurnBlocked,
        revision: chromeRevRef.current,
      };
      void port.applySystemChrome(state).catch(() => {});
    },
    [port],
  );

  const setReaderDrawerBlocking = useCallback(
    (blocked: boolean) => {
      const current = chromeStateRef.current;
      syncSystemChrome(
        current.surfaceHex || resolveShellSurfaceHex(appearance.interfacePaper, isDark),
        current.surfaceHex ? current.isDarkIcons : !isDark,
        current.hideStatusBar,
        blocked,
      );
    },
    [appearance.interfacePaper, isDark, syncSystemChrome],
  );

  // Bind Android 16 predictive-back bridge & root tab/modal unwind handlers
  useEffect(() => bindNativeBackBridge(), []);
  useBackHandler(activeTab !== "shelf", () => {
    if (pendingBook.current) cancelPendingOpen();
    setActiveTab("shelf");
  });
  useBackHandler(globalSearchOpen, () => setGlobalSearchOpen(false));
  useBackHandler(authModalOpen, () => setAuthModalOpen(false));
  useBackHandler(appLockLoaded !== "ready" || isAppLocked, () => {});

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

  // Listen for OS theme and background privacy changes.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onMq = (e: MediaQueryListEvent) => setSystemTheme(e.matches ? "dark" : "light");
    mq.addEventListener("change", onMq);

    const onVis = () => {
      if (appLock.enabled && appLock.hasPin)
        changeLockState(document.visibilityState === "hidden" ? "hidden" : "visible");
      if (document.visibilityState === "hidden" && appLock.privacyMaskOnBackground) {
        setBackgroundMaskActive(true);
      } else if (document.visibilityState === "visible") {
        setBackgroundMaskActive(false);
      }
    };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      mq.removeEventListener("change", onMq);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [appLock.privacyMaskOnBackground, appLock.enabled, appLock.hasPin, changeLockState]);

  useEffect(() => {
    const { enabled, hasPin, idleLockSeconds } = appLock;
    if (!enabled || !hasPin || isAppLocked || idleLockSeconds <= 0) return;
    const timeout = idleLockSeconds * 1000;
    let deadline = Date.now() + timeout;
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        setIsAppLocked(true);
        changeLockState("idle");
      } else timer = window.setTimeout(check, remaining);
    };
    const activity = () => {
      if (Date.now() >= deadline) check();
      else deadline = Date.now() + timeout;
    };
    const events = ["pointerdown", "keydown", "touchstart", "wheel"];
    for (const name of events)
      window.addEventListener(name, activity, { capture: true, passive: true });
    document.addEventListener("visibilitychange", check);
    check();
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, activity, true);
      document.removeEventListener("visibilitychange", check);
    };
  }, [appLock.enabled, appLock.hasPin, appLock.idleLockSeconds, isAppLocked, changeLockState]);

  const refreshShelf = useCallback(
    () =>
      read(
        "shelf",
        "书架刷新失败",
        () => port.listShelfBooks(),
        (items) => {
          const visible = items.filter(
            (book) =>
              book.origin === "local" ||
              (currentSession.current?.authenticated && !isWithdrawn(book, deniedBooks.current)),
          );
          setBooks(visible);
        },
      ),
    [port, read],
  );

  useEffect(() => {
    if (!isTauriRuntime() || appLockLoaded !== "ready" || isAppLocked) return;
    let disposed = false;
    const listen = import("@tauri-apps/api/event")
      .then((events) =>
        events.listen("ps-shelf-changed", () => {
          if (disposed) return;
          void refreshShelf();
          void port
            .listWatchRoots()
            .then((roots) => {
              if (!disposed) setWatchRoots(roots);
            })
            .catch(() => {});
        }),
      )
      .catch(() => undefined);
    return () => {
      disposed = true;
      void listen.then((unlisten) => unlisten?.());
    };
  }, [appLockLoaded, isAppLocked, port, refreshShelf]);

  const refreshGroups = useCallback(
    () => read("groups", "书架分组刷新失败", () => port.listShelfGroups(), setGroups),
    [port, read],
  );

  const refreshMarks = useCallback(() => {
    if (changingSession.current || currentSession.current === undefined)
      return Promise.resolve(false);
    return read(
      "marks",
      "笔记刷新失败",
      () => port.listMarks(),
      (items) => {
        setMarks(
          items.filter(
            (mark) =>
              mark.partition === "personal" ||
              !mark.bookId ||
              !deniedLocalIds.current.has(mark.bookId),
          ),
        );
      },
    );
  }, [port, read]);

  useEffect(() => {
    if (activeTab === "profile" && !openBookId && !isAppLocked && appLockLoaded === "ready") {
      void read("stats", "阅读统计刷新失败", () => port.getReadingStats(), setStats);
    }
  }, [activeTab, openBookId, isAppLocked, appLockLoaded, read, port]);

  const refreshPartition = useCallback(async () => {
    if (changingSession.current) return;
    // Native aggregates include the active account as well as personal books.
    if (currentSession.current === undefined) {
      await refreshShelf();
      return;
    }
    await Promise.all([
      refreshShelf(),
      refreshMarks(),
      read("stats", "阅读统计刷新失败", () => port.getReadingStats(), setStats),
      read("storage", "存储用量刷新失败", () => port.getStorageUsage(), setStorage),
    ]);
  }, [port, read, refreshMarks, refreshShelf]);

  const refreshAllLocal = useCallback(
    async function reloadLocal(launch = false): Promise<void> {
      // Local preferences and the lock must not wait for session verification.
      const results = await Promise.allSettled([
        readSetting(appearanceSaveRef.current, () => port.getAppearancePrefs(), setAppearance),
        readSetting(typographySaveRef.current, () => port.getTypographyPrefs(), setTypography),
        port.listShelfGroups().then(setGroups),
        launch
          ? undefined
          : readSetting(appLockSaveRef.current, () => port.getAppLockConfig(), setAppLock),
        port.listWatchRoots().then(setWatchRoots),
        port.listCustomFonts().then(setCustomFonts),
        launch ? undefined : refreshPartition(),
        launch
          ? undefined
          : read(
              "cloudStatus",
              "云盘状态读取失败",
              () => port.getByosStatus(),
              (value) => setByos(withSyncPreference(value)),
            ),
      ]);
      if (results.some((result) => result.status === "rejected")) {
        offerRetry("local", "部分本机设置读取失败", () => void reloadLocal(launch));
      }
    },
    [offerRetry, port, read, refreshPartition],
  );

  // 刷新时保留已展开的页，点赞或回应后列表不会缩回第一页。
  const refreshCircle = useCallback(
    (pages = circlePages.current) => {
      if (!currentSession.current?.authenticated || changingSession.current)
        return Promise.resolve(true);
      return read(
        "circle",
        "书友圈刷新失败",
        () => port.listCircleFeed("all", pages),
        ({ items, hasMore }) => {
          circlePages.current = pages;
          setCircleHasMore(hasMore);
          setCircleFeed(
            items.filter(
              (entry) =>
                !entry.coReadingSlug || !deniedBooks.current.has(readingKey(entry.coReadingSlug)),
            ),
          );
        },
      );
    },
    [port, read],
  );

  const refreshLobby = useCallback(async () => {
    if (changingSession.current) return false;
    const results = await Promise.all([
      read(
        "lobby",
        "共读室刷新失败",
        () => port.listCoReadingLobby(),
        (items) => {
          const denied = deniedBooks.current;
          setLobbyBooks(
            items.filter(
              (book) =>
                book.status !== "taken_down" &&
                !denied.has(readingKey(book.id)) &&
                !denied.has(readingKey(book.slug)),
            ),
          );
        },
      ),
      refreshCircle(),
    ]);
    return results.every(Boolean);
  }, [port, read, refreshCircle]);

  const refreshLibrary = useCallback(
    () =>
      read(
        "works",
        "文库作品刷新失败",
        () => port.listLibraryWorks(...libraryQuery.current),
        setLibraryWorks,
      ),
    [port, read],
  );

  const loadSalon = useCallback(
    async (kind: SalonKind, refreshSpace = false, pages = salonPages.current[kind]) => {
      if (changingSession.current) return false;
      const generation = ++salonGeneration.current[kind];
      setSalonLoadingByKind((prev) => ({ ...prev, [kind]: true }));
      setSalonErrorByKind((prev) => ({ ...prev, [kind]: null }));
      const posts = port
        .listSalonPosts(kind, undefined, pages)
        .then(
          ({ items, hasMore }) => {
            if (generation === salonGeneration.current[kind]) {
              salonPages.current[kind] = pages;
              setSalonHasMore((prev) => ({ ...prev, [kind]: hasMore }));
              setSalonByKind((prev) => ({ ...prev, [kind]: items }));
            }
            return true;
          },
          () => {
            if (generation !== salonGeneration.current[kind]) return true;
            setSalonErrorByKind((prev) => ({
              ...prev,
              [kind]: "展厅刷新失败 · 重试",
            }));
            return false;
          },
        )
        .finally(() => {
          if (generation === salonGeneration.current[kind]) {
            setSalonLoadingByKind((prev) => ({ ...prev, [kind]: false }));
          }
        });
      if (!refreshSpace) return posts;
      const results = await Promise.all([
        posts,
        read("bulletins", "公告刷新失败", () => port.listBulletins(), setBulletins),
        read("editions", "文库期次刷新失败", () => port.listLibraryEditions(), setLibraryEditions),
        refreshLibrary(),
      ]);
      return results.every(Boolean);
    },
    [port, read, refreshLibrary],
  );

  const refreshOnlineFeeds = useCallback(async () => {
    if (changingSession.current) return;
    await Promise.all([
      refreshLobby(),
      loadSalon("folio", true),
      currentSession.current?.authenticated
        ? read("inbox", "消息刷新失败", () => port.listInbox(), setInbox)
        : undefined,
    ]);
  }, [loadSalon, port, read, refreshLobby]);

  const refreshDevices = useCallback(() => {
    if (!currentSession.current?.authenticated || changingSession.current)
      return Promise.resolve(false);
    return read("devices", "设备列表刷新失败", () => port.listDevices(), setDevices);
  }, [port, read]);

  const checkUpdate = useCallback(
    async (fresh: boolean) => {
      const generation = ++updateGeneration.current;
      const info = await port.checkForAppUpdate(fresh);
      if (generation === updateGeneration.current) setUpdateInfo(info);
      return info;
    },
    [port],
  );

  const closeReader = useCallback(
    (keepPendingOpen = false) => {
      if (!keepPendingOpen) cancelPendingOpen();
      ++txtReloadSequence.current;
      requests.current.delete("bubbles");
      requests.current.delete("bookmarks");
      setToasts((prev) => prev.filter((item) => item.id !== "bubbles" && item.id !== "bookmarks"));
      reader.current?.window.close();
      reader.current = null;
      mountedReaderId.current = null;
      clearBookTypography();
      setPaperOpen(false);
      setOpenBookId(null);
      setOpenTarget(null);
      setOpenChapters([]);
      setOpenBookmarks([]);
      setOpenBubbles([]);
    },
    [cancelPendingOpen, clearBookTypography],
  );

  const resetOverlays = useCallback(() => {
    setOverlayVersion(++overlayGeneration.current);
    setGlobalSearchOpen(false);
    setPaperOpen(false);
    setNotesOpen(false);
    resetWishes();
    setCircleDraftQuote(null);
    setSalonDraftText(null);
  }, [resetWishes]);

  const applySession = useCallback(
    (next: UserSession | null, forceReset = false) => {
      const previous = currentSession.current;
      const changed =
        forceReset ||
        previous?.accountScope !== next?.accountScope ||
        previous?.userId !== next?.userId ||
        previous?.authenticated !== next?.authenticated;
      currentSession.current = next;
      setSession(next);
      setSessionIssue(null);
      if (!changed) return false;

      setAccountVersion(++accountGeneration.current);
      requests.current.clear();
      resetOverlays();
      for (const [ref, denial] of denials.current) {
        if (!denial.takenDown) denials.current.delete(ref);
      }
      resetWishAccount(!!next?.authenticated);
      if (reader.current || pendingBook.current) closeReader();
      setBooks((prev) => prev.filter((book) => book.origin === "local"));
      setMarks([]);
      setStats(emptyStats);
      setStorage((prev) => ({
        ...prev,
        coReadingCacheBytes: 0,
        coverThumbnailsBytes: 0,
        ftsIndexBytes: 0,
      }));
      setDevices([]);
      setInbox([]);
      setLobbyBooks([]);
      setCircleFeed([]);
      circlePages.current = 1;
      setCircleHasMore(false);
      setBulletins([]);
      setLibraryEditions([]);
      setLibraryWorks([]);
      libraryQuery.current = [];
      for (const kind of salonKinds) ++salonGeneration.current[kind];
      setSalonByKind({ folio: [], note: [], thread: [] });
      salonPages.current = { folio: 1, note: 1, thread: 1 };
      setSalonHasMore({});
      setSalonLoadingByKind({ folio: false, note: false, thread: false });
      setSalonErrorByKind({ folio: null, note: null, thread: null });
      setToasts((prev) =>
        prev.filter((item) => ["cloud", "sync", "local", "revocation"].includes(item.id)),
      );
      return true;
    },
    [closeReader, resetOverlays, resetWishAccount],
  );

  const refreshAccount = useCallback(() => {
    void refreshPartition();
    void refreshOnlineFeeds();
  }, [refreshOnlineFeeds, refreshPartition]);

  const verifySession = useCallback(
    async (reload: boolean, localReady = false): Promise<UserSession | null> => {
      if (changingSession.current) return null;
      const request = ++sessionRequest.current;
      try {
        const user = await port.getSession();
        if (request !== sessionRequest.current) return null;
        const firstResolution = currentSession.current === undefined;
        const expired = currentSession.current?.authenticated && !user?.authenticated;
        const changed = applySession(user);
        if (expired) notify("登录已失效，请重新登录", "error");
        if (firstResolution || changed || reload) refreshAccount();
        else if (localReady) void refreshOnlineFeeds();
        return user;
      } catch (error) {
        if (request !== sessionRequest.current) return null;
        const code = error instanceof Error ? error.message : error;
        void loadOverlays().then(
          ({ formatClientAuthError }) => {
            if (request === sessionRequest.current) notify(formatClientAuthError(error), "error");
          },
          () => {
            if (request === sessionRequest.current) notify("暂时无法确认登录状态", "error");
          },
        );
        if (code === "unauthorized" || code === "session_expired" || code === "session_revoked") {
          applySession(null, true);
          refreshAccount();
          return null;
        }
        // A transient failure must not sign out a previously verified account.
        setSessionIssue("session");
        if (reload) refreshAccount();
        return null;
      }
    },
    [applySession, notify, port, refreshAccount, refreshOnlineFeeds],
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const subscription = import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<string>("ps-session-ended", ({ payload }) => {
          if (
            disposed ||
            changingSession.current ||
            payload !== currentSession.current?.accountScope
          )
            return;
          const gen = accountGeneration.current;
          void port
            .getCachedSession()
            .then((cached) => {
              if (
                disposed ||
                changingSession.current ||
                gen !== accountGeneration.current ||
                cached?.authenticated
              )
                return;
              ++sessionRequest.current;
              applySession(null, true);
              notify("登录已失效，请重新登录", "error");
              refreshAccount();
            })
            .catch(() => {
              if (!disposed) void verifySession(false);
            });
        }),
      )
      .catch(() => undefined);
    return () => {
      disposed = true;
      void subscription.then((off) => off?.());
    };
  }, [applySession, notify, port, refreshAccount, verifySession]);

  const onCheckSession = useCallback(() => verifySession(false), [verifySession]);

  async function authenticate(
    action: () => Promise<UserSession>,
    message: (user: UserSession) => string,
  ) {
    if (changingSession.current) throw new Error("账号切换中，请稍后重试");
    const request = ++sessionRequest.current;
    changingSession.current = true;
    try {
      const user = await action();
      if (request !== sessionRequest.current) return;
      applySession(user, true);
      notify(message(user), "success");
    } finally {
      if (request === sessionRequest.current) {
        changingSession.current = false;
        if (currentSession.current === undefined) void verifySession(true);
        else refreshAccount();
      }
    }
  }

  async function logout() {
    const request = ++sessionRequest.current;
    changingSession.current = true;
    // Native deactivation can succeed before secure storage cleanup fails.
    flushSync(() => applySession(null, true));
    try {
      await port.logout();
    } catch {
      setSessionIssue("logout");
      // Only resume guest reads if the native partition really was closed.
      const inactive = await port.getSession().then(
        (value) => !value?.authenticated,
        () => false,
      );
      if (inactive && request === sessionRequest.current) {
        changingSession.current = false;
        refreshAccount();
      }
      return;
    }
    changingSession.current = false;
    refreshAccount();
  }

  const syncCloud = useCallback(async () => {
    const generation = accountGeneration.current;
    try {
      const next = await port.triggerByosSync();
      if (generation !== accountGeneration.current || changingSession.current) return;
      requests.current.delete("cloudStatus");
      setByos(withSyncPreference(next));
      void refreshAllLocal();
      notify(next.conflicts.length ? "云盘同步完成，有冲突待处理" : "云盘同步完成", "success");
    } catch (error) {
      if (generation !== accountGeneration.current || changingSession.current) return;
      throw error;
    }
  }, [notify, port, refreshAllLocal]);

  const startCloud = useCallback(
    async function start() {
      try {
        const cloud = withSyncPreference(await port.getByosStatus());
        setByos(cloud);
        if (!cloud.connected || !cloud.autoSyncOnLaunch) return;
        if (!navigator.onLine) {
          offerRetry("sync", "当前离线，云盘尚未同步", () => void start());
          return;
        }
        try {
          await syncCloud();
        } catch {
          offerRetry("sync", "云盘自动同步失败", () => void start());
        }
      } catch {
        offerRetry("cloud", "云盘状态读取失败", () => void start());
      }
    },
    [offerRetry, port, syncCloud],
  );

  const lockRequested = useRef(false);
  useEffect(() => {
    if (lockRequested.current) return;
    lockRequested.current = true;
    void loadAppLock();
  }, [loadAppLock]);

  const started = useRef(false);
  useEffect(() => {
    if (appLockLoaded !== "ready" || isAppLocked || started.current) return;
    started.current = true;
    void refreshAllLocal(true);
    // The vault and the active partition are already checked on open. Start
    // offline reading immediately while the server refreshes the account.
    const expected = sessionRequest.current;
    void port
      .getCachedSession()
      .catch(() => null)
      .then((cached) => {
        if (changingSession.current || sessionRequest.current !== expected) return;
        applySession(cached);
        void refreshPartition();
        void verifySession(false, true);
      });
    void startCloud();
    void checkUpdate(false).catch(() => {});
  }, [
    appLockLoaded,
    isAppLocked,
    checkUpdate,
    refreshAllLocal,
    startCloud,
    verifySession,
    applySession,
    port,
    refreshPartition,
  ]);

  useEffect(() => {
    const onOnline = () => {
      setIsOffline(false);
      if (!started.current) return;
      // The lobby command also restarts native withdrawal reconciliation.
      refreshAccount();
      void verifySession(false);
    };
    const onOffline = () => setIsOffline(true);
    const onFocus = () => {
      if (navigator.onLine && currentSession.current?.authenticated) void verifySession(false);
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("focus", onFocus);
    };
  }, [refreshAccount, verifySession]);

  const refreshBubbles = useCallback(
    async (book: ShelfBook, chapterIndex?: number) => {
      const current = reader.current;
      if (!current || current.book.id !== book.id || book.origin !== "coreading") return;
      if (chapterIndex !== undefined && current.chapterIndex !== chapterIndex) {
        current.chapterIndex = chapterIndex;
        setOpenBubbles([]);
      }
      await read(
        "bubbles",
        "批注刷新失败",
        () => port.listCoReadingBubbles(book.coReadingBookId ?? book.id, current.chapterIndex),
        setOpenBubbles,
      );
    },
    [port, read],
  );

  const refreshBookmarks = useCallback(
    (id: string) =>
      read("bookmarks", "书签刷新失败", () => port.listBookmarks(id), setOpenBookmarks),
    [port, read],
  );

  const openBook = useCallback(
    async (book: ShelfBook, target?: OpenTarget) => {
      if (appLockLoaded !== "ready" || isAppLocked || backgroundMaskActive) return;
      if (accountGeneration.current !== accountVersion || changingSession.current) return;
      if (book.origin === "coreading" && overlayGeneration.current !== overlayVersion) return;
      if (book.origin === "coreading" && !currentSession.current?.authenticated) return;
      if (isWithdrawn(book, deniedBooks.current)) {
        notify("该共读书目已下架");
        return;
      }
      const key = ++openGeneration.current;
      const owner = accountGeneration.current;
      const current = () =>
        key === openGeneration.current &&
        owner === accountGeneration.current &&
        !changingSession.current &&
        !isWithdrawn(book, deniedBooks.current);
      ++txtReloadSequence.current;
      pendingBook.current = book;
      const point = book.currentLocator;
      if (!target && point) {
        target = {
          chapterIndex: point.chapterIndex,
          ...(point.chapterKey && { chapterKey: point.chapterKey }),
          paragraphIndex: point.paragraphIndex,
          startUtf16: point.offsetUtf16,
          resumed: true,
        };
      }
      const chapterIndex = target?.chapterIndex ?? book.currentChapterIndex;
      const view = new BookWindow(port, book.id);
      try {
        const [loaded, applyTypography] = await Promise.all([
          view.open({
            mode: "open",
            chapterIndex,
            ...(target?.chapterKey ? { chapterKey: target.chapterKey } : {}),
          }),
          loadBookTypography(book.id),
        ]);
        if (!loaded || !current() || pendingBook.current?.id !== book.id) return;
        applyTypography();
        mountedReaderId.current = null;
        if (!reader.current && document.activeElement instanceof HTMLElement)
          opener.current = document.activeElement;
        reader.current?.window.close();
        const chapters = view.chapters;
        const index =
          chapters.find((ch) => ch.key === target?.chapterKey)?.index ??
          chapters.find((ch) => ch.index === chapterIndex)?.index ??
          chapters[0]!.index;
        reader.current = { book, chapterIndex: index, window: view };
        requests.current.delete("bubbles");
        setOpenChapters(chapters);
        setOpenBookmarks([]);
        setOpenBubbles([]);
        setOpenTarget({ ...target, chapterIndex: index, key });
        setOpenBookId(book.id);
        void refreshBookmarks(book.id);
        void refreshBubbles(book);
      } catch {
        if (current()) notify("这本书暂时无法打开，请检查本地文件后重试", "error");
      } finally {
        if (reader.current?.window !== view) view.close();
        if (key === openGeneration.current) pendingBook.current = null;
      }
    },
    [
      accountVersion,
      appLockLoaded,
      isAppLocked,
      backgroundMaskActive,
      loadBookTypography,
      notify,
      overlayVersion,
      port,
      refreshBookmarks,
      refreshBubbles,
    ],
  );

  const activeBook = books.find((b) => b.id === openBookId) ?? null;

  async function reloadTxtEncoding(encoding: TxtEncoding) {
    const session = reader.current;
    if (!session || pendingBook.current || session.book.id !== openBookId) return;
    const id = session.book.id;
    const sequence = ++txtReloadSequence.current;
    const isCurrent = () =>
      sequence === txtReloadSequence.current &&
      !pendingBook.current &&
      reader.current === session &&
      session.book.id === id;
    try {
      const view = await port.reloadTxtEncoding(id, encoding);
      if (!isCurrent()) return;
      setBooks((prev) =>
        prev.map((book) =>
          book.id === id
            ? {
                ...book,
                txtEncoding: encoding,
                currentChapterTitle:
                  view.chapters[book.currentChapterIndex]?.title ?? book.currentChapterTitle,
              }
            : book,
        ),
      );
      setMarks((prev) => [...prev.filter((mark) => mark.bookId !== id), ...view.marks]);
      requests.current.delete("bookmarks");
      // Preserve the mounted reader's page, scroll position, history and time counter.
      session.window.close();
      setOpenChapters(view.chapters);
      setOpenBookmarks(view.bookmarks);
    } catch (error) {
      if (isCurrent()) throw error;
    }
  }
  const volumeEnabled = Boolean(
    activeBook &&
    typography.volumeKeyTurn &&
    !isAppLocked &&
    !backgroundMaskActive &&
    !globalSearchOpen &&
    !paperOpen &&
    !wishes.open &&
    !notesOpen &&
    !authModalOpen,
  );
  useEffect(() => {
    // LibraryWorkReader owns interception when no shelf reader is active.
    if (!volumeEnabled) return;
    void port.setVolumeTurn(true).catch(() => {});
    return () => {
      void port.setVolumeTurn(false).catch(() => {});
    };
  }, [port, volumeEnabled]);

  const [listenerVersion, setListenerVersion] = useState(0);
  const handleRevocation = useEffectEvent((payload: RevocationEvent) => {
    // Only native reconciliation can confirm a restore. It may no longer have
    // the local id or slug once the original shelf rows have been purged.
    const ref = payload.bookRef || payload.bookId;
    if (!ref) return;
    const previous = denials.current.get(ref);
    const aliases = new Set(previous?.aliases);
    const learn = (...ids: (string | null | undefined)[]) => {
      for (const id of ids) if (id) aliases.add(id);
    };
    learn(payload.bookId, payload.bookRef, payload.bookSlug);
    for (const book of lobbyBooks) {
      if (aliases.has(book.id) || aliases.has(book.slug)) learn(book.id, book.slug);
    }
    for (const book of books) {
      if (book.origin !== "coreading") continue;
      const ids = [book.id, book.coReadingBookId, book.coReadingSlug];
      if (ids.some((id) => id && aliases.has(id))) learn(...ids);
    }
    const denied = new Set(previous?.keys);
    for (const id of aliases) denied.add(readingKey(id));
    for (const entry of circleFeed) {
      if (entry.coReadingSlug && aliases.has(entry.coReadingSlug)) {
        denied.add(`booklist:${entry.id}`);
      }
    }

    if (payload.status === "restored") {
      denials.current.delete(ref);
      for (const key of denied) deniedBooks.current.delete(key);
      for (const id of aliases) deniedLocalIds.current.delete(id);
      wishes.restore(denied);
      if (started.current && !changingSession.current) {
        void refreshPartition();
        void refreshLobby();
        for (const kind of salonKinds) void loadSalon(kind);
      }
      return;
    }

    const takenDown = payload.status === "taken_down" || !!previous?.takenDown;
    // Reconciliation may repeat an event while cleanup retries.
    if (previous?.takenDown === takenDown && previous.keys.size === denied.size) return;
    const denial = { aliases, keys: denied, takenDown };
    denials.current.set(ref, denial);
    if (takenDown) {
      for (const key of denied) deniedBooks.current.add(key);
      for (const id of aliases) deniedLocalIds.current.add(id);
    }
    for (const id of ["shelf", "marks", "lobby", "circle"]) requests.current.delete(id);
    for (const kind of salonKinds) ++salonGeneration.current[kind];
    flushSync(() => {
      // Invalidate cached search results and outstanding community reads. Only an
      // account reset may remount the shell or discard unrelated local drafts.
      setOverlayVersion(++overlayGeneration.current);
      if (globalSearchOpen && [...aliases].some((id) => searchHitBooks.current.has(id))) {
        searchHitBooks.current.clear();
        setSearchVersion((version) => version + 1);
      }
      // Book-chapter quotes do not carry a book ref. Only the server can
      // re-authorize them. A failed refresh must leave the filtered cache.
      setSalonByKind((prev) => {
        const safe = (post: SalonPostItem) => !post.quoteText || !!post.sourceWork;
        return {
          folio: prev.folio.filter(safe),
          note: prev.note.filter(safe),
          thread: prev.thread.filter(safe),
        };
      });
      setSalonLoadingByKind({ folio: false, note: false, thread: false });
      setSalonErrorByKind({ folio: null, note: null, thread: null });
      wishes.prune(denied);
      const open = reader.current && isWithdrawn(reader.current.book, denied);
      const opening = pendingBook.current && isWithdrawn(pendingBook.current, denied);
      if (open || opening) {
        if (open) closeReader(!!pendingBook.current && !opening);
        else cancelPendingOpen();
        notify(
          payload.status === "taken_down"
            ? "该共读书目已因版权原因下架，个人笔记已保留"
            : "当前账号已无法阅读该书",
        );
      }
      setBooks((prev) => prev.filter((book) => !isWithdrawn(book, denied)));
      setMarks((prev) =>
        prev.filter(
          (mark) => mark.partition === "personal" || !mark.bookId || !aliases.has(mark.bookId),
        ),
      );
      setLobbyBooks((prev) =>
        prev.filter(
          (book) => !denied.has(readingKey(book.id)) && !denied.has(readingKey(book.slug)),
        ),
      );
      setCircleFeed((prev) =>
        prev.filter(
          (entry) =>
            !denied.has(`booklist:${entry.id}`) &&
            (!entry.coReadingSlug || !denied.has(readingKey(entry.coReadingSlug))),
        ),
      );
    });
    if (takenDown && !clearEssayQuotes(aliases)) {
      // A temporarily unavailable storage area should not require the reader
      // to catch a toast. Never retry against a later authorization.
      const retry = () => {
        if (denials.current.get(ref) !== denial || clearEssayQuotes(aliases)) return;
        offerRetry(`draft-${ref}`, "下架书目的长评引文清理失败", retry);
      };
      window.setTimeout(retry, 500);
    }
    if (started.current && !changingSession.current) {
      void refreshShelf();
      void refreshMarks();
      void refreshLobby();
      for (const kind of salonKinds) void loadSalon(kind);
    }
  });

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const subscription = import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<RevocationEvent>("ps-revocation", ({ payload }) => {
          if (!disposed) handleRevocation(payload);
        }),
      )
      .catch(() => {
        if (!disposed)
          offerRetry("revocation", "共读下架提醒连接失败", () => setListenerVersion((v) => v + 1));
        return undefined;
      });
    return () => {
      disposed = true;
      void subscription.then((unlisten) => unlisten?.());
    };
  }, [listenerVersion, offerRetry]);

  const desktopChrome =
    isTauriRuntime() &&
    "__PS_DESKTOP_CHROME__" in window &&
    !activeBook &&
    !isAppLocked &&
    !backgroundMaskActive;
  async function windowAction(action: "minimize" | "toggleMaximize" | "close") {
    if (!desktopChrome) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow()[action]();
    } catch {
      notify("窗口操作失败，请重试", "error");
    }
  }

  const queueTypographySave = useCallback(
    (next: ReaderTypographyPrefs) => {
      ++typographySaveRef.current.readGeneration;
      const sequence = ++typographySaveRef.current.sequence;
      typographySaveRef.current.chain = typographySaveRef.current.chain
        .catch(() => {})
        .then(async () => {
          if (sequence !== typographySaveRef.current.sequence) return;
          try {
            await port.saveTypographyPrefs(next);
          } catch {
            if (sequence === typographySaveRef.current.sequence) {
              notify("阅读设置保存失败，请重试", "error");
            }
          }
        });
    },
    [notify, port],
  );

  const queueAppearanceSave = useCallback(
    (next: AppearancePrefs) => {
      ++appearanceSaveRef.current.readGeneration;
      const sequence = ++appearanceSaveRef.current.sequence;
      appearanceSaveRef.current.chain = appearanceSaveRef.current.chain
        .catch(() => {})
        .then(async () => {
          if (sequence !== appearanceSaveRef.current.sequence) return;
          try {
            await port.saveAppearancePrefs(next);
          } catch {
            if (sequence === appearanceSaveRef.current.sequence) {
              notify("外观设置保存失败，请重试", "error");
            }
          }
        });
    },
    [notify, port],
  );

  const updateReaderPrefs = (patch: Partial<ReaderTypographyPrefs>) => {
    const next = { ...typography, ...patch };
    setTypography(next);
    queueTypographySave(next);
  };

  async function savePng(filename: string, base64Png: string) {
    if (!sameView() || changingSession.current) throw new Error("暂时无法保存");
    const result = await port.savePng(filename, base64Png);
    if (result.saved && sameView()) notify("图片已保存", "success");
    return result;
  }

  async function importCustomFont() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".ttf,.otf,.woff2";
    input.hidden = true;
    document.body.append(input);
    try {
      const file = await new Promise<File | null>((resolve) => {
        input.onchange = () => resolve(input.files?.[0] ?? null);
        input.oncancel = () => resolve(null);
        input.click();
      });
      if (!file) return;
      if (!file.size || file.size > 32 * 1024 * 1024 || !/\.(ttf|otf|woff2)$/i.test(file.name)) {
        notify("请选择不超过 32 MB 的有效字体文件", "error");
        return;
      }
      const base64 = await new Promise<string>((resolve, reject) => {
        const fileReader = new FileReader();
        fileReader.onload = () => resolve(String(fileReader.result).split(",")[1] ?? "");
        fileReader.onerror = fileReader.onabort = () => reject(fileReader.error);
        fileReader.readAsDataURL(file);
      });
      const font = await port.importCustomFont(file.name, base64);
      setCustomFonts(await port.listCustomFonts());
      notify(`已导入字体「${font.name}」`, "success");
    } finally {
      input.remove();
    }
  }

  async function removeCustomFont(id: string) {
    await port.removeCustomFont(id);
    if (typography.fontKey === id) updateReaderPrefs({ fontKey: DEFAULT_TYPOGRAPHY_PREFS.fontKey });
    setCustomFonts(await port.listCustomFonts());
    notify("字体已移除", "success");
  }

  async function importBooks(message: string, action: () => Promise<readonly ShelfBook[]>) {
    if (importingNote) return;
    setImportingNote(message);
    let reported = false;
    const stop = onImportFailures(() => {
      reported = true;
    });
    try {
      const imported = await action();
      if (!imported.length) return;
      await Promise.all([refreshPartition(), refreshGroups()]);
      if (!reported) notify(`已导入 ${imported.length} 本书`, "success");
    } catch (error) {
      // A dropped batch may have completed earlier files before the first error.
      void refreshShelf().catch(() => {});
      if (!reported) notify(importErrorMessage(error, "导入失败，请检查文件后重试"), "error");
    } finally {
      stop();
      setImportingNote(null);
    }
  }

  const importPicker = (mode: ShelfBook["storageMode"]) =>
    importBooks("正在导入书籍并提取封面…", () => port.importFromNativePicker(mode));

  const readingTools = {
    customFonts,
    onImportCustomFont: importCustomFont,
    onRemoveCustomFont: removeCustomFont,
    onSavePng: savePng,
  };

  const sameView = () => accountVersion === accountGeneration.current;
  const sameOverlay = () => sameView() && overlayVersion === overlayGeneration.current;
  async function commitCircle(action: () => Promise<unknown>, message?: string) {
    await action();
    if (!sameOverlay()) return;
    if (message) notify(message, "success");
    void refreshCircle();
  }

  async function downloadCoReading(bookId: string) {
    await port.downloadCoReadingOffline(bookId);
    if (!sameOverlay() || deniedBooks.current.has(readingKey(bookId))) return;
    notify("整本共读内容已离线就绪", "success");
    void refreshPartition();
    void refreshLobby();
  }

  const toggleDarkQuick = useCallback(() => {
    const target = isDark ? "light" : "dark";
    const nextPref = target === systemTheme ? "system" : target;
    const next = {
      ...appearance,
      themePreference: nextPref as AppearancePrefs["themePreference"],
    };
    setAppearance(next);
    queueAppearanceSave(next);
  }, [appearance, isDark, queueAppearanceSave, systemTheme]);

  const privateScreen = appLockLoaded !== "ready" || isAppLocked || backgroundMaskActive;
  const canOpenSearch = () =>
    sameView() &&
    !privateScreen &&
    !changingSession.current &&
    !globalSearchOpen &&
    !authModalOpen &&
    !paperOpen &&
    !notesOpen &&
    !wishes.open &&
    !wishes.source &&
    !volumeTurnBlockedRef.current &&
    !pendingBook.current;
  const openSearch = () => {
    if (!canOpenSearch()) return;
    ++searchRequest.current;
    searchHitBooks.current.clear();
    setGlobalSearchOpen(true);
  };
  const canOpenBook = (book: ShelfBook) =>
    sameView() &&
    !changingSession.current &&
    !privateScreen &&
    (book.origin === "local" ||
      (sameOverlay() &&
        !!currentSession.current?.authenticated &&
        !isWithdrawn(book, deniedBooks.current)));

  function leaveReader() {
    const leaving = reader.current;
    if (!leaving) return;
    // Release the top overlay's back handler before asking the reader to commit its
    // elapsed time and position. The HUD and pinned pane each consume one back.
    if (globalSearchOpen || notesOpen)
      flushSync(() => {
        setGlobalSearchOpen(false);
        setNotesOpen(false);
      });
    if (mountedReaderId.current === leaving.book.id) {
      for (let step = 0; step < 3 && reader.current === leaving; step++) {
        flushSync(() => window.dispatchEvent(new Event("ps-native-back")));
      }
    }
    if (reader.current === leaving) closeReader();
  }
  function selectTab(tab: PrimaryTab) {
    if (!sameView() || privateScreen) return;
    if (pendingBook.current) cancelPendingOpen();
    leaveReader();
    resetWishes();
    setActiveTab(tab);
  }
  function showWishes() {
    if (!sameView() || changingSession.current) return;
    selectTab("coreading");
    if (currentSession.current?.authenticated) wishes.show();
    else setAuthModalOpen(true);
  }
  function showComicDisplay() {
    if (!activeBook || !sameView() || privateScreen || reader.current?.book.id !== activeBook.id)
      return;
    // Direction and spread position belong to the mounted reader. Use its HUD
    // action so this command and the reader toolbar edit the same live state.
    flushSync(() => setGlobalSearchOpen(false));
    const stage = document.querySelector<HTMLElement>(".ps-reader-root .reader-stage");
    const surface = stage?.closest(".ps-reader-root");
    const displayAction = () =>
      Array.from(
        surface?.querySelectorAll<HTMLButtonElement>('nav[aria-label="阅读工具"] button') ?? [],
      ).find((button) => button.textContent?.trim() === "显示");
    if (stage && !displayAction()) {
      // A center tap opens the hidden tools without turning the page.
      flushSync(() => {
        stage.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            clientX: window.innerWidth / 2,
          }),
        );
      });
    }
    const action = displayAction();
    if (action) action.click();
    else notify("暂时无法打开漫画显示设置，请轻点页面中央后选择“显示”");
  }

  const { palette, openAtLocation, jumpRequest } = useAppCommands({
    isDark,
    books,
    marks,
    chapters: openChapters,
    activeBook,
    readerKey: openTarget?.key,
    canOpenSearch,
    openSearch,
    canOpenBook,
    openBook,
    leaveReader,
    selectTab,
    toggleTheme: toggleDarkQuick,
    showPaper: () => setPaperOpen(true),
    showComicDisplay,
    showWishes,
    showNotes: () => {
      if (!activeBook) selectTab("profile");
      setNotesOpen(true);
    },
  });
  const noteActions: Pick<ProfileDashboardViewProps, "onUpdateMark" | "onDeleteMark"> = {
    onUpdateMark: async (mark, patch) => {
      if (!sameView() || changingSession.current) return;
      await port.upsertMark({ ...mark, ...patch });
      if (sameView()) await refreshMarks();
    },
    onDeleteMark: async (markId, partition) => {
      if (!sameView() || changingSession.current) return;
      await port.deleteMark(markId, partition);
      if (sameView()) await refreshMarks();
    },
  };

  async function readCommunity<T>(load: () => Promise<T>): Promise<T> {
    if (!sameOverlay() || changingSession.current) throw new Error("暂时无法查看");
    const result = await load();
    if (!sameOverlay() || changingSession.current) throw new Error("暂时无法查看");
    return result;
  }

  const community: CoReadingViewProps = {
    session,
    onCheckSession,
    onSavePng: savePng,
    onOpenWishDrawer: showWishes,
    wishCount: wishes.items.length,
    isLoggedIn: Boolean(session?.authenticated),
    isOffline,
    lobbyBooks,
    shelfBooks: books,
    circleFeed,
    circleHasMore,
    onLoadOlderCircle: () => requireRefresh(refreshCircle(circlePages.current + 1)),
    onRequireLogin: () => setAuthModalOpen(true),
    onRefreshLobby: () => requireRefresh(refreshLobby()),
    onEnrollBook: async (bookId) => {
      await port.enrollCoReadingBook(bookId);
      if (!sameOverlay() || deniedBooks.current.has(readingKey(bookId))) return;
      notify("报名成功", "success");
      void refreshPartition();
      void refreshLobby();
    },
    onOpenCoReadingBook: (coId, initialChapterIndex) => {
      const found = books.find(
        (b) => b.origin === "coreading" && (b.coReadingBookId === coId || b.id === coId),
      );
      resetWishes();
      if (found)
        void openBook(
          found,
          initialChapterIndex === undefined ? undefined : { chapterIndex: initialChapterIndex },
        );
      else notify("请先下载离线内容后打开");
    },
    onDownloadOffline: downloadCoReading,
    onLoadMatrix: (bookId) => readCommunity(() => port.listCoReadingMatrix(bookId)),
    onLoadEssays: (bookId) => readCommunity(() => port.listCoReadingEssays(bookId)),
    onLoadEssayDetail: (essayId) => readCommunity(() => port.getCoReadingEssayDetail(essayId)),
    onSaveEssay: (input) => port.saveCoReadingEssay(input),
    onPublishExcerpt: (input) =>
      commitCircle(() => port.publishCircleExcerpt(input), "已发布至书友圈"),
    onPublishBookList: (input) =>
      commitCircle(() => port.publishCircleBookList(input), "书单已发布"),
    onToggleCircleLike: (entryId) => commitCircle(() => port.toggleCircleLike(entryId)),
    onReplyCircleEntry: (entryId, body) =>
      commitCircle(() => port.replyCircleEntry(entryId, body), "回应已发送"),
    initialComposerQuote: circleDraftQuote,
    onClearInitialComposerQuote: () => setCircleDraftQuote(null),
  };

  const space: PowlshawSpaceViewProps = {
    isDeniedWork: () => !sameView() || changingSession.current,
    isLoggedIn: Boolean(session?.authenticated),
    isOffline,
    isDark,
    readerPrefs: typography,
    bulletins,
    salonByKind,
    salonLoadingByKind,
    salonErrorByKind,
    onLoadSalonDetail: async (postId) => {
      const post = await port.getSalonPostDetail(postId);
      if (!sameOverlay() || !post || post.id !== postId) return null;
      const linkedWorks = post.linkedWorks;
      if (post.kind === "folio" && linkedWorks) {
        setSalonByKind((prev) => ({
          ...prev,
          folio: prev.folio.map((entry) =>
            entry.id === post.id ? { ...entry, linkedWorks } : entry,
          ),
        }));
      }
      return post;
    },
    onToggleSalonLike: (postId) => port.toggleSalonLike(postId),
    libraryEditions,
    libraryWorks,
    onRequireLogin: () => setAuthModalOpen(true),
    onSelectSalonKind: (kind) => requireRefresh(loadSalon(kind)),
    salonHasMore,
    onLoadOlderSalon: (kind) =>
      requireRefresh(loadSalon(kind, false, salonPages.current[kind] + 1)),
    onPublishSalonNote: async (input) => {
      const kind = input.kind ?? "note";
      const created = await port.publishSalonNote({ ...input, kind });
      if (!sameOverlay()) return false as const;
      if (created.pendingSync) {
        notify("尚未发布。请联网后在支持发布的客户端手动发布。");
        return false as const;
      }
      ++salonGeneration.current[kind];
      setSalonLoadingByKind((prev) => ({ ...prev, [kind]: false }));
      setSalonErrorByKind((prev) => ({ ...prev, [kind]: null }));
      setSalonByKind((prev) => ({
        ...prev,
        [kind]: [created, ...prev[kind].filter((post) => post.id !== created.id)],
      }));
      notify(kind === "thread" ? "讨论已发布" : "随笔已发布", "success");
    },
    onReplySalonPost: async (postId, body, parentReplyId) => {
      await port.replySalonPost(postId, body, parentReplyId);
      if (!sameView()) return;
      notify("回应已发送", "success");
    },
    onSelectLibraryEdition: async (...args) => {
      if (!sameView()) return;
      libraryQuery.current = args;
      await requireRefresh(refreshLibrary());
    },
    onLoadLibraryWork: async (slug, chapterSlug) => {
      if (!sameView() || changingSession.current) throw new Error("暂时无法查看");
      const work = await port.loadLibraryWork(slug, chapterSlug);
      if (!sameView() || changingSession.current) throw new Error("暂时无法查看");
      return work;
    },
    onUpdateReaderPrefs: updateReaderPrefs,
    onToggleDark: toggleDarkQuick,
    onChromeSync: syncSystemChrome,
    ...(supportsSystemLookup()
      ? { onOpenSystemLookup: (term: string) => port.openSystemDictionary(term) }
      : {}),
    ...readingTools,
    onRefresh: (kind = "folio") => requireRefresh(loadSalon(kind, true)),
    initialNoteDraft: salonDraftText,
    onClearInitialNoteDraft: () => setSalonDraftText(null),
  };

  const readerProps: UnifiedReaderViewProps | null = activeBook
    ? {
        initialLocation: openTarget,
        jumpRequest,
        bookTypographyOverride: bookType.bookTypographyOverride,
        onUpdateBookTypography: bookType.patchBookTypography,
        bookTypographyError: bookType.bookTypographyError,
        onActiveBookId: (id) => {
          if (reader.current?.book.id === id) mountedReaderId.current = id;
        },
        initialChapterIndex: openTarget?.chapterIndex ?? activeBook.currentChapterIndex,
        ...(openTarget?.paragraphIndex !== undefined
          ? { initialParagraphIndex: openTarget.paragraphIndex }
          : {}),
        onLoadChapter: async (index) => {
          const current = reader.current;
          if (!current || current.book.id !== activeBook.id) return;
          const chapter = await current.window.load(index);
          if (!chapter || current !== reader.current) return;
          setOpenChapters(current.window.chapters);
          return chapter;
        },
        onChapterChange: (index) => {
          reader.current?.window.activate(index);
          void refreshBubbles(activeBook, index);
        },
        ...(activeBook.origin === "local" && activeBook.format === "TXT"
          ? { onReloadWithEncoding: reloadTxtEncoding }
          : {}),
        ...readingTools,
        book: activeBook,
        chapters: openChapters,
        marks: marks.filter((m) => m.bookId === activeBook.id),
        bookmarks: openBookmarks,
        coReadingBubbles: openBubbles,
        isDark,
        isLoggedIn: Boolean(session?.authenticated),
        prefs:
          activeBook.format === "CBZ" || activeBook.format === "ZIP" ? typography : bookType.prefs,
        onToggleDark: toggleDarkQuick,
        onUpdatePrefs: updateReaderPrefs,
        onToggleHideAnnotations: async (hide) => {
          await port.setBookHideAnnotations(activeBook.id, hide);
          setBooks((prev) =>
            prev.map((b) => (b.id === activeBook.id ? { ...b, hideAnnotations: hide } : b)),
          );
        },
        onSaveProgress: (params) => {
          if (reader.current?.book.id !== activeBook.id) return;
          const id = activeBook.id;
          const messageId = "progress:" + id;
          const current = () => sameView() && !isWithdrawn(activeBook, deniedBooks.current);
          progressWrites.enqueue({
            progress: params,
            current,
            write: async (progress) => {
              const saved = await port.saveReadingProgress({ bookId: id, ...progress });
              if (!current()) return;
              setToasts((items) =>
                items.some((item) => item.id === messageId)
                  ? items.filter((item) => item.id !== messageId)
                  : items,
              );
              if (!saved) {
                void refreshShelf();
                return;
              }
              setBooks((items) =>
                items.map((item) =>
                  item.id === id && item.origin === saved.origin ? saved : item,
                ),
              );
            },
            failed: (retry) => offerRetry(messageId, "阅读进度保存失败", retry),
          });
        },
        onUpsertMark: async (mark) => {
          const saved = await port.upsertMark(mark);
          if (sameView()) await refreshMarks();
          return saved;
        },
        onDeleteMark: async (markId, partition) => {
          await port.deleteMark(markId, partition);
          if (sameView()) await refreshMarks();
        },
        onToggleBookmark: async (input) => {
          const current = reader.current;
          const added = await port.toggleBookmark({
            bookId: activeBook.id,
            ...input,
          });
          if (current && current === reader.current) await refreshBookmarks(activeBook.id);
          return added;
        },
        onSearchBook: (query) => port.searchFullText(query, activeBook.id),
        ...(supportsSystemLookup()
          ? { onOpenSystemLookup: (term: string) => port.openSystemDictionary(term) }
          : {}),
        onUpdateBookMemo: async (memo) => {
          await port.updateBookMetadata(activeBook.id, { bookMemo: memo });
          await refreshShelf();
        },
        onCreateCoReadingBubble: async (input) => {
          const current = reader.current;
          if (!current || current.book.id !== activeBook.id) return;
          await port.createCoReadingBubble({
            ...input,
            bookId: activeBook.coReadingBookId ?? activeBook.id,
            chapterIndex: current.chapterIndex,
          });
          await refreshBubbles(activeBook);
        },
        onReplyCoReadingBubble: async (bubbleId, body) => {
          await port.replyCoReadingBubble(bubbleId, body);
          await refreshBubbles(activeBook);
        },
        onToggleBubbleLike: async (bubbleId) => {
          await port.toggleBubbleLike(bubbleId);
          await refreshBubbles(activeBook);
        },
        onWithdrawBubble: async (bubbleId) => {
          await port.withdrawCoReadingBubble(bubbleId);
          await refreshBubbles(activeBook);
        },
        onShareExcerptToCircle: (quote) => {
          if (!sameView() || reader.current?.book.id !== activeBook.id) return;
          if (activeBook.origin === "coreading") {
            notify("共读原文不能作为普通摘句分享，请使用共读批注");
            return;
          }
          setCircleDraftQuote({
            quote,
            bookTitle: activeBook.title,
            bookAuthor: activeBook.author,
          });
          closeReader();
          setActiveTab("coreading");
        },
        onSendExcerptToSalon: (quote) => {
          if (!sameView() || reader.current?.book.id !== activeBook.id) return;
          if (activeBook.origin === "coreading") return;
          setSalonDraftText(`> ${quote}\n\n—— 摘自《${activeBook.title}》\n\n`);
          closeReader();
          setActiveTab("powlshaw");
        },
        onChromeSync: syncSystemChrome,
        onDrawerBlockingChange: setReaderDrawerBlocking,
        onNotify: notify,
        onClose: () => {
          setReaderDrawerBlocking(false);
          closeReader();
        },
      }
    : null;
  if (appLockLoaded !== "ready") {
    return (
      <main className="fixed inset-0 grid place-content-center justify-items-center gap-4 bg-[var(--bg-page)] text-[var(--ink-primary)]">
        {appLockLoaded === "error" ? (
          <>
            <p role="alert">无法读取应用锁设置，请重试</p>
            <button
              type="button"
              className="ps-touch-btn ps-ui-label px-4"
              onClick={() => void loadAppLock()}
            >
              重试
            </button>
          </>
        ) : (
          <p role="status">正在读取应用锁设置…</p>
        )}
      </main>
    );
  }

  return (
    <>
      <WishProvider
        key={accountVersion}
        items={wishes.items}
        isLoggedIn={!!session?.authenticated}
        onToggleWish={(item, wished) => {
          if (!sameOverlay()) return;
          return wishes.onToggleWish(item, wished);
        }}
        onRequireLogin={() => setAuthModalOpen(true)}
      >
        <AppShell
          readerOpen={!!readerProps}
          activeTab={activeTab}
          onSelectTab={selectTab}
          isDark={isDark}
          onToggleDark={toggleDarkQuick}
          onQuickImport={() => {
            selectTab("shelf");
            void importPicker("copy");
          }}
          onWindowMinimize={() => void windowAction("minimize")}
          onWindowMaximize={() => void windowAction("toggleMaximize")}
          onWindowClose={() => void windowAction("close")}
          onGlobalSearch={openSearch}
          unreadInboxCount={inbox.filter((m) => !m.read).length}
          isDesktopTauri={desktopChrome}
        >
          {sessionIssue && (
            <div
              role="status"
              className="ps-ui-label flex items-center justify-center gap-2 bg-[var(--bg-sheet)] px-4 text-[13px]"
            >
              {sessionIssue === "logout" ? "本机登录信息未能清理完成" : "暂时无法确认登录状态"}
              <button
                type="button"
                className="min-h-[44px] min-w-[44px] cursor-pointer border-0 bg-transparent text-[var(--accent-vermilion-ink)] underline underline-offset-2"
                onClick={() =>
                  sessionIssue === "logout" ? void logout() : void verifySession(true)
                }
              >
                重试
              </button>
            </div>
          )}
          <Suspense fallback={<ClientSurfaceFallback />}>
            {activeTab === "shelf" ? (
              <BookshelfView
                books={books}
                groups={groups}
                isOffline={isOffline}
                largeText={appearance.largeText}
                importingNote={importingNote}
                onOpenBook={(b) => void openBook(b)}
                onOpenBookAtLocation={openAtLocation}
                onLoadBookJourney={async (bookId, cursor) => {
                  const book = books.find((item) => item.id === bookId);
                  if (!book || !canOpenBook(book)) throw new Error("暂时无法查看");
                  const journey = await port.getBookJourney(bookId, cursor);
                  if (!canOpenBook(book) || journey.bookId !== bookId)
                    throw new Error("暂时无法查看");
                  return journey;
                }}
                onImportFiles={(files, mode) =>
                  void importBooks(`正在导入 ${files.length} 个文件…`, () =>
                    port.importBrowserFiles(files, mode),
                  )
                }
                onImportNativePicker={importPicker}
                onImportNativeFolder={() =>
                  void importBooks("正在扫描文件夹并提取书籍封面…", () =>
                    port.importFromNativeFolder(),
                  )
                }
                onCreateGroup={async (name) => {
                  await port.createShelfGroup(name);
                  await refreshGroups();
                }}
                onDeleteGroup={async (id) => {
                  await port.deleteShelfGroup(id);
                  await Promise.all([refreshShelf(), refreshGroups()]);
                }}
                onAssignGroup={async (bookIds, groupId) => {
                  await port.assignBooksToGroup(bookIds, groupId);
                  await Promise.all([refreshShelf(), refreshGroups()]);
                  notify("已更新分组");
                }}
                onUpdateMetadata={async (bookId, patch) => {
                  try {
                    const saved = await port.updateBookMetadata(bookId, patch);
                    if (!saved) throw new Error("missing_book");
                    if (!sameView() || isWithdrawn(saved, deniedBooks.current)) return false;
                    setBooks((prev) => prev.map((book) => (book.id === bookId ? saved : book)));
                    notify("书籍信息已保存", "success");
                    return true;
                  } catch (error) {
                    notify(importErrorMessage(error, "书籍信息保存失败，请重试"), "error");
                    return false;
                  }
                }}
                onMarkFinished={async (bookIds, finished) => {
                  await port.markBooksFinished(bookIds, finished);
                  await refreshPartition();
                }}
                onResetProgress={async (bookId) => {
                  await port.resetBookProgress(bookId);
                  await refreshPartition();
                  notify("已重置阅读进度");
                }}
                onRemoveBooks={async (bookIds) => {
                  await port.removeBooks(bookIds);
                  await Promise.all([refreshPartition(), refreshGroups()]);
                  notify("已从书架移除（你的笔记已安全保留）");
                }}
                onRelinkFile={async (bookId) => {
                  try {
                    if (await port.relinkBookFile(bookId)) {
                      await refreshPartition();
                      notify("书籍文件已重新关联", "success");
                    }
                  } catch (error) {
                    notify(importErrorMessage(error, "无法重新关联，请检查文件后重试"), "error");
                  }
                }}
                onDownloadCoReading={downloadCoReading}
                onOpenGlobalSearch={openSearch}
                onGoCoReading={() => selectTab("coreading")}
                onGoByosRestore={() => selectTab("profile")}
              />
            ) : activeTab === "coreading" ? (
              <>
                <LazyCoReadingView {...community} />
                {(wishes.source?.kind === "coreading" || wishes.source?.kind === "booklist") && (
                  <CoReadingWishSource
                    source={wishes.source}
                    view={community}
                    onClose={resetWishes}
                  />
                )}
              </>
            ) : activeTab === "powlshaw" ? (
              <>
                <LazyPowlshawSpaceView {...space} />
                {(wishes.source?.kind === "salon_collection" ||
                  wishes.source?.kind === "salon_work") && (
                  <PowlshawWishSource source={wishes.source} view={space} onClose={resetWishes} />
                )}
              </>
            ) : (
              <LazyProfileDashboardView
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
                  queueAppearanceSave(next);
                }}
                onOpenLogin={() => setAuthModalOpen(true)}
                onLogout={logout}
                onUpdateProfile={async (patch) => {
                  const generation = accountGeneration.current;
                  const updated = await port.updateProfile(patch);
                  if (generation !== accountGeneration.current || changingSession.current) return;
                  ++sessionRequest.current;
                  if (applySession(updated)) refreshAccount();
                }}
                onChangePassword={(input) => port.changePassword(input)}
                onRefreshDevices={() => requireRefresh(refreshDevices())}
                onRevokeDevice={async (id) => {
                  const generation = accountGeneration.current;
                  await port.revokeDevice(id);
                  if (generation !== accountGeneration.current) return;
                  setDevices((prev) => prev.filter((device) => device.id !== id));
                  void refreshDevices();
                }}
                onMarkAllInboxRead={async () => {
                  const generation = accountGeneration.current;
                  await port.markAllInboxRead();
                  if (generation !== accountGeneration.current) return;
                  requests.current.delete("inbox");
                  setInbox((prev) => prev.map((m) => ({ ...m, read: true })));
                }}
                {...noteActions}
                onOpenBookAtLocation={openAtLocation}
                onConfigureByos={async (input) => {
                  const autoSyncOnLaunch = input.autoSyncOnLaunch ?? byos.autoSyncOnLaunch ?? true;
                  const next = await port.configureByos({
                    ...input,
                    autoSyncOnLaunch,
                  });
                  requests.current.delete("cloudStatus");
                  setByos(next);
                }}
                autoSyncOnLaunch={byos.autoSyncOnLaunch ?? true}
                onToggleAutoSync={(enabled) => {
                  localStorage.setItem(autoSyncKey, String(enabled));
                  setByos((prev) => ({ ...prev, autoSyncOnLaunch: enabled }));
                }}
                onTestByosConnection={(input) => port.testByosConnection(input)}
                onTriggerByosSync={syncCloud}
                onResolveConflict={async (id, res) => {
                  const next = await port.resolveByosConflict(id, res);
                  requests.current.delete("cloudStatus");
                  setByos(withSyncPreference(next));
                  notify("冲突已处理", "success");
                  void refreshPartition();
                }}
                onDisconnectByos={async () => {
                  const next = await port.disconnectByos();
                  requests.current.delete("cloudStatus");
                  setByos(withSyncPreference(next));
                  notify("已断开云盘连接");
                }}
                onExportBackup={async (inc) => {
                  const out = await port.exportLocalBackup(inc);
                  notify(`已导出 ${out.filename}`, "success");
                }}
                {...(isTauriRuntime()
                  ? {
                      onImportBackup: async (request) => {
                        const result = await port.importLocalBackup(request);
                        if (result.restored || "undone" in result) {
                          await refreshAllLocal();
                        }
                        return result;
                      },
                    }
                  : {})}
                {...readingTools}
                updateInfo={updateInfo}
                updateIgnoredVersion={ignoredUpdateVersion}
                onCheckUpdate={checkUpdate}
                onDownloadUpdate={(url) => port.openExternalUrl(url)}
                onIgnoreUpdateVersion={(version) => {
                  setIgnoredUpdateVersion(version);
                  try {
                    localStorage.setItem(ignoredVersionKey, version);
                  } catch {
                    notify("仅在本次使用期间忽略此版本");
                  }
                }}
                onClearCache={async () => {
                  const usage = await port.clearCache();
                  if (sameView()) setStorage(usage);
                }}
                onSaveAppLock={async (cfg, pin) => {
                  const state = appLockSaveRef.current;
                  ++state.readGeneration;
                  const save = state.chain.then(async () => {
                    setAppLock(await port.saveAppLockConfig(cfg, pin));
                  });
                  state.chain = save.catch(() => {});
                  await save;
                }}
                onAddWatchRoot={async () => {
                  const added = await port.addWatchRoot();
                  if (added) {
                    if (added.failedCount)
                      notify(`已添加文件夹，有 ${added.failedCount} 个文件未导入`, "neutral");
                    setWatchRoots(await port.listWatchRoots());
                    await Promise.all([refreshPartition(), refreshGroups()]);
                  }
                }}
                onRemoveWatchRoot={async (id) => {
                  await port.removeWatchRoot(id);
                  setWatchRoots(await port.listWatchRoots());
                }}
                onNotify={notify}
              />
            )}
          </Suspense>
        </AppShell>
        {wishes.open && !privateScreen && (
          <Suspense fallback={null}>
            <ShellWishDrawer
              open
              onClose={resetWishes}
              sourceAvailability={wishes.sourceAvailability}
              onOpenSource={(item) => {
                if (!sameOverlay()) return;
                const tab = wishes.openSource(item);
                if (tab) {
                  if (pendingBook.current) cancelPendingOpen();
                  setActiveTab(tab);
                }
              }}
            />
          </Suspense>
        )}
      </WishProvider>

      {/* Unified Immersive Reader Overlay */}
      {readerProps ? (
        <Suspense fallback={<ReaderSurfaceFallback />}>
          <LazyUnifiedReaderView key={openTarget?.key} {...readerProps} />
        </Suspense>
      ) : null}

      <div
        className="contents"
        onKeyDown={(event) => {
          // Native dialogs handle Escape themselves. WarmDrawer handles it on
          // window, where the shelf reader also listens for unconsumed keys.
          if (!readerProps || event.key !== "Escape") return;
          if (event.target instanceof Element && event.target.closest("dialog"))
            event.stopPropagation();
          else event.preventDefault();
        }}
      >
        {readerProps && paperOpen && !privateScreen && (
          <Suspense fallback={null}>
            <PaperSwitcher reader={readerProps} onClose={() => setPaperOpen(false)} />
          </Suspense>
        )}

        {notesOpen && !privateScreen && (
          <Suspense fallback={null}>
            <AllNotesSheet
              {...noteActions}
              marks={marks}
              onOpenBookAtLocation={openAtLocation}
              isDark={isDark}
              onNotify={notify}
              savePng={savePng}
              onClose={() => setNotesOpen(false)}
            />
          </Suspense>
        )}

        {authModalOpen && !privateScreen && (
          <Suspense fallback={null}>
            <NativeAuthModal
              open={authModalOpen}
              onClose={() => setAuthModalOpen(false)}
              onLogin={(input) =>
                authenticate(
                  () => port.loginNative(input),
                  (user) => `欢迎回来，${user.displayName}`,
                )
              }
              onResetPassword={(input) =>
                authenticate(
                  () =>
                    port.resetPassword({
                      username: input.identifier,
                      resetToken: input.code,
                      newPassword: input.newPassword,
                    }),
                  () => "密码已重置",
                )
              }
              onRegister={(input) =>
                authenticate(
                  () => port.registerNative(input),
                  () => "注册成功，欢迎加入破晓",
                )
              }
            />
          </Suspense>
        )}

        {globalSearchOpen && !privateScreen && (
          <Suspense fallback={null}>
            <GlobalSearchDialog
              key={searchVersion}
              {...palette}
              open={globalSearchOpen}
              onClose={() => setGlobalSearchOpen(false)}
              onSearch={async (q) => {
                if (!sameOverlay() || changingSession.current) return [];
                const request = ++searchRequest.current;
                const hits = await port.searchFullText(q);
                if (!sameOverlay() || changingSession.current || request !== searchRequest.current)
                  return [];
                const visible = new Set(books.filter(canOpenBook).map((book) => book.id));
                const results = hits.filter((hit) => visible.has(hit.bookId));
                searchHitBooks.current = new Set(results.map((hit) => hit.bookId));
                return results;
              }}
            />
          </Suspense>
        )}
      </div>
      {privateScreen && (
        <Suspense
          fallback={
            <dialog
              ref={(node) => {
                if (node && !node.open) node.showModal();
              }}
              onCancel={(event) => event.preventDefault()}
              onKeyDown={(event) => event.stopPropagation()}
              aria-label="隐私保护"
              className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none border-0 bg-[var(--bg-page)]"
            />
          }
        >
          <PrivacyLockCurtain
            locked={isAppLocked}
            privacyMaskOnly={!isAppLocked && backgroundMaskActive}
            onVerifyPin={async (pin) => {
              await lockEvents.current;
              return port.verifyAppLockPin(pin);
            }}
            onUnlocked={() => {
              setIsAppLocked(false);
              if (started.current) void verifySession(true);
            }}
          />
        </Suspense>
      )}

      <ToastViewport
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </>
  );
}
