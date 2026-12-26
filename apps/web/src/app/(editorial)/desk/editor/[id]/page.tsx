import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { WorkStudioEditor } from "@/components/studio/WorkStudioEditor";
import { loadStudioInitialData, requireDeskActor } from "../../_data";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.desk.title,
    robots: { index: false, follow: false },
  };
}

export default async function EditWorkEditorPage({
  params,
  searchParams,
}: Readonly<{
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}>) {
  const { id } = await params;
  const sp = await searchParams;
  const actor = await requireDeskActor(`/desk/editor/${encodeURIComponent(id)}`);
  const initialData = await loadStudioInitialData(actor, id);
  if (!initialData || !initialData.existingWork) {
    notFound();
  }
  return <WorkStudioEditor initialData={initialData} initialBylineFocus={sp["byline"] === "1"} />;
}
