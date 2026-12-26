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
  "ps-ui-label min-h-[52px] min-w-[44px] w-full cursor-pointer rounded-[2px] border border-[var(--border-control)] bg-transparent px-3 py-2.5 text-left text-[14px] hover:bg-[var(--bg-whisper)] disabled:cursor-default";

function ActionRow({
  label,
  onClick,
}: Readonly<{
  label: string;
  onClick: () => void;
}>) {
  return (
    <button type="button" onClick={onClick} className={`${rowClass} text-[var(--ink-primary)]`}>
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
      className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0"
    >
      {onOpenDetail && <ActionRow label="书籍详情" onClick={onOpenDetail} />}
      <ActionRow label="编辑书籍信息和封面" onClick={onEditMetadata} />
      <ActionRow label="管理分组" onClick={onManageGroups} />
      {coreading && (
        <AsyncActionButton
          action={onDownload}
          pendingLabel="正在下载…"
          doneLabel="下载完成"
          errorLabel="下载失败，重试"
          className={`${rowClass} justify-start! text-[var(--ink-primary)]`}
        >
          下载或更新离线内容
        </AsyncActionButton>
      )}
      {book.storageMode === "link" && book.bindingStatus !== "ready" && (
        <ActionRow label="重新关联原文件" onClick={onRelink} />
      )}
      <ActionRow
        label={book.isFinished ? "标记为未读完" : "标记为已读完"}
        onClick={onToggleFinished}
      />
      <ActionRow label="重置阅读进度" onClick={onResetProgress} />
      <AsyncActionButton
        action={onRemove}
        disabled={removeBusy}
        pendingLabel={coreading ? "正在清除…" : "正在移除…"}
        doneLabel={coreading ? "已清除" : "已移除"}
        errorLabel={coreading ? "清除失败，重试" : "移除失败，重试"}
        className={`${rowClass} flex-col items-start! text-[var(--accent-vermilion-ink)]`}
      >
        {coreading ? "清除离线内容" : "从书架移除"}
        <span className="text-[12px] text-[var(--ink-secondary)]">
          {coreading ? "保留笔记，不退出共读。" : "保留笔记和原文件。"}
        </span>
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
      maxHeightClass="max-h-[78dvh] [--ps-radius-drawer:2px] [&_.ps-touch-btn]:rounded-[2px] [&_.ps-touch-btn]:border [&_.ps-touch-btn]:border-[var(--border-control)]"
    >
      {book && <BookActions book={book} {...actions} />}
    </WarmDrawer>
  );
}
