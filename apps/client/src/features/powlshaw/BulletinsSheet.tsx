import { useState } from "react";
import { Icon, WarmDrawer } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { PowlshawBulletinItem } from "@/ports/types";

export function BulletinsSheet({ items }: { items: readonly PowlshawBulletinItem[] }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const ordered = [...items].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.publishedAt.localeCompare(a.publishedAt),
  );
  const lead = ordered[0];
  useBackHandler(open && !!lead, close);
  if (!lead) return null;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="ps-ui-label mb-3 flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-3 text-left text-[var(--ink-primary)] hover:border-[var(--border-control)]"
      >
        <Icon name="bell" size={15} className="shrink-0 text-[var(--accent-vermilion-ink)]" />
        <span className="shrink-0 text-[var(--accent-vermilion-ink)]">公告</span>
        <span className="min-w-0 flex-1 truncate">{lead.title}</span>
        <Icon name="chevron-right" size={15} className="shrink-0" />
      </button>
      <WarmDrawer
        title="公告与更新日志"
        open={open}
        onClose={close}
        maxHeightClass="max-h-[88dvh] [--ps-radius-drawer:2px]"
      >
        {ordered.map((item) => (
          <article
            key={item.id}
            className="border-t border-[var(--border-hair)] py-4 first:border-t-0"
          >
            <div className="flex items-center gap-2">
              {item.pinned && (
                <span className="ps-ui-label rounded-[2px] border border-current px-1.5 py-0.5 text-[var(--accent-vermilion-ink)]">
                  置顶
                </span>
              )}
              <time
                className="ps-tabular text-[12px] text-[var(--ink-muted)]"
                dateTime={item.publishedAt}
              >
                {item.publishedAt.slice(0, 10)}
              </time>
            </div>
            <h3 className="ps-display-title my-2 text-[19px]">{item.title}</h3>
            {item.title.trim() !== (item.body || item.summary).trim() && (
              <p className="ps-prose m-0 text-[15px] leading-[1.8] whitespace-pre-wrap text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                {item.body || item.summary}
              </p>
            )}
          </article>
        ))}
      </WarmDrawer>
    </>
  );
}
