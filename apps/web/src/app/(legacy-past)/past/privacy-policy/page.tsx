import type { Metadata } from "next";
import Link from "next/link";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { RetroShell } from "@/components/time-machine/RetroShell";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import { getPastSidebar } from "@/server/queries/time-machine";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const tmCopy = await getResolvedExtraCopyCached("timeMachine");
  return {
    title: tmCopy.privacyPolicy.title,
    robots: { index: false, follow: false },
  };
}

export default async function PastPrivacyPolicyPage() {
  const [sidebar, tmCopy] = await Promise.all([
    getPastSidebar(),
    getResolvedExtraCopyCached("timeMachine"),
  ]);
  const copy = tmCopy.privacyPolicy;

  return (
    <RetroShell sidebar={sidebar}>
      <RouteHeadingFocus targetId="past-page-heading" />

      <article className="wp-post-card">
        <nav aria-label={tmCopy.post.postedIn} className="wp-breadcrumb">
          <Link href="/past">{tmCopy.post.breadcrumbHome}</Link>
          <span aria-hidden="true">»</span>
          <span>{copy.title}</span>
        </nav>

        <h1 id="past-page-heading" tabIndex={-1} className="wp-article-h1">
          {copy.title}
        </h1>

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
