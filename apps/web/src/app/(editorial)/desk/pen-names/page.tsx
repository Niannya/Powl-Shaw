import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { notFound } from "next/navigation";
import { getDatabase } from "@/server/db";
import { listPenNames } from "@/server/works/pen-names";
import { requireDeskActor } from "../_data";
import { PenNamesClient } from "@/components/desk/PenNamesClient";
import { PROFILE_COPY } from "@/config/profile-copy";
export const instant = false;
export const metadata = { title: PROFILE_COPY.penTitle, robots: { index: false, follow: false } };
export default async function PenNames() {
  const actor = await requireDeskActor("/desk/pen-names");
  const { client } = await getDatabase();
  const list = await listPenNames(client, actor.id);
  if (!list) notFound();
  return (
    <>
      <BreadcrumbBar
        items={[{ label: "工作台", href: "/desk" }, { label: PROFILE_COPY.penTitle }]}
      />
      <PenNamesClient initial={list} />
    </>
  );
}
