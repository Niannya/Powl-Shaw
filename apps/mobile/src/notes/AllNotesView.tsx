/*
 * Refactoring UI Step 1-3 Constraint Brief (AllNotesView):
 * - Content Ranking: Primary = Cross-book personal highlights, notes & book memos (frameless 2px color left-silk cards) | Secondary = Search & book filter + pending conflict/outbox banner slot
 * - Copy (`design.md §2`): `全部笔记`, `待重新定位`, `联网后发布`, `查看保留的笔记`
 */
import { useMemo, useState } from "react";
import { Icon, Stamp } from "@/components/primitives";
import type { HighlightColor } from "@/lib/mobile-tokens";

export interface NoteListItem {
  readonly id: string;
  readonly bookId: string | null;
  readonly bookTitle: string;
  readonly chapterIndex: number;
  readonly paragraphIndex: number;
  readonly quote: string | null;
  readonly note: string;
  readonly color: HighlightColor;
  readonly anchorState: "anchored" | "needs_relocation" | "detached";
  readonly updatedAt: number;
}

export function AllNotesView({
  notes,
  conflictCount = 0,
  offlineSalonOutboxCount = 0,
  onOpenConflictMerge,
  onOpenOutbox,
  onJumpToNote,
  onDeleteNote,
  onClose,
}: Readonly<{
  notes: readonly NoteListItem[];
  conflictCount?: number;
  offlineSalonOutboxCount?: number;
  onOpenConflictMerge?: () => void;
  onOpenOutbox?: () => void;
  onJumpToNote: (note: NoteListItem) => void;
  onDeleteNote: (noteId: string) => void;
  onClose: () => void;
}>) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "with-note" | "relocate" | "detached">("all");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes.filter((n) => {
      if (filter === "with-note" && !n.note.trim()) return false;
      if (filter === "relocate" && n.anchorState !== "needs_relocation") return false;
      if (filter === "detached" && n.anchorState !== "detached") return false;
      if (!q) return true;
      return (
        n.bookTitle.toLowerCase().includes(q) ||
        (n.quote ?? "").toLowerCase().includes(q) ||
        n.note.toLowerCase().includes(q)
      );
    });
  }, [filter, notes, query]);

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[760px] flex-col bg-[var(--bg-page)] px-[18px] pt-2 pb-10 sm:px-7">
      <header className="flex h-[48px] items-center justify-between border-b border-[var(--border-hair)]">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-[44px] items-center gap-1 border-0 bg-transparent px-0 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
        >
          <Icon name="arrow-left" size={16} />
          <span>返回我的</span>
        </button>
        <h1 className="ps-display-title m-0 text-[18px] font-normal text-[var(--ink-primary)]">
          全部笔记
        </h1>
        <span className="ps-tabular font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
          {notes.length}
        </span>
      </header>

      {/* Top banner slots for conflicts & offline salon outbox (`V-27`) */}
      {conflictCount > 0 && onOpenConflictMerge ? (
        <button
          type="button"
          onClick={onOpenConflictMerge}
          className="mt-3 flex min-h-[44px] w-full items-center justify-between gap-2 bg-[var(--bg-whisper)] px-3 py-2 text-left cursor-pointer"
          style={{ borderLeft: "2px solid var(--accent-vermilion)" }}
        >
          <span className="ps-ui-micro text-[var(--ink-primary)]">
            有 {conflictCount} 条云同步笔记待合并
          </span>
          <Icon name="chevron-right" size={14} className="text-[var(--ink-muted)]" />
        </button>
      ) : null}

      {offlineSalonOutboxCount > 0 && onOpenOutbox ? (
        <button
          type="button"
          onClick={onOpenOutbox}
          className="mt-2 flex min-h-[44px] w-full items-center justify-between gap-2 bg-[var(--bg-whisper)] px-3 py-2 text-left cursor-pointer"
          style={{ borderLeft: "2px dashed var(--zone-salon-accent)" }}
        >
          <span className="ps-ui-micro text-[var(--ink-primary)]">
            {offlineSalonOutboxCount} 条展厅随笔待发送 · 联网后发布
          </span>
          <Icon name="chevron-right" size={14} className="text-[var(--ink-muted)]" />
        </button>
      ) : null}

      {/* Search & frameless filter tabs */}
      <div className="mt-3 flex items-center gap-2 border-b border-[var(--ink-primary)] pb-1">
        <Icon name="search" size={14} className="text-[var(--ink-muted)]" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索书名、摘句或想法"
          className="min-h-[40px] flex-1 border-0 bg-transparent text-[14px] text-[var(--ink-primary)] focus:outline-none"
        />
      </div>

      <div className="mt-1 flex items-center gap-4 border-b border-[var(--border-hair)]">
        {(
          [
            ["all", "全部"],
            ["with-note", "含想法"],
            ["relocate", "待重新定位"],
            ["detached", "保留的纯笔记"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={filter === k}
            onClick={() => setFilter(k)}
            className="relative min-h-[44px] border-0 bg-transparent px-0 ps-ui-micro cursor-pointer"
            style={{ color: filter === k ? "var(--ink-primary)" : "var(--ink-muted)" }}
          >
            {label}
            {filter === k ? (
              <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--ink-primary)]" />
            ) : null}
          </button>
        ))}
      </div>

      {/* Frameless 2px left-silk list */}
      <div className="mt-4 flex flex-col divide-y divide-[var(--border-hair)]">
        {filtered.length === 0 ? (
          <p className="ps-ui-micro py-8 text-center text-[var(--ink-muted)]">
            {notes.length === 0
              ? "暂无笔记，在阅读器中选中正文即可划线记录。"
              : "未找到匹配的笔记。"}
          </p>
        ) : (
          filtered.map((item) => (
            <article key={item.id} className="flex items-start justify-between gap-3 py-4">
              <div
                className="min-w-0 flex-1 pl-3"
                style={{
                  borderLeft: `2px solid ${
                    item.color === "red"
                      ? "var(--mark-red)"
                      : item.color === "green"
                        ? "var(--mark-green)"
                        : item.color === "yellow"
                          ? "var(--mark-yellow)"
                          : "var(--mark-gray)"
                  }`,
                }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="ps-ui-micro text-[var(--ink-muted)]">{item.bookTitle}</span>
                  {item.anchorState === "needs_relocation" ? (
                    <Stamp variant="dashed" tone="vermilion">
                      待重新定位
                    </Stamp>
                  ) : item.anchorState === "detached" ? (
                    <Stamp variant="solid" tone="ink">
                      已保留笔记
                    </Stamp>
                  ) : null}
                </div>
                {item.quote ? (
                  <p className="mt-1.5 mb-0 font-[family-name:var(--font-marginalia)] text-[14px] leading-[1.68] text-[var(--ink-secondary)]">
                    “{item.quote}”
                  </p>
                ) : null}
                {item.note ? (
                  <p className="mt-1.5 mb-0 font-[family-name:var(--font-body-serif)] text-[14.5px] leading-[1.7] text-[var(--ink-primary)]">
                    {item.note}
                  </p>
                ) : null}
                {item.bookId && item.anchorState !== "detached" ? (
                  <button
                    type="button"
                    onClick={() => onJumpToNote(item)}
                    className="ps-spine-action mt-2 text-[12.5px]"
                  >
                    <span>回到原文位置</span>
                    <span aria-hidden="true">→</span>
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                aria-label="删除笔记"
                onClick={() => onDeleteNote(item.id)}
                className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
              >
                <Icon name="x" size={14} />
              </button>
            </article>
          ))
        )}
      </div>
    </div>
  );
}
