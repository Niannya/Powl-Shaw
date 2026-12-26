import { useEffect, useState, type MouseEvent } from "react";
import { Icon, WarmDrawer } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { PowlshawBulletinItem } from "@/ports/types";

type BulletinsSheetProps = {
  readonly items: readonly PowlshawBulletinItem[];
  readonly loadState?: "ready" | "error";
  readonly isOffline?: boolean;
};

export function BulletinsSheet({ items, loadState = "ready", isOffline }: BulletinsSheetProps) {
  const [open, setOpen] = useState(false);
  const [browserOffline, setBrowserOffline] = useState(false);
  const close = () => setOpen(false);
  const ordered = [...items].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.publishedAt.localeCompare(a.publishedAt),
  );
  const lead = ordered[0];
  const offline = isOffline ?? browserOffline;
  const emptyState = offline
    ? {
        icon: "wifi-off" as const,
        title: "当前离线",
        detail: "恢复连接后重新打开，可查看最新公告。",
      }
    : loadState === "error"
      ? {
          icon: "alert-circle" as const,
          title: "公告暂时无法加载",
          detail: "请稍后重试。",
        }
      : {
          icon: "bell" as const,
          title: "暂无公告",
          detail: "有新的公告时会显示在这里。",
        };
  const [dismissedId, setDismissedId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage.getItem("powlshaw.bulletin.dismissed");
    } catch {
      return null;
    }
  });
  useEffect(() => {
    const updateOnlineState = () => setBrowserOffline(!window.navigator.onLine);
    updateOnlineState();
    window.addEventListener("online", updateOnlineState);
    window.addEventListener("offline", updateOnlineState);
    return () => {
      window.removeEventListener("online", updateOnlineState);
      window.removeEventListener("offline", updateOnlineState);
    };
  }, []);
  useBackHandler(open, close);
  if (lead && dismissedId === lead.id) return null;
  function dismiss(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    if (!lead) return;
    setDismissedId(lead.id);
    try {
      window.localStorage.setItem("powlshaw.bulletin.dismissed", lead.id);
    } catch {
      // The notice remains dismissible for this session when storage is unavailable.
    }
  }
  return (
    <>
      <div className="ps-bulletin-strip ps-ui-label mb-3 flex min-h-11 w-full items-center gap-2 border-0 border-b border-[var(--border-hair)] px-1 text-left text-[var(--ink-primary)]">
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={lead ? `查看公告：${lead.title}` : "查看公告状态"}
          onClick={() => setOpen(true)}
          className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent text-left text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
        >
          <Icon name="bell" size={15} className="shrink-0 text-[var(--accent-vermilion-ink)]" />
          <span className="shrink-0 text-[var(--accent-vermilion-ink)]">公告</span>
          <span className="min-w-0 flex-1 truncate">{lead?.title ?? emptyState.title}</span>
          <Icon name="chevron-right" size={15} className="shrink-0" />
        </button>
        {lead && (
          <button
            type="button"
            aria-label="隐藏本条公告"
            className="ps-pressable grid min-h-11 min-w-11 shrink-0 place-items-center rounded-[5px] text-[var(--ink-muted)] hover:bg-[var(--bg-whisper)]"
            onClick={dismiss}
          >
            <Icon name="x" size={15} />
          </button>
        )}
      </div>
      <WarmDrawer title="公告与更新日志" open={open} onClose={close} maxHeightClass="max-h-[88dvh]">
        {ordered.length > 0 ? (
          ordered.map((item) => (
            <article
              key={item.id}
              className="rounded-[5px] border-t border-[var(--border-hair)] px-3 py-4 first:border-t-0"
            >
              <div className="flex items-center gap-2">
                {item.pinned && (
                  <span className="ps-ui-label text-[var(--accent-vermilion-ink)]">置顶</span>
                )}
                <time
                  className="ps-tabular text-[12px] text-[var(--ink-muted)]"
                  dateTime={item.publishedAt}
                >
                  {item.publishedAt.slice(0, 10)}
                </time>
              </div>
              <h3 className="ps-display-title my-2 text-[19px] [overflow-wrap:anywhere]">
                {item.title}
              </h3>
              {item.title.trim() !== (item.body || item.summary).trim() && (
                <p className="ps-prose m-0 text-[15px] leading-[1.8] whitespace-pre-wrap text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                  {item.body || item.summary}
                </p>
              )}
            </article>
          ))
        ) : (
          <div
            role={loadState === "error" && !offline ? "alert" : "status"}
            className="flex flex-col items-center px-4 py-10 text-center"
          >
            <Icon name={emptyState.icon} size={18} className="mb-3 text-[var(--ink-muted)]" />
            <p className="ps-ui-label m-0 text-[var(--ink-primary)]">{emptyState.title}</p>
            <p className="ps-prose mt-2 mb-0 text-[14px] text-[var(--ink-muted)]">
              {emptyState.detail}
            </p>
          </div>
        )}
      </WarmDrawer>
    </>
  );
}
