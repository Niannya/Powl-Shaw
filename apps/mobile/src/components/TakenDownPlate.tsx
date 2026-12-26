/*
 * Refactoring UI Step 1-3 Constraint Brief (TakenDownPlate):
 * - Strictly complies with `V-09 / V-27 / A8`: ONE of the only permitted mobile scenes for `MistTowerPlate`
 * - Zero panic red banners, zero leaked scrubbed text; sole emphasized action is `查看保留的笔记`
 */
import { ArictiaButton, MistTowerPlate } from "@/components/primitives";

export function TakenDownPlate({
  bookTitle,
  retainedNoteCount = 0,
  onViewRetainedNotes,
  onReturnToShelf,
}: Readonly<{
  bookTitle: string;
  retainedNoteCount?: number;
  onViewRetainedNotes: () => void;
  onReturnToShelf: () => void;
}>) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[560px] flex-col items-center justify-center bg-[var(--bg-page)] px-6 py-12 text-center">
      <div className="mb-6 w-[180px] opacity-85">
        <MistTowerPlate />
      </div>
      <span className="ps-ui-micro text-[var(--ink-muted)]">无法继续阅读</span>
      <h1 className="ps-display-title mt-2 mb-2 text-[22px] leading-[1.35] font-normal text-[var(--ink-primary)]">
        本书已下架，正文已从本机移除
      </h1>
      <p className="ps-ui-micro m-0 text-[var(--ink-secondary)]">《{bookTitle}》</p>
      <p className="mt-4 mb-7 max-w-[34em] font-[family-name:var(--font-body-serif)] text-[14.5px] leading-[1.75] text-[var(--ink-secondary)]">
        {retainedNoteCount > 0
          ? `你自己写下的 ${retainedNoteCount} 条笔记文字仍完整保留在「全部笔记」中。`
          : "你自己写下的笔记文字仍完整保留在「全部笔记」中。"}
      </p>
      <ArictiaButton tone="zone" onClick={onViewRetainedNotes}>
        查看保留的笔记
      </ArictiaButton>
      <button
        type="button"
        onClick={onReturnToShelf}
        className="ps-spine-action mt-4 text-[13.5px]"
      >
        <span>返回书架</span>
        <span aria-hidden="true">→</span>
      </button>
    </main>
  );
}
