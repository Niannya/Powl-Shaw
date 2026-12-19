import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ArictiaButton, DelayedLoadingText, StatusNotice } from "@/components/primitives";
import { ReadingAnnotationsClient } from "@/components/reading/ReadingAnnotationsClient";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { getOptionalServerActor } from "@/app/(editorial)/desk/_data";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { getDatabase } from "@/server/db";
import {
  loadAllBookBubblesPage,
  type BookAnnotationsScope,
  type BookAnnotationsSort,
} from "@/server/reading/bubble-queries";
import { loadReadingBookOverviewSafe } from "../../_data";

export const instant = false;

export async function generateMetadata(props: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await props.params;
  const [loaded, p5Copy] = await Promise.all([
    loadReadingBookOverviewSafe(slug),
    getResolvedExtraCopyCached("p5"),
  ]);
  const p5 = p5Copy.reading;
  return {
    title: loaded
      ? `${p5.annotationsPageTitle} · ${loaded.overview.book.title}`
      : p5.annotationsPageTitle,
    robots: { index: false, follow: false },
  };
}

function parseSort(raw: string | undefined): BookAnnotationsSort {
  switch (raw) {
    case "oldest":
    case "chapter":
    case "popular":
    case "replies":
    case "newest":
      return raw;
    default:
      return "newest";
  }
}

function parseScope(raw: string | undefined): BookAnnotationsScope {
  switch (raw) {
    case "mine":
    case "quotes":
    case "chapter_note":
    case "all":
      return raw;
    default:
      return "all";
  }
}

async function ReadingAnnotationsStream({
  slug,
  searchParams,
}: Readonly<{
  slug: string;
  searchParams: {
    readonly sort?: string;
    readonly scope?: string;
    readonly chapter?: string;
    readonly member?: string;
    readonly q?: string;
    readonly page?: string;
  };
}>) {
  const [catalog, p5Copy] = await Promise.all([
    getResolvedSiteCopyCached(),
    getResolvedExtraCopyCached("p5"),
  ]);
  const p5 = p5Copy.reading;
  const loaded = await loadReadingBookOverviewSafe(slug);
  if (!loaded) notFound();

  const actor = await getOptionalServerActor();
  if (!actor) {
    return (
      <div className="flex flex-col gap-5">
        <BreadcrumbBar
          items={[
            { label: catalog.pages.reading.title, href: "/reading" },
            {
              label: loaded.overview.book.title,
              href: `/reading/${encodeURIComponent(slug)}`,
            },
            { label: p5.annotationsPageTitle },
          ]}
        />
        <StatusNotice variant="info">{p5.recentBubblesGuestHint}</StatusNotice>
        <div>
          <ArictiaButton
            href={`/login?next=${encodeURIComponent(`/reading/${slug}/annotations`)}`}
            tone="zone"
          >
            {catalog.chrome.nav.login}
          </ArictiaButton>
        </div>
      </div>
    );
  }

  const rawCh = Number(searchParams.chapter);
  const chapterIndex = Number.isInteger(rawCh) && rawCh > 0 ? rawCh : null;
  const rawPage = Number(searchParams.page);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const sort = parseSort(searchParams.sort);
  const scope = parseScope(searchParams.scope);
  const member = searchParams.member?.trim() ?? "";
  const q = searchParams.q?.trim() ?? "";

  const handle = await getDatabase();
  const result = await loadAllBookBubblesPage(handle.client, actor.id, slug, {
    sort,
    scope,
    chapterIndex,
    member,
    q,
    page,
  });

  if (!result.ok) {
    if (result.status === 404) notFound();
    return (
      <div className="flex flex-col gap-5">
        <BreadcrumbBar
          items={[
            { label: catalog.pages.reading.title, href: "/reading" },
            {
              label: loaded.overview.book.title,
              href: `/reading/${encodeURIComponent(slug)}`,
            },
            { label: p5.annotationsPageTitle },
          ]}
        />
        <StatusNotice variant="info">{p5.recentBubblesLockedHint}</StatusNotice>
        <div>
          <Link
            href={`/reading/${encodeURIComponent(slug)}`}
            className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] underline-offset-[0.2em] hover:underline"
          >
            {p5.annotationsBackToBook}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <ReadingAnnotationsClient
      data={result.data}
      initialFilters={{ sort, scope, chapter: chapterIndex, member, q }}
    />
  );
}

export default async function ReadingAnnotationsPage(props: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    sort?: string;
    scope?: string;
    chapter?: string;
    member?: string;
    q?: string;
    page?: string;
  }>;
}) {
  await connection();
  const [{ slug }, searchParams] = await Promise.all([props.params, props.searchParams]);
  return (
    <Suspense
      fallback={
        <div className="min-h-[45vh] py-12">
          <DelayedLoadingText />
        </div>
      }
    >
      <ReadingAnnotationsStream slug={slug} searchParams={searchParams} />
    </Suspense>
  );
}
