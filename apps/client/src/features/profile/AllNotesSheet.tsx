import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Icon, WarmDrawer } from "@/components/primitives";
import { HIGHLIGHT_SWATCHES, type HighlightColor } from "@/lib/v3-tokens";
import { getClientPort, isTauriRuntime, useBackHandler } from "@/ports/client-port";
import type { NotesExportResult, ReaderHighlightMark } from "@/ports/types";
import { ExcerptCardModal, type ExcerptCardModalProps } from "@/reader/ExcerptAndLightbox";
import type { ProfileDashboardViewProps, ReaderNoteLocation } from "./ProfileDashboardView";
import {
  canOpenNoteLocation,
  type PaletteChapter,
  type PaletteCommand,
} from "../auth/commandResults";
import { ProfileSwitch, useProfileAction } from "./ProfileShared";
import { filterNotes, indexNotes, noteSearch, notesMarkdown, type NoteKind } from "./notesIndex";

type Props = Pick<
  ProfileDashboardViewProps,
  "onUpdateMark" | "onDeleteMark" | "onOpenBookAtLocation" | "onNotify" | "isDark"
> &
  Partial<Pick<ProfileDashboardViewProps, "books" | "session">> &
  Pick<ExcerptCardModalProps, "onSharePng" | "onCopyPng"> & {
    marks?: readonly ReaderHighlightMark[];
    commands?: readonly PaletteCommand[];
    activeChapters?: readonly PaletteChapter[];
    onNavigateLocation?: ProfileDashboardViewProps["onNavigateLocation"];
    savePng: ProfileDashboardViewProps["onSavePng"];
    onClose: () => void;
  };

type NotesExportSnapshot = {
  accountScope: string | null;
  records: { partition: "personal" | "account"; id: string }[];
  includeQuotes: boolean;
};

type NotesExportOutcome =
  NotesExportResult | { readonly status: "blocked"; readonly reason: "account-quote" };

async function exportSelection(
  marks: readonly ReaderHighlightMark[],
  includeQuotes: boolean,
  session: Props["session"],
): Promise<NotesExportOutcome> {
  const port: ReturnType<typeof getClientPort> & {
    exportNotesSnapshot?: (snapshot: NotesExportSnapshot) => Promise<NotesExportResult>;
  } = getClientPort();
  if (!isTauriRuntime()) return port.exportNotes(notesMarkdown(marks));
  const records = marks.map(({ id, partition = "personal" }) => ({ id, partition }));
  const hasAccount = records.some((record) => record.partition === "account");
  // The global notes shortcut does not pass a session. Bind account IDs to
  // the active partition before opening the picker, never after it closes.
  const owner = hasAccount ? await port.getCachedSession() : session;
  if (
    hasAccount &&
    session !== undefined &&
    (!session?.authenticated ||
      session.accountScope !== owner?.accountScope ||
      session.userId !== owner?.userId)
  )
    throw new Error("账号已切换");
  const accountScope = owner?.authenticated ? owner.accountScope : null;
  if (hasAccount && !accountScope) throw new Error("账号已切换");
  if (port.exportNotesSnapshot)
    return port.exportNotesSnapshot({ accountScope, records, includeQuotes });
  // This picker cannot recheck an account quotation after the user chooses a file.
  // Keep pure notes exportable, including those left after a takedown.
  if (hasAccount) {
    if (marks.some((mark) => mark.partition === "account" && mark.exact?.trim()))
      return { status: "blocked", reason: "account-quote" };
    const fresh = new Map((await port.listMarks()).map((mark) => [markKey(mark), mark]));
    const current = await port.getCachedSession();
    if (
      !current?.authenticated ||
      current.accountScope !== accountScope ||
      current.userId !== owner?.userId
    )
      throw new Error("账号已切换");
    const checked = marks.map((mark) => {
      if (mark.partition !== "account") return mark;
      const live = fresh.get(markKey(mark));
      if (!live || !live.note?.trim() || live.note !== mark.note) throw new Error("笔记已变化");
      // Do not reattach a removed record or copy chapter metadata from an old snapshot.
      return { ...live, exact: "", bookId: null, bookTitle: "", bookAuthor: "", chapterTitle: "" };
    });
    return port.exportNotes(notesMarkdown(checked));
  }
  return port.exportNotes(notesMarkdown(marks));
}

const NOTE_KINDS = [
  ["all", "全部"],
  ["noted", "有笔记"],
  ["highlight", "仅划线"],
] as const;

