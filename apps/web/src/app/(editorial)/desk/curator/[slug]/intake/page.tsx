import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import { STUDIO_COPY } from "@/config/studio-copy";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Forbidden from "@/app/forbidden";
import { requireDeskActor } from "@/app/(editorial)/desk/_data";
import { DeskAdminShell } from "@/components/desk/DeskAdminShell";
import { MailIntakeClient } from "@/components/desk/MailIntakeClient";
import { getDatabase } from "@/server/db";
import { canManageEvent } from "@/server/auth/management";
import { loadIntakeEvent, loadMailIntakeConsole } from "@/server/works/intake";

export const instant = false;

export const metadata: Metadata = {
  title: STUDIO_COPY.intake.title,
  robots: { index: false, follow: false },
};

export default async function DeskCuratorMailIntakePage({
  params,
}: Readonly<{
  params: Promise<{ slug: string }>;
}>) {
  const { slug } = await params;
  const actor = await requireDeskActor(`/desk/curator/${slug}/intake`);
  const handle = await getDatabase();
  const event = await loadIntakeEvent(handle.client, slug);
  if (!event || event.taken_down_at !== null) notFound();
  if (!(await canManageEvent(handle.client, actor.id, event.id))) {
    return <Forbidden />;
  }
  const data = await loadMailIntakeConsole(handle.client, event);
  if (!data) notFound();

  return (
    <DeskNavigation actor={actor}>
      <DeskAdminShell
        activeSection="curator"
        role={actor.role}
        username={actor.username}
        eyebrow="批量代收"
        title={data.event.title}
        breadcrumbs={[
          { label: "编务台", href: "/desk/curator" },
          { label: data.event.title, href: `/desk/curator/${data.event.slug}` },
          { label: STUDIO_COPY.intake.title },
        ]}
      >
        <MailIntakeClient
          eventSlug={data.event.slug}
          intakeOpen={data.event.intakeOpen}
          reviewOpen={data.event.reviewOpen}
          tracks={data.tracks}
          rows={data.rows}
        />
      </DeskAdminShell>
    </DeskNavigation>
  );
}
