import { ArictiaButton } from "@/components/primitives";

export function BookshelfEmptyHero({
  onImport,
  onGoCoReading,
  onGoByosRestore,
}: Readonly<{
  onImport: () => void;
  onGoCoReading: () => void;
  onGoByosRestore: () => void;
}>) {
  return (
    <section className="mx-auto flex max-w-[720px] flex-col items-center bg-[var(--bg-sheet)] px-5 pb-12 pt-10 text-center sm:pt-14">
      <div className="mb-7 h-[2px] w-[28px] bg-[var(--accent-vermilion)]" aria-hidden="true" />
      <h1 className="ps-display-title m-0 text-[clamp(1.8rem,4vw,2.6rem)] text-[var(--ink-primary)]">
        书架为空
      </h1>
      <p className="ps-prose mt-3 max-w-[42ch] text-[14px] leading-[1.8] text-[var(--ink-secondary)]">
        导入本地电子书即可开始阅读。支持 EPUB、TXT、Markdown、MOBI、AZW3、CBZ、ZIP。
      </p>
      <div className="mt-7">
        <ArictiaButton onClick={onImport}>导入本地电子书</ArictiaButton>
      </div>
      <div className="mt-5 flex flex-wrap justify-center gap-x-5 gap-y-2">
        <button
          type="button"
          onClick={onGoCoReading}
          className="ps-ui-label min-h-[44px] border-0 bg-transparent px-2 text-[13px] text-[var(--ink-secondary)] underline decoration-[var(--border-hair)] decoration-1 underline-offset-4 cursor-pointer hover:text-[var(--ink-primary)]"
        >
          查看共读书目
        </button>
        <button
          type="button"
          onClick={onGoByosRestore}
          className="ps-ui-label min-h-[44px] border-0 bg-transparent px-2 text-[13px] text-[var(--ink-secondary)] underline decoration-[var(--border-hair)] decoration-1 underline-offset-4 cursor-pointer hover:text-[var(--ink-primary)]"
        >
          从云盘恢复
        </button>
      </div>
    </section>
  );
}
