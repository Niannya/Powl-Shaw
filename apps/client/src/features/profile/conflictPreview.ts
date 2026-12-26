import type { SyncConflictItem } from "@/ports/types";

// Some conflicts supply table names here. Never use the original label as copy.
const noteLabel = "划线与笔记";
const summaries = {
  书签: "书签位置发生变化",
  书架分组: "书架分组信息发生变化",
  书籍分组: "书籍所属分组发生变化",
  阅读进度: "阅读位置发生变化",
  章节进度: "章节完成状态发生变化",
  阅读统计: "阅读时长发生变化",
  阅读设置: "阅读设置发生变化",
  单书阅读设置: "这本书的阅读设置发生变化",
  书籍信息: "书籍信息发生变化",
  书架记录: "书架中的书籍信息发生变化",
  阅读记录: "阅读记录发生变化",
} as const;

function recordLabel(label: string): keyof typeof summaries | typeof noteLabel {
  const value = label.trim().toLowerCase();
  if (
    /^(marks?|highlights?|notes?|memos?|annotations?|备忘录|划线与笔记|笔记|批注|划线|书摘|标注|高亮)$/.test(
      value,
    )
  )
    return noteLabel;
  if (/^(bookmarks?|书签)$/.test(value)) return "书签";
  if (/^(shelves|shelf|groups?|folders?|分组|书架|书架分组)$/.test(value)) return "书架分组";
  if (/^(shelf_books|书籍分组)$/.test(value)) return "书籍分组";
  if (/^(reading_progress|progress|position|locator|阅读进度|阅读位置)$/.test(value))
    return "阅读进度";
  if (/^(chapter_completions|chapters?|章节进度)$/.test(value)) return "章节进度";
  if (/^(reading_sessions|stats?|sessions?|duration|reading_time|阅读统计|阅读时长)$/.test(value))
    return "阅读统计";
  if (/^(book_settings?|booksettings?|book_preferences|单书阅读设置|书籍设置)$/.test(value))
    return "单书阅读设置";
  if (/^(preferences?|settings?|阅读偏好|阅读设置)$/.test(value)) return "阅读设置";
  if (/^(book_metadata_overrides|metadata|书籍信息)$/.test(value)) return "书籍信息";
  if (/^(local_books|books?|书籍|书目|书架记录)$/.test(value)) return "书架记录";
  return "阅读记录";
}

