import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { App as CapApp } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";
import { SecureStorage } from "@aparajita/capacitor-secure-storage";
import { changeTheme } from "@powlshaw/contracts";
import {
  BookshelfView,
  CommunityIndexView,
  CoReadingView,
  MobileShellFrame,
  ProfileView,
  type PrimaryTab,
} from "@/components/ShellChrome";
import { AppearanceSettingsView } from "@/components/AppearanceSettingsView";
import { ByosSyncPanel, type ByosProviderId } from "@/components/ByosSyncPanel";
import { oauth, type Authorization } from "@/byos";
import { SITE_ORIGIN } from "@/co-reading";
import { COMMUNITY_USER_AGENT, exchangeSessionCode, isCommunityUrl } from "@/community";
import {
  ConflictMergeSheet,
  type ConflictItem,
  type ConflictResolution,
} from "@/components/ConflictMergeSheet";
import type { SalonNoteDraftPayload } from "@/components/SalonNoteDrawer";
import { TakenDownPlate } from "@/components/TakenDownPlate";
import { Icon } from "@/components/primitives";
import { triggerBlobDownload } from "@/stats/exlibris-export";
import type { BunkoBookItem } from "@/components/BunkoCover";
import { AllNotesView } from "@/notes/AllNotesView";
import { ComicReaderView } from "@/reader/ComicReaderView";
import { GoldenReaderView } from "@/reader/GoldenReaderView";
import type { P0BRaceReport } from "@/reader/P0BRaceHarness";
import { FullYearCalendarSheet } from "@/stats/ReadingCalendarView";
import {
  bindBackStack,
  DeviceBridge,
  InboundImport,
  snapshotBack,
  stagingByteSource,
  type BackStack,
} from "@/native";
import {
  applyPersonalSliceToSnapshot,
  BUNDLED_GOLDEN_BOOKS,
  DEFAULT_READER_PREFS,
  enqueueDurableSalonNote,
  enqueueSaveGoldenState,
  exportPersonalPartitionBackup,
  flushDurableSalonOutbox,
  hydrateAccountBooksFromPartition,
  importLocalBookFile,
  importPersonalPartitionBackup,
  importStagedBookSource,
  isPersonalBook,
  loadAccountPartitionState,
  loadAccountSalonOutbox,
  loadGoldenState,
  recordPersonalMarkDeletion,
  resolveNativePersonalConflict,
  runByosCloudSync,
  stripAccountDataFromSnapshot,
  subscribeBookRevocation,
  syncAccountCoReadingBooks,
  triggerImmediateBookPurge,
  type BookProgress,
  type GoldenStateSnapshot,
  type PersistedSalonOutboxEntry,
  type ReaderPrefs,
  type StoredBook,
  type StoredMark,
} from "@/storage/golden-store";
import type { BlindTestMode, SpecimenBoardId } from "@/specimens/SpecimenLab";
import type { InterfacePaper } from "@/lib/mobile-tokens";

const ENABLE_P0B_HARNESS = import.meta.env.DEV || import.meta.env.VITE_ENABLE_P0B_HARNESS === "1";

const LazySpecimenLab = import.meta.env.DEV
  ? lazy(() =>
      import("@/specimens/SpecimenLab").then((m) => ({
        default: m.SpecimenLab,
      })),
    )
  : null;

const VALID_PAPERS = new Set<InterfacePaper>(["washi", "porcelain", "dawn", "gallery"]);
const VALID_BOARDS = new Set<SpecimenBoardId>([
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
  "G",
  "A+",
  "B+",
  "C+",
  "D+",
  "E+",
  "F+",
]);
const VALID_BLIND = new Set<BlindTestMode>(["none", "quarter", "grayscale", "nologo"]);

function normalizeBoardParam(raw: string | null): SpecimenBoardId | null {
  if (!raw) return null;
  const normalized = raw.replace(/\s+$/, "+").toUpperCase() as SpecimenBoardId;
  return VALID_BOARDS.has(normalized) ? normalized : null;
}

function readInitialQuery() {
  const params = new URLSearchParams(window.location.search);
  const rawView = params.get("view");
  const board = normalizeBoardParam(params.get("board"));
  const rawPaper = params.get("paper") as InterfacePaper | null;
  const rawTheme = params.get("theme");
  const rawBlind = params.get("blind") as BlindTestMode | null;
  const rawScale = params.get("scale");
  const clean = params.get("clean") === "1";

  return {
    view: (import.meta.env.DEV && (rawView === "specimens" || Boolean(board))
      ? "specimens"
      : "shell") as "shell" | "specimens",
    board: board ?? ("A+" as SpecimenBoardId),
    paper: rawPaper && VALID_PAPERS.has(rawPaper) ? rawPaper : null,
    isDark: rawTheme === "dark" ? true : rawTheme === "light" ? false : null,
    blind: rawBlind && VALID_BLIND.has(rawBlind) ? rawBlind : ("none" as BlindTestMode),
    largeText: rawScale === "1.25",
    clean,
  };
}

declare global {
  interface Window {
    __psRunP0BRace?: () => Promise<P0BRaceReport>;
    __psGetGoldenState?: () => GoldenStateSnapshot;
  }
}

