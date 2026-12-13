import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Forbidden from "@/app/forbidden";
import {
  loadCuratorDashboardData,
  loadCuratorEventDetailData,
  requireCuratorActor,
} from "@/app/(editorial)/desk/curator/_data";
import { CuratorConsoleClient } from "@/components/desk/CuratorConsoleClient";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.desk.curator.title,
    robots: { index: false, follow: false },
  };
}

export default async function DeskCuratorDetailPage({
  params,
}: Readonly<{
  params: Promise<{ slug: string }>;
}>) {
  const { slug } = await params;
  const actor = await requireCuratorActor(`/desk/curator/${slug}`);
  if (!actor) {
    return <Forbidden />;
  }

  const dashboard = await loadCuratorDashboardData(actor);
  const detail = await loadCuratorEventDetailData(actor, slug, dashboard);
  if (!detail) {
    notFound();
  }

  return (
    <DeskNavigation actor={actor}>
      <CuratorConsoleClient mode="detail" detail={detail} dashboard={dashboard} />
    </DeskNavigation>
  );
}
