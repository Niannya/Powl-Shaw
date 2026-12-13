import { DeskNavigation } from "../DeskNavigation";
import { DeskWorksClient } from "@/components/desk/DeskOverviewClient";
import { loadDeskOverviewData, requireDeskActor } from "../_data";
import { DESK_RENEWAL_COPY } from "@/config/site-copy";
export const instant = false;
export const metadata = {
  title: DESK_RENEWAL_COPY.myWorks,
  robots: { index: false, follow: false },
};
export default async function WorksPage() {
  const actor = await requireDeskActor("/desk/works");
  const { works } = await loadDeskOverviewData(actor);
  return (
    <DeskNavigation actor={actor}>
      <DeskWorksClient actor={actor} initialWorks={works} />
    </DeskNavigation>
  );
}
