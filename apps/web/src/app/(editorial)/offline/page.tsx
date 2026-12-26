import type { Metadata } from "next";
import { connection } from "next/server";
import { getOptionalServerActor } from "@/app/(editorial)/desk/_data";
import { OfflineShelfClient } from "@/components/editorial/OfflineShelfClient";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import { opaqueAccountScope } from "@/server/auth/session";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const mobileAppCopy = await getResolvedExtraCopyCached("mobileApp");
  return {
    title: mobileAppCopy.offlineShelfTitle,
  };
}

export default async function OfflineShelfPage() {
  await connection();
  const actor = await getOptionalServerActor();
  return <OfflineShelfClient accountScope={actor ? opaqueAccountScope(actor.id) : null} />;
}
