import type { Metadata } from "next";
import { SITE_COPY } from "@/config/site-copy";
import { WorkStudioEditor } from "@/components/studio/WorkStudioEditor";
import { loadStudioInitialData, requireDeskActor } from "../_data";

export const instant = false;

export const metadata: Metadata = {
  title: SITE_COPY.desk.navNewWork,
  robots: { index: false, follow: false },
};

export default async function NewWorkEditorPage({
  searchParams,
}: Readonly<{ searchParams: Promise<Record<string, string | string[] | undefined>> }>) {
  const sp = await searchParams;
  const actor = await requireDeskActor("/desk/editor");
  const initialData = await loadStudioInitialData(actor, null);
  if (!initialData) return null;
  return <WorkStudioEditor initialData={initialData} initialBylineFocus={sp["byline"] === "1"} />;
}
