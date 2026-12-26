import Link from "next/link";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { TimeMachineReturnButton } from "@/components/time-machine/TimeMachineReturnButton";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";

export default async function PastNotFound() {
  const tmCopy = await getResolvedExtraCopyCached("timeMachine");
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
          <RouteHeadingFocus targetId="past-page-heading" />
          <section className="wp-empty-card">
            <h1 id="past-page-heading" tabIndex={-1}>
              {copy.notFoundTitle}
            </h1>
            <p>{copy.notFoundBody}</p>
            <Link href="/past" className="wp-read-more">
              {tmCopy.feed.backToPastHome}
            </Link>
          </section>
        </main>
      </div>
    </div>
  );
}
