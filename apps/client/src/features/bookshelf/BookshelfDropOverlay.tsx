import { isTauriRuntime } from "@/ports/client-port";

export function BookshelfDropOverlay({
  isDraggingFiles,
  importingNote,
  dropNotice,
  onDismiss,
}: Readonly<{
  isDraggingFiles: boolean;
  importingNote: string | null;
  dropNotice: string | null;
  onDismiss: () => void;
}>) {
  return (
    <>
      {isDraggingFiles ? (
        <div className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center bg-[var(--bg-page)]/95 px-6 text-center">
          <p className="ps-display-title mt-0 mb-1 text-[24px] text-[var(--ink-primary)]">
            松开文件即可导入
          </p>
          <p className="ps-ui-label m-0 max-w-[42ch] text-[13px] text-[var(--ink-secondary)]">
            {isTauriRuntime()
              ? "支持 EPUB、TXT、MD、CBZ、ZIP、MOBI 和 AZW3。文件将复制到本机。"
              : "浏览器支持 TXT 和 Markdown。"}
          </p>
        </div>
      ) : null}

      {importingNote || dropNotice ? (
        <div className="fixed inset-x-4 bottom-[calc(var(--ps-bottom-nav-h)+var(--ps-safe-bottom)+10px)] z-50 mx-auto max-w-[460px] rounded-[5px] border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 py-1 shadow-[var(--ps-shadow-float)] sm:bottom-[calc(var(--ps-safe-bottom)+1.25rem)]">
          {importingNote ? (
            <div
              role="status"
              aria-atomic="true"
              className="ps-ui-label flex min-h-[44px] items-center gap-3 text-[var(--ink-secondary)] [overflow-wrap:anywhere]"
            >
              <span
                aria-hidden="true"
                className="size-4 shrink-0 rounded-full border-2 border-[var(--border-hair)] border-t-[var(--accent-vermilion)] motion-safe:animate-spin"
              />
              {importingNote}
            </div>
          ) : null}
          {dropNotice ? (
            <div className="flex items-center gap-2 py-1">
              <span
                role="status"
                className="ps-ui-label max-h-[35dvh] min-w-0 flex-1 overflow-y-auto text-[13px] whitespace-pre-line text-[var(--accent-vermilion-ink)] [overflow-wrap:anywhere]"
              >
                {dropNotice}
              </span>
              <button
                type="button"
                onClick={onDismiss}
                className="ps-ui-label min-h-[44px] min-w-[44px] shrink-0 cursor-pointer rounded-[5px] border-0 bg-transparent px-2 text-[13px] text-[var(--ink-primary)]"
              >
                关闭
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
