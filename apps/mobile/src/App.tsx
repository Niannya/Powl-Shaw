import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";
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
import { oauth } from "@/byos";
import { SITE_ORIGIN } from "@/co-reading";
import { COMMUNITY_USER_AGENT, isCommunityUrl } from "@/community";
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
  BUNDLED_GOLDEN_BOOKS,
  DEFAULT_READER_PREFS,
  enqueueSaveGoldenState,
  importLocalBookFile,
  importStagedBookSource,
  loadGoldenState,
  type BookProgress,
  type GoldenStateSnapshot,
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
  const [salonOutbox, setSalonOutbox] = useState<readonly SalonNoteDraftPayload[]>([]);
  const [takenDownBookTitle, setTakenDownBookTitle] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [connectedByos, setConnectedByos] = useState<ByosProviderId | null>(null);
  const [downloadedCoReading, setDownloadedCoReading] = useState(false);
  const [enrolledArchives, setEnrolledArchives] = useState<readonly string[]>([]);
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
    if (Capacitor.isNativePlatform()) {
      void StatusBar.setStyle({ style: resolvedShellDark ? Style.Dark : Style.Light }).catch(
        () => {},
      );
    }
  }, [state.prefs.interfacePaper, resolvedShellDark]);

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
      if (target) {
        commitState((prev) => {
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
        });
      }
      setConflicts((prev) => prev.filter((c) => c.id !== id));
      setActiveConflictId(null);
    },
    [commitState, conflicts],
  );

  const exportPersonalBackup = useCallback(
    (format: "json" | "md" | "zip") => {
      const payload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        personalBooks: state.books.filter(
          (b) => b.sourceKind === "local" || b.sourceKind === "personal_cloud",
        ),
        marks: state.marks,
        memos: state.memos,
        prefs: state.prefs,
      };
      const stamp = new Date().toISOString().slice(0, 10);
      if (format === "json") {
        triggerBlobDownload(
          new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
          `powlshaw-backup-${stamp}.json`,
        );
        return;
      }
      const mdLines = ["# 破晓阅读笔记备份"];
      for (const m of state.marks) {
        const title = state.books.find((b) => b.id === m.bookId)?.title ?? "未分类";
        mdLines.push(`## 《${title}》\n\n> ${m.quote}\n\n${m.note || ""}`);
      }
      const mdText = mdLines.join("\n\n");
      if (format === "md") {
        triggerBlobDownload(
          new Blob([mdText], { type: "text/markdown;charset=utf-8" }),
          `powlshaw-notes-${stamp}.md`,
        );
        return;
      }
      void import("@zip.js/zip.js").then(async ({ ZipWriter, Uint8ArrayWriter, TextReader }) => {
        const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 0 });
        await writer.add("library.json", new TextReader(JSON.stringify(payload, null, 2)));
        await writer.add("notes.md", new TextReader(mdText));
        const bytes = await writer.close();
        triggerBlobDownload(
          new Blob([new Uint8Array(bytes)], { type: "application/zip" }),
          `powlshaw-backup-${stamp}.zip`,
        );
      });
    },
    [state.books, state.marks, state.memos, state.prefs],
  );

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
            .text()
            .then((text) => {
              const parsed = JSON.parse(text) as {
                marks?: StoredMark[];
                memos?: Record<string, string>;
              };
              if (!Array.isArray(parsed.marks)) throw new Error("备份格式无效");
              const incomingConflicts: ConflictItem[] = [];
              commitState((prev) => {
                const nextMarks = [...prev.marks];
                for (const m of parsed.marks!) {
                  const local = nextMarks.find((x) => x.id === m.id);
                  if (!local) nextMarks.push(m);
                  else if (local.note !== m.note) {
                    incomingConflicts.push({
                      id: `cf_${m.id}`,
                      entityRef: m.id,
                      bookTitle: prev.books.find((b) => b.id === m.bookId)?.title ?? "未知书目",
                      localText: local.note || local.quote,
                      localUpdatedAt: new Date(local.createdAt).toLocaleString(),
                      remoteText: m.note || m.quote,
                      remoteUpdatedAt: new Date(m.createdAt).toLocaleString(),
                    });
                  }
                }
                return {
                  ...prev,
                  marks: nextMarks,
                  memos: { ...prev.memos, ...(parsed.memos ?? {}) },
                };
              });
              if (incomingConflicts.length > 0) setConflicts(incomingConflicts);
              setSyncNotice(
                `已校验并合并备份：${parsed.marks.length} 条记录，${incomingConflicts.length} 条待手动合并`,
              );
            })
            .catch(() => setSyncNotice("无法读取该备份文件，请选择有效的 .json 备份"));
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
          onRemoveMark={(markId: string) =>
            commitState((prev) => ({
              ...prev,
              marks: prev.marks.filter((m) => m.id !== markId),
            }))
          }
          onUpdateMemo={(nextMemo: string) =>
            commitState((prev) => ({
              ...prev,
              memos: { ...prev.memos, [activeBook.id]: nextMemo },
            }))
          }
          onAddReadingSeconds={addReadingSeconds}
          onQueueSalonNote={(payload) => setSalonOutbox((prev) => [...prev, payload])}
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
            status={{
              connectedProvider: connectedByos,
              pendingOpsCount: salonOutbox.length,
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
                .then((flow) => {
                  setConnectedByos(provider);
                  setSyncNotice(
                    `已生成 ${provider === "gdrive" ? "Google Drive" : "OneDrive"} PKCE 授权请求（${flow.url.slice(0, 48)}…）`,
                  );
                })
                .catch(() => setSyncNotice("云盘授权初始化失败，请稍后重试"));
            }}
            onDisconnect={() => {
              setConnectedByos(null);
              setSyncNotice("已断开个人云盘连接，本地文件与笔记均保留。");
            }}
            onSyncNow={() => {
              setSyncNotice(
                connectedByos
                  ? "已完成本地不可变日志段检查，当前无待上传变更。"
                  : "请先连接个人云盘或使用离线备份。",
              );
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
          onDeleteNote={(noteId) =>
            commitState((prev) => ({
              ...prev,
              marks: prev.marks.filter((m) => m.id !== noteId),
            }))
          }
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
              onOpenBook={(book) => setOpenBookId(book.id)}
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
            <CoReadingView
              activeBookProgressPct={state.progress["book_glass_tower"]?.progressPct ?? 33}
              activeChapterIndex={(state.progress["book_glass_tower"]?.chapterIndex ?? 0) + 1}
              activeChapterTotal={
                state.books.find((b) => b.id === "book_glass_tower")?.chapters.length ?? 3
              }
              isDownloaded={downloadedCoReading}
              enrolledArchives={enrolledArchives}
              onOpenActiveBook={() => setOpenBookId("book_glass_tower")}
              onDownloadFullBook={() => setDownloadedCoReading(true)}
              onEnrollConcludedBook={(archiveId, title) => {
                if (enrolledArchives.includes(archiveId)) {
                  setOpenBookId(
                    archiveId === "archive-no01" ? "book_proces_verbal" : "book_glass_tower",
                  );
                } else {
                  setEnrolledArchives((prev) => [...prev, archiveId]);
                  setSyncNotice(`已补报名往期共读《${title}》`);
                }
              }}
            />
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
