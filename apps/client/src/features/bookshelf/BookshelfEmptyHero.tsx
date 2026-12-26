import { isTauriRuntime } from "@/ports/client-port";
import { ArictiaButton } from "@/components/primitives";

const SECONDARY_ACTION =
  "ps-focus-inset ps-ui-label inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent px-2";

export function BookshelfEmptyHero({
  onImport,
  importing,
  onGoCoReading,
  onGoByosRestore,
}: Readonly<{
  onImport: () => void;
  importing: boolean;
  onGoCoReading: () => void;
  onGoByosRestore: () => void;
}>) {
  return (
    <section className="mx-auto flex min-h-[calc(100dvh-160px)] max-w-[720px] flex-col items-center justify-center pb-14 pt-8 text-center">
      <span aria-hidden="true" className="mb-5 h-px w-16 bg-[var(--border-control)]" />
      <h2 className="ps-display-title m-0 text-[clamp(1.75rem,4vw,2.25rem)] leading-snug tracking-[0.04em] text-[var(--ink-primary)]">
        书架还是空的
      </h2>
      <p className="ps-ui-label m-0 mt-3 text-balance text-[var(--ink-secondary)]">
        {isTauriRuntime()
          ? "支持 EPUB、TXT、MD、MOBI、AZW3、CBZ、ZIP"
          : "浏览器支持 TXT 和 Markdown"}
      </p>
      <ArictiaButton
        onClick={onImport}
        disabled={importing}
        className="mt-8 disabled:cursor-wait disabled:opacity-60"
      >
        导入本地电子书
      </ArictiaButton>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-x-6 gap-y-1">
        <button
          type="button"
          onClick={onGoCoReading}
          className={`${SECONDARY_ACTION} text-[var(--accent-vermilion-ink)] underline decoration-[var(--accent-vermilion)] decoration-[1px] underline-offset-[6px]`}
        >
          去共读室看看 <span aria-hidden="true">→</span>
        </button>
        <button
          type="button"
          onClick={onGoByosRestore}
          className={`${SECONDARY_ACTION} text-[var(--ink-secondary)] underline decoration-[var(--border-control)] decoration-[1px] underline-offset-[6px]`}
        >
          从云盘恢复 <span aria-hidden="true">→</span>
        </button>
      </div>
    </section>
  );
}
