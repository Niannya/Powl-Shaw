import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminConsoleClient } from "@/components/desk/AdminConsoleClient";
import { SITE_COPY } from "@/config/site-copy";
import { loadAdminConsoleData, requireDeskActor } from "../_data";

export const instant = false;

export const metadata: Metadata = {
  title: SITE_COPY.desk.admin.title,
  robots: { index: false, follow: false },
};

export default async function DeskAdminPage() {
  const actor = await requireDeskActor("/desk/admin");
  const data = await loadAdminConsoleData(actor);
  if (!data) {
    redirect("/home");
  }
  return (
    <DeskNavigation actor={actor}>
      <AdminConsoleClient initialData={data} />
    </DeskNavigation>
  );
}
