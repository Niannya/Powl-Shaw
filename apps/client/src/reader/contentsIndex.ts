import type { ReaderChapter } from "@/ports/types";

type ContentsBook = {
  id: string;
  completedChapterKeys?: Iterable<string> | null;
};

type ContentsBookmark = {
  bookId: string;
  chapterKey?: string | null;
};

export function buildContentsIndex<Bookmark extends ContentsBookmark>(
  book: ContentsBook,
  chapters: readonly ReaderChapter[],
  bookmarks: readonly Bookmark[],
) {
  const chapterKeys = new Set(chapters.map((chapter) => chapter.key));
  const completed = new Set<string>();
  const bookBookmarks = bookmarks.filter((bookmark) => bookmark.bookId === book.id);
  const bookmarkCounts = new Map<string, number>();
  for (const key of book.completedChapterKeys ?? []) {
    if (key && chapterKeys.has(key)) completed.add(key);
  }
  for (const { chapterKey } of bookBookmarks) {
    if (!chapterKey || !chapterKeys.has(chapterKey)) continue;
    bookmarkCounts.set(chapterKey, (bookmarkCounts.get(chapterKey) ?? 0) + 1);
  }
  return { completed, bookmarkCounts, bookmarks: bookBookmarks };
}

/** Keep book order and the original identities. Window offsets are never chapter indices. */
export function filterContents(
  chapters: readonly ReaderChapter[],
  bookmarkCounts: ReadonlyMap<string, number>,
  query: string,
  bookmarkedOnly: boolean,
) {
  const term = query.trim().toLowerCase();
  if (!term && !bookmarkedOnly) return chapters;
  return chapters.filter(
    (chapter) =>
      (!bookmarkedOnly || bookmarkCounts.has(chapter.key)) &&
      (!term || chapter.title.toLowerCase().includes(term)),
  );
}

export const chapterWindowSize = 80;

export function initialChapterWindow(
  chapters: readonly ReaderChapter[],
  currentKey: string,
  reverse: boolean,
) {
  const active = chapters.findIndex((chapter) => chapter.key === currentKey);
  const lastStart = Math.max(0, chapters.length - chapterWindowSize);
  const start =
    active === -1
      ? reverse
        ? lastStart
        : 0
      : Math.max(0, Math.min(active - chapterWindowSize / 2, lastStart));
  return {
    start,
    end: Math.min(start + chapterWindowSize, chapters.length),
    focus: null as number | null,
  };
}
