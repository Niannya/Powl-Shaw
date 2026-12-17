import Link from "next/link";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { TimeMachineReturnButton } from "@/components/time-machine/TimeMachineReturnButton";
import { TIME_MACHINE_COPY } from "@/config/time-machine-copy";

export default function PastNotFound() {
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
          <RouteHeadingFocus targetId="past-page-heading" />
          <section className="wp-empty-card">
            <h1 id="past-page-heading" tabIndex={-1}>
              {copy.notFoundTitle}
            </h1>
            <p>{copy.notFoundBody}</p>
            <Link href="/past" className="wp-read-more">
              {TIME_MACHINE_COPY.feed.backToPastHome}
            </Link>
          </section>
        </main>
      </div>
    </div>
  );
}
