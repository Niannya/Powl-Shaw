import { useContext, type ReactNode } from "react";
import { Icon, MoonWindowAvatar } from "@/components/primitives";
import type { SalonPostItem } from "@/ports/types";
import type { PowlshawSpaceViewProps } from "./PowlshawSpaceView";
import { RichEditorialHtml, type EditorialMedia } from "./RichEditorialHtml";
import type { WorkTarget } from "./libraryHistory";
import { SalonWishAction, SalonWorkGuard } from "./SalonQuoteActions";

export type LikeState = { liked: boolean; count: number; busy?: boolean; failed?: boolean };
export type SalonActions = {
  onMedia: (item: EditorialMedia) => void;
  onRead: (item: WorkTarget) => void;
  onLike?: ((post: SalonPostItem) => void) | undefined;
  like?: LikeState | undefined;
};
export function isOfficialWork(post: Pick<SalonPostItem, "kind" | "folioType" | "id">) {
  return (
    post.kind === "folio" && (post.folioType === "official_work" || post.id.startsWith("work:"))
  );
}

export function folioType(post: SalonPostItem) {
  return isOfficialWork(post) ? "official_work" : "personal_collection";
}

export function SalonEntry({
  post,
  view,
  quoteAction,
  onOpen,
  updated,
  like,
  onLike,
  onRead,
  onMedia,
}: SalonActions & {
  post: SalonPostItem;
  view: Pick<PowlshawSpaceViewProps, "isLoggedIn" | "onRequireLogin">;
  quoteAction?: ReactNode;
  onOpen?: () => void;
  updated?: string;
}) {
  const folio = post.kind === "folio" ? folioType(post) : undefined;
  const collection = folio === "personal_collection";
  const official = folio === "official_work";
  // The public Library endpoint cannot serve members-only works, even after login.
  const membersOnly = official && post.visibility === "members_only";
  const loginRequired = membersOnly && !view.isLoggedIn;
  const workSlug =
    official && !membersOnly
      ? post.workSlug?.trim() || (post.id.startsWith("work:") ? post.id.slice(5).trim() : "")
      : "";
  const thread = post.kind === "thread";
  const tags = folio
    ? []
    : [
        ...new Set([thread ? "讨论" : "随笔", post.prefixTag?.trim(), post.categoryLabel?.trim()]),
      ].filter(Boolean);
  const action = loginRequired
    ? "登录后阅读"
    : thread
      ? "参与讨论"
      : collection
        ? "查看合集"
        : "阅读全文";
  const openDetail = loginRequired ? view.onRequireLogin : onOpen;
  const lastUpdate = thread && updated && updated > post.createdAt ? updated : null;
  const isDeniedWork = useContext(SalonWorkGuard);
  const source = post.sourceWork;
  const deniedSource = source && (!source.slug?.trim() || isDeniedWork?.(source.slug.trim()));
  // The cited chapter may be restricted even when the work itself is public.
  const memberSource = source && "visibility" in source && source.visibility === "members_only";
  const works = (post.linkedWorks ?? []).filter(
    (work) => work.slug?.trim() && !isDeniedWork?.(work.slug.trim()),
  );
  const inclusions = onOpen ? works.slice(0, 3) : works;
  const liked = like?.liked ?? post.viewerLiked;
  const body = onOpen ? post.summary || post.body : post.body || post.summary;
  return (
    <article
      className="ps-salon-entry"
      data-kind={post.kind}
      data-folio={folio}
      data-preview={!!onOpen || undefined}
    >
      <div className="ps-salon-kicker ps-ui-label">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {folio && <span className="ps-salon-tag">{collection ? "个人合集" : "个人发布"}</span>}
          {membersOnly && <span className="ps-salon-tag">仅限登录用户</span>}
          {collection && <span>收录 {post.entryCount ?? works.length} 篇</span>}
          {tags.map((tag) => (
            <span key={tag} className="ps-salon-tag">
              {tag}
            </span>
          ))}
          {post.pinned && <span className="ps-salon-tag">置顶</span>}
          {post.pendingSync && <span>仅保存在本机</span>}
        </div>
        <time className="ps-tabular" dateTime={lastUpdate || post.createdAt}>
          {lastUpdate && "更新 "}
          {(lastUpdate || post.createdAt).slice(0, 10)}
        </time>
      </div>
      {post.title && (
        <h2 className="ps-display-title">
          {onOpen ? (
            <button type="button" onClick={openDetail}>
              <span className="line-clamp-2">{post.title}</span>
            </button>
          ) : (
            post.title
          )}
        </h2>
      )}
      <div className="ps-entry-meta ps-ui-label flex min-w-0 items-center gap-2 text-[var(--ink-secondary)]">
        <MoonWindowAvatar name={post.authorName} src={post.authorAvatarUrl} size={26} />
        <span className="ps-entry-author min-w-0 truncate">{post.authorName}</span>
      </div>
      {!loginRequired && post.quoteText && !deniedSource && (!memberSource || view.isLoggedIn) && (
        <>
          <blockquote className="ps-salon-quote ps-marginalia">
            {post.quoteText.includes("[黑幕]") ? (
              <RichEditorialHtml fallback={post.quoteText} onMedia={onMedia} onRead={onRead} />
            ) : (
              <span>{post.quoteText}</span>
            )}
          </blockquote>
          {quoteAction}
        </>
      )}
      {!loginRequired && (post.sanitizedHtml || body) && (
        <div className="ps-salon-prose">
          <RichEditorialHtml
            html={post.sanitizedHtml}
            fallback={body}
            onMedia={onMedia}
            onRead={onRead}
          />
        </div>
      )}
      {!loginRequired &&
        source &&
        !deniedSource &&
        memberSource &&
        (view.isLoggedIn ? (
          <p className="ps-ui-label mt-3 mb-0 text-[var(--ink-secondary)]">
            《{source.title}》 · 文库暂不支持阅读此原文
          </p>
        ) : (
          <button
            type="button"
            className="ps-salon-source ps-pressable"
            onClick={view.onRequireLogin}
          >
            登录后查看引用
          </button>
        ))}
      {!loginRequired && source && !deniedSource && !memberSource && (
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
      {collection && inclusions.length > 0 && (
        <section className="ps-salon-inclusions">
          <h3 className="ps-ui-label">收录篇目</h3>
          {inclusions.map((item, index) => (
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
        {onOpen && !official && (
          <button type="button" onClick={onOpen}>
            <Icon name="message-circle" size={15} />
            {post.replyCount} 条回应
          </button>
        )}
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
        {collection && !post.pendingSync && <SalonWishAction collection={post} />}
        {(workSlug || openDetail) && (
          <button
            type="button"
            className="ps-salon-open"
            onClick={workSlug ? () => onRead({ slug: workSlug, title: post.title }) : openDetail}
          >
            {action}
            {post.title && <span className="sr-only">《{post.title}》</span>}
            <Icon name="arrow-right" size={15} />
          </button>
        )}
      </footer>
      {like?.failed && (
        <span role="alert" className="ps-ui-label text-[var(--zone-salon-ink)]">
          点赞失败，请重试。
        </span>
      )}
    </article>
  );
}
