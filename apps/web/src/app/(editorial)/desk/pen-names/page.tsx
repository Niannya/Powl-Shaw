import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { notFound } from "next/navigation";
import { getDatabase } from "@/server/db";
import { listPenNames } from "@/server/works/pen-names";
import { requireDeskActor } from "../_data";
import { PenNamesClient } from "@/components/desk/PenNamesClient";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
export const instant = false;
export async function generateMetadata() {
  const profileCopy = await getResolvedExtraCopyCached("profile");
  return { title: profileCopy.penTitle, robots: { index: false, follow: false } };
}
export default async function PenNames() {
  const [actor, profileCopy] = await Promise.all([
    requireDeskActor("/desk/pen-names"),
    getResolvedExtraCopyCached("profile"),
  ]);
  const { client } = await getDatabase();
  const list = await listPenNames(client, actor.id);
  if (!list) notFound();
  return (
    <>
      <BreadcrumbBar
        items={[{ label: "工作台", href: "/desk" }, { label: profileCopy.penTitle }]}
      />
      <PenNamesClient initial={list} />
    </>
  );
}
