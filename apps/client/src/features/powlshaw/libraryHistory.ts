import type { LibraryWorkContent } from "@/ports/types";

export type WorkTarget = { slug: string; title: string; chapterSlug?: string | undefined };
export type ReadingPlace = { chapterSlug?: string | null; scrollRatio: number; updatedAt: number };
const recentKey = "powlshaw.library.recent.v1";
const key = (slug: string) => "powlshaw.library.position.v2." + slug;
function read(key: string) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* The current session still works with storage disabled. */
  }
}
function legacyPlaces(): { slug: string; position?: number }[] {
  const values = read(recentKey);
  return Array.isArray(values)
    ? values.filter((item) => typeof item?.slug === "string").slice(0, 5)
    : [];
}
export function readRecent() {
  return legacyPlaces().map((item) => item.slug);
}
export function recordRecent(slug: string, recent: readonly string[]) {
  const next = [slug, ...recent.filter((value) => value !== slug)].slice(0, 5);
  const previous = legacyPlaces();
  store(
    recentKey,
    next.map((value) => previous.find((item) => item.slug === value) ?? { slug: value }),
  );
  return next;
}
export function readPlace(slug: string): ReadingPlace {
  const place = read(key(slug));
  if (
    Number.isFinite(place?.scrollRatio) &&
    place.scrollRatio >= 0 &&
    place.scrollRatio <= 1 &&
    (place.chapterSlug == null || typeof place.chapterSlug === "string")
  )
    return place;
  const ratio = legacyPlaces().find((item) => item.slug === slug)?.position;
  return { scrollRatio: ratio && ratio > 0 && ratio <= 1 ? ratio : 0, updatedAt: 0 };
}
export function chapterOf(work: LibraryWorkContent) {
  return (
    work.currentChapter?.slug ||
    work.chapterSlug ||
    work.toc.find((item) => item.isCurrent)?.slug ||
    null
  );
}
export function savePlace(work: LibraryWorkContent, scrollRatio: number) {
  store(key(work.slug), { chapterSlug: chapterOf(work), scrollRatio, updatedAt: Date.now() });
}
