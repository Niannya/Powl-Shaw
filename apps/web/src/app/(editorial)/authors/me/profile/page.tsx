import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { notFound } from "next/navigation";
import { getDatabase } from "@/server/db";
import { getProfileSettings } from "@/server/auth/account-profile";
import { requireDeskActor } from "../../../desk/_data";
import { AccountProfileEditor } from "@/components/profile/AccountProfileEditor";
import { PROFILE_COPY } from "@/config/profile-copy";
export const instant = false;
export const metadata = { title: PROFILE_COPY.edit, robots: { index: false, follow: false } };
export default async function ProfilePage() {
  const actor = await requireDeskActor("/authors/me/profile");
  const { client } = await getDatabase();
  const settings = await getProfileSettings(client, actor.id);
  if (!settings) notFound();
  return (
    <>
      <BreadcrumbBar items={[{ label: "工作台", href: "/desk" }, { label: PROFILE_COPY.edit }]} />
      <AccountProfileEditor initial={settings} />
    </>
  );
}
