import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, WarmDrawer, WarmSwitch } from "@/components/primitives";
import { circlePolicyBits, isProgressPercent, useBackHandler } from "@/ports/client-port";
import type { CoReadingViewProps } from "./CoReadingView";
import {
  control,
  Feedback,
  field,
  hasNul,
  usePendingAction,
  visibleText,
} from "./CommunityControls";

type ComposerProps = {
  view: CoReadingViewProps;
  onClose: () => void;
};

export function bookAuthor(name: string) {
  const author = name.trim();
  return author === "未知作者" || author === "Unknown author" ? "" : author;
}

export function CircleComposers({ mode, ...props }: ComposerProps & { mode: "excerpt" | "list" }) {
  return mode === "excerpt" ? <ExcerptComposer {...props} /> : <ListComposer {...props} />;
}

function ComposerForm({
  title,
  dirty,
  pending,
  valid,
  submitLabel,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  dirty: boolean;
  pending: boolean;
  valid: boolean;
  submitLabel: string;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  function dismiss() {
    if (pending) return;
    if (dirty && !window.confirm("内容尚未发布，确定要放弃编辑吗？")) return;
    onClose();
  }
  useBackHandler(true, dismiss);
  return (
    <WarmDrawer
      open
      title={title}
      onClose={dismiss}
      autoHeightDesktop
      maxHeightClass="max-h-[92dvh] [--ps-radius-drawer:18px]"
    >
      <form
        aria-busy={pending}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !pending) onSubmit();
        }}
      >
        <fieldset disabled={pending} className={stack}>
          {children}
          <div className="flex justify-end gap-3 border-t border-[var(--border-hair)] pt-3">
            <button type="button" className={composerControl} onClick={dismiss}>
              取消
            </button>
            <button type="submit" className="ps-action-btn" disabled={!valid || pending}>
              {pending ? "发布中…" : submitLabel}
            </button>
          </div>
        </fieldset>
      </form>
    </WarmDrawer>
  );
}

const stack =
  "ps-ui-label m-0 grid min-w-0 gap-3 border-0 p-0 text-[13px] [&_label]:min-w-0 [&_label>*]:mt-1";
const composerField = field
  .replace("rounded-[2px]", "rounded-[5px]")
  .replace("bg-[var(--bg-page)]", "bg-[var(--bg-sheet)]");
const composerControl = control.replace("rounded-[2px]", "rounded-[5px]");

type ExcerptSourceState = "manual" | "personal" | "coreading" | "revoked";

function sourceState(
  book: CoReadingViewProps["shelfBooks"][number] | undefined,
  lobbyBooks: CoReadingViewProps["lobbyBooks"],
): ExcerptSourceState {
  if (!book) return "manual";
  if (book.coReadingTakenDown) return "revoked";
  if (book.origin === "local") return "personal";
  const lobbyBook = lobbyBooks.find(
    (item) => item.id === (book.coReadingBookId ?? book.id) || item.slug === book.coReadingSlug,
  );
  return lobbyBook?.status === "taken_down" ? "revoked" : "coreading";
}