// The old journal can send a whole row instead of a display summary. Never
// render that row, its SQL, or nested serialized fields as a fallback.
const unavailable = "此版本暂时无法预览";
const sql =
  /(?:^\s*select\s+(?:\*|\d|[a-z_]+\()|\bselect\b[^;]*?\bfrom\b|\b(?:insert\s+(?:or\s+\w+\s+)?into|replace\s+into|delete\s+from|update\s+\S+\s+set|(?:create|drop|alter)\s+(?:table|index|view|trigger)|pragma|sqlite_(?:error|master))\b)/i;

function readable(value: unknown, max = 240) {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (
    !text ||
    text.length > 65536 ||
    sql.test(text) ||
    /[\u202a-\u202e\u2066-\u2069]|\bBearer\s+|\{\s*\\?"|\\?"\s*:\s*|^\s*\[\s*(?:\{|\[|")/iu.test(
      text,
    )
  )
    return "";
  // JSON.parse also accepts numbers. Only containers can be serialized rows.
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      JSON.parse(text);
      return "";
    } catch {
      // Keep prose such as [黑幕], array indexing, and ordinary code blocks.
    }
  }
  return text.length > max ? text.slice(0, max) + "…" : text;
}

function parseRow(text: string): Record<string, unknown> | undefined {
  if (text.length > 64 * 1024 || !text.trimStart().startsWith("{")) return;
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // An incomplete record must not fall through to a raw text preview.
  }
}

type SideSummary = {
  readonly kind?: string;
  readonly summary?: string;
  readonly deleted?: boolean;
};
type Conflict = Omit<SyncConflictItem, "localText" | "remoteText"> & {
  readonly kind?: string;
  readonly localText?: string;
  readonly remoteText?: string;
  readonly localSummary?: string | SideSummary;
  readonly remoteSummary?: string | SideSummary;
  readonly localDeleted?: boolean;
  readonly remoteDeleted?: boolean;
};

function preview(
  text: unknown,
  label: ReturnType<typeof recordLabel>,
  sourceLabel: string,
  summary: string | SideSummary | undefined,
  deleted: boolean | undefined,
) {
  if (deleted || (typeof summary === "object" && summary?.deleted)) return "此记录已删除";
  const display = typeof summary === "string" ? summary : summary?.summary;
  const fallback = label === noteLabel ? "划线或笔记内容发生变化" : summaries[label];
  if (display !== undefined) return readable(display) || fallback;
  const raw = typeof text === "string" ? text : "";
  const row = parseRow(raw);
  if (raw.trim() === "该记录已被移除") return "该记录已被移除";
  if (raw.trim() === "此记录已删除" || row?.deleted_at || row?.deletedAt || row?.deleted === true)
    return "此记录已删除";
  if (label !== noteLabel) {
    if (label === "阅读进度" && row) {
      const progress = row.progress ?? row.fraction;
      if (typeof progress === "number" && progress >= 0 && progress <= 1)
        return "已读 " + Math.round(progress * 1000) / 10 + "%";
    }
    if (label === "阅读统计" && row) {
      const seconds = row.reading_seconds ?? row.duration_seconds ?? row.seconds;
      if (typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds >= 0)
        return "阅读 " + Math.floor(seconds / 60) + " 分 " + (seconds % 60) + " 秒";
    }
    return fallback;
  }
  if (!row) {
    const plain = raw.trim();
    if (!plain) return "（空白）";
    if (
      plain === sourceLabel ||
      /^(?:local_books|shelf_books|reading_progress|book_settings|book_metadata_overrides|chapter_completions|reading_sessions)$/i.test(
        plain,
      )
    )
      return unavailable;
    return readable(plain) || unavailable;
  }
  // Only display reader-facing fields. Identifiers, paths and nested data stay private.
  const title = readable(row.book_title ?? row.bookTitle ?? row.title, 80);
  const chapter = readable(row.chapter_title ?? row.chapterTitle, 80);
  const quote = readable(row.exact ?? row.quote);
  const note = readable(row.note ?? row.memo);
  const lines = [title && "《" + title + "》", chapter, quote && "「" + quote + "」", note];
  return lines.filter(Boolean).join("\n") || unavailable;
}

export function normalizeSyncTime(value: string | number | null) {
  const raw = value == null ? "" : String(value).trim();
  if (!raw) return null;
  const date = /^-?\d+$/.test(raw) ? new Date(Number(raw)) : new Date(raw);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function conflictPreview(item: Conflict) {
  const sourceLabel = typeof item.entityLabel === "string" ? item.entityLabel : "";
  const kind =
    item.kind ??
    (typeof item.localSummary === "object" ? item.localSummary?.kind : undefined) ??
    (typeof item.remoteSummary === "object" ? item.remoteSummary?.kind : undefined);
  const label = recordLabel(typeof kind === "string" && kind.trim() ? kind : sourceLabel);
  const title = label === noteLabel ? readable(item.bookTitle, 80) : "";
  const local = preview(item.localText, label, sourceLabel, item.localSummary, item.localDeleted);
  const remote = preview(
    item.remoteText,
    label,
    sourceLabel,
    item.remoteSummary,
    item.remoteDeleted,
  );
  // Only note conflicts support replacing one version with the other.
  const copyOnly = label !== noteLabel;
  return {
    title: title && title !== sourceLabel ? title : label,
    label,
    local,
    remote,
    copyOnly,
  };
}
