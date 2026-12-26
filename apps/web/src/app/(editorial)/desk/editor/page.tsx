import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import { WorkStudioEditor } from "@/components/studio/WorkStudioEditor";
import { loadStudioInitialData, requireDeskActor } from "../_data";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.desk.navNewWork,
    robots: { index: false, follow: false },
  };
}

export default async function NewWorkEditorPage({
  searchParams,
}: Readonly<{ searchParams: Promise<Record<string, string | string[] | undefined>> }>) {
  const sp = await searchParams;
  const rawEvent = sp["event"];
  const initialEventSlug = typeof rawEvent === "string" && rawEvent.trim() ? rawEvent.trim() : null;
  const nextPath = initialEventSlug
    ? `/desk/editor?event=${encodeURIComponent(initialEventSlug)}`
    : "/desk/editor";
  const actor = await requireDeskActor(nextPath);
  const initialData = await loadStudioInitialData(actor, null);
  if (!initialData) return null;
  return (
    <WorkStudioEditor
      initialData={initialData}
      initialBylineFocus={sp["byline"] === "1"}
      initialEventSlug={initialEventSlug}
    />
  );
}
