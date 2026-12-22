import Link from "next/link";
import { PaperSchemePopover } from "@/components/primitives/PaperSchemePopover";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { ProseExcerptShareWrapper } from "@/components/reading/ProseExcerptShareWrapper";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import type { PastCommentNode, PastPostDetail } from "@/server/queries/time-machine";

function CommentThreadItem({
  comment,
  replyPrefix,
}: Readonly<{ comment: PastCommentNode; replyPrefix: string }>) {
  return (
    <li id={`comment-${comment.id}`} className="wp-comment-item">
      <div className="wp-comment-meta">
        <span className="wp-comment-author">{comment.displayName}</span>
        {comment.replyToName ? (
          <span className="wp-comment-date">
            {replyPrefix} @{comment.replyToName}
          </span>
        ) : null}
        {comment.dateLabel ? <span className="wp-comment-date">{comment.dateLabel}</span> : null}
      </div>
      <div className="wp-comment-body" dangerouslySetInnerHTML={{ __html: comment.contentHtml }} />
      {comment.replies.length > 0 ? (
        <ol className="wp-comment-children">
          {comment.replies.map((reply) => (
            <CommentThreadItem key={reply.id} comment={reply} replyPrefix={replyPrefix} />
          ))}
        </ol>
      ) : null}
    </li>
  );
}

export async function RetroPostArticle({ post }: Readonly<{ post: PastPostDetail }>) {
  const tmCopy = await getResolvedExtraCopyCached("timeMachine");
  const copy = tmCopy.post;
  const feedCopy = tmCopy.feed;

  return (
    <div>
      <RouteHeadingFocus targetId="past-page-heading" />

      <article className="wp-post-card">
        <nav aria-label={copy.postedIn} className="wp-breadcrumb">
          <Link href="/past">{copy.breadcrumbHome}</Link>
          {post.primaryBreadcrumb.map((crumb) => (
            <span key={crumb.slug} className="inline-flex items-center gap-1.5">
              <span aria-hidden="true">»</span>
              <Link href={crumb.href}>{crumb.name}</Link>
            </span>
          ))}
        </nav>

        <h1 id="past-page-heading" tabIndex={-1} className="wp-article-h1">
          {post.title}
        </h1>

        {post.subtitleHook ? <p className="wp-article-subtitle">{post.subtitleHook}</p> : null}

        <div className="wp-post-meta">
          <span>
            {copy.postedOn} {post.dateLabel ?? feedCopy.blindDatePlaceholder}
          </span>
          {post.byline ? (
            <span>
              {copy.postedBy}：{post.byline}
            </span>
          ) : null}
          {post.categories.length > 0 ? (
            <span className="wp-post-cats">
              <span>{copy.postedIn}：</span>
              {post.categories.map((cat, idx) => (
                <span key={cat.slug}>
                  {idx > 0 ? <span aria-hidden="true"> / </span> : null}
                  <Link href={cat.href}>{cat.name}</Link>
                </span>
              ))}
            </span>
          ) : null}
          <span className="ml-auto inline-flex items-center">
            <PaperSchemePopover variant="eyebrow" showReadingPaper />
          </span>
        </div>

        {post.structureMode === "multi_chapter" && post.chapters.length > 0 ? (
          <section aria-label={copy.chaptersHeading} className="wp-chapter-box">
            <h2>
              {copy.chaptersHeading}
              {post.activeChapterTitle ? `（${copy.chapterPrefix}${post.activeChapterTitle}）` : ""}
            </h2>
            <ol className="wp-chapter-list">
              {post.chapters.map((chapter) => (
                <li key={chapter.slug}>
                  <Link
                    href={chapter.href}
                    aria-current={chapter.slug === post.activeChapterSlug ? "page" : undefined}
                    className="wp-chapter-link"
                  >
                    {chapter.title}
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        {post.hasPdfSpread ? (
          <div className="wp-pdf-notice">
            <h2>{copy.pdfNoticeTitle}</h2>
            <p>{copy.pdfNoticeBody}</p>
            <Link href={post.newSiteHref} className="wp-read-more">
              {copy.openInNewSite}
            </Link>
          </div>
        ) : null}

        {post.contentHtml ? (
          <ProseExcerptShareWrapper
            html={post.contentHtml}
            className="wp-entry-content"
            sourceTitle={post.title}
            sourceAuthor={post.byline ?? ""}
            chapterTitle={post.activeChapterTitle ?? null}
            sourceKind="work"
            brandBadgeKey="shareCardSourcePastBadge"
            publicUrlPath={null}
            dateLabel={post.dateLabel ?? null}
          />
        ) : null}

        {post.galleryImages.length > 0 ? (
          <div className="wp-entry-content">
            {post.galleryImages.map((img) => (
              <figure key={img.fileName} className="my-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={img.src}
                  alt={`${post.title} · ${img.fileName}`}
                  loading="lazy"
                  decoding="async"
                />
              </figure>
            ))}
          </div>
        ) : null}
      </article>

      {post.prevPost || post.nextPost ? (
        <nav aria-label={copy.prevPostLabel} className="wp-post-nav">
          <div>
            {post.prevPost ? (
              <Link href={post.prevPost.href} className="wp-post-nav-card">
                <span className="wp-post-nav-label">← {copy.prevPostLabel}</span>
                <span className="wp-post-nav-title">{post.prevPost.title}</span>
              </Link>
            ) : null}
          </div>
          <div>
            {post.nextPost ? (
              <Link href={post.nextPost.href} className="wp-post-nav-card text-right">
                <span className="wp-post-nav-label">{copy.nextPostLabel} →</span>
                <span className="wp-post-nav-title">{post.nextPost.title}</span>
              </Link>
            ) : null}
          </div>
        </nav>
      ) : null}

      <section aria-labelledby="wp-comments-heading" className="wp-comments-card">
        <h2 id="wp-comments-heading" className="wp-comments-heading">
          {copy.commentsHeading}
          {post.commentCount > 0 ? `（${post.commentCount} ${copy.commentsCountSuffix}）` : ""}
        </h2>

        {post.comments.length === 0 ? (
          <p className="m-0 text-[14px] text-[var(--wp-ink-muted)]">{copy.commentsEmpty}</p>
        ) : (
          <ol className="wp-comment-list">
            {post.comments.map((comment) => (
              <CommentThreadItem
                key={comment.id}
                comment={comment}
                replyPrefix={copy.replyPrefix}
              />
            ))}
          </ol>
        )}

        <p className="wp-readonly-note">
          <Link href={post.newSiteHref}>{copy.openOriginalLink}</Link>
        </p>
      </section>
    </div>
  );
}
