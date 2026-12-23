import { lazy, Suspense, useEffect, useState } from "react";
import {
  BookshelfView,
  CommunityIndexView,
  CoReadingView,
  MobileShellFrame,
  ProfileView,
  type PrimaryTab,
} from "@/components/ShellChrome";
import type { BlindTestMode, SpecimenBoardId } from "@/specimens/SpecimenLab";
import type { BunkoBookItem } from "@/components/BunkoCover";
import type { InterfacePaper } from "@/lib/mobile-tokens";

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
  // Query strings often decode unencoded `+` into a trailing space (`"C "` -> `"C+"`)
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
    paper: rawPaper && VALID_PAPERS.has(rawPaper) ? rawPaper : ("washi" as InterfacePaper),
    isDark: rawTheme === "dark",
    blind: rawBlind && VALID_BLIND.has(rawBlind) ? rawBlind : ("none" as BlindTestMode),
    largeText: rawScale === "1.25",
    clean,
  };
}

export function App() {
  const initial = readInitialQuery();
  const [view, setView] = useState<"shell" | "specimens">(initial.view);
  const [activeTab, setActiveTab] = useState<PrimaryTab>("shelf");
  const [interfacePaper, setInterfacePaper] = useState<InterfacePaper>(initial.paper);
  const [isDark, setIsDark] = useState<boolean>(initial.isDark);
  const [books, setBooks] = useState<readonly BunkoBookItem[]>([]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.paper = interfacePaper;
    root.dataset.theme = isDark ? "dark" : "light";
  }, [interfacePaper, isDark]);

  // Dev-only demo shelf books loaded dynamically so production bundle carries zero sample fixtures
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    let active = true;
    void import("@/specimens/sample-data").then((m) => {
      if (active) setBooks(m.SAMPLE_BOOKS);
    });
    return () => {
      active = false;
    };
  }, []);

  if (view === "specimens" && LazySpecimenLab) {
    return (
      <Suspense fallback={null}>
        <LazySpecimenLab
          initialBoard={initial.board}
          interfacePaper={interfacePaper}
          isDark={isDark}
          cleanMode={initial.clean}
          initialBlindMode={initial.blind}
          initialLargeText={initial.largeText}
          onChangeInterfacePaper={setInterfacePaper}
          onToggleDark={() => setIsDark((v) => !v)}
          onSwitchToShell={() => setView("shell")}
        />
      </Suspense>
    );
  }

  return (
    <MobileShellFrame
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      isDark={isDark}
      onToggleDark={() => setIsDark((v) => !v)}
    >
      {activeTab === "shelf" ? (
        <BookshelfView books={books} />
      ) : activeTab === "co-reading" ? (
        <CoReadingView />
      ) : activeTab === "community" ? (
        <CommunityIndexView />
      ) : (
        <ProfileView
          interfacePaper={interfacePaper}
          isDark={isDark}
          onChangeInterfacePaper={setInterfacePaper}
        />
      )}
    </MobileShellFrame>
  );
}
