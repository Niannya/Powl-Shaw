import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArictiaButton,
  EmptyPlate,
  Icon,
  MoonWindowAvatar,
  Stamp,
  WarmDrawer,
} from "@/components/primitives";
import { WishAction } from "@/features/wishlist/WishProvider";
import { buildBooklistWishKey, normalizeWishText } from "@/features/wishlist/wishSources";
import { isProgressPercent, useBackHandler } from "@/ports/client-port";
import type { CircleFeedEntry, CoReadingBookSummary as CircleBook } from "@/ports/types";
import type { ExcerptSourceAccess } from "@/reader/ExcerptAndLightbox";
import type { CoReadingViewProps } from "./CoReadingView";
import { shelfBookFor, useReadingAction } from "./CoReadingBook";
import { wishOnSelection } from "./CoReadingLobby";
import { CoReadingDetailDrawer, circleChapterIndex } from "./CoReadingDetailDrawer";
import { bookAuthor } from "./CircleComposers";
import {
  control,
  Feedback,
  LoadingPlate,
  pill,
  quiet,
  ReplyForm,
  selected,
  usePendingAction,
} from "./CommunityControls";

const ExcerptCardModal = lazy(async () => ({
  default: (await import("@/reader/ExcerptAndLightbox")).ExcerptCardModal,
}));

const filters = [
  ["all", "全部动态"],
  ["coreading_bubble", "共读批注"],
  ["local_excerpt", "书友圈摘句"],
  ["book_list", "精选书单"],
] as const;
export type CircleFilter = (typeof filters)[number][0];

type BookReference = {
  title?: string | undefined;
  author?: string | undefined;
  slug?: string | undefined;
};

function circleCatalog(
  lobby: CoReadingViewProps["lobbyBooks"],
  shelf: CoReadingViewProps["shelfBooks"],
) {
  // A title can be shared by several editions. Never guess between them, or
  // fall back to the title when a post explicitly identifies a different slug.
  const withdrawn = new Set<string>();
  const blockedIds = new Set<string>();
  for (const book of lobby) {
    if (book.status === "taken_down") {
      withdrawn.add(book.slug);
      blockedIds.add(book.id);
    }
  }
  for (const book of shelf) {
    if (!book.coReadingTakenDown) continue;
    blockedIds.add(book.coReadingBookId ?? book.id);
    if (book.coReadingSlug) withdrawn.add(book.coReadingSlug);
  }
  const books = new Map<string, CircleBook>();
  for (const book of lobby) {
    if (blockedIds.has(book.id)) withdrawn.add(book.slug);
    if (!withdrawn.has(book.slug)) books.set(book.id, book);
  }
  // Soft-deleted books can still be read by existing members from their shelf.
  for (const book of shelf) {
    const id = book.coReadingBookId ?? book.id;
    const slug = book.coReadingSlug ?? "";
    if (blockedIds.has(id) && slug) withdrawn.add(slug);
    if (book.origin !== "coreading" || blockedIds.has(id) || withdrawn.has(slug) || books.has(id))
      continue;
    books.set(id, {
      id,
      slug,
      title: book.title,
      author: book.author,
      description: book.description ?? "",
      coverUrl: book.coverUrl ?? null,
      totalChapters: book.totalChapters,
      viewerCompletedChapters: book.completedChapterKeys.length,
      viewerCurrentChapter: book.currentChapterIndex,
      offlineCached: book.offlineReady,
      enrolled: true,
      status: "active",
      editionNo: "",
      enrolledCount: 0,
      bubbleCount: 0,
      essayCount: 0,
    });
  }
  const bySlug = new Map<string, CircleBook>();
  const byTitle = new Map<string, CircleBook[]>();
  for (const book of books.values()) {
    if (book.slug) bySlug.set(book.slug, book);
    const title = book.title.trim();
    byTitle.set(title, [...(byTitle.get(title) ?? []), book]);
  }
  function match({ title, author, slug }: BookReference) {
    if (slug) return bySlug.get(slug);
    if (!title?.trim()) return;
    const name = bookAuthor(author ?? "");
    const candidates = byTitle
      .get(title.trim())
      ?.filter((book) => !name || name === bookAuthor(book.author));
    return candidates?.length === 1 ? candidates[0] : undefined;
  }
  return { withdrawn, books, match };
}

