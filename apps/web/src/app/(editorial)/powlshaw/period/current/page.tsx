import { redirect } from "next/navigation";
export const instant = false;
export default async function LegacyCurrentPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ event?: string; slug?: string; e?: string }> }>) {
  const query = await searchParams;
  const slug = query.e ?? query.event ?? query.slug;
  redirect(
    `/powlshaw/current${typeof slug === "string" && slug ? "?e=" + encodeURIComponent(slug) : ""}`,
  );
}
