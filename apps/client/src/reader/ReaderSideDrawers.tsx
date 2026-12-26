import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { editableMark } from "./ReaderSelection";
import { BUBBLE_BODY_MAX_LENGTH, PERSONAL_NOTE_MAX_LENGTH } from "./NoteQuickEditor";
import { resolveNoteJumpTarget } from "./readerAnchor";
import {
  buildContentsIndex,
  chapterWindowSize,
  filterContents,
  initialChapterWindow,
} from "./contentsIndex";
import { WarmDialog, WarmDrawer } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { ReaderChapter, ReaderHighlightMark, SearchHit } from "@/ports/types";
import type { UnifiedReaderViewProps } from "./UnifiedReaderView";
import { PinnedReaderPane, type ReaderPaneMode } from "./PinnedReaderPane";

export type PinnablePanel = "toc" | "notes" | { paragraphs: readonly number[]; chapterKey: string };
export type SidePanel = PinnablePanel | "search" | "memo" | "encoding" | { term: string };
type Props = {
  reader: UnifiedReaderViewProps;
  chapter: ReaderChapter;
  panel: SidePanel;
  close: () => void;
  jump: (location: NonNullable<UnifiedReaderViewProps["initialLocation"]>) => void;
  paneMode?: ReaderPaneMode;
  noteEdits?: NoteEdits;
  openMemo: () => void;
  openExcerpt: (mark: ReaderHighlightMark) => void;
};
type Subject = Pick<Props, "reader" | "chapter" | "jump">;
type Bubble = UnifiedReaderViewProps["coReadingBubbles"][number];

// Several notes may be open at once. Track unsaved edits without lifting
// their text into the reader or losing it when a pane is pinned.
export function createNoteEdits() {
  const dirty = new Set<symbol>();
  return {
    register() {
      const id = Symbol();
      dirty.add(id);
      return () => {
        dirty.delete(id);
      };
    },
    confirmClose: () => !dirty.size || window.confirm("笔记尚未保存，确定要放弃修改吗？"),
  };
}
type NoteEdits = ReturnType<typeof createNoteEdits>;
const NoteEditsContext = createContext<NoteEdits | undefined>(undefined);

export type BubbleDraft = { readonly text: string };
type DraftMap = ReadonlyMap<string, BubbleDraft>;
export const BubbleDraftContext = createContext<
  [DraftMap, Dispatch<SetStateAction<DraftMap>>] | null
>(null);

