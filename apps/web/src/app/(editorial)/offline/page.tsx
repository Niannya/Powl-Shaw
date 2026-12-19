import type { Metadata } from "next";
import { connection } from "next/server";
import { OfflineShelfClient } from "@/components/editorial/OfflineShelfClient";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const mobileAppCopy = await getResolvedExtraCopyCached("mobileApp");
  return {
    title: mobileAppCopy.offlineShelfTitle,
  };
}

export default async function OfflineShelfPage() {
  await connection();
  return <OfflineShelfClient />;
}
