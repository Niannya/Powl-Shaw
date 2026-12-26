import type { ShelfBook } from "@/ports/types";

export const FILTERS = [
  ["all", "全部"],
  ["reading", "在读"],
  ["coreading", "共读"],
  ["finished", "已读完"],
] as const;
export const SORT_KEYS = ["recent", "added", "title", "progress"] as const;
export const VIEW_MODES = ["grid", "large", "list"] as const;
export type IntentFilter = string; // A built-in filter or a group ID.
export type SortKey = (typeof SORT_KEYS)[number];
export type ViewMode = (typeof VIEW_MODES)[number];

export interface ShelfPreferences {
  viewMode: ViewMode;
  sortBy: SortKey;
  filter: IntentFilter;
}

const PREFERENCE_KEY = "powlshaw.bookshelf.v1";
const defaults: ShelfPreferences = { viewMode: "grid", sortBy: "recent", filter: "all" };

export function isCoreFilter(filter: string) {
  return FILTERS.some(([key]) => key === filter);
}

export function loadShelfPreferences(): ShelfPreferences {
  try {
    const raw = localStorage.getItem(PREFERENCE_KEY);
    if (!raw) return defaults;
    const { viewMode, sortBy, filter } = JSON.parse(raw);
    if (!VIEW_MODES.includes(viewMode) || !SORT_KEYS.includes(sortBy) || !isCoreFilter(filter)) {
      return defaults;
    }
    return { viewMode, sortBy, filter };
  } catch {
    return defaults;
  }
}

export function saveShelfPreferences({ viewMode, sortBy, filter }: ShelfPreferences) {
  try {
    localStorage.setItem(
      PREFERENCE_KEY,
      JSON.stringify({ viewMode, sortBy, filter: isCoreFilter(filter) ? filter : "all" }),
    );
  } catch {
    // Storage may be unavailable. The current shelf still uses the chosen layout.
  }
}

export function authorIsKnown(book: ShelfBook) {
  const author = book.author.trim();
  return Boolean(author) && author !== "未知作者" && author !== "Unknown author";
}

export function formatBookLabel(book: ShelfBook) {
  return book.format === "COREADING" ? "共读" : book.format;
}

export function formatBookSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function progressLabel(book: ShelfBook) {
  if (book.isFinished) return "已读完";
  if (book.progressPercent > 0) return `${Math.round(book.progressPercent)}%`;
  return "未读";
}

export interface ShelfFacets {
  readonly author: string;
  readonly format: string;
}

function facetOptions(counts: Map<string, number>, selected: string) {
  if (selected && !counts.has(selected)) counts.set(selected, 0);
  return Array.from(counts, ([label, count]) => ({ label, count })).sort((a, b) =>
    a.label.localeCompare(b.label, "zh-CN"),
  );
}

export function buildShelfResults(
  books: readonly ShelfBook[],
  filter: IntentFilter,
  searchQuery: string,
  sortBy: SortKey,
  facets?: ShelfFacets,
) {
  const query = searchQuery.trim().toLowerCase();
  const group = !isCoreFilter(filter);
  const authors = new Map<string, number>();
  const formats = new Map<string, number>();
  const matches = books.filter((book) => {
    if (book.coReadingTakenDown) return false;
    if (filter === "reading" && (book.isFinished || !(book.progressPercent > 0))) return false;
    if (filter === "coreading" && book.origin !== "coreading") return false;
    if (filter === "finished" && !book.isFinished) return false;
    if (group && !book.groupIds.includes(filter)) return false;
    if (
      query &&
      ![book.title, book.author, book.description ?? ""].some((value) =>
        value.toLowerCase().includes(query),
      )
    ) {
      return false;
    }
    if (!facets) return true;

    // Count alternatives under the opposite facet, before sorting or paging.
    const author = authorIsKnown(book) ? book.author.trim() : "作者不详";
    const format = formatBookLabel(book);
    const authorMatches = !facets.author || facets.author === author;
    const formatMatches = !facets.format || facets.format === format;
    if (formatMatches) authors.set(author, (authors.get(author) ?? 0) + 1);
    if (authorMatches) formats.set(format, (formats.get(format) ?? 0) + 1);
    return authorMatches && formatMatches;
  });

  matches.sort((a, b) => {
    if (sortBy === "recent") {
      return (b.lastOpenedAt ?? b.importedAt).localeCompare(a.lastOpenedAt ?? a.importedAt);
    }
    if (sortBy === "added") return b.importedAt.localeCompare(a.importedAt);
    if (sortBy === "progress") return b.progressPercent - a.progressPercent;
    return a.title.localeCompare(b.title, "zh-CN");
  });
  return {
    matches,
    authors: facetOptions(authors, facets?.author ?? ""),
    formats: facetOptions(formats, facets?.format ?? ""),
  };
}

export function filterAndSortBooks(
  books: readonly ShelfBook[],
  filter: IntentFilter,
  searchQuery: string,
  sortBy: SortKey,
  facets?: ShelfFacets,
) {
  return buildShelfResults(books, filter, searchQuery, sortBy, facets).matches;
}

export function pruneSelection(
  selectedIds: ReadonlySet<string>,
  visibleBooks: readonly ShelfBook[],
) {
  const visibleIds = new Set(visibleBooks.map((book) => book.id));
  return new Set([...selectedIds].filter((id) => visibleIds.has(id)));
}

export function areAllVisibleSelected(
  visibleBooks: readonly ShelfBook[],
  selectedIds: ReadonlySet<string>,
) {
  return visibleBooks.length > 0 && visibleBooks.every((book) => selectedIds.has(book.id));
}
