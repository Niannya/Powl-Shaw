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
export default async function AuthorProfilePage({ params }: { params: Promise<{ slug: string }> }) {
  await connection();
  const { slug } = await params;
  const { client } = await getDatabase();
  const profile = await loadAuthorProfile(client, slug);
  if (!profile) notFound();
  if (profile.redirectTo) redirect(profile.redirectTo);
  return <AuthorProfileClient key={slug} profile={profile} />;
}
