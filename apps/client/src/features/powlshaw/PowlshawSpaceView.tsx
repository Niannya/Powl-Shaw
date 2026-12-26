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
import { Icon, OfflineBanner, SlidingSegmentedControl } from "@/components/primitives";
import type { InterfacePaper } from "@/lib/v3-tokens";
import type {
  CustomReadingFont,
  LibraryEventEdition,
  LibraryWorkContent,
  LibraryWorkSummary,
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
type Channel = "salon" | "library";

export interface PowlshawSpaceViewProps {
  readonly isLoading?: boolean;
  readonly isLoggedIn: boolean;
  readonly isOffline: boolean;
  readonly isDark: boolean;
  readonly interfacePaper?: InterfacePaper;
  readonly readerPrefs: ReaderTypographyPrefs;
  readonly bulletins: readonly PowlshawBulletinItem[];
  readonly salonByKind: Partial<Record<SalonKind, readonly SalonPostItem[]>>;
  readonly salonLoadingByKind?: Partial<Record<SalonKind, boolean>>;
  readonly salonErrorByKind?: Partial<Record<SalonKind, string | null>>;
  readonly onLoadSalonDetail?: (postId: string) => Promise<SalonPostItem | null>;
  readonly libraryEditions: readonly LibraryEventEdition[];
  readonly libraryWorks: readonly LibraryWorkSummary[];
  readonly onRequireLogin: () => void;
  readonly onSelectSalonKind: (kind: "folio" | "note" | "thread") => void;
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
  readonly onRefresh: (kind: SalonKind) => Promise<void>;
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
  }, [channel, view]);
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
  const refresh = usePendingAction();
  const [refreshed, setRefreshed] = useState(false);
  useEffect(() => {
    if (!refreshed) return;
    const timer = window.setTimeout(() => setRefreshed(false), 2200);
    return () => window.clearTimeout(timer);
  }, [refreshed]);
  const requests = {
    folio: usePendingAction(),
    note: usePendingAction(),
    thread: usePendingAction(),
  };
  const busy = refresh.pending || !!view.isLoading;
  const reload = () =>
    void refresh.run(
      async () => {
        setRefreshed(false);
        const [result] = await Promise.allSettled([
          Promise.resolve().then(() => view.onRefresh(kind)),
          new Promise((resolve) => window.setTimeout(resolve, 450)),
        ]);
        if (result.status === "rejected") throw result.reason;
      },
      "刷新失败，点击重试",
      () => setRefreshed(true),
    );
  function selectKind(next: SalonPostItem["kind"]) {
    changeSection("salon", next);
    if (!view.salonLoadingByKind?.[next])
      void requests[next].run(() => view.onSelectSalonKind(next), "展厅内容加载失败，请重试。");
  }
  const handledDraft = useRef<string | null>(null);
  const acceptNoteDraft = useEffectEvent(() => {
    openWork(null);
    setDetail(null);
    selectKind("note");
  });
  useEffect(() => {
    const draft = view.initialNoteDraft ?? null;
    if (draft === handledDraft.current) return;
    handledDraft.current = draft;
    if (draft) acceptNoteDraft();
  }, [view.initialNoteDraft]);
  function follow(post: SalonTarget) {
    openWork(null);
    selectKind(post.kind);
    setDetail(post);
  }
  return (
    <div className="mx-auto w-full min-w-0 max-w-[980px] px-4 pt-3 pb-8 sm:px-7">
      <div className="@container mb-4 bg-[var(--bg-page)]">
        <header className="grid min-h-[56px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-[var(--border-hair)] @max-[352px]:grid-cols-[minmax(0,1fr)_auto] @max-[352px]:grid-rows-[44px_auto] @max-[352px]:gap-y-1 @max-[352px]:pb-2">
          <div className="flex min-w-0 items-baseline gap-2">
            <h1 className="ps-display-title m-0 shrink-0 text-[22px] leading-none whitespace-nowrap">
              破晓
            </h1>
            <span className="ps-latin-eyebrow hidden truncate text-[var(--ink-muted)] sm:inline">
              EST. 2017
            </span>
          </div>
          <div className="w-[152px] shrink-0 sm:w-[176px] @max-[352px]:col-span-full @max-[352px]:row-start-2 @max-[352px]:w-full">
            <SlidingSegmentedControl
              ariaLabel="破晓分区"
              value={channel}
              onChange={changeSection}
              options={[
                { value: "salon", label: "展厅" },
                { value: "library", label: "文库" },
              ]}
            />
          </div>
          <div className="relative flex shrink-0 items-center justify-end @max-[352px]:col-start-2 @max-[352px]:row-start-1">
            <button
              type="button"
              aria-label={refresh.pending ? "正在刷新破晓内容" : "刷新破晓内容"}
              aria-busy={busy}
              disabled={busy}
              onClick={reload}
              className={control}
            >
              <Icon name="refresh" size={18} className={refresh.pending ? "ps-spin-smooth" : ""} />
            </button>
            <span
              role="status"
              className="ps-ui-label absolute top-full right-0 text-[12px] whitespace-nowrap text-[var(--ink-secondary)] @max-[352px]:static @max-[352px]:order-first"
            >
              {refreshed && "刷新完成"}
            </span>
          </div>
        </header>
      </div>
      <BulletinsSheet items={view.bulletins} />
      {view.isOffline && (
        <div className="mb-4">
          <OfflineBanner />
        </div>
      )}
      {refresh.error && (
        <div role="alert" className="text-center">
          <button type="button" className={control} onClick={reload} disabled={busy}>
            {refresh.error}
          </button>
        </div>
      )}
      <Activity mode={channel === "salon" ? "visible" : "hidden"}>
        <SalonWorkGuard value={view.isDeniedWork}>
          <SalonView
            key={String(view.isLoggedIn)}
            view={view}
            active={detail}
            onActive={setDetail}
            onRead={openWork}
            kind={kind}
            onKind={selectKind}
            onPublished={(published = "note") => changeSection("salon", published)}
            busy={busy || requests[kind].pending}
            error={requests[kind].error}
          />
        </SalonWorkGuard>
      </Activity>
      <LibraryCatalogView
        visible={channel === "library"}
        recent={recent}
        onRead={openWork}
        view={view}
        edition={catalogEdition(view)}
        onSelectEdition={
          view.onSelectEdition ?? ((slug) => view.onSelectLibraryEdition?.(slug || undefined))
        }
        loading={busy}
        refresh={reload}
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