type BookLinks = {
  match: ReturnType<typeof circleCatalog>["match"];
  open: (book: CircleBook) => void;
};

type BookLinkProps = {
  view: CoReadingViewProps;
  chapterIndex?: number | undefined;
  open: BookLinks["open"];
  children: ReactNode;
};

function BookReferenceLink({ book, ...props }: BookLinkProps & { book: CircleBook | undefined }) {
  if (!book) return <span className="block">{props.children}</span>;
  return <BookLink key={book.id} book={book} {...props} />;
}

function BookLink({
  book,
  view,
  chapterIndex,
  open,
  children,
}: BookLinkProps & { book: CircleBook }) {
  const shelf = shelfBookFor(book, view.shelfBooks);
  const action = useReadingAction(book, view, shelf);
  const total = book.totalChapters || shelf?.totalChapters || 0;
  const jump = chapterIndex != null && chapterIndex >= 0 && chapterIndex < total;
  const prompt = action.ready ? null : action.labelFor();
  return (
    <button
      type="button"
      aria-label={
        prompt
          ? undefined
          : jump
            ? `阅读《${book.title}》第 ${chapterIndex + 1} 章`
            : `查看《${book.title}》共读详情`
      }
      disabled={action.disabled}
      aria-busy={action.pending}
      className="ps-pressable flex min-h-11 min-w-11 w-full cursor-pointer items-center gap-2 rounded-[2px] border-0 bg-transparent p-0 text-left text-inherit enabled:hover:bg-[var(--bg-whisper)] disabled:cursor-default"
      onClick={() => {
        if (!action.ready) action.activate();
        else if (jump) action.activate(chapterIndex);
        else open(book);
      }}
    >
      <span className="min-w-0 flex-1">
        {children}
        {prompt && (
          <span
            aria-live="polite"
            className="ps-ui-label mt-1 block text-[13px] text-[var(--accent-vermilion-ink)]"
          >
            {prompt}
          </span>
        )}
      </span>
      {action.ready && (
        <Icon name="chevron-right" size={15} className="shrink-0 text-[var(--ink-muted)]" />
      )}
    </button>
  );
}

