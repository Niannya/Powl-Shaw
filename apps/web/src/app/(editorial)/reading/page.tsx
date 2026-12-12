import type { Metadata } from "next";
import { connection } from "next/server";
import { ReadingHallClient } from "@/components/reading/ReadingHallClient";
import { SITE_COPY } from "@/config/site-copy";
import { getOptionalServerActor } from "@/app/(editorial)/desk/_data";
import { loadReadingCatalogLive, loadReadingHallPrivateContext } from "./_data";

export const instant = false;

export const metadata: Metadata = {
  title: SITE_COPY.pages.reading.title,
  description: SITE_COPY.pages.reading.lead,
  robots: { index: false, follow: false },
};

async function ReadingHallStream() {
  const [books, actor] = await Promise.all([loadReadingCatalogLive(), getOptionalServerActor()]);
  const privateContext = await loadReadingHallPrivateContext(actor);
  return <ReadingHallClient books={books} privateContext={privateContext} />;
}

export default async function ReadingHallPage() {
  await connection();
  return <ReadingHallStream />;
}
