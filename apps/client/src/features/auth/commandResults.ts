import type { ReaderHighlightMark, SearchHit, ShelfBook } from "../../ports/types";

export type PaletteSectionId = "chapters" | "books" | "notes" | "fullText" | "commands";

export interface PaletteCommand {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly keywords?: readonly string[];
  readonly onSelect?: () => void;
  readonly action?: () => void;
}

export interface PaletteChapter {
  readonly index: number;
  readonly key?: string;
  readonly title: string;
  readonly bookId?: string;
}

export interface PaletteResult {
  readonly expand?: boolean;
  readonly firstHiddenId?: string;
  readonly id: string;
  readonly section: PaletteSectionId;
  readonly label: string;
  readonly detail?: string;
  readonly book?: ShelfBook;
  readonly chapter?: PaletteChapter;
  readonly mark?: ReaderHighlightMark;
  readonly hit?: SearchHit;
  readonly command?: PaletteCommand;
}

export interface PaletteSection {
  readonly id: PaletteSectionId;
  readonly title: string;
  readonly items: readonly PaletteResult[];
  readonly hasMore: boolean;
  readonly hiddenCount?: number;
}

export interface ContextualCommandContext {
  readonly comic?: boolean;
  readonly isDark?: boolean;
  readonly onToggleTheme?: () => void;
  readonly onChangePaper?: () => void;
  readonly onOpenReading?: () => void;
  readonly onOpenHome?: () => void;
  readonly onOpenProfile?: () => void;
}

const SECTION_TITLES: Record<PaletteSectionId, string> = {
  chapters: "本书章节",
  books: "书架书名与作者",
  notes: "我的笔记与划线",
  fullText: "跨书全文搜索",
  commands: "快捷操作",
};

function matches(needle: string, values: readonly (string | undefined)[]) {
  if (!needle) return true;
  const lower = needle.toLocaleLowerCase();
  return values.some((value) => value?.toLocaleLowerCase().includes(lower));
}

export function createContextualCommands(
  context: ContextualCommandContext = {},
): readonly PaletteCommand[] {
  const commands: PaletteCommand[] = [];
  commands.push({
    id: "toggle-theme",
    label: context.isDark ? "切换到日间" : "切换到夜间",
    description: "切换界面明暗",
    keywords: ["主题", "夜间", "日间", "dark", "light"],
    ...(context.onToggleTheme ? { onSelect: context.onToggleTheme } : {}),
  });
  commands.push({
    id: "change-paper",
    label: context.comic ? "漫画显示设置" : "更换阅读纸色",
    description: context.comic ? "阅读方向与翻页" : "排版与纸色",
    keywords: context.comic
      ? ["漫画", "显示", "方向", "翻页", "排版", "纸色"]
      : ["纸色", "背景", "排版"],
    ...(context.onChangePaper ? { onSelect: context.onChangePaper } : {}),
  });
  commands.push({
    id: "open-reading",
    label: "打开共读",
    keywords: ["共读", "阅读"],
    ...(context.onOpenReading ? { onSelect: context.onOpenReading } : {}),
  });
  commands.push({
    id: "open-home",
    label: "打开破晓",
    keywords: ["破晓", "powlshaw", "首页", "home"],
    ...(context.onOpenHome ? { onSelect: context.onOpenHome } : {}),
  });
  commands.push({
    id: "open-profile",
    label: "打开我的",
    keywords: ["我的", "个人", "profile"],
    ...(context.onOpenProfile ? { onSelect: context.onOpenProfile } : {}),
  });
  return commands;
}

export interface BuildPaletteSectionsInput {
  readonly query: string;
  readonly books?: readonly ShelfBook[];
  readonly activeChapters?: readonly PaletteChapter[];
  readonly marks?: readonly ReaderHighlightMark[];
  readonly hits?: readonly SearchHit[];
  readonly commands?: readonly PaletteCommand[];
  readonly currentBookId?: string;
  readonly limit?: number;
  readonly expandedSections?: ReadonlySet<PaletteSectionId>;
  readonly includeExpandOptions?: boolean;
}

function capped<T>(items: readonly T[], limit: number) {
  const visible = items.slice(0, limit);
  const hiddenCount = items.length - visible.length;
  return { items: visible, hasMore: hiddenCount > 0, hiddenCount };
}

