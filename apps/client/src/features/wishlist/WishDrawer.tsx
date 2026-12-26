"use client";

import { useMemo } from "react";
import { Icon, WarmDrawer } from "@/components/primitives";
import {
  pruneD94WishRecords,
  resolveWishSourceAvailability,
  type WishAvailabilityInput,
  type WishRecord,
  type ResolvedWishRecord,
  type WishSourceKind,
} from "./wishSources";

const SOURCE_LABELS: Readonly<Record<WishSourceKind, string>> = {
  coreading: "共读室",
  booklist: "书友圈书单",
  salon_collection: "展厅合集",
  salon_work: "破晓文库",
};

function sourceRecord(item: ResolvedWishRecord): WishRecord {
  const { availabilityStatus, isAvailable, canRemove, availabilityLabel, ...record } = item;
  void availabilityStatus;
  void isAvailable;
  void canRemove;
  void availabilityLabel;
  return record;
}

export interface WishDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly items: readonly WishRecord[];
  readonly onOpenSource: (item: WishRecord) => void;
  readonly onRemoveWish: (item: WishRecord) => void | Promise<void>;
  readonly sourceAvailability?: WishAvailabilityInput;
}

export function WishDrawer({
  open,
  onClose,
  items,
  onOpenSource,
  onRemoveWish,
  sourceAvailability,
}: WishDrawerProps) {
  const resolvedItems = useMemo(
    () =>
      resolveWishSourceAvailability(
        pruneD94WishRecords(items, sourceAvailability),
        sourceAvailability,
      ),
    [items, sourceAvailability],
  );

  return (
    <WarmDrawer open={open} title="想读" onClose={onClose} maxHeightClass="max-h-[84dvh]">
      {resolvedItems.length === 0 ? (
        <div className="flex min-h-36 flex-col items-center justify-center gap-2 px-4 py-10 text-center">
          <p className="ps-display-title m-0 text-[16px] text-[var(--ink-primary)]">
            还没有想读的内容
          </p>
          <p className="ps-ui-label m-0 text-[12px] text-[var(--ink-muted)]">
            可在共读、书友圈书单或展厅中添加想读内容。
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {resolvedItems.map((item) => {
            const sourceLabel = SOURCE_LABELS[item.sourceKind];
            const record = sourceRecord(item);
            const titleContent = (
              <>
                <span className="min-w-0 flex-1 text-left text-[14px] text-[var(--ink-primary)]">
                  <span className="block truncate">{item.title}</span>
                  {item.availabilityLabel ? (
                    <span className="ps-ui-label mt-0.5 block text-[12px] text-[var(--ink-muted)]">
                      {item.availabilityLabel}
                    </span>
                  ) : null}
                </span>
                <span className="ps-ui-label shrink-0 rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-2 py-1 text-[12px] text-[var(--ink-muted)]">
                  {sourceLabel}
                </span>
              </>
            );

            return (
              <div key={item.key} className="flex items-center gap-2">
                {item.isAvailable ? (
                  <button
                    type="button"
                    className="flex min-h-11 min-w-11 flex-1 items-center gap-2 rounded-[2px] border border-[var(--border-hair)] bg-transparent px-2 text-left cursor-pointer hover:border-[var(--border-control)] hover:bg-[var(--bg-whisper)]"
                    onClick={() => onOpenSource(record)}
                  >
                    {titleContent}
                  </button>
                ) : (
                  <div
                    className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-[2px] border border-[var(--border-hair)] px-2"
                    aria-label={`${item.title}，暂时无法查看`}
                  >
                    {titleContent}
                  </div>
                )}
                <button
                  type="button"
                  aria-label={`移除${item.title}`}
                  className="ps-ui-label inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-control)] bg-transparent px-2 text-[12px] text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)] hover:text-[var(--accent-vermilion-ink)]"
                  onClick={() => void Promise.resolve(onRemoveWish(record)).catch(() => undefined)}
                >
                  <Icon name="trash" size={15} />
                  <span className="sr-only sm:not-sr-only">移除</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </WarmDrawer>
  );
}
