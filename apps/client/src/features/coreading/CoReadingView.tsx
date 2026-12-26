import { useEffect, useEffectEvent, useRef, useState } from "react";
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
  readonly onSavePng?: (filename: string, base64Png: string) => Promise<boolean | PngSaveResult>;
  readonly onSharePng?: (
    filename: string,
    base64Png: string,
  ) => Promise<{ readonly shared: boolean }>;
  readonly onCopyPng?: (
    filename: string,
    base64Png: string,
  ) => Promise<{ readonly copied: boolean }>;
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
  isOffline,
}: CoReadingViewProps) {
  const refresh = usePendingAction();
  const [message, setMessage] = useState("");
  const before = useRef<string | null>(null);
  // The shell can supply an empty snapshot before its first request has settled.
  const [initial, setInitial] = useState(
    () => isLoading === undefined && !isOffline && !lobbyBooks.length,
  );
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

  function request(manual: boolean) {
    if (refresh.pending || isLoading) return;
    setMessage("");
    before.current = manual ? JSON.stringify([lobbyBooks, circleFeed]) : null;
    void refresh.run(async () => {
      if (!manual) return onRefreshLobby();
      const [result] = await Promise.allSettled([
        Promise.resolve().then(onRefreshLobby),
        new Promise((resolve) => window.setTimeout(resolve, 450)),
      ]);
      if (result.status === "rejected") throw result.reason;
    }, "共读内容加载失败。");
  }
  const loadInitial = useEffectEvent(() => {
    if (!lobbyBooks.length && !isOffline) request(false);
  });
  useEffect(() => {
    if (!initial) return;
    setInitial(false);
    loadInitial();
  }, [initial]);
  return {
    pending: initial || refresh.pending || !!isLoading,
    error: refresh.error,
    message,
    reload: () => request(true),
  };
}

function RefreshNotice({ message }: { message: string }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), message ? 2200 : 4000);
    return () => window.clearTimeout(timer);
  }, [message]);
  if (!visible) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--ps-bottom-nav-h)+var(--ps-safe-bottom)+12px)] z-30 flex justify-center px-3">
      {message ? (
        <span
          role="status"
          className="ps-ui-label rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 py-2 text-[13px] shadow-[var(--ps-shadow-float)]"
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
  const { initialComposerQuote, onClearInitialComposerQuote, isLoggedIn, isOffline } = props;
  const [section, setSection] = useState<Section>(initialComposerQuote ? "circle" : "room");
  const [filter, setFilter] = useState<CircleFilter>("all");
  const filterScrollLeft = useRef(0);
  const [publishMode, setMode] = useState<PublishMode | null>(null);
  const mode = isLoggedIn ? publishMode : null;
  function openComposer(next: PublishMode) {
    if (!isLoggedIn) return props.onRequireLogin();
    setMode(next);
  }
  // Mount the handoff dialog after the app registers the new tab's back handler.
  const acceptHandoff = useEffectEvent(() => {
    if (!isLoggedIn) onClearInitialComposerQuote?.();
    openComposer("handoff");
  });
  useEffect(() => {
    if (!isLoggedIn) setMode(null);
    if (initialComposerQuote) {
      setSection("circle");
      acceptHandoff();
    }
  }, [initialComposerQuote, isLoggedIn]);

  const refresh = useLobbyRefresh(props);
  const refreshing = refresh.pending;
  const failed = !refreshing && !!refresh.error;

  function closeComposer() {
    setMode(null);
    onClearInitialComposerQuote?.();
  }
  useBackHandler(mode === "choose", closeComposer);
  return (
    <div className="mx-auto w-full min-w-0 max-w-[980px] px-4 pt-3 pb-8 sm:px-7">
      <div className="@container mb-4 bg-[var(--bg-page)]">
        <TopProgressThread active={refreshing} />
        <header className="grid min-h-[56px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-[var(--border-hair)] @max-[352px]:grid-cols-[minmax(0,1fr)_auto] @max-[352px]:grid-rows-[44px_auto] @max-[352px]:gap-y-1 @max-[352px]:pb-2">
          <div className="flex min-w-0 items-center">
            <h1 className="ps-display-title m-0 truncate text-[22px] leading-none">共读</h1>
            {isOffline && (
              <span className="ps-ui-label ml-1.5 shrink-0 text-[12px] text-[var(--ink-secondary)]">
                离线
              </span>
            )}
          </div>
          <div className="w-[152px] shrink-0 sm:w-[176px] @max-[352px]:col-span-full @max-[352px]:row-start-2 @max-[352px]:w-full">
            <SlidingSegmentedControl
              options={sections}
              value={section}
              onChange={setSection}
              ariaLabel="共读分区"
            />
          </div>
          <div className="flex shrink-0 items-center justify-end gap-0.5 @max-[352px]:col-start-2 @max-[352px]:row-start-1">
            {props.onOpenWishDrawer && (
              <button
                type="button"
                aria-haspopup="dialog"
                className="ps-ui-label ps-pressable inline-flex min-h-11 min-w-11 cursor-pointer flex-col items-center justify-center rounded-[2px] border-0 bg-transparent p-0 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] sm:flex-row sm:gap-1 sm:px-2"
                onClick={() => props.onOpenWishDrawer?.()}
              >
                想读
                {props.wishCount != null && props.wishCount > 0 && (
                  <span className="ps-tabular max-w-11 truncate text-[12px]">
                    {props.wishCount}
                  </span>
                )}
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
      {failed && (
        <div
          role="alert"
          className="ps-ui-label mb-4 flex flex-wrap items-center justify-center gap-3 text-[14px]"
        >
          {refresh.error}
          <button type="button" className={pill + " " + selected} onClick={refresh.reload}>
            重试
          </button>
        </div>
      )}
      {!refreshing && !failed && (refresh.message || isOffline) && (
        <RefreshNotice key={refresh.message || "offline"} message={refresh.message} />
      )}
      <div className="w-full min-w-0">
        {section === "room" ? (
          <CoReadingLobby
            view={props}
            refresh={refresh.reload}
            loading={refreshing}
            failed={failed}
          />
        ) : (
          <CircleFeedView
            view={props}
            loading={refreshing}
            failed={failed}
            filter={filter}
            filterScrollLeft={filterScrollLeft}
            onFilter={setFilter}
            onCompose={openComposer}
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
