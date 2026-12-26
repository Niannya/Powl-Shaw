import type { Metadata } from "next";
import { BulletinsArchiveClient } from "@/components/editorial/BulletinsArchiveClient";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import { getAllPublicBulletins } from "@/server/queries/home";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedExtraCopyCached("bulletins");
  return {
    title: copy.title,
    description: copy.lead,
    robots: { index: true, follow: true },
  };
}

export default async function BulletinsPage() {
  const items = await getAllPublicBulletins();
  return <BulletinsArchiveClient items={items} />;
}
