/**
 * Authoritative V6.0 `cacheTag` & `cacheLife` registry (`01 §4 R6`, `D70`, `D73`).
 * - Replaced `archive` with `search-facets`;
 * - Added `reviews-index`, `salon:notes`, `salon:threads`, and `lab`;
 * - Removed `lore:*` per `D73` (`deferred/lab-deferred.md`).
 */
const fixedLife = Object.freeze({
  prologue: "hours",
  "site-copy": "days",
  "site-copy:prologue": "days",
  "site-copy:chrome": "days",
  "site-copy:pages": "days",
  "site-copy:desk": "days",
  "site-copy:empty": "days",
  "site-copy:errors": "days",
  home: "minutes",
  about: "days",
  "search-facets": "minutes",
  wander: "hours",
  feed: "minutes",
  "events-index": "hours",
  "reading-index": "minutes",
  "reviews-index": "minutes",
  "public-profiles": "minutes",
  salon: "minutes",
  "salon:folios": "minutes",
  "salon:notes": "minutes",
  "salon:threads": "minutes",
  lab: "days",
  "legacy-redirects": "days",
} as const);

const scopedLife = Object.freeze({
  work: "hours",
  author: "hours",
  user: "minutes",
  event: "minutes",
  reviews: "minutes",
  reading: "hours",
} as const);

export const SITE_COPY_NAMESPACES = [
  "prologue",
  "chrome",
  "pages",
  "desk",
  "empty",
  "errors",
] as const;
export type SiteCopyNamespace = (typeof SITE_COPY_NAMESPACES)[number];
export type SalonCacheChannel = "folios" | "notes" | "threads";
type ScopedKey = keyof typeof scopedLife;
export type CacheTag = keyof typeof fixedLife | `${ScopedKey}:${string}`;
export type CacheLife = "minutes" | "hours" | "days";

function owns<O extends object>(object: O, key: PropertyKey): key is keyof O {
  return Object.hasOwn(object, key);
}

function validSegment(segment: string): boolean {
  return /^[\p{L}\p{N}._~-]+$/u.test(segment);
}

export function isCacheTag(value: unknown): value is CacheTag {
  if (typeof value !== "string" || value.length > 256) return false;
  if (owns(fixedLife, value)) return true;
  const colon = value.indexOf(":");
  return (
    colon > 0 && owns(scopedLife, value.slice(0, colon)) && validSegment(value.slice(colon + 1))
  );
}

function scope<T extends ScopedKey>(key: T) {
  return (id: string): `${T}:${string}` => {
    const tag = `${key}:${id}` as const;
    if (!isCacheTag(tag)) throw new TypeError("Invalid cache tag segment");
    return tag;
  };
}

export const cacheTag = Object.freeze({
  prologue: () => "prologue" as const,
  siteCopy: (namespace?: SiteCopyNamespace): "site-copy" | `site-copy:${SiteCopyNamespace}` => {
    if (namespace === undefined) return "site-copy";
    if (!SITE_COPY_NAMESPACES.includes(namespace)) {
      throw new TypeError("Invalid site-copy namespace");
    }
    return `site-copy:${namespace}`;
  },
  home: () => "home" as const,
  about: () => "about" as const,
  searchFacets: () => "search-facets" as const,
  wander: () => "wander" as const,
  feed: () => "feed" as const,
  eventsIndex: () => "events-index" as const,
  readingIndex: () => "reading-index" as const,
  reviewsIndex: () => "reviews-index" as const,
  publicProfiles: () => "public-profiles" as const,
  salon: (channel?: SalonCacheChannel): "salon" | `salon:${SalonCacheChannel}` => {
    if (channel === undefined) return "salon";
    if (channel !== "folios" && channel !== "notes" && channel !== "threads") {
      throw new TypeError("Invalid salon cache channel");
    }
    return `salon:${channel}`;
  },
  lab: () => "lab" as const,
  legacyRedirects: () => "legacy-redirects" as const,
  work: scope("work"),
  author: scope("author"),
  user: scope("user"),
  event: scope("event"),
  reviews: scope("reviews"),
  reading: scope("reading"),
});

export const CACHE_TAGS = cacheTag;

export function cacheLifeForTag(tag: CacheTag): CacheLife {
  if (owns(fixedLife, tag)) return fixedLife[tag];
  const prefix = tag.slice(0, tag.indexOf(":"));
  if (!isCacheTag(tag) || !owns(scopedLife, prefix)) throw new TypeError("Unknown cache tag");
  return scopedLife[prefix];
}