export function buildPaletteSections(input: BuildPaletteSectionsInput): readonly PaletteSection[] {
  const needle = input.query.trim();
  const limit = Math.max(1, input.limit ?? 4);
  const commands = input.commands ?? createContextualCommands();
  const expandedSections = input.expandedSections ?? new Set<PaletteSectionId>();
  if (!needle) {
    return [
      {
        id: "commands",
        title: SECTION_TITLES.commands,
        items: commands.map((command) => ({
          id: `command:${command.id}`,
          section: "commands" as const,
          label: command.label,
          ...(command.description ? { detail: command.description } : {}),
          command,
        })),
        hasMore: false,
      },
    ];
  }

  const chapters = (input.activeChapters ?? [])
    .filter((chapter) => matches(needle, [chapter.title, chapter.key, String(chapter.index)]))
    .map((chapter) => ({
      id: `chapter:${chapter.bookId ?? input.currentBookId ?? "current"}:${chapter.index}`,
      section: "chapters" as const,
      label: chapter.title,
      detail: `第 ${chapter.index + 1} 章`,
      chapter,
    }));
  const books = (input.books ?? [])
    .filter((book) => matches(needle, [book.title, book.author]))
    .map((book) => ({
      id: `book:${book.id}`,
      section: "books" as const,
      label: book.title,
      ...(book.author ? { detail: book.author } : {}),
      book,
    }));
  const notes = (input.marks ?? [])
    .filter((mark) => !input.currentBookId || mark.bookId === input.currentBookId)
    .filter((mark) =>
      matches(needle, [mark.bookTitle, mark.bookAuthor, mark.chapterTitle, mark.note, mark.exact]),
    )
    .map((mark) => ({
      id: `note:${mark.partition ?? "legacy"}:${mark.id}`,
      section: "notes" as const,
      label: mark.exact || mark.note || mark.chapterTitle,
      detail: [
        mark.bookTitle,
        mark.chapterTitle,
        mark.anchorState === "detached"
          ? "原书已移除"
          : mark.anchorState === "needs_relocation"
            ? "原文位置已变化"
            : "",
      ]
        .filter(Boolean)
        .join(" · "),
      mark,
    }));
  const fullText = (input.hits ?? []).map((hit, index) => ({
    id: `fullText:${hit.bookId}:${hit.chapterIndex}:${hit.paragraphIndex}:${index}`,
    section: "fullText" as const,
    label: hit.snippet,
    detail: `${hit.bookTitle} · ${hit.chapterTitle}`,
    hit,
  }));
  const matchingCommands = commands
    .filter((command) =>
      matches(needle, [command.label, command.description, ...(command.keywords ?? [])]),
    )
    .map((command) => ({
      id: `command:${command.id}`,
      section: "commands" as const,
      label: command.label,
      ...(command.description ? { detail: command.description } : {}),
      command,
    }));

  return [
    ["chapters", chapters],
    ["books", books],
    ["notes", notes],
    ["fullText", fullText],
    ["commands", matchingCommands],
  ]
    .map(([id, items]) => ({
      id: id as PaletteSectionId,
      items: items as PaletteResult[],
    }))
    .filter(({ items }) => items.length > 0)
    .map(({ id, items }) => {
      const section = capped(items, expandedSections.has(id) ? Number.MAX_SAFE_INTEGER : limit);
      const firstHidden = items[section.items.length];
      if (firstHidden && input.includeExpandOptions) {
        section.items.push({
          id: `expand:${id}`,
          section: id,
          label: `展开更多 · ${SECTION_TITLES[id]}`,
          expand: true,
          firstHiddenId: firstHidden.id,
        });
      }
      return { id, title: SECTION_TITLES[id], ...section };
    });
}

export function flattenPaletteSections(sections: readonly PaletteSection[]) {
  return sections.flatMap((section) => section.items);
}

export function canOpenNoteLocation(mark: Pick<ReaderHighlightMark, "anchorState">) {
  return mark.anchorState !== "detached";
}

export interface SearchSequenceGuard {
  begin(): number;
  isCurrent(sequence: number): boolean;
}

export function createSearchSequenceGuard(): SearchSequenceGuard {
  let latest = 0;
  return {
    begin() {
      latest += 1;
      return latest;
    },
    isCurrent(sequence) {
      return sequence === latest;
    },
  };
}

export async function runLatestSearch<T>(
  query: string,
  search: (query: string) => Promise<T>,
  guard: SearchSequenceGuard,
): Promise<T | null> {
  const sequence = guard.begin();
  const result = await search(query);
  return guard.isCurrent(sequence) ? result : null;
}
