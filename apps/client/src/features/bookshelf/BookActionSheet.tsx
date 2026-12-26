import { Icon, WarmDrawer } from "@/components/primitives";
import type { ShelfBook } from "@/ports/types";

type Action = () => void | Promise<void>;

function ActionRow({
  icon,
  label,
  detail,
  tone = "normal",
  onClick,
}: Readonly<{
  icon: Parameters<typeof Icon>[0]["name"];
  label: string;
  detail?: string;
  tone?: "normal" | "danger";
  onClick: Action;
}>) {
  return (
    <button
      type="button"
      onClick={() => void onClick()}
      className={`flex min-h-[52px] w-full items-center gap-3 rounded-[11px] border-0 bg-transparent px-3 py-2.5 text-left cursor-pointer hover:bg-[var(--bg-whisper)] ${
        tone === "danger" ? "text-[var(--accent-vermilion-ink)]" : "text-[var(--ink-primary)]"
      }`}
    >
      <Icon name={icon} size={17} />
      <span className="min-w-0 flex-1">
        <span className="ps-ui-label block text-[14px]">{label}</span>
        {detail ? (
          <span className="ps-ui-label mt-0.5 block text-[11.5px] text-[var(--ink-muted)]">
            {detail}
          </span>
        ) : null}
      </span>
      <Icon name="chevron-right" size={15} className="text-[var(--ink-muted)]" />
    </button>
  );
}

export function BookActionSheet({
  book,
  open,
  onClose,
  onOpenDetail,
  onEditMetadata,
  onManageGroups,
  onDownload,
  onRelink,
  onToggleFinished,
  onResetProgress,
  onRemove,
}: Readonly<{
  book: ShelfBook | null;
  open: boolean;
  onClose: () => void;
  onOpenDetail: () => void;
  onEditMetadata: () => void;
  onManageGroups: () => void;
  onDownload: () => void;
  onRelink: () => void;
  onToggleFinished: () => void;
  onResetProgress: () => void;
  onRemove: () => void;
}>) {
  return (
    <WarmDrawer open={open} onClose={onClose} title={book?.title ?? "书籍操作"}>
      {book ? (
        <div className="flex flex-col gap-1">
          <ActionRow icon="info" label="书籍详情" onClick={onOpenDetail} />
          <ActionRow icon="edit" label="编辑信息与换封面" onClick={onEditMetadata} />
          <ActionRow icon="tag" label="管理分组" onClick={onManageGroups} />
          {book.origin === "coreading" ? (
            <ActionRow icon="download" label="下载 / 更新离线内容" onClick={onDownload} />
          ) : null}
          {book.storageMode === "link" && book.bindingStatus !== "ready" ? (
            <ActionRow icon="link" label="重新关联原文件" onClick={onRelink} />
          ) : null}
          <ActionRow
            icon="check"
            label={book.isFinished ? "标记为未读完" : "标为已读完"}
            onClick={onToggleFinished}
          />
          <ActionRow icon="rotate-ccw" label="重置进度" onClick={onResetProgress} />
          <div className="my-1 border-t border-[var(--border-hair)]" />
          <ActionRow
            icon="trash"
            label={book.origin === "coreading" ? "清除离线内容" : "从书架移除"}
            detail="你的笔记与关联的原文件会安全保留"
            tone="danger"
            onClick={onRemove}
          />
        </div>
      ) : null}
    </WarmDrawer>
  );
}
