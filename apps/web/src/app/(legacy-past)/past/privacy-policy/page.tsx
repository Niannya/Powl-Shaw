import type { Metadata } from "next";
import Link from "next/link";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { RetroShell } from "@/components/time-machine/RetroShell";
import { TIME_MACHINE_COPY } from "@/config/time-machine-copy";
import { getPastSidebar } from "@/server/queries/time-machine";

export const instant = false;

export const metadata: Metadata = {
  title: TIME_MACHINE_COPY.privacyPolicy.title,
  robots: { index: false, follow: false },
};

export default async function PastPrivacyPolicyPage() {
  const sidebar = await getPastSidebar();
  const copy = TIME_MACHINE_COPY.privacyPolicy;

  return (
    <RetroShell sidebar={sidebar}>
      <RouteHeadingFocus targetId="past-page-heading" />

      <article className="wp-post-card">
        <nav aria-label={TIME_MACHINE_COPY.post.postedIn} className="wp-breadcrumb">
          <Link href="/past">{TIME_MACHINE_COPY.post.breadcrumbHome}</Link>
          <span aria-hidden="true">»</span>
          <span>{copy.title}</span>
        </nav>

        <h1 id="past-page-heading" tabIndex={-1} className="wp-article-h1">
          {copy.title}
        </h1>

        <div className="wp-pdf-notice">
          <p className="m-0">{copy.archiveBanner}</p>
        </div>

        <div className="wp-entry-content">
          {copy.sections.map((section) => (
            <section key={section.heading}>
              <h2>{section.heading}</h2>
              {section.paragraphs.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </section>
          ))}
        </div>
      </article>
    </RetroShell>
  );
}
