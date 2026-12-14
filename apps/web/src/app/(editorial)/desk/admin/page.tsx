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

export default async function DeskAdminPage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string | string[];
    q?: string | string[];
    page?: string | string[];
  }>;
}) {
  const actor = await requireDeskActor("/desk/admin");
  const data = await loadAdminConsoleData(actor, await searchParams);
  if (!data) {
    redirect("/home");
  }
  return (
    <DeskNavigation actor={actor}>
      <AdminConsoleClient
        key={JSON.stringify([
          data.tab,
          data.claimPage.page,
          data.workPage.page,
          data.workPage.query,
        ])}
        initialData={data}
      />
    </DeskNavigation>
  );
}
