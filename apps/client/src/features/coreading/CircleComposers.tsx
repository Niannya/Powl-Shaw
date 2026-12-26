import { useRef, useState, type ReactNode } from "react";
import { ArictiaButton, Icon, WarmDialog, WarmSwitch } from "@/components/primitives";
import { circlePolicyBits, isProgressPercent, useBackHandler } from "@/ports/client-port";
import type { CoReadingViewProps } from "./CoReadingView";
import { control, Feedback, field, pill, selected, usePendingAction } from "./CommunityControls";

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
    <WarmDialog open title={title} onClose={dismiss}>
      <form
        aria-busy={pending}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !pending) onSubmit();
        }}
      >
        <fieldset disabled={pending} className={stack}>
          {children}
          <div className="flex justify-end gap-3">
            <button type="button" className={control} onClick={dismiss}>
              取消
            </button>
            <ArictiaButton type="submit" disabled={!valid || pending}>
              {pending ? "发布中…" : submitLabel}
            </ArictiaButton>
          </div>
        </fieldset>
      </form>
    </WarmDialog>
  );
}

const stack =
  "ps-ui-label m-0 grid min-w-0 gap-3 border-0 p-0 text-[13px] [&_label]:min-w-0 [&_label>*]:mt-1";
function ExcerptComposer({ view, onClose }: ComposerProps) {
  const { initialComposerQuote: initial, onPublishExcerpt, shelfBooks } = view;
  const [bookId, setBookId] = useState("");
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
      !book.coReadingTakenDown &&
      !withdrawn.some(
        (row) => row.id === (book.coReadingBookId ?? book.id) || row.slug === book.coReadingSlug,
      ),
  );
  const chosen = books.find((b) => b.id === bookId);
  const progress = chosen?.progressPercent;
  const includeProgress = shareProgress && isProgressPercent(progress);
  const policyMask =
    (shareTitle ? circlePolicyBits.title : 0) |
    (shareAuthor ? circlePolicyBits.author : 0) |
    (includeProgress ? circlePolicyBits.progress : 0);
  const quoteText = quote.trim();
  const commentary = comment.trim();
  const quoted = Array.from(quoteText).length;
  const length = Array.from(commentary).length;
  const invalid = !policyMask
    ? "请至少选择一项公开信息。"
    : quoted > 300
      ? "摘句请控制在 300 字以内。"
      : length > 1000
        ? "短评请控制在 1000 字以内。"
        : "";
  const valid = !invalid && !!(quoteText || commentary);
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
              bookTitle: shareTitle ? (chosen?.title ?? title.trim()) : "",
              bookAuthor: shareAuthor ? bookAuthor(chosen?.author ?? author) : "",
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
      {!!books.length && (
        <label>
          书目
          <select
            value={bookId}
            className={field}
            onChange={(e) => {
              setBookId(e.target.value);
              setShareProgress(false);
            }}
          >
            <option value="">手动填写书名和作者</option>
            {books.map((book) => (
              <option key={book.id} value={book.id}>
                《{book.title}》{bookAuthor(book.author) && ` · ${bookAuthor(book.author)}`}
              </option>
            ))}
          </select>
        </label>
      )}
      {!chosen && (
        <div className="grid grid-cols-2 gap-3">
          <label>
            书名
            <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            作者
            <input className={field} value={author} onChange={(e) => setAuthor(e.target.value)} />
          </label>
        </div>
      )}
      <label>
        摘句 <span className="ps-tabular float-right text-[12px]">{quoted} / 300</span>
        <textarea
          className={field + " ps-marginalia"}
          rows={3}
          aria-invalid={quoted > 300}
          value={quote}
          onChange={(e) => setQuote(e.target.value)}
        />
      </label>
      <label>
        短评 <span className="ps-tabular float-right text-[12px]">{length} / 1000</span>
        <textarea
          className={field + " ps-prose"}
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
    title: item.title.trim(),
    author: item.author.trim(),
    recommendation: item.recommendation.trim(),
  }));
  const duplicate =
    new Set(rows.map((r) => JSON.stringify([r.title, r.author]))).size !== rows.length;
  const trimmedTitle = title.trim();
  const titleTooLong = trimmedTitle.length > 256;
  const invalid = titleTooLong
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
              description: description.trim(),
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
          className={field}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        导语
        <textarea
          rows={2}
          className={field}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <span className="text-[var(--ink-secondary)]">书单会公开书名、作者和推荐语。</span>
      {items.map((item, index) => (
        <div
          key={item.id}
          className="space-y-2 rounded-[2px] border border-[var(--border-hair)] p-3"
        >
          <div className="flex items-center">
            <span className="ps-tabular mr-auto text-[var(--ink-muted)]">
              {String(index + 1).padStart(2, "0")}
            </span>
            <button
              type="button"
              aria-label={`上移第 ${index + 1} 本`}
              className={control}
              disabled={index === 0}
              onClick={() => move(index, -1)}
            >
              <Icon name="chevron-down" className="rotate-180" size={17} />
            </button>
            <button
              type="button"
              aria-label={`下移第 ${index + 1} 本`}
              className={control}
              disabled={index === items.length - 1}
              onClick={() => move(index, 1)}
            >
              <Icon name="chevron-down" size={17} />
            </button>
            <button
              type="button"
              aria-label={`移除第 ${index + 1} 本`}
              className={control}
              onClick={() => setItems((prev) => prev.filter((r) => r.id !== item.id))}
            >
              <Icon name="trash" size={16} />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ["title", "书名"],
                ["author", "作者"],
                ["recommendation", "推荐语"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className={key === "recommendation" ? "col-span-2" : ""}>
                {label}
                <input
                  className={field}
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
        className={pill + " " + selected}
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
