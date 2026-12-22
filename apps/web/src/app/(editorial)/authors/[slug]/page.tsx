import { cacheLife, cacheTag } from "next/cache";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getDatabase } from "@/server/db";
import { loadAuthorProfile } from "@/server/auth/author-profile";
import { AuthorProfileClient } from "@/components/editorial/AuthorProfileClient";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;
export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedExtraCopyCached("profile");
  return { title: copy.title, robots: { index: false, follow: false } };
}
async function publicProfile(slug: string) {
  "use cache";
  cacheLife("minutes");
  const tags = [
    "public-profiles",
    "works-index",
    "events-index",
    "reviews-index",
    "home",
    "reading-index",
  ];
  if (slug.length > 0 && slug.length <= 120) {
    tags.push(`author:${slug}`);
  }
  cacheTag(...tags);
  return loadAuthorProfile((await getDatabase()).client, slug);
}

export default async function AuthorProfilePage({ params }: { params: Promise<{ slug: string }> }) {
  await connection();
  const { slug } = await params;
  const profile = await publicProfile(slug);
  if (!profile) notFound();
  if (profile.redirectTo) redirect(profile.redirectTo);
  return <AuthorProfileClient key={slug} profile={profile} />;
}
