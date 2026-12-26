import { useContext, type ReactNode } from "react";
import { Icon, MoonWindowAvatar, Stamp } from "@/components/primitives";
import type { SalonPostItem } from "@/ports/types";
import { RichEditorialHtml, type EditorialMedia } from "./RichEditorialHtml";
import type { WorkTarget } from "./libraryHistory";
import { SalonWishAction, SalonWorkGuard } from "./SalonQuoteActions";
function Byline({ post }: { post: SalonPostItem }) {
  return (
    <span className="ps-ui-label flex min-w-0 flex-wrap items-center gap-2 text-[13px]">
      <MoonWindowAvatar name={post.authorName} src={post.authorAvatarUrl} size={30} />
      <span className="max-w-[50%] truncate">{post.authorName}</span>
      <time className="ps-tabular text-[12px] text-[var(--ink-muted)]">
        {post.createdAt.slice(0, 10)}
      </time>
      {post.pendingSync && (
        <Stamp tone="celadon" className="text-[12px]">
          仅保存在本机
        </Stamp>
      )}
      {post.pinned && (
        <Stamp tone="celadon" className="text-[12px]">
          置顶
        </Stamp>
      )}
      {post.prefixTag && (
        <Stamp tone="celadon" className="text-[12px]">
          {post.prefixTag}
        </Stamp>
      )}
      {post.categoryLabel && post.categoryLabel !== post.prefixTag && (
        <Stamp tone="celadon" className="text-[12px]">
          {post.categoryLabel}
        </Stamp>
      )}
    </span>
  );
}

export type LikeState = { liked: boolean; count: number; busy?: boolean; failed?: boolean };
export type SalonActions = {
  onMedia: (item: EditorialMedia) => void;
  onRead: (item: WorkTarget) => void;
  onLike?: ((post: SalonPostItem) => void) | undefined;
  like?: LikeState | undefined;
};
export function folioType(post: SalonPostItem) {
  return post.folioType ?? (post.workSlug ? "official_work" : "personal_collection");
}
export function SalonEntry({
  post,
  quoteAction,
  onOpen,
  featured,
  updated,
  like,
  onLike,
  onRead,
  onMedia,
}: SalonActions & {
  post: SalonPostItem;
  quoteAction?: ReactNode;
  onOpen?: () => void;
  featured?: boolean;
  updated?: string;
}) {
  const collection = post.kind === "folio" && folioType(post) === "personal_collection";
  const official = post.kind === "folio" && !!post.workSlug;
  const thread = post.kind === "thread";
  const isDeniedWork = useContext(SalonWorkGuard);
  const source = post.sourceWork;
  const deniedSource = source && (!source.slug?.trim() || isDeniedWork?.(source.slug.trim()));
  const works = (post.linkedWorks ?? []).filter(
    (work) => work.slug?.trim() && !isDeniedWork?.(work.slug.trim()),
  );
  const liked = like?.liked ?? post.viewerLiked;
  const body = onOpen ? post.summary || post.body : post.body || post.summary;
  return (
    <article
      className="ps-salon-entry"
      data-featured={featured || undefined}
      data-kind={post.kind}
      data-preview={!!onOpen || undefined}
    >
      {post.kind === "folio" && (
        <div className="ps-salon-kicker ps-ui-label">
          {collection ? "个人合集" : "官方精选"}
          {collection && (post.entryCount || works.length) > 0 && (
            <span>收录 {post.entryCount || works.length} 篇</span>
          )}
        </div>
      )}
      <Byline post={post} />
      {onOpen && post.title && (
        <h2 className="ps-display-title">
          <button type="button" onClick={onOpen}>
            {post.title}
          </button>
        </h2>
      )}
      {post.quoteText && !deniedSource && (
        <>
          <blockquote className="ps-salon-quote ps-marginalia">
            {post.quoteText.includes("[黑幕]") ? (
              <RichEditorialHtml fallback={post.quoteText} onMedia={onMedia} onRead={onRead} />
            ) : (
              post.quoteText
            )}
          </blockquote>
          {quoteAction}
        </>
      )}
      {(post.sanitizedHtml || body) && (
        <div className="ps-salon-prose">
          <RichEditorialHtml
            html={post.sanitizedHtml}
            fallback={body}
            onMedia={onMedia}
            onRead={onRead}
          />
        </div>
      )}
      {source && !deniedSource && (
        <button
          type="button"
          className="ps-salon-source ps-pressable"
          onClick={() => onRead(source)}
        >
          <Icon name="book-open" size={17} />
          <span className="ps-display-title">{source.title}</span>
          <span className="ps-ui-label">{source.penName}</span>
          <Icon name="chevron-right" size={14} />
        </button>
      )}
      {collection && works.length > 0 && (
        <section className="ps-salon-inclusions">
          <h3 className="ps-ui-label">收录篇目</h3>
          {works.map((item, index) => (
            <div
              key={item.slug}
              className="flex flex-wrap items-center gap-x-3 border-t border-[var(--border-hair)]"
            >
              <button
                type="button"
                className="flex-[1_1_170px] border-0!"
                onClick={() => onRead(item)}
              >
                <span className="ps-tabular">{String(index + 1).padStart(2, "0")}</span>
                <span className="ps-display-title">{item.title}</span>
                <span className="ps-ui-label">
                  {[item.penName, item.trackLabel].filter(Boolean).join(" · ")}
                </span>
                <Icon name="chevron-right" size={14} />
              </button>
              {!post.pendingSync && <SalonWishAction work={item} />}
            </div>
          ))}
        </section>
      )}
      <footer className="ps-ui-label">
        {collection && !post.pendingSync && <SalonWishAction collection={post} />}
        {post.kind === "note" &&
          !post.pendingSync &&
          (onLike ? (
            <button
              type="button"
              className="ps-salon-like"
              aria-label={liked ? "取消赞" : "赞"}
              aria-pressed={liked}
              disabled={like?.busy}
              onClick={() => onLike(post)}
            >
              <Icon name="heart" size={16} />
              {like?.count ?? post.likeCount}
            </button>
          ) : (
            <span className="inline-flex items-center gap-1">
              <Icon name="heart" size={16} />
              {post.likeCount}
            </span>
          ))}
        {onOpen && (
          <button type="button" onClick={onOpen}>
            <Icon name="message-circle" size={15} />
            {post.replyCount} 条回应
          </button>
        )}
        {thread && updated && <span>{updated.slice(0, 10)} 更新</span>}
        {official && post.workSlug ? (
          <button
            type="button"
            className="ps-salon-open"
            onClick={() => onRead({ slug: post.workSlug!, title: post.title })}
          >
            阅读全文 <Icon name="arrow-right" size={15} />
          </button>
        ) : (
          onOpen && (
            <button type="button" className="ps-salon-open" onClick={onOpen}>
              {thread ? "参与讨论" : collection ? "查看合集" : "阅读全文"}{" "}
              <Icon name="arrow-right" size={15} />
            </button>
          )
        )}
      </footer>
      {like?.failed && (
        <span role="alert" className="ps-ui-label text-[var(--accent-vermilion-ink)]">
          点赞未更新，请重试。
        </span>
      )}
    </article>
  );
}
