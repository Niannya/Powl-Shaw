import { useEffect, useState, type FormEvent } from "react";
import { Icon, WarmDialog } from "@/components/primitives";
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
  const assigning = Boolean(selectedIds?.length);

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
      setError("这个分组已经存在");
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
      title={assigning ? "管理书籍分组" : "管理书架分组"}
      subtitle="分组会随同步保留在你的设备之间。"
    >
      <div className="flex flex-col gap-3">
        {assigning ? (
          <div className="rounded-[10px] bg-[var(--bg-whisper)] px-3 py-2.5">
            <div className="ps-ui-label text-[12px] text-[var(--ink-secondary)]">
              已选 {selectedIds?.length ?? 0} 本书
            </div>
            <div className="ps-ui-label mt-0.5 text-[11px] text-[var(--ink-muted)]">
              选择一个分组，或清除现有分组。
            </div>
          </div>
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
                placeholder="新建分组名称"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? "bookshelf-group-error" : undefined}
                className="min-h-[44px] min-w-0 flex-1 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 text-[13.5px] text-[var(--ink-primary)]"
              />
              <button
                type="submit"
                className="ps-ui-label min-h-[44px] rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-3.5 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
              >
                添加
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
            还没有自定义分组
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {groups.map((group) => (
              <div
                key={group.id}
                className="flex items-center justify-between gap-2 rounded-[11px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3.5 py-2.5"
              >
                <button
                  type="button"
                  disabled={!assigning}
                  onClick={async () => {
                    if (!selectedIds) return;
                    await onAssignGroup(selectedIds, group.id);
                    onClose();
                  }}
                  className="min-h-[44px] min-w-0 flex-1 border-0 bg-transparent text-left cursor-pointer disabled:cursor-default"
                >
                  <span className="ps-ui-label block truncate text-[13.5px] text-[var(--ink-primary)]">
                    {group.name}
                  </span>
                  <span className="block whitespace-nowrap text-[var(--ink-muted)]">
                    <span className="ps-tabular text-[12px]">{group.bookCount}</span>{" "}
                    <span className="ps-ui-label font-[family-name:var(--font-ui)] text-[12px] font-medium">
                      本书
                    </span>
                  </span>
                </button>
                {!assigning ? (
                  <button
                    type="button"
                    aria-label={`删除分组 ${group.name}`}
                    onClick={() => void onDeleteGroup(group.id)}
                    className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer hover:text-[var(--accent-vermilion-ink)]"
                  >
                    <Icon name="trash" size={16} />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}

        {assigning ? (
          <button
            type="button"
            onClick={async () => {
              await onAssignGroup(selectedIds ?? [], null);
              onClose();
            }}
            className="ps-ui-label min-h-[44px] rounded-[11px] border border-dashed border-[var(--ps-border-card-strong)] bg-transparent px-3.5 text-[13px] text-[var(--ink-secondary)] cursor-pointer"
          >
            清除所属分组
          </button>
        ) : null}
      </div>
    </WarmDialog>
  );
}
