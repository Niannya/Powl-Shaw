"use client";

import Link from "next/link";
import { TimeMachineReturnButton } from "@/components/time-machine/TimeMachineReturnButton";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

export default function LegacyPastError({ reset }: Readonly<{ error: Error; reset: () => void }>) {
  const tmCopy = useExtraCopy("timeMachine");
  const copy = tmCopy.states;

  return (
    <div className="wp-page-outer">
      <div className="wp-sheet-frame">
        <header className="wp-masthead">
          <div className="wp-masthead-top">
            <div className="wp-brand">
              <p className="wp-site-title">
                <Link href="/past">{tmCopy.site.title}</Link>
              </p>
              <p className="wp-site-tagline">{tmCopy.site.tagline}</p>
            </div>
            <TimeMachineReturnButton />
          </div>
        </header>

        <main className="wp-body-wrap">
          <section className="wp-empty-card">
            <h1>{copy.errorTitle}</h1>
            <p>{copy.errorBody}</p>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={reset} className="wp-search-submit">
                {copy.retryAction}
              </button>
              <Link href="/past" className="wp-read-more">
                {tmCopy.feed.backToPastHome}
              </Link>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
