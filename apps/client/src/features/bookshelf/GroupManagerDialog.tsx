import { useEffect, useRef, useState, type FormEvent } from "react";
import { WarmDialog } from "@/components/primitives";
import type { ShelfGroup } from "@/ports/types";

export function GroupManagerDialog({
  open,
  groups,
  selectedIds,
  onClose,
  onCreateGroup,
  onDeleteGroup,
  onAssignGroup,
}: Readonly<{
  open: boolean;
  groups: readonly ShelfGroup[];
  selectedIds: readonly string[] | null;
  onClose: () => void;
  onCreateGroup: (name: string) => Promise<void>;
  onDeleteGroup: (id: string) => Promise<void>;
  onAssignGroup: (bookIds: readonly string[], groupId: string | null) => Promise<void>;
}>) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const assigning = selectedIds !== null && selectedIds.length > 0;
  const mutex = useRef(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<(() => void) | null>(null);

  async function run(action: () => Promise<void>, failure: string) {
    if (mutex.current) return;
    mutex.current = true;
    setBusy(true);
    setRetry(null);
    setError(null);
    try {
      await action();
    } catch {
      setError(failure);
      setRetry(() => () => void run(action, failure));
    } finally {
      mutex.current = false;
      setBusy(false);
    }
  }

  function assign(groupId: string | null) {
    if (!selectedIds?.length) return;
    void run(async () => {
      await onAssignGroup(selectedIds, groupId);
      onClose();
    }, "更改分组失败，请重试");
  }

  useEffect(() => {
    if (!open) {
      setName("");
      setError(null);
      setRetry(null);
    }
  }, [open]);

  const submitGroup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mutex.current) return;
    setRetry(null);
    const trimmed = name.trim();
    if (!trimmed) {
      setError("请输入分组名称");
      return;
    }
    if (
      groups.some((group) => group.name.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase())
    ) {
      setError("分组名称已存在");
      return;
    }
    await run(async () => {
      await onCreateGroup(trimmed);
      setName("");
    }, "新建分组失败，请重试");
  };

  return (
    <WarmDialog
      open={open}
      onClose={() => {
        if (!mutex.current) onClose();
      }}
      title={assigning ? "选择分组" : "管理分组"}
      subtitle={assigning ? `已选 ${selectedIds.length} 本书` : "分组不改变书籍文件的位置。"}
    >
      <div className="flex flex-col gap-3" aria-busy={busy}>
        {error ? (
          <div
            id="bookshelf-group-error"
            role="alert"
            className="ps-ui-label flex items-center justify-between gap-2 text-[13px] text-[var(--accent-vermilion-ink)]"
          >
            {error}
            {retry && (
              <button
                type="button"
                disabled={busy}
                onClick={retry}
                className="min-h-[44px] min-w-[44px] shrink-0 cursor-pointer rounded-[var(--ps-radius-control)] border border-[var(--border-control)] bg-transparent px-3 text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
              >
                重试
              </button>
            )}
          </div>
        ) : null}
        {!assigning ? (
          <form className="flex gap-2" onSubmit={(event) => void submitGroup(event)}>
            <label htmlFor="bookshelf-group-name" className="sr-only">
              分组名称
            </label>
            <input
              id="bookshelf-group-name"
              value={name}
              disabled={busy}
              onChange={(event) => {
                setName(event.target.value);
                setRetry(null);
                if (error) setError(null);
              }}
              placeholder="新分组名称"
              aria-invalid={Boolean(error && !retry)}
              aria-describedby={error ? "bookshelf-group-error" : undefined}
              className="min-h-[44px] min-w-[44px] flex-1 rounded-[var(--ps-radius-control)] border border-[var(--border-control)] bg-transparent px-3 text-[14px] text-[var(--ink-primary)]"
            />
            <button
              type="submit"
              disabled={busy}
              className="ps-ui-label min-h-[44px] min-w-[44px] shrink-0 cursor-pointer rounded-[var(--ps-radius-control)] border border-[var(--border-control)] bg-[var(--ink-primary)] px-3.5 text-[13px] text-[var(--bg-sheet)]"
            >
              新建
            </button>
          </form>
        ) : null}

        {groups.length === 0 ? (
          <p className="ps-ui-label m-0 py-6 text-center text-[13px] leading-relaxed text-[var(--ink-secondary)]">
            <span className="mb-1 block text-[14px] text-[var(--ink-primary)]">暂无分组</span>
            {assigning ? "请先在书架的「管理分组」中新建分组。" : "输入名称后点击「新建」。"}
          </p>
        ) : (
          <ul className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
            {groups.map((group) => {
              const info = (
                <span className="min-w-0 flex-1">
                  <span className="ps-ui-label block text-[14px] text-[var(--ink-primary)] [overflow-wrap:anywhere]">
                    {group.name}
                  </span>
                  <span className="ps-ui-label block text-[12px] text-[var(--ink-secondary)]">
                    <span className="ps-tabular">{group.bookCount}</span> 本书
                  </span>
                </span>
              );
              return (
                <li key={group.id} className="flex items-center gap-2 py-2">
                  {assigning ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => assign(group.id)}
                      className="flex min-h-[44px] w-full min-w-[44px] cursor-pointer items-center gap-2 rounded-[var(--ps-radius-control)] border-0 bg-transparent p-0 text-left hover:bg-[var(--bg-whisper)]"
                    >
                      {info}
                      <span className="ps-ui-label shrink-0 px-3 text-[13px] text-[var(--ink-primary)]">
                        移入
                      </span>
                    </button>
                  ) : (
                    <>
                      {info}
                      <button
                        type="button"
                        aria-label={`删除分组 ${group.name}`}
                        disabled={busy}
                        onClick={() =>
                          void run(() => onDeleteGroup(group.id), "删除分组失败，请重试")
                        }
                        className="ps-ui-label min-h-[44px] min-w-[44px] shrink-0 cursor-pointer rounded-[var(--ps-radius-control)] border-0 bg-transparent px-3 text-[13px] text-[var(--accent-vermilion-ink)] hover:bg-[var(--bg-whisper)]"
                      >
                        删除
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {assigning ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => assign(null)}
            className="ps-ui-label min-h-[44px] min-w-[44px] cursor-pointer rounded-[var(--ps-radius-control)] border border-[var(--border-control)] bg-transparent px-3.5 text-[13px] text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
          >
            移出分组
          </button>
        ) : null}
      </div>
    </WarmDialog>
  );
}
