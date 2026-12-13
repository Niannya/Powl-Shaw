import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminConsoleClient } from "@/components/desk/AdminConsoleClient";
import { loadAdminConsoleData, requireDeskActor } from "../_data";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.desk.admin.title,
    robots: { index: false, follow: false },
  };
}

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
