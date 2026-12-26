import { Fragment, useContext, type ReactNode } from "react";
import { Icon, MoonWindowAvatar } from "@/components/primitives";
import type { SalonPostItem } from "@/ports/types";
import type { PowlshawSpaceViewProps, SalonSort } from "./PowlshawSpaceView";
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

// Keep optional reference metadata local until it is part of SalonPostItem.
type ReferencedPost = SalonPostItem & {
  readonly workId?: string;
  readonly sourceWorkPublic?: boolean;
  readonly sourceWork?:
    | (NonNullable<SalonPostItem["sourceWork"]> & {
        readonly workId?: string;
        readonly visibility?: string;
        readonly chapterVisibility?: string;
        readonly status?: string;
        readonly isPublic?: boolean;
        readonly available?: boolean;
        readonly revoked?: boolean;
        readonly isDeleted?: boolean;
      })
    | null;
};

function workKey(post: ReferencedPost) {
  return (
    post.sourceWork?.slug?.trim() ||
    post.workSlug?.trim() ||
    post.sourceWork?.workId?.trim() ||
    post.workId?.trim() ||
    (post.id.startsWith("work:") ? post.id.slice(5).trim() : "")
  );
}

// A denied source may also be repeated verbatim in the body or summary.
export function deniedSalonSource(
  post: ReferencedPost,
  isDeniedWork: PowlshawSpaceViewProps["isDeniedWork"],
) {
  const source = post.sourceWork;
  if (source?.revoked || source?.isDeleted || source?.status === "taken_down") return true;
  const work = workKey(post);
  return !!work && !!isDeniedWork?.(work);
}

function entryTime(post: SalonPostItem, sort: SalonSort) {
  if (sort !== "reply") return post.createdAt;
  const last =
    post.lastReplyAt ??
    (post.replies ?? []).reduce(
      (latest, reply) => (reply.createdAt > latest ? reply.createdAt : latest),
      post.createdAt,
    );
  return last > post.createdAt ? last : post.createdAt;
}

