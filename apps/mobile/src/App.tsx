import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { changeTheme } from "@powlshaw/contracts";
import {
  BookshelfView,
  CommunityIndexView,
  CoReadingView,
  MobileShellFrame,
  ProfileView,
  type PrimaryTab,
} from "@/components/ShellChrome";
import { Icon } from "@/components/primitives";
import type { BunkoBookItem } from "@/components/BunkoCover";
import { GoldenReaderView } from "@/reader/GoldenReaderView";
import type { P0BRaceReport } from "@/reader/P0BRaceHarness";
import {
  BUNDLED_GOLDEN_BOOKS,
  DEFAULT_READER_PREFS,
  enqueueSaveGoldenState,
  importLocalBookFile,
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
        accept=".epub,.txt,.md,.markdown"
        className="hidden"
        onChange={(e) => {
          void handleImportFileChange(e.target.files?.[0]);
          e.currentTarget.value = "";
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

      {activeBook ? (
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
          onExit={() => setOpenBookId(null)}
        />
      ) : (
        <MobileShellFrame
          activeTab={activeTab}
          onSelectTab={setActiveTab}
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
              onTriggerImport={() => fileInputRef.current?.click()}
            />
          ) : activeTab === "co-reading" ? (
            <CoReadingView />
          ) : activeTab === "community" ? (
            <CommunityIndexView />
          ) : (
            <ProfileView
              interfacePaper={state.prefs.interfacePaper}
              isDark={resolvedShellDark}
              storageBackendLabel={
                state.storageBackend === "sqlite-native"
                  ? "原生标准 SQLite (无 SQLCipher) · WAL"
                  : "本地持久化存储 · 个人与共读双分区"
              }
              onChangeInterfacePaper={(interfacePaper) =>
                commitState((prev) => ({ ...prev, prefs: { ...prev.prefs, interfacePaper } }))
              }
              {...(ENABLE_P0B_HARNESS ? { onOpenDiagnostics: () => setDiagOpen(true) } : {})}
            />
          )}
        </MobileShellFrame>
      )}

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
