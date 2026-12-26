import { useEffect, useMemo, useRef, useState } from "react";
import { ArictiaButton, EmptyPlate, Icon, WarmDrawer } from "@/components/primitives";
import { HIGHLIGHT_SWATCHES, type HighlightColor } from "@/lib/v3-tokens";
import { getClientPort, useBackHandler } from "@/ports/client-port";
import type { ReaderHighlightMark } from "@/ports/types";
import { ExcerptCardModal } from "@/reader/ExcerptAndLightbox";
import type { ProfileDashboardViewProps, ReaderNoteLocation } from "./ProfileDashboardView";
import {
  canOpenNoteLocation,
  type PaletteChapter,
  type PaletteCommand,
} from "../auth/commandResults";
import { useProfileAction } from "./ProfileShared";
import { filterNotes, indexNotes, noteSearch, notesMarkdown, type NoteKind } from "./notesIndex";

type Props = Pick<
  ProfileDashboardViewProps,
  "onUpdateMark" | "onDeleteMark" | "onOpenBookAtLocation" | "onNotify" | "isDark"
> & {
  marks?: readonly ReaderHighlightMark[];
  commands?: readonly PaletteCommand[];
  activeChapters?: readonly PaletteChapter[];
  onNavigateLocation?: ProfileDashboardViewProps["onNavigateLocation"];
  savePng: ProfileDashboardViewProps["onSavePng"];
  onClose: () => void;
};

const NOTE_KINDS = [
  ["all", "全部"],
  ["noted", "有笔记"],
  ["highlight", "仅划线"],
] as const;

function markKey(mark: ReaderHighlightMark) {
  return JSON.stringify([mark.partition, mark.id]);
}

function ColorFilter({
  value,
  onChange,
  isDark,
  allowAll = false,
}: {
  value: HighlightColor | "all";
  onChange: (value: HighlightColor | "all") => void;
  isDark: boolean;
  allowAll?: boolean;
}) {
  return (
    <div className="profile-colors" role="group" aria-label={allowAll ? "按颜色筛选" : "划线颜色"}>
      {allowAll && (
        <button type="button" aria-pressed={value === "all"} onClick={() => onChange("all")}>
          全部
        </button>
      )}
      {HIGHLIGHT_SWATCHES.map((item) => (
        <button
          key={item.color}
          type="button"
          aria-pressed={value === item.color}
          onClick={() => onChange(item.color)}
        >
          <span
            aria-hidden
            className="size-2 rounded-full"
            style={{ backgroundColor: isDark ? item.nightHex : item.dayHex }}
          />
          {item.label}
        </button>
      ))}
    </div>
  );
}

