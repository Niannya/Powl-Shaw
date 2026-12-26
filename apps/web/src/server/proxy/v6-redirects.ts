/** V6 URL map: permanent redirects resolved before cookie/DB work. */
export const V6_STATIC_REDIRECTS: Readonly<Record<string, string>> = {
  "/archive": "/search",
  "/archive/print": "/bindery/print",
  "/lore": "/lab",
};

const EVENT_REVIEWS_PATH = /^\/events\/([^/]+)\/reviews\/?$/;
const MAIN_EVENT_PATH = /^\/events\/(legacy-(\d+))\/?$/u;

/** Maps a retired pathname to its V6 target, preserving the query string. */
export function resolveV6StaticRedirect(pathname: string, search: string): string | null {
  let target: string | undefined;
  if (pathname === "/lore" || pathname.startsWith("/lore/")) {
    target = V6_STATIC_REDIRECTS["/lore"];
  } else {
    target = V6_STATIC_REDIRECTS[pathname];
  }
  if (!target) {
    const match = EVENT_REVIEWS_PATH.exec(pathname);
    if (match?.[1]) target = `/reviews/${match[1]}`;
  }
  if (!target) {
    const match = MAIN_EVENT_PATH.exec(pathname);
    if (match?.[1] && match[2]) {
      target = `/powlshaw/${match[2]}`;
    }
  }
  if (!target) return null;
  if (search.length === 0) return target;
  return `${target}${search.startsWith("?") ? search : `?${search}`}`;
}

/** D73: /lab is a static catalogue hall; every /lab/* subroute must 404. */
export function isRetiredLabSubpath(pathname: string): boolean {
  return pathname.startsWith("/lab/");
}

/**
 * D73: the lore media endpoints were removed with the deferred lab stack.
 * Only the exact prefix and its children retire — `/api/media/lorex` stays a
 * normal (unmatched) app route instead of silently widening the 404 surface.
 */
export function isRetiredLoreMediaPath(pathname: string): boolean {
  return pathname === "/api/media/lore" || pathname.startsWith("/api/media/lore/");
}
