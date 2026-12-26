import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/primitives";

export const field =
  "block w-full min-w-0 min-h-11 rounded-[10px] border border-[var(--border-control)] bg-[var(--bg-page)] px-3 py-2 text-base text-[var(--ink-primary)]";
export const control =
  "ps-ui-label ps-pressable inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border-0 bg-transparent px-2 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] disabled:cursor-default disabled:opacity-60";
export const pill =
  "ps-ui-label inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-full border px-3 text-[13px] whitespace-nowrap disabled:cursor-default";
export const selected =
  "border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs";
export const quiet =
  "border-transparent bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-whisper)]";

export function usePendingAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function run<T>(action: () => T, message: string, onSuccess?: (value: Awaited<T>) => void) {
    if (busy.current) return;
    busy.current = true;
    setError("");
    setPending(true);
    try {
      const result = await action();
      if (mounted.current) onSuccess?.(result);
    } catch {
      if (mounted.current) setError(message);
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }
  return { pending, error, run };
}

export function LoadingPlate({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="ps-display-title m-0 flex min-h-[220px] items-center justify-center gap-3 text-[16px] text-[var(--ink-secondary)]"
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
  const body = draft.trim();
  const tooLong = body.length > limit;
  return (
    <form
      aria-busy={pending}
      onSubmit={(e) => {
        e.preventDefault();
        if (body && !tooLong) void run(() => onSend(body), "回应未发送，请重试。", onSent);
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
          disabled={pending || !body || tooLong}
          className={pill + " " + selected}
        >
          <Icon name="send" size={15} />
          {pending ? "发送中…" : "发送"}
        </button>
      </div>
      <Feedback error={tooLong ? `回应请控制在 ${limit} 字以内。` : error} />
    </form>
  );
}
