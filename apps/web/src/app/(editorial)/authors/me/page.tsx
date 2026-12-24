import { redirect } from "next/navigation";
import { requireDeskActor } from "../../desk/_data";
import { getDatabase } from "@/server/db";
import { getOwnerAccountProfile } from "@/server/auth/account-profile";
export const instant = false;
export default async function AccountHome({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const handoff = params["mobile_session_handoff"] === "1";
  const suffix = handoff ? "?mobile_session_handoff=1" : "";
  const actor = await requireDeskActor(`/authors/me${suffix}`);
  const { client } = await getDatabase();
  const { profile } = await getOwnerAccountProfile(client, actor.id);
  redirect(profile ? `/authors/${profile.slug}${suffix}` : `/authors/me/profile${suffix}`);
}
