import { DelayedLoadingText } from "@/components/primitives";

export interface SalonLoadingFallbackProps {
  readonly variant: "portal" | "notes" | "threads" | "detail" | "folios";
}

/**
 * Equal-height `<Suspense>` fallback for `/salon*` (`08 §6`, `ui-states`):
 * - Reserves layout height (`min-h-[62vh]`) to prevent CLS during merged SSR streaming.
 * - Zero green background fill, zero spinner; pure typographic `正在取卷……` appears only after 400ms.
 */
export function SalonLoadingFallback({ variant }: Readonly<SalonLoadingFallbackProps>) {
  if (variant === "portal") {
    return (
      <div aria-busy="true" className="grid min-h-[62vh] grid-cols-1 gap-7 lg:grid-cols-12">
        <div className="min-h-[420px] border border-[var(--border-hair)] border-t border-t-[var(--zone-accent)] [border-top-style:dashed] bg-[var(--bg-sheet)] px-6 py-8 lg:col-span-5">
          <div className="h-4 w-24 bg-[var(--bg-whisper)]" />
          <div className="py-12 text-center">
            <DelayedLoadingText delayMs={400} />
          </div>
        </div>
        <div className="min-h-[420px] border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-accent)] bg-[var(--bg-sheet)] px-7 py-8 lg:col-span-7">
          <div className="h-4 w-28 bg-[var(--bg-whisper)]" />
        </div>
      </div>
    );
  }

  if (variant === "folios") {
    return (
      <div aria-busy="true" className="flex min-h-[62vh] flex-col gap-6">
        <div className="h-8 w-40 bg-[var(--bg-whisper)]" />
        <div className="h-3 w-[min(28rem,80%)] bg-[var(--bg-whisper)]" />
        <div className="border-t border-[var(--border-hair)] pt-6">
          <div className="py-14 text-center">
            <DelayedLoadingText delayMs={400} />
          </div>
        </div>
      </div>
    );
  }

  if (variant === "detail") {
    return (
      <div
        aria-busy="true"
        className="min-h-[62vh] w-full border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-accent)] bg-[var(--bg-sheet)] px-6 py-10 sm:px-10"
      >
        <div className="mx-auto max-w-[720px]">
          <div className="mb-5 h-7 w-2/3 bg-[var(--bg-whisper)]" />
          <div className="py-14 text-center">
            <DelayedLoadingText delayMs={400} />
          </div>
        </div>
      </div>
    );
  }

  const dashed = variant === "notes";
  return (
    <div
      aria-busy="true"
      className={`min-h-[62vh] border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-6 py-10 sm:px-8 ${
        dashed
          ? "border-t border-t-[var(--zone-accent)] [border-top-style:dashed]"
          : "border-t-2 border-t-[var(--zone-accent)]"
      }`}
    >
      <div className="mb-5 h-5 w-40 bg-[var(--bg-whisper)]" />
      <div className="py-14 text-center">
        <DelayedLoadingText delayMs={400} />
      </div>
    </div>
  );
}
