import { lazy, Suspense, useRef, useState } from "react";
import { HardcoverCover } from "./HardcoverCover";
import { Icon, WarmDialog } from "@/components/primitives";
import type { ShelfBook } from "@/ports/types";

const CoverCrop = lazy(() => import("./CoverCrop"));

export interface BookMetadataPatch {
  readonly title: string;
  readonly author: string;
  readonly description: string;
  readonly coverDataUrl?: string | null;
  readonly bookMemo: string;
}

type MetadataProps = Readonly<{
  book: ShelfBook;
  onClose: () => void;
  onSave: (patch: BookMetadataPatch) => Promise<void>;
}>;

export function BookMetadataDialog({
  book,
  onClose,
  onSave,
}: Omit<MetadataProps, "book"> & { readonly book: ShelfBook | null }) {
  return (
    <WarmDialog
      open={Boolean(book)}
      onClose={onClose}
      title="编辑书籍信息"
      subtitle="修改只保存在书架上，不会更改原文件。"
    >
      {book && <MetadataForm key={book.id} book={book} onClose={onClose} onSave={onSave} />}
    </WarmDialog>
  );
}

function MetadataForm({ book, onClose, onSave }: MetadataProps) {
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const [description, setDescription] = useState(book.description ?? "");
  const [bookMemo, setBookMemo] = useState(book.bookMemo ?? "");
  // The shelf URL may be a temporary reader URL. Only a crop or reset is writable.
  const [coverDataUrl, setCoverDataUrl] = useState<string | null>();
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [coverError, setCoverError] = useState(false);

  function restoreCover() {
    // A null override lets the native shelf resolve the original embedded cover again.
    setCoverDataUrl(null);
    setFile(null);
    setCoverError(false);
  }

  if (file) {
    return (
      <Suspense
        fallback={
          <p className="ps-ui-label" role="status">
            正在准备封面…
          </p>
        }
      >
        <CoverCrop
          file={file}
          onCancel={() => setFile(null)}
          onRestore={restoreCover}
          onApply={(url) => {
            setCoverDataUrl(url);
            setFile(null);
          }}
        />
      </Suspense>
    );
  }

  const restoring = coverDataUrl === null;
  const previewUrl = coverDataUrl === undefined ? (book.coverUrl ?? null) : coverDataUrl;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (submitting.current) return;
        submitting.current = true;
        setSaving(true);
        try {
          await onSave({
            title: title.trim() || book.title,
            author: author.trim(),
            description: description.trim(),
            ...(coverDataUrl !== undefined && { coverDataUrl }),
            bookMemo: bookMemo.trim(),
          });
        } finally {
          submitting.current = false;
          setSaving(false);
        }
      }}
    >
      <div className="flex items-start gap-4">
        <div className="w-[82px] shrink-0">
          <div className="aspect-[2/3]">
            <HardcoverCover book={{ ...book, title, author, coverUrl: previewUrl }} size="detail" />
          </div>
        </div>
        <div className="ps-ui-label flex min-w-0 flex-1 flex-col gap-1 text-[12px] text-[var(--ink-secondary)]">
          <label htmlFor="bookshelf-cover-input">封面图片</label>
          <button
            type="button"
            onClick={() => coverInputRef.current?.click()}
            disabled={saving}
            className="ps-ui-label inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 self-start rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-3 py-2 text-[13px] text-[var(--ink-primary)]"
          >
            <Icon name="image" size={15} />
            选择本地封面
          </button>
          <input
            ref={coverInputRef}
            id="bookshelf-cover-input"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/avif,image/gif,image/heic,image/heif"
            hidden
            onChange={(event) => {
              const selected = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (!selected) return;
              const valid =
                selected.size > 0 &&
                /^image\/(jpeg|png|webp|avif|gif|heic|heif)$/i.test(selected.type);
              setCoverError(!valid);
              if (valid) setFile(selected);
            }}
          />
          <button
            type="button"
            onClick={restoreCover}
            disabled={saving}
            className="ps-ui-label min-h-[44px] cursor-pointer border-0 bg-transparent px-1 text-left text-[12px] text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)]"
          >
            恢复原封面
          </button>
          {restoring && (
            <p className="m-0" role="status">
              保存后将恢复原封面。
            </p>
          )}
          {coverError && (
            <p role="alert" className="m-0 text-[var(--accent-vermilion-ink)]">
              无法读取图片，请换一张。
            </p>
          )}
        </div>
      </div>
      <label htmlFor="bookshelf-title" className="flex flex-col gap-1.5">
        <span className="ps-ui-label text-[12px] text-[var(--ink-secondary)]">书名</span>
        <input
          id="bookshelf-title"
          readOnly={saving}
          required
          type="text"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px] text-[var(--ink-primary)]"
        />
      </label>
      <label htmlFor="bookshelf-author" className="flex flex-col gap-1.5">
        <span className="ps-ui-label text-[12px] text-[var(--ink-secondary)]">作者</span>
        <input
          id="bookshelf-author"
          readOnly={saving}
          type="text"
          value={author}
          onChange={(event) => setAuthor(event.target.value)}
          className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px] text-[var(--ink-primary)]"
        />
      </label>
      <label htmlFor="bookshelf-description" className="flex flex-col gap-1.5">
        <span className="ps-ui-label text-[12px] text-[var(--ink-secondary)]">简介</span>
        <textarea
          id="bookshelf-description"
          readOnly={saving}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          rows={3}
          className="resize-y rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px] leading-relaxed text-[var(--ink-primary)]"
        />
      </label>
      <label htmlFor="bookshelf-memo" className="flex flex-col gap-1.5">
        <span className="ps-ui-label text-[12px] text-[var(--ink-secondary)]">书籍随记</span>
        <textarea
          id="bookshelf-memo"
          readOnly={saving}
          value={bookMemo}
          onChange={(event) => setBookMemo(event.target.value)}
          rows={2}
          className="resize-y rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px] leading-relaxed text-[var(--ink-primary)]"
        />
      </label>
      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onClose}
          className="ps-ui-label min-h-[44px] rounded-[10px] border border-[var(--ps-border-card)] bg-transparent px-4 text-[13px] text-[var(--ink-secondary)] cursor-pointer"
        >
          取消
        </button>
        <button
          type="submit"
          disabled={saving}
          className="ps-ui-label min-h-[44px] rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
        >
          {saving ? "正在保存…" : "保存修改"}
        </button>
      </div>
    </form>
  );
}
