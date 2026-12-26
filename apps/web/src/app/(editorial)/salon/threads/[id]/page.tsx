import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { loadSalonThreadDetailPageData } from "@/app/(editorial)/salon/_data";
import { SalonLoadingFallback } from "@/components/salon/SalonLoadingFallback";
import { SalonThreadDetailClient } from "@/components/salon/SalonThreadDetailClient";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: `${copy.pages.salon.threadsHeading} · ${copy.pages.salon.title}`,
    description: copy.pages.salon.lead,
    robots: { index: false, follow: false },
  };
}

interface SalonThreadDetailPageProps {
  readonly params: Promise<{ readonly id: string }>;
  readonly searchParams: Promise<{ readonly onlyOp?: string | string[] }>;
}

function SalonThreadDetailStream({
  detail,
  viewer,
  onlyOp,
}: Readonly<{
  detail: NonNullable<Awaited<ReturnType<typeof loadSalonThreadDetailPageData>>["detail"]>;
  viewer: Awaited<ReturnType<typeof loadSalonThreadDetailPageData>>["viewer"];
  onlyOp: boolean;
}>) {
  return (
    <SalonThreadDetailClient
      detail={detail}
      onlyOp={onlyOp}
      isLoggedIn={viewer.actor !== null}
      ownAuthors={viewer.ownAuthors}
    />
  );
}

export default async function SalonThreadDetailPage({
  params,
  searchParams,
}: Readonly<SalonThreadDetailPageProps>) {
  await connection();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const onlyOpRaw = Array.isArray(sp.onlyOp) ? sp.onlyOp[0] : sp.onlyOp;
  const onlyOp = onlyOpRaw === "1" || onlyOpRaw === "true";
  const { detail, viewer } = await loadSalonThreadDetailPageData(id, onlyOp);
  if (!detail) notFound();
  return (
    <Suspense fallback={<SalonLoadingFallback variant="detail" />}>
      <SalonThreadDetailStream detail={detail} viewer={viewer} onlyOp={onlyOp} />
    </Suspense>
  );
}