function handoffBook(
  initial: CoReadingViewProps["initialComposerQuote"],
  shelfBooks: CoReadingViewProps["shelfBooks"],
) {
  if (!initial) return undefined;
  const title = visibleText(initial.bookTitle);
  const author = visibleText(bookAuthor(initial.bookAuthor));
  const matches = shelfBooks.filter((book) => {
    if (visibleText(book.title) !== title) return false;
    const bookName = visibleText(bookAuthor(book.author));
    return !author || bookName === author;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function ExcerptComposer({ view, onClose }: ComposerProps) {
  const { initialComposerQuote: initial, onPublishExcerpt, shelfBooks } = view;
  const initialBook = handoffBook(initial, shelfBooks);
  const initialBookRef = useRef(initialBook);
  const [bookId, setBookId] = useState(initialBook?.id ?? "");
  const [handoffActive, setHandoffActive] = useState(!!initial?.quote);
  const [title, setTitle] = useState(initial?.bookTitle ?? "");
  const [author, setAuthor] = useState(bookAuthor(initial?.bookAuthor ?? ""));
  const [quote, setQuote] = useState(initial?.quote ?? "");
  const [comment, setComment] = useState("");
  const [shareTitle, setShareTitle] = useState(true);
  const [shareAuthor, setShareAuthor] = useState(true);
  const [shareProgress, setShareProgress] = useState(false);
  const { pending, error, run } = usePendingAction();
  const dirty =
    !!bookId ||
    title !== (initial?.bookTitle ?? "") ||
    author !== bookAuthor(initial?.bookAuthor ?? "") ||
    quote !== (initial?.quote ?? "") ||
    !!comment ||
    !shareTitle ||
    !shareAuthor ||
    shareProgress;
  const withdrawn = view.lobbyBooks.filter((book) => book.status === "taken_down");
  const books = shelfBooks.filter(
    (book) =>
      book.origin === "local" &&
      !book.coReadingTakenDown &&
      !withdrawn.some(
        (row) => row.id === (book.coReadingBookId ?? book.id) || row.slug === book.coReadingSlug,
      ),
  );
  const selectedShelfBook = shelfBooks.find((book) => book.id === bookId);
  const chosen = books.find((b) => b.id === bookId);
  const fallbackBook =
    !selectedShelfBook && initialBookRef.current?.id === bookId
      ? initialBookRef.current
      : undefined;
  const selectedSource = sourceState(fallbackBook ?? selectedShelfBook, view.lobbyBooks);
  const handoffSource = sourceState(initialBookRef.current, view.lobbyBooks);
  const source = bookId ? selectedSource : handoffActive ? handoffSource : "manual";
  const progress = chosen?.progressPercent;
  const includeProgress = shareProgress && isProgressPercent(progress);
  const policyMask =
    (shareTitle ? circlePolicyBits.title : 0) |
    (shareAuthor ? circlePolicyBits.author : 0) |
    (includeProgress ? circlePolicyBits.progress : 0);
  const quoteText = visibleText(quote);
  const commentary = visibleText(comment);
  const quoted = Array.from(quoteText).length;
  const length = Array.from(commentary).length;
  const hasInvalidText = [title, author, quote, comment].some(hasNul);
  const sourceError =
    source === "revoked"
      ? "这段引文来自已下架的共读书，已清除引文，不能发布。"
      : source === "coreading"
        ? "共读原文不能作为普通摘句分享，请使用共读批注。"
        : quoteText && source === "personal" && !chosen
          ? "个人书籍已不可用，请重新选择书目。"
          : quoteText && source !== "personal"
            ? "普通摘句只能来自你的个人书籍，请选择个人书籍。"
            : "";
  const invalid = hasInvalidText
    ? "内容含有无效字符。"
    : sourceError ||
      (!policyMask
        ? "请至少选择一项公开信息。"
        : quoted > 300
          ? "摘句请控制在 300 字以内。"
          : length > 1000
            ? "短评请控制在 1000 字以内。"
            : "");
  const valid =
    !invalid && !!(quoteText || commentary) && (!quoteText || (source === "personal" && !!chosen));
  useEffect(() => {
    if (source === "revoked" && quote) setQuote("");
  }, [quote, source]);
  return (
    <ComposerForm
      title="发摘句短评"
      dirty={dirty}
      pending={pending}
      valid={valid}
      submitLabel="发布到书友圈"
      onClose={onClose}
      onSubmit={() => {
        void run(
          () =>
            onPublishExcerpt({
              ...(chosen ? { bookId: chosen.id } : {}),
              bookTitle: shareTitle ? (chosen?.title ?? visibleText(title)) : "",
              bookAuthor: shareAuthor ? bookAuthor(chosen?.author ?? visibleText(author)) : "",
              ...(includeProgress ? { progressPercent: progress } : {}),
              quoteText,
              commentary,
              policyMask,
            }),
          "发布失败，请重试。",
          onClose,
        );
      }}
    >
      {!!books.length || !!bookId ? (
        <label>
          书目
          <select
            value={bookId}
            className={composerField}
            onChange={(e) => {
              setBookId(e.target.value);
              setHandoffActive(false);
              setShareProgress(false);
              setQuote("");
            }}
          >
            <option value="">手动填写书名和作者</option>
            {bookId && !chosen && (
              <option value={bookId} disabled>
                当前来源不可用
              </option>
            )}
            {books.map((book) => (
              <option key={book.id} value={book.id}>
                《{book.title}》{bookAuthor(book.author) && ` · ${bookAuthor(book.author)}`}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {!chosen && (
        <div className="grid grid-cols-2 gap-3">
          <label>
            书名
            <input
              className={composerField}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label>
            作者
            <input
              className={composerField}
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
            />
          </label>
        </div>
      )}
      <label>
        摘句 <span className="ps-tabular float-right text-[12px]">{quoted} / 300</span>
        <textarea
          className={composerField + " ps-marginalia"}
          rows={3}
          aria-invalid={quoted > 300}
          value={quote}
          onChange={(e) => setQuote(e.target.value)}
        />
      </label>
      <label>
        短评 <span className="ps-tabular float-right text-[12px]">{length} / 1000</span>
        <textarea
          className={composerField + " ps-prose"}
          rows={3}
          placeholder="摘句与短评至少填写一项"
          aria-invalid={length > 1000}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
      </label>
      <div className="grid gap-2 border-y border-[var(--border-hair)] py-3">
        <WarmSwitch label="公开书名" checked={shareTitle} onCheckedChange={setShareTitle} />
        <WarmSwitch label="公开作者" checked={shareAuthor} onCheckedChange={setShareAuthor} />
        {isProgressPercent(progress) && (
          <WarmSwitch
            label="公开阅读进度"
            checked={shareProgress}
            onCheckedChange={setShareProgress}
          />
        )}
      </div>
      <Feedback error={invalid || error} />
    </ComposerForm>
  );
}

const blank = (id: number) => ({ id, title: "", author: "", recommendation: "" });
function ListComposer({ view, onClose }: ComposerProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [items, setItems] = useState([blank(1)]);
  const nextId = useRef(2);
  const { run, pending, error } = usePendingAction();
  const dirty =
    !!title ||
    !!description ||
    items.length !== 1 ||
    items.some((item) => item.title || item.author || item.recommendation);
  function move(index: number, offset: number) {
    setItems((prev) => {
      const next = prev.slice();
      const [row] = next.splice(index, 1);
      if (row) next.splice(index + offset, 0, row);
      return next;
    });
  }
  const rows = items.map((item) => ({
    title: visibleText(item.title),
    author: visibleText(item.author),
    recommendation: visibleText(item.recommendation),
  }));
  const duplicate =
    new Set(rows.map((r) => JSON.stringify([r.title, r.author]))).size !== rows.length;
  const trimmedTitle = visibleText(title);
  const trimmedDescription = visibleText(description);
  const hasInvalidText = [
    title,
    description,
    ...items.flatMap((item) => [item.title, item.author, item.recommendation]),
  ].some(hasNul);
  const titleTooLong = Array.from(trimmedTitle).length > 256;
  const invalid = hasInvalidText
    ? "内容含有无效字符。"
    : titleTooLong
      ? "书单标题不能超过 256 个字符。"
      : duplicate
        ? "同一本书只需添加一次。"
        : "";
  const valid = !!trimmedTitle && !invalid && rows.length > 0 && rows.every((row) => row.title);
  return (
    <ComposerForm
      title="新建书单"
      dirty={dirty}
      pending={pending}
      valid={valid}
      submitLabel="发布书单"
      onClose={onClose}
      onSubmit={() => {
        void run(
          () =>
            view.onPublishBookList({
              title: trimmedTitle,
              description: trimmedDescription,
              items: rows,
            }),
          "书单未发布，请重试。",
          onClose,
        );
      }}
    >
      <label>
        书单标题
        <input
          required
          maxLength={256}
          aria-invalid={titleTooLong}
          className={composerField}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        导语
        <textarea
          rows={2}
          className={composerField}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <span className="text-[var(--ink-secondary)]">书单会公开书名、作者和推荐语。</span>
      {items.map((item, index) => (
        <div
          key={item.id}
          className="@container space-y-2 border-t border-[var(--border-hair)] py-3"
        >
          <div className="flex items-center">
            <span className="ps-tabular mr-auto text-[var(--ink-muted)]">
              {String(index + 1).padStart(2, "0")}
            </span>
            <button
              type="button"
              aria-label={`上移第 ${index + 1} 本`}
              className={composerControl}
              disabled={index === 0}
              onClick={() => move(index, -1)}
            >
              <Icon name="chevron-down" className="rotate-180" size={17} />
            </button>
            <button
              type="button"
              aria-label={`下移第 ${index + 1} 本`}
              className={composerControl}
              disabled={index === items.length - 1}
              onClick={() => move(index, 1)}
            >
              <Icon name="chevron-down" size={17} />
            </button>
            <button
              type="button"
              aria-label={`移除第 ${index + 1} 本`}
              className={composerControl}
              onClick={() => setItems((prev) => prev.filter((r) => r.id !== item.id))}
            >
              <Icon name="trash" size={16} />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 @min-[300px]:grid-cols-2">
            {(
              [
                ["title", "书名"],
                ["author", "作者"],
                ["recommendation", "推荐语"],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className={key === "recommendation" ? "@min-[300px]:col-span-2" : ""}
              >
                {label}
                <input
                  className={composerField}
                  required={key === "title"}
                  value={item[key]}
                  onChange={(e) => {
                    const value = e.target.value;
                    setItems((prev) =>
                      prev.map((row) => (row.id === item.id ? { ...row, [key]: value } : row)),
                    );
                  }}
                />
              </label>
            ))}
          </div>
        </div>
      ))}
      <button
        type="button"
        className="ps-action-btn inline-flex items-center gap-1.5 px-3"
        disabled={items.length >= 100}
        onClick={() => {
          const row = blank(nextId.current++);
          setItems((prev) => [...prev, row]);
        }}
      >
        <Icon name="plus" size={15} />
        添加书目
      </button>
      <Feedback error={invalid || error} />
    </ComposerForm>
  );
}
