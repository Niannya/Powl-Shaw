import { Icon } from "@/components/primitives";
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
        <div className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center border-[6px] border-[var(--accent-vermilion)] bg-[var(--bg-page)]/95 px-6 text-center">
          <Icon name="upload" size={34} className="text-[var(--accent-vermilion-ink)]" />
          <p className="ps-display-title mt-4 mb-1 text-[24px] text-[var(--ink-primary)]">
            松开即可导入书架
          </p>
          <p className="ps-ui-label m-0 max-w-[42ch] text-[13px] text-[var(--ink-secondary)]">
            {isTauriRuntime()
              ? "支持 EPUB · TXT · MD · CBZ · ZIP · MOBI · AZW3，导入后会复制到本机书库。"
              : "浏览器可导入 TXT 和 Markdown，其他书籍请在破晓客户端导入。"}
          </p>
        </div>
      ) : null}
      {dropNotice ? (
        <div className="fixed inset-x-4 bottom-[calc(var(--ps-bottom-nav-h)+var(--ps-safe-bottom)+10px)] sm:bottom-6 z-50 mx-auto flex max-w-[460px] items-start gap-2 rounded-[12px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-4 py-3 shadow-[var(--ps-shadow-float)]">
          <span
            role="status"
            className="ps-ui-label max-h-[35dvh] min-w-0 flex-1 overflow-y-auto text-[13px] whitespace-pre-line text-[var(--accent-vermilion-ink)] [overflow-wrap:anywhere]"
          >
            {dropNotice}
          </span>
          <button
            type="button"
            onClick={onDismiss}
            className="ps-ui-label min-h-11 min-w-11 cursor-pointer border-0 bg-transparent text-[13px] text-[var(--ink-primary)]"
          >
            关闭
          </button>
        </div>
      ) : null}
    </>
  );
}
