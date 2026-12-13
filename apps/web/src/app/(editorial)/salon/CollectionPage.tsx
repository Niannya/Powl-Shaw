import { notFound } from "next/navigation";
import { getDatabase } from "@/server/db";
import { collectionDraft, collectionOptions } from "@/server/salon/collections";
import { SALON_REFERENCE_MAX } from "@/server/salon";
import { requireDeskActor } from "../desk/_data";
import { CollectionEditor } from "@/components/salon/CollectionEditor";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { collectionCopy as c } from "@/config/collection-copy";
export async function CollectionPage({
  personal,
  edit,
}: {
  personal: boolean;
  edit?: string | undefined;
}) {
  const base = personal ? "/salon/folios" : "/salon/threads";
  const actor = await requireDeskActor(
    base + "/new" + (edit ? "?edit=" + encodeURIComponent(edit) : ""),
  );
  const { client } = await getDatabase();
  const [options, draft] = await Promise.all([
    collectionOptions(client, actor.id, personal),
    edit ? collectionDraft(client, edit, actor.id, personal) : null,
  ]);
  if (edit && !draft) notFound();
  const title = edit ? c.edit : personal ? c.personal : c.list;
  return (
    <div data-zone="salon" className="mx-auto max-w-[64rem]">
      <BreadcrumbBar
        items={[
          { label: "首页", href: "/home" },
          { label: "展厅", href: "/salon" },
          { label: personal ? "FOLIOS" : "THREADS", href: base },
          { label: title },
        ]}
        backHref={base}
      />
      <h1 className="my-5 font-[family-name:var(--font-display-serif)] text-3xl">{title}</h1>
      <p className="mb-5 text-sm text-[var(--ink-secondary)]">
        {personal ? c.personalHelp : c.listHelp}
      </p>
      <CollectionEditor
        key={draft?.id ?? base}
        personal={personal}
        options={options}
        draft={draft}
        limit={SALON_REFERENCE_MAX}
      />
    </div>
  );
}