const CONTROL_RADIUS_STYLE = { borderRadius: "var(--ps-radius-control)" } as const;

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
        <button
          className="ps-tap-44"
          type="button"
          style={CONTROL_RADIUS_STYLE}
          aria-pressed={value === "all"}
          onClick={() => onChange("all")}
        >
          全部
        </button>
      )}
      {HIGHLIGHT_SWATCHES.map((item) => (
        <button
          key={item.color}
          className="ps-tap-44"
          type="button"
          style={CONTROL_RADIUS_STYLE}
          aria-pressed={value === item.color}
          onClick={() => onChange(item.color)}
        >
          <span
            aria-hidden
            className="size-2 rounded-[2px]"
            style={{ backgroundColor: isDark ? item.nightHex : item.dayHex }}
          />
          {item.label}
        </button>
      ))}
    </div>
  );
}

function NotesEmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[36rem] flex-col items-center px-6 py-16 text-center sm:py-20">
      <h2 className="ps-display-title m-0 text-[20px] leading-snug text-[var(--ink-primary)]">
        {title}
      </h2>
      <p className="m-0 mt-3 max-w-[28em] text-[14px] leading-relaxed text-pretty text-[var(--ink-secondary)]">
        {description}
      </p>
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}

type EditorHandle = { requestClose: () => void };

function NoteEditor({
  ref,
  mark,
  isDark,
  onUpdateMark,
  onDeleteMark,
  onClose,
  onNotify,
}: Pick<Props, "isDark" | "onUpdateMark" | "onDeleteMark" | "onClose" | "onNotify"> & {
  mark: ReaderHighlightMark;
  ref: Ref<EditorHandle>;
}) {
  const [note, setNote] = useState(mark.note);
  const [color, setColor] = useState(mark.color);
  const [confirm, setConfirm] = useState<"delete" | "discard" | null>(null);
  const dirty = note !== mark.note || color !== mark.color;
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const { run, busy, status } = useProfileAction();
  useEffect(() => {
    if (confirm) confirmCancelRef.current?.focus();
    else noteRef.current?.focus();
  }, [confirm]);
  function requestClose() {
    if (busy) return;
    if (confirm) setConfirm(null);
    else if (dirty) setConfirm("discard");
    else onClose();
  }
  useImperativeHandle(ref, () => ({ requestClose }));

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
          <p role="alert">
            {confirm === "discard"
              ? "笔记有未保存的修改，要放弃修改吗？"
              : "删除这条划线和笔记？删除后无法恢复。"}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              ref={confirmCancelRef}
              className="profile-button ps-tap-44"
              style={CONTROL_RADIUS_STYLE}
              type="button"
              onClick={() => setConfirm(null)}
            >
              {confirm === "discard" ? "继续编辑" : "取消"}
            </button>
            <button
              className="profile-link ps-tap-44"
              style={CONTROL_RADIUS_STYLE}
              type="button"
              onClick={confirm === "discard" ? onClose : () => void submit(true)}
            >
              {confirm === "discard" ? "放弃修改" : "确认删除"}
            </button>
          </div>
        </>
      ) : (
        <>
          <label className="profile-field">
            我的笔记
            <textarea
              ref={noteRef}
              className="ps-tap-44"
              style={CONTROL_RADIUS_STYLE}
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              className="profile-link ps-tap-44"
              style={CONTROL_RADIUS_STYLE}
              type="button"
              onClick={() => setConfirm("delete")}
            >
              删除
            </button>
            <button
              className="profile-link ps-tap-44"
              style={CONTROL_RADIUS_STYLE}
              type="button"
              onClick={requestClose}
            >
              取消
            </button>
            <button
              className="profile-button ps-tap-44 min-h-12"
              style={CONTROL_RADIUS_STYLE}
              type="button"
              data-tone="accent"
              onClick={() => void submit(false)}
            >
              保存笔记
            </button>
          </div>
        </>
      )}
      {status}
    </fieldset>
  );
}

