"use client";

import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { useSiteCopy } from "@/lib/ui/site-copy-context";
import Link from "next/link";

export default function AppError({
  reset,
}: Readonly<{
  error: Error & { digest?: string };
  reset: () => void;
}>) {
  const catalog = useSiteCopy();

  const { errors } = catalog;

  return (
    <main className="mx-auto flex min-h-[60dvh] max-w-[44rem] flex-col justify-center px-6 py-[var(--spacing-3)] text-[var(--ink-primary)]">
      <BreadcrumbBar items={[{ label: errors.unexpectedErrorTitle }]} />
      <div className="border-t-2 border-[var(--ink-primary)] pt-[var(--spacing-2)]">
        <h1 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.56rem] font-normal tracking-[0.03em]">
          {errors.unexpectedErrorTitle}
        </h1>
        <p className="mt-[var(--spacing-h)] mb-[var(--spacing-2)] text-[var(--ink-secondary)]">
          {errors.unexpectedErrorDescription}
        </p>
        <div className="flex flex-wrap items-center gap-4 font-[family-name:var(--font-ui)] text-[0.85rem]">
          <button
            type="button"
            onClick={() => reset()}
            data-tone="core"
            className="ps-action-btn min-h-[44px] px-5 font-[family-name:var(--font-ui)]"
          >
            {errors.retryAction}
          </button>
          <Link
            href="/home"
            className="inline-flex min-h-[44px] items-center text-[var(--ink-secondary)] no-underline hover:underline"
          >
            [ {errors.notFoundHomeAction} ]
          </Link>
        </div>
      </div>
    </main>
  );
}
