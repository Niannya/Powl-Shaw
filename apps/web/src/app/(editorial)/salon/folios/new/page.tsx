import { CollectionPage } from "../../CollectionPage";
import { connection } from "next/server";
export const instant = false;
export const metadata = { title: "编排个人合集", robots: { index: false, follow: false } };
export default async function Page({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  await connection();
  const { edit } = await searchParams;
  return <CollectionPage personal={true} edit={typeof edit === "string" ? edit : undefined} />;
}
