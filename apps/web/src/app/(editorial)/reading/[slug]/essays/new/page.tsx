import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ReadingEssayEditorClient } from "@/components/reading/ReadingEssayEditorClient";
import { requireDeskActor } from "@/app/(editorial)/desk/_data";
import { getDatabase } from "@/server/db";
import { opaqueAccountScope } from "@/server/auth/session";
import { loadMyBookEssayWorkspace } from "@/server/reading/essays";
import { loadReadingBookOverviewSafe, loadViewerAuthors } from "../../../_data";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.pages.reading.writeEssayAction,
    robots: { index: false, follow: false },
  };
}

export default async function NewReadingEssayPage(props: { params: Promise<{ slug: string }> }) {
  await connection();
  const { slug } = await props.params;
  const actor = await requireDeskActor(`/reading/${encodeURIComponent(slug)}/essays/new`);
  const loaded = await loadReadingBookOverviewSafe(slug);
  if (!loaded) {
    notFound();
  }
  const handle = await getDatabase();
  const [workspace, ownAuthors] = await Promise.all([
    loadMyBookEssayWorkspace(handle.client, actor.id, slug),
    loadViewerAuthors(actor.id),
  ]);
  if (!workspace.ok) {
    notFound();
  }

  return (
    <ReadingEssayEditorClient
      bookSlug={slug}
      bookTitle={loaded.overview.book.title}
      bookAuthor={loaded.overview.book.bookAuthor}
      totalChapters={workspace.totalChapters}
      ownAuthors={ownAuthors}
      existingEssay={workspace.myEssays[0] ?? null}
      existingEssays={workspace.myEssays}
      myHighlights={workspace.myHighlights}
      accountScope={opaqueAccountScope(actor.id)}
    />
  );
}
