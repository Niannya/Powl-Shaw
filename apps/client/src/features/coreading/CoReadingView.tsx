import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  Icon,
  OfflineBanner,
  SlidingSegmentedControl,
  TopProgressThread,
  WarmDrawer,
} from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type {
  CircleExcerptInput,
  CircleFeedEntry,
  CoReadingBookSummary,
  CoReadingEssayItem,
  CoReadingMatrixRow,
  PngSaveResult,
  ShelfBook,
  UserSession,
} from "@/ports/types";
import { CoReadingLobby } from "./CoReadingLobby";
import { CircleFeedView, type CircleFilter } from "./CircleFeedView";
import { CircleComposers } from "./CircleComposers";
import { control, pill, selected, usePendingAction } from "./CommunityControls";

export interface CoReadingViewProps {
  readonly isLoading?: boolean;
  readonly isLoggedIn: boolean;
  readonly session?: UserSession | null;
  readonly onCheckSession?: () => Promise<UserSession | null>;
  readonly isOffline: boolean;
  readonly lobbyBooks: readonly CoReadingBookSummary[];
  readonly shelfBooks: readonly ShelfBook[];
  readonly circleFeed: readonly CircleFeedEntry[];
  readonly circleHasMore?: boolean;
  readonly onLoadOlderCircle?: () => Promise<void>;
  readonly onSavePng?: (filename: string, base64Png: string) => Promise<boolean | PngSaveResult>;
  readonly onOpenWishDrawer?: () => void;
  readonly wishCount?: number;
  readonly onRequireLogin: () => void;
  readonly onRefreshLobby: () => Promise<void>;
  readonly onEnrollBook: (bookId: string) => Promise<void>;
  readonly onOpenCoReadingBook: (bookId: string, initialChapterIndex?: number) => void;
  readonly onDownloadOffline: (bookId: string) => Promise<void>;
  readonly onLoadMatrix: (bookId: string) => Promise<readonly CoReadingMatrixRow[]>;
  readonly onLoadEssays: (bookId: string) => Promise<readonly CoReadingEssayItem[]>;
  readonly onLoadEssayDetail?: (essayId: string) => Promise<CoReadingEssayItem | null>;
  readonly onSaveEssay: (input: {
    bookId: string;
    title: string;
    body: string;
    hasSpoilerWarning: boolean;
    revision?: number;
    quotedOriginalWordsCount?: number;
    blocks?: readonly { kind: "quote" | "paragraph"; text: string }[];
  }) => Promise<CoReadingEssayItem>;
  readonly onPublishExcerpt: (input: CircleExcerptInput) => Promise<void>;
  readonly onPublishBookList: (input: {
    title: string;
    description: string;
    items: readonly { title: string; author: string; recommendation: string }[];
  }) => Promise<void>;
  readonly onToggleCircleLike: (entryId: string) => Promise<void>;
  readonly onReplyCircleEntry: (entryId: string, body: string) => Promise<void>;
  readonly initialComposerQuote?: { quote: string; bookTitle: string; bookAuthor: string } | null;
  readonly onClearInitialComposerQuote?: () => void;
}

type PublishMode = "choose" | "excerpt" | "handoff" | "list";
const sections = [
  { value: "room", label: "共读室" },
  { value: "circle", label: "书友圈" },
] as const;
type Section = (typeof sections)[number]["value"];

function useLobbyRefresh({
  lobbyBooks,
  circleFeed,
  onRefreshLobby,
  isLoading,
}: CoReadingViewProps) {
  const refresh = usePendingAction();
  const [message, setMessage] = useState("");
  const before = useRef<string | null>(null);
  // Read the committed lists, including updates batched with a slow request's resolution.
  useEffect(() => {
    if (refresh.pending || isLoading || before.current === null) return;
    if (!refresh.error) {
      setMessage(
        JSON.stringify([lobbyBooks, circleFeed]) === before.current
          ? "当前已是最新"
          : "已同步最新内容",
      );
    }
    before.current = null;
  }, [refresh.pending, refresh.error, isLoading, lobbyBooks, circleFeed]);

  function reload() {
    if (refresh.pending || isLoading) return;
    setMessage("");
    before.current = JSON.stringify([lobbyBooks, circleFeed]);
    void refresh.run(async () => {
      const [result] = await Promise.allSettled([
        Promise.resolve().then(onRefreshLobby),
        new Promise((resolve) => window.setTimeout(resolve, 450)),
      ]);
      if (result.status === "rejected") throw result.reason;
    }, "网络异常，已保留本地内容 · 重试");
  }
  return { pending: refresh.pending, error: refresh.error, message, reload };
}

function RefreshNotice({ error, message, reload }: ReturnType<typeof useLobbyRefresh>) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), error ? 8000 : message ? 2200 : 4000);
    return () => window.clearTimeout(timer);
  }, [message, error]);
  if (!visible) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(var(--ps-safe-top)+74px)] z-30 flex justify-center px-3">
      {error ? (
        <div role="alert">
          <button
            type="button"
            className={
              pill + " " + selected + " pointer-events-auto shadow-[var(--ps-shadow-float)]"
            }
            onClick={reload}
          >
            {error}
          </button>
        </div>
      ) : message ? (
        <span
          role="status"
          className="ps-ui-label rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-4 py-2 text-[13px] shadow-[var(--ps-shadow-float)]"
        >
          {message}
        </span>
      ) : (
        <OfflineBanner />
      )}
    </div>
  );
}

