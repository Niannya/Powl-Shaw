import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RetroPostArticle } from "@/components/time-machine/RetroPostArticle";
import { RetroShell } from "@/components/time-machine/RetroShell";
import { TIME_MACHINE_COPY } from "@/config/time-machine-copy";
import { tryDecodeURIComponent } from "@/server/http/percent-decode";
import { getPastPostDetail } from "@/server/queries/time-machine";

export const instant = false;

interface PastPostPageProps {
  readonly params: Promise<{ readonly slug: string }>;
  readonly searchParams: Promise<{ readonly chapter?: string | string[] }>;
}

function readChapter(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export async function generateMetadata({ params }: PastPostPageProps): Promise<Metadata> {
  const { slug } = await params;
  const decoded = tryDecodeURIComponent(slug);
  if (!decoded) {
    return {
      title: TIME_MACHINE_COPY.states.notFoundTitle,
      robots: { index: false, follow: false },
    };
  }
  const { post } = await getPastPostDetail(decoded);
  return {
    title: post ? post.title : TIME_MACHINE_COPY.states.notFoundTitle,
    robots: { index: false, follow: false },
  };
}

export default async function PastPostPage({ params, searchParams }: PastPostPageProps) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const decoded = tryDecodeURIComponent(slug);
  if (!decoded) notFound();

  const chapterSlug = readChapter(sp.chapter);
  const { sidebar, post } = await getPastPostDetail(decoded, chapterSlug);
  if (!post) notFound();

  const activeCategorySlug =
    post.primaryBreadcrumb[post.primaryBreadcrumb.length - 1]?.slug ?? null;

  return (
    <RetroShell sidebar={sidebar} activeCategorySlug={activeCategorySlug}>
      <RetroPostArticle post={post} />
    </RetroShell>
  );
}
