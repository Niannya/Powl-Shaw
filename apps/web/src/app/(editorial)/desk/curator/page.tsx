import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import type { Metadata } from "next";
import Forbidden from "@/app/forbidden";
import {
  loadCuratorDashboardData,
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

export default async function DeskCuratorPage() {
  const actor = await requireCuratorActor("/desk/curator");
  if (!actor) {
    return <Forbidden />;
  }

  const dashboard = await loadCuratorDashboardData(actor);
  return (
    <DeskNavigation actor={actor}>
      <CuratorConsoleClient mode="dashboard" dashboard={dashboard} />
    </DeskNavigation>
  );
}
