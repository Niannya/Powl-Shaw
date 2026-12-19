import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { EmptyState, RouteHeadingFocus } from "@/components/primitives";
import { ReadingRoomClient } from "@/components/reading/ReadingRoomClient";
import { requireDeskActor } from "@/app/(editorial)/desk/_data";
import { loadMyEnrolledAuthorSlug, loadViewerAuthors } from "@/app/(editorial)/reading/_data";
import { getDatabase } from "@/server/db";
import { opaqueAccountScope } from "@/server/auth/session";
import { loadReadingWorkbench } from "@/server/reading/workbench";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.pages.reading.title,
    robots: { index: false, follow: false, noarchive: true },
  };
}

export default async function ReadingChapterRoomPage(props: {
  params: Promise<{ slug: string; chapter: string }>;
}) {
  await connection();
  const { slug, chapter } = await props.params;
  const chapterNumber = /^\d+$/.test(chapter) ? Number(chapter) : null;
  if (chapterNumber === null || !Number.isSafeInteger(chapterNumber) || chapterNumber < 1) {
    notFound();
  }

  const actor = await requireDeskActor(`/reading/${encodeURIComponent(slug)}/${chapterNumber}`);
  const handle = await getDatabase();
  const [result, ownAuthors, myEnrolledAuthorSlug] = await Promise.all([
    loadReadingWorkbench(handle.client, actor.id, slug, chapterNumber),
    loadViewerAuthors(actor.id),
    loadMyEnrolledAuthorSlug(actor.id, slug),
  ]);

  if (!result.ok) {
    if (result.reason === "not_found" || result.reason === "invalid_input") {
      notFound();
    }
    const [catalog, p5Copy] = await Promise.all([
      getResolvedSiteCopyCached(),
      getResolvedExtraCopyCached("p5"),
    ]);
    const p5 = p5Copy.reading;
    return (
      <div className="py-10">
        <BreadcrumbBar
          hideBack
          items={[
            { label: catalog.pages.reading.title, href: "/reading" },
            {
              label: p5.backToBookLink,
              href: "/reading/" + encodeURIComponent(slug),
            },
            { label: catalog.errors.forbiddenTitle },
          ]}
        />
        <RouteHeadingFocus targetId="reading-locked-heading" />
        <h1
          id="reading-locked-heading"
          tabIndex={-1}
          className="m-0 mb-4 font-[family-name:var(--font-display-serif)] text-[1.4rem] font-normal text-[var(--ink-primary)]"
        >
          {catalog.errors.forbiddenTitle}
        </h1>
        <EmptyState
          message={result.reason === "spoiler_locked" ? p5.tocLockedHint : p5.matrixPrivateNotice}
          action={
            <Link
              href={`/reading/${encodeURIComponent(slug)}`}
              data-tone="core"
              className="ps-action-btn min-h-[44px] px-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium no-underline"
            >
              {p5.backToBookLink}
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <ReadingRoomClient
      key={`${slug}:${result.workbench.currentChapter.chapterIndex}`}
      initialWorkbench={result.workbench}
      ownAuthors={ownAuthors.map((a) => ({ slug: a.slug, displayName: a.displayName }))}
      defaultAuthorSlug={myEnrolledAuthorSlug}
      accountScope={opaqueAccountScope(actor.id)}
    />
  );
}