function NoteEditor({
  mark,
  isDark,
  onUpdateMark,
  onDeleteMark,
  onClose,
  onNotify,
}: Omit<Props, "marks" | "savePng"> & { mark: ReaderHighlightMark }) {
  const [note, setNote] = useState(mark.note);
  const [color, setColor] = useState(mark.color);
  const [confirm, setConfirm] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const { run, busy, status } = useProfileAction();
  useEffect(() => {
    noteRef.current?.focus();
  }, []);
  useEffect(() => {
    if (!confirm) return;
    confirmCancelRef.current?.focus();
  }, [confirm]);
  useBackHandler(true, () => {
    if (!busy) {
      if (confirm) setConfirm(false);
      else onClose();
    }
  });
  async function submit(remove: boolean) {
    const done = await run(
      remove ? "正在删除…" : "正在保存…",
      "",
      remove ? "删除失败，请重试。" : "保存失败，修改仍在，请重试。",
      () =>
        remove
          ? onDeleteMark(mark.id, mark.partition)
          : onUpdateMark(mark, {
              note: note.trim(),
              color,
              visibility: mark.visibility,
            }),
    );
    if (done) {
      onNotify(remove ? "笔记已删除" : "笔记已更新", "success");
      onClose();
    }
  }
  return (
    <fieldset className="profile-stack" disabled={busy}>
      {confirm ? (
        <>
          <p>删除这条划线和笔记？删除后无法恢复。</p>
          <div className="flex gap-2">
            <button
              ref={confirmCancelRef}
              className="profile-button"
              onClick={() => setConfirm(false)}
            >
              取消
            </button>
            <button className="profile-link" onClick={() => void submit(true)}>
              确认删除
            </button>
          </div>
        </>
      ) : (
        <>
          <label className="profile-field">
            我的笔记
            <textarea
              ref={noteRef}
              rows={4}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <ColorFilter
            value={color}
            isDark={isDark}
            onChange={(key) => {
              if (key !== "all") setColor(key);
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <button className="profile-link" onClick={() => setConfirm(true)}>
              删除
            </button>
            <button className="profile-link" onClick={onClose}>
              取消
            </button>
            <ArictiaButton onClick={() => void submit(false)}>保存笔记</ArictiaButton>
          </div>
        </>
      )}
      {status}
    </fieldset>
  );
}

export function AllNotesSheet({
  marks: source = [],
  savePng,
  onClose,
  onOpenBookAtLocation,
  onNavigateLocation,
  ...actions
}: Props) {
  const [query, setQuery] = useState("");
  const [color, setColor] = useState<HighlightColor | "all">("all");
  const [book, setBook] = useState("");
  const [kind, setKind] = useState<NoteKind>("all");
  const [selection, setSelection] = useState<{ key: string; mode: "edit" | "excerpt" } | null>(
    null,
  );
  const { marks, books } = useMemo(() => indexNotes(source), [source]);
  const search = useMemo(() => noteSearch(query), [query]);
  const results = useMemo(
    () => filterNotes(marks, { book, color, kind, search }),
    [marks, book, color, kind, search],
  );
  // Resolve against current results so a removed quote cannot survive in an open preview.
  const active = selection ? results.find((mark) => markKey(mark) === selection.key) : undefined;
  const editing = selection?.mode === "edit" ? active : undefined;
  const excerpt = selection?.mode === "excerpt" && active?.exact?.trim() ? active : undefined;
  const [saving, setSaving] = useState(false);
  const editorOriginRef = useRef<HTMLButtonElement | null>(null);
  const editorOriginKeyRef = useRef<string | null>(null);
  const wasEditingRef = useRef(false);
  const isEditing = !!editing;
  useEffect(() => {
    if (wasEditingRef.current && !isEditing) {
      editorOriginRef.current?.focus({ preventScroll: true });
    }
    wasEditingRef.current = isEditing;
  }, [isEditing]);
  const closeEditing = () => {
    setSelection(null);
  };
  useBackHandler(!editing && !excerpt, onClose);
  useBackHandler(!!excerpt, () => setSelection(null));
  if (selection && !editing && !excerpt) setSelection(null);

  function highlight(value: string) {
    return search.split(value).map(({ text, matched }, index) =>
      matched ? (
        <mark key={index} className="profile-note-match">
          {text}
        </mark>
      ) : (
        text
      ),
    );
  }
  function reset() {
    setBook("");
    setQuery("");
    setColor("all");
    setKind("all");
  }
  async function download() {
    if (saving) return;
    const count = results.length;
    setSaving(true);
    try {
      // 读者在系统窗口里取消时不提示已导出
      if (await getClientPort().exportNotesMarkdown(notesMarkdown(results)))
        actions.onNotify(`已导出 ${count} 条笔记`, "success");
    } catch {
      actions.onNotify("导出失败，请检查存储空间后重试。", "error");
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <WarmDrawer
        open
        title={`全部笔记与书摘（${marks.length}）`}
        maxHeightClass="max-h-[92dvh]"
        onClose={() => {
          if (editing) closeEditing();
          else if (selection) setSelection(null);
          else onClose();
        }}
      >
        {!marks.length ? (
          <EmptyPlate
            illustration="notes"
            title="还没有笔记"
            description="在书中长按选中文字，就能划线或写笔记。移除书籍后，笔记仍会保留。"
          />
        ) : (
          <div className="profile-stack">
            <fieldset className="profile-stack" disabled={!!editing}>
              <label className="profile-field">
                {book ? "搜索本书笔记" : "搜索全部笔记"}
                <input
                  type="search"
                  placeholder="书名、作者、章节、原文或笔记"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <label className="profile-field">
                按书筛选
                <select value={book} onChange={(e) => setBook(e.target.value)}>
                  <option value="">全部书籍</option>
                  {book && !books.has(book) && (
                    <option value={book} disabled>
                      该书已无笔记
                    </option>
                  )}
                  {Array.from(books, ([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              <div className="profile-choices" role="group" aria-label="按类型筛选">
                {NOTE_KINDS.map(([key, label]) => (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={kind === key}
                    onClick={() => setKind(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <ColorFilter value={color} onChange={setColor} isDark={actions.isDark} allowAll />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="profile-hint" role="status">
                  {results.length} 条 · 按书和章节整理
                </span>
                <button
                  type="button"
                  disabled={!results.length || saving}
                  className="profile-link"
                  onClick={() => void download()}
                >
                  <Icon name="download" size={14} />
                  导出这 {results.length} 条
                </button>
              </div>
            </fieldset>
            {!results.length ? (
              <EmptyPlate
                illustration="notes"
                title="没有找到匹配的笔记"
                description="试试其他关键词，或清除筛选条件。"
                primaryAction={
                  <button className="profile-button" onClick={reset}>
                    清除搜索和筛选
                  </button>
                }
              />
            ) : (
              results.map((m) => {
                const swatch = HIGHLIGHT_SWATCHES.find((item) => item.color === m.color);
                const key = markKey(m);
                const removed = m.anchorState === "detached" || !m.bookId?.trim();
                const details = [
                  swatch?.label,
                  removed && m.bookTitle ? "原书已移除" : "",
                  m.anchorState === "needs_relocation" ? "原文位置已变化" : "",
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <article key={key} className="profile-inset">
                    <h3 className="ps-display-title text-[15px]">
                      {m.bookTitle ? (
                        <>《{highlight(m.bookTitle)}》</>
                      ) : removed ? (
                        "原书已移除"
                      ) : (
                        "未命名书籍"
                      )}
                    </h3>
                    <p className="profile-hint mb-3">
                      {m.bookAuthor && <span className="block">{highlight(m.bookAuthor)}</span>}
                      {m.chapterTitle && highlight(m.chapterTitle)}
                      {m.chapterTitle && details && " · "}
                      {details}
                    </p>
                    {m.exact?.trim() && (
                      <>
                        <p className="profile-hint">原文</p>
                        <blockquote
                          className="ps-marginalia mb-3 border-l-2 pl-3 whitespace-pre-wrap"
                          style={{
                            borderColor: actions.isDark ? swatch?.nightHex : swatch?.dayHex,
                          }}
                        >
                          {highlight(m.exact)}
                        </blockquote>
                      </>
                    )}
                    {editing === m ? (
                      <NoteEditor {...actions} mark={m} onClose={closeEditing} />
                    ) : (
                      <>
                        {m.note?.trim() && (
                          <>
                            <p className="profile-hint">我的笔记</p>
                            <p className="whitespace-pre-wrap">{highlight(m.note)}</p>
                          </>
                        )}
                        <div className="flex flex-wrap justify-end gap-x-4">
                          {m.bookId && canOpenNoteLocation(m) && onOpenBookAtLocation && (
                            <button
                              type="button"
                              className="profile-link mr-auto"
                              disabled={!!editing}
                              onClick={() => {
                                if (!m.bookId) return;
                                const location: ReaderNoteLocation = {
                                  paragraphIndex: m.paragraphIndex,
                                  startUtf16: m.startUtf16,
                                  chapterKey: m.chapterKey,
                                  status: m.anchorState,
                                };
                                onClose();
                                onOpenBookAtLocation(m.bookId, m.chapterIndex, location);
                                onNavigateLocation?.({
                                  bookId: m.bookId,
                                  chapterIndex: m.chapterIndex,
                                  ...location,
                                });
                              }}
                            >
                              跳回原文
                            </button>
                          )}
                          {m.exact?.trim() && (
                            <button
                              disabled={!!editing}
                              className="profile-link"
                              onClick={() => setSelection({ key, mode: "excerpt" })}
                            >
                              书摘图
                            </button>
                          )}
                          <button
                            ref={(button) => {
                              if (key === editorOriginKeyRef.current)
                                editorOriginRef.current = button;
                            }}
                            disabled={!!editing}
                            className="profile-link"
                            onClick={() => {
                              editorOriginKeyRef.current = key;
                              setSelection({ key, mode: "edit" });
                            }}
                          >
                            编辑
                          </button>
                        </div>
                      </>
                    )}
                  </article>
                );
              })
            )}
          </div>
        )}
      </WarmDrawer>
      {excerpt && (
        <ExcerptCardModal
          open
          onClose={() => setSelection(null)}
          quote={excerpt.exact}
          bookTitle={excerpt.bookTitle}
          author={excerpt.bookAuthor}
          {...(excerpt.note ? { note: excerpt.note } : {})}
          {...(excerpt.chapterTitle ? { chapterTitle: excerpt.chapterTitle } : {})}
          {...(savePng ? { onSavePng: savePng } : {})}
        />
      )}
    </>
  );
}
