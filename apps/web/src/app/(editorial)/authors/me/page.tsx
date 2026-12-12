import { redirect } from "next/navigation";
import { requireDeskActor } from "../../desk/_data";
import { getDatabase } from "@/server/db";
import { getOwnerAccountProfile } from "@/server/auth/account-profile";
export const instant = false;
export default async function AccountHome() {
  const actor = await requireDeskActor("/authors/me");
  const { client } = await getDatabase();
  const { profile } = await getOwnerAccountProfile(client, actor.id);
  redirect(profile ? `/authors/${profile.slug}` : "/authors/me/profile");
}