export function CoReadingView(props: CoReadingViewProps) {
  const { initialComposerQuote, onClearInitialComposerQuote, isLoggedIn, isOffline, isLoading } =
    props;
  const [section, setSection] = useState<Section>(initialComposerQuote ? "circle" : "room");
  const [filter, setFilter] = useState<CircleFilter>("all");
  const [publishMode, setMode] = useState<PublishMode | null>(null);
  const mode = isLoggedIn ? publishMode : null;
  function openComposer(next: PublishMode) {
    if (!isLoggedIn) return props.onRequireLogin();
    setMode(next);
  }
  const positions = useRef({ room: 0, circle: 0 });
  const current = useRef(section);
  const changeSection = useCallback((next: Section) => {
    if (next === current.current) return;
    positions.current[current.current] = window.scrollY;
    setSection(next);
  }, []);
  useLayoutEffect(() => {
    if (section === current.current) return;
    current.current = section;
    window.scrollTo({ top: positions.current[section], behavior: "instant" });
  }, [section]);
  // Mount the handoff dialog after the app registers the new tab's back handler.
  const acceptHandoff = useEffectEvent(() => {
    if (!isLoggedIn) onClearInitialComposerQuote?.();
    openComposer("handoff");
  });
  useEffect(() => {
    if (!isLoggedIn) setMode(null);
    if (initialComposerQuote) {
      changeSection("circle");
      acceptHandoff();
    }
  }, [initialComposerQuote, changeSection, isLoggedIn]);

  const refresh = useLobbyRefresh(props);
  const refreshing = refresh.pending || !!isLoading;
  const [firstLoad, setFirstLoad] = useState(!!isLoading);
  useEffect(() => {
    if (!isLoading) setFirstLoad(false);
  }, [isLoading]);

  function closeComposer() {
    setMode(null);
    onClearInitialComposerQuote?.();
  }
  useBackHandler(mode === "choose", closeComposer);
  return (
    <div className="mx-auto w-full min-w-0 max-w-[980px] px-4 pt-3 pb-8 sm:px-7">
      <div className="sticky top-[var(--ps-safe-top)] z-20 mb-4 bg-[var(--bg-page)]">
        <TopProgressThread active={refreshing} />
        <header className="-mx-2 grid min-h-[58px] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1 sm:mx-0 sm:grid-cols-[1fr_auto_1fr] sm:gap-0">
          <div className="flex min-w-0 items-center pl-2 sm:pl-0">
            <div className="shrink-0">
              <h1 className="ps-display-title m-0 text-[24px] leading-snug">共读</h1>
              {isOffline && (
                <span className="ps-ui-label block text-[var(--ink-secondary)]">离线</span>
              )}
            </div>
          </div>
          <div className="mx-auto w-[clamp(104px,100%,180px)] sm:w-[180px]">
            <SlidingSegmentedControl
              options={sections}
              value={section}
              onChange={changeSection}
              ariaLabel="共读分区"
            />
          </div>
          <div className="flex min-w-0 items-center justify-end sm:gap-1">
            {props.onOpenWishDrawer && (
              <button
                type="button"
                aria-haspopup="dialog"
                className="ps-ui-label ps-pressable inline-flex min-h-11 min-w-11 cursor-pointer flex-col items-center justify-center rounded-[10px] border-0 bg-transparent p-0 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] sm:flex-row sm:gap-1 sm:px-2"
                onClick={() => props.onOpenWishDrawer?.()}
              >
                想读
                {props.wishCount != null && props.wishCount > 0 && (
                  <span className="ps-tabular text-[12px]">{props.wishCount}</span>
                )}
              </button>
            )}
            {section === "circle" && (
              <button
                type="button"
                aria-haspopup="dialog"
                aria-label="发布"
                className={
                  pill + " " + selected + " ps-pressable min-w-11 justify-center sm:gap-1.5"
                }
                onClick={() => openComposer("choose")}
              >
                <Icon name="plus" size={16} />
                <span className="hidden sm:inline">发布</span>
              </button>
            )}
            <button
              type="button"
              aria-label={section === "room" ? "刷新共读大厅" : "刷新书友圈"}
              aria-busy={refreshing}
              disabled={refreshing}
              className={control}
              onClick={refresh.reload}
            >
              <Icon name="refresh" size={18} className={refreshing ? "ps-spin-smooth" : ""} />
            </button>
          </div>
        </header>
      </div>
      {!refreshing && (refresh.error || refresh.message || isOffline) && (
        <RefreshNotice key={refresh.error || refresh.message || "offline"} {...refresh} />
      )}
      <div key={section} className="ps-tab-fade">
        {section === "room" ? (
          <CoReadingLobby view={props} refresh={refresh.reload} loading={firstLoad && refreshing} />
        ) : (
          <CircleFeedView
            view={props}
            loading={firstLoad && refreshing}
            filter={filter}
            onFilter={setFilter}
            onCompose={() => openComposer("excerpt")}
          />
        )}
      </div>
      <WarmDrawer
        open={mode === "choose"}
        onClose={closeComposer}
        title="发布到书友圈"
        autoHeightDesktop
      >
        {(
          [
            ["excerpt", "quote", "发摘句短评"],
            ["list", "layers", "新建书单"],
          ] as const
        ).map(([key, icon, label]) => (
          <button
            type="button"
            key={key}
            className="ps-ui-label flex min-h-14 w-full cursor-pointer items-center gap-3 border-0 bg-transparent px-2 text-[15px] text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
            onClick={() => openComposer(key)}
          >
            <Icon name={icon} size={18} />
            {label}
            <Icon name="chevron-right" size={15} className="ml-auto" />
          </button>
        ))}
      </WarmDrawer>
      {(mode === "excerpt" || mode === "list" || (mode === "handoff" && initialComposerQuote)) && (
        <CircleComposers
          mode={mode === "list" ? "list" : "excerpt"}
          view={props}
          onClose={closeComposer}
        />
      )}
    </div>
  );
}