export function App() {
  const initial = readInitialQuery();
  const [view, setView] = useState<"shell" | "specimens">(initial.view);
  const [activeTab, setActiveTab] = useState<PrimaryTab>("shelf");
  const [profileSubView, setProfileSubView] = useState<
    "none" | "calendar" | "notes" | "appearance" | "sync"
  >("none");
  const [conflicts, setConflicts] = useState<readonly ConflictItem[]>([]);
  const [activeConflictId, setActiveConflictId] = useState<string | null>(null);
  const [salonOutbox, setSalonOutbox] = useState<readonly PersistedSalonOutboxEntry[]>([]);
  const [takenDownBookTitle, setTakenDownBookTitle] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [connectedByos, setConnectedByos] = useState<ByosProviderId | null>(null);
  const [byosSyncing, setByosSyncing] = useState(false);
  const [byosPendingOps, setByosPendingOps] = useState(0);
  const [byosLastSyncAt, setByosLastSyncAt] = useState<string | undefined>(undefined);
  const pendingOAuthRef = useRef<{ provider: ByosProviderId; flow: Authorization } | null>(null);
  const sessionSwitchGenRef = useRef(0);
  const [downloadedCoReading, setDownloadedCoReading] = useState(false);
  const [communitySheet, setCommunitySheet] = useState<{
    readonly url: string;
    readonly title: string;
    readonly canPackAnthology: boolean;
  } | null>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [openBookId, setOpenBookId] = useState<string | null>(null);
  const [importingFile, setImportingFile] = useState<{ name: string; percent: number } | null>(
    null,
  );
  const [importError, setImportError] = useState<string | null>(null);
  const [hydrationState, setHydrationState] = useState<"loading" | "ready" | "error">("loading");
  const [storageError, setStorageError] = useState<string | null>(null);
  const [diagOpen, setDiagOpen] = useState(false);
  const [raceRunning, setRaceRunning] = useState(false);
  const [raceReport, setRaceReport] = useState<P0BRaceReport | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const raceIframeRef = useRef<HTMLIFrameElement>(null);

  const [state, setState] = useState<GoldenStateSnapshot>(() => ({
    storageBackend: "browser-localstorage",
    revision: 0,
    books: BUNDLED_GOLDEN_BOOKS,
    progress: Object.fromEntries(
      BUNDLED_GOLDEN_BOOKS.map((b) => [
        b.id,
        {
          bookId: b.id,
          chapterIndex: 0,
          progressPct: b.progressPct,
          bookmarkedChapters: [0],
          updatedAt: b.lastOpenedAt,
        },
      ]),
    ),
    marks: [],
    memos: {
      book_glass_tower: "人物线索：守夜人与第一章东石堤旧书摊有关。",
    },
    readingDays: {},
    prefs: {
      ...DEFAULT_READER_PREFS,
      interfacePaper: initial.paper ?? DEFAULT_READER_PREFS.interfacePaper,
      themePreference:
        initial.isDark !== null
          ? initial.isDark
            ? "dark"
            : "light"
          : DEFAULT_READER_PREFS.themePreference,
    },
  }));

  const stateRef = useRef(state);
  stateRef.current = state;
  const hydratedRef = useRef(false);

  const hydrate = useCallback(async () => {
    setHydrationState("loading");
    setStorageError(null);
    const result = await loadGoldenState();
    if (!result.ok) {
      hydratedRef.current = false;
      setHydrationState("error");
      setStorageError(result.error);
      return;
    }
    hydratedRef.current = true;
    setHydrationState("ready");
    setState({
      ...result.state,
      prefs: {
        ...result.state.prefs,
        interfacePaper: initial.paper ?? result.state.prefs.interfacePaper,
        themePreference:
          initial.isDark !== null
            ? initial.isDark
              ? "dark"
              : "light"
            : result.state.prefs.themePreference,
      },
    });
  }, [initial.isDark, initial.paper]);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // P0-1 & P1-5: NEVER write until hydration succeeds; serialize outside state updater!
  const commitState = useCallback((updater: (prev: GoldenStateSnapshot) => GoldenStateSnapshot) => {
    if (!hydratedRef.current) {
      setStorageError("本地书库尚未就绪，本次改动未写入以保护已有数据");
      return;
    }
    const prev = stateRef.current;
    const rawNext = updater(prev);
    const next: GoldenStateSnapshot = {
      ...rawNext,
      revision: prev.revision + 1,
    };
    stateRef.current = next;
    setState(next);
    enqueueSaveGoldenState(next, (msg) => setStorageError(`保存失败：${msg}`));
  }, []);

  const resolvedShellDark =
    state.prefs.themePreference === "system"
      ? typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-color-scheme: dark)")?.matches === true
      : state.prefs.themePreference === "dark";

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.paper = state.prefs.interfacePaper;
    root.dataset.theme = resolvedShellDark ? "dark" : "light";
    if (Capacitor.isNativePlatform() && !openBookId) {
      void StatusBar.setStyle({ style: resolvedShellDark ? Style.Dark : Style.Light }).catch(
        () => {},
      );
    }
  }, [state.prefs.interfacePaper, resolvedShellDark, openBookId]);

  // Real-time copyright revocation fence (`P0-3` + `P0-B`): strictly scoped to the active account
  // so a stale background revocation for Account A never revokes or opens a plate on Account B!
  useEffect(() => {
    return subscribeBookRevocation((ev) => {
      if (ev.kind !== "purge_book") return;
      const evScope = ev.scope === "unauthenticated" ? null : ev.scope.replace(/^acct:/, "");
      if (evScope !== (stateRef.current.accountScope ?? null)) return;
      const matched = stateRef.current.books.find(
        (b) => b.id === ev.rootRef || b.remoteRef === ev.rootRef,
      );
      const bookId = matched?.id ?? ev.rootRef;
      const title = matched?.title ?? "共读书目";
      setOpenBookId((cur) => (cur === bookId ? null : cur));
      setTakenDownBookTitle(title);
      commitState((prev) => {
        if ((prev.accountScope ?? null) !== evScope) return prev;
        return {
          ...prev,
          revokedBookIds: [...new Set([...(prev.revokedBookIds ?? []), bookId])],
          books: prev.books.filter((b) => b.id !== bookId),
          marks: prev.marks.map((m) =>
            m.bookId === bookId ? { ...m, quote: "", anchorState: "detached" as const } : m,
          ),
        };
      });
    });
  }, [commitState]);

  // Hydrate account-scoped Salon outbox & spine_items metadata whenever `accountScope` changes (`Reg-3`, `P1-8`)
  useEffect(() => {
    const scope = state.accountScope ?? null;
    if (!scope) {
      setSalonOutbox([]);
      return;
    }
    let cancelled = false;
    void loadAccountSalonOutbox(scope)
      .then((entries) => {
        if (!cancelled) setSalonOutbox(entries);
      })
      .catch(() => {});
    if (hydrationState === "ready") {
      void hydrateAccountBooksFromPartition(scope, stateRef.current.books)
        .then((hydratedBooks) => {
          if (!cancelled && stateRef.current.accountScope === scope) {
            setState((prev) =>
              prev.accountScope === scope
                ? {
                    ...prev,
                    books: [
                      ...prev.books.filter(isPersonalBook),
                      ...hydratedBooks.filter((b) => !isPersonalBook(b)),
                    ],
                  }
                : prev,
            );
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [state.accountScope, hydrationState]);

  // Verify persisted BYOS OAuth token & listen for OAuth + PowlShaw session deep links (`P1-3`, `P0-3`)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let disposed = false;
    void (async () => {
      for (const provider of ["gdrive", "onedrive"] as const) {
        const stored = await SecureStorage.get(`byos_refresh_${provider}`).catch(() => null);
        if (!disposed && typeof stored === "string" && stored.length > 0) {
          setConnectedByos(provider);
          return;
        }
      }
      if (!disposed) setConnectedByos(null);
    })();
    let urlHandle: { remove: () => Promise<void> } | undefined;
    void CapApp.addListener("appUrlOpen", (event) => {
      if (event.url.startsWith("powlshaw://session/callback")) {
        // Assign monotonic switch generation BEFORE async `exchangeSessionCode` so out-of-order
        // callbacks can NEVER overwrite a newer login (`P0-B`).
        const switchGen = ++sessionSwitchGenRef.current;
        const params = new URL(event.url).searchParams;
        const code = params.get("code") ?? "";
        const expiresAt = params.get("expiresAt") ?? "";
        void exchangeSessionCode(
          { code, expiresAt },
          {
            save: async (scope, bearer) => {
              if (disposed || sessionSwitchGenRef.current !== switchGen) return;
              await SecureStorage.set(`device_token_${scope}`, bearer);
            },
          },
        )
          .then(async ({ accountScope, ownedAuthorSlugs }) => {
            if (disposed || sessionSwitchGenRef.current !== switchGen) return;
            // Strict P0-2 account switch isolation: immediately close non-personal reader & purge
            // previous account's in-memory state BEFORE binding the new account partition!
            setOpenBookId((cur) => {
              if (!cur) return null;
              const book = stateRef.current.books.find((b) => b.id === cur);
              return book && isPersonalBook(book) ? cur : null;
            });
            setSalonOutbox([]);
            setDownloadedCoReading(false);
            const acctState = await loadAccountPartitionState(accountScope);
            if (disposed || sessionSwitchGenRef.current !== switchGen) return;
            commitState((prev) =>
              stripAccountDataFromSnapshot(prev, accountScope, {
                ...acctState,
                ownedAuthorSlugs,
              }),
            );
            const tok = await SecureStorage.get(`device_token_${accountScope}`).catch(() => null);
            const entries = await loadAccountSalonOutbox(accountScope).catch(() => []);
            if (disposed || sessionSwitchGenRef.current !== switchGen) return;
            setSalonOutbox(entries);
            if (typeof tok === "string" && tok) {
              const syncRes = await syncAccountCoReadingBooks(
                stateRef.current,
                accountScope,
                tok,
              ).catch(() => null);
              if (
                syncRes?.hydratedBooks &&
                !disposed &&
                sessionSwitchGenRef.current === switchGen
              ) {
                const refreshedBooks = syncRes.hydratedBooks;
                commitState((prev) =>
                  prev.accountScope === accountScope
                    ? {
                        ...prev,
                        books: [
                          ...prev.books.filter(isPersonalBook),
                          ...refreshedBooks.filter((b) => !isPersonalBook(b)),
                        ],
                      }
                    : prev,
                );
              }
              const remaining = await flushDurableSalonOutbox(accountScope, tok).catch(
                () => entries,
              );
              if (!disposed && sessionSwitchGenRef.current === switchGen) setSalonOutbox(remaining);
            }
            if (!disposed && sessionSwitchGenRef.current === switchGen) {
              setSyncNotice("破晓账号会话已完成交换，站内共读分区已激活。");
            }
          })
          .catch(() => {
            if (!disposed && sessionSwitchGenRef.current === switchGen) {
              setSyncNotice("账号登录回跳校验失败或已过期，请重新登录。");
            }
          });
        return;
      }
      const pending = pendingOAuthRef.current;
      if (!pending || !event.url.startsWith("powlshaw://oauth/callback")) return;
      const params = new URL(event.url).searchParams;
      const code = params.get("code") ?? "";
      const cbState = params.get("state") ?? "";
      const adapter = oauth(pending.provider);
      if (!adapter.ok) return;
      void adapter
        .exchange(pending.flow, code, cbState)
        .then(async (tokens) => {
          pendingOAuthRef.current = null;
          if (tokens.refresh_token) {
            await SecureStorage.set(`byos_refresh_${pending.provider}`, tokens.refresh_token);
          }
          setConnectedByos(pending.provider);
          setSyncNotice("个人云盘 OAuth 授权验证成功，刷新凭据已加密保存至系统钥匙串。");
        })
        .catch(() => {
          pendingOAuthRef.current = null;
          setSyncNotice("个人云盘 OAuth 回调校验失败，未连接云盘。");
        });
    })
      .then((h) => {
        if (disposed) void h.remove();
        else urlHandle = h;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      void urlHandle?.remove();
    };
  }, [commitState]);

  // Re-flush durable Salon outbox & verify co-reading revocation on connectivity / foreground resume (`P0-3`, `P1-7`)
  useEffect(() => {
    const syncAuthenticatedAccount = () => {
      const scope = stateRef.current.accountScope ?? null;
      if (!scope) return;
      void SecureStorage.get(`device_token_${scope}`)
        .then((tok) => {
          if (typeof tok !== "string" || !tok) return;
          void flushDurableSalonOutbox(scope, tok)
            .then((rem) => setSalonOutbox(rem))
            .catch(() => {});
          void syncAccountCoReadingBooks(stateRef.current, scope, tok).catch(() => {});
        })
        .catch(() => {});
    };
    window.addEventListener("online", syncAuthenticatedAccount);
    let appStateHandle: { remove: () => Promise<void> } | undefined;
    if (Capacitor.isNativePlatform()) {
      void CapApp.addListener("appStateChange", ({ isActive }) => {
        if (isActive) syncAuthenticatedAccount();
      })
        .then((h) => {
          appStateHandle = h;
        })
        .catch(() => {});
    }
    return () => {
      window.removeEventListener("online", syncAuthenticatedAccount);
      void appStateHandle?.remove();
    };
  }, []);

  const toggleShellDark = useCallback(() => {
    commitState((prev) => {
      const nextTheme = changeTheme(
        {
          themePreference: prev.prefs.themePreference,
          dayPaper: prev.prefs.dayPaper,
          nightPaper: prev.prefs.nightPaper,
          extraDim: prev.prefs.extraDim,
          appearanceRevision: prev.prefs.appearanceRevision,
        },
        { type: "theme", value: resolvedShellDark ? "light" : "dark" },
      );
      return {
        ...prev,
        prefs: {
          ...prev.prefs,
          themePreference: nextTheme.themePreference,
          extraDim: nextTheme.extraDim,
          appearanceRevision: nextTheme.appearanceRevision,
        },
      };
    });
  }, [commitState, resolvedShellDark]);

  const addReadingSeconds = useCallback(
    (bookId: string, bookTitle: string, deltaSeconds: number) => {
      if (deltaSeconds <= 0) return;
      const now = new Date();
      const dateKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      commitState((prev) => {
        const existing = prev.readingDays[dateKey] ?? { dateKey, seconds: 0, books: [] };
        const idx = existing.books.findIndex((b) => b.bookId === bookId);
        const nextBooks =
          idx >= 0
            ? existing.books.map((b, i) =>
                i === idx ? { ...b, seconds: b.seconds + deltaSeconds } : b,
              )
            : [...existing.books, { bookId, title: bookTitle, seconds: deltaSeconds }];
        return {
          ...prev,
          readingDays: {
            ...prev.readingDays,
            [dateKey]: {
              dateKey,
              seconds: existing.seconds + deltaSeconds,
              books: nextBooks,
            },
          },
        };
      });
    },
    [commitState],
  );

  const handleResolveConflict = useCallback(
    (id: string, resolution: ConflictResolution) => {
      const target = conflicts.find((c) => c.id === id);
      if (!target) {
        setActiveConflictId(null);
        return;
      }
      const entityKind: "mark" | "memo" | "other" =
        target.entityKind ??
        (stateRef.current.marks.some((m) => m.id === target.entityRef)
          ? "mark"
          : target.entityRef in stateRef.current.memos
            ? "memo"
            : "other");
      void (async () => {
        let resolvedMerged: GoldenStateSnapshot | undefined;
        try {
          // Await native persistence BEFORE dismissing conflict or updating React state (`P1-4`)
          const outcome = await resolveNativePersonalConflict({
            conflictId: target.id,
            entityKind,
            entityRef: target.entityRef,
            ...(target.rawEntityRef ? { rawEntityRef: target.rawEntityRef } : {}),
            ...(target.incomingRowJson ? { incomingRowJson: target.incomingRowJson } : {}),
            remoteText: target.remoteText,
            resolution,
            currentState: stateRef.current,
          });
          resolvedMerged = outcome.mergedState;
        } catch (err) {
          setSyncNotice(
            err instanceof Error
              ? `冲突合并保存失败，已保留待处理：${err.message}`
              : "冲突合并保存失败，请重试",
          );
          return;
        }
        if (resolvedMerged) {
          const nextMerged = resolvedMerged;
          commitState((prev) => applyPersonalSliceToSnapshot(prev, nextMerged));
        } else {
          commitState((prev) => {
            if (entityKind === "mark") {
              const existing = prev.marks.find((m) => m.id === target.entityRef);
              if (!existing) return prev;
              if (resolution === "keep_cloud") {
                return {
                  ...prev,
                  marks: prev.marks.map((m) =>
                    m.id === existing.id ? { ...m, note: target.remoteText } : m,
                  ),
                };
              }
              if (resolution === "keep_both") {
                const copy: StoredMark = {
                  ...existing,
                  id: `${existing.id}_cloud_${Date.now().toString(36)}`,
                  note: target.remoteText,
                  createdAt: Date.now(),
                };
                return { ...prev, marks: [...prev.marks, copy] };
              }
              return prev;
            }
            if (entityKind === "memo") {
              if (resolution === "keep_cloud") {
                return { ...prev, memos: { ...prev.memos, [target.entityRef]: target.remoteText } };
              }
              if (resolution === "keep_both") {
                const baseMemo = prev.memos[target.entityRef] ?? "";
                return {
                  ...prev,
                  memos: {
                    ...prev.memos,
                    [target.entityRef]: baseMemo
                      ? `${baseMemo}\n\n---\n${target.remoteText}`
                      : target.remoteText,
                  },
                };
              }
            }
            return prev;
          });
        }
        setConflicts((prev) => prev.filter((c) => c.id !== id));
        setActiveConflictId(null);
      })();
    },
    [commitState, conflicts],
  );

  // Strict personal-partition-only backup exporter (`P0-1`: delegates to `exportBackup(dual.personal, format)` on native,
  // and filters strictly to personal book IDs in browser fallback — ZERO co-reading leakage!)
  const exportPersonalBackup = useCallback((format: "json" | "md" | "zip") => {
    const stamp = new Date().toISOString().slice(0, 10);
    const mime =
      format === "json"
        ? "application/json"
        : format === "md"
          ? "text/markdown;charset=utf-8"
          : "application/zip";
    const ext = format === "md" ? "notes" : "backup";
    void exportPersonalPartitionBackup(stateRef.current, format)
      .then((bytes) => {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        triggerBlobDownload(new Blob([copy], { type: mime }), `powlshaw-${ext}-${stamp}.${format}`);
        setSyncNotice(`已导出个人书架 ${format.toUpperCase()} 备份（不含站内共读版权正文与摘录）`);
      })
      .catch((err) => {
        setSyncNotice(err instanceof Error ? `导出失败：${err.message}` : "导出个人备份失败");
      });
  }, []);

  // Sync Android 16 single predictive-back state machine on EVERY navigation/overlay change
  const backStackRef = useRef<BackStack>({ surface: "Shell", layers: [] });
  backStackRef.current = openBookId
    ? { surface: "Reader", layers: [] }
    : diagOpen ||
        profileSubView !== "none" ||
        Boolean(communitySheet) ||
        Boolean(takenDownBookTitle)
      ? { surface: "Shell", layers: ["Sheet"] }
      : { surface: "Shell", layers: [] };

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let disposed = false;
    let handle: { remove: () => Promise<void> } | undefined;
    void bindBackStack(
      () => backStackRef.current,
      (next) => {
        if (next.surface === "Shell" && next.layers.length === 0) {
          setOpenBookId(null);
          setProfileSubView("none");
          setDiagOpen(false);
          setCommunitySheet(null);
          setTakenDownBookTitle(null);
        }
      },
    )
      .then((h) => {
        if (disposed) void h.remove();
        else handle = h;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      void handle?.remove();
    };
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    void DeviceBridge.setBackState(snapshotBack(backStackRef.current)).catch(() => {});
  }, [openBookId, profileSubView, diagOpen, communitySheet, takenDownBookTitle]);

  const ingestStagedBook = useCallback(
    async (staged: { stagingId: string; fileName: string; bytes: number; sha256: string }) => {
      try {
        setImportingFile({ name: staged.fileName, percent: 20 });
        const ext = staged.fileName.split(".").pop()?.toLowerCase() ?? "epub";
        const source = stagingByteSource(staged);
        // Full streaming import with ZERO 64 MiB truncation!
        const imported = await importStagedBookSource(source, staged.fileName, (pct) => {
          setImportingFile({ name: staged.fileName, percent: pct });
        });
        if (["epub", "txt", "md", "cbz", "zip"].includes(ext)) {
          await InboundImport.commitStagingToPersonal({
            stagingId: staged.stagingId,
            bookId: imported.id,
            ext: ext as "epub" | "txt" | "md" | "cbz" | "zip",
          });
        }
        commitState((prev) => ({
          ...prev,
          books: [
            imported,
            ...prev.books.filter((b) => b.stableIdentity !== imported.stableIdentity),
          ],
          progress: {
            ...prev.progress,
            [imported.id]: {
              bookId: imported.id,
              chapterIndex: 0,
              progressPct: 0,
              bookmarkedChapters: [],
              updatedAt: Date.now(),
            },
          },
        }));
      } catch (err) {
        void InboundImport.discardStaging({ stagingId: staged.stagingId }).catch(() => {});
        setImportError(err instanceof Error ? `导入失败：${err.message}` : "此文件暂不支持导入");
      } finally {
        setImportingFile(null);
      }
    },
    [commitState],
  );

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let disposed = false;
    const handles: { remove: () => Promise<void> }[] = [];
    const track = (p: Promise<{ remove: () => Promise<void> }>) => {
      void p
        .then((h) => {
          if (disposed) void h.remove();
          else handles.push(h);
        })
        .catch(() => {});
    };
    track(
      InboundImport.addListener("importProgress", (ev) => {
        setImportingFile({ name: ev.fileName, percent: ev.percent });
      }),
    );
    track(
      InboundImport.addListener("importRejected", (ev) => {
        setImportingFile(null);
        setImportError(
          ev.code === "USE_OPEN_DOCUMENT"
            ? "请点击「＋ 导入」通过系统文件选择器打开该文件"
            : ev.code === "READ_TIMEOUT"
              ? "读取文件超时，请重试"
              : "此文件暂不支持导入",
        );
      }),
    );
    track(
      InboundImport.addListener("importReady", (staged) => {
        void ingestStagedBook(staged);
      }),
    );
    return () => {
      disposed = true;
      for (const h of handles) void h.remove();
    };
  }, [ingestStagedBook]);

  // Defer privacy veil & shortcut pushes until persisted preferences finish hydrating!
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || hydrationState !== "ready") return;
    const paperHex = resolvedShellDark ? "#161412" : "#F7F6F3";
    void DeviceBridge.setPrivacyVeil({
      enabled: state.prefs.privacyVeilEnabled,
      paperBgHex: paperHex,
      isDark: resolvedShellDark,
    }).catch(() => {});
    const recentBooks = [...state.books]
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
      .slice(0, 3)
      .map((b) => ({ bookId: b.id, title: b.title }));
    void DeviceBridge.updateDynamicShortcuts({
      books: recentBooks,
      privacyVeilEnabled: state.prefs.privacyVeilEnabled,
    }).catch(() => {});
  }, [hydrationState, state.books, state.prefs.privacyVeilEnabled, resolvedShellDark]);

  // Diagnostic harness strictly stripped from production release bundles (`P1-2`)
  const executeRace = useCallback(async (): Promise<P0BRaceReport> => {
    if (!ENABLE_P0B_HARNESS) {
      throw new Error("P0-B harness is disabled in release builds");
    }
    setRaceRunning(true);
    try {
      const { runLiveP0BRace } = await import("@/reader/P0BRaceHarness");
      const report = await runLiveP0BRace(raceIframeRef.current);
      setRaceReport(report);
      return report;
    } finally {
      setRaceRunning(false);
    }
  }, []);

  useEffect(() => {
    if (!ENABLE_P0B_HARNESS) return;
    window.__psRunP0BRace = executeRace;
    window.__psGetGoldenState = () => stateRef.current;
    return () => {
      delete window.__psRunP0BRace;
      delete window.__psGetGoldenState;
    };
  }, [executeRace]);

  const handleImportFileChange = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    setImportingFile({ name: file.name, percent: 8 });
    try {
      const imported = await importLocalBookFile(file, (percent) => {
        setImportingFile({ name: file.name, percent });
      });
      commitState((prev) => ({
        ...prev,
        books: [imported, ...prev.books],
        progress: {
          ...prev.progress,
          [imported.id]: {
            bookId: imported.id,
            chapterIndex: 0,
            progressPct: 0,
            bookmarkedChapters: [],
            updatedAt: Date.now(),
          },
        },
      }));
    } catch (err) {
      setImportError(err instanceof Error ? `导入失败：${err.message}` : "此文件暂不支持导入");
    } finally {
      setImportingFile(null);
    }
  };

  if (view === "specimens" && LazySpecimenLab) {
    return (
      <Suspense fallback={null}>
        <LazySpecimenLab
          initialBoard={initial.board}
          interfacePaper={state.prefs.interfacePaper}
          isDark={resolvedShellDark}
          cleanMode={initial.clean}
          initialBlindMode={initial.blind}
          initialLargeText={initial.largeText}
          onChangeInterfacePaper={(interfacePaper) =>
            commitState((prev) => ({ ...prev, prefs: { ...prev.prefs, interfacePaper } }))
          }
          onToggleDark={toggleShellDark}
          onSwitchToShell={() => setView("shell")}
        />
      </Suspense>
    );
  }

  const activeBook: StoredBook | undefined = openBookId
    ? state.books.find((b) => b.id === openBookId)
    : undefined;

  const shelfBooks: BunkoBookItem[] = [...state.books]
    .sort((a, b) => {
      const ta = state.progress[a.id]?.updatedAt ?? a.lastOpenedAt;
      const tb = state.progress[b.id]?.updatedAt ?? b.lastOpenedAt;
      return tb - ta;
    })
    .map((b) => {
      const prog = state.progress[b.id];
      const chIdx = prog?.chapterIndex ?? 0;
      const pct = prog?.progressPct ?? b.progressPct;
      const chTitle = b.chapters[chIdx]?.title ?? b.chapterTitle;
      return {
        ...b,
        progressPct: pct,
        chapterTitle: chTitle,
        progressLabel: pct >= 100 ? "已读完" : pct === 0 ? "未读" : `第 ${chIdx + 1} 章 · ${pct}%`,
      };
    });

  return (
    <>
      {ENABLE_P0B_HARNESS ? (
        <iframe
          ref={raceIframeRef}
          title="P0-B Plan C Host"
          aria-hidden="true"
          tabIndex={-1}
          style={{
            position: "fixed",
            inset: 0,
            width: "100%",
            height: "100%",
            border: 0,
            opacity: raceRunning ? 1 : 0,
            pointerEvents: "none",
            zIndex: raceRunning ? 45 : -1,
          }}
        />
      ) : null}

      <input
        ref={fileInputRef}
        type="file"
        accept=".epub,.txt,.md,.markdown,.cbz,.zip,.mobi,.azw3"
        className="hidden"
        onChange={(e) => {
          void handleImportFileChange(e.target.files?.[0]);
          e.currentTarget.value = "";
        }}
      />

      <input
        ref={backupInputRef}
        type="file"
        accept=".json,.zip,.md"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.currentTarget.value = "";
          if (!f) return;
          void f
            .arrayBuffer()
            .then((buf) =>
              importPersonalPartitionBackup(f.name, new Uint8Array(buf), stateRef.current),
            )
            .then((outcome) => {
              if (outcome.mergedState) {
                const merged = outcome.mergedState;
                commitState((prev) => applyPersonalSliceToSnapshot(prev, merged));
              }
              if (outcome.conflicts.length > 0) {
                setConflicts(outcome.conflicts);
              }
              setSyncNotice(
                `已校验个人备份（${f.name}）：导入 ${outcome.inserted} 条记录，${outcome.conflicts.length} 条冲突待手动合并`,
              );
            })
            .catch((err) =>
              setSyncNotice(
                err instanceof Error
                  ? `备份导入失败：${err.message}`
                  : "无法读取该备份文件，请选择有效的 .json / .md / .zip 备份",
              ),
            );
        }}
      />

      {storageError ? (
        <div
          role="alert"
          className="sticky top-0 z-50 flex min-h-[44px] items-center justify-between gap-3 border-b border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] px-4 py-2"
        >
          <span className="ps-ui-micro text-[var(--ink-primary)]">{storageError}</span>
          {hydrationState === "error" ? (
            <button
              type="button"
              onClick={() => void hydrate()}
              className="min-h-[44px] border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
            >
              重试读取
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setStorageError(null)}
              className="min-h-[44px] border-0 bg-transparent px-2 ps-ui-micro text-[var(--ink-secondary)] cursor-pointer"
            >
              关闭
            </button>
          )}
        </div>
      ) : null}

      {takenDownBookTitle ? (
        <TakenDownPlate
          bookTitle={takenDownBookTitle}
          retainedNoteCount={state.marks.filter((m) => m.note.trim()).length}
          onViewRetainedNotes={() => {
            setTakenDownBookTitle(null);
            setActiveTab("profile");
            setProfileSubView("notes");
          }}
          onReturnToShelf={() => {
            setTakenDownBookTitle(null);
            setOpenBookId(null);
            setActiveTab("shelf");
          }}
        />
      ) : activeBook && activeBook.format === "CBZ" && activeBook.comicPages ? (
        <ComicReaderView
          bookId={activeBook.id}
          title={activeBook.title}
          pages={activeBook.comicPages}
          initialOrdinal={state.progress[activeBook.id]?.chapterIndex ?? 0}
          initialDirection={activeBook.autoScroll ? "scroll" : "rtl"}
          onLocatorChange={(locator, progressPct) => {
            if (
              state.progress[activeBook.id]?.chapterIndex !== locator.sourceOrdinal ||
              state.progress[activeBook.id]?.progressPct !== progressPct
            ) {
              commitState((prev) => ({
                ...prev,
                progress: {
                  ...prev.progress,
                  [activeBook.id]: {
                    bookId: activeBook.id,
                    chapterIndex: locator.sourceOrdinal,
                    progressPct,
                    bookmarkedChapters: prev.progress[activeBook.id]?.bookmarkedChapters ?? [],
                    updatedAt: Date.now(),
                  },
                },
              }));
            }
          }}
          onExit={() => setOpenBookId(null)}
        />
      ) : activeBook ? (
        <GoldenReaderView
          book={activeBook}
          progress={
            state.progress[activeBook.id] ?? {
              bookId: activeBook.id,
              chapterIndex: 0,
              progressPct: activeBook.progressPct,
              bookmarkedChapters: [],
              updatedAt: Date.now(),
            }
          }
          marks={state.marks}
          memo={state.memos[activeBook.id] ?? ""}
          prefs={state.prefs}
          accountScope={state.accountScope ?? null}
          ownedAuthorSlugs={state.ownedAuthorSlugs ?? []}
          readingDays={state.readingDays}
          onUpdatePrefs={(prefs: ReaderPrefs) => commitState((prev) => ({ ...prev, prefs }))}
          onUpdateProgress={(prog: BookProgress) =>
            commitState((prev) => ({
              ...prev,
              progress: { ...prev.progress, [activeBook.id]: prog },
            }))
          }
          onAddOrUpdateMark={(mark: StoredMark) =>
            commitState((prev) => ({
              ...prev,
              marks: [...prev.marks.filter((m) => m.id !== mark.id), mark],
            }))
          }
          onRemoveMark={(markId: string) => {
            const personalBook = isPersonalBook(activeBook);
            if (personalBook) {
              void recordPersonalMarkDeletion(markId).catch(() => {});
            }
            commitState((prev) => ({
              ...prev,
              tombstonedMarkIds: personalBook
                ? [...new Set([...(prev.tombstonedMarkIds ?? []), markId])]
                : (prev.tombstonedMarkIds ?? []),
              marks: prev.marks.filter((m) => m.id !== markId),
            }));
          }}
          onUpdateMemo={(nextMemo: string) =>
            commitState((prev) => ({
              ...prev,
              memos: { ...prev.memos, [activeBook.id]: nextMemo },
            }))
          }
          onAddReadingSeconds={addReadingSeconds}
          onQueueSalonNote={async (payload: SalonNoteDraftPayload) => {
            if (activeBook.sourceKind === "reading_book") return;
            const draft = {
              sourceKind: activeBook.sourceKind,
              authorSlug: payload.authorSlug,
              title: payload.title || null,
              bodyMarkdown: payload.body,
              visibility: "public" as const,
              localExcerpt:
                activeBook.sourceKind === "local" || activeBook.sourceKind === "personal_cloud",
              quoteSource:
                payload.linkedWorkSlug && payload.quoteText
                  ? {
                      targetType: payload.linkedChapterSlug
                        ? ("work_chapter" as const)
                        : ("work" as const),
                      slug: payload.linkedWorkSlug,
                      chapterSlug: payload.linkedChapterSlug ?? null,
                      contentRevision: payload.contentRevision ?? 1,
                      textVersion: 1 as const,
                      paragraphIndex: payload.paragraphIndex ?? 0,
                      offsetStart: payload.offsetStart ?? 0,
                      offsetEnd: payload.offsetEnd ?? payload.quoteText.length,
                      quoteText: payload.quoteText,
                    }
                  : null,
            };
            const entry = await enqueueDurableSalonNote(state.accountScope ?? null, draft);
            setSalonOutbox((prev) => [...prev, entry]);
          }}
          onOpenCommunityUrl={(url, title) => {
            if (!isCommunityUrl(url)) return;
            setOpenBookId(null);
            setActiveTab("community");
            setCommunitySheet({ url, title, canPackAnthology: false });
          }}
          onReplaceBook={(nextBook, reboundMarks) =>
            commitState((prev) => ({
              ...prev,
              books: prev.books.map((b) => (b.id === nextBook.id ? nextBook : b)),
              marks: [...prev.marks.filter((m) => m.bookId !== nextBook.id), ...reboundMarks],
            }))
          }
          onExit={() => setOpenBookId(null)}
        />
      ) : activeTab === "profile" && profileSubView === "calendar" ? (
        <FullYearCalendarSheet
          records={state.readingDays}
          onClose={() => setProfileSubView("none")}
        />
      ) : activeTab === "profile" && profileSubView === "sync" ? (
        <>
          {syncNotice ? (
            <div
              role="status"
              className="mx-auto max-w-[760px] bg-[var(--bg-whisper)] px-4 py-2 ps-ui-micro text-[var(--ink-primary)]"
              style={{ borderLeft: "2px solid var(--zone-salon-accent)" }}
            >
              {syncNotice}
            </div>
          ) : null}
          <ByosSyncPanel
            syncing={byosSyncing}
            status={{
              connectedProvider: connectedByos,
              ...(byosLastSyncAt ? { lastSyncAt: byosLastSyncAt } : {}),
              pendingOpsCount: byosPendingOps,
              conflictCount: conflicts.length,
              gdriveConfigured: Boolean(import.meta.env.VITE_GDRIVE_CLIENT_ID),
              onedriveConfigured: Boolean(import.meta.env.VITE_ONEDRIVE_CLIENT_ID),
            }}
            onConnect={(provider) => {
              const adapter = oauth(provider);
              if (!adapter.ok) {
                setSyncNotice(
                  `尚未配置 ${adapter.envKey}，请使用下方离线备份导入/导出或配置客户端密钥。`,
                );
                return;
              }
              void adapter
                .authorize("powlshaw://oauth/callback")
                .then(async (flow) => {
                  // P1-3: NEVER report connected before OAuth callback verification & token exchange!
                  pendingOAuthRef.current = { provider, flow };
                  if (Capacitor.isNativePlatform()) {
                    await Browser.open({ url: flow.url });
                  } else {
                    window.open(flow.url, "_blank", "noopener,noreferrer");
                  }
                  setSyncNotice(
                    `已打开 ${provider === "gdrive" ? "Google Drive" : "OneDrive"} PKCE 授权页，请完成登录授权后返回应用验证凭据。`,
                  );
                })
                .catch(() => setSyncNotice("云盘授权初始化失败，请稍后重试"));
            }}
            onDisconnect={() => {
              const cur = connectedByos;
              pendingOAuthRef.current = null;
              setConnectedByos(null);
              if (cur && Capacitor.isNativePlatform()) {
                void SecureStorage.remove(`byos_refresh_${cur}`).catch(() => {});
              }
              setSyncNotice("已断开个人云盘连接并清除本地刷新凭据，本地文件与笔记均保留。");
            }}
            onSyncNow={() => {
              if (!connectedByos) {
                setSyncNotice("尚未完成个人云盘 OAuth 授权，当前请使用下方离线备份导入/导出。");
                return;
              }
              if (byosSyncing) return;
              const provider = connectedByos;
              setByosSyncing(true);
              void (async () => {
                try {
                  const refreshToken = await SecureStorage.get(`byos_refresh_${provider}`).catch(
                    () => null,
                  );
                  if (typeof refreshToken !== "string" || !refreshToken) {
                    setConnectedByos(null);
                    setSyncNotice("个人云盘刷新凭据已失效，请重新连接授权。");
                    return;
                  }
                  const result = await runByosCloudSync(provider, refreshToken, stateRef.current);
                  if (result.rotatedRefreshToken) {
                    await SecureStorage.set(
                      `byos_refresh_${provider}`,
                      result.rotatedRefreshToken,
                    ).catch(() => {});
                  }
                  setByosPendingOps(result.pendingOpsCount);
                  setByosLastSyncAt(result.lastSyncAt);
                  setConflicts(result.conflicts);
                  commitState((prev) => applyPersonalSliceToSnapshot(prev, result.mergedState));
                  setSyncNotice(
                    result.conflicts.length > 0
                      ? `同步完成（${result.lastSyncAt}），发现 ${result.conflicts.length} 条多端冲突待合并。`
                      : `个人云盘 .ndjson 增量同步完成（${result.lastSyncAt}），剩余待上传 ${result.pendingOpsCount} 条。`,
                  );
                } catch (err) {
                  setSyncNotice(
                    err instanceof Error ? `个人云盘同步失败：${err.message}` : "个人云盘同步失败",
                  );
                } finally {
                  setByosSyncing(false);
                }
              })();
            }}
            onOpenConflicts={() => setActiveConflictId(conflicts[0]?.id ?? null)}
            onExportJson={() => exportPersonalBackup("json")}
            onExportMarkdown={() => exportPersonalBackup("md")}
            onExportZip={() => exportPersonalBackup("zip")}
            onImportBackup={() => backupInputRef.current?.click()}
            onClose={() => setProfileSubView("none")}
          />
        </>
      ) : activeTab === "profile" && profileSubView === "notes" ? (
        <AllNotesView
          conflictCount={conflicts.length}
          offlineSalonOutboxCount={salonOutbox.length}
          onOpenConflictMerge={() => setActiveConflictId(conflicts[0]?.id ?? null)}
          onOpenOutbox={() => setActiveTab("community")}
          notes={state.marks.map((m) => ({
            id: m.id,
            bookId: m.bookId,
            bookTitle: state.books.find((b) => b.id === m.bookId)?.title ?? "未知书目",
            chapterIndex: m.chapterIndex,
            paragraphIndex: m.paragraphIndex,
            quote: m.quote,
            note: m.note,
            color: m.color,
            anchorState: m.anchorState ?? "anchored",
            updatedAt: m.createdAt,
          }))}
          onJumpToNote={(note) => {
            if (!note.bookId) return;
            setProfileSubView("none");
            commitState((prev) => ({
              ...prev,
              progress: {
                ...prev.progress,
                [note.bookId!]: {
                  ...(prev.progress[note.bookId!] ?? {
                    bookId: note.bookId!,
                    chapterIndex: note.chapterIndex,
                    progressPct: 0,
                    bookmarkedChapters: [],
                    updatedAt: Date.now(),
                  }),
                  chapterIndex: note.chapterIndex,
                  updatedAt: Date.now(),
                },
              },
            }));
            setOpenBookId(note.bookId);
          }}
          onDeleteNote={(noteId) => {
            const targetMark = stateRef.current.marks.find((m) => m.id === noteId);
            const targetBook = targetMark
              ? stateRef.current.books.find((b) => b.id === targetMark.bookId)
              : undefined;
            const personalBook = Boolean(targetBook && isPersonalBook(targetBook));
            if (personalBook) {
              void recordPersonalMarkDeletion(noteId).catch(() => {});
            }
            commitState((prev) => ({
              ...prev,
              tombstonedMarkIds: personalBook
                ? [...new Set([...(prev.tombstonedMarkIds ?? []), noteId])]
                : (prev.tombstonedMarkIds ?? []),
              marks: prev.marks.filter((m) => m.id !== noteId),
            }));
          }}
          onClose={() => setProfileSubView("none")}
        />
      ) : activeTab === "profile" && profileSubView === "appearance" ? (
        <AppearanceSettingsView
          prefs={{
            interfacePaper: state.prefs.interfacePaper,
            themePreference: state.prefs.themePreference,
            defaultFontKey: state.prefs.fontKey,
            hapticsEnabled: state.prefs.hapticsEnabled,
            volumeKeyTurn: state.prefs.volumeKeyTurn,
            privacyVeilEnabled: state.prefs.privacyVeilEnabled,
          }}
          isDark={resolvedShellDark}
          onChange={(next) =>
            commitState((prev) => ({
              ...prev,
              prefs: {
                ...prev.prefs,
                interfacePaper: next.interfacePaper,
                themePreference: next.themePreference,
                fontKey: next.defaultFontKey,
                hapticsEnabled: next.hapticsEnabled,
                volumeKeyTurn: next.volumeKeyTurn,
                privacyVeilEnabled: next.privacyVeilEnabled,
                appearanceRevision: prev.prefs.appearanceRevision + 1,
              },
            }))
          }
          onClose={() => setProfileSubView("none")}
        />
      ) : (
        <MobileShellFrame
          activeTab={activeTab}
          onSelectTab={(tab) => {
            setProfileSubView("none");
            setActiveTab(tab);
          }}
          isDark={resolvedShellDark}
          onToggleDark={toggleShellDark}
        >
          {activeTab === "shelf" ? (
            <BookshelfView
              books={shelfBooks}
              importingFile={importingFile}
              importError={importError}
              onClearImportError={() => setImportError(null)}
              onOpenBook={(book) => {
                if ((state.revokedBookIds ?? []).includes(book.id)) {
                  void triggerImmediateBookPurge(state.accountScope ?? null, book.id);
                  setTakenDownBookTitle(book.title);
                  return;
                }
                setOpenBookId(book.id);
              }}
              onTriggerImport={() => {
                if (Capacitor.isNativePlatform()) {
                  void InboundImport.pickDocument()
                    .then((staged) => ingestStagedBook(staged))
                    .catch((err) => {
                      const msg = err instanceof Error ? err.message : "";
                      if (!/cancel/i.test(msg)) setImportError("导入已取消或文件暂不支持");
                    });
                } else {
                  fileInputRef.current?.click();
                }
              }}
            />
          ) : activeTab === "co-reading" ? (
            <>
              {syncNotice ? (
                <div
                  role="status"
                  className="mx-auto flex max-w-[820px] items-center justify-between gap-3 bg-[var(--bg-whisper)] px-4 py-2 ps-ui-micro text-[var(--ink-primary)]"
                  style={{ borderLeft: "2px solid var(--accent-vermilion)" }}
                >
                  <span>{syncNotice}</span>
                  {!state.accountScope ? (
                    <button
                      type="button"
                      onClick={() => {
                        const loginUrl = `${SITE_ORIGIN}/login?next=${encodeURIComponent("/authors/me?mobile_session_handoff=1")}`;
                        if (isCommunityUrl(loginUrl)) {
                          setActiveTab("community");
                          setCommunitySheet({
                            url: loginUrl,
                            title: "登录破晓账号",
                            canPackAnthology: false,
                          });
                        }
                      }}
                      className="min-h-[44px] shrink-0 border-0 bg-transparent px-2 ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
                    >
                      去登录 →
                    </button>
                  ) : null}
                </div>
              ) : null}
              <CoReadingView
                activeBookProgressPct={state.progress["book_glass_tower"]?.progressPct ?? 33}
                activeChapterIndex={(state.progress["book_glass_tower"]?.chapterIndex ?? 0) + 1}
                activeChapterTotal={
                  state.books.find((b) => b.id === "book_glass_tower")?.chapters.length ?? 3
                }
                isDownloaded={downloadedCoReading}
                enrolledArchives={state.books
                  .filter((b) => b.sourceKind === "reading_book")
                  .map((b) => (b.remoteRef ?? b.stableIdentity).replace(/^reading:/, ""))}
                onOpenActiveBook={() => setOpenBookId("book_glass_tower")}
                onDownloadFullBook={() => {
                  const scope = state.accountScope ?? null;
                  if (!scope) {
                    setSyncNotice("请先在「社区」页登录破晓账号后下载或同步站内共读整本。");
                    return;
                  }
                  void SecureStorage.get(`device_token_${scope}`)
                    .then(async (tok) => {
                      if (typeof tok !== "string" || !tok) {
                        setSyncNotice("登录会话已过期，请在「社区」页重新登录。");
                        return;
                      }
                      const res = await syncAccountCoReadingBooks(stateRef.current, scope, tok);
                      if (res.hydratedBooks) {
                        const refreshedBooks = res.hydratedBooks;
                        commitState((prev) =>
                          prev.accountScope === scope
                            ? {
                                ...prev,
                                books: [
                                  ...prev.books.filter(isPersonalBook),
                                  ...refreshedBooks.filter((b) => !isPersonalBook(b)),
                                ],
                              }
                            : prev,
                        );
                      }
                      if (stateRef.current.accountScope !== scope) return;
                      if (res.synced > 0) {
                        setDownloadedCoReading(true);
                        setSyncNotice("共读书目已完成离线整本同步与版权校验。");
                      } else if (res.purged > 0) {
                        setDownloadedCoReading(false);
                      } else {
                        setSyncNotice("当前账号暂无已报名的在读共读书目，请先在共读页报名。");
                      }
                    })
                    .catch((err) =>
                      setSyncNotice(
                        err instanceof Error ? `共读下载失败：${err.message}` : "共读下载失败",
                      ),
                    );
                }}
                onEnrollConcludedBook={(archiveId, title) => {
                  const matchedBook = state.books.find(
                    (b) =>
                      b.sourceKind === "reading_book" &&
                      (b.remoteRef === `reading:${archiveId}` ||
                        b.stableIdentity === `reading:${archiveId}`),
                  );
                  if (matchedBook) {
                    setOpenBookId(matchedBook.id);
                    return;
                  }
                  if (!state.accountScope) {
                    setSyncNotice(`请先在「社区」页登录破晓账号后再补报名往期共读《${title}》。`);
                    return;
                  }
                  const targetUrl = `${SITE_ORIGIN}/reading`;
                  if (isCommunityUrl(targetUrl)) {
                    setActiveTab("community");
                    setCommunitySheet({
                      url: targetUrl,
                      title: `补报名 · ${title}`,
                      canPackAnthology: false,
                    });
                  }
                }}
              />
            </>
          ) : activeTab === "community" ? (
            communitySheet ? (
              <section
                aria-label="社区融合页"
                className="mx-auto flex min-h-[calc(100dvh-var(--ps-bottom-nav-h))] w-full max-w-[820px] flex-col bg-[var(--bg-page)]"
              >
                <header className="sticky top-0 z-20 flex h-[58px] items-center justify-between border-b border-[var(--border-hair)] bg-[var(--bg-page)] px-3">
                  <button
                    type="button"
                    onClick={() => setCommunitySheet(null)}
                    className="inline-flex min-h-[44px] items-center gap-1 border-0 bg-transparent ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                  >
                    <Icon name="arrow-left" size={16} />
                    <span>返回</span>
                  </button>
                  <span className="truncate px-2 font-[family-name:var(--font-display-serif)] text-[15px] text-[var(--ink-primary)]">
                    {communitySheet.title}
                  </span>
                  {communitySheet.canPackAnthology ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCommunitySheet(null);
                        setActiveTab("shelf");
                        setOpenBookId("book_anthology_10");
                      }}
                      className="inline-flex min-h-[44px] shrink-0 items-center gap-1 border-0 bg-transparent ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
                    >
                      <Icon name="plus" size={14} />
                      <span>整卷加入书架</span>
                    </button>
                  ) : (
                    <span className="w-[44px]" aria-hidden="true" />
                  )}
                </header>
                <div className="flex flex-1 flex-col gap-4 px-5 py-6">
                  <div className="ps-ui-micro text-[var(--ink-muted)]">
                    融合容器标识：{COMMUNITY_USER_AGENT} · 安全来源校验通过
                  </div>
                  <div className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4">
                    <div className="font-[family-name:var(--font-display-serif)] text-[18px] text-[var(--ink-primary)]">
                      {communitySheet.title}
                    </div>
                    <p className="mt-2 mb-3 break-all font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-secondary)]">
                      {communitySheet.url}
                    </p>
                    <a
                      href={communitySheet.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ps-spine-action text-[13.5px]"
                    >
                      <span>在外部浏览器打开</span>
                      <span aria-hidden="true">→</span>
                    </a>
                  </div>
                </div>
              </section>
            ) : (
              <CommunityIndexView
                offlineSalonOutboxCount={salonOutbox.length}
                onOpenOutbox={() => {
                  setActiveTab("profile");
                  setProfileSubView("notes");
                }}
                onOpenCommunityPath={(path, title, canPackAnthology) => {
                  const target = `${SITE_ORIGIN}${path}`;
                  if (!isCommunityUrl(target)) return;
                  setCommunitySheet({
                    url: target,
                    title,
                    canPackAnthology: Boolean(canPackAnthology),
                  });
                }}
              />
            )
          ) : (
            <ProfileView
              interfacePaper={state.prefs.interfacePaper}
              isDark={resolvedShellDark}
              bookCount={state.books.length}
              noteCount={state.marks.length}
              {...(state.marks[0]
                ? { latestNotePreview: state.marks[0].note || state.marks[0].quote }
                : {})}
              readingDays={state.readingDays}
              storageBackendLabel={
                state.storageBackend === "sqlite-native"
                  ? "原生标准 SQLite (无 SQLCipher) · WAL"
                  : "本地持久化存储 · 个人与共读双分区"
              }
              onChangeInterfacePaper={(interfacePaper) =>
                commitState((prev) => ({ ...prev, prefs: { ...prev.prefs, interfacePaper } }))
              }
              onOpenFullYearCalendar={() => setProfileSubView("calendar")}
              onOpenAllNotes={() => setProfileSubView("notes")}
              onOpenByosSync={() => setProfileSubView("sync")}
              onOpenAppearanceSettings={() => setProfileSubView("appearance")}
              {...(ENABLE_P0B_HARNESS ? { onOpenDiagnostics: () => setDiagOpen(true) } : {})}
            />
          )}
        </MobileShellFrame>
      )}

      {activeConflictId && conflicts.find((c) => c.id === activeConflictId) ? (
        <ConflictMergeSheet
          item={conflicts.find((c) => c.id === activeConflictId)!}
          onResolve={handleResolveConflict}
          onClose={() => setActiveConflictId(null)}
        />
      ) : null}

      {ENABLE_P0B_HARNESS && diagOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--bg-backdrop)] p-3 sm:items-center">
          <section
            aria-label="P0-B 容器与 SQLite 自检"
            className="flex max-h-[82dvh] w-full max-w-[520px] flex-col border border-[var(--border-control)] bg-[var(--bg-sheet)] p-4 text-[var(--ink-primary)]"
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            <div className="flex items-center justify-between border-b border-[var(--border-hair)] pb-2">
              <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[16px] font-medium">
                P0-B 容器竞速与 SQLite FTS5 自检
              </h2>
              <button
                type="button"
                aria-label="关闭自检面板"
                onClick={() => setDiagOpen(false)}
                className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
            <div className="ps-drawer-scroll mt-3 flex flex-col gap-3">
              <div className="ps-ui-micro text-[var(--ink-secondary)]">
                存储引擎：{state.storageBackend} · Origin：{window.location.origin}
              </div>
              <button
                type="button"
                disabled={raceRunning}
                onClick={() => void executeRace()}
                className="min-h-[44px] w-full border-[1.5px] border-[var(--ink-primary)] bg-[var(--bg-sheet)] font-[family-name:var(--font-body-serif)] text-[14px] text-[var(--ink-primary)] cursor-pointer"
              >
                {raceRunning
                  ? "正在执行 Plan C vs A′ 真机竞速……"
                  : "运行 P0-B 真机竞速与 FTS5 自检"}
              </button>
              {raceReport ? (
                <pre className="m-0 overflow-x-auto bg-[var(--bg-whisper)] p-3 font-[family-name:var(--font-mono)] text-[11px] leading-[1.55] text-[var(--ink-primary)]">
                  {JSON.stringify(raceReport, null, 2)}
                </pre>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
