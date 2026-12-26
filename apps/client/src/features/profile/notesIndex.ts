import type { ReaderHighlightMark } from "@/ports/types";

export type NoteKind = "all" | "noted" | "highlight";

const REMOVED = "原书已移除";

// A shared filter for unassigned notes is safe. It is never a book identity.
function bookKey(mark: ReaderHighlightMark) {
  return mark.bookId?.trim() ? JSON.stringify([mark.partition, mark.bookId]) : null;
}

function hasText(mark: ReaderHighlightMark) {
  return Boolean(mark.note?.trim() || mark.exact?.trim());
}

export function indexNotes(source: readonly ReaderHighlightMark[]) {
  const marks = source.filter(hasText);
  const books = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const mark of marks) {
    const key = bookKey(mark);
    if (books.has(key ?? REMOVED)) continue;
    const label = key ? [mark.bookTitle, mark.bookAuthor].filter(Boolean).join(" · ") : REMOVED;
    const title = label || "未命名书籍";
    books.set(key ?? REMOVED, title);
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  // Distinguish identical labels in the picker without displaying internal identifiers.
  const seen = new Map<string, number>();
  for (const [key, title] of books) {
    if (counts.get(title) === 1) continue;
    const ordinal = (seen.get(title) ?? 0) + 1;
    seen.set(title, ordinal);
    books.set(key, `${title}（${ordinal}）`);
  }
  return { marks, books };
}

function searchText(text: string) {
  // Lowercasing U+0130 normally adds a combining dot and shifts later UTF-16 offsets.
  return text.replaceAll("\u0130", "i").toLowerCase();
}

export function noteSearch(query: string) {
  const needle = searchText(query.trim());
  return {
    matches: (value?: string | null) => !needle || searchText(value ?? "").includes(needle),
    split(value: string) {
      if (!needle) return [{ text: value, matched: false }];
      const text = searchText(value);
      const parts = [];
      let start = 0;
      let hit = text.indexOf(needle);
      while (hit !== -1) {
        if (hit > start) parts.push({ text: value.slice(start, hit), matched: false });
        start = hit + needle.length;
        parts.push({ text: value.slice(hit, start), matched: true });
        hit = text.indexOf(needle, start);
      }
      if (start < value.length) parts.push({ text: value.slice(start), matched: false });
      return parts;
    },
  };
}

type NoteFilters = {
  book: string;
  color: ReaderHighlightMark["color"] | "all";
  kind: NoteKind;
  search: ReturnType<typeof noteSearch>;
};

export function filterNotes(
  marks: readonly ReaderHighlightMark[],
  { book, color, kind, search }: NoteFilters,
) {
  return marks.filter((mark) => {
    if (book && (bookKey(mark) ?? REMOVED) !== book) return false;
    if (color !== "all" && mark.color !== color) return false;
    if (kind === "noted" && !mark.note?.trim()) return false;
    if (kind === "highlight" && (mark.note?.trim() || !mark.exact?.trim())) return false;
    return [mark.bookTitle, mark.bookAuthor, mark.chapterTitle, mark.note, mark.exact].some(
      search.matches,
    );
  });
}

function groupNotes<Key>(
  marks: readonly ReaderHighlightMark[],
  keyOf: (mark: ReaderHighlightMark, index: number) => Key,
) {
  const groups = new Map<Key, [ReaderHighlightMark, ...ReaderHighlightMark[]]>();
  marks.forEach((mark, index) => {
    const key = keyOf(mark, index);
    const group = groups.get(key);
    if (group) group.push(mark);
    else groups.set(key, [mark]);
  });
  return groups.values();
}

function literalLine(text: string) {
  return text
    .replace(/[\\`*_[\]{}()#+.!|~:/=$^-]/g, "\\$&")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("@", "&#64;")
    .replace(/^ +| {2,}/g, (spaces) => "&nbsp;".repeat(spaces.length))
    .replaceAll("\t", "&emsp;");
}

function heading(text: string) {
  return literalLine(text.replace(/[\r\n]+/g, " "));
}

function markdownBlock(text: string, prefix = "") {
  const lines = text.split(/\r\n?|\n/);
  return lines
    .map((line, index) => {
      if (!line.trim()) return "";
      const hardBreak = lines[index + 1]?.trim() ? "  " : "";
      return prefix + literalLine(line) + hardBreak;
    })
    .join("\n");
}

export function notesMarkdown(marks: readonly ReaderHighlightMark[]) {
  const lines = ["# PowlShaw 读书笔记", ""];
  // Numeric row keys cannot collide with partitioned book keys (strings).
  const books = groupNotes(marks.filter(hasText), (mark, index) => bookKey(mark) ?? index);
  for (const book of books) {
    const first = book[0];
    const title = first.bookTitle ? `《${first.bookTitle}》` : "";
    const label = [bookKey(first) ? "" : REMOVED, title, first.bookAuthor].filter(Boolean);
    lines.push(`## ${heading(label.join(" · ") || "未命名书籍")}`, "");

    // Only sort fresh groups, leaving the sheet and the original marks untouched.
    book.sort((a, b) => (a.chapterIndex ?? 0) - (b.chapterIndex ?? 0));
    const chapters = groupNotes(book, (mark) => mark.chapterKey || mark.chapterIndex);
    for (const chapter of chapters) {
      lines.push(`### ${heading(chapter[0].chapterTitle || "未命名章节")}`, "");
      chapter.sort(
        (a, b) =>
          (a.paragraphIndex ?? 0) - (b.paragraphIndex ?? 0) ||
          (a.startUtf16 ?? 0) - (b.startUtf16 ?? 0),
      );
      for (const mark of chapter) {
        if (mark.exact?.trim()) lines.push(markdownBlock(mark.exact, "> "), "");
        if (mark.note?.trim()) lines.push("**我的笔记**", "", markdownBlock(mark.note), "");
      }
    }
  }
  return lines.join("\n");
}
