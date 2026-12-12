import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import type { Metadata } from "next";
import { DeskOverviewClient } from "@/components/desk/DeskOverviewClient";
import { SITE_COPY } from "@/config/site-copy";
import { canManageReading, canPlanEvents, hasGrant } from "@/server/auth/management";
import { getDatabase } from "@/server/db";
import { loadDeskOverviewData, requireDeskActor } from "./_data";

export const instant = false;

export const metadata: Metadata = {
  title: SITE_COPY.desk.title,
  robots: { index: false, follow: false },
};

export default async function DeskPage() {
  const actor = await requireDeskActor("/desk");
  const [data, handle] = await Promise.all([loadDeskOverviewData(actor), getDatabase()]);
  const [canManageReadingBooks, canPlan, members, moderation] = await Promise.all([
    canManageReading(handle.client, actor.id),
    canPlanEvents(handle.client, actor.id),
    hasGrant(handle.client, actor.id, "members"),
    hasGrant(handle.client, actor.id, "moderation"),
  ]);
  return (
    <DeskNavigation actor={actor}>
      <DeskOverviewClient
        initialData={data}
        management={{
          canManageReading: canManageReadingBooks,
          canPlanEvents: canPlan,
          manageAccounts: members || moderation,
        }}
      />
    </DeskNavigation>
  );
}
