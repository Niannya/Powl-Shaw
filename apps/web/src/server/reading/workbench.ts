/**
 * P5.2/P5.3 — composite read model for `/reading/[slug]/[chapter]` (`07 §3.3`).
 *
 * This is a per-viewer payload: it embeds bubble bodies and the enrollment
 * frontier, so its route answers with `no-store` and never enters a public cache.
 */
import type { MarginBubbleViewDto, ReadingWorkbenchDto } from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { listMarginBubbles } from "./bubble-queries.ts";
import { findEnrollment, findReadingBookBySlug, loadChapterAccess } from "./permissions.ts";
import { listReadingChapterShells, loadReadingToc } from "./queries.ts";

export type WorkbenchDenial = "not_found" | "login_required" | "not_enrolled" | "invalid_input";

export type WorkbenchResult =
  | { readonly ok: true; readonly workbench: ReadingWorkbenchDto }
  | { readonly ok: false; readonly reason: WorkbenchDenial };

function coReaderOptions(
  bubbles: readonly (MarginBubbleViewDto & { readonly readerKey?: string })[],
) {
  const readers = new Map<string, { readerKey: string; displayName: string; count: number }>();
  for (const { readerKey, displayName } of bubbles) {
    if (!readerKey) continue;
    const reader = readers.get(readerKey);
    if (reader) reader.count++;
    else readers.set(readerKey, { readerKey, displayName, count: 1 });
  }
  return [...readers.values()].sort(
    (a, b) =>
      b.count - a.count ||
      a.displayName.localeCompare(b.displayName) ||
      a.readerKey.localeCompare(b.readerKey),
  );
}

export async function loadReadingWorkbench(
  client: LibsqlClient,
  actorId: string,
  bookSlug: string,
  chapterIndex: number | null,
): Promise<WorkbenchResult> {
  const candidate = await findReadingBookBySlug(client, bookSlug);
  if (!candidate || candidate.status === "taken_down") return { ok: false, reason: "not_found" };

  const shells = await listReadingChapterShells(client, candidate.id);
  // Body-free retired chapters remain reachable by a historical link or the TOC,
  // but do not extend the current edition's sequential reading range.
  const currentShells =
    candidate.total_chapters > 0
      ? shells.filter((shell) => shell.chapterIndex <= candidate.total_chapters)
      : shells;
  const firstIndex = currentShells[0]?.chapterIndex ?? 1;
  const lastIndex = currentShells.at(-1)?.chapterIndex ?? firstIndex;
  const initialEnrollment =
    chapterIndex === null ? await findEnrollment(client, candidate.id, actorId) : null;
  const requested =
    chapterIndex ??
    initialEnrollment?.current_chapter_index ??
    initialEnrollment?.last_chapter_index;
  const historical =
    chapterIndex !== null &&
    chapterIndex > lastIndex &&
    shells.some((shell) => shell.chapterIndex === chapterIndex);
  const resolved = historical
    ? chapterIndex
    : Math.min(Math.max(requested ?? firstIndex, firstIndex), lastIndex);
  const lookup = await loadChapterAccess(client, candidate.id, actorId, resolved);
  if (!lookup.ok) {
    const { reason } = lookup;
    return {
      ok: false,
      reason: reason === "taken_down" || reason === "forbidden" ? "not_found" : reason,
    };
  }
  const { access, chapter } = lookup;
  const { book, enrollment } = access;

  const [tocChapters, bubbleResult] = await Promise.all([
    loadReadingToc(client, book, enrollment),
    listMarginBubbles(client, actorId, { bookSlug: book.slug, chapterIndex: resolved }),
  ]);
  if (!bubbleResult.ok) {
    return {
      ok: false,
      reason: bubbleResult.code === "taken_down" ? "not_found" : bubbleResult.code,
    };
  }
  const bubbles = bubbleResult.bubbles;

  const navigation = historical ? shells : currentShells;
  const position = navigation.findIndex((shell) => shell.chapterIndex === resolved);
  const prevChapterIndex = position > 0 ? (navigation[position - 1]?.chapterIndex ?? null) : null;
  const nextChapterIndex = position >= 0 ? (navigation[position + 1]?.chapterIndex ?? null) : null;

  return {
    ok: true,
    workbench: {
      book: {
        slug: book.slug,
        title: book.title,
        bookAuthor: book.book_author,
        accessMode: book.access_mode,
        totalChapters: book.total_chapters,
      },
      viewerEnrollment: {
        isEnrolled: enrollment !== null,
        ...(enrollment && { readingSeconds: enrollment.reading_seconds ?? 0 }),
        canWriteBubbles: access.canWriteBubbles,
        lastChapterIndex: enrollment?.last_chapter_index ?? 0,
        lastScrollParagraph: enrollment?.last_scroll_paragraph ?? 0,
        currentChapterIndex:
          enrollment?.current_chapter_index ?? enrollment?.last_chapter_index ?? 0,
        currentScrollParagraph:
          enrollment?.current_scroll_paragraph ?? enrollment?.last_scroll_paragraph ?? 0,
        currentScrollRatio: enrollment?.current_scroll_ratio ?? 0,
        lastReadAt: enrollment?.last_read_at ?? enrollment?.updated_at ?? "",
        completedChapterIndices: access.completedChapterIndices,
        spoilerLockEnabled: access.spoilerLockEnabled,
      },
      tocChapters,
      currentChapter: {
        chapterIndex: chapter.chapter_index,
        title: chapter.title,
        sanitizedHtml: chapter.sanitized_html,
        wordCount: chapter.word_count,
        prevChapterIndex,
        nextChapterIndex,
        isFinalChapter: !historical && chapter.chapter_index >= lastIndex,
      },
      bubbles,
      coReaderOptions: coReaderOptions(bubbles),
    },
  };
}
