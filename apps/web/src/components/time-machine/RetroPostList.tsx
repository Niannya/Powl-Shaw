import Link from "next/link";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import type { PastCategoryRef, PastPaginatedFeed } from "@/server/queries/time-machine";

export interface RetroPostListProps {
  readonly heading: string;
  readonly description?: string | null;
  readonly breadcrumbs?: readonly PastCategoryRef[];
  readonly feed: PastPaginatedFeed;
  readonly baseHref: string;
  readonly extraParams?: Record<string, string>;
  readonly emptyMessage: string;
  readonly showBackToHome?: boolean;
}

function pageUrl(baseHref: string, page: number, extraParams?: Record<string, string>): string {
  const params = new URLSearchParams();
  if (extraParams) {
    for (const [k, v] of Object.entries(extraParams)) {
      if (v) params.set(k, v);
    }
  }
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs.length > 0 ? `${baseHref}?${qs}` : baseHref;
}

function buildPageNumbers(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  const pages = new Set<number>([1, total, current]);
  if (current > 1) pages.add(current - 1);
  if (current < total) pages.add(current + 1);
  if (current <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  }
  if (current >= total - 2) {
    pages.add(total - 1);
    pages.add(total - 2);
    pages.add(total - 3);
  }
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out: Array<number | "ellipsis"> = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const val = sorted[i]!;
    const prev = sorted[i - 1];
    if (prev !== undefined && val - prev > 1) {
      out.push("ellipsis");
    }
    out.push(val);
  }
  return out;
}

export async function RetroPostList({
  heading,
  description = null,
  breadcrumbs = [],
  feed,
  baseHref,
  extraParams,
  emptyMessage,
  showBackToHome = false,
}: Readonly<RetroPostListProps>) {
  const tmCopy = await getResolvedExtraCopyCached("timeMachine");
  const copy = tmCopy.feed;
  const pageNumbers = buildPageNumbers(feed.page, feed.totalPages);

  return (
    <div>
      <RouteHeadingFocus targetId="past-page-heading" />

      <header className="wp-archive-banner">
        {breadcrumbs.length > 0 ? (
          <nav aria-label={tmCopy.post.postedIn} className="wp-breadcrumb">
            <Link href="/past">{tmCopy.post.breadcrumbHome}</Link>
            {breadcrumbs.map((crumb) => (
              <span key={crumb.slug} className="inline-flex items-center gap-1.5">
                <span aria-hidden="true">»</span>
                <Link href={crumb.href}>{crumb.name}</Link>
              </span>
            ))}
          </nav>
        ) : null}

        <h1 id="past-page-heading" tabIndex={-1}>
          {heading}
        </h1>
        {description ? <p>{description}</p> : null}
      </header>

      {feed.posts.length === 0 ? (
        <section className="wp-empty-card">
          <p>{emptyMessage}</p>
          {showBackToHome ? (
            <Link href="/past" className="wp-read-more">
              {copy.backToPastHome}
            </Link>
          ) : null}
        </section>
      ) : (
        <>
          {feed.posts.map((post) => (
            <article key={post.slug} className="wp-post-card">
              <h2 className="wp-post-title">
                <Link href={post.href}>{post.title}</Link>
              </h2>

              <div className="wp-post-meta">
                <span>{post.dateLabel ?? copy.blindDatePlaceholder}</span>
                {post.byline ? <span>{post.byline}</span> : null}
                {post.categories.length > 0 ? (
                  <span className="wp-post-cats">
                    {post.categories.map((cat, idx) => (
                      <span key={cat.slug}>
                        {idx > 0 ? <span aria-hidden="true"> / </span> : null}
                        <Link href={cat.href}>{cat.name}</Link>
                      </span>
                    ))}
                  </span>
                ) : null}
                <span>
                  {post.commentCount > 0
                    ? `${post.commentCount} ${copy.commentCountSuffix}`
                    : copy.commentCountZero}
                </span>
              </div>

              {post.excerpt ? <p className="wp-post-excerpt">{post.excerpt}</p> : null}

              <Link href={post.href} className="wp-read-more">
                {copy.continueReading}
              </Link>
            </article>
          ))}

          {feed.totalPages > 1 ? (
            <nav aria-label={copy.paginationAriaLabel} className="wp-pagination">
              {feed.page > 1 ? (
                <Link href={pageUrl(baseHref, feed.page - 1, extraParams)} className="wp-page-link">
                  {copy.prevPage}
                </Link>
              ) : null}

              {pageNumbers.map((entry, idx) =>
                entry === "ellipsis" ? (
                  <span key={`e-${idx}`} aria-hidden="true" className="wp-page-ellipsis">
                    …
                  </span>
                ) : entry === feed.page ? (
                  <span key={entry} aria-current="page" className="wp-page-current">
                    {entry}
                  </span>
                ) : (
                  <Link
                    key={entry}
                    href={pageUrl(baseHref, entry, extraParams)}
                    className="wp-page-link"
                  >
                    {entry}
                  </Link>
                ),
              )}

              {feed.page < feed.totalPages ? (
                <Link href={pageUrl(baseHref, feed.page + 1, extraParams)} className="wp-page-link">
                  {copy.nextPage}
                </Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
