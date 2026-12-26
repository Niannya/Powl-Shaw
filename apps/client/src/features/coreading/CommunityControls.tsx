import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/primitives";

export const field =
  "block w-full min-w-0 min-h-11 rounded-[2px] border border-[var(--border-control)] bg-[var(--bg-page)] px-3 py-2 text-base text-[var(--ink-primary)]";
export const control =
  "ps-ui-label ps-pressable inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[2px] border-0 bg-transparent px-2 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] disabled:cursor-default disabled:bg-[var(--bg-whisper)] disabled:text-[var(--ink-muted)]";
export const pill =
  "ps-ui-label inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-[2px] border border-[var(--border-hair)] px-3 text-[13px] whitespace-nowrap disabled:cursor-default";
export const selected =
  "border-[var(--ink-primary)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]";
export const quiet =
  "border-transparent bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-hair)] hover:bg-[var(--bg-whisper)]";

// Keep these treatments local to co-reading. Other spaces share the controls above.
export const readingPrimary =
  "ps-ui-label ps-pressable inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-[5px] border-0 bg-[var(--ink-primary)] px-4 py-2 text-[14px] text-[var(--bg-page)] disabled:cursor-default disabled:bg-[var(--bg-whisper)] disabled:text-[var(--ink-secondary)]";
export const readingWish =
  "ps-pressable rounded-[5px]! border-0! bg-transparent! text-[13px]! text-[var(--ink-secondary)]! hover:bg-[var(--bg-whisper)]! aria-pressed:text-[var(--accent-vermilion-ink)]!";
export const readingTag =
  "ps-ui-label shrink-0 rounded-full bg-[var(--bg-whisper)] px-2 py-1 text-[12px] text-[var(--ink-secondary)]";

export function RetryBanner({
  message,
  onRetry,
  pending = false,
}: {
  message: string;
  onRetry: () => void;
  pending?: boolean;
}) {
  return (
    <div className="ps-ui-label flex min-h-11 min-w-0 items-center justify-between gap-2 text-[13px] text-[var(--ink-secondary)]">
      <span role="status" className="min-w-0 text-pretty">
        {message}
      </span>
      <button type="button" className={control} disabled={pending} onClick={onRetry}>
        {pending ? "重试中…" : "重试"}
      </button>
    </div>
  );
}

export function visibleText(value: string | null | undefined) {
  return (value ?? "").replace(/\u0000/gu, "").trim();
}

export function hasNul(value: string | null | undefined) {
  return (value ?? "").includes("\u0000");
}

export function usePendingAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const queued = useRef<{ start: () => Promise<void>; message: string } | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function start(job: { start: () => Promise<void>; message: string }) {
    busy.current = true;
    setError("");
    setPending(true);
    try {
      await job.start();
    } catch {
      if (mounted.current) setError(job.message);
    } finally {
      busy.current = false;
      if (!mounted.current) return;
      const next = queued.current;
      queued.current = null;
      if (next) void start(next);
      else setPending(false);
    }
  }
  function run<T>(action: () => T, message: string, onSuccess?: (value: Awaited<T>) => void) {
    const job = {
      message,
      start: async () => {
        const result = await action();
        if (mounted.current) onSuccess?.(result);
      },
    };
    if (busy.current) {
      // Filter and sort controls can issue a newer request while the previous
      // one is still settling. Keep only the newest intent for this control.
      queued.current = job;
      return;
    }
    void start(job);
  }
  return { pending, error, run };
}

export function LoadingPlate({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="ps-display-title m-0 flex min-h-[112px] items-center justify-center gap-3 text-[16px] text-[var(--ink-secondary)] sm:min-h-[220px]"
    >
      <span aria-hidden="true" className="h-px w-6 bg-[var(--border-control)]" />
      {children}
      <span aria-hidden="true" className="h-px w-6 bg-[var(--border-control)]" />
    </p>
  );
}

/** 列表末尾的“加载更早的内容”；没有更早的内容时不显示。 */
export function OlderEntries({
  hasMore,
  onLoad,
}: {
  hasMore?: boolean | undefined;
  onLoad?: (() => Promise<void>) | undefined;
}) {
  const { pending, error, run } = usePendingAction();
  if (!hasMore || !onLoad) return null;
  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        className={control}
        aria-busy={pending}
        disabled={pending}
        onClick={() => void run(onLoad, "没有加载成功，请重试。")}
      >
        {pending ? "加载中…" : "加载更早的内容"}
      </button>
      <Feedback error={error} />
    </div>
  );
}

export function Feedback({ error, children }: { error?: string; children?: ReactNode }) {
  if (error)
    return (
      <p role="alert" className="ps-ui-label my-2 text-[13px] text-[var(--accent-vermilion-ink)]">
        {error}
      </p>
    );
  return children ? (
    <p role="status" className="ps-ui-label my-2 text-[13px] text-[var(--ink-secondary)]">
      {children}
    </p>
  ) : null;
}

export function ReplyForm({
  onSend,
  onSent,
  limit = 1000,
}: {
  onSend: (body: string) => Promise<void>;
  onSent: () => void;
  limit?: number;
}) {
  const [draft, setDraft] = useState("");
  const { run, error, pending } = usePendingAction();
  const body = visibleText(draft);
  const tooLong = body.length > limit;
  const hasInvalidText = hasNul(draft);
  return (
    <form
      aria-busy={pending}
      onSubmit={(e) => {
        e.preventDefault();
        if (body && !tooLong && !hasInvalidText)
          void run(() => onSend(body), "回应未发送，请重试。", onSent);
      }}
    >
      <div className="flex items-end gap-2">
        <label className="ps-ui-label min-w-0 flex-1 text-[13px]">
          写下回应
          <textarea
            className={field + " mt-2 resize-y"}
            rows={2}
            disabled={pending}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            required
          />
        </label>
        <button
          type="submit"
          disabled={pending || !body || tooLong || hasInvalidText}
          className="ps-action-btn ps-focus-inset ps-pressable inline-flex shrink-0 items-center justify-center gap-1 px-3 text-[13px] disabled:cursor-default disabled:bg-[var(--bg-whisper)] disabled:text-[var(--ink-muted)]"
        >
          <Icon name="send" size={15} />
          {pending ? "发送中…" : "发送"}
        </button>
      </div>
      <Feedback
        error={
          hasInvalidText ? "回应含有无效字符。" : tooLong ? `回应请控制在 ${limit} 字以内。` : error
        }
      />
    </form>
  );
}
