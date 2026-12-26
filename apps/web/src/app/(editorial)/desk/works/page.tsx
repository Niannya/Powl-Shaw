import { DeskNavigation } from "../DeskNavigation";
import { DeskWorksClient } from "@/components/desk/DeskOverviewClient";
import { loadDeskOverviewData, requireDeskActor } from "../_data";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
export const instant = false;
export async function generateMetadata() {
  const deskRenewal = await getResolvedExtraCopyCached("deskRenewal");
  return {
    title: deskRenewal.myWorks,
    robots: { index: false, follow: false },
  };
}
export default async function WorksPage() {
  const actor = await requireDeskActor("/desk/works");
  const { works } = await loadDeskOverviewData(actor);
  return (
    <DeskNavigation actor={actor}>
      <DeskWorksClient actor={actor} initialWorks={works} />
    </DeskNavigation>
  );
}
