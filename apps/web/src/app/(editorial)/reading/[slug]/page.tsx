import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { DelayedLoadingText } from "@/components/primitives";
import { ReadingBookClient } from "@/components/reading/ReadingBookClient";
import { getOptionalServerActor } from "@/app/(editorial)/desk/_data";
import { loadReadingBookOverviewSafe, loadReadingBookPrivateContext } from "../_data";

export const instant = false;

export async function generateMetadata(props: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  const { slug } = await props.params;
  const loaded = await loadReadingBookOverviewSafe(slug);
  return {
    title: loaded
      ? `${loaded.overview.book.title} · ${catalog.pages.reading.title}`
      : catalog.pages.reading.title,
    robots: { index: false, follow: false },
  };
}

async function ReadingBookPrivateStream({
  slug,
  loaded,
}: Readonly<{
  slug: string;
  loaded: NonNullable<Awaited<ReturnType<typeof loadReadingBookOverviewSafe>>>;
}>) {
  const actor = await getOptionalServerActor();
  const privateContext = await loadReadingBookPrivateContext(actor, slug);
  return (
    <ReadingBookClient
      overview={loaded.overview}
      accessMode={loaded.accessMode}
      privateContext={privateContext}
    />
  );
}

export default async function ReadingBookPage(props: { params: Promise<{ slug: string }> }) {
  await connection();
  const { slug } = await props.params;
  const loaded = await loadReadingBookOverviewSafe(slug);
  if (!loaded) {
    notFound();
  }
  return (
    <Suspense
      fallback={
        <div className="min-h-[45vh] py-12">
          <DelayedLoadingText />
        </div>
      }
    >
      <ReadingBookPrivateStream slug={slug} loaded={loaded} />
    </Suspense>
  );
}
