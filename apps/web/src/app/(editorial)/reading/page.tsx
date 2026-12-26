import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import { connection } from "next/server";
import { ReadingHallClient } from "@/components/reading/ReadingHallClient";
import { getOptionalServerActor } from "@/app/(editorial)/desk/_data";
import { loadReadingCatalogLive, loadReadingHallPrivateContext } from "./_data";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.pages.reading.title,
    description: catalog.pages.reading.lead,
    robots: { index: false, follow: false },
  };
}

async function ReadingHallStream() {
  const [books, actor] = await Promise.all([loadReadingCatalogLive(), getOptionalServerActor()]);
  const privateContext = await loadReadingHallPrivateContext(actor);
  return <ReadingHallClient books={books} privateContext={privateContext} />;
}

export default async function ReadingHallPage() {
  await connection();
  return <ReadingHallStream />;
}
