import { AsyncActionButton, WarmDrawer } from "@/components/primitives";
import type { ShelfBook } from "@/ports/types";

export type BookActionHandlers = Readonly<{
  onEditMetadata: () => void;
  onManageGroups: () => void;
  onDownload: () => Promise<void>;
  onRelink: () => void;
  onToggleFinished: () => void;
  onResetProgress: () => void;
  onRemove: () => Promise<void>;
  removeBusy: boolean;
}>;

const rowClass =
  "ps-ui-label ps-focus-inset ps-pressable inline-flex min-h-[48px] min-w-[44px] w-full cursor-pointer items-center rounded-none! border-0! border-b! border-b-[var(--border-hair)]! bg-transparent! px-3 py-2.5 text-left text-[14px] text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)] disabled:cursor-default disabled:opacity-60";

function ActionRow({
  label,
  onClick,
}: Readonly<{
  label: string;
  onClick: () => void;
}>) {
  return (
    <button type="button" onClick={onClick} className={rowClass}>
      {label}
    </button>
  );
}

export function BookActions({
  book,
  onOpenDetail,
  onEditMetadata,
  onManageGroups,
  onDownload,
  onRelink,
  onToggleFinished,
  onResetProgress,
  onRemove,
  removeBusy,
}: BookActionHandlers & Readonly<{ book: ShelfBook; onOpenDetail?: () => void }>) {
  const coreading = book.origin === "coreading";
  return (
    <fieldset
      disabled={removeBusy}
      aria-label="书籍操作"
      className="m-0 flex min-w-0 flex-col border-0 p-0"
    >
      {onOpenDetail && <ActionRow label="书籍详情" onClick={onOpenDetail} />}
      <ActionRow label="编辑书籍信息" onClick={onEditMetadata} />
      <ActionRow label="管理分组" onClick={onManageGroups} />
      {coreading && (
        <AsyncActionButton
          action={onDownload}
          pendingLabel="下载中…"
          doneLabel="已下载"
          errorLabel="下载失败，重试"
          className={`${rowClass} justify-start!`}
        >
          更新离线内容
        </AsyncActionButton>
      )}
      {book.storageMode === "link" && book.bindingStatus !== "ready" && (
        <ActionRow label="重新关联文件" onClick={onRelink} />
      )}
      <ActionRow label={book.isFinished ? "标记未读完" : "标记已读完"} onClick={onToggleFinished} />
      <ActionRow label="重置进度" onClick={onResetProgress} />
      <AsyncActionButton
        action={onRemove}
        disabled={removeBusy}
        pendingLabel={coreading ? "清除中…" : "移除中…"}
        doneLabel={coreading ? "已清除" : "已移除"}
        errorLabel={coreading ? "清除失败，重试" : "移除失败，重试"}
        className={`${rowClass} justify-start! text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)]`}
      >
        {coreading ? "清除离线内容" : "从书架移除"}
      </AsyncActionButton>
    </fieldset>
  );
}

export function BookActionSheet({
  book,
  open,
  onClose,
  ...actions
}: BookActionHandlers &
  Readonly<{
    book: ShelfBook | null;
    open: boolean;
    onClose: () => void;
    onOpenDetail: () => void;
  }>) {
  return (
    <WarmDrawer
      open={open}
      onClose={onClose}
      title={book?.title ?? "书籍操作"}
      maxHeightClass="max-h-[78dvh] [--ps-radius-drawer:18px]"
    >
      {book && <BookActions book={book} {...actions} />}
    </WarmDrawer>
  );
}
