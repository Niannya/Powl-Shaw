import { useEffect, useState, type FormEvent } from "react";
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

  useEffect(() => {
    if (!open) {
      setName("");
      setError(null);
    }
  }, [open]);

  const submitGroup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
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
    setError(null);
    await onCreateGroup(trimmed);
    setName("");
  };

  return (
    <WarmDialog
      open={open}
      onClose={onClose}
      title={assigning ? "选择分组" : "管理分组"}
      subtitle="分组可在设备间同步。"
      widthClass="w-[min(460px,calc(100vw-24px))] [--ps-radius-modal:2px] [&_.ps-touch-btn]:rounded-[2px] [&_.ps-touch-btn]:border [&_.ps-touch-btn]:border-[var(--border-control)]"
    >
      <div className="flex flex-col gap-3">
        {assigning ? (
          <p className="ps-ui-label m-0 rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-3 py-2.5 text-[12px] text-[var(--ink-secondary)]">
            已选 {selectedIds.length} 本书，可移入或移出分组。
          </p>
        ) : null}

        {!assigning ? (
          <form className="flex flex-col gap-1.5" onSubmit={(event) => void submitGroup(event)}>
            <div className="flex gap-2">
              <label htmlFor="bookshelf-group-name" className="sr-only">
                分组名称
              </label>
              <input
                id="bookshelf-group-name"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="新分组名称"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? "bookshelf-group-error" : undefined}
                className="min-h-[44px] min-w-[44px] flex-1 rounded-[2px] border border-[var(--border-control)] bg-[var(--bg-page)] px-3 text-[14px] text-[var(--ink-primary)]"
              />
              <button
                type="submit"
                className="ps-ui-label min-h-[44px] min-w-[44px] cursor-pointer rounded-[2px] border border-[var(--border-control)] bg-[var(--ink-primary)] px-3.5 text-[13px] text-[var(--bg-sheet)]"
              >
                新建
              </button>
            </div>
            {error ? (
              <p
                id="bookshelf-group-error"
                role="alert"
                className="ps-ui-label m-0 text-[12px] text-[var(--accent-vermilion-ink)]"
              >
                {error}
              </p>
            ) : null}
          </form>
        ) : null}

        {groups.length === 0 ? (
          <p className="ps-ui-label py-6 text-center text-[13px] text-[var(--ink-muted)]">
            暂无分组
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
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
              return assigning ? (
                <button
                  key={group.id}
                  type="button"
                  onClick={async () => {
                    await onAssignGroup(selectedIds, group.id);
                    onClose();
                  }}
                  className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center rounded-[2px] border border-[var(--border-control)] bg-[var(--bg-page)] px-3 py-2 text-left hover:bg-[var(--bg-whisper)]"
                >
                  {info}
                </button>
              ) : (
                <div
                  key={group.id}
                  className="flex items-center gap-2 rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-page)] px-3 py-2"
                >
                  {info}
                  <button
                    type="button"
                    aria-label={`删除分组 ${group.name}`}
                    onClick={() => void onDeleteGroup(group.id)}
                    className="ps-ui-label min-h-[44px] min-w-[44px] shrink-0 cursor-pointer rounded-[2px] border border-[var(--border-control)] bg-transparent px-3 text-[13px] text-[var(--accent-vermilion-ink)] hover:bg-[var(--bg-whisper)]"
                  >
                    删除
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {assigning ? (
          <button
            type="button"
            onClick={async () => {
              await onAssignGroup(selectedIds, null);
              onClose();
            }}
            className="ps-ui-label min-h-[44px] min-w-[44px] cursor-pointer rounded-[2px] border border-[var(--border-control)] bg-transparent px-3.5 text-[13px] text-[var(--ink-secondary)]"
          >
            移出分组
          </button>
        ) : null}
      </div>
    </WarmDialog>
  );
}
