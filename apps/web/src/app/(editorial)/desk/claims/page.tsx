import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import { searchClaimableWorksAction } from "./actions";
import type { Metadata } from "next";
import { ClaimsFormClient } from "@/components/desk/ClaimsFormClient";
import { listOwnClaims, listOwnPenNames } from "@/server/auth/claims";
import { getDatabase } from "@/server/db";
import { requireDeskActor } from "../_data";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.desk.claims.title,
    robots: { index: false, follow: false },
  };
}

export default async function DeskClaimsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; author?: string }>;
}) {
  const { q, author } = await searchParams;
  const actor = await requireDeskActor("/desk/claims");
  const handle = await getDatabase();
  const query = (typeof q === "string" ? q : typeof author === "string" ? author : "")
    .trim()
    .slice(0, 200);
  const [results, claims, ownPenNames] = await Promise.all([
    query ? searchClaimableWorksAction(query) : null,
    listOwnClaims(handle.client, actor.id),
    listOwnPenNames(handle.client, actor.id),
  ]);

  const workIds = [...new Set(claims.flatMap((claim) => claim.targetWorkIds))];
  const workTitleById: Record<string, string> = {};
  const ownPenSlugs = ownPenNames.map((pen) => pen.slug);
  let bylinedWorks: {
    id: string;
    title: string;
    penNames: string;
    isOwner: boolean;
    canEdit: boolean;
  }[] = [];
  if (ownPenSlugs.length > 0) {
    const placeholders = ownPenSlugs.map(() => "?").join(", ");
    const bylined = await handle.client.execute({
      sql: `SELECT w.id, w.title,
                   GROUP_CONCAT(a.display_name, '、') AS pen_names,
                   MAX(CASE WHEN wa.role = 'owner' AND a.claimed_by_user_id = ? THEN 1 ELSE 0 END)
                     AS is_owner
              FROM works w
              JOIN work_authors wa ON wa.work_id = w.id
              JOIN authors a ON a.id = wa.author_id
             WHERE a.slug IN (${placeholders})
             GROUP BY w.id
             ORDER BY COALESCE(w.content_updated_at, w.created_at) DESC, w.id DESC
             LIMIT 200`,
      args: [actor.id, ...ownPenSlugs],
    });
    bylinedWorks = bylined.rows.map((row) => {
      const isOwner = Number(row["is_owner"]) === 1;
      return {
        id: typeof row["id"] === "string" ? row["id"] : "",
        title: typeof row["title"] === "string" ? row["title"] : "",
        penNames: typeof row["pen_names"] === "string" ? row["pen_names"] : "",
        isOwner,
        canEdit: isOwner,
      };
    });
  }
  if (workIds.length > 0) {
    const placeholders = workIds.map(() => "?").join(", ");
    const titles = await handle.client.execute({
      sql: `SELECT id, title FROM works WHERE visibility IN ('published','members_only') AND id IN (${placeholders})`,
      args: workIds,
    });
    for (const row of titles.rows) {
      const id = typeof row["id"] === "string" ? row["id"] : "";
      const title = typeof row["title"] === "string" ? row["title"] : "";
      if (id && title) workTitleById[id] = title;
    }
  }

  return (
    <DeskNavigation actor={actor}>
      <ClaimsFormClient
        actor={{ role: actor.role, username: actor.username }}
        key={query}
        initialQuery={query}
        initialResults={results?.ok ? results : undefined}
        initialClaims={claims}
        initialOwnPenNames={ownPenNames}
        initialWorkTitlesById={workTitleById}
        initialBylinedWorks={bylinedWorks}
      />
    </DeskNavigation>
  );
}
