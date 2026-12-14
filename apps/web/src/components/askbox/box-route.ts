import type { BoxQuery } from "@powlshaw/contracts";

export type BoxRoute = BoxQuery & {
  talk?: boolean | undefined;
  settings?: boolean | undefined;
};

export type BoxParams = Record<string, string | string[] | undefined>;

function pageNumber(value: unknown) {
  const page = typeof value === "string" ? Number(value) : 1;
  return Number.isSafeInteger(page) && page > 1 && page <= 100000 ? page : undefined;
}

export function boxRoute(
  params: BoxParams,
  target?: { profileSlug: string } | { ref: string },
): BoxRoute {
  const { tab, filter, item, q, work, event, mode, page, searchPage } = params;
  if (target && "ref" in target) return { ref: target.ref };
  const current = { page: pageNumber(page) };
  if (!target && (tab === "received" || tab === "sent")) {
    return {
      ...current,
      tab,
      filter:
        tab !== "received"
          ? undefined
          : filter === "archived" || filter === "answered" || filter === "all"
            ? filter
            : "pending",
      item: typeof item === "string" && item ? item : undefined,
      settings: tab === "received" && params["settings"] === "1",
    };
  }
  const activity = !target && typeof event === "string" && event ? event : undefined;
  return {
    ...current,
    profile: target?.profileSlug,
    event: activity,
    work: !target && typeof work === "string" && work ? work : undefined,
    talk: !!activity && !work && params["talk"] === "1",
    mode: !activity && mode === "person" ? "person" : "work",
    q: typeof q === "string" ? q.trim().slice(0, 1024) : undefined,
    searchPage: pageNumber(searchPage),
  };
}

export function boxHref(route: BoxRoute = {}) {
  const path = route.profile
    ? `/askbox/u/${encodeURIComponent(route.profile)}`
    : route.ref
      ? `/askbox/q/${encodeURIComponent(route.ref)}`
      : "/askbox";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(route)) {
    if (value === undefined || value === false || key === "profile" || key === "ref") continue;
    if (
      (key === "mode" && value === "work") ||
      (key === "filter" && value === "pending") ||
      (key === "tab" && value === "public") ||
      value === 1
    )
      continue;
    params.set(key, value === true ? "1" : String(value));
  }
  return params.size ? `${path}?${params.toString()}` : path;
}

export function loginHref(route: BoxRoute) {
  return `/login?next=${encodeURIComponent(boxHref(route))}`;
}
