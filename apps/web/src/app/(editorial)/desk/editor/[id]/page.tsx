import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SITE_COPY } from "@/config/site-copy";
import { WorkStudioEditor } from "@/components/studio/WorkStudioEditor";
import { loadStudioInitialData, requireDeskActor } from "../../_data";

export const instant = false;

export const metadata: Metadata = {
  title: SITE_COPY.desk.title,
  robots: { index: false, follow: false },
};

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
