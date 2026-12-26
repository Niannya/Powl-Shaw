import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  AppShell,
  CoReadingWishSource,
  PowlshawWishSource,
  ShellWishDrawer,
  type PrimaryTab,
} from "@/components/layout/AppShell";
import { ToastViewport, type ToastItem } from "@/components/primitives";
import type { NativeAuthModalHandle } from "@/features/auth/AuthAndGlobalOverlays";
import { BookshelfView } from "@/features/bookshelf/BookshelfView";
import { importFailureNotice } from "@/features/bookshelf/bookshelf-import";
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
  ListCacheNotice,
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
  TimelineCursor,
  SalonSortOption,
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

class ReaderSurfaceErrorBoundary extends Component<
  Readonly<{ children: ReactNode; onClose: () => void }>,
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="fixed inset-0 z-50 grid place-items-center bg-[var(--bg-page)] p-6 text-center text-[var(--ink-primary)]">
          <div className="ps-card max-w-[360px] p-6">
            <p role="alert" className="ps-ui-label text-[14px]">
              阅读器暂时无法打开
            </p>
            <button
              type="button"
              className="ps-touch-btn ps-ui-label mt-4 min-h-[44px] rounded-[2px] border border-[var(--ink-primary)] px-4 cursor-pointer"
              onClick={this.props.onClose}
            >
              返回书架
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

type SalonKind = SalonPostItem["kind"];
type ListSection = "room" | "circle" | "salon" | "library" | "bulletins";

function listFailure(error: unknown) {
  const data = error && typeof error === "object" ? error : {};
  const text = [
    typeof error === "string" ? error : "",
    "code" in data && data.code,
    "errorCode" in data && data.errorCode,
    "status" in data && data.status,
    "message" in data && data.message,
  ]
    .filter(Boolean)
    .join(" ");
  if (/expired|unauthorized|401|过期|重新登录/i.test(text))
    return { issue: "expired", message: "登录已过期，请重新登录" } as const;
  if (/offline|disconnected|断网|离线/i.test(text))
    return { issue: "offline", message: "当前离线，请检查网络连接" } as const;
  if (/timeout|timed.?out|超时/i.test(text))
    return { issue: "timeout", message: "连接主站超时，请重试" } as const;
  if (/dns|enotfound|resolve|域名/i.test(text))
    return { issue: "unreachable", message: "无法解析主站域名，请检查网络设置" } as const;
  if (/maintenance|维护/i.test(text))
    return { issue: "maintenance", message: "主站维护中，请稍后重试" } as const;
  if (/unavailable|50[0234]|不可用/i.test(text))
    return { issue: "unreachable", message: "主站暂时不可用，请稍后重试" } as const;
  return { issue: "unreachable", message: "无法连接主站，请稍后重试" } as const;
}

function listCacheNotice(value: unknown): ListCacheNotice | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    !("stale" in value) ||
    typeof value.stale !== "boolean"
  )
    return undefined;
  const at = "cachedAt" in value ? value.cachedAt : undefined;
  const date = typeof at === "number" ? new Date(at < 1e12 ? at * 1000 : at) : undefined;
  const cachedAt =
    date && Number.isFinite(date.getTime())
      ? date.toISOString()
      : typeof at === "string"
        ? at
        : undefined;
  const reason =
    value.stale && "reason" in value && value.reason
      ? listFailure(value.reason).message
      : undefined;
  return { stale: value.stale, ...(cachedAt && { cachedAt }), ...(reason && { reason }) };
}
type CircleFilter = "all" | "coreading" | "excerpt" | "list";
type SalonQuery = { kind: SalonKind; month: string; sort: SalonSortOption };
type CircleQuery = { filter: CircleFilter; sort: SalonSortOption };

function timeline<Q>(query: Q) {
  return { query, pages: 1, nextCursor: null as TimelineCursor | null, generation: 0 };
}

function commitTimelinePage(
  state: { pages: number; nextCursor: TimelineCursor | null },
  pages: number,
  cursor: TimelineCursor | null | undefined,
  next: TimelineCursor | null | undefined,
  hasMore: boolean,
) {
  state.pages = pages;
  // An omitted continuation is a legacy prefix response. Null explicitly ends the list.
  const repeated = cursor && next && cursor.id === next.id && cursor.sortKey === next.sortKey;
  state.nextCursor = repeated ? null : (next ?? null);
  return next === undefined ? hasMore : !!state.nextCursor;
}

function mergePage<T extends { readonly id: string }>(
  previous: readonly T[],
  incoming: readonly T[],
) {
  const items = new Map(previous.map((item) => [item.id, item]));
  for (const item of incoming) items.set(item.id, item);
  return [...items.values()];
}

// Share only identical reads. Replacing or clearing a slot detaches older completions.
type PendingRead = { key: string; result: Promise<boolean> };
function coalesce(
  reads: Map<string, PendingRead>,
  id: string,
  key: string,
  load: () => Promise<boolean>,
) {
  const pending = reads.get(id);
  if (pending?.key === key) return pending.result;
  const result = load().finally(() => {
    if (reads.get(id)?.result === result) reads.delete(id);
  });
  reads.set(id, { key, result });
  return result;
}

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
    case "import_drm_protected":
      return "书籍受 DRM 加密保护，无法导入";
    case "native_required":
      return "请在 PowlShaw 客户端中导入";
    default:
      return fallback;
  }
}

// Older native clients only send the local id and the server reference.
// Some command targets explicitly carry undefined. ReaderLocation uses an absent field.
function readerLocation<T extends OpenTarget>(target: T | null) {
  if (!target) return null;
  const { spans, ...location } = target;
  return spans ? { ...location, spans } : location;
}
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

