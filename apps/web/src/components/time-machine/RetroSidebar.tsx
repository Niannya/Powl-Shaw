import Link from "next/link";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import type { PastCategoryNode, PastSidebarData } from "@/server/queries/time-machine";

export interface RetroSidebarProps {
  readonly sidebar: PastSidebarData;
  readonly activeCategorySlug?: string | null;
  readonly searchQuery?: string;
}

function containsCategory(node: PastCategoryNode, targetSlug: string | null | undefined): boolean {
  if (!targetSlug) return false;
  if (node.slug === targetSlug) return true;
  return node.children.some((child) => containsCategory(child, targetSlug));
}

function CategoryTreeItem({
  node,
  activeCategorySlug,
  defaultOpen,
}: Readonly<{
  node: PastCategoryNode;
  activeCategorySlug: string | null;
  defaultOpen: boolean;
}>) {
  const isCurrent = activeCategorySlug === node.slug;
  const shouldOpen = defaultOpen || containsCategory(node, activeCategorySlug);

  if (node.children.length === 0) {
    return (
      <li className="wp-cat-item">
        <div className="wp-cat-row">
          <Link href={node.href} aria-current={isCurrent ? "page" : undefined}>
            {node.name}
          </Link>
          <span className="wp-nav-count">({node.count})</span>
        </div>
      </li>
    );
  }

  return (
    <li className="wp-cat-item">
      <details open={shouldOpen} className="wp-cat-details">
        <summary>
          <span className="inline-flex min-w-0 items-baseline gap-1">
            <span aria-hidden="true" className="wp-cat-toggle-mark" />
            <Link href={node.href} aria-current={isCurrent ? "page" : undefined}>
              {node.name}
            </Link>
          </span>
          <span className="wp-nav-count">({node.count})</span>
        </summary>
        <ul className="wp-cat-children">
          {node.children.map((child) => (
            <CategoryTreeItem
              key={child.slug}
              node={child}
              activeCategorySlug={activeCategorySlug}
              defaultOpen={containsCategory(child, activeCategorySlug)}
            />
          ))}
        </ul>
      </details>
    </li>
  );
}

export async function RetroSidebar({
  sidebar,
  activeCategorySlug = null,
  searchQuery = "",
}: Readonly<RetroSidebarProps>) {
  const copy = (await getResolvedExtraCopyCached("timeMachine")).sidebar;
  const visibleArchives = sidebar.archives.slice(0, 12);
  const olderArchives = sidebar.archives.slice(12);

  return (
    <aside aria-label={copy.categoriesHeading} className="wp-sidebar">
      {/* 1. Classic WordPress Search Widget */}
      <section aria-labelledby="wp-widget-search" className="wp-widget">
        <h2 id="wp-widget-search" className="wp-widget-title">
          {copy.searchHeading}
        </h2>
        <form action="/past" method="get" role="search" className="wp-search-form">
          <label htmlFor="wp-search-field" className="sr-only">
            {copy.searchAriaLabel}
          </label>
          <input
            key={searchQuery}
            id="wp-search-field"
            type="search"
            name="s"
            defaultValue={searchQuery}
            placeholder={copy.searchPlaceholder}
            className="wp-search-input"
          />
          <button type="submit" className="wp-search-submit">
            {copy.searchButton}
          </button>
        </form>
      </section>

      {/* 2. Hierarchical Categories Widget */}
      <section aria-labelledby="wp-widget-categories" className="wp-widget">
        <h2 id="wp-widget-categories" className="wp-widget-title">
          {copy.categoriesHeading}
        </h2>
        {sidebar.categories.length === 0 ? (
          <p className="m-0 text-[13.5px] text-[var(--wp-ink-muted)]">{copy.emptyCategories}</p>
        ) : (
          <ul className="wp-cat-tree">
            {sidebar.categories.map((node, index) => (
              <CategoryTreeItem
                key={node.slug}
                node={node}
                activeCategorySlug={activeCategorySlug}
                defaultOpen={index < 2}
              />
            ))}
          </ul>
        )}
      </section>

      {/* 3. Recent Posts Widget */}
      <section aria-labelledby="wp-widget-recent-posts" className="wp-widget">
        <h2 id="wp-widget-recent-posts" className="wp-widget-title">
          {copy.recentPostsHeading}
        </h2>
        {sidebar.recentPosts.length === 0 ? (
          <p className="m-0 text-[13.5px] text-[var(--wp-ink-muted)]">{copy.emptyRecentPosts}</p>
        ) : (
          <ul className="wp-widget-list">
            {sidebar.recentPosts.map((post) => (
              <li key={post.slug}>
                <Link href={post.href}>{post.title}</Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 4. Recent Comments Widget */}
      <section aria-labelledby="wp-widget-recent-comments" className="wp-widget">
        <h2 id="wp-widget-recent-comments" className="wp-widget-title">
          {copy.recentCommentsHeading}
        </h2>
        {sidebar.recentComments.length === 0 ? (
          <p className="m-0 text-[13.5px] text-[var(--wp-ink-muted)]">{copy.emptyRecentComments}</p>
        ) : (
          <ul className="wp-widget-list">
            {sidebar.recentComments.map((comment) => (
              <li key={comment.id}>
                <span>{comment.authorName}</span>{" "}
                <span className="wp-recent-comment-meta">{copy.commentOnPrefix}</span>{" "}
                <Link href={comment.postHref}>《{comment.postTitle}》</Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 5. Monthly Archives Widget */}
      <section aria-labelledby="wp-widget-archives" className="wp-widget">
        <h2 id="wp-widget-archives" className="wp-widget-title">
          {copy.archivesHeading}
        </h2>
        {sidebar.archives.length === 0 ? (
          <p className="m-0 text-[13.5px] text-[var(--wp-ink-muted)]">{copy.emptyArchives}</p>
        ) : (
          <>
            <ul className="wp-widget-list">
              {visibleArchives.map((item) => (
                <li key={item.href} className="wp-cat-row">
                  <Link href={item.href}>{item.label}</Link>
                  <span className="wp-nav-count">({item.count})</span>
                </li>
              ))}
            </ul>
            {olderArchives.length > 0 ? (
              <details className="mt-2">
                <summary className="cursor-pointer text-[13px] text-[var(--wp-link)]">
                  {copy.olderArchivesLabel}（{olderArchives.length}）
                </summary>
                <ul className="wp-widget-list mt-1">
                  {olderArchives.map((item) => (
                    <li key={item.href} className="wp-cat-row">
                      <Link href={item.href}>{item.label}</Link>
                      <span className="wp-nav-count">({item.count})</span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        )}
      </section>
    </aside>
  );
}
