"use client";

import Link from "next/link";
import { TimeMachineReturnButton } from "@/components/time-machine/TimeMachineReturnButton";
import { TIME_MACHINE_COPY } from "@/config/time-machine-copy";

export default function LegacyPastError({ reset }: Readonly<{ error: Error; reset: () => void }>) {
  const copy = TIME_MACHINE_COPY.states;

  return (
    <div className="wp-page-outer">
      <div className="wp-sheet-frame">
        <header className="wp-masthead">
          <div className="wp-masthead-top">
            <div className="wp-brand">
              <p className="wp-site-title">
                <Link href="/past">{TIME_MACHINE_COPY.site.title}</Link>
              </p>
              <p className="wp-site-tagline">{TIME_MACHINE_COPY.site.tagline}</p>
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
                {TIME_MACHINE_COPY.feed.backToPastHome}
              </Link>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