export function SalonEntry({
  post,
  view,
  listed,
  quoteAction,
  onOpen,
  sort = "recent",
  like,
  onLike,
  onRead: onOpenWork,
  onMedia,
}: SalonActions & {
  post: ReferencedPost;
  view: Pick<PowlshawSpaceViewProps, "isLoggedIn" | "onRequireLogin" | "isDeniedWork">;
  listed?: SalonPostItem | undefined;
  quoteAction?: ReactNode;
  onOpen?: () => void;
  sort?: SalonSort;
}) {
  const folio = post.kind === "folio" ? folioType(post) : undefined;
  const collection = folio === "personal_collection";
  const official = folio === "official_work";
  // The public Library endpoint cannot serve members-only works, even after login.
  const membersOnly = official && post.visibility === "members_only";
  const loginRequired = membersOnly && !view.isLoggedIn;
  const workSlug = official && !membersOnly ? workKey(post) : "";
  const thread = post.kind === "thread";
  const action = loginRequired
    ? "登录后阅读"
    : thread
      ? "参与讨论"
      : collection
        ? "查看合集"
        : "阅读全文";
  const openDetail = loginRequired ? view.onRequireLogin : onOpen;
  const timestamp = entryTime(post, sort);
  const isDeniedWork = useContext(SalonWorkGuard) ?? view.isDeniedWork;
  if (deniedSalonSource(post, isDeniedWork)) return null;
  const source = post.sourceWork;
  if (post.quoteText && !source && listed?.quoteText !== post.quoteText) return null;
  // The cited chapter may be restricted even when the work itself is public.
  const access = [source?.visibility, source?.chapterVisibility];
  const memberSource = access.includes("members_only");
  const sourceSlug =
    source &&
    source.available !== false &&
    post.sourceWorkPublic !== false &&
    source.isPublic !== false &&
    !["draft", "pending_review", "submitted_sealed", "unpublished", "private"].includes(
      source.status ?? "",
    ) &&
    access.every((value) => !value || ["public", "published", "members_only"].includes(value))
      ? workKey(post)
      : "";
  const unavailable = !!source && !sourceSlug;
  const works = (post.linkedWorks ?? []).filter(
    (work) => work.slug?.trim() && !isDeniedWork?.(work.slug.trim()),
  );
  const inclusions = onOpen ? works.slice(0, 3) : works;
  const liked = like?.liked ?? post.viewerLiked;
  const body = onOpen ? post.summary || post.body : post.body || post.summary;
  const tags = folio
    ? [
        collection ? "个人合集" : "个人发布",
        membersOnly && "仅限登录用户",
        collection && `收录 ${post.entryCount ?? works.length} 篇`,
      ]
    : [...new Set([thread ? "讨论" : "随笔", post.prefixTag?.trim(), post.categoryLabel?.trim()])];
  return (
    <article
      className="ps-salon-entry"
      style={
        onOpen
          ? {
              borderInlineStartColor:
                "color-mix(in oklab, var(--zone-salon-accent) 46%, transparent)",
            }
          : undefined
      }
      data-kind={post.kind}
      data-folio={folio}
      data-preview={!!onOpen || undefined}
    >
      <div className="ps-salon-kicker ps-ui-label">
        <span className="min-w-0">
          {[...tags, post.pinned && "置顶", post.pendingSync && "仅保存在本机"]
            .filter(Boolean)
            .map((tag, index) => (
              <Fragment key={index}>
                {index > 0 && " · "}
                <span>{tag}</span>
              </Fragment>
            ))}
        </span>
        <time className="ps-tabular" dateTime={timestamp}>
          {timestamp === post.createdAt ? "发布 " : "最后回应 "}
          {timestamp.slice(0, 16).replace("T", " ")}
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
      {!loginRequired && !unavailable && post.quoteText && (!memberSource || view.isLoggedIn) && (
        <>
          <blockquote className={`ps-salon-quote ps-marginalia${onOpen ? " border-s-0!" : ""}`}>
            {post.quoteText.includes("[黑幕]") ? (
              <RichEditorialHtml fallback={post.quoteText} onMedia={onMedia} onRead={onOpenWork} />
            ) : (
              <span>{post.quoteText}</span>
            )}
          </blockquote>
          {quoteAction}
        </>
      )}
      {!loginRequired && !unavailable && (post.sanitizedHtml || body) && (
        <div className="ps-salon-prose">
          <RichEditorialHtml
            html={post.sanitizedHtml}
            fallback={body}
            onMedia={onMedia}
            onRead={onOpenWork}
          />
        </div>
      )}
      {!loginRequired && source && (
        <div className="mt-3 flex min-h-[44px] w-full items-center border-t border-[var(--border-hair)] bg-transparent text-[var(--ink-secondary)]">
          {!sourceSlug ? (
            <p className="ps-ui-label m-0">《{source.title}》 · 该作品尚未公开原文</p>
          ) : (
            <button
              type="button"
              className="ps-pressable min-h-[44px] w-full text-start"
              onClick={
                memberSource && !view.isLoggedIn
                  ? view.onRequireLogin
                  : () =>
                      onOpenWork({
                        slug: sourceSlug,
                        title: source.title,
                        chapterSlug: source.chapterSlug,
                      })
              }
            >
              {memberSource && !view.isLoggedIn ? (
                "登录后查看引用"
              ) : (
                <span className="ps-salon-source flex w-full min-w-0 items-center gap-2">
                  <Icon name="book-open" size={17} />
                  <span className="ps-display-title">{source.title}</span>
                  <span className="ps-ui-label">{source.penName}</span>
                  <Icon name="chevron-right" size={14} />
                </span>
              )}
            </button>
          )}
        </div>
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
                onClick={() => onOpenWork(item)}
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
            onClick={
              workSlug ? () => onOpenWork({ slug: workSlug, title: post.title }) : openDetail
            }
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
