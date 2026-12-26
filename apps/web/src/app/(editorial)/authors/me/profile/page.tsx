import type { Metadata } from "next";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { notFound } from "next/navigation";
import { getDatabase } from "@/server/db";
import { getProfileSettings } from "@/server/auth/account-profile";
import { requireDeskActor } from "../../../desk/_data";
import { AccountProfileEditor } from "@/components/profile/AccountProfileEditor";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
export const instant = false;
export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedExtraCopyCached("profile");
  return { title: copy.edit, robots: { index: false, follow: false } };
}
export default async function ProfilePage() {
  const [actor, copy] = await Promise.all([
    requireDeskActor("/authors/me/profile"),
    getResolvedExtraCopyCached("profile"),
  ]);
  const { client } = await getDatabase();
  const settings = await getProfileSettings(client, actor.id);
  if (!settings) notFound();
  return (
    <>
      <BreadcrumbBar items={[{ label: "工作台", href: "/desk" }, { label: copy.edit }]} />
      <AccountProfileEditor initial={settings} />
    </>
  );
}