function useBubbleDraft(
  bookId: string,
  chapterKey: string,
  paragraphIndex: number,
  replyTargetId: string | null = null,
) {
  const session = useContext(BubbleDraftContext);
  if (!session) throw new Error("Missing reader draft session");
  const [drafts, setDrafts] = session;
  const key = JSON.stringify([bookId, chapterKey, paragraphIndex, replyTargetId]);
  const draft = drafts.get(key);
  function write(text: string) {
    setDrafts((current) => new Map(current).set(key, { text }));
  }
  function clearSubmitted() {
    setDrafts((current) => {
      // Identity also protects a new draft typed back to exactly the submitted text.
      if (current.get(key) !== draft) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }
  return { draft, write, clearSubmitted };
}

function Tabs({
  labels,
  second,
  select,
}: {
  labels: [string, string];
  second: boolean;
  select: (second: boolean) => void;
}) {
  return (
    <div className="reader-choices mb-3">
      {labels.map((label, index) => (
        <button
          type="button"
          key={label}
          aria-pressed={Number(second) === index}
          onClick={() => select(index === 1)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Submit({
  reader,
  children,
  run,
  disabled = false,
  label,
}: {
  reader: UnifiedReaderViewProps;
  children: ReactNode;
  run: () => Promise<unknown>;
  disabled?: boolean;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="reader-action"
      aria-label={label}
      disabled={busy || disabled}
      onClick={async () => {
        setBusy(true);
        try {
          await run();
        } catch {
          reader.onNotify("操作失败，请重试", "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? "请稍候…" : children}
    </button>
  );
}

function ChapterWindow({
  chapters,
  chapter,
  jump,
  counts,
  markers,
  reverse,
  filtering,
}: Pick<Subject, "chapter" | "jump"> & {
  chapters: readonly ReaderChapter[];
  counts: ReadonlyMap<number, number>;
  markers: ReturnType<typeof buildContentsIndex>;
  reverse: boolean;
  filtering: boolean;
}) {
  const target = useRef<HTMLButtonElement>(null);
  const [{ start, end, focus }, setWindow] = useState(() =>
    initialChapterWindow(chapters, chapter.key, reverse),
  );
  const rows = chapters.slice(start, end);
  if (reverse) rows.reverse();

  useLayoutEffect(() => {
    if (focus !== null) target.current?.focus();
    else if (!filtering && !document.activeElement?.matches("[data-toc-filters] input")) {
      target.current?.scrollIntoView({ block: "center" });
    }
  }, [start, end, focus, filtering]);

  // Keep ranges in book order. Focus the adjacent chapter when the old control disappears.
  const earlier = start > 0 && (
    <button
      type="button"
      className="reader-action"
      onClick={() =>
        setWindow({ start: Math.max(0, start - chapterWindowSize), end: start, focus: start - 1 })
      }
    >
      显示更早章节
    </button>
  );
  const later = end < chapters.length && (
    <button
      type="button"
      className="reader-action"
      onClick={() =>
        setWindow({
          start: end,
          end: Math.min(chapters.length, end + chapterWindowSize),
          focus: end,
        })
      }
    >
      显示后续章节
    </button>
  );
  return (
    <>
      {reverse ? later : earlier}
      {rows.map((ch, i) => {
        const here = chapter.key === ch.key;
        const count = counts.get(ch.index);
        const bookmarks = markers.bookmarkCounts.get(ch.key);
        const position = reverse ? end - 1 - i : start + i;
        return (
          <button
            key={ch.key}
            type="button"
            ref={(focus === null ? here : position === focus) ? target : null}
            className="reader-row reader-entry reader-toc items-center justify-between gap-2"
            aria-current={here ? "location" : undefined}
            onClick={() => jump({ chapterIndex: ch.index, chapterKey: ch.key })}
          >
            <strong className="min-w-0 break-words">
              {ch.title}
              {markers.completed.has(ch.key) && (
                <span className="ps-ui-label ml-2 whitespace-nowrap text-[var(--ink-secondary)]">
                  已读
                </span>
              )}
            </strong>
            {(bookmarks || count) && (
              <span className="ps-ui-label flex shrink-0 flex-col items-end gap-1">
                {bookmarks && (
                  <span className="inline-flex items-center gap-1">
                    <svg
                      aria-hidden="true"
                      width="16"
                      height="16"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.35"
                    >
                      <path d="M3.5 2h9v12L8 11l-4.5 3Z" />
                    </svg>
                    {bookmarks}
                    <span className="sr-only">个书签</span>
                  </span>
                )}
                {count && <span>{count} 条批注</span>}
              </span>
            )}
          </button>
        );
      })}
      {reverse ? earlier : later}
    </>
  );
}

function Contents({ reader, chapter, jump }: Subject) {
  const [bookmarks, setBookmarks] = useState(false);
  const [reverse, setReverse] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const markers = useMemo(
    () => buildContentsIndex(reader.book, reader.chapters, reader.bookmarks),
    [reader.book, reader.chapters, reader.bookmarks],
  );
  const chapters = useMemo(
    () => filterContents(reader.chapters, markers.bookmarkCounts, query, bookmarkedOnly),
    [reader.chapters, markers, query, bookmarkedOnly],
  );
  function clearConditions() {
    setQuery("");
    setBookmarkedOnly(false);
  }

  const counts = useMemo(() => {
    const byChapter = new Map<number, number>();
    if (reader.book.origin === "coreading" && !reader.book.hideAnnotations) {
      for (const bubble of reader.coReadingBubbles) {
        if (bubble.visibility === "public")
          byChapter.set(bubble.chapterIndex, (byChapter.get(bubble.chapterIndex) ?? 0) + 1);
      }
    }
    return byChapter;
  }, [reader.coReadingBubbles, reader.book.origin, reader.book.hideAnnotations]);
  return (
    <>
      <Tabs
        labels={["章节", `书签 · ${markers.bookmarks.length}`]}
        second={bookmarks}
        select={setBookmarks}
      />
      {bookmarks ? (
        <>
          {!markers.bookmarks.length && <p>还没有书签</p>}
          {markers.bookmarks.map((b) => (
            <div className="reader-row flex items-center" key={b.id}>
              <button
                type="button"
                className="reader-entry"
                onClick={() => jump({ ...b, startUtf16: b.offsetUtf16 ?? 0 })}
              >
                <strong>{b.chapterTitle}</strong>
                <span>{b.excerpt}</span>
              </button>
              <Submit
                reader={reader}
                label={`删除书签 · ${b.chapterTitle}`}
                run={() =>
                  reader.onToggleBookmark({
                    bookmarkId: b.bookmarkId ?? b.id,
                    chapterIndex: b.chapterIndex,
                    chapterKey: b.chapterKey,
                    chapterTitle: b.chapterTitle,
                    ...(b.paragraphIndex !== undefined && {
                      paragraphIndex: b.paragraphIndex,
                      offsetUtf16: b.offsetUtf16 ?? 0,
                    }),
                    excerpt: b.excerpt,
                  })
                }
              >
                删除
              </Submit>
            </div>
          ))}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <span>共 {reader.chapters.length} 章</span>
            <button
              className="reader-action min-h-11 min-w-11"
              type="button"
              aria-expanded={searching}
              onClick={() => {
                if (searching) clearConditions();
                setSearching(!searching);
              }}
            >
              查找章节
            </button>
            <button className="reader-action" type="button" onClick={() => setReverse(!reverse)}>
              {reverse ? "正序排列" : "倒序排列"}
            </button>
          </div>
          {searching && (
            <div className="my-2" data-toc-filters="">
              <input
                type="search"
                className="reader-field min-h-11"
                aria-label="输入章节名"
                placeholder="输入章节名"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <label className="flex min-h-11 cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-current"
                  checked={bookmarkedOnly}
                  onChange={(e) => setBookmarkedOnly(e.target.checked)}
                />
                只看有书签的章节
              </label>
              <div className="flex items-center justify-between">
                <span role="status">找到 {chapters.length} 章</span>
                <button
                  type="button"
                  className="reader-action min-h-11 min-w-11"
                  onClick={clearConditions}
                >
                  清除条件
                </button>
              </div>
            </div>
          )}
          {chapters.length > 0 && (
            <ChapterWindow
              key={JSON.stringify([chapter.key, chapters.length, reverse, query, bookmarkedOnly])}
              {...{ chapters, chapter, jump, counts, markers, reverse }}
              filtering={!!query.trim() || bookmarkedOnly}
            />
          )}
        </>
      )}
    </>
  );
}

function searchPattern(hit: SearchHit, term: string) {
  const needle = hit.matchTerm.trim() || term;
  if (!needle) return null;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(${escaped})`, "giu");
}

function Match({ hit, term }: { hit: SearchHit; term: string }) {
  const pattern = searchPattern(hit, term);
  if (!pattern) return hit.snippet;
  return hit.snippet.split(pattern).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

function BookSearch({
  reader,
  jump,
  lookup,
}: {
  reader: UnifiedReaderViewProps;
  jump: Props["jump"];
  lookup?: string;
}) {
  const [query, setQuery] = useState(lookup ?? "");
  const term = query.trim();
  const [result, setResult] = useState<{
    term: string;
    hits: readonly SearchHit[];
    error?: boolean;
  } | null>(null);
  useEffect(() => {
    if (!term) return;
    let active = true;
    const timer = window.setTimeout(
      () => {
        reader
          .onSearchBook(term)
          .then((hits) => {
            if (active) setResult({ term, hits });
          })
          .catch(() => {
            if (active) setResult({ term, hits: [], error: true });
          });
      },
      lookup ? 0 : 250,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [term, lookup, reader.onSearchBook]);
  return (
    <>
      {lookup ? (
        <div className="mb-4">
          <h3 className="ps-display-title break-words text-lg">{term}</h3>
          <Submit
            reader={reader}
            run={async () => {
              if (!(await reader.onOpenSystemLookup(term)))
                reader.onNotify("当前设备无法打开系统词典");
            }}
          >
            使用系统词典查词
          </Submit>
          <h3 className="mt-5">本书出场记录</h3>
        </div>
      ) : (
        <input
          type="search"
          className="reader-field"
          autoFocus
          aria-label="书内关键词"
          placeholder="输入书内关键词…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {term && (
        <div aria-live="polite">
          {result?.term !== term ? (
            <p>正在搜索…</p>
          ) : result.error ? (
            <p>搜索失败，请重试</p>
          ) : !result.hits.length ? (
            <p>本书中未找到相关内容</p>
          ) : (
            result.hits.map((hit, i) => (
              <button
                type="button"
                key={`${hit.chapterIndex}-${hit.paragraphIndex}-${i}`}
                className="reader-row reader-entry"
                onClick={() => {
                  const chapter = reader.chapters.find((ch) => ch.index === hit.chapterIndex);
                  if (!chapter) {
                    reader.onNotify("未找到原章节，请重新搜索");
                    return;
                  }
                  const location = { chapterIndex: chapter.index, chapterKey: chapter.key };
                  const paragraph = chapter.paragraphs.find((p) => p.index === hit.paragraphIndex);
                  if (!paragraph) {
                    jump(location);
                    reader.onNotify("未找到原段落，已定位到章节");
                    return;
                  }
                  const offset = searchPattern(hit, term)?.exec(paragraph.text)?.index;
                  jump({
                    ...location,
                    paragraphIndex: paragraph.index,
                    ...(offset !== undefined && { startUtf16: offset }),
                  });
                  if (offset === undefined) reader.onNotify("未找到原词，已按段落定位");
                }}
              >
                <strong>
                  {hit.chapterTitle} · 第 {hit.paragraphIndex + 1} 段
                </strong>
                <span>
                  <Match hit={hit} term={term} />
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </>
  );
}

function Memo({ reader, close }: Pick<Props, "reader" | "close">) {
  const [initial] = useState(reader.book.bookMemo ?? "");
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const submitted = useRef<string | null>(null);
  useLayoutEffect(() => {
    return () => {
      submitted.current = null;
    };
  }, []);

  function dismiss() {
    if (submitted.current !== null) return;
    if (draft !== initial && !window.confirm("全书备忘尚未保存，确定要放弃修改吗？")) return;
    close();
  }
  useBackHandler(true, dismiss);

  async function save() {
    if (submitted.current !== null) return;
    submitted.current = draft;
    setSaving(true);
    try {
      await reader.onUpdateBookMemo(draft.trim());
    } catch {
      if (submitted.current === null) return;
      submitted.current = null;
      setSaving(false);
      reader.onNotify("备忘保存失败，请重试", "error");
      return;
    }
    if (submitted.current !== draft) return;
    reader.onNotify("全书备忘已保存", "success");
    close();
  }

  return (
    <WarmDialog open title="全书备忘" subtitle={`《${reader.book.title}》`} onClose={dismiss}>
      <textarea
        className="reader-field"
        rows={6}
        aria-label="全书备忘内容"
        readOnly={saving}
        value={draft}
        onChange={(e) => {
          if (submitted.current === null) setDraft(e.target.value);
        }}
        placeholder="记录人物关系、线索或阅读随想…"
      />
      <div className="mt-3 flex justify-end gap-3">
        <button type="button" className="reader-action" onClick={dismiss} disabled={saving}>
          取消
        </button>
        <button type="button" className="reader-action" onClick={save} disabled={saving}>
          {saving ? "正在保存…" : "保存备忘"}
        </button>
      </div>
    </WarmDialog>
  );
}

function PersonalMark({
  reader,
  mark,
  jump,
  openExcerpt,
}: Pick<Props, "reader" | "jump" | "openExcerpt"> & {
  mark: ReaderHighlightMark;
}) {
  const edits = useContext(NoteEditsContext);
  const [draft, setDraft] = useState<{ text: string; initial: string } | null>(null);
  const dirty = draft !== null && draft.text !== draft.initial;
  useLayoutEffect(() => {
    if (dirty) return edits?.register();
  }, [dirty, edits]);
  const coReading = reader.book.origin === "coreading";
  const published = coReading && mark.visibility === "public";
  const limit = coReading ? BUBBLE_BODY_MAX_LENGTH : PERSONAL_NOTE_MAX_LENGTH;
  const tooLong = (draft?.text.length ?? 0) > limit;
  const cancel = () => {
    if (dirty && !window.confirm("笔记尚未保存，确定要放弃修改吗？")) return;
    setDraft(null);
  };
  return (
    <article className="reader-row">
      <button
        type="button"
        className="reader-entry"
        disabled={mark.anchorState === "detached" || mark.bookId !== reader.book.id}
        onClick={() => {
          const target = resolveNoteJumpTarget(mark, reader.chapters);
          if (target.kind === "detached") {
            reader.onNotify("未找到原章节");
            return;
          }
          if (target.kind === "chapter" && target.notice) {
            jump(target.position);
            reader.onNotify(target.notice);
            return;
          }
          jump({ ...target.position, status: mark.anchorState });
        }}
      >
        {mark.anchorState !== "detached" && <span className="ps-marginalia">{mark.exact}</span>}
        {mark.anchorState === "needs_relocation" && (
          <span className="ps-ui-label">原文位置已变化，查看章节</span>
        )}
        {mark.anchorState === "detached" && <span className="ps-ui-label">仅保留笔记</span>}
        {draft === null && mark.note && <strong>{mark.note}</strong>}
      </button>
      {draft !== null ? (
        <>
          {published && <p className="ps-ui-label">这里只修改本机笔记，已发布的批注保持原样。</p>}
          <textarea
            autoFocus
            className="reader-field"
            aria-label="编辑笔记内容"
            aria-invalid={tooLong}
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
          />
          {tooLong && <p role="alert">内容超过 {limit} 个字符，请缩短后再保存。</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="reader-action" onClick={cancel}>
              取消
            </button>
            <Submit
              reader={reader}
              disabled={tooLong}
              run={async () => {
                if (tooLong) return;
                // Preserve the original anchor, even while a different chapter is on screen.
                const source = editableMark(mark);
                await reader.onUpsertMark({ ...source, note: draft.text.trim() });
                setDraft((current) =>
                  !current || current === draft ? null : { ...current, initial: draft.text.trim() },
                );
                if (published) reader.onNotify("已保存本机笔记，已发布的批注未修改。");
              }}
            >
              {published ? "保存本机笔记" : "保存笔记"}
            </Submit>
          </div>
        </>
      ) : mark.anchorState !== "detached" ? (
        <div className="flex flex-wrap justify-end gap-2">
          {mark.anchorState === "attached" &&
            mark.bookId === reader.book.id &&
            mark.exact.trim() && (
              <button type="button" className="reader-action" onClick={() => openExcerpt(mark)}>
                书摘图
              </button>
            )}
          <button
            type="button"
            className="reader-action"
            onClick={() => setDraft({ text: mark.note, initial: mark.note })}
          >
            编辑笔记
          </button>
          <Submit reader={reader} run={() => reader.onDeleteMark(mark.id, mark.partition)}>
            删除
          </Submit>
        </div>
      ) : null}
    </article>
  );
}

function PersonalNotes({
  reader,
  jump,
  openExcerpt,
}: Pick<Props, "reader" | "jump" | "openExcerpt">) {
  const groups = useMemo(() => {
    const byChapter = new Map<number, ReaderHighlightMark[]>();
    for (const mark of reader.marks) {
      const group = byChapter.get(mark.chapterIndex) ?? [];
      group.push(mark);
      byChapter.set(mark.chapterIndex, group);
    }
    return Array.from(byChapter).sort(([a], [b]) => a - b);
  }, [reader.marks]);
  if (!groups.length) return <p>选中正文即可划线或写笔记。</p>;
  return groups.map(([index, items]) => (
    <section key={index}>
      <h3 className="ps-display-title mt-4">{items[0]!.chapterTitle}</h3>
      {items.map((mark) => (
        <PersonalMark
          key={(mark.partition ?? "legacy") + ":" + mark.id}
          reader={reader}
          jump={jump}
          openExcerpt={openExcerpt}
          mark={mark}
        />
      ))}
    </section>
  ));
}

function Composer({
  reader,
  chapter,
  paragraphIndex,
}: {
  reader: UnifiedReaderViewProps;
  chapter: ReaderChapter;
  paragraphIndex: number;
}) {
  const { draft, write, clearSubmitted } = useBubbleDraft(
    reader.book.id,
    chapter.key,
    paragraphIndex,
  );
  const whole = paragraphIndex === -1;
  const paragraph = chapter.paragraphs.find((p) => p.index === paragraphIndex);
  const text = whole ? "" : (paragraph?.text ?? "");
  const quoteText = text.slice(0, 180).replace(/[\uD800-\uDBFF]$/, "");
  const label = whole ? "写整章批注" : `写第 ${paragraphIndex + 1} 段批注`;
  const body = draft?.text.trim() ?? "";
  const tooLong = (draft?.text.length ?? 0) > BUBBLE_BODY_MAX_LENGTH;
  return (
    <div className="my-3">
      <textarea
        className="reader-field"
        rows={2}
        aria-label={label}
        aria-invalid={tooLong}
        placeholder={`${label}…`}
        value={draft?.text ?? ""}
        onChange={(e) => write(e.target.value)}
      />
      {tooLong && (
        <p role="alert">批注不能超过 {BUBBLE_BODY_MAX_LENGTH} 个字符，请缩短后再发送。</p>
      )}
      <div className="flex justify-end">
        <Submit
          reader={reader}
          disabled={!body || tooLong}
          run={async () => {
            if (!body || tooLong) return;
            await reader.onCreateCoReadingBubble({
              chapterIndex: chapter.index,
              paragraphIndex,
              quoteText,
              charOffsetStart: 0,
              charOffsetEnd: quoteText.length,
              quotePrefix: "",
              quoteSuffix: text
                .slice(quoteText.length, quoteText.length + 24)
                .replace(/[\uD800-\uDBFF]$/, ""),
              body,
              visibility: "public",
            });
            clearSubmitted();
            reader.onNotify("批注已发送", "success");
          }}
        >
          {whole ? "发送整章批注" : "发送批注"}
        </Submit>
      </div>
    </div>
  );
}

function BubbleLike({ reader, bubble }: Pick<Props, "reader"> & { bubble: Bubble }) {
  const [override, setOverride] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  // Keep a successful local choice until the refreshed list reflects it.
  useEffect(() => {
    if (!pending && override === bubble.viewerLiked) setOverride(null);
  }, [pending, override, bubble.viewerLiked]);
  const liked = override ?? bubble.viewerLiked;
  const count = Math.max(0, bubble.likeCount + Number(liked) - Number(bubble.viewerLiked));
  async function toggle() {
    if (pending) return;
    setFailed(false);
    setOverride(!liked);
    setPending(true);
    try {
      await reader.onToggleBubbleLike(bubble.id);
    } catch {
      setOverride(override);
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      {failed && (
        <span role="alert" className="ps-ui-label">
          未能更新，请重试
        </span>
      )}
      <button
        type="button"
        className="reader-reaction"
        aria-pressed={liked}
        aria-busy={pending}
        aria-disabled={pending}
        onClick={toggle}
      >
        {liked ? "取消赞" : "赞"} · {count}
      </button>
    </>
  );
}

function ThreadActions({
  reader,
  bubble,
  replyOpen,
  toggleReply,
}: Pick<Props, "reader"> & {
  bubble: Bubble;
  replyOpen: boolean;
  toggleReply: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const withdraw = reader.onWithdrawBubble;
  const own = bubble.isMine === true && !!withdraw;
  async function remove() {
    if (!own || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await withdraw(bubble.id);
      setConfirm(false);
      reader.onNotify("批注已撤回", "success");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="reader-thread-actions">
      {own && (
        <button
          type="button"
          className="reader-reaction"
          aria-expanded={confirm}
          disabled={busy}
          onClick={() => {
            setConfirm(!confirm);
            setFailed(false);
          }}
        >
          撤回
        </button>
      )}
      {bubble.visibility === "public" && (
        <>
          <BubbleLike reader={reader} bubble={bubble} />
          <button type="button" className="reader-reaction" onClick={toggleReply}>
            {replyOpen ? "取消回复" : "回复"}
          </button>
        </>
      )}
      {own && confirm && (
        <div className="reader-confirm" role="group" aria-label="撤回这条批注">
          <span role={failed ? "alert" : "status"}>
            {failed ? "撤回失败，请重试。" : "确定撤回这条批注吗？"}
          </span>
          <button
            type="button"
            className="reader-reaction"
            disabled={busy}
            onClick={() => setConfirm(false)}
          >
            取消
          </button>
          <button type="button" className="reader-action" disabled={busy} onClick={remove}>
            {busy ? "正在撤回…" : "确认撤回"}
          </button>
        </div>
      )}
    </div>
  );
}

function Thread({ reader, chapter, bubble, jump }: Subject & { bubble: Bubble }) {
  const { draft, write, clearSubmitted } = useBubbleDraft(
    reader.book.id,
    chapter.key,
    bubble.paragraphIndex,
    bubble.id,
  );
  const [collapsed, setCollapsed] = useState(false);
  const withdrawn = bubble.isWithdrawnPlaceholder || bubble.revision === 2;
  const replyOpen = !withdrawn && !!draft && !collapsed && bubble.visibility === "public";
  const body = draft?.text.trim() ?? "";
  const tooLong = (draft?.text.length ?? 0) > BUBBLE_BODY_MAX_LENGTH;
  function jumpToLocation() {
    const { paragraphIndex, quoteText } = bubble;
    const whole = paragraphIndex === -1;
    const startUtf16 = whole ? 0 : (bubble.charOffsetStart ?? 0);
    const endUtf16 = bubble.charOffsetEnd ?? startUtf16 + quoteText.length;
    const text = chapter.paragraphs.find((p) => p.index === paragraphIndex)?.text;
    const matches =
      whole ||
      (Number.isSafeInteger(startUtf16) &&
        startUtf16 >= 0 &&
        endUtf16 === startUtf16 + quoteText.length &&
        text?.slice(startUtf16, endUtf16) === quoteText);
    jump({
      chapterIndex: bubble.chapterIndex,
      chapterKey: chapter.key,
      paragraphIndex,
      startUtf16,
      status: matches ? "attached" : "needs_relocation",
    });
  }

  return (
    <article className="reader-row py-3">
      <div className="flex items-center justify-between gap-2">
        <strong>{bubble.authorName}</strong>
        <button type="button" className="reader-action" onClick={jumpToLocation}>
          {bubble.paragraphIndex === -1 ? "整章批注" : `第 ${bubble.paragraphIndex + 1} 段`}
        </button>
      </div>
      {bubble.quoteText && (
        <blockquote className="ps-marginalia m-0 text-[var(--ink-secondary)]">
          {bubble.quoteText}
        </blockquote>
      )}
      <p className="whitespace-pre-wrap">{bubble.body}</p>
      {bubble.replies.map((r) => (
        <p key={r.id} className="border-l border-[var(--border-hair)] pl-3">
          {r.authorName} · {r.body}
        </p>
      ))}
      {!withdrawn && (
        <ThreadActions
          reader={reader}
          bubble={bubble}
          replyOpen={replyOpen}
          toggleReply={() => {
            if (!draft) write("");
            setCollapsed(replyOpen);
          }}
        />
      )}
      {replyOpen && (
        <div className="mt-2 flex items-center gap-2">
          <input
            className="reader-field"
            aria-label={`回复${bubble.authorName}`}
            aria-invalid={tooLong}
            value={draft.text}
            onChange={(e) => write(e.target.value)}
            placeholder="写回复…"
          />
          <Submit
            reader={reader}
            disabled={!body || tooLong}
            run={async () => {
              if (!body || tooLong) return;
              await reader.onReplyCoReadingBubble(bubble.id, body);
              clearSubmitted();
            }}
          >
            发送
          </Submit>
        </div>
      )}
      {replyOpen && tooLong && (
        <p role="alert">回复不能超过 {BUBBLE_BODY_MAX_LENGTH} 个字符，请缩短后再发送。</p>
      )}
    </article>
  );
}

function readerRef(bubble: Bubble) {
  return "readerRef" in bubble && typeof bubble.readerRef === "string" && bubble.readerRef
    ? bubble.readerRef
    : bubble.authorFilterKey;
}

function Discussion({
  reader,
  chapter,
  jump,
  paragraphs,
}: Subject & { paragraphs?: readonly number[] }) {
  const [author, setAuthor] = useState("");
  const [target, setTarget] = useState(paragraphs?.[0] ?? -1);
  const items = reader.coReadingBubbles.filter(
    (b) =>
      b.chapterIndex === chapter.index && (!paragraphs || paragraphs.includes(b.paragraphIndex)),
  );
  const authors = new Map(items.map((b) => [readerRef(b), b.authorName]));
  const effectiveAuthor = authors.has(author) ? author : "";
  const visible = effectiveAuthor ? items.filter((b) => readerRef(b) === effectiveAuthor) : items;
  return (
    <>
      <div className="ps-display-title mb-2">{chapter.title}</div>
      {authors.size > 0 && (
        <select
          className="reader-field"
          aria-label="按读者筛选"
          value={effectiveAuthor}
          onChange={(e) => setAuthor(e.target.value)}
        >
          <option value="">全部读者</option>
          {Array.from(authors, ([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      )}
      {paragraphs && paragraphs.length > 1 && (
        <select
          className="reader-field mt-2"
          value={target}
          aria-label="选择批注段落"
          onChange={(e) => setTarget(Number(e.target.value))}
        >
          {paragraphs.map((p) => (
            <option key={p} value={p}>
              第 {p + 1} 段
            </option>
          ))}
        </select>
      )}
      <Composer key={target} reader={reader} chapter={chapter} paragraphIndex={target} />
      {!visible.length && <p>暂无批注</p>}
      {visible.map((b) => (
        <Thread reader={reader} chapter={chapter} jump={jump} key={b.id} bubble={b} />
      ))}
    </>
  );
}

function Notes({
  reader,
  chapter,
  jump,
  openMemo,
  openExcerpt,
}: Subject & Pick<Props, "openMemo" | "openExcerpt">) {
  const [shared, setShared] = useState(false);
  const edits = useContext(NoteEditsContext);
  return (
    <>
      <details className="mb-3 border-b border-[var(--border-hair)]">
        <summary className="min-h-11 cursor-pointer py-3">全书备忘</summary>
        <p className="whitespace-pre-wrap">{reader.book.bookMemo || "还没有备忘"}</p>
        <button type="button" className="reader-action mb-2" onClick={openMemo}>
          编辑全书备忘
        </button>
      </details>
      {reader.book.origin === "coreading" && (
        <Tabs
          labels={["我的笔记", "共读批注"]}
          second={shared}
          select={(next) => {
            if (next !== shared && edits?.confirmClose() !== false) setShared(next);
          }}
        />
      )}
      {shared ? (
        <Discussion key={chapter.key} reader={reader} chapter={chapter} jump={jump} />
      ) : (
        <PersonalNotes reader={reader} jump={jump} openExcerpt={openExcerpt} />
      )}
    </>
  );
}

const textEncodings = [
  ["auto", "自动检测"],
  ["utf-8", "UTF-8"],
  ["gb18030", "GB18030 (简中)"],
  ["big5", "Big5 (繁中)"],
  ["shift_jis", "Shift-JIS (日文)"],
] as const;

function EncodingDrawer({ reader, close }: Pick<Props, "reader" | "close">) {
  const reload = reader.onReloadWithEncoding;
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState(false);
  async function choose(value: (typeof textEncodings)[number][0]) {
    if (!reload || busy) return;
    setBusy(value);
    setFailed(false);
    try {
      await reload(value);
      close();
      reader.onNotify("已重新打开本书", "success");
    } catch {
      setFailed(true);
    } finally {
      setBusy("");
    }
  }
  return (
    <WarmDrawer
      open
      title="文本编码"
      onClose={() => {
        if (!busy) close();
      }}
      autoHeightDesktop
      desktopFloating
    >
      <div className="reader-side">
        <p className="mb-2 text-[var(--ink-secondary)]" role="status">
          {reload ? "文字显示异常时，可换一种编码重新打开本书。" : "当前版本暂不支持切换文本编码。"}
        </p>
        {textEncodings.map(([value, label]) => (
          <button
            className="reader-encoding"
            key={value}
            type="button"
            disabled={!reload || !!busy}
            onClick={() => choose(value)}
          >
            {label}
            {busy === value && <span role="status">正在打开…</span>}
          </button>
        ))}
        {failed && (
          <p role="alert" className="mt-3">
            请确认原文件仍可读取，或选择其他编码。已保留原来的内容。
          </p>
        )}
      </div>
    </WarmDrawer>
  );
}

export function ReaderSideDrawers(props: Props) {
  const { reader, panel, close, jump } = props;
  if (panel === "encoding") return <EncodingDrawer reader={reader} close={close} />;
  if (panel === "memo") return <Memo key={reader.book.id} reader={reader} close={close} />;
  const title =
    panel === "toc"
      ? "目录与书签"
      : panel === "notes"
        ? "笔记与批注"
        : panel === "search"
          ? "书内搜索"
          : "term" in panel
            ? "查词"
            : "段落批注";
  const paragraphs =
    typeof panel === "object" && "paragraphs" in panel && panel.chapterKey === props.chapter.key
      ? panel.paragraphs
      : undefined;
  const body = (
    <div className="reader-side">
      {panel === "toc" ? (
        <Contents key={reader.book.id} {...props} />
      ) : panel === "notes" ? (
        <NoteEditsContext value={props.noteEdits}>
          <Notes {...props} />
        </NoteEditsContext>
      ) : panel === "search" ? (
        <BookSearch reader={reader} jump={jump} />
      ) : "term" in panel ? (
        <BookSearch reader={reader} jump={jump} lookup={panel.term} />
      ) : (
        <Discussion
          key={JSON.stringify([props.chapter.key, paragraphs])}
          {...props}
          {...(paragraphs ? { paragraphs } : {})}
        />
      )}
    </div>
  );
  return props.paneMode ? (
    <PinnedReaderPane title={title} close={close} mode={props.paneMode}>
      {body}
    </PinnedReaderPane>
  ) : (
    <WarmDrawer open title={title} onClose={close}>
      {body}
    </WarmDrawer>
  );
}
