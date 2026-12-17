import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RetroPostList } from "@/components/time-machine/RetroPostList";
import { RetroShell } from "@/components/time-machine/RetroShell";
import { TIME_MACHINE_COPY } from "@/config/time-machine-copy";
import { tryDecodeURIComponent } from "@/server/http/percent-decode";
import { getPastCategoryArchive } from "@/server/queries/time-machine";

export const instant = false;

interface PastCategoryPageProps {
  readonly params: Promise<{ readonly segments: string[] }>;
  readonly searchParams: Promise<{ readonly page?: string | string[] }>;
}

function decodeSegments(raw: readonly string[]): string[] | null {
  const out: string[] = [];
  for (const seg of raw) {
    const decoded = tryDecodeURIComponent(seg);
    if (decoded === null || decoded.length === 0) return null;
    out.push(decoded);
  }
  return out.length > 0 ? out : null;
}

function readPage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

export async function generateMetadata({ params }: PastCategoryPageProps): Promise<Metadata> {
  const { segments } = await params;
  const decoded = decodeSegments(segments);
  if (!decoded)
    return {
      title: TIME_MACHINE_COPY.states.notFoundTitle,
      robots: { index: false, follow: false },
    };
  const { view } = await getPastCategoryArchive(decoded, 1);
  return {
    title: view
      ? `${TIME_MACHINE_COPY.feed.categoryHeadingPrefix}${view.category.name}`
      : TIME_MACHINE_COPY.states.notFoundTitle,
    robots: { index: false, follow: false },
  };
}

export default async function PastCategoryPage({ params, searchParams }: PastCategoryPageProps) {
  const [{ segments }, sp] = await Promise.all([params, searchParams]);
  const decoded = decodeSegments(segments);
  if (!decoded) notFound();

  const page = readPage(sp.page);
  const { sidebar, view } = await getPastCategoryArchive(decoded, page);
  if (!view) notFound();

  const feedCopy = TIME_MACHINE_COPY.feed;

  return (
    <RetroShell sidebar={sidebar} activeCategorySlug={view.category.slug}>
      <RetroPostList
        heading={`${feedCopy.categoryHeadingPrefix}${view.category.name}`}
        description={view.category.description}
        breadcrumbs={view.breadcrumbs}
        feed={view.feed}
        baseHref={view.category.href}
        emptyMessage={feedCopy.emptyCategory}
        showBackToHome
      />
    </RetroShell>
  );
}
