import type { Metadata } from "next";
import { EmptyRoomClient } from "@/components/wander/EmptyRoomClient";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { getWanderPoolData } from "@/server/queries/wander";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: copy.pages.wander.title,
    description: copy.pages.wander.lead,
    robots: { index: false, follow: false },
  };
}

export default async function WanderPage() {
  const [pool, siteCopy] = await Promise.all([getWanderPoolData(), getResolvedSiteCopyCached()]);
  return <EmptyRoomClient fragments={pool.fragments} wanderCopy={siteCopy.pages.wander} />;
}