export function CircleFeedView({
  view,
  onCompose,
  filter,
  onFilter,
  filterScrollLeft,
  loading,
  failed,
}: {
  view: CoReadingViewProps;
  onCompose: (mode: "choose" | "excerpt") => void;
  filter: CircleFilter;
  onFilter: (value: CircleFilter) => void;
  filterScrollLeft: RefObject<number>;
  loading: boolean;
  failed: boolean;
}) {
  const { lobbyBooks, shelfBooks } = view;
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node) return;
    node.scrollLeft = filterScrollLeft.current;
    return () => {
      filterScrollLeft.current = node.scrollLeft;
    };
  }, [filterScrollLeft]);
  const { withdrawn, books, match } = useMemo(
    () => circleCatalog(lobbyBooks, shelfBooks),
    [lobbyBooks, shelfBooks],
  );
  const [bookId, setBookId] = useState<string | null>(null);
  const current = bookId && books.get(bookId);
  useEffect(() => {
    if (!current) setBookId(null);
  }, [current]);
  const open: BookLinks["open"] = (book) => setBookId(book.id);
  const circleFeed = view.circleFeed.filter(
    (entry) => !entry.coReadingSlug || !withdrawn.has(entry.coReadingSlug),
  );
  const entries =
    filter === "all" ? circleFeed : circleFeed.filter((entry) => entry.kind === filter);
  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <div className="flex min-w-0 items-center gap-2">
        <div
          ref={strip}
          role="group"
          aria-label="筛选动态"
          className="ps-no-scrollbar flex min-w-0 flex-1 gap-1 overflow-x-auto whitespace-nowrap"
        >
          {filters.map(([key, label]) => (
            <button
              type="button"
              key={key}
              className={pill + " " + (filter === key ? selected : quiet)}
              aria-pressed={filter === key}
              onClick={() => onFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label="发布"
          className={pill + " " + selected + " ps-pressable"}
          onClick={() => onCompose("choose")}
        >
          <Icon name="plus" size={16} />
          发布
        </button>
      </div>
      <div key={filter} className="ps-tab-fade flex min-w-0 flex-col gap-[18px]">
        {!circleFeed.length && loading && <LoadingPlate>正在加载书友圈…</LoadingPlate>}
        {!entries.length &&
          ((!loading && !failed) || circleFeed.length > 0) &&
          (filter === "all" ? (
            <EmptyPlate
              illustration="circle"
              title="书友圈暂无动态"
              description="发布摘句、短评或书单，与书友交流阅读记录。"
              primaryAction={
                <ArictiaButton onClick={() => onCompose("excerpt")}>分享第一条摘句</ArictiaButton>
              }
            />
          ) : (
            <EmptyPlate
              illustration="circle"
              title="暂无这类动态"
              description="换个分类，看看书友们最近在读什么。"
              primaryAction={
                <ArictiaButton onClick={() => onFilter("all")}>查看全部动态</ArictiaButton>
              }
            />
          ))}
        {entries.map((entry) => (
          <FeedCard
            key={JSON.stringify([entry.kind, entry.id, entry.coReadingSlug, !!entry.quoteText])}
            entry={entry}
            match={match}
            open={open}
            view={view}
          />
        ))}
      </div>
      {current && (
        <CoReadingDetailDrawer
          key={current.id}
          book={current}
          view={view}
          onClose={() => setBookId(null)}
        />
      )}
    </div>
  );
}

function FeedCard({
  entry,
  match,
  open,
  view,
}: BookLinks & {
  entry: CircleFeedEntry & Partial<Omit<ExcerptSourceAccess, "visibility">>;
  view: CoReadingViewProps;
}) {
  const { isLoggedIn, onSavePng, onSharePng, onCopyPng } = view;
  const [layer, setLayer] = useState<"reply" | "image" | null>(null);
  const close = () => setLayer(null);
  useBackHandler(layer !== null, close);
  const reaction = usePendingAction();
  const [intent, setIntent] = useState<boolean | null>(null);
  const [animateLike, setAnimateLike] = useState(false);
  // A response can update the feed before or after the action promise settles.
  useEffect(() => {
    if (intent === entry.viewerLiked || reaction.error) setIntent(null);
  }, [intent, entry.viewerLiked, reaction.error]);
  const liked = intent ?? entry.viewerLiked;
  const likeCount = Math.max(0, entry.likeCount + Number(liked) - Number(entry.viewerLiked));

  function toggleLike() {
    setIntent(!liked);
    setAnimateLike(true);
    void reaction.run(() => view.onToggleCircleLike(entry.id), "点赞状态未更新，请重试。");
  }
  const bubble = entry.kind === "coreading_bubble";
  const list = entry.kind === "book_list";
  const book = match({
    slug: entry.coReadingSlug,
    title: entry.bookTitle,
    author: entry.bookAuthor,
  });
  // Only the live, account-scoped feed authorizes the quote. Catalog matches
  // are for navigation and revocation checks, never for filling hidden fields.
  const visibility = entry.visibility ?? (bubble ? "circle" : "unknown");
  const canExcerpt =
    isLoggedIn &&
    (visibility === "public" || visibility === "circle") &&
    !!entry.id.trim() &&
    !!entry.quoteText?.trim() &&
    (bubble ? !!entry.coReadingSlug && !!book : entry.kind === "local_excerpt") &&
    entry.available !== false &&
    !entry.revoked;
  if (layer === "image" && !canExcerpt) setLayer(null);
  const chapterIndex = circleChapterIndex(entry);
  const metadata = [
    entry.bookTitle && `《${entry.bookTitle}》`,
    entry.bookAuthor,
    chapterIndex != null ? `第 ${chapterIndex + 1} 章` : entry.chapterLabel,
    isProgressPercent(entry.progressPercent) &&
      `已读 ${entry.progressPercent.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}%`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <article className="min-w-0 rounded-[2px] border border-l-[3px] border-[var(--border-hair)] border-l-[var(--accent-vermilion)] bg-[#FEFDFB] p-4 [overflow-wrap:anywhere] sm:p-5 [html[data-theme=dark]_&]:bg-[#1D1D21] dark:[html:not([data-theme])_&]:bg-[#1D1D21]">
      {entry.quoteText && (
        <blockquote className="ps-marginalia m-0 text-[18px] leading-[1.8] whitespace-pre-wrap text-[var(--ink-primary)] sm:text-[20px]">
          {entry.quoteText}
        </blockquote>
      )}
      {metadata && (
        <div className="ps-ui-label mt-1 mb-3 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
          <BookReferenceLink book={book} view={view} chapterIndex={chapterIndex} open={open}>
            {metadata}
          </BookReferenceLink>
        </div>
      )}
      {entry.listTitle && (
        <h3 className="ps-display-title mt-0 mb-3 text-[19px]">{entry.listTitle}</h3>
      )}
      <header className="my-3 flex items-center gap-2.5">
        <MoonWindowAvatar src={entry.authorAvatarUrl} name={entry.authorName} size={34} />
        <div className="ps-ui-label min-w-0 flex-1 text-[14px]">
          <div className="truncate">{entry.authorName}</div>
          <time className="text-[12px] text-[var(--ink-muted)]">
            {entry.createdAt.slice(0, 16).replace("T", " ")}
          </time>
        </div>
        <Stamp className="text-[12px]" tone={bubble ? "vermilion" : list ? "indigo" : "neutral"}>
          {bubble ? "共读批注" : list ? "书单" : "摘句短评"}
        </Stamp>
      </header>
      {entry.commentary && (
        <p className="ps-prose my-3 text-[15px] leading-[1.8] whitespace-pre-wrap">
          {entry.commentary}
        </p>
      )}
      {list && (
        <ol className="my-3 list-none divide-y divide-[var(--border-hair)] border-t border-[var(--border-hair)] p-0">
          {entry.listItems?.map((item, i) => (
            <li className="flex min-w-0 items-start gap-2 py-2" key={i}>
              <span className="ps-tabular flex min-h-11 items-center text-[12px] text-[var(--ink-muted)]">
                {String(i + 1).padStart(2, "0")}
              </span>
              <div className="flex min-h-11 min-w-0 flex-1 items-center">
                <BookReferenceLink book={match(item)} view={view} open={open}>
                  <span className="ps-display-title text-[16px]">{item.title}</span>
                  <span className="ps-ui-label ml-2 text-[12px] text-[var(--ink-secondary)]">
                    {item.author}
                  </span>
                  {item.recommendation && (
                    <span className="ps-prose mt-2 block text-[14px] text-[var(--ink-secondary)]">
                      {item.recommendation}
                    </span>
                  )}
                </BookReferenceLink>
              </div>
              {entry.id.trim() && entry.id.trim() !== "list:" && normalizeWishText(item.title) && (
                <div className="flex justify-end">
                  <WishAction
                    item={wishOnSelection({
                      key: buildBooklistWishKey(entry.id, item.title, item.author),
                      sourceKind: "booklist",
                      sourceId: entry.id,
                      title: item.title,
                      author: item.author,
                    })}
                  />
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      <div className="flex items-center gap-2 border-t border-[var(--border-hair)] pt-1">
        <button
          type="button"
          className={control + " ps-tabular"}
          aria-label={`${liked ? "取消点赞" : "点赞"}，${likeCount} 次`}
          aria-pressed={liked}
          aria-busy={reaction.pending}
          aria-disabled={reaction.pending}
          onClick={() => {
            if (!reaction.pending) toggleLike();
          }}
          onAnimationEnd={() => setAnimateLike(false)}
        >
          <Icon
            key={String(liked)}
            name="heart"
            size={16}
            filled={liked}
            className={
              (liked ? "text-[var(--accent-vermilion-ink)] " : "") +
              (animateLike && !reaction.error ? "ps-like-pop" : "")
            }
          />
          <span className="min-w-[2ch] text-left">{likeCount}</span>
        </button>
        <button
          type="button"
          className={control}
          aria-label={`回复，${entry.replyCount} 条`}
          onClick={() => setLayer("reply")}
        >
          <Icon name="message-circle" size={16} />
          {entry.replyCount}
        </button>
        {canExcerpt && (
          <button type="button" className={control + " ml-auto"} onClick={() => setLayer("image")}>
            <Icon name="image" size={16} />
            书摘图
          </button>
        )}
      </div>
      <Feedback error={reaction.error} />
      {layer === "reply" && (
        <ReplyThread entry={entry} reply={view.onReplyCircleEntry} close={close} />
      )}
      {layer === "image" && canExcerpt && entry.quoteText && (
        <Suspense fallback={<span role="status">正在准备书摘图…</span>}>
          <ExcerptCardModal
            open
            onClose={close}
            quote={entry.quoteText}
            source={{
              visibility,
              available: canExcerpt,
              heimuLocked: entry.heimuLocked === true,
              canShareNote: entry.canShareNote === true,
            }}
            {...(entry.canShareNote && entry.commentary ? { note: entry.commentary } : {})}
            bookTitle={entry.bookTitle ?? ""}
            author={entry.bookAuthor ?? ""}
            {...(onSavePng ? { onSavePng } : {})}
            {...(onSharePng ? { onSharePng } : {})}
            {...(onCopyPng ? { onCopyPng } : {})}
          />
        </Suspense>
      )}
    </article>
  );
}

function ReplyThread({
  entry,
  reply,
  close,
}: {
  entry: CircleFeedEntry;
  reply: CoReadingViewProps["onReplyCircleEntry"];
  close: () => void;
}) {
  const [targetId, setTargetId] = useState<string | null>(null);
  const target = entry.replies.find((r) => r.id === targetId);
  // Circle replies attach to the entry. Include the addressee in the text
  // so the attribution survives refreshes and is also visible on other clients.
  const mention = target ? `@${target.authorName} ` : "";
  function address(button: HTMLButtonElement, id: string | null) {
    setTargetId(id);
    button.closest("section")?.querySelector("textarea")?.focus();
  }
  return (
    <WarmDrawer open onClose={close} title={`回复（${entry.replyCount}）`}>
      <section className="space-y-3 [overflow-wrap:anywhere]">
        <div className="ps-ui-label text-[13px] text-[var(--ink-secondary)]">
          {entry.authorName}
          <p className="ps-prose my-1 line-clamp-2 text-[15px]">
            {entry.commentary || entry.quoteText || entry.listTitle}
          </p>
        </div>
        {entry.replies.length ? (
          <ol className="ml-2 list-none divide-y divide-[var(--border-hair)] border-l border-[var(--border-hair)] pl-3">
            {entry.replies.map((r) => (
              <li key={r.id} className="pb-2">
                <div className="ps-ui-label flex items-center gap-2 text-[13px]">
                  <span className="min-w-0 flex-1">{r.authorName}</span>
                  <time className="ps-tabular text-[12px] text-[var(--ink-muted)]">
                    {r.createdAt.slice(0, 10)}
                  </time>
                  <button
                    type="button"
                    className={control}
                    aria-label={`回复${r.authorName}`}
                    aria-pressed={targetId === r.id}
                    onClick={(e) => address(e.currentTarget, r.id)}
                  >
                    回复
                  </button>
                </div>
                <p className="ps-prose m-0 text-[15px] leading-relaxed whitespace-pre-wrap">
                  {r.body}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <Feedback>还没有回复，写下第一条回应吧。</Feedback>
        )}
        <div className="ps-ui-label flex min-h-11 items-center justify-between gap-2 border-t border-[var(--border-hair)] text-[13px] text-[var(--ink-secondary)]">
          <span aria-live="polite">回复 @{target?.authorName ?? entry.authorName}</span>
          {target && (
            <button
              type="button"
              className={control}
              onClick={(e) => address(e.currentTarget, null)}
            >
              回复原帖
            </button>
          )}
        </div>
        <ReplyForm
          onSend={(body) => reply(entry.id, mention + body)}
          onSent={close}
          limit={(entry.kind === "coreading_bubble" ? 2000 : 1000) - mention.length}
        />
      </section>
    </WarmDrawer>
  );
}
