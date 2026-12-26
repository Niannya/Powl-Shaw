import { useState } from "react";
import { Fleuron, Icon, Stamp, WarmDrawer } from "@/components/primitives";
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
        onClick={() => setOpen(true)}
        className="ps-ui-label mb-4 flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-3 text-left text-[13px] text-[var(--ink-primary)] hover:border-[var(--ps-border-card-strong)]"
      >
        <Icon name="bell" size={15} className="shrink-0 text-[var(--accent-vermilion-ink)]" />
        <span className="shrink-0 text-[var(--accent-vermilion-ink)]">公告</span>
        <span className="min-w-0 flex-1 truncate">{lead.title}</span>
        <Icon name="chevron-right" size={15} className="shrink-0" />
      </button>
      <WarmDrawer title="公告与更新日志" open={open} onClose={close} maxHeightClass="max-h-[88dvh]">
        {ordered.map((item, index) => (
          <article key={item.id} className="py-3">
            {index > 0 && <Fleuron className="mx-auto mb-6 text-[var(--ink-muted)]" />}
            <div className="flex items-center gap-2">
              {item.pinned && <Stamp className="text-[12px]">置顶</Stamp>}
              <time className="ps-tabular text-[12px] text-[var(--ink-muted)]">
                {item.publishedAt.slice(0, 10)}
              </time>
            </div>
            <h3 className="ps-display-title my-2 text-[19px]">{item.title}</h3>
            <p className="ps-prose my-2 text-[15px] leading-[1.85] whitespace-pre-wrap text-[var(--ink-secondary)]">
              {item.body || item.summary}
            </p>
          </article>
        ))}
      </WarmDrawer>
    </>
  );
}
