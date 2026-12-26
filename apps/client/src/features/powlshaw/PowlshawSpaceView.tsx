import React, {
  Activity,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Icon, SegmentedTabs } from "@/components/primitives";
import type { InterfacePaper } from "@/lib/v3-tokens";
import type {
  CustomReadingFont,
  LibraryEventEdition,
  LibraryWorkContent,
  LibraryWorkSummary,
  ListCacheNotice,
  PngSaveResult,
  PowlshawBulletinItem,
  ReaderTypographyPrefs,
  SalonPostItem,
} from "@/ports/types";
import { control, usePendingAction } from "../coreading/CommunityControls";
import { BulletinsSheet } from "./BulletinsSheet";
import { SalonView } from "./SalonView";
import { SalonWorkGuard } from "./SalonQuoteActions";
import { LibraryCatalogView } from "./LibraryCatalogView";
import { readRecent, recordRecent, type WorkTarget } from "./libraryHistory";
import type { SalonTarget } from "./SalonDetailDrawer";
import "./powlshaw-editorial.css";

const LibraryWorkReader = React.lazy(() =>
  import("./LibraryWorkReader").then((m) => ({ default: m.LibraryWorkReader })),
);

type SalonKind = SalonPostItem["kind"];
export type SalonSort = "recent" | "reply";
export type SalonReplyCursor = NonNullable<SalonPostItem["repliesNextCursor"]>;
export type NoteHandoff = { id: number; text: string };
type Channel = "salon" | "library";

const spaceControl = `${control} rounded-[5px]!`;

function salonRequestFailure(error: unknown, offline: boolean) {
  if (offline) return "当前离线";
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/timeout|timed out|超时/i.test(message)) return "连接主站超时";
  if (/502|503|504|server|服务器|维护/i.test(message)) return "主站暂时不可用";
  return "展厅暂时无法更新";
}

export interface PowlshawSpaceViewProps {
  readonly revocationGeneration?: number;
  readonly isLoading?: boolean;
  readonly isLoggedIn: boolean;
  readonly isOffline: boolean;
  readonly isDark: boolean;
  readonly interfacePaper?: InterfacePaper;
  readonly readerPrefs: ReaderTypographyPrefs;
  readonly bulletins: readonly PowlshawBulletinItem[];
  readonly listCache?: {
    readonly salon?: ListCacheNotice;
    readonly library?: ListCacheNotice;
    readonly bulletins?: ListCacheNotice;
  } & Partial<Readonly<Record<SalonKind, ListCacheNotice>>>;
  readonly salonByKind: Partial<Record<SalonKind, readonly SalonPostItem[]>>;
  readonly salonLoadingByKind?: Partial<Record<SalonKind, boolean>>;
  readonly salonHasMore?: Partial<Record<SalonKind, boolean>>;
  readonly onLoadOlderSalon?: (kind: SalonKind, sort?: SalonSort) => Promise<void>;
  readonly salonErrorByKind?: Partial<Record<SalonKind, string | null>>;
  readonly onLoadSalonDetail?: (
    postId: string,
    cursor?: SalonReplyCursor,
  ) => Promise<SalonPostItem | null>;
  readonly libraryEditions: readonly LibraryEventEdition[];
  readonly libraryWorks: readonly LibraryWorkSummary[];
  readonly onRequireLogin: () => void;
  readonly onSelectSalonKind: (
    kind: SalonKind,
    month?: string,
    sort?: SalonSort,
  ) => void | Promise<void>;
  readonly onSortChange?: (kind: SalonKind, sort: SalonSort) => void | Promise<void>;
  readonly onPublishSalonNote: (input: {
    title: string;
    body: string;
    categoryLabel: string;
    kind?: "note" | "thread";
  }) => Promise<void | false>;
  readonly onReplySalonPost: (
    postId: string,
    body: string,
    parentReplyId?: string,
  ) => Promise<void>;
  readonly onToggleSalonLike?: (postId: string) => Promise<void>;
  /** App owns the selected slug and corresponding works. An empty slug selects all works. */
  readonly edition?: string;
  readonly onRetryEdition?: () => void | Promise<void>;
  readonly onSelectEdition?: (slug: string) => void | Promise<void>;
  readonly onSelectLibraryEdition?: (editionSlug?: string, query?: string) => void | Promise<void>;
  readonly onLoadLibraryWork: (
    workSlug: string,
    chapterSlug?: string,
  ) => Promise<LibraryWorkContent | null>;
  readonly onUpdateReaderPrefs?: (patch: Partial<ReaderTypographyPrefs>) => void;
  readonly onToggleDark?: () => void;
  readonly onChromeSync?: (
    surfaceHex: string,
    isDarkIcons: boolean,
    hideStatusBar: boolean,
  ) => void;
  readonly onSavePng?: (filename: string, base64Png: string) => Promise<boolean | PngSaveResult>;
  readonly onSharePng?: (
    filename: string,
    base64Png: string,
  ) => Promise<{ readonly shared: boolean }>;
  readonly onCopyPng?: (
    filename: string,
    base64Png: string,
  ) => Promise<{ readonly copied: boolean }>;
  readonly onSelectionMenuSuppressed?: (suppressed: boolean) => void;
  readonly isDeniedWork?: (slug: string) => boolean;
  readonly customFonts?: readonly CustomReadingFont[];
  readonly onImportCustomFont?: () => Promise<void>;
  readonly onRemoveCustomFont?: (id: string) => Promise<void>;
  readonly onOpenSystemLookup?: (term: string) => Promise<boolean>;
  readonly onRefresh: (kind: SalonKind, month?: string, sort?: SalonSort) => Promise<void>;
  readonly editionLoading?: boolean;
  readonly editionError?: string | null;
  readonly initialNoteDraft?: string | null;
  readonly onClearInitialNoteDraft?: () => void;
}

