import { CollectionPage } from "../../CollectionPage";
import { connection } from "next/server";
export const instant = false;
export const metadata = { title: "列书单或文章单", robots: { index: false, follow: false } };
export default async function Page({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  await connection();
  const { edit } = await searchParams;
  return <CollectionPage personal={false} edit={typeof edit === "string" ? edit : undefined} />;
}