const emptyLibrary: {
  edition: string;
  works: readonly LibraryWorkSummary[];
  editionLoading: boolean;
  editionError: string | null;
} = { edition: "", works: [], editionLoading: false, editionError: null };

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
  const [shelfLoadState, setShelfLoadState] = useState<"loading" | "error" | "ready">("loading");
  const [groups, setGroups] = useState<readonly ShelfGroup[]>([]);
  const [marks, setMarks] = useState<readonly ReaderHighlightMark[]>([]);
  const [session, setSession] = useState<UserSession | null>(null);
  // Undefined means the native partition is still unknown. Null is a verified guest.
  const currentSession = useRef<UserSession | null | undefined>(undefined);
  const sessionRequest = useRef(0);
  const sessionWriteInFlight = useRef(false);
  const changingSession = useRef(false);
  const [sessionIssue, setSessionIssue] = useState<"logout" | "session" | null>(null);
  const accountGeneration = useRef(0);
  const [accountVersion, setAccountVersion] = useState(0);
  // Shared with detail drawers and read guards. The shell stays keyed only by account.
  const [revocationGeneration, setRevocationGeneration] = useState(0);
  const overlayGeneration = useRef(0);
  const deniedBooks = useRef(new Set<string>());
  const deniedLocalIds = useRef(new Set<string>());
  const denials = useRef(
    new Map<string, { aliases: Set<string>; keys: Set<string>; takenDown: boolean }>(),
  );
  const requests = useRef(new Map<string, symbol>());
  const deviceRequests = useRef(new Map<string, symbol>());
  const pendingReads = useRef(new Map<string, PendingRead>());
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
  const salonQuery = useRef(timeline<SalonQuery>({ kind: "folio", month: "", sort: "recent" }));
  const [listCache, setListCache] = useState<Partial<Record<ListSection, ListCacheNotice>>>({});
  const [listIssues, setListIssues] = useState<
    Partial<Record<ListSection, ReturnType<typeof listFailure>["issue"] | "stale">>
  >({});
  const recordListCache = useCallback((section: ListSection, value: unknown) => {
    const notice = listCacheNotice(value);
    if (!notice) return;
    setListCache((prev) => ({ ...prev, [section]: notice }));
    setListIssues((prev) => ({
      ...prev,
      [section]: notice.stale
        ? notice.reason
          ? listFailure(notice.reason).issue
          : "stale"
        : undefined,
    }));
  }, []);
  useEffect(
    () =>
      port.subscribeListCache?.((event) => {
        if (changingSession.current) return;
        switch (event.kind) {
          case "reading_list_lobby":
          case "lobby":
          case "room":
            recordListCache("room", event);
            break;
          case "circle_list_feed":
          case "circle":
            recordListCache("circle", event);
            break;
          case "powlshaw_list_salon":
          case "salon":
            recordListCache("salon", event);
            break;
          case "powlshaw_list_bulletins":
          case "bulletins":
            recordListCache("bulletins", event);
            break;
          case "powlshaw_list_library_editions":
          case "powlshaw_list_library_works":
          case "library":
            recordListCache("library", event);
            break;
        }
      }),
    [port, recordListCache],
  );
  const circleQuery = useRef(timeline<CircleQuery>({ filter: "all", sort: "recent" }));
  const [salonHasMore, setSalonHasMore] = useState<Partial<Record<SalonKind, boolean>>>({});
  const [circleHasMore, setCircleHasMore] = useState(false);
  const libraryRequest = useRef({ generation: 0, requested: "" });
  const [libraryEditions, setLibraryEditions] = useState<readonly LibraryEventEdition[]>([]);
  const [library, setLibrary] = useState(emptyLibrary);
  const { works: libraryWorks, ...editionState } = library;
  const [inbox, setInbox] = useState<readonly InboxMessage[]>([]);
  const [stats, setStats] = useState<ReadingStatsSummary>(emptyStats);
  const statsRead = useRef({ dirty: true, version: 0 });
  const byosConnectionGeneration = useRef(0);
  const syncInFlight = useRef<{
    account: number;
    connection: number;
    result: Promise<void>;
  } | null>(null);
  const [autoSyncDraft, setAutoSyncDraft] = useState<boolean | null>(null);
  const driveAttempt = useRef<{ nonce: string; expiresAtMs: number; finishing: boolean } | null>(
    null,
  );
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
  const authModalRef = useRef<NativeAuthModalHandle>(null);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const searchRequest = useRef(0);
  const searchHitBooks = useRef(new Set<string>());
  const [searchVersion, setSearchVersion] = useState(0);
  const [paperOpen, setPaperOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [importingNote, setImportingNote] = useState<string | null>(null);
  const importBusy = useRef(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const [isAppLocked, setIsAppLocked] = useState(false);
  const [backgroundMaskActive, setBackgroundMaskActive] = useState(false);
  const lockEvents = useRef(Promise.resolve());
  const lockEpoch = useRef(0);
  const verifyingPin = useRef(false);
  const verifiedEpoch = useRef<number | null>(null);
  const changeLockState = useCallback(
    (state: "hidden" | "visible" | "idle") => {
      const epoch = ++lockEpoch.current;
      if (state !== "idle") setBackgroundMaskActive(true);
      lockEvents.current = lockEvents.current
        .then(async () => {
          const locked = await port.setAppLockState(state);
          if (typeof locked !== "boolean") throw new Error("applock_unavailable");
          if (locked) setIsAppLocked(true);
          if (
            epoch === lockEpoch.current &&
            state !== "hidden" &&
            document.visibilityState === "visible"
          ) {
            setBackgroundMaskActive(false);
          }
        })
        .catch(() => {
          setIsAppLocked(true);
          setAppLockLoaded("error");
        });
    },
    [port],
  );
  const loadAppLock = useCallback(async () => {
    ++lockEpoch.current;
    const generation = ++appLockSaveRef.current.readGeneration;
    setAppLockLoaded("pending");
    try {
      await lockEvents.current;
      await appLockSaveRef.current.chain;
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
      setBackgroundMaskActive(
        document.visibilityState === "hidden" && (config.enabled || config.privacyMaskOnBackground),
      );
      setAppLockLoaded("ready");
    } catch {
      if (generation === appLockSaveRef.current.readGeneration) setAppLockLoaded("error");
    }
  }, [port]);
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
      options?: {
        device?: boolean;
        section?: "room" | "circle";
        onState?: (state: "loading" | "ready" | "error") => void;
        retry?: () => void;
      },
    ): Promise<boolean> {
      const owner = options?.device ? deviceRequests.current : requests.current;
      const request = Symbol(id);
      owner.set(id, request);
      const current = () => owner.get(id) === request;
      const section = options?.section;
      if (section) setListIssues((prev) => ({ ...prev, [section]: undefined }));
      options?.onState?.("loading");
      try {
        const value = await fetchValue();
        if (current()) {
          commit(value);
          options?.onState?.("ready");
          setToasts((prev) =>
            prev.some((item) => item.id === id) ? prev.filter((item) => item.id !== id) : prev,
          );
        }
        return true;
      } catch (error) {
        if (!current()) return true;
        options?.onState?.("error");
        const failure = section ? listFailure(error) : undefined;
        if (section && failure) setListIssues((prev) => ({ ...prev, [section]: failure.issue }));
        offerRetry(id, failure?.message ?? message, () => {
          if (!current()) return;
          if (options?.retry) options.retry();
          else void load(id, message, fetchValue, commit, options);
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
  useBackHandler(authModalOpen, () => authModalRef.current?.requestClose());
  useBackHandler(appLockLoaded !== "ready" || isAppLocked || backgroundMaskActive, () => {});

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
      const hidden = document.visibilityState === "hidden";
      if (appLock.enabled && appLock.hasPin) {
        // Cover the previous frame synchronously. Only the newest foreground result can uncover it.
        flushSync(() => changeLockState(hidden ? "hidden" : "visible"));
      } else if (appLock.privacyMaskOnBackground) {
        flushSync(() => setBackgroundMaskActive(hidden));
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

  const refreshShelf = useCallback(async () => {
    return read(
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
      { onState: setShelfLoadState },
    );
  }, [port, read]);

  const refreshFonts = useCallback(
    () =>
      read("fonts", "本机字体读取失败", () => port.listCustomFonts(), setCustomFonts, {
        device: true,
      }),
    [port, read],
  );

  const refreshWatchRoots = useCallback(
    () =>
      read("watchRoots", "文件夹列表刷新失败", () => port.listWatchRoots(), setWatchRoots, {
        device: true,
      }),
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
          void refreshWatchRoots();
        }),
      )
      .catch(() => undefined);
    return () => {
      disposed = true;
      void listen.then((unlisten) => unlisten?.());
    };
  }, [appLockLoaded, isAppLocked, refreshShelf, refreshWatchRoots]);

  const refreshGroups = useCallback(
    () =>
      read("groups", "书架分组刷新失败", () => port.listShelfGroups(), setGroups, { device: true }),
    [port, read],
  );

  // A reconnect can change the cloud destination without changing the app account.
  const captureByosOwner = useCallback(() => {
    const account = accountGeneration.current;
    const connection = byosConnectionGeneration.current;
    return () =>
      account === accountGeneration.current &&
      connection === byosConnectionGeneration.current &&
      !changingSession.current;
  }, []);

  const invalidateByosConnection = useCallback(() => {
    ++byosConnectionGeneration.current;
    requests.current.delete("cloudStatus");
    const pending = driveAttempt.current;
    driveAttempt.current = null;
    setToasts((prev) => prev.filter((item) => !["sync", "cloud", "cloudStatus"].includes(item.id)));
    if (pending) void port.byosGdriveCancelAuth(pending.nonce).catch(() => {});
  }, [port]);

  const refreshCloudStatus = useCallback(
    () =>
      read(
        "cloudStatus",
        "云盘状态读取失败",
        () => port.getByosStatus(),
        (value) => setByos(withSyncPreference(value)),
      ),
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

  // Writes during an aggregate read require one trailing read, never a stale commit.
  const refreshStats = useCallback(
    function refresh(): Promise<boolean> {
      if (changingSession.current || currentSession.current === undefined)
        return Promise.resolve(false);
      const state = statsRead.current;
      if (!state.dirty) return Promise.resolve(true);
      return coalesce(pendingReads.current, "stats", "", async () => {
        while (state === statsRead.current && !changingSession.current) {
          const version = state.version;
          try {
            const value = await port.getReadingStats();
            if (state !== statsRead.current || changingSession.current) return true;
            if (version !== state.version) continue;
            state.dirty = false;
            setStats(value);
            setToasts((items) => items.filter((item) => item.id !== "stats"));
            return true;
          } catch {
            if (state !== statsRead.current || changingSession.current) return true;
            if (version !== state.version) continue;
            offerRetry("stats", "阅读统计刷新失败", () => {
              if (state === statsRead.current) void refresh();
            });
            return false;
          }
        }
        return true;
      });
    },
    [offerRetry, port],
  );

  const profileVisible = useRef(false);
  const invalidateStats = useCallback(() => {
    ++statsRead.current.version;
    statsRead.current.dirty = true;
    if (profileVisible.current) void refreshStats();
  }, [refreshStats]);
  useEffect(() => {
    profileVisible.current = activeTab === "profile" && !openBookId;
    if (profileVisible.current) void refreshStats();
  }, [activeTab, openBookId, refreshStats, accountVersion]);

  const refreshPartition = useCallback(async () => {
    if (changingSession.current) return;
    // Native aggregates include the active account as well as personal books.
    if (currentSession.current === undefined) {
      await refreshShelf();
      return;
    }
    invalidateStats();
    await Promise.all([
      refreshShelf(),
      refreshMarks(),
      refreshStats(),
      read("storage", "存储用量刷新失败", () => port.getStorageUsage(), setStorage),
    ]);
  }, [port, read, refreshMarks, refreshShelf, refreshStats, invalidateStats]);

  const refreshAllLocal = useCallback(
    async function reloadLocal(launch = false): Promise<void> {
      // Local preferences and the lock must not wait for session verification.
      const results = await Promise.allSettled([
        readSetting(appearanceSaveRef.current, () => port.getAppearancePrefs(), setAppearance),
        readSetting(typographySaveRef.current, () => port.getTypographyPrefs(), setTypography),
        Promise.all([
          refreshWatchRoots(),
          launch ? undefined : refreshPartition(),
          refreshGroups(),
        ]),
        launch
          ? undefined
          : readSetting(appLockSaveRef.current, () => port.getAppLockConfig(), setAppLock).catch(
              () => {
                setAppLockLoaded("error");
              },
            ),
        refreshFonts(),
        launch ? undefined : refreshCloudStatus(),
      ]);
      if (results.some((result) => result.status === "rejected")) {
        offerRetry("local", "部分本机设置读取失败", () => void reloadLocal(launch));
      }
    },
    [
      offerRetry,
      port,
      refreshFonts,
      refreshCloudStatus,
      refreshGroups,
      refreshPartition,
      refreshWatchRoots,
    ],
  );

  // Cursor requests fetch just the next page. Older native clients only return hasMore.
  const refreshCircle = useCallback(
    function refresh(
      older = false,
      filter = circleQuery.current.query.filter,
      sort = circleQuery.current.query.sort,
    ): Promise<boolean> {
      if (!currentSession.current?.authenticated || changingSession.current)
        return Promise.resolve(true);
      const previous = circleQuery.current.query;
      if (previous.filter !== filter || previous.sort !== sort) {
        circleQuery.current = timeline({ filter, sort });
        setCircleFeed([]);
        setCircleHasMore(false);
        older = false;
      }
      const state = circleQuery.current;
      const cursor = older ? (state.nextCursor ?? undefined) : state.pages === 1 ? null : undefined;
      const pages = older ? state.pages + 1 : state.pages;
      return coalesce(
        pendingReads.current,
        "circle",
        JSON.stringify([filter, sort, pages, cursor]),
        () => {
          const generation = ++state.generation;
          return read(
            "circle",
            "书友圈刷新失败",
            () => port.listCircleFeed(filter, cursor ? 1 : pages, sort, cursor),
            ({ items, hasMore, nextCursor }) => {
              if (state !== circleQuery.current || generation !== state.generation) return;
              setCircleHasMore(commitTimelinePage(state, pages, cursor, nextCursor, hasMore));
              const visible = items.filter(
                (entry) =>
                  !deniedBooks.current.has(`booklist:${entry.id}`) &&
                  (!entry.coReadingSlug ||
                    !deniedBooks.current.has(readingKey(entry.coReadingSlug))),
              );
              setCircleFeed((prev) => (cursor ? mergePage(prev, visible) : visible));
            },
            { section: "circle", retry: () => void refresh(older, filter, sort) },
          );
        },
      );
    },
    [port, read],
  );

  const refreshLobby = useCallback(
    async function reloadLobby(): Promise<boolean> {
      if (changingSession.current) return false;
      const results = await Promise.all([
        coalesce(pendingReads.current, "lobby", "", () =>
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
            { section: "room", retry: () => void reloadLobby() },
          ),
        ),
        refreshCircle(),
      ]);
      return results.every(Boolean);
    },
    [port, read, refreshCircle],
  );

  const refreshLibrary = useCallback(
    async function load(edition = libraryRequest.current.requested) {
      if (changingSession.current) return false;
      libraryRequest.current.requested = edition;
      const generation = ++libraryRequest.current.generation;
      const current = () => generation === libraryRequest.current.generation;
      setLibrary((prev) => ({ ...prev, editionLoading: true, editionError: null }));
      setToasts((prev) => prev.filter((item) => item.id !== "works"));
      try {
        const works = await port.listLibraryWorks(edition || undefined);
        if (!current()) return true;
        setLibrary({ edition, works, editionLoading: false, editionError: null });
        return true;
      } catch {
        if (!current()) return true;
        const editionError = "文库作品加载失败，请重试";
        setLibrary((prev) => ({ ...prev, editionLoading: false, editionError }));
        offerRetry("works", editionError, () => {
          if (current()) void load(edition);
        });
        return false;
      }
    },
    [offerRetry, port],
  );

  const loadSalon = useCallback(
    async (query = salonQuery.current.query, refreshSpace = false, older = false) => {
      if (changingSession.current) return false;
      const { kind, month, sort } = query;
      const previous = salonQuery.current.query;
      if (previous.kind !== kind || previous.month !== month || previous.sort !== sort) {
        salonQuery.current = timeline(query);
        older = false;
        setSalonByKind((prev) => ({ ...prev, [kind]: [] }));
        setSalonHasMore({});
      }
      const state = salonQuery.current;
      const cursor = older ? (state.nextCursor ?? undefined) : state.pages === 1 ? null : undefined;
      const pages = older ? state.pages + 1 : state.pages;
      const posts = coalesce(
        pendingReads.current,
        "salon",
        JSON.stringify([kind, month, sort, pages, cursor]),
        async () => {
          const generation = ++state.generation;
          const current = () => state === salonQuery.current && generation === state.generation;
          setSalonLoadingByKind({ folio: false, note: false, thread: false, [kind]: true });
          setSalonErrorByKind((prev) => ({ ...prev, [kind]: null }));
          try {
            const page = await port.listSalonPosts(
              kind,
              month || undefined,
              cursor ? 1 : pages,
              sort,
              cursor,
            );
            if (!current()) return true;
            const { items, hasMore, nextCursor } = page;
            if ("_cache" in page) recordListCache("salon", page._cache);
            setSalonHasMore({
              [kind]: commitTimelinePage(state, pages, cursor, nextCursor, hasMore),
            });
            setSalonByKind((prev) => ({
              ...prev,
              [kind]: cursor ? mergePage(prev[kind], items) : items,
            }));
            return true;
          } catch (error) {
            if (!current()) return true;
            const failure = listFailure(error);
            setListIssues((prev) => ({ ...prev, salon: failure.issue }));
            setSalonErrorByKind((prev) => ({ ...prev, [kind]: failure.message }));
            return false;
          } finally {
            if (current()) setSalonLoadingByKind((prev) => ({ ...prev, [kind]: false }));
          }
        },
      );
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

  // The space unmounts between tabs. Match its initial controls instead of
  // paging the previous tab visit's hidden month or reply sort.
  const enterSalon = useEffectEvent(() => {
    const kind = salonDraftText ? "note" : "folio";
    const query = salonQuery.current.query;
    if (query.kind !== kind || query.month || query.sort !== "recent") {
      void loadSalon({ kind, month: "", sort: "recent" });
    }
  });
  useEffect(() => {
    if (activeTab === "powlshaw") enterSalon();
  }, [activeTab]);

  const refreshOnlineFeeds = useCallback(async () => {
    if (changingSession.current) return;
    await Promise.all([
      refreshLobby(),
      loadSalon(undefined, true),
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
    async (fresh = true) => {
      const generation = ++updateGeneration.current;
      const info: AppUpdateInfo =
        "checkAppUpdate" in port && typeof port.checkAppUpdate === "function"
          ? await port.checkAppUpdate(fresh)
          : await port.checkForAppUpdate(fresh);
      if (generation === updateGeneration.current) setUpdateInfo(info);
      if (fresh && info.status === "unavailable") throw new Error("暂时无法检查更新");
      return info;
    },
    [port],
  );

  const closeReader = useCallback(
    (keepPendingOpen = false) => {
      if (!keepPendingOpen) cancelPendingOpen();
      syncSystemChrome(resolveShellSurfaceHex(appearance.interfacePaper, isDark), !isDark, false);
      void port.setSelectionMenuSuppressed(false).catch(() => {});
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
    [
      appearance.interfacePaper,
      cancelPendingOpen,
      clearBookTypography,
      isDark,
      port,
      syncSystemChrome,
    ],
  );

  const resetOverlays = useCallback(() => {
    setRevocationGeneration(++overlayGeneration.current);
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
      setAutoSyncDraft(null);
      if (previous !== undefined || driveAttempt.current) invalidateByosConnection();
      requests.current.clear();
      pendingReads.current.clear();
      statsRead.current = { dirty: true, version: 0 };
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
      setCircleHasMore(false);
      circleQuery.current = timeline<CircleQuery>({ filter: "all", sort: "recent" });
      setBulletins([]);
      setLibraryEditions([]);
      libraryRequest.current = { generation: libraryRequest.current.generation + 1, requested: "" };
      setLibrary(emptyLibrary);
      setSalonByKind({ folio: [], note: [], thread: [] });
      setListCache({});
      setListIssues({});
      salonQuery.current = timeline<SalonQuery>({ kind: "folio", month: "", sort: "recent" });
      setSalonHasMore({});
      setSalonLoadingByKind({ folio: false, note: false, thread: false });
      setSalonErrorByKind({ folio: null, note: null, thread: null });
      setToasts((prev) =>
        prev.filter((item) =>
          ["cloud", "sync", "local", "revocation", "groups", "fonts", "watchRoots"].includes(
            item.id,
          ),
        ),
      );
      return true;
    },
    [closeReader, invalidateByosConnection, resetOverlays, resetWishAccount],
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
    if (!sameView() || changingSession.current) throw new Error("账号切换中，请稍后重试");
    const request = ++sessionRequest.current;
    sessionWriteInFlight.current = true;
    changingSession.current = true;
    try {
      const user = await action();
      if (request !== sessionRequest.current) return;
      applySession(user, true);
      notify(message(user), "success");
    } finally {
      if (request === sessionRequest.current) {
        sessionWriteInFlight.current = false;
        changingSession.current = false;
        if (currentSession.current === undefined) void verifySession(true);
        else refreshAccount();
      }
    }
  }

  async function logout() {
    if (!sameView() || sessionWriteInFlight.current) return;
    const request = ++sessionRequest.current;
    sessionWriteInFlight.current = true;
    changingSession.current = true;
    // Native deactivation can succeed before secure storage cleanup fails.
    flushSync(() => applySession(null, true));
    let inactive = false;
    try {
      await port.logout();
      inactive = true;
    } catch {
      if (request !== sessionRequest.current) return;
      // Only resume guest reads if the native partition really was closed.
      inactive = await port.getSession().then(
        (value) => !value?.authenticated,
        () => false,
      );
      if (request === sessionRequest.current) setSessionIssue("logout");
    } finally {
      if (request === sessionRequest.current) {
        sessionWriteInFlight.current = false;
        // Allow another logout attempt even if reads must remain suspended.
        changingSession.current = !inactive;
        if (inactive) refreshAccount();
      }
    }
  }

  const syncCloud = useCallback(() => {
    const current = captureByosOwner();
    if (!current()) return Promise.resolve();
    const account = accountGeneration.current;
    const connection = byosConnectionGeneration.current;
    const pending = syncInFlight.current;
    if (pending?.account === account && pending.connection === connection) return pending.result;
    const result = port
      .triggerByosSync()
      .then((next) => {
        if (!current()) return;
        requests.current.delete("cloudStatus");
        setByos(withSyncPreference(next));
        void refreshAllLocal();
        notify(next.conflicts.length ? "云盘同步完成，有冲突待处理" : "云盘同步完成", "success");
      })
      .catch((error: unknown) => {
        if (current()) throw error;
      })
      .finally(() => {
        if (syncInFlight.current?.result === result) syncInFlight.current = null;
      });
    syncInFlight.current = { account, connection, result };
    return result;
  }, [captureByosOwner, notify, port, refreshAllLocal]);

  const startCloud = useCallback(
    async function start() {
      const current = captureByosOwner();
      const retry = () => {
        if (current()) void start();
      };
      try {
        const cloud = withSyncPreference(await port.getByosStatus());
        if (!current()) return;
        setByos(cloud);
        if (!cloud.connected || !cloud.autoSyncOnLaunch) return;
        if (!navigator.onLine) {
          offerRetry("sync", "当前离线，云盘尚未同步", retry);
          return;
        }
        try {
          await syncCloud();
        } catch {
          if (current()) offerRetry("sync", "云盘自动同步失败", retry);
        }
      } catch {
        if (current()) offerRetry("cloud", "云盘状态读取失败", retry);
      }
    },
    [captureByosOwner, offerRetry, port, syncCloud],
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
    const connection = byosConnectionGeneration.current;
    void port
      .getCachedSession()
      .catch(() => null)
      .then((cached) => {
        if (changingSession.current || sessionRequest.current !== expected) return;
        applySession(cached);
        void refreshPartition();
        void verifySession(false, true).then(() => {
          if (connection === byosConnectionGeneration.current) void startCloud();
        });
      });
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
      void verifySession(true);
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
  }, [verifySession]);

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
      if (book.origin === "coreading" && overlayGeneration.current !== revocationGeneration) return;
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
      revocationGeneration,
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
    const eventKey = payload.bookRef || payload.bookId;
    if (!eventKey) return;
    // A restore can arrive under the remote ref after the local shelf row is gone.
    const ref = denials.current.has(eventKey)
      ? eventKey
      : ([...denials.current].find(
          ([, denial]) => denial.aliases.has(eventKey) || denial.aliases.has(payload.bookId),
        )?.[0] ?? eventKey);
    const previous = denials.current.get(ref);
    const aliases = new Set(previous?.aliases);
    const learn = (...ids: (string | null | undefined)[]) => {
      for (const id of ids) if (id) aliases.add(id);
    };
    learn(payload.bookId, payload.bookRef, payload.bookSlug);
    // A local id can be the only identifier in the event. Resolve it to the
    // remote key before looking up the lobby slug used by circle entries.
    for (const book of books) {
      if (book.origin === "coreading" && aliases.has(book.id)) {
        learn(book.coReadingBookId, book.coReadingSlug);
      }
    }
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
      for (const id of ["lobby", "circle", "salon"]) pendingReads.current.delete(id);
      if (started.current && !changingSession.current) {
        void refreshPartition();
        void refreshLobby();
        void loadSalon();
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
    for (const id of ["lobby", "circle", "salon"]) pendingReads.current.delete(id);
    ++salonQuery.current.generation;
    ++circleQuery.current.generation;
    flushSync(() => {
      // Invalidate cached search results and outstanding community reads. Only an
      // account reset may remount the shell or discard unrelated local drafts.
      setRevocationGeneration(++overlayGeneration.current);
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
            !(takenDown && entry.kind === "coreading_bubble" && !entry.coReadingSlug) &&
            !denied.has(`booklist:${entry.id}`) &&
            (!entry.coReadingSlug || !denied.has(readingKey(entry.coReadingSlug))),
        ),
      );
    });
    if (takenDown && port.clearShareCacheForBook) {
      const scope = currentSession.current?.accountScope;
      for (const id of aliases) {
        void port.clearShareCacheForBook(id, scope ?? undefined).catch(() => {
          // Older native builds do not expose the optional cache command.
        });
      }
    }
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
      void loadSalon();
    }
  });

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const subscription = import("@tauri-apps/api/event")
      .then(async ({ listen }) => {
        const unlistenRevocation = await listen<RevocationEvent>("ps-revocation", ({ payload }) => {
          if (!disposed) handleRevocation(payload);
        });
        const unlistenOAuth = await listen<unknown>("ps-oauth-callback", ({ payload }) => {
          if (!disposed) {
            window.dispatchEvent(new CustomEvent("ps-oauth-callback", { detail: payload }));
          }
        });
        return () => {
          unlistenRevocation();
          unlistenOAuth();
        };
      })
      .catch(() => {
        if (!disposed)
          offerRetry("revocation", "共读下架提醒连接失败", () => setListenerVersion((v) => v + 1));
        return () => {};
      });
    return () => {
      disposed = true;
      void subscription.then((cleanup) => cleanup());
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

  const sharePng = useCallback(
    (filename: string, base64Png: string, bookKey?: string, scopeKey?: string) =>
      port.sharePng(filename, base64Png, bookKey, scopeKey),
    [port],
  );
  const copyPng = useCallback(
    (filename: string, base64Png: string, bookKey?: string, scopeKey?: string) =>
      port.copyPng(filename, base64Png, bookKey, scopeKey),
    [port],
  );
  const setSelectionMenuSuppressed = useCallback(
    (suppressed: boolean) => {
      void port.setSelectionMenuSuppressed(suppressed).catch(() => {});
    },
    [port],
  );
  const commitByosConnection = useCallback(
    (next: ByosStatus, autoSyncOnLaunch = next.autoSyncOnLaunch ?? true) => {
      if (!next.connected) throw new Error("云盘连接未完成");
      invalidateByosConnection();
      setAutoSyncDraft(null);
      setByos({ ...next, autoSyncOnLaunch });
      try {
        localStorage.setItem(autoSyncKey, String(autoSyncOnLaunch));
      } catch {
        notify("云盘已连接，启动同步偏好未能保存", "error");
      }
    },
    [invalidateByosConnection, notify],
  );
  const onStartGoogleDriveAuth = useCallback(async () => {
    if (accountVersion !== accountGeneration.current || changingSession.current)
      throw new Error("账号切换中，请稍后重试");
    invalidateByosConnection();
    const current = captureByosOwner();
    const { started, nonce, expiresAtMs } = await port.startGoogleDriveAuth();
    if (
      !started ||
      !nonce ||
      !Number.isFinite(expiresAtMs) ||
      expiresAtMs <= Date.now() ||
      !current()
    ) {
      if (nonce) await port.byosGdriveCancelAuth(nonce);
      throw new Error("gdrive_invalid_state");
    }
    driveAttempt.current = { nonce, expiresAtMs, finishing: false };
    return { started, nonce, expiresAtMs };
  }, [accountVersion, captureByosOwner, invalidateByosConnection, port]);
  const onCancelGoogleDriveAuth = useCallback(
    async (nonce: string) => {
      if (driveAttempt.current?.nonce === nonce) {
        driveAttempt.current = null;
        setAutoSyncDraft(null);
        invalidateByosConnection();
      }
      await port.byosGdriveCancelAuth(nonce);
    },
    [invalidateByosConnection, port],
  );
  const onFinishGoogleDriveAuth = useCallback(
    async (input: Parameters<typeof port.finishGoogleDriveAuth>[0]) => {
      const attempt = driveAttempt.current;
      const current = captureByosOwner();
      if (!current() || !attempt || attempt.nonce !== input.nonce || attempt.finishing)
        throw new Error("gdrive_invalid_state");
      if (attempt.expiresAtMs <= Date.now()) {
        await onCancelGoogleDriveAuth(attempt.nonce);
        throw new Error("gdrive_invalid_state");
      }
      attempt.finishing = true;
      try {
        const next = await port.finishGoogleDriveAuth(input);
        if (
          !current() ||
          driveAttempt.current !== attempt ||
          attempt.expiresAtMs <= Date.now() ||
          next.provider !== "gdrive"
        )
          throw new Error("gdrive_invalid_state");
        driveAttempt.current = null;
        commitByosConnection(next, input.autoSyncOnLaunch);
        if (next.conflicts.length) {
          notify("Google Drive 已连接，请先处理同步冲突");
          return;
        }
      } finally {
        if (driveAttempt.current === attempt) driveAttempt.current = null;
      }

      // The launch preference only affects future launches. A failed first sync
      // can be retried without repeating a successful authorization.
      const connected = captureByosOwner();
      const initialSync = async () => {
        if (!connected()) return;
        try {
          await syncCloud();
        } catch {
          if (connected())
            offerRetry("sync", "Google Drive 已连接，首次同步失败", () => void initialSync());
        }
      };
      await initialSync();
    },
    [
      captureByosOwner,
      commitByosConnection,
      notify,
      offerRetry,
      onCancelGoogleDriveAuth,
      port,
      syncCloud,
    ],
  );
  const onTakePendingOAuthUrl = useCallback(() => port.takePendingOAuthUrl(), [port]);

  const apiOriginActions = useMemo(
    () => ({
      getApiOrigin: () => port.getApiOrigin(),
      setApiOrigin: (origin: string | null) => port.setApiOrigin(origin),
      probeApiOrigin: (origin?: string | null) => port.probeApiOrigin(origin),
    }),
    [port],
  );

  async function onCustomFontsChange(fonts?: readonly CustomReadingFont[]) {
    if (!fonts) {
      await refreshFonts();
      return;
    }
    deviceRequests.current.delete("fonts");
    setCustomFonts(fonts);
  }

  async function importCustomFontFile(file: File) {
    const font = await port.importCustomFontFile(file);
    // ReaderFontFaces in both reader shells follows this list, including the first import.
    deviceRequests.current.delete("fonts");
    setCustomFonts((prev) => [...prev.filter((entry) => entry.id !== font.id), font]);
    notify(`已导入字体「${font.name}」`, "success");
  }

  async function importCustomFont() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".ttf,.otf,.woff,.woff2,.ttc,font/*,application/octet-stream";
    input.hidden = true;
    document.body.append(input);
    try {
      const file = await new Promise<File | null>((resolve) => {
        input.onchange = () => resolve(input.files?.[0] ?? null);
        input.oncancel = () => resolve(null);
        input.click();
      });
      if (file) await importCustomFontFile(file);
    } finally {
      input.remove();
    }
  }

  async function removeCustomFont(id: string) {
    await port.removeCustomFont(id);
    deviceRequests.current.delete("fonts");
    setCustomFonts((prev) => prev.filter((font) => font.id !== id));
    if (typography.fontKey === id) updateReaderPrefs({ fontKey: DEFAULT_TYPOGRAPHY_PREFS.fontKey });
    notify("字体已移除", "success");
  }

  async function importBooks(message: string, action: () => Promise<readonly ShelfBook[]>) {
    if (importBusy.current) return;
    importBusy.current = true;
    setImportNotice(null);
    setImportingNote(message);
    let reported = false;
    const stop = onImportFailures((report) => {
      if (!report.failures.length) return;
      reported = true;
      setImportNotice(importFailureNotice(report));
    });
    try {
      const imported = await action();
      if (!imported.length) return;
      await Promise.all([refreshPartition(), refreshGroups()]);
      if (!reported) notify(`已导入 ${imported.length} 本书`, "success");
    } catch (error) {
      // A dropped batch may have completed earlier files before the first error.
      void refreshShelf().catch(() => {});
      if (!reported) setImportNotice(importErrorMessage(error, "导入失败，请检查文件后重试"));
    } finally {
      stop();
      importBusy.current = false;
      setImportingNote(null);
    }
  }

  const importPicker = (mode: ShelfBook["storageMode"]) =>
    importBooks("正在导入书籍并提取封面…", () => port.importFromNativePicker(mode));

  const readingTools = {
    customFonts,
    onCustomFontsChange,
    onImportCustomFontFile: importCustomFontFile,
    onImportCustomFont: importCustomFont,
    onRemoveCustomFont: removeCustomFont,
    onSavePng: savePng,
    onSharePng: sharePng,
    onCopyPng: copyPng,
    onSelectionMenuSuppressed: setSelectionMenuSuppressed,
  };

  const sameView = () => accountVersion === accountGeneration.current;
  const sameOverlay = () => sameView() && revocationGeneration === overlayGeneration.current;
  const currentAccount = (generation: number) =>
    generation === accountGeneration.current && !changingSession.current;
  async function commitCircle(action: () => Promise<unknown>, message?: string) {
    await action();
    if (!sameOverlay()) return;
    if (message) notify(message, "success");
    pendingReads.current.delete("circle");
    void refreshCircle();
  }

  async function onDownloadBook(bookId: string) {
    const generation = accountGeneration.current;
    const current = () =>
      currentAccount(generation) && sameOverlay() && !deniedBooks.current.has(readingKey(bookId));
    if (!current()) return;
    try {
      await port.downloadCoReadingOffline(bookId);
    } catch (error) {
      // The initiating sheet owns the retry action.
      if (current()) throw error;
      return;
    }
    if (!current()) return;
    pendingReads.current.delete("lobby");
    await Promise.all([refreshPartition(), refreshLobby()]);
    if (current()) notify("整本共读内容已离线就绪", "success");
  }

  async function removeBooks(bookIds: readonly string[]) {
    const generation = accountGeneration.current;
    if (!sameView() || changingSession.current) return;
    const removed = new Set(bookIds);
    const linkedIds = new Set<string>();
    const linkedSlugs = new Set<string>();
    for (const book of books) {
      if (!removed.has(book.id)) continue;
      if (book.origin === "coreading") linkedIds.add(book.id);
      if (book.coReadingBookId) linkedIds.add(book.coReadingBookId);
      if (book.coReadingSlug) linkedSlugs.add(book.coReadingSlug);
    }
    try {
      await port.removeBooks(bookIds);
    } catch (error) {
      if (!currentAccount(generation)) return;
      if (bookIds.length > 1) {
        // Earlier files may already be gone. Keep only the remaining rows selected for retry.
        pendingReads.current.delete("lobby");
        await Promise.all([refreshPartition(), refreshGroups(), refreshLobby()]);
        if (!currentAccount(generation)) return;
      } else notify("移除书籍失败，请重试", "error");
      // The action sheet closes on resolution and offers Retry on rejection.
      throw error;
    }
    if (!currentAccount(generation)) return;
    setBooks((prev) => prev.filter((book) => !removed.has(book.id)));
    if (linkedIds.size || linkedSlugs.size) {
      setLobbyBooks((prev) =>
        prev.map((book) =>
          linkedIds.has(book.id) || linkedSlugs.has(book.slug)
            ? { ...book, offlineCached: false }
            : book,
        ),
      );
    }
    pendingReads.current.delete("lobby");
    await Promise.all([refreshPartition(), refreshGroups(), refreshLobby()]);
    if (currentAccount(generation)) notify("已从书架移除（你的笔记已安全保留）");
  }

  const clearExtraDim = useCallback(() => {
    if (!typography.extraDim) return;
    const next: ReaderTypographyPrefs = { ...typography, extraDim: 0 };
    setTypography(next);
    queueTypographySave(next);
  }, [typography, queueTypographySave]);

  const toggleDarkQuick = useCallback(() => {
    const target = isDark ? "light" : "dark";
    if (target === "light") clearExtraDim();
    const nextPref = target === systemTheme ? "system" : target;
    const next = {
      ...appearance,
      themePreference: nextPref as AppearancePrefs["themePreference"],
    };
    setAppearance(next);
    queueAppearanceSave(next);
  }, [appearance, isDark, queueAppearanceSave, systemTheme, clearExtraDim]);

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
  async function refreshAfterMarkWrite() {
    if (!sameView() || changingSession.current) return;
    invalidateStats();
    await Promise.all([refreshMarks(), refreshCloudStatus()]);
  }

  const noteActions: Pick<ProfileDashboardViewProps, "onUpdateMark" | "onDeleteMark"> = {
    onUpdateMark: async (mark, patch) => {
      if (!sameView() || changingSession.current) return;
      await port.upsertMark({ ...mark, ...patch });
      await refreshAfterMarkWrite();
    },
    onDeleteMark: async (markId, partition) => {
      if (!sameView() || changingSession.current) return;
      await port.deleteMark(markId, partition);
      await refreshAfterMarkWrite();
    },
  };

  async function readCommunity<T>(load: () => Promise<T>): Promise<T> {
    if (!sameOverlay() || changingSession.current) throw new Error("暂时无法查看");
    const result = await load();
    if (!sameOverlay() || changingSession.current) throw new Error("暂时无法查看");
    return result;
  }

  const communityListIssues: CoReadingViewProps["listIssues"] = {
    ...(listIssues.room ? { room: listIssues.room } : {}),
    ...(listIssues.circle ? { circle: listIssues.circle } : {}),
  };
  const spaceListCache: NonNullable<PowlshawSpaceViewProps["listCache"]> = {
    ...(listCache.salon ? { salon: listCache.salon } : {}),
    ...(listCache.library ? { library: listCache.library } : {}),
    ...(listCache.bulletins ? { bulletins: listCache.bulletins } : {}),
  };
  const community: CoReadingViewProps & {
    revocationGeneration: number;
    onCircleQueryChange: (filter: CircleFilter, sort?: SalonSortOption) => Promise<void>;
  } = {
    listIssues: communityListIssues,
    revocationGeneration,
    onCircleQueryChange: (filter, sort) => requireRefresh(refreshCircle(false, filter, sort)),
    session,
    onCheckSession,
    ...readingTools,
    onOpenWishDrawer: showWishes,
    wishCount: wishes.items.length,
    isLoggedIn: Boolean(session?.authenticated),
    isOffline,
    lobbyBooks,
    shelfBooks: books,
    circleFeed,
    circleHasMore,
    onLoadOlderCircle: () => requireRefresh(refreshCircle(true)),
    onRequireLogin: () => setAuthModalOpen(true),
    onRefreshLobby: () => requireRefresh(refreshLobby()),
    onEnrollBook: async (bookId) => {
      await port.enrollCoReadingBook(bookId);
      if (!sameOverlay() || deniedBooks.current.has(readingKey(bookId))) return;
      notify("报名成功", "success");
      void refreshPartition();
      pendingReads.current.delete("lobby");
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
    onDownloadOffline: onDownloadBook,
    onLoadMatrix: (bookId) => readCommunity(() => port.listCoReadingMatrix(bookId)),
    onLoadEssays: (bookId) => readCommunity(() => port.listCoReadingEssays(bookId)),
    onLoadEssayDetail: (essayId) => readCommunity(() => port.getCoReadingEssayDetail(essayId)),
    onSaveEssay: (input) => readCommunity(() => port.saveCoReadingEssay(input)),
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

  const selectSalon = (
    kind: SalonKind,
    month?: string,
    sort?: SalonSortOption,
    refreshSpace = false,
  ) => {
    const previous = salonQuery.current.query;
    return requireRefresh(
      loadSalon(
        {
          kind,
          month: month ?? (previous.kind === kind ? previous.month : ""),
          sort: sort ?? previous.sort,
        },
        refreshSpace,
      ),
    );
  };
  const space: PowlshawSpaceViewProps = {
    listCache: spaceListCache,
    revocationGeneration,
    onRetryEdition: () => requireRefresh(refreshLibrary()),
    isDeniedWork: () => !sameView() || changingSession.current,
    isLoggedIn: Boolean(session?.authenticated),
    isOffline,
    isDark,
    interfacePaper: appearance.interfacePaper,
    readerPrefs: typography,
    bulletins,
    salonByKind,
    salonLoadingByKind,
    salonErrorByKind,
    onLoadSalonDetail: async (postId, cursor) => {
      if (!sameOverlay() || changingSession.current) return null;
      const post = await port.getSalonPostDetail(postId, cursor);
      if (!sameOverlay() || changingSession.current || !post || post.id !== postId) return null;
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
    ...editionState,
    onRequireLogin: () => setAuthModalOpen(true),
    onSelectSalonKind: selectSalon,
    onSortChange: (kind, sort) => selectSalon(kind, undefined, sort),
    salonHasMore,
    onLoadOlderSalon: (kind, sort) => {
      const query = salonQuery.current.query;
      // A load-more callback from an earlier render must not reverse a newer selection.
      if (query.kind !== kind || (sort && sort !== query.sort)) return Promise.resolve();
      return requireRefresh(loadSalon(query, false, true));
    },
    onPublishSalonNote: async (input) => {
      const kind = input.kind ?? "note";
      const created = await port.publishSalonNote({ ...input, kind });
      if (!sameOverlay()) return false as const;
      if (created.pendingSync) {
        notify("尚未发布。请联网后在支持发布的客户端手动发布。");
        return false as const;
      }
      const activeQuery = salonQuery.current.query;
      if (activeQuery.kind === kind) {
        ++salonQuery.current.generation;
        pendingReads.current.delete("salon");
        if (activeQuery.month || activeQuery.sort === "reply") {
          void loadSalon();
          notify(kind === "thread" ? "讨论已发布" : "随笔已发布", "success");
          return;
        }
      }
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
    onSelectEdition: async (slug) => {
      if (!sameView() || changingSession.current) return;
      await requireRefresh(refreshLibrary(slug));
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
    onRefresh: (kind, month, sort) => selectSalon(kind, month, sort, true),
    initialNoteDraft: salonDraftText,
    onClearInitialNoteDraft: () => setSalonDraftText(null),
  };

  const readerProps: UnifiedReaderViewProps | null = activeBook
    ? {
        initialLocation: readerLocation(openTarget),
        jumpRequest: readerLocation(jumpRequest),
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
          const generation = accountGeneration.current;
          const current = () =>
            currentAccount(generation) && !isWithdrawn(activeBook, deniedBooks.current);
          if (!sameView() || !current()) return;
          try {
            await port.setBookHideAnnotations(activeBook.id, hide);
          } catch {
            if (current()) notify("批注显示设置保存失败，请重试", "error");
            return;
          }
          if (!current()) return;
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
              invalidateStats();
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
          if (!sameView() || changingSession.current) throw new Error("暂时无法保存");
          const saved = await port.upsertMark(mark);
          await refreshAfterMarkWrite();
          return saved;
        },
        onDeleteMark: noteActions.onDeleteMark,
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
                shelfLoadState={shelfLoadState}
                onRetryShelf={refreshShelf}
                groups={groups}
                isOffline={isOffline}
                largeText={appearance.largeText}
                importingNote={importingNote}
                importNotice={importNotice}
                onDismissImportNotice={() => setImportNotice(null)}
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
                onRemoveBooks={removeBooks}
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
                onDownloadCoReading={onDownloadBook}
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
                {...apiOriginActions}
                session={session}
                isDark={isDark}
                appearance={appearance}
                stats={stats}
                books={books}
                marks={marks}
                inbox={inbox}
                byos={byos}
                onStartGoogleDriveAuth={onStartGoogleDriveAuth}
                onCancelGoogleDriveAuth={onCancelGoogleDriveAuth}
                onFinishGoogleDriveAuth={onFinishGoogleDriveAuth}
                onTakePendingOAuthUrl={onTakePendingOAuthUrl}
                storage={storage}
                appLock={appLock}
                watchRoots={watchRoots}
                devices={devices}
                onToggleDark={toggleDarkQuick}
                onUpdateAppearance={(patch) => {
                  if (patch.themePreference === "light") clearExtraDim();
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
                  if (!sameView() || changingSession.current) return;
                  invalidateByosConnection();
                  const current = captureByosOwner();
                  const autoSyncOnLaunch =
                    input.autoSyncOnLaunch ?? autoSyncDraft ?? byos.autoSyncOnLaunch ?? true;
                  const next = await port.configureByos({
                    ...input,
                    autoSyncOnLaunch,
                  });
                  if (current()) commitByosConnection(next, autoSyncOnLaunch);
                }}
                autoSyncOnLaunch={autoSyncDraft ?? byos.autoSyncOnLaunch ?? true}
                onToggleAutoSync={(enabled) => {
                  if (!sameView() || changingSession.current) return;
                  if (!byos.connected || driveAttempt.current) {
                    setAutoSyncDraft(enabled);
                    return;
                  }
                  localStorage.setItem(autoSyncKey, String(enabled));
                  setByos((prev) => ({ ...prev, autoSyncOnLaunch: enabled }));
                }}
                onTestByosConnection={(input) => port.testByosConnection(input)}
                onTriggerByosSync={syncCloud}
                onResolveConflict={async (id, res) => {
                  if (!sameView() || changingSession.current) return;
                  const current = captureByosOwner();
                  const next = await port.resolveByosConflict(id, res);
                  if (!current()) return;
                  requests.current.delete("cloudStatus");
                  setByos(withSyncPreference(next));
                  notify("冲突已处理", "success");
                  void refreshPartition();
                }}
                onDisconnectByos={async () => {
                  if (!sameView() || changingSession.current) return;
                  invalidateByosConnection();
                  const current = captureByosOwner();
                  const next = await port.disconnectByos();
                  if (!current()) return;
                  invalidateByosConnection();
                  setAutoSyncDraft(null);
                  setByos(withSyncPreference(next));
                  notify("已断开云盘连接");
                }}
                onExportBackup={(inc) => port.exportLocalBackup(inc)}
                {...(isTauriRuntime()
                  ? {
                      onImportBackup: async (request) => {
                        const generation = accountGeneration.current;
                        if (!sameView() || changingSession.current)
                          throw new Error("暂时无法恢复备份");
                        const result = await port.importLocalBackup(request);
                        if ((result.restored || "undone" in result) && currentAccount(generation)) {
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
                    await refreshWatchRoots();
                    await Promise.all([refreshPartition(), refreshGroups()]);
                  }
                }}
                onRemoveWatchRoot={async (id) => {
                  await port.removeWatchRoot(id);
                  await refreshWatchRoots();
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
          <ReaderSurfaceErrorBoundary key={openTarget?.key} onClose={closeReader}>
            <LazyUnifiedReaderView {...readerProps} />
          </ReaderSurfaceErrorBoundary>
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
              onSharePng={sharePng}
              onCopyPng={copyPng}
              onClose={() => setNotesOpen(false)}
            />
          </Suspense>
        )}

        {authModalOpen && !privateScreen && (
          <Suspense fallback={null}>
            <NativeAuthModal
              onProbeConnection={apiOriginActions.probeApiOrigin}
              ref={authModalRef}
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
            key={backgroundMaskActive ? "veil" : "pin"}
            locked={isAppLocked && !backgroundMaskActive}
            privacyMaskOnly={backgroundMaskActive}
            onVerifyPin={async (pin) => {
              if (verifyingPin.current || document.visibilityState !== "visible") return false;
              const epoch = lockEpoch.current;
              verifyingPin.current = true;
              verifiedEpoch.current = null;
              try {
                await lockEvents.current;
                if (epoch !== lockEpoch.current) return false;
                const valid = await port.verifyAppLockPin(pin);
                if (epoch !== lockEpoch.current || !valid || document.visibilityState !== "visible")
                  return false;
                verifiedEpoch.current = epoch;
                return true;
              } catch {
                if (epoch === lockEpoch.current) setAppLockLoaded("error");
                return false;
              } finally {
                verifyingPin.current = false;
              }
            }}
            onUnlocked={() => {
              if (
                verifiedEpoch.current !== lockEpoch.current ||
                document.visibilityState !== "visible"
              )
                return;
              verifiedEpoch.current = null;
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