// Older callers return filtered rows without a selected slug. Recover the scope
// from those rows on remount, without keeping a second copy of App's selection.
function catalogEdition({ edition, libraryWorks, libraryEditions }: PowlshawSpaceViewProps) {
  if (edition !== undefined) return edition;
  const slug = libraryWorks[0]?.editionSlug;
  if (!libraryEditions.some((item) => item.slug !== slug && item.workCount > 0)) return "";
  // An empty filtered response has no slug. Leave the all-works action available.
  if (!libraryWorks.length) return undefined;
  return slug && libraryWorks.every((work) => work.editionSlug === slug) ? slug : "";
}

export function PowlshawSpaceView(view: PowlshawSpaceViewProps) {
  const [channel, setChannel] = useState<Channel>("salon");
  const [target, openWork] = useState<WorkTarget | null>(null);
  const [recent, setRecent] = useState(readRecent);
  // The wishlist reader is a sibling. Its dismissal can reveal an already active catalog.
  useLayoutEffect(() => {
    if (channel !== "library") return;
    const latest = readRecent();
    setRecent((prev) =>
      prev.length === latest.length && prev.every((slug, i) => slug === latest[i]) ? prev : latest,
    );
  }, [channel]);
  const [detail, setDetail] = useState<SalonTarget | null>(null);
  useEffect(() => {
    setDetail(null);
    openWork(null);
  }, [view.isLoggedIn]);
  const [kind, setKind] = useState<SalonPostItem["kind"]>(view.initialNoteDraft ? "note" : "folio");
  const section = channel === "library" ? channel : kind;
  const positions = useRef({ library: 0, folio: 0, note: 0, thread: 0 });
  const current = useRef(section);
  const changeSection = useCallback(
    (next: Channel, nextKind: SalonKind = kind) => {
      const nextSection = next === "library" ? "library" : nextKind;
      if (nextSection === current.current) return;
      positions.current[current.current] = window.scrollY;
      setChannel(next);
      setKind(nextKind);
    },
    [kind],
  );
  useLayoutEffect(() => {
    if (current.current === section) return;
    current.current = section;
    window.scrollTo({ top: positions.current[section], behavior: "instant" });
  }, [section]);
  const [salonSort, setSalonSort] = useState<SalonSort>("recent");
  const [month, setMonth] = useState("");
  const [search, setSearch] = useState<Record<Channel, string | null>>({
    salon: null,
    library: null,
  });
  const searchOpen = search[channel] !== null;
  const searchButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  function setChannelSearch(value: string | null) {
    setSearch((previous) => ({ ...previous, [channel]: value }));
  }
  const queryId = useRef(0);
  const refreshing = useRef(false);
  const [query, setQuery] = useState({ pending: false, error: "" });
  const [refreshed, setRefreshed] = useState(false);
  useEffect(() => {
    if (!refreshed) return;
    const timer = window.setTimeout(() => setRefreshed(false), 2200);
    return () => window.clearTimeout(timer);
  }, [refreshed]);
  // App owns the pages and results. Never serialize filter intents behind a busy flag.
  async function querySalon(run: () => void | Promise<void>, refresh = false) {
    if (refresh && refreshing.current) return;
    refreshing.current = refresh;
    const id = ++queryId.current;
    setRefreshed(false);
    setQuery({ pending: true, error: "" });
    try {
      await run();
      if (queryId.current !== id) return;
      setQuery({ pending: false, error: "" });
      if (refresh) setRefreshed(true);
    } catch (error) {
      if (queryId.current === id) {
        setQuery({ pending: false, error: salonRequestFailure(error, view.isOffline) });
      }
    } finally {
      if (queryId.current === id) refreshing.current = false;
    }
  }
  const activeMonth = kind === "note" ? month : "";
  function selectKind(next: SalonKind) {
    changeSection("salon", next);
    void querySalon(() => view.onSelectSalonKind(next, next === "note" ? month : "", salonSort));
  }
  function selectMonth(next: string) {
    setMonth(next);
    void querySalon(() => view.onSelectSalonKind("note", next, salonSort));
  }
  function selectSort(next: SalonSort) {
    setSalonSort(next);
    void querySalon(() =>
      view.onSortChange
        ? view.onSortChange(kind, next)
        : view.onSelectSalonKind(kind, activeMonth, next),
    );
  }

  // Both retry controls must complete the same category change, even across Activity hides.
  const selection = usePendingAction();
  const attempted = useRef<{ slug: string; commit?: () => void } | null>(null);
  const edition = catalogEdition(view);
  const libraryBusy = selection.pending || !!view.editionLoading;
  const salonBusy = query.pending || !!view.isLoading || !!view.salonLoadingByKind?.[kind];
  // App also stores snapshots per salon category. Give the strip and SalonView the same notice.
  const salonNotice = view.listCache?.salon ?? view.listCache?.[kind];
  const salonView =
    salonNotice && !view.listCache?.salon
      ? { ...view, listCache: { ...view.listCache, salon: salonNotice } }
      : view;
  const staleList = salonView.listCache?.[channel]?.stale;
  const staleBulletins = view.listCache?.bulletins?.stale;
  const channelName = channel === "salon" ? "展厅" : "文库";
  const cachedContent = staleList ? channelName : staleBulletins ? "公告" : "";
  const refreshSpace = channel === "salon" || !!staleBulletins;
  const busy = (refreshSpace && salonBusy) || (channel === "library" && libraryBusy);
  function selectEdition(slug: string, commit?: () => void, retry = false) {
    void selection.run(
      () => {
        attempted.current = commit ? { slug, commit } : { slug };
        if (retry && view.onRetryEdition) return view.onRetryEdition();
        if (view.onSelectEdition) return view.onSelectEdition(slug);
        return view.onSelectLibraryEdition?.(slug || undefined);
      },
      "目录加载失败，请重试。",
      () => {
        // Legacy void callbacks can report failure later through editionError.
        attempted.current = { slug };
        commit?.();
      },
    );
  }
  function retryEdition() {
    const request = attempted.current;
    selectEdition(request?.slug ?? "", request?.commit, true);
  }
  function reload() {
    if (busy) return;
    // App refreshes bulletins only as part of the full space refresh.
    if (refreshSpace)
      return void querySalon(() => view.onRefresh(kind, activeMonth, salonSort), true);
    if (view.editionError || selection.error) return retryEdition();
    selectEdition(edition ?? "");
  }

  const handoffId = useRef(0);
  const [handoff, setHandoff] = useState<NoteHandoff | null>(null);
  const handledDraft = useRef<string | null>(null);
  const acceptNoteDraft = useEffectEvent((text: string) => {
    openWork(null);
    setDetail(null);
    selectKind("note");
    setHandoff({ id: ++handoffId.current, text });
  });
  useLayoutEffect(() => {
    const draft = view.initialNoteDraft ?? null;
    if (draft === handledDraft.current) return;
    handledDraft.current = draft;
    if (draft) acceptNoteDraft(draft);
    else setHandoff(null);
  }, [view.initialNoteDraft]);
  function acknowledgeDraft(id: number) {
    if (id !== handoff?.id || handoff.text !== view.initialNoteDraft) return;
    setHandoff(null);
    view.onClearInitialNoteDraft?.();
  }
  function follow(post: SalonTarget) {
    openWork(null);
    selectKind(post.kind);
    setDetail(post);
  }
  return (
    <div className="mx-auto w-full min-w-0 max-w-[980px] px-4 pb-8 sm:px-7">
      <div className="mb-3 [&>.ps-bulletin-strip]:border-0!">
        <header className="grid h-[56px] grid-cols-[minmax(0,1fr)_clamp(88px,38%,176px)_minmax(0,1fr)] items-center">
          <h1 className="ps-display-title m-0 text-[22px] leading-none whitespace-nowrap">破晓</h1>
          <SegmentedTabs<Channel>
            ariaLabel="破晓分区"
            value={channel}
            onChange={changeSection}
            options={[
              { value: "salon", label: "展厅" },
              { value: "library", label: "文库" },
            ]}
          />
          <div className="flex items-center justify-end">
            <button
              ref={searchButton}
              type="button"
              aria-label={searchOpen ? "关闭搜索" : "搜索破晓内容"}
              aria-expanded={searchOpen}
              aria-controls={searchOpen ? "powlshaw-space-search" : undefined}
              onClick={() => setChannelSearch(searchOpen ? null : "")}
              className={`${spaceControl} aria-expanded:text-[var(--accent-vermilion-ink)]`}
            >
              <Icon name="search" size={18} />
            </button>
            <button
              type="button"
              aria-label={busy ? "正在刷新破晓内容" : "刷新破晓内容"}
              aria-busy={busy}
              disabled={busy}
              onClick={reload}
              className={spaceControl}
            >
              <Icon name="refresh" size={18} className={busy ? "ps-spin-smooth" : ""} />
            </button>
            <span role="status" className="sr-only">
              {channel === "salon" && refreshed && "刷新完成"}
            </span>
          </div>
        </header>
        {searchOpen && (
          <div className="ps-space-search focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--border-control)]">
            <Icon name="search" size={16} className="shrink-0 text-[var(--ink-muted)]" />
            <label className="sr-only" htmlFor="powlshaw-space-search">
              搜索破晓内容
            </label>
            <input
              ref={searchInput}
              id="powlshaw-space-search"
              type="search"
              value={search[channel] ?? ""}
              onChange={(event) => setChannelSearch(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                setChannelSearch(null);
                searchButton.current?.focus();
              }}
              placeholder={channel === "library" ? "搜索篇名或笔名" : "搜索展厅内容"}
              className="min-h-11 min-w-0 flex-1 border-0 bg-transparent text-[15px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus-visible:outline-none!"
              autoFocus
            />
            {search[channel] && (
              <button
                type="button"
                aria-label="清除搜索"
                className="ps-pressable grid min-h-11 min-w-11 shrink-0 place-items-center rounded-[5px] text-[var(--ink-muted)] hover:bg-[var(--bg-whisper)]"
                onClick={() => {
                  setChannelSearch("");
                  searchInput.current?.focus();
                }}
              >
                <Icon name="x" size={16} />
              </button>
            )}
          </div>
        )}
        <BulletinsSheet items={view.bulletins} isOffline={view.isOffline} />
      </div>
      {(view.isOffline || cachedContent) && (
        <div className="ps-ui-label mb-2 flex min-h-11 items-center justify-between gap-2 text-[13px] text-[var(--ink-secondary)]">
          <span role="status" className="min-w-0 truncate">
            {view.isOffline && (cachedContent ? "当前离线，" : "当前离线")}
            {cachedContent && `正在显示${cachedContent}缓存`}
          </span>
          <button type="button" className={spaceControl} onClick={reload} disabled={busy}>
            重试
          </button>
        </div>
      )}
      {channel === "library" && (view.editionLoading || view.editionError) && (
        <div
          role={view.editionError ? "alert" : "status"}
          className="ps-ui-label mb-2 flex min-h-11 items-center justify-between gap-2 text-[13px] text-[var(--ink-secondary)]"
        >
          <span>{view.editionError ?? "正在加载文库作品…"}</span>
          {view.editionError ? (
            <button
              type="button"
              className={spaceControl}
              onClick={retryEdition}
              disabled={libraryBusy}
            >
              重试
            </button>
          ) : null}
        </div>
      )}
      <Activity mode={channel === "salon" ? "visible" : "hidden"}>
        <SalonWorkGuard value={view.isDeniedWork}>
          <SalonView
            key={String(view.isLoggedIn)}
            view={salonView}
            active={detail}
            onActive={setDetail}
            onRead={openWork}
            kind={kind}
            onKind={selectKind}
            month={activeMonth}
            onMonthChange={selectMonth}
            handoff={handoff}
            onReceived={acknowledgeDraft}
            sort={salonSort}
            onSortChange={selectSort}
            onPublished={(published = "note") => {
              // App updates the current query itself. A cross-channel post needs a new query.
              if (published !== kind) selectKind(published);
            }}
            busy={salonBusy}
            error={query.error}
            searchQuery={search.salon ?? ""}
          />
        </SalonWorkGuard>
      </Activity>
      <LibraryCatalogView
        visible={channel === "library"}
        recent={recent}
        onRead={openWork}
        view={view}
        edition={edition}
        onSelectEdition={selectEdition}
        onRetryEdition={retryEdition}
        error={selection.error}
        loading={libraryBusy}
        refresh={reload}
        searchQuery={search.library ?? ""}
      />
      {target && (
        <Suspense
          fallback={
            <div
              role="status"
              className="ps-ui-label fixed inset-0 z-50 grid place-items-center bg-[var(--bg-page)] text-[14px] text-[var(--ink-secondary)]"
            >
              正在打开作品…
            </div>
          }
        >
          <LibraryWorkReader
            key={JSON.stringify([target.slug, target.chapterSlug])}
            view={view}
            target={target}
            onRead={openWork}
            onFollow={follow}
            onOpened={(slug) => setRecent(recordRecent(slug, readRecent()))}
            onClose={() => openWork(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
