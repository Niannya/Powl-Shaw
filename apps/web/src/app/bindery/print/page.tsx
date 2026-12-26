import type { Metadata } from "next";
import "@/styles/print-a5.css";
import { BinderyPrintClient } from "@/components/bindery/BinderyPrintClient";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const p3 = await getResolvedExtraCopyCached("p3");
  return {
    title: p3.search.binderyPrintTitle,
    robots: { index: false, follow: false },
  };
}

export default async function BinderyPrintPage({
  searchParams,
}: Readonly<{ searchParams: Promise<Record<string, string | string[] | undefined>> }>) {
  const params = await searchParams;
  const raw = params["slugs"];
  const querySlugs = (Array.isArray(raw) ? raw.join(",") : typeof raw === "string" ? raw : "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  return <BinderyPrintClient querySlugs={querySlugs} />;
}