export function AllNotesSheet({
  marks: source = [],
  books: shelf,
  session,
  savePng,
  onSharePng,
  onCopyPng,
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
  const { marks, books } = useMemo(() => {
    const revoked = new Set(
      shelf?.filter((item) => item.coReadingTakenDown).map((item) => item.id),
    );
    if (!revoked.size) return indexNotes(source);
    return indexNotes(
      source.map((mark) => {
        if (!mark.bookId || !revoked.has(mark.bookId) || mark.partition === "personal") return mark;
        const note = { ...mark };
        delete note.spans;
        return {
          ...note,
          anchorState: "detached" as const,
          bookId: null,
          bookTitle: "",
          bookAuthor: "",
          chapterTitle: "",
          chapterKey: "",
          prefix: "",
          suffix: "",
          exact: "",
          originLabel: "",
        };
      }),
    );
  }, [source, shelf]);
  const search = useMemo(() => noteSearch(query), [query]);
  const results = useMemo(
    () => filterNotes(marks, { book, color, kind, search }),
    [marks, book, color, kind, search],
  );
  const activeFilterCount = (book ? 1 : 0) + (kind !== "all" ? 1 : 0) + (color !== "all" ? 1 : 0);
  // Resolve against current results so a removed quote cannot survive in an open preview.
  const active = selection ? results.find((mark) => markKey(mark) === selection.key) : undefined;
  const editing = selection?.mode === "edit" ? active : undefined;
  const excerpt = selection?.mode === "excerpt" && active?.exact?.trim() ? active : undefined;
  const { run: runExport, busy: saving, status: exportStatus } = useProfileAction();
  const [includeQuotes, setIncludeQuotes] = useState(true);
  const sourceBook = excerpt && shelf?.find((item) => item.id === excerpt.bookId);
  // The global notes shortcut only supplies live marks. Revoked books lose
  // their quotes and book IDs in the native reader before reaching the sheet.
  const available =
    !!excerpt?.bookId?.trim() &&
    excerpt.anchorState === "attached" &&
    (!shelf ||
      (sourceBook?.bindingStatus === "ready" &&
        !sourceBook.coReadingTakenDown &&
        (sourceBook.origin === "local" || session?.authenticated === true)));
  const canShareNote = available && excerpt?.visibility === "public";
  const editorRef = useRef<EditorHandle>(null);
  const editorOriginRef = useRef<HTMLButtonElement | null>(null);
  const editorOriginKeyRef = useRef<string | null>(null);
  const wasEditingRef = useRef(false);
  const isEditing = !!editing;
  const exportMarks = useMemo(() => {
    return results.flatMap((mark) => {
      const removed = mark.anchorState === "detached" || !mark.bookId;
      if (includeQuotes && !removed) return [mark];
      if (!mark.note?.trim()) return [];
      return [
        {
          ...mark,
          exact: "",
          ...(removed && { bookId: null, bookTitle: "", bookAuthor: "", chapterTitle: "" }),
        },
      ];
    });
  }, [includeQuotes, results]);
  useEffect(() => {
    if (wasEditingRef.current && !isEditing) {
      editorOriginRef.current?.focus({ preventScroll: true });
    }
    wasEditingRef.current = isEditing;
  }, [isEditing]);
  const closeEditing = () => {
    setSelection(null);
  };
  function guardedClose() {
    if (editing) editorRef.current?.requestClose();
    else if (selection) setSelection(null);
    else onClose();
  }
  useBackHandler(true, guardedClose);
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
  function download() {
    const count = exportMarks.length;
    if (saving || !count) return;
    void runExport(
      `正在导出 ${count} 条笔记…`,
      (result) => {
        if (result.status === "blocked" && result.reason === "account-quote")
          return {
            state: "error",
            message: "共读原文需要再次核对。请关闭「导出原文书摘」后重试，自己的笔记仍可导出。",
          };
        if (result.status === "cancelled") return { state: "neutral", message: "已取消导出。" };
        const saved =
          "savedCount" in result && typeof result.savedCount === "number"
            ? result.savedCount
            : "count" in result && typeof result.count === "number"
              ? result.count
              : count;
        return { state: "success", message: `已导出 ${saved} 条笔记。` };
      },
      "导出失败，请确认账号、书籍状态和存储空间后重试。",
      () => exportSelection(exportMarks, includeQuotes, session),
    );
  }
  return (
    <>
      <WarmDrawer
        open
        title={`全部笔记与书摘（${marks.length}）`}
        maxHeightClass="max-h-[92dvh]"
        onClose={guardedClose}
      >
        {!marks.length && exportStatus}
        {!marks.length ? (
          <NotesEmptyState
            title="还没有笔记"
            description="在书中长按选中文字，就能划线或写笔记。移除书籍后，笔记仍会保留。"
          />
        ) : (
          <div className="profile-stack">
            <fieldset className="profile-stack" disabled={!!editing || saving}>
              <label className="profile-field">
                {book ? "搜索本书笔记" : "搜索全部笔记"}
                <input
                  className="ps-tap-44"
                  style={CONTROL_RADIUS_STYLE}
                  type="search"
                  placeholder="书名、作者、章节、原文或笔记"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <details className="profile-disclosure">
                <summary className="flex items-center justify-between" style={CONTROL_RADIUS_STYLE}>
                  <span>筛选</span>
                  {activeFilterCount > 0 && (
                    <span
                      className="inline-flex min-h-5 min-w-5 items-center justify-center border border-[var(--border-control)] px-1 text-[12px] text-[var(--ink-primary)]"
                      aria-label={`${activeFilterCount} 个筛选条件已启用`}
                    >
                      {activeFilterCount}
                    </span>
                  )}
                </summary>
                <div className="profile-stack">
                  <label className="profile-field">
                    按书筛选
                    <select
                      className="ps-tap-44"
                      style={CONTROL_RADIUS_STYLE}
                      value={book}
                      onChange={(e) => setBook(e.target.value)}
                    >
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
                        className="ps-tap-44"
                        style={CONTROL_RADIUS_STYLE}
                        key={key}
                        aria-pressed={kind === key}
                        onClick={() => setKind(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <ColorFilter value={color} onChange={setColor} isDark={actions.isDark} allowAll />
                </div>
              </details>
              <ProfileSwitch
                label="导出原文书摘"
                hint="关闭后只导出自己的笔记，不包含原文引文"
                checked={includeQuotes}
                onChange={setIncludeQuotes}
                disabled={!!editing || saving}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="profile-hint" role="status">
                  共 {exportMarks.length} 条可导出
                </span>
                <button
                  type="button"
                  disabled={!exportMarks.length || saving}
                  className="profile-link ps-tap-44"
                  style={CONTROL_RADIUS_STYLE}
                  aria-busy={saving}
                  onClick={download}
                >
                  <Icon name="download" size={14} />
                  {saving ? "正在导出…" : `Markdown 导出（${exportMarks.length} 条）`}
                </button>
              </div>
            </fieldset>
            {exportStatus}
            {!results.length ? (
              <NotesEmptyState
                title="没有找到匹配的笔记"
                description="试试其他关键词，或清除筛选条件。"
                action={
                  <button
                    className="profile-button ps-tap-44"
                    style={CONTROL_RADIUS_STYLE}
                    onClick={reset}
                  >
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
                  <article
                    key={key}
                    className="profile-note-row border-t border-[var(--border-hair)] py-4"
                    style={{ borderTop: "1px solid var(--border-hair)" }}
                  >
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
                      <NoteEditor ref={editorRef} {...actions} mark={m} onClose={closeEditing} />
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
                              className="profile-link ps-tap-44 mr-auto"
                              disabled={!!editing}
                              onClick={() => {
                                if (!m.bookId) return;
                                const location: ReaderNoteLocation = {
                                  paragraphIndex: m.paragraphIndex,
                                  startUtf16: m.startUtf16,
                                  endUtf16: m.endUtf16,
                                  exact: m.exact,
                                  ...(m.spans && { spans: m.spans }),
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
                              className="profile-link ps-tap-44"
                              onClick={() => setSelection({ key, mode: "excerpt" })}
                            >
                              生成书摘图
                            </button>
                          )}
                          <button
                            ref={(button) => {
                              if (key === editorOriginKeyRef.current)
                                editorOriginRef.current = button;
                            }}
                            disabled={!!editing}
                            className="profile-link ps-tap-44"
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
          source={{
            visibility: excerpt.visibility,
            available,
            revoked: !!sourceBook?.coReadingTakenDown,
            canShareNote,
            mark: {
              exact: excerpt.exact,
              bookId: excerpt.bookId,
              anchorState: excerpt.anchorState,
            },
          }}
          bookTitle={excerpt.bookTitle}
          author={excerpt.bookAuthor}
          {...(canShareNote && excerpt.note ? { note: excerpt.note } : {})}
          {...(excerpt.chapterTitle ? { chapterTitle: excerpt.chapterTitle } : {})}
          {...(savePng ? { onSavePng: savePng } : {})}
          {...(onSharePng ? { onSharePng } : {})}
          {...(onCopyPng ? { onCopyPng } : {})}
        />
      )}
    </>
  );
}
