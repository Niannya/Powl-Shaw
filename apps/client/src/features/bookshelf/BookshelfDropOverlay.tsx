import { isTauriRuntime } from "@/ports/client-port";

export function BookshelfDropOverlay({
  isDraggingFiles,
  dropNotice,
  onDismiss,
}: Readonly<{
  isDraggingFiles: boolean;
  dropNotice: string | null;
  onDismiss: () => void;
}>) {
  return (
    <>
      {isDraggingFiles ? (
        <div className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center rounded-[2px] border border-[var(--border-control)] bg-[var(--bg-page)]/95 px-6 text-center">
          <p className="ps-display-title mt-0 mb-1 text-[24px] text-[var(--ink-primary)]">
            松开文件即可导入
          </p>
          <p className="ps-ui-label m-0 max-w-[42ch] text-[13px] text-[var(--ink-secondary)]">
            {isTauriRuntime()
              ? "支持 EPUB、TXT、MD、CBZ、ZIP、MOBI 和 AZW3。文件会复制到本机书库。"
              : "浏览器仅支持 TXT 和 Markdown。其他格式请用破晓客户端导入。"}
          </p>
        </div>
      ) : null}
      {dropNotice ? (
        <div className="fixed inset-x-4 bottom-[calc(1.25rem+var(--ps-safe-bottom))] z-50 mx-auto flex max-w-[460px] items-center gap-2 rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 py-3 shadow-[var(--ps-shadow-float)]">
          <span
            role="status"
            className="ps-ui-label max-h-[35dvh] min-w-0 flex-1 overflow-y-auto text-[13px] whitespace-pre-line text-[var(--accent-vermilion-ink)] [overflow-wrap:anywhere]"
          >
            {dropNotice}
          </span>
          <button
            type="button"
            onClick={onDismiss}
            className="ps-ui-label min-h-[44px] min-w-[44px] shrink-0 cursor-pointer rounded-[2px] border border-[var(--border-control)] bg-transparent px-2 text-[13px] text-[var(--ink-primary)]"
          >
            关闭
          </button>
        </div>
      ) : null}
    </>
  );
}
