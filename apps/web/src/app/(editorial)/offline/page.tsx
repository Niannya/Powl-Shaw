import type { Metadata } from "next";
import { connection } from "next/server";
import { OfflineShelfClient } from "@/components/editorial/OfflineShelfClient";
import { MOBILE_APP_COPY } from "@/config/site-copy";

export const instant = false;

export const metadata: Metadata = {
  title: MOBILE_APP_COPY.offlineShelfTitle,
};

export default async function OfflineShelfPage() {
  await connection();
  return <OfflineShelfClient />;
}
