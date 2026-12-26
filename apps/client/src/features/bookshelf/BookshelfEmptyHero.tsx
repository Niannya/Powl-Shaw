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
    <section className="mx-auto flex max-w-[720px] flex-col items-center px-5 pb-12 pt-7 text-center sm:pt-12">
      <div className="relative mb-8 flex h-[154px] w-[250px] items-center justify-center">
        <svg
          viewBox="0 0 220 120"
          role="img"
          aria-label="打开的书与月窗线稿"
          className="h-[116px] w-[210px] text-[var(--ink-secondary)]"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M18 86 C52 70 78 72 108 90 C138 72 166 70 202 86" />
          <path d="M18 86 C48 99 78 101 108 91 C138 101 168 99 202 86" />
          <path d="M108 90 L108 35" />
          <path d="M24 82 C54 67 80 70 108 87 L108 39 C78 27 51 30 25 44 Z" />
          <path d="M192 82 C162 67 136 70 108 87 L108 39 C138 27 165 30 191 44 Z" />
          <path d="M42 51 C61 45 82 48 98 57" />
          <path d="M174 51 C155 45 134 48 118 57" />
          <circle cx="166" cy="29" r="13" />
          <path d="M174 20 C168 24 164 31 165 39 C173 37 179 32 181 25" />
          <path d="M157 29 H175" />
        </svg>
        <span className="absolute bottom-1 left-1/2 h-px w-16 -translate-x-1/2 bg-[var(--accent-vermilion)] opacity-55" />
      </div>
      <div className="ps-ui-label mb-2 tracking-[0.18em] text-[var(--accent-vermilion-ink)]">
        POWLSHAW · BOOKSHELF
      </div>
      <h1 className="ps-display-title m-0 text-[clamp(1.8rem,4vw,2.6rem)] text-[var(--ink-primary)]">
        让第一本书，留下第一道光
      </h1>
      <p className="ps-prose mt-3 max-w-[42ch] text-[14px] leading-[1.8] text-[var(--ink-secondary)]">
        导入你自己的电子书，书架会保留原文件关联、阅读进度和个人笔记。
      </p>
      <div className="mt-7">
        <ArictiaButton onClick={onImport}>导入本地电子书</ArictiaButton>
      </div>
      <div className="mt-5 flex flex-wrap justify-center gap-x-5 gap-y-2">
        <button
          type="button"
          onClick={onGoCoReading}
          className="ps-ui-label min-h-[44px] border-0 bg-transparent px-2 text-[13px] text-[var(--accent-vermilion-ink)] underline decoration-[var(--accent-vermilion)] decoration-1 underline-offset-4 cursor-pointer"
        >
          去共读室发现书目 →
        </button>
        <button
          type="button"
          onClick={onGoByosRestore}
          className="ps-ui-label min-h-[44px] border-0 bg-transparent px-2 text-[13px] text-[var(--ink-secondary)] underline decoration-[var(--border-hair)] decoration-1 underline-offset-4 cursor-pointer hover:text-[var(--ink-primary)]"
        >
          从云盘恢复书架 →
        </button>
      </div>
    </section>
  );
}
