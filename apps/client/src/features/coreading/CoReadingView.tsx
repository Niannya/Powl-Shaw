import { useState } from "react";
import {
  ArictiaButton,
  EmptyPlate,
  Icon,
  MoonWindowAvatar,
  OfflineBanner,
  PaperCard,
  Stamp,
  WarmDialog,
  WarmDrawer,
} from "@/components/primitives";
import { ExcerptCardModal } from "@/reader/ExcerptAndLightbox";
import { useBackHandler } from "@/ports/client-port";
import type {
  CircleFeedEntry,
  CoReadingBookSummary,
  CoReadingEssayItem,
  CoReadingMatrixRow,
  ShelfBook,
} from "@/ports/types";

export interface CoReadingViewProps {
  readonly isLoggedIn: boolean;
  readonly isOffline: boolean;
  readonly lobbyBooks: readonly CoReadingBookSummary[];
  readonly shelfBooks: readonly ShelfBook[];
  readonly circleFeed: readonly CircleFeedEntry[];
  readonly onRequireLogin: () => void;
  readonly onRefreshLobby: () => Promise<void>;
  readonly onEnrollBook: (bookId: string) => Promise<void>;
  readonly onOpenCoReadingBook: (bookId: string) => void;
  readonly onDownloadOffline: (bookId: string) => Promise<void>;
  readonly onLoadMatrix: (bookId: string) => Promise<readonly CoReadingMatrixRow[]>;
  readonly onLoadEssays: (bookId: string) => Promise<readonly CoReadingEssayItem[]>;
  readonly onSaveEssay: (input: {
    bookId: string;
    title: string;
    body: string;
    hasSpoilerWarning: boolean;
  }) => Promise<CoReadingEssayItem>;
  readonly onPublishExcerpt: (input: {
    bookId?: string;
    bookTitle: string;
    bookAuthor: string;
    quoteText: string;
    commentary: string;
    policyMask: number;
  }) => Promise<void>;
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

export function CoReadingView({
  isLoggedIn,
  isOffline,
  lobbyBooks,
  shelfBooks,
  circleFeed,
  onRequireLogin,
  onRefreshLobby,
  onEnrollBook,
  onOpenCoReadingBook,
  onDownloadOffline,
  onLoadMatrix,
  onLoadEssays,
  onSaveEssay,
  onPublishExcerpt,
  onPublishBookList,
  onToggleCircleLike,
  onReplyCircleEntry,
  initialComposerQuote,
  onClearInitialComposerQuote,
}: CoReadingViewProps) {
  const [subTab, setSubTab] = useState<"room" | "circle">(initialComposerQuote ? "circle" : "room");
  const [circleFilter, setCircleFilter] = useState<"all" | "coreading" | "excerpt" | "list">("all");
  const [detailBook, setDetailBook] = useState<CoReadingBookSummary | null>(null);
  const [detailSection, setDetailSection] = useState<"overview" | "matrix" | "essays">("overview");
  const [matrixRows, setMatrixRows] = useState<readonly CoReadingMatrixRow[]>([]);
  const [essays, setEssays] = useState<readonly CoReadingEssayItem[]>([]);
  const [essayModalOpen, setEssayModalOpen] = useState(false);
  const [essayTitle, setEssayTitle] = useState("");
  const [essayBody, setEssayBody] = useState("");
  const [essaySpoiler, setEssaySpoiler] = useState(false);

  // Circle composer & reply drawer
  const [composerMode, setComposerMode] = useState<"excerpt" | "list" | null>(
    initialComposerQuote ? "excerpt" : null,
  );
  const [selectedBookId, setSelectedBookId] = useState("");
  const [quoteText, setQuoteText] = useState(initialComposerQuote?.quote ?? "");
  const [commentary, setCommentary] = useState("");
  const [manualBookTitle, setManualBookTitle] = useState(initialComposerQuote?.bookTitle ?? "");
  const [manualBookAuthor, setManualBookAuthor] = useState(initialComposerQuote?.bookAuthor ?? "");
  const [shareTitle, setShareTitle] = useState(true);
  const [shareAuthor, setShareAuthor] = useState(true);
  const [shareProgress, setShareProgress] = useState(false);

  const [listTitle, setListTitle] = useState("");
  const [listDesc, setListDesc] = useState("");
  const [listItems, setListItems] = useState<
    { title: string; author: string; recommendation: string }[]
  >([{ title: "", author: "", recommendation: "" }]);

  const [replyTarget, setReplyTarget] = useState<CircleFeedEntry | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [excerptCardEntry, setExcerptCardEntry] = useState<CircleFeedEntry | null>(null);

  useBackHandler(
    Boolean(excerptCardEntry || replyTarget || composerMode || essayModalOpen || detailBook),
    () => {
      if (excerptCardEntry) setExcerptCardEntry(null);
      else if (replyTarget) setReplyTarget(null);
      else if (composerMode) {
        setComposerMode(null);
        onClearInitialComposerQuote?.();
      } else if (essayModalOpen) setEssayModalOpen(false);
      else if (detailBook) setDetailBook(null);
    },
  );

  const activeBooks = lobbyBooks.filter((b) => b.status === "active");
  const concludedBooks = lobbyBooks.filter((b) => b.status === "concluded");

  const filteredFeed = circleFeed.filter((entry) => {
    if (circleFilter === "all") return true;
    if (circleFilter === "coreading") return entry.kind === "coreading_bubble";
    if (circleFilter === "excerpt") return entry.kind === "local_excerpt";
    return entry.kind === "book_list";
  });

  const openBookDetail = async (book: CoReadingBookSummary) => {
    setDetailBook(book);
    setDetailSection("overview");
    const [m, es] = await Promise.all([onLoadMatrix(book.id), onLoadEssays(book.id)]);
    setMatrixRows(m);
    setEssays(es);
  };

  return (
    <div className="mx-auto w-full max-w-[980px] px-4 pt-3 pb-8 sm:px-7">
      {/* Top 52px Bar with Room / Circle Segmented Switch */}
      <header className="mb-4 flex h-[52px] items-center justify-between gap-3">
        <h1 className="ps-display-title m-0 text-[24px] text-[var(--ink-primary)]">共读</h1>

        <div className="inline-flex rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-whisper)] p-1">
          <button
            type="button"
            onClick={() => setSubTab("room")}
            className={`ps-ui-label rounded-full border-0 px-4 py-1.5 text-[13px] transition-colors cursor-pointer ${
              subTab === "room"
                ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                : "bg-transparent text-[var(--ink-muted)]"
            }`}
          >
            共读室
          </button>
          <button
            type="button"
            onClick={() => setSubTab("circle")}
            className={`ps-ui-label rounded-full border-0 px-4 py-1.5 text-[13px] transition-colors cursor-pointer ${
              subTab === "circle"
                ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                : "bg-transparent text-[var(--ink-muted)]"
            }`}
          >
            书友圈
          </button>
        </div>

        {subTab === "room" ? (
          <button
            type="button"
            aria-label="刷新共读大厅"
            onClick={() => void onRefreshLobby()}
            className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            <Icon name="refresh" size={18} />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setComposerMode("excerpt")}
            className="flex min-h-[38px] items-center gap-1.5 rounded-full border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-3.5 text-[13px] text-[var(--ink-primary)] cursor-pointer hover:border-[var(--accent-vermilion)]"
          >
            <Icon name="plus" size={15} />
            <span className="ps-ui-label text-[13px]">发摘句</span>
          </button>
        )}
      </header>

      {isOffline ? (
        <div className="mb-4">
          <OfflineBanner />
        </div>
      ) : null}

      {subTab === "room" ? (
        /* Sub-View A: Co-Reading Room */
        <div className="flex flex-col gap-6">
          {lobbyBooks.length === 0 ? (
            <EmptyPlate
              icon="book-open"
              title="连接破晓共读室"
              description="共读室汇集破晓当期与往期共读书目。登录破晓账号或联网刷新后，可一键报名同步至书架，与书友同读讨论。"
              primaryAction={
                isLoggedIn ? (
                  <ArictiaButton onClick={() => void onRefreshLobby()}>刷新共读大厅</ArictiaButton>
                ) : (
                  <ArictiaButton onClick={onRequireLogin}>登录破晓账号</ArictiaButton>
                )
              }
            />
          ) : (
            <>
              {/* Current Active Co-Reading Showcase */}
              {activeBooks.length > 0 ? (
                <section className="flex flex-col gap-3.5">
                  <div className="flex items-center justify-between">
                    <span className="ps-latin-eyebrow text-[var(--accent-vermilion-ink)]">
                      01 / CURRENT CO-READING · 当期共读
                    </span>
                    <span className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
                      共 {activeBooks.length} 期进行中
                    </span>
                  </div>

                  {activeBooks.map((book) => {
                    const pct =
                      book.totalChapters > 0
                        ? Math.round((book.viewerCompletedChapters / book.totalChapters) * 100)
                        : 0;
                    const metaParts = [
                      book.totalChapters > 0 ? `共 ${book.totalChapters} 章` : null,
                      book.enrolledCount > 0 ? `${book.enrolledCount} 位书友共读` : null,
                      book.bubbleCount > 0 ? `${book.bubbleCount} 条批注` : null,
                      book.essayCount > 0 ? `${book.essayCount} 篇长评` : null,
                    ].filter(Boolean);
                    return (
                      <PaperCard
                        key={book.id}
                        className="overflow-hidden border-t-[1.5px] border-t-[var(--accent-vermilion)] p-4 sm:p-5"
                      >
                        <div className="flex gap-4">
                          {/* Book Cover 78x116 */}
                          <div className="ps-book-cover relative h-[116px] w-[78px] shrink-0">
                            <span aria-hidden="true" className="ps-book-crease" />
                            {book.coverUrl ? (
                              <img
                                src={book.coverUrl}
                                alt={book.title}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full flex-col justify-between bg-[var(--bg-whisper)] p-2.5 pl-3">
                                <span className="ps-display-title line-clamp-3 text-[12px] leading-snug text-[var(--ink-primary)]">
                                  {book.title}
                                </span>
                                <span className="ps-ui-label truncate text-[10px] text-[var(--ink-muted)]">
                                  {book.author}
                                </span>
                              </div>
                            )}
                          </div>

                          <div className="flex min-w-0 flex-1 flex-col justify-between">
                            <div>
                              <div className="mb-1.5 flex flex-wrap items-center gap-2">
                                {book.editionNo ? (
                                  <span className="ps-tabular text-[11.5px] text-[var(--ink-muted)]">
                                    NO. {book.editionNo}
                                  </span>
                                ) : null}
                                <Stamp tone="vermilion">共读中</Stamp>
                              </div>
                              <h2 className="ps-display-title m-0 text-[19px] leading-snug text-[var(--ink-primary)]">
                                {book.title}
                              </h2>
                              <p className="ps-ui-label mt-1 mb-2 text-[13px] text-[var(--ink-secondary)]">
                                {book.author}
                              </p>
                              {metaParts.length > 0 ? (
                                <p className="ps-ui-label m-0 text-[12px] text-[var(--ink-muted)]">
                                  {metaParts.join(" · ")}
                                </p>
                              ) : null}
                            </div>

                            {/* Actions Row */}
                            <div className="mt-4 flex flex-wrap items-center gap-2.5">
                              {book.enrolled ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => onOpenCoReadingBook(book.id)}
                                    className="ps-ui-label ps-pressable min-h-[38px] rounded-full border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-1.5 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
                                  >
                                    继续阅读（{pct}%）
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void onDownloadOffline(book.id)}
                                    className="ps-ui-label ps-pressable inline-flex min-h-[38px] items-center gap-1 rounded-full border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3.5 py-1.5 text-[12.5px] text-[var(--ink-primary)] cursor-pointer"
                                  >
                                    <Icon name="download" size={14} />
                                    {book.offlineCached ? "已离线整本" : "离线整本"}
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    isLoggedIn ? void onEnrollBook(book.id) : onRequireLogin()
                                  }
                                  className="ps-ui-label ps-pressable min-h-[38px] rounded-full border border-[var(--accent-vermilion)] bg-[color-mix(in_oklab,var(--accent-vermilion)_10%,var(--bg-sheet))] px-4 py-1.5 text-[13px] text-[var(--accent-vermilion-ink)] cursor-pointer"
                                >
                                  加入共读
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void openBookDetail(book)}
                                className="ps-ui-label ps-pressable min-h-[38px] border-0 bg-transparent px-2 py-1.5 text-[12.5px] text-[var(--ink-secondary)] cursor-pointer hover:text-[var(--ink-primary)]"
                              >
                                进度矩阵 & 书评 →
                              </button>
                            </div>
                          </div>
                        </div>
                      </PaperCard>
                    );
                  })}
                </section>
              ) : null}

              {/* Concluded Co-Reading Books (D94: always open for late enrollment!) */}
              {concludedBooks.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <span className="ps-latin-eyebrow text-[var(--ink-muted)]">
                    02 / ARCHIVED · 往期共读（开放补报名）
                  </span>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {concludedBooks.map((book) => {
                      const concludedMeta = [
                        book.author,
                        book.totalChapters > 0 ? `共 ${book.totalChapters} 章` : null,
                        book.bubbleCount > 0 ? `${book.bubbleCount} 批注` : null,
                        book.essayCount > 0 ? `${book.essayCount} 长评` : null,
                      ].filter(Boolean);
                      return (
                        <PaperCard key={book.id} className="flex flex-col justify-between p-4">
                          <div>
                            <div className="mb-1.5 flex items-center justify-between gap-2">
                              {book.editionNo ? (
                                <span className="ps-tabular text-[11px] text-[var(--ink-muted)]">
                                  NO. {book.editionNo}
                                </span>
                              ) : (
                                <span />
                              )}
                              <Stamp tone="neutral">已结营 · 可补报名</Stamp>
                            </div>
                            <h3 className="ps-display-title m-0 text-[16.5px] text-[var(--ink-primary)]">
                              {book.title}
                            </h3>
                            <p className="ps-ui-label mt-1 mb-2 text-[12.5px] text-[var(--ink-secondary)]">
                              {concludedMeta.join(" · ")}
                            </p>
                          </div>
                          <div className="mt-2.5 flex items-center gap-2">
                            {book.enrolled ? (
                              <button
                                type="button"
                                onClick={() => onOpenCoReadingBook(book.id)}
                                className="ps-ui-label ps-pressable min-h-[36px] rounded-full border border-[var(--ps-border-card-strong)] bg-[var(--bg-whisper)] px-3.5 py-1.5 text-[12.5px] text-[var(--ink-primary)] cursor-pointer"
                              >
                                阅读本书
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  isLoggedIn ? void onEnrollBook(book.id) : onRequireLogin()
                                }
                                className="ps-ui-label ps-pressable min-h-[36px] rounded-full border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-3.5 py-1.5 text-[12.5px] text-[var(--ink-primary)] cursor-pointer hover:border-[var(--accent-vermilion)]"
                              >
                                补报名共读
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void openBookDetail(book)}
                              className="ps-ui-label ps-pressable min-h-[36px] border-0 bg-transparent px-2 py-1 text-[12px] text-[var(--ink-muted)] cursor-pointer hover:text-[var(--ink-primary)]"
                            >
                              详情与书评
                            </button>
                          </div>
                        </PaperCard>
                      );
                    })}
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
      ) : (
        /* Sub-View B: Book Circle (Co-reading annotations, personal excerpts & book lists) */
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto">
              {(
                [
                  { key: "all", label: "全部动态" },
                  { key: "coreading", label: "共读批注" },
                  { key: "excerpt", label: "书友摘句" },
                  { key: "list", label: "精选书单" },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.key}
                  type="button"
                  onClick={() => setCircleFilter(pill.key)}
                  className={`ps-ui-label rounded-full border px-3.5 py-1.5 text-[12.5px] cursor-pointer ${
                    circleFilter === pill.key
                      ? "border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                      : "border-transparent bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-whisper)]"
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setComposerMode("list")}
              className="ps-ui-label inline-flex items-center gap-1 rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-3 py-1.5 text-[12px] text-[var(--ink-secondary)] cursor-pointer hover:text-[var(--ink-primary)]"
            >
              <Icon name="layers" size={14} />
              建书单
            </button>
          </div>

          {filteredFeed.length === 0 ? (
            <EmptyPlate
              icon="quote"
              title="书友圈安静如素纸"
              description="主动分享你读到的好句子、短评或私人书单。本地电子书默认完全私密，只分享你勾选公开的字段，绝不上传原书。"
              primaryAction={
                <ArictiaButton onClick={() => setComposerMode("excerpt")}>
                  分享第一条摘句
                </ArictiaButton>
              }
            />
          ) : (
            <div className="flex flex-col gap-3.5">
              {filteredFeed.map((entry) => (
                <PaperCard key={entry.id} className="p-4 sm:p-5">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <MoonWindowAvatar
                        src={entry.authorAvatarUrl}
                        name={entry.authorName}
                        size={34}
                      />
                      <div>
                        <div className="ps-ui-label text-[13.5px] text-[var(--ink-primary)]">
                          {entry.authorName}
                        </div>
                        <div className="ps-ui-label text-[11px] text-[var(--ink-muted)]">
                          {entry.createdAt.slice(0, 16).replace("T", " ")}
                        </div>
                      </div>
                    </div>
                    <Stamp
                      tone={
                        entry.kind === "coreading_bubble"
                          ? "vermilion"
                          : entry.kind === "book_list"
                            ? "indigo"
                            : "celadon"
                      }
                    >
                      {entry.kind === "coreading_bubble"
                        ? "共读批注"
                        : entry.kind === "book_list"
                          ? "书单"
                          : "藏书摘句"}
                    </Stamp>
                  </div>

                  {entry.quoteText ? (
                    <blockquote
                      className={`ps-marginalia mb-3 rounded-[9px] border-l-[2.5px] bg-[var(--bg-whisper)] px-3.5 py-2.5 text-[13.5px] leading-relaxed text-[var(--ink-secondary)] ${
                        entry.kind === "coreading_bubble"
                          ? "border-[var(--accent-vermilion)]"
                          : "border-[var(--zone-salon-accent)]"
                      }`}
                    >
                      {entry.quoteText}
                    </blockquote>
                  ) : null}

                  {entry.listTitle ? (
                    <div className="mb-3">
                      <h3 className="ps-display-title m-0 text-[17px] text-[var(--ink-primary)]">
                        {entry.listTitle}
                      </h3>
                      <p className="ps-prose mt-1 mb-2.5 text-[14px] text-[var(--ink-secondary)]">
                        {entry.commentary}
                      </p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {(entry.listItems ?? []).map((item, idx) => (
                          <div
                            key={idx}
                            className="rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3"
                          >
                            <div className="ps-display-title text-[14px] text-[var(--ink-primary)]">
                              《{item.title}》
                            </div>
                            <div className="ps-ui-label text-[11.5px] text-[var(--ink-muted)]">
                              {item.author}
                            </div>
                            {item.recommendation ? (
                              <p className="ps-prose mt-1 mb-0 text-[12.5px] text-[var(--ink-secondary)]">
                                {item.recommendation}
                              </p>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="ps-prose mt-0 mb-3 text-[14.5px] leading-[1.8] text-[var(--ink-primary)]">
                      {entry.commentary}
                    </p>
                  )}

                  {entry.bookTitle ? (
                    <div className="mb-3 flex items-center justify-between rounded-[10px] bg-[var(--bg-whisper)] px-3 py-2 text-[12.5px]">
                      <span className="ps-display-title truncate text-[var(--ink-primary)]">
                        《{entry.bookTitle}》
                        {entry.bookAuthor ? (
                          <span className="ps-ui-label ml-1.5 text-[var(--ink-muted)]">
                            {entry.bookAuthor}
                          </span>
                        ) : null}
                      </span>
                      {entry.chapterLabel ? (
                        <span className="ps-ui-label shrink-0 text-[11.5px] text-[var(--ink-muted)]">
                          {entry.chapterLabel}
                        </span>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between border-t border-[var(--border-hair)] pt-2.5">
                    <div className="flex items-center gap-4">
                      <button
                        type="button"
                        onClick={() => void onToggleCircleLike(entry.id)}
                        className={`ps-ui-label inline-flex items-center gap-1.5 border-0 bg-transparent p-1 text-[12.5px] cursor-pointer ${
                          entry.viewerLiked
                            ? "text-[var(--accent-vermilion-ink)]"
                            : "text-[var(--ink-muted)]"
                        }`}
                      >
                        <Icon name="heart" size={15} filled={entry.viewerLiked} />
                        {entry.likeCount}
                      </button>
                      <button
                        type="button"
                        onClick={() => setReplyTarget(entry)}
                        className="ps-ui-label inline-flex items-center gap-1.5 border-0 bg-transparent p-1 text-[12.5px] text-[var(--ink-muted)] cursor-pointer hover:text-[var(--ink-primary)]"
                      >
                        <Icon name="message-circle" size={15} />
                        {entry.replyCount}
                      </button>
                    </div>
                    {entry.quoteText ? (
                      <button
                        type="button"
                        onClick={() => setExcerptCardEntry(entry)}
                        className="ps-ui-label inline-flex items-center gap-1 border-0 bg-transparent p-1 text-[12px] text-[var(--ink-muted)] cursor-pointer hover:text-[var(--ink-primary)]"
                      >
                        <Icon name="image" size={14} />
                        书摘图
                      </button>
                    ) : null}
                  </div>
                </PaperCard>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Co-Reading Book Detail Drawer (Matrix & Long-Form Essays — D93 zero forced spoiler veil!) */}
      <WarmDrawer
        open={Boolean(detailBook)}
        onClose={() => setDetailBook(null)}
        title={detailBook?.title ?? "共读书目详情"}
        maxHeightClass="max-h-[86dvh]"
      >
        {detailBook ? (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--bg-whisper)] p-1">
              {(
                [
                  { key: "overview", label: "简介" },
                  { key: "matrix", label: "进度矩阵" },
                  { key: "essays", label: `长评（${essays.length}）` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setDetailSection(tab.key)}
                  className={`ps-ui-label rounded-[8px] border-0 py-1.5 text-[12.5px] cursor-pointer ${
                    detailSection === tab.key
                      ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                      : "bg-transparent text-[var(--ink-muted)]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {detailSection === "overview" ? (
              <div className="flex flex-col gap-3">
                <p className="ps-prose m-0 text-[14px] leading-relaxed text-[var(--ink-secondary)]">
                  {detailBook.description || "本期破晓共读书目，欢迎同步至书架离线阅读与交流。"}
                </p>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-[10px] bg-[var(--bg-page)] p-2.5">
                    <div className="ps-tabular text-[16px] text-[var(--ink-primary)]">
                      {detailBook.enrolledCount}
                    </div>
                    <div className="ps-ui-label text-[11px] text-[var(--ink-muted)]">共读书友</div>
                  </div>
                  <div className="rounded-[10px] bg-[var(--bg-page)] p-2.5">
                    <div className="ps-tabular text-[16px] text-[var(--ink-primary)]">
                      {detailBook.bubbleCount}
                    </div>
                    <div className="ps-ui-label text-[11px] text-[var(--ink-muted)]">同读批注</div>
                  </div>
                  <div className="rounded-[10px] bg-[var(--bg-page)] p-2.5">
                    <div className="ps-tabular text-[16px] text-[var(--ink-primary)]">
                      {detailBook.totalChapters}
                    </div>
                    <div className="ps-ui-label text-[11px] text-[var(--ink-muted)]">全书章节</div>
                  </div>
                </div>
              </div>
            ) : detailSection === "matrix" ? (
              matrixRows.length === 0 ? (
                <p className="ps-ui-label py-10 text-center text-[13px] text-[var(--ink-muted)]">
                  暂无进度矩阵记录
                </p>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {matrixRows.map((row) => (
                    <div
                      key={row.readerFilterKey}
                      className="rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3"
                    >
                      <div className="mb-2 flex items-center justify-between">
                        <span className="ps-ui-label text-[13px] text-[var(--ink-primary)]">
                          {row.readerName}
                        </span>
                        <span className="ps-tabular text-[11.5px] text-[var(--ink-muted)]">
                          已完 {row.completedChapterIndices.length}/{detailBook.totalChapters} 章 ·{" "}
                          {row.totalMinutes} 分钟
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {Array.from({ length: Math.min(30, detailBook.totalChapters) }).map(
                          (_, chIdx) => {
                            const done = row.completedChapterIndices.includes(chIdx);
                            const current = row.currentChapterIndex === chIdx;
                            return (
                              <span
                                key={chIdx}
                                title={`第 ${chIdx + 1} 章`}
                                className="h-3 w-3 rounded-[3px]"
                                style={{
                                  backgroundColor: done
                                    ? "var(--zone-salon-accent)"
                                    : current
                                      ? "var(--accent-vermilion)"
                                      : "var(--bg-whisper)",
                                }}
                              />
                            );
                          },
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : (
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  onClick={() => (isLoggedIn ? setEssayModalOpen(true) : onRequireLogin())}
                  className="ps-ui-label rounded-[11px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] py-2.5 text-[13px] text-[var(--accent-vermilion-ink)] cursor-pointer"
                >
                  + 写一篇长篇书评
                </button>
                {essays.map((essay) => (
                  <article
                    key={essay.id}
                    className="rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3.5"
                  >
                    <h4 className="ps-display-title m-0 text-[16px] text-[var(--ink-primary)]">
                      {essay.title}
                    </h4>
                    <div className="ps-ui-label mt-1 text-[11.5px] text-[var(--ink-muted)]">
                      {essay.authorName} · {essay.updatedAt.slice(0, 10)}
                    </div>
                    {/* D93: Plain 1-line warning, NEVER forced veil hiding body! */}
                    {essay.hasSpoilerWarning ? (
                      <div className="ps-ui-label mt-2 rounded-[8px] bg-[var(--bg-whisper)] px-2.5 py-1.5 text-[12px] text-[var(--accent-vermilion-ink)]">
                        作者提示：本文包含关键剧情剧透
                      </div>
                    ) : null}
                    <p className="ps-prose mt-2.5 mb-0 whitespace-pre-wrap text-[14px] leading-relaxed text-[var(--ink-primary)]">
                      {essay.body}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </WarmDrawer>

      {/* Write Long-Form Essay Dialog (D93 public quote <= 1000 chars guard) */}
      <WarmDialog
        open={essayModalOpen}
        onClose={() => setEssayModalOpen(false)}
        title="撰写长篇书评"
        subtitle={detailBook ? `《${detailBook.title}》` : ""}
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!detailBook || !essayTitle.trim() || !essayBody.trim()) return;
            const saved = await onSaveEssay({
              bookId: detailBook.id,
              title: essayTitle.trim(),
              body: essayBody.trim(),
              hasSpoilerWarning: essaySpoiler,
            });
            setEssays((prev) => [saved, ...prev]);
            setEssayTitle("");
            setEssayBody("");
            setEssayModalOpen(false);
          }}
        >
          <input
            type="text"
            value={essayTitle}
            onChange={(e) => setEssayTitle(e.target.value)}
            placeholder="书评标题"
            required
            className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[14px]"
          />
          <textarea
            rows={7}
            value={essayBody}
            onChange={(e) => setEssayBody(e.target.value)}
            placeholder="写下你的完整读后思考（公开书评原文引文请控制在 1000 字以内）…"
            required
            className="ps-prose rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] p-3 text-[14px] leading-relaxed"
          />
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={essaySpoiler}
              onChange={(e) => setEssaySpoiler(e.target.checked)}
              className="accent-[var(--accent-vermilion)]"
            />
            <span className="ps-ui-label text-[12.5px] text-[var(--ink-secondary)]">
              标注「本文包含关键剧情剧透」（一行提示，不遮挡正文）
            </span>
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setEssayModalOpen(false)}
              className="ps-ui-label rounded-[10px] border border-[var(--ps-border-card)] bg-transparent px-4 py-2 text-[13px] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              className="ps-ui-label rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
            >
              发布书评
            </button>
          </div>
        </form>
      </WarmDialog>

      {/* Circle Excerpt / Book List Composer Dialog */}
      <WarmDialog
        open={composerMode !== null}
        onClose={() => {
          setComposerMode(null);
          onClearInitialComposerQuote?.();
        }}
        title={composerMode === "list" ? "创建推荐书单" : "分享摘句与想法"}
        subtitle="你自主决定公开哪些书目字段，本地原书永不上传"
      >
        {composerMode === "excerpt" ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={async (e) => {
              e.preventDefault();
              const chosen = shelfBooks.find((b) => b.id === selectedBookId);
              const title = chosen?.title || manualBookTitle.trim() || "未署名书目";
              const author = chosen?.author || manualBookAuthor.trim() || "佚名";
              const mask = (shareTitle ? 1 : 0) | (shareAuthor ? 2 : 0) | (shareProgress ? 4 : 0);
              await onPublishExcerpt({
                ...(chosen ? { bookId: chosen.id } : {}),
                bookTitle: title,
                bookAuthor: author,
                quoteText: quoteText.trim().slice(0, 300),
                commentary: commentary.trim(),
                policyMask: mask,
              });
              setQuoteText("");
              setCommentary("");
              setComposerMode(null);
              onClearInitialComposerQuote?.();
            }}
          >
            {shelfBooks.length > 0 ? (
              <select
                value={selectedBookId}
                onChange={(e) => {
                  setSelectedBookId(e.target.value);
                  const found = shelfBooks.find((b) => b.id === e.target.value);
                  if (found) {
                    setManualBookTitle(found.title);
                    setManualBookAuthor(found.author);
                  }
                }}
                className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px] text-[var(--ink-primary)]"
              >
                <option value="">从书架选择一本书（或下方手动填写）</option>
                {shelfBooks.map((b) => (
                  <option key={b.id} value={b.id}>
                    《{b.title}》 · {b.author}
                  </option>
                ))}
              </select>
            ) : null}

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={manualBookTitle}
                onChange={(e) => setManualBookTitle(e.target.value)}
                placeholder="书名"
                className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
              />
              <input
                type="text"
                value={manualBookAuthor}
                onChange={(e) => setManualBookAuthor(e.target.value)}
                placeholder="作者"
                className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
              />
            </div>

            <textarea
              rows={3}
              maxLength={300}
              value={quoteText}
              onChange={(e) => setQuoteText(e.target.value)}
              placeholder="摘录原文（可选，限 300 字）"
              className="ps-marginalia rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3 text-[13.5px]"
            />
            <textarea
              rows={3}
              required
              value={commentary}
              onChange={(e) => setCommentary(e.target.value)}
              placeholder="写下你的想法或短评…"
              className="ps-prose rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] p-3 text-[14px]"
            />

            <div className="flex flex-wrap items-center gap-3 rounded-[10px] bg-[var(--bg-whisper)] px-3 py-2 text-[12px] text-[var(--ink-secondary)]">
              <span className="ps-ui-label text-[var(--ink-muted)]">公开字段：</span>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shareTitle}
                  onChange={(e) => setShareTitle(e.target.checked)}
                />
                书名
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shareAuthor}
                  onChange={(e) => setShareAuthor(e.target.checked)}
                />
                作者
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shareProgress}
                  onChange={(e) => setShareProgress(e.target.checked)}
                />
                阅读进度
              </label>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setComposerMode(null)}
                className="ps-ui-label rounded-[10px] border border-[var(--ps-border-card)] bg-transparent px-4 py-2 text-[13px] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                className="ps-ui-label rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
              >
                发布到书友圈
              </button>
            </div>
          </form>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={async (e) => {
              e.preventDefault();
              const valid = listItems.filter((it) => it.title.trim());
              if (!listTitle.trim() || valid.length === 0) return;
              await onPublishBookList({
                title: listTitle.trim(),
                description: listDesc.trim(),
                items: valid,
              });
              setListTitle("");
              setListDesc("");
              setListItems([{ title: "", author: "", recommendation: "" }]);
              setComposerMode(null);
            }}
          >
            <input
              type="text"
              required
              value={listTitle}
              onChange={(e) => setListTitle(e.target.value)}
              placeholder="书单标题（如：冬夜宜读的五部中篇）"
              className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[14px]"
            />
            <textarea
              rows={2}
              value={listDesc}
              onChange={(e) => setListDesc(e.target.value)}
              placeholder="书单导语"
              className="rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-2.5 text-[13.5px]"
            />
            {listItems.map((it, idx) => (
              <div
                key={idx}
                className="flex flex-col gap-1.5 rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-2.5"
              >
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={it.title}
                    onChange={(e) =>
                      setListItems((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row)),
                      )
                    }
                    placeholder={`书名 ${idx + 1}`}
                    className="rounded-[8px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-2.5 py-1.5 text-[13px]"
                  />
                  <input
                    type="text"
                    value={it.author}
                    onChange={(e) =>
                      setListItems((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, author: e.target.value } : row,
                        ),
                      )
                    }
                    placeholder="作者"
                    className="rounded-[8px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-2.5 py-1.5 text-[13px]"
                  />
                </div>
                <input
                  type="text"
                  value={it.recommendation}
                  onChange={(e) =>
                    setListItems((prev) =>
                      prev.map((row, i) =>
                        i === idx ? { ...row, recommendation: e.target.value } : row,
                      ),
                    )
                  }
                  placeholder="一句推荐语"
                  className="rounded-[8px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-2.5 py-1.5 text-[12.5px]"
                />
              </div>
            ))}
            <button
              type="button"
              onClick={() =>
                setListItems((prev) => [...prev, { title: "", author: "", recommendation: "" }])
              }
              className="ps-ui-label rounded-[9px] border border-dashed border-[var(--ps-border-card-strong)] bg-transparent py-2 text-[12.5px] text-[var(--ink-secondary)] cursor-pointer"
            >
              + 再添一本书
            </button>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setComposerMode(null)}
                className="ps-ui-label rounded-[10px] border border-[var(--ps-border-card)] bg-transparent px-4 py-2 text-[13px] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                className="ps-ui-label rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
              >
                发布书单
              </button>
            </div>
          </form>
        )}
      </WarmDialog>

      {/* Circle Replies Drawer */}
      <WarmDrawer
        open={Boolean(replyTarget)}
        onClose={() => setReplyTarget(null)}
        title={`回复（${replyTarget?.replyCount ?? 0}）`}
      >
        {replyTarget ? (
          <div className="flex flex-col gap-3">
            {replyTarget.replies.length === 0 ? (
              <p className="ps-ui-label py-8 text-center text-[13px] text-[var(--ink-muted)]">
                暂无回复，写下第一条回应吧
              </p>
            ) : (
              replyTarget.replies.map((rep) => (
                <div
                  key={rep.id}
                  className="rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3"
                >
                  <div className="ps-ui-label text-[12.5px] text-[var(--ink-primary)]">
                    {rep.authorName}
                  </div>
                  <p className="ps-prose mt-1 mb-0 text-[13.5px] text-[var(--ink-secondary)]">
                    {rep.body}
                  </p>
                </div>
              ))
            )}
            <form
              className="flex gap-2 border-t border-[var(--border-hair)] pt-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!replyDraft.trim()) return;
                await onReplyCircleEntry(replyTarget.id, replyDraft.trim());
                setReplyDraft("");
                setReplyTarget(null);
              }}
            >
              <input
                type="text"
                value={replyDraft}
                onChange={(e) => setReplyDraft(e.target.value)}
                placeholder="写下你的回应…"
                className="min-w-0 flex-1 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
              />
              <button
                type="submit"
                className="ps-ui-label shrink-0 rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-3.5 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
              >
                发送
              </button>
            </form>
          </div>
        ) : null}
      </WarmDrawer>

      <ExcerptCardModal
        open={Boolean(excerptCardEntry)}
        onClose={() => setExcerptCardEntry(null)}
        quote={excerptCardEntry?.quoteText ?? ""}
        {...(excerptCardEntry?.commentary ? { note: excerptCardEntry.commentary } : {})}
        bookTitle={excerptCardEntry?.bookTitle ?? "破晓书友圈"}
        author={excerptCardEntry?.bookAuthor ?? excerptCardEntry?.authorName ?? ""}
      />
    </div>
  );
}
